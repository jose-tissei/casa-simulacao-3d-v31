// The air inside every room of the live mode, simulated in three dimensions on a coarse grid (cells of about 25 cm), in its own thread.
// The flow that enters and leaves by each opening, and the temperatures, come from live_solver.js; here is what the air does in between: jets from the
// windows, warm air rising from people and the stove, cold air falling from the air conditioner, the swirl of a fan.
// Method: incompressible Navier-Stokes with buoyancy (Boussinesq) on a staggered grid, semi-Lagrangian advection of the speeds, pressure projection (Gauss-Seidel);
// the heat goes from cell to cell by finite volumes (van Leer limiter), so none is made or lost on the way.
// Turbulence: eddy viscosity 0.0387 x speed x distance to the nearest wall (zero-equation model for rooms, Chen and Xu 1998). Furniture is solid.
// Checked against two rooms that were measured (webapp/web/e2e/live-viewer.spec.ts): the IEA Annex 20 room (Nielsen 1990, laser) for the speeds, and an office at the
// MIT with two people, two computers and six lamps (Yuan, Chen and others 1999) for the temperatures. It is not a wind-tunnel-grade CFD.
// Outside, the wind is the one of the CFD of the house (windGrid, windOver); without a CFD, a quick simulation of the same kind (OutsideAir).

const AIR_D = 2.2e-5, RHO_CP = 1.18 * 1006, G_T = 9.81 / 298, H_WALL = 3;          // H_WALL: W/m2K between a wall and the air cell that touches it
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const inPoly = (poly, x, y) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };

/** Furniture of the model as upright solids: {p: outline seen from above (convex), z: [bottom, top]}. elements: [{v: [x, y, z, ...]}]. */
export function solidsOf(elements) {
  return elements.map(({ v }) => {
    const pts = []; let lo = 1e9, hi = -1e9; for (let i = 0; i < v.length; i += 3) { pts.push([v[i], v[i + 1]]); lo = Math.min(lo, v[i + 2]); hi = Math.max(hi, v[i + 2]); }
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = list => { const h = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
    return { p: [...half(pts), ...half(pts.slice().reverse())], z: [lo, hi] };
  }).filter(s => s.p.length > 2 && s.z[1] - s.z[0] > 0.1);
}

/** The grid of a room: axes u, v along and across its first wall. The page (particles) and the thread (flow) build the same one. */
export class RoomGrid {
  /** r.solids: furniture (solidsOf); r.doors: middles [x, y] of the openings, kept clear */
  constructor(r) {
    const CELL = r.cell || 0.25, p = r.poly, L = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]);
    this.r = r; this.ux = (p[1][0] - p[0][0]) / L; this.uy = (p[1][1] - p[0][1]) / L;
    const loc = p.map(q => this.toLocal(q[0], q[1])), us = loc.map(q => q[0]), vs = loc.map(q => q[1]), u0 = Math.min(...us), v0 = Math.min(...vs), du = Math.max(...us) - u0, dv = Math.max(...vs) - v0;
    this.nu = Math.max(2, Math.round(du / CELL)); this.nv = Math.max(2, Math.round(dv / CELL)); this.nw = Math.max(3, Math.round(r.h / CELL));
    this.u0 = u0; this.v0 = v0; this.du = du / this.nu; this.dv = dv / this.nv; this.dw = r.h / this.nw;
    this.n2 = this.nu * this.nv; this.n = this.n2 * this.nw; this.inside = new Uint8Array(this.n2); this.cells = [];
    for (let j = 0; j < this.nv; j++) for (let i = 0; i < this.nu; i++) if (inPoly(loc, u0 + (i + 0.5) * this.du, v0 + (j + 0.5) * this.dv)) { this.inside[j * this.nu + i] = 1; this.cells.push(j * this.nu + i); }
    this.free = new Uint8Array(this.n); for (let k = 0; k < this.nw; k++) for (const c of this.cells) this.free[k * this.n2 + c] = 1;
    for (const s of r.solids || []) for (const c of this.cells) {
      const [x, y] = this.centre(c); if (!inPoly(s.p, x, y) || (r.doors || []).some(d => Math.hypot(d[0] - x, d[1] - y) < 0.7)) continue;
      for (let k = 0; k < this.nw; k++) { const z = r.z0 + (k + 0.5) * this.dw; if (z > s.z[0] && z < s.z[1]) this.free[k * this.n2 + c] = 0; }
    }
    this.keepLargest(); this.air = []; for (let q = 0; q < this.n; q++) if (this.free[q]) this.air.push(q);
    this.open = this.cells.filter(c => { for (let k = 0; k < this.nw; k++) if (!this.free[k * this.n2 + c]) return false; return true; }); if (!this.open.length) this.open = this.cells;      // floor cells with nothing standing on them
  }
  keepLargest() {                                           // air shut in between furniture counts as furniture
    const seen = new Int32Array(this.n), sizes = [0]; let id = 0;
    for (let q0 = 0; q0 < this.n; q0++) if (this.free[q0] && !seen[q0]) {
      const stack = [q0]; seen[q0] = ++id; sizes.push(0);
      while (stack.length) { const q = stack.pop(), k = Math.floor(q / this.n2), c = q - k * this.n2, i = c % this.nu, j = (c - i) / this.nu; sizes[id]++; for (const [a, b, d] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (this.is(i + a, j + b, k + d)) { const t = ((k + d) * this.nv + j + b) * this.nu + i + a; if (!seen[t]) { seen[t] = id; stack.push(t); } } }
    }
    const best = sizes.indexOf(Math.max(...sizes)); for (let q = 0; q < this.n; q++) if (this.free[q] && seen[q] !== best) this.free[q] = 0;
  }
  toLocal(x, y) { return [x * this.ux + y * this.uy, -x * this.uy + y * this.ux]; }
  toModel(u, v) { return [u * this.ux - v * this.uy, u * this.uy + v * this.ux]; }
  centre(c) { return this.toModel(this.u0 + (c % this.nu + 0.5) * this.du, this.v0 + (Math.floor(c / this.nu) + 0.5) * this.dv); }
  /** Floor cell under a point of the model, -1 outside the room. */
  at(x, y) { const [u, v] = this.toLocal(x, y), i = Math.floor((u - this.u0) / this.du), j = Math.floor((v - this.v0) / this.dv); return i >= 0 && j >= 0 && i < this.nu && j < this.nv && this.inside[j * this.nu + i] ? j * this.nu + i : -1; }
  level(z) { return clamp(Math.floor((z - this.r.z0) / this.dw), 0, this.nw - 1); }
  has(i, j) { return i >= 0 && j >= 0 && i < this.nu && j < this.nv && this.inside[j * this.nu + i] === 1; }
  is(i, j, k) { return i >= 0 && j >= 0 && k >= 0 && i < this.nu && j < this.nv && k < this.nw && this.free[(k * this.nv + j) * this.nu + i] === 1; }      // air there: in the room and not furniture
  airAt(x, y, z) { const c = this.at(x, y); return c >= 0 && this.free[this.level(z) * this.n2 + c] === 1; }
}

