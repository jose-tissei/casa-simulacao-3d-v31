// The main figures of the house under the 3D view, and another version of the house beside this one: switch between the two, see the difference room by room, or
// both at the same time (features/viewer-compare).
// The other version is this same page in a frame (index.html?embed=1) that follows the camera, the date and the openings of this one. What to compare with, and
// the warnings, come from data/versions.json and data/compare-<id>.json (webapp/api, or tools/publish_viewer.py for the public page).
import * as THREE from 'three';
import { cv, ic, mix } from './page.js';
import { coldHours } from './engine.js';

// ------------------------------------------------------------ the main figures: few, in the words of who lives in the house
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
/** engines: in order of preference, both versions must have it. of: how the bedrooms make one figure ('house': the figure of the whole house instead). */
export const FIGURES = [
  { id: 'hot', metric: 'too_hot_hours', engines: ['energyplus', 'fast'], of: mean, better: 'lower', d: 0, unit: ' h', en: ['Too hot', 'hours a year above the comfort band, average of the bedrooms'], pt: ['Quente demais', 'horas por ano acima da faixa de conforto, média dos quartos'] },
  { id: 'peak', metric: 'max_T', engines: ['energyplus', 'fast'], of: a => a.length ? Math.max(...a) : null, better: 'lower', d: 1, unit: ' °C', en: ['Hottest moment', 'highest temperature of the year in the bedrooms'], pt: ['Pico de calor', 'temperatura mais alta do ano nos quartos'] },
  { id: 'cold', metric: 'too_cold_hours', engines: ['energyplus', 'fast'], own: true, of: mean, better: 'lower', d: 0, unit: ' h', en: ['Too cold', 'hours a year below the comfort band, average of the bedrooms'], pt: ['Frio demais', 'horas por ano abaixo da faixa de conforto, média dos quartos'] },
  { id: 'air', metric: 'vent_ach_hot', engines: ['ventilation'], of: mean, better: 'higher', d: 1, unit: [' times/h', ' vezes/h'], en: ['Fresh air', 'times per hour the air of the bedrooms is renewed in the hot hours, windows open'], pt: ['Ar novo', 'vezes por hora que o ar dos quartos se renova nas horas quentes, com as janelas abertas'] },
  { id: 'light', metric: 'sDA300_pct', engines: ['radiance'], of: 'house', better: 'higher', d: 0, unit: ' %', en: ['Daylight, with blinds', 'share of the floor with enough daylight at least half of the time (sDA300)'], pt: ['Luz natural, com persiana', 'parte do piso com luz natural suficiente em pelo menos metade do tempo (sDA300)'] },
  { id: 'cost', metric: 'cooling_kWh_year', engines: ['energyplus', 'fast'], of: 'house', better: 'lower', d: 0, unit: 'money', en: ['Air conditioning', 'electricity bill of the air conditioners in a year'], pt: ['Ar-condicionado', 'conta de luz do ar-condicionado em um ano'] },
];
const NOISE = { hot: 3, peak: 0.15, cold: 3, air: 0.1, light: 0.5, cost: 10 };      // a smaller difference is shown as "same" (as is one under the noise the analysis itself states)
const has = (m, engine, metric) => [m.house || [], ...Object.values(m.rooms || {})].some(l => l.some(q => q.engine === engine && q.id === metric && q.value !== null));

