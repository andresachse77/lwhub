// LWHub – S7 Plan: Editor fuer R4/R5 (nur im <template id="lw-r4-scripts">, R1–R3 laden das nie).
// Alles im Browser: Tage anlegen/loeschen/umdatieren, Kacheln auf der Karte antippen, Kacheln zwischen Tagen
// ziehen, Abgaben (an wen) und Stadt-Rueckgaben, Titel, neuer Plan, Rueckgaengig, Startstand. Dazu die Resi je Stufe.
// Speichern: POST /s7-plan/save (jede Speicherung eine Version, api/src/season-plans.php). Die Spielregeln
// (angrenzend, max. Kacheln = 6 + Staedte, max. 8 Staedte) prueft s7EdBuild hier live und der Server noch einmal.
//
// Antippen auf der Karte, bezogen auf den gewaehlten Tag:
//   Stronghold: neu → an diesem Tag nehmen · heute genommen → wieder weg · gehalten → an diesem Tag abgeben
//               (nochmal → Abgabe weg) · an einem spaeteren Tag geplant → auf diesen Tag vorziehen
//   Stadt:      genauso mit Stadt nehmen / zurueckgeben.
// Knopf „gleich wieder abgeben“ an einer Einnahme (s7EdQuick): dieselbe Kachel steht am selben Tag in takes und release
// (Stadt: cities und drops). Sie zaehlt als Einnahme, aber nicht zum Bestand am Tagesende.

let s7Ed = null; // { planId, title, model, active, view, whole, big, cells, marker, img, drag }

const S7_ED_DAY_COLORS = ['#1565c0', '#c62828', '#2e7d32', '#6a1b9a', '#00838f', '#ef6c00', '#ad1457', '#5d4037'];

function s7EdKey(t) { return t[0] + ',' + t[1]; }
function s7EdShLevel(c, r) { return Math.min(c, r, 12 - c, 12 - r) + 1; }
function s7EdCityLevel(i, j) { return Math.min(i, j, 13 - i, 13 - j); }
function s7EdCitySh(c) { return [[c[0] - 1, c[1] - 1], [c[0], c[1] - 1], [c[0] - 1, c[1]], [c[0], c[1]]]; }

function s7EdEmptyDay(date) { return { date, takes: [], cities: [], release: [], drops: [], done: [], done_cities: [], released: [], dropped: [] }; }

// erledigt-Listen passend halten (nur Kacheln, die an dem Tag auch genommen werden)
function s7EdNormalize(model) {
  for (const d of model.days) {
    const t = new Set(d.takes.map(s7EdKey)); const c = new Set(d.cities.map(s7EdKey));
    d.done = (d.done || []).filter((x) => t.has(s7EdKey(x)));
    d.done_cities = (d.done_cities || []).filter((x) => c.has(s7EdKey(x)));
    // als abgegeben bestaetigt: nur, was an dem Tag auch abgegeben bzw. zurueckgegeben wird
    const r = new Set((d.release || []).map((x) => s7EdKey(x.t))); const dr = new Set((d.drops || []).map(s7EdKey));
    d.released = (d.released || []).filter((x) => r.has(s7EdKey(x)));
    d.dropped = (d.dropped || []).filter((x) => dr.has(s7EdKey(x)));
    // Zeitpunkt des Abgabe-Hakens ({ "s1,2": Unix-Sekunden, "c3,4": … }) fuer den Abklingzeit-Timer
    const ok = new Set([...d.released.map((x) => 's' + s7EdKey(x)), ...d.dropped.map((x) => 'c' + s7EdKey(x))]);
    const at = {};
    for (const [k, v] of Object.entries(d.gone_at && !Array.isArray(d.gone_at) ? d.gone_at : {})) if (ok.has(k) && Number(v) > 0) at[k] = Math.floor(Number(v));
    if (Object.keys(at).length) d.gone_at = at; else delete d.gone_at;
    // Empfaenger zurueckgegebener Staedte ({ "i,j": Name }): nur fuer Staedte, die an dem Tag zurueckgehen
    const to = {};
    for (const [k, v] of Object.entries(d.drops_to && !Array.isArray(d.drops_to) ? d.drops_to : {})) if (dr.has(k) && v && String(v).toLowerCase() !== 'frei') to[k] = v;
    if (Object.keys(to).length) d.drops_to = to; else delete d.drops_to;
  }
  return model;
}

// Am selben Tag eingenommen und gleich wieder abgegeben (wie seasonQuick im Server): { s, c } = Schluessel der Kacheln
function s7EdQuickSets(d) {
  const rel = new Set(d.release.map((r) => s7EdKey(r.t))); const drops = new Set(d.drops.map(s7EdKey));
  return { s: new Set(d.takes.map(s7EdKey).filter((k) => rel.has(k))), c: new Set(d.cities.map(s7EdKey).filter((k) => drops.has(k))) };
}

// Einnahme k (kind takes/cities) aus dem Tag nehmen, samt „gleich wieder abgeben“. Liefert { item, to } (to = Empfaenger oder null)
function s7EdCutTake(d, kind, k) {
  const [item] = d[kind].splice(k, 1);
  if (!item) return null;
  const key = s7EdKey(item);
  let to = null;
  if (kind === 'takes') {
    const n = d.release.findIndex((r) => s7EdKey(r.t) === key);
    if (n >= 0) to = d.release.splice(n, 1)[0].to;
  } else {
    const n = d.drops.findIndex((c) => s7EdKey(c) === key);
    if (n >= 0) { d.drops.splice(n, 1); to = d.drops_to?.[key] || 'frei'; }
  }
  return { item, to };
}
function s7EdPutTake(d, kind, cut, first) {
  if (first) d[kind].unshift(cut.item); else d[kind].push(cut.item);
  if (cut.to) s7EdAddQuick(d, kind, cut.item, cut.to);
}
function s7EdAddQuick(d, kind, t, to) {
  if (kind === 'takes') { d.release.push({ t: [...t], to }); return; }
  d.drops.push([...t]);
  if (!d.drops_to || Array.isArray(d.drops_to)) d.drops_to = {};
  d.drops_to[s7EdKey(t)] = to;
}

function s7EdAddDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function s7EdLabel(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  const wd = d.toLocaleDateString(document.documentElement.lang || 'de', { weekday: 'short', timeZone: 'UTC' });
  return wd + ' ' + d.getUTCDate() + '.' + (d.getUTCMonth() + 1) + '.';
}

// Sinnvolle Reihenfolge des Tages, wie seasonDayOrder (PHP): Schritte '+s1,2' einnehmen, '-s1,2' abgeben, ebenso mit c.
// ok = alles geht in dieser Reihenfolge, seq = Map Schritt → Nummer, reach = Einnahmen, die irgendwann angrenzen.
function s7EdDayOrder(d, held0, cities0, capOf) {
  const tiles = new Map(); const done = [];
  const add = (pre, list, doneList) => {
    const ok = new Set((doneList || []).map(s7EdKey));
    for (const t of list || []) { const op = pre + s7EdKey(t); if (!tiles.has(op) && ok.has(s7EdKey(t))) done.push(op); tiles.set(op, t); }
  };
  add('+c', d.cities, d.done_cities);
  add('+s', d.takes, d.done);
  add('-s', d.release.map((r) => r.t), d.released);
  add('-c', d.drops, d.dropped);
  const start = !held0.size && !cities0.size; // Einstieg: L1 am Rand
  const apply = (op, h, c) => { const m = op[1] === 's' ? h : c; if (op[0] === '+') m.set(op.slice(2), tiles.get(op)); else m.delete(op.slice(2)); };
  const held = new Map(held0); const cities = new Map(cities0);
  for (const op of done) apply(op, held, cities);
  const adjacent = (op, h, c) => {
    const t = tiles.get(op);
    if (op[1] === 'c') return s7EdCitySh(t).some((x) => h.has(s7EdKey(x)));
    return (start && s7EdShLevel(t[0], t[1]) === 1)
      || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => h.has(s7EdKey([t[0] + dx, t[1] + dy])))
      || [[0, 0], [1, 0], [0, 1], [1, 1]].some(([dx, dy]) => c.has(s7EdKey([t[0] + dx, t[1] + dy])));
  };
  const reach = new Set(); const seen = new Set();
  const search = (open, h, c) => {
    if (!open.length) return [];
    const id = open.join('|');
    if (seen.has(id) || seen.size > 3000) return null;
    seen.add(id);
    for (const op of open) if (op[0] === '+' && adjacent(op, h, c)) reach.add(op);
    for (const op of open) {
      if (op[0] === '+') {
        const have = (op[1] === 's' ? h : c).has(op.slice(2));
        const room = op[1] === 's' ? h.size < capOf(c.size) : c.size < 8;
        if (!have && !(room && adjacent(op, h, c))) continue;
      } else if (open.includes('+' + op.slice(1))) continue; // gleich wieder abgeben: erst einnehmen
      const h2 = new Map(h); const c2 = new Map(c);
      apply(op, h2, c2);
      const tail = search(open.filter((x) => x !== op), h2, c2);
      if (tail) return [op, ...tail];
    }
    return null;
  };
  const open = [...tiles.keys()].filter((op) => !done.includes(op));
  const order = search(open, held, cities);
  return { ok: !!order, seq: new Map([...done, ...(order || open)].map((op, n) => [op, n])), reach };
}