export class RoomAir {
  /** ports: [{k, side, c:[x, y], n:[x, y] out of the room, w, z:[z0, z1], strips, share}] */
  constructor(r, ports) {
    const g = this.g = new RoomGrid(r), { nu, nv, nw } = g;
    this.U = new Float32Array((nu + 1) * nv * nw); this.V = new Float32Array(nu * (nv + 1) * nw); this.W = new Float32Array(g.n2 * (nw + 1)); this.T = new Float32Array(g.n).fill(25);
    this.P = new Float32Array(g.n); this.T2 = new Float32Array(g.n); this.U2 = this.U.slice(); this.V2 = this.V.slice(); this.W2 = this.W.slice();
    this.fixU = new Map(); this.fixV = new Map();          // faces of the openings: speed set by the airflow network
    this.ports = ports.map(p => {
      const [nu_, nv_] = g.toLocal(...p.n), alongU = Math.abs(nu_) > Math.abs(nv_), sgn = Math.sign(alongU ? nu_ : nv_), [cu, cv] = g.toLocal(...p.c), faces = [];
      for (const c of g.cells) {
        const i = c % nu, j = Math.floor(c / nu), oi = i + (alongU ? sgn : 0), oj = j + (alongU ? 0 : sgn); if (g.has(oi, oj)) continue;
        const fu = g.u0 + (alongU ? i + (sgn > 0 ? 1 : 0) : i + 0.5) * g.du, fv = g.v0 + (alongU ? j + 0.5 : j + (sgn > 0 ? 1 : 0)) * g.dv;
        faces.push({ c, i, j, off: Math.abs(alongU ? fu - cu : fv - cv), t: (alongU ? fv - cv : fu - cu), f: alongU ? j * (nu + 1) + i + (sgn > 0 ? 1 : 0) : (j + (sgn > 0 ? 1 : 0)) * nu + i });
      }
      const near = Math.min(...faces.map(f => f.off + 0.01 * Math.abs(f.t))), plane = faces.filter(f => f.off < near + 0.8 * Math.max(g.du, g.dv));
      let mine = plane.filter(f => Math.abs(f.t) < p.w / 2); if (!mine.length) mine = plane.sort((a, b) => Math.abs(a.t) - Math.abs(b.t)).slice(0, 1);
      return { ...p, alongU, sgn, faces: mine.sort((a, b) => a.t - b.t) };
    });
    this.gear = { people: 0, stove: 0, fan: false, cooling: 0 }; this.surf = { floor: 25, ceiling: 25, wall: 25 }; this.mean = 25;
    this.wallDist = new Float32Array(g.n); for (const q of g.air) { const k = Math.floor(q / g.n2), c = q - k * g.n2, i = c % nu, j = (c - i) / nu; let d = Math.min(k + 0.5, nw - k - 0.5) * g.dw; for (const [a, b, h] of [[1, 0, g.du], [-1, 0, g.du], [0, 1, g.dv], [0, -1, g.dv]]) { let s = 1; while ((s - 0.5) * h < d && g.is(i + a * s, j + b * s, k)) s++; d = Math.min(d, (s - 0.5) * h); } this.wallDist[q] = d; }
    const mid = this.pick((x, y) => Math.hypot(x, y)), wall = this.pick((x, y) => -Math.max(Math.abs(x) / nu, Math.abs(y) / nv) + 0.3 * Math.abs(Math.abs(x / nu) - Math.abs(y / nv)));
    this.spots = { mid, wall, stove: this.pick((x, y) => -(x + y)) };
  }
  pick(cost) { const g = this.g; let best = g.open[0], b = 1e9; for (const c of g.open) { const q = cost(c % g.nu - (g.nu - 1) / 2, Math.floor(c / g.nu) - (g.nv - 1) / 2); if (q < b) { b = q; best = c; } } return best; }

