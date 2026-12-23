// The main figures of the house under the 3D view, and another version of the house beside this one: switch between the two, see the difference room by room, or
// both at the same time (features/viewer-compare).
// The other version is this same page in a frame (index.html?embed=1) that follows the camera, the date and the openings of this one. What to compare with, and
// the warnings, come from data/versions.json and data/compare-<id>.json (webapp/api, or tools/publish_viewer.py for the public page).
import * as THREE from 'three';

// ------------------------------------------------------------ the main figures: few, in the words of who lives in the house
const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
/** engines: in order of preference, both versions must have it. of: how the bedrooms make one figure ('house': the figure of the whole house instead). */
export const FIGURES = [
  { id: 'hot', metric: 'too_hot_hours', engines: ['energyplus', 'fast'], of: mean, better: 'lower', d: 0, unit: ' h', en: ['Too hot', 'hours a year above the comfort band, average of the bedrooms'], pt: ['Quente demais', 'horas por ano acima da faixa de conforto, média dos quartos'] },
  { id: 'peak', metric: 'max_T', engines: ['energyplus', 'fast'], of: a => a.length ? Math.max(...a) : null, better: 'lower', d: 1, unit: '°', en: ['Hottest moment', 'highest temperature of the year in the bedrooms'], pt: ['Pico de calor', 'temperatura mais alta do ano nos quartos'] },
  { id: 'cold', metric: 'too_cold_hours', engines: ['page'], of: mean, better: 'lower', d: 0, unit: ' h', en: ['Too cold', 'hours a year below the comfort band, average of the bedrooms'], pt: ['Frio demais', 'horas por ano abaixo da faixa de conforto, média dos quartos'] },
  { id: 'air', metric: 'vent_ach_hot', engines: ['ventilation'], of: mean, better: 'higher', d: 1, unit: '×/h', en: ['Fresh air', 'times per hour the air of the bedrooms is renewed in the hot hours, windows open'], pt: ['Ar novo', 'vezes por hora que o ar dos quartos se renova nas horas quentes, com as janelas abertas'] },
  { id: 'light', metric: 'sDA300_pct', engines: ['radiance'], of: 'house', better: 'higher', d: 0, unit: '%', en: ['Daylight', 'share of the house with enough daylight at least half of the time (sDA300)'], pt: ['Luz natural', 'parte da casa com luz natural suficiente em pelo menos metade do tempo (sDA300)'] },
  { id: 'cost', metric: 'cooling_kWh_year', engines: ['energyplus', 'fast'], of: 'house', better: 'lower', d: 0, unit: 'money', en: ['Air conditioning', 'electricity bill of the air conditioners in a year'], pt: ['Ar-cond.', 'conta de luz do ar-condicionado em um ano'] },
];
const NOISE = { hot: 3, peak: 0.15, cold: 3, air: 0.1, light: 0.5, cost: 10 };      // a smaller difference is shown as "same" (as is one under the noise the analysis itself states)
const has = (m, engine, metric) => [m.house || [], ...Object.values(m.rooms || {})].some(l => l.some(q => q.engine === engine && q.id === metric && q.value !== null));

/** Figures of one version. m: metrics.json; page: {comfort: [{room, too_cold_hours}], beds: [names], tariff}; engineOf(figure): the engine to read. -> {hot: {value, rooms: {name: v}, noise}, ...} */
export function figuresOf(m, page, engineOf = f => f.engines.find(e => e === 'page' || has(m, e, f.metric))) {
  const out = {};
  for (const f of FIGURES) {
    const e = engineOf(f); if (!e) continue; const rooms = {}; let noise = 0;
    if (e === 'page') { for (const r of page.comfort || []) if (Number.isFinite(+r[f.metric])) rooms[r.room] = +r[f.metric]; }
    else for (const [room, list] of Object.entries(m.rooms || {})) { const x = list.find(q => q.engine === e && q.id === f.metric); if (x && x.value !== null) { rooms[room] = x.value; noise = Math.max(noise, x.noise_rel || 0); } }
    const house = e !== 'page' ? (m.house || []).find(q => q.engine === e && q.id === f.metric) : null, k = f.unit === 'money' ? page.tariff || 1 : 1;
    const beds = (page.beds || []).filter(r => rooms[r] !== undefined).map(r => rooms[r]), value = f.of === 'house' ? house?.value ?? null : beds.length ? f.of(beds) : house?.value ?? null;
    if (value === null) continue;
    out[f.id] = { value: value * k, rooms: Object.fromEntries(Object.entries(rooms).map(([r, v]) => [r, v * k])), noise: Math.max(noise, house?.noise_rel || 0), engine: e };
  }
  return out;
}
/** The engine both versions have, so that a difference is never one of method. Another source of wind pressures leaves the fresh air out. */
export const commonEngine = (a, b) => f => a.wind_cp && b.wind_cp && a.wind_cp !== b.wind_cp && f.engines[0] === 'ventilation' ? undefined : f.engines.find(e => e === 'page' || (has(a, e, f.metric) && has(b, e, f.metric)));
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

