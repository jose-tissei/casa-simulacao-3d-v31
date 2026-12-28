import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { createCompare, paintFigure, frames } from './compare.js?v=1';

const EMBED = new URLSearchParams(location.search).has('embed');      // shown inside another copy of this page, which moves the camera and the clock (compare.js)
if (EMBED) document.body.classList.add('embed');

const [geo, hourly, stat, engineModels] = await Promise.all([
  fetch('data/geometry.json').then(r => r.json()),
  fetch('data/hourly.json').then(r => r.json()),
  fetch('data/static.json').then(r => r.json()),
  fetch('data/engine_models.json').then(r => r.ok ? r.json() : null).catch(() => null),
]);

const CUR = stat.project.currency || 'R$';
const st = () => stat.project.season_text[LANG];                           // {sum, win}: months of the summer / winter in this hemisphere
// ---------------------------------------------------------------- language (pt-BR default, en available) -------------------
const hashLang = new URLSearchParams(location.hash.slice(1)).get('lang');
let LANG = ['pt', 'en'].includes(hashLang) ? hashLang : (localStorage.getItem('lang') || 'pt');
let bioPick = '';            // biophilia room slug from a deep link (index.html#bio=...), reused when the Biofilia tab is built
let SC = stat.scales[LANG];
const X = (en, pt) => LANG === 'pt' ? pt : en;                          // text in the current language
const rn = n => LANG === 'pt' ? (stat.names_pt[n] ?? n) : n;            // room name
const nf = (v, d = 0) => (v !== null && v !== undefined && !Number.isNaN(v)) ? Number(v).toLocaleString(LANG === 'pt' ? 'pt-BR' : 'en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const MONTHS_L = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], pt: ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'] };
const monthsShort = () => MONTHS_L[LANG];
const dateStr = iso => { const d = new Date(iso + 'T12:00:00'); return `${d.getDate()} ${MONTHS_L[LANG][d.getMonth()]}`; };

// ---------------------------------------------------------------- scene -------------------------------------------
const view = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const PROJ = stat.project, SK = Math.max(PROJ.size / 23, 0.5);        // SK = size of the building relative to the original house
const CENTER = new THREE.Vector3(PROJ.center[0], 1.0 * SK, -PROJ.center[1]);            // model (x, y) -> three (x, up, -y)
const m2t = (x, y, z = 0) => new THREE.Vector3(x, z, -y);       // model Z-up (x west, y south) -> three Y-up
const srgb = (r, g, b) => { const c = new THREE.Color(); c.setRGB(r, g, b, THREE.SRGBColorSpace); return c; };

// ground, street
const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshStandardMaterial({ color: srgb(0.36, 0.46, 0.32), roughness: 1 }));
ground.rotation.x = -Math.PI / 2; ground.position.set(CENTER.x, -0.12, CENTER.z); ground.receiveShadow = true; scene.add(ground);
// the street runs along the side the front faces: true azimuth FRONT_AZ (project.json front_azimuth_deg; data exported before it was written: 0 = north)
const FRONT_AZ = PROJ.has_street ? (PROJ.front_azimuth_deg ?? 0) : null;
const azDir = az => new THREE.Vector3(-Math.sin(az * Math.PI / 180), 0, Math.cos(az * Math.PI / 180));   // horizontal unit vector toward true azimuth az (three: north +z, east -x)
const street = new THREE.Mesh(new THREE.PlaneGeometry(400, 9).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: srgb(0.30, 0.31, 0.33), roughness: 1 }));
if (FRONT_AZ !== null) {
  const d = azDir(FRONT_AZ), pts = Object.values(geo.zones).flat();
  const reach = pts.length ? Math.max(...pts.map(p => (p[0] - CENTER.x) * d.x + (-p[1] - CENTER.z) * d.z)) : PROJ.size / 2;   // floor plan's farthest point toward the front
  const off = reach + 11.5;                                       // a 7 m front yard, then the 9 m street (its centre line 11.5 m from the front)
  street.position.set(CENTER.x + d.x * off, -0.1, CENTER.z + d.z * off); street.rotation.y = -FRONT_AZ * Math.PI / 180;
  street.receiveShadow = true; scene.add(street);
}

// lights
const hemi = new THREE.HemisphereLight(0xbcd6ff, 0x6f7d5c, 0.5); scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1d0, 3);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(EMBED ? 2048 : 4096);
const sc = sun.shadow.camera; sc.left = -26 * SK; sc.right = 26 * SK; sc.top = 26 * SK; sc.bottom = -26 * SK; sc.near = 1; sc.far = 160 * SK;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
sun.target.position.copy(CENTER);
scene.add(sun, sun.target);
const sunBall = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffd23f }));
scene.add(sunBall);
const sunLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.5 }));
scene.add(sunLine);

// ---------------------------------------------------------------- house -------------------------------------------
const house = new THREE.Group(); scene.add(house);
const meshes = [];                  // {mesh, el, base: Float32Array, kind}
const hideable = [];                // roofs, gables, ceilings, beams, linings
const AROUND = new Set(PROJ.surroundings || []), MUTED = [0x8f / 255, 0x99 / 255, 0x8c / 255];      // neighbours and lot walls: greyed so that the house stands out
for (const el of geo.elements) {
  const v = el.v, f = el.f, n = f.length / 3;
  const pos = new Float32Array(n * 9), col = new Float32Array(n * 9);
  const c0 = srgb(...(AROUND.has(el.n) ? el.col.map((v, k) => 0.3 * v + 0.7 * MUTED[k]) : el.col));
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const vi = f[i * 3 + k] * 3, o = i * 9 + k * 3;
    pos[o] = v[vi]; pos[o + 1] = v[vi + 2]; pos[o + 2] = -v[vi + 1];
    col[o] = c0.r; col[o + 1] = c0.g; col[o + 2] = c0.b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeVertexNormals();
  const glass = el.c === 'IfcWindow' || el.tr > 0.2;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.0, side: THREE.DoubleSide,
                                                transparent: glass, opacity: glass ? 0.3 : 1, depthWrite: !glass });
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = !glass; mesh.receiveShadow = true;
  const lname = el.n.toLowerCase();
  const isRoof = el.rf !== undefined ? el.rf : (lname.includes('roof') && !lname.includes('lining') || lname.includes('gable'));
  const isCeil = el.c === 'IfcCovering' || el.c === 'IfcBeam';
  const entry = { mesh, el, base: col.slice(), kind: isRoof ? 'roof' : isCeil ? 'ceiling' : el.c };
  if (isRoof || isCeil) hideable.push(entry);
  meshes.push(entry); house.add(mesh);
}