  /** flows: {k: {strips (m3/s out of the room +, bottom up), share of the width that is open, Tin}} ; surf / mean: temperatures ; gear: heat sources and fan */
  set({ flows, surf, mean, gear }) {
    const g = this.g; this.surf = surf; this.mean = mean; this.gear = gear; this.fixU.clear(); this.fixV.clear(); let net = 0;
    for (const p of this.ports) {
      const f = flows[p.k]; if (!f) continue; p.Tin = f.Tin;
      const m = Math.max(1, Math.round(p.faces.length * clamp(f.share, 0.05, 1))), use = p.faces.slice(p.faces.length - m), S = f.strips.length, dz = (p.z[1] - p.z[0]) / S, fix = p.alongU ? this.fixU : this.fixV, size = p.alongU ? (g.nu + 1) * g.nv : g.nu * (g.nv + 1), A = (p.alongU ? g.dv : g.du) * g.dw;
      for (let s = 0; s < S; s++) { const l = g.level(p.z[0] + dz * (s + 0.5)); net += f.strips[s]; for (const q of use) { const key = l * size + q.f, was = fix.get(key); const v = (was ? was.v : 0) + p.sgn * f.strips[s] / m / A, jet = Math.abs(f.strips[s]) / (p.w * clamp(f.share, 0.05, 1) * dz); fix.set(key, { v, T: f.Tin, jet: Math.max(jet, was ? was.jet : 0) }); } }
    }
    this.leak = net / g.air.length;              // what the cracks bring in or let out, spread over the room so that the volume balances
  }

  sample(F, nx, ny, nz, x, y, z) {                          // straight-line interpolation between the values of F at integer positions
    x = clamp(x, 0, nx - 1.001); y = clamp(y, 0, ny - 1.001); z = clamp(z, 0, nz - 1.001); const i = x | 0, j = y | 0, k = z | 0, a = x - i, b = y - j, c = z - k, q = (k * ny + j) * nx + i, r = q + nx * ny;
    const jx = ny > 1 ? nx : 0;
    return (1 - c) * ((1 - b) * ((1 - a) * F[q] + a * F[q + 1]) + b * ((1 - a) * F[q + jx] + a * F[q + jx + 1])) + c * ((1 - b) * ((1 - a) * F[r] + a * F[r + 1]) + b * ((1 - a) * F[r + jx] + a * F[r + jx + 1]));
  }
  velocity(x, y, z) {                                       // in cells; position in cells (centres at .5)
    const { nu, nv, nw } = this.g;
    return [this.sample(this.U, nu + 1, nv, nw, x, y - 0.5, z - 0.5), this.sample(this.V, nu, nv + 1, nw, x - 0.5, y, z - 0.5), this.sample(this.W, nu, nv, nw + 1, x - 0.5, y - 0.5, z)];
  }

  walls() {                                                 // no flow through walls, floor and ceiling; the openings carry what the network says
    const g = this.g, { nu, nv, nw } = g;
    for (let k = 0; k < nw; k++) {
      for (let j = 0; j < nv; j++) for (let i = 0; i <= nu; i++) if (!(g.is(i - 1, j, k) && g.is(i, j, k))) this.U[(k * nv + j) * (nu + 1) + i] = 0;
      for (let j = 0; j <= nv; j++) for (let i = 0; i < nu; i++) if (!(g.is(i, j - 1, k) && g.is(i, j, k))) this.V[(k * (nv + 1) + j) * nu + i] = 0;
    }
    for (let k = 0; k <= nw; k++) for (let c = 0; c < g.n2; c++) if (k === 0 || k === nw || !g.free[k * g.n2 + c] || !g.free[(k - 1) * g.n2 + c]) this.W[k * g.n2 + c] = 0;
    for (const [q, f] of this.fixU) this.U[q] = f.v; for (const [q, f] of this.fixV) this.V[q] = f.v;
  }