/** Yellow frames around openings of live.json (made here and in the frame: each copy of the page has its own three.js). */
export function frames(openings) {
  const group = new THREE.Group(), to = (x, y, z) => new THREE.Vector3(x, z, -y);
  for (const o of openings) {
    const g = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(o.w + 0.2, o.z[1] - o.z[0] + 0.2, 0.5)), new THREE.LineBasicMaterial({ color: 0xffd23f, depthTest: false, transparent: true }));
    g.matrixAutoUpdate = false; g.matrix.makeBasis(to(-o.n[1], o.n[0], 0), new THREE.Vector3(0, 1, 0), to(o.n[0], o.n[1], 0)).setPosition(to(o.c[0], o.c[1], (o.z[0] + o.z[1]) / 2)); g.renderOrder = 17; group.add(g);
  }
  return group;
}

// ------------------------------------------------------------ colours of a figure on the floors (here and in the frame)
const GOOD = [90, 200, 130], MID = [240, 220, 110], BAD = [235, 95, 70], GREY = [120, 132, 148], COOL = [70, 150, 235], WARM = [245, 140, 50];
const valuesOf = (id, ...figs) => figs.flatMap(q => Object.values(q?.[id]?.rooms || {}));
const amount = (ctx, f, v, sign) => v === null || v === undefined ? '–' : `${sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : ''}${f.unit === 'money' ? ctx.CUR + ' ' : ''}${ctx.nf(sign ? Math.abs(v) : v, f.d)}${f.unit === 'money' ? '' : f.unit}`;
/** Floors and names with figure `id` of `mine`, on a scale shared with `theirs`. */
export function paintFigure(ctx, [id, mine, theirs], labels = ctx.zoneMeshes[ctx.zoneNames[0]].sprite.visible) {
  const f = FIGURES.find(q => q.id === id), all = valuesOf(id, mine, theirs), lo = Math.min(...all), hi = Math.max(...all);
  for (const zn of ctx.zoneNames) {
    const z = ctx.zoneMeshes[zn], v = mine?.[id]?.rooms[ctx.roomOf(zn)], u = hi > lo ? (v - lo) / (hi - lo) : 0;
    z.mesh.visible = ctx.S.model === 'ifc'; z.sprite.visible = labels; z.mesh.material.color.copy(ctx.toLinear(v === undefined ? GREY : ctx.ramp([GOOD, MID, BAD], f.better === 'lower' ? u : 1 - u)));
    if (labels) ctx.setSprite(z.sprite, `${ctx.rn(zn)}\n${v === undefined ? ctx.X('(no figure)', '(sem número)') : amount(ctx, f, v)}`);
  }
  return [lo, hi];
}