// ---------------------------------------------------------------- engine models (EnergyPlus, Radiance, CFD) -------
const engineGroups = {};
const epHideable = [], radHideable = [];
function makeSensorTex() {
  const cv = document.createElement('canvas'); cv.width = cv.height = 64;
  const ctx = cv.getContext('2d');
  ctx.beginPath(); ctx.arc(32, 32, 24, 0, Math.PI * 2);
  ctx.fillStyle = '#ffd23f'; ctx.fill();
  ctx.lineWidth = 5; ctx.strokeStyle = '#1a2230'; ctx.stroke();
  return new THREE.CanvasTexture(cv);
}
function addEngineMesh(grp, m, addEdges, edgeAngle = 18) {
  const v = m.v, f = m.f, n = f.length / 3;
  const pos = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    const vi = f[i * 3 + k] * 3, o = i * 9 + k * 3;
    pos[o] = v[vi]; pos[o + 1] = v[vi + 2]; pos[o + 2] = -v[vi + 1];
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.computeVertexNormals();
  const baseOp = m.op ?? 1;
  const isTrans = baseOp < 0.99;
  const mat = new THREE.MeshStandardMaterial({
    color: srgb(m.col[0], m.col[1], m.col[2]), roughness: 0.78, metalness: 0.0, side: THREE.DoubleSide,
    transparent: isTrans, opacity: baseOp, depthWrite: !isTrans,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.castShadow = !isTrans && !m.rf; mesh.receiveShadow = true;
  let edges = null;
  if (addEdges) {
    edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(g, edgeAngle),
      new THREE.LineBasicMaterial({ color: 0x16202e, transparent: true, opacity: isTrans ? 0.45 : 0.62 }),
    );
    mesh.add(edges);
  }
  grp.add(mesh);
  return { mesh, edges, baseOp, cat: m.cat, rf: !!m.rf };
}
if (engineModels) {
  if (engineModels.ep?.meshes?.length) {
    const gEp = new THREE.Group(); gEp.visible = false;
    for (const m of engineModels.ep.meshes) {
      const e = addEngineMesh(gEp, m, true, 16);
      if (e.rf) epHideable.push(e);
    }
    scene.add(gEp); engineGroups.ep = gEp;
  }
  if (engineModels.rad?.meshes?.length) {
    const gRad = new THREE.Group(); gRad.visible = false;
    for (const m of engineModels.rad.meshes) {
      const e = addEngineMesh(gRad, m, m.cat === 'rad_window' || m.cat === 'rad_wall', 25);
      if (e.rf) radHideable.push(e);
    }
    const pts = engineModels.rad.sensors || [];
    if (pts.length >= 3) {
      const sp = new Float32Array(pts.length);
      for (let i = 0; i < pts.length; i += 3) { sp[i] = pts[i]; sp[i + 1] = pts[i + 2]; sp[i + 2] = -pts[i + 1]; }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
      const pmesh = new THREE.Points(sg, new THREE.PointsMaterial({
        map: makeSensorTex(), size: 0.24, sizeAttenuation: true, transparent: true, alphaTest: 0.15,
      }));
      pmesh.renderOrder = 12;
      gRad.add(pmesh);
    }
    scene.add(gRad); engineGroups.rad = gRad;
  }
  if (engineModels.cfd?.meshes?.length) {
    const gCfd = new THREE.Group(); gCfd.visible = false;
    for (const m of engineModels.cfd.meshes) addEngineMesh(gCfd, m, true, 22);
    scene.add(gCfd); engineGroups.cfd = gCfd;
  }
}

// ---------------------------------------------------------------- helpers -----------------------------------------
const dateOf = d => { const dt = new Date(2023, 0, d); return `${dt.getDate()} ${monthsShort()[dt.getMonth()]}`; };
const fmtHour = h => { const m = Math.round(h * 60) % 1440, hh = Math.floor(m / 60), mm = m % 60; return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`; };
const COMPASS = { en: ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'],
                  pt: ['N', 'NNE', 'NE', 'ENE', 'L', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'] };
const compassOf = deg => COMPASS[LANG][Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;

function solar(doy, hour, lat, lon, tz) {
  const rad = Math.PI / 180, g = 2 * Math.PI / 365 * (doy - 1 + (hour - 12) / 24);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const dec = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
              - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const tst = hour * 60 + eq + 4 * lon - 60 * tz, ha = (tst / 4 - 180) * rad, la = lat * rad;
  const cz = Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha);
  const zen = Math.acos(clamp(cz, -1, 1));
  const az = (Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(la) - Math.tan(dec) * Math.cos(la)) + Math.PI) / rad;
  return { elev: 90 - zen / rad, az: (az + 360) % 360 };
}
const { lat: LAT, lon: LON, tz: TZ } = stat.site;
// direction TO the sun in three coordinates: east = -x, north = +z
const sunVec = (elev, az) => { const e = elev * Math.PI / 180, a = az * Math.PI / 180;
  return new THREE.Vector3(-Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)); };

// colour ramps
function ramp(stops, t) {
  t = clamp(t, 0, 1) * (stops.length - 1); const i = Math.min(Math.floor(t), stops.length - 2), f = t - i;
  return stops[i].map((c, k) => lerp(c, stops[i + 1][k], f));
}
const VIRIDIS = [[68, 1, 84], [59, 82, 139], [33, 144, 141], [93, 201, 99], [253, 231, 37]];
const SUNRAMP = [[120, 130, 145], [250, 214, 80], [255, 150, 30]];
const COMFRAMP = [[215, 48, 39], [254, 224, 139], [26, 152, 80]];
const ENERGY = [[49, 54, 149], [116, 173, 209], [254, 224, 144], [244, 109, 67], [165, 0, 38]];
const css = c => `rgb(${c.map(Math.round).join(',')})`;
const toLinear = c => srgb(c[0] / 255, c[1] / 255, c[2] / 255);

// ---------------------------------------------------------------- sun path ----------------------------------------
const pathGroup = new THREE.Group(); scene.add(pathGroup);
for (const [d, colr] of [[355, 0xff8a3d], [80, 0x6fcf97], [172, 0x56ccf2]]) {
  const pts = [];
  for (let h = 0; h <= 24; h += 0.25) { const s = solar(d, h, LAT, LON, TZ); if (s.elev > 0) pts.push(CENTER.clone().add(sunVec(s.elev, s.az).multiplyScalar(48 * SK))); }
  pathGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: colr })));
}
function textSprite(text, size = 1, color = '#ffffff', bg = null) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
  const ctx = cv.getContext('2d');
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), depthTest: false, transparent: true }));
  sp.userData = { cv, ctx, size, color, bg };
  setSprite(sp, text);
  return sp;
}
function setSprite(sp, text, color) {
  const { cv, ctx, size, bg } = sp.userData; color = color || sp.userData.color;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const lines = String(text).split('\n');
  let fs = 44; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `bold ${fs}px Segoe UI, Arial`;
  while (fs > 16 && Math.max(...lines.map(l => ctx.measureText(l).width)) > cv.width - 44) { fs -= 2; ctx.font = `bold ${fs}px Segoe UI, Arial`; }   // long names shrink to fit
  const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 28, h = lines.length * 52 + 14;
  if (bg) { ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect((cv.width - w) / 2, (cv.height - h) / 2, w, h, 16); ctx.fill(); }
  ctx.fillStyle = color; lines.forEach((l, i) => ctx.fillText(l, cv.width / 2, cv.height / 2 + (i - (lines.length - 1) / 2) * 52));
  sp.material.map.needsUpdate = true; sp.scale.set(4 * size, size, 1); sp.renderOrder = 20; sp.userData.fs = fs; sp.userData.box = [w, h];
}
// Labels are drawn at a readable size on the screen whatever the distance, and one that would cover another more important one fades out
const LP = new THREE.Vector3();
function layoutLabels() {
  camera.updateMatrixWorld(); const H = innerHeight, k = (camera.view?.enabled ? camera.view.fullHeight : H) / (2 * Math.tan(camera.fov * Math.PI / 360)), boxes = [], order = [];
  if (live) for (const sp of live.labels()) order.push([sp, 12, 14]);
  for (const zn of zoneOrder) order.push([zoneMeshes[zn].sprite, 12, 16]);
  if (pathGroup.visible) for (const sp of compassSprites) order.push([sp, 12, 15]);
  order.push([sunLabel, 12, 15]);
  for (const [sp, lo, hi] of order) {
    if (!sp.visible) continue;
    const u = sp.userData; sp.getWorldPosition(LP); const z = -LP.applyMatrix4(camera.matrixWorldInverse).z; if (z < 0.2) continue;
    const px = clamp(u.fs / 128 * u.size * k / z, lo, hi), world = px * 128 / u.fs * z / k; sp.scale.set(4 * world, world, 1);      // px: height of the letters on the screen
    LP.applyMatrix4(camera.projectionMatrix); const f = px / u.fs, w = u.box[0] * f / 2, h = u.box[1] * f / 2, x = (LP.x + 1) / 2 * innerWidth, y = (1 - LP.y) / 2 * H;
    const free = !boxes.some(b => Math.abs(b[0] - x) < b[2] + w && Math.abs(b[1] - y) < b[3] + h); sp.material.opacity = free ? 1 : 0; if (free) boxes.push([x, y, w, h]);
  }
}
const compassSprites = [];
// [text, true azimuth]: the four cardinal points; with a front (FRONT_AZ) the street / back / left / right sides are added to the cardinal point
// they face (within 10°), and a front or back that faces no cardinal point gets its own label (same list length in both languages)
const compassText = () => {
  const card = [['N', 'N', 0, 'north', 'norte'], ['S', 'S', 180, 'south', 'sul'], ['E', 'L', 90, 'east', 'leste'], ['W', 'O', 270, 'west', 'oeste']];
  if (FRONT_AZ === null) return card.map(([en, pt, az, wen, wpt]) => [X(`${en}  (${wen})`, `${pt}  (${wpt})`), az]);
  const near = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180) < 10;
  const sides = [[0, X('street, front', 'rua, frente'), X('Front (street)', 'Frente (rua)')], [180, X('back', 'fundos'), X('Back', 'Fundos')],
                 [90, X('left side', 'lado esquerdo')], [270, X('right side', 'lado direito')]].map(([da, t, alone]) => [(FRONT_AZ + da) % 360, t, alone]);
  const out = card.map(([en, pt, az]) => { const s = sides.find(([sa]) => near(sa, az)); return [X(en, pt) + (s ? `  (${s[1]})` : ''), az]; });
  for (const [sa, , alone] of sides.slice(0, 2)) if (!card.some(c => near(sa, c[2]))) out.push([alone, sa]);
  return out;
};
for (const [tx, az] of compassText()) {
  const d = azDir(az), sp = textSprite(tx, 2.2, '#ffe9a8', 'rgba(10,15,25,.55)'); sp.position.set(CENTER.x + d.x * 40 * SK, 0.5, CENTER.z + d.z * 40 * SK); pathGroup.add(sp); compassSprites.push(sp);
}
const sunLabel = textSprite('', 2.2, '#ffd23f', 'rgba(10,15,25,.55)'); scene.add(sunLabel);

// ---------------------------------------------------------------- room overlays -----------------------------------
const zoneNames = Object.keys(geo.zones);
const zoneMeshes = {};
const labelGroup = new THREE.Group(); scene.add(labelGroup);
for (const zn of zoneNames) {
  const pts = geo.zones[zn].map(p => new THREE.Vector2(p[0], p[1]));
  const g = new THREE.ShapeGeometry(new THREE.Shape(pts)); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide }));
  const z0 = geo.zones_z0 ? geo.zones_z0[zn] : 0;
  m.position.y = z0 + 0.06; m.renderOrder = 5; scene.add(m);
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const sp = textSprite(rn(zn), 1.25, '#ffffff', 'rgba(10,15,25,.72)'); sp.position.set(cx, z0 + 0.9, -cy); labelGroup.add(sp);
  zoneMeshes[zn] = { mesh: m, sprite: sp, area: Math.abs(THREE.ShapeUtils.area(pts)) };
}
const zoneOrder = [...zoneNames].sort((a, b) => (hourly.rooms[stat.zone_to_room[b]] ? 1000 : 0) + zoneMeshes[b].area - (hourly.rooms[stat.zone_to_room[a]] ? 1000 : 0) - zoneMeshes[a].area);      // whose name stays when two overlap: rooms before porches, large before small

// ---------------------------------------------------------------- state / ui --------------------------------------
const S = { doy: 172, hour: 10.5, overlay: 'sun', season: 'annual_kWh_m2', playing: null, model: 'ifc' };
const $ = id => document.getElementById(id);
const roomOf = zn => stat.zone_to_room[zn];
const comfortRow = room => stat.comfort.find(r => r.room === room);

function facadeValue(az) {      // energy for a wall facing true azimuth az, interpolated between N, E, S, W
  const f = n => stat.facade.find(r => r.name === n)[S.season];
  const vals = [f('North wall'), f('East wall'), f('South wall'), f('West wall')];
  const t = ((az % 360) + 360) % 360 / 90, i = Math.floor(t) % 4, fr = t - Math.floor(t);
  return lerp(vals[i], vals[(i + 1) % 4], fr);
}
function energyRange() {
  const names = ['North wall', 'East wall', 'South wall', 'West wall', 'Roof (horizontal)'];
  const v = names.map(n => stat.facade.find(r => r.name === n)[S.season]); return [Math.min(...v), Math.max(...v)];
}

function applyWallColours() {
  const [lo, hi] = energyRange(); const roof = stat.facade.find(r => r.name === 'Roof (horizontal)')[S.season];
  for (const e of meshes) {
    const colAttr = e.mesh.geometry.getAttribute('color'), arr = colAttr.array, o = e.el.o;
    for (let i = 0; i < arr.length / 9; i++) {
      let r, g, b;
      if (S.overlay === 'wall') {
        if (o && o[i] >= 0) { const val = o[i] === 1000 ? roof : facadeValue(o[i]); const c = toLinear(ramp(ENERGY, (val - lo) / (hi - lo))); r = c.r; g = c.g; b = c.b; }
        else { r = e.base[i * 9] * 0.45; g = e.base[i * 9 + 1] * 0.45; b = e.base[i * 9 + 2] * 0.45; }
      } else { r = e.base[i * 9]; g = e.base[i * 9 + 1]; b = e.base[i * 9 + 2]; }
      for (let k = 0; k < 3; k++) { arr[i * 9 + k * 3] = r; arr[i * 9 + k * 3 + 1] = g; arr[i * 9 + k * 3 + 2] = b; }
    }
    colAttr.needsUpdate = true;
  }
}

function setGhost() {
  const ghost = $('ghost').checked;
  for (const e of hideable) {
    const solidRoof = S.overlay === 'wall' && e.kind === 'roof';          // in wall-energy mode the roof must be visible
    const g = ghost && !solidRoof, m = e.mesh.material;
    m.transparent = g; m.opacity = g ? 0.0 : 1.0; m.depthWrite = !g;
  }
  for (const e of epHideable) {
    const m = e.mesh.material;
    m.transparent = ghost || e.baseOp < 0.99;
    m.opacity = ghost ? 0.08 : e.baseOp;
    m.depthWrite = !m.transparent;
    if (e.edges) e.edges.material.opacity = ghost ? 0.14 : (e.baseOp < 0.99 ? 0.45 : 0.62);
  }
  for (const e of radHideable) {
    e.mesh.visible = !ghost;
  }

}

function updateModelKey() {
  const box = $('modelKey');
  if (!box) return;
  if (!engineModels || S.model === 'ifc') { box.classList.add('hide'); box.innerHTML = ''; return; }
  const sw = (col, lab, dot = false) => `<span class="mitem"><span class="sw${dot ? ' dot' : ''}" style="background:${col}"></span>${lab}</span>`;
  let items = [], info = '', note = '';
  if (S.model === 'ep' && engineModels.ep) {
    const st = engineModels.ep.stats;
    items = [
      ['#d97a4a', X('Exterior wall', 'Parede externa')],
      ['#6685a8', X('Shared wall', 'Parede interna')],
      ['#29ccb8', X('Air boundary', 'Fronteira de ar')],
      ['#47c7fa', X('Window', 'Janela')],
      ['#a36133', X('Door', 'Porta')],
      ['#ba4a3b', X('Attic / roof', 'Ático / cobertura')],
      ['#c7ba42', X('Eave shade', 'Beiral (sombra)')],
    ];
    if (st.surr_tris > 0) items.push(['#858f9e', X('Surroundings', 'Entorno')]);
    info = X(
      `${st.zones} room zones + ${st.attic_zones} flat ${nf(st.attic_height_m, 1)} m attics · ${st.ext_walls} ext. walls, ${st.int_walls} shared, ${st.air_boundaries} air boundaries · ${st.windows} windows, ${st.doors} doors · ${st.eave_tris} eave tris`,
      `${st.zones} zonas de ambiente + ${st.attic_zones} áticos planos de ${nf(st.attic_height_m, 1)} m · ${st.ext_walls} paredes ext., ${st.int_walls} internas, ${st.air_boundaries} fronteiras de ar · ${st.windows} janelas, ${st.doors} portas · ${st.eave_tris} triângulos de beiral`,
    );
    if (st.dropped_windows > 0) {
      const rms = [...new Set((st.dropped_window_rooms || []).map(rn))].join(', ');
      note = X(
        `${st.dropped_windows} IFC window(s) (${rms}) did not land on an exterior zone edge and were omitted in EnergyPlus (kept in Radiance).`,
        `${st.dropped_windows} janela(s) do IFC (${rms}) não caíram em aresta externa e ficaram fora do EnergyPlus (mantidas no Radiance).`,
      );
    }
  } else if (S.model === 'rad' && engineModels.rad) {
    const st = engineModels.rad.stats;
    items = [
      ['#404042', X('Floor (ρ=0.20)', 'Piso (ρ=0,20)')],
      ['#8a8c91', X('Wall / roof (ρ=0.50)', 'Parede / telhado (ρ=0,50)')],
      ['#c2c4c7', X('Ceiling (ρ=0.70)', 'Forro (ρ=0,70)')],
      ['#3dd9f0', X(`Glass (τ=${nf(st.tau, 2)})`, `Vidro (τ=${nf(st.tau, 2)})`)],
      ['#ffd23f', X(`Sensors (z=${nf(st.sensor_z_m, 2)} m)`, `Sensores (z=${nf(st.sensor_z_m, 2)} m)`), true],
    ];
    info = X(
      `${nf(st.opaque_tris)} opaque triangles · ${st.windows} glass quads · ${nf(st.sensors)} workplane sensors`,
      `${nf(st.opaque_tris)} triângulos opacos · ${st.windows} planos de vidro · ${nf(st.sensors)} sensores no plano de trabalho`,
    );
  } else if (S.model === 'cfd' && engineModels.cfd) {
    const st = engineModels.cfd.stats;
    items = [['#5c94c2', X('Closed envelope', 'Invólucro fechado')]];
    if (st.surr_tris > 0) items.push(['#878f99', X('Surroundings', 'Entorno')]);
    info = X(
      `${nf(st.envelope_tris)} envelope triangles${st.surr_tris ? ` + ${nf(st.surr_tris)} surroundings` : ''}`,
      `${nf(st.envelope_tris)} triângulos do invólucro${st.surr_tris ? ` + ${nf(st.surr_tris)} do entorno` : ''}`,
    );
  }
  box.innerHTML = `<div class="mrow">${items.map(it => sw(it[0], it[1], !!it[2])).join('')}</div>`
    + `<div class="mstat">${info}</div>`
    + (note ? `<div class="warn" style="margin-top:4px">${note}</div>` : '');
  box.classList.remove('hide');
}

function setModel(m) {
  const next = (m === 'ifc' || engineGroups[m]) ? m : 'ifc';
  S.model = next;
  house.visible = next === 'ifc';
  for (const [k, grp] of Object.entries(engineGroups)) grp.visible = k === next;
  const r = document.querySelector(`input[name=mdl][value="${next}"]`);
  if (r) r.checked = true;
  document.querySelectorAll('[data-set-model]').forEach(b => b.classList.toggle('on', b.dataset.setModel === next));
  if (next !== 'ifc') $('modelSection').open = true;
  updateModelKey();
  refresh();
}

function updateSun() {
  const s = solar(S.doy, S.hour, LAT, LON, TZ), up = s.elev > 0;
  const v = sunVec(Math.max(s.elev, 0.5), s.az);
  sun.position.copy(CENTER).add(v.clone().multiplyScalar(80 * SK));
  sun.intensity = up ? 3.0 * clamp(Math.sin(s.elev * Math.PI / 180) * 2 + 0.1, 0, 1) : 0;
  hemi.intensity = 0.18 + 0.85 * clamp(s.elev / 25, 0, 1) + (s.elev > -6 ? 0.05 : 0);
  sun.color.set(s.elev < 12 ? 0xffc27a : 0xfff1d0);
  sun.castShadow = $('shadows').checked && up;
  scene.background = new THREE.Color().setRGB(...ramp([[8, 12, 30], [60, 80, 130], [150, 190, 235]], clamp((s.elev + 8) / 40, 0, 1)).map(x => x / 255), THREE.SRGBColorSpace);
  const pos = CENTER.clone().add(sunVec(Math.max(s.elev, -5), s.az).multiplyScalar(48 * SK));
  sunBall.position.copy(pos); sunBall.visible = up; sunLabel.position.copy(pos).add(new THREE.Vector3(0, 3.5, 0)); sunLabel.visible = up;
  setSprite(sunLabel, X(`${fmtHour(S.hour)}  ${Math.round(s.elev)}° high`, `${fmtHour(S.hour)}  ${Math.round(s.elev)}° de altura`));
  sunLine.geometry.setFromPoints([pos, CENTER]); sunLine.visible = up;
  return s;
}

function updateOverlay(h, band) {
  if (EMBED && figShown && !live?.on) { paintFigure(paintCtx, figShown, $('labels').checked); return; }
  if (cmp?.paint(h)) return;
  const mode = S.overlay, show = mode !== 'none' && mode !== 'wall', labels = $('labels').checked;
  let legendTitle = '';
  for (const zn of zoneNames) {
    const z = zoneMeshes[zn]; z.mesh.visible = show && S.model === 'ifc'; z.sprite.visible = labels && (show || mode === 'wall' || mode === 'none');
    const zl = rn(zn); let text = zl, c = null;
    const room = roomOf(zn), isIndoorRoom = hourly.rooms[room] !== undefined;
    if (mode === 'sun') { const v = hourly.zones[zn].sun[h]; c = ramp(SUNRAMP, v / 100); text = X(`${zl}\n${v}% in sun`, `${zl}\n${v}% em sol`); }
    else if (mode === 'lux') { const v = hourly.zones[zn].lux[h]; c = ramp(VIRIDIS, (Math.log10(Math.max(v, 1)) - 0.8) / 3.7); text = `${zl}\n${nf(v)} lux`; }
    else if (mode === 'temp') {
      const T = isIndoorRoom ? hourly.rooms[room][h] : hourly.temp[h];
      const lo = hourly.lo80[h], hi = hourly.hi80[h];
      c = T > hi ? ramp([[255, 200, 80], [215, 48, 39]], (T - hi) / 6) : T < lo ? ramp([[120, 200, 255], [40, 80, 200]], (lo - T) / 6) : [90, 190, 110];
      text = `${zl}\n${nf(T, 1)}°C ${isIndoorRoom ? '' : X('(outdoors)', '(ao ar livre)')}${T > hi ? X(' hot', ' quente') : T < lo ? X(' cold', ' frio') : ' ok'}`;
    } else if (mode === 'cool') {
      const row = stat.cooling.find(r => r.room === room);
      if (row && row.schedule !== 'not cooled') { const r = rateOf('cooling_kwh_m2', row.kWh_per_m2_year); c = hexRgb(r.color);
        text = `${zl}\n${CUR} ${nf(row.cost_BRL_year)}/${X('yr', 'ano')} · ${r.label}`; } else { c = [150, 150, 150]; text = `${zl}\n${X('(not air-conditioned)', '(sem ar-condicionado)')}`; }
    } else if (mode === 'comfort') {
      const row = comfortRow(room);
      if (row) { const r = rateOf('comfort_pct', row['comfort80_%']); c = hexRgb(r.color); text = `${zl}\n${nf(row['comfort80_%'])}% ${X('of the year', 'do ano')}: ${r.label}`; } else { c = [150, 150, 150]; text = `${zl}\n${X('(outdoor)', '(ao ar livre)')}`; }
    }
    if (c) z.mesh.material.color.copy(toLinear(c));
    if (labels && !live?.on) setSprite(z.sprite, text);
  }
  const bands = (key, unit) => { const bs = SC.scales[key].bands; setLegend(legendTitle, bs.map(b => hexRgb(SC.levels[b.level].color)), bs.map(b => `<b>${b.label}</b><br>${b.lo === null ? '&lt;' + nf(b.hi) : b.hi === null ? '≥' + nf(b.lo) : nf(b.lo) + '–' + nf(b.hi)}${unit}`), { hard: true }); };
  if (mode === 'sun') setLegend(X('Share of each room floor in DIRECT sun right now', 'Parcela do piso de cada ambiente em sol DIRETO agora'), SUNRAMP, ['0%', '50%', '100%']);
  else if (mode === 'lux') setLegend(X('Natural light at table height now, average of the room (lux)', 'Luz natural na altura da mesa agora, média do ambiente (lux)'), VIRIDIS, ['6', '50', '350', '2.500', '20.000'].map(t => LANG === 'pt' ? t : t.replace('.', ',')), { note: X('At home: about 150 lux for general light, 300–500 for reading', 'Em casa: cerca de 150 lux de luz geral, 300–500 para leitura') });
  else if (mode === 'temp') setLegend(X('What each room feels like now, against the comfort band', 'Sensação em cada ambiente agora, em relação à faixa de conforto'), [[40, 80, 200], [120, 200, 255], [90, 190, 110], [255, 200, 80], [215, 48, 39]], [X('cold', 'frio'), `${nf(hourly.lo80[h])}°`, X('comfortable', 'confortável'), `${nf(hourly.hi80[h])}°`, X('hot', 'quente')]);
  else if (mode === 'cool') { legendTitle = X(`Air conditioning in summer: ${CUR} per year on each room, colour = kWh/m²`, `Ar-condicionado no verão: ${CUR} por ano em cada ambiente, cor = kWh/m²`); bands('cooling_kwh_m2', ''); }
  else if (mode === 'comfort') { legendTitle = X('Share of the year each room is comfortable', 'Parcela do ano em que cada ambiente fica confortável'); bands('comfort_pct', '%'); }
  else if (mode === 'wall') { const [lo, hi] = energyRange(); setLegend(X('Sunshine energy that hits each wall / the roof, ', 'Energia solar que bate em cada parede / na cobertura, ') + ({ annual_kWh_m2: X('whole year', 'ano todo'), summer_kWh_m2: X(`summer (${st().sum})`, `verão (${st().sum})`), winter_kWh_m2: X(`winter (${st().win})`, `inverno (${st().win})`) })[S.season], ENERGY, [`${nf(lo)} kWh/m²`, `${nf(hi)} kWh/m²`]); }
  $('legend').style.display = mode === 'none' ? 'none' : 'block';
}
/** Title, colours (rgb lists) and labels spread under the colour bar; hard = one block of colour per label instead of a gradient. */
function setLegend(title, colours, labels, { hard = false, note = '' } = {}) {
  const n = colours.length; $('legend').style.display = 'block'; $('legendTitle').textContent = title;
  $('bar').style.background = `linear-gradient(90deg, ${colours.map((c, i) => hard ? `${css(c)} ${100 * i / n}% ${100 * (i + 1) / n}%` : css(c)).join(',')})`;
  $('legendScale').className = `small mut${hard ? ' hard' : ''}`; $('legendScale').innerHTML = labels.map(t => `<span>${t}</span>`).join(''); $('legendNote').textContent = note;
}

function updateInfo(s, h) {
  $('dateLabel').textContent = `${dateOf(S.doy)}   ${fmtHour(S.hour)}`;
  $('sunInfo').textContent = s.elev > 0 ? X(`${Math.round(s.elev)}° high, from ${compassOf(s.az)}`, `${Math.round(s.elev)}° de altura, vindo de ${compassOf(s.az)}`) : X('below the horizon', 'abaixo do horizonte');
  const wd = hourly.wdir[h], ws = hourly.wspd[h];
  $('windInfo').textContent = `${compassOf(wd)} ${nf(ws, 1)} m/s`;
  $('windarrow').style.transform = `rotate(${wd + 180}deg)`;       // arrow shows where the air is going
  $('outT').textContent = `${nf(hourly.temp[h], 1)}°C`;
  $('band').textContent = `${nf(hourly.lo80[h])}–${nf(hourly.hi80[h])}°C`;
  $('ghi').textContent = `${hourly.ghi[h]} W/m²`;
  let html = `<tr><th>${X('Room', 'Ambiente')}</th><th>${X('Sun on floor', 'Sol no piso')}</th><th>${X('Light (lux)', 'Luz (lux)')}</th><th>${X('Feels', 'Sensação')}</th></tr>`;
  for (const zn of zoneNames) {
    const room = roomOf(zn), indoor = hourly.rooms[room] !== undefined;
    let tcell = `<span class="chip na">${X('outdoor', 'ao ar livre')}</span>`;
    if (indoor) { const T = hourly.rooms[room][h], lo = hourly.lo80[h], hi = hourly.hi80[h];
      tcell = `${nf(T, 1)}° <span class="chip ${T > hi ? 'hot' : T < lo ? 'cold' : 'ok'}">${T > hi ? X('hot', 'quente') : T < lo ? X('cold', 'frio') : 'ok'}</span>`; }
    const lux = hourly.zones[zn].lux[h], goal = SC.lux_recs[kindOf(zn)].general[1];
    const lchip = s.elev <= 0 || kindOf(zn) === 'outdoor' ? '' : lux >= goal ? ` <span class="chip" style="background:${SC.levels[4].color}" title="${X(`Daylight alone gives the recommended general light (${goal} lux)`, `Só a luz natural já dá a luz geral recomendada (${goal} lux)`)}">${X('no lamp', 'sem lâmpada')}</span>`
      : lux >= goal / 2 ? ` <span class="chip" style="background:${SC.levels[2].color}" title="${X(`About half of the recommended ${goal} lux: a lamp helps`, `Cerca de metade dos ${goal} lux recomendados: uma lâmpada ajuda`)}">${X('dim', 'fraca')}</span>`
      : ` <span class="chip" style="background:${SC.levels[1].color}" title="${X(`Far below the recommended ${goal} lux: switch a lamp on`, `Muito abaixo dos ${goal} lux recomendados: acenda uma lâmpada`)}">${X('lamp', 'acenda')}</span>`;
    html += `<tr><td>${rn(zn)}</td><td>${hourly.zones[zn].sun[h]}%</td><td>${nf(lux)}${lchip}</td><td>${tcell}</td></tr>`;
  }
  $('roomTable').innerHTML = html;
  $('note').textContent = s.elev <= 0 ? X('Night: no sun. Lux values are only the simulated daylight.', 'Noite: sem sol. Os valores de lux são só a luz natural simulada.') : '';
}

let cmp = null, figShown = null;              // comparison with another version (compare.js); in the frame: the figure to colour the floors with
const paintCtx = { S, zoneNames, zoneMeshes, roomOf, toLinear, ramp, setSprite, X, nf, rn, CUR };
let live = null;              // live air mode (live.js), loaded when its button is pressed for the first time
function refresh() {
  const h = clamp((Math.floor(S.doy) - 1) * 24 + Math.floor(S.hour), 0, 8759);
  const s = updateSun(); updateOverlay(h); updateInfo(s, h); applyWallColours(); setGhost();
  $('doy').value = S.doy; $('hour').value = S.hour;
  live?.afterRefresh();
}

// ---------------------------------------------------------------- ratings (scales come from tools/ratings.py, one set per language) -------
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const isNum = v => v !== null && v !== undefined && !Number.isNaN(v);
const HOVER = matchMedia('(hover: hover)').matches;               // a finger cannot hover: texts about it only where there is a mouse
const COLD = !!stat.project.cold_climate;
const HEAT = (stat.cooling_assumptions.heating || {}).enabled;
function rateOf(key, v) {
  if (key === 'comfort_pct' && COLD) return { level: null, label: 'n/a', meaning: '', color: SC.neutral };
  if (!isNum(v)) return { level: null, label: 'n/a', meaning: '', color: SC.neutral };
  for (const b of SC.scales[key].bands)
    if ((b.lo === null || v >= b.lo) && (b.hi === null || v < b.hi)) return { ...b, color: SC.levels[b.level].color };
  return { level: null, label: 'n/a', meaning: '', color: SC.neutral };
}
const lvl5 = r => r.level === null ? '' : ` ${r.level + 1}/5`;
const chip = (key, v, text) => { const r = rateOf(key, v); return `<span class="chip" style="background:${r.color}" title="${esc(r.meaning)}">${text ?? r.label + lvl5(r)}</span>`; };
const overall = levels => { const v = levels.filter(x => x !== null && x !== undefined); if (!v.length) return { score: null, label: 'n/a', color: SC.neutral };
  const m = v.reduce((a, b) => a + b, 0) / v.length, l = Math.round(m); return { score: m + 1, label: SC.levels[l].name, color: SC.levels[l].color }; };
const overallChip = levels => { const o = overall(levels); return o.score === null ? '–' : `<span class="chip" style="background:${o.color}">${o.label} ${nf(o.score, 1)}/5</span>`; };
const hexRgb = hx => [1, 3, 5].map(i => parseInt(hx.slice(i, i + 2), 16));
const kindOf = name => stat.room_kind[name] || stat.room_kind[roomOf(name)] || 'living';
const LONG_STAY = ['living', 'bedroom', 'kitchen'];
const TYPE_COLOR = { BR: '#1f7a45', INT: '#2f6ca8', RULE: '#7655b5' };
const bf = v => nf(v, Number.isInteger(v) ? 0 : 1);
const bandRange = b => b.lo === null ? X(`below ${bf(b.hi)}`, `abaixo de ${bf(b.hi)}`) : b.hi === null ? X(`${bf(b.lo)} or more`, `${bf(b.lo)} ou mais`) : X(`${bf(b.lo)} to ${bf(b.hi)}`, `${bf(b.lo)} a ${bf(b.hi)}`);
const OUTDOORS = 'OUTDOORS (for reference)';
const fname = n => LANG === 'pt' ? (stat.facade_pt[n] ?? n) : n;
const cItem = r => LANG === 'pt' ? r.item_pt : r.item;
// "Calculated with" line under a heading: which engine produced the numbers (details in the Method tab)
const etag = (...keys) => { const R = ((stat.methods || {})[LANG] || {}).engine_registry; if (!R) return ''; return `<div class="small mut" style="border-left:3px solid #7aa2c8;padding:1px 6px;margin:2px 0 6px">${X('Calculated with', 'Calculado com')}: <b>${keys.filter(k => R[k]).map(k => R[k].name).join(' + ')}</b> · ${X('details in the Method tab', 'detalhes na aba Método')}</div>`; };
const unitFix = u => String(u).replace('2', '²');

// the house's own values for each scale: [{name, value, text}]
function houseList(key) {
  const D = stat.daylight, C = stat.comfort.filter(r => r.room !== OUTDOORS), O = stat.openings;
  const pick = (rows, nameKey, valKey, kinds, fmt = v => nf(v)) =>
    rows.filter(r => isNum(r[valKey]) && (!kinds || kinds.includes(kindOf(r[nameKey])))).map(r => ({ name: rn(r[nameKey]), value: r[valKey], text: fmt(r[valKey]) }));
  const allk = ['living', 'bedroom', 'kitchen', 'bathroom', 'hall', 'service'];
  const cc = scale => stat.construction_check.filter(r => r.scale === scale).map(r => ({ name: cItem(r), value: r.value, text: `${nf(r.value, r.value < 10 ? 2 : 0)} (${X('limit', 'limite')} ${r.limit.replace('.', LANG === 'pt' ? ',' : '.')})` }));
  switch (key) {
    case 'daylight_nbr_living': return pick(D, 'zone', 'nbr15575_centre_lux', LONG_STAY, v => `${nf(v)} lux`);
    case 'daylight_nbr_wet': return pick(D, 'zone', 'nbr15575_centre_lux', ['bathroom', 'hall'], v => `${nf(v)} lux`);
    case 'sda_dwelling': return pick(D, 'zone', 'sDA_dwelling_%', null, v => `${nf(v)}%`);
    case 'sda300': return pick(D, 'zone', 'sDA300_%', allk, v => `${nf(v)}%`);
    case 'ase': return pick(D, 'zone', 'ASE1000_250h_%', allk, v => `${nf(v)}%`);
    case 'lamps_off': return pick(D, 'zone', 'lamps_off_%', allk, v => `${nf(v)}%`);
    case 'sun_hours_window': return pick(D, 'zone', 'sun_hours_window_aug_sep', LONG_STAY, v => `${nf(v, 1)} h`);
    case 'vent_effective': return pick(O, 'room', 'openable_%_of_floor', LONG_STAY, v => `${nf(v, 1)}%`);
    case 'glazing_ratio': return pick(O, 'room', 'window_%_of_floor', LONG_STAY, v => `${nf(v, 1)}%`);
    case 'comfort_pct': return pick(stat.comfort, 'room', 'comfort80_%', null, v => `${nf(v, 0)}%`);
    case 'nbr_summer': return pick(C, 'room', 'nbr_summer_delta', ['living', 'bedroom'], v => `${v > 0 ? '+' : ''}${nf(v, 1)} °C`);
    case 'nbr_winter': return pick(C, 'room', 'nbr_winter_delta', ['living', 'bedroom'], v => `${v > 0 ? '+' : ''}${nf(v, 1)} °C`);
    case 'peak_temp': return pick(C, 'room', 'max_T', null, v => `${nf(v, 1)} °C`);
    case 'lowest_temp': return pick(C, 'room', 'min_T', null, v => `${nf(v, 1)} °C`);
    case 'wind_speed': return [{ name: X(`${stat.site.name || `${nf(stat.site.lat, 2)}, ${nf(stat.site.lon, 2)}`}, whole year`, `${stat.site.name || `${nf(stat.site.lat, 2)}; ${nf(stat.site.lon, 2)}`}, ano todo`), value: stat.mean_wind, text: `${nf(stat.mean_wind, 1)} m/s` }];
    case 'heating_kwh_m2': return pick(stat.cooling.filter(r => r.heating_fuel_kWh_year > 0), 'room', 'heating_kWh_per_m2_year', null, v => `${nf(v, 1)} kWh/m²`);
    case 'cooling_kwh_m2': return pick(stat.cooling.filter(r => r.schedule !== 'not cooled'), 'room', 'kWh_per_m2_year', null, v => `${nf(v, 1)} kWh/m²`);
    case 'cross_vent': return pick(stat.cross, 'room', 'cross_ventilation_hours_%', LONG_STAY, v => `${nf(v)}%`);
    case 'wall_sun_summer': return stat.facade.filter(r => r.name.includes('wall')).map(r => ({ name: fname(r.name), value: r.summer_kWh_m2, text: `${nf(r.summer_kWh_m2)}` }));
    case 'wall_sun_winter': return stat.facade.filter(r => r.name.includes('wall')).map(r => ({ name: fname(r.name), value: r.winter_kWh_m2, text: `${nf(r.winter_kWh_m2)}` }));
    case 'wall_u': case 'wall_ct': case 'roof_u': return cc(key);
  }
  return [];
}

function scaleBlock(key) {
  const s = SC.scales[key];
  let h = `<div class="scale"><div class="stitle">${s.title} <span class="badge" style="background:${TYPE_COLOR[s.type]}">${SC.types[s.type]}</span></div>`;
  h += `<div class="small">${s.what}</div><table class="bands">`;
  for (const b of s.bands)
    h += `<tr><td style="width:36%"><span class="chip" style="background:${SC.levels[b.level].color}">${b.label} ${b.level + 1}/5</span></td><td class="rng">${bandRange(b)} ${s.unit}</td><td class="mean">${b.meaning}</td></tr>`;
  h += '</table>';
  const list = houseList(key);
  if (list.length) h += `<div class="small"><b>${X('This house', 'Esta casa')}:</b> ` + list.map(x => `${x.name} ${x.text} ${chip(key, x.value)}`).join(' &nbsp;·&nbsp; ') + '</div>';
  h += `<div class="small mut">${X('Source', 'Fonte')}: ${s.sources.map(x => SC.sources[x]).join('; ')}.${s.note ? ' ' + s.note : ''}</div></div>`;
  return h;
}

// ---------------------------------------------------------------- tabs (static tables) ---------------------------
function roomLevels(room) {         // levels (0-4) of every rated check for a room
  const L = [], kind = kindOf(room), lv = (k, v) => { const r = rateOf(k, v); if (r.level !== null) L.push(r.level); };
  for (const r of stat.daylight.filter(z => roomOf(z.zone) === room)) {
    if (LONG_STAY.includes(kind) || ['bathroom', 'hall'].includes(kind)) lv(['bathroom', 'hall'].includes(kind) ? 'daylight_nbr_wet' : 'daylight_nbr_living', r.nbr15575_centre_lux);
    if (kind !== 'outdoor') lv('lamps_off', r['lamps_off_%']);
    if (LONG_STAY.includes(kind) && isNum(r.sun_hours_window_aug_sep)) lv('sun_hours_window', r.sun_hours_window_aug_sep);
  }
  const c = stat.comfort.find(x => x.room === room);
  if (c) { lv('comfort_pct', c['comfort80_%']); if (['living', 'bedroom'].includes(kind)) { lv('nbr_summer', c.nbr_summer_delta); lv('nbr_winter', c.nbr_winter_delta); } }
  const o = stat.openings.find(x => x.room === room);
  if (o && LONG_STAY.includes(kind)) { lv('vent_effective', o['openable_%_of_floor']); lv('glazing_ratio', o['window_%_of_floor']); }
  const cr = stat.cooling.find(x => x.room === room);
  if (cr && cr.schedule !== 'not cooled') lv('cooling_kwh_m2', cr.kWh_per_m2_year);
  if (HEAT && cr && cr.heating_fuel_kWh_year > 0) lv('heating_kwh_m2', cr.heating_kWh_per_m2_year);
  return L;
}

const SCHED_KIND = { bedroom: ['bedrooms', 'dormitórios'], living: ['living', 'sala'], kitchen: ['kitchen', 'cozinha'] };
function coolingTable() {
  const A = stat.cooling_assumptions, tar = nf(A.tariff_BRL_per_kWh, 2), H = A.heating || {};
  const sched = Object.entries(SCHED_KIND).map(([k, [en, pt]]) => `${X(en, pt)} ${A.schedules[k]}`).join(', ');
  let h = `<h3>${X('Cost of cooling in summer (air conditioner)', 'Custo de refrigerar no verão (ar-condicionado)')}</h3>${etag('fast')}<div class="small">`
        + X(`Electricity to hold each room at ${A.setpoint_C} °C while it is in use (${sched}). Efficiency COP ${nf(A.COP, 1)}, tariff <b>${CUR} ${tar}/kWh</b> (assumption).`,
            `Eletricidade para manter cada ambiente a ${A.setpoint_C} °C enquanto está em uso (${sched}). Eficiência COP ${nf(A.COP, 1)}, tarifa de <b>${CUR} ${tar}/kWh</b> (suposição).`) + '</div>';
  h += `<table><tr><th>${X('Room', 'Ambiente')}</th><th>kWh / ${X('year', 'ano')}</th><th>${CUR} / ${X('year', 'ano')}</th><th>${CUR} ${st().sum}</th><th>${X('Level', 'Nível')}</th></tr>`;
  for (const r of stat.cooling.filter(x => x.schedule !== 'not cooled'))
    h += `<tr><td>${rn(r.room)}<div class="small mut">${r.cooling_hours} h ${X('on', 'ligado')} · ${X('peak', 'pico')} ${nf(r.peak_cooling_kW, 1)} kW → ${nf(r.suggested_AC_BTU_h)} BTU/h</div></td><td>${nf(r.electricity_kWh_year)}</td><td>${CUR} ${nf(r.cost_BRL_year)}</td><td>${CUR} ${nf(r.cost_BRL_summer_Dec_Feb)}</td><td>${chip('cooling_kwh_m2', r.kWh_per_m2_year)}</td></tr>`;
  h += `<tr><td><b>Total</b></td><td><b>${nf(A.electricity_kWh_year)}</b></td><td><b>${CUR} ${nf(A.cost_BRL_year)}</b></td><td></td><td></td></tr></table>`;
  h += `<div class="small mut">${X('Sensible cooling only (no dehumidification), so real bills are higher. The peak kW is the heat to remove at the hottest hour; BTU/h adds 10% margin and rounds up to a catalogue size. 1 kW = 3,412 BTU/h.',
        'Só refrigeração sensível (sem desumidificação), então as contas reais são maiores. O pico em kW é o calor a retirar na hora mais quente; o BTU/h soma 10% de margem e arredonda para um tamanho de catálogo. 1 kW = 3.412 BTU/h.')}</div>`;
  if (H.enabled) {
    h += `<h3>${X('Cost of heating in winter', 'Custo de aquecer no inverno')}</h3>${etag('fast')}<div class="small">`
       + X(`Fuel or electricity to hold each room at ${H.setpoint_C} °C while it is in use. Efficiency ${nf(H.efficiency, 2)}, price <b>${CUR} ${nf(H.price_per_kWh, 2)}/kWh</b>.`,
           `Combustível ou eletricidade para manter cada ambiente a ${H.setpoint_C} °C enquanto está em uso. Eficiência ${nf(H.efficiency, 2)}, preço de <b>${CUR} ${nf(H.price_per_kWh, 2)}/kWh</b>.`) + '</div>';
    h += `<table><tr><th>${X('Room', 'Ambiente')}</th><th>kWh / ${X('year', 'ano')}</th><th>${CUR} / ${X('year', 'ano')}</th><th>${X('Peak kW', 'Pico kW')}</th><th>${X('Level', 'Nível')}</th></tr>`;
    for (const r of stat.cooling.filter(x => x.heating_fuel_kWh_year > 0))
      h += `<tr><td>${rn(r.room)}</td><td>${nf(r.heating_fuel_kWh_year)}</td><td>${CUR} ${nf(r.heating_cost_year)}</td><td>${nf(r.peak_heating_kW, 1)}</td><td>${chip('heating_kwh_m2', r.heating_kWh_per_m2_year)}</td></tr>`;
    h += `<tr><td><b>Total</b></td><td><b>${nf(H.fuel_kWh_year)}</b></td><td><b>${CUR} ${nf(H.cost_year)}</b></td><td></td><td></td></tr></table>`;
  }
  if (COLD) h += `<div class="warn">${X('Cold climate: the adaptive comfort model does not apply, so the comfortable-hours percentage is shown but not rated; use the heating energy instead.',
        'Clima frio: o modelo de conforto adaptativo não se aplica, então a porcentagem de horas confortáveis é mostrada mas não avaliada; use a energia de aquecimento.')}</div>`;
  return h;
}

// The answer most people come for, before the tables: how hot each bedroom gets and what helps most
function roomCards() {
  const beds = stat.comfort.filter(r => kindOf(r.room) === 'bedroom' && hourly.rooms[r.room]); if (!beds.length) return '';
  const best = (stat.retrofits || []).filter(r => r.package !== 'Base' && r.d_comfort_pts > 0.05).sort((a, b) => b.d_comfort_pts - a.d_comfort_pts)[0];
  let h = `<h3>${X('Your bedrooms, in short', 'Seus quartos, em resumo')}</h3><div class="cards">`;
  for (const r of beds) {
    const T = hourly.rooms[r.room]; let k = 0; T.forEach((v, i) => { if (v > T[k]) k = i; });
    h += `<div class="card"><b>${rn(r.room)}</b><div class="big">${nf(T[k], 1)}°</div><div class="small mut">${X('hottest', 'máxima')}: ${dateOf(Math.floor(k / 24) + 1)}, ${k % 24}h</div>`
      + `<div class="small">${COLD ? '' : `<b>${nf(r.too_hot_hours)} h</b> ${X('a year too hot', 'por ano quente demais')}<br>`}<b>${nf(r.too_cold_hours)} h</b> ${X('a year too cold', 'por ano frio demais')}</div></div>`;
  }
  h += '</div>';
  if (best) h += `<div class="small">${X('What adds most comfort to the house', 'O que mais soma conforto na casa')}: <b>${LANG === 'pt' ? best.what_pt : best.what_en}</b> (+${nf(best.d_comfort_pts, 1)} ${X('points of comfortable hours', 'pontos de horas confortáveis')}). <button data-goto="up">${X('See the upgrades', 'Ver melhorias')}</button></div>`;
  return h;
}
function buildYear() {
  const D = stat.daylight, ind = D.filter(r => kindOf(r.zone) !== 'outdoor');
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>';
  const room = X('Room', 'Ambiente'), verdict = X('Verdict', 'Veredito');
  let h = roomCards() + `<div class="small mut">${X(`Coloured tags tell you how good each number is${HOVER ? ' (hover for the meaning)' : ''}. The “What’s good?” tab explains every scale and its source.`,
    `As etiquetas coloridas dizem o quão bom é cada número${HOVER ? ' (passe o mouse para ver o significado)' : ''}. A aba “O que é bom?” explica cada escala e sua fonte.`)}</div>`;
  h += `<h3>${X('Overall level of each room (1 = bad … 5 = excellent)', 'Nível geral de cada ambiente (1 = péssimo … 5 = excelente)')}</h3>${etag('fast','radiance','energyplus')}<table>${th(room, X('Overall', 'Geral'), X(`Cooling ${CUR}/yr`, `Resfriamento ${CUR}/ano`), ...(HEAT ? [X(`Heating ${CUR}/yr`, `Aquecimento ${CUR}/ano`)] : []))}`;
  const allLevels = [];
  for (const o of stat.openings) { const lv = roomLevels(o.room); if (!lv.length) continue; allLevels.push(...lv);
    const cr = stat.cooling.find(c => c.room === o.room);
    h += `<tr><td>${rn(o.room)}</td><td>${overallChip(lv)}</td><td>${cr && cr.schedule !== 'not cooled' ? CUR + ' ' + nf(cr.cost_BRL_year) : '–'}</td>${HEAT ? `<td>${cr && cr.heating_fuel_kWh_year > 0 ? CUR + ' ' + nf(cr.heating_cost_year) : '–'}</td>` : ''}</tr>`; }
  h += `<tr><td><b>${X('Whole house', 'Casa inteira')}</b></td><td>${overallChip(allLevels)}</td><td><b>${CUR} ${nf(stat.cooling_assumptions.cost_BRL_year)}</b></td>${HEAT ? `<td><b>${CUR} ${nf(stat.cooling_assumptions.heating.cost_year)}</b></td>` : ''}</tr></table>`;
  h += `<div class="small mut">${X('Overall = average of each room level on each check below (daylight, lamps, sun, comfort, hot / cold day, ventilation, cooling cost).',
    'Geral = média do nível do ambiente em cada verificação abaixo (luz natural, lâmpadas, sol, conforto, dia quente / frio, ventilação, custo de climatização).')}</div>`;
  h += otherStudies();
  h += `<h3>${X('Is there enough daylight? (NBR 15575 test: room centre, lamps off)', 'Há luz natural suficiente? (ensaio da NBR 15575: centro do ambiente, lâmpadas apagadas)')}</h3>${etag('fast')}<table>${th(room, 'Lux', verdict)}`;
  for (const r of ind) {
    const wet = ['bathroom', 'hall'].includes(kindOf(r.zone)), k = wet ? 'daylight_nbr_wet' : 'daylight_nbr_living';
    h += `<tr><td>${rn(r.zone)}</td><td>${nf(r.nbr15575_centre_lux)}</td><td>${chip(k, r.nbr15575_centre_lux)}</td></tr>`;
  }
  h += `</table><div class="small mut">${X('Worst of 23 Apr / 23 Oct at 9:30 and 15:30, sky light only. Minimum 60 lux (living rooms, bedrooms, kitchen); 30 / 45 lux for bathrooms and hallways.',
    'Pior de 23 abr / 23 out às 9h30 e 15h30, só luz do céu. Mínimo de 60 lux (salas, dormitórios, cozinha); 30 / 45 lux para banheiros e corredores.')}</div>`;
  h += `<h3>${X('How much of the room is bright, and do I need lamps?', 'Quanto do ambiente é claro, e preciso de lâmpadas?')}</h3>${etag('fast')}<table>${th(room, X('Goal (lux)', 'Meta (lux)'), X('Floor at goal', 'Piso na meta'), X('Lamps off', 'Lâmpadas apagadas'))}`;
  for (const r of ind) h += `<tr><td>${rn(r.zone)}</td><td>${r.sDA_dwelling_target_lux ?? '–'}</td><td>${isNum(r['sDA_dwelling_%']) ? nf(r['sDA_dwelling_%']) + '% ' + chip('sda_dwelling', r['sDA_dwelling_%']) : '–'}</td><td>${nf(r['lamps_off_%'])}% ${chip('lamps_off', r['lamps_off_%'])}</td></tr>`;
  h += `</table><div class="small mut">${X('Floor at goal: share of the floor reaching 100 lux (bedroom) / 150 (living) / 200 (kitchen) for half of 8:00–18:00. Lamps off: daytime hours when daylight already gives the general light level.',
    'Piso na meta: parcela do piso que atinge 100 lux (dormitório) / 150 (sala) / 200 (cozinha) em metade do período 8h–18h. Lâmpadas apagadas: horas do dia em que a luz natural já dá o nível de luz geral.')}</div>`;
  h += `<h3>${X('Sun on the windows, and glare', 'Sol nas janelas e ofuscamento')}</h3>${etag('fast')}<table>${th(room, X('Sun h/day Aug–Sep', 'Sol h/dia ago–set'), X('Glare area (ASE)', 'Área de ofuscamento (ASE)'))}`;
  for (const r of ind) h += `<tr><td>${rn(r.zone)}</td><td>${isNum(r.sun_hours_window_aug_sep) && LONG_STAY.includes(kindOf(r.zone)) ? nf(r.sun_hours_window_aug_sep, 1) + ' ' + chip('sun_hours_window', r.sun_hours_window_aug_sep) : (isNum(r.sun_hours_window_aug_sep) ? nf(r.sun_hours_window_aug_sep, 1) : '–')}</td><td>${nf(r['ASE1000_250h_%'])}% ${chip('ase', r['ASE1000_250h_%'])}</td></tr>`;
  h += '</table>';
  h += `<h3>${X('Windows: size and openable area', 'Janelas: tamanho e área abrível')}</h3>${etag('model')}<table>${th(room, X('Glass / floor', 'Vidro / piso'), X('Openable / floor', 'Abrível / piso'))}`;
  for (const r of stat.openings) { const ls = LONG_STAY.includes(r.kind);
    h += `<tr><td>${rn(r.room)}</td><td>${nf(r['window_%_of_floor'], 1)}% ${ls ? chip('glazing_ratio', r['window_%_of_floor']) : ''}</td><td>${nf(r['openable_%_of_floor'], 1)}% ${ls ? chip('vent_effective', r['openable_%_of_floor']) : ''}</td></tr>`; }
  h += `</table><div class="small mut">${X('NBR 15575-4: openable area at least 7% of the floor; glass at most 20% unless shaded. Openable assumes a sliding window opens half.',
    'NBR 15575-4: área abrível de pelo menos 7% do piso; vidro de no máximo 20%, salvo se sombreado. “Abrível” supõe que uma janela de correr abre metade.')}</div>`;
  h += coolingTable();
  h += `<h3>${X('Temperature comfort over the year', 'Conforto térmico ao longo do ano')}</h3>${etag('fast')}<table>${th(room, X('Comfortable', 'Confortável'), X('Too hot', 'Quente demais'), X('Too cold', 'Frio demais'))}`;
  for (const r of stat.comfort) h += `<tr><td>${rn(r.room)}</td><td>${nf(r['comfort80_%'], 0)}% ${chip('comfort_pct', r['comfort80_%'])}</td><td>${nf(r.too_hot_hours)} h</td><td>${nf(r.too_cold_hours)} h</td></tr>`;
  const dd = stat.design_days;
  h += `</table><h3>${X('NBR 15575 design days', 'Dias de projeto da NBR 15575')} (${dateStr(dd.hottest_day_iso)}: ${nf(dd.outdoor_max_on_hottest_day_C, 1)}°C ${X('max outside', 'máx. externa')} · ${dateStr(dd.coldest_day_iso)}: ${nf(dd.outdoor_min_on_coldest_day_C, 1)}°C ${X('min', 'mín.')})</h3>${etag('fast')}`;
  h += `<table>${th(room, X('Hot day: in − out', 'Dia quente: dentro − fora'), X('Cold day: in − out', 'Dia frio: dentro − fora'))}`;
  for (const r of stat.comfort.filter(x => x.room !== OUTDOORS)) { const req = ['living', 'bedroom'].includes(kindOf(r.room));
    h += `<tr><td>${rn(r.room)}${req ? '' : ` <span class="mut small">(${X('not rated', 'não avaliado')})</span>`}</td><td>${nf(r.nbr_summer_delta, 1)}° ${req ? chip('nbr_summer', r.nbr_summer_delta) : ''}</td><td>+${nf(r.nbr_winter_delta, 1)}° ${req ? chip('nbr_winter', r.nbr_winter_delta) : ''}</td></tr>`; }
  h += `</table><div class="small mut">${X('Rated for living rooms and bedrooms only, as in the norm. Hot day: indoor peak minus outdoor peak (≤ 0 minimum, ≤ −2 intermediate, ≤ −4 superior). Cold day: indoor minimum minus outdoor minimum (≥ +3 / +5 / +7).',
    'Avaliado só para salas e dormitórios, como na norma. Dia quente: máxima interna menos máxima externa (≤ 0 mínimo, ≤ −2 intermediário, ≤ −4 superior). Dia frio: mínima interna menos mínima externa (≥ +3 / +5 / +7).')}</div>`;
  h += `<h3>${X('Cross-ventilation (wind hours with a through-draught)', 'Ventilação cruzada (horas com vento e corrente de ar atravessando)')}</h3>${etag('fast')}<table>${th(room, X('Windy hours', 'Horas com vento'))}`;
  for (const r of stat.cross) h += `<tr><td>${rn(r.room)}</td><td>${nf(r['cross_ventilation_hours_%'])}% ${LONG_STAY.includes(kindOf(r.room)) ? chip('cross_vent', r['cross_ventilation_hours_%']) : ''}</td></tr>`;
  h += '</table>';
  h += `<h3>${X('Sun energy on the outside (kWh/m²)', 'Energia solar por fora (kWh/m²)')}</h3>${etag('fast')}<table>${th(X('Surface', 'Superfície'), X('Year', 'Ano'), X('Summer', 'Verão'), X('Winter', 'Inverno'))}`;
  for (const r of stat.facade) { const wall = r.name.includes('wall');
    h += `<tr><td>${fname(r.name)}</td><td>${nf(r.annual_kWh_m2)}</td><td>${nf(r.summer_kWh_m2)} ${wall ? chip('wall_sun_summer', r.summer_kWh_m2) : ''}</td><td>${nf(r.winter_kWh_m2)} ${wall ? chip('wall_sun_winter', r.winter_kWh_m2) : ''}</td></tr>`; }
  h += `</table><h3>${X('Direct sun reaching the floor (hours per day, by month)', 'Sol direto que chega ao piso (horas por dia, por mês)')}</h3>${etag('fast')}<table><tr><th>${room}</th>` + monthsShort().map(m => `<th>${m[0]}</th>`).join('') + '</tr>';
  for (const zn of Object.keys(stat.sun_month)) h += `<tr><td>${rn(zn)}</td>` + stat.sun_month[zn].map(v => `<td>${nf(v, 1)}</td>`).join('') + '</tr>';
  $('tab-year').innerHTML = h + '</table>';
  $('tab-year').querySelectorAll('[data-goto]').forEach(b => { b.onclick = () => { document.querySelector(`[data-tab=${b.dataset.goto}]`).click(); $('right').scrollTop = 0; }; });
}

// Summary of the studies the room table above does not cover; a line is left out when its study did not run
function otherStudies() {
  const rows = [], NB = stat.nbr15575, VS = stat.ventilation, RT = stat.retrofits || [], L = stat.leed, B = stat.biophilia;
  const tabUp = X('Upgrades tab', 'aba Melhorias'), tabBio = X('Biophilia tab', 'aba Biofilia');
  if (NB && NB.base) {
    const b = NB.base, LVN = { M: X('Minimum', 'Mínimo'), I: X('Intermediate', 'Intermediário'), S: X('Superior', 'Superior'), 'not met': X('Not met', 'Não atendido') };
    rows.push([X('Thermal performance NBR 15575-1:2021 (simulation)', 'Desempenho térmico NBR 15575-1:2021 (simulação)'),
      X(`PHFT ${nf(b.PHFT_real, 1)}% against ${nf(b.PHFT_ref, 1)}% of the reference house; level reached: ${LVN[b.level] ?? b.level}.`, `PHFT ${nf(b.PHFT_real, 1)}% contra ${nf(b.PHFT_ref, 1)}% da casa de referência; nível atingido: ${LVN[b.level] ?? b.level}.`), tabUp]);
  }
  if (VS && VS.variants && VS.variants.length > 1) {
    const base = VS.variants[0], best = VS.variants.slice(1).reduce((a, v) => v.metrics.PHFT > a.metrics.PHFT ? v : a);
    rows.push([X('Ventilation: air paths, plan changes, hot-air exhaust', 'Ventilação: caminhos do ar, alterações da planta, exaustão do ar quente'),
      X(`Best change: ${best.name} (PHFT ${nf(best.metrics.PHFT, 1)}% against ${nf(base.metrics.PHFT, 1)}%; ${nf(base.metrics.ach_hot, 1)} air changes/h in hot hours today).`,
        `Melhor alteração: ${best.name_pt} (PHFT ${nf(best.metrics.PHFT, 1)}% contra ${nf(base.metrics.PHFT, 1)}%; ${nf(base.metrics.ach_hot, 1)} trocas de ar/h nas horas quentes hoje).`), tabUp]);
  }
  const cand = RT.filter(r => r.package !== 'Base');
  if (cand.length) {
    const best = cand.reduce((a, r) => r.d_total_cost < a.d_total_cost ? r : a);
    rows.push([X('Upgrades: insulation, sealing, glass, shading', 'Melhorias: isolamento, vedação, vidro, sombreamento'),
      X(`Largest saving: ${best.what_en} (${CUR} ${nf(-best.d_total_cost)} less per year, ${nf(best.d_comfort_pts, 1)} points more comfortable hours).`,
        `Maior economia: ${best.what_pt} (${CUR} ${nf(-best.d_total_cost)} a menos por ano, ${nf(best.d_comfort_pts, 1)} pontos a mais de horas confortáveis).`), tabUp]);
  }
  if (L && L['sDA300_50_avg_%'] !== undefined) {
    rows.push([X('Daylight for green-building rating (LEED / IES LM-83)', 'Luz natural para certificação (LEED / IES LM-83)'),
      X(`sDA300/50% of the house ${nf(L['sDA300_50_avg_%'])}%, ASE ${nf(L['ASE1000_250_avg_%'], 1)}%; ${L.points} LEED point(s) from this credit alone.`,
        `sDA300/50% da casa ${nf(L['sDA300_50_avg_%'])}%, ASE ${nf(L['ASE1000_250_avg_%'], 1)}%; ${L.points} ponto(s) LEED só por este crédito.`), tabUp]);
  }
  if (B && B.per_column) {
    const pc = B.per_column, bs = B.bhi_sum, counted = B.rooms.filter(r => r.counted), n3 = counted.filter(r => r.three_layers).length;
    rows.push([X('Biophilia: views, 14-pattern matrix, healing index', 'Biofilia: vistas, matriz de 14 padrões, índice de cura'),
      X(`${n3} of ${counted.length} rooms have a view with sky, vegetation and ground; matrix: ${pc.few_areas} patterns in a few areas, ${pc.only_in_detail} only in detail, ${pc.not_included} not included, ${pc.not_evaluated} not evaluated. Healing index ${bs.calculated} of ${bs.calculated_max} possible (only ${bs.calculated_components} of 10 components can be calculated).`,
        `${n3} de ${counted.length} ambientes têm vista com céu, vegetação e chão; matriz: ${pc.few_areas} padrões em poucas áreas, ${pc.only_in_detail} só em detalhe, ${pc.not_included} não incluído, ${pc.not_evaluated} não avaliados. Índice de cura ${bs.calculated} de ${bs.calculated_max} possíveis (só ${bs.calculated_components} dos 10 componentes podem ser calculados).`), tabBio]);
    const M = B.moisture;
    if (M && M.rooms && M.rooms.length) {
      const opn = M.rooms.filter(r => r.open.risk_share_pct > 0).length, att = (M.attention || []).map(rn).join(', ') || X('none', 'nenhum');
      rows.push([X('Moisture and mould (screening)', 'Umidade e mofo (triagem)'),
        X(`With the windows open as modelled, ${opn} room(s) at risk. In the limit case of windows shut all year without air conditioning: ${att}. Rooms without a moisture source in the model cannot be assessed.`,
          `Com as janelas abertas como no modelo, ${opn} ambiente(s) em risco. No caso-limite de janelas fechadas o ano todo sem ar-condicionado: ${att}. Ambientes sem fonte de umidade no modelo não podem ser avaliados.`), tabBio]);
    }
  }
  if (!rows.length) return '';
  return `<h3>${X('Other studies in this viewer', 'Outros estudos deste visualizador')}</h3><table><tr><th>${X('Study', 'Estudo')}</th><th>${X('Main result', 'Resultado principal')}</th><th>${X('Where', 'Onde')}</th></tr>`
    + rows.map(r => `<tr><td><b>${r[0]}</b></td><td style="text-align:left">${r[1]}</td><td>${r[2]}</td></tr>`).join('') + '</table>';
}

function lampTable() {
  const rec = SC.lux_recs;
  let h = `<h3>${X('Lamps: how much light to install', 'Lâmpadas: quanta luz instalar')}</h3>${etag('fast')}<div class="small">`
        + X('Light level is measured in <b>lux</b> (light arriving on a surface). A lamp gives out <b>lumens</b>. Lumens needed = lux × floor area ÷ (utilisation × maintenance = ', 'O nível de luz é medido em <b>lux</b> (luz que chega a uma superfície). Uma lâmpada emite <b>lumens</b>. Lumens necessários = lux × área do piso ÷ (utilização × manutenção = ')
        + nf(SC.uf * SC.mf, 2) + X('). The “minimum” is simply lux × m².', '). O “mínimo” é simplesmente lux × m².') + '</div>';
  h += `<table><tr><th>${X('Kind of room', 'Tipo de ambiente')}</th><th>${X('General light (lux)', 'Luz geral (lux)')}</th><th>${X('Task light (lux)', 'Luz de tarefa (lux)')}</th></tr>`;
  for (const k of Object.keys(rec)) { const r = rec[k];
    h += `<tr><td>${r.label}</td><td>${r.general[0]} – <b>${r.general[1]}</b> – ${r.general[2]}</td><td>${r.task ? `${r.task[0]} – <b>${r.task[1]}</b> – ${r.task[2]}<br><span class="small mut">${r.task_name}</span>` : '–'}</td></tr>`; }
  h += `</table><div class="small mut">${X('Min – <b>recommended</b> – max. Home values from NBR 5413 (withdrawn but still the Brazilian reference for homes); reading and writing 300–500 lux also in NBR ISO/CIE 8995-1 and EN 12464-1.',
    'Mín – <b>recomendado</b> – máx. Valores residenciais da NBR 5413 (cancelada, mas ainda a referência brasileira para residências); leitura e escrita 300–500 lux também na NBR ISO/CIE 8995-1 e na EN 12464-1.')}</div>`;
  const w0 = Math.round(SC.reading_lamp_lm[0] / SC.led_lm_per_w), w1 = Math.round(SC.reading_lamp_lm[1] / SC.led_lm_per_w);
  h += '<div class="small">' + X(`<b>Reading:</b> keep the room at the general level (100–200 lux) and add a directional reading lamp of about ${SC.reading_lamp_lm[0]}–${SC.reading_lamp_lm[1]} lumens (≈ ${w0}–${w1} W LED) near the page to reach 300–500 lux on it.`,
    `<b>Leitura:</b> mantenha o ambiente no nível geral (100–200 lux) e acrescente uma luminária de leitura direcional de cerca de ${SC.reading_lamp_lm[0]}–${SC.reading_lamp_lm[1]} lumens (≈ ${w0}–${w1} W de LED) perto da página para chegar a 300–500 lux nela.`) + '</div>';
  h += `<table><tr><th>${X('Room (m²)', 'Ambiente (m²)')}</th><th>${X('Goal', 'Meta')}</th><th>${X('Lamp lumens (min – design)', 'Lumens das lâmpadas (mín – projeto)')}</th><th>${X('LED W', 'LED W')}</th></tr>`;
  for (const r of stat.daylight.filter(x => kindOf(x.zone) !== 'outdoor'))
    h += `<tr><td>${rn(r.zone)} (${nf(r.area_m2, 1)})</td><td>${r.target_lux} lux</td><td>${nf(r.lumens_min_lux_x_m2)} – ${nf(r.design_lumens_artificial)}</td><td>${nf(r.led_watts_design)}</td></tr>`;
  h += `</table><div class="small mut">${X('Use the low end for light walls and ceiling and good fittings, the high end for dark rooms or recessed spots. For scale: ', 'Use o extremo inferior para paredes e teto claros e boas luminárias, o superior para ambientes escuros ou spots embutidos. Para ter noção: ')}`
      + SC.bulb_examples.map(b => `${b[0]} lm = ${b[1]}`).join('; ') + X('. Natural light already covers these goals for part of the day (see “Lamps off”).', '. A luz natural já cobre essas metas em parte do dia (veja “Lâmpadas apagadas”).') + '</div>';
  return h;
}

function buildGood() {
  const groups = [
    [X('Daylight inside the rooms', 'Luz natural dentro dos ambientes'), ['daylight_nbr_living', 'daylight_nbr_wet', 'sda_dwelling', 'sda300', 'ase', 'lamps_off', 'sun_hours_window', 'leed_daylight'], true],
    [X('Windows and fresh air', 'Janelas e ar fresco'), ['vent_effective', 'glazing_ratio', 'cross_vent', 'wind_speed']],
    [X('Temperature and cooling cost', 'Temperatura e custo de climatização'), [...(COLD ? [] : ['comfort_pct']), 'nbr_summer', 'nbr_winter', 'peak_temp', 'lowest_temp', 'cooling_kwh_m2', ...(HEAT ? ['heating_kwh_m2'] : [])]],
    [X('Sun on the outside of the house', 'Sol por fora da casa'), ['wall_sun_summer', 'wall_sun_winter']],
    [X('Walls and roof (NBR 15575 simplified method)', 'Paredes e cobertura (método simplificado da NBR 15575)'), ['wall_u', 'wall_ct', 'roof_u']],
  ];
  const badge = t => `<span class="badge" style="background:${TYPE_COLOR[t]}">${SC.types[t]}</span>`;
  let h = '<div class="small">' + X(`Every number in this viewer, with what counts as <b>good</b> or <b>bad</b>, on a <b>level from 1 (bad) to 5 (excellent)</b>. ${badge('BR')} from ABNT; ${badge('INT')} used where no Brazilian number exists; ${badge('RULE')} is our own guideline where no norm gives a number.`,
    `Todos os números deste visualizador, com o que conta como <b>bom</b> ou <b>ruim</b>, em um <b>nível de 1 (péssimo) a 5 (excelente)</b>. ${badge('BR')} da ABNT; ${badge('INT')} usado onde não há número brasileiro; ${badge('RULE')} é uma orientação nossa onde nenhuma norma dá um número.`) + '</div>';
  for (const [title, keys, lamps] of groups) {
    h += `<h3>${title}</h3>`;
    for (const k of keys) h += scaleBlock(k);
    if (lamps) h += lampTable();
  }
  const cc = stat.construction_check;
  h += `<h3>${X('Pass / fail summary of the walls and roof', 'Resumo de atende / não atende das paredes e da cobertura')}</h3>${etag('fast')}<table><tr><th>Item</th><th>${X('Value', 'Valor')}</th><th>${X('Limit', 'Limite')}</th><th></th><th>φ (h)</th><th>FSo (%)</th><th></th></tr>`;
  for (const r of cc) h += `<tr><td>${cItem(r)}</td><td>${nf(r.value, r.value < 10 ? 2 : 0)} ${unitFix(r.unit)}</td><td>${r.limit.replace('.', LANG === 'pt' ? ',' : '.')}</td><td><span class="chip" style="background:${r.passes ? SC.levels[4].color : SC.levels[0].color}">${r.passes ? X('meets', 'atende') : X('does not meet', 'não atende')}</span></td></tr>`;
  h += `</table><div class="small mut">${X(`Assumed wall paint absorptance ${cc[0].assumed_absorptance} (light colours ≤ 0.6) and roof absorptance ${cc[2].assumed_absorptance} (red clay tile). Limits change with colour: a lighter roof gets a more generous U limit.`,
    `Absortância suposta da pintura da parede ${nf(cc[0].assumed_absorptance, 2)} (cores claras ≤ 0,6) e da cobertura ${nf(cc[2].assumed_absorptance, 2)} (telha cerâmica vermelha). Os limites mudam com a cor: uma cobertura mais clara tem um limite de U mais generoso.`)}</div>`;
  $('tab-good').innerHTML = h;
}

function buildMat() {
  const bc = stat.base_case, lab = (en, pt) => LANG === 'pt' ? pt : en, winNote = PROJ.notes?.windows;   // project.json notes.windows {en, pt}
  let h = `<h3>${X('Assumed construction (base case)', 'Construção suposta (caso-base)')}</h3>${etag('model')}<div class="small"><b>${X('Walls', 'Paredes')}:</b> ${lab(bc.wall, bc.wall_pt)}<br><b>${X('Roof', 'Cobertura')}:</b> ${lab(bc.roof, bc.roof_pt)}${bc.clay_tile_label ? ` – ${lab(bc.clay_tile_label.en, bc.clay_tile_label.pt)}` : ''}<br><b>${X('Windows', 'Janelas')}:</b> ${winNote ? lab(winNote.en, winNote.pt ?? winNote.en) : X('sizes and positions as drawn in the model.', 'tamanhos e posições como desenhados no modelo.')}</div>`;
  h += `<div class="warn">${X('These materials are TYPICAL assumptions (catalogue constructions chosen for the project), not confirmed for this building.', 'Esses materiais são suposições TÍPICAS (construções de catálogo escolhidas para o projeto), não confirmadas para esta edificação.')}</div>`;
  h += `<table><tr><th>${X('Part', 'Parte')}</th><th>cm</th><th>U</th><th>${X('Heat store kJ/m²K', 'Armazena calor kJ/m²K')}</th><th>φ (h)</th><th>FSo (%)</th><th>${X('Weight', 'Peso')}</th></tr>`;
  for (const r of stat.constructions) { const l = lab(r.label, r.label_pt);
    h += `<tr><td title="${esc(l)}">${l.length > 44 ? esc(l.slice(0, 42)) + '…' : esc(l)}</td><td>${nf(r.thickness_cm, 1)}</td><td>${nf(r.U_W_m2K, 2)}</td><td>${r.heat_capacity_kJ_m2K}</td><td>${nf(r.phi_h, 1)}</td><td>${nf(r['FSo_%'], 1)}</td><td>${r.weight ? (r.weight === 'heavy' ? X('heavy', 'pesada') : X('light', 'leve')) : '–'}</td></tr>`; }
  h += `</table><div class="small mut">${X('U = heat leaking per m² per degree (lower is better). Heat store = how much heat the layer soaks up before passing it on (higher smooths out day/night swings).',
    'U = calor que escapa por m² por grau (menor é melhor). Armazena calor = quanto calor a camada absorve antes de repassar (maior suaviza as oscilações entre dia e noite).')}</div>`;
  h += `<h3>${X('How much do materials matter? (average comfortable hours / year, cooling bill)', 'Quanto importam os materiais? (média de horas confortáveis / ano, conta de climatização)')}</h3>${etag('fast')}`;
  h += `<div class="small mut">${X('An existing house rarely gets new walls, but the roof / ceiling can often be improved, so each is shown on its own (the other part stays as it is today). Roof upgrades such as wool are in the Upgrades tab.',
    'Numa casa pronta é muito difícil trocar as paredes, mas a cobertura muitas vezes pode ser melhorada; por isso cada uma é mostrada separadamente (a outra parte fica como é hoje). Melhorias de cobertura, como lã, estão na aba Melhorias.')}</div>`;
  const bw = bc.wall_key, br = bc.roof_key, tot = s => s.cooling_BRL_year + (HEAT ? s.heating_cost_year : 0);
  const base = stat.scenarios.find(s => s.wall === bw && s.roof === br);
  const part = (title, rows, labf) => {
    let t = `<h3>${title}</h3><table><tr><th></th><th>${X('Comfortable h/yr', 'h confortáveis/ano')}</th><th>${X('Bill', 'Conta')} (${CUR}/${X('yr', 'ano')})</th><th>${X('vs. current', 'vs. atual')}</th></tr>`;
    for (const s of rows.sort((a, b) => b.avg_comfort_hours - a.avg_comfort_hours)) {
      const isb = s.wall === bw && s.roof === br, d = tot(s) - tot(base), l = labf(s);
      t += `<tr><td title="${esc(l)}">${l.length > 40 ? esc(l.slice(0, 38)) + '…' : esc(l)}${isb ? ` <b>(${X('current', 'atual')})</b>` : ''}</td><td>${nf(s.avg_comfort_hours)}</td><td>${nf(tot(s))}</td><td>${isb ? '–' : (d > 0 ? '+' : '') + nf(d)}</td></tr>`; }
    return t + '</table>';
  };
  h += part(X('Walls (roof kept)', 'Paredes (cobertura mantida)'), stat.scenarios.filter(s => s.roof === br), s => lab(s.wall_label, s.wall_label_pt));
  h += part(X('Roof / ceiling (walls kept)', 'Cobertura / forro (paredes mantidas)'), stat.scenarios.filter(s => s.wall === bw), s => lab(s.roof_label, s.roof_label_pt));
  const opMap = stat.opening_products || {};
  const opKeys = Object.keys(opMap);
  if (opKeys.length) {
    h += `<h3>${X('Catalog products bound to openings', 'Produtos do catálogo vinculados às aberturas')}</h3>`;
    h += `<div class="small mut">${X('Linked from the Catalog & IFC Pairings workspace. Click an item to focus the 3D camera on that opening.', 'Vinculados pelo Catálogo e Vínculos IFC. Clique em um item para focar a câmera 3D na abertura.')}</div>`;
    for (const k of opKeys) {
      const p = opMap[k];
      const img = p.photo_url ? `<img src="${esc(p.photo_url)}" alt="" onerror="this.style.display='none'" style="width:46px;height:46px;object-fit:cover;border-radius:6px;border:1px solid #2b3a4f;flex:none">` : '';
      const dim = (p.w != null && p.h != null) ? `${nf(p.w, 2)}×${nf(p.h, 2)} m` : '–';
      h += `<div class="scale" style="display:flex;gap:8px;align-items:center;cursor:pointer" data-focus-opening="${esc(k)}">${img}<div style="min-width:0;flex:1"><div class="stitle">${esc(p.name)}</div><div class="small mut">${esc(k)}${p.brand ? ' · ' + esc(p.brand) : ''}</div><div class="small">${dim} · ${Math.round((p.effective_open_frac ?? p.open_frac ?? 0) * 100)}% ${X('free', 'livre')} · R$ ${nf(p.price_brl ?? 0)}</div></div></div>`;
    }
  }
  $('tab-mat').innerHTML = h;
  $('tab-mat').querySelectorAll('[data-focus-opening]').forEach(el => {
    el.onclick = () => {
      const name = el.dataset.focusOpening;
      const m = meshes.find(x => x.el.n === name);
      if (!m) return;
      m.mesh.geometry.computeBoundingSphere();
      const c = m.mesh.geometry.boundingSphere?.center;
      if (c) fly(new THREE.Vector3(c.x + 5, c.y + 3.5, c.z + 5), c.clone());
    };
  });
}


// ---------------------------------------------------------------- upgrades, LEED and method tabs ---------------------------------------
const CONF_COL = { verified: '#2e9e5b', typical: '#f2c94c', assumption: '#f2994a' };
const confChip = c => `<span class="chip" style="background:${CONF_COL[c]}">${X({ verified: 'verified', typical: 'typical', assumption: 'assumption' }[c], { verified: 'verificado', typical: 'típico', assumption: 'suposição' }[c])}</span>`;
// "Suggested materials" (walls and roofs that beat the current ones) and the NBR 15220-3 guideline table; numbers come from summary.json via static.json
const limText = s => { s = String(s).replace('<=', '≤').replace('>=', '≥'); return LANG === 'pt' ? s.replace('no requirement', 'sem exigência').replace(/\./g, ',') : s; };
const verdictChip = v => `<span class="chip" style="background:${{ pass: SC.levels[4].color, fail: SC.levels[0].color, depends: SC.levels[2].color }[v] || '#9aa5b1'}">${{ pass: X('meets', 'atende'), fail: X('does not meet', 'não atende'), depends: X('depends on the zone', 'depende da zona') }[v] || v}</span>`;
function suggestionsHtml() {
  const ms = stat.material_suggestions, g = stat.nbr15220_3, cz = stat.construction_zone || {};
  const sv = d => (d && typeof d === 'object') ? (d[LANG] || d.en) : d;
  const sgn = (v, d = 0) => (v > 0 ? '+' : '') + nf(v, d);
  let h = '';
  if (ms) {
    h += `<h3>${X('Suggested materials', 'Materiais sugeridos')}</h3>${etag('fast')}`;
    h += `<div class="small">${X('Each construction below replaces only the wall (the roof stays as it is) or only the roof (the wall stays as it is) in the year-long simulation; the three with the most comfortable hours that beat the current one are listed. These are a ranking of options, not a recommendation to rebuild: changing walls is rarely practical in a finished house.',
      'Cada construção abaixo troca só a parede (a cobertura fica como está) ou só a cobertura (a parede fica como está) na simulação do ano inteiro; são listadas as três com mais horas confortáveis que superam a atual. É um ranking de opções, não uma recomendação de reformar: trocar paredes quase nunca é prático numa casa pronta.')}</div>`;
    if (cz.zone) h += `<div class="small mut">${X(`NBR 15220-3 bioclimatic zone: ${cz.zone}.`, `Zona bioclimática da NBR 15220-3: ${cz.zone}.`)} ${esc(sv(cz.zone_note) || '')}</div>`;
    const table = (items, reason, title) => {
      let t = `<h4>${title}</h4>`;
      if (!items || !items.length) return t + `<div class="small">${esc(sv(reason) || X('none beats the current one', 'nenhuma supera a atual'))}</div>`;
      t += `<div style="overflow-x:auto"><table><tr><th>${X('Construction', 'Construção')}</th><th>Δ ${X('comfortable h/yr', 'h confortáveis/ano')}</th><th>Δ ${X('cooling', 'refrigeração')} ${CUR}/${X('yr', 'ano')}</th>${HEAT ? `<th>Δ ${X('heating', 'aquecimento')} ${CUR}/${X('yr', 'ano')}</th>` : ''}<th>U</th><th>CT</th><th>φ</th><th>FSo</th><th>NBR 15575</th><th>${X('Confidence', 'Confiança')}</th></tr>`;
      for (const s of items) {
        const lbl = LANG === 'pt' ? s.label_pt : s.label_en;
        const warn = s.winter_warning ? `<br><span class="chip" style="background:${SC.levels[1].color}">${X('colder winters', 'inverno mais frio')}: ${sgn(s.d_too_cold_hours)} ${X('cold h', 'h de frio')}</span>` : '';
        t += `<tr><td style="text-align:left;min-width:180px" title="${esc(s.source)}">${esc(lbl.length > 60 ? lbl.slice(0, 58) + '…' : lbl)}${warn}</td><td><b>${sgn(s.d_comfort_hours)}</b></td><td>${sgn(s.d_cooling_cost_year)}</td>${HEAT ? `<td>${s.d_heating_cost_year === null ? '–' : sgn(s.d_heating_cost_year)}</td>` : ''}<td>${nf(s.U, 2)}</td><td>${nf(s.CT, 0)}</td><td>${nf(s.phi, 1)}</td><td>${nf(s.FSo, 1)}</td><td>${verdictChip(s.nbr15575.verdict)}</td><td>${confChip(s.confidence)}</td></tr>`;
      }
      return t + '</table></div>';
    };
    h += table(ms.walls, ms.walls_reason, X('Walls (with the current roof)', 'Paredes (com a cobertura atual)'));
    h += table(ms.roofs, ms.roofs_reason, X('Roofs (with the current wall)', 'Coberturas (com a parede atual)'));
    h += `<div class="small mut">${X('Δ = change against the current construction (cooling and heating: negative = saving). U in W/m²K, CT in kJ/m²K, φ in hours, FSo in %. NBR 15575 = simplified-method limits for the zone of the site (walls: U and CT; roofs: U). Confidence is the weakest of the layer materials (verified, typical or assumption).' + (HOVER ? ' Hover a name to see the source.' : ''),
      'Δ = variação em relação à construção atual (refrigeração e aquecimento: negativo = economia). U em W/m²K, CT em kJ/m²K, φ em horas, FSo em %. NBR 15575 = limites do método simplificado para a zona do local (paredes: U e CT; coberturas: U). A confiança é a do material mais fraco entre as camadas (verificado, típico ou suposição).' + (HOVER ? ' Passe o mouse sobre o nome para ver a fonte.' : ''))}</div>`;
    if ([...(ms.walls || []), ...(ms.roofs || [])].some(s => s.winter_warning))
      h += `<div class="box small"><b>${X('Winter warning', 'Aviso de inverno')}:</b> ${X('a lighter construction stores less heat, so the nights and the cold months get colder (DELOS 2026). The warning appears when the hours that are too cold rise by more than 10% against the current construction. If cold nights matter more to you than hot afternoons, prefer an option without the warning or add heating.',
        'uma construção mais leve armazena menos calor, então as noites e os meses frios ficam mais frios (DELOS 2026). O aviso aparece quando as horas frias aumentam mais de 10% em relação à construção atual. Se as noites frias importam mais para você que as tardes quentes, prefira uma opção sem o aviso ou preveja aquecimento.')}</div>`;
  }
  if (g && !g.omitted && (g.items || []).length) {
    const nm = { wall: X('Wall', 'Parede'), roof: X('Roof', 'Cobertura') }, qn = { U: 'U (W/m²K)', phi: X('Thermal lag φ (h)', 'Atraso térmico φ (h)'), FSo: 'FSo (%)' };
    h += `<h3>${X(`NBR 15220-3 guidelines (zone ${g.zone})`, `Diretrizes da NBR 15220-3 (zona ${g.zone})`)}</h3>${etag('fast')}`;
    h += `<div class="small">${X('Recommended', 'Recomendado')}: ${X('wall', 'parede')} ${esc(sv(g.wall_name))}; ${X('roof', 'cobertura')} ${esc(sv(g.roof_name))}; ${X('openings', 'aberturas')} ${esc(sv(g.openings))}; ${X('shading', 'sombreamento')} ${esc(sv(g.shading))}.</div>`;
    h += `<div style="overflow-x:auto"><table><tr><th>Item</th><th>${X('This house', 'Esta casa')}</th><th>${X('Guideline', 'Diretriz')}</th><th>${X('Meets?', 'Atende?')}</th><th>${X('What to change', 'O que mudar')}</th></tr>`;
    for (const it of g.items) {
      const [part, q] = it.item.split('_'), what = LANG === 'pt' ? it.what_to_change_pt : it.what_to_change_en;
      h += `<tr><td style="text-align:left">${nm[part]}: ${qn[q]}</td><td>${nf(it.value, q === 'FSo' ? 1 : 2)}</td><td>${limText(it.limit)}</td><td>${verdictChip(it.passes ? 'pass' : 'fail')}</td><td style="text-align:left">${what ? esc(what) : '–'}</td></tr>`;
    }
    h += `</table></div><div class="small mut">${X('These are <b>recommendations, not mandatory</b>: NBR 15220-3:2005 has no normative character (source: Lamberts, UFSC ECV 5161, lecture 12). Sorgato (2009) tested the upper limits of thermal lag by simulation and found them contradicted (heavier walls and roofs did better in zone 3), so a miss on φ is a hint, not a defect. The mandatory limits are those of NBR 15575 (Good / bad tab).',
      'Estas são <b>recomendações, não obrigatórias</b>: a NBR 15220-3:2005 não tem caráter normativo (fonte: Lamberts, UFSC ECV 5161, aula 12). Sorgato (2009) testou por simulação os limites máximos de atraso térmico e os contradisse (paredes e coberturas mais pesadas se saíram melhor na zona 3); portanto, não atender ao φ é um indício, não um defeito. Os limites obrigatórios são os da NBR 15575 (aba Bom / ruim).')}</div>`;
  }
  return h;
}
function heatProductsHtml(HP) {      // the real product behind each heat technique, what its maker publishes, the brands without a value and the studies: every source is a link
  if (!HP) return '';
  const L = LANG === 'pt' ? 'pt' : 'en', link = u => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u.split('//')[1].replace(/^www\./, '').split('/')[0])}</a>`;
  const kinds = { reflectance: X('reflectance', 'refletância'), emissivity: X('emissivity', 'emissividade'), conductivity: X('conductivity', 'condutividade'), shgc: X('solar factor', 'fator solar'), size: X('size', 'medida'), sri: X('only the SRI', 'só o SRI'), claim: X('figure does not add up', 'número não fecha'), none: X('no figure', 'sem número') };
  let h = `<h3>${X('Real products, studies and sources', 'Produtos reais, estudos e fontes')}</h3><div class="small">${X('Each technique against the heat uses a real product whose maker publishes the value. Pages read on', 'Cada técnica contra o calor usa um produto real cujo fabricante publica o valor. Páginas lidas em')} ${L === 'pt' ? HP.read.split('-').reverse().join('/') : HP.read}. ${X('A reference, not a recommendation to buy.', 'É uma referência, não uma recomendação de compra.')}</div>`;
  for (const t of HP.techniques) {
    h += `<details class="heatp"><summary><b>${esc(t[L])}</b></summary><div class="small">${esc(t['how_' + L])} <b>${esc(t['warn_' + L])}</b></div><table><tr><th>${X('Brand and product', 'Marca e produto')}</th><th>${X('What it publishes', 'O que publica')}</th><th>${X('Source', 'Fonte')}</th></tr>`;
    for (const p of t.products) h += `<tr><td><b>${esc(p.brand)}</b> ${esc(p.name)}</td><td style="text-align:left"><span class="chip" style="background:${['sri', 'claim', 'none'].includes(p.publishes) ? '#f2994a' : '#2e9e5b'}">${kinds[p.publishes] || esc(p.publishes)}</span> ${esc(p['value_' + L])}<div class="small mut">${esc(p['note_' + L])}</div></td><td>${link(p.url)}</td></tr>`;
    h += '</table>';
    if (t.not_found.length) h += `<div class="small mut">${X('Brands for which we found no published value (web searches, not proof that it does not exist)', 'Marcas em que não achamos valor publicado (buscas na internet, não prova de que não exista)')}: ${esc(t.not_found.join(', '))}.</div>`;
    h += t.studies.length ? `<div class="small"><b>${X('Independent studies', 'Estudos independentes')}</b><ul>${t.studies.map(s => `<li>${esc(s[L])} ${link(s.url)}</li>`).join('')}</ul></div>` : `<div class="small mut">${X('No independent study that we could open and read was found for this one.', 'Não achamos estudo independente que pudéssemos abrir e ler para esta.')}</div>`;
    h += '</details>';
  }
  return h;
}
function buildUp() {
  const R = stat.retrofits || [], cat = stat.retrofit_catalogue || {}, L = stat.leed || {};
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>';
  let h = `<div class="small">${X('Each upgrade is simulated over the whole year and compared with the house as it is today. Roof wool lies on top of the ceiling; sealing = rubber gaskets and brush seals on frames and doors; fixed brise = horizontal projection over each window; movable blinds close when the sun on the window is strong.',
    'Cada melhoria é simulada no ano inteiro e comparada com a casa como ela é hoje. A lã fica sobre o forro; vedação = borrachas e escovas nas esquadrias e portas; brise fixo = projeção horizontal sobre cada janela; persianas móveis fecham quando o sol na janela é forte.')}</div>`;
  h += `<h3>${X('Results by upgrade', 'Resultados por melhoria')}</h3>${etag('fast')}<table>${th(X('Upgrade', 'Melhoria'), X('Comfort', 'Conforto'), X('Hottest', 'Máxima'), X(`Cooling ${CUR}/yr`, `Resfriamento ${CUR}/ano`), ...(HEAT ? [X(`Heating ${CUR}/yr`, `Aquecimento ${CUR}/ano`)] : []), X('Bill change', 'Variação da conta'))}`;
  for (const r of R) {
    const d = r.d_total_cost, col = d < -1 ? '#2e9e5b' : '#9aa5b1';
    h += `<tr><td><b>${LANG === 'pt' ? r.package_pt : r.package}</b><div class="small mut">${LANG === 'pt' ? r.what_pt : r.what_en}</div></td><td>${nf(r['avg_comfort_%'], 1)}%</td><td>${nf(r.avg_peak_T, 1)}°C</td><td>${CUR} ${nf(r.cooling_cost_year)}</td>${HEAT ? `<td>${CUR} ${nf(r.heating_cost_year)}</td>` : ''}<td><span class="chip" style="background:${col}">${d > 0 ? '+' : ''}${CUR} ${nf(d)}</span></td></tr>`;
  }
  h += `</table><div class="small mut">${X('Negative = saving per year. Upgrade prices are not included: divide a quotation by the yearly saving to get the payback time.', 'Negativo = economia por ano. Os preços das melhorias não estão incluídos: divida um orçamento pela economia anual para obter o retorno.')}</div>`;
  h += heatProductsHtml(stat.heat_products);
  // packages aimed at named windows / walls: what they target and the rooms concerned, base vs package in both engines (targeted-retrofits T12)
  const RT = stat.retrofit_targets || {};
  if (Object.keys(RT).length) {
    h += `<h3>${X('Improvements aimed at named windows or walls, room by room', 'Melhorias dirigidas a janelas ou paredes indicadas, ambiente por ambiente')}</h3><div class="small">${X('These packages act only where they are aimed; everything else stays as in the base case, so the effect shows in the room concerned and barely in the house average.', 'Estes pacotes agem só onde foram dirigidos; todo o resto fica como no caso base, por isso o efeito aparece no ambiente em causa e quase nada na média da casa.')}</div>`;
    const cols = [['too_hot_hours', X('Hours too hot', 'Horas quente demais'), v => nf(v) + ' h'], ['comfort80_%', X('Comfort', 'Conforto'), v => nf(v, 1) + '%'], ['max_T', X('Hottest', 'Máxima'), v => nf(v, 1) + '°C'],
      ['cooling_kWh', X('Cooling kWh/yr', 'Resfriamento kWh/ano'), v => nf(v, 1)], ['window_solar_kWh', X('Sun through windows kWh/yr', 'Sol pelas janelas kWh/ano'), v => nf(v)]];
    for (const [pk, t] of Object.entries(RT)) {
      const r = R.find(x => x.package === pk) || {};
      const what = [t.windows.length ? X('windows ', 'janelas ') + t.windows.join(', ') : '', Object.keys(t.walls).length ? X('outside walls of ', 'paredes externas de ') + Object.keys(t.walls).map(rn).join(', ') : '',
        t.U_wall ? X('wall U ', 'U da parede ') + `${nf(t.U_wall, 2)} → ${nf(t.U_wall_insulated, 2)} W/m²K` : ''].filter(Boolean).join('; ');
      h += `<div style="margin-top:8px"><b>${LANG === 'pt' ? (r.package_pt || pk) : pk}</b><div class="small mut">${X('Aimed at', 'Dirigido a')}: ${what}</div></div>`;
      for (const [eng, lab] of [['fast', X('Fast engine', 'Motor rápido')], ['energyplus', 'EnergyPlus']]) {
        const rows = t[eng] || [];
        if (!rows.length) continue;
        h += `${etag(eng)}<table>${th(lab + ': ' + X('room', 'ambiente'), '', ...cols.map(c => c[1]))}`;
        for (const rm of t.rooms) for (const [p2, tag] of [['Base', X('base case', 'caso base')], [pk, X('with the package', 'com o pacote')]]) {
          const q = rows.find(x => x.room === rm && x.package === p2);
          if (q) h += `<tr><td>${rn(rm)}</td><td>${tag}</td>${cols.map(c => `<td>${q[c[0]] == null ? '–' : c[2](q[c[0]])}</td>`).join('')}</tr>`;
        }
        h += '</table>';
      }
    }
  }
  const CA = stat.cooling_assumptions, src = [
    [X('Comfort', 'Conforto'), X('Share of the 8,760 hours in which the operative temperature (mean of air and surface temperature) is inside the 80% band of the ASHRAE 55 adaptive model; average of the rooms, without air conditioning or heating. The PHFT of the NBR 15575 section uses another band and only occupied hours.', 'Parcela das 8.760 horas em que a temperatura operativa (média entre ar e superfícies) está na faixa de 80% do modelo adaptativo da ASHRAE 55; média dos ambientes, sem ar-condicionado nem aquecimento. O PHFT da seção da NBR 15575 usa outra faixa e só as horas ocupadas.'), X('Fast engine; cross-checked with EnergyPlus (below)', 'Motor rápido; conferido com o EnergyPlus (abaixo)'), X('Medium: good for ranking upgrades, the absolute percentage is approximate.', 'Média: boa para ordenar melhorias, o percentual absoluto é aproximado.')],
    [X('Hottest', 'Máxima'), X('Highest operative temperature of the year in each room, averaged over the rooms; one hour of a typical weather year, so real heat waves are hotter.', 'Maior temperatura operativa do ano em cada ambiente, em média dos ambientes; uma hora de um ano climático típico, ondas de calor reais são mais quentes.'), X('Fast engine', 'Motor rápido'), X('Medium-low: a single extreme hour is sensitive to the weather file.', 'Média-baixa: uma única hora extrema é sensível ao arquivo climático.')],
    [X(`Cooling ${CUR}/yr`, `Resfriamento ${CUR}/ano`), X(`Heat removed by an air conditioner holding ${CA.setpoint_C} °C in the hours each room kind is used, divided by the efficiency (COP ${nf(CA.COP, 1)}) and multiplied by the tariff (${CUR} ${nf(CA.tariff_BRL_per_kWh, 2)}/kWh, an assumption).`, `Calor retirado por um ar-condicionado que mantém ${CA.setpoint_C} °C nas horas de uso de cada tipo de ambiente, dividido pela eficiência (COP ${nf(CA.COP, 1)}) e multiplicado pela tarifa (${CUR} ${nf(CA.tariff_BRL_per_kWh, 2)}/kWh, suposição).`), X('Fast engine (energy); tariff and COP are assumptions', 'Motor rápido (energia); tarifa e COP são suposições'), X('Low: an order of magnitude and a way to compare upgrades; EnergyPlus gives roughly half of this energy.', 'Baixa: ordem de grandeza e forma de comparar melhorias; o EnergyPlus dá cerca de metade desta energia.')],
    [X('Bill change', 'Variação da conta'), X('Cooling (and heating, when enabled) cost of the upgrade minus that of the house as it is. Negative = saving.', 'Custo de resfriamento (e de aquecimento, quando ativado) da melhoria menos o da casa como está. Negativo = economia.'), X('Fast engine', 'Motor rápido'), X('Low-medium: the difference between upgrades is more reliable than the absolute value.', 'Baixa-média: a diferença entre melhorias é mais confiável que o valor absoluto.')]];
  h += `<div class="small mut" style="margin-top:6px">${X('Where the numbers of the table come from:', 'De onde vêm os números da tabela:')}</div><table>${th(X('Column', 'Coluna'), X('How it is calculated', 'Como é calculada'), X('Engine', 'Motor'), X('How far to trust it', 'Quanto confiar'))}${src.map(r => `<tr><td><b>${r[0]}</b></td>${r.slice(1).map(c => `<td style="text-align:left">${c}</td>`).join('')}</tr>`).join('')}</table>`;
  h += suggestionsHtml();
  const wm = stat.retrofit_wool || [];  if (wm.length) {
    const mms = [...new Set(wm.map(x => x.mm))];
    h += `<h3>${X('Which wool, how thick? (change in yearly bill)', 'Qual lã, que espessura? (variação na conta anual)')}</h3>${etag('fast')}<table><tr><th>${X('Wool', 'Lã')}</th>${mms.map(m => `<th>${m} mm</th>`).join('')}</tr>`;
    for (const wt of [...new Set(wm.map(x => x.wool))]) {
      const c = (cat.wools || {})[wt] || {};
      h += `<tr><td>${LANG === 'pt' ? c.pt : c.en}<div class="small mut">λ ${nf(c.lambda, 3)}</div></td>${mms.map(m => { const x = wm.find(y => y.wool === wt && y.mm === m); return `<td>${CUR} ${nf(x.d_total_cost)}</td>`; }).join('')}</tr>`;
    }
    h += '</table>';
  }
  h += `<h3>${X('Values used and how reliable they are', 'Valores usados e quão confiáveis são')}</h3>${etag('model')}<table><tr><th>${X('Measure', 'Medida')}</th><th>${X('Value', 'Valor')}</th><th>${X('Reliability', 'Confiança')}</th></tr>`;
  const nm = o => LANG === 'pt' ? o.pt : o.en;
  for (const c of Object.values(cat.wools || {})) h += `<tr><td title="${esc(c.source)}">${nm(c)}</td><td>λ ${nf(c.lambda, 3)} W/m·K</td><td>${confChip(c.confidence)}</td></tr>`;
  for (const c of Object.values(cat.glazings || {})) h += `<tr><td title="${esc(c.source)}">${nm(c)}</td><td>U ${nf(c.u, 1)}, g ${nf(c.g, 2)}, VT ${nf(c.vt, 2)}</td><td>${confChip(c.confidence)}</td></tr>`;
  if (cat.sealing) h += `<tr><td title="${esc(cat.sealing.source)}">${nm(cat.sealing)}</td><td>−${nf(cat.sealing.ach_reduction * 100)}% ${X('air changes', 'trocas de ar')}</td><td>${confChip(cat.sealing.confidence)}</td></tr>`;
  for (const c of Object.values(cat.shading || {})) h += `<tr><td title="${esc(c.source)}">${nm(c)}</td><td>${c.closed_gain_factor ? X('closed gain', 'ganho fechado') + ' ×' + c.closed_gain_factor : '—'}</td><td>${confChip(c.confidence)}</td></tr>`;
  h += `</table>${HOVER ? `<div class="small mut">${X('Hover a name to see the source of the value.', 'Passe o mouse sobre o nome para ver a fonte do valor.')}</div>` : ''}`;
  h += `<h3>${X('LEED daylight pre-assessment (IES LM-83)', 'Pré-avaliação de luz natural LEED (IES LM-83)')}</h3>${etag('fast')}<div class="small">${X('LEED v4.1 daylight credit, Option 1: area-weighted sDA300/50% of 40% / 55% / 75% = 1 / 2 / 3 points; ASE1000,250 above 10% needs a glare strategy. Indicative only, not a certification.',
    'Crédito de luz natural do LEED v4.1, Opção 1: sDA300/50% ponderado pela área de 40% / 55% / 75% = 1 / 2 / 3 pontos; ASE1000,250 acima de 10% exige estratégia contra ofuscamento. Apenas indicativo, não é certificação.')}</div>`;
  h += `<table>${th(X('Room', 'Ambiente'), 'sDA300/50%', 'ASE', X('Step', 'Degrau'))}`;
  for (const r of stat.leed_rows || []) { const whole = String(r.zone).startsWith('WHOLE');
    h += `<tr><td>${whole ? `<b>${X('Whole house', 'Casa inteira')}</b>` : rn(r.zone)}</td><td>${nf(r['sDA300_50_%'])}% ${chip('leed_daylight', r['sDA300_50_%'])}</td><td>${nf(r['ASE1000_250_%'])}% ${chip('ase', r['ASE1000_250_%'])}</td><td>${r.points_if_alone} ${X('pt', 'pt')}</td></tr>`; }
  h += `</table><div class="box small" style="margin-top:6px"><b>${X('Result', 'Resultado')}:</b> ${L.points ?? '–'} / 3 ${X('daylight points', 'pontos de luz natural')} · sDA ${nf(L['sDA300_50_avg_%'], 1)}% · ASE ${nf(L['ASE1000_250_avg_%'], 1)}%</div>`;
  const EP = stat.energyplus;
  if (EP) {
    const eb = EP.base || {};
    h += `<h3>${X('Reference engine: EnergyPlus', 'Motor de referência: EnergyPlus')}</h3>${etag('energyplus')}<div class="small">${X('Every package recalculated with EnergyPlus (ASHRAE 140 validated): heat balance of every surface, shared walls, attic above each room, real eaves, the same window openings and wind pressures as the NBR 15575 airflow model. Same set point, schedules and COP as the fast engine; no internal gains in either.',
      'Todos os pacotes recalculados com o EnergyPlus (validado pela ASHRAE 140): balanço de calor de cada superfície, paredes compartilhadas, forro acima de cada ambiente, beirais reais, ventilação por vento nas janelas. Mesmo ponto de ajuste, horários e COP do motor rápido; sem ganhos internos em ambos.')}</div>`;
    h += `<table>${th(X('Package', 'Pacote'), X('Comfort without A/C', 'Conforto sem ar-cond.'), X('A/C kWh fast', 'Ar-cond. kWh rápido'), X('A/C kWh EnergyPlus', 'Ar-cond. kWh EnergyPlus'), X('Saving/yr', 'Economia/ano'))}`;
    for (const r of EP.scenarios || []) { const f = R.find(x => x.package === r.package) || {};
      h += `<tr><td>${LANG === 'pt' ? r.package_pt : r.package}</td><td>${nf(r['avg_comfort_%'], 1)}%</td><td>${nf(f.cooling_kWh_year)}</td><td>${nf(r.cooling_kWh_year)}</td><td>${r.d_total_cost ? nf(-r.d_total_cost) : '—'}</td></tr>`; }
    h += `</table><div class="box small" style="margin-top:6px"><b>${X('Result with EnergyPlus', 'Resultado com o EnergyPlus')}:</b> ${X('base case', 'caso base')} ${nf(eb['ep_comfort_%'], 1)}% ${X('comfort hours', 'das horas em conforto')} (${X('fast', 'rápido')} ${nf(eb['fast_comfort_%'], 1)}%) · ${X('A/C', 'ar-cond.')} ${nf(EP.cooling_kWh_year)} kWh (${X('fast', 'rápido')} ${nf(EP.fast_cooling_kWh_year)}) · ${X('both engines rank roof insulation first', 'os dois motores colocam a isolação da cobertura em primeiro')}</div>`;
  }
  const NB = stat.nbr15575;
  if (NB) {
    const b = NB.base, LVN = { M: X('Minimum', 'Mínimo'), I: X('Intermediate', 'Intermediário'), S: X('Superior', 'Superior'), 'not met': X('Not met', 'Não atendido') };
    h += `<h3>${X('NBR 15575-1:2021 by simulation (PHFT)', 'NBR 15575-1:2021 por simulação (PHFT)')}</h3>${etag('energyplus','openfoam')}<div class="small">${X('Real house vs. reference house (100 mm walls, tile + air chamber + slab roof, windows of 17% of the floor): share of occupied hours with operative temperature between 18 and 26 °C in bedrooms and living room, windows opened only when occupied (EnergyPlus + AirflowNetwork). Section 11.4 of the standard (tables checked against the public draft).',
      'Casa real x casa de referência (paredes de 100 mm, cobertura de telha + câmara de ar + laje, janelas de 17% do piso): parcela das horas ocupadas com temperatura operativa entre 18 e 26 °C nos dormitórios e na sala, janelas abertas só quando ocupado (EnergyPlus + AirflowNetwork). Seção 11.4 da norma (tabelas conferidas com o projeto público).')}</div>`;
    h += `<table>${th(X('Package', 'Pacote'), 'PHFT', 'ΔPHFT', 'Tmax', 'Tmin', X('Load reduction', 'Redução da carga'), X('Level', 'Nível'))}`;
    for (const r of NB.packages || []) h += `<tr><td>${LANG === 'pt' ? r.package_pt : r.package}</td><td>${nf(r.PHFT_real, 1)}%</td><td>${nf(r.dPHFT, 1)}</td><td>${nf(r.Tomax_real, 1)}</td><td>${nf(r.Tomin_real, 1)}</td><td>${nf(r['RedCgTT_%'], 1)}%</td><td><b>${LVN[r.level] ?? r.level}</b></td></tr>`;
    h += `</table><div class="box small" style="margin-top:6px"><b>${X('House as it is', 'Casa como está')}:</b> PHFT ${nf(b.PHFT_real, 1)}% ${X('vs reference', 'contra a referência')} ${nf(b.PHFT_ref, 1)}% · Tmax ${nf(b.Tomax_real, 1)} / ${nf(b.Tomax_ref, 1)} °C · Tmin ${nf(b.Tomin_real, 1)} / ${nf(b.Tomin_ref, 1)} °C · ${X('level', 'nível')}: <b>${LVN[b.level]}</b> (${X('needs ΔPHFT', 'precisa de ΔPHFT')} ≥ ${nf(b.dPHFT_min, 1)} ${X('for the intermediate / superior levels', 'para os níveis intermediário / superior')}) · ${X('wind pressure', 'pressão do vento')}: ${NB.cp_source}${NB.generic_cp ? ' · ' + X('with generic Cp', 'com Cp genérico') + ': PHFT ' + nf(NB.generic_cp.PHFT_real, 1) + '% / ' + nf(NB.generic_cp.PHFT_ref, 1) + '%' : ''}</div>`;
    const LV = ((stat.methods || {})[LANG] || {}).levels || [];
    if (LV.length) {
      h += `<h3>${X('The levels of the standard and what they mean for living in the house', 'Os níveis da norma e o que significam para morar na casa')}</h3><table>${th(X('Level', 'Nível'), X('What the standard asks', 'O que a norma exige'), X('What living in the house is like', 'Como é morar na casa'), X('In this house', 'Nesta casa'))}`;
      for (const lv of LV) {
        let here;
        if (lv.code === b.level) here = `<b>${X('Current house', 'Casa atual')}</b>: PHFT ${nf(b.PHFT_real, 1)}% ${X('against', 'contra')} ${nf(b.PHFT_ref, 1)}% (ΔPHFT ${nf(b.dPHFT, 1)}), ${X('load reduction', 'redução de carga')} ${nf(b['RedCgTT_%'], 1)}%`;
        else {
          const c = (NB.packages || []).filter(r => r.level === lv.code).sort((a, z) => z.dPHFT - a.dPHFT)[0];
          here = c ? `${X('Reached by', 'Atingido por')} <b>${LANG === 'pt' ? c.package_pt : c.package}</b>: PHFT ${nf(c.PHFT_real, 1)}%, ΔPHFT ${nf(c.dPHFT, 1)}, ${X('load reduction', 'redução de carga')} ${nf(c['RedCgTT_%'], 1)}%` : X('No package reaches it.', 'Nenhum pacote chega a ele.');
        }
        h += `<tr><td style="border-left:5px solid ${lv.color}"><b>${lv.name}</b></td><td style="text-align:left">${lv.asks}</td><td style="text-align:left">${lv.life}</td><td style="text-align:left">${here}</td></tr>`;
      }
      h += `</table><div class="small mut">${X("The 'In this house' column uses the results of this simulation; the description of life in the house is our reading of the numbers, not text of the standard.", "A coluna 'Nesta casa' usa os resultados desta simulação; a descrição de como é morar na casa é a nossa leitura dos números, não texto da norma.")}</div>`;
    }
    h += ventHtml();
  }
  const RD = stat.radiance;
  if (RD) {
    h += `<h3>${X('Reference engine: Radiance', 'Motor de referência: Radiance')}</h3>${etag('radiance')}<div class="small">${X('Same rooms and sensors, recalculated with Radiance (Perez sky, 4 light bounces, LM-83 blind rule): the validated engine behind ClimateStudio and Honeybee. The fast engine overestimates light deep inside rooms.',
      'Mesmos ambientes e sensores, recalculados com o Radiance (céu de Perez, 4 reflexões, regra de persianas da LM-83): o motor validado por trás do ClimateStudio e do Honeybee. O motor rápido superestima a luz no fundo dos ambientes.')}</div>`;
    h += `<table>${th(X('Room', 'Ambiente'), X('sDA fast', 'sDA rápido'), 'sDA Radiance', 'ASE Radiance', X('mean lux', 'lux médio'))}`;
    for (const r of RD.rows || []) if (['living', 'bedroom', 'kitchen'].includes(r.kind))
      h += `<tr><td>${rn(r.zone)}</td><td>${nf(r['fast_sDA300_%'])}%</td><td>${nf(r['sDA300_LM83_%'])}% ${chip('leed_daylight', r['sDA300_LM83_%'])}</td><td>${nf(r['ASE1000_250h_%'])}%</td><td>${nf(r.mean_lux_8_18)} <span class="mut">(${nf(r.fast_mean_lux)})</span></td></tr>`;
    h += `</table><div class="box small" style="margin-top:6px"><b>${X('Result with Radiance', 'Resultado com o Radiance')}:</b> ${RD.leed_points} / 3 ${X('daylight points', 'pontos de luz natural')} · sDA ${nf(RD['sDA300_50_avg_%'], 1)}% (${X('fast engine', 'motor rápido')} ${nf(RD.fast_engine?.['sDA300_50_avg_%'], 1)}%) · ASE ${nf(RD['ASE1000_250_avg_%'], 1)}% · ${X('sky check', 'checagem do céu')} ${RD.sky_check_ratio}</div>`;
  }
  $('tab-up').innerHTML = h;
  wireVent();
}
// air circulation on the plan (arrows of the EnergyPlus AirflowNetwork flows), plan changes and hot-air exhaust effectiveness
const VENT_C = { in: '#2a7fbf', out: '#d9534f', mid: '#c98a1b' };
function ventSvg(vid, sc) {
  const VS = stat.ventilation, v = VS.variants.find(x => x.id === vid), fl = (v.flows || {})[sc];
  const pts = VS.rooms.flatMap(r => r.poly), xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs) - 1.8, x1 = Math.max(...xs) + 2.4, y0 = Math.min(...ys) - 1.2, y1 = Math.max(...ys) + 1.2;
  const P = (x, y) => [(x - x0).toFixed(2), (y1 - y).toFixed(2)];
  const fill = { bedroom: '#f4e9d8', living: '#e3efe0', kitchen: '#efe6f2', bathroom: '#dde9f2', hall: '#f1f1f1', service: '#ececec' };
  let s = `<svg viewBox="0 0 ${(x1 - x0).toFixed(1)} ${(y1 - y0).toFixed(1)}" style="width:100%;max-width:760px;background:#fff;border-radius:6px"><defs>`;
  for (const [k, c] of Object.entries(VENT_C)) s += `<marker id="vh_${k}" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="0.6" markerHeight="0.6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`;
  s += '</defs>';
  for (const r of VS.rooms) {
    s += `<polygon points="${r.poly.map(p => P(p[0], p[1]).join(',')).join(' ')}" fill="${fill[r.kind] || '#eee'}" stroke="#555" stroke-width="0.06"/>`;
    if (r.kind !== 'service') { const [cx, cy] = P(r.centre[0], r.centre[1] + 0.1); s += `<text x="${cx}" y="${cy}" font-size="0.32" fill="#444" text-anchor="middle">${rn(r.name)}</text>`; }
  }
  for (const [id, q] of Object.entries(fl || {})) {
    const o = VS.openings[id]; if (!o || Math.abs(q) < 6) continue;
    const [px, py] = o.pos, sg = q > 0 ? 1 : -1, ext = !o.zone_b, col = o.kind === 'ceiling' ? (q > 0 ? VENT_C.out : VENT_C.in) : ext ? (q > 0 ? VENT_C.out : VENT_C.in) : VENT_C.mid;
    const mk = col === VENT_C.in ? 'in' : col === VENT_C.out ? 'out' : 'mid';
    if (o.kind === 'ceiling') { const [cx, cy] = P(px, py); s += `<text x="${cx}" y="${cy}" font-size="0.9" fill="${col}" text-anchor="middle" font-weight="bold">${q > 0 ? '↑' : '↓'}</text><text x="${cx}" y="${(+cy + 0.55).toFixed(2)}" font-size="0.28" fill="${col}" text-anchor="middle">${nf(Math.abs(q))}</text>`; continue; }
    const [nx, ny] = o.n, half = ext ? 0.85 : 0.7, ox = o.kind === 'grille' ? -ny * 0.35 : 0, oy = o.kind === 'grille' ? nx * 0.35 : 0;
    const a = P(px + ox - sg * nx * half, py + oy - sg * ny * half), b = P(px + ox + sg * nx * half, py + oy + sg * ny * half), w = 0.07 + Math.min(Math.abs(q) / 40, 4.5) * 0.045;
    s += `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="${col}" stroke-width="${w.toFixed(3)}" ${o.kind === 'grille' ? 'stroke-dasharray="0.15 0.1"' : ''} marker-end="url(#vh_${mk})"><title>${id}: ${nf(Math.abs(q))} m³/h</title></line>`;
    if (Math.abs(q) >= 25) s += `<text x="${(+b[0] + 0.12).toFixed(2)}" y="${(+b[1] - 0.1).toFixed(2)}" font-size="0.26" fill="${col}">${nf(Math.abs(q))}</text>`;
  }
  return s + `<text x="${(x1 - x0 - 0.6).toFixed(1)}" y="0.9" font-size="0.5" text-anchor="middle" fill="#333">N ↑</text></svg>`;
}
function ventHtml() {
  const VS = stat.ventilation; if (!VS) return '';
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>', base = VS.variants[0].metrics;
  const vn = v => LANG === 'pt' ? v.name_pt : v.name, vd = v => LANG === 'pt' ? v.desc_pt : v.desc;
  let h = `<h3>${X('How the air moves through the house', 'Como o ar circula pela casa')}</h3>${etag('energyplus', 'openfoam')}<div class="small">${X(
    'Average flow through each window, door, grille and ceiling opening, from the EnergyPlus airflow network (pressure on every opening from the OpenFOAM CFD). Blue = fresh air coming in, red = air leaving the house, orange = air moving between rooms; thickness follows m³/h. It is the flow between rooms, not a velocity field inside each room.',
    'Vazão média por cada janela, porta, grelha e abertura do forro, da rede de fluxo de ar do EnergyPlus (pressão em cada abertura vinda do CFD do OpenFOAM). Azul = ar fresco entrando, vermelho = ar saindo da casa, laranja = ar passando entre ambientes; a espessura segue os m³/h. É o fluxo entre ambientes, não um campo de velocidades dentro de cada ambiente.')}</div>`;
  h += `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0"><label class="small">${X('Plan change', 'Alteração da planta')}: <select id="ventVar">${VS.variants.map(v => `<option value="${v.id}">${vn(v)}</option>`).join('')}</select></label>`
    + `<label class="small">${X('Situation', 'Situação')}: <select id="ventSc">${VS.scenarios.map(s => `<option value="${s.id}"${s.id === 'hot' ? ' selected' : ''}>${LANG === 'pt' ? s.label_pt : s.label}${s.wind_hours ? ` (${s.wind_hours} h, ${nf(s.wind_speed, 1)} m/s)` : ''}</option>`).join('')}</select></label></div>`;
  h += `<div id="ventDesc" class="small mut"></div><div id="ventPlan"></div>`;
  h += `<h3>${X('Plan changes that improve or worsen ventilation', 'Alterações da planta que melhoram ou pioram a ventilação')}</h3>${etag('energyplus', 'openfoam')}<div class="small">${X(
    'Each change is a new full-year EnergyPlus run (same weather, occupancy and CFD pressures). η = exhaust effectiveness: (T closed − T ventilated) ÷ (T closed − T outdoor) in the occupied hours when the closed house is above 26 °C; 0 = no cooling by ventilation, 1 = the room follows the outdoor air.',
    'Cada alteração é uma nova simulação do ano inteiro no EnergyPlus (mesmo clima, ocupação e pressões do CFD). η = efetividade de exaustão: (T fechada − T ventilada) ÷ (T fechada − T externa) nas horas ocupadas em que a casa fechada passa de 26 °C; 0 = a ventilação não resfria, 1 = o ambiente acompanha o ar externo.')}</div>`;
  h += `<table>${th(X('Change', 'Alteração'), 'PHFT', X('Hottest °C', 'Mais quente °C'), X('Degree-hours >26 °C', 'Graus-hora >26 °C'), X('ACH in hot hours', 'ACH nas horas quentes'), 'η', X('Heat carried out kWh/yr', 'Calor retirado kWh/ano'))}`;
  for (const v of VS.variants) { const m = v.metrics, d = (k, n = 1) => v.id === 'base' ? '' : ` <span class="mut">(${m[k] - base[k] >= 0 ? '+' : ''}${nf(m[k] - base[k], n)})</span>`;
    h += `<tr><td style="text-align:left"><b>${vn(v)}</b><br><span class="mut">${vd(v)}</span></td><td>${nf(m.PHFT, 1)}%${d('PHFT')}</td><td>${nf(m.Tomax, 1)}</td><td>${nf(m.degree_hours)}${d('degree_hours', 0)}</td><td>${nf(m.ach_hot, 1)}${d('ach_hot')}</td><td>${nf(m.eta, 2)}${d('eta', 2)}</td><td>${nf(m.removed_kwh)}${d('removed_kwh', 0)}</td></tr>`; }
  h += `</table><div class="small mut">${X('Hot-air exhaust: there is no single standard coefficient, so three indicators are shown: air changes per hour in the hot hours, the effectiveness η, and the heat carried out by the air that leaves the house (ρ·cp·V·(T zone − T outdoor)). Age of air and the removal of a hot plume under the ceiling need an interior CFD, which is not done here.',
    'Exaustão do ar quente: não existe um coeficiente padrão único, por isso são mostrados três indicadores: trocas de ar por hora nas horas quentes, a efetividade η e o calor retirado pelo ar que sai da casa (ρ·cp·V·(T zona − T externa)). Idade do ar e retirada de uma pluma quente sob o forro exigem um CFD interno, que não é feito aqui.')}</div>`;
  return h + openHtml();
}
function openHtml() {
  const O = stat.openings_study; if (!O || !O.openings.length) return '';
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>', sg = v => (v > 0 ? '+' : '') + nf(v, 1);
  let h = `<h3>${X('What each window and glass door does', 'O que cada janela e porta de vidro faz')}</h3>${etag('energyplus', 'openfoam')}<div class="small">${X(
    'Each operable window and glass door kept shut for a whole year, one at a time (a full EnergyPlus run each). Hours above 26 °C it saves by being used: in its own room (all day and 8 h–18 h) and on average in the occupied rooms; PHFT points it adds.',
    'Cada janela e porta de vidro que abre foi mantida fechada o ano inteiro, uma de cada vez (uma simulação completa do EnergyPlus para cada uma). Horas acima de 26 °C que ela evita quando usada: no próprio ambiente (o dia todo e das 8 h às 18 h) e em média nos ambientes ocupados; pontos de PHFT que ela soma.')}</div>`;
  h += `<table>${th(X('Opening', 'Abertura'), X('Room', 'Ambiente'), X('Saved in its room', 'Evitadas no ambiente'), X('8 h–18 h', '8 h–18 h'), X('Occupied rooms (mean)', 'Ambientes ocupados (média)'), 'PHFT')}`;
  for (const o of [...O.openings].sort((a, b) => a.effect.hot_h - b.effect.hot_h)) { const f = o.effect;
    h += `<tr><td style="text-align:left">${o.name}</td><td>${rn(o.room)}</td><td>${nf(-f.room_hot_h)} h</td><td>${nf(-f.room_hot_day_h)} h</td><td>${nf(-f.hot_h)} h</td><td>${sg(f.PHFT)}</td></tr>`; }
  h += '</table>';
  const sw = O.openings.filter(o => o.sweep && o.sweep.length);
  if (sw.length) {
    const fr = [...new Set(sw.flatMap(o => o.sweep.map(p => p.frac)))].sort((a, b) => a - b);
    h += `<h3>${X('How far the large openings need to open', 'Quanto as aberturas grandes precisam abrir')}</h3><div class="small">${X(
      'Hours a year above 26 °C in the room of the opening, with the opening shut or open only part of its area. A two-leaf sliding door fully open frees about 45% of the frame.',
      'Horas por ano acima de 26 °C no ambiente da abertura, com ela fechada ou aberta só parte da área. Uma porta de correr de 2 folhas toda aberta libera cerca de 45% do vão.')}</div>`;
    h += `<table>${th(X('Opening', 'Abertura'), ...fr.map(f => f === 0 ? X('shut', 'fechada') : nf(f * 100) + '%'))}`;
    for (const o of sw) { const d = Object.fromEntries(o.sweep.map(p => [p.frac, p]));
      h += `<tr><td style="text-align:left">${o.name} · ${rn(o.room)}</td>${fr.map(f => `<td>${d[f] ? nf(d[f].room_hot_h) : '–'}</td>`).join('')}</tr>`; }
    h += '</table>';
  }
  return h + `<img loading="lazy" src="assets/vent/openings_${LANG}.png" style="width:100%;border-radius:6px;background:#fff;margin:6px 0">`;
}
function wireVent() {
  const VS = stat.ventilation, a = $('ventVar'), b = $('ventSc'); if (!VS || !a || !b) return;
  const draw = () => { const v = VS.variants.find(x => x.id === a.value); $('ventDesc').textContent = LANG === 'pt' ? v.desc_pt : v.desc; $('ventPlan').innerHTML = (v.flows || {})[b.value] ? ventSvg(a.value, b.value) : `<div class="small mut">${X('Too few hours in this situation.', 'Poucas horas nesta situação.')}</div>`; };
  a.onchange = b.onchange = draw; draw();
}
// biophilia: design matrix (14 patterns, seven columns), healing index, view out of each room, suggestions
const bioSlug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
function bioHtml() {
  const B = stat.biophilia; if (!B) return `<div class="small mut">${X('The biophilia study did not run in this analysis.', 'O estudo de biofilia não rodou nesta análise.')}</div>`;
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>', nm = (o, k = 'name') => LANG === 'pt' ? o[k + '_pt'] : o[k], ev = o => o.evidence[LANG];
  const SRC = { calculated: X('calculated', 'calculado'), inferred: X('inferred (proxy)', 'inferido (indicador indireto)'), declared: X('declared by the owner', 'declarado pelo proprietário'), not_evaluated: X('not evaluated', 'não avaliado') };
  const CONF = { low: X('low', 'baixa'), medium: X('medium', 'média'), high: X('high', 'alta'), declared: X("owner's rating", 'avaliação do proprietário') };
  let h = `<div class="warn small">${B.notice[LANG]}</div>`;
  h += `<h3>${X('Biophilic Design Matrix: 14 patterns', 'Matriz de Design Biofílico: 14 padrões')}</h3>${etag('biophilia', 'model')}<div class="small">${X(
    'Each pattern sits in one of seven columns from the share of the counted rooms (occupied rooms other than bathrooms, hall and outdoor areas) that meet a strong criterion: none = not included, a weak form only = only in detail, up to half = in a few areas, more than half = house. These thresholds are this tool’s own, the matrix has no official total score (none is invented) and patterns that rest on a weak indicator are capped at “in a few areas”. The rubric of seven columns comes from the UGREEN video on the 14 patterns of Terrapin Bright Green.',
    'Cada padrão fica em uma de sete colunas pela parcela dos ambientes contados (ambientes ocupados, exceto banheiros, corredor e áreas externas) que cumprem um critério forte: nenhum = não incluído, só uma forma fraca = só em detalhe, até a metade = em poucas áreas, mais da metade = casa. Esses limiares são desta ferramenta, a matriz não tem nota total oficial (nenhuma é inventada) e padrões apoiados em indicador fraco ficam limitados a “em poucas áreas”. A régua de sete colunas vem do vídeo da UGREEN sobre os 14 padrões da Terrapin Bright Green.')}</div>`;
  h += `<img loading="lazy" src="assets/bio/bio_matrix_${LANG}.png" style="width:100%;border-radius:6px;background:#fff;margin:6px 0">`;
  h += `<table>${th(X('Pattern', 'Padrão'), X('Column and how', 'Coluna e como'), X('Evidence', 'Evidência'))}`;
  for (const p of B.patterns)
    h += `<tr><td style="text-align:left"><b>${p.id}</b> ${nm(p)}</td><td><b>${nm(p, 'level_name')}</b><br><span class="mut">${SRC[p.source]}${p.source === 'not_evaluated' ? '' : ` · ${X('trust', 'confiança')} ${CONF[p.confidence] || p.confidence}`}<br>${nm(p, 'engine')}</span></td><td style="text-align:left" class="small">${ev(p)}</td></tr>`;
  h += '</table>';
  const s = B.bhi_sum;
  h += `<h3>${X('Biophilic Healing Index (Salingaros)', 'Índice de Cura Biofílico (Salingaros)')}</h3>${etag('biophilia', 'model')}<div class="small">${X(
    `Ten components, each 0 (none), 1 (some) or 2 (a large amount), equal weights, total 0 to 20. The author calls the link between the index and healing a conjecture still to be tested. Only ${s.calculated_components} of the 10 components can be estimated from the model, so the number is partial.`,
    `Dez componentes, cada um 0 (nenhum), 1 (algum) ou 2 (muito), pesos iguais, total de 0 a 20. O autor chama a ligação entre o índice e a cura de conjectura ainda a testar. Só ${s.calculated_components} dos 10 componentes podem ser estimados pelo modelo, então o número é parcial.`)}</div>`;
  h += `<table>${th(X('Component', 'Componente'), '0 / 1 / 2', X('How and evidence', 'Como e evidência'))}`;
  for (const b of B.bhi) h += `<tr><td style="text-align:left">${nm(b)}</td><td><b>${b.value === null ? '—' : b.value}</b></td><td style="text-align:left" class="small"><span class="mut">${SRC[b.source]}${b.engine === '-' ? '' : ' · ' + nm(b, 'engine')}</span><br>${ev(b)}</td></tr>`;
  h += `</table><div class="box small" style="margin-top:6px"><b>${X('Result', 'Resultado')}:</b> ${X(`${s.calculated} of ${s.calculated_max} possible in the ${s.calculated_components} components the model can estimate; with the owner’s ratings ${s.with_declared} of ${s.with_declared_max} in ${s.evaluated_components} of 10 components.`,
    `${s.calculated} de ${s.calculated_max} possíveis nos ${s.calculated_components} componentes que o modelo consegue estimar; com as avaliações do proprietário ${s.with_declared} de ${s.with_declared_max} em ${s.evaluated_components} de 10 componentes.`)}</div>`;
  const wr = B.rooms.filter(r => r.n_windows > 0);
  h += `<h3>${X('View out of each room', 'Vista para fora de cada ambiente')}</h3>${etag('biophilia', 'model')}<div class="small">${X(
    'Seen from inside the room through each window, seated (1.2 m) and standing (1.6 m). Sky blue, vegetation green, ground red, walls, roofs and neighbours grey. A restorative view has sky, a middle layer of vegetation and ground (each at least 5% of the window), with the nearest obstacle at 6 m or more (rule of the UGREEN video, applied here as this tool’s criterion; a wall, a street or the neighbours’ houses are not nature). Distances are from the eye, 1 m behind the window. Glass treated as fully transparent; trees are boxes at estimated positions.',
    'Vista de dentro do ambiente por cada janela, sentado (1,2 m) e em pé (1,6 m). Céu azul, vegetação verde, chão vermelho, paredes, telhados e vizinhos cinza. Uma vista restauradora tem céu, uma camada intermediária de vegetação e chão (cada um com ao menos 5% da janela), com o obstáculo mais próximo a 6 m ou mais (regra do vídeo da UGREEN, aplicada aqui como critério desta ferramenta; muro, rua ou casas vizinhas não são natureza). As distâncias são a partir do olho, 1 m atrás da janela. Vidro tratado como totalmente transparente; árvores são caixas em posições estimadas.')}</div>`;
  h += `<table>${th(X('Room', 'Ambiente'), X('Windows', 'Janelas'), X('Green in view', 'Verde à vista'), X('Sky + middle + ground', 'Céu + intermediário + chão'), X('Nearest obstacle ≥ 6 m', 'Obstáculo mais próximo ≥ 6 m'), X('Longest sight line', 'Linha de visão mais longa'))}`;
  for (const r of B.rooms) if (r.n_windows || r.counted)
    h += `<tr><td style="text-align:left">${rn(r.room)}${r.counted ? '' : ` <span class="mut">(${X('service', 'serviço')})</span>`}</td><td>${r.n_windows}</td><td>${nf(r.green_view * 100)}%</td><td>${r.three_layers ? X('yes', 'sim') : X('no', 'não')}</td><td>${r.focal_ok && r.n_windows ? X('yes', 'sim') : X('no', 'não')}</td><td>${r.prospect_m == null ? '-' : nf(r.prospect_m) + ' m'}</td></tr>`;
  h += `</table><label class="small" style="display:block;margin:6px 0">${X('Room', 'Ambiente')}: <select id="bioRoom">${wr.map(r => `<option value="${bioSlug(r.room)}">${rn(r.room)}</option>`).join('')}</select></label><img id="bioView" style="width:100%;border-radius:6px;background:#fff" alt="">`;
  const mo = B.moisture;
  if (mo) {
    const LV = { none: X('no risk flagged', 'nenhum risco sinalizado'), closed_only: X('only in the closed-up limit case', 'só no caso-limite de casa fechada'), some: X('some weeks a year', 'algumas semanas por ano'), long: X('long periods', 'longos períodos'),
      no_source: X('not assessable: no moisture source in the model', 'não avaliável: sem fonte de umidade no modelo') };
    h += `<h3>${X('Moisture and mould (screening)', 'Umidade e mofo (triagem)')}</h3>${etag('energyplus', 'openfoam')}<div class="small">${X(
      `Little direct sun and weak ventilation, in a humid climate, favour mould. The screening uses the simplified test of ASHRAE Standard 160: the 30-day running average of the surface relative humidity (coldest wall or ceiling of the room, from EnergyPlus) should stay below ${mo.criterion.rh_limit}% while the 30-day average temperature is between ${mo.criterion.t_range_c[0]} and ${mo.criterion.t_range_c[1]} °C. ASHRAE addenda replace this limit by a mould-index model because it is conservative (check the current edition) and the WHO (2009) gives no numerical limit: it is a screening, not a diagnosis. “Open” is the house as it is; “closed” is a limit case with the windows shut the whole year, no air conditioning and the occupants inside, which is not how the house is used. Outdoors the air is above 80% for ${nf(mo.outdoor.hours_rh_over_80)} hours a year.`,
      `Pouco sol direto e ventilação fraca, em clima úmido, favorecem o mofo. A triagem usa o teste simplificado da ASHRAE 160: a média móvel de 30 dias da umidade relativa da superfície (parede ou forro mais frio do ambiente, do EnergyPlus) deve ficar abaixo de ${mo.criterion.rh_limit}% enquanto a temperatura média de 30 dias está entre ${mo.criterion.t_range_c[0]} e ${mo.criterion.t_range_c[1]} °C. Adendos da ASHRAE trocam esse limite por um modelo de índice de mofo porque ele é conservador (confira a edição vigente) e a OMS (2009) não dá limite numérico: é uma triagem, não um diagnóstico. “Aberta” é a casa como é; “fechada” é um caso-limite com as janelas fechadas o ano todo, sem ar-condicionado e com os moradores dentro, que não é como a casa é usada. Do lado de fora o ar passa de 80% em ${nf(mo.outdoor.hours_rh_over_80)} horas por ano.`)}</div>`;
    h += `<table>${th(X('Room', 'Ambiente'), X('Sun h/day', 'Sol h/dia'), X('Highest 30-day surface RH open / closed', 'Maior UR da superfície em 30 dias, aberta / fechada'), X('Year above limit open / closed', 'Ano acima do limite aberta / fechada'), X('Reading', 'Leitura'))}`;
    for (const m of mo.rooms)
      h += `<tr><td style="text-align:left">${rn(m.room)}${m.service ? ` <span class="mut">(${X('service', 'serviço')})</span>` : ''}</td><td>${m.sun_h_per_day == null ? '-' : nf(m.sun_h_per_day, 2)}</td><td>${nf(m.open.max_30day_surface_rh)}% / ${nf(m.closed.max_30day_surface_rh)}%</td><td>${nf(m.open.risk_share_pct, 1)}% / ${nf(m.closed.risk_share_pct, 1)}%</td><td>${LV[m.level]}${m.low_sun ? ' · ' + X('little sun', 'pouco sol') : ''}</td></tr>`;
    h += `</table><div class="box small" style="margin-top:6px"><b>${X('Rooms to watch', 'Ambientes a observar')}:</b> ${mo.attention.length ? mo.attention.map(rn).join(', ') : X('none flagged by this screening', 'nenhum sinalizado por esta triagem')}</div><div class="small mut">${X(
      'Limits: in the model people are the only moisture source (bedrooms and living room); the kitchen and bathrooms have none (no cooking, no showers), walls store no moisture and there is no rain or rising damp, so a daily-steamed bathroom would be worse than shown; the surface temperature is that of the coldest wall or ceiling, not of corners or behind furniture.',
      'Limites: no modelo as pessoas são a única fonte de umidade (quartos e sala); a cozinha e os banheiros não têm nenhuma (sem cozimento, sem banho), as paredes não armazenam umidade e não há chuva nem umidade ascendente, então um banheiro com vapor diário ficaria pior que o mostrado; a temperatura da superfície é a da parede ou do forro mais frio, não a de cantos ou atrás de móveis.')}</div>`;
  }
  h += `<h3>${X('Suggestions, by effort', 'Sugestões, por esforço')}</h3><div class="small">${X(
    'Each suggestion names the patterns it can raise. Only the ventilation changes (EnergyPlus) and the planted wall (measured on the views) carry numbers; the others are recommendations with no invented gain. Shade-tree scenarios (sun, comfort) are not simulated yet; trees only enter the views, never the base-case numbers.',
    'Cada sugestão diz quais padrões ela pode elevar. Só as alterações de ventilação (EnergyPlus) e a parede verde (medida nas vistas) trazem números; as demais são recomendações, sem ganho inventado. Cenários de árvores de sombra (sol, conforto) ainda não são simulados; as árvores entram só nas vistas, nunca nos números do caso base.')}</div>`;
  h += `<table>${th(X('Effort', 'Esforço'), X('Suggestion', 'Sugestão'))}`;
  for (const g of B.suggestions) {
    const m = g.measured, sc = g.scenario;
    const where = m ? `PHFT ${nf(m.PHFT, 1)}% (${X('now', 'hoje')} ${nf(m.PHFT_base, 1)}%), ${X('degree-hours', 'graus-hora')} ${nf(m.degree_hours)} (${nf(m.degree_hours_base)}), η ${nf(m.eta, 2)} (${nf(m.eta_base, 2)}) · ${nm(m, 'engine')}`
      : sc ? sc.windows.map(w => `${rn(w.room)}: ${X('green in view', 'verde à vista')} ${nf(w.green_before * 100)}% → ${nf(w.green_after * 100)}% (${X('up to', 'até')} ${nf(w.green_after_max * 100)}%)`).join('; ') + ` · ${nm(sc, 'engine')}` : g.rooms.slice(0, 6).map(rn).join(', ');
    h += `<tr><td>${nm(g, 'effort_name')}</td><td style="text-align:left">${g.text[LANG]}<div class="small mut">${X('Patterns', 'Padrões')}: ${g.patterns.join(', ')}${where ? ' · ' + where : ''}</div></td></tr>`;
  }
  h += '</table>';
  if (B.suggestions.some(g => g.scenario))
    h += `<div class="small mut">${X('Planted-wall scenario: an idealised slab of foliage 0.4 m thick and 4 m wide, 0.2 m in front of the obstacle each blocked window faces (nearest obstacle under 4 m and 60% or more of the opening). The figure and the first number use a slab 1.8 m high (a climbing wall as tall as the lowest boundary wall); “up to” is an upper bound with a slab 3.4 m high. Measured only on the views; the base-case numbers do not change; not a planting design.',
      'Cenário de parede verde: uma placa idealizada de folhagem de 0,4 m de espessura e 4 m de largura, 0,2 m à frente do obstáculo que cada janela bloqueada enxerga (obstáculo mais próximo a menos de 4 m e 60% ou mais da abertura). A figura e o primeiro número usam uma placa de 1,8 m de altura (uma parede trepadeira da altura do muro mais baixo); “até” é um limite superior com uma placa de 3,4 m. Medido só nas vistas; os números do caso base não mudam; não é um projeto de plantio.')}</div><img loading="lazy" src="assets/bio/bio_scn_green_wall_${LANG}.png" style="width:100%;border-radius:6px;background:#fff;margin:6px 0">`;
  return h;
}
function buildBio() {
  const h = bioHtml(); $('tab-bio').innerHTML = h;
  const sel = $('bioRoom'), im = $('bioView'); if (!sel || !im) return;
  applyBioPick();
  const draw = () => { im.src = `assets/bio/bio_view_${sel.value}_${LANG}.png`; };
  sel.onchange = draw; draw();
}
function applyBioPick() {   // deep link (index.html#bio=...) selects the room in the Biofilia tab when the tab is already built
  const sel = $('bioRoom'), im = $('bioView');
  if (!sel || !im || !bioPick || ![...sel.options].some(o => o.value === bioPick)) return false;
  sel.value = bioPick; im.src = `assets/bio/bio_view_${bioPick}_${LANG}.png`;
  return true;
}
function engineCards(M) {
  const E = M.engines || []; if (!E.length) return '';
  const card = e => `<a href="${e.url}" target="_blank" style="flex:1;min-width:130px;text-align:center;background:#fff;border-radius:6px;padding:8px;text-decoration:none;color:#111"><img loading="lazy" src="${e.logo}" style="height:28px;max-width:130px;object-fit:contain"><div style="font-size:12px"><b>${e.name}</b> ${e.version}</div><div style="font-size:11px;color:#555">${e.role}</div></a>`;
  return `<h3>${X('Reference engines', 'Motores de referência')}</h3><div style="display:flex;gap:8px;flex-wrap:wrap">${E.map(card).join('')}</div><div class="small mut" style="margin-top:4px">${X('Logos belong to their projects and only credit the software used.', 'Os logos pertencem aos respectivos projetos e apenas creditam os programas usados.')}</div>`;
}
// wind CFD: how it was calculated and how far it can be trusted (setup table, numerical verification, figures)
function cfdDetails() {
  const C = stat.cfd; if (!C) return '';
  const th = (...c) => '<tr>' + c.map(x => `<th>${x}</th>`).join('') + '</tr>';
  const S = C.setup, V = C.study, P = C.spread, vb = V.validation_box || {}, mh = V.mesh, u = V.uncertainty_cp, nfd = (v, d = 2) => nf(v, d);
  const row = (a, b) => `<tr><td>${a}</td><td style="text-align:left">${b}</td></tr>`;
  // surroundings: project.json notes.cfd_surroundings {en, pt} if written, else the site objects the export found in the model (none = isolated house)
  const SN = PROJ.notes?.cfd_surroundings, SL = PROJ.surroundings, coarse = X('meshed more coarsely (0.6 m) than the house', 'malhados de forma mais grossa (0,6 m) que a casa');
  const isolated = !SN && Array.isArray(SL) && !SL.length;
  const surrText = SN ? X(SN.en, SN.pt ?? SN.en)
    : SL?.length ? X(`site objects of the model as closed boxes with the heights drawn in it (${esc(SL.join(', '))}); ${coarse}`, `objetos do terreno no modelo como caixas fechadas, com as alturas nele desenhadas (${esc(SL.join(', '))}); ${coarse}`)
    : isolated ? X('none: the model has no lot walls or neighbouring buildings, so the house stands alone on flat ground', 'nenhum: o modelo não tem muros nem edificações vizinhas, então a casa fica sozinha em terreno plano')
    : X(`the site objects of the model (lot walls, neighbouring buildings), if any, as closed boxes; ${coarse}`, `os objetos do terreno no modelo (muros, edificações vizinhas), se houver, como caixas fechadas; ${coarse}`);
  const img = n => `<img loading="lazy" src="assets/cfd/${n}_${LANG}.png" style="width:100%;border-radius:6px;background:#fff;margin:6px 0">`;
  let h = `<h3>${X('Wind CFD (OpenFOAM): how it was calculated', 'CFD do vento (OpenFOAM): como foi calculado')}</h3>${etag('openfoam')}<div class="small">${X(
    'The wind pressure on every window, door and eave opening comes from a steady RANS simulation of the house in a wind-engineering domain, repeated for each wind direction. The pressure coefficients feed the EnergyPlus airflow network (cross ventilation, NBR 15575 PHFT).',
    'A pressão do vento em cada janela, porta e abertura de beiral vem de uma simulação RANS permanente da casa num domínio de engenharia de vento, repetida para cada direção. Os coeficientes de pressão alimentam a rede de fluxo de ar do EnergyPlus (ventilação cruzada, PHFT da NBR 15575).')}</div>`;
  h += `<table>${row(X('Wind directions', 'Direções do vento'), `${S.directions} (${X('every', 'a cada')} ${nfd(S.step_deg, 0)}°)`)}`
    + row(X('House geometry', 'Geometria da casa'), X('closed envelope rebuilt from the IFC: roofs as modelled (height ' + nfd(S.domain.H_m, 1) + ' m), eaves and open-sided roofs (carports, porches) as thin plates; windows and doors closed', 'invólucro fechado reconstruído do IFC: coberturas como modeladas (altura de ' + nfd(S.domain.H_m, 1) + ' m), beirais e coberturas abertas (garagens, varandas) como placas finas; janelas e portas fechadas'))
    + row(X('Domain', 'Domínio'), `${S.domain.upstream_H}H ${X('upstream', 'a montante')}, ${S.domain.downstream_H}H ${X('downstream', 'a jusante')}, ${S.domain.sides_H}H ${X('sideways', 'nas laterais')}, ${S.domain.top_H}H ${X('above', 'acima')} (H = ${nfd(S.domain.H_m, 1)} m)`)
    + row(X('Mesh', 'Malha'), `${S.mesh.mesher}; ${X('background cell', 'célula de fundo')} ${S.mesh.background_cell_m} m, ${S.mesh.surface_refinement_levels}; ${nf(S.mesh.cells_min / 1000)}–${nf(S.mesh.cells_max / 1000)} ${X('thousand cells per direction', 'mil células por direção')}`)
    + row(X('Surroundings', 'Entorno'), surrText)
    + row(X('Approach wind', 'Vento de aproximação'), `${X('log-law atmospheric boundary layer', 'camada limite atmosférica logarítmica')}, ${S.inlet.Uref_m_s} m/s ${X('at', 'a')} ${S.inlet.Zref_m} m, z0 = ${S.inlet.z0_m} m (${X('suburban', 'suburbano')})`)
    + row(X('Turbulence model', 'Modelo de turbulência'), `${S.turbulence} (${X('standard k-epsilon', 'k-épsilon padrão')})`)
    + row(X('Solver', 'Solucionador'), `${S.solver}; ${S.schemes}`)
    + row(X('Walls', 'Paredes'), S.walls)
    + row(X('Convergence', 'Convergência'), `${S.convergence.residuals}; ${X('median', 'mediana')} ${S.convergence.iterations_median} ${X('iterations', 'iterações')}`)
    + row('y+', `${X('mean about', 'média cerca de')} ${nf(S.yplus_mean_median, 0)} (${X('wall functions, usual for full-scale buildings', 'funções de parede, usual em edificações em escala real')})`)
    + row(X('Probes', 'Pontos de leitura'), `${S.probe_sites} ${X('openings:', 'aberturas:')} ${S.probes}`)
    + row('Cp', `${S.cp_definition}. ${X('Factor at 0.75 / 1.05 / 1.6 / 3.05 m', 'Fator a 0,75 / 1,05 / 1,6 / 3,05 m')}: ${Object.values(S.profile_factor_examples).join(' / ')}`) + `</table>`;
  h += `<h3>${X('How far it can be trusted', 'Quanto confiar')}</h3><table>${th(X('Check', 'Verificação'), X('Result', 'Resultado'))}`
    + row(X('Plain box vs Eurocode (EN 1991-1-4)', 'Caixa simples x Eurocódigo (EN 1991-1-4)'), `${X('windward', 'barlavento')} ${nfd(vb.windward_cfd)} ${X('vs', 'contra')} ${nfd(vb.windward_EN1991)}; ${X('leeward', 'sotavento')} ${nfd(vb.leeward_cfd)} ${X('vs', 'contra')} ${nfd(vb.leeward_EN1991)}`)
    + row(X('Mesh (2.0 / 1.2 / 0.8 m)', 'Malha (2,0 / 1,2 / 0,8 m)'), `rms ${nfd(mh.coarse_vs_medium.rms)} / ${nfd(mh.medium_vs_fine.rms)}: ${X('does not shrink with refinement, error about ±0.1', 'não diminui com o refino, erro de cerca de ±0,1')}`)
    + row(X('Roughness 0.1 / 1.0 m', 'Rugosidade 0,1 / 1,0 m'), `rms ${nfd(V.roughness['z0_0.1_vs_0.3'].rms)} / ${nfd(V.roughness['z0_1.0_vs_0.3'].rms)}`)
    + row(X('Domain 1.5x larger', 'Domínio 1,5x maior'), `rms ${nfd(V.domain['1.5x_vs_1x'].rms)}`)
    + row(X('Turbulence models', 'Modelos de turbulência'), `realizable k-ε ${nfd(V.turbulence.realizableKE_vs_kEpsilon.rms)}, k-ω SST ${nfd(V.turbulence.kOmegaSST_vs_kEpsilon.rms)}; ${X('box error', 'erro na caixa')}: k-ε ${nfd(vb.models?.kEpsilon?.error)}, rke ${nfd(vb.models?.realizableKE?.error)}, SST ${nfd(vb.models?.kOmegaSST?.error)}`)
    + row(X('Cp uncertainty per opening', 'Incerteza do Cp por abertura'), `${X('median', 'mediana')} ±${nfd(u.median)}, 95% ±${nfd(u.p95)}`)
    + (P ? row(X('Effect on PHFT of moving all Cp by the uncertainty', 'Efeito no PHFT de mover todos os Cp pela incerteza'), `${X('dwelling', 'moradia')} ${nf(P.minus.PHFT_real, 1)}% … ${nf(P.plus.PHFT_real, 1)}%, ${X('reference', 'referência')} ${nf(P.minus.PHFT_ref, 1)}% … ${nf(P.plus.PHFT_ref, 1)}%`) : '')
    + (C.check ? row(X('Difference to the generic Cp / to the first (flat-roof) version', 'Diferença para o Cp genérico / para a primeira versão (telhado plano)'), `rms ${nfd(C.check.vs_generic_rmse)} / ${nfd(C.check.vs_simple_rmse)}`) : '') + `</table>`;
  h += `<div class="small mut" style="margin-top:6px">${isolated ? X('Limits: no lot walls, neighbours or trees, so their shelter is not counted (the pressures of an isolated house)', 'Limites: sem muros, vizinhos nem árvores, então o abrigo que dariam não é contado (pressões de uma casa isolada)')
    : X('Limits: the surroundings are only as accurate as the model (their heights may be estimates), no trees', 'Limites: o entorno é tão preciso quanto o modelo (as alturas podem ser estimativas), sem árvores')}${X('; steady RANS gives mean pressures only (no gusts); the mesh error is not shown to shrink, so ±0.1 in Cp is the honest resolution.', '; o RANS permanente dá só pressões médias (sem rajadas); não se viu o erro de malha diminuir, então ±0,1 no Cp é a resolução honesta.')}</div>`;
  h += img('cfd_geometry') + img('cfd_verification') + img('cfd_cp_compare');
  return h;
}
function engineDetails(M) {
  const D = M.engine_details; if (!D) return '';
  let h = `<h3>${X('The engines in detail: parameters, formulas and references', 'Os motores em detalhe: parâmetros, fórmulas e referências')}</h3>`;
  for (const d of Object.values(D))
    h += `<div class="scale"><div class="stitle">${d.name}</div><div class="small"><b>${X('Used for', 'Usado para')}:</b> ${d.uses}</div>`
      + `<div class="small"><b>${X('Parameters', 'Parâmetros')}:</b><br>${d.params.map(x => '• ' + x).join('<br>')}</div>`
      + `<div class="small"><b>${X('Formulas', 'Fórmulas')}:</b><br>${d.formulas.map(x => '• ' + x).join('<br>')}</div>`
      + `<div class="small mut"><b>${X('References', 'Referências')}:</b><br>${d.refs.map(([a, u]) => `• ${a} — <a href="${u}" target="_blank" style="color:var(--acc)">${u.replace(/^https?:\/\//, '').slice(0, 48)}</a>`).join('<br>')}</div></div>`;
  return h;
}
function engineModelsMethHtml() {
  if (!engineModels) return '';
  const ep = engineModels.ep?.stats, rad = engineModels.rad?.stats, cfd = engineModels.cfd?.stats;
  const btn = (id, lab) => `<button type="button" data-set-model="${id}" class="${S.model === id ? 'on' : ''}">${lab}</button>`;
  let h = `<h3>${X('Models sent to the simulation engines', 'Modelos enviados aos motores de simulação')}</h3>`;
  h += `<div class="small">${X('Switch the 3D scene to inspect the exact geometry sent to each engine:', 'Alterne a cena 3D para inspecionar a geometria exata enviada a cada motor:')}</div>`;
  h += `<div class="row small" style="margin:6px 0">${btn('ifc', X('Architectural (IFC)', 'Arquitetônico (IFC)'))}${ep ? btn('ep', 'EnergyPlus') : ''}${rad ? btn('rad', 'Radiance') : ''}${cfd ? btn('cfd', 'OpenFOAM CFD') : ''}</div>`;
  h += `<table><tr><th>${X('Engine', 'Motor')}</th><th>${X('Geometry', 'Geometria')}</th><th>${X('Elements', 'Elementos')}</th></tr>`;
  if (ep) h += `<tr><td><b>EnergyPlus</b></td><td style="text-align:left">${X(`2.5D room prisms + flat ${nf(ep.attic_height_m, 1)} m attic zones, shared/air walls, projected openings, eave shading triangles`, `Prismas 2,5D por ambiente + áticos planos de ${nf(ep.attic_height_m, 1)} m, paredes internas/fronteiras de ar, aberturas projetadas, triângulos de beiral`)}</td><td style="text-align:left">${X(`${ep.zones} room + ${ep.attic_zones} attic zones · ${ep.windows} windows · ${ep.doors} doors · ${ep.eave_tris} eave tris`, `${ep.zones} zonas + ${ep.attic_zones} áticos · ${ep.windows} janelas · ${ep.doors} portas · ${ep.eave_tris} beirais`)}</td></tr>`;
  if (rad) h += `<tr><td><b>Radiance</b></td><td style="text-align:left">${X('Opaque mesh with 3 diffuse grey reflectances (0.20 / 0.50 / 0.70), glass quads, workplane sensors', 'Malha opaca com 3 refletâncias cinza difusas (0,20 / 0,50 / 0,70), planos de vidro, sensores no plano de trabalho')}</td><td style="text-align:left">${X(`${nf(rad.opaque_tris)} opaque tris · ${rad.windows} glass quads · ${nf(rad.sensors)} sensors (z=${nf(rad.sensor_z_m, 2)} m)`, `${nf(rad.opaque_tris)} triângulos opacos · ${rad.windows} vidros · ${nf(rad.sensors)} sensores (z=${nf(rad.sensor_z_m, 2)} m)`)}</td></tr>`;
  if (cfd) h += `<tr><td><b>OpenFOAM CFD</b></td><td style="text-align:left">${X('Closed watertight envelope + site surroundings', 'Invólucro estanque fechado + entorno do terreno')}</td><td style="text-align:left">${X(`${nf(cfd.envelope_tris)} tris`, `${nf(cfd.envelope_tris)} triângulos`)}</td></tr>`;
  h += '</table>';
  if (ep && ep.dropped_windows > 0) {
    const rms = [...new Set((ep.dropped_window_rooms || []).map(rn))].join(', ');
    h += `<div class="warn" style="margin-top:4px">${X(`${ep.dropped_windows} IFC window(s) (${rms}) did not land on an exterior zone edge and were omitted in EnergyPlus (kept in Radiance).`, `${ep.dropped_windows} janela(s) do IFC (${rms}) não caíram em aresta externa e ficaram fora do EnergyPlus (mantidas no Radiance).`)}</div>`;
  }
  return h;
}
function buildMeth() {
  const M = (stat.methods || {})[LANG]; if (!M) { $('tab-meth').innerHTML = ''; return; }
  const L = M.labels;
  let h = `<div class="small">${M.intro}</div><div class="warn">${M.validation}</div>${engineCards(M)}${engineModelsMethHtml()}${engineDetails(M)}${cfdDetails()}<h3>${L.software}</h3><div class="small mut">${Object.entries(M.software).map(([k, v]) => `${k} ${v}`).join(' · ')}</div>`;
  h += `<h3>${L.modules}</h3>`;
  for (const m of M.modules)
    h += `<div class="scale"><div class="stitle">${m.title} <span class="badge" style="background:${m.conf_color};color:#111">${L.conf}: ${m.conf_label}</span></div><div class="small">${m.text}</div><div class="small mut">${L.why}: ${m.why}</div></div>`;
  h += `<h3>${L.refs}</h3><div class="small">` + M.references.map(([a, u]) => `• ${a} — <a href="${u}" target="_blank" style="color:var(--acc)">${u.replace(/^https?:\/\//, '').slice(0, 48)}</a>`).join('<br>') + '</div>';
  $('tab-meth').innerHTML = h;
  $('tab-meth').querySelectorAll('[data-set-model]').forEach(b => b.onclick = () => {
    setModel(b.dataset.setModel);
    if (phone()) closeAll();
  });
}
function renderModelNotes() {
  const el = $('modelNotes'); if (!el) return;
  const note = (PROJ.version_note || '').trim();
  if (!note) { el.classList.add('hide'); return; }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const title = PROJ.version ? (PROJ.version_label && PROJ.version_label !== PROJ.version ? `${PROJ.version} · ${PROJ.version_label}` : PROJ.version) : X('Model notes', 'Notas do modelo');
  let body = '', last = 0;
  for (const m of note.matchAll(/https?:\/\/[^\s)"'<>]+/g)) {
    body += esc(note.slice(last, m.index));
    const u = esc(m[0]);
    body += `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`;
    last = m.index + m[0].length;
  }
  body += esc(note.slice(last));
  el.innerHTML = `<summary><span>${esc(title)}</span><span class="mut small" style="margin-left:auto">${X('Model notes', 'Notas do modelo')}</span></summary><div class="mbody">${body}</div>`;
  el.classList.remove('hide');
}
renderModelNotes(); buildYear(); buildGood(); buildMat(); buildUp(); buildBio(); buildMeth();
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
  for (const t of ['cmp', 'live', 'now', 'year', 'good', 'mat', 'up', 'bio', 'meth']) $('tab-' + t).classList.toggle('hide', t !== b.dataset.tab);
});

// ---------------------------------------------------------------- controls ---------------------------------------
$('doy').oninput = e => { S.doy = +e.target.value; refresh(); };
$('hour').oninput = e => { S.hour = +e.target.value; refresh(); };
document.querySelectorAll('[data-p]').forEach(b => b.onclick = () => { const [d, h] = b.dataset.p.split(',').map(Number); S.doy = d; S.hour = h; refresh(); });
document.querySelectorAll('input[name=ov]').forEach(r => r.onchange = () => { liveMode(false); r.checked = true; S.overlay = r.value; $('seasonRow').classList.toggle('hide', r.value !== 'wall'); cmp?.relabel(); refresh(); });
if (engineModels && Object.keys(engineGroups).length) {
  $('modelSection')?.classList.remove('hide');
  if (engineGroups.cfd) $('mdlCfdRow')?.classList.remove('hide');
}
document.querySelectorAll('input[name=mdl]').forEach(r => r.onchange = () => setModel(r.value));
document.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { S.season = b.dataset.s; document.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x === b)); refresh(); });
$('shadows').onchange = refresh; $('labels').onchange = refresh; $('ghost').onchange = refresh;
$('sunpath').onchange = () => { pathGroup.visible = $('sunpath').checked; };
const speed = () => +$('speed').value;
function stopPlay() { if (S.playing) { cancelAnimationFrame(S.playing.id); S.playing = null; } $('playDay').classList.remove('on'); $('playYear').classList.remove('on'); }
function play(kind) {
  const wasThis = S.playing && S.playing.kind === kind; stopPlay(); if (wasThis) return;
  $(kind === 'day' ? 'playDay' : 'playYear').classList.add('on');
  let last = performance.now(); S.playing = { kind, id: 0 };
  const tick = now => {
    const dt = (now - last) / 1000; last = now;
    if (kind === 'day') { S.hour += dt * speed() * 0.6; if (S.hour >= 23.75) S.hour = 0; }
    else { S.doy += dt * speed() * 12; if (S.doy >= 365) S.doy = 1; S.doy = Math.max(1, S.doy); }
    S.doy = Math.round(S.doy * 100) / 100; refresh();
    S.playing.id = requestAnimationFrame(tick);
  };
  S.playing.id = requestAnimationFrame(tick);
}
$('playDay').onclick = () => { liveMode(false); play('day'); }; $('playYear').onclick = () => { liveMode(false); play('year'); };

