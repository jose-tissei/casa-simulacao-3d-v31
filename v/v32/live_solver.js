// Live airflow and temperature solver of the 3D viewer (no DOM and no three.js here: webapp/web/e2e/live-viewer.spec.ts runs it in Node).
// Input: live.json (tools/live_house.py), a compact copy of the EnergyPlus model of the house.
//   air  : multizone network. Each opening is cut in horizontal strips and the pressure difference of each strip (wind + warm air rising) drives an orifice
//          flow, so a single door can let air in below and out above. The room pressures are the ones that balance every room (Newton).
//   heat : every room has an air node and a surface (radiant) node; walls, floors, ceilings and roofs are lines of heat-storage nodes in between.

const G = 9.81, CP_AIR = 1006, STRIPS = 6, SIGMA = 5.67e-8, RAD = Math.PI / 180;
const H_CONV = 1.1, H_CONV_ATTIC = 1.7, H_RAD = 5.5;      // inside films, W/m2K: natural convection to the air (averages of EnergyPlus' own films for these houses), radiation to the other surfaces of the room
const AIR_CAP = 3;                               // furniture and light things follow the air: heat capacity of the room air times this
const rho = (T, p) => p / (287.05 * (T + 273.15));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function sunAt(doy, hour, lat, lon, tz) {        // direction to the sun in the model frame (x west, y south, z up)
  const g = 2 * Math.PI / 365 * (doy - 1 + (hour - 12) / 24);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const ha = ((hour * 60 + eq + 4 * lon - 60 * tz) / 4 - 180) * RAD, la = lat * RAD;
  const up = Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha);
  const west = Math.cos(dec) * Math.sin(ha), south = Math.sin(la) * Math.cos(dec) * Math.cos(ha) - Math.cos(la) * Math.sin(dec);
  return [west, south, up];
}

/** What the openings are doing: one {open, screen, shutter} per opening of live.json. */
export const initialState = H => H.openings.map(o => ({ open: !!o.open, screen: !!o.screen, shutter: false }));
export const copyState = st => st.map(s => ({ ...s }));
export const shutterOf = (H, o) => H.shutters[o.shutter || H.default_shutter];

/** Things in a room that heat, cool or move its air. W: heat given to the room; a fan only makes people feel cooler. */
export const GEAR = { person: 70, stove: 1000, device: 150, fan: 50, fanFeel: 1.6 };      // person: sensible heat, seated (ASHRAE); stove: one burner and its pan (assumption); device: a TV or a computer (assumption); fanFeel: C of extra comfort at 0.8 m/s above 25 C (ASHRAE 55)
const VAPOUR = { person: 0.055, stove: 0.5 };      // kg of water per hour: a seated person (ASHRAE), a pan boiling on one burner (assumption)
// What walls, furniture and cloth hold of the vapour. Every room has one lump of material that behaves like a thick solid: the first hours only reach its skin, the days go deeper.
// Its size is the measured moisture buffer value (NORDTEST, DTU R-126) times the area (rooms[].mb of live.json). SLICES: thickness of its nodes, in square roots of seconds of diffusion.
const SLICES = [15, 35, 90, 250], VAPOUR_FILM = 5e7, CYCLE_FIT = 1.1;      // film: m2 s Pa/kg between air and surface (NORDTEST test conditions); fit: the four nodes give back the measured value in the 8 h / 16 h test cycle
export const satRatio = (T, patm) => { const p = 610.94 * Math.exp(17.625 * T / (T + 243.04)); return 0.622 * p / (patm - p); };      // kg of vapour per kg of dry air at saturation (Magnus)
const satP = T => 610.94 * Math.exp(17.625 * T / (T + 243.04)), EFFUSIVITY = CYCLE_FIT * 1e-3 / (0.00568 * satP(23) * Math.sqrt(86400));      // kg/(m2 Pa s^0.5) of a surface that buffers 1 g/(m2 %RH)

/** The material of a room that takes up and gives back vapour. grams: per point of humidity in the test cycle; area: m2 exposed. */
export class Buffer {
  constructor(grams, area) { this.b = Math.max(grams, 0.01) * EFFUSIVITY; this.area = Math.max(area, 0.1); this.rh = null; this.k = []; }
  /** The flow into the material over a step is g x (vapour pressure of the air) - q. ps: saturation pressure at the surfaces. */
  prepare(dt, ps) {
    const { b, rh } = this; let g = 0, q = 0;
    for (let i = SLICES.length - 1; i >= 0; i--) {
      const c = b * satP(23) * SLICES[i] / dt, G = 1 / (i ? (SLICES[i] + SLICES[i - 1]) / 2 / b : SLICES[0] / 2 / b + VAPOUR_FILM / this.area), D = c + (g + G) * ps, known = (c * rh[i] + q) / D;
      this.k[i] = [G / D, known]; q = G * ps * known; g = G * (1 - G * ps / D);
    }
    return [g, q];
  }
  finish(pv, ps) { for (let i = 0; i < SLICES.length; i++) { this.rh[i] = this.k[i][0] * pv + this.k[i][1]; pv = this.rh[i] * ps; } }
}
export const noGear = H => H.rooms.map(() => ({ people: 0, stove: 0, device: 0, fan: false, ac: false, set: 24 }));
export const acPower = area => [2640, 3520, 5280, 7030].find(w => w >= area * 176) || 7030;      // W of cooling: the split unit sold for the floor area (600 BTU/h per m2)