/** Figures of one version. m: metrics.json; page: {cold: {engine: {room: hours}} (the analysis keeps them only there), beds: [names], tariff}; engineOf(figure): the engine to read. -> {hot: {value, rooms: {name: v}, noise}, ...} */
export function figuresOf(m, page, engineOf = f => f.engines.find(e => f.own ? page.cold?.[e] : has(m, e, f.metric))) {
  const out = {};
  for (const f of FIGURES) {
    const e = engineOf(f); if (!e) continue; const rooms = {}; let noise = 0;
    if (f.own) Object.assign(rooms, page.cold?.[e]);
    else for (const [room, list] of Object.entries(m.rooms || {})) { const x = list.find(q => q.engine === e && q.id === f.metric); if (x && x.value !== null) { rooms[room] = x.value; noise = Math.max(noise, x.noise_rel || 0); } }
    const house = !f.own ? (m.house || []).find(q => q.engine === e && q.id === f.metric) : null, k = f.unit === 'money' ? page.tariff || 1 : 1;
    const beds = (page.beds || []).filter(r => rooms[r] !== undefined).map(r => rooms[r]), value = f.of === 'house' ? house?.value ?? null : beds.length ? f.of(beds) : house?.value ?? null;
    if (value === null) continue;
    out[f.id] = { value: value * k, rooms: Object.fromEntries(Object.entries(rooms).map(([r, v]) => [r, v * k])), noise: Math.max(noise, house?.noise_rel || 0), engine: e };
  }
  return out;
}
/** The engine both versions have, so that a difference is never one of method. Another source of wind pressures leaves the fresh air out. */
export const commonEngine = (a, b, pa = {}, pb = {}) => f => a.wind_cp && b.wind_cp && a.wind_cp !== b.wind_cp && f.engines[0] === 'ventilation' ? undefined : f.engines.find(e => f.own ? pa.cold?.[e] && pb.cold?.[e] : has(a, e, f.metric) && has(b, e, f.metric));
/** 'same' | 'better' | 'worse' of b against a. */
export function verdictOf(id, a, b, noise = 0) {
  const f = FIGURES.find(q => q.id === id), d = b - a;
  return Math.abs(d) <= Math.max(NOISE[id], noise * Math.max(Math.abs(a), Math.abs(b))) ? 'same' : (d < 0) === (f.better === 'lower') ? 'better' : 'worse';
}

/** What is different in the windows and doors of two versions (their live.json): [{kind: 'added'|'removed'|'changed', what, a, b, parts}]. The same place in the house = the same opening. */
export function openingChanges(A, B) {
  const pick = H => H.openings.filter(o => o.kind === 'window' || o.kind === 'door'), left = pick(B), out = [], size = o => [o.w, o.z[1] - o.z[0]];
  for (const a of pick(A)) {
    const near = left.filter(b => b.kind === a.kind).map(b => ({ b, d: Math.hypot(b.c[0] - a.c[0], b.c[1] - a.c[1]) + Math.abs(b.z[0] - a.z[0]) * 0.1 })).sort((x, y) => x.d - y.d)[0];
    if (!near || near.d > 0.6) { out.push({ kind: 'removed', what: a.kind, a, parts: [] }); continue; }
    const b = near.b, parts = []; left.splice(left.indexOf(b), 1);
    if (size(a).some((v, i) => Math.abs(v - size(b)[i]) > 0.03)) parts.push('size');
    if (a.kind === 'window') {
      if (!!a.screen !== !!b.screen) parts.push('screen'); if ((a.shutter || '') !== (b.shutter || '')) parts.push('shutter'); if (Math.abs((a.factor || 0) - (b.factor || 0)) > 0.01) parts.push('opens');
      if (Math.abs((a.g || 0) - (b.g || 0)) > 0.02 || Math.abs((a.u || 0) - (b.u || 0)) > 0.1) parts.push('glass');
    }
    if (Math.hypot(b.c[0] - a.c[0], b.c[1] - a.c[1]) > 0.15) parts.push('place');
    if (parts.length) out.push({ kind: 'changed', what: a.kind, a, b, parts });
  }
  return [...out, ...left.map(b => ({ kind: 'added', what: b.kind, b, parts: [] }))];
}

/** Frames around openings of live.json (made here and in the frame: each copy of the page has its own three.js). */
export function frames(openings) {
  const group = new THREE.Group(), to = (x, y, z) => new THREE.Vector3(x, z, -y);
  for (const o of openings) {
    const g = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(o.w + 0.2, o.z[1] - o.z[0] + 0.2, 0.5)), new THREE.LineBasicMaterial({ color: cv('--hi'), depthTest: false, transparent: true }));
    g.matrixAutoUpdate = false; g.matrix.makeBasis(to(-o.n[1], o.n[0], 0), new THREE.Vector3(0, 1, 0), to(o.n[0], o.n[1], 0)).setPosition(to(o.c[0], o.c[1], (o.z[0] + o.z[1]) / 2)); g.renderOrder = 17; group.add(g);
  }
  return group;
}