// ---- live air: open and close things in the 3D view (data/live.json written by tools/live_house.py)
let liveLoading = null;
async function liveMode(want) {
  if (!want && !live?.on) return; if (want && live?.on) return;
  if (want && !live) {
    toast(X('Preparing the house (up to half a minute the first time) ...', 'Preparando a casa (até meio minuto na primeira vez) ...'), 60000);
    try {
      live = await (liveLoading ??= Promise.all([import('./live.js?v=4'), fetch('data/live.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(async H => { if (H.wind) H.windField = await fetch('data/wind.json').then(r => r.ok ? r.json() : null).catch(() => null); return H; })]).then(([m, H]) => m.createLive({
        scene, camera, renderer, meshes, around: AROUND, zoneMeshes, zoneNames, roomOf, S, hemi, $, m2t, srgb, ramp, textSprite, setSprite, X, nf, rn, dateOf, fmtHour, compassOf, refresh, lang: () => LANG, country: stat.project.country, legend: setLegend, leave: () => liveMode(false), openLive: () => { $('liveTab').click(); if (phone()) closeAll(); setPanel('tgRight', 'right', false); $('right').scrollTop = 0; }, sheetOpen, changed: () => cmp?.liveChanged(), embed: EMBED,
        comfort: () => { const h = clamp((Math.floor(S.doy) - 1) * 24 + Math.floor(S.hour), 0, 8759); return [hourly.lo80[h], hourly.hi80[h]]; } }, H)));
    } catch (e) {
      liveLoading = null; console.warn('live mode', e);
      toast(X('This analysis has no data for the live mode. Open it in the House3D app, or run it again.', 'Esta análise não tem os dados do modo ao vivo. Abra pelo aplicativo House3D ou rode de novo.'), 9000); return;
    }
    toast('');
  }
  if (want) {
    beforeLive = { overlay: S.overlay === 'none' || S.overlay === 'fig' ? 'temp' : S.overlay, doy: S.doy, hour: S.hour };
    stopPlay(); welcome(false); if (S.model !== 'ifc') setModel('ifc'); S.overlay = 'none'; document.querySelectorAll('input[name=ov]').forEach(r => { r.checked = false; }); $('seasonRow').classList.add('hide');
    if (phone()) { closeAll(); layout(); fly(...viewAt('aerial', (innerWidth > innerHeight ? 1 : 0.82) * (cmp?.far || 1))); }
  } else {                                                 // back to what was on the screen before
    Object.assign(S, beforeLive); const r = document.querySelector(`input[name=ov][value=${S.overlay}]`); if (r) r.checked = true; $('seasonRow').classList.toggle('hide', S.overlay !== 'wall');
  }
  live.enable(want); layout(); $('liveTab').classList.toggle('hide', !want);
  for (const id of ['liveBtn', 'tgLive']) { $(id).classList.toggle('on', want); $(id).setAttribute('aria-pressed', want); }
  if (want) $('liveTab').click(); else if ($('liveTab').classList.contains('on')) document.querySelector('[data-tab=now]').click();
  refresh(); await cmp?.liveChanged(true); layout();
}
let beforeLive = null, toastTimer = 0;
function toast(text, ms = 6000) { clearTimeout(toastTimer); $('toast').textContent = text; $('toast').classList.toggle('hide', !text); if (text) toastTimer = setTimeout(() => $('toast').classList.add('hide'), ms); }
function welcome(show) { $('welcome').classList.toggle('hide', !show); if (!show) localStorage.setItem('seenWelcome', '1'); }
$('welcomeX').onclick = () => welcome(false);
$('liveBtn').onclick = $('tgLive').onclick = () => liveMode(!live?.on);