// Wie seasonBuildDays (PHP): je Tag Bestand nach dem Tag, Nummern, Warnungen
function s7EdBuild(model) {
  const order = new Map(); const cityNo = new Map();
  const held = new Map(); const cities = new Map();
  const out = [];
  for (const d of model.days) {
    const warn = [];
    const before = { held: new Map(held), cities: new Map(cities) };
    // wie seasonHoldCap im Server: vor hold_max.until fest hold_max.max (S7: 8), sonst 6 + 1 je Stadt
    const hm = s7Data?.hold_max;
    const capOf = (n) => (hm && d.date < hm.until ? hm.max : 6 + n);
    const plan = s7EdDayOrder(d, held, cities, capOf);
    const quick = s7EdQuickSets(d); // erst einnehmen, dann gleich aufgeben
    const took = { s: new Set((d.done || []).map(s7EdKey)), c: new Set((d.done_cities || []).map(s7EdKey)) };
    for (const r of d.release) {
      if (quick.s.has(s7EdKey(r.t))) continue;
      if (!held.has(s7EdKey(r.t))) warn.push(tr('Abgabe einer Kachel, die nicht gehalten wird'));
      held.delete(s7EdKey(r.t));
    }
    for (const c of d.drops) {
      if (quick.c.has(s7EdKey(c))) continue;
      if (!cities.has(s7EdKey(c))) warn.push(tr('Rückgabe einer Stadt, die nicht gehalten wird'));
      cities.delete(s7EdKey(c));
    }
    const citiesBase = cities.size;
    for (const c of d.cities) {
      const isQuick = quick.c.has(s7EdKey(c));
      if (!plan.ok && !took.c.has(s7EdKey(c)) && !plan.reach.has('+c' + s7EdKey(c))) warn.push(trf('Stadt {n} grenzt an keinen eigenen Stronghold', { n: cityNo.get(s7EdKey(c)) || cityNo.size + 1 }));
      if (!cityNo.has(s7EdKey(c))) cityNo.set(s7EdKey(c), cityNo.size + 1);
      if (!isQuick) { cities.set(s7EdKey(c), c); continue; }
      if (cities.has(s7EdKey(c))) { warn.push(trf('Stadt {n} wird schon gehalten', { n: cityNo.get(s7EdKey(c)) })); cities.delete(s7EdKey(c)); }
      else if (!plan.ok && citiesBase + 1 > 8 && !took.c.has(s7EdKey(c))) warn.push(trf('Kein Platz, um Stadt {n} kurz zu halten: {a} von {b}', { n: cityNo.get(s7EdKey(c)), a: citiesBase + 1, b: 8 }));
    }
    if (cities.size > 8) warn.push(tr('Mehr als 8 Städte'));
    const cap = capOf(cities.size);
    const start = !held.size && !cities.size; // Einstieg: L1 am Rand
    const adjacent = (t) => (start && s7EdShLevel(t[0], t[1]) === 1)
      || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => held.has(s7EdKey([t[0] + dx, t[1] + dy])))
      || [...cities.values()].some((c) => s7EdCitySh(c).some((x) => s7EdKey(x) === s7EdKey(t)));
    for (const t of d.takes) {
      if (!order.has(s7EdKey(t))) order.set(s7EdKey(t), order.size + 1);
      if (held.has(s7EdKey(t))) warn.push(trf('Stronghold {n} wird schon gehalten', { n: order.get(s7EdKey(t)) }));
    }
    for (const k of quick.s) held.delete(k);
    // gleich wieder abgegeben: vor oder nach den anderen Einnahmen, es muss angrenzen und ein Platz frei sein
    const quickOk = new Map();
    const tryQuick = () => {
      for (const t of d.takes) {
        const k = s7EdKey(t);
        if (!quick.s.has(k) || !adjacent(t)) continue;
        quickOk.set(k, Math.min(quickOk.get(k) ?? Infinity, held.size + 1)); // so viele waeren es dabei
      }
    };
    tryQuick();
    // Reihenfolge innerhalb des Tages egal: so lange nehmen, wie etwas angrenzt
    let open = d.takes.filter((t) => !held.has(s7EdKey(t)) && !quick.s.has(s7EdKey(t)));
    for (let progress = true; open.length && progress;) {
      progress = false;
      for (const t of open) if (adjacent(t)) { held.set(s7EdKey(t), t); progress = true; }
      open = open.filter((t) => !held.has(s7EdKey(t)));
    }
    for (const t of open) {
      // abgehakt oder in passender Reihenfolge (z. B. vor einer Abgabe) angrenzend: kein Grund zu warnen
      if (!plan.ok && !took.s.has(s7EdKey(t)) && !plan.reach.has('+s' + s7EdKey(t))) warn.push(trf('Stronghold {n} grenzt nicht an eigenes Gebiet', { n: order.get(s7EdKey(t)) }));
      held.set(s7EdKey(t), t);
    }
    tryQuick();
    for (const k of quick.s) {
      if (plan.ok || took.s.has(k)) continue;
      if (!quickOk.has(k) && !plan.reach.has('+s' + k)) warn.push(trf('Stronghold {n} grenzt nicht an eigenes Gebiet', { n: order.get(k) }));
      else if (quickOk.get(k) > cap) warn.push(trf('Kein Platz, um Stronghold {n} kurz zu halten: {a} von {b}', { n: order.get(k), a: quickOk.get(k), b: cap }));
    }
    if (held.size > cap) warn.push(trf('Zu viele Strongholds: {a} von {b}', { a: held.size, b: cap }));
    out.push({ before, held: new Map(held), cities: new Map(cities), cap, seq: plan.seq, warnings: [...new Set(warn)] });
  }
  return { days: out, order, cityNo };
}

// ── Oeffnen / Schliessen ──
async function s7EditorOpen(planId) {
  const plan = s7Data?.plans?.find((p) => p.id === planId);
  if (!plan?.model) { toast(tr('Dieser Plan lässt sich nicht bearbeiten.')); return; }
  if (s7Ed && s7Ed.dirty && !window.confirm(tr('Ungespeicherte Änderungen verwerfen?'))) return;
  const today = s7Data.today;
  const idx = plan.model.days.findIndex((d) => d.date >= today);
  s7Ed = {
    planId, rev: plan.rev || 0, title: plan.title, model: s7EdNormalize(JSON.parse(JSON.stringify(plan.model))), active: Math.max(0, idx),
    view: plan.view || [0, 0, 1, 1], whole: false, big: false, cells: [], marker: null, img: null, drag: null, dirty: false,
  };
  if (!s7Ed.model.days.length) s7Ed.model.days.push(s7EdEmptyDay(today));
  s7EdRender();
  try {
    const img = await s7FullImage();
    if (s7Ed?.planId === planId) { s7Ed.img = img; s7EdDrawMap(); }
  } catch (_) { toast(tr('Karte konnte nicht geladen werden.')); }
}
window.s7EditorOpen = s7EditorOpen;

function s7EditorClose(force) {
  if (!force && s7Ed?.dirty && !window.confirm(tr('Ungespeicherte Änderungen verwerfen?'))) return;
  s7Ed = null;
  s7RenderPage();
}
window.s7EditorClose = s7EditorClose;

function s7EdChanged() {
  s7EdNormalize(s7Ed.model);
  s7Ed.dirty = true;
  s7EdRender();
}

// ── Kartenausschnitt ──
// Gezeigt wird nur das Routengebiet (plan.view vom Server). Kommt eine Kachel an den Rand, waechst er sofort mit
// (nie kleiner, damit die Karte nicht springt), so ist immer die naechste Reihe antippbar. „Ganze Karte“ zeigt alles.
const S7_ED_MARGIN = 1.85; // wie SEASON_ROUTE_MARGIN (api/src/season-plans.php)

function s7EdFitView() {
  const full = s7Data?.world;
  if (!full?.cells?.length) return;
  const at = new Map(full.cells.map((c) => [c.t + s7EdKey([c.a, c.b]), c]));
  const padX = (at.get('s5,0').x - at.get('s4,0').x) * S7_ED_MARGIN;
  const padY = (at.get('s0,5').y - at.get('s0,4').y) * S7_ED_MARGIN;
  let [x0, y0, w, h] = s7Ed.view;
  let x1 = x0 + w, y1 = y0 + h;
  for (const d of s7Ed.model.days) {
    for (const k of [...d.takes.map((t) => 's' + s7EdKey(t)), ...d.cities.map((c) => 'c' + s7EdKey(c))]) {
      const c = at.get(k);
      if (!c) continue;
      x0 = Math.min(x0, Math.max(0, c.x - padX)); x1 = Math.max(x1, Math.min(1, c.x + padX));
      y0 = Math.min(y0, Math.max(0, c.y - padY)); y1 = Math.max(y1, Math.min(1, c.y + padY));
    }
  }
  s7Ed.view = [x0, y0, x1 - x0, y1 - y0];
  const [vx, vy, vw, vh] = s7EdView();
  const m = full.marker;
  s7Ed.marker = { sh_w: m.sh_w / vw, sh_h: m.sh_h / vw, city: m.city / vw };
  s7Ed.cells = full.cells.map((c) => ({ ...c, x: (c.x - vx) / vw, y: (c.y - vy) / vh }))
    .filter((c) => c.x > 0.005 && c.x < 0.995 && c.y > 0.005 && c.y < 0.995);
}

function s7EdView() { return s7Ed.whole ? [0, 0, 1, 1] : s7Ed.view; }

function s7EdSetWhole(on) { if (s7Ed) { s7Ed.whole = !!on; s7EdRender(); } }
window.s7EdSetWhole = s7EdSetWhole;
function s7EdSetBig(on) { if (s7Ed) { s7Ed.big = !!on; s7EdRender(); } }
window.s7EdSetBig = s7EdSetBig;