/** Free share of an opening (0 = shut: only its cracks leak). bare: without counting the insect screen. */
export function openShare(H, o, s, bare = false) {
  if (o.kind === 'crack') return 0;
  if (!s.open) return o.shut_factor || 0;
  let f = o.factor;
  if (o.kind === 'window') f *= (s.screen && !bare ? H.screen_air : 1) * (s.shutter ? shutterOf(H, o).air : 1);
  return f;
}

function solveLinear(A, b, n) {                  // Gauss elimination without pivoting: the matrices here are diagonally dominant
  for (let k = 0; k < n; k++) {
    const p = A[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = A[i * n + k] / p; if (!f) continue;
      for (let j = k + 1; j < n; j++) A[i * n + j] -= f * A[k * n + j];
      b[i] -= f * b[k];
    }
  }
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let j = i + 1; j < n; j++) s -= A[i * n + j] * b[j]; b[i] = s / A[i * n + i]; }
  return b;
}

export class LiveHouse {
  constructor(H) {
    this.H = H; const n = this.n = H.rooms.length;
    this.p = new Float64Array(n);                // room pressures at z = 0, relative to the outdoor air there (Pa)
    this.Ta = new Float64Array(n).fill(24); this.Ts = new Float64Array(n).fill(24);
    this.T = H.elements.map(e => new Float64Array(H.chains[e.k].C.length).fill(24));
    this.surfIn = H.elements.map(() => 24); this.surfOut = H.elements.map(() => 24);
    this.flows = H.openings.map(o => ({ out: 0, in: 0, strips: new Float64Array(o.kind === 'crack' ? 1 : STRIPS) }));    // kg/s; out: a -> b, in: b -> a; strips from the bottom up, + = a -> b
    this.t = 0;                                  // hours since 1 January 00:00
    this.hold = null; this.dT = 0;               // {v, dir}: a wind that stays, instead of the one of the weather file; dT: degrees added to its outdoor temperature (the weather of today)
    this.windFactor = H.openings.map(o => o.hw === undefined ? 0 : (270 / 10) ** 0.14 * (Math.max(o.hw, 0.1) / 370) ** 0.22);     // weather-station wind -> wind at the opening, suburban terrain (as EnergyPlus)
    // the sun that comes in lands mostly on the floor
    this.floorArea = new Float64Array(n);
    H.elements.forEach(e => { if (e.floor) this.floorArea[e.z] += e.a; });
    this.hum = new Float64Array(n);              // kg of vapour per kg of air in every room (only with the dew point of the weather, live.json schema 2)
    this.buffers = H.rooms.map(r => new Buffer(...(r.mb || [3 * r.area, 4 * r.area])));
    this.capAir = H.rooms.map(r => r.area * r.h * 1.2 * CP_AIR * (r.attic ? 1 : AIR_CAP));
  }

  clone() { const c = new LiveHouse(this.H); c.p.set(this.p); c.Ta.set(this.Ta); c.hum.set(this.hum); c.Ts.set(this.Ts); this.buffers.forEach((b, i) => { c.buffers[i].rh = b.rh && [...b.rh]; }); c.T = this.T.map(x => x.slice()); c.surfIn = [...this.surfIn]; c.surfOut = [...this.surfOut]; c.t = this.t; c.hold = this.hold; c.dT = this.dT; return c; }

  /** Weather at time t (hours of the year), straight lines in between. As in EnergyPlus the reading of an hour is that of its end; the sun is the mean of the hour, so it counts for its middle. */
  weather(t) {
    const w = this.H.wx, at = x => { x = (x % 8760 + 8760) % 8760; const i = Math.floor(x); return [i, (i + 1) % 8760, x - i]; };
    const [i, k, f] = at(t - 1), [is, ks, fs] = at(t - 0.5), mix = a => a[i] + (a[k] - a[i]) * f, sun = a => a[is] + (a[ks] - a[is]) * fs;
    const dw = ((w.wdir[k] - w.wdir[i] + 540) % 360) - 180;
    return { wo: w.dew ? satRatio(mix(w.dew), this.H.patm) : null, To: mix(w.temp) + this.dT, Tsky: mix(w.tsky) + this.dT, v: this.hold ? this.hold.v : mix(w.wspd), dir: this.hold ? this.hold.dir : (w.wdir[i] + dw * f + 360) % 360, dni: sun(w.dni), dhi: sun(w.dhi) };
  }