// camera positions are relative to the centre of the building (offset x, y(up), z(north)) and scale with its size
const VIEWS = { front: [[0, 4, 34.5], [0, 0.5, 4.5]], aerial: [[9, 37, 13], [0, 0, 0]], top: [[0, 46, 0.3], [0, -1, 0]],
                east: [[-38.5, 9, 0], [0, 0.5, 0]], west: [[37.5, 9, 0], [0, 0.5, 0]], back: [[0, 12, -35.5], [0, 0, 0]] };
// with a front (FRONT_AZ) the views turn with it: "Street" looks at the front, "Left side" / "Right side" / "Back" as seen from the street
const yaw = -(FRONT_AZ ?? 0) * Math.PI / 180, turn = ([x, y, z]) => [x * Math.cos(yaw) + z * Math.sin(yaw), y, -x * Math.sin(yaw) + z * Math.cos(yaw)];
function viewAt(name, near = 1) {                           // [camera, target] of a view; near < 1 = closer
  const asp = innerWidth / innerHeight, [o, tg] = (asp < 0.8 && name === 'aerial' ? [[4, 37, 12], [0, 0, 0]] : VIEWS[name]).map(turn), k = SK, f = near * (asp >= 1 ? 1 : Math.min(1.9, 0.62 / asp + 0.25));      // portrait screens: stand farther back so the whole house fits the width
  return [new THREE.Vector3(CENTER.x + o[0] * k * f, Math.max(o[1] * k * f, 3), CENTER.z + o[2] * k * f), new THREE.Vector3(CENTER.x + tg[0] * k, CENTER.y + tg[1] * k, CENTER.z + tg[2] * k)];
}
controls.minDistance = Math.min(5, 5 * SK); controls.maxDistance = 140 * SK; controls.maxPolarAngle = 1.5;      // never inside the ground nor lost in the sky
const settle = () => { controls.enableDamping = false; controls.update(); controls.enableDamping = true; };      // drop what is left of the last drag
function goView(name) {
  if (fly.id) { cancelAnimationFrame(fly.id); fly.id = null; }
  controls.maxPolarAngle = 1.5; settle(); const [p, t] = viewAt(name); camera.position.copy(p); controls.target.copy(t); settle(); }