// ── Darstellung ──
function s7EdRender() {
  const box = document.getElementById('s7-plan-' + s7Ed.planId);
  if (!box) return;
  const plan = s7Data.plans.find((p) => p.id === s7Ed.planId);
  const built = s7EdBuild(s7Ed.model);
  const nrOf = (t) => built.order.get(s7EdKey(t)) || '?';
  const cityOf = (c) => built.cityNo.get(s7EdKey(c)) || '?';
  const isDone = (d, kind, t) => (d[S7_ED_DONE_LIST[kind]] || []).some((x) => s7EdKey(x) === s7EdKey(t));
  // Haken fuer Abgaben/Rueckgaben (abgegeben) wie fuer Einnahmen (erledigt)
  const goneBits = (i, kind, k, t, to, cellKind) => {
    const done = isDone(s7Ed.model.days[i], kind, t);
    return `${done ? ` <span class="s7-done-tag">✓ ${escHtml(tr('abgegeben'))}</span>${s7HandoverTag(t, to, cellKind)}` : ''}
          <button type="button" class="s7-done-btn" title="${escHtml(done ? tr('Doch nicht abgegeben') : tr('Als abgegeben bestätigen'))}" data-action="s7EdToggleDone" data-args="${lwArgs(i, kind, k)}" data-stop="click">${done ? '↺' : '✓'}</button>`;
  };
  const chip = (i, kind, k, text, cls) => {
    const d = s7Ed.model.days[i]; const done = isDone(d, kind, d[kind][k]);
    const doneBtn = kind === 'takes' || kind === 'cities'
      ? `<button type="button" class="s7-done-btn" title="${escHtml(done ? tr('Doch nicht erledigt') : tr('Als erledigt bestätigen'))}" data-action="s7EdToggleDone" data-args="${lwArgs(i, kind, k)}" data-stop="click">${done ? '↺' : '✓'}</button>` : '';
    const isTake = kind === 'takes' || kind === 'cities';
    const quickBtn = isTake && i === s7Ed.active && !s7EdQuickSets(d)[kind === 'takes' ? 's' : 'c'].has(s7EdKey(d[kind][k]))
      ? `<button type="button" class="s7-done-btn s7-quick-btn" title="${escHtml(tr('Kurz einnehmen und am selben Tag gleich wieder abgeben'))}" data-action="s7EdQuick" data-args="${lwArgs(i, kind, k)}" data-stop="click">↪ ${escHtml(tr('gleich wieder abgeben'))}</button>` : '';
    return `<span class="s7-chip ${cls}${done ? ' s7-chip-done' : ''}" draggable="true"
      data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, kind, k)}">${text}${done ? ` <span class="s7-done-tag">✓ ${escHtml(tr('erledigt'))}</span>` : ''}${doneBtn}${quickBtn}
      <button type="button" class="s7-ed-x" title="${escHtml(tr('Entfernen'))}" data-action="s7EdRemove" data-args="${lwArgs(i, kind, k)}" data-stop="click">✕</button></span>`;
  };
  // vor heute, alles abgehakt, nicht gewaehlt: eingeklappt (Knopf „frühere Tage“, pages/s7.js)
  const pastClosed = (d, i) => d.date < s7Data.today && i !== s7Ed.active
    && ['takes', 'cities', 'release', 'drops'].every((kind) => d[kind].every((x) => isDone(d, kind, kind === 'release' ? x.t : x)));
  const pastCount = s7Ed.model.days.filter(pastClosed).length;
  const days = s7Ed.model.days.map((d, i) => {
    const b = built.days[i];
    const quick = s7EdQuickSets(d);
    const again = (on) => on ? escHtml(tr('gleich wieder')) + ' ' : '';
    const ops = [...d.cities.map((c) => '+c' + s7EdKey(c)), ...d.takes.map((t) => '+s' + s7EdKey(t)),
      ...d.release.map((r) => '-s' + s7EdKey(r.t)), ...d.drops.map((c) => '-c' + s7EdKey(c))];
    const chips = [
      ...d.cities.map((c, k) => chip(i, 'cities', k, `🏙 ${escHtml(tr('Stadt'))} ${cityOf(c)} · Lv.${s7EdCityLevel(c[0], c[1])}`, 's7-chip-city')),
      ...d.takes.map((t, k) => {
        const st = s7LevelState(s7EdShLevel(t[0], t[1]), d.date);
        return chip(i, 'takes', k, `🏯 SH ${nrOf(t)} · L${s7EdShLevel(t[0], t[1])}${st ? ` <span class="s7-res-tag">${escHtml(st.text)}</span>` : ''}`, 's7-chip-sh' + (st ? ' s7-res-' + st.state : ''));
      }),
      ...d.release.map((r, k) => `<span class="s7-chip s7-chip-release${isDone(d, 'release', r.t) ? ' s7-chip-done' : ''}" draggable="true" data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, 'release', k)}">
          ↪ SH ${nrOf(r.t)} ${again(quick.s.has(s7EdKey(r.t)))}${escHtml(tr('an'))}
          <input class="s7-ed-to" list="s7-ed-to-list" value="${escHtml(r.to)}" data-on-change="s7EdSetReleaseTo" data-args-change="${lwArgs(i, k, LW_VALUE)}" data-stop="click">${goneBits(i, 'release', k, r.t, r.to, 's')}
          <button type="button" class="s7-ed-x" data-action="s7EdRemove" data-args="${lwArgs(i, 'release', k)}" data-stop="click">✕</button></span>`),
      ...d.drops.map((c, k) => `<span class="s7-chip s7-chip-release${isDone(d, 'drops', c) ? ' s7-chip-done' : ''}" draggable="true" data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, 'drops', k)}">
          ↩ ${escHtml(tr('Stadt'))} ${cityOf(c)} ${again(quick.c.has(s7EdKey(c)))}${escHtml(tr('zurück'))} ${escHtml(tr('an'))}
          <input class="s7-ed-to" list="s7-ed-to-list" value="${escHtml(d.drops_to?.[s7EdKey(c)] || 'frei')}" data-on-change="s7EdSetDropTo" data-args-change="${lwArgs(i, k, LW_VALUE)}" data-stop="click">${goneBits(i, 'drops', k, c, d.drops_to?.[s7EdKey(c)] || 'frei', 'c')}
          <button type="button" class="s7-ed-x" data-action="s7EdRemove" data-args="${lwArgs(i, 'drops', k)}" data-stop="click">✕</button></span>`),
    ].map((html, n) => ({ html, seq: b.seq.get(ops[n]) ?? 99 })).sort((x, y) => x.seq - y.seq).map((x) => x.html).join(''); // in der Reihenfolge, in der es geht
    const warn = b.warnings.length ? `<div class="s7-ed-warn">⚠ ${b.warnings.map(escHtml).join(' · ')}</div>` : '';
    return `<li class="s7-day s7-ed-day${i === s7Ed.active ? ' is-active' : ''}${d.date === s7Data.today ? ' is-today' : ''}${pastClosed(d, i) ? ' s7-past-hidden' : ''}"
        data-action="s7EdSelectDay" data-args="${lwArgs(i)}"
        data-on-dragover="s7EdDragOver" data-args-dragover="${lwArgs(LW_EVENT)}"
        data-on-drop="s7EdDrop" data-args-drop="${lwArgs(i, LW_EVENT)}">
      <div class="s7-day-head">
        <span class="s7-day-label">${escHtml(s7EdLabel(d.date))}</span>
        <input class="s7-input s7-ed-date" type="date" value="${escHtml(d.date)}" data-on-change="s7EdSetDate" data-args-change="${lwArgs(i, LW_VALUE)}" data-stop="click">
        ${s7HeldBadge(b.held.size, b.cap, b.cities.size)}
        <button type="button" class="s7-ed-x" title="${escHtml(tr('Tag löschen'))}" data-action="s7EdDeleteDay" data-args="${lwArgs(i)}" data-stop="click">🗑</button>
      </div>
      <div class="s7-ed-dayacts">
        ${d.takes.length + d.cities.length > d.done.length + d.done_cities.length ? `<button type="button" class="s7-ed-act" data-action="s7EdPostpone" data-args="${lwArgs(i)}" data-stop="click" title="${escHtml(tr('Alles, was an diesem Tag nicht als erledigt bestätigt ist, kommt auf den nächsten Tag'))}">⏭ ${escHtml(tr('Offenes auf nächsten Tag'))}</button>` : ''}
        <button type="button" class="s7-ed-act" data-action="s7EdShiftFrom" data-args="${lwArgs(i)}" data-stop="click" title="${escHtml(tr('Diesen und alle späteren Tage einen Tag nach hinten'))}">⇥ ${escHtml(tr('ab hier +1 Tag'))}</button>
      </div>
      <div class="s7-chips">${chips || `<span class="s7-summary">${escHtml(tr('Leer – Kachel auf der Karte antippen oder hierher ziehen'))}</span>`}</div>
      ${warn}
    </li>`;
  }).join('');
  const oldWrap = box.querySelector('.s7-ed-mapwrap'); // „Groß“: Scrollstand ueber das Neuzeichnen behalten
  const scroll = oldWrap ? [oldWrap.scrollLeft, oldWrap.scrollTop] : [0, 0];
  const canUndo = plan && plan.versions > (plan.source === 'app' ? 1 : 0);
  box.innerHTML = `
    <div class="s7-ed">
      <div class="s7-ed-bar">
        <input id="s7-ed-title" class="s7-input s7-ed-title" value="${escHtml(s7Ed.title)}" data-on-input="s7EdSetTitle" data-args-input="${lwArgs(LW_VALUE)}">
        <button class="flt on" type="button" data-action="s7EdSave">💾 ${escHtml(tr('Speichern'))}${s7Ed.dirty ? ' *' : ''}</button>
        <button class="flt" type="button" data-action="s7EditorClose">${escHtml(tr('Schließen'))}</button>
        ${s7Data?.world?.cells?.length ? `<button class="flt${s7Ed.whole ? ' on' : ''}" type="button" data-action="s7EdSetWhole" data-args="${lwArgs(!s7Ed.whole)}">🗺 ${escHtml(tr('Ganze Karte'))}</button>` : ''}
        <button class="flt${s7Ed.big ? ' on' : ''}" type="button" data-action="s7EdSetBig" data-args="${lwArgs(!s7Ed.big)}">🔍 ${escHtml(tr('Groß'))}</button>
        ${s7Data?.history ? `<button class="flt${s7HistOn ? ' on' : ''}" type="button" data-action="s7EdToggleHist" title="${escHtml(tr('Auf freien Kacheln zeigen, welche Allianz sie gerade hält oder schon einmal hatte und wo noch keiner war'))}">👣 ${escHtml(tr('Wer war wo'))}</button>` : ''}
        ${canUndo ? `<button class="flt" type="button" data-action="s7EdUndo">↶ ${escHtml(tr('Letzte Speicherung zurücknehmen'))}</button>` : ''}
        ${plan?.source === 'app'
          ? `<button class="flt" type="button" data-action="s7EdReset">🗑 ${escHtml(tr('Plan löschen'))}</button>`
          : plan?.versions ? `<button class="flt" type="button" data-action="s7EdReset">⟲ ${escHtml(tr('Startstand wiederherstellen'))}</button>` : ''}
      </div>
      <div class="s7-resi-hint">${escHtml(tr('Tag rechts wählen, dann auf der Karte antippen: neue Kachel nehmen, gehaltene abgeben, nochmal tippen nimmt es zurück. Kacheln lassen sich zwischen Tagen ziehen. Eigene Farbe (wie im Spiel) = gehalten, weiß mit Goldrand = an diesem Tag, grau = wird abgegeben, dunkel = mit der besten Resi noch nicht machbar.'))}</div>
      ${s7HistOn && s7Data?.history ? `<div class="s7-resi-hint">${escHtml(tr('Wer war wo (freie Kacheln): farbig mit Namen = hält die Allianz gerade, ohne Markierung = für uns freigegeben (im Ist-Stand „frei“ eintragen), „Name ✓“ = war schon dort (Ersteinnahme erledigt), gestrichelt mit „?“ = beantragt, grau gestrichelt „neu“ = noch keiner dort gewesen, die Ersteinnahme ist noch offen.'))}</div>` : ''}
      <datalist id="s7-ed-to-list"><option value="frei"></option><option value="zpa"></option><option value="Wolf"></option><option value="Nxu2"></option></datalist>
      <div class="s7-full-grid s7-ed-grid">
        <div class="s7-daymap-wrap s7-ed-mapwrap${s7Ed.big ? ' s7-zoom' : ''}"><canvas id="s7-ed-map" class="s7-daymap s7-ed-map" data-action="s7EdMapClick" data-args="${lwArgs(LW_EVENT)}"></canvas></div>
        <div>
          <ol class="s7-days${s7ShowPast ? ' s7-show-past' : ''}">${s7PastRowHtml(pastCount)}${days}</ol>
          <button class="flt s7-ed-add" type="button" data-action="s7EdAddDay">＋ ${escHtml(tr('Tag hinzufügen'))}</button>
        </div>
      </div>
    </div>`;
  s7EdDrawMap();
  const wrap = box.querySelector('.s7-ed-mapwrap');
  if (wrap && s7Ed.big) { wrap.scrollLeft = scroll[0]; wrap.scrollTop = scroll[1]; }
}

