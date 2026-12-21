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

let s7Ed = null; // { planId, title, model, active, cells, marker, img, drag }
let s7EdHist = true; // Karte zeigt, wo andere Allianzen sind, waren und wo noch keiner war (s7Data.history)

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

// Wie seasonBuildDays (PHP): je Tag Bestand nach dem Tag, Nummern, Warnungen
function s7EdBuild(model) {
  const order = new Map(); const cityNo = new Map();
  const held = new Map(); const cities = new Map();
  const out = [];
  for (const d of model.days) {
    const warn = [];
    const before = { held: new Map(held), cities: new Map(cities) };
    for (const r of d.release) {
      if (!held.has(s7EdKey(r.t))) warn.push(tr('Abgabe einer Kachel, die nicht gehalten wird'));
      held.delete(s7EdKey(r.t));
    }
    for (const c of d.drops) {
      if (!cities.has(s7EdKey(c))) warn.push(tr('Rückgabe einer Stadt, die nicht gehalten wird'));
      cities.delete(s7EdKey(c));
    }
    for (const c of d.cities) {
      if (!s7EdCitySh(c).some((s) => held.has(s7EdKey(s)))) warn.push(trf('Stadt {n} grenzt an keinen eigenen Stronghold', { n: cityNo.get(s7EdKey(c)) || cityNo.size + 1 }));
      if (!cityNo.has(s7EdKey(c))) cityNo.set(s7EdKey(c), cityNo.size + 1);
      cities.set(s7EdKey(c), c);
    }
    if (cities.size > 8) warn.push(tr('Mehr als 8 Städte'));
    // wie seasonHoldCap im Server: 6 + 1 je Stadt, vor hold_max.until hoechstens hold_max.max
    const hm = s7Data?.hold_max;
    const cap = hm && d.date < hm.until ? Math.min(6 + cities.size, hm.max) : 6 + cities.size;
    const start = !held.size && !cities.size; // Einstieg: L1 am Rand
    const adjacent = (t) => (start && s7EdShLevel(t[0], t[1]) === 1)
      || [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => held.has(s7EdKey([t[0] + dx, t[1] + dy])))
      || [...cities.values()].some((c) => s7EdCitySh(c).some((x) => s7EdKey(x) === s7EdKey(t)));
    for (const t of d.takes) {
      if (!order.has(s7EdKey(t))) order.set(s7EdKey(t), order.size + 1);
      if (held.has(s7EdKey(t))) warn.push(trf('Stronghold {n} wird schon gehalten', { n: order.get(s7EdKey(t)) }));
    }
    // Reihenfolge innerhalb des Tages egal: so lange nehmen, wie etwas angrenzt
    let open = d.takes.filter((t) => !held.has(s7EdKey(t)));
    for (let progress = true; open.length && progress;) {
      progress = false;
      for (const t of open) if (adjacent(t)) { held.set(s7EdKey(t), t); progress = true; }
      open = open.filter((t) => !held.has(s7EdKey(t)));
    }
    for (const t of open) {
      warn.push(trf('Stronghold {n} grenzt nicht an eigenes Gebiet', { n: order.get(s7EdKey(t)) }));
      held.set(s7EdKey(t), t);
    }
    if (held.size > cap) warn.push(trf('Zu viele Strongholds: {a} von {b}', { a: held.size, b: cap }));
    out.push({ before, held: new Map(held), cities: new Map(cities), cap, warnings: [...new Set(warn)] });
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
    planId, title: plan.title, model: s7EdNormalize(JSON.parse(JSON.stringify(plan.model))), active: Math.max(0, idx),
    cells: plan.cells || [], marker: plan.marker || { sh_w: 0.09, sh_h: 0.046, city: 0.056 }, img: null, drag: null, dirty: false,
  };
  if (!s7Ed.model.days.length) s7Ed.model.days.push(s7EdEmptyDay(today));
  s7EdRender();
  try {
    const img = new Image();
    img.src = await s7ImageUrl(planId, 'base');
    await img.decode();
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
    return `<span class="s7-chip ${cls}${done ? ' s7-chip-done' : ''}" draggable="true"
      data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, kind, k)}">${text}${done ? ` <span class="s7-done-tag">✓ ${escHtml(tr('erledigt'))}</span>` : ''}${doneBtn}
      <button type="button" class="s7-ed-x" title="${escHtml(tr('Entfernen'))}" data-action="s7EdRemove" data-args="${lwArgs(i, kind, k)}" data-stop="click">✕</button></span>`;
  };
  // vor heute, alles abgehakt, nicht gewaehlt: eingeklappt (Knopf „frühere Tage“, pages/s7.js)
  const pastClosed = (d, i) => d.date < s7Data.today && i !== s7Ed.active
    && ['takes', 'cities', 'release', 'drops'].every((kind) => d[kind].every((x) => isDone(d, kind, kind === 'release' ? x.t : x)));
  const pastCount = s7Ed.model.days.filter(pastClosed).length;
  const days = s7Ed.model.days.map((d, i) => {
    const b = built.days[i];
    const chips = [
      ...d.cities.map((c, k) => chip(i, 'cities', k, `🏙 ${escHtml(tr('Stadt'))} ${cityOf(c)} · Lv.${s7EdCityLevel(c[0], c[1])}`, 's7-chip-city')),
      ...d.takes.map((t, k) => {
        const st = s7LevelState(s7EdShLevel(t[0], t[1]), d.date);
        return chip(i, 'takes', k, `🏯 SH ${nrOf(t)} · L${s7EdShLevel(t[0], t[1])}${st ? ` <span class="s7-res-tag">${escHtml(st.text)}</span>` : ''}`, 's7-chip-sh' + (st ? ' s7-res-' + st.state : ''));
      }),
      ...d.release.map((r, k) => `<span class="s7-chip s7-chip-release${isDone(d, 'release', r.t) ? ' s7-chip-done' : ''}" draggable="true" data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, 'release', k)}">
          ↪ SH ${nrOf(r.t)} ${escHtml(tr('an'))}
          <input class="s7-ed-to" list="s7-ed-to-list" value="${escHtml(r.to)}" data-on-change="s7EdSetReleaseTo" data-args-change="${lwArgs(i, k, LW_VALUE)}" data-stop="click">${goneBits(i, 'release', k, r.t, r.to, 's')}
          <button type="button" class="s7-ed-x" data-action="s7EdRemove" data-args="${lwArgs(i, 'release', k)}" data-stop="click">✕</button></span>`),
      ...d.drops.map((c, k) => `<span class="s7-chip s7-chip-release${isDone(d, 'drops', c) ? ' s7-chip-done' : ''}" draggable="true" data-on-dragstart="s7EdDragStart" data-args-dragstart="${lwArgs(i, 'drops', k)}">
          ↩ ${escHtml(tr('Stadt'))} ${cityOf(c)} ${escHtml(tr('zurück'))} ${escHtml(tr('an'))}
          <input class="s7-ed-to" list="s7-ed-to-list" value="${escHtml(d.drops_to?.[s7EdKey(c)] || 'frei')}" data-on-change="s7EdSetDropTo" data-args-change="${lwArgs(i, k, LW_VALUE)}" data-stop="click">${goneBits(i, 'drops', k, c, d.drops_to?.[s7EdKey(c)] || 'frei', 'c')}
          <button type="button" class="s7-ed-x" data-action="s7EdRemove" data-args="${lwArgs(i, 'drops', k)}" data-stop="click">✕</button></span>`),
    ].join('');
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
  const canUndo = plan && plan.versions > (plan.source === 'app' ? 1 : 0);
  box.innerHTML = `
    <div class="s7-ed">
      <div class="s7-ed-bar">
        <input id="s7-ed-title" class="s7-input s7-ed-title" value="${escHtml(s7Ed.title)}" data-on-input="s7EdSetTitle" data-args-input="${lwArgs(LW_VALUE)}">
        <button class="flt on" type="button" data-action="s7EdSave">💾 ${escHtml(tr('Speichern'))}${s7Ed.dirty ? ' *' : ''}</button>
        <button class="flt" type="button" data-action="s7EditorClose">${escHtml(tr('Schließen'))}</button>
        ${s7Data?.history ? `<button class="flt${s7EdHist ? ' on' : ''}" type="button" data-action="s7EdToggleHist" title="${escHtml(tr('Auf freien Kacheln zeigen, welche Allianz sie gerade hält oder schon einmal hatte und wo noch keiner war'))}">👣 ${escHtml(tr('Wer war wo'))}</button>` : ''}
        ${canUndo ? `<button class="flt" type="button" data-action="s7EdUndo">↶ ${escHtml(tr('Letzte Speicherung zurücknehmen'))}</button>` : ''}
        ${plan?.source === 'app'
          ? `<button class="flt" type="button" data-action="s7EdReset">🗑 ${escHtml(tr('Plan löschen'))}</button>`
          : plan?.versions ? `<button class="flt" type="button" data-action="s7EdReset">⟲ ${escHtml(tr('Startstand wiederherstellen'))}</button>` : ''}
      </div>
      <div class="s7-resi-hint">${escHtml(tr('Tag rechts wählen, dann auf der Karte antippen: neue Kachel nehmen, gehaltene abgeben, nochmal tippen nimmt es zurück. Kacheln lassen sich zwischen Tagen ziehen. Eigene Farbe (wie im Spiel) = gehalten, weiß mit Goldrand = an diesem Tag, grau = wird abgegeben, dunkel = mit der besten Resi noch nicht machbar.'))}</div>
      ${s7EdHist && s7Data?.history ? `<div class="s7-resi-hint">${escHtml(tr('Wer war wo (freie Kacheln): farbig mit Namen = hält die Allianz gerade, ohne Markierung = für uns freigegeben (im Ist-Stand „frei“ eintragen), „Name ✓“ = war schon dort (Ersteinnahme erledigt), gestrichelt mit „?“ = beantragt, grau gestrichelt „neu“ = noch keiner dort gewesen, die Ersteinnahme ist noch offen (bei Städten ab Stufe 3 erst ZpA).'))}</div>` : ''}
      <datalist id="s7-ed-to-list"><option value="frei"></option><option value="zpa"></option><option value="Wolf"></option><option value="Nxu2"></option></datalist>
      <div class="s7-full-grid s7-ed-grid">
        <div class="s7-daymap-wrap s7-ed-mapwrap"><canvas id="s7-ed-map" class="s7-daymap s7-ed-map" data-action="s7EdMapClick" data-args="${lwArgs(LW_EVENT)}"></canvas></div>
        <div>
          <ol class="s7-days${s7ShowPast ? ' s7-show-past' : ''}">${s7PastRowHtml(pastCount)}${days}</ol>
          <button class="flt s7-ed-add" type="button" data-action="s7EdAddDay">＋ ${escHtml(tr('Tag hinzufügen'))}</button>
        </div>
      </div>
    </div>`;
  s7EdDrawMap();
}

// Karte des gewaehlten Tages: Bestand, heutige Aenderungen, spaetere Plaene (schwach), Resi-Machbarkeit
function s7EdDrawMap() {
  const canvas = document.getElementById('s7-ed-map');
  if (!canvas || !s7Ed?.img) return;
  const img = s7Ed.img;
  const W = img.naturalWidth, H = img.naturalHeight;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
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
  const freeAt = (gone, k) => s7RetakeLeft(gone.get(k), day.date); // Reststunden Abklingzeit
  const others = s7EdHist && s7Data?.history ? s7EdOthers() : null;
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
      if (takenToday.has(k)) {
        const done = day.done.some((t) => s7EdKey(t) === k);
        rect(x, y, w, h, done ? 'rgba(180,240,200,0.95)' : 'rgba(255,255,255,0.92)', done ? '#1b8a4f' : '#f0a500', lw * 2.2);
        text(done ? `${nr} ✓` : String(nr), x, y, h * 0.7, done ? '#0d4d2b' : '#c62828');
      } else if (releasedToday.has(k)) {
        const gone = (day.released || []).some((t) => s7EdKey(t) === k);
        rect(x, y, w, h, 'rgba(200,200,200,0.85)', gone ? '#1b8a4f' : '#444', lw * 1.5, gone ? null : [lw * 3, lw * 2]);
        text(gone ? `${nr} ↪✓` : `${nr} ↪`, x, y, h * 0.55, gone ? '#0d4d2b' : '#333');
      } else if (b.held.has(k)) {
        rect(x, y, w, h, s7OwnColor() + 'e6', s7OwnDark(), lw * 2.2);
        text(String(nr), x, y, h * 0.6, '#222');
      } else {
        if (st?.state === 'no') rect(x, y, w, h, 'rgba(0,0,0,0.35)', null);
        if (others && (!beenSh.has(k) || others.now.has('s' + k) || others.free.has('s' + k))) s7EdDrawOthers(ctx, others, 's' + k, x, y, w, h, lw, laterSh.has(k));
        if (laterSh.has(k)) text(`${nr} · ${s7EdLabel(s7Ed.model.days[laterSh.get(k)].date).split(' ')[1]}`, x, y + h * 0.3, h * 0.32, S7_ED_DAY_COLORS[laterSh.get(k) % S7_ED_DAY_COLORS.length]);
        if (beenSh.has(k)) s7DrawBeen(ctx, x, y - h * 0.3, h * 0.34, nr, beenSh.get(k), freeAt(goneSh, k), w * 0.95);
      }
    } else {
      const s = m.city * W;
      const no = built.cityNo.get(k);
      if (citiesToday.has(k)) {
        rect(x, y, s, s, 'rgba(255,243,176,0.95)', '#e09a00', lw * 2.2);
        text(String(no), x, y, s * 0.5, '#a05a00');
        const shield = typeof s7CityShield === 'function' ? s7CityShield(c.level, day.date) : null;
        if (shield) s7DrawShield(ctx, x, y, s, shield);
      } else if (dropsToday.has(k)) {
        rect(x, y, s, s, 'rgba(200,200,200,0.85)', '#444', lw * 1.5, [lw * 3, lw * 2]);
        text(`${no} ↩`, x, y, s * 0.35, '#333');
      } else if (b.cities.has(k)) {
        rect(x, y, s, s, s7OwnColor() + 'e6', s7OwnDark(), lw * 2.2);
        text(String(no), x, y, s * 0.45, '#222');
      } else {
        if (others && (!beenCity.has(k) || others.now.has('c' + k) || others.free.has('c' + k))) s7EdDrawOthers(ctx, others, 'c' + k, x, y, s, s, lw, laterCity.has(k));
        if (laterCity.has(k)) text(`${no || ''}`, x, y + s * 0.3, s * 0.3, S7_ED_DAY_COLORS[laterCity.get(k) % S7_ED_DAY_COLORS.length]);
        if (beenCity.has(k)) s7DrawBeen(ctx, x, y - s * 0.3, s * 0.28, no, beenCity.get(k), freeAt(goneCity, k), s * 0.95);
      }
    }
  }
}