function fly(p1, t1) {      // smooth camera flight (~0.7 s, eased); a new flight replaces the previous one
  if (fly.id) cancelAnimationFrame(fly.id);
  settle(); fly.to = [p1, t1]; const p0 = camera.position.clone(), t0 = controls.target.clone(), t0s = performance.now();
  const step = () => {
    const u = Math.min(1, (performance.now() - t0s) / 700), s = 1 - Math.pow(1 - u, 3);
    camera.position.lerpVectors(p0, p1, s); controls.target.lerpVectors(t0, t1, s); controls.update();
    fly.id = u < 1 ? requestAnimationFrame(step) : null;
  };
  step();
}
const zoomBy = k => { const [p, t] = fly.id ? fly.to : [camera.position, controls.target]; p.sub(t).multiplyScalar(k).add(t); };      // farther or closer; during a flight, where it lands
function goBioView(bv) {    // room view: camera at the eye 1 m behind the window (model metre coords; three = m2t(x, z, -y))
  const e = bv.view.eye, d = bv.view.dir, nl = Math.hypot(d[0], d[1]) || 1, s = 6 / nl;   // look 6 m ahead of the eye
  controls.maxPolarAngle = Math.PI;       // eye level: the target may be higher than the camera
  fly(new THREE.Vector3(e[0], e[2], -e[1]), new THREE.Vector3(e[0] + d[0] * s, e[2], -(e[1] + d[1] * s)));
}
document.querySelectorAll('[data-v]').forEach(b => b.onclick = () => goView(b.dataset.v));
const bioViewControls = $('bioViewControls');
for (const bv of stat.bio_views || []) {
  const button = document.createElement('button');
  button.type = 'button'; button.dataset.bioView = bv.slug; button.textContent = rn(bv.room);
  button.onclick = () => { bioPick = bv.slug; applyBioPick(); goBioView(bv); };
  bioViewControls.append(button);
}
goView('aerial');
$('homeBtn').onclick = () => fly(...((controls.maxPolarAngle = 1.5), viewAt('aerial', (live?.on && phone() && innerWidth < innerHeight ? 0.82 : 1) * (cmp?.far || 1))));
// optional deep link, e.g. index.html#doy=355&hour=15&ov=temp&view=top&ghost=0&labels=0&season=winter_kWh_m2&tab=year
{
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get('doy')) S.doy = +q.get('doy');
  if (q.get('hour')) S.hour = +q.get('hour');
  if (q.get('ov')) { S.overlay = q.get('ov'); const r = document.querySelector(`input[name=ov][value=${S.overlay}]`); if (r) r.checked = true; }
  if (q.get('model')) setModel(q.get('model'));
  if (q.get('season')) { S.season = q.get('season'); document.querySelectorAll('[data-s]').forEach(x => x.classList.toggle('on', x.dataset.s === S.season)); }
  if (q.get('view') && VIEWS[q.get('view')]) goView(q.get('view'));
  if (q.get('bio')) { const bv = (stat.bio_views || []).find(v => v.slug === q.get('bio')); if (bv && bv.view) { bioPick = bv.slug; applyBioPick(); goBioView(bv); } }
  if (q.get('ghost') === '0') $('ghost').checked = false;
  if (q.get('labels') === '0') $('labels').checked = false;
  if (q.get('live')) liveMode(true);
  if (q.get('tab')) document.querySelector(`[data-tab=${q.get('tab')}]`)?.click();
  $('seasonRow').classList.toggle('hide', S.overlay !== 'wall');
}