// Karte des gewaehlten Tages: Bestand, heutige Aenderungen, spaetere Plaene (schwach), Resi-Machbarkeit
function s7EdDrawMap() {
  const canvas = document.getElementById('s7-ed-map');
  if (!canvas || !s7Ed?.img) return;
  s7EdFitView();
  const { ctx, W, H } = s7PaintBase(canvas, s7Ed.img, s7EdView());
  const m = s7Ed.marker;
  const built = s7EdBuild(s7Ed.model);
  const i = s7Ed.active;
  const day = s7Ed.model.days[i];
  const b = built.days[i];
  if (!day || !b) return;
  const takenToday = new Set(day.takes.map(s7EdKey));
  const releasedToday = new Set(day.release.map((r) => s7EdKey(r.t)));
  const citiesToday = new Set(day.cities.map(s7EdKey));
  const dropsToday = new Set(day.drops.map(s7EdKey));
  // gleich wieder abgegeben und schon abgehakt: grau wie andere Abgaben, sonst als Ziel mit Pfeil
  const quick = s7EdQuickSets(day);
  const goneNow = { s: new Set((day.released || []).map(s7EdKey)), c: new Set((day.dropped || []).map(s7EdKey)) };
  // spaeter geplante Kacheln → erster Tag (Strongholds und Staedte getrennt: gleiche Koordinaten, anderes Raster)
  const laterSh = new Map(); const laterCity = new Map();
  s7Ed.model.days.forEach((d, k) => {
    if (k <= i) return;
    for (const t of d.takes) if (!laterSh.has(s7EdKey(t))) laterSh.set(s7EdKey(t), k);
    for (const t of d.cities) if (!laterCity.has(s7EdKey(t))) laterCity.set(s7EdKey(t), k);
  });
  // frueher gehalten (Einnahme vor diesem Tag) → Einnahme-Tage, fuer „Nr ✓“ ueber abgegebenen Kacheln
  const beenSh = new Map(); const beenCity = new Map();
  const goneSh = new Map(); const goneCity = new Map(); // letzter Abgabe-Haken (Tag, Zeitpunkt) → Timer
  s7Ed.model.days.forEach((d, k) => {
    if (k > i) return;
    for (const t of d.released || []) goneSh.set(s7EdKey(t), { date: d.date, at: d.gone_at?.['s' + s7EdKey(t)] });
    for (const t of d.dropped || []) goneCity.set(s7EdKey(t), { date: d.date, at: d.gone_at?.['c' + s7EdKey(t)] });
    if (k === i) return;
    for (const [list, map] of [[d.takes, beenSh], [d.cities, beenCity]]) {
      for (const t of list) map.set(s7EdKey(t), [...(map.get(s7EdKey(t)) || []), d.date]);
    }
  });
  const freeAt = (gone, k) => s7RetakeLeft(gone.get(k), day.date, gone === goneCity ? 'c' : 's'); // Reststunden bis wieder einnehmbar
  const others = s7HistOn && s7Data?.history ? s7HistInfo() : null;
  const lw = W * 0.004;
  const rect = (x, y, w, h, fill, stroke, width, dash) => {
    ctx.save(); ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    ctx.restore();
  };
  const text = (t, x, y, size, color) => {
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.2; ctx.strokeStyle = '#fff'; ctx.strokeText(t, x, y);
    ctx.fillStyle = color; ctx.fillText(t, x, y);
  };
  for (const c of s7Ed.cells) {
    const k = s7EdKey([c.a, c.b]);
    const x = c.x * W, y = c.y * H;
    if (c.t === 's') {
      const w = m.sh_w * W, h = m.sh_h * W;
      const nr = built.order.get(k);
      const st = s7LevelState(c.level, day.date);
      if (takenToday.has(k) && !(quick.s.has(k) && goneNow.s.has(k))) {
        const back = quick.s.has(k) ? ' ↪' : '';
        const done = day.done.some((t) => s7EdKey(t) === k);
        // erledigt: haben wir schon, also eigene Farbe wie auf der Tageskarte
        rect(x, y, w, h, done ? s7OwnColor() + 'e6' : 'rgba(255,255,255,0.92)', done ? s7OwnDark() : '#f0a500', lw * 2.2);
        text((done ? `${nr} ✓` : String(nr)) + back, x, y, h * (back ? 0.55 : done ? 0.6 : 0.7), done ? '#222' : '#c62828');
      } else if (releasedToday.has(k)) {
        const gone = (day.released || []).some((t) => s7EdKey(t) === k);
        rect(x, y, w, h, 'rgba(200,200,200,0.85)', gone ? '#1b8a4f' : '#444', lw * 1.5, gone ? null : [lw * 3, lw * 2]);
        text(gone ? `${nr} ↪✓` : `${nr} ↪`, x, y, h * 0.55, gone ? '#0d4d2b' : '#333');
      } else if (b.held.has(k)) {
        rect(x, y, w, h, s7OwnColor() + 'e6', s7OwnDark(), lw * 2.2);
        text(String(nr), x, y, h * 0.6, '#222');
      } else {
        if (st?.state === 'no') rect(x, y, w, h, 'rgba(0,0,0,0.35)', null);
        if (others && (!beenSh.has(k) || others.now.has('s' + k) || others.free.has('s' + k))) s7DrawHistCell(ctx, others, 's' + k, x, y, w, h, lw, laterSh.has(k));
        if (laterSh.has(k)) text(`${nr} · ${s7EdLabel(s7Ed.model.days[laterSh.get(k)].date).split(' ')[1]}`, x, y + h * 0.3, h * 0.32, S7_ED_DAY_COLORS[laterSh.get(k) % S7_ED_DAY_COLORS.length]);
        if (beenSh.has(k)) s7DrawBeen(ctx, x, y - h * 0.3, h * 0.34, nr, beenSh.get(k), freeAt(goneSh, k), w * 0.95);
      }
    } else {
      const s = m.city * W;
      const no = built.cityNo.get(k);
      if (citiesToday.has(k) && !(quick.c.has(k) && goneNow.c.has(k))) {
        const back = quick.c.has(k) ? ' ↩' : '';
        const done = day.done_cities.some((t) => s7EdKey(t) === k);
        rect(x, y, s, s, done ? s7OwnColor() + 'e6' : 'rgba(255,243,176,0.95)', done ? s7OwnDark() : '#e09a00', lw * 2.2);
        text((done ? `${no}✓` : String(no)) + back, x, y, s * (back ? (done ? 0.32 : 0.38) : done ? 0.45 : 0.5), done ? '#222' : '#a05a00');
        const shield = !done && typeof s7CityShield === 'function' ? s7CityShield(c.level, day.date, [c.a, c.b]) : null;
        if (shield) s7DrawShield(ctx, x, y, s, shield);
      } else if (dropsToday.has(k)) {
        rect(x, y, s, s, 'rgba(200,200,200,0.85)', '#444', lw * 1.5, [lw * 3, lw * 2]);
        text(`${no} ↩`, x, y, s * 0.35, '#333');
      } else if (b.cities.has(k)) {
        rect(x, y, s, s, s7OwnColor() + 'e6', s7OwnDark(), lw * 2.2);
        text(String(no), x, y, s * 0.45, '#222');
      } else {
        if (others && (!beenCity.has(k) || others.now.has('c' + k) || others.free.has('c' + k))) s7DrawHistCell(ctx, others, 'c' + k, x, y, s, s, lw, laterCity.has(k));
        if (laterCity.has(k)) text(`${no || ''}`, x, y + s * 0.3, s * 0.3, S7_ED_DAY_COLORS[laterCity.get(k) % S7_ED_DAY_COLORS.length]);
        if (beenCity.has(k)) s7DrawBeen(ctx, x, y - s * 0.3, s * 0.28, no, beenCity.get(k), freeAt(goneCity, k), s * 0.95);
      }
    }
  }
}

function s7EdToggleHist() {
  s7HistOn = !s7HistOn;
  if (s7Ed) s7EdRender();
}
window.s7EdToggleHist = s7EdToggleHist;