function s7EdToggleHist() {
  s7EdHist = !s7EdHist;
  if (s7Ed) s7EdRender();
}
window.s7EdToggleHist = s7EdToggleHist;

// Andere Allianzen auf der Karte (fuer „Wer war wo“): now = haelt gerade (Ist-Stand, auch Haken der verbundenen
// Allianzen), claim = beantragt, seen = war schon dort (Verlauf), ohne die eigene Allianz. Schluessel 't' + 'a,b'.
function s7EdOthers() {
  const own = String(getEffectiveAllianceForApi() || '').toLowerCase();
  const now = new Map(); const claim = new Map(); const seen = new Map();
  const free = new Set((s7Data?.actual?.free || []).map((o) => o.t + s7EdKey([o.a, o.b])));
  for (const o of s7Data?.actual?.others || []) {
    if (String(o.by).toLowerCase() === own) continue;
    (o.claim ? claim : now).set(o.t + s7EdKey([o.a, o.b]), o.by);
  }
  for (const h of s7Data?.history || []) {
    const names = Object.keys(h.seen || {}).filter((n) => n.toLowerCase() !== own)
      .sort((x, y) => String(h.seen[x]).localeCompare(String(h.seen[y])));
    seen.set(h.t + s7EdKey([h.a, h.b]), names); // auch leer: dann war nur die eigene Allianz dort (nicht „neu“)
  }
  return { now, claim, seen, free };
}