// ------------------------------------------------------------ the page
export async function createCompare(ctx) {
  const { S, $, stat, hourly, scene, zoneNames, zoneMeshes, roomOf, setSprite, ramp, toLinear, esc, rn, nf } = ctx, X = (e, p) => ctx.X(e, p);
  const get = u => fetch(u).then(r => r.ok ? r.json() : null).catch(() => null);
  const [metrics, list] = await Promise.all([get('data/metrics.json'), get('data/versions.json')]);
  const page = st => ({ comfort: st.comfort, beds: Object.keys(st.room_kind || {}).filter(r => st.room_kind[r] === 'bedroom'), tariff: st.cooling_assumptions?.tariff_BRL_per_kWh });
  const others = (list?.versions || []).filter(v => v.id !== list.current), me = list?.versions?.find(v => v.id === list.current), strip = $('strip'), tab = $('tab-cmp'), frame = $('twin');
  if (!metrics && !others.length) return null;
  const nameA = () => me?.version || stat.project.version || X('This one', 'Esta');
  let figA = metrics ? figuresOf(metrics, page(stat)) : {}, figB = null, mode = 'a', pick = 'hot', B = null, twin = null, info = null, changes = null, loading = false, before = null, ticket = 0, lastTiles = 0;
  const marks = new THREE.Group(); scene.add(marks);

  const fig = id => FIGURES.find(f => f.id === id), words = f => ctx.lang() === 'pt' ? f.pt : f.en, show = (f, v, sign) => amount(ctx, f, v, sign);
  const VERD = v => ({ better: ['✓', X('better', 'melhor'), '#6fcf97'], worse: ['✕', X('worse', 'pior'), '#ff8a65'], same: ['≈', X('same', 'igual'), '#9fb0c5'] })[v];
  const mark = v => { const [s, w, c] = VERD(v); return `<b style="color:${c};white-space:nowrap">${s} ${w}</b>`; };
  const verdict = (id, room) => { const g = q => room ? q?.[id]?.rooms[room] : q?.[id]?.value, a = g(figA), b = g(figB); return a === undefined || b === undefined ? null : verdictOf(id, a, b, figA[id].noise); };

  // ---- the strip: always on the screen
  function tiles() {
    const L = ctx.live();
    if (L?.on) {                                           // in the live mode the figures of the year give way to the temperatures of the moment
      if (!twin?.live?.on) return '';
      return L.roomList().slice(0, ctx.phone() ? 3 : 6).map(r => { const a = L.feelsIn(r), b = twin.live.feelsIn(r); if (b === null) return ''; const d = b - a, w = Math.abs(d) < 0.1; return `<div class="tile"><span class="tl">${rn(r)}</span><span class="tv">${nf(a, 1)}°</span><span class="td" style="color:${w ? '#9fb0c5' : d < 0 ? '#7cc4ff' : '#f2994a'}">${esc(B.version)}: ${nf(b, 1)}°</span></div>`; }).join('');
    }
    return FIGURES.filter(f => figA[f.id]).map(f => {
      const a = figA[f.id].value, b = figB?.[f.id]?.value, v = figB && verdict(f.id), on = S.overlay === 'fig' && pick === f.id, tx = words(f), val = show(f, mode === 'b' && b !== undefined ? b : a), dl = !v ? '' : v === 'same' ? `≈ ${VERD(v)[1]}` : `${show(f, b - a, true)} ${VERD(v)[1]}`;
      return `<button class="tile ${on ? 'on' : ''}" data-fig="${f.id}" aria-pressed="${on}" title="${tx[1]}" aria-label="${tx[0]}: ${val}${v ? `, ${B.version}: ${VERD(v)[1]}` : ''}. ${tx[1]}"><span class="tl">${tx[0]}</span><span class="tv">${val}</span>${figB ? `<span class="td" style="color:${v ? VERD(v)[2] : '#9fb0c5'}">${dl || '–'}</span>` : ''}</button>`;
    }).join('');
  }
  function build() {
    const lv = ctx.live()?.on, seg = !B || !twin ? [] : [['a', nameA()], ['b', B.version], ['diff', X('Difference', 'Diferença')], ['split', X('Both', 'As duas')]].filter(([m]) => !(lv && m === 'diff'));
    const head = B ? `<div class="seg" role="group" aria-label="${X('Which version to see', 'Qual versão ver')}">${seg.map(([m, t]) => `<button data-mode="${m}" class="${m === mode ? 'on' : ''}" aria-pressed="${m === mode}">${esc(t)}</button>`).join('')}</div><button data-do="more" aria-label="${X('Details of the comparison', 'Detalhes da comparação')}">⋯</button><button data-do="close" aria-label="${X('Stop comparing', 'Parar de comparar')}">✕</button>`
      : lv ? '' : `<span class="mut small">${X('In a year', 'Em um ano')}${nameA() && me ? ` · ${esc(nameA())}` : ''}</span>${others.length ? `<button data-do="more" id="cmpBtn">⇄ ${X('Compare versions', 'Comparar versões')}</button>` : ''}`;
    const t = tiles(), a = document.activeElement, key = a?.closest('#strip') && ['fig', 'mode', 'do'].find(k => a.dataset[k]), focus = key && `[data-${key}="${a.dataset[key]}"]`;
    strip.innerHTML = `${head ? `<div class="shead">${head}</div>` : ''}${t ? `<div class="tiles">${t}</div>` : ''}`; strip.classList.toggle('hide', !head && !t); if (focus) strip.querySelector(focus)?.focus({ preventScroll: true });
    for (const [id, name] of [['tagA', nameA()], ['tagB', B?.version || '']]) { $(id).textContent = name; $(id).classList.toggle('hide', !twin || mode !== 'split'); }
    ctx.layout();
  }
  strip.addEventListener('click', e => {
    const d = e.target.closest('button')?.dataset; if (!d) return;
    if (d.fig) { if (S.overlay === 'fig' && pick === d.fig) unpick(); else choose(d.fig); } else if (d.mode) setMode(d.mode); else if (d.do === 'close') stop(); else if (d.do) ctx.openTab('cmp');
  });
  function choose(id) { if (S.overlay !== 'fig') before = S.overlay; pick = id; S.overlay = 'fig'; document.querySelectorAll('input[name=ov]').forEach(r => { r.checked = false; }); $('seasonRow').classList.add('hide'); build(); buildTab(); ctx.refresh(); }
  function unpick() { S.overlay = before || 'sun'; const r = document.querySelector(`input[name=ov][value=${S.overlay}]`); if (r) r.checked = true; build(); ctx.refresh(); }

  // ---- floors: the chosen figure, or the difference of what is on the screen
  const HOURLY = { temp: { small: 0.05, floor: 1, d: 1, unit: '°', name: ['temperature', 'temperatura'], cols: [COOL, WARM] }, lux: { small: 5, floor: 100, d: 0, unit: ' lux', name: ['natural light', 'luz natural'], cols: [[110, 90, 170], [250, 210, 90]] }, sun: { small: 1, floor: 10, d: 0, unit: '%', name: ['sun on the floor', 'sol no piso'], cols: [[110, 90, 170], [250, 210, 90]] } };
  function paint(h) {
    const o = S.overlay, diff = mode === 'diff' && twin && !ctx.live()?.on, labels = $('labels').checked, q = diff && HOURLY[o]; if (o !== 'fig' && !q) return false;
    const f = fig(pick), tx = words(f), pair = B ? `${nameA()} → ${B.version}` : '';
    if (!diff) { const [lo, hi] = paintFigure(ctx, [pick, mode === 'b' ? figB : figA, mode === 'b' ? figA : figB], labels); ctx.legend(tx[0], f.better === 'lower' ? [GOOD, MID, BAD] : [BAD, MID, GOOD], [show(f, lo), show(f, hi)], { note: tx[1].split(',')[0] }); return true; }
    const at = (H, zn) => o === 'temp' ? H.rooms[roomOf(zn)]?.[h] : H.zones[zn]?.[o][h], rows = {};
    for (const zn of zoneNames) { const a = q ? at(hourly, zn) : figA[pick]?.rooms[roomOf(zn)], b = q ? at(twin.hourly, zn) : figB[pick]?.rooms[roomOf(zn)]; if (a !== undefined && b !== undefined) rows[zn] = b - a; }
    const top = Math.max(q ? q.floor : NOISE[pick] * 4, ...Object.values(rows).map(Math.abs));
    for (const zn of zoneNames) {
      const z = zoneMeshes[zn], v = rows[zn], w = v === undefined ? null : q ? (Math.abs(v) < q.small ? 'same' : '') : verdict(pick, roomOf(zn)), u = 0.3 + 0.7 * Math.abs(v || 0) / top;
      const c = v === undefined || w === 'same' ? GREY : ramp([GREY, q ? q.cols[+(v > 0)] : w === 'better' ? GOOD : BAD], u);
      const t = v === undefined ? X('(no figure)', '(sem número)') : w === 'same' ? X('same', 'igual') : q ? `${v > 0 ? '+' : '−'}${nf(Math.abs(v), q.d)}${q.unit}` : `${show(f, v, true)} ${VERD(w)[1]}`;
      z.mesh.visible = S.model === 'ifc'; z.sprite.visible = labels; z.mesh.material.color.copy(toLinear(c)); if (labels) setSprite(z.sprite, `${rn(zn)}\n${t}`);
    }
    if (q) ctx.legend(`${X('Difference at this hour', 'Diferença nesta hora')}, ${pair}: ${X(...q.name)}`, [q.cols[0], GREY, q.cols[1]], [`−${nf(top, q.d)}${q.unit}`, X('same', 'igual'), `+${nf(top, q.d)}${q.unit}`]);
    else ctx.legend(`${tx[0]}, ${pair}`, [GOOD, GREY, BAD], [X('better', 'melhor'), X('same', 'igual'), X('worse', 'pior')], { note: tx[1].split(',')[0] });
    return true;
  }

  // ---- the tab with the whole comparison
  const size = o => `${nf(o.w, 2)} × ${nf(o.z[1] - o.z[0], 2)} m`, shutter = (o, H) => o.shutter ? (H.shutters[o.shutter]?.label?.[ctx.lang()] || o.shutter) : X('none', 'nenhuma');
  function changeText(c) {
    const o = c.a || c.b, H = c.a ? changes.A : changes.B, r = i => i < 0 ? X('outside', 'fora') : rn(H.rooms[i].room), { a, b } = c;
    const name = `<b>${o.kind === 'door' ? X('Door', 'Porta') : X('Window', 'Janela')} · ${o.kind === 'door' ? `${r(o.a)} ↔ ${r(o.b)}` : r(o.a)}</b>`;
    if (c.kind !== 'changed') return `${name}: ${c.kind === 'added' ? X('new', 'nova') : X('removed', 'retirada')} (${size(o)})`;
    const P = { size: () => `${size(a)} → ${size(b)}`, screen: () => b.screen ? X('gains an insect screen', 'ganha mosquiteiro') : X('loses the insect screen', 'perde o mosquiteiro'), shutter: () => `${X('shutter', 'persiana')}: ${esc(shutter(a, changes.A))} → ${esc(shutter(b, changes.B))}`, opens: () => `${X('opens', 'abre')} ${nf(a.factor * 100)}% → ${nf(b.factor * 100)}%`, glass: () => X('another glass', 'outro vidro'), place: () => X('moved', 'mudou de lugar') };
    return `${name}: ${c.parts.map(p => P[p]()).join('; ')}`;
  }
  function buildTab() {
    const opt = others.map(v => `<option value="${v.id}" ${v.id === B?.id ? 'selected' : ''}>${esc(v.version)}${v.label && v.label !== v.version ? ' · ' + esc(v.label) : ''}</option>`).join('');
    let h = `<h3>${X('Compare with another version', 'Comparar com outra versão')}</h3><div class="small">${X('This one', 'Esta')}: <b>${esc(nameA())}</b> <span class="mut">${esc(me?.label && me.label !== me.version ? me.label : '')}</span></div><select id="cmpWith" style="width:100%;margin:6px 0" aria-label="${X('Version to compare with', 'Versão para comparar')}"><option value="">${others.length ? X('choose a version…', 'escolha uma versão…') : X('there is no other finished version', 'não há outra versão pronta')}</option>${opt}</select>`;
    if (loading) h += `<div class="mut">${X('Opening the other version…', 'Abrindo a outra versão…')}</div>`;
    if (figB) {
      if (B.note) h += `<div class="small mut">${esc(B.version)}: ${esc(B.note.length > 260 ? B.note.slice(0, 260) + '…' : B.note)}</div>`;
      const of = v => FIGURES.filter(f => verdict(f.id) === v).map(f => words(f)[0].toLowerCase()), bt = of('better'), ws = of('worse');
      h += `<div class="card" id="cmpVerdict" style="margin:8px 0">${!bt.length && !ws.length ? X(`In the main figures ${esc(B.version)} is the same as ${esc(nameA())}.`, `Nos indicadores principais a ${esc(B.version)} é igual à ${esc(nameA())}.`) : [bt.length ? `${esc(B.version)} ${mark('better')} ${X('in', 'em')}: ${bt.join(', ')}.` : '', ws.length ? `${esc(B.version)} ${mark('worse')} ${X('in', 'em')}: ${ws.join(', ')}.` : ''].filter(Boolean).join('<br>')}</div>`;
      h += `<table id="cmpTable"><tr><th></th><th>${esc(nameA())}</th><th>${esc(B.version)}</th><th>${X('Difference', 'Diferença')}</th></tr>${FIGURES.filter(f => figA[f.id]).map(f => { const a = figA[f.id].value, b = figB[f.id]?.value, v = verdict(f.id); return `<tr class="${pick === f.id ? 'sel' : ''}"><td><button class="link" data-fig="${f.id}" title="${words(f)[1]}">${words(f)[0]}</button></td><td>${show(f, a)}</td><td>${show(f, b)}</td><td>${v ? (v === 'same' ? mark(v) : `${show(f, b - a, true)} ${mark(v)}`) : '–'}</td></tr>`; }).join('')}</table>`;
      const f = fig(pick), rooms = Object.keys(figA[pick]?.rooms || {}); if (rooms.length) h += `<h3>${words(f)[0]}: ${X('room by room', 'por ambiente')}</h3><div class="small mut">${words(f)[1].split(',')[0]}</div><table>${rooms.map(r => { const v = verdict(pick, r); return `<tr><td>${rn(r)}</td><td>${show(f, figA[pick].rooms[r])}</td><td>${show(f, figB[pick]?.rooms[r])}</td><td>${v ? mark(v) : '–'}</td></tr>`; }).join('')}</table>`;
      h += `<h3>${X('What is different in the openings', 'O que muda nas aberturas')}</h3><div id="cmpChanges" class="small">${changes === null ? `<span class="mut">…</span>` : !changes ? `<span class="mut">${X('Not available for these analyses.', 'Não disponível para estas análises.')}</span>` : changes.list.length ? `<ul style="padding-left:18px;margin:4px 0">${changes.list.map(c => `<li>${changeText(c)}</li>`).join('')}</ul><span class="mut">${X('Outlined in yellow in the 3D view.', 'Contornadas em amarelo na vista 3D.')}</span>` : `<span class="mut">${X('The windows and doors are the same.', 'As janelas e portas são iguais.')}</span>`}</div>`;
      if (info?.warnings?.length) h += info.warnings.map(w => `<div class="warn" style="margin-top:6px">⚠ ${esc(ctx.lang() === 'pt' ? w.pt : w.en)}</div>`).join('');
      if (location.pathname.startsWith('/results/')) h += `<div style="margin-top:8px"><a target="_blank" style="color:#7dd3fc" href="/#/compare?runs=${list.current},${B.id}">${X('Every number of the two versions', 'Todos os números das duas versões')}</a></div>`;
    } else if (!loading) h += `<div class="small mut">${X('The other version opens in this same view: switch between the two, see only the difference, or both at once. Date, camera and open windows go together.', 'A outra versão abre nesta mesma vista: alterne entre as duas, veja só a diferença ou as duas ao mesmo tempo. Data, câmera e janelas abertas vão juntas.')}</div>`;
    h += `<div class="small mut" style="margin-top:8px">${X(`These figures come from EnergyPlus when the analysis has it. “Too cold” and the tables of the other tabs come from the quick calculation, so a number can differ from tab to tab. The other tabs are about ${esc(nameA())}.`, `Estes números vêm do EnergyPlus quando a análise tem. “Frio demais” e as tabelas das outras abas vêm do cálculo rápido, então um número pode mudar de uma aba para outra. As outras abas são da ${esc(nameA())}.`)}</div>`;
    tab.innerHTML = h;
  }
  tab.addEventListener('change', e => { if (e.target.id === 'cmpWith') { if (e.target.value) start(e.target.value); else stop(); } });
  tab.addEventListener('click', e => { const f = e.target.closest('[data-fig]')?.dataset.fig; if (f && !ctx.live()?.on) choose(f); });

  // ---- the other version
  async function start(id) {
    const v = others.find(q => q.id === id); if (!v) return; stop(true); const mine = ticket; B = v; loading = true; build(); buildTab(); ctx.toast(X(`Opening ${v.version}…`, `Abrindo a ${v.version}…`), 90000);
    const url = new URL(`${v.url}index.html?embed=1#lang=${ctx.lang()}`, location.href); frame.src = url.href;
    const ready = new Promise((ok, no) => {
      const t0 = performance.now(), look = () => {
        if (mine !== ticket) return no(new Error('replaced'));
        const w = frame.contentWindow, there = w?.location.pathname === url.pathname && w.__viewer?.mirror; if (there) ok(w.__viewer); else if (performance.now() - t0 > 90000) no(new Error('timeout')); else setTimeout(look, 60);
      }; look();
    });
    try {
      const [w, mb, i] = await Promise.all([ready, get(`${v.url}data/metrics.json`), v.compare ? get(v.compare) : null]); if (mine !== ticket) return;
      const eng = commonEngine(metrics || {}, mb || {}); twin = w; info = i; figA = figuresOf(metrics || {}, page(stat), eng); figB = figuresOf(mb || {}, page(w.stat), eng); if (!figA[pick]) pick = Object.keys(figA)[0] || pick;
      if (ctx.live()?.on) await liveChanged(true);
    } catch (e) { if (mine === ticket) { console.warn('compare', e); stop(); ctx.toast(X('The other version could not be opened.', 'Não consegui abrir a outra versão.'), 8000); } return; }
    if (mine !== ticket) return; loading = false; ctx.toast(''); setMode(ctx.live()?.on ? 'split' : 'diff'); buildTab(); ctx.started?.();
    const [a, b] = await Promise.all([get('data/live.json'), get(`${v.url}data/live.json`)]); if (mine !== ticket) return;
    changes = a && b ? { A: a, B: b, list: openingChanges(a, b) } : false; outline(); buildTab();
  }
  function outline() {                                     // yellow frames around the openings that are not the same
    marks.clear(); if (!changes) return; const at = changes.list.map(c => c.b || c.a); marks.add(frames(at)); twin?.marks(at);
  }
  const zoom = k => { const t = ctx.controls.target; ctx.camera.position.sub(t).multiplyScalar(k).add(t); }, FAR = innerHeight > innerWidth ? 1.85 : 1.25;      // with half of the screen each, the house a little farther
  function stop(quiet) {
    ticket++; if (mode === 'split') zoom(1 / FAR); mode = 'a'; B = twin = figB = info = changes = null; loading = false; marks.clear(); frame.classList.add('hide'); frame.src = 'about:blank'; figA = metrics ? figuresOf(metrics, page(stat)) : {};
    if (!quiet) { ctx.toast(''); build(); buildTab(); ctx.refresh(); }
  }
  function setMode(m) {
    if (!twin || m === mode) return; if ((m === 'split') !== (mode === 'split')) zoom(m === 'split' ? FAR : 1 / FAR);
    mode = m; frame.classList.toggle('hide', m === 'a' || m === 'diff');
    if (m === 'diff' && S.overlay !== 'fig' && !HOURLY[S.overlay] || m === 'diff' && S.overlay === 'sun') choose(pick); else { build(); ctx.refresh(); }
  }

  // ---- live mode: what is open here is open there
  async function liveChanged(turn) {
    const L = ctx.live(); if (!twin) { build(); return; }
    if (turn) { await twin.liveMode(!!L?.on); if (L?.on && mode === 'diff') setMode('split'); build(); }
    if (L?.on && twin?.live?.on) twin.live.follow(L.share());
  }
  /** Every frame: the other version does as this one. false when only the other one is on the screen, so that this one need not be drawn. */
  function follow(dt, now) {
    if (!twin) return true; const seen = mode === 'b' || mode === 'split', L = ctx.live();
    if (seen || L?.on) twin.mirror({ camera: ctx.camera, target: ctx.controls.target, doy: S.doy, hour: S.hour, season: S.season, overlay: S.overlay, fig: S.overlay === 'fig' ? [pick, figB, figA] : null, lang: ctx.lang(), boxes: ['ghost', 'labels', 'shadows', 'sunpath'].map(id => [id, $(id).checked]), view: ctx.twinView(), draw: seen }, dt, now);
    if (L?.on && now - lastTiles > 500) { lastTiles = now; const box = strip.querySelector('.tiles'); if (box) box.innerHTML = tiles(); else if (twin.live?.on) build(); }
    return mode !== 'b';
  }
  build(); buildTab();
  return { paint, follow, start, stop, setMode, choose, liveChanged, others, relabel() { build(); buildTab(); }, get mode() { return mode; }, get B() { return B; }, get twin() { return twin; }, get changes() { return changes; }, get figures() { return [figA, figB]; } };
}