// ── Bearbeiten ──
function s7EdSelectDay(i) {
  if (!s7Ed || s7Ed.active === i) return;
  s7Ed.active = i;
  s7EdRender();
}
window.s7EdSelectDay = s7EdSelectDay;

function s7EdSetTitle(v) { if (s7Ed) { s7Ed.title = v; s7Ed.dirty = true; } }
window.s7EdSetTitle = s7EdSetTitle;

function s7EdSort() {
  const cur = s7Ed.model.days[s7Ed.active];
  s7Ed.model.days.sort((a, b) => a.date.localeCompare(b.date));
  s7Ed.active = Math.max(0, s7Ed.model.days.indexOf(cur));
}

function s7EdSetDate(i, value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return;
  if (s7Ed.model.days.some((d, k) => k !== i && d.date === value)) { toast(tr('Diesen Tag gibt es schon.')); s7EdRender(); return; }
  s7Ed.model.days[i].date = value;
  s7Ed.active = i;
  s7EdSort();
  s7EdChanged();
}
window.s7EdSetDate = s7EdSetDate;

function s7EdAddDay() {
  const days = s7Ed.model.days;
  let date = days.length ? s7EdAddDays(days[days.length - 1].date, 1) : s7Data.today;
  while (days.some((d) => d.date === date)) date = s7EdAddDays(date, 1);
  days.push(s7EdEmptyDay(date));
  s7Ed.active = days.length - 1;
  s7EdChanged();
}
window.s7EdAddDay = s7EdAddDay;

function s7EdDeleteDay(i) {
  const d = s7Ed.model.days[i];
  const n = d.takes.length + d.cities.length + d.release.length + d.drops.length;
  if (n && !window.confirm(trf('{d} mit {n} Einträgen löschen?', { d: s7EdLabel(d.date), n }))) return;
  s7Ed.model.days.splice(i, 1);
  if (!s7Ed.model.days.length) s7Ed.model.days.push(s7EdEmptyDay(s7Data.today));
  s7Ed.active = Math.min(s7Ed.active, s7Ed.model.days.length - 1);
  s7EdChanged();
}
window.s7EdDeleteDay = s7EdDeleteDay;

// Liste der Haken je Art: Einnahmen erledigt, Abgaben/Rueckgaben abgegeben
const S7_ED_DONE_LIST = { takes: 'done', cities: 'done_cities', release: 'released', drops: 'dropped' };

function s7EdToggleDone(i, kind, k) {
  const d = s7Ed.model.days[i];
  const list = S7_ED_DONE_LIST[kind];
  if (!list) return;
  if (!Array.isArray(d[list])) d[list] = [];
  const t = kind === 'release' ? d.release[k]?.t : d[kind][k];
  if (!t) return;
  const n = d[list].findIndex((x) => s7EdKey(x) === s7EdKey(t));
  if (n >= 0) d[list].splice(n, 1); else d[list].push(t);
  s7EdStampGone(d, list, t, n < 0);
  s7EdChanged();
}

// Abgabe-Haken: Zeitpunkt merken (gone_at) bzw. beim Zuruecknehmen loeschen
function s7EdStampGone(d, list, t, on) {
  const pre = list === 'released' ? 's' : list === 'dropped' ? 'c' : null;
  if (!pre) return;
  d.gone_at = d.gone_at && !Array.isArray(d.gone_at) ? d.gone_at : {};
  if (on) d.gone_at[pre + s7EdKey(t)] = Math.floor(Date.now() / 1000); else delete d.gone_at[pre + s7EdKey(t)];
}
window.s7EdToggleDone = s7EdToggleDone;

// Offenes (nicht bestaetigt) auf den naechsten Kalendertag; gibt es den nicht, wird er angelegt
function s7EdPostpone(i) {
  const days = s7Ed.model.days;
  const d = days[i];
  const next = s7EdAddDays(d.date, 1);
  let target = days.find((x) => x.date === next);
  if (!target) { target = s7EdEmptyDay(next); days.splice(i + 1, 0, target); }
  const doneT = new Set(d.done.map(s7EdKey)); const doneC = new Set(d.done_cities.map(s7EdKey));
  // von hinten nach vorn, damit die Reihenfolge bleibt; „gleich wieder abgeben“ wandert mit
  let moved = 0;
  for (const [kind, done] of [['takes', doneT], ['cities', doneC]]) {
    for (let k = d[kind].length - 1; k >= 0; k--) {
      if (done.has(s7EdKey(d[kind][k]))) continue;
      s7EdPutTake(target, kind, s7EdCutTake(d, kind, k), true);
      moved++;
    }
  }
  s7Ed.active = days.indexOf(target);
  s7EdChanged();
  toast(trf('{n} Einträge auf {d} verschoben. Passt der Tag danach nicht mehr, „ab hier +1 Tag“ nutzen.', { n: moved, d: s7EdLabel(next) }));
}
window.s7EdPostpone = s7EdPostpone;

// diesen und alle spaeteren Tage um einen Tag nach hinten
function s7EdShiftFrom(i) {
  for (let k = i; k < s7Ed.model.days.length; k++) s7Ed.model.days[k].date = s7EdAddDays(s7Ed.model.days[k].date, 1);
  s7Ed.active = i;
  s7EdChanged();
}
window.s7EdShiftFrom = s7EdShiftFrom;

function s7EdRemove(i, kind, k) {
  const d = s7Ed.model.days[i];
  if (kind === 'takes' || kind === 'cities') s7EdCutTake(d, kind, k); else d[kind].splice(k, 1);
  s7EdChanged();
}
window.s7EdRemove = s7EdRemove;

// Einnahme am selben Tag gleich wieder abgeben (Empfaenger im Abgabe-Chip, erst mal frei). Weg: ✕ an der Abgabe
function s7EdQuick(i, kind, k) {
  const d = s7Ed?.model.days[i];
  const t = d?.[kind]?.[k];
  if (!t || s7EdQuickSets(d)[kind === 'takes' ? 's' : 'c'].has(s7EdKey(t))) return;
  s7EdAddQuick(d, kind, t, 'frei');
  s7Ed.active = i;
  s7EdChanged();
}
window.s7EdQuick = s7EdQuick;

function s7EdSetReleaseTo(i, k, value) {
  s7Ed.model.days[i].release[k].to = String(value || '').trim() || 'frei';
  s7EdChanged();
}
window.s7EdSetReleaseTo = s7EdSetReleaseTo;

// Wer eine zurueckgegebene Stadt bekommt (leer/frei = niemand bestimmtes)
function s7EdSetDropTo(i, k, value) {
  const d = s7Ed.model.days[i];
  if (!d.drops_to || Array.isArray(d.drops_to)) d.drops_to = {};
  d.drops_to[s7EdKey(d.drops[k])] = String(value || '').trim() || 'frei';
  s7EdChanged();
}
window.s7EdSetDropTo = s7EdSetDropTo;

// Ziehen: Eintrag (Kachel, Stadt, Abgabe, Rueckgabe) auf einen anderen Tag
function s7EdDragStart(i, kind, k) { if (s7Ed) s7Ed.drag = { i, kind, k }; }
window.s7EdDragStart = s7EdDragStart;
function s7EdDragOver(e) { if (s7Ed?.drag) e.preventDefault(); }
window.s7EdDragOver = s7EdDragOver;
function s7EdDrop(target, e) {
  const drag = s7Ed?.drag;
  s7Ed && (s7Ed.drag = null);
  if (!drag) return;
  e?.preventDefault();
  if (drag.i === target) return;
  const from = s7Ed.model.days[drag.i];
  if (!from?.[drag.kind]?.[drag.k]) return;
  if (drag.kind === 'takes' || drag.kind === 'cities') s7EdPutTake(s7Ed.model.days[target], drag.kind, s7EdCutTake(from, drag.kind, drag.k));
  else s7Ed.model.days[target][drag.kind].push(...from[drag.kind].splice(drag.k, 1));
  s7Ed.active = target;
  s7EdChanged();
}
window.s7EdDrop = s7EdDrop;

// Antippen der Karte: naechste Kachel suchen und je nach Stand am gewaehlten Tag umschalten
function s7EdMapClick(e) {
  const canvas = document.getElementById('s7-ed-map');
  if (!s7Ed?.img) return;
  const hit = s7HitCell(canvas, e, s7Ed.cells, s7Ed.marker);
  if (hit) s7EdToggle(hit);
}

// Kachel unter dem Tipp (cells/marker wie vom Server, Positionen als Anteil des Bilds) oder null
function s7HitCell(canvas, e, cells, m) {
  if (!canvas || !e || !canvas.width) return null;
  const rect = canvas.getBoundingClientRect();
  const fx = (e.clientX - rect.left) / rect.width;
  const fy = (e.clientY - rect.top) / rect.height;
  const ratio = canvas.height / canvas.width; // y-Anteile in Breiten-Einheiten umrechnen
  let hit = null; let best = Infinity;
  for (const c of cells) {
    const hw = (c.t === 's' ? m.sh_w : m.city) / 2;
    const hh = (c.t === 's' ? m.sh_h : m.city) / 2;
    const dx = Math.abs(fx - c.x); const dy = Math.abs(fy - c.y) * ratio;
    if (dx > hw * 1.25 || dy > hh * 1.25) continue;
    const dist = dx / hw + dy / hh;
    if (dist < best) { best = dist; hit = c; }
  }
  return hit;
}
window.s7EdMapClick = s7EdMapClick;