  /** Sun on every face (W/m2): beam and the rest. */
  sunOnFaces(t, wx) {
    const H = this.H, doy = Math.floor(t / 24) % 365 + 1, hour = t % 24, s = sunAt(doy, hour, H.lat, H.lon, H.tz);
    const beam = s[2] > 0.017 ? wx.dni : 0, ghi = beam * Math.max(s[2], 0) + wx.dhi;
    let di = 0; while (di < H.days.length - 1 && Math.abs(H.days[di + 1] - doy) < Math.abs(H.days[di] - doy)) di++;
    const x = clamp(hour - 0.5, 0, 23), h0 = Math.floor(x), h1 = Math.min(h0 + 1, 23), f = x - h0;
    const lit = (s, k) => s.charCodeAt(di * 24 + k) - 48;
    // light the ground sends up: under a porch it lies in the shade. A roof sees no ground; files made before schema 4 have the ground all lit
    const ground = F => F.gv ? beam * Math.max(s[2], 0) * (lit(F.gv, h0) * (1 - f) + lit(F.gv, h1) * f) / 18 + wx.dhi * F.gs : ghi * (1 - F.n[2]) / 2;
    return H.faces.map(F => {
      const cos = F.n[0] * s[0] + F.n[1] * s[1] + F.n[2] * s[2];
      const vis = ((F.vis.charCodeAt(di * 24 + h0) - 48) * (1 - f) + (F.vis.charCodeAt(di * 24 + h1) - 48) * f) / 9;
      return { dir: cos > 0.01 ? beam * cos * vis : 0, cos, dif: wx.dhi * F.sky + 0.2 * ground(F) };
    });
  }

  windPressure(k, wx, ro) {                      // Pa on an outside opening
    const o = this.H.openings[k], n = o.cp.length, x = wx.dir / 360 * n, i = Math.floor(x) % n, f = x - Math.floor(x);
    const cp = o.cp[i] + (o.cp[(i + 1) % n] - o.cp[i]) * f, v = wx.v * this.windFactor[k];
    return 0.5 * ro * cp * v * v;
  }

  /** Room pressures and the flow through every opening for the present temperatures. */
  solveAir(state, wx) {
    const { H, n, p } = this, patm = H.patm, ro = rho(wx.To, patm), r = Array.from(this.Ta, T => rho(T, patm));
    const shares = H.openings.map((o, k) => openShare(H, o, state[k], true)), pw = H.openings.map((o, k) => o.b < 0 ? this.windPressure(k, wx, ro) : 0);
    const F = new Float64Array(n), J = new Float64Array(n * n);
    const run = (q, store) => {                  // imbalance of every room (kg/s, + = air leaves) and its derivatives
      F.fill(0); J.fill(0);
      for (let k = 0; k < H.openings.length; k++) {
        const o = H.openings[k], a = o.a, b = o.b, ra = r[a], rb = b < 0 ? ro : r[b], pb = b < 0 ? pw[k] : q[b], dr = (rb - ra) * G;      // pressures are relative to the outdoor column: P(z) = p + (ro - r) g z cancels to dr
        const crack = o.kind === 'crack', S = crack ? 1 : STRIPS, h = (o.z[1] - o.z[0]) / S, fl = this.flows[k];
        let sumF = 0, sumJ = 0, fin = 0, fout = 0;
        for (let s = 0; s < S; s++) {
          const z = o.z[0] + h * (s + 0.5), dp = q[a] - pb + dr * z, ad = Math.abs(dp), rh = dp > 0 ? ra : rb;
          let m, d;
          if (crack || shares[k] === 0) {        // leakage: coefficient x pressure^exponent, straight line below 0.01 Pa
            const C = crack ? o.C : o.leak[0] * 2 * (o.w + (o.z[1] - o.z[0])) / S, x = crack ? o.x : o.leak[1], lim = 0.01;
            if (ad > lim) { m = Math.sign(dp) * C * ad ** x; d = x * Math.abs(m) / ad; } else { d = C * lim ** (x - 1); m = d * dp; }
          } else if (o.kind === 'window' && state[k].screen) {      // orifice and insect screen in series: dp = density / 2 (v2 / cd2 + (a / v + b) v2)
            const [sa, sb] = H.screen_loss, Bq = 1 / (o.cd * o.cd) + sb, root = Math.sqrt(sa * sa + 8 * Bq * ad / rh), Ar = o.w * h * shares[k];
            m = Math.sign(dp) * rh * Ar * (root - sa) / (2 * Bq); d = 2 * Ar / root;
          } else {                               // orifice, straight line below 0.002 Pa
            const C = o.cd * o.w * h * shares[k] * Math.sqrt(2 * rh), lim = 0.002;
            if (ad > lim) { const q_ = Math.sqrt(ad); m = Math.sign(dp) * C * q_; d = 0.5 * C / q_; } else { d = C / Math.sqrt(lim); m = d * dp; }
          }
          sumF += m; sumJ += d; if (m > 0) fout += m; else fin -= m;
          if (store) fl.strips[s] = m;
        }
        if (store) { fl.out = fout; fl.in = fin; }
        F[a] += sumF; J[a * n + a] += sumJ;
        if (b >= 0) { F[b] -= sumF; J[b * n + b] += sumJ; J[a * n + b] -= sumJ; J[b * n + a] -= sumJ; }
      }
      let e = 0; for (let i = 0; i < n; i++) { e += F[i] * F[i]; J[i * n + i] += 1e-9; }
      return Math.sqrt(e);
    };
    let err = run(p, false), it = 0;
    const next = new Float64Array(n);
    for (; it < 60 && err > 1e-5; it++) {        // Newton. Square-root flows make the full step overshoot, so it is halved toward the point where the imbalance along the step changes sign
      const f = F.slice(), dx = solveLinear(J.slice(), F.slice(), n);
      let slope = 0; for (let i = 0; i < n; i++) slope += f[i] * dx[i];
      let lo = 0, hi = 0, step = 1;
      for (let half = 0; half < 12; half++) {
        let g = 0; for (let i = 0; i < n; i++) next[i] = p[i] - step * dx[i];
        err = run(next, false); for (let i = 0; i < n; i++) g += F[i] * dx[i];
        if (err < 1e-5 || (Math.abs(g) < 0.3 * slope) || (step === 1 && g > 0)) break;
        if (g > 0) lo = step; else hi = step;
        step = (lo + hi) / 2;
      }
      p.set(next);
    }
    run(p, true);
    this.err = err; this.iterations = it;
    return this.flows;
  }