// Freie Kachel (weder gehalten noch an diesem Tag geplant) bei „Wer war wo“ markieren, Mitte (x, y), Groesse w × h.
// Schilder am Rand, damit Stufe und Typ der Karte lesbar bleiben; freigegebene Kacheln bleiben ganz ohne Markierung.
function s7EdDrawOthers(ctx, info, key, x, y, w, h, lw, top) {
  const edge = top ? -1 : 1; // Schild an den unteren Rand, bei spaeter geplanter Kachel (Nummer unten) an den oberen
  const box = (fill, stroke, width, dash) => {
    ctx.save(); ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke();
    ctx.restore();
  };
  const label = (t, color, size, pill, dy = 0) => {
    const y0 = y + dy;
    ctx.save();
    size = s7FitSize(ctx, t, w * 0.86, size);
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (pill) { // weisses Schild, damit der Text nicht in der Beschriftung der Karte untergeht
      const tw = ctx.measureText(t).width;
      ctx.beginPath(); ctx.roundRect(x - tw / 2 - size * 0.25, y0 - size * 0.62, tw + size * 0.5, size * 1.24, size * 0.3);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
    }
    ctx.lineWidth = Math.max(2, size * 0.18); ctx.strokeStyle = '#fff'; ctx.strokeText(t, x, y0);
    ctx.fillStyle = color; ctx.fillText(t, x, y0);
    ctx.restore();
  };
  const round = w === h;
  const now = info.now.get(key);
  if (now) {
    box(s7OwnerColor(now) + '99', s7OwnerDark(now), lw * 1.8);
    label(String(now).slice(0, 6), s7OwnerDark(now), h * (round ? 0.3 : 0.4));
  } else if (info.free.has(key)) {
    // fuer uns freigegeben: nichts drueber, nur das Kartenbild wie im Spiel
  } else if (info.claim.has(key)) {
    s7DrawClaim(ctx, x, y, w, h, info.claim.get(key), lw);
  } else if (info.seen.has(key)) {
    const names = info.seen.get(key);
    if (!names.length) return;
    const last = names[names.length - 1];
    box(null, s7OwnerColor(last), lw * 1.2);
    label(names.map((n) => String(n).slice(0, 5)).join('·') + '✓', s7OwnerDark(last), h * (round ? 0.24 : 0.3), true, edge * h * (round ? 0.34 : 0.36));
  } else {
    // Label unten an den Rand, damit Stufe und Typ der Karte lesbar bleiben
    box(null, '#555', lw * 1.1, [lw * 2, lw * 1.5]);
    label(tr('neu'), '#444', h * (round ? 0.22 : 0.28), true, edge * h * (round ? 0.36 : 0.38));
  }
}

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
  const moveT = d.takes.filter((t) => !doneT.has(s7EdKey(t)));
  const moveC = d.cities.filter((t) => !doneC.has(s7EdKey(t)));
  d.takes = d.takes.filter((t) => doneT.has(s7EdKey(t)));
  d.cities = d.cities.filter((t) => doneC.has(s7EdKey(t)));
  target.takes.unshift(...moveT); target.cities.unshift(...moveC);
  s7Ed.active = days.indexOf(target);
  s7EdChanged();
  toast(trf('{n} Einträge auf {d} verschoben. Passt der Tag danach nicht mehr, „ab hier +1 Tag“ nutzen.', { n: moveT.length + moveC.length, d: s7EdLabel(next) }));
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
  s7Ed.model.days[i][kind].splice(k, 1);
  s7EdChanged();
}
window.s7EdRemove = s7EdRemove;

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
  const [item] = s7Ed.model.days[drag.i]?.[drag.kind]?.splice(drag.k, 1) || [];
  if (!item) return;
  s7Ed.model.days[target][drag.kind].push(item);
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
  const idxIn = (list, fn = s7EdKey) => list.findIndex((x) => fn(x) === k);
  if (cell.t === 's') {
    let n;
    if ((n = idxIn(day.takes)) >= 0) day.takes.splice(n, 1);
    else if ((n = idxIn(day.release, (r) => s7EdKey(r.t))) >= 0) day.release.splice(n, 1);
    else if (before.held.has(k)) day.release.push({ t, to: 'frei' });
    else {
      // spaeter geplant? dann auf diesen Tag vorziehen
      for (let d = i + 1; d < days.length; d++) {
        const p = days[d].takes.findIndex((x) => s7EdKey(x) === k);
        if (p >= 0) { days[d].takes.splice(p, 1); break; }
      }
      day.takes.push(t);
    }
  } else {
    let n;
    if ((n = idxIn(day.cities)) >= 0) day.cities.splice(n, 1);
    else if ((n = idxIn(day.drops)) >= 0) day.drops.splice(n, 1);
    else if (before.cities.has(k)) day.drops.push(t);
    else {
      for (let d = i + 1; d < days.length; d++) {
        const p = days[d].cities.findIndex((x) => s7EdKey(x) === k);
        if (p >= 0) { days[d].cities.splice(p, 1); break; }
      }
      day.cities.push(t);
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

async function s7EdSave() {
  if (!s7Ed) return;
  const warn = s7EdBuild(s7Ed.model).days.reduce((n, d) => n + d.warnings.length, 0);
  if (warn && !window.confirm(trf('Der Plan hat {n} Warnungen. Trotzdem speichern?', { n: warn }))) return;
  try {
    await s7EdPost('/s7-plan/save', { plan: s7Ed.planId, title: s7Ed.title, model: s7Ed.model });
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
    await s7EdPost('/s7-plan/undo', { plan: id });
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
async function s7QuickDone(planId, date, kind, nr) {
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
  if (n >= 0) day[list].splice(n, 1); else day[list].push(entry.tile);
  s7EdStampGone(day, list, entry.tile, n < 0);
  try {
    await s7EdPost('/s7-plan/save', { plan: planId, title: plan.title, model }); // Haken = eigener Ist-Stand (Server)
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
let s7ActImg = null;              // { planId, img } (planId 'full' = ganze Serverkarte)
let s7ActWhole = true;            // ganze Serverkarte (sonst Ausschnitt des Plans); andere Allianzen stehen ueberall
let s7ActBig = false;             // Karte in voller Groesse (scrollen statt einpassen), fuer kleine Kacheln am Handy
let s7ActQueue = Promise.resolve();
let s7ActPending = 0;
let s7ActOwner = '';               // gewaehlte andere Allianz ('' = die erste der Liste)
let s7ActClaim = false;            // an: Antippen setzt „beantragt“ (gestrichelt) statt „eingenommen“
const S7_ACT_OWNERS = ['ZpA', 'Wolf', 'Nxu1', 'Nxu2'];
const S7_ACT_FREE = '*frei';        // „Besitzer“ zum Antippen: Kachel ist fuer uns freigegeben (state.free)

// Andere Allianzen zum Auswaehlen: feste Namen (ohne die eigene) und alle, die schon im Ist-Stand stehen.
// Ohne die Allianzen derselben Karte (actual.linked): deren Kacheln kommen aus ihren Haken.
function s7ActualOwners() {
  const own = String(typeof getEffectiveAllianceForApi === 'function' ? getEffectiveAllianceForApi() || '' : '').toLowerCase();
  const names = [...S7_ACT_OWNERS, ...(s7Data?.actual?.others || []).map((o) => o.by)];
  if (s7ActOwner) names.push(s7ActOwner);
  const seen = new Set((s7Data?.actual?.linked || []).map((n) => String(n).toLowerCase()));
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
// Ausschnitt des gueltigen Plans. { id, cells, marker, url() }
function s7ActualGeo() {
  const w = s7Data?.world;
  if (w?.cells?.length && (s7ActWhole || !s7ActualPlan())) {
    return { id: 'full', cells: w.cells, marker: w.marker || { sh_w: 0.05, sh_h: 0.026, city: 0.032 }, url: () => s7ImageUrl('full', 'full') };
  }
  const plan = s7ActualPlan();
  return plan ? { id: plan.id, cells: plan.cells, marker: plan.marker || { sh_w: 0.09, sh_h: 0.046, city: 0.056 }, url: () => s7ImageUrl(plan.id, 'base') } : null;
}

function s7ActualState() {
  const a = s7Data?.actual;
  return { sh: (a?.sh || []).map((t) => [t[0], t[1]]), cities: (a?.cities || []).map((t) => [t[0], t[1]]),
    others: (a?.others || []).map((o) => ({ t: o.t, a: o.a, b: o.b, by: o.by, ...(o.claim ? { claim: true } : {}) })),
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
  const linked = new Set((a?.linked || []).map((n) => String(n).toLowerCase()));
  const entered = (a?.others || []).filter((o) => !linked.has(String(o.by).toLowerCase()));
  const info = a && (a.others || []).length
    ? (a.at ? tr('Stand') + ' ' + s7ActualTime(a.at) + ' · ' : '') + trf('{n} fremde Kacheln', { n: a.others.length })
    : tr('Noch keine Kacheln anderer Allianzen eingetragen.');
  const owner = s7ActualOwner();
  const body = s7ActOpen ? `
      <div class="s7-resi-hint">${escHtml(tr('Hier stehen nur Kacheln anderer Allianzen. Was wir halten, kommt aus den Haken im Plan (erledigt); was verbundene Allianzen (Nxu1, Nxu2, 1DVA) abgehakt haben, steht automatisch mit ihrem Namen drin. Speichert sofort und gilt für alle Pläne (bei Nxu1 und Nxu2 für beide gemeinsam): Karte und Warnungen rechnen ab heute damit.'))}</div>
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
  if (s7ActImg?.planId !== geo.id) {
    try {
      const img = new Image();
      img.src = await geo.url();
      await img.decode();
      s7ActImg = { planId: geo.id, img };
    } catch (_) { toast(tr('Karte konnte nicht geladen werden.')); return; }
  }
  if (s7ActualGeo()?.id !== geo.id) return; // inzwischen umgeschaltet: der neuere Aufruf zeichnet
  const img = s7ActImg.img;
  const W = img.naturalWidth, H = img.naturalHeight;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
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
    .then(() => {
      if (undoState && typeof lwToastUndo === 'function') lwToastUndo(text, () => s7ActualSave(undoState, null, ''));
      else toast(tr('✓ gespeichert'), 'ok');
    })
    .catch((e) => toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || '')))
    .finally(() => { if (--s7ActPending === 0) s7LoadStatus(); });
}

function s7ActualMapClick(e) {
  const geo = s7ActualGeo();
  if (!geo || s7ActImg?.planId !== geo.id) return;
  const hit = s7HitCell(document.getElementById('s7-act-map'), e, geo.cells, geo.marker);
  if (!hit) return;
  const before = s7ActualState();
  const state = s7ActualState();
  const k = s7EdKey([hit.a, hit.b]);
  const o = state.others.findIndex((x) => x.t === hit.t && s7EdKey([x.a, x.b]) === k);
  const prevBy = o >= 0 ? state.others[o].by : '';
  const prevClaim = o >= 0 && !!state.others[o].claim;
  // Eigene und die der Allianzen derselben Karte kommen aus den Haken im Plan, hier nicht aenderbar
  const linked = (s7Data?.actual?.linked || []).map((n) => String(n).toLowerCase());
  if ((hit.t === 's' ? state.sh : state.cities).some((x) => s7EdKey(x) === k) || linked.includes(prevBy.toLowerCase())) {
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
  const linked = new Set((s7Data?.actual?.linked || []).map((n) => String(n).toLowerCase()));
  const state = s7ActualState();
  s7ActualSave({ ...state, others: state.others.filter((o) => linked.has(String(o.by).toLowerCase())), free: [] }, s7ActualState(), tr('📍 Ist-Stand geleert'));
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