function s7EdToggle(cell) {
  const days = s7Ed.model.days;
  const i = s7Ed.active;
  const day = days[i];
  const t = [cell.a, cell.b];
  const k = s7EdKey(t);
  const built = s7EdBuild(s7Ed.model);
  const before = built.days[i].before;
  let cut = { item: t, to: null };
  const idxIn = (list, fn = s7EdKey) => list.findIndex((x) => fn(x) === k);
  if (cell.t === 's') {
    let n;
    if ((n = idxIn(day.takes)) >= 0) s7EdCutTake(day, 'takes', n);
    else if ((n = idxIn(day.release, (r) => s7EdKey(r.t))) >= 0) day.release.splice(n, 1);
    else if (before.held.has(k)) day.release.push({ t, to: 'frei' });
    else {
      // spaeter geplant? dann auf diesen Tag vorziehen
      for (let d = i + 1; d < days.length; d++) {
        const p = days[d].takes.findIndex((x) => s7EdKey(x) === k);
        if (p >= 0) { cut = s7EdCutTake(days[d], 'takes', p); break; }
      }
      s7EdPutTake(day, 'takes', cut);
    }
  } else {
    let n;
    if ((n = idxIn(day.cities)) >= 0) s7EdCutTake(day, 'cities', n);
    else if ((n = idxIn(day.drops)) >= 0) day.drops.splice(n, 1);
    else if (before.cities.has(k)) day.drops.push(t);
    else {
      for (let d = i + 1; d < days.length; d++) {
        const p = days[d].cities.findIndex((x) => s7EdKey(x) === k);
        if (p >= 0) { cut = s7EdCutTake(days[d], 'cities', p); break; }
      }
      s7EdPutTake(day, 'cities', cut);
    }
  }
  s7EdChanged();
}

// ── Speichern & Co. ──
async function s7EdPost(path, body) {
  return fetchJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, discord_id: authMember?.discord_id || '' }),
  });
}

// Speichern bzw. Zuruecknehmen nur auf dem neuesten Stand: Hat inzwischen jemand (oder der Scan) gespeichert, meldet der Server
// stale, und es wird erst nach Rueckfrage ueberschrieben. false = abgebrochen, nichts gespeichert.
async function s7EdPostFresh(path, body) {
  let r = await s7EdPost(path, body);
  while (r?.stale) {
    if (!window.confirm(s7EdStaleText(r.stale))) return false;
    r = await s7EdPost(path, { ...body, force: r.stale.rev });
  }
  return true;
}

function s7EdStaleText(stale) {
  const kinds = { done: 'Stronghold ({t}) eingenommen', done_cities: 'Stadt ({t}) eingenommen', released: 'Stronghold ({t}) abgegeben', dropped: 'Stadt ({t}) abgegeben' };
  const lost = (stale.lost || []).map((x) => `• ${s7EdLabel(x.date)}: ${trf(kinds[x.kind], { t: `${x.a}|${x.b}` })}`);
  const at = String(stale.at || '').slice(0, 16).replace(/^(\d+)-(\d+)-(\d+) /, '$3.$2.$1, ');
  return [
    trf('Es gibt schon einen neueren Stand vom {at}. Er würde zurückgedreht.', { at }),
    lost.length ? `${tr('Diese neueren Haken gingen verloren:')}\n${lost.slice(0, 12).join('\n')}${lost.length > 12 ? '\n…' : ''}` : tr('Haken gehen keine verloren, aber neuere Änderungen am Plan.'),
    tr('Trotzdem überschreiben? Mit „Abbrechen“ bleibt der neuere Stand.'),
  ].join('\n\n');
}

async function s7EdSave() {
  if (!s7Ed) return;
  const warn = s7EdBuild(s7Ed.model).days.reduce((n, d) => n + d.warnings.length, 0);
  if (warn && !window.confirm(trf('Der Plan hat {n} Warnungen. Trotzdem speichern?', { n: warn }))) return;
  try {
    if (!await s7EdPostFresh('/s7-plan/save', { plan: s7Ed.planId, rev: s7Ed.rev, title: s7Ed.title, model: s7Ed.model })) {
      toast(tr('Nicht gespeichert. Für den neueren Stand den Plan neu laden.'));
      return;
    }
    toast(tr('✓ gespeichert'), 'ok');
    const id = s7Ed.planId; const active = s7Ed.active;
    s7Ed.dirty = false;
    await s7LoadStatus();
    await s7EditorOpen(id);
    if (s7Ed) { s7Ed.active = Math.min(active, s7Ed.model.days.length - 1); s7EdRender(); }
  } catch (e) {
    toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || ''));
  }
}
window.s7EdSave = s7EdSave;

async function s7EdUndo() {
  if (!s7Ed || !window.confirm(tr('Letzte Speicherung zurücknehmen? Dann gilt wieder der Stand davor.'))) return;
  try {
    const id = s7Ed.planId;
    if (!await s7EdPostFresh('/s7-plan/undo', { plan: id, rev: s7Ed.rev })) return;
    toast(tr('Zurückgenommen'), 'ok');
    s7Ed = null;
    await s7LoadStatus();
    await s7EditorOpen(id);
  } catch (e) { toast(tr('Fehlgeschlagen') + ': ' + (e?.message || '')); }
}
window.s7EdUndo = s7EdUndo;

async function s7EdReset() {
  const plan = s7Data.plans.find((p) => p.id === s7Ed?.planId);
  if (!plan) return;
  const ask = plan.source === 'app' ? tr('Diesen Plan löschen?') : tr('Alle Änderungen aus der App verwerfen und den Startstand wiederherstellen?');
  if (!window.confirm(ask)) return;
  try {
    await s7EdPost('/s7-plan/reset', { plan: plan.id });
    s7Ed = null;
    await s7LoadStatus();
    toast(tr('Erledigt'), 'ok');
  } catch (e) { toast(tr('Fehlgeschlagen') + ': ' + (e?.message || '')); }
}
window.s7EdReset = s7EdReset;

async function s7EditorNewPlan() {
  const title = window.prompt(tr('Name des neuen Plans:'), 'Season 7 Route');
  if (title === null) return;
  try {
    const r = await s7EdPost('/s7-plan/new', { title });
    await s7LoadStatus();
    await s7EditorOpen(r.plan);
  } catch (e) { toast(tr('Fehlgeschlagen') + ': ' + (e?.message || '')); }
}
window.s7EditorNewPlan = s7EditorNewPlan;

// Schnell bestaetigen auf der Seite (ohne Editor): Kachel des Tages als erledigt markieren bzw. zuruecknehmen.
// kind: takes/cities = eingenommen, release/drops = abgegeben (Stronghold bzw. Stadt)
const S7_QUICK_KINDS = {
  takes: ['strongholds', 'done'], cities: ['cities', 'done_cities'],
  release: ['release', 'released'], drops: ['cities_return_items', 'dropped'],
};
async function s7QuickDone(planId, date, kind, nr, want) {
  const plan = s7Data?.plans?.find((p) => p.id === planId);
  const built = plan?.days?.find((d) => d.date === date);
  const [items, list] = S7_QUICK_KINDS[kind] || [];
  const entry = built?.[items]?.find((x) => x.nr === nr);
  if (!plan?.model || !entry?.tile) return;
  if (s7Ed?.planId === planId && s7Ed.dirty) { toast(tr('Erst die Änderungen im Editor speichern.')); return; }
  const model = s7EdNormalize(JSON.parse(JSON.stringify(plan.model)));
  const day = model.days.find((d) => d.date === date);
  if (!day) return;
  const n = day[list].findIndex((x) => s7EdKey(x) === s7EdKey(entry.tile));
  if (want !== undefined && (n < 0) !== want) { toast(tr('Stand war veraltet und ist neu geladen. Der Haken stimmt schon.'), 'ok'); return; }
  if (n >= 0) day[list].splice(n, 1); else day[list].push(entry.tile);
  s7EdStampGone(day, list, entry.tile, n < 0);
  try {
    const r = await s7EdPost('/s7-plan/save', { plan: planId, rev: plan.rev || 0, title: plan.title, model }); // Haken = eigener Ist-Stand (Server)
    if (r?.stale) { // inzwischen neuer gespeichert: neuen Stand laden und nur diesen einen Haken darin setzen
      await s7LoadStatus();
      if (want === undefined) return s7QuickDone(planId, date, kind, nr, n < 0);
      throw new Error(tr('Der Plan wird gerade geändert, bitte noch einmal.'));
    }
    toast(n >= 0 ? tr('Zurückgenommen') : tr('✓ als erledigt bestätigt'), 'ok');
    if (s7Ed?.planId === planId) s7Ed = null;
    await s7LoadStatus();
  } catch (e) { toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || '')); }
}
window.s7QuickDone = s7QuickDone;

// Resi je Stufe (L1–L6) aendern
async function s7SaveResiLevels() {
  const levels = {};
  document.querySelectorAll('[data-s7-level]').forEach((el) => { levels[el.dataset.s7Level] = Number(el.value || 0); });
  try {
    await s7EdPost('/s7-resi/levels', { levels });
    toast(tr('✓ gespeichert'), 'ok');
    await s7LoadStatus();
  } catch (e) { toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || '')); }
}
window.s7SaveResiLevels = s7SaveResiLevels;

// ── Ist-Stand (R4/R5) ──
// Was die Allianz gerade wirklich haelt, unabhaengig vom Plan (z. B. eine Kachel, die jemand auf eigene Faust
// genommen hat). Antippen auf der Karte schaltet Stronghold/Stadt um und speichert sofort (POST /s7-actual),
// unten „Rückgängig“. Der Server rechnet damit alle Plaene ab dem aktuellen Tag neu (plan.actual, Warnungen).
// Karte: Ausschnitt des gueltigen Plans (Raster ist bei allen Plaenen gleich).
// Oben waehlt man, wem eine Kachel gehoert: „Wir“ oder eine andere Allianz (ZpA, Wolf, … oder ein neuer Name).
// Fremde Kacheln stehen in state.others ({t, a, b, by}); dieselbe Kachel kann nur einem gehoeren.

let s7ActOpen = false;            // Karte aufgeklappt
let s7ActWhole = true;            // ganze Serverkarte (sonst Ausschnitt des Plans); andere Allianzen stehen ueberall
let s7ActBig = false;             // Karte in voller Groesse (scrollen statt einpassen), fuer kleine Kacheln am Handy
let s7ActQueue = Promise.resolve();
let s7ActPending = 0;
let s7ActOwner = '';               // gewaehlte andere Allianz ('' = die erste der Liste)
let s7ActClaim = false;            // an: Antippen setzt „beantragt“ (gestrichelt) statt „eingenommen“
const S7_ACT_OWNERS = ['ZpA', 'Wolf', 'Nxu1', 'Nxu2'];
const S7_ACT_FREE = '*frei';        // „Besitzer“ zum Antippen: Kachel ist fuer uns freigegeben (state.free)