  /** One time step of dt seconds with the openings as in `state` and the people and machines of `gear`. */
  step(dt, state, wx = this.weather(this.t + dt / 7200), gear = null) {
    const { H, n } = this;
    const flows = this.solveAir(state, wx), sun = this.sunOnFaces(this.t + dt / 7200, wx);
    const solar = new Float64Array(n), N = 2 * n, A = new Float64Array(N * N), B = new Float64Array(N);          // unknowns: air of every room, then its radiant node
    const vNear = 0.5 * wx.v, hWind = 3.26 * vNear ** 0.89;                    // outside films (W/m2K): the DOE-2 formula of EnergyPlus (natural + wind, times the roughness), wind near the ground of a suburb
    const outFilm = (Tsurf, up, rough) => { const d = Tsurf - wx.To, hn = (up ? (d > 0 ? 1.52 : 0.76) : 1.31) * Math.cbrt(Math.abs(d) + 0.05); return hn + rough * (Math.sqrt(hn * hn + hWind * hWind) - hn); };
    const longwave = (Tsurf, T) => { const a = Tsurf + 273.15, b = T + 273.15; return 0.9 * SIGMA * (a * a + b * b) * (a + b); };      // radiation film between a surface and the sky or the surroundings
    const add = (i, g, T) => { A[i * N + i] += g; B[i] += g * T; };
    const link = (i, k, g) => { A[i * N + i] += g; A[k * N + k] += g; A[i * N + k] -= g; A[k * N + i] -= g; };
    for (let i = 0; i < n; i++) {
      add(i, this.capAir[i] / dt, this.Ta[i]);
      A[(n + i) * N + n + i] += 1e-6; B[n + i] += 1e-6 * this.Ts[i];
    }
    H.openings.forEach((o, k) => {               // air that comes in brings the temperature of where it comes from; heat through the glass
      const f = flows[k];
      if (o.b < 0) add(o.a, f.in * CP_AIR, wx.To);
      else { A[o.a * N + o.a] += f.in * CP_AIR; A[o.a * N + o.b] -= f.in * CP_AIR; A[o.b * N + o.b] += f.out * CP_AIR; A[o.b * N + o.a] -= f.out * CP_AIR; }
      if (o.kind !== 'window') return;
      const s = state[k], F = sun[o.face], c = clamp(F.cos, 0, 1), iam = c > 0.02 ? 1 - Math.pow(1 - c, 2.5) : 0;             // glass passes less at grazing angles
      solar[o.a] += o.area * o.g * (F.dir * iam + F.dif * H.iam_diffuse) * (s.shutter ? shutterOf(H, o).gain : 1);
      // the glass itself, without the winter films its rated U includes (EnergyPlus simple glazing); outside it loses heat to the air and to the sky
      const hi = H_CONV + H_RAD, rg = Math.max(1 / o.u - 1 / (0.359073 * Math.log(o.u) + 6.949915) - 1 / (0.025342 * o.u + 29.163853), 0.001) + (s.shutter ? shutterOf(H, o).r : 0), Tg = wx.To + 0.35 * (this.Ta[o.a] - wx.To);
      const hc = outFilm(Tg, false, 1), vs = 0.7 * this.H.faces[o.face].sky, hs = vs * longwave(Tg, wx.Tsky), ha = (1 - vs) * longwave(Tg, wx.To), ho = hc + hs + ha, to = ((hc + ha) * wx.To + hs * wx.Tsky) / ho;
      const u = 1 / (1 / hi + rg + 1 / ho), gc = o.area * u * H_CONV / hi, gr = o.area * u * H_RAD / hi;
      add(o.a, gc, to); add(n + o.a, gr, to);
    });
    // walls, floors, ceilings, roofs: each line of nodes is eliminated, leaving how its two faces depend on what they touch
    const E = H.elements, face = [], conv = i => H.rooms[i].attic ? H_CONV_ATTIC : H_CONV;
    for (let k = 0; k < E.length; k++) {
      const e = E[k], ch = H.chains[e.k], m = ch.C.length, T = this.T[k];
      const floorSun = e.floor && this.floorArea[e.z] ? solar[e.z] : 0;                    // filled below: the windows were all visited above
      // outside face (node 0 side): conductance gA to a temperature tA, + W/m2 absorbed there
      let gA = 0, tA = 0, qA = 0, zoneSide = false;
      if (e.o === 'out') {
        const F = sun[e.face], To = this.surfOut[k], seeSky = (e.roof ? 1 : 0.7) * H.faces[e.face].sky, hc = outFilm(To, e.roof, 1.6), hs = seeSky * longwave(To, wx.Tsky), ha = (1 - seeSky) * longwave(To, wx.To);       // a wall sees sky, ground and neighbours; a flat roof the sky only
        gA = hc + hs + ha; tA = ((hc + ha) * wx.To + hs * wx.Tsky) / gA; qA = ch.abs * (F.dir + F.dif);
      } else if (e.o === 'ground') { gA = 1e4; tA = H.t_ground; } else if (e.o === 'zone') { gA = conv(e.zo) + H_RAD; zoneSide = true; }
      const gB = conv(e.z) + H_RAD, area = e.a, qB = (e.floor ? 0.6 * floorSun / this.floorArea[e.z] : 0);
      // unknowns: outer face, m nodes, inner face (Thomas), solved for three right-hand sides: known part, unit temperature outside (zone side), unit inside
      const M = m + 2, lo = new Float64Array(M), di = new Float64Array(M), up = new Float64Array(M), b0 = new Float64Array(M), b1 = new Float64Array(M), b2 = new Float64Array(M);
      const con = i => 1 / Math.max(ch.R[i], 1e-4);
      di[0] = gA + con(0); up[0] = -con(0); b0[0] = qA + (zoneSide ? 0 : gA * tA); b1[0] = zoneSide ? gA : 0;
      for (let i = 0; i < m; i++) { const c = ch.C[i] / dt; lo[i + 1] = -con(i); di[i + 1] = con(i) + con(i + 1) + c; up[i + 1] = -con(i + 1); b0[i + 1] = c * T[i]; }
      lo[M - 1] = -con(m); di[M - 1] = con(m) + gB; b0[M - 1] = qB; b2[M - 1] = gB;
      for (let i = 1; i < M; i++) { const f = lo[i] / di[i - 1]; di[i] -= f * up[i - 1]; b0[i] -= f * b0[i - 1]; b1[i] -= f * b1[i - 1]; b2[i] -= f * b2[i - 1]; }
      for (let i = M - 1; i >= 0; i--) { const u = i < M - 1 ? up[i] : 0; for (const b of [b0, b1, b2]) b[i] = (b[i] - (u ? u * b[i + 1] : 0)) / di[i]; }
      face[k] = [b0, b1, b2, zoneSide];
      // a face temperature = known + b1 x (mix of the room outside) + b2 x (mix of the room inside); mix = (Hc Ta + Hr Ts) / (Hc + Hr)
      const sides = [[e.z, M - 1]]; if (zoneSide) sides.push([e.zo, 0]);
      const wc = conv(e.z) / gB, wr = H_RAD / gB, wco = zoneSide ? conv(e.zo) / gA : 0, wro = zoneSide ? H_RAD / gA : 0;
      for (const [z, i] of sides) for (const [row, h] of [[z, conv(z) * area], [n + z, H_RAD * area]]) {
        A[row * N + row] += h; B[row] += h * b0[i];
        A[row * N + e.z] -= h * b2[i] * wc; A[row * N + n + e.z] -= h * b2[i] * wr;
        if (zoneSide) { A[row * N + e.zo] -= h * b1[i] * wco; A[row * N + n + e.zo] -= h * b1[i] * wro; }
      }
    }
    for (let i = 0; i < n; i++) { const inFloor = this.floorArea[i] ? 0.6 : 0; B[n + i] += solar[i] * (1 - inFloor) * 0.85; B[i] += solar[i] * (1 - inFloor) * 0.15; }     // the rest of the sun: walls and furniture
    this.cooling = new Float64Array(n);
    const acs = [];
    if (gear) for (let i = 0; i < n; i++) {
      const g = gear[i]; if (H.rooms[i].attic) continue;
      const people = g.people * GEAR.person, rest = g.stove * GEAR.stove + g.device * GEAR.device + (g.fan ? GEAR.fan : 0);
      B[i] += people * 0.4 + rest * 0.6; B[n + i] += people * 0.6 + rest * 0.4;
      if (g.ac) acs.push(i);
    }
    const resp = acs.map(i => { const e = new Float64Array(N); e[i] = 1; return solveLinear(A.slice(), e, N); });      // how every temperature answers to 1 W in the room of each air conditioner
    solveLinear(A, B, N);
    for (let it = 0; it < 8; it++) acs.forEach((i, k) => {        // each unit takes the heat that brings its room to the set temperature, up to its power
      const q = clamp(this.cooling[i] + (B[i] - gear[i].set) / resp[k][i], 0, acPower(H.rooms[i].area)), d = q - this.cooling[i];
      this.cooling[i] = q; for (let r = 0; r < N; r++) B[r] -= d * resp[k][r];
    });
    for (let i = 0; i < n; i++) { this.Ta[i] = B[i]; this.Ts[i] = B[n + i]; }
    const mixAt = z => (conv(z) * this.Ta[z] + H_RAD * this.Ts[z]) / (conv(z) + H_RAD);
    for (let k = 0; k < E.length; k++) {
      const e = E[k], [b0, b1, b2, zs] = face[k], M = b0.length, ti = mixAt(e.z), to = zs ? mixAt(e.zo) : 0, T = this.T[k];
      const at = i => b0[i] + b1[i] * to + b2[i] * ti;
      for (let i = 0; i < T.length; i++) T[i] = at(i + 1);
      this.surfOut[k] = at(0); this.surfIn[k] = at(M - 1);
    }
    this.solar = solar;
    if (wx.wo !== null) this.vapour(dt, flows, wx, gear);
    this.t += dt / 3600;
  }