// ------------------------------------------------------------ colours of a figure on the floors (here and in the frame)
const LEVELS = ['--l1', '--l2', '--l3', '--l4', '--l5'], valuesOf = (id, ...figs) => figs.flatMap(q => Object.values(q?.[id]?.rooms || {}));
/** From bad (0) to good (1), through the five colours of the rulers of the page. */
const tone = u => { const t = Math.min(3.999, Math.max(0, u * 4)), i = Math.floor(t); return mix(cv(LEVELS[i]), cv(LEVELS[i + 1]), t - i); };
const amount = (ctx, f, v, sign) => v === null || v === undefined ? '–' : `${sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : ''}${f.unit === 'money' ? ctx.CUR + ' ' : ''}${ctx.nf(sign ? Math.abs(v) : v, f.d)}${f.unit === 'money' ? '' : Array.isArray(f.unit) ? ctx.X(...f.unit) : f.unit}`;
/** Floors and names with figure `id` of `mine`, on a scale shared with `theirs`. */
export function paintFigure(ctx, [id, mine, theirs]) {
  const f = FIGURES.find(q => q.id === id), all = valuesOf(id, mine, theirs), lo = Math.min(...all), hi = Math.max(...all);
  for (const zn of ctx.zoneNames) { const v = mine?.[id]?.rooms[ctx.roomOf(zn)], u = hi > lo ? (v - lo) / (hi - lo) : 0; ctx.paint(zn, v === undefined ? ctx.empty() : tone(f.better === 'lower' ? 1 - u : u), v === undefined ? ctx.X('no figure', 'sem número') : amount(ctx, f, v)); }
  return [lo, hi];
}