// Andere Allianzen zum Auswaehlen: feste Namen (ohne die eigene), die verbundenen (actual.linked: Nxu1, Nxu2, 1DVA;
// ihre abgehakten Kacheln sind gesperrt, Einnahmen ausserhalb des Plans lassen sich eintragen, geplante hakt der
// Server dort ab) und alle, die schon im Ist-Stand stehen.
function s7ActualOwners() {
  const own = String(typeof getEffectiveAllianceForApi === 'function' ? getEffectiveAllianceForApi() || '' : '').toLowerCase();
  const names = [...S7_ACT_OWNERS, ...(s7Data?.actual?.linked || []), ...(s7Data?.actual?.others || []).map((o) => o.by)];
  if (s7ActOwner) names.push(s7ActOwner);
  const seen = new Set();
  return names.filter((n) => {
    const k = String(n).toLowerCase();
    if (!n || k === own || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// Besitzer, den Antippen setzt: gewaehlt oder die erste andere Allianz
function s7ActualOwner() {
  return s7ActOwner || s7ActualOwners()[0] || '';
}

function s7ActualPlan() {
  const plans = (s7Data?.plans || []).filter((p) => p.has_base && p.cells?.length);
  return plans.find((p) => !p.variant) || plans[0] || null;
}

// Karte zum Eintragen: die ganze Serverkarte (s7Data.world), wenn es sie gibt und sie gewaehlt ist, sonst der
// Ausschnitt des gueltigen Plans. { id, cells, marker, view }
function s7ActualGeo() {
  const w = s7Data?.world;
  if (w?.cells?.length && (s7ActWhole || !s7ActualPlan())) {
    return { id: 'full', cells: w.cells, marker: w.marker || { sh_w: 0.05, sh_h: 0.026, city: 0.032 }, view: null };
  }
  const plan = s7ActualPlan();
  return plan ? { id: plan.id, cells: plan.cells, marker: plan.marker || { sh_w: 0.09, sh_h: 0.046, city: 0.056 }, view: plan.view } : null;
}

function s7ActualState() {
  const a = s7Data?.actual;
  return { sh: (a?.sh || []).map((t) => [t[0], t[1]]), cities: (a?.cities || []).map((t) => [t[0], t[1]]),
    others: (a?.others || []).map((o) => ({ t: o.t, a: o.a, b: o.b, by: o.by, ...(o.claim ? { claim: true } : {}), ...(o.plan ? { plan: true } : {}) })),
    free: (a?.free || []).map((o) => ({ t: o.t, a: o.a, b: o.b })) };
}

// „2026-12-16 07:12:03“ → „16.12. 07:12“ (Serverzeit, ohne Umrechnung)
function s7ActualTime(at) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(at || ''));
  return m ? `${m[3]}.${m[2]}. ${m[4]}:${m[5]}` : '';
}

function s7ActualPanelHtml() {
  if (!s7ActualGeo()) return '';
  const a = s7Data.actual;
  const entered = (a?.others || []).filter((o) => !o.plan); // ohne die aus den Haken verbundener Allianzen
  const info = a && (a.others || []).length
    ? (a.at ? tr('Stand') + ' ' + s7ActualTime(a.at) + ' · ' : '') + trf('{n} fremde Kacheln', { n: a.others.length })
    : tr('Noch keine Kacheln anderer Allianzen eingetragen.');
  const owner = s7ActualOwner();
  const body = s7ActOpen ? `
      <div class="s7-resi-hint">${escHtml(tr('Hier stehen nur Kacheln anderer Allianzen. Was wir halten, kommt aus den Haken im Plan (erledigt); was verbundene Allianzen (Nxu1, Nxu2, 1DVA) abgehakt haben, steht automatisch mit ihrem Namen drin. Speichert sofort und gilt für alle Pläne (bei Nxu1 und Nxu2 für beide gemeinsam): Karte und Warnungen rechnen ab heute damit.'))}</div>
      <div class="s7-resi-hint">${escHtml(tr('Nimmt eine verbundene Allianz eine Kachel ein, die in ihrem Plan bis heute geplant ist, wird sie dort automatisch abgehakt; sonst bleibt sie hier mit ihrem Namen stehen (z. B. aus Versehen eingenommen).'))}</div>
      <div class="s7-resi-hint">${escHtml(tr('Oben den Namen wählen, dann antippen. Nochmal tippen mit demselben Namen macht die Kachel wieder frei.'))}</div>
      <div class="s7-ed-bar s7-act-bar s7-act-owners">
        <span class="s7-act-label">${escHtml(tr('Antippen setzt Besitzer:'))}</span>
        ${s7ActualOwners().map((n) => `<button class="flt s7-own s7-own-${s7OwnerIndex(n)}${owner.toLowerCase() === n.toLowerCase() ? ' on' : ''}" type="button" data-action="s7ActualSetOwner" data-args="${lwArgs(n)}">${escHtml(n)}</button>`).join('')}
        <button class="flt" type="button" data-action="s7ActualNewOwner">＋ ${escHtml(tr('Andere Allianz'))}</button>
        <button class="flt s7-own-free${owner === S7_ACT_FREE ? ' on' : ''}" type="button" data-action="s7ActualSetOwner" data-args="${lwArgs(S7_ACT_FREE)}" title="${escHtml(tr('Die Vorbesitzerin hat die Kachel für uns freigegeben: in der Planung steht dann nichts mehr darauf (kein „ZpA✓“, kein „neu“)'))}">✓ ${escHtml(tr('frei (freigegeben)'))}</button>
        <button class="flt${s7ActClaim ? ' on' : ''}" type="button" data-action="s7ActualToggleClaim">┅ ${escHtml(tr('nur beantragt (gestrichelt)'))}</button>
      </div>
      <div class="s7-ed-bar s7-act-bar">
        ${s7Data?.world?.cells?.length ? `<button class="flt${s7ActWhole ? ' on' : ''}" type="button" data-action="s7ActualSetWhole" data-args="${lwArgs(!s7ActWhole)}">🗺 ${escHtml(tr('Ganze Karte'))}</button>` : ''}
        <button class="flt${s7ActBig ? ' on' : ''}" type="button" data-action="s7ActualSetBig" data-args="${lwArgs(!s7ActBig)}">🔍 ${escHtml(tr('Groß'))}</button>
        ${entered.length || (a?.free || []).length ? `<button class="flt" type="button" data-action="s7ActualClear">🗑 ${escHtml(tr('Alles leeren'))}</button>` : ''}
      </div>
      <div class="s7-daymap-wrap s7-act-mapwrap${s7ActBig ? ' s7-zoom' : ''}"><canvas id="s7-act-map" class="s7-daymap s7-ed-map" data-action="s7ActualMapClick" data-args="${lwArgs(LW_EVENT)}"></canvas></div>` : '';
  return `<section class="panel s7-actual" id="s7-actual">
      <div class="panel-head s7-plan-head">
        <div class="s7-plan-title">📍 ${escHtml(tr('Ist-Stand'))}</div>
        <span class="panel-sub">${escHtml(info)}</span>
        ${document.getElementById('page-s7s') ? `<button class="flt" type="button" data-action="s7OpenScanner">📷 ${escHtml(tr('Scannen (Screenshots/Video)'))}</button>` : ''}
        <button class="flt${s7ActOpen ? ' on' : ''}" type="button" data-action="s7ActualToggle">${escHtml(s7ActOpen ? tr('Karte schließen') : tr('Ist-Stand eintragen'))}</button>
      </div>${body}
    </section>`;
}
window.s7ActualPanelHtml = s7ActualPanelHtml;

function s7ActualRerender() {
  const box = document.getElementById('s7-actual');
  if (!box) return;
  box.outerHTML = s7ActualPanelHtml();
  s7ActualDraw();
}

function s7ActualSetWhole(on) { s7ActWhole = !!on; s7ActualRerender(); }
window.s7ActualSetWhole = s7ActualSetWhole;
function s7ActualSetBig(on) { s7ActBig = !!on; s7ActualRerender(); }
window.s7ActualSetBig = s7ActualSetBig;

// Ist-Stand aus Screenshots oder einer Bildschirmaufnahme der Karte holen: S7-Scanner (/s7/scan, web-scanner-onnx/s7.html)
function s7OpenScanner() { showPage('s7s'); }
window.s7OpenScanner = s7OpenScanner;

function s7ActualToggle() {
  s7ActOpen = !s7ActOpen;
  s7ActualRerender();
}
window.s7ActualToggle = s7ActualToggle;

async function s7ActualDraw() {
  const canvas = document.getElementById('s7-act-map');
  const plan = s7ActualPlan();
  const geo = s7ActualGeo();
  if (!canvas || !geo) return;
  let img;
  try { img = await s7FullImage(); } catch (_) { toast(tr('Karte konnte nicht geladen werden.')); return; }
  if (s7ActualGeo()?.id !== geo.id) return; // inzwischen umgeschaltet: der neuere Aufruf zeichnet
  const { ctx, W, H } = s7PaintBase(canvas, img, geo.view);
  const m = geo.marker;
  const state = s7ActualState();
  const sh = new Set(state.sh.map(s7EdKey)); const cities = new Set(state.cities.map(s7EdKey));
  const others = new Map(state.others.filter((o) => !o.claim).map((o) => [o.t + s7EdKey([o.a, o.b]), o.by]));
  const claims = state.others.filter((o) => o.claim);
  // Nummern im gueltigen Plan und was dort laut Plan schon da sein muesste
  const nr = new Map(); const missing = new Set();
  for (const x of plan?.actual || plan?.owned || []) {
    if (x.a == null) continue;
    const k = x.t + s7EdKey([x.a, x.b]);
    if (x.nr) nr.set(k, x.nr);
    if (x.state === 'missing') missing.add(k);
  }
  for (const d of plan?.days || []) {
    for (const s of d.strongholds || []) if (s.tile && !nr.has('s' + s7EdKey(s.tile))) nr.set('s' + s7EdKey(s.tile), s.nr);
    for (const c of d.cities || []) if (c.tile && !nr.has('c' + s7EdKey(c.tile))) nr.set('c' + s7EdKey(c.tile), c.nr);
  }
  const lw = W * (geo.id === 'full' ? 0.0022 : 0.004);
  const rect = (x, y, w, h, fill, stroke, width, dash) => {
    ctx.save(); ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    ctx.restore();
  };
  const text = (t, x, y, size, color) => {
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.2; ctx.strokeStyle = '#fff'; ctx.strokeText(t, x, y);
    ctx.fillStyle = color; ctx.fillText(t, x, y);
  };
  for (const c of geo.cells) {
    const k = s7EdKey([c.a, c.b]);
    const x = c.x * W, y = c.y * H;
    const n = nr.get(c.t + k);
    if (c.t === 's') {
      const w = m.sh_w * W, h = m.sh_h * W;
      if (sh.has(k)) {
        rect(x, y, w, h, s7OwnColor() + 'e6', n ? s7OwnDark() : '#000', lw * 2.6, n ? null : [lw * 3, lw * 2]);
        text(n ? `${n} ✓` : '✓', x, y, h * 0.6, '#222');
      } else if (others.has('s' + k)) {
        const by = others.get('s' + k);
        rect(x, y, w, h, s7OwnerColor(by) + 'e6', missing.has('s' + k) ? '#c62828' : s7OwnerDark(by), lw * 2.6, missing.has('s' + k) ? [lw * 3, lw * 2] : null);
        text(String(by).slice(0, 6), x, y - (n ? h * 0.15 : 0), h * 0.42, s7OwnerDark(by));
        if (n) text(String(n), x, y + h * 0.28, h * 0.3, '#333');
      } else if (missing.has('s' + k)) {
        rect(x, y, w, h, 'rgba(198,40,40,0.15)', '#c62828', lw * 1.8, [lw * 3, lw * 2]);
        text(`${n} ✗`, x, y, h * 0.55, '#c62828');
      }
    } else {
      const s = m.city * W;
      if (cities.has(k)) {
        rect(x, y, s, s, s7OwnColor() + 'e6', s7OwnDark(), lw * 2.6);
        text(n ? `${n}✓` : '✓', x, y, s * 0.46, '#222');
      } else if (others.has('c' + k)) {
        const by = others.get('c' + k);
        rect(x, y, s, s, s7OwnerColor(by) + 'e6', s7OwnerDark(by), lw * 2.6);
        text(String(by).slice(0, 5), x, y, s * 0.3, s7OwnerDark(by));
      } else if (missing.has('c' + k)) {
        rect(x, y, s, s, 'rgba(198,40,40,0.15)', '#c62828', lw * 1.8, [lw * 3, lw * 2]);
        text(`${n}✗`, x, y, s * 0.42, '#c62828');
      }
    }
  }
  const cellAt = new Map(geo.cells.map((c) => [c.t + s7EdKey([c.a, c.b]), c]));
  for (const o of claims) {
    const c = cellAt.get(o.t + s7EdKey([o.a, o.b]));
    if (c) s7DrawClaim(ctx, c.x * W, c.y * H, (o.t === 's' ? m.sh_w : m.city) * W, (o.t === 's' ? m.sh_h : m.city) * W, o.by, lw * 1.5);
  }
  // Wer war wo auf den uebrigen Kacheln (eigene, fremde, fehlende, beantragte und freigegebene zeichnet die Karte selbst)
  const drawn = new Set();
  for (const c of geo.cells) {
    const k = s7EdKey([c.a, c.b]);
    if ((c.t === 's' ? sh : cities).has(k) || others.has(c.t + k) || missing.has(c.t + k)) drawn.add(s7PosKey(c.t, c.x, c.y));
  }
  s7DrawHistLayer(ctx, geo.cells, W, H, m, lw, drawn, { now: false, claim: false });
  for (const o of state.free) {
    const c = cellAt.get(o.t + s7EdKey([o.a, o.b]));
    if (c && !others.has(o.t + s7EdKey([o.a, o.b]))) s7DrawFree(ctx, c.x * W, c.y * H, (o.t === 's' ? m.sh_w : m.city) * W, (o.t === 's' ? m.sh_h : m.city) * W, lw * 1.5);
  }
}

// Fuer uns freigegebene Kachel auf der Ist-Stand-Karte: gruen gestrichelt mit „frei“ (in der Planung bleibt sie leer)
function s7DrawFree(ctx, x, y, w, h, lw) {
  ctx.save();
  ctx.setLineDash([lw * 2.2, lw * 1.4]);
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
  ctx.fillStyle = 'rgba(46,203,122,0.35)'; ctx.fill();
  ctx.lineWidth = lw * 1.6; ctx.strokeStyle = '#1b8a4f'; ctx.stroke();
  ctx.setLineDash([]);
  const t = tr('frei');
  let size = h * (w === h ? 0.3 : 0.4);
  size = s7FitSize(ctx, t, w * 0.86, size);
  ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const tw = ctx.measureText(t).width;
  ctx.beginPath(); ctx.roundRect(x - tw / 2 - size * 0.25, y - size * 0.62, tw + size * 0.5, size * 1.24, size * 0.3);
  ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
  ctx.fillStyle = '#0d4d2b'; ctx.fillText(t, x, y);
  ctx.restore();
}
window.s7ActualDraw = s7ActualDraw;

// Speichern (der Reihe nach, damit schnelle Tipps nicht durcheinander ankommen); danach alle Plaene neu laden
function s7ActualSave(state, undoState, text) {
  s7Data.actual = { ...(s7Data.actual || { versions: 0 }), sh: state.sh, cities: state.cities, others: state.others, free: state.free };
  s7ActualDraw();
  s7ActPending++;
  s7ActQueue = s7ActQueue
    .then(() => s7EdPost('/s7-actual', state))
    .then((r) => {
      for (const x of r?.ticked || []) {
        toast(trf('{what} im Plan von {by} abgehakt ({date})', { what: x.t === 's' ? 'Stronghold' : tr('Stadt'), by: x.by, date: s7ActualTime(x.date + ' 00:00').split(' ')[0] }), 'ok');
      }
      if (undoState && typeof lwToastUndo === 'function') lwToastUndo(text, () => s7ActualSave(undoState, null, ''));
      else toast(tr('✓ gespeichert'), 'ok');
    })
    .catch((e) => toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || '')))
    .finally(() => { if (--s7ActPending === 0) s7LoadStatus(); });
}