  /** Water vapour of every room: what the air brings and takes, people, cooking, and what the air conditioner dries (its coil is at about 12 C). */
  vapour(dt, flows, wx, gear) {
    const { H, n } = this, A = new Float64Array(n * n), B = new Float64Array(n), press = H.patm / 0.622;      // press: vapour pressure per kg of vapour in a kg of air
    for (let i = 0; i < n; i++) {
      if (!this.hum[i]) this.hum[i] = wx.wo;
      const m = H.rooms[i].area * H.rooms[i].h * 1.2 / dt, ps = satP(this.Ts[i]), buf = this.buffers[i];
      buf.rh ??= SLICES.map(() => Math.min(1, this.hum[i] / satRatio(this.Ta[i], H.patm))); const [g_, q] = buf.prepare(dt, ps); A[i * n + i] = m + g_ * press; B[i] = m * this.hum[i] + q;
      const g = gear?.[i]; if (!g || H.rooms[i].attic) continue;
      B[i] += (g.people * VAPOUR.person + g.stove * VAPOUR.stove) / 3600;
      if (this.cooling[i] > 0) { const coil = satRatio(12, H.patm), air = this.cooling[i] / (CP_AIR * Math.max(this.Ta[i] - 12, 4)); if (this.hum[i] > coil) { A[i * n + i] += air; B[i] += air * coil; } }
    }
    H.openings.forEach((o, k) => {
      const f = flows[k]; A[o.a * n + o.a] += f.in; if (o.b < 0) { B[o.a] += f.in * wx.wo; return; }
      A[o.a * n + o.b] -= f.in; A[o.b * n + o.b] += f.out; A[o.b * n + o.a] -= f.out;
    });
    solveLinear(A, B, n); for (let i = 0; i < n; i++) { this.hum[i] = Math.min(B[i], satRatio(this.Ta[i], H.patm)); this.buffers[i].finish(this.hum[i] * press, satP(this.Ts[i])); }
  }
  /** Relative humidity of room i in %, null when the data have no dew point. */
  humidity(i) { return this.H.wx.dew ? 100 * Math.min(1, this.hum[i] / satRatio(this.Ta[i], this.H.patm)) : null; }

