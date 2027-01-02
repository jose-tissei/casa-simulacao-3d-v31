// Names and numbers over the rooms, and small marks (compass, sun paths, air through an opening): HTML over the 3D view, so that they can be read, focused and touched.
// No two of them touch. A room whose name does not fit keeps its number, or a dot; pointing at it, focusing or touching it says the name.
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const NEAR = [[0, 0], [0, -14], [0, 14], [-18, 0], [18, 0], [-18, -14], [18, -14], [-18, 14], [18, 14], [0, -24], [0, 24], [-30, 0], [30, 0]], FAR = [...NEAR, [-40, 0], [40, 0]];

/** project(vector) -> [x, y] in pixels of the box, or null behind the camera. avoid() -> rectangles of the screen to keep free. onPick(id): a room was chosen. */
export function createTags(box, { project, avoid = () => [], onPick = () => {} }) {
  const layer = document.createElement('div'); layer.className = 'tags'; box.append(layer);
  const rooms = [], marks = []; let hot = null, dirty = true, sig = '';
  const heat = id => { if (hot !== id) { hot = id; dirty = true; } };
  const put = (e, l, t) => { e.style.visibility = 'visible'; e.style.transform = `translate(${Math.round(l)}px,${Math.round(t)}px)`; };
  const size = (z, cls) => z.size[cls] ??= (z.e.className = `tagr ${cls}`, [z.e.offsetWidth, z.e.offsetHeight]);      // measured once per text and shape: reading sizes on every frame is slow

  /** key: the higher, the later its name gives way. */
  function room(id, at, key) {
    const e = document.createElement('button'); e.type = 'button'; e.className = 'tagr'; e.dataset.zone = id; layer.append(e);
    const z = { id, e, at, key, size: {}, html: '', name: '', text: '', word: '' }; rooms.push(z); rooms.sort((a, b) => b.key - a.key);
    e.addEventListener('click', () => onPick(id)); e.addEventListener('pointerenter', q => q.pointerType === 'mouse' && heat(id)); e.addEventListener('pointerleave', () => heat(null)); e.addEventListener('focus', () => e.matches(':focus-visible') && heat(id)); e.addEventListener('blur', () => heat(null));
    return z;
  }
  function write(z, name, text = '', word = '') {
    Object.assign(z, { name, text, word }); const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'), html = `<b>${esc(name)}</b>${text ? `<span>${esc(text)}${word ? ` <em>${esc(word)}</em>` : ''}</span>` : ''}`;
    if (z.html !== html) { z.e.innerHTML = z.html = html; z.e.title = `${name}${text ? `: ${text} ${word}` : ''}`.trim(); z.e.setAttribute('aria-label', z.e.title); z.size = {}; dirty = true; }
  }
  /** first: placed before the names of the rooms. */
  function mark(text, at, cls = '', first = false) {
    const e = document.createElement('span'); e.className = `tagm ${cls}`; layer.append(e);
    const m = { e, at, cls, first, visible: true, size: null, text: null, set(t) { if (m.text !== t) { e.textContent = m.text = t; m.size = null; dirty = true; } } }; m.set(text); marks.push(m); return m;
  }

  /** One try: a room left without any sign goes into dots, and the next try gives it its dot before the others get their names. */
  function lay(st, dots, used0) {
    const W = box.clientWidth, H = box.clientHeight, F = { l: 6, r: W - 6, t: 6, b: H - 6 }, used = [...used0], out = [];
    const at = (w, h, c, off, force) => { for (const [dx, dy] of off) {
      let l = c[0] + dx - w / 2, t = c[1] + dy - h / 2; if (force) { l = clamp(l, F.l, Math.max(F.l, F.r - w)); t = clamp(t, F.t, Math.max(F.t, F.b - h)); }
      if (!force && (l < F.l || t < F.t || l + w > F.r || t + h > F.b || used.some(u => l < u[2] + 4 && l + w + 4 > u[0] && t < u[3] + 4 && t + h + 4 > u[1]))) continue;
      used.push([l, t, l + w, t + h]); return [l, t]; } return null; };
    const marked = list => { for (const m of list) { const c = m.visible && project(m.at); let p = null; if (c) { m.size ??= [m.e.offsetWidth, m.e.offsetHeight]; p = at(...m.size, c, [[0, 0]]); } out.push([m.e, null, p]); } };
    marked(marks.filter(m => m.first));
    const rank = z => z.id === hot ? 3 : z.id === st.selected ? 2 : dots.has(z.id) ? 1 : 0;
    for (const z of [...rooms].sort((a, b) => rank(b) - rank(a) || b.key - a.key)) {
      const c = st.names && project(z.at); if (!c || c[0] < F.l || c[0] > F.r || c[1] < F.t || c[1] > F.b) { out.push([z.e, '', null]); z.last = null; continue; }
      if (z.id === hot) { const [w, h] = size(z, ''); out.push([z.e, 'hot', at(w, h, z.last || c, [[0, 0]], true)]); continue; }
      let p = null, cls = ''; for (const k of dots.has(z.id) ? ['dot'] : z.text ? ['', 'mini', 'dot'] : ['', 'dot']) { const [w, h] = size(z, k); p = at(w, h, c, k ? FAR : NEAR); cls = k; if (p) { z.last = [p[0] + w / 2, p[1] + h / 2]; break; } }
      if (!p) dots.add(z.id); out.push([z.e, cls, p]);
    }
    marked(marks.filter(m => !m.first)); return out;
  }
  /** Called on every frame; does nothing while the camera, the texts and the choice are the same. st: {camera, names, selected}. */
  function frame(st) {
    const M = st.camera, s = `${box.clientWidth},${box.clientHeight},${st.names},${st.selected},${marks.map(m => +m.visible).join('')},${[...M.matrixWorldInverse.elements, ...M.projectionMatrix.elements].map(v => v.toFixed(4)).join()}`;
    if (s === sig && !dirty) return; sig = s; dirty = false;
    const o = box.getBoundingClientRect(), used = avoid().map(r => [r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top]), dots = new Set(); let out;
    for (let i = 0; i < 5; i++) { const n = dots.size; out = lay(st, dots, used); if (dots.size === n) break; }
    for (const [e, cls, p] of out) { if (cls !== null) e.className = `tagr ${cls}`; if (p) put(e, ...p); else e.style.visibility = 'hidden'; }
    for (const z of rooms) z.e.setAttribute('aria-pressed', z.id === st.selected);
  }
  return { room, write, mark, frame, heat, rooms, marks, touch() { dirty = true; } };
}