function s7ActualMapClick(e) {
  const geo = s7ActualGeo();
  if (!geo) return; // noch nicht gezeichnet: s7HitCell
  const hit = s7HitCell(document.getElementById('s7-act-map'), e, geo.cells, geo.marker);
  if (!hit) return;
  const before = s7ActualState();
  const state = s7ActualState();
  const k = s7EdKey([hit.a, hit.b]);
  const o = state.others.findIndex((x) => x.t === hit.t && s7EdKey([x.a, x.b]) === k);
  const prevBy = o >= 0 ? state.others[o].by : '';
  const prevClaim = o >= 0 && !!state.others[o].claim;
  // Eigene und die der Allianzen derselben Karte kommen aus den Haken im Plan, hier nicht aenderbar
  if ((hit.t === 's' ? state.sh : state.cities).some((x) => s7EdKey(x) === k) || (o >= 0 && state.others[o].plan)) {
    toast(tr('Diese Kachel kommt aus den Haken im Plan (erledigt). Dort ändern.'));
    return;
  }
  const owner = s7ActualOwner();
  if (!owner) return;
  const what = hit.t === 's' ? `Stronghold L${hit.level}` : `${tr('Stadt')} Lv.${hit.level}`;
  const f = state.free.findIndex((x) => x.t === hit.t && s7EdKey([x.a, x.b]) === k);
  if (f >= 0) state.free.splice(f, 1);
  // „frei“: fuer uns freigegeben (nochmal tippen nimmt es zurueck); ersetzt einen fremden Besitzer bzw. Antrag
  if (owner === S7_ACT_FREE) {
    if (f < 0) {
      if (o >= 0) state.others.splice(o, 1);
      state.free.push({ t: hit.t, a: hit.a, b: hit.b });
    }
    s7ActualSave(state, before, `📍 ${what}: ${f >= 0 ? tr('nicht mehr freigegeben') : tr('frei (freigegeben)')}`);
    return;
  }
  // gleicher Besitzer nochmal = frei, sonst neuer Besitzer
  if (o >= 0) state.others.splice(o, 1);
  let msg;
  if (prevBy.toLowerCase() === owner.toLowerCase() && prevClaim === s7ActClaim) {
    msg = tr('frei');
  } else {
    state.others.push({ t: hit.t, a: hit.a, b: hit.b, by: owner, ...(s7ActClaim ? { claim: true } : {}) });
    msg = s7ActClaim ? `${owner} (${tr('beantragt')})` : owner;
  }
  s7ActualSave(state, before, `📍 ${what}: ${msg}`);
}
window.s7ActualMapClick = s7ActualMapClick;

function s7ActualClear() {
  if (!window.confirm(tr('Ist-Stand ganz leeren?'))) return;
  const state = s7ActualState();
  s7ActualSave({ ...state, others: state.others.filter((o) => o.plan), free: [] }, s7ActualState(), tr('📍 Ist-Stand geleert'));
}
window.s7ActualClear = s7ActualClear;

function s7ActualToggleClaim() {
  s7ActClaim = !s7ActClaim;
  s7ActualRerender();
}
window.s7ActualToggleClaim = s7ActualToggleClaim;

function s7ActualSetOwner(name) {
  s7ActOwner = String(name || '');
  s7ActualRerender();
}
window.s7ActualSetOwner = s7ActualSetOwner;

function s7ActualNewOwner() {
  const name = window.prompt(tr('Name der Allianz (z. B. Tag wie ZpA):'), '');
  const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 30);
  if (!clean) return;
  s7ActualSetOwner(clean);
}
window.s7ActualNewOwner = s7ActualNewOwner;