// ------------------------------------------------------------ the page
// the question each figure of the strip opens, and the figure each question of the year shows while two versions are compared
const OPENS = { hot: 'comfort', peak: 'year', cold: 'comfort', air: 'air', light: 'year', cost: 'cool' }, FIG_OF = { comfort: 'hot', year: 'peak', cool: 'cost' };
export async function createCompare(ctx) {
  const { S, $, stat, hourly, scene, page, zoneNames, roomOf, esc, rn, nf } = ctx, X = (e, p) => ctx.X(e, p), toast = page.toast;
  const get = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
  const [metrics, list] = await Promise.all([get('data/metrics.json'), get('data/versions.json')]);
  const base = st => ({ cold: coldHours(st), beds: Object.keys(st.room_kind || {}).filter(r => st.room_kind[r] === 'bedroom'), tariff: st.cooling_assumptions?.tariff_BRL_per_kWh });
  const others = (list?.versions || []).filter(v => v.id !== list.current), me = list?.versions?.find(v => v.id === list.current), strip = $('strip'), tab = $('tab-cmp'), frame = $('twin');
  if (!metrics && !others.length) return null;
  const nameA = () => me?.version || stat.project.version || X('This one', 'Esta');
  // the strip shows the numbers of the same calculation as the answers of the page; beside another version, those of the best one both have
  const alone = () => metrics ? figuresOf(metrics, base(stat)) : {};
  let figA = alone(), figB = null, mode = 'a', pick = 'hot', B = null, twin = null, info = null, changes = null, loading = false, ticket = 0, lastStrip = 0, was = '';
  const marks = new THREE.Group(); scene.add(marks);

  const fig = id => FIGURES.find(f => f.id === id), words = f => ctx.lang() === 'pt' ? f.pt : f.en, show = (f, v, sign) => amount(ctx, f, v, sign);
  const VERD = v => ({ better: ['check', X('better', 'melhor'), 'good'], worse: ['x', X('worse', 'pior'), 'bad'], same: ['flat', X('same', 'igual'), 'same'] })[v], mark = (v, t = '') => `<span class="dl ${VERD(v)[2]}">${t}${t ? ' ' : ''}${VERD(v)[1]}</span>`;
  const verdict = (id, room) => { const g = q => room ? q?.[id]?.rooms[room] : q?.[id]?.value, a = g(figA), b = g(figB); return a === undefined || b === undefined ? null : verdictOf(id, a, b, figA[id].noise); }, showing = () => S.overlay === 'fig';

  // ---- the strip: the house in a year, and the two versions while they are compared
  const SMALL = { hot: ['average of the bedrooms', 'média dos quartos'], peak: ['in the worst bedroom', 'no pior quarto'], cold: ['average of the bedrooms', 'média dos quartos'], air: ['in the hot hours', 'no calor'], light: ['of the floor', 'do piso'], cost: ['a year', 'por ano'] };
  function tiles() {
    const L = ctx.live();
    if (L?.on && B) {                                       // the air of this moment: the temperature of the rooms in the two versions instead of the figures of the year
      if (!twin?.live?.on) return '';
      return L.roomList().slice(0, 6).map(r => { const a = L.tempOf(r), b = twin.live.tempOf(r); if (b === null || b === undefined) return ''; const d = b - a, w = Math.abs(d) < 0.1; return `<div class="tile"><span class="l">${rn(r)}</span><b>${nf(a, 1)} °C</b><small class="${w ? '' : d < 0 ? 'cooler' : 'warmer'}">${esc(B.version)}: ${nf(b, 1)} °C</small></div>`; }).join('');
    }
    return FIGURES.filter(f => figA[f.id]).map(f => {
      const a = figA[f.id].value, b = figB?.[f.id]?.value, v = figB && verdict(f.id), on = showing() && pick === f.id, tx = words(f), val = show(f, mode === 'b' && b !== undefined ? b : a), dl = !v ? '–' : v === 'same' ? mark(v) : mark(v, show(f, b - a, true));
      return `<button type="button" data-fig="${f.id}" aria-pressed="${on}" title="${esc(tx[1])}" aria-label="${tx[0]}: ${val}${v ? `, ${B.version}: ${VERD(v)[1]}` : ''}. ${esc(tx[1])}"><span class="l">${tx[0]}</span><b>${val}</b><small>${figB ? dl : X(...SMALL[f.id])}</small></button>`;
    }).join('');
  }
  function buildStrip() {
    const lv = ctx.live()?.on, seg = !B || !twin ? [] : [['a', nameA()], ['b', B.version], ['diff', X('Difference', 'Diferença')], ['split', X('Both', 'As duas')]].filter(([m]) => !(lv && m === 'diff'));
    const head = !B ? '' : `<div class="shead"><span class="l">${X('Comparing', 'Comparando')}</span><div class="sg" role="group" aria-label="${X('Which version to see', 'Qual versão ver')}">${seg.map(([m, t]) => `<button type="button" data-mode="${m}" aria-pressed="${m === mode}">${esc(t)}</button>`).join('')}</div><span class="sp"></span><button type="button" class="btn sm" data-do="more">${X('Details', 'Detalhes')}</button><button type="button" class="xb" data-do="close" aria-label="${X('Stop comparing', 'Parar de comparar')}" title="${X('Stop comparing', 'Parar de comparar')}">${ic('x')}</button></div>`;
    const html = head + tiles(); if (html === was) return; was = html; const a = document.activeElement, key = a?.closest('#strip') && ['fig', 'mode', 'do'].find(k => a.dataset[k]), focus = key && `[data-${key}="${a.dataset[key]}"]`;
    strip.innerHTML = html; strip.hidden = !html; strip.classList.toggle('two', !!B); if (focus) strip.querySelector(focus)?.focus({ preventScroll: true });
  }
  function build() {
    document.body.classList.toggle('comparing', !!B); buildStrip(); for (const [id, name] of [['tagA', nameA()], ['tagB', B?.version || '']]) { $(id).textContent = name; $(id).hidden = !twin || mode !== 'split'; }
    ctx.layout();
  }
  strip.addEventListener('click', e => {
    const d = e.target.closest('button')?.dataset; if (!d) return;
    if (d.fig) { if (!B) page.choose(OPENS[d.fig]); else if (showing() && pick === d.fig) page.choose(page.ask); else choose(d.fig); } else if (d.mode) setMode(d.mode); else if (d.do === 'close') stop(); else if (d.do) page.choose('cmp');
  });
  /** Floors with a figure of the year. */
  function choose(id) { pick = id; S.overlay = 'fig'; buildStrip(); buildTab(); ctx.refresh(); }
  /** What the floors show in a question while two versions are compared; undefined: what the question always shows. */
  function overlayFor(v) { if (!twin || mode !== 'diff') return undefined; if (v === 'cmp') return 'fig'; if (!FIG_OF[v]) return undefined; pick = FIG_OF[v]; buildStrip(); buildTab(); return 'fig'; }

  // ---- floors: the chosen figure, or the difference of what is on the screen. Temperatures of two calculations are never subtracted: when one version has no hours of EnergyPlus, both are of the quick one
  const HOURLY = { temp: { small: 0.05, floor: 1, d: 1, unit: '°', name: ['temperature', 'temperatura'], cols: ['--ycold', '--yhot'] }, lux: { small: 5, floor: 100, d: 0, unit: ' lux', name: ['daylight', 'luz natural'], cols: ['--ycold', '--hi'] }, sun: { small: 1, floor: 10, d: 0, unit: ' %', name: ['sun on the floor', 'sol no piso'], cols: ['--ycold', '--hi'] } };
  const hourlyDiff = () => mode === 'diff' && twin && !ctx.live()?.on ? HOURLY[S.overlay] : null; let range = [0, 0];
  function paint(h) {
    buildStrip();
    const q = hourlyDiff(), diff = mode === 'diff' && twin && !ctx.live()?.on; if (!showing() && !q) return false;
    if (!diff) { range = paintFigure(ctx, [pick, mode === 'b' ? figB : figA, mode === 'b' ? figA : figB]); return true; }
    const o = S.overlay, f = fig(pick), one = !!stat.hours === !!twin?.stat.hours, at = (H, zn) => o === 'temp' ? (one ? H : H.quick || H).rooms[roomOf(zn)]?.[h] : H.zones[zn]?.[o][h], rows = {};
    for (const zn of zoneNames) { const a = q ? at(hourly, zn) : figA[pick]?.rooms[roomOf(zn)], b = q ? at(twin.hourly, zn) : figB[pick]?.rooms[roomOf(zn)]; if (a !== undefined && b !== undefined) rows[zn] = b - a; }
    const top = Math.max(q ? q.floor : NOISE[pick] * 4, ...Object.values(rows).map(Math.abs)), grey = ctx.empty(); range = [-top, top];
    for (const zn of zoneNames) {
      const v = rows[zn], w = v === undefined ? null : q ? (Math.abs(v) < q.small ? 'same' : '') : verdict(pick, roomOf(zn)), u = 0.3 + 0.7 * Math.abs(v || 0) / top;
      ctx.paint(zn, v === undefined || w === 'same' ? grey : mix(grey, cv(q ? q.cols[+(v > 0)] : w === 'better' ? '--l5' : '--l1'), u), v === undefined ? X('no figure', 'sem número') : w === 'same' ? X('same', 'igual') : q ? `${v > 0 ? '+' : '−'}${nf(Math.abs(v), q.d)}${q.unit}` : show(f, v, true), v === undefined || w === 'same' || q ? '' : VERD(w)[1]);
    }
    return true;
  }
  const bar = (cols, l, r) => `<span class="lg">${l}<i style="background:linear-gradient(90deg,${cols.map(c => `var(${c})`).join(',')})"></i>${r}</span>`, pair = () => `${esc(nameA())} → ${esc(B.version)}`;
  function legend() {
    const q = hourlyDiff(), f = fig(pick); if (!showing() && !q) return '';
    if (q) return bar([q.cols[0], '--yout', q.cols[1]], `−${nf(range[1], q.d)}${q.unit}`, `+${nf(range[1], q.d)}${q.unit}`);
    if (mode === 'diff') return `<span class="lgl"><span class="lg"><i class="sq" style="background:var(--l5)"></i>${X('better', 'melhor')}</span><span class="lg"><i class="sq" style="background:var(--yout)"></i>${X('same', 'igual')}</span><span class="lg"><i class="sq" style="background:var(--l1)"></i>${X('worse', 'pior')}</span></span>`;
    return bar(f.better === 'lower' ? [...LEVELS].reverse() : LEVELS, show(f, range[0]), show(f, range[1]));
  }
  /** The line under the answer: which figure the colours are, and between which versions. null: the page writes its own. */
  function note() { const q = hourlyDiff(), f = fig(pick); if (q) return `${X('The colour is the difference at this hour', 'A cor é a diferença nesta hora')}, ${pair()}: ${X(...q.name)}.`; if (!showing()) return null; return `${X('The colour is', 'A cor é')} “${words(f)[0].toLowerCase()}”${mode === 'diff' ? `, ${pair()}` : ` ${X('of', 'da')} ${esc(mode === 'b' ? B.version : nameA())}`}: ${words(f)[1]}.`; }
  const sums = () => { const of = v => FIGURES.filter(f => verdict(f.id) === v).map(f => words(f)[0].toLowerCase()); return [of('better'), of('worse')]; };
  function say() {
    if (loading) return X('Opening the other version…', 'Abrindo a outra versão…'); if (!figB) return others.length ? X('Choose the version to compare with in the column of numbers.', 'Escolha na coluna dos números a versão para comparar.') : X('There is no other finished version.', 'Não há outra versão pronta.');
    const [b, w] = sums(); return !b.length && !w.length ? X(`In the main figures ${B.version} is the same as ${nameA()}.`, `Nos números principais a ${B.version} é igual à ${nameA()}.`) : X(`${B.version}${b.length ? ` is better in ${page.e_(b)}` : ''}${b.length && w.length ? ' and' : ''}${w.length ? ` is worse in ${page.e_(w)}` : ''}.`, `A ${B.version}${b.length ? ` é melhor em ${page.e_(b)}` : ''}${b.length && w.length ? ', e' : ''}${w.length ? ` é pior em ${page.e_(w)}` : ''}.`);
  }

  // ---- the column with the whole comparison
  const size = o => `${nf(o.w, 2)} × ${nf(o.z[1] - o.z[0], 2)} m`, shutter = (o, H) => o.shutter ? (H.shutters[o.shutter]?.label?.[ctx.lang()] || o.shutter) : X('none', 'nenhuma');
  function changeText(c) {
    const o = c.a || c.b, H = c.a ? changes.A : changes.B, r = i => i < 0 ? X('outside', 'fora') : rn(H.rooms[i].room), { a, b } = c;
    const name = `<b>${o.kind === 'door' ? X('Door', 'Porta') : X('Window', 'Janela')} · ${o.kind === 'door' ? `${r(o.a)} ↔ ${r(o.b)}` : r(o.a)}</b>`;
    if (c.kind !== 'changed') return `${name}: ${c.kind === 'added' ? X('new', 'nova') : X('removed', 'retirada')} (${size(o)})`;
    const P = { size: () => `${size(a)} → ${size(b)}`, screen: () => b.screen ? X('gains an insect screen', 'ganha mosquiteiro') : X('loses the insect screen', 'perde o mosquiteiro'), shutter: () => `${X('shutter', 'persiana')}: ${esc(shutter(a, changes.A))} → ${esc(shutter(b, changes.B))}`, opens: () => `${X('opens', 'abre')} ${nf(a.factor * 100)}% → ${nf(b.factor * 100)}%`, glass: () => X('another glass', 'outro vidro'), place: () => X('moved', 'mudou de lugar') };
    return `${name}: ${c.parts.map(p => P[p]()).join('; ')}`;
  }
  const head = (...c) => `<thead><tr>${c.map((t, i) => `<th${i ? ' class="n"' : ''}><span class="hr">${t}</span></th>`).join('')}</tr></thead>`;
  function buildTab() {
    const opt = others.map(v => `<option value="${v.id}" ${v.id === B?.id ? 'selected' : ''}>${esc(v.version)}${v.label && v.label !== v.version ? ', ' + esc(v.label) : ''}</option>`).join('');
    let h = `<p class="why">${X('This one is', 'Esta é a')} <b>${esc(nameA())}</b>${me?.label && me.label !== me.version ? `, ${esc(me.label)}` : ''}.</p><label class="fl">${X('Compare with', 'Comparar com')}<select id="cmpWith" class="fld"><option value="">${others.length ? X('choose a version…', 'escolha uma versão…') : X('there is no other finished version', 'não há outra versão pronta')}</option>${opt}</select></label>`;
    if (loading) h += `<p class="mut">${X('Opening the other version…', 'Abrindo a outra versão…')}</p>`;
    if (figB) {
      if (B.note) h += `<p class="why">${esc(B.version)}: ${esc(B.note.length > 260 ? B.note.slice(0, 260) + '…' : B.note)}</p>`;
      h += `<table class="g cp_" id="cmpTable">${head(X('In a year', 'Em um ano'), esc(nameA()), esc(B.version), X('Difference', 'Diferença'))}<tbody>${FIGURES.filter(f => figA[f.id]).map(f => { const a = figA[f.id].value, b = figB[f.id]?.value, v = verdict(f.id); return `<tr aria-selected="${showing() && pick === f.id}"><td><button type="button" class="lk" data-fig="${f.id}" title="${esc(words(f)[1])}">${words(f)[0]}</button></td><td class="n">${show(f, a)}</td><td class="n">${show(f, b)}</td><td class="n">${v ? (v === 'same' ? mark(v) : mark(v, show(f, b - a, true))) : '–'}</td></tr>`; }).join('')}</tbody></table>`;
      const f = fig(pick), rooms = Object.keys(figA[pick]?.rooms || {}); if (rooms.length) h += `<h3 class="fh">${words(f)[0]}, ${X('room by room', 'cômodo por cômodo')}</h3><p class="why">${words(f)[1].split(',')[0]}</p><table class="g cp_">${head(X('Room', 'Cômodo'), esc(nameA()), esc(B.version), '')}<tbody>${rooms.map(r => { const v = verdict(pick, r); return `<tr><td>${rn(r)}</td><td class="n">${show(f, figA[pick].rooms[r])}</td><td class="n">${show(f, figB[pick]?.rooms[r])}</td><td class="n">${v ? mark(v) : '–'}</td></tr>`; }).join('')}</tbody></table>`;
      h += `<h3 class="fh">${X('What is different in the doors and windows', 'O que muda nas portas e janelas')}</h3><div id="cmpChanges">${changes === null ? `<p class="mut">…</p>` : !changes ? `<p class="why">${X('Not available for these analyses.', 'Não disponível para estas análises.')}</p>` : changes.list.length ? `<ul class="chg">${changes.list.map(c => `<li>${changeText(c)}</li>`).join('')}</ul><p class="why">${X('Outlined in the 3D view.', 'Contornadas na vista 3D.')}</p>` : `<p class="why">${X('The windows and doors are the same.', 'As janelas e portas são iguais.')}</p>`}</div>`;
      if (info?.warnings?.length) h += info.warnings.map(w => `<div class="ins">${ic('tri', 'wn_')}<p>${esc(ctx.lang() === 'pt' ? w.pt : w.en)}</p></div>`).join('');
      if (location.pathname.startsWith('/results/')) h += `<p><a class="lk" target="_blank" href="/#/compare?runs=${list.current},${B.id}">${X('Every number of the two versions', 'Todos os números das duas versões')}</a></p>`;
    } else if (!loading && others.length) h += `<p class="why">${X('The other version opens in this same view: switch between the two, see only the difference, or both at once. Date, camera and open windows go together.', 'A outra versão abre nesta mesma vista: alterne entre as duas, veja só a diferença ou as duas ao mesmo tempo. Data, câmera e janelas abertas vão juntas.')}</p>`;
    if (twin && ['hot', 'cost'].some(k => figA[k]?.engine && figA[k].engine !== alone()[k]?.engine)) h += `<p class="why">${X(`One of the two was calculated without EnergyPlus. So that the comparison is fair, both numbers come from the quick calculation, and differ from the ones in the other questions, which are about ${esc(nameA())}.`, `Uma das duas foi calculada sem o EnergyPlus. Para a comparação ser justa, os números das duas vêm da conta rápida, e são diferentes dos das outras perguntas, que são da ${esc(nameA())}.`)}</p>`;
    if (tab.contains(document.activeElement) && document.activeElement.id === 'cmpWith') { tab.innerHTML = h; $('cmpWith').focus(); } else tab.innerHTML = h;
  }
  tab.addEventListener('change', e => { if (e.target.id === 'cmpWith') { if (e.target.value) start(e.target.value); else stop(); } });
  tab.addEventListener('click', e => { const f = e.target.closest('[data-fig]')?.dataset.fig; if (f && !ctx.live()?.on) choose(f); });

  // ---- the other version
  async function start(id) {
    const v = others.find(q => q.id === id); if (!v) return; stop(true); const mine = ticket; B = v; loading = true; build(); buildTab(); ctx.refresh(); toast(X(`Opening ${v.version}…`, `Abrindo a ${v.version}…`), 90000);
    const url = new URL(`${v.url}index.html?embed=1#lang=${ctx.lang()}&theme=${S.theme}`, location.href); frame.src = url.href;
    const ready = new Promise((ok, no) => {
      const t0 = performance.now(), look = () => {
        if (mine !== ticket) return no(new Error('replaced'));
        const w = frame.contentWindow, there = w?.location.pathname === url.pathname && w.__viewer?.mirror; if (there) ok(w.__viewer); else if (performance.now() - t0 > 90000) no(new Error('timeout')); else setTimeout(look, 60);
      }; look();
    });
    try {
      const [w, mb, i] = await Promise.all([ready, get(`${v.url}data/metrics.json`), v.compare ? get(v.compare) : null]); if (mine !== ticket) return;
      const eng = commonEngine(metrics || {}, mb || {}, base(stat), base(w.stat)); twin = w; info = i; figA = figuresOf(metrics || {}, base(stat), eng); figB = figuresOf(mb || {}, base(w.stat), eng); if (!figA[pick]) pick = Object.keys(figA)[0] || pick;
      if (ctx.live()?.on) await liveChanged(true);
    } catch (e) { if (mine === ticket) { console.warn('compare', e); stop(); toast(X('The other version could not be opened.', 'Não consegui abrir a outra versão.'), 8000); } return; }
    if (mine !== ticket) return; loading = false; toast(''); setMode(ctx.live()?.on ? 'split' : 'diff'); buildTab(); ctx.refresh();
    const [a, b] = await Promise.all([get('data/live.json'), get(`${v.url}data/live.json`)]); if (mine !== ticket) return;
    changes = a && b ? { A: a, B: b, list: openingChanges(a, b) } : false; outline(); buildTab(); ctx.refresh();
  }
  function outline() {                                     // frames around the openings that are not the same
    marks.clear(); if (!changes) return; const at = changes.list.map(c => c.b || c.a); marks.add(frames(at)); twin?.marks(at);
  }
  function stop(quiet) {
    ticket++; mode = 'a'; B = twin = figB = info = changes = null; loading = false; marks.clear(); frame.hidden = true; frame.src = 'about:blank'; figA = alone();
    if (!quiet) { toast(''); build(); buildTab(); page.choose(page.ask); }
  }
  function setMode(m) {
    if (!twin || m === mode) return; mode = m; frame.hidden = m === 'a' || m === 'diff'; frame.style.visibility = ''; build();
    if (showing() && m !== 'diff') ctx.refresh(); else page.choose(page.ask);                                    // the question decides what the floors show in this mode
  }

  // ---- the air: what is open here is open there
  async function liveChanged(turn) {
    const L = ctx.live(); if (!twin) { buildStrip(); return; }
    if (turn) { await twin.liveMode(!!L?.on); if (L?.on && mode === 'diff') setMode('split'); buildStrip(); }
    if (L?.on && twin?.live?.on) twin.live.follow(L.share());
  }
  /** Every frame: the other version does as this one. false when only the other one is on the screen, so that this one need not be drawn. */
  function follow(dt, now, changed) {
    if (!twin) return true; const seen = mode === 'b' || mode === 'split', L = ctx.live(), { doy, hour, season, overlay, theme, room, cam, shadows, path, ghost, names, model } = S;
    if (seen && changed || L?.on) twin.mirror({ camera: ctx.camera, target: ctx.controls.target, s: { doy, hour, season, overlay, theme, room, cam, shadows, path, ghost, names, model }, fig: overlay === 'fig' ? [pick, figB, figA] : null, lang: ctx.lang(), view: ctx.twinView(), draw: seen }, dt, now);
    if (L?.on && now - lastStrip > 500) { lastStrip = now; buildStrip(); }
    return mode !== 'b';
  }
  build(); buildTab();
  return { paint, legend, note, say, overlayFor, follow, start, stop, setMode, choose, liveChanged, others, relabel() { was = ''; build(); buildTab(); }, get mode() { return mode; }, get B() { return B; }, get twin() { return twin; }, get changes() { return changes; }, get figures() { return [figA, figB]; } };
}
