// The air of the 3D page: open and close doors, windows, insect screens and shutters, put people, a stove, a fan or an air conditioner in a room, and see where the air passes.
// live_solver.js calculates the air through every opening and the temperature of every room; live_air3d.js (in its own thread) what the air does inside each room.
// Here are the moving leaves, the arrows, the dots that follow that air, the touches on the openings and the text and controls that page.js puts on the screen.
// One set of conditions for everything: the same openings, hour and weather give the same numbers, whatever button was used. The clock only runs when somebody starts it.
import * as THREE from 'three';
import { LiveHouse, GEAR, initialState, copyState, noGear, openShare, shutterOf, bestAir, freshAir, realWeather, covers, ahead, airRange } from './live_solver.js';
import { RoomGrid, OutsideAir, solidsOf, windGrid, windOver } from './live_air3d.js';
import { ic } from './page.js';

const CALM = matchMedia('(prefers-reduced-motion: reduce)').matches, COARSE = matchMedia('(pointer: coarse)').matches;
const N_PART = CALM ? 400 : COARSE ? 800 : 1500, TAIL = 9, WALL = 0.15, RHO = 1.18;
const RATE = CALM ? 0.7 : 2;                       // the dots move this many times faster than the real air (stated in the text)

export function createLive(ctx, H) {
  const { scene, camera, renderer, meshes, zoneNames, roomOf, S, page, tags, box, m2t, srgb, cv } = ctx;
  const X = (en, pt) => ctx.X(en, pt), nf = ctx.nf, rn = ctx.rn;
  const nr = H.rooms.filter(r => !r.attic).length, rooms = H.rooms.slice(0, nr), roomIx = Object.fromEntries(rooms.map((r, i) => [r.room, i]));
  const OPS = H.openings.map((o, k) => ({ o, k })).filter(({ o }) => o.kind !== 'crack' && o.a < nr);
  const CTRL = OPS.filter(({ o }) => o.kind === 'window' || o.kind === 'door'), STUDY = initialState(H);
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  let on = false, main = null, ref = null, state = copyState(STUDY), gear = noGear(H), base = null, wx = null, hot = null, hotAt = -1, numbers = false, acc = 0, ran = 0, ver = 0, lastField = 0, spinning = 0, dirty = true;
  const tint = {};                                          // colours of the theme, read again on every refresh of the page
  const colours = () => { for (const [k, v] of Object.entries({ in: '--airin', out: '--airout', mid: '--airmid', acc: '--acc', dot: '--mut' })) tint[k] = new THREE.Color(cv(v)); tint.blue = tint.in.clone().convertLinearToSRGB(); tint.gray = tint.dot.clone().convertLinearToSRGB(); };

  // ------------------------------------------------------------ names
  const SIDES = [['north', 'norte'], ['north-east', 'nordeste'], ['east', 'leste'], ['south-east', 'sudeste'], ['south', 'sul'], ['south-west', 'sudoeste'], ['west', 'oeste'], ['north-west', 'noroeste']];
  const sideOf = o => SIDES[Math.round((Math.atan2(-o.n[0], -o.n[1]) * 180 / Math.PI + 360) % 360 / 45) % 8];
  const twin = new Map();                                  // windows of the same room and side get a number; the only window of a room needs neither side nor number
  for (const { o } of CTRL) if (o.kind === 'window') { const mates = CTRL.filter(c => c.o.kind === 'window' && c.o.a === o.a).map(c => c.o), same = mates.filter(m => sideOf(m) === sideOf(o)); twin.set(o, [mates.length > 1, same.length > 1 ? same.indexOf(o) + 1 : 0]); }
  const place = o => { if (o.kind !== 'window') return ''; const [side, no] = twin.get(o); return side ? `${X(...sideOf(o))}${no ? ' ' + no : ''}` : ''; };
  const where = o => o.b < 0 ? (o.kind === 'door' ? X(`${rn(H.rooms[o.a].room)} and outside`, `${rn(H.rooms[o.a].room)} e lá fora`) : rn(H.rooms[o.a].room)) : `${rn(H.rooms[o.a].room)}${X(' and ', ' e ')}${low(rn(H.rooms[o.b].room))}`;
  const low = s => s.charAt(0).toLowerCase() + s.slice(1);
  const fullName = o => `${o.kind === 'door' ? X('Door', 'Porta') : X('Window', 'Janela')}: ${where(o)}${place(o) ? ` (${place(o)})` : ''}`;
  const m3h = kg => kg / 1.18 * 3600;

  // ------------------------------------------------------------ leaves, screens, shutters
  const canvasTex = (w, h, draw, rx, ry) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const items = CTRL.map(({ o, k }) => {
    const cand = meshes.filter(e => e.el.n === o.el && (e.el.c === 'IfcWindow' || e.el.c === 'IfcDoor'));
    const mid = e => { const v = e.el.v, m = [0, 1, 2].map(a => { let lo = 1e9, hi = -1e9; for (let i = a; i < v.length; i += 3) { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]); } return (lo + hi) / 2; }); return m; };
    const dist = e => { const m = mid(e); return Math.hypot(m[0] - o.c[0], m[1] - o.c[1]); };
    const src = cand.sort((a, b) => dist(a) - dist(b))[0] || null;
    const t = [-o.n[1], o.n[0]], v = src ? src.el.v : null, ext = f => { let lo = 1e9, hi = -1e9; for (let i = 0; i < v.length; i += 3) { const q = f(v[i], v[i + 1], v[i + 2]); lo = Math.min(lo, q); hi = Math.max(hi, q); } return [lo, hi]; };
    const [a0, a1] = v ? ext((x, y) => x * t[0] + y * t[1]) : [o.c[0] * t[0] + o.c[1] * t[1] - o.w / 2, o.c[0] * t[0] + o.c[1] * t[1] + o.w / 2];
    const [n0, n1] = v ? ext((x, y) => x * o.n[0] + y * o.n[1]) : [0, 0].map(() => o.c[0] * o.n[0] + o.c[1] * o.n[1] + WALL / 2), [z0, z1] = v ? ext((x, y, z) => z) : o.z;
    const w = a1 - a0, h = z1 - z0, a = (a0 + a1) / 2, nn = (n0 + n1) / 2, g = new THREE.Group();
    g.matrixAutoUpdate = false;                            // local axes: x along the wall, y up, z out of the room
    g.matrix.makeBasis(m2t(t[0], t[1], 0), new THREE.Vector3(0, 1, 0), m2t(o.n[0], o.n[1], 0)).setPosition(m2t(t[0] * a + o.n[0] * nn, t[1] * a + o.n[1] * nn, z0));
    group.add(g);
    const it = { o, k, src, g, w, h, cur: { open: 0, screen: 0, shutter: 0 } };
    const box = (bw, bh, bd, mat, edge) => { const b = new THREE.BoxGeometry(bw, bh, bd), m = new THREE.Mesh(b, mat); m.castShadow = !mat.transparent; if (edge) m.add(new THREE.LineSegments(new THREE.EdgesGeometry(b), new THREE.LineBasicMaterial({ color: edge }))); return m; };
    if (o.kind === 'door') {
      const c = src ? src.el.col : [0.45, 0.24, 0.1], leaf = box(w, h, 0.045, new THREE.MeshStandardMaterial({ color: srgb(...c), roughness: 0.8 }), 0x2a1a0c);
      it.hinge = new THREE.Group(); it.hinge.position.set(-w / 2, 0, 0); leaf.position.set(w / 2, h / 2, 0); it.hinge.add(leaf); g.add(it.hinge);
    } else {
      const glass = () => new THREE.MeshStandardMaterial({ color: srgb(0.55, 0.78, 0.95), transparent: true, opacity: 0.34, roughness: 0.2, depthWrite: false, side: THREE.DoubleSide });
      it.tilt = /BASCUL|PIVOT|MAXIM/.test(o.type);
      if (it.tilt) { it.hinge = new THREE.Group(); it.hinge.position.set(0, h / 2, 0); it.hinge.add(box(w, h, 0.03, glass(), 0xe8eef6)); g.add(it.hinge); }
      else { const l1 = box(w / 2, h, 0.025, glass(), 0xe8eef6), l2 = box(w / 2, h, 0.025, glass(), 0xe8eef6); l1.position.set(-w / 4, h / 2, -0.02); l2.position.set(w / 4, h / 2, 0.02); g.add(l1, l2); it.slide = l2; }
      const mesh = canvasTex(32, 32, (c, W, Q) => { c.clearRect(0, 0, W, Q); c.strokeStyle = 'rgba(20,24,30,.85)'; c.lineWidth = 3; c.strokeRect(0, 0, W, Q); c.beginPath(); c.moveTo(16, 0); c.lineTo(16, 32); c.moveTo(0, 16); c.lineTo(32, 16); c.stroke(); }, w * 14, h * 14);
      it.screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: mesh, transparent: true, side: THREE.DoubleSide, depthWrite: false })); it.screen.position.set(0, h / 2, 0.07); g.add(it.screen);
      const dark = !/light|medium/.test(o.shutter || H.default_shutter), wood = /^wood/.test(o.shutter || H.default_shutter), base = wood ? [96, 62, 36] : dark ? [38, 40, 46] : [176, 180, 186];
      const slats = canvasTex(8, 32, (c, W, Q) => { c.fillStyle = `rgb(${base})`; c.fillRect(0, 0, W, Q); c.fillStyle = 'rgba(0,0,0,.45)'; c.fillRect(0, 0, W, 5); c.fillStyle = 'rgba(255,255,255,.22)'; c.fillRect(0, 7, W, 4); }, 1, h * 16);
      it.shutter = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, h, 0.03).translate(0, -h / 2, 0), new THREE.MeshStandardMaterial({ map: slats, roughness: 0.7 })); it.shutter.position.set(0, h, 0.12); it.shutter.castShadow = true; g.add(it.shutter);
    }
    it.proxy = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.5), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthTest: false, depthWrite: false })); it.proxy.position.set(0, h / 2, 0); it.proxy.userData.it = it; it.proxy.renderOrder = 13; g.add(it.proxy);      // what is touched; coloured under the mouse
    it.frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, 0.35)), new THREE.LineBasicMaterial({ depthTest: false, transparent: true })); it.frame.position.copy(it.proxy.position); it.frame.renderOrder = 14; g.add(it.frame);
    it.mark = new THREE.Mesh(it.proxy.geometry, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6, depthTest: false })); it.mark.position.copy(it.proxy.position); it.mark.visible = false; it.mark.renderOrder = 13; g.add(it.mark);      // the advice: green to open, red to shut
    return it;
  });
  const ease = (a, b, dt) => { if (CALM) return b; const d = b - a, s = dt * 2.2; return Math.abs(d) <= s ? b : a + Math.sign(d) * s; };
  function moveLeaves(dt) {
    let moved = false;
    for (const it of items) {
      const s = state[it.k], c = it.cur; if (c.open !== (s.open ? 1 : 0) || c.screen !== (s.screen ? 1 : 0) || c.shutter !== (s.shutter ? 1 : 0)) moved = true; c.open = ease(c.open, s.open ? 1 : 0, dt); c.screen = ease(c.screen, s.screen ? 1 : 0, dt); c.shutter = ease(c.shutter, s.shutter ? 1 : 0, dt);
      if (it.o.kind === 'door') it.hinge.rotation.y = c.open * 1.48;                      // the leaf turns into the first room of the door
      else {
        if (it.tilt) it.hinge.rotation.x = c.open * 0.65; else it.slide.position.x = it.w / 4 - c.open * it.w / 2 * 0.94;
        it.screen.visible = c.screen > 0.02; it.screen.material.opacity = c.screen * 0.75;
        it.shutter.visible = c.shutter > 0.01; it.shutter.scale.y = Math.max(c.shutter, 0.01);
      }
    }
    return moved;
  }

  // ------------------------------------------------------------ arrows with the air of each opening: the larger, the more air
  const SHAPE = new THREE.ShapeGeometry((() => { const s = new THREE.Shape(); s.moveTo(-0.34, -0.42); s.lineTo(0, 0.42); s.lineTo(0.34, -0.42); s.lineTo(0, -0.2); s.closePath(); return s; })()).rotateX(Math.PI / 2);
  const arrows = OPS.map(({ o, k }) => {
    const dir = m2t(o.n[0], o.n[1], 0).normalize(), yaw = Math.atan2(dir.x, dir.z), at = m2t(o.c[0], o.c[1], H.rooms[o.a].z0 + 2.9);
    const list = [0, 1, 2].map(() => { const a = new THREE.Mesh(SHAPE, new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, side: THREE.DoubleSide })); a.renderOrder = 16; group.add(a); return a; });
    const num = tags.mark('', at.clone().setY(at.y + 0.3), 'fl_'); num.visible = false;
    return { o, k, dir, yaw, at, list, num };
  });
  /** What passes through an opening: m3/h from the first side to the second, back, the most of the two, and whether it goes both ways. */
  const flowOf = k => { const f = main.flows[k], out = m3h(f.out), into = m3h(f.in), q = Math.max(out, into); return { out, into, q, two: q >= 5 && Math.min(out, into) > 0.35 * q, sign: out >= into ? 1 : -1 }; };
  function blow(now) {
    for (const r of arrows) {
      const f = flowOf(r.k), show = f.q >= 5, size = Math.min(1.9, Math.max(0.55, 0.55 + Math.sqrt(f.q) / 14));
      r.list.forEach((a, i) => {
        a.visible = show; if (!show) return; const s = f.two && i === 2 ? -f.sign : f.sign, u = CALM ? (i + 0.5) / 3 : (now / 1400 + i / 3) % 1;
        a.position.copy(r.at).addScaledVector(r.dir, (u - 0.5) * 3.4 * s); a.rotation.y = r.yaw + (s > 0 ? 0 : Math.PI); a.scale.setScalar(size);
        a.material.opacity = 0.25 + 0.75 * Math.sin(u * Math.PI); a.material.color.copy(r.o.b >= 0 ? tint.mid : s < 0 ? tint.in : tint.out);
      });
    }
  }
  function writeNumbers() {
    for (const r of arrows) { const f = on && flowOf(r.k); r.num.visible = on && numbers && f.q >= 5 && !ctx.inRoom(); if (!r.num.visible) continue; r.num.set(`${nf(round(f.q))} m³/h`); r.num.e.className = `tagm fl_ ${r.o.b >= 0 ? '' : f.sign > 0 ? 'out' : 'in'}`; }
    tags.touch();
  }
  const round = q => q < 100 ? Math.round(q) : Math.round(q / 10) * 10;

  // ------------------------------------------------------------ particles
  const FURNITURE = new Set(['IfcFurniture', 'IfcSanitaryTerminal', 'IfcElectricAppliance', 'IfcSystemFurnitureElement']), solids = solidsOf(meshes.filter(e => FURNITURE.has(e.el.c)).map(e => e.el));
  rooms.forEach((r, i) => { r.solids = solids; r.doors = OPS.filter(({ o }) => o.a === i || o.b === i).map(({ o }) => o.c); });
  const outline = rooms.map((r, i) => ({ poly: r.poly, z: [r.z0, r.z0 + r.h + (H.rooms[nr + i]?.h || 0)] })), yardSolids = solidsOf(meshes.filter(e => ctx.around.has(e.el.n)).map(e => e.el)), ownWind = !H.windField; let yard = ownWind ? new OutsideAir(outline, yardSolids).g : windGrid(H.windField, outline), yardAir = null, blown = [NaN, 0];
  const grids = rooms.map(r => new RoomGrid(r)), portsOf = rooms.map((r, i) => OPS.filter(({ o }) => o.a === i || o.b === i).map(({ o, k }) => ({ o, k, side: o.a === i ? 1 : -1 })));
  let air = grids.map(g => new Float32Array(4 * g.n)), worker = null, airMs = 0, airRuns = 0;
  function startAir() {
    worker = new Worker(new URL('./live_air3d.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { if (data.yard) { yardAir = data.yard; return; } air = data.fields; airMs = data.ms; airRuns++; }; worker.onerror = e => console.warn('air thread', e.message);
    if (ownWind) worker.postMessage({ yard: { outline, solids: yardSolids } });
    worker.postMessage({ rate: RATE, init: rooms.map((room, i) => ({ room, T: main.Ta[i], ports: portsOf[i].map(({ o, k, side }) => ({ k, c: o.c, n: o.n.map(v => v * side), w: o.w, z: o.z })) })) });
  }
  function feedAir() {                                     // what the thread needs to know: the flow of every opening of every room, and what heats the air
    if (!ownWind && !(Math.abs(blown[0] - wx.v) < 0.05 && Math.abs(blown[1] - wx.dir) < 1)) { blown = [wx.v, wx.dir]; yardAir = windOver(yard, ...blown); }
    worker.postMessage({ wind: [wx.v, [Math.sin(wx.dir * Math.PI / 180), Math.cos(wx.dir * Math.PI / 180)]], set: rooms.map((r, i) => ({ mean: main.Ta[i], surf: main.faces(i), gear: { people: gear[i].people, stove: gear[i].stove, device: gear[i].device, fan: gear[i].fan, cooling: main.cooling?.[i] || 0 },
      flows: Object.fromEntries(portsOf[i].map(({ o, k, side }) => [k, { strips: Array.from(main.flows[k].strips, m => m * side / RHO), share: o.kind === 'window' ? Math.max(openShare(H, o, state[k], true), 0.05) : 1, Tin: side < 0 ? main.Ta[o.a] : o.b < 0 ? wx.To : main.Ta[o.b] }])) })) });
  }
  const V = [0, 0, 0, 25];
  function airAt(i, x, y, z) {                             // speed and temperature of the air at a point of room i
    const g = i < 0 ? yard : grids[i], f = i < 0 ? yardAir : air[i], c = g.at(x, y); if (c < 0 || !g.free[g.level(z) * g.n2 + c]) return null;
    const [lu, lv] = g.toLocal(x, y), a = (lu - g.u0) / g.du - 0.5, b = (lv - g.v0) / g.dv - 0.5, h = Math.min(g.nw - 1.001, Math.max(0, (z - g.r.z0) / g.dw - 0.5)), i0 = Math.floor(a), j0 = Math.floor(b), k0 = Math.floor(h); V[0] = V[1] = V[2] = 0;
    for (let q = 0; q < 8; q++) { const di = q & 1, dj = q >> 1 & 1, dk = q >> 2; if (!g.is(i0 + di, j0 + dj, k0 + dk)) continue; const w = (di ? a - i0 : 1 - a + i0) * (dj ? b - j0 : 1 - b + j0) * (dk ? h - k0 : 1 - h + k0), n = 4 * ((k0 + dk) * g.n2 + (j0 + dj) * g.nu + i0 + di); V[0] += w * f[n]; V[1] += w * f[n + 1]; V[2] += w * f[n + 2]; }
    V[3] = i < 0 ? wx.To : f[4 * (g.level(z) * g.n2 + c) + 3] || main.Ta[i]; return V;
  }
  const P = Array.from({ length: N_PART }, () => ({ mode: 0, zone: 0, x: 0, y: 0, z: 1, vx: 0, vy: 0, life: 0, age: 0, T: 24, hx: new Float32Array(3 * TAIL), k: 0, dir: 1, prog: 0 }));
  const pos = new Float32Array(N_PART * TAIL * 3), col = new Float32Array(N_PART * TAIL * 4), siz = new Float32Array(N_PART * TAIL), pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); pg.setAttribute('rgba', new THREE.BufferAttribute(col, 4)); pg.setAttribute('size', new THREE.BufferAttribute(siz, 1));
  const pmat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { px: { value: 600 } },
    vertexShader: 'attribute vec4 rgba; attribute float size; varying vec4 c; uniform float px; void main(){ c = rgba; vec4 m = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * m; gl_PointSize = clamp(size * px / -m.z, 1.5, 26.); }',
    fragmentShader: 'varying vec4 c; void main(){ float r = length(gl_PointCoord - .5); if (r > .5) discard; gl_FragColor = vec4(c.rgb, c.a * smoothstep(.5, .2, r)); }' });
  const cloud = new THREE.Points(pg, pmat); cloud.frustumCulled = false; cloud.renderOrder = 15; group.add(cloud);
  const seen = v => Math.min(4, Math.abs(v) * RATE) * Math.sign(v);
  const stripFlow = (o, f, z) => { const n = f.strips.length, i = Math.min(n - 1, Math.max(0, Math.floor((z - o.z[0]) / (o.z[1] - o.z[0]) * n))); return f.strips[i]; };
  const openVel = (o, k, m) => Math.abs(m) / RHO * main.flows[k].strips.length / Math.max(0.02, o.w * (o.z[1] - o.z[0]) * Math.max(openShare(H, o, state[k]), 0.03));
  function spawn(p, first) {
    p.age = 0; p.life = 6 + Math.random() * 14;
    if (yardAir && Math.random() < 0.22) {                 // the wind around the house
      const q = yard.air[Math.floor(Math.random() * yard.air.length)], [x, y] = yard.centre(q % yard.n2), z = yard.r.z0 + (Math.floor(q / yard.n2) + Math.random()) * yard.dw;
      if (z < yard.r.z0 + yard.r.h - 1) { p.mode = 2; p.fresh = true; p.x = x; p.y = y; p.z = z; p.T = wx.To; for (let h = 0; h < TAIL; h++) { p.hx[3 * h] = x; p.hx[3 * h + 1] = y; p.hx[3 * h + 2] = z; } return; }
    }
    let sum = 0; const inlets = [];
    if (Math.random() < 0.6 && !first) for (const { o, k } of OPS) if (o.b < 0) main.flows[k].strips.forEach((m, s) => { if (m < -2e-4) { sum += Math.sqrt(-m); inlets.push([sum, o, k, s]); } });
    if (inlets.length) {
      const u = Math.random() * sum, [, o, k, s] = inlets.find(q => q[0] >= u), dz = (o.z[1] - o.z[0]) / main.flows[k].strips.length, a = (Math.random() - 0.5) * o.w * 0.8;
      p.mode = 1; p.fresh = true; p.k = k; p.dir = -1; p.zone = o.a; p.prog = -1.9; p.z = o.z[0] + dz * (s + Math.random()); p.ox = o.c[0] - o.n[1] * a; p.oy = o.c[1] + o.n[0] * a; p.T = wx.To; p.q = openVel(o, k, main.flows[k].strips[s]);
      p.x = p.ox + o.n[0] * 1.9; p.y = p.oy + o.n[1] * 1.9;
    } else {
      let v = Math.random() * vol[nr - 1]; const i = vol.findIndex(q => q >= v), F = grids[i], c = F.cells[Math.floor(Math.random() * F.cells.length)], [x, y] = F.centre(c);
      p.mode = 0; p.fresh = false; p.zone = i; p.x = x + (Math.random() - 0.5) * 0.2; p.y = y + (Math.random() - 0.5) * 0.2; p.z = rooms[i].z0 + 0.15 + Math.random() * (rooms[i].h - 0.3); if (!F.airAt(p.x, p.y, p.z)) p.z = rooms[i].z0 + rooms[i].h - 0.15; p.T = main.Ta[i]; p.vx = p.vy = 0;
    }
    for (let h = 0; h < TAIL; h++) { p.hx[3 * h] = p.x; p.hx[3 * h + 1] = p.y; p.hx[3 * h + 2] = p.z; }
  }
  const vol = []; rooms.reduce((a, r) => (vol.push(a + r.area * r.h), a + r.area * r.h), 0);
  function moveParticles(dt) {
    pmat.uniforms.px.value = renderer.domElement.height * (camera.view?.enabled ? camera.view.fullHeight / camera.view.height : 1) / (2 * Math.tan(camera.fov * Math.PI / 360));
    const wind = [Math.sin(wx.dir * Math.PI / 180), Math.cos(wx.dir * Math.PI / 180)];                    // where the wind goes, model frame (x west, y south)
    for (let i = 0; i < N_PART; i++) {
      const p = P[i]; p.age += dt; let speedNow = 0, fade = Math.min(1, p.age * 2, (p.life - p.age) * 1.5);
      if (p.age >= p.life) { spawn(p); continue; }
      if (p.mode === 2) {
        const u = airAt(-1, p.x, p.y, p.z); if (!u) { spawn(p); continue; }
        speedNow = Math.hypot(u[0], u[1], u[2]); p.x += u[0] * RATE * dt; p.y += u[1] * RATE * dt; p.z += u[2] * RATE * dt; fade *= 0.4;
      } else if (p.mode === 1) {                                  // through an opening: from outside (or the next room) to the other side
        const o = H.openings[p.k], v = Math.max(0.4, seen(p.q)); speedNow = p.q; p.prog += v * dt;
        if (o.b < 0 && p.dir < 0) {                        // coming in
          const d = Math.max(0, -p.prog), bend = d * d * 0.12;
          p.x = p.ox + o.n[0] * d - wind[0] * bend; p.y = p.oy + o.n[1] * d - wind[1] * bend;
          if (p.prog >= 0) { p.x = p.ox - o.n[0] * 0.12; p.y = p.oy - o.n[1] * 0.12; p.mode = 0; p.zone = o.a; p.vx = -o.n[0] * v; p.vy = -o.n[1] * v; }
        } else if (o.b < 0) {                              // going out, carried away by the wind
          p.x += (o.n[0] * v + wind[0] * p.prog * 0.8) * dt; p.y += (o.n[1] * v + wind[1] * p.prog * 0.8) * dt; p.z += 0.15 * dt;
          if (yardAir && p.prog > 0.8 && airAt(-1, p.x, p.y, p.z)) { p.mode = 2; p.T += (wx.To - p.T) * 0.5; } else { fade = Math.min(fade, 1 - p.prog / 2.2); if (p.prog > 2.2) { spawn(p); continue; } }
        } else {                                           // to the next room
          p.x += o.n[0] * p.dir * v * dt; p.y += o.n[1] * p.dir * v * dt;
          const z = p.dir > 0 ? o.b : o.a;
          if (z < nr && grids[z].at(p.x, p.y) >= 0) { p.mode = 0; p.zone = z; p.vx = o.n[0] * p.dir * v; p.vy = o.n[1] * p.dir * v; } else if (p.prog > 0.8) { spawn(p); continue; }
        }
      } else {
        const F = grids[p.zone], r = rooms[p.zone], u = airAt(p.zone, p.x, p.y, p.z);
        if (!u) { spawn(p); continue; }
        speedNow = Math.hypot(u[0], u[1], u[2]); const mixIn = Math.min(1, dt * 8); p.vx += (u[0] * RATE - p.vx) * mixIn; p.vy += (u[1] * RATE - p.vy) * mixIn;
        const z1 = Math.min(r.z0 + r.h - 0.06, Math.max(r.z0 + 0.06, p.z + (u[2] * RATE + (Math.random() - 0.5) * 0.06) * dt)); if (F.airAt(p.x, p.y, z1)) p.z = z1; p.T += (u[3] - p.T) * Math.min(1, dt * 4);
        const x = p.x + p.vx * dt, y = p.y + p.vy * dt;
        if (F.airAt(x, y, p.z)) { p.x = x; p.y = y; }
        else {
          let gone = false;
          for (const { k: kk, side } of portsOf[p.zone]) {
            const o = H.openings[kk], off = side > 0 ? 0 : WALL, dx = x - o.c[0] - o.n[0] * off, dy = y - o.c[1] - o.n[1] * off;
            if (Math.abs(-dx * o.n[1] + dy * o.n[0]) > o.w / 2 + 0.1 || Math.abs(dx * o.n[0] + dy * o.n[1]) > 0.4) continue;
            const z = Math.min(o.z[1] - 0.05, Math.max(o.z[0] + 0.05, p.z)), m = stripFlow(o, main.flows[kk], z) * side;
            if (m > 2e-4) { p.mode = 1; p.k = kk; p.dir = side; p.prog = 0; p.z = z; p.q = openVel(o, kk, m); gone = true; break; }
          }
          if (!gone) { if (F.airAt(x, p.y, p.z)) { p.x = x; p.vy = 0; } else if (F.airAt(p.x, y, p.z)) { p.y = y; p.vx = 0; } else { p.vx *= -0.3; p.vy *= -0.3; } }
        }
      }
      // tail
      p.tick = (p.tick || 0) + dt; if (p.tick > 0.045) { p.tick = 0; p.hx.copyWithin(3, 0, 3 * (TAIL - 1)); }
      p.hx[0] = p.x; p.hx[1] = p.y; p.hx[2] = p.z;
      const c = p.fresh ? tint.blue : tint.gray, a = fade * Math.min(1, 0.35 + 1.8 * Math.sqrt(speedNow)) * (p.fresh ? 1 : 0.5);
      for (let h = 0; h < TAIL; h++) {
        const j = i * TAIL + h; pos[3 * j] = p.hx[3 * h]; pos[3 * j + 1] = p.hx[3 * h + 2]; pos[3 * j + 2] = -p.hx[3 * h + 1];
        col[4 * j] = c.r; col[4 * j + 1] = c.g; col[4 * j + 2] = c.b; col[4 * j + 3] = Math.max(0, a * (1 - h / TAIL)); siz[j] = 0.13 * (1 - 0.7 * h / TAIL);
      }
    }
    for (const n of ['position', 'rgba', 'size']) pg.getAttribute(n).needsUpdate = true;
  }

  // ------------------------------------------------------------ the conditions: openings, hour and weather. Typical year, weather of now (forecast or airport), or a wind set by hand
  const TYPICAL = H.wx, KPA = H.patm, DIRS = 8;
  const cond = { kind: 'clock', real: null, v: 3, dir: 0, info: null, note: '', asked: 0 };
  const clockT = () => (Math.floor(S.doy) - 1) * 24 + S.hour, wrap = d => Math.abs((d % 8760 + 8760 + 4380) % 8760 - 4380);
  const heldWind = () => cond.kind === 'own' ? { v: cond.v, dir: cond.dir } : null;
  /** The weather of this moment. In the typical year it is the one of the whole hour, the same that the other questions show. */
  const weatherNow = () => cond.real ? main.weather(main.t) : main.weather(Math.floor(main.t + 1e-6) + 1);
  function solve() { wx = weatherNow(); main.solveAir(state, wx); ver++; dirty = true; }
  function typical() { const was = cond.real; cond.real = null; cond.info = null; H.wx = TYPICAL; H.patm = KPA; if (cond.kind !== 'own') cond.kind = 'clock'; return !!was; }
  function leftDays(t) {                                   // outside the days of real weather there is only the typical year: said, not done in silence
    if (!cond.real || covers(cond.real, t)) return; typical(); page.toast(X('The real weather covers only the last days: back to the typical year.', 'O tempo real só cobre os últimos dias: de volta ao ano típico.'), 6000);
  }
  function restart() {                                     // the days before are run again with the house of the study, so that the numbers depend only on the openings, the hour and the weather
    clearTimeout(spinning); spinning = 0; const t = clockT(); leftDays(t); forget();
    main = new LiveHouse(H); main.spinUp(t, STUDY); ref = main.clone(); main.hold = heldWind(); acc = 0; ran = 0; solve();
  }
  /** Runs the clock: hours of it. Steps of at most 10 minutes. */
  function run(hours) {
    const n = Math.max(1, Math.ceil(hours * 6 - 1e-9)), dt = hours * 3600 / n; if (changedN() || main.hold || gear.some(busy)) ran += hours;
    for (let i = 0; i < n; i++) { main.step(dt, state, undefined, gear); ref.step(dt, STUDY); } main.t %= 8760; ref.t = main.t; leftDays(main.t); if (pass.plan) forget(); solve();
  }
  function advance(dt) {
    if (S.play === 'year') { acc += dt * S.speed * 0.6; if (acc < 1) return false; const d = Math.min(3, Math.floor(acc)); acc = 0; run(24 * d); }      // whole days at the same hour: day and night would flash on the screen
    else { acc += dt * S.speed * 0.6; if (acc < 0.02) return false; run(Math.min(acc, 1)); acc = 0; }
    clockTo(); return true;
  }
  const clockTo = () => { S.doy = Math.floor(main.t / 24 + 1e-9) + 1; S.hour = Math.max(0, main.t - (S.doy - 1) * 24); };
  const busy = g => g.people || g.stove || g.device || g.fan || g.ac, differs = k => ['open', 'screen', 'shutter'].some(q => state[k][q] !== STUDY[k][q]), changedN = () => CTRL.filter(c => differs(c.k)).length;
  /** Temperature of a room. In the typical year: the one of the study, plus what the changed openings, wind or machines did while the clock ran. In the real weather there is no study: the one calculated here. */
  function tempOf(room) {
    const i = roomIx[room], r = page.byRoom(room); if (!main) return r ? page.tempAt(r) : null; if (i === undefined) return r ? page.tempAt(r) : wx.To;
    const T = main.feels(i, gear); return cond.real || !r ? T : page.tempAt(r) + T - ref.feels(i);
  }

  // where the house is: the position of the project, or a more exact one that stays in this browser (it is not written in the analysis nor in the public page)
  const PLACE = `house3d.place.${H.lat},${H.lon}`, km = (a, b, c, d) => 111.2 * Math.hypot(a - c, (b - d) * Math.cos((a + c) / 2 * Math.PI / 180));
  const homeAt = () => { try { const [a, b] = JSON.parse(localStorage.getItem(PLACE)); if (Number.isFinite(a) && Number.isFinite(b)) return { lat: a, lon: b, mine: true }; } catch { /* none kept, or no storage */ } return { lat: H.lat, lon: H.lon, mine: false }; };
  const placeTip = () => X('Write latitude and longitude, for example -23.4205, -51.9331.', 'Escreva latitude e longitude, por exemplo -23.4205, -51.9331.');
  function note(t) { cond.note = t; page.render(); }
  function setPlace(lat, lon) {
    const far = km(lat, lon, H.lat, H.lon);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || !(far <= 60)) return note(Number.isFinite(far) ? X(`That is ${nf(far)} km from the place of this project: position not changed.`, `Isso fica a ${nf(far)} km do local deste projeto: posição não alterada.`) : placeTip());
    try { localStorage.setItem(PLACE, JSON.stringify([lat, lon])); } catch { /* used only until the page is closed */ } return setWind('now');
  }
  function findMe() {
    note(X('Asking this device where it is…', 'Perguntando a posição a este aparelho…'));
    const no = () => note(X('This device did not give its position. Copy the coordinates from a map and paste them above.', 'Este aparelho não informou a posição. Copie as coordenadas de um mapa e cole acima.'));
    if (!navigator.geolocation) return no();
    navigator.geolocation.getCurrentPosition(({ coords: c }) => { if (c.accuracy > 1500) return no(); setPlace(+c.latitude.toFixed(5), +c.longitude.toFixed(5)); }, no, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
  }
  const ask = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
  const FIELDS = { temp: 'temperature_2m', dew: 'dew_point_2m', cloud: 'cloud_cover', wspd: 'wind_speed_10m', wdir: 'wind_direction_10m', dni: 'direct_normal_irradiance', dhi: 'diffuse_radiation' };
  /** The weather of the last days and of today, hour by hour, at the position of the house (Open-Meteo). */
  async function forecast() {
    const { lat, lon } = homeAt(), r = await ask(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=surface_pressure&hourly=${Object.values(FIELDS).join()}&past_days=8&forecast_days=2&wind_speed_unit=ms&timezone=auto`), h = r.hourly;
    const real = realWeather(H, { time: h.time, ...Object.fromEntries(Object.entries(FIELDS).map(([k, n]) => [k, h[n]])) }); if (!real || !r.current?.time) return null;
    return { real, p: r.current.surface_pressure, local: r.current.time, grid: km(lat, lon, r.latitude, r.longitude) };
  }
  async function measured() {                              // the last reading of the nearest airport; only the country leaves the computer, the nearest one is found here
    const { lat, lon } = homeAt(), all = (await ask(`https://mesonet.agron.iastate.edu/api/1/currents.json?networkclass=ASOS&country=${ctx.country}`)).data, fresh = s => Date.now() - Date.parse(s.utc_valid) < 3 * 36e5;
    const s = all.filter(q => Number.isFinite(q.sknt) && (Number.isFinite(q.drct) || q.sknt === 0) && Number.isFinite(q.tmpf) && fresh(q)).map(q => ({ ...q, far: km(lat, lon, q.lat, q.lon) })).sort((p, q) => p.far - q.far)[0];
    if (!s || s.far > 60) return null;
    return { T: (s.tmpf - 32) / 1.8, v: s.sknt * 0.514444, dir: s.drct ?? 0, local: s.local_valid.slice(0, 16), station: `${s.name} (${s.station})` };
  }
  const hourOfYear = local => { const [d, h] = local.split('T'), [, mo, da] = d.split('-').map(Number), [hh, mm] = h.split(':').map(Number); return (Math.min(365, Math.round((Date.UTC(2023, mo - 1, da) - Date.UTC(2023, 0, 1)) / 864e5) + 1) - 1) * 24 + hh + mm / 60; };
  /** Chooses the weather: 'clock' typical year, 'now' forecast for now, 'station' the nearest airport, 'own' the wind set by hand. */
  async function setWind(kind) {
    const mine = ++cond.asked; forget();
    if (kind !== 'now' && kind !== 'station') { const was = cond.real; typical(); cond.kind = kind; cond.note = ''; if (was) restart(); else if (main) { main.hold = heldWind(); solve(); } return done(); }
    note(X('Asking for the weather of now…', 'Buscando o tempo de agora…'));
    let q = null, s = null, why = X('The service did not answer.', 'O serviço não respondeu.');
    try {
      [q, s] = await Promise.all([forecast().catch(e => { if (kind === 'now') throw e; return null; }), kind === 'station' ? measured() : null]);
      if (kind === 'station') {                            // the reading of the airport takes the place of the two hours around it
        if (!s) { q = null; why = X('No airport within 60 km measured the wind in the last 3 hours.', 'Nenhum aeroporto a até 60 km mediu o vento nas últimas 3 horas.'); }
        else if (![s.T, s.v, s.dir].every(Number.isFinite)) q = null;
        else {
          const t = hourOfYear(s.local), w = q?.real.wx || Object.fromEntries(Object.entries(TYPICAL).map(([k, a]) => [k, Array.from(a)])), i = (Math.floor(t - 1) + 8760) % 8760;
          for (const j of [i, (i + 1) % 8760]) { w.tsky[j] += s.T - w.temp[j]; w.temp[j] = s.T; w.wspd[j] = s.v; w.wdir[j] = s.dir % 360; if (w.dew) w.dew[j] = Math.min(w.dew[j], s.T); }
          q = { real: { wx: w, from: q?.real.from ?? t - 1, to: q?.real.to ?? t + 1 }, p: q?.p ?? KPA / 100, grid: q?.grid, local: s.local, station: s.station, far: s.far };
        }
      }
    } catch (e) { console.warn('weather of now', e); q = null; }
    if (mine !== cond.asked) return;                       // something else was chosen meanwhile
    if (!q) { const was = typical(); cond.kind = 'clock'; if (was) restart(); else if (main) { main.hold = null; solve(); } cond.note = `${why} ${X('Using the typical year.', 'Usando o ano típico.')}`; page.toast(cond.note, 6000); return done(); }
    cond.kind = kind; cond.real = q.real; cond.note = ''; cond.info = { grid: q.grid, station: q.station, far: q.far, time: q.local.slice(11, 16) }; H.wx = q.real.wx; H.patm = Number.isFinite(q.p) ? q.p * 100 : KPA;
    const t = hourOfYear(q.local); page.stop(); S.doy = Math.floor(t / 24) + 1; S.hour = t % 24; restart(); done();
  }

  // ------------------------------------------------------------ air through the rooms you choose: which openings to open and which to shut
  const GOALS = rooms.map((r, i) => i).filter(i => ['bedroom', 'living', 'kitchen', 'service'].includes(rooms[i].kind)), BEDS = GOALS.filter(i => rooms[i].kind === 'bedroom');
  const pass = { goals: new Set(BEDS.length ? BEDS : GOALS.slice(0, 1)), outer: false, screened: false, plan: null };
  const marks = () => items.forEach(it => { const a = pass.plan?.action[it.k]; it.mark.visible = a === 'open' || a === 'shut'; if (it.mark.visible) it.mark.material.color.set(cv(a === 'open' ? '--l5' : '--l1')); });
  function forget() { if (pass.plan) { pass.plan = null; marks(); } }
  function findPass() {
    const goals = [...pass.goals]; if (!goals.length || !main) return; page.stop();
    const from = copyState(state), r = bestAir(main, from, wx, goals, pass); state = r.state; solve(); pass.plan = { from, goals, action: r.action, before: r.before, after: freshAir(main, goals) }; marks();
    done(X('Openings set for the most air through the chosen rooms', 'Aberturas ajustadas para passar o máximo de ar nos cômodos escolhidos'));
  }

  // ------------------------------------------------------------ texts and controls for page.js
  const tog = (v, on, txt, label = '') => `<button type="button" class="tog" data-act="lv" data-v="${v}" aria-pressed="${!!on}"${label ? ` aria-label="${label}"` : ''}>${txt}</button>`, plain = (v, txt, icon = '') => `<button type="button" class="btn sm" data-act="lv" data-v="${v}">${icon ? ic(icon) : ''}${txt}</button>`;
  const check = (v, on, txt) => `<label class="sw ln"><input type="checkbox" data-bind="lv" data-v="${v}" ${on ? 'checked' : ''}><span>${txt}</span></label>`;
  const fold = (id, title, body) => `<details data-d="${id}"><summary>${ic('cr')}<span>${title}</span></summary><div class="in_">${body}</div></details>`;
  const ofRoom = r => { const i = r ? roomIx[r.room] : undefined; return i === undefined ? [] : CTRL.filter(({ o }) => o.a === i || o.b === i).sort((p, q) => (q.o.kind === 'door') - (p.o.kind === 'door')); };
  const count = r => { const l = ofRoom(r); return [l.length, l.filter(c => state[c.k].open).length]; };
  const flowText = ({ o, k }) => {
    if (!state[k].open) return `<span class="mut">${o.kind === 'door' || o.b < 0 ? X('shut', 'fechada') : ''}</span>`;
    const f = flowOf(k), q = v => nf(round(v)); if (f.q < 5) return `<span class="mut">${X('hardly any', 'quase nada')}</span>`;
    if (f.two) return `${q(f.q)} <small>m³/h ${X('both ways', 'nos dois sentidos')}</small>`;
    return `${q(f.q)} <small>m³/h ${o.b >= 0 ? X('passing', 'passando') : f.sign > 0 ? X('going out', 'saindo') : X('coming in', 'entrando')}</small>`;
  };
  function row(c, air) {
    const { o, k } = c, s = state[k], name = fullName(o), q = air ? flowText(c) : `<span class="mut">${s.open ? X('open', 'aberta') : X('shut', 'fechada')}</span>`;
    const extra = o.kind === 'window' && air ? `<span class="opt_">${tog(`op:${k}:screen`, s.screen, X('Insect screen', 'Mosquiteiro'), `${name}: ${X('insect screen', 'mosquiteiro')}`)}${tog(`op:${k}:shutter`, s.shutter, X('Shutter down', 'Persiana fechada') + (o.shutter ? '' : '*'), `${name}: ${X('shutter down', 'persiana fechada')}, ${shutterOf(H, o).label[ctx.lang()]}`)}</span>` : '';
    return `<li title="${ctx.esc(o.el || '')}"><label class="sw"><input type="checkbox" role="switch" data-bind="lv" data-v="op:${k}:open" ${s.open ? 'checked' : ''}><span>${name}</span></label><span class="q">${q}</span>${extra}</li>`;
  }
  const per = (id, f) => { const key = `${id}|${ver}|${ctx.lang()}`; if (per.key?.[id] !== key) { (per.key ??= {})[id] = key; (per.val ??= {})[id] = f(); } return per.val[id]; };      // worked out once per state of the house
  /** Fresh air of the room: now, and from how little to how much if the wind turns or changes a little. */
  function airBlock(r) {
    const i = roomIx[r?.room]; if (i === undefined || !main) return ''; const vol = rooms[i].area * rooms[i].h, run = !!S.play;
    const a = per(`air${i}${run}`, () => run ? { now: freshAir(main, [i]) } : airRange(main, state, wx, [i])), q = a.now[0], lo = a.lo && round(a.lo[0]), hi = a.hi && round(a.hi[0]);
    return `<div class="air_" data-testid="fresh"><p>${X('Air from outside that reaches the room', 'Ar de fora que chega ao cômodo')}</p><b>${nf(round(q))} m³/h</b><p>${X(`The air of the room is renewed ${nf(q / vol, q / vol < 10 ? 1 : 0)} times an hour.`, `O ar do cômodo se renova ${nf(q / vol, q / vol < 10 ? 1 : 0)} vezes por hora.`)}</p>${run ? '' : `<p>${X(`From ${nf(lo)} to ${nf(hi)} m³/h if the wind turns up to 20° or changes 20 %.`, `De ${nf(lo)} a ${nf(hi)} m³/h se o vento virar até 20° ou mudar 20 %.`)}</p>${later(i)}`}</div>`;
  }
  function later(i) {                                      // two hours with this house, against the house of the study (or the one marked)
    const b = base || { state: STUDY, gear: noGear(H) }, same = b.state.every((s, k) => ['open', 'screen', 'shutter'].every(q => s[q] === state[k][q])) && JSON.stringify(b.gear) === JSON.stringify(gear); if (same) return '';
    const d = per(`later${i}`, () => ahead(main, state, gear, 2).feels(i, gear) - ahead(main, b.state, b.gear, 2).feels(i, b.gear)), n = nf(Math.abs(d), 1), than = base ? X('than as it was', 'do que como estava') : X('than with the openings of the study', 'do que com as aberturas do estudo');
    return `<p class="d_">${Math.abs(d) < 0.1 ? X('In 2 h like this the temperature hardly changes.', 'Em 2 h assim a temperatura quase não muda.') : X(`In 2 h like this: ${n} °C ${d < 0 ? 'cooler' : 'warmer'} ${than}.`, `Em 2 h assim: ${n} °C ${d < 0 ? 'mais fresco' : 'mais quente'} ${than}.`)}</p>`;
  }
  const every = f => CTRL.every(c => state[c.k].open === f(c.o)), inner = o => o.kind === 'door' && o.b >= 0;
  const QUICK = { open: [() => true, 'Open everything', 'Abrir tudo'], shut: [() => false, 'Shut everything', 'Fechar tudo'], doors: [o => !inner(o), 'Shut only the inside doors', 'Fechar só as portas de dentro'], win: [o => o.kind === 'window', 'Open only the windows', 'Abrir só as janelas'] };
  function gearHtml(i) {
    const g = gear[i], name = rn(rooms[i].room), step = (key, txt, less, more) => `<span class="stp"><button type="button" data-act="lv" data-v="gear:${i}:${key}-" aria-label="${less}">−</button><b>${txt}</b><button type="button" data-act="lv" data-v="gear:${i}:${key}+" aria-label="${more}">+</button></span>`, b = (key, on, txt) => tog(`gear:${i}:${key}`, on, txt, `${name}: ${txt}`);
    return `<div class="rowf"><span>${X('People', 'Pessoas')}</span>${step('people', g.people, X('One person less', 'Uma pessoa a menos'), X('One more person', 'Mais uma pessoa'))}</div><div class="chips">${rooms[i].kind === 'kitchen' || g.stove ? b('stove', g.stove, X('Stove', 'Fogão')) : ''}${b('device', g.device, X('TV or computer', 'TV ou computador'))}${b('fan', g.fan, X('Fan', 'Ventilador'))}${b('ac', g.ac, X('Air conditioner', 'Ar-condicionado'))}</div>${g.ac ? `<div class="rowf"><span>${X('Air conditioner at', 'Ar-condicionado em')}</span>${step('set', `${g.set} °C`, X('Colder', 'Mais frio'), X('Warmer', 'Mais quente'))}</div>` : ''}<p class="why">${X('They heat or cool the room when the clock runs: press Day, below the house. ', 'Eles esquentam ou esfriam o cômodo quando o relógio anda: aperte Dia, embaixo da casa. ')}${damp(i)}</p>`;
  }
  const damp = i => { const h = main.humidity(i); return h === null ? '' : X(`Humidity now: ${nf(h)} %.`, `Umidade agora: ${nf(h)} %.`); };
  function planHtml() {
    const p = pass.plan; if (!p) return '';
    const line = ({ o, k }) => { const a = p.action[k], was = p.from[k], turn = was.open !== (a === 'open') || (a === 'open' && was.shutter); return `<li>${turn ? `<b>${fullName(o)}</b>` : `${fullName(o)} <span class="mut">${X('already so', 'já está')}</span>`}${a === 'open' && was.shutter ? `, ${X('with the shutter up', 'com a persiana levantada')}` : ''}</li>`; };
    const list = (a, title) => { const l = CTRL.filter(c => p.action[c.k] === a); return l.length ? `<b>${title}</b><ul class="todo_">${l.map(line).join('')}</ul>` : ''; }, any = CTRL.filter(c => p.action[c.k] === 'any'), inside = p.goals.reduce((s, i) => s + tempOf(rooms[i].room), 0) / p.goals.length;
    const warn = [wx.To > inside + 0.5 ? X(`It is hotter outside (${nf(wx.To, 1)} °C) than in these rooms (${nf(inside, 1)} °C): this air warms them.`, `Lá fora está mais quente (${nf(wx.To, 1)} °C) do que nesses cômodos (${nf(inside, 1)} °C): esse ar vai esquentar a casa.`) : '',
      p.goals.some((i, n) => p.after[n] < 0.95 * p.before[n]) ? X('One of the chosen rooms gives up some air so the others get more. To favour it, choose only that room.', 'Um dos cômodos escolhidos cede um pouco de ar para os outros ganharem. Para dar prioridade a ele, escolha só esse cômodo.') : '',
      wx.v < 0.5 ? X('There is almost no wind: what moves the air is the warm air rising.', 'Quase não há vento: o que move o ar é o ar quente subindo.') : ''].filter(Boolean);
    return `<div id="passPlan" class="in_">${warn.map(w => `<div class="ins">${ic('tri', 'wn_')}<p>${w}</p></div>`).join('')}${list('open', X('Open', 'Abrir'))}${list('shut', X('Shut', 'Fechar'))}${any.length ? `<p class="why">${X('Hardly matters', 'Tanto faz')}: ${any.map(c => low(fullName(c.o))).join('; ')}.</p>` : ''}
      <table class="g" id="passTable"><thead><tr><th>${X('Fresh air, m³/h', 'Ar de fora, m³/h')}</th><th class="n">${X('Before', 'Antes')}</th><th class="n">${X('This way', 'Assim')}</th></tr></thead><tbody>${p.goals.map((i, n) => `<tr><td>${rn(rooms[i].room)}</td><td class="n">${nf(round(p.before[n]))}</td><td class="n"><b>${nf(round(p.after[n]))}</b></td></tr>`).join('')}</tbody></table>
      <div>${plain('unpass', X('Put it back as it was', 'Voltar como estava'))}</div></div>`;
  }
  function adviceHtml() {
    const windows = CTRL.some(({ o, k }) => o.kind === 'window' && state[k].screen), outer = CTRL.some(({ o }) => o.kind === 'door' && o.b < 0);
    return `<p class="why">${X('Choose the rooms. The page tries the combinations of doors and windows with the wind shown and leaves the best one set.', 'Escolha os cômodos. A página testa as combinações de portas e janelas com o vento mostrado e deixa a melhor já ajustada.')}</p><div class="chips" role="group" aria-label="${X('Rooms where the air should pass', 'Cômodos onde o ar deve passar')}">${BEDS.length > 1 ? tog('goal:beds', BEDS.every(i => pass.goals.has(i)), X('All bedrooms', 'Todos os quartos')) : ''}${GOALS.map(i => tog(`goal:${i}`, pass.goals.has(i), rn(rooms[i].room))).join('')}</div>${outer ? check('outer', pass.outer, X('Doors to the outside may be opened', 'Pode abrir portas para fora')) : ''}${windows || pass.screened ? check('screened', pass.screened, X('Only windows with an insect screen', 'Só janelas com mosquiteiro')) : ''}
      <div>${`<button type="button" class="btn sm pri" data-act="lv" data-v="pass" ${pass.goals.size ? '' : 'disabled'}>${ic('wind')}${pass.plan ? X('Work it out again', 'Calcular de novo') : X('Show what to open', 'Mostrar o que abrir')}</button>`}</div>${planHtml()}`;
  }
  /** Which wind and weather the numbers are for, in one sentence. */
  function weatherText() {
    const w = X(`wind from the ${page.lado(wx.dir)}, ${nf(wx.v, 1)} m/s, ${nf(wx.To, 1)} °C outside`, `vento ${page.lado(wx.dir)} de ${nf(wx.v, 1)} m/s, ${nf(wx.To, 1)} °C lá fora`), c = cond.info;
    if (cond.kind === 'own') return X(`Wind set by you, weather of the typical year on ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`, `Vento informado por você, tempo do ano típico em ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`);
    if (!cond.real) return X(`Typical year, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`, `Ano típico, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`);
    return c.station ? X(`Measured at the airport ${c.station}, ${nf(c.far)} km away, at ${c.time}. Shown, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`, `Medido no aeroporto ${c.station}, a ${nf(c.far)} km, às ${c.time}. Na tela, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`) : X(`Real weather of these days, forecast by Open-Meteo. Shown, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`, `Tempo real destes dias, previsão do Open-Meteo. Na tela, ${page.date(S.doy)}, ${page.hhmm(S.hour)}: ${w}.`);
  }
  function windHtml() {
    const opt = (v, t) => `<option value="${v}" ${cond.kind === v ? 'selected' : ''}>${t}</option>`, place = homeAt(), away = cond.kind === 'now' || cond.kind === 'station';
    return `<label class="rowf"><span>${X('Wind and weather', 'Vento e tempo')}</span><select class="fld" data-bind="lv" data-v="wind">${opt('clock', X('Typical year', 'Ano típico'))}${opt('now', X('Now, forecast', 'Agora, previsão'))}${ctx.country ? opt('station', X('Now, airport', 'Agora, aeroporto')) : ''}${opt('own', X('I set the wind', 'Eu informo o vento'))}</select></label>
      ${cond.kind === 'own' ? `<label class="rowf"><span>${X('Comes from the', 'Vem de')}</span><select class="fld" data-bind="lv" data-v="dir">${Array.from({ length: DIRS }, (_, i) => `<option value="${i * 45}" ${cond.dir === i * 45 ? 'selected' : ''}>${page.lado(i * 45)}</option>`).join('')}</select></label><div class="rowf"><span>${X('Speed', 'Velocidade')}</span><span class="stp"><button type="button" data-act="lv" data-v="speed:-" aria-label="${X('Less wind', 'Menos vento')}">−</button><b>${nf(cond.v, 1)} m/s</b><button type="button" data-act="lv" data-v="speed:+" aria-label="${X('More wind', 'Mais vento')}">+</button></span></div>` : ''}
      <p data-testid="weather">${weatherText()}</p>${cond.note ? `<p class="why" role="status">${cond.note}</p>` : ''}
      ${away ? `<label>${X('Position of the house (latitude, longitude)', 'Posição da casa (latitude, longitude)')}<input id="livePlace" class="fld" type="text" autocomplete="off" value="${place.lat}, ${place.lon}"></label><div class="chips">${plain('place', X('Use this position', 'Usar esta posição'))}${plain('findMe', X('Use the position of this device', 'Usar a posição deste aparelho'))}${place.mine ? plain('noPlace', X('Back to the one of the project', 'Voltar à do projeto')) : ''}</div>
      <p class="why">${place.mine ? X('Exact position, kept only in this browser. It is sent to Open-Meteo to get the forecast.', 'Posição exata, guardada só neste navegador. Ela é enviada ao Open-Meteo para buscar a previsão.') : X('Position of the project, which may be only that of the city. It is sent to Open-Meteo to get the forecast.', 'Posição do projeto, que pode ser só a da cidade. Ela é enviada ao Open-Meteo para buscar a previsão.')}${cond.info?.grid !== undefined ? ` ${X(`The point of the forecast is ${nf(cond.info.grid, 1)} km away.`, `O ponto da previsão fica a ${nf(cond.info.grid, 1)} km.`)}` : ''}</p>` : ''}`;
  }
  const moreHtml = () => `${windHtml()}<p class="why">${X('The clock is stopped. Press Day or Year, below the house, to see the temperature change.', 'O relógio está parado. Aperte Dia ou Ano, embaixo da casa, para ver a temperatura mudar.')}${ran > 0.01 ? ` ${ranText()}` : ''}</p>
    <div class="chips">${plain('hot', X('Hot summer night', 'Noite quente de verão'))}${plain('all:night', X('Mosquitoes: only screened windows', 'Mosquito: só janela com tela'))}${plain('mark', X('Compare from now on', 'Comparar a partir de agora'))}</div>${check('num', numbers, X('Numbers on every opening', 'Números em cada abertura'))}`;
  const ranText = () => { const h = ran < 1 ? X(`${nf(ran * 60)} minutes`, `${nf(ran * 60)} minutos`) : ran < 48 ? X(`${nf(ran)} hours`, `${nf(ran)} horas`) : X(`${nf(ran / 24)} days`, `${nf(ran / 24)} dias`); return X(`The clock ran ${h} with the house like this, and the temperatures count it.`, `O relógio andou ${h} com a casa assim, e as temperaturas já contam isso.`); };
  /** The doors and windows of a room, for its card; in the question of the air, all the controls of the house too. */
  function openings(r, air) {
    const l = ofRoom(r), [n, a] = count(r), list = l.length ? `<ul class="hol">${l.map(c => row(c, air)).join('')}</ul>` : r ? `<p class="why">${X('No door or window in the calculation.', 'Sem porta nem janela na conta.')}</p>` : ''; if (!air) return list;
    const i = r ? roomIx[r.room] : undefined, no = l.filter(({ o }) => o.kind === 'window' && !o.shutter);
    return `<h4>${X('Doors and windows', 'Portas e janelas')} <span>${n ? X(`${a} of ${n} open`, `${a} de ${n} abertas`) : ''}</span></h4>${list}${no.length ? `<p class="why">* ${X('No shutter in the project; worked out as', 'Sem persiana no projeto; na conta entra como')}: ${low(H.shutters[H.default_shutter].label[ctx.lang()])}.</p>` : ''}${airBlock(r)}
      <h4 class="all_">${X('In the whole house', 'Na casa toda')}</h4><div class="chips">${Object.entries(QUICK).map(([k, q]) => tog(`all:${k}`, every(q[0]), X(q[1], q[2]))).join('')}${changedN() || gear.some(busy) ? tog('reset', false, X('Back to the study', 'Voltar como no estudo')) : ''}</div>
      <div class="lvb lvx">${i === undefined ? '' : fold('lv0', X('What is in this room', 'O que há neste cômodo'), gearHtml(i))}${fold('lv2', X('What to open for the air to pass?', 'O que abrir para o ar passar?'), adviceHtml())}${fold('lv1', X('Wind, clock and ready situations', 'Vento, relógio e situações prontas'), moreHtml())}${fold('lv3', X('How far to trust this', 'Até onde confiar'), trust())}</div>`;
  }
  /** The answer of the question: where most of the air comes in and where it leaves. */
  function say() {
    const out = CTRL.filter(({ o }) => o.b < 0).map(c => ({ ...c, f: flowOf(c.k) })), open = out.filter(c => state[c.k].open), top = (g, d) => [...out].sort((p, q) => q.f[g] - p.f[g])[0];
    if (!open.length) return X('The windows and the outside doors are shut: hardly any air passes.', 'As janelas e as portas para fora estão fechadas: quase não passa ar.');
    const a = top('into'), b = top('out'), by = c => { const r = page.byRoom(H.rooms[c.o.a].room), mates = CTRL.filter(m => m.o.kind === c.o.kind && m.o.b < 0 && m.o.a === c.o.a).length > 1 && c.o.kind === 'window' ? place(c.o) : '', d = r ? page.da(r) : rn(H.rooms[c.o.a].room); return X(`the ${mates ? mates + ' ' : ''}${c.o.kind === 'door' ? 'door' : 'window'} ${d}`, `${c.o.kind === 'door' ? 'porta' : 'janela'} ${mates ? mates + ' ' : ''}${d}`); };
    if (a.f.into < 5) return X('With this wind, hardly any air passes through the house.', 'Com este vento, quase não passa ar pela casa.');
    const pre = wx.v < 0.5 ? X('Almost without wind', 'Quase sem vento') : X(`With wind from the ${page.lado(wx.dir)}`, `Com vento ${page.lado(wx.dir)}`);
    return a.k === b.k ? X(`${pre}, the air comes in and goes out through ${by(a)}.`, `${pre}, o ar entra e sai pela mesma abertura: a ${by(a)}.`) : X(`${pre}, most of the air comes in through ${by(a)} and goes out through ${by(b)}.`, `${pre}, o ar entra mais pela ${by(a)} e sai mais pela ${by(b)}.`);
  }
  const exp = () => `${weatherText()} ${ran > 0.01 ? ranText() : X('Touch the doors and windows.', 'Toque nas portas e janelas.')}`;
  const trust = () => { const times = nf(RATE, RATE % 1 ? 1 : 0); return `<div class="tr_">${X(
      `Calculated live: the air through every opening (wind of the hour${H.cp_source === 'cfd' ? ', with the pressures of the wind simulation of this house' : ', with generic pressures: this analysis had no wind simulation'}, plus warm air rising) and the temperature of every room (sun, walls, roof, floor).\nIt is a quick version of the EnergyPlus model. Checked on three houses, its room temperatures were typically 0.3 to 0.6 °C off EnergyPlus.\nThe dots follow a 3D simulation of the air inside each room, on a coarse grid of about 25 cm, drawn ${times} times as fast as the real air. It shows the main paths, not small swirls. Checked against two measured rooms: in one (IEA Annex 20, laser) the speeds were 6 to 10 % of the inlet speed off; in an office with two people, computers and lamps (MIT), the temperatures were 0.8 °C off. It was not checked against a room with a stove or an air conditioner. Furniture blocks the air. ${ownWind ? 'Outside, a coarser simulation (cells of about 50 cm) bends the wind around the house, the walls and the neighbours; the pressures on the openings do not come from it.' : 'Outside, the dots follow the wind simulation of this house, the same kind that gives the pressures on the openings. Opening a window does not change that wind.'}\nInsect screen: the drag of a common 18 x 16 mesh, by a published law, so it holds back more air when the wind is weak.\nPeople, stove, TV, fan and air conditioner start switched off. Each person gives ${GEAR.person} W, a stove burner ${GEAR.stove} W, a TV or computer ${GEAR.device} W (typical values). The fan does not cool the room: it makes you feel up to ${nf(GEAR.fanFeel, 1)} °C cooler when it is warm. The air conditioner has the size usually sold for the room.\nHumidity: what the outside air brings, people (55 g of water an hour each), cooking, what the air conditioner dries, and what walls, furniture and cloth take up and give back, from laboratory values for each material. With a typical amount of furniture this followed the humidity measured in a real room for three days to within 1 to 3 points; the amount in your house is an assumption. Showers and wet clothes are not counted. This mode does not change the results of the analysis or the reports.\nAir through the rooms: it tries the combinations of open and shut windows and doors with the pressure the wind makes on each opening${H.cp_source === 'cfd' ? ' (from the wind simulation of this house)' : ''} and keeps the one that brings the most outdoor air to the chosen rooms, without pulling air from the bathrooms into the house. It assumes a steady wind and windows open all the way; gusts and rain are not counted, and it was not compared with measurements in the house. The wind measured at the airport is real, but it is that of an open field some kilometres away, read once an hour; the forecast is a weather model (Open-Meteo), whose points are several kilometres apart, so a more exact position chooses the right point but does not make it a measurement at your door.`,
      `Calculado ao vivo: o ar que passa em cada abertura (vento da hora${H.cp_source === 'cfd' ? ', com as pressões da simulação de vento desta casa' : ', com pressões genéricas: esta análise não teve simulação de vento'}, mais o ar quente que sobe) e a temperatura de cada ambiente (sol, paredes, cobertura, piso).\nÉ uma versão rápida do modelo do EnergyPlus. Conferida em três casas, a temperatura dos ambientes ficou tipicamente a 0,3 a 0,6 °C da dele.\nOs pontinhos seguem uma simulação 3D do ar dentro de cada ambiente, em uma malha grossa de uns 25 cm, desenhada ${times} vezes mais rápida que o ar real. Ela mostra os caminhos principais, não os redemoinhos pequenos. Conferida com duas salas medidas: em uma (IEA Annex 20, a laser) errou de 6 a 10 % da velocidade de entrada do ar; em um escritório com duas pessoas, computadores e lâmpadas (MIT), errou 0,8 °C na temperatura. Não foi conferida com uma sala com fogão ou ar-condicionado. Os móveis barram o ar. ${ownWind ? 'Lá fora, uma simulação mais grossa (células de uns 50 cm) desvia o vento em volta da casa, dos muros e dos vizinhos; as pressões nas aberturas não vêm dela.' : 'Lá fora, os pontinhos seguem a simulação de vento desta casa, do mesmo tipo da que dá as pressões nas aberturas. Abrir uma janela não muda esse vento.'}\nMosquiteiro: a resistência de uma tela comum de malha 18 x 16, por uma lei publicada; por isso ele segura mais o ar quando o vento é fraco.\nPessoas, fogão, TV, ventilador e ar-condicionado começam desligados. Cada pessoa solta ${GEAR.person} W de calor, uma boca do fogão ${GEAR.stove} W, uma TV ou computador ${GEAR.device} W (valores típicos). O ventilador não esfria o ambiente: ele faz você sentir até ${nf(GEAR.fanFeel, 1)} °C a menos quando está quente. O ar-condicionado tem o tamanho que se costuma vender para o ambiente.\nUmidade: a que o ar de fora traz, a das pessoas (55 g de água por hora cada), a do fogão, a que o ar-condicionado seca e a que paredes, móveis e tecidos absorvem e devolvem, com valores de laboratório para cada material. Com uma quantidade típica de móveis, isso acompanhou por três dias a umidade medida em um quarto real, com erro de 1 a 3 pontos; a quantidade na sua casa é uma suposição. Banho e roupa molhada não entram. Este modo não muda os resultados da análise nem os relatórios.\nPassar ar nos ambientes: testa as combinações de janelas e portas abertas e fechadas com a pressão que o vento faz em cada abertura${H.cp_source === 'cfd' ? ' (da simulação de vento desta casa)' : ''} e fica com a que leva mais ar de fora aos ambientes escolhidos, sem puxar ar dos banheiros para a casa. Supõe vento constante e janelas abertas até o fim; rajadas e chuva não entram, e não foi comparado com medições na casa. O vento medido no aeroporto é real, mas é o de um campo aberto a alguns quilômetros, lido uma vez por hora; a previsão é de um modelo meteorológico (Open-Meteo), com pontos a vários quilômetros uns dos outros: uma posição mais exata escolhe o ponto certo, mas não a transforma em medição na sua porta.`)}</div>`; };

  // ------------------------------------------------------------ changing things
  function done(msg) { if (main) writeNumbers(); ctx.changed?.(); ctx.refresh(); if (msg) page.toast(msg); }
  function changedBy(msg) { forget(); if (main) solve(); lastField = 0; done(msg); }
  function toggle(k, key, value = !state[k][key]) { state[k][key] = value; const s = state[k]; changedBy(`${fullName(H.openings[k])}: ${s.open ? X('open', 'aberta') : X('shut', 'fechada')}${s.screen ? X(', screen on', ', com mosquiteiro') : ''}${s.shutter ? X(', shutter down', ', persiana fechada') : ''}`); }
  function setGear(i, what) {
    const g = gear[i], step = { 'people+': ['people', 1, 0, 20], 'people-': ['people', -1, 0, 20], 'set+': ['set', 1, 16, 30], 'set-': ['set', -1, 16, 30] }[what];
    if (step) g[step[0]] = Math.min(step[3], Math.max(step[2], g[step[0]] + step[1])); else if (what === 'fan' || what === 'ac') g[what] = !g[what]; else g[what] = g[what] ? 0 : 1;
    changedBy();
  }
  function reset() { state = copyState(STUDY); gear = noGear(H); base = null; if (ran && main) restart(); changedBy(X('Openings of the study', 'Aberturas do estudo')); }
  function setAll(what) {
    if (what === 'reset') return reset();
    for (const { o, k } of CTRL) { if (what === 'night') { if (o.kind === 'window' && H.rooms[o.a].kind !== 'bathroom') state[k].open = state[k].screen; } else { state[k].open = QUICK[what][0](o); if (state[k].open) state[k].shutter = false; } }
    changedBy(what === 'night' ? X('Only screened windows open', 'Só janelas com tela abertas') : X(QUICK[what][1], QUICK[what][2]));
  }
  function hotNight() {                                    // 22:00 of the warmest evening of the typical year
    let best = 0; for (let d = 0; d < 365; d++) if (TYPICAL.temp[d * 24 + 21] > TYPICAL.temp[best * 24 + 21]) best = d;
    if (cond.real) { typical(); cond.kind = 'clock'; } page.stop(); page.set({ doy: best + 1, hour: 22 });
  }
  const ACT = {
    reset, hot: hotNight, findMe, noPlace: () => { localStorage.removeItem(PLACE); return setWind('now'); }, pass: findPass, unpass: () => { state = pass.plan.from; changedBy(X('Back as it was', 'De volta como estava')); },
    place: () => { const m = document.getElementById('livePlace')?.value.match(/-?\d+(?:\.\d+)?/g) || []; return setPlace(+(m[0] ?? NaN), +(m[1] ?? NaN)); },
    mark: () => { base = { state: copyState(state), gear: gear.map(g => ({ ...g })) }; ver++; done(X('Comparing with the house as it is now', 'Comparando com a casa como está agora')); },
    op: (k, key) => toggle(+k, key), gear: (i, what) => setGear(+i, what), all: setAll, wind: (_, __, el) => setWind(el.value), num: (_, __, el) => { numbers = el.checked; writeNumbers(); ctx.draw(); },
    dir: (_, __, el) => { cond.dir = +el.value; main.hold = heldWind(); changedBy(); }, speed: d => { cond.v = Math.min(20, Math.max(0, cond.v + (d === '+' ? 0.5 : -0.5))); main.hold = heldWind(); changedBy(); },
    goal: v => { const g = pass.goals, set = v === 'beds' ? BEDS : [+v], off = set.every(i => g.has(i)); set.forEach(i => off ? g.delete(i) : g.add(i)); if (pass.plan && g.size) { state = pass.plan.from; solve(); findPass(); } else { forget(); page.render(); } },
    outer: (_, __, el) => option('outer', el.checked), screened: (_, __, el) => option('screened', el.checked),
  };
  function option(k, v) { pass[k] = v; if (pass.plan) { state = pass.plan.from; solve(); findPass(); } else page.render(); }
  /** A control of the page: "name" or "name:a:b", and the element that was used. */
  const act = (name, el) => { const [n, a, b] = String(name).split(':'); return ACT[n]?.(a, b, el); };

  // ------------------------------------------------------------ touching an opening in the house
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), tmp = new THREE.Vector3();
  const aim = e => { const r = renderer.domElement.getBoundingClientRect(); mouse.set((e.clientX - r.left) / r.width * 2 - 1, 1 - (e.clientY - r.top) / r.height * 2); ray.setFromCamera(mouse, camera); group.updateMatrixWorld(true); };
  const onScreen = it => { const p = ctx.toScreen(it.proxy.getWorldPosition(tmp)), r = box.getBoundingClientRect(); return p ? [p[0] + r.left, p[1] + r.top] : [-1e6, -1e6]; };
  /** The opening touched: with the mouse, the one under it whose middle is nearest (one can stand behind another); with a finger, which is wider than a door seen from above, the nearest one around the touch. */
  function under(e) {
    if (S.model !== 'ifc' || ctx.inRoom()) return null; const far = it => { const [x, y] = onScreen(it); return Math.hypot(x - e.clientX, y - e.clientY); };
    if (e.pointerType === 'touch') return items.map(it => ({ it, d: far(it) })).filter(q => q.d < 26).sort((a, b) => a.d - b.d)[0]?.it || null;
    aim(e); return ray.intersectObjects(items.map(i => i.proxy), false).map(h => h.object.userData.it).sort((p, q) => far(p) - far(q))[0] || null;
  }
  const light = it => { if (it === hot) return; if (hot) hot.proxy.material.opacity = 0; hot = it; if (it) it.proxy.material.opacity = 0.35; renderer.domElement.title = it ? `${fullName(it.o)}: ${state[it.k].open ? X('shut it', 'fechar') : X('open it', 'abrir')}` : ''; };
  const over = e => { const it = under(e); light(it); return !!it; };
  function tap(e) {
    const it = under(e); if (!it) return false; const sides = [it.o.a, it.o.b].filter(i => i >= 0 && i < nr).map(i => rooms[i].room), now = page.room(S.room)?.room;
    if (!sides.includes(now)) { const r = page.byRoom(sides[0]); if (r) S.room = r.id; } toggle(it.k, 'open'); return true;
  }

  // ------------------------------------------------------------ on / off / every frame
  function enable(v) {
    if (v === on) return; on = v; group.visible = v; items.forEach(it => { if (it.src) it.src.mesh.visible = !v; }); light(null);
    if (v) {
      colours(); if (!main || wrap(clockT() - main.t) > 0.02) restart(); else solve();
      air.forEach((f, i) => { for (let q = 3; q < f.length; q += 4) f[q] = main.Ta[i]; }); if (worker) worker.postMessage({ run: true }); else startAir(); feedAir(); P.forEach(p => { spawn(p, true); p.age = Math.random() * p.life; });
    } else { lead = null; clearTimeout(spinning); spinning = 0; worker?.postMessage({ run: false }); }
    writeNumbers();
  }
  let turned = 0;
  /** True when something moved and the house must be drawn again. */
  function frame(dt, now) {
    if (!on || !main) return false; group.visible = S.model === 'ifc' && !ctx.inRoom(); if (!group.visible || spinning) return false;
    if (ctx.embed) { if (lead) catchUp(now); } else if (S.play && advance(dt) && now - turned > 300 && !ctx.resting()) { turned = now; writeNumbers(); ctx.refresh(); }
    if (dirty && now - lastField > 150) { lastField = now; dirty = false; feedAir(); }
    const moved = moveLeaves(dt); blow(now); cloud.visible = S.dots && !CALM; if (cloud.visible) moveParticles(dt); return !CALM || moved;
  }
  /** Called at the end of every refresh() of the page: starts over when the date or the hour was changed by hand. */
  function afterRefresh() { colours(); for (const it of items) it.frame.material.color.copy(it.proxy.material.color.copy(tint.acc)); if (!on || !main || S.play || ctx.embed) return; if (wrap(clockT() - main.t) > 0.02) clock(); }
  /** The date or the hour was set by hand. Dragging asks for it many times: the calculation waits for the hand to stop. */
  function clock() { if (!on || ctx.embed) return; clearTimeout(spinning); spinning = setTimeout(() => { spinning = 0; if (!on) return; restart(); done(); }, 160); }

  // ---- two versions side by side (compare.js): the openings, the people and machines, the weather and the clock of the other version
  const share = () => ({ clock: () => main.t, kind: cond.kind, real: cond.real, info: cond.info, v: cond.v, dir: cond.dir, patm: H.patm, ops: CTRL.map(({ o, k }) => ({ kind: o.kind, c: o.c, el: o.el, s: { ...state[k] } })), gear: Object.fromEntries(rooms.map((r, i) => [r.room, { ...gear[i] }])) });
  let lead = null, turnedAt = 0;
  function catchUp(now) { const gap = lead.clock() - main.t; if (Math.abs(gap) < 1e-4) return; if (gap > 0 && gap < 73) run(gap); else { clockFrom(lead.clock()); restart(); } clockTo(); if (now - turnedAt > 100) { turnedAt = now; ctx.refresh(); } }
  const clockFrom = t => { S.doy = Math.floor(t / 24 + 1e-9) + 1; S.hour = Math.max(0, t - (S.doy - 1) * 24); };
  function follow(q) {
    const was = lead, other = !main || was?.real !== q.real || Math.abs(q.clock() - main.t) > 0.02; lead = q; cond.kind = q.kind; cond.real = q.real; cond.info = q.info; cond.v = q.v; cond.dir = q.dir; H.wx = q.real ? q.real.wx : TYPICAL; H.patm = q.real ? q.patm : KPA;
    const same = q.ops.every(p => p.s.open) ? true : q.ops.some(p => p.s.open) ? null : false;      // everything open or everything shut there: also the openings that only this version has
    for (const { o, k } of CTRL) {
      const m = q.ops.map((p, i) => ({ p, i, d: p.kind === o.kind ? Math.hypot(p.c[0] - o.c[0], p.c[1] - o.c[1]) : 9 })).sort((a, b) => a.d - b.d)[0]; if (!m || m.d > 0.6) { state[k].open = same ?? STUDY[k].open; continue; }
      state[k].open = m.p.s.open;                         // open or shut goes with the other version; a screen or a shutter only when somebody changed it there, because that can be the very difference between the two
      for (const key of ['screen', 'shutter']) { const w = was?.ops[m.i]; if (w && w.s[key] !== m.p.s[key]) state[k][key] = m.p.s[key]; else if (!was) state[k][key] = STUDY[k][key]; }
    }
    rooms.forEach((r, i) => { if (q.gear[r.room]) gear[i] = { ...q.gear[r.room] }; }); if (other) { clockFrom(q.clock()); restart(); } else { main.hold = heldWind(); solve(); } lastField = 0; ctx.refresh();
  }
  const RANK = { bedroom: 0, living: 1, kitchen: 2 }, roomList = () => rooms.map((r, i) => ({ r, i })).sort((a, b) => (RANK[a.r.kind] ?? 3) - (RANK[b.r.kind] ?? 3) || a.i - b.i).map(q => q.r.room);
  const weather = () => ({ temp: wx.To, wdir: wx.dir, wspd: wx.v });
  return { enable, frame, afterRefresh, clock, act, say, exp, openings, count, tempOf, weather, condition: () => `<section class="lvx"><div class="in_">${windHtml()}</div></section>`, changed: changedN, labelOf: () => ({}), tap, over, relabel: () => { per.key = null; if (main) writeNumbers(); }, share, follow, roomList, toggle, setAll, setGear, setWind, findPass, restart,
    fresh: room => round(freshAir(main, [roomIx[room]])[0]), flowOf, fullName, items, CTRL, pass, cond, get real() { return !!cond.real; }, get study() { return !cond.real && cond.kind === 'clock' && !changedN() && !gear.some(busy); }, get on() { return on; }, get main() { return main; }, get ref() { return ref; }, get state() { return state; }, get gear() { return gear; }, get air() { return air; }, get airMs() { return airMs; }, get airRuns() { return airRuns; }, screenOf: k => onScreen(items.find(i => i.k === k)) };
}