  operative(i) { return (this.Ta[i] + this.Ts[i]) / 2; }

  /** What people feel: the mean of air and surfaces, less what a fan takes off on a warm day. */
  feels(i, gear = null) { const T = this.operative(i); return gear && gear[i].fan ? T - GEAR.fanFeel * clamp(T - 25, 0, 1) : T; }

  /** Mean inside temperature of the floor, ceiling and walls of room i. */
  faces(i) {
    const s = { floor: [0, 0], ceiling: [0, 0], wall: [0, 0] };
    this.H.elements.forEach((e, k) => { const mine = e.z === i; if (!mine && e.zo !== i) return; const q = s[e.floor ? 'floor' : e.zo !== undefined && this.H.rooms[mine ? e.zo : e.z].attic ? 'ceiling' : 'wall']; q[0] += e.a * (mine ? this.surfIn[k] : this.surfOut[k]); q[1] += e.a; });
    return Object.fromEntries(Object.entries(s).map(([k, [t, a]]) => [k, a ? t / a : this.Ts[i]]));
  }

  /** Openings as the analysis uses them: windows open when it is warmer inside than outside (outside at least 18 C, inside above the day's cool limit). */
  usual(base, wx) {
    const H = this.H, h = this.t % 24, nt = H.night || {}, [a, b] = nt.hours || [22, 7], isNight = a > b ? h >= a || h < b : h >= a && h < b;
    const limit = Array.isArray(H.setpoint) ? H.setpoint[(Math.floor(this.t / 24) % 365 + 365) % 365] : H.setpoint;
    return base.map((s, k) => {
      const o = H.openings[k]; if (o.kind !== 'window') return s;
      const T = this.Ta[o.a], warm = T > wx.To && T > limit && wx.To >= (H.min_out ?? limit);
      const shut = isNight && nt.close_without_screen && !s.screen && H.rooms[o.a].kind !== 'bathroom';
      const F = this._sunNow ? this._sunNow[o.face] : null, strong = F && o.shutter && F.dir + F.dif > (H.shutter_rule.W) && h >= (H.shutter_rule.hours[0]) && h < (H.shutter_rule.hours[1]);
      return { ...s, open: warm && !shut, shutter: !!(strong || (isNight && nt.shutters_down && o.shutter)) };
    });
  }