  step(dt) {
    const g = this.g, { nu, nv, nw, n2, du, dv, dw } = g, { U, V, W } = this;
    this.carry(dt);
    // ---- advection: where did the air of each point come from?
    const back = (x, y, z) => { const [a, b, c] = this.velocity(x, y, z); return [x - dt * a / du, y - dt * b / dv, z - dt * c / dw]; };
    this.U2.set(U); this.V2.set(V); this.W2.set(W);
    for (const cell of g.air) {
      const k = Math.floor(cell / n2), c = cell - k * n2, i = c % nu, j = (c - i) / nu; let q;
      if (g.is(i + 1, j, k)) { q = back(i + 1, j + 0.5, k + 0.5); this.U2[(k * nv + j) * (nu + 1) + i + 1] = this.sample(U, nu + 1, nv, nw, q[0], q[1] - 0.5, q[2] - 0.5); }
      if (g.is(i, j + 1, k)) { q = back(i + 0.5, j + 1, k + 0.5); this.V2[(k * (nv + 1) + j + 1) * nu + i] = this.sample(V, nu, nv + 1, nw, q[0] - 0.5, q[1], q[2] - 0.5); }
      if (g.is(i, j, k + 1)) { q = back(i + 0.5, j + 0.5, k + 1); this.W2[(k + 1) * n2 + c] = this.sample(W, nu, nv, nw + 1, q[0] - 0.5, q[1] - 0.5, q[2]); }
    }
    [this.U, this.U2, this.V, this.V2, this.W, this.W2] = [this.U2, this.U, this.V2, this.V, this.W2, this.W];
    this.mix(dt);
    // ---- heat: openings, surfaces, people and machines
    const A = this.T, vol = du * dv * dw, heat = (q, w) => { A[q] += clamp(w * dt / (RHO_CP * vol), -6, 6); };
    const hw = H_WALL * dt / RHO_CP;
    for (const c of g.cells) {
      const i = c % nu, j = (c - i) / nu; if (!g.free[c] || !g.free[(nw - 1) * n2 + c]) continue; A[c] += (this.surf.floor - A[c]) * hw / dw; const top = (nw - 1) * n2 + c; A[top] += (this.surf.ceiling - A[top]) * hw / dw;
      const sides = (!g.has(i - 1, j) + !g.has(i + 1, j)) / du + (!g.has(i, j - 1) + !g.has(i, j + 1)) / dv; if (sides) for (let k = 0; k < nw; k++) if (g.free[k * n2 + c]) A[k * n2 + c] += (this.surf.wall - A[k * n2 + c]) * hw * sides;
    }
    const { mid, wall, stove } = this.spots, gr = this.gear;
    for (let p = 0; p < gr.people; p++) { const c = this.around(mid, p); for (let k = 1; k < Math.min(5, nw); k++) heat(k * n2 + c, 10); }
    for (const s of gr.sources || []) { const c = g.at(...s.c); if (c < 0) continue; const ks = []; for (let k = 0; k < nw; k++) if (g.free[k * n2 + c] && g.r.z0 + (k + 1) * dw > s.z[0] && g.r.z0 + k * dw < s.z[1]) ks.push(k); if (!ks.length) for (let k = 0; k < nw; k++) if (g.free[k * n2 + c] && g.r.z0 + k * dw >= s.z[1] - dw) { ks.push(k); break; } for (const k of ks) heat(k * n2 + c, s.W / ks.length); }      // anything else that warms the air: {c: [x, y], z: [bottom, top], W}
    if (gr.stove) for (let k = 3; k < Math.min(5, nw); k++) heat(k * n2 + stove, 300 * gr.stove);      // pan and flame: the first half metre above the counter
    if (gr.device) for (let k = 2; k < 4; k++) if (g.free[k * n2 + wall]) heat(k * n2 + wall, 50 * gr.device);      // a TV or computer, about 100 W of it straight to the air
    if (gr.cooling > 0) { const k = nw - 2, i = wall % nu, j = (wall - i) / nu, m = mid % nu, mj = (mid - m) / nu, di = Math.sign(m - i) * (Math.abs(m - i) >= Math.abs(mj - j)), dj = di ? 0 : Math.sign(mj - j);      // a jet of cold air, up on the wall, blowing into the room
      for (let s = -1; s <= 1; s++) { const x = i + (di ? 0 : s), y = j + (di ? s : 0); if (!g.is(x, y, k)) continue; heat(k * n2 + y * nu + x, -gr.cooling / 3); if (di && g.is(x + di, y, k)) this.U[(k * nv + y) * (nu + 1) + x + (di > 0 ? 1 : 0)] = 2.2 * di; if (dj && g.is(x, y + dj, k)) this.V[(k * (nv + 1) + y + (dj > 0 ? 1 : 0)) * nu + x] = 2.2 * dj; } }
    let s = 0; for (const q of g.air) s += A[q]; const off = (this.mean - s / g.air.length) * Math.min(1, dt * 0.5);      // the heat balance of the room belongs to the network: only the pattern is calculated here
    for (const q of g.air) A[q] += off;
    // ---- a cell can be wider than the opening: the push that the narrow, faster jet really has is given to the air just inside
    for (const p of this.ports) { const fix = p.alongU ? this.fixU : this.fixV, F = p.alongU ? this.U : this.V, size = p.alongU ? (nu + 1) * nv : nu * (nv + 1), d = p.alongU ? du : dv; for (const f of p.faces) for (let k = 0; k < nw; k++) { const v = fix.get(k * size + f.f); if (!v || v.v * p.sgn >= 0) continue; const extra = Math.min(v.jet, 6) - Math.abs(v.v); if (extra > 0) F[k * size + f.f - p.sgn * (p.alongU ? 1 : nu)] -= p.sgn * Math.min(1, Math.abs(v.v) * dt / d) * extra; } }
    // ---- buoyancy and the fan
    for (const q of g.air) if (q >= n2 && g.free[q - n2]) this.W[q] += dt * G_T * ((A[q] + A[q - n2]) / 2 - this.mean);
    if (gr.fan) { const i0 = mid % nu, j0 = (mid - i0) / nu; for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) if (x * x + y * y < 6 && g.is(i0 + x, j0 + y, nw - 2)) this.W[(nw - 2) * n2 + (j0 + y) * nu + i0 + x] = -1.3; }
    this.walls(); this.project(30);
  }
  mix(dt) {                                                 // eddy viscosity: neighbouring air drags along
    const g = this.g, { nu, nv, nw, n2, du, dv, dw } = g, ax = dt / (du * du), ay = dt / (dv * dv), az = dt / (dw * dw), most = 0.4 / (2 * (ax + ay + az));
    const run = (F, G, nx, ny, nz, off) => {                // off: step in the cell grid from the cell of index (i, j, k) to the one before the face
      for (const q of g.air) {
        const k = Math.floor(q / n2), c = q - k * n2, i = c % nu, j = (c - i) / nu; if (!g.is(i - off[0], j - off[1], k - off[2])) continue;
        const m = (k * ny + j) * nx + i, here = F[m], e = Math.min(most, 0.03874 * this.speed[q] * this.wallDist[q]), at = (x, y, z, s) => g.is(x, y, z) && g.is(x - off[0], y - off[1], z - off[2]) ? F[m + s] - here : 0;
        G[m] = here + e * (ax * (at(i + 1, j, k, 1) + at(i - 1, j, k, -1)) + ay * (at(i, j + 1, k, nx) + at(i, j - 1, k, -nx)) + az * (at(i, j, k + 1, nx * ny) + at(i, j, k - 1, -nx * ny)));
      }
    };
    this.speed ??= new Float32Array(g.n); this.eddy ??= new Float32Array(g.n); const { U, V, W } = this;
    for (const q of g.air) { const k = Math.floor(q / n2), c = q - k * n2, i = c % nu, j = (c - i) / nu, a = (k * nv + j) * (nu + 1) + i, b = (k * (nv + 1) + j) * nu + i; this.speed[q] = Math.hypot(U[a] + U[a + 1], V[b] + V[b + nu], W[q] + W[q + n2]) / 2; this.eddy[q] = 0.03874 / 0.9 * this.speed[q] * this.wallDist[q]; }
    this.U2.set(U); this.V2.set(V); this.W2.set(W); run(U, this.U2, nu + 1, nv, nw, [1, 0, 0]); run(V, this.V2, nu, nv + 1, nw, [0, 1, 0]); run(W, this.W2, nu, nv, nw + 1, [0, 0, 1]);
    [this.U, this.U2, this.V, this.V2, this.W, this.W2] = [this.U2, this.U, this.V2, this.V, this.W2, this.W];
  }
  /** Heat carried by the air from cell to cell and mixed by turbulence. What leaves a cell enters the next one, so warm air can neither appear nor vanish on the way. */
  carry(dt) {
    const g = this.g, { nu, nv, nw, n2, du, dv, dw } = g, { U, V, W } = this, T = this.T, D = this.T2, eddy = this.eddy; let fastest = 0;
    for (const q of g.air) { const k = (q / n2) | 0, c = q - k * n2, i = c % nu, j = (c - i) / nu, u = (k * nv + j) * (nu + 1) + i, v = (k * (nv + 1) + j) * nu + i, e = 2 * ((eddy ? eddy[q] : 0) + AIR_D); fastest = Math.max(fastest, (Math.max(U[u + 1], 0) - Math.min(U[u], 0)) / du + (Math.max(V[v + nu], 0) - Math.min(V[v], 0)) / dv + (Math.max(W[q + n2], 0) - Math.min(W[q], 0)) / dw + e / (du * du) + e / (dv * dv) + e / (dw * dw)); }
    const steps = Math.min(12, Math.max(1, Math.ceil(fastest * dt / 0.8))), h = dt / steps, most = 0.8 / steps / 6;
    const face = (a, b, s, v, d, inside0, inside1) => {     // between cell a and the next one b, s cells apart; v: speed from a to b; van Leer limiter
      const Ta = T[a], Tb = T[b], up = v > 0 ? (inside0 ? Ta - T[a - s] : 0) : (inside1 ? Tb - T[b + s] : 0), dn = v > 0 ? Tb - Ta : Ta - Tb, lim = up * dn > 0 ? up * dn / (up + dn) : 0, at = (v > 0 ? Ta : Tb) + lim * (1 - Math.min(1, Math.abs(v) * h / d));
      const x = h / d, mixing = Math.min(most * steps, x / d * (AIR_D + (eddy ? (eddy[a] + eddy[b]) / 2 : 0))) * (Tb - Ta); D[a] += -x * v * (at - Ta) + mixing; D[b] += x * v * (at - Tb) - mixing;
    };
    for (let n = 0; n < steps; n++) {
      D.fill(0);
      for (const q of g.air) {
        const k = (q / n2) | 0, c = q - k * n2, i = c % nu, j = (c - i) / nu;
        if (g.is(i + 1, j, k)) face(q, q + 1, 1, U[(k * nv + j) * (nu + 1) + i + 1], du, g.is(i - 1, j, k), g.is(i + 2, j, k));
        if (g.is(i, j + 1, k)) face(q, q + nu, nu, V[(k * (nv + 1) + j + 1) * nu + i], dv, g.is(i, j - 1, k), g.is(i, j + 2, k));
        if (g.is(i, j, k + 1)) face(q, q + n2, n2, W[q + n2], dw, g.is(i, j, k - 1), g.is(i, j, k + 2));
      }
      for (const p of this.ports) { const fix = p.alongU ? this.fixU : this.fixV, size = p.alongU ? (nu + 1) * nv : nu * (nv + 1); for (const f of p.faces) for (let k = 0; k < nw; k++) { const v = fix.get(k * size + f.f); if (v && v.v * p.sgn < 0) D[k * n2 + f.c] += (v.T - T[k * n2 + f.c]) * Math.min(1, Math.abs(v.v) * h / (p.alongU ? du : dv)); } }
      for (const q of g.air) T[q] += D[q];
    }
  }
  around(c, p) { const g = this.g, i = c % g.nu, j = (c - i) / g.nu, [x, y] = [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]][p % 8]; return g.open.includes((j + y) * g.nu + i + x) && g.has(i + x, j + y) ? (j + y) * g.nu + i + x : c; }
  project(iterations) {                                     // pressure that leaves every cell with as much air in as out
    const g = this.g, { nu, nv, nw, n2, du, dv, dw } = g, { U, V, W, P } = this, ax = 1 / (du * du), ay = 1 / (dv * dv), az = 1 / (dw * dw), over = 1.7;
    if (!this.nb) {                                         // neighbours of every cell, once; -1 = wall
      this.list = new Int32Array(g.air.length); this.nb = new Int32Array(this.list.length * 6); this.dia = new Float32Array(this.list.length); let m = 0;
      for (let odd = 0; odd < 2; odd++) for (const cell of g.air) { const k = Math.floor(cell / n2), c = cell - k * n2, i = c % nu, j = (c - i) / nu; if ((i + j + k) % 2 !== odd) continue; const q = k * n2 + c; this.list[m] = q; const e = [g.is(i - 1, j, k) ? q - 1 : -1, g.is(i + 1, j, k) ? q + 1 : -1, g.is(i, j - 1, k) ? q - nu : -1, g.is(i, j + 1, k) ? q + nu : -1, g.is(i, j, k - 1) ? q - n2 : -1, g.is(i, j, k + 1) ? q + n2 : -1]; e.forEach((v, s) => { this.nb[6 * m + s] = v; if (v >= 0) this.dia[m] += [ax, ax, ay, ay, az, az][s]; }); m++; }
      this.div = new Float32Array(this.list.length);
    }
    const { list, nb, dia, div } = this, N = list.length;
    this.divergence(div);
    for (let it = 0; it < iterations; it++) for (let m = 0; m < N; m++) {
      if (!dia[m]) continue; const q = 6 * m; let s = -div[m];
      if (nb[q] >= 0) s += ax * P[nb[q]]; if (nb[q + 1] >= 0) s += ax * P[nb[q + 1]]; if (nb[q + 2] >= 0) s += ay * P[nb[q + 2]]; if (nb[q + 3] >= 0) s += ay * P[nb[q + 3]]; if (nb[q + 4] >= 0) s += az * P[nb[q + 4]]; if (nb[q + 5] >= 0) s += az * P[nb[q + 5]];
      const p = P[list[m]]; P[list[m]] = p + over * (s / dia[m] - p);
    }
    let mean = 0; for (let m = 0; m < N; m++) mean += P[list[m]]; mean /= N; for (let m = 0; m < N; m++) P[list[m]] -= mean;
    for (let m = 0; m < N; m++) { const c = list[m], k = (c / n2) | 0, f = c - k * n2, i = f % nu, j = (f - i) / nu; if (nb[6 * m + 1] >= 0) U[(k * nv + j) * (nu + 1) + i + 1] -= (P[c + 1] - P[c]) / du; if (nb[6 * m + 3] >= 0) V[(k * (nv + 1) + j + 1) * nu + i] -= (P[c + nu] - P[c]) / dv; if (nb[6 * m + 5] >= 0) W[(k + 1) * n2 + f] -= (P[c + n2] - P[c]) / dw; }
  }
  divergence(out) {
    const g = this.g, { nu, nv, n2, du, dv, dw } = g, { U, V, W, list } = this, sink = (this.leak || 0) / (du * dv * dw);
    for (let m = 0; m < list.length; m++) { const c = list[m], k = (c / n2) | 0, f = c - k * n2, i = f % nu, j = (f - i) / nu, u = (k * nv + j) * (nu + 1) + i, v = (k * (nv + 1) + j) * nu + i; out[m] = (U[u + 1] - U[u]) / du + (V[v + nu] - V[v]) / dv + (W[c + n2] - W[c]) / dw - sink; }
    return out;
  }

  /** Speeds in the frame of the model and temperature at the middle of every cell: vx, vy, vz, T. */
  field() {
    const g = this.g, { nu, nv, nw, n2 } = g, o = new Float32Array(4 * g.n);
    for (const q of g.air) { const k = Math.floor(q / n2), c = q - k * n2, i = c % nu, j = (c - i) / nu, u = (this.U[(k * nv + j) * (nu + 1) + i] + this.U[(k * nv + j) * (nu + 1) + i + 1]) / 2, v = (this.V[(k * (nv + 1) + j) * nu + i] + this.V[(k * (nv + 1) + j + 1) * nu + i]) / 2, [x, y] = g.toModel(u, v); o[4 * q] = x; o[4 * q + 1] = y; o[4 * q + 2] = (this.W[q] + this.W[q + n2]) / 2; o[4 * q + 3] = this.T[q]; }
    return o;
  }
}