// show / hide the two side panels; on phones, tablets and low windows they are sheets, one open at a time (same query in index.html)
function phone() { return matchMedia('(max-width: 1000px), (max-height: 500px)').matches; }
const PANELS = [['tgLeft', 'left'], ['tgRight', 'right']], shut = id => $(id).classList.contains('hide');
function sheetOpen() { return phone() && !(shut('left') && shut('right')); }
function mark(btn, panel) { $(btn).textContent = $(btn).textContent.replace(/ ?[▾▸]/, '') + (phone() ? '' : shut(panel) ? ' ▸' : ' ▾'); $(btn).setAttribute('aria-expanded', !shut(panel)); $(btn).classList.toggle('on', phone() && !shut(panel)); }
function setPanel(btn, panel, hide) { $(panel).classList.toggle('hide', hide); mark(btn, panel); if (!hide && phone()) live?.closeCard(); layout(); }
function closeAll() { PANELS.forEach(([bt, p]) => setPanel(bt, p, true)); }
/** The house stays in the middle of the part of the screen that no panel covers; so do the bars. */
function layout() {
  if (EMBED) return;
  const w = innerWidth, h = innerHeight, sheets = phone(), size = id => shut(id) ? { width: 0, height: 0 } : $(id).getBoundingClientRect(); let l = 0, r = 0, b = 0; const both = cmp?.mode === 'split', css = document.documentElement.style;
  css.setProperty('--live', `${sheets && live?.on ? size('liveBar').height + 8 : 0}px`); css.setProperty('--legend', `${!sheets && $('legend').style.display !== 'none' ? $('legend').offsetHeight + 8 : 0}px`);
  if (!sheets) { l = shut('left') ? 0 : size('left').width + 10; r = shut('right') ? 0 : size('right').width + 10; if (w - l - r < 260) l = r = 0; }
  else if (w > h) { r = Math.max(size('left').width, size('right').width); if (!r) l = Math.min(340, w * 0.46); }      // the legend and the live bar are on the left
  else b = Math.max(size('left').height, size('right').height, (live?.on ? size('liveBar').height + 8 : 0) + size('strip').height) - 110;                                // 110: the top bar and the legend
  // two versions at the same time: this one keeps the left (upright phone: upper) half of the free part, the frame with the other one covers the rest
  if (!sheets) b = shut('strip') ? 0 : (size('strip').height + ($('legend').style.display !== 'none' ? $('legend').offsetHeight : 0)) * 0.7; else if (h > w) b += 110 - Math.min(110, $('legend').getBoundingClientRect().bottom);
  const stack = both && h > w && sheets, top = sheets ? $('legend').getBoundingClientRect().bottom + 4 : 60, free = w - l - r, mx = l + free / 2, floor = h - (live?.on ? size('liveBar').height + 8 : 0) - size('strip').height - 8, my = (top + floor) / 2, cx = both && !stack ? l + free / 4 : l + free / 2, cy = stack ? (top + my) / 2 : (h - b) / 2;
  if (both || l || r || b) { camera.aspect = w / h; camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h); } else { camera.clearViewOffset(); camera.aspect = w / h; } camera.updateProjectionMatrix();
  const x0 = both && !stack ? mx : 0, y0 = stack ? my : 0, bx = both && !stack ? l + free * 3 / 4 : cx, by = stack ? (my + floor) / 2 : cy; twin = { w, h, x: w / 2 - bx + x0, y: h / 2 - by + y0, vw: w - x0, vh: h - y0 };
  Object.assign($('twin').style, { left: `${x0}px`, top: `${y0}px`, width: `${w - x0}px`, height: `${h - y0}px`, borderLeftWidth: x0 ? '2px' : 0, borderTopWidth: y0 ? '2px' : 0 });
  $('tagA').style.cssText = stack ? `left:10px;top:${top + 6}px` : `left:${l + free / 4}px;top:${sheets ? 64 : 52}px;transform:translateX(-50%)`; $('tagB').style.cssText = stack ? `left:10px;top:${my + 8}px` : `left:${l + free * 3 / 4}px;top:${sheets ? 64 : 52}px;transform:translateX(-50%)`;
  css.setProperty('--mid', `${(l + w - r) / 2}px`); css.setProperty('--free', `${w - l - r}px`);
}
let twin = null;
function resize() { renderer.setSize(innerWidth, innerHeight); PANELS.forEach(([b, p]) => mark(b, p)); layout(); }
let wasPhone = phone();
addEventListener('resize', () => { if (phone() !== wasPhone) { wasPhone = phone(); PANELS.forEach(([b, p]) => setPanel(b, p, wasPhone)); applyStatic(); } resize(); });
new ResizeObserver(layout).observe($('left')); new ResizeObserver(layout).observe($('right')); new ResizeObserver(layout).observe($('liveBar')); new ResizeObserver(layout).observe($('legend')); new ResizeObserver(layout).observe($('strip'));
for (const [btn, panel] of PANELS) $(btn).onclick = () => {
  const hide = !shut(panel);
  if (phone() && !hide) for (const [b2, p2] of PANELS) if (p2 !== panel) setPanel(b2, p2, true);
  setPanel(btn, panel, hide);
};
document.querySelectorAll('.closeSheet').forEach(b => { b.onclick = closeAll; });
if (phone()) closeAll(); else if (innerWidth < 1200) setPanel('tgRight', 'right', true);
resize(); refresh();
{
  // a short tap on the 3D view (not a drag or a pinch) closes the open sheet
  let down = null;
  renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  renderer.domElement.addEventListener('pointerup', e => {
    if (down && phone() && performance.now() - down.t < 350 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8) closeAll();
    down = null;
  });
  if (matchMedia('(pointer: coarse)').matches) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));          // phones: sharper than 1x but far cheaper than 3x
    renderer.shadowMap.type = THREE.PCFShadowMap;
  }
}
// ---- static text of the page (data-pt holds the Portuguese, the original HTML is the English) and the language buttons
function applyStatic() {
  document.documentElement.lang = LANG === 'pt' ? 'pt-BR' : 'en';
  document.title = X('House - sun, shadows, light, wall energy and comfort through the year', 'Casa - sol, sombras, luz, energia nas paredes e conforto ao longo do ano');
  document.querySelectorAll('[data-pt]').forEach(el => { if (el.dataset.en === undefined) el.dataset.en = el.innerHTML; el.innerHTML = LANG === 'pt' ? el.dataset.pt : el.dataset.en; });
  for (const [btn, panel, en, pt] of [['tgLeft', 'left', 'Controls', 'Controles'], ['tgRight', 'right', 'Results', 'Resultados']])
    { $(btn).textContent = X(en, pt); mark(btn, panel); }
  document.querySelectorAll('.closeSheet').forEach(b => b.setAttribute('aria-label', X('Close', 'Fechar')));
  for (const [id, en, pt] of [['doy', 'Day of the year', 'Dia do ano'], ['hour', 'Time of day', 'Hora do dia'], ['speed', 'Speed', 'Velocidade'], ['homeBtn', 'Back to the first view', 'Voltar à vista inicial'], ['welcomeX', 'Close', 'Fechar'], ['view', '3D view of the house', 'Vista 3D da casa']]) $(id).setAttribute('aria-label', X(en, pt));
  $('homeBtn').title = X('Back to the first view', 'Voltar à vista inicial');
  document.querySelectorAll('[data-pt]').forEach(el => { if (CUR !== 'R$') el.innerHTML = el.innerHTML.replaceAll('R$', CUR); });
  const south = stat.site.south;
  const setB = (sel, en, pt) => { const b = document.querySelector(sel); if (b) b.innerHTML = X(en, pt); };
  setB('[data-p="355,12"]', south ? 'Summer sun<br>21 Dec' : 'Winter sun<br>21 Dec', south ? 'Sol de verão<br>21 dez' : 'Sol de inverno<br>21 dez');
  setB('[data-p="172,12"]', south ? 'Winter sun<br>21 Jun' : 'Summer sun<br>21 Jun', south ? 'Sol de inverno<br>21 jun' : 'Sol de verão<br>21 jun');
  if (!PROJ.has_street) {
    setB('[data-v="front"]', 'North side', 'Lado norte'); setB('[data-v="east"]', 'East side', 'Lado leste');
    setB('[data-v="west"]', 'West side', 'Lado oeste'); setB('[data-v="back"]', 'South side', 'Lado sul');
  }
  const di = Math.round(((FRONT_AZ ?? 0) % 360 + 360) % 360 / 45) % 8;           // the front's nearest of 8 compass directions
  const side = X(['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][di], ['norte', 'nordeste', 'leste', 'sudeste', 'sul', 'sudoeste', 'oeste', 'noroeste'][di]);
  const orient = FRONT_AZ !== null ? X(`The street (front) is on the ${side} side.`, `A rua (frente) fica no lado ${side}.`)
    : X('North is toward the camera in the “North side” view.', 'O norte fica voltado para a câmera na vista “Lado norte”.');
  $('hint').innerHTML = (matchMedia('(pointer: coarse)').matches ? X('One finger rotates, two fingers pinch to zoom and move.', 'Um dedo gira; dois dedos ampliam (pinça) e movem.')
    : X('Drag to rotate, wheel to zoom, right-drag to move.', 'Arraste para girar, role para ampliar, arraste com o botão direito para mover.')) + ' ' + orient;
  $('langPT').classList.toggle('on', LANG === 'pt'); $('langEN').classList.toggle('on', LANG === 'en');
  compassText().forEach(([tx], i) => setSprite(compassSprites[i], tx));
  zoneNames.forEach(zn => setSprite(zoneMeshes[zn].sprite, rn(zn)));
  renderModelNotes(); cmp?.relabel();
  const pdf = $('pdfLink'); pdf.textContent = phone() ? 'PDF' : X('PDF report', 'Relatório em PDF'); pdf.href = LANG === 'pt' ? 'reports/Relatorio_Casa.pdf' : 'reports/House_Report.pdf';
}
function setLang(l) {
  LANG = l; SC = stat.scales[l]; if (!EMBED) localStorage.setItem('lang', l);
  for (const bv of stat.bio_views || []) { const button = bioViewControls.querySelector(`[data-bio-view="${bv.slug}"]`); if (button) button.textContent = rn(bv.room); }
  applyStatic(); buildYear(); buildGood(); buildMat(); buildUp(); buildBio(); buildMeth(); updateModelKey(); live?.relabel(); refresh();
}
$('langPT').onclick = () => setLang('pt'); $('langEN').onclick = () => setLang('en');
fetch('reports/Relatorio_Casa.pdf', { method: 'HEAD' }).then(r => { if (!r.ok) $('pdfLink').style.display = 'none'; }).catch(() => { $('pdfLink').style.display = 'none'; });
applyStatic(); refresh();
if (!EMBED && !localStorage.getItem('seenWelcome') && !/live|cmp=/.test(location.hash)) welcome(true);
window.__viewer = { stat, hourly, mirror, marks: list => { frameMarks?.removeFromParent(); frameMarks = frames(list); scene.add(frameMarks); }, get cmp() { return cmp; }, liveMode, get live() { return live; }, setLang, setModel, refresh, sunLine, CENTER, SK, get LANG() { return LANG; }, get bioPick() { return bioPick; }, S, camera, controls, pathGroup, sun, hideable, zoneMeshes, house, engineGroups };      // handle for tools/test_viewer.py
let lastFrame = performance.now(), frameMarks = null, mirrored = '';
/** In the frame of a comparison: takes the camera, the clock, the language and what to show from the page around it, and draws one frame. */
function mirror(m, dt, now) {
  camera.position.copy(m.camera.position); camera.quaternion.copy(m.camera.quaternion); camera.fov = m.camera.fov; controls.target.copy(m.target);
  const v = m.view; if (v) { camera.aspect = v.w / v.h; camera.setViewOffset(v.w, v.h, v.x, v.y, v.vw, v.vh); } camera.updateProjectionMatrix();
  const L = live?.on, key = JSON.stringify([L ? 0 : [m.doy, m.hour, m.overlay, m.season, m.fig], m.boxes]);
  if (m.lang !== LANG) setLang(m.lang);
  if (key !== mirrored) {
    mirrored = key; for (const [id, on] of m.boxes) $(id).checked = on; pathGroup.visible = $('sunpath').checked;
    if (!L) { figShown = m.fig; S.doy = m.doy; S.hour = m.hour; S.season = m.season; S.overlay = m.overlay === 'fig' ? 'none' : m.overlay; } refresh();
  }
  live?.frame(dt, now); if (m.draw) { layoutLabels(); renderer.render(scene, camera); }
}
if (!EMBED) {
  renderer.setAnimationLoop(now => { const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now; live?.frame(dt, now); if (!fly.id) controls.update(); if (cmp && !cmp.follow(dt, now)) return; layoutLabels(); renderer.render(scene, camera); });
  createCompare({ S, $, stat, hourly, scene, camera, controls, zoneNames, zoneMeshes, roomOf, m2t, setSprite, ramp, toLinear, X, nf, rn, esc, CUR, lang: () => LANG, live: () => live, legend: setLegend, refresh, layout, phone, zoom: zoomBy, toast, twinView: () => twin,
    openTab: t => { $('cmpTab').classList.remove('hide'); document.querySelector(`[data-tab=${t}]`).click(); if (phone()) closeAll(); setPanel('tgRight', 'right', false); $('right').scrollTop = 0; }, started: () => { if (phone()) closeAll(); } }).then(c => {
    cmp = c; if (!c) return; $('cmpTab').classList.toggle('hide', !c.others.length); layout(); refresh();
    const want = new URLSearchParams(location.hash.slice(1)).get('cmp'), v = want && c.others.find(q => q.id === want || q.version === want); if (v) c.start(v.id);      // deep link index.html#cmp=v33
  }).catch(e => console.warn('compare', e));
}