  /** Brings the house to time t (hours of the year): the days before, with the openings used as in the analysis. */
  spinUp(t, base, days = 8, dt = 1200) {
    this.t = t - days * 24;
    const steps = Math.round(days * 86400 / dt);
    for (let i = 0; i < steps; i++) {
      const wx = this.weather(this.t + dt / 7200); this._sunNow = this.sunOnFaces(this.t + dt / 7200, wx);
      this.step(dt, this.usual(base, wx), wx);
    }
    this.t = ((t % 8760) + 8760) % 8760;
  }
}

// ---------------------------------------------------------------- which openings to open and shut so that air passes through chosen rooms
/** Outdoor air that really renews the air of each room (m3/h, the "purging flow rate"): a pollutant let out at a steady rate in the room settles at a level, and this is the flow of clean air that
 *  explains it. Air that comes through another room counts for what it still has of outdoor air. */
export function freshAir(house, targets) {
  const { H, n, flows } = house, M = new Float64Array(n * n);
  H.openings.forEach((o, k) => { const f = flows[k]; M[o.a * n + o.a] += f.out; if (o.b >= 0) { M[o.b * n + o.a] -= f.out; M[o.b * n + o.b] += f.in; M[o.a * n + o.b] -= f.in; } });
  for (let i = 0; i < n; i++) M[i * n + i] += 1e-7;
  return targets.map(i => { const c = new Float64Array(n); c[i] = 1; return 3600 / 1.18 / solveLinear(M.slice(), c, n)[i]; });
}

/** The openings that make the most outdoor air pass through the target rooms, with the wind and the temperatures of this moment.
 *  opts.outer: doors to the outside may be opened; opts.screened: only windows with an insect screen on may be opened.
 *  The score is the sum of the logarithms of the air changes per hour, so no chosen room is forgotten for another. Air never comes into the house by the door of a bathroom (12 m3/h at most, what leaks round a shut one).
 *  -> {state, before, after (m3/h per target), action: per opening 'open' | 'shut' | 'any' (hardly matters: left as it is) | null (not a window or a door)} */
export function bestAir(house, state, wx, targets, opts = {}) {
  const { H } = house, h = house.clone(), vol = targets.map(i => H.rooms[i].area * H.rooms[i].h), bath = i => i >= 0 && H.rooms[i].kind === 'bathroom';
  const moves = [];
  H.openings.forEach((o, k) => { if ((o.kind === 'window' && (!opts.screened || state[k].screen)) || (o.kind === 'door' && (o.b >= 0 || opts.outer))) moves.push(k); });
  const base = state.map((s, k) => { const o = H.openings[k]; return (o.kind === 'window' || o.kind === 'door') && !moves.includes(k) ? { ...s, open: false } : { ...s, shutter: false }; });
  let runs = 0;
  const score = st => {
    runs++; h.solveAir(st, wx); if (!(h.err < 1e-3)) h.p.fill(0), h.solveAir(st, wx);
    const q = freshAir(h, targets); let s = 0; q.forEach((v, i) => { s += Math.log(Math.max(v / vol[i], 1e-3)); });
    H.openings.forEach((o, k) => { if (o.kind !== 'door' || o.b < 0 || bath(o.a) === bath(o.b)) return; const f = h.flows[k], back = bath(o.a) ? f.out : f.in; if (back > 0.004) s -= 100 + back; });
    return s;
  };
  const climb = st => {
    let best = score(st);
    for (let better = true; better;) {
      better = false;
      for (const k of moves) { st[k].open = !st[k].open; const s = score(st); if (s > best + 1e-4) { best = s; better = true; } else st[k].open = !st[k].open; }
      if (better) continue;
      pairs: for (let i = 0; i < moves.length; i++) for (let j = i + 1; j < moves.length; j++) {      // a way in and a way out only pay together
        const a = st[moves[i]], b = st[moves[j]]; a.open = !a.open; b.open = !b.open; const s = score(st);
        if (s > best + 1e-4) { best = s; better = true; break pairs; } a.open = !a.open; b.open = !b.open;
      }
    }
    return { st, best };
  };
  const from = f => base.map((s, k) => moves.includes(k) ? { ...s, open: f(k) } : { ...s });
  let seed = 7, top = null; const some = () => from(() => (seed = (seed * 16807) % 2147483647) % 2 === 0);      // the search climbs from several starting points, always the same ones, so it does not stop at the first hilltop
  for (const st of [from(() => true), from(k => state[k].open), from(() => false), some(), some(), some(), some(), ...(opts.starts || [])]) { const r = climb(copyState(st)); if (!top || r.best > top.best) top = r; }
  // the fewest things to do: whatever changes the result by less than 2 % per room stays as it is
  const st = top.st, slack = 0.02 * targets.length; let now = top.best;
  for (const k of moves) if (st[k].open !== state[k].open) { st[k].open = !st[k].open; const s = score(st); if (s >= top.best - 2.5 * slack && s >= now - slack) now = s; else st[k].open = !st[k].open; }
  const action = H.openings.map(o => o.kind === 'window' || o.kind === 'door' ? 'shut' : null);
  for (const k of moves) { const was = st[k].open; st[k].open = !was; const s = score(st); st[k].open = was; action[k] = Math.abs(s - now) < slack && st[k].open === state[k].open ? 'any' : was ? 'open' : 'shut'; }
  st.forEach((s, k) => { if (!s.open) s.shutter = state[k].shutter; });
  const air = s => { h.solveAir(s, wx); return freshAir(h, targets); };
  return { state: st, before: air(state), after: air(st), action, runs, score: top.best };
}