/** The wind around the house of the CFD (data/wind.json, written by tools/live_house.py): its grid, with nothing inside the rooms.  outline: [{poly, z: [bottom, top]}] */
export function windGrid(data, outline) {
  const [x0, y0, z0, x1, y1, z1] = data.box, [nx, ny, nz] = data.n, g = new RoomGrid({ poly: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], h: z1 - z0, z0, cell: Math.max(x1 - x0, y1 - y0) });
  Object.assign(g, { nu: nx, nv: ny, nw: nz, du: (x1 - x0) / nx, dv: (y1 - y0) / ny, dw: (z1 - z0) / nz, n2: nx * ny, n: nx * ny * nz, inside: new Uint8Array(nx * ny).fill(1), free: new Uint8Array(nx * ny * nz) });
  const raw = atob(data.U), U = g.U = new Int8Array(raw.length); for (let i = 0; i < raw.length; i++) U[i] = raw.charCodeAt(i); g.dirs = data.dirs;
  for (let q = 0; q < g.n; q++) {
    let air = 0; for (let d = 0; d < g.dirs.length; d++) air += U[3 * (d * g.n + q)] !== -128; if (air * 2 <= g.dirs.length) continue;      // the mesh is turned with the wind, so the edge of a wall may differ from one direction to the next
    const [x, y] = g.centre(q % g.n2), z = z0 + (Math.floor(q / g.n2) + 0.5) * g.dw; if (!outline.some(r => z > r.z[0] && z < r.z[1] && inPoly(r.poly, x, y))) g.free[q] = 1;
  }
  g.cells = Array.from({ length: g.n2 }, (_, c) => c); g.open = g.cells; g.air = []; for (let q = 0; q < g.n; q++) if (g.free[q]) g.air.push(q); return g;
}
/** The air outside for a wind of v m/s at the weather station that comes from `from` degrees: like RoomAir.field(). */
export function windOver(g, v, from) {
  const D = g.dirs, m = D.length, step = 360 / m, a = (((from - D[0]) % 360 + 360) % 360) / step, i = Math.floor(a) % m, f = a - Math.floor(a), o = new Float32Array(4 * g.n), local = v / 100 * (270 / 10) ** 0.14 * (10 / 370) ** 0.22;      // station -> 10 m above a suburb, as EnergyPlus does
  for (const q of g.air) for (let c = 0; c < 3; c++) { const p = g.U[3 * (i * g.n + q) + c], r = g.U[3 * ((i + 1) % m * g.n + q) + c]; o[4 * q + c] = local * ((p === -128 ? 0 : p) * (1 - f) + (r === -128 ? 0 : r) * f); }
  return o;
}

