// Live mode of the 3D viewer: open and close doors, windows, insect screens and shutters, put people, a stove, a fan or an air conditioner in a room, and watch the
// air and the temperatures answer.
// live_solver.js calculates the air through every opening and the temperature of every room; live_air3d.js (in its own thread) what the air does inside each room.
// Here are the moving leaves, the particles that follow that air, the clicks and the "Live" tab.
import * as THREE from 'three';
import { LiveHouse, GEAR, initialState, copyState, noGear, openShare, shutterOf, bestAir } from './live_solver.js?v=4';
import { RoomGrid, OutsideAir, solidsOf, windGrid, windOver } from './live_air3d.js?v=2';

const CALM = matchMedia('(prefers-reduced-motion: reduce)').matches, COARSE = matchMedia('(pointer: coarse)').matches;
const N_PART = CALM ? 400 : COARSE ? 800 : 1500, TAIL = 9, WALL = 0.15, RHO = 1.18;
const RATE = CALM ? 0.7 : 2;                       // the dots move this many times faster than the real air (stated in the tab)
const SPEEDS = [0, 1, 60, 600, 3600];

export function createLive(ctx, H) {
  const { scene, camera, renderer, meshes, zoneMeshes, zoneNames, roomOf, S, $, m2t, srgb, ramp, textSprite, setSprite, comfort, hemi } = ctx;
  const X = (en, pt) => ctx.X(en, pt), nf = ctx.nf, rn = ctx.rn;
  const nr = H.rooms.filter(r => !r.attic).length, rooms = H.rooms.slice(0, nr), roomIx = Object.fromEntries(rooms.map((r, i) => [r.room, i]));
  const OPS = H.openings.map((o, k) => ({ o, k })).filter(({ o }) => o.kind !== 'crack' && o.a < nr);
  const CTRL = OPS.filter(({ o }) => o.kind === 'window' || o.kind === 'door');
  const group = new THREE.Group(); group.visible = false; scene.add(group);
  let hot = null, on = false, main = null, ref = null, state = initialState(H), refState = copyState(state), speed = 600, acc = 0, wx = null, picked = 0, sel = -1, gear = noGear(H), refGear = noGear(H), hist = [], lastPaint = 0, lastField = 0, spinning = null, own = false, numbers = false, dirty = true;

  // ------------------------------------------------------------ names
  const SIDES = [['north', 'norte'], ['north-east', 'nordeste'], ['east', 'leste'], ['south-east', 'sudeste'], ['south', 'sul'], ['south-west', 'sudoeste'], ['west', 'oeste'], ['north-west', 'noroeste']];
  const sideOf = o => SIDES[Math.round((Math.atan2(-o.n[0], -o.n[1]) * 180 / Math.PI + 360) % 360 / 45) % 8];
  const twin = new Map();                                  // windows of the same room and side get a number; the only window of a room needs neither side nor number
  for (const { o } of CTRL) if (o.kind === 'window') { const mates = CTRL.filter(c => c.o.kind === 'window' && c.o.a === o.a).map(c => c.o), same = mates.filter(m => sideOf(m) === sideOf(o)); twin.set(o, [mates.length > 1, same.length > 1 ? same.indexOf(o) + 1 : 0]); }
  const place = o => { if (o.kind !== 'window') return ''; const [side, no] = twin.get(o); return side ? `${X(...sideOf(o))}${no ? ' ' + no : ''}` : ''; };
  const where = o => o.b < 0 ? (o.kind === 'door' ? `${rn(H.rooms[o.a].room)} ↔ ${X('outside', 'fora')}` : rn(H.rooms[o.a].room)) : `${rn(H.rooms[o.a].room)} ↔ ${rn(H.rooms[o.b].room)}`;
  const fullName = o => `${o.kind === 'door' ? X('Door', 'Porta') : X('Window', 'Janela')} · ${where(o)}${place(o) ? ` (${place(o)})` : ''}`;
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
    it.proxy = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.5), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.22, depthTest: false })); it.proxy.position.set(0, h / 2, 0); it.proxy.visible = false; it.proxy.userData.it = it; g.add(it.proxy);
    it.mark = new THREE.Mesh(it.proxy.geometry, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.38, depthTest: false })); it.mark.position.copy(it.proxy.position); it.mark.visible = false; it.mark.renderOrder = 14; g.add(it.mark);      // green: open it, red: shut it
    return it;
  });
  const ease = (a, b, dt) => { if (CALM) return b; const d = b - a, s = dt * 2.2; return Math.abs(d) <= s ? b : a + Math.sign(d) * s; };
  function moveLeaves(dt) {
    for (const it of items) {
      const s = state[it.k], c = it.cur; c.open = ease(c.open, s.open ? 1 : 0, dt); c.screen = ease(c.screen, s.screen ? 1 : 0, dt); c.shutter = ease(c.shutter, s.shutter ? 1 : 0, dt);
      if (it.o.kind === 'door') it.hinge.rotation.y = c.open * 1.48;                      // the leaf turns into the first room of the door
      else {
        if (it.tilt) it.hinge.rotation.x = c.open * 0.65; else it.slide.position.x = it.w / 4 - c.open * it.w / 2 * 0.94;
        it.screen.visible = c.screen > 0.02; it.screen.material.opacity = c.screen * 0.75;
        it.shutter.visible = c.shutter > 0.01; it.shutter.scale.y = Math.max(c.shutter, 0.01);
      }
    }
  }

  // ------------------------------------------------------------ arrows with the flow of each opening
  const arrows = OPS.filter(({ o }) => o.kind !== 'arch').map(({ o, k }) => {
    const a = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.42, 14).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }));
    a.renderOrder = 18; const sp = textSprite('', 0.62, '#ffffff', 'rgba(10,15,25,.62)'); sp.renderOrder = 19; group.add(a, sp);
    return { o, k, a, sp, txt: '' };
  });
  function drawArrows() {
    for (const r of arrows) {
      const f = main.flows[r.k], q = m3h(Math.max(f.in, f.out)), net = f.out - f.in, two = Math.min(f.in, f.out) > 0.35 * Math.max(f.in, f.out), show = q > 12;
      r.a.visible = show && !two; r.sp.visible = show && (numbers || r.k === sel || r.k === hot?.k); if (!show) continue;
      const dir = net > 0 ? 1 : -1, top = Math.min(r.o.z[1] + 0.25, 2.9), out = r.o.b < 0 ? 0.45 : 0.075;
      const p = m2t(r.o.c[0] + r.o.n[0] * out, r.o.c[1] + r.o.n[1] * out, top);
      r.a.position.copy(p); r.a.lookAt(p.clone().add(m2t(r.o.n[0] * dir, r.o.n[1] * dir, 0))); r.a.scale.setScalar(0.6 + Math.min(1.4, Math.sqrt(q) / 22));
      r.sp.position.copy(p).y += 0.42;
      const txt = `${two ? '⇄ ' : ''}${nf(Math.round(q / 10) * 10)} m³/h`; if (txt !== r.txt) setSprite(r.sp, r.txt = txt);
    }
  }

  // ------------------------------------------------------------ particles
  const FURNITURE = new Set(['IfcFurniture', 'IfcSanitaryTerminal', 'IfcElectricAppliance', 'IfcSystemFurnitureElement']), solids = solidsOf(meshes.filter(e => FURNITURE.has(e.el.c)).map(e => e.el));
  rooms.forEach((r, i) => { r.solids = solids; r.doors = OPS.filter(({ o }) => o.a === i || o.b === i).map(({ o }) => o.c); });
  const outline = rooms.map((r, i) => ({ poly: r.poly, z: [r.z0, r.z0 + r.h + (H.rooms[nr + i]?.h || 0)] })), yardSolids = solidsOf(meshes.filter(e => ctx.around.has(e.el.n)).map(e => e.el)), ownWind = !H.windField; let yard = ownWind ? new OutsideAir(outline, yardSolids).g : windGrid(H.windField, outline), yardAir = null, blown = [NaN, 0];
  const grids = rooms.map(r => new RoomGrid(r)), portsOf = rooms.map((r, i) => OPS.filter(({ o }) => o.a === i || o.b === i).map(({ o, k }) => ({ o, k, side: o.a === i ? 1 : -1 })));
  let air = grids.map(g => new Float32Array(4 * g.n)), worker = null, airMs = 0, airRuns = 0;
  function startAir() {
    worker = new Worker(new URL('./live_air3d.js?v=2', import.meta.url), { type: 'module' });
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
  const between = (a, b, u) => ramp([a, b], Math.min(1, Math.max(0, u)));
  let band = [19, 26];                                     // comfort band of the moment: the colours say the same as the words hot / ok / cold
  const colourOf = T => T < band[0] ? between([110, 200, 240], [45, 90, 220], (band[0] - T) / 7) : T > band[1] ? between([250, 200, 60], [225, 50, 40], (T - band[1]) / 7) : ramp([[80, 200, 180], [90, 190, 110], [185, 205, 85]], (T - band[0]) / (band[1] - band[0]));
  const seen = v => Math.min(4, Math.abs(v) * RATE) * Math.sign(v);
  const stripFlow = (o, f, z) => { const n = f.strips.length, i = Math.min(n - 1, Math.max(0, Math.floor((z - o.z[0]) / (o.z[1] - o.z[0]) * n))); return f.strips[i]; };
  const openVel = (o, k, m) => Math.abs(m) / RHO * main.flows[k].strips.length / Math.max(0.02, o.w * (o.z[1] - o.z[0]) * Math.max(openShare(H, o, state[k]), 0.03));
  function spawn(p, first) {
    p.age = 0; p.life = 6 + Math.random() * 14;
    if (yardAir && Math.random() < 0.22) {                 // the wind around the house
      const q = yard.air[Math.floor(Math.random() * yard.air.length)], [x, y] = yard.centre(q % yard.n2), z = yard.r.z0 + (Math.floor(q / yard.n2) + Math.random()) * yard.dw;
      if (z < yard.r.z0 + yard.r.h - 1) { p.mode = 2; p.x = x; p.y = y; p.z = z; p.T = wx.To; for (let h = 0; h < TAIL; h++) { p.hx[3 * h] = x; p.hx[3 * h + 1] = y; p.hx[3 * h + 2] = z; } return; }
    }
    let sum = 0; const inlets = [];
    if (Math.random() < 0.6 && !first) for (const { o, k } of OPS) if (o.b < 0) main.flows[k].strips.forEach((m, s) => { if (m < -2e-4) { sum += Math.sqrt(-m); inlets.push([sum, o, k, s]); } });
    if (inlets.length) {
      const u = Math.random() * sum, [, o, k, s] = inlets.find(q => q[0] >= u), dz = (o.z[1] - o.z[0]) / main.flows[k].strips.length, a = (Math.random() - 0.5) * o.w * 0.8;
      p.mode = 1; p.k = k; p.dir = -1; p.zone = o.a; p.prog = -1.9; p.z = o.z[0] + dz * (s + Math.random()); p.ox = o.c[0] - o.n[1] * a; p.oy = o.c[1] + o.n[0] * a; p.T = wx.To; p.q = openVel(o, k, main.flows[k].strips[s]);
      p.x = p.ox + o.n[0] * 1.9; p.y = p.oy + o.n[1] * 1.9;
    } else {
      let v = Math.random() * vol[nr - 1]; const i = vol.findIndex(q => q >= v), F = grids[i], c = F.cells[Math.floor(Math.random() * F.cells.length)], [x, y] = F.centre(c);
      p.mode = 0; p.zone = i; p.x = x + (Math.random() - 0.5) * 0.2; p.y = y + (Math.random() - 0.5) * 0.2; p.z = rooms[i].z0 + 0.15 + Math.random() * (rooms[i].h - 0.3); if (!F.airAt(p.x, p.y, p.z)) p.z = rooms[i].z0 + rooms[i].h - 0.15; p.T = main.Ta[i]; p.vx = p.vy = 0;
    }
    for (let h = 0; h < TAIL; h++) { p.hx[3 * h] = p.x; p.hx[3 * h + 1] = p.y; p.hx[3 * h + 2] = p.z; }
  }
  const vol = []; rooms.reduce((a, r) => (vol.push(a + r.area * r.h), a + r.area * r.h), 0);
  function moveParticles(dt) {
    pmat.uniforms.px.value = renderer.domElement.height * (camera.view?.enabled ? camera.view.fullHeight / innerHeight : 1) / (2 * Math.tan(camera.fov * Math.PI / 360));
    const wind = [Math.sin(wx.dir * Math.PI / 180), Math.cos(wx.dir * Math.PI / 180)];                    // where the wind goes, model frame (x west, y south)
    for (let i = 0; i < N_PART; i++) {
      const p = P[i]; p.age += dt; let speedNow = 0, fade = Math.min(1, p.age * 2, (p.life - p.age) * 1.5);
      if (p.age >= p.life) { spawn(p); continue; }
      if (p.mode === 2) {
        const u = airAt(-1, p.x, p.y, p.z); if (!u) { spawn(p); continue; }
        speedNow = Math.hypot(u[0], u[1], u[2]); p.x += u[0] * RATE * dt; p.y += u[1] * RATE * dt; p.z += u[2] * RATE * dt; fade *= 0.55;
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
      const rgb = colourOf(p.T), a = fade * Math.min(1, 0.35 + 1.8 * Math.sqrt(speedNow));
      for (let h = 0; h < TAIL; h++) {
        const j = i * TAIL + h; pos[3 * j] = p.hx[3 * h]; pos[3 * j + 1] = p.hx[3 * h + 2]; pos[3 * j + 2] = -p.hx[3 * h + 1];
        col[4 * j] = rgb[0] / 255; col[4 * j + 1] = rgb[1] / 255; col[4 * j + 2] = rgb[2] / 255; col[4 * j + 3] = Math.max(0, a * (1 - h / TAIL)); siz[j] = 0.17 * (1 - 0.7 * h / TAIL);
      }
    }
    for (const n of ['position', 'rgba', 'size']) pg.getAttribute(n).needsUpdate = true;
  }

  // ------------------------------------------------------------ time
  const clockT = () => (Math.floor(S.doy) - 1) * 24 + S.hour;
  function restart() {                                     // date or time changed by hand: the days before are run again
    const t = clockT(); main = new LiveHouse(H); if (pass.now) main.dT = pass.now.T - main.weather(t).To; main.spinUp(t, initialState(H)); main.hold = heldWind(); ref = main.clone(); hist = []; acc = 0; dirty = true;
    wx = main.weather(main.t); main.solveAir(state, wx); ref.solveAir(refState, wx); band = comfort();
  }
  function advance(dt) {
    acc += dt * speed; const chunk = Math.max(5, speed / 20);
    for (let n = 0; acc >= chunk && n < 12; n++) { acc -= chunk; main.step(chunk, state, undefined, gear); ref.step(chunk, refState, undefined, refGear); dirty = true; note(); }
    if (acc > chunk * 12) acc = 0;                         // a hidden or slow tab does not have to catch up
    main.t %= 8760; ref.t %= 8760; wx = main.weather(main.t);
  }
  const feels = i => main.feels(i, gear), was = i => ref.feels(i, refGear);
  function hotNight() {                                    // 22:00 of the warmest evening of the weather data
    let best = 0; for (let d = 0; d < 365; d++) if (H.wx.temp[d * 24 + 21] > H.wx.temp[best * 24 + 21]) best = d;
    S.doy = best + 1; S.hour = 22; ctx.refresh();
  }
  function note() { const last = hist[hist.length - 1]; if (last && Math.abs(main.t - last.t) < 1 / 12) return; hist.push({ t: main.t, To: wx.To, a: Array.from({ length: nr }, (_, i) => feels(i)), b: Array.from({ length: nr }, (_, i) => was(i)) }); if (hist.length > 289) hist.shift(); }

  // ------------------------------------------------------------ air through the rooms you choose: which openings to open and which to shut
  const GOALS = rooms.map((r, i) => i).filter(i => ['bedroom', 'living', 'kitchen', 'service'].includes(rooms[i].kind)), BEDS = GOALS.filter(i => rooms[i].kind === 'bedroom'), KPA = H.patm;
  const pass = { goals: new Set(BEDS.length ? BEDS : GOALS.slice(0, 1)), wind: 'clock', v: 3, dir: 0, now: null, outer: false, screened: false, plan: null, note: '' };
  const heldWind = () => pass.wind === 'own' ? { v: pass.v, dir: pass.dir } : pass.now ? { v: pass.now.v, dir: pass.now.dir } : null;
  const marks = () => items.forEach(it => { const a = pass.plan?.action[it.k]; it.mark.visible = a === 'open' || a === 'shut'; if (it.mark.visible) it.mark.material.color.set(a === 'open' ? 0x2ecc71 : 0xe5484d); });
  function forget() { pass.plan = null; pass.note = ''; marks(); }
  function todayOff() { if (!pass.now) return false; pass.now = null; H.patm = KPA; return true; }
  function windChanged() {                                 // another wind for the same house
    main.hold = ref.hold = heldWind(); wx = main.weather(main.t); main.solveAir(state, wx); ref.solveAir(refState, wx);
  }
  // where the house is: the position of the project, or a more exact one that stays in this browser (it is not written in the analysis nor in the public page)
  const PLACE = `house3d.place.${H.lat},${H.lon}`, km = (a, b, c, d) => 111.2 * Math.hypot(a - c, (b - d) * Math.cos((a + c) / 2 * Math.PI / 180));
  const homeAt = () => { try { const [a, b] = JSON.parse(localStorage.getItem(PLACE)); if (Number.isFinite(a) && Number.isFinite(b)) return { lat: a, lon: b, mine: true }; } catch { /* none kept, or no storage */ } return { lat: H.lat, lon: H.lon, mine: false }; };
  function setPlace(lat, lon) {
    const far = km(lat, lon, H.lat, H.lon);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || far > 60) { pass.note = Number.isFinite(far) ? X(`That is ${nf(far)} km from the place of this project: position not changed.`, `Isso fica a ${nf(far)} km do local deste projeto: posição não alterada.`) : X('Write latitude and longitude, for example -23.4205, -51.9331.', 'Escreva latitude e longitude, por exemplo -23.4205, -51.9331.'); return build(); }
    try { localStorage.setItem(PLACE, JSON.stringify([lat, lon])); } catch { /* used only until the page is closed */ } setWind('now');
  }
  function findMe() {
    pass.note = X('Asking this device where it is…', 'Perguntando a posição a este aparelho…'); build();
    const no = () => { pass.note = X('This device did not give its position. Copy the coordinates from a map and paste them above.', 'Este aparelho não informou a posição. Copie as coordenadas de um mapa e cole acima.'); build(); };
    if (!navigator.geolocation) return no();
    navigator.geolocation.getCurrentPosition(({ coords: c }) => { if (c.accuracy > 1500) return no(); setPlace(+c.latitude.toFixed(5), +c.longitude.toFixed(5)); }, no, { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
  }
  const ask = async url => { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
  async function forecast() {                              // the weather model at the position of the house
    const { lat, lon } = homeAt(), r = await ask(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,wind_direction_10m,surface_pressure&wind_speed_unit=ms&timezone=auto`), c = r.current;
    return { T: c.temperature_2m, v: c.wind_speed_10m, dir: c.wind_direction_10m, p: c.surface_pressure, local: c.time, grid: km(lat, lon, r.latitude, r.longitude) };
  }
  async function measured() {                              // the last reading of the nearest airport; only the country leaves the computer, the nearest one is found here
    const { lat, lon } = homeAt(), all = (await ask(`https://mesonet.agron.iastate.edu/api/1/currents.json?networkclass=ASOS&country=${ctx.country}`)).data, fresh = s => Date.now() - Date.parse(s.utc_valid) < 3 * 36e5;
    const s = all.filter(q => Number.isFinite(q.sknt) && (Number.isFinite(q.drct) || q.sknt === 0) && Number.isFinite(q.tmpf) && fresh(q)).map(q => ({ ...q, far: km(lat, lon, q.lat, q.lon) })).sort((p, q) => p.far - q.far)[0];
    if (!s || s.far > 60) return null;
    return { T: (s.tmpf - 32) / 1.8, v: s.sknt * 0.514444, dir: s.drct ?? 0, p: KPA / 100, local: s.local_valid.slice(0, 16), station: `${s.name} (${s.station})` };
  }
  async function setWind(kind) {
    pass.wind = kind; forget(); const mine = pass.asked = (pass.asked || 0) + 1;
    if (kind !== 'now' && kind !== 'station') { if (todayOff()) restart(); else windChanged(); return changed(); }
    pass.note = X('Asking for the wind of now…', 'Buscando o vento de agora…'); build();
    let q = null, why = X('The service did not answer.', 'O serviço não respondeu.');
    try { q = await (kind === 'now' ? forecast() : measured()); if (!q) why = X('No airport within 60 km measured the wind in the last 3 hours.', 'Nenhum aeroporto a até 60 km mediu o vento nas últimas 3 horas.'); else if (![q.T, q.v, q.dir, q.p].every(Number.isFinite)) q = null; } catch (e) { console.warn('wind of now', e); }
    if (mine !== pass.asked || !on) return;                // something else was chosen meanwhile
    if (!q) { pass.wind = 'clock'; if (todayOff()) restart(); else windChanged(); changed(); pass.note = `${why} ${X('Using the wind of the simulated hour.', 'Usando o vento da hora simulada.')}`; return build(); }
    const [d, h] = q.local.split('T'), [, mo, da] = d.split('-').map(Number), [hh, mm] = h.split(':').map(Number);
    pass.now = { ...q, dir: q.dir % 360, time: h.slice(0, 5) }; H.patm = q.p * 100; pass.note = '';
    S.doy = Math.min(365, Math.round((Date.UTC(2023, mo - 1, da) - Date.UTC(2023, 0, 1)) / 864e5) + 1); S.hour = hh + mm / 60; speed = Math.min(speed, 1);
    restart(); own = true; ctx.refresh(); own = false; changed();
  }
  const nowText = () => { const q = pass.now; return `${q.station ? `${X('measured at the airport', 'medido no aeroporto')} ${q.station}` : X('forecast for now', 'previsão para agora')}, ${q.time}, ${nf(q.T, 1)} °C${q.station ? '' : `, ${X('air pressure', 'pressão do ar')} ${nf(q.p)} hPa, Open-Meteo, ${X(`forecast point ${nf(q.grid, 1)} km from the position used`, `ponto da previsão a ${nf(q.grid, 1)} km da posição usada`)}`}`; };
  function findPass() {
    const goals = [...pass.goals]; if (!goals.length) return;
    const from = pass.plan ? pass.plan.from : copyState(state), r = bestAir(main, from, wx, goals, pass); speed = Math.min(speed, 1);      // the clock slows down: the advice is for this wind
    pass.plan = { from, goals, action: r.action, before: r.before, after: r.after, v: wx.v, dir: wx.dir }; state = r.state; marks();
    changed(X('Openings set for the most air through the chosen rooms', 'Aberturas ajustadas para passar o máximo de ar nos ambientes escolhidos'));
  }
  const windMoved = () => { const p = pass.plan; return p && (Math.abs((wx.dir - p.dir + 540) % 360 - 180) > 25 || Math.abs(wx.v - p.v) > Math.max(0.7, 0.4 * p.v)); };
  function passHtml() {
    const chip = (key, act, txt) => btn(`data-goal="${key}"`, act, txt, `${X('Air through', 'Passar ar em')}: ${txt}`), all = BEDS.length > 1 ? chip('beds', BEDS.every(i => pass.goals.has(i)), X('All bedrooms', 'Todos os quartos')) : '';
    const opt = (v, t) => `<option value="${v}" ${pass.wind === v ? 'selected' : ''}>${t}</option>`, windows = CTRL.some(({ o, k }) => o.kind === 'window' && state[k].screen), outer = CTRL.some(({ o }) => o.kind === 'door' && o.b < 0);
    return `<div class="card" id="livePass"><b>${X('Get air through these rooms', 'Passar ar nestes ambientes')}</b><div class="lbtn wrap">${all}${GOALS.map(i => chip(i, pass.goals.has(i), rn(rooms[i].room))).join('')}</div>
      <label class="small passrow"><span>${X('Wind', 'Vento')}</span><select id="passWind">${opt('clock', X('of the simulated hour', 'da hora simulada'))}${ctx.country ? opt('station', X('of now, measured at the nearest airport', 'de agora, medido no aeroporto mais próximo')) : ''}${opt('now', X('of now, forecast for the house', 'de agora, previsão para a casa'))}${opt('own', X('I set it', 'eu informo'))}</select></label>
      ${pass.wind === 'own' ? `<div class="small passrow"><label>${X('comes from', 'vem de')} <select id="passDir">${SIDES.map((s, i) => `<option value="${i * 45}" ${pass.dir === i * 45 ? 'selected' : ''}>${X(...s)}</option>`).join('')}</select></label><label><input id="passV" type="number" min="0" max="20" step="0.5" value="${pass.v}" style="width:64px"> m/s</label></div>` : ''}
      ${pass.wind === 'now' ? `<div class="small"><label>${X('Position of the house (latitude, longitude)', 'Posição da casa (latitude, longitude)')}<br><input id="passPlace" type="text" inputmode="text" autocomplete="off" style="width:100%" value="${homeAt().lat}, ${homeAt().lon}"></label>
        <button data-act="findMe" style="margin-top:4px">${X('Use the position of this device', 'Usar a posição deste aparelho')}</button> ${homeAt().mine ? `<button data-act="noPlace" style="margin-top:4px">${X('Back to the one of the project', 'Voltar à do projeto')}</button>` : ''}
        <div class="mut">${homeAt().mine ? X('Exact position, kept only in this browser. It is sent to Open-Meteo to get the forecast.', 'Posição exata, guardada só neste navegador. Ela é enviada ao Open-Meteo para buscar a previsão.') : X('Position of the project, which may be only that of the city. It is sent to Open-Meteo to get the forecast.', 'Posição do projeto, que pode ser só a da cidade. Ela é enviada ao Open-Meteo para buscar a previsão.')}</div></div>` : ''}
      ${pass.now && !pass.plan ? `<div class="small">${X('Wind from', 'Vento de')} <b>${ctx.compassOf(pass.now.dir)} ${nf(pass.now.v, 1)} m/s</b> (${nowText()})</div>` : ''}
      ${outer ? `<label class="small"><input type="checkbox" id="passOuter" ${pass.outer ? 'checked' : ''}> <span>${X('Doors to the outside may be opened', 'Pode abrir portas para fora')}</span></label>` : ''}
      ${windows || pass.screened ? `<label class="small"><input type="checkbox" id="passScreen" ${pass.screened ? 'checked' : ''}> <span>${X('Only windows with an insect screen', 'Só janelas com mosquiteiro')}</span></label>` : ''}
      <button data-act="pass" class="on" style="width:100%;margin-top:6px" ${pass.goals.size ? '' : 'disabled'}>${pass.plan ? X('Work it out again', 'Calcular de novo') : X('Show what to open and shut', 'Mostrar o que abrir e fechar')}</button>
      <div class="small" role="status">${pass.note}</div><div id="passPlan">${planHtml()}</div></div>`;
  }
  function planHtml() {
    const p = pass.plan; if (!p) return '';
    const pa = k => { const v = main.windPressure(k, wx, H.patm / (287.05 * (wx.To + 273.15))); return `${v < 0 ? '−' : '+'}${nf(Math.abs(v), 1)} Pa`; };
    const line = ({ o, k }) => { const a = p.action[k], was = p.from[k], turn = was.open !== (a === 'open') || (a === 'open' && was.shutter);
      return `<li><b>${fullName(o)}</b>${a === 'open' && was.shutter ? ` ${X('with the shutter up', 'com a persiana levantada')}` : ''} <span class="chip ${turn ? 'hot' : 'ok'}">${turn ? X('change', 'mudar') : X('already so', 'já está')}</span>${a === 'open' ? `<br><span class="mut">${flowText(k)}${o.b < 0 ? ` · ${X('wind', 'vento')} ${pa(k)}` : ''}</span>` : ''}</li>`; };
    const group = (a, title, colr) => { const l = CTRL.filter(c => p.action[c.k] === a); return l.length ? `<div style="margin-top:8px"><b style="color:${colr}">${title}</b></div><ul class="passlist">${l.map(line).join('')}</ul>` : ''; }, any = CTRL.filter(c => p.action[c.k] === 'any');
    const vol = i => rooms[i].area * rooms[i].h, q = v => nf(Math.round(v / 10) * 10), inside = p.goals.reduce((s, i) => s + main.Ta[i], 0) / p.goals.length;
    const warn = [wx.To > inside + 0.5 ? X(`It is hotter outside (${nf(wx.To, 1)} °C) than in these rooms (${nf(inside, 1)} °C): this air warms them.`, `Lá fora está mais quente (${nf(wx.To, 1)} °C) do que nesses ambientes (${nf(inside, 1)} °C): esse ar vai esquentar a casa.`) : '',
      p.goals.some((i, n) => p.after[n] < 0.95 * p.before[n]) ? X('One of the chosen rooms gives up some air so the others get more. To favour it, choose only that room.', 'Um dos ambientes escolhidos cede um pouco de ar para os outros ganharem. Para dar prioridade a ele, escolha só esse ambiente.') : '',
      wx.v < 0.5 ? X('There is almost no wind: what moves the air is the warm air rising.', 'Quase não há vento: o que move o ar é o ar quente subindo.') : '', windMoved() ? X('The wind has changed since: work it out again.', 'O vento mudou desde então: calcule de novo.') : ''].filter(Boolean);
    return `<div class="small" style="margin-top:8px">${X('Wind from', 'Vento de')} <b>${ctx.compassOf(p.dir)} ${nf(p.v, 1)} m/s</b>${pass.now ? ` (${nowText()})` : ''} · ${H.cp_source === 'cfd' ? X('pressures of the wind simulation of this house', 'pressões da simulação de vento desta casa') : X('generic wind pressures: this analysis had no wind simulation', 'pressões de vento genéricas: esta análise não teve simulação de vento')}</div>
      ${warn.map(w => `<div class="small" style="color:#f5b942">⚠ ${w}</div>`).join('')}
      ${group('open', X('OPEN', 'ABRIR'), '#2ecc71')}${group('shut', X('SHUT', 'FECHAR'), '#ff7b7f')}
      ${any.length ? `<details class="small"><summary>${X('Hardly matters', 'Tanto faz')} (${any.length})</summary>${any.map(c => fullName(c.o)).join('<br>')}</details>` : ''}
      <table id="passTable"><tr><th>${X('Fresh air', 'Ar novo')}</th><th>${X('Before', 'Antes')}</th><th>${X('This way', 'Assim')}</th></tr>${p.goals.map((i, n) => `<tr><td>${rn(rooms[i].room)}</td><td>${q(p.before[n])} m³/h</td><td><b>${q(p.after[n])} m³/h</b> <span class="mut">${nf(p.after[n] / vol(i), 0)}×/h</span></td></tr>`).join('')}</table>
      <button data-act="unpass" style="width:100%;margin-top:6px">${X('Put it back as it was', 'Voltar como estava')}</button>`;
  }

  // ------------------------------------------------------------ the tab
  const tab = $('tab-live'), pop = $('livePop'), bar = $('liveBar'), say = $('liveSay');
  const btn = (attrs, on, txt, label) => `<button ${attrs} class="${on ? 'on' : ''}" aria-pressed="${!!on}" aria-label="${label}">${txt}</button>`;
  const onOff = (k, key, txt, title = '') => btn(`data-op="${k}" data-key="${key}" title="${title}"`, state[k][key], txt, `${fullName(H.openings[k])}: ${txt}`);
  const noShutter = o => !o.shutter;
  function controls({ o, k }) {
    const open = onOff(k, 'open', state[k].open ? X('Open', 'Aberta') : X('Shut', 'Fechada'));
    return o.kind === 'door' ? open : open + onOff(k, 'screen', X('Screen', 'Mosquiteiro')) + onOff(k, 'shutter', X('Shutter', 'Persiana') + (noShutter(o) ? '*' : ''), shutterOf(H, o).label[ctx.lang()]);
  }
  function gearButtons(i) {                                // people and machines of a room
    const g = gear[i], name = rn(rooms[i].room), b = (key, on, txt) => btn(`data-gear="${key}" data-i="${i}"`, on, txt, `${name}: ${txt}`);
    return `<span class="stepper"><button data-gear="people-" data-i="${i}" aria-label="${X('One person less in', 'Uma pessoa a menos em')} ${name}">−</button><span>${g.people} ${X(g.people === 1 ? 'person' : 'people', g.people === 1 ? 'pessoa' : 'pessoas')}</span><button data-gear="people+" data-i="${i}" aria-label="${X('One more person in', 'Mais uma pessoa em')} ${name}">+</button></span>`
      + (rooms[i].kind === 'kitchen' || g.stove ? b('stove', g.stove, X('Stove', 'Fogão')) : '') + b('device', g.device, X('TV / computer', 'TV / computador')) + b('fan', g.fan, X('Fan', 'Ventilador')) + b('ac', g.ac, X('Air conditioner', 'Ar-condicionado'))
      + (g.ac ? `<span class="stepper"><button data-gear="set-" data-i="${i}" aria-label="${X('Colder', 'Mais frio')}">−</button><span>${g.set} °C</span><button data-gear="set+" data-i="${i}" aria-label="${X('Warmer', 'Mais quente')}">+</button></span>` : '');
  }
  const delta = d => Math.abs(d) < 0.05 ? '–' : `<b style="color:${d < 0 ? '#56ccf2' : '#f2994a'}">${d > 0 ? '+' : '−'}${nf(Math.abs(d), 1)}°</b>`;
  const verdict = T => T > band[1] ? ['hot', X('hot', 'quente')] : T < band[0] ? ['cold', X('cold', 'frio')] : ['ok', 'ok'];
  const damp = i => { const h = main.humidity(i); return h === null ? '' : ` <span class="mut">${X('humidity', 'umidade')} ${nf(h)}%${h > 70 && feels(i) > 25 ? X(' (muggy)', ' (abafado)') : h < 30 ? X(' (dry)', ' (seco)') : ''}</span>`; };
  const effect = i => { const T = feels(i), [c, w] = verdict(T); return `<b>${rn(rooms[i].room)}: ${nf(T, 1)}°</b> <span class="chip ${c}">${w}</span>${damp(i)} ${Math.abs(T - was(i)) < 0.05 ? `<span class="mut">${X('no change yet', 'sem mudança ainda')}</span>` : `${delta(T - was(i))} <span class="mut">${X('because of you', 'por sua causa')}</span>`}`; };
  const flowText = k => {
    const f = main.flows[k], o = H.openings[k], q = v => `${nf(Math.round(m3h(v) / 10) * 10)} m³/h`, to = o.b < 0 ? X('outside', 'fora') : rn(H.rooms[o.b].room), here = rn(H.rooms[o.a].room);
    if (m3h(Math.max(f.in, f.out)) < 5) return X('Hardly any air passes', 'Quase não passa ar');
    if (Math.min(f.in, f.out) > 0.35 * Math.max(f.in, f.out)) return X(`Air both ways: ${q(f.in)} in, ${q(f.out)} out`, `Ar nos dois sentidos: ${q(f.in)} entrando, ${q(f.out)} saindo`);
    return f.out > f.in ? `${here} → ${to}: ${q(f.out)}` : `${to} → ${here}: ${q(f.in)}`;
  };
  const keep = fn => {                                     // the buttons are written again after every change: the keyboard focus goes back to the same one
    const a = document.activeElement, box = a?.closest('#tab-live, #livePop, #liveBar'), d = a?.dataset, q = !box ? '' : a.id ? `#${a.id}` : ['op', 'key', 'gear', 'i', 'all', 'act', 'room', 'goal'].filter(n => d[n] !== undefined).map(n => `[data-${n}="${d[n]}"]`).join('');
    fn(); if (q) document.querySelector(`#${box.id} ${q}`)?.focus({ preventScroll: true });
  };
  const build = () => keep(() => { buildBar(); buildTab(); });
  function buildBar() {
    const names = innerWidth < 1000 ? { 0: X('paused', 'pausado'), 1: 'real', 60: '1 min/s', 600: '10 min/s', 3600: '1 h/s' } : { 0: X('paused', 'pausado'), 1: X('real time', 'tempo real'), 60: X('1 min per second', '1 min por segundo'), 600: X('10 min per second', '10 min por segundo'), 3600: X('1 h per second', '1 h por segundo') };
    bar.innerHTML = `<div class="lstat"><b id="liveClock"></b> <span class="mut" id="liveOut"></span></div>
      <div class="lbar"><select id="liveSpeed" aria-label="${X('Speed of the clock', 'Velocidade do relógio')}">${SPEEDS.map(v => `<option value="${v}" ${v === speed ? 'selected' : ''}>${v ? '▶' : '❚❚'} ${names[v]}</option>`).join('')}</select>
      <button data-all="open">${X('Open all', 'Abrir tudo')}</button><button data-all="shut">${X('Shut all', 'Fechar tudo')}</button><button data-act="leave">✕ ${X('Leave', 'Sair')}</button></div>
      <button data-act="goPass">${X('Get air through a room', 'Passar ar nos ambientes')}</button>`;
  }
  function buildTab() {
    const row = c => `<div class="lrow" title="${(c.o.el || '').replace(/"/g, '')}"><span class="lname">${where(c.o)}${place(c.o) ? `<span class="mut"> · ${place(c.o)}</span>` : ''}</span><span class="lbtn">${controls(c)}</span></div>`;
    const anyNo = CTRL.some(({ o }) => o.kind === 'window' && noShutter(o)), times = nf(RATE, RATE % 1 ? 1 : 0);
    tab.innerHTML = `${passHtml()}<table id="liveTable"></table>
      <div class="lroom"><b>${rn(rooms[picked].room)}</b> <span class="mut">${X('what is on in this room', 'o que tem neste ambiente')}</span> <span id="liveHum"></span><div class="lbtn wrap">${gearButtons(picked)}</div></div>
      <canvas id="liveChart" width="800" height="250" style="width:100%;margin:6px 0" role="img" aria-label="${X('Temperature of the chosen room over time', 'Temperatura do ambiente escolhido ao longo do tempo')}"></canvas>
      <div class="small mut" id="liveChartText"></div>
      <h3>${X('Try', 'Experimente')}</h3>
      <div class="row small"><button data-act="hot">${X('Hot summer night', 'Noite quente de verão')}</button><button data-all="night">${X('Mosquito night: only screened windows open', 'Noite com mosquito: só janela com tela aberta')}</button><button data-all="reset">${X('As in the analysis', 'Como na análise')}</button><button data-act="mark">${X('Compare from now on', 'Comparar a partir de agora')}</button></div>
      <h3>${X('Windows', 'Janelas')}</h3>${CTRL.filter(c => c.o.kind === 'window').map(row).join('')}
      <h3>${X('Doors', 'Portas')}</h3>${CTRL.filter(c => c.o.kind === 'door').map(row).join('')}
      ${anyNo ? `<div class="small mut">* ${X('This window has no shutter in the project; it is simulated as', 'Esta janela não tem persiana no projeto; é simulada como')}: ${H.shutters[H.default_shutter].label[ctx.lang()]}.</div>` : ''}
      <label class="small"><input type="checkbox" id="liveNum" ${numbers ? 'checked' : ''}> <span>${X('Air flow numbers on every opening', 'Números do ar em todas as aberturas')}</span></label>
      <details class="mnote" style="margin-top:8px"><summary>${X('How far to trust this', 'Até onde confiar')}</summary><div class="mbody">${X(
      `Calculated live: the air through every opening (wind of the hour${H.cp_source === 'cfd' ? ', with the pressures of the wind simulation of this house' : ', with generic pressures: this analysis had no wind simulation'}, plus warm air rising) and the temperature of every room (sun, walls, roof, floor).\nIt is a quick version of the EnergyPlus model. Checked on three houses, its room temperatures were typically 0.3 to 0.6 °C off EnergyPlus.\nThe dots follow a 3D simulation of the air inside each room, on a coarse grid of about 25 cm, drawn ${times} times as fast as the real air. It shows the main paths, not small swirls. Checked against two measured rooms: in one (IEA Annex 20, laser) the speeds were 6 to 10 % of the inlet speed off; in an office with two people, computers and lamps (MIT), the temperatures were 0.8 °C off. It was not checked against a room with a stove or an air conditioner. Furniture blocks the air. ${ownWind ? 'Outside, a coarser simulation (cells of about 50 cm) bends the wind around the house, the walls and the neighbours; the pressures on the openings do not come from it.' : 'Outside, the dots follow the wind simulation of this house, the same kind that gives the pressures on the openings. Opening a window does not change that wind.'}\nInsect screen: the drag of a common 18 x 16 mesh, by a published law, so it holds back more air when the wind is weak.\nPeople, stove, TV, fan and air conditioner start switched off. Each person gives ${GEAR.person} W, a stove burner ${GEAR.stove} W, a TV or computer ${GEAR.device} W (typical values). The fan does not cool the room: it makes you feel up to ${nf(GEAR.fanFeel, 1)} °C cooler when it is warm. The air conditioner has the size usually sold for the room.\nHumidity: what the outside air brings, people (55 g of water an hour each), cooking, what the air conditioner dries, and what walls, furniture and cloth take up and give back, from laboratory values for each material. With a typical amount of furniture this followed the humidity measured in a real room for three days to within 1 to 3 points; the amount in your house is an assumption. Showers and wet clothes are not counted. This mode does not change the results of the analysis or the reports.\nAir through the rooms: it tries the combinations of open and shut windows and doors with the pressure the wind makes on each opening${H.cp_source === 'cfd' ? ' (from the wind simulation of this house)' : ''} and keeps the one that brings the most outdoor air to the chosen rooms, without pulling air from the bathrooms into the house. It assumes a steady wind and windows open all the way; gusts and rain are not counted, and it was not compared with measurements in the house. The wind measured at the airport is real, but it is that of an open field some kilometres away, read once an hour; the forecast is a weather model (Open-Meteo), whose points are several kilometres apart, so a more exact position chooses the right point but does not make it a measurement at your door.`,
      `Calculado ao vivo: o ar que passa em cada abertura (vento da hora${H.cp_source === 'cfd' ? ', com as pressões da simulação de vento desta casa' : ', com pressões genéricas: esta análise não teve simulação de vento'}, mais o ar quente que sobe) e a temperatura de cada ambiente (sol, paredes, cobertura, piso).\nÉ uma versão rápida do modelo do EnergyPlus. Conferida em três casas, a temperatura dos ambientes ficou tipicamente a 0,3 a 0,6 °C da dele.\nOs pontinhos seguem uma simulação 3D do ar dentro de cada ambiente, em uma malha grossa de uns 25 cm, desenhada ${times} vezes mais rápida que o ar real. Ela mostra os caminhos principais, não os redemoinhos pequenos. Conferida com duas salas medidas: em uma (IEA Annex 20, a laser) errou de 6 a 10 % da velocidade de entrada do ar; em um escritório com duas pessoas, computadores e lâmpadas (MIT), errou 0,8 °C na temperatura. Não foi conferida com uma sala com fogão ou ar-condicionado. Os móveis barram o ar. ${ownWind ? 'Lá fora, uma simulação mais grossa (células de uns 50 cm) desvia o vento em volta da casa, dos muros e dos vizinhos; as pressões nas aberturas não vêm dela.' : 'Lá fora, os pontinhos seguem a simulação de vento desta casa, do mesmo tipo da que dá as pressões nas aberturas. Abrir uma janela não muda esse vento.'}\nMosquiteiro: a resistência de uma tela comum de malha 18 x 16, por uma lei publicada; por isso ele segura mais o ar quando o vento é fraco.\nPessoas, fogão, TV, ventilador e ar-condicionado começam desligados. Cada pessoa solta ${GEAR.person} W de calor, uma boca do fogão ${GEAR.stove} W, uma TV ou computador ${GEAR.device} W (valores típicos). O ventilador não esfria o ambiente: ele faz você sentir até ${nf(GEAR.fanFeel, 1)} °C a menos quando está quente. O ar-condicionado tem o tamanho que se costuma vender para o ambiente.\nUmidade: a que o ar de fora traz, a das pessoas (55 g de água por hora cada), a do fogão, a que o ar-condicionado seca e a que paredes, móveis e tecidos absorvem e devolvem, com valores de laboratório para cada material. Com uma quantidade típica de móveis, isso acompanhou por três dias a umidade medida em um quarto real, com erro de 1 a 3 pontos; a quantidade na sua casa é uma suposição. Banho e roupa molhada não entram. Este modo não muda os resultados da análise nem os relatórios.\nPassar ar nos ambientes: testa as combinações de janelas e portas abertas e fechadas com a pressão que o vento faz em cada abertura${H.cp_source === 'cfd' ? ' (da simulação de vento desta casa)' : ''} e fica com a que leva mais ar de fora aos ambientes escolhidos, sem puxar ar dos banheiros para a casa. Supõe vento constante e janelas abertas até o fim; rajadas e chuva não entram, e não foi comparado com medições na casa. O vento medido no aeroporto é real, mas é o de um campo aberto a alguns quilômetros, lido uma vez por hora; a previsão é de um modelo meteorológico (Open-Meteo), com pontos a vários quilômetros uns dos outros: uma posição mais exata escolhe o ponto certo, mas não a transforma em medição na sua porta.`)}</div></details>`;
    paint(true);
  }
  function paint(force) {
    if (!on || !main) return;
    band = comfort(); hemi.intensity = Math.max(hemi.intensity, 1.1);      // at night the house must still be seen
    for (const zn of zoneNames) {
      const z = zoneMeshes[zn], i = roomIx[roomOf(zn)]; z.mesh.visible = S.model === 'ifc'; z.sprite.visible = $('labels').checked;
      const T = i === undefined ? wx.To : feels(i), d = i === undefined ? 0 : T - was(i), c = colourOf(T); z.mesh.material.color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255, THREE.SRGBColorSpace);
      if ($('labels').checked) { const t = `${rn(zn)}\n${nf(T, 1)}°C${Math.abs(d) >= 0.05 ? `  (${d > 0 ? '+' : '−'}${nf(Math.abs(d), 1)})` : ''}`; if (z.liveText !== t || force) setSprite(z.sprite, z.liveText = t); }
    }
    ctx.legend(X('Temperature of the air and of the rooms', 'Temperatura do ar e dos ambientes'), [band[0] - 7, band[0] - 3.5, band[0], (band[0] + band[1]) / 2, band[1], band[1] + 3.5, band[1] + 7].map(colourOf), [`${nf(band[0] - 7)}° ${X('cold', 'frio')}`, `${nf(band[0])}°`, 'ok', `${nf(band[1])}°`, `${X('hot', 'quente')} ${nf(band[1] + 7)}°`]);
    drawArrows();
    if ($('liveClock')) { $('liveClock').textContent = `${ctx.dateOf(Math.floor(main.t / 24) + 1)} ${ctx.fmtHour(main.t % 24)}`; $('liveOut').textContent = `· ${X('outside', 'lá fora')} ${nf(wx.To, 1)} °C · ${X('wind', 'vento')} ${ctx.compassOf(wx.dir)} ${nf(wx.v, 1)} m/s`; }
    const res = pop.querySelector('.res'); if (res) res.innerHTML = result();
    if (tab.classList.contains('hide') || !$('liveTable')) return;
    const inflow = rooms.map(() => 0); OPS.forEach(({ o, k }) => { const f = main.flows[k]; inflow[o.a] += f.in; if (o.b >= 0 && o.b < nr) inflow[o.b] += f.out; });
    keep(() => { $('liveTable').innerHTML = `<tr><th>${X('Room', 'Ambiente')}</th><th>${X('Feels', 'Sensação')}</th><th title="${X('against the house left as it was', 'em relação à casa deixada como estava')}">${X('Your effect', 'Seu efeito')}</th><th title="${X('air entering the room from outside and from the other rooms', 'ar que entra no ambiente, de fora e dos outros ambientes')}">${X('Air in (m³/h)', 'Ar entrando (m³/h)')}</th></tr>`
      + rooms.map((r, i) => { const T = feels(i), [c, w] = verdict(T); return `<tr class="${i === picked ? 'sel' : ''}" data-row="${i}"><td><button class="link" data-room="${i}" aria-pressed="${i === picked}">${rn(r.room)}</button></td><td>${nf(T, 1)}° <span class="chip ${c}">${w}</span></td><td>${delta(T - was(i))}</td><td>${nf(Math.round(m3h(inflow[i]) / 10) * 10)}</td></tr>`; }).join(''); });
    if ($('liveHum')) $('liveHum').innerHTML = damp(picked);
    if (pass.plan) { const open = $('passPlan').querySelector('details')?.open; keep(() => { $('passPlan').innerHTML = planHtml(); }); if (open) $('passPlan').querySelector('details').open = true; }
    chart();
  }
  function chart() {
    const cv = $('liveChart'), c = cv.getContext('2d'), W = cv.width, Q = cv.height; c.clearRect(0, 0, W, Q);
    $('liveChartText').innerHTML = `<span style="color:#f5b942">━</span> ${rn(rooms[picked].room)} &nbsp; <span style="color:#f5b942">┅</span> ${X('left as it was', 'como estava')} &nbsp; <span style="color:#9fb0c5">━</span> ${X('outside', 'lá fora')}`;
    if (hist.length < 2) return;
    const ys = hist.flatMap(h => [h.To, h.a[picked], h.b[picked]]), lo = Math.floor(Math.min(...ys)), hi = Math.max(Math.ceil(Math.max(...ys)), lo + 2), X0 = 58, x = i => X0 + (W - X0 - 8) * i / (hist.length - 1), y = T => Q - 34 - (Q - 48) * (T - lo) / (hi - lo);
    c.font = '22px Segoe UI, Arial'; c.fillStyle = '#9fb0c5'; c.strokeStyle = '#223045'; c.lineWidth = 1; const st = Math.max(1, Math.ceil((hi - lo) / 4));
    for (let T = lo; T <= hi; T += st) { c.beginPath(); c.moveTo(X0, y(T)); c.lineTo(W, y(T)); c.stroke(); c.fillText(`${T}°`, 12, y(T) + 7); }
    c.fillText(ctx.fmtHour(hist[0].t % 24), X0, Q - 8); const end = ctx.fmtHour(hist[hist.length - 1].t % 24); c.fillText(end, W - 8 - c.measureText(end).width, Q - 8);
    const line = (f, colr, dash = []) => { c.beginPath(); hist.forEach((h, i) => i ? c.lineTo(x(i), y(f(h))) : c.moveTo(x(i), y(f(h)))); c.strokeStyle = colr; c.lineWidth = 3; c.setLineDash(dash); c.stroke(); c.setLineDash([]); };
    line(h => h.To, '#9fb0c5'); line(h => h.b[picked], '#f5b942', [9, 7]); line(h => h.a[picked], '#f5b942');
  }

  // ------------------------------------------------------------ the card of an opening or of a room, over the 3D view
  let card = null;                                         // {k} an opening, {room} a room, {choose: [k, ...]} things too close to each other under a finger
  const result = () => !card || card.choose ? '' : card.room !== undefined ? effect(card.room) : `${[H.openings[card.k].a, H.openings[card.k].b].filter(i => i >= 0 && i < nr).map(effect).join('<br>')}<br><span class="mut">${flowText(card.k)}</span>`;
  function popup(next, x, y) {
    card = next; sel = card?.k ?? -1; if (!card) { pop.classList.add('hide'); if (main) drawArrows(); return; }
    const c = card.k !== undefined && CTRL.find(q => q.k === card.k), title = c ? fullName(c.o) : card.room !== undefined ? rn(rooms[card.room].room) : X('Which one?', 'Qual delas?');
    keep(() => { pop.innerHTML = `<div class="phead"><b>${title}</b><button data-act="close" aria-label="${X('Close', 'Fechar')}">✕</button></div><div class="lbtn wrap">${c ? controls(c) : card.room !== undefined ? gearButtons(card.room) : card.choose.map(k => `<button data-act="pick" data-i="${k}">${fullName(H.openings[k])}</button>`).join('')}</div><div class="res small"></div>`; });
    pop.classList.remove('hide'); pop.querySelector('.res').innerHTML = result(); drawArrows();
    if (x !== undefined) { const b = pop.getBoundingClientRect(); pop.style.left = `${Math.max(8, Math.min(innerWidth - b.width - 8, x + 14))}px`; pop.style.top = `${Math.max(8, Math.min(innerHeight - b.height - 84, y + 14))}px`; }      // on a small screen the style sheet docks it at the bottom
  }

  // ------------------------------------------------------------ changing things
  function changed(msg) { ctx.changed?.(); main.solveAir(state, wx); dirty = true; lastField = 0; build(); if (card) popup(card); if (msg) say.textContent = msg; }
  function toggle(k, key, value = !state[k][key]) { state[k][key] = value; const s = state[k]; changed(`${fullName(H.openings[k])}: ${s.open ? X('open', 'aberta') : X('shut', 'fechada')}${s.screen ? X(', screen on', ', com mosquiteiro') : ''}${s.shutter ? X(', shutter down', ', persiana fechada') : ''}`); }
  function setGear(i, what) {
    const g = gear[i], step = { 'people+': ['people', 1, 0, 20], 'people-': ['people', -1, 0, 20], 'set+': ['set', 1, 16, 30], 'set-': ['set', -1, 16, 30] }[what];
    if (step) g[step[0]] = Math.min(step[3], Math.max(step[2], g[step[0]] + step[1])); else if (what === 'fan' || what === 'ac') g[what] = !g[what]; else g[what] = g[what] ? 0 : 1;
    changed(`${rn(rooms[i].room)}: ${g.people} ${X('people', 'pessoas')}${g.stove ? X(', stove', ', fogão') : ''}${g.fan ? X(', fan', ', ventilador') : ''}${g.ac ? X(`, air conditioner at ${g.set} °C`, `, ar-condicionado em ${g.set} °C`) : ''}`);
  }
  function setAll(what) {
    forget(); if (what === 'reset') { state = initialState(H); gear = noGear(H); }
    else for (const { o, k } of CTRL) { if (what === 'night') { if (o.kind === 'window' && H.rooms[o.a].kind !== 'bathroom') state[k].open = state[k].screen; } else if (what === 'open') { state[k].open = true; state[k].shutter = false; } else state[k].open = false; }
    changed({ open: X('Everything open', 'Tudo aberto'), shut: X('Everything shut', 'Tudo fechado'), night: X('Only screened windows open', 'Só janelas com tela abertas'), reset: X('As in the analysis', 'Como na análise') }[what]);
  }
  const ACT = { leave: () => ctx.leave(), close: () => popup(null), hot: hotNight, goPass: () => ctx.openLive(), findMe, noPlace: () => { localStorage.removeItem(PLACE); setWind('now'); }, pass: findPass, unpass: () => { state = pass.plan.from; forget(); changed(X('Back as it was', 'De volta como estava')); }, mark: () => { ref = main.clone(); refState = copyState(state); refGear = gear.map(g => ({ ...g })); ref.solveAir(refState, wx); hist = []; paint(true); say.textContent = X('Comparing from now on', 'Comparando a partir de agora'); } };
  const press = e => {
    const b = e.target.closest('button, tr[data-row]'); if (!b) return; const d = b.dataset;
    if (d.op !== undefined) toggle(+d.op, d.key); else if (d.gear) setGear(+d.i, d.gear); else if (d.all) setAll(d.all);
    else if (d.goal) { const g = pass.goals, set = d.goal === 'beds' ? BEDS : [+d.goal], off = set.every(i => g.has(i)); set.forEach(i => off ? g.delete(i) : g.add(i)); if (pass.plan && g.size) findPass(); else build(); }
    else if (d.act === 'pick') popup({ k: +d.i }); else if (d.act) ACT[d.act](); else if (d.room !== undefined || d.row !== undefined) { picked = +(d.room ?? d.row); build(); }
  };
  for (const box of [tab, pop, bar]) box.addEventListener('click', press);
  tab.addEventListener('change', e => { const { id, checked, value } = e.target; if (id === 'liveNum') { numbers = checked; paint(true); }
    else if (id === 'passPlace') { const m = value.match(/-?\d+(?:\.\d+)?/g) || []; setPlace(+(m[0] ?? NaN), +(m[1] ?? NaN)); }
    else if (id === 'passWind') setWind(value); else if (id === 'passDir' || id === 'passV') { if (id === 'passDir') pass.dir = +value; else pass.v = Math.min(20, Math.max(0, +value || 0)); windChanged(); if (pass.plan) findPass(); else changed(); }
    else if (id === 'passOuter' || id === 'passScreen') { pass[id === 'passOuter' ? 'outer' : 'screened'] = checked; if (pass.plan) findPass(); } });
  bar.addEventListener('change', e => { if (e.target.id === 'liveSpeed') { speed = +e.target.value; acc = 0; ctx.changed?.(); } });
  addEventListener('keydown', e => { if (on && e.key === 'Escape' && card) popup(null); });
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), tmp = new THREE.Vector3(); let down = null, touches = 0;
  const aim = e => { mouse.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); ray.setFromCamera(mouse, camera); group.updateMatrixWorld(true); };
  const onScreen = it => { it.proxy.getWorldPosition(tmp).project(camera); return [(tmp.x + 1) / 2 * innerWidth, (1 - tmp.y) / 2 * innerHeight]; };
  function hit(e) {                                        // of the openings under the mouse, the one whose middle is nearest to it (one can stand behind another)
    const far = it => { const [x, y] = onScreen(it); return Math.hypot(x - e.clientX, y - e.clientY); };
    return ray.intersectObjects(items.map(i => i.proxy), false).map(h => h.object.userData.it).sort((p, q) => far(p) - far(q))[0] || null;
  }
  function near(e) {                                       // a finger is wider than a door seen from above: the openings around the touch, nearest first
    const c = items.map(it => { const [x, y] = onScreen(it); return { it, d: Math.hypot(x - e.clientX, y - e.clientY) }; }).filter(q => q.d < 26).sort((a, b) => a.d - b.d);
    return c.filter(q => q.d < c[0].d + 9).slice(0, 3).map(q => q.it);
  }
  const roomAt = () => { const h = ray.intersectObjects(zoneNames.map(zn => zoneMeshes[zn].mesh), false)[0]; return h ? roomIx[roomOf(zoneNames.find(zn => zoneMeshes[zn].mesh === h.object))] : undefined; };
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', e => { touches = e.isPrimary ? 1 : 2; down = touches > 1 || ctx.sheetOpen() ? null : [e.clientX, e.clientY]; }, true);      // before the page's own handler, which closes an open sheet on a tap
  dom.addEventListener('pointermove', e => { if (!on || e.buttons || e.pointerType === 'touch' || S.model !== 'ifc') return; aim(e); const it = hit(e); if (it !== hot) { if (hot) hot.proxy.visible = false; hot = it; if (it) it.proxy.visible = true; dom.style.cursor = it ? 'pointer' : ''; dom.title = it ? fullName(it.o) : ''; drawArrows(); } });
  dom.addEventListener('pointerup', e => {
    if (!on || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6 || S.model !== 'ifc') return;
    aim(e); const finger = e.pointerType === 'touch', its = finger ? near(e) : [hit(e)].filter(Boolean);
    if (its.length > 1) return popup({ choose: its.map(i => i.k) }, e.clientX, e.clientY);
    if (its.length) { if (!finger && its[0].o.kind === 'door') toggle(its[0].k, 'open'); return popup({ k: its[0].k }, e.clientX, e.clientY); }
    const i = roomAt(); if (i === undefined) return popup(null);
    picked = i; build(); popup({ room: i }, e.clientX, e.clientY);
  });

  // ------------------------------------------------------------ on / off / every frame
  function enable(v) {
    if (v === on) return; on = v; followed = false; theirs = null; group.visible = v; bar.classList.toggle('hide', !v);
    items.forEach(it => { if (it.src) it.src.mesh.visible = !v; });
    if (v) { restart(); air.forEach((f, i) => { for (let q = 3; q < f.length; q += 4) f[q] = main.Ta[i]; }); if (worker) worker.postMessage({ run: true }); else startAir(); feedAir(); P.forEach(p => { spawn(p, true); p.age = Math.random() * p.life; }); build(); }
    else { forget(); pass.wind = 'clock'; todayOff(); worker?.postMessage({ run: false }); popup(null); if (hot) hot.proxy.visible = false; hot = null; dom.style.cursor = ''; dom.title = ''; }
  }
  function frame(dt, now) {
    if (!on || spinning) return;
    group.visible = S.model === 'ifc'; if (!group.visible) return;
    if (speed) advance(dt);
    if (dirty && now - lastField > 150) { lastField = now; dirty = false; feedAir(); }
    moveLeaves(dt); moveParticles(dt);
    if (now - lastPaint > 300) { lastPaint = now; own = true; S.doy = Math.floor(main.t / 24) + 1; S.hour = main.t % 24; ctx.refresh(); own = false; }
  }
  /** Called at the end of every refresh() of the viewer: draws the live values over it, and starts over when the date or time was changed by hand. */
  function afterRefresh() {
    if (!on) return;
    if (!own && Math.abs(clockT() - main.t) > 0.02) { clearTimeout(spinning); spinning = setTimeout(() => { spinning = null; if (todayOff()) { pass.wind = 'clock'; forget(); } restart(); build(); ctx.changed?.(); }, 160); return; }
    paint(false);
  }
  // ---- two versions side by side (compare.js): the openings, the people and machines and the clock of the other version
  const share = () => ({ t: main.t, speed, wind: main.hold, dT: main.dT, patm: H.patm, ops: CTRL.map(({ o, k }) => ({ kind: o.kind, c: o.c, el: o.el, s: { ...state[k] } })), gear: Object.fromEntries(rooms.map((r, i) => [r.room, { ...gear[i] }])), picked: rooms[picked].room });
  let theirs = null, followed = false;
  function follow(q) {
    const first = !followed || Math.abs(q.t - main.t) > 3; followed = true; if (first) { S.doy = Math.floor(q.t / 24) + 1; S.hour = q.t % 24; restart(); } main.t = ref.t = q.t; acc = 0; speed = q.speed;
    const was = theirs; theirs = q; const base = initialState(H);
    for (const { o, k } of CTRL) {
      const at = r => r.ops.map((p, i) => ({ p, i, d: p.kind === o.kind ? Math.hypot(p.c[0] - o.c[0], p.c[1] - o.c[1]) : 9 })).sort((a, b) => a.d - b.d)[0], m = at(q); if (!m || m.d > 0.6) continue;
      state[k].open = m.p.s.open;                         // open or shut goes with the other version; a screen or a shutter only when somebody changed it there, because that can be the very difference between the two
      for (const key of ['screen', 'shutter']) { const w = was?.ops[m.i]; if (w && w.s[key] !== m.p.s[key]) state[k][key] = m.p.s[key]; else if (!was) state[k][key] = base[k][key]; }
    }
    rooms.forEach((r, i) => { if (q.gear[r.room]) gear[i] = { ...q.gear[r.room] }; }); main.hold = ref.hold = q.wind || null; main.dT = ref.dT = q.dT || 0; H.patm = q.patm || KPA; wx = main.weather(main.t); main.solveAir(state, wx); ref.solveAir(refState, wx); dirty = true; lastField = 0; paint(true);
  }
  const RANK = { bedroom: 0, living: 1, kitchen: 2 }, roomList = () => rooms.map((r, i) => ({ r, i })).sort((a, b) => (RANK[a.r.kind] ?? 3) - (RANK[b.r.kind] ?? 3) || a.i - b.i).map(q => q.r.room), feelsIn = room => roomIx[room] === undefined || !main ? null : feels(roomIx[room]);
  return { share, follow, roomList, feelsIn, enable, frame, afterRefresh, relabel: () => { arrows.forEach(a => { a.txt = ''; }); if (on) { build(); if (card) popup(card); } }, closeCard: () => popup(null), get pass() { return pass; }, setWind, findPass, labels: () => on ? arrows.filter(a => a.sp.visible).map(a => a.sp) : [], toggle, setAll, setGear, popup, get gear() { return gear; }, get air() { return air; }, get airMs() { return airMs; }, get airRuns() { return airRuns; }, get on() { return on; }, get main() { return main; }, get ref() { return ref; }, get state() { return state; }, items, CTRL, set speed(v) { speed = v; }, screenOf: k => onScreen(items.find(i => i.k === k)) };
}