// ---------------------------------------------------------------- one set of conditions for everything: the same house, openings, hour and weather give the same numbers, whatever button was used
/** Real weather in the place of the typical year, for the days it covers. hourly: {time: ['2027-01-01T18:00', ...] local, temp, dew, cloud (%), wspd (m/s), wdir, dni, dhi (mean of the hour before)}.
 *  -> {wx, from, to}: weather like live.json's, and the stretch it covers in hours of the year (to may pass 8760). Hours with a hole keep the typical year. The sky as in tools/live_house.py (Clark and Allen, from dew point and clouds). */
export function realWeather(H, hourly) {
  const wx = Object.fromEntries(Object.entries(H.wx).map(([k, a]) => [k, Array.from(a)])); let from = null, to = null;
  hourly.time.forEach((s, j) => {
    const [d, h] = s.split('T'), [, mo, da] = d.split('-').map(Number); if (mo === 2 && da === 29) return;      // the year here has 365 days
    const t = Math.round((Date.UTC(2023, mo - 1, da) - Date.UTC(2023, 0, 1)) / 36e5) + +h.slice(0, 2), q = Object.fromEntries(['temp', 'dew', 'cloud', 'wspd', 'wdir', 'dni', 'dhi'].map(k => [k, hourly[k][j]]));
    if (!Object.values(q).every(Number.isFinite)) return;
    const i = (t + 8759) % 8760, dew = Math.min(q.dew, q.temp), n = clamp(q.cloud / 10, 0, 10), eps = (0.787 + 0.764 * Math.log((dew + 273.15) / 273.15)) * (1 + 0.0224 * n - 0.0035 * n ** 2 + 0.00028 * n ** 3);      // the reading of an hour is that of its end
    wx.temp[i] = q.temp; if (wx.dew) wx.dew[i] = dew; wx.tsky[i] = eps ** 0.25 * (q.temp + 273.15) - 273.15; wx.wspd[i] = q.wspd; wx.wdir[i] = q.wdir % 360; wx.dni[i] = q.dni; wx.dhi[i] = q.dhi;
    if (from === null) from = t; to = t < from ? t + 8760 : t;
  });
  return from === null ? null : { wx, from, to };
}
/** Is hour t of the year inside the stretch of real weather? */
export const covers = (real, t) => !!real && [t, t + 8760].some(x => x >= real.from && x <= real.to);
/** The house some hours from now with the openings left like this, in fixed steps: it does not depend on how long the page took. */
export function ahead(house, state, gear, hours, dt = 300) { const h = house.clone(); for (let i = Math.round(hours * 3600 / dt); i > 0; i--) h.step(dt, state, undefined, gear); return h; }
/** Fresh air of the rooms (m3/h) now, and the least and the most of it if the wind turns or changes a little: turn in degrees, change as a share. */
export function airRange(house, state, wx, targets, turn = 20, change = 0.2) {
  const h = house.clone(), at = (d, f) => { h.solveAir(state, { ...wx, dir: (wx.dir + d + 360) % 360, v: wx.v * f }); return freshAir(h, targets); };
  const now = at(0, 1), lo = [...now], hi = [...now];
  for (const d of [-turn, -turn / 2, 0, turn / 2, turn]) for (const f of [1 - change, 1, 1 + change]) at(d, f).forEach((q, i) => { lo[i] = Math.min(lo[i], q); hi[i] = Math.max(hi[i], q); });
  return { now, lo, hi };
}