/** The wind around the house when there is no CFD: the same method on cells of half a metre, in a box a few metres larger than the house.  The house, the neighbours and the lot walls are solid.
 *  outline: floor plans of the rooms [{poly, z: [bottom, top]}]; solids: neighbours and walls (solidsOf). */
export class OutsideAir extends RoomAir {
  constructor(outline, solids, margin = 4) {
    const [p, q] = outline[0].poly, L = Math.hypot(q[0] - p[0], q[1] - p[1]), ux = (q[0] - p[0]) / L, uy = (q[1] - p[1]) / L, loc = outline.flatMap(r => r.poly.map(([x, y]) => [x * ux + y * uy, -x * uy + y * ux]));
    const us = loc.map(c => c[0]), vs = loc.map(c => c[1]), a0 = Math.min(...us) - margin, a1 = Math.max(...us) + margin, b0 = Math.min(...vs) - margin, b1 = Math.max(...vs) + margin, m = (u, v) => [u * ux - v * uy, u * uy + v * ux], bottom = Math.min(...outline.map(r => r.z[0])), top = Math.max(...outline.map(r => r.z[1]));
    const near = solids.map(s => thick(s, 0.5));
    super({ poly: [m(a0, b0), m(a1, b0), m(a1, b1), m(a0, b1)], h: top - bottom + 3, z0: bottom, cell: Math.max(0.5, Math.sqrt((a1 - a0) * (b1 - b0) / 5000)), solids: [...outline.map(r => ({ p: r.poly, z: r.z })), ...near] }, []);
    this.wind = [0, 0]; this.leak = 0; this.edge = [];
    const g = this.g, { nu, nv, nw } = g;
    for (let k = 0; k < nw; k++) {
      for (let j = 0; j < nv; j++) for (const [i, f, s] of [[0, 0, -1], [nu - 1, nu, 1]]) if (g.is(i, j, k)) this.edge.push({ F: 0, q: (k * nv + j) * (nu + 1) + f, s, k, A: g.dv });
      for (let i = 0; i < nu; i++) for (const [j, f, s] of [[0, 0, -1], [nv - 1, nv, 1]]) if (g.is(i, j, k)) this.edge.push({ F: 1, q: (k * (nv + 1) + f) * nu + i, s, k, A: g.du });
    }
  }
  /** v: wind of the weather station (m/s); to: [x, y] where it goes, model frame */
  blow(v, to) { this.wind = this.g.toLocal(to[0] * v, to[1] * v); }
  walls() {                                                 // at the edges of the box: the wind of a suburb, slower near the ground (as EnergyPlus); what enters also leaves
    super.walls(); let net = 0, out = 0; const { dw } = this.g;
    for (const e of this.edge) { const f = (270 / 10) ** 0.14 * (Math.max((e.k + 0.5) * dw, 0.3) / 370) ** 0.22; e.v = this.wind[e.F] * f; const m = e.v * e.s * e.A; net += m; if (m > 0) out += m; }
    const fix = out > 0 ? 1 - net / out : 1; for (const e of this.edge) (e.F ? this.V : this.U)[e.q] = e.v * e.s > 0 ? e.v * fix : e.v;
  }
}
/** A solid at least d thick, so that a garden wall is not lost between the cells. */
function thick(s, d) {
  let best = [1e9, 1, 0]; const n = s.p.length; for (let i = 0; i < n; i++) { const [a, b] = [s.p[i], s.p[(i + 1) % n]], L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 1e-6) continue; const nx = (b[1] - a[1]) / L, ny = -(b[0] - a[0]) / L, w = s.p.map(q => (q[0] - a[0]) * nx + (q[1] - a[1]) * ny), W = Math.max(...w) - Math.min(...w); if (W < best[0]) best = [W, nx, ny]; }
  const [W, nx, ny] = best; if (W >= d) return s; const mid = s.p.map(q => q[0] * nx + q[1] * ny), c = (Math.max(...mid) + Math.min(...mid)) / 2, push = (d - W) / 2;
  return { ...s, p: s.p.map((q, i) => { const k = (mid[i] >= c ? 1 : -1) * push * 1.02; return [q[0] + nx * k, q[1] + ny * k]; }) };
}

// ------------------------------------------------------------ the thread: {init} once, {set} when flows or temperatures change, {run} to pause
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  let rooms = [], on = true, rate = 1, budget = 0.1, yard = null, settle = 0, turn = 0;
  const tick = () => {
    const t0 = performance.now();
    if (on && rooms.length) {
      const dt = Math.min(0.25, budget * rate); for (const r of rooms) r.step(dt);
      const out = rooms.map(r => r.field()); postMessage({ fields: out, ms: performance.now() - t0 }, out.map(f => f.buffer));
      if (yard && settle > 0 && turn++ % 2 === 0) { yard.step(0.6); settle--; if (settle % 5 === 0) { const f = yard.field(); postMessage({ yard: f }, [f.buffer]); } }       // the wind outside is worked out again only when it changes
    }
    const took = performance.now() - t0; budget = Math.max(0.05, Math.min(0.25, took * 1.6 / 1000)); setTimeout(tick, Math.max(5, budget * 1000 - took));      // a slow machine takes longer steps, never more of its time
  };
  onmessage = ({ data }) => {
    if (data.init) rooms = data.init.map(({ room, ports, T }) => { const r = new RoomAir(room, ports); r.T.fill(T); return r; });
    if (data.yard) { yard = new OutsideAir(data.yard.outline, data.yard.solids); settle = 90; }
    if (data.wind && yard) { const was = yard.wind.slice(); yard.blow(...data.wind); if (Math.hypot(was[0] - yard.wind[0], was[1] - yard.wind[1]) > 0.25) settle = Math.max(settle, 45); }
    if (data.set) data.set.forEach((s, i) => rooms[i].set(s));
    if (data.run !== undefined) on = data.run; if (data.rate) rate = data.rate;
  };
  tick();
}
