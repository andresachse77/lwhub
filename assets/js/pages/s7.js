// LWHub – S7 Plan (/s7/plan, page-s7) und die Karte „S7 Plan“ in Mein Bereich (#me-s7-card).
// Daten: GET /s7-plan (api/src/season-plans.php). Der Server entscheidet, was ankommt: R4/R5 alle Tage samt
// Bild, alle anderen nur den heutigen Eintrag (an Tagen ohne Eintrag den naechsten). Das Bild kommt nur ueber
// GET /s7-plan/image mit Rangpruefung und wird per fetch als Blob angezeigt (keine feste, offene Adresse).
// Neue Plaene/Bilder: nur Dateien in api/data/s7/, hier ist nichts fest verdrahtet.

let s7Data = null;            // Antwort von /s7-plan oder null
const s7ImageUrls = {};       // Plan-ID → blob:-Adresse (einmal je Seitenaufruf laden)
const s7PickedDay = {};       // Plan-ID → in der Tagesliste gewaehlter Tag (Index): Uebersicht zeigt nur diesen

function s7HasPlan() {
  return !!s7Data?.plans?.length;
}

// Nach der Anmeldung (start.js): Plaene holen, Reiter und Karte ein-/ausblenden
// Beim Neuladen bleibt der bisherige Stand der Allianz stehen, bis der neue da ist (und wenn er nicht kommt): sonst
// fehlte der Reiter waehrenddessen, bzw. nach einem Netzfehler bis zum Neuladen der ganzen Seite.
let s7DataFor = null; // fuer wen s7Data gilt (Allianz, Konto, Charakter, Rang)
let s7LoadNr = 0;
async function s7LoadStatus() {
  const nr = ++s7LoadNr;
  const alliance = getEffectiveAllianceForApi();
  const who = [alliance, authMember?.discord_id, authMember?.name || authMember?.member_name, authMember?.rank].join('|');
  if (s7DataFor !== who) s7Data = null; // anderer Charakter oder abgemeldet
  try {
    const params = new URLSearchParams();
    if (alliance) params.set('alliance', alliance);
    if (authMember?.discord_id) params.set('discord_id', authMember.discord_id);
    const data = await fetchJson('/s7-plan?' + params.toString());
    if (nr !== s7LoadNr) return; // inzwischen neuer angefragt
    if (data?.ok) { s7Data = data; s7DataFor = who; }
  } catch (_) { /* kein Plan oder kein Zugriff: Reiter bleibt aus */ }
  if (nr !== s7LoadNr) return;
  setTabVisible('tab-s7', s7HasPlan());
  updateNavCompact(); // im Ausklappmenue stehen nur ausgeblendete Reiter: neu rechnen, sonst fehlt S7 Plan dort
  s7RenderMeCard();
  if (document.getElementById('page-s7')?.classList.contains('active')) s7RenderPage();
}

// Der S7-Scanner (eingebettet, /s7/scan) hat den Ist-Stand gespeichert: neu laden, damit alle Karten ihn zeigen
window.addEventListener('message', (e) => {
  if (e.origin !== window.location.origin || e.data?.type !== 'lwhub:s7-saved') return;
  if (document.getElementById('s7scan-frame')?.contentWindow !== e.source) return;
  // Der Scanner kann Haken im Plan gesetzt haben: Editor ohne eigene Aenderungen mit dem neuen Stand oeffnen
  if (typeof s7Ed !== 'undefined' && s7Ed && !s7Ed.dirty) s7Ed = null;
  s7LoadStatus();
});

// ── Darstellung eines Tages ──
function s7FormatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || '');
}

// Wochentag + Tag in der App-Sprache (day.label vom Server ist deutsch)
function s7WeekdayLabel(day) {
  try {
    const d = new Date(`${day.date}T12:00:00Z`);
    const wd = d.toLocaleDateString(document.documentElement.lang || 'de', { weekday: 'short', timeZone: 'UTC' });
    return escHtml(`${wd} ${d.getUTCDate()}.`);
  } catch (_) {
    return escHtml(day.label || s7FormatDate(day.date));
  }
}

// Abgabe an eine andere Allianz (nicht „frei“), schon abgegeben: hat sie die Kachel? Laut Ist-Stand, dort stehen
// auch die Haken der verbundenen Allianz (Nxu1/Nxu2). kind 's' = Stronghold, 'c' = Stadt.
function s7HandoverTag(tile, to, kind) {
  const name = String(to || '').trim();
  if (!Array.isArray(tile) || !name || name.toLowerCase() === 'frei') return '';
  const got = (s7Data?.actual?.others || []).some((o) => !o.claim && o.t === kind && o.a === tile[0] && o.b === tile[1]
    && String(o.by).toLowerCase() === name.toLowerCase());
  return got ? ` <span class="s7-done-tag">✓ ${escHtml(trf('{a} hat übernommen', { a: name }))}</span>`
    : ` <span class="s7-wait-tag">⏳ ${escHtml(trf('{a} noch nicht', { a: name }))}</span>`;
}

// planId: R4/R5 koennen heute Einnahmen per Tipp bestaetigen (s7QuickDone in pages/s7-editor.js)
function s7Chips(day, planId) {
  const chips = []; // [Nummer in der sinnvollen Reihenfolge des Tages (Server, seasonDayOrder), HTML]
  const put = (x, html) => chips.push([x?.seq ?? 99, html]);
  const quick = planId && s7Data?.full && typeof window.s7QuickDone === 'function' && day.date <= s7Data.today;
  const doneTag = (x) => x.done ? ` <span class="s7-done-tag">✓ ${escHtml(tr('erledigt'))}</span>` : '';
  const doneBtn = (kind, x) => quick ? ` <button type="button" class="s7-done-btn" title="${escHtml(x.done ? tr('Doch nicht erledigt') : tr('Als erledigt bestätigen'))}"
      data-action="s7QuickDone" data-args="${lwArgs(planId, day.date, kind, x.nr)}">${x.done ? '↺' : '✓'}</button>` : '';
  for (const c of day.cities || []) {
    put(c, `<span class="s7-chip s7-chip-city${c.done ? ' s7-chip-done' : ''}">🏙 ${escHtml(tr('Stadt'))} ${escHtml(c.nr)} · Lv.${escHtml(c.level)}${s7XyTag(c)}${c.done ? '' : s7GuardTag(c.tile, day.date)}${doneTag(c)}${doneBtn('cities', c)}</span>`);
  }
  for (const s of day.strongholds || []) {
    // L2+ (im JSON needs_zpa_clear): zpa raeumt nur, was sie selbst belegt – Hilfe holen wir uns selbst
    const help = s.needs_zpa_clear ? ` <span class="s7-help">${escHtml(tr('Hilfe holen'))}</span>` : '';
    const st = s.done ? null : s7LevelState(s.level, day.date);
    const cls = s.done ? ' s7-chip-done' : st ? ' s7-res-' + st.state : '';
    const tag = st ? ` <span class="s7-res-tag">${escHtml(st.text)}</span>` : '';
    put(s, `<span class="s7-chip s7-chip-sh${cls}">🏯 Stronghold ${escHtml(s.nr)} · L${escHtml(s.level)}${s7XyTag(s)}${s.done ? '' : help}${tag}${doneTag(s)}${doneBtn('takes', s)}</span>`);
  }
  // Abgaben: R4/R5 bestaetigen mit „✓ abgegeben“, dann ist die Kachel sofort frei (sonst erst mit dem naechsten Tag)
  const goneTag = (x) => x.done ? ` <span class="s7-done-tag">✓ ${escHtml(tr('abgegeben'))}</span>` : '';
  const goneBtn = (kind, x) => quick && x.nr ? ` <button type="button" class="s7-done-btn" title="${escHtml(x.done ? tr('Doch nicht abgegeben') : tr('Als abgegeben bestätigen'))}"
      data-action="s7QuickDone" data-args="${lwArgs(planId, day.date, kind, x.nr)}">${x.done ? '↺' : '✓'}</button>` : '';
  const rel = (x) => x.quick ? tr('gleich wieder abgeben') : tr('abgeben');
  for (const r of day.release || []) {
    const to = String(r.to || '').toLowerCase() === 'frei' ? tr('freigeben') : `${tr('an')} ${escHtml(r.to)}`;
    put(r, `<span class="s7-chip s7-chip-release${r.done ? ' s7-chip-done' : ''}">↪ ${escHtml(rel(r))}: Stronghold ${escHtml(r.nr)} ${to}${goneTag(r)}${r.done ? s7HandoverTag(r.tile, r.to, 's') : ''}${goneBtn('release', r)}</span>`);
  }
  const drops = day.cities_return_items || (day.cities_return || []).map((nr) => ({ nr }));
  const dropTo = (c) => c.to && String(c.to).toLowerCase() !== 'frei' ? ` ${escHtml(tr('an'))} ${escHtml(c.to)}` : '';
  if (drops.length && quick) {
    for (const c of drops) put(c, `<span class="s7-chip s7-chip-release${c.done ? ' s7-chip-done' : ''}">↩ ${escHtml(c.quick ? tr('Stadt gleich wieder abgeben') : tr('Stadt zurückgeben'))}: ${escHtml(c.nr)}${dropTo(c)}${goneTag(c)}${dropTo(c) && !(c.done && s7HandoverTag(c.tile, c.to, 'c').includes('s7-done-tag')) ? s7GuardTag(c.tile, s7Data.today) : ''}${c.done ? s7HandoverTag(c.tile, c.to, 'c') : ''}${goneBtn('drops', c)}</span>`);
  } else if (drops.length) {
    for (const [list, label] of [[drops.filter((c) => !c.quick), tr('Städte zurückgeben')], [drops.filter((c) => c.quick), tr('Stadt gleich wieder abgeben')]]) {
      if (list.length) put(list[0], `<span class="s7-chip s7-chip-release">↩ ${escHtml(label)}: ${list.map((c) => escHtml(c.nr) + dropTo(c)).join(' + ')}</span>`);
    }
  }
  return chips.sort((x, y) => x[0] - y[0]).map((x) => x[1]).join('');
}

// ── Resi (Fluchresistenz): machbar, wenn der beste eingetragene Spieler der Allianz die Stufe erreicht ──
function s7Num(n) {
  return Number(n || 0).toLocaleString('de-DE');
}

// Stand einer Stronghold-Stufe am Tag date: { state: 'ok' | 'soon' | 'no', text } oder null (keine Daten/Stufe unbekannt)
function s7LevelState(level, date) {
  const resi = s7Data?.resi;
  const lv = resi?.levels?.find((l) => l.level === Number(level));
  if (!resi?.best || !lv) return null;
  if (lv.reached) return { state: 'ok', text: tr('machbar') };
  if (lv.eta && date && lv.eta <= date) return { state: 'soon', text: tr('voraussichtlich machbar') };
  const missing = lv.resi - (resi.tolerance || 0) - resi.best.resi;
  return { state: 'no', text: lv.eta ? trf('ab ~{d}', { d: s7FormatDate(lv.eta).slice(0, 6) }) : trf('fehlt {n} Resi', { n: s7Num(missing) }) };
}

function s7ResiPanelHtml() {
  const resi = s7Data?.resi;
  if (!resi) return '';
  const best = resi.best
    ? `${escHtml(tr('Bester Stand'))}: <b>${escHtml(s7Num(resi.best.resi))}</b>${resi.best.name ? ' (' + escHtml(resi.best.name) + ')' : ''} · ${escHtml(s7FormatDate(resi.best.date))}`
    : escHtml(tr('Noch keine Resi eingetragen.'));
  const levels = (resi.levels || []).map((l) => {
    const st = l.reached ? 'ok' : 'no';
    const when = l.reached ? tr('machbar') : l.eta ? trf('ab ~{d}', { d: s7FormatDate(l.eta) }) : tr('noch offen');
    // schon ab (Wert − Toleranz) zu schaffen, dann mit etwas weniger Schaden
    const from = resi.tolerance ? ` (${escHtml(trf('ab {n}', { n: s7Num(l.resi - resi.tolerance) }))})` : '';
    return `<span class="s7-chip s7-res-${st}">L${escHtml(l.level)} · ${escHtml(s7Num(l.resi))}${from} · ${escHtml(when)}</span>`;
  }).join('');
  let r4 = '';
  if (s7Data.full) {
    const names = (typeof members !== 'undefined' ? members : []).map((n) => `<option value="${escHtml(n)}"></option>`).join('');
    const rows = (resi.players || []).map((p) => `<tr>
        <td>${escHtml(p.name)}</td><td class="s7-num">${escHtml(s7Num(p.resi))}</td><td>${escHtml(s7FormatDate(p.date))}</td>
        <td class="s7-num">${p.per_day != null ? (p.per_day >= 0 ? '+' : '') + escHtml(s7Num(Math.round(p.per_day))) : '–'}</td>
        <td><button class="flt" type="button" data-action="s7PickResiPlayer" data-args="${lwArgs(p.name, p.resi)}">${escHtml(tr('Eintragen'))}</button></td>
      </tr>`).join('');
    const lvInputs = [1, 2, 3, 4, 5, 6].map((lv) => {
      const cur = (resi.levels || []).find((l) => l.level === lv)?.resi || '';
      return `<label class="s7-lv">L${lv} <input class="s7-input s7-input-num" type="number" min="0" step="250" inputmode="numeric" data-s7-level="${lv}" value="${escHtml(cur)}" placeholder="?"></label>`;
    }).join('');
    const lvForm = typeof window.s7SaveResiLevels === 'function' ? `<details class="s7-lv-details"><summary>${escHtml(tr('Benötigte Resi je Stufe ändern'))}</summary>
        <div class="s7-resi-form">${lvInputs}<button class="flt on" type="button" data-action="s7SaveResiLevels">${escHtml(tr('Stufen speichern'))}</button></div>
        <div class="s7-resi-hint">${escHtml(tr('Leer oder 0 = Stufe unbekannt.'))}</div></details>` : '';
    r4 = `${lvForm}<div class="s7-resi-form">
        <input id="s7-resi-player" class="s7-input" list="s7-resi-names" placeholder="${escHtml(tr('Spieler'))}" autocomplete="off">
        <datalist id="s7-resi-names">${names}</datalist>
        <input id="s7-resi-value" class="s7-input s7-input-num" type="number" min="0" step="1" inputmode="numeric" placeholder="Resi">
        <input id="s7-resi-date" class="s7-input" type="date" value="${escHtml(s7Data.today)}">
        <button class="flt on" type="button" data-action="s7SaveResi">${escHtml(tr('Speichern'))}</button>
      </div>
      <div class="s7-resi-hint">${escHtml(tr('Ein Wert je Spieler und Tag; leeres Feld löscht den Eintrag dieses Tages. Hochrechnung aus den letzten 14 Tagen.'))}</div>
      ${rows ? `<table class="s7-resi-table"><thead><tr><th>${escHtml(tr('Spieler'))}</th><th>Resi</th><th>${escHtml(tr('Stand'))}</th><th>${escHtml(tr('pro Tag'))}</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : ''}`;
  }
  return `<section class="panel s7-resi">
      <div class="panel-head"><div class="s7-plan-title">🛡 ${escHtml(tr('Resi-Stand'))}</div></div>
      <div class="s7-resi-best">${best}</div>
      <div class="s7-chips">${levels}</div>
      ${resi.per_day > 0 ? `<div class="s7-resi-hint">${escHtml(trf('Alle legen gleich schnell zu: im Schnitt +{n} Resi pro Tag. Die Hochrechnung rechnet das ab dem letzten Eintrag jedes Spielers weiter.', { n: s7Num(Math.round(resi.per_day)) }))}</div>` : ''}
      ${r4}
    </section>`;
}

function s7PickResiPlayer(name, resi) {
  const p = document.getElementById('s7-resi-player');
  const v = document.getElementById('s7-resi-value');
  if (p) p.value = name;
  if (v) { v.value = resi ?? ''; v.focus(); v.select(); }
}
window.s7PickResiPlayer = s7PickResiPlayer;

async function s7SaveResi() {
  const player = document.getElementById('s7-resi-player')?.value.trim();
  const value = document.getElementById('s7-resi-value')?.value.trim();
  const date = document.getElementById('s7-resi-date')?.value || s7Data?.today;
  if (!player) { toast(tr('Bitte einen Spieler wählen.')); return; }
  try {
    await fetchJson('/s7-resi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ player, date, resi: value === '' ? null : Number(value), discord_id: authMember?.discord_id || '' })
    });
    toast(value === '' ? tr('Eintrag gelöscht') : tr('✓ gespeichert'), 'ok');
    await s7LoadStatus();
  } catch (e) {
    toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || ''));
  }
}
window.s7SaveResi = s7SaveResi;

// Grosse Karte „Heute“ bzw. „Als Nächstes“ (Mitglieder, Kopf der R4-Ansicht, Mein Bereich)
// withMap: darunter der Kartenausschnitt (Originalkarte) mit nur den Kacheln dieses Tages (s7DrawDayMap)
function s7CurrentHtml(plan, withMap = false) {
  const day = plan.current;
  if (!day) {
    return `<div class="s7-now s7-now-done">${escHtml(tr('Der Plan ist abgeschlossen.'))}</div>`;
  }
  // overdue: ein vergangener Tag ist noch nicht geschafft – erst der, dann geht es mit dem Plan weiter
  const when = plan.overdue ? tr('Noch offen') : plan.is_today ? tr('Heute') : tr('Als Nächstes');
  const chips = s7Chips(day, plan.variant ? null : plan.id); // im Planspiel nichts bestaetigen
  return `<div class="s7-now${plan.is_today ? ' is-today' : ''}${plan.overdue ? ' is-overdue' : ''}">
    <div class="s7-now-when">${escHtml(when)} · ${s7WeekdayLabel(day)} <span class="s7-date">${escHtml(s7FormatDate(day.date))}</span></div>
    ${plan.overdue ? `<div class="s7-overdue-hint">${escHtml(tr('Diese Ziele sind noch nicht geschafft. Erst wenn sie erledigt sind, geht es mit dem Plan weiter.'))}</div>` : ''}
    ${s7Data?.full ? s7ActualDiffHtml(plan) : ''}
    ${chips ? `<div class="s7-chips">${chips}</div>` : `<div class="s7-summary">${escHtml(day.summary || '')}</div>`}
    ${withMap && plan.has_base ? `<div class="s7-daymap-wrap"><canvas class="s7-daymap" id="s7-daymap-${escHtml(plan.id)}" data-action="s7ToggleImage" data-args="${lwArgs(LW_EL)}"></canvas>
      <div class="s7-figcap" id="s7-daymapcap-${escHtml(plan.id)}">${escHtml(tr('Karte wird geladen …'))}</div></div>` : ''}
  </div>`;
}

// Farbe einer Allianz auf der Karte (Ist-Stand, Knoepfe, eigene Kacheln): fuer die bekannten wie im Spiel
// (zpa orange, nxu1 pink, nxu2 gelb), sonst nach dem Namen aus den uebrigen (nie eine der Spielfarben).
// Index passt zu .s7-own-0 … .s7-own-11 in app.css.
// Fuellung fast deckend und dazu ein dunkler, kraeftiger Rahmen (S7_OWNER_DARK), damit sich die Kacheln vom
// bunten Kartenbild abheben; zpa (rot-orange) und nxu2 (reines Gelb) bewusst weiter auseinander als im Spiel.
const S7_OWNER_COLORS = ['#ff5a1f', '#a33cc4', '#ff3d8b', '#ffd600', '#1e88e5', '#00a693', '#8d6e63', '#78909c', '#43a047', '#5e35b1', '#4f5fe3', '#a4c639'];
const S7_OWNER_DARK = ['#6e1a00', '#3d0a4f', '#5c0030', '#5e4800', '#0b3c73', '#00453d', '#3e2723', '#263238', '#1b5e20', '#311b92', '#1a237e', '#3f4f00'];
// Hintergrund „Endposition“: Farben wie auf dem Bild ziel-karte.jpg, damit Besitzer und Ziel zusammenpassen.
// Haengen hinten an den Listen oben: S7_GOAL[Name] = Index, passt zu .s7-own-12 … .s7-own-20 in app.css.
const S7_GOAL = { zpa: 12, ivx: 13, zx7: 14, nxu1: 15, mads: 16, '1dva': 17, nxu2: 18, wolf: 19, fkd: 20 };
S7_OWNER_COLORS.push('#46edb9', '#4e12d4', '#d84d2a', '#d81be8', '#2c9ad0', '#ede243', '#61177c', '#96d35f', '#4f7a28');
S7_OWNER_DARK.push('#0b4a37', '#1d0657', '#5a1606', '#520659', '#0a3a54', '#544e00', '#2a0538', '#264a0a', '#1b3306');
function s7OwnerIndex(by) {
  const name = String(by || '').toLowerCase();
  if (s7BgIsGoal() && name in S7_GOAL) return S7_GOAL[name];
  // weitere Allianzen der Karte fest, damit sich Nachbarn unterscheiden (Zx7 blau, FkD tuerkis, IvX braun,
  // Mads gruen, 1DVA violett, CHuB koenigsblau, 6w9 gelbgruen wie im Spiel, soweit frei); unbekannte nach dem
  // Namen aus 4 … 9 (die festen Farben 10, 11 bekommt keine andere)
  const known = { zpa: 0, wolf: 1, nxu1: 2, nxu2: 3, zx7: 4, fkd: 5, ivx: 6, mads: 8, '1dva': 9, chub: 10, '6w9': 11 };
  if (name in known) return known[name];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return 4 + h % 6;
}
function s7OwnerColor(by) { return S7_OWNER_COLORS[s7OwnerIndex(by)]; }
function s7OwnerDark(by) { return S7_OWNER_DARK[s7OwnerIndex(by)]; }
// Schutz-Phase einer Stadt (s7Data.city_unlock: Stufe → 'YYYY-MM-DD HH:MM', aus api/data/s7/map.json): ist sie am
// Tag date noch geschuetzt? null = frei, sonst Text fuers Schild („ab 19.12.“, am letzten Schutz-Tag „ab 15:00“).
// Danach die Schutzzeit der Stadt selbst (tile, s7Data.city_guard: 7 Tage ab der Einnahme, wer sie auch haelt).
function s7CityShield(level, date, tile) {
  const u = s7Data?.city_unlock?.[level];
  if (!u || !date || date > u.slice(0, 10)) return date && tile ? s7GuardLabel(tile, date) : null;
  return trf('ab {d}', { d: date === u.slice(0, 10) ? u.slice(11, 16) : `${u.slice(8, 10)}.${u.slice(5, 7)}.` });
}
// Laeuft am Tag date noch die Schutzzeit der Stadt? null = nein, sonst „ab 4.1.“. Einnahmetag nur aus einem Scan
// geschaetzt: beide moeglichen Tage („ab 3./4.1.“). Ende immer um 15:00.
function s7GuardLabel(tile, date) {
  const g = Array.isArray(tile) ? s7Data?.city_guard?.[tile[0] + ',' + tile[1]] : null;
  if (!g?.to || date > g.to) return null;
  const [m1, d1] = g.from.slice(5).split('-').map(Number); const [m2, d2] = g.to.slice(5).split('-').map(Number);
  if (g.from === g.to) return trf('ab {d}', { d: date === g.to ? '15:00' : `${d2}.${m2}.` });
  return trf('ab {d}', { d: `${d1}.${m1 === m2 ? '' : m1 + '.'}/${d2}.${m2}.` });
}
// Gesamtkarte: kleines Schild am oberen Rand der Stadt (Mitte x/y, Durchmesser s) mit dem Tag, ab dem sie frei ist
function s7DrawGuard(ctx, x, y, s, tile) {
  const label = s7WorldGuard ? s7GuardLabel(tile, s7Data.today) : null;
  if (!label) return;
  const size = s * 0.25, h = size * 1.35, cy = y - s * 0.52;
  ctx.save();
  ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(label).width + size * 0.8;
  ctx.beginPath(); ctx.roundRect(x - w / 2, cy - h / 2, w, h, h * 0.3);
  ctx.fillStyle = '#0a3d3a'; ctx.fill();
  ctx.lineWidth = s * 0.03; ctx.strokeStyle = '#2fe0d8'; ctx.stroke();
  ctx.fillStyle = '#d9fffc'; ctx.fillText(label, x, cy);
  ctx.restore();
}

// ── Schutzzeiten ansehen und korrigieren (R4/R5, unter der Gesamtkarte) ──
let s7GuardOpen = false;
let s7GuardBy = ''; // '' = eigene Zielstaedte der Endposition, sonst Allianz
// Rest bis 15:00 am Tag iso, zum Vergleich mit dem Timer im Spiel (Serverzeit = Europe/Berlin)
function s7GuardRest(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  const min = Math.floor((Date.parse(`${iso}T15:00:00Z`) - Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`)) / 60000);
  return min <= 0 ? tr('frei') : trf('noch {d} T {h} Std', { d: Math.floor(min / 1440), h: Math.floor(min % 1440 / 60) });
}
function s7GuardHtml() {
  const w = s7Data.world;
  if (!s7Data.full || !w?.cells || typeof s7EdPost !== 'function') return '';
  const btn = `<button class="flt${s7GuardOpen ? ' on' : ''}" type="button" aria-expanded="${s7GuardOpen}" data-action="s7GuardToggle">🛡 ${escHtml(tr('Schutzzeiten ändern'))}</button>`;
  if (!s7GuardOpen) return `<div class="s7-guard-box">${btn}</div>`;
  const low = (x) => String(x || '').toLowerCase();
  const owner = new Map((w.tiles || []).filter((o) => o.t === 'c' && !o.claim).map((o) => [o.a + ',' + o.b, o.by]));
  const me = low(s7OwnKnown());
  const goal = Object.entries(w.goal || {}).find(([n]) => low(n) === me)?.[1];
  const mine = new Set((goal?.cities || []).map((c) => c.join(',')));
  const names = [...new Set(owner.values())].sort((a, b) => a.localeCompare(b));
  const by = s7GuardBy || (mine.size ? '' : names[0] || '');
  const ax = w.axes; const mid = (l, n) => Math.round((l[n - 1][1] + l[n][1]) / 2);
  const rows = w.cells.filter((c) => c.t === 'c' && (by === '*' ? !owner.has(c.a + ',' + c.b) : by ? owner.get(c.a + ',' + c.b) === by : mine.has(c.a + ',' + c.b)))
    .sort((p, q) => p.b - q.b || p.a - q.a).map((c) => {
      const k = c.a + ',' + c.b; const g = s7Data.city_guard?.[k];
      const range = g && g.from !== g.to;
      const state = !g || !g.to ? tr('kein Schutz') : range ? `${s7GuardRest(g.from)} / ${s7GuardRest(g.to)}` : s7GuardRest(g.to);
      const pos = ax ? ` · X:${mid(ax.x, c.a)} Y:${mid(ax.y, c.b)}` : '';
      return `<div class="s7-guard-row">
        <span class="s7-guard-name"><b>L${escHtml(c.level)}${escHtml(pos)}</b><br>${escHtml(owner.get(k) || tr('frei'))}</span>
        <input class="s7-input" type="date" aria-label="${escHtml(tr('Schutz bis'))}" min="${escHtml(s7Data.today)}" value="${escHtml(g?.to || '')}" data-on-change="s7GuardSave" data-args-change="${lwArgs(c.a, c.b, LW_VALUE)}">
        <span class="s7-guard-state">${escHtml(state)}<br><small>${escHtml(g?.manual ? tr('von Hand') : range ? tr('automatisch, Tag unsicher') : tr('automatisch'))}</small></span>
        ${g?.manual ? `<button class="flt" type="button" data-action="s7GuardSave" data-args="${lwArgs(c.a, c.b, 'auto')}">↺ ${escHtml(tr('Automatisch'))}</button>` : ''}
      </div>`;
    }).join('');
  const opt = (v, label) => `<option value="${escHtml(v)}"${v === by ? ' selected' : ''}>${escHtml(label)}</option>`;
  return `<div class="s7-guard-box">${btn}
      <div class="s7-resi-form"><select class="s7-input" aria-label="${escHtml(tr('Städte von'))}" data-on-change="s7GuardOwner" data-args-change="${lwArgs(LW_VALUE)}">
        ${mine.size ? opt('', tr('Unsere Zielstädte')) : ''}${names.map((n) => opt(n, n)).join('')}${opt('*', tr('Freie Städte'))}</select></div>
      <div class="s7-resi-hint">${escHtml(tr('Der Schutz endet am gewählten Tag um 15:00 (7 Tage nach der Einnahme). Feld leeren = kein Schutz. Eine Korrektur gilt, bis die Stadt neu eingenommen wird.'))}</div>
      ${rows || escHtml(tr('Keine Städte.'))}</div>`;
}
function s7GuardCap() { return s7WorldGuard ? ' · ' + tr('Schild = Schutzzeit der Stadt, frei ab diesem Tag 15:00') : ''; }
function s7WorldGuardToggle() { s7WorldGuard = !s7WorldGuard; s7WorldRerender(); }
function s7GuardToggle() { s7GuardOpen = !s7GuardOpen; s7RenderPage(); }
function s7GuardOwner(by) { s7GuardBy = by; s7RenderPage(); }
async function s7GuardSave(a, b, to) {
  try {
    await s7EdPost('/s7-guard', { a, b, to: to === 'auto' ? '' : to || 'free' });
    toast(tr('✓ gespeichert'), 'ok');
  } catch (e) { toast(tr('Speichern fehlgeschlagen') + ': ' + (e?.message || '')); }
  await s7LoadStatus();
}
Object.assign(window, { s7WorldGuardToggle, s7GuardToggle, s7GuardOwner, s7GuardSave });
function s7GuardTag(tile, date) {
  const label = s7GuardLabel(tile, date);
  return label ? ` <span class="s7-guard-tag">🛡 ${escHtml(label)}</span>` : '';
}
// Schild wie im Spiel (tuerkis) links oben an der Stadt (Mitte x/y, Durchmesser s), darunter ab wann sie frei ist
function s7DrawShield(ctx, x, y, s, label) {
  const r = s * 0.2, cx = x - s * 0.42, cy = y - s * 0.36;
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(cx - r, cy - r);
  ctx.lineTo(cx + r, cy - r);
  ctx.lineTo(cx + r, cy);
  ctx.quadraticCurveTo(cx + r, cy + r * 0.9, cx, cy + r * 1.35);
  ctx.quadraticCurveTo(cx - r, cy + r * 0.9, cx - r, cy);
  ctx.closePath();
  ctx.fillStyle = '#2fe0d8'; ctx.fill();
  ctx.lineWidth = s * 0.05; ctx.strokeStyle = '#0a3d3a'; ctx.stroke();
  if (label) {
    const size = s * 0.24;
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.3; ctx.strokeStyle = '#0a3d3a'; ctx.strokeText(label, x, y + s * 0.66);
    ctx.fillStyle = '#2fe0d8'; ctx.fillText(label, x, y + s * 0.66);
  }
  ctx.restore();
}

// Von einer anderen Allianz nur beantragt (Ist-Stand state 'claim'): kraeftig gestrichelt in ihrer Farbe, leicht
// gefuellt, Name mit „?“. Mitte x/y, Groesse w/h (quadratisch = Stadt = rund), lw = Strichstaerke.
function s7DrawClaim(ctx, x, y, w, h, by, lw) {
  ctx.save();
  ctx.setLineDash([lw * 2.2, lw * 1.4]);
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
  ctx.fillStyle = s7OwnerColor(by) + '55'; ctx.fill();
  ctx.lineWidth = lw * 1.6; ctx.strokeStyle = s7OwnerDark(by); ctx.stroke();
  ctx.lineWidth = lw * 0.8; ctx.strokeStyle = s7OwnerColor(by); ctx.stroke();
  const size = h * (w === h ? 0.3 : 0.4);
  ctx.setLineDash([]);
  ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.lineWidth = size * 0.2; ctx.strokeStyle = '#fff'; ctx.strokeText(`${String(by).slice(0, 6)}?`, x, y);
  ctx.fillStyle = s7OwnerDark(by); ctx.fillText(`${String(by).slice(0, 6)}?`, x, y);
  ctx.restore();
}
// ── Wer war wo (alle Karten) ──
// Auf freien Kacheln: wer haelt sie gerade (Name), wer hat sie beantragt (gestrichelt mit ?), wer war schon dort
// („Name ✓“, s7Data.history: Besitz, der mindestens 15 Minuten im Ist-Stand stand, und Haken der verbundenen
// Allianzen) und wo noch keiner war („neu“: Ersteinnahme offen). Fuer uns freigegebene Kacheln (Ist-Stand „frei“)
// bleiben ohne Markierung. Schilder am Rand, damit Stufe und Typ auf dem Kartenbild lesbar bleiben.
// Der Editor (pages/s7-editor.js) schaltet es mit „Wer war wo“ fuer alle Karten an und aus.
let s7HistOn = true;

// now/claim = haelt bzw. beantragt gerade (Ist-Stand, Gesamtkarte), seen = Namen, die schon dort waren, free =
// freigegeben; immer ohne die eigene Allianz. Schluessel 't' + 'a,b'.
function s7HistInfo() {
  const own = String(getEffectiveAllianceForApi() || '').toLowerCase();
  const k = (o) => o.t + o.a + ',' + o.b;
  const now = new Map(); const claim = new Map(); const seen = new Map();
  const free = new Set((s7Data?.actual?.free || s7Data?.free || []).map(k));
  for (const o of [...(s7Data?.world?.tiles || []), ...(s7Data?.actual?.others || [])]) {
    if (!o.by || String(o.by).toLowerCase() === own) continue;
    (o.claim ? claim : now).set(k(o), o.by);
  }
  for (const h of s7Data?.history || []) {
    const names = Object.keys(h.seen || {}).filter((n) => n.toLowerCase() !== own)
      .sort((x, y) => String(h.seen[x]).localeCompare(String(h.seen[y])));
    seen.set(k(h), names); // auch leer: dann war nur die eigene Allianz dort (nicht „neu“)
  }
  return { now, claim, seen, free };
}

// Eine Kachel markieren, Mitte (x, y), Groesse w × h. top: Schild an den oberen statt unteren Rand (unten steht
// schon etwas, z. B. ein spaeterer Plantermin). opts.now / opts.claim = false: Besitzer bzw. Antrag zeichnet die Karte
// selbst (oder zeigt ihn bewusst nicht), dann bleibt die Kachel hier leer.
function s7DrawHistCell(ctx, info, key, x, y, w, h, lw, top, opts = {}) {
  const edge = top ? -1 : 1;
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
    if (opts.now === false) return;
    box(s7OwnerColor(now) + '99', s7OwnerDark(now), lw * 1.8);
    label(String(now).slice(0, 6), s7OwnerDark(now), h * (round ? 0.3 : 0.4));
  } else if (info.free.has(key)) {
    // fuer uns freigegeben: nichts drueber, nur das Kartenbild wie im Spiel
  } else if (info.claim.has(key)) {
    if (opts.claim !== false) s7DrawClaim(ctx, x, y, w, h, info.claim.get(key), lw);
  } else if (info.seen.has(key)) {
    const names = info.seen.get(key);
    if (!names.length) return;
    const last = names[names.length - 1];
    box(null, s7OwnerColor(last), lw * 1.2);
    label(names.map((n) => String(n).slice(0, 5)).join('·') + '✓', s7OwnerDark(last), h * (round ? 0.24 : 0.3), true, edge * h * (round ? 0.34 : 0.36));
  } else {
    box(null, '#555', lw * 1.1, [lw * 2, lw * 1.5]);
    label(tr('neu'), '#444', h * (round ? 0.22 : 0.28), true, edge * h * (round ? 0.36 : 0.38));
  }
}

// Lage einer Kachel als Schluessel (Typ + Position auf dem Bild): Mitglieder bekommen bei Plan-Kacheln keine
// Rasterkoordinaten, nur x/y, und die stimmen mit den Rasterpunkten (cells) ueberein.
function s7PosKey(t, x, y) { return t + Math.round(x * 10000) + ',' + Math.round(y * 10000); }

// Zusatz fuer die Bildunterschrift, solange „Wer war wo“ an ist
function s7HistCap() {
  return (s7BgIsGoal() ? ' · ' + tr('Hintergrund und Farben: Endposition') : '') + s7HistCapText();
}
function s7HistCapText() {
  return s7HistOn && s7Data?.history ? ' · ' + tr('„neu“ = dort war noch keiner (Ersteinnahme offen), „Name ✓“ = war schon dort') : '';
}

// Lagen, die eine Plankarte selbst zeigt: Ist-Stand/Bestand (plan.actual bzw. plan.owned) und Kacheln der Tage
// (days = Liste der Tage, z. B. nur [plan.current]).
function s7PlanPos(plan, days) {
  const out = new Set();
  const put = (t, o) => { if (o && o.x != null) out.add(s7PosKey(t, o.x, o.y)); };
  for (const o of [...(plan.actual || []), ...(plan.owned || [])]) put(o.t, o);
  for (const d of days || []) {
    for (const o of d.strongholds || []) put('s', o);
    for (const o of d.release || []) put('s', o);
    for (const o of d.cities || []) put('c', o);
    for (const o of d.cities_return_items || []) put('c', o);
  }
  return out;
}

// Ganze Karte: jede Kachel aus cells markieren, die die Karte nicht schon selbst zeigt (skip = Set von s7PosKey).
function s7DrawHistLayer(ctx, cells, W, H, m, lw, skip, opts = {}) {
  if (!s7HistOn || !s7Data?.history || !cells?.length) return;
  const info = s7HistInfo();
  for (const c of cells) {
    if (skip?.has(s7PosKey(c.t, c.x, c.y))) continue;
    const w = (c.t === 's' ? m.sh_w : m.city) * W, h = (c.t === 's' ? m.sh_h : m.city) * W;
    s7DrawHistCell(ctx, info, c.t + c.a + ',' + c.b, c.x * W, c.y * H, w, h, lw, false, opts);
  }
}

function s7DrawClaims(ctx, plan, W, H, m, lw) {
  for (const o of plan.actual || []) {
    if (o.state !== 'claim' || o.x == null) continue;
    s7DrawClaim(ctx, o.x * W, o.y * H, (o.t === 's' ? m.sh_w : m.city) * W, (o.t === 's' ? m.sh_h : m.city) * W, o.by, lw);
  }
}

// Spielkoordinaten einer Kachel im Chip (x.xy vom Server), z. B. „X:547 Y:147“
function s7XyTag(x) {
  return Array.isArray(x.xy) ? ` <span class="s7-xy">X:${escHtml(x.xy[0])} Y:${escHtml(x.xy[1])}</span>` : '';
}

// Spielkoordinaten am Kartenrand (plan.axes vom Server): oben X je Stronghold-Spalte, links Y je Zeile.
// Staedte liegen zwischen vier Strongholds, ihre Koordinate also zwischen zwei Werten.
function s7DrawAxes(ctx, plan, W, H) {
  const ax = plan.axes;
  if (!ax) return;
  const size = Math.round(W * 0.017);
  ctx.save();
  ctx.font = `700 ${size}px Inter, Arial, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const pill = (label, x, y) => {
    const w = ctx.measureText(label).width + size * 0.7, h = size * 1.35;
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    ctx.fillStyle = 'rgba(20,20,28,0.78)'; ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(label, x, y);
  };
  for (const [p, v] of ax.x || []) if (p > 0.03 && p < 0.97) pill('X:' + v, p * W, size * 0.9);
  for (const [p, v] of ax.y || []) if (p > 0.05 && p < 0.97) pill('Y:' + v, size * 2.1, p * H);
  ctx.restore();
}

// eigene Kacheln: Farbe der eigenen Allianz, wenn sie eine feste hat, sonst gruen wie bisher
function s7OwnKnown() { const me = String(getEffectiveAllianceForApi() || '').toLowerCase(); return ['zpa', 'wolf', 'nxu1', 'nxu2', '1dva'].includes(me) ? me : ''; }
function s7OwnColor() { return s7OwnKnown() ? s7OwnerColor(s7OwnKnown()) : '#2ecb7a'; }
function s7OwnDark() { return s7OwnKnown() ? s7OwnerDark(s7OwnKnown()) : '#0d4d2b'; }

// Ist-Stand gegen den Plan (plan.actual vom Server, je Kachel state ok/early/extra/missing/foreign): eine Zeile mit den
// Abweichungen. early zaehlt nicht, wenn die Kachel ein Ziel des aktuellen Tages ist (dann ist sie nur schon erledigt).
function s7ActualDiffHtml(plan) {
  if (!plan.actual) return '';
  const today = new Set([...(plan.current?.strongholds || []).map((s) => 's' + s.nr), ...(plan.current?.cities || []).map((c) => 'c' + c.nr)]);
  const name = (x) => (x.t === 's' ? `SH ${x.nr}` : `${tr('Stadt')} ${x.nr}`) + (x.by ? ` (${x.by})` : '');
  const list = (state, skip) => plan.actual.filter((x) => x.state === state && !(skip && today.has(x.t + x.nr))).map(name);
  const missing = list('missing'); const early = list('early', true);
  const extra = plan.actual.filter((x) => x.state === 'extra').length;
  // andere Allianzen auf Kacheln, die wir heute oder spaeter nehmen wollen
  // (nur Ziele ab heute: eine schon abgegebene Kachel, die jetzt die andere Allianz haelt, ist kein Problem)
  const todayIso = s7Data?.today || new Date().toLocaleDateString('sv-SE');
  const ahead = new Set((plan.days || []).filter((d) => d.date >= todayIso)
    .flatMap((d) => [...(d.strongholds || []).filter((s) => !s.gone).map((s) => 's' + s.nr), ...(d.cities || []).filter((c) => !c.gone).map((c) => 'c' + c.nr)]));
  const blocked = plan.actual.filter((x) => x.state === 'foreign' && x.nr && ahead.has(x.t + x.nr)).map(name);
  const claimed = plan.actual.filter((x) => x.state === 'claim' && x.nr).map(name);
  const parts = [];
  if (missing.length) parts.push(`<span class="s7-act-missing">${escHtml(tr('fehlt'))}: ${escHtml(missing.join(', '))}</span>`);
  if (early.length) parts.push(`<span class="s7-act-early">${escHtml(tr('vorgezogen'))}: ${escHtml(early.join(', '))}</span>`);
  if (extra) parts.push(`<span class="s7-act-extra">${escHtml(trf('nicht im Plan: {n}', { n: extra }))}</span>`);
  if (blocked.length) parts.push(`<span class="s7-act-missing">${escHtml(tr('geplant, aber besetzt'))}: ${escHtml(blocked.join(', '))}</span>`);
  if (claimed.length) parts.push(`<span class="s7-act-extra">${escHtml(tr('geplant, aber beantragt'))}: ${escHtml(claimed.join(', '))}</span>`);
  return `<div class="s7-act-diff${parts.length ? '' : ' is-ok'}">📍 ${escHtml(tr('Ist-Stand'))}: ${parts.length ? parts.join(' · ') : escHtml(tr('passt zum Plan'))}</div>`;
}

// ── Fruehere Tage: abgeschlossene Tage vor heute sind eingeklappt, damit oben gleich heute und die naechsten Tage
// stehen. Ein Knopf als erste Zeile jeder Tagesliste (auch im Editor) klappt sie fuer alle Listen auf/zu.
let s7ShowPast = false;
function s7PastRowHtml(n) {
  if (!n) return '';
  const text = s7ShowPast ? '▾ ' + tr('Frühere Tage ausblenden') : '▸ ' + trf('{n} frühere Tage zeigen', { n });
  return `<li class="s7-past-row"><button type="button" class="flt s7-past-toggle" data-n="${escHtml(n)}" data-action="s7TogglePast">${escHtml(text)}</button></li>`;
}
function s7TogglePast() {
  s7ShowPast = !s7ShowPast;
  document.querySelectorAll('.s7-days').forEach((ol) => ol.classList.toggle('s7-show-past', s7ShowPast));
  document.querySelectorAll('.s7-past-toggle').forEach((b) => {
    b.textContent = s7ShowPast ? '▾ ' + tr('Frühere Tage ausblenden') : '▸ ' + trf('{n} frühere Tage zeigen', { n: b.dataset.n });
  });
}
window.s7TogglePast = s7TogglePast;

// Tag vor heute, an dem nichts mehr offen ist (alles erledigt bzw. abgegeben)
function s7DayClosed(day, today) {
  if (!(day.date < today)) return false;
  const all = [...(day.strongholds || []), ...(day.cities || []), ...(day.release || []), ...(day.cities_return_items || [])];
  return all.every((x) => x.done);
}

// Index des Tages, der heute gilt (heute oder der naechste mit Eintrag), sonst null
function s7TodayIndex(days, today) {
  const k = (days || []).findIndex((d) => d.date >= today);
  return k >= 0 ? k : null;
}

// pick = { plan, idx }: Zeile antippen zeigt den Tag auf der Uebersichtskarte (wie der aktive Tag im Editor)
// Bestand eines Tages: „🏙 5/8 · ⛏ 8/8“ (Staedte / Bergbaustuetzpunkte, je gehalten / maximal), Ueberzahl rot
const S7_MAX_CITIES = 8; // wie SEASON_MAX_CITIES im Server
function s7HeldBadge(held, cap, cities) {
  const part = (icon, n, max, title) => `<span class="s7-held-part${n > max ? ' s7-held-over' : ''}" title="${escHtml(title)}">${icon} ${escHtml(n)}/${escHtml(max)}</span>`;
  const city = cities != null ? part('🏙', cities, S7_MAX_CITIES, tr('Städte gehalten / maximal')) + ' · ' : '';
  return `<span class="s7-held">${city}${part('⛏', held, cap, tr('Bergbaustützpunkte gehalten / maximal'))}</span>`;
}

function s7DayRowHtml(day, today, planId, pick) {
  const picked = pick && s7PickedDay[pick.plan] === pick.idx;
  const cls = (day.date === today ? ' is-today' : day.date < today ? ' is-past' : '') + (pick ? ' is-pickable' : '') + (picked ? ' is-active' : '')
    + (s7DayClosed(day, today) && !picked ? ' s7-past-hidden' : '');
  const act = pick ? ` data-action="s7PickDay" data-args="${lwArgs(pick.plan, pick.idx, LW_EVENT)}" title="${escHtml(tr('Antippen: diesen Tag auf der Karte zeigen'))}"` : '';
  const held = day.held != null && day.max != null ? s7HeldBadge(day.held, day.max, day.city_count) : '';
  return `<li class="s7-day${cls}"${act}>
    <div class="s7-day-head"><span class="s7-day-label">${s7WeekdayLabel(day)}</span> <span class="s7-date">${escHtml(s7FormatDate(day.date))}</span>${held}</div>
    <div class="s7-chips">${s7Chips(day, planId) || `<span class="s7-summary">${escHtml(day.summary || '')}</span>`}</div>
    ${day.warnings?.length ? `<div class="s7-ed-warn">⚠ ${day.from_actual ? `<span class="s7-act-tag" title="${escHtml(tr('Gerechnet ab dem Ist-Stand'))}">📍</span> ` : ''}${day.warnings.map(escHtml).join(' · ')}</div>` : ''}
  </li>`;
}

// ── Seite /s7/plan ──
function s7RenderPage() {
  const box = document.getElementById('s7-content');
  const sub = document.getElementById('s7-head-sub');
  if (!box) return;
  if (!s7HasPlan()) {
    box.innerHTML = `<div class="panel s7-empty">${escHtml(tr('Für deine Allianz gibt es keinen S7-Plan.'))}</div>`;
    if (sub) sub.textContent = '';
    return;
  }
  if (sub) {
    sub.textContent = s7Data.full
      ? tr('Leitung: ganzer Plan') + ' · ' + tr('Stand') + ' ' + s7FormatDate(s7Data.today)
      : tr('Was heute ansteht') + ' · ' + s7FormatDate(s7Data.today);
  }
  // R4/R5: neuer Plan im Editor (pages/s7-editor.js, nur fuer R4/R5 geladen)
  const newBtn = s7Data.full && typeof window.s7EditorNewPlan === 'function'
    ? `<div class="s7-new-row"><button class="flt" type="button" data-action="s7EditorNewPlan">＋ ${escHtml(tr('Neuer Plan'))}</button></div>` : '';
  // R4/R5: Ist-Stand eintragen (pages/s7-editor.js)
  const actual = s7Data.full && typeof window.s7ActualPanelHtml === 'function' ? window.s7ActualPanelHtml() : '';
  box.innerHTML = s7ResiPanelHtml() + s7WorldHtml() + actual + newBtn + s7Data.plans.map((plan) => s7Data.full ? s7FullPlanHtml(plan) : `
    <section class="panel s7-plan" id="s7-plan-${escHtml(plan.id)}">
      <div class="panel-head"><div class="s7-plan-title">${escHtml(plan.title)}</div></div>
      ${s7CurrentHtml(plan, true)}
    </section>`).join('');
  if (actual) window.s7ActualDraw?.();
  if (s7WorldOpen) s7DrawWorld();
  s7Data.plans.forEach((plan) => {
    if (s7Data.full && plan.has_image) s7LoadImage(plan.id);
    if (s7Data.full && !plan.has_image && plan.has_base && plan.days?.length) s7DrawOverview(plan);
    if (plan.has_base && plan.current) s7DrawDayMap(plan);
  });
  // offener Editor bleibt offen (z. B. nach Neuladen der Daten)
  if (typeof s7Ed !== 'undefined' && s7Ed && document.getElementById('s7-plan-' + s7Ed.planId)) s7EdRender();
}

// ── Gesamtkarte: ganze Serverkarte mit allen eingetragenen Allianzen (s7Data.world vom Server) ──
// Startet zu (das Bild ist gross); Inhalt: eigene Haken, die der verbundenen Allianz und der Ist-Stand.
let s7WorldOpen = false;
let s7WorldGuard = false; // Schutzzeiten auf der Gesamtkarte: nur auf Knopfdruck, nach dem Laden immer aus (zum Teilen)

// ── Hintergrund aller Karten: Spielkarte (full-karte.jpg) oder Endposition (ziel-karte.jpg, gleicher Ausschnitt) ──
// Die Endposition (world.goal: Name → {sh, cities}) schickt der Server nur R4/R5. Gemerkt je Geraet.
let s7Bg = 'full';
try { if (localStorage.getItem('lwhub_s7_bg') === 'goal') s7Bg = 'goal'; } catch (_) { /* ohne Speicher */ }
function s7BgIsGoal() { return s7Bg === 'goal' && !!s7Data?.world?.goal; }

async function s7SetBg(kind) {
  const old = s7Bg;
  if (kind === old) return;
  s7Bg = kind;
  let img;
  try { img = await s7FullImage(); } catch (_) { // erst laden, dann neu zeichnen: sonst springt die Seite
    if (s7Bg === kind) s7Bg = old;
    toast(tr('Karte konnte nicht geladen werden.'));
    return;
  }
  if (s7Bg !== kind) return; // inzwischen wieder umgeschaltet
  try { localStorage.setItem('lwhub_s7_bg', kind); } catch (_) { /* gilt dann bis zum Neuladen */ }
  if (typeof s7Ed !== 'undefined' && s7Ed) s7Ed.img = img;
  s7RenderPage();
}
window.s7SetBg = s7SetBg;

// Abstand zur Endposition: je Allianz, welche Ziel-Kacheln sie laut Karte schon haelt.
// goalAt: Kachel → Name der Allianz, der sie am Ende gehoert; heldBy: Kachel → wer sie jetzt haelt (ohne Beantragtes)
let s7GoalPicked = null; // Name (klein) der hervorgehobenen Allianz
function s7GoalInfo() {
  const w = s7Data.world;
  const goalAt = new Map(); const heldBy = new Map();
  for (const o of w.tiles || []) if (!o.claim) heldBy.set(o.t + o.a + ',' + o.b, o.by);
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const rows = Object.entries(w.goal || {}).map(([name, g]) => {
    const row = { name, s: 0, sMax: g.sh.length, c: 0, cMax: g.cities.length, held: 0 };
    for (const [t, list] of [['s', g.sh], ['c', g.cities]]) {
      for (const p of list) {
        const k = t + p[0] + ',' + p[1];
        goalAt.set(k, name);
        if (same(heldBy.get(k), name)) row[t]++;
      }
    }
    for (const by of heldBy.values()) if (same(by, name)) row.held++;
    row.extra = row.held - row.s - row.c;
    return row;
  });
  return { goalAt, heldBy, rows, same };
}

function s7GoalHtml() {
  if (!s7Data.world?.goal) return '';
  const own = String(getEffectiveAllianceForApi() || '').toLowerCase();
  const share = (r) => (r.s + r.c) / Math.max(1, r.sMax + r.cMax);
  const rows = s7GoalInfo().rows.sort((a, b) => (b.name.toLowerCase() === own) - (a.name.toLowerCase() === own) || share(b) - share(a));
  return `<div class="s7-goal">
      <div class="s7-goal-title">🎯 ${escHtml(tr('Abstand zur Endposition'))}</div>
      <div class="s7-goal-list">${rows.map((r) => {
    const on = s7GoalPicked === r.name.toLowerCase();
    const text = r.held ? trf('{s}/{sm} Festungen · {c}/{cm} Städte', { s: r.s, sm: r.sMax, c: r.c, cm: r.cMax })
      + (r.extra ? ' · ' + trf('{n} woanders', { n: r.extra }) : '') : tr('nichts eingetragen');
    return `<button type="button" class="s7-goal-row s7-own s7-own-${s7OwnerIndex(r.name)}${on ? ' is-picked' : ''}" aria-pressed="${on}" data-action="s7GoalPick" data-args="${lwArgs(r.name)}">
          <span class="s7-goal-name">${escHtml(r.name)}</span><b class="s7-goal-sum">${r.s + r.c}/${r.sMax + r.cMax}</b>
          <span class="s7-goal-bar"><span class="s7-goal-fill s7-own-${s7OwnerIndex(r.name)} s7-own on" data-css="width:${Math.round(share(r) * 100)}%"></span></span>
          <span class="s7-goal-text">${escHtml(text)}</span></button>`;
  }).join('')}</div>
      <div class="s7-resi-hint">${escHtml(tr('Allianz antippen: nur ihre Ziele auf der Karte zeigen. „woanders“ = hält sie jetzt, gehört aber nicht zu ihrer Endposition.'))}</div>
    </div>`;
}

// Allianz antippen: nur sie hervorheben (nochmal = alle), dazu auf den Hintergrund „Endposition“ wechseln
async function s7GoalPick(name) {
  const key = String(name).toLowerCase();
  s7GoalPicked = s7GoalPicked === key ? null : key;
  if (s7GoalPicked && s7Bg !== 'goal') { await s7SetBg('goal'); return; }
  s7WorldRerender();
}
window.s7GoalPick = s7GoalPick;

// Gesamtkarte vor der Endposition: gehalten und am Ziel „Name ✓“, gehalten, aber Ziel einer anderen „Name → Ziel“ (rot
// gestrichelt), noch von niemandem gehalten „Ziel fehlt“ (weiss gestrichelt), sonst nur der Besitzer.
function s7DrawGoal(ctx, w, W, H, m, lw) {
  const { goalAt, heldBy, same } = s7GoalInfo();
  const pick = s7GoalPicked;
  if (pick) { ctx.fillStyle = 'rgba(0,0,0,0.5)'; ctx.fillRect(0, 0, W, H); }
  const cells = [...(w.cells || [])].sort((a, b) => (a.t === 's' ? 0 : 1) - (b.t === 's' ? 0 : 1));
  for (const c of cells) {
    const k = c.t + c.a + ',' + c.b;
    const goal = goalAt.get(k); const by = heldBy.get(k);
    if (!goal && !by) continue;
    if (pick && !same(goal, pick) && !same(by, pick)) continue;
    const round = c.t === 'c';
    const x = c.x * W, y = c.y * H, bw = (round ? m.city : m.sh_w) * W, bh = (round ? m.city : m.sh_h) * W;
    const ok = goal && same(by, goal); const wrong = goal && by && !ok;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(x - bw / 2, y - bh / 2, bw, bh, round ? bw / 2 : bh * 0.15);
    ctx.fillStyle = by ? s7OwnerColor(by) + 'f0' : 'rgba(255,255,255,0.88)'; ctx.fill();
    if (!by || wrong) ctx.setLineDash([lw * 3, lw * 2]);
    ctx.lineWidth = lw * (wrong ? 2.6 : 2); ctx.strokeStyle = wrong ? '#d50000' : s7OwnerDark(by || goal); ctx.stroke();
    ctx.setLineDash([]);
    const lines = !by ? [goal, tr('fehlt')] : wrong ? [by, '→ ' + goal] : [ok ? by + ' ✓' : by];
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    lines.forEach((t, n) => {
      const size = s7FitSize(ctx, t, bw * 0.86, bh * (round ? 0.27 : 0.38));
      ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
      const ty = y + (lines.length > 1 ? (n ? 1 : -1) * bh * (round ? 0.15 : 0.21) : 0);
      ctx.lineWidth = size * 0.24; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.strokeText(t, x, ty);
      ctx.fillStyle = s7OwnerDark(wrong && n ? goal : by || goal); ctx.fillText(t, x, ty);
    });
    if (round) s7DrawGuard(ctx, x, y, bw, [c.a, c.b]);
    ctx.restore();
  }
}

function s7WorldHtml() {
  const w = s7Data.world;
  if (!w) return '';
  const count = {};
  for (const o of w.tiles || []) {
    if (o.claim) continue; // Beantragtes auf der Gesamtkarte nicht zeigen
    const c = count[o.by] || (count[o.by] = { s: 0, c: 0 });
    c[o.t]++;
  }
  const legend = Object.entries(count).sort((a, b) => (b[1].s + b[1].c) - (a[1].s + a[1].c)).map(([by, c]) =>
    `<span class="s7-chip s7-world-chip s7-own s7-own-${s7OwnerIndex(by)} on">${escHtml(by)}: ${escHtml(trf('{s} Festungen · {c} Städte', { s: c.s, c: c.c }))}</span>`).join('');
  return `<section class="panel s7-world" id="s7-world">
      <div class="panel-head s7-plan-head">
        <div class="s7-plan-title">🗺 ${escHtml(tr('Gesamtkarte'))}</div>
        <span class="panel-sub">${escHtml(tr('Alle Allianzen, soweit eingetragen'))}</span>
        <button class="flt${s7WorldOpen ? ' on' : ''}" type="button" data-action="s7WorldToggle">${escHtml(s7WorldOpen ? tr('Karte schließen') : tr('Karte zeigen'))}</button>
      </div>
      ${w.goal ? `<div class="s7-bg-row"><span class="s7-act-label">${escHtml(tr('Hintergrund aller Karten'))}:</span>
        ${[['full', tr('Bisherige Karte')], ['goal', tr('Endposition')]].map(([kind, label]) => `<button class="flt${s7Bg === kind ? ' on' : ''}" type="button" aria-pressed="${s7Bg === kind}" data-action="s7SetBg" data-args="${lwArgs(kind)}">${escHtml(label)}</button>`).join('')}</div>` : ''}
      ${s7WorldOpen ? `<div class="s7-chips s7-world-legend">${legend || escHtml(tr('Noch nichts eingetragen.'))}</div>
      ${s7GoalHtml()}
      <div class="s7-bg-row"><button class="flt${s7WorldGuard ? ' on' : ''}" type="button" aria-pressed="${s7WorldGuard}" data-action="s7WorldGuardToggle">🛡 ${escHtml(tr('Schutzzeiten zeigen'))}</button></div>
      <figure class="s7-figure">
        <canvas class="s7-img" id="s7-world-map" data-action="s7ToggleImage" data-args="${lwArgs(LW_EL)}"></canvas>
        <figcaption class="s7-figcap" id="s7-world-cap">${escHtml(tr('Karte wird geladen …'))}</figcaption>
      </figure>` : ''}
      ${s7GuardHtml()}
    </section>`;
}

function s7WorldToggle() {
  s7WorldOpen = !s7WorldOpen;
  s7WorldRerender();
}
window.s7WorldToggle = s7WorldToggle;

function s7WorldRerender() {
  const box = document.getElementById('s7-world');
  if (box) box.outerHTML = s7WorldHtml();
  if (s7WorldOpen) s7DrawWorld();
}

// „2026-12-17 22:12:03“ → „17.12. 22:12“ (Serverzeit)
function s7AtText(at) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(at || ''));
  return m ? `${m[3]}.${m[2]}. ${m[4]}:${m[5]}` : '';
}

async function s7DrawWorld() {
  const w = s7Data.world;
  const canvas = document.getElementById('s7-world-map');
  const cap = document.getElementById('s7-world-cap');
  if (!w || !canvas) return;
  let img;
  try { img = await s7FullImage(); } catch (_) {
    if (cap) cap.textContent = tr('Karte konnte nicht geladen werden.');
    return;
  }
  const { ctx, W, H } = s7PaintBase(canvas, img, null);
  const m = w.marker || { sh_w: 0.05, sh_h: 0.026, city: 0.032 };
  const lw = W * 0.0025;
  const cellAt = new Map((w.cells || []).map((c) => [c.t + c.a + ',' + c.b, c]));
  const text = (t, x, y, size, color) => {
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.22; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.strokeText(t, x, y);
    ctx.fillStyle = color; ctx.fillText(t, x, y);
  };
  // Koordinaten zuerst: die Kacheln am Rand bleiben lesbar
  s7DrawAxes(ctx, w, W, H);
  if (s7BgIsGoal()) {
    s7DrawGoal(ctx, w, W, H, m, lw);
    if (cap) cap.textContent = (w.at ? tr('Stand') + ' ' + s7AtText(w.at) + ' · ' : '') + tr('Hintergrund = Endposition · „Name ✓“ = am Ziel, „fehlt“ = noch frei, rot gestrichelt = hält noch eine andere Allianz (→ wem es am Ende gehört) · antippen zum Vergrößern') + s7GuardCap();
    return;
  }
  // erst Strongholds, dann Staedte darueber; Beantragtes anderer Allianzen hier gar nicht
  const tiles = (w.tiles || []).filter((o) => !o.claim).sort((a, b) => (a.t === 's' ? 0 : 1) - (b.t === 's' ? 0 : 1));
  for (const o of tiles) {
    const c = cellAt.get(o.t + o.a + ',' + o.b);
    if (!c) continue;
    const x = c.x * W, y = c.y * H;
    const bw = (o.t === 's' ? m.sh_w : m.city) * W, bh = (o.t === 's' ? m.sh_h : m.city) * W;
    ctx.beginPath(); ctx.roundRect(x - bw / 2, y - bh / 2, bw, bh, bw === bh ? bw / 2 : Math.min(bw, bh) * 0.15);
    ctx.fillStyle = s7OwnerColor(o.by) + 'e6'; ctx.fill();
    ctx.strokeStyle = s7OwnerDark(o.by); ctx.lineWidth = lw * 2.2; ctx.stroke();
    text(String(o.by).slice(0, o.t === 's' ? 6 : 4), x, y, bh * (o.t === 's' ? 0.42 : 0.3), s7OwnerDark(o.by));
  }
  // Wer war wo auf den uebrigen Kacheln (Besitzer stehen schon da, Beantragtes zeigt diese Karte nie)
  s7DrawHistLayer(ctx, w.cells, W, H, m, lw, new Set(tiles.map((o) => o.t + o.a + ',' + o.b).filter((k) => cellAt.has(k))
    .map((k) => s7PosKey(cellAt.get(k).t, cellAt.get(k).x, cellAt.get(k).y))), { now: false, claim: false });
  for (const c of w.cells || []) if (c.t === 'c') s7DrawGuard(ctx, c.x * W, c.y * H, m.city * W, [c.a, c.b]);
  if (cap) {
    cap.textContent = (w.at ? tr('Stand') + ' ' + s7AtText(w.at) + ' · ' : '')
      + (s7Data?.full
        ? tr('Farben wie im Spiel · fehlt etwas, im Ist-Stand eintragen · antippen zum Vergrößern')
        : tr('Farben wie im Spiel · antippen zum Vergrößern')) + s7GuardCap() + s7HistCap();
  }
}

// Uebersicht fuer R4/R5 aus den Daten: alle Kacheln des Plans mit Nummer und Tag (Farbe je Tag)
// Mit gewaehltem Tag (s7PickedDay) stattdessen nur dieser Tag: s7DrawOverviewDay.
async function s7DrawOverview(plan) {
  const canvas = document.getElementById('s7-overview-' + plan.id);
  const cap = document.getElementById('s7-overviewcap-' + plan.id);
  if (!canvas) return;
  let img;
  try { img = await s7FullImage(); } catch (_) {
    if (cap) cap.textContent = tr('Karte konnte nicht geladen werden.');
    return;
  }
  const { ctx, W, H } = s7PaintBase(canvas, img, plan.view);
  const m = plan.marker || { sh_w: 0.09, sh_h: 0.046, city: 0.056 };
  const picked = s7PickedDay[plan.id];
  if (picked != null && plan.days[picked]) {
    s7DrawOverviewDay(ctx, plan, picked, W, H, m); // zeichnet die Koordinaten selbst, vor dem Datum
    if (cap) cap.textContent = tr('Eigene Farbe = gehalten, weiß/gold = Ziele dieses Tages, grau gestrichelt = wird abgegeben, mit Namen = andere Allianz, gestrichelt mit ? = beantragt · Tag nochmal antippen = ganzer Plan') + s7HistCap();
    return;
  }
  const colors = ['#1565c0', '#c62828', '#2e7d32', '#6a1b9a', '#00838f', '#ef6c00', '#ad1457', '#5d4037'];
  const lw = W * 0.004;
  const draw = (x, y, w, h, fill, stroke, big, small, color) => {
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = lw * 1.8; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(h * 0.55)}px Inter, Arial, sans-serif`; ctx.fillStyle = color;
    ctx.fillText(big, x - w * 0.18, y);
    ctx.font = `600 ${Math.round(h * 0.26)}px Inter, Arial, sans-serif`; ctx.fillStyle = '#333';
    ctx.fillText(small, x + w * 0.22, y);
  };
  plan.days.forEach((d, k) => {
    const col = colors[k % colors.length];
    for (const s of d.strongholds || []) {
      if (s.x == null) continue;
      draw(s.x * W, s.y * H, m.sh_w * W, m.sh_h * W, 'rgba(255,255,255,0.92)', col, String(s.nr), d.label, col);
    }
    for (const c of d.cities || []) {
      if (c.x == null) continue;
      const sz = m.city * W;
      draw(c.x * W, c.y * H, sz, sz, 'rgba(255,248,214,0.95)', col, String(c.nr), '', col);
      const shield = s7CityShield(c.level, d.date, c.tile);
      if (shield) s7DrawShield(ctx, c.x * W, c.y * H, sz, shield);
    }
  });
  s7DrawHistLayer(ctx, plan.cells, W, H, m, lw, s7PlanPos(plan, plan.days), { claim: false }); // Beantragtes: s7DrawClaims
  s7DrawClaims(ctx, plan, W, H, m, lw * 1.5);
  s7DrawAxes(ctx, plan, W, H);
  if (cap) cap.textContent = tr('Ganzer Plan aus den aktuellen Daten · Tag in der Liste antippen, um nur ihn zu zeigen · Karte antippen zum Vergrößern') + s7HistCap();
}

// Schriftgroesse, damit der Text in die Breite passt (hoechstens size)
function s7FitSize(ctx, label, maxW, size) {
  ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
  const tw = ctx.measureText(label).width;
  return tw > maxW ? size * maxW / tw : size;
}

// Frueher gehaltene, inzwischen abgegebene Kachel: klein „7✓“ (Haken gruen) ueber der Mitte (x, y), bei mehreren
// Einnahmen dahinter die Tage („7✓15.,19.“). dates = Einnahme-Tage 'YYYY-MM-DD'. Auch vom Editor benutzt.
// left (Stunden, optional): Abklingzeit laeuft noch → „41h“ in Orange.
const S7_CITY_RETAKE_HOURS = 120; // nur Staedte (wie SEASON_CITY_RETAKE_DAYS im Server); Strongholds haben keine Abklingzeit
const S7_ABANDON_HOURS = 1; // Aufgeben dauert im Spiel 1 Stunde, erst dann ist die Kachel weg; bei Staedten kommt die Abklingzeit dazu
// Reststunden bis wieder einnehmbar: Haken + 1 h Aufgeben + bei Staedten (kind 'c') die Abklingzeit. gone = { date: Abgabe-Tag, at: Zeitpunkt des Hakens (Unix-Sekunden, aeltere Haken ohne) },
// gezaehlt ab jetzt bzw. bei einem spaeteren Tag ab dessen Beginn. 0 = wieder einnehmbar.
// Haken ohne Zeitpunkt (vor 19.12.2026): 19:00 am Abgabe-Tag (abgegeben wird meist kurz vor 19 Uhr).
function s7RetakeLeft(gone, viewDate, kind) {
  if (!gone) return 0;
  const from = gone.at ? gone.at * 1000 : new Date(gone.date + 'T19:00:00').getTime();
  const ref = Math.max(Date.now(), new Date(viewDate + 'T00:00:00').getTime());
  const left = from + (S7_ABANDON_HOURS + (kind === 'c' ? S7_CITY_RETAKE_HOURS : 0)) * 3600000 - ref;
  return left > 0 ? Math.ceil(left / 3600000) : 0;
}
// Kompakt („4✓52h“, „4✓15.,17. 52h“) und hoechstens maxW breit (Kachelbreite): die Schrift wird dafuer kleiner,
// damit nichts auf Nachbarkacheln ragt und trotzdem alles dasteht.
function s7DrawBeen(ctx, x, y, size, nr, dates, left, maxW) {
  const parts = [[String(nr ?? '?'), '#222'], ['✓', '#1b8a4f']];
  if (dates.length > 1) parts.push([dates.map((d) => `${Number(d.slice(8))}.`).join(','), '#222']);
  if (left > 0) parts.push([`${dates.length > 1 ? ' ' : ''}${left}h`, '#c25e00']);
  ctx.save();
  ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
  const full = parts.reduce((s, [t]) => s + ctx.measureText(t).width, 0);
  if (maxW && full > maxW) { size *= maxW / full; ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`; }
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.lineWidth = size * 0.22; ctx.strokeStyle = '#fff'; ctx.lineJoin = 'round';
  let cx = x - parts.reduce((s, [t]) => s + ctx.measureText(t).width, 0) / 2;
  for (const [t, color] of parts) {
    ctx.strokeText(t, cx, y); ctx.fillStyle = color; ctx.fillText(t, cx, y);
    cx += ctx.measureText(t).width;
  }
  ctx.restore();
}

// Haelt laut Ist-Stand eine andere Allianz die Kachel (nicht nur beantragt)?
function s7ForeignAt(plan, t, tile) {
  if (!tile) return false;
  return (s7Data?.actual?.others || []).some((o) => o.t === t && !o.claim && o.a === tile[0] && o.b === tile[1])
    || (plan.actual || []).some((o) => o.t === t && o.state === 'foreign' && o.a === tile[0] && o.b === tile[1]);
}

// Ein Tag auf der Uebersicht, wie der aktive Tag im Editor: Karte abgedunkelt, Bestand davor in der eigenen Farbe,
// Ziele des Tages hell (weiss/gold, erledigt mit ✓), Abgaben grau gestrichelt, spaetere Ziele klein, oben das Datum.
function s7DrawOverviewDay(ctx, plan, idx, W, H, m) {
  const own = s7OwnColor(), ownDark = s7OwnDark();
  const lw = W * 0.004;
  const key = (t) => t[0] + ',' + t[1];
  const box = (x, y, w, h, fill, stroke, width, dash) => {
    ctx.save(); ctx.setLineDash(dash || []);
    ctx.beginPath(); ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke(); }
    ctx.restore();
  };
  const text = (t, x, y, size, color, stroke = '#fff') => {
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.18; ctx.strokeStyle = stroke; ctx.strokeText(t, x, y);
    ctx.fillStyle = color; ctx.fillText(t, x, y);
  };
  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  ctx.fillRect(0, 0, W, H);
  // Bestand vor dem Tag laut Plan
  const sh = new Map(), ci = new Map();
  plan.days.slice(0, idx).forEach((d) => {
    for (const r of d.release || []) sh.delete(key(r.tile || []));
    for (const c of d.cities_return_items || []) ci.delete(key(c.tile || []));
    for (const c of d.cities || []) if (c.tile && c.x != null) ci.set(key(c.tile), c);
    for (const s of d.strongholds || []) if (s.tile && s.x != null) sh.set(key(s.tile), s);
    // gleich wieder abgegeben (quick): danach nicht im Bestand
    for (const s of d.strongholds || []) if (s.quick) sh.delete(key(s.tile || []));
    for (const c of d.cities || []) if (c.quick) ci.delete(key(c.tile || []));
  });
  const day = plan.days[idx];
  for (const r of day.release || []) if (r.done) sh.delete(key(r.tile || []));
  for (const c of day.cities_return_items || []) if (c.done) ci.delete(key(c.tile || []));
  const mine = new Set([...sh.keys()].map((k) => 's' + k).concat([...ci.keys()].map((k) => 'c' + k),
    (day.strongholds || []).filter((s) => !s.gone).map((s) => 's' + key(s.tile || [])), (day.cities || []).filter((c) => !c.gone).map((c) => 'c' + key(c.tile || []))));
  // andere Allianzen (Ist-Stand jetzt), soweit nicht laut Plan unsere
  for (const o of plan.actual || []) {
    if (o.state !== 'foreign' || o.x == null || (o.tile && mine.has(o.t + key(o.tile)))) continue;
    const w = (o.t === 's' ? m.sh_w : m.city) * W, h = (o.t === 's' ? m.sh_h : m.city) * W;
    box(o.x * W, o.y * H, w, h, s7OwnerColor(o.by) + 'e6', s7OwnerDark(o.by), lw * 1.8);
    text(String(o.by).slice(0, 6), o.x * W, o.y * H, h * (o.t === 's' ? 0.42 : 0.3), s7OwnerDark(o.by));
  }
  // frueher gehalten, jetzt abgegeben: klein „Nr ✓“ ueber der Kachel (heutige Abgaben zeigt der graue Kasten)
  const been = new Map(); const goneAt = new Map(); // goneAt: letzter Abgabe-Haken (Tag, Zeitpunkt) je Kachel
  plan.days.slice(0, idx + 1).forEach((d) => {
    for (const r of d.release || []) if (r.done && r.tile) goneAt.set('s' + key(r.tile), { date: d.date, at: r.at });
    for (const c of d.cities_return_items || []) if (c.done && c.tile) goneAt.set('c' + key(c.tile), { date: d.date, at: c.at });
  });
  plan.days.slice(0, idx).forEach((d) => {
    for (const [t, list] of [['s', d.strongholds], ['c', d.cities]]) {
      for (const o of list || []) {
        if (!o.tile || o.x == null) continue;
        const k = t + key(o.tile);
        if (!been.has(k)) been.set(k, { o, t, dates: [] });
        been.get(k).dates.push(d.date);
      }
    }
  });
  for (const r of day.release || []) if (!(r.done && s7ForeignAt(plan, 's', r.tile))) been.delete('s' + key(r.tile || []));
  for (const c of day.cities_return_items || []) been.delete('c' + key(c.tile || []));
  for (const [k, { o, t, dates }] of been) {
    if (mine.has(k)) continue;
    const h = t === 's' ? m.sh_h * W : m.city * W;
    const tw = (t === 's' ? m.sh_w : m.city) * W;
    s7DrawBeen(ctx, o.x * W, o.y * H - h * 0.85, h * 0.42, o.nr, dates, s7RetakeLeft(goneAt.get(k), day.date, t), tw * 0.95);
  }
  // spaetere Ziele: klein mit Nummer und Tag
  const seen = new Set();
  plan.days.slice(idx + 1).forEach((d) => {
    const tag = `${Number(d.date.slice(8))}.`;
    for (const s of d.strongholds || []) {
      if (s.x == null || seen.has('s' + s.nr) || sh.has(key(s.tile || []))) continue;
      seen.add('s' + s.nr);
      text(`${s.nr} · ${tag}`, s.x * W, s.y * H, m.sh_h * W * 0.34, '#fff', 'rgba(0,0,0,0.85)');
    }
  });
  // Bestand
  for (const s of sh.values()) {
    const w = m.sh_w * W, h = m.sh_h * W;
    box(s.x * W, s.y * H, w, h, own + 'e6', ownDark, lw * 1.8);
    text(String(s.nr), s.x * W, s.y * H, h * 0.55, '#222');
  }
  for (const c of ci.values()) {
    const sz = m.city * W;
    box(c.x * W, c.y * H, sz, sz, own + 'e6', ownDark, lw * 1.8);
    text(String(c.nr), c.x * W, c.y * H, sz * 0.5, '#222');
  }
  // Abgaben und Rueckgaben dieses Tages
  for (const r of day.release || []) {
    if (r.x == null || (r.quick && !r.done) || (r.done && s7ForeignAt(plan, 's', r.tile))) continue; // quick: steht noch als Ziel da
    const w = m.sh_w * W, h = m.sh_h * W;
    box(r.x * W, r.y * H, w, h, 'rgba(220,220,220,0.95)', '#333', lw * 1.8, [lw * 2, lw * 1.5]);
    const label = `${r.nr} ↪ ${String(r.to || '').toLowerCase() === 'frei' ? tr('frei') : r.to}${r.done ? ' ✓' : ''}`;
    text(label, r.x * W, r.y * H, s7FitSize(ctx, label, w * 0.92, h * 0.4), '#333');
  }
  for (const c of day.cities_return_items || []) {
    if (c.quick && !c.done) continue;
    const at = (c.quick && !s7ForeignAt(plan, 'c', c.tile) ? (day.cities || []).find((x) => x.nr === c.nr) : null) || ci.get(key(c.tile || [])) || (c.done && !s7ForeignAt(plan, 'c', c.tile) ? c : null);
    if (!at || at.x == null) continue;
    const sz = m.city * W;
    box(at.x * W, at.y * H, sz, sz, 'rgba(220,220,220,0.95)', '#333', lw * 1.8, [lw * 2, lw * 1.5]);
    text(`${c.nr} ↩${c.to && String(c.to).toLowerCase() !== 'frei' ? ' ' + c.to : ''}${c.done ? ' ✓' : ''}`, at.x * W, at.y * H, sz * 0.3, '#333');
  }
  // Ziele des Tages (Schilde zuletzt, damit ihr Text nicht unter einer Kachel verschwindet)
  const shields = [];
  for (const c of day.cities || []) {
    if (c.x == null || c.gone) continue;
    const back = c.quick ? '↩' : '';
    const sz = m.city * W;
    if (c.done) { box(c.x * W, c.y * H, sz, sz, own + 'e6', ownDark, lw * 2.4); text(`${c.nr}✓${back}`, c.x * W, c.y * H, sz * (back ? 0.36 : 0.46), '#222'); }
    else {
      box(c.x * W, c.y * H, sz * 1.06, sz * 1.06, '#fff3b0', '#f0a500', lw * 2.8); text(c.nr + back, c.x * W, c.y * H, sz * (back ? 0.42 : 0.55), '#a05a00');
      const shield = s7CityShield(c.level, day.date, c.tile);
      if (shield) shields.push([c.x * W, c.y * H, sz, shield]);
    }
  }
  for (const s of day.strongholds || []) {
    if (s.x == null || s.gone) continue;
    const x = s.x * W, y = s.y * H, w = m.sh_w * W, h = m.sh_h * W;
    if (s.quick) {
      if (s.done) box(x, y, w, h, own + 'e6', ownDark, lw * 2.4); else box(x, y, w * 1.06, h * 1.1, '#ffffff', '#f0a500', lw * 2.8);
      const label = `${s.nr}${s.done ? '✓' : ''} ↪`;
      text(label, x, y, s7FitSize(ctx, label, w * 0.92, h * 0.62), s.done ? '#222' : '#c62828');
    } else if (s.done) {
      box(x, y, w, h, own + 'e6', ownDark, lw * 2.4);
      text(String(s.nr), x - w * 0.18, y, h * 0.7, '#222'); text('✓', x + w * 0.25, y, h * 0.5, '#222');
    } else {
      box(x, y, w * 1.06, h * 1.1, '#ffffff', '#f0a500', lw * 2.8);
      text(String(s.nr), x - w * 0.18, y, h * 0.72, '#c62828'); text('L' + s.level, x + w * 0.25, y, h * 0.36, '#333');
    }
  }
  s7DrawHistLayer(ctx, plan.cells, W, H, m, lw, s7PlanPos(plan, plan.days), { claim: false }); // Beantragtes: s7DrawClaims
  s7DrawClaims(ctx, plan, W, H, m, lw * 1.5);
  for (const [x, y, sz, shield] of shields) s7DrawShield(ctx, x, y, sz, shield);
  s7DrawAxes(ctx, plan, W, H); // vor dem Datum, damit sie es nicht ueberdecken
  // Datum oben links (fuer Screenshots)
  const label = `${plan.title.split(/[–-]/)[0].trim()} · ${s7WeekdayLabel(day).replace(/&[^;]+;/g, '').split(' ')[0]} ${s7FormatDate(day.date)}`;
  ctx.font = `700 ${Math.round(W * 0.03)}px Inter, Arial, sans-serif`;
  const tw = ctx.measureText(label).width;
  box(W * 0.015 + (tw + W * 0.03) / 2, W * 0.035, tw + W * 0.03, W * 0.05, 'rgba(0,0,0,0.8)', '#f0a500', lw);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff';
  ctx.fillText(label, W * 0.015 + (tw + W * 0.03) / 2, W * 0.035);
}

// Tag in der Liste antippen: Uebersicht zeigt nur ihn, nochmal antippen = wieder der ganze Plan
function s7PickDay(planId, idx, e) {
  if (e?.target?.closest?.('button, a, input')) return; // Haken-Knoepfe in der Zeile nicht abfangen
  s7PickedDay[planId] = s7PickedDay[planId] === idx ? null : idx;
  const plan = s7Data?.plans?.find((p) => p.id === planId);
  if (!plan) return;
  document.querySelectorAll(`#s7-plan-${CSS.escape(planId)} .s7-day.is-pickable`).forEach((li, k) => li.classList.toggle('is-active', s7PickedDay[planId] === k));
  s7DrawOverview(plan);
  // auf schmalen Bildschirmen steht die Karte ueber der Liste: hinscrollen
  if (s7PickedDay[planId] != null && window.innerWidth < 900) document.getElementById('s7-overview-' + planId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.s7PickDay = s7PickDay;

function s7FullPlanHtml(plan) {
  const pickable = !plan.has_image && plan.has_base;
  // Beim ersten Anzeigen ist heute gewaehlt (Karte zeigt den Tag); nochmal antippen zeigt den ganzen Plan (null)
  if (pickable && s7PickedDay[plan.id] === undefined) s7PickedDay[plan.id] = s7TodayIndex(plan.days, s7Data.today);
  const days = (plan.days || []).map((d, k) => s7DayRowHtml(d, s7Data.today, plan.variant ? null : plan.id, pickable ? { plan: plan.id, idx: k } : null)).join('');
  const past = (plan.days || []).filter((d, k) => s7DayClosed(d, s7Data.today) && !(pickable && s7PickedDay[plan.id] === k)).length;
  const image = plan.has_image ? `
      <figure class="s7-figure">
        <img class="s7-img" id="s7-img-${escHtml(plan.id)}" alt="${escHtml(plan.title)}" data-action="s7ToggleImage" data-args="${lwArgs(LW_EL)}">
        <figcaption class="s7-figcap" id="s7-imgcap-${escHtml(plan.id)}">${escHtml(tr('Bild wird geladen …'))}</figcaption>
      </figure>` : plan.has_base && plan.days?.length ? `
      <figure class="s7-figure">
        <canvas class="s7-img" id="s7-overview-${escHtml(plan.id)}" data-action="s7ToggleImage" data-args="${lwArgs(LW_EL)}"></canvas>
        <figcaption class="s7-figcap" id="s7-overviewcap-${escHtml(plan.id)}">${escHtml(tr('Karte wird geladen …'))}</figcaption>
      </figure>` : '';
  const hasFig = plan.has_image || (plan.has_base && plan.days?.length);
  const edit = plan.model && typeof window.s7EditorOpen === 'function'
    ? `<button class="flt" type="button" data-action="s7EditorOpen" data-args="${lwArgs(plan.id)}">✏ ${escHtml(tr('Bearbeiten'))}</button>` : '';
  const meta = plan.versions ? `<span class="panel-sub">${escHtml(trf('in der App geändert · {n} Version(en)', { n: plan.versions }))}</span>` : '';
  const variant = plan.variant ? `<div class="s7-variant-note">🧪 ${escHtml(tr('Planspiel – nur zum Vergleichen. Gültig ist der Plan ganz oben; Mitglieder sehen nur den.'))}</div>` : '';
  return `
    <section class="panel s7-plan s7-plan-full${plan.variant ? ' s7-plan-variant' : ''}" id="s7-plan-${escHtml(plan.id)}">
      <div class="panel-head s7-plan-head"><div class="s7-plan-title">${escHtml(plan.title)}</div>${meta}${edit}</div>
      ${variant}
      ${s7CurrentHtml(plan, true)}
      <div class="s7-full-grid${hasFig ? '' : ' s7-no-image'}">
        ${image}
        <ol class="s7-days${s7ShowPast ? ' s7-show-past' : ''}">${s7PastRowHtml(past)}${days}</ol>
      </div>
    </section>`;
}

async function s7LoadImage(planId) {
  const img = document.getElementById('s7-img-' + planId);
  const cap = document.getElementById('s7-imgcap-' + planId);
  if (!img) return;
  const show = (url) => {
    img.src = url;
    if (cap) cap.textContent = tr('Antippen zum Vergrößern');
  };
  try {
    show(await s7ImageUrl(planId, ''));
  } catch (_) {
    if (cap) cap.textContent = tr('Bild konnte nicht geladen werden.');
  }
}

// Bild ueber die API holen (mit Anmeldung und Rangpruefung) und als blob:-Adresse merken.
// kind '' = ganzer Plan (nur R4/R5), 'full' = ganze Serverkarte ohne Eintraege (alle)
async function s7ImageUrl(planId, kind) {
  const key = kind + ':' + planId;
  if (s7ImageUrls[key]) return s7ImageUrls[key];
  const params = new URLSearchParams({ plan: planId });
  if (kind) params.set('kind', kind);
  const alliance = getEffectiveAllianceForApi();
  if (alliance) params.set('alliance', alliance);
  if (authMember?.discord_id) params.set('discord_id', authMember.discord_id);
  const r = await fetch(`${window.getApiBase()}/s7-plan/image?${params}`, { headers: lwhubAuthHeaders() });
  if (!r.ok) throw new Error(String(r.status));
  s7ImageUrls[key] = URL.createObjectURL(await r.blob());
  return s7ImageUrls[key];
}

// Ganze Serverkarte (einmal laden). Alle Karten sind Ausschnitte daraus, je Plan nur das Routengebiet (plan.view).
// Hintergrund „Endposition“ (s7SetBg): anderes Bild mit genau demselben Ausschnitt.
const s7FullImgs = {};
async function s7FullImage() {
  const kind = s7BgIsGoal() ? 'goal' : 'full';
  if (!s7FullImgs[kind]) {
    const img = new Image();
    img.src = await s7ImageUrl(kind, kind);
    await img.decode();
    s7FullImgs[kind] = img;
  }
  return s7FullImgs[kind];
}

// Ausschnitt view ([x, y, Breite, Hoehe] als Anteile der Gesamtkarte, null = ganz) auf den Canvas zeichnen. Kleine
// Ausschnitte bis zu doppelt so gross, damit Nummern und Namen darauf scharf bleiben. Liefert { ctx, W, H }.
function s7PaintBase(canvas, img, view) {
  const [vx, vy, vw, vh] = view || [0, 0, 1, 1];
  const sw = vw * img.naturalWidth, sh = vh * img.naturalHeight;
  const k = Math.max(1, Math.min(2, 2000 / sw));
  const W = Math.round(sw * k), H = Math.round(sh * k);
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, vx * img.naturalWidth, vy * img.naturalHeight, sw, sh, 0, 0, W, H);
  return { ctx, W, H };
}

// Kartenausschnitt zeichnen, darauf nur die Kacheln des aktuellen Tages: Strongholds (weiss, gold umrandet),
// Staedte (gelb) und was abgegeben wird (grau gestrichelt). Positionen x/y kommen als Anteil aus dem JSON.
async function s7DrawDayMap(plan) {
  const canvas = document.getElementById('s7-daymap-' + plan.id);
  const cap = document.getElementById('s7-daymapcap-' + plan.id);
  if (!canvas) return;
  let img;
  try { img = await s7FullImage(); } catch (_) {
    if (cap) cap.textContent = tr('Karte konnte nicht geladen werden.');
    return;
  }
  const { ctx, W, H } = s7PaintBase(canvas, img, plan.view);
  const m = plan.marker || { sh_w: 0.09, sh_h: 0.046, city: 0.056 };
  const day = plan.current;
  const box = (x, y, w, h, fill, stroke, lw, dash) => {
    ctx.save();
    ctx.setLineDash(dash || []);
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, w === h ? w / 2 : Math.min(w, h) * 0.15);
    if (fill) ctx.fill();
    ctx.stroke();
    ctx.restore();
  };
  // schon gehalten: gruen, damit man sieht, was schon steht. Mit Ist-Stand (plan.actual) dieser, sonst die Haken.
  // Ist-Stand: orange umrandet = steht nicht im Plan, rot gestrichelt = laut Plan schon da, fehlt aber.
  const ownedLater = [];
  const inDay = new Set([...(day.strongholds || []).filter((s) => !s.gone).map((s) => 's' + s.nr), ...(day.cities || []).filter((c) => !c.gone).map((c) => 'c' + c.nr)]);
  const heldNow = new Set();
  const blockedToday = []; // Ziele dieses Tages, die laut Ist-Stand eine andere Allianz haelt oder beantragt hat
  const releasing = new Set((day.release || []).map((r) => 's' + r.nr));
  const owned = plan.actual || plan.owned || [];
  const own = s7OwnColor(), ownDark = s7OwnDark();
  for (const o of owned) {
    if (o.x == null) continue;
    if (o.state === 'claim') { // beantragt (kommt vom Server nur fuer R4/R5); auf Zielen/Abgaben des Tages nur Ring und Name
      if (o.nr && (inDay.has(o.t + o.nr) || releasing.has(o.t + o.nr))) blockedToday.push(o);
      else s7DrawClaim(ctx, o.x * W, o.y * H, (o.t === 's' ? m.sh_w : m.city) * W, (o.t === 's' ? m.sh_h : m.city) * W, o.by, W * 0.006);
      continue;
    }
    if (o.state !== 'missing' && o.state !== 'foreign' && o.nr) heldNow.add(o.t + o.nr);
    if (o.nr && inDay.has(o.t + o.nr)) { if (o.state === 'foreign') blockedToday.push(o); continue; }
    const w = (o.t === 's' ? m.sh_w : m.city) * W, h = (o.t === 's' ? m.sh_h : m.city) * W;
    if (o.state === 'foreign') box(o.x * W, o.y * H, w, h, s7OwnerColor(o.by) + 'e6', s7OwnerDark(o.by), W * 0.007);
    else if (o.state === 'missing') box(o.x * W, o.y * H, w, h, o.by ? s7OwnerColor(o.by) + '70' : 'rgba(198,40,40,0.18)', '#c62828', W * 0.005, [W * 0.008, W * 0.005]);
    else box(o.x * W, o.y * H, w, h, own + 'e6', o.state === 'extra' ? '#000' : ownDark, W * (o.state === 'extra' ? 0.009 : 0.007), o.state === 'extra' ? [W * 0.01, W * 0.005] : null);
    ownedLater.push([o, w, h]);
  }
  const text = (t, x, y, size, color) => {
    ctx.font = `700 ${Math.round(size)}px Inter, Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = size * 0.18;
    ctx.strokeStyle = '#fff';
    ctx.strokeText(t, x, y);
    ctx.fillStyle = color;
    ctx.fillText(t, x, y);
  };
  for (const [o, w, h] of ownedLater) {
    if (o.state === 'foreign') {
      text(String(o.by).slice(0, 6), o.x * W, o.y * H - (o.nr ? h * 0.15 : 0), h * (o.t === 's' ? 0.42 : 0.3), s7OwnerDark(o.by));
      if (o.nr) text(String(o.nr), o.x * W, o.y * H + h * 0.28, h * 0.3, '#333');
      continue;
    }
    const missing = o.state === 'missing';
    const label = (o.nr ? `${o.nr}${o.t === 's' ? ' ' : ''}${missing ? '✗' : '✓'}` : '!') + (missing && o.by ? ` ${String(o.by).slice(0, 6)}` : '');
    text(label, o.x * W, o.y * H, h * (o.t === 's' ? 0.55 : 0.4), missing ? '#c62828' : '#222');
  }
  const lw = W * 0.006;
  for (const r of day.release || []) {
    if (r.x == null || (r.quick && !r.done) || (r.done && s7ForeignAt(plan, 's', r.tile))) continue; // quick: steht noch als Ziel da; abgegeben und uebernommen: die fremde Kachel steht schon da
    const x = r.x * W, y = r.y * H, w = m.sh_w * W, h = m.sh_h * W;
    box(x, y, w, h, 'rgba(255,255,255,0.75)', '#555', lw, [lw * 2, lw * 1.5]);
    const label = `${r.nr} ↪ ${String(r.to || '').toLowerCase() === 'frei' ? tr('frei') : r.to}${r.done ? ' ✓' : ''}`;
    text(label, x, y, s7FitSize(ctx, label, w * 0.92, h * 0.42), '#444');
  }
  for (const c of day.cities || []) {
    if (c.x == null) continue;
    const x = c.x * W, y = c.y * H, s = m.city * W;
    const back = c.quick ? '↩' : '';
    if (c.gone) { // gleich wieder abgegeben
      if (s7ForeignAt(plan, 'c', c.tile)) continue;
      box(x, y, s, s, 'rgba(255,255,255,0.75)', '#555', lw, [lw * 2, lw * 1.5]); text(`${c.nr} ↩ ✓`, x, y, s * 0.3, '#444'); continue;
    }
    // schon eingenommen: wie die anderen eigenen Staedte (Allianzfarbe, Nummer mit ✓)
    if (c.done || heldNow.has('c' + c.nr)) { box(x, y, s, s, own + 'e6', ownDark, W * 0.007); text(`${c.nr}✓${back}`, x, y, s * (back ? 0.36 : 0.46), '#222'); continue; }
    box(x, y, s, s, '#fff3b0', '#e09a00', lw * 1.3);
    text(c.nr + back, x, y, s * (back ? 0.42 : 0.55), '#a05a00');
    const shield = s7CityShield(c.level, day.date, c.tile);
    if (shield) s7DrawShield(ctx, x, y, s, shield);
  }
  for (const s of day.strongholds || []) {
    if (s.x == null || s.gone) continue; // gone: gleich wieder abgegeben, steht als Abgabe da
    const x = s.x * W, y = s.y * H, w = m.sh_w * W, h = m.sh_h * W;
    // hell = machbar (bester Resi-Stand reicht), grau = noch nicht; ohne Resi-Daten wie bisher gold
    const done = s.done || heldNow.has('s' + s.nr);
    const st = done ? 'ok' : s7LevelState(s.level, day.date)?.state;
    const ok = !st || st === 'ok';
    box(x, y, w, h, ok ? '#ffffff' : 'rgba(90,90,90,0.85)', st === 'ok' ? '#2ecb7a' : ok ? '#f0a500' : '#222', lw * 1.5);
    text(String(s.nr), x - w * 0.18, y, h * 0.75, ok ? '#c62828' : '#ddd');
    text('L' + s.level, x + w * 0.25, y - (st ? h * 0.2 : 0), h * 0.32, ok ? '#333' : '#eee');
    if (done) { box(x, y, w, h, own + 'e6', ownDark, lw * 1.8); text(String(s.nr), x - w * 0.18, y, h * 0.75, '#222'); text('✓', x + w * 0.25, y, h * 0.5, '#222'); } else if (st) text(st === 'ok' ? '✓' : st === 'soon' ? '~' : '✗', x + w * 0.25, y + h * 0.24, h * 0.3, st === 'ok' ? '#1b8a4f' : ok ? '#a66b00' : '#ffb3b3');
    if (s.quick) text('↪', x + w * 0.42, y - h * 0.32, h * 0.42, '#444');
  }
  // Ziele, die eine andere Allianz haelt („Name“) oder beantragt hat („Name?“)
  for (const o of blockedToday) {
    const w = (o.t === 's' ? m.sh_w : m.city) * W, h = (o.t === 's' ? m.sh_h : m.city) * W;
    box(o.x * W, o.y * H, w * 1.08, h * (o.t === 'c' ? 1.08 : 1.12), null, s7OwnerDark(o.by), lw * 1.8, [lw * 2, lw * 1.5]);
    text(String(o.by).slice(0, 8) + (o.state === 'claim' ? '?' : ''), o.x * W, o.y * H - h * 0.62, h * 0.34, s7OwnerDark(o.by));
  }
  // Wer war wo auf den uebrigen Kacheln; Beantragtes ist oben schon gezeichnet
  s7DrawHistLayer(ctx, plan.cells, W, H, m, lw, s7PlanPos(plan, [day]), { claim: false });
  s7DrawAxes(ctx, plan, W, H);
  if (cap) {
    cap.textContent = plan.actual
      ? tr('Farben wie im Spiel: eigene Farbe = Ist-Stand, schwarz gestrichelt = nicht im Plan, rot gestrichelt = laut Plan da, fehlt aber, mit Namen = andere Allianz, weiß = Ziele dieses Tages · antippen zum Vergrößern')
      : tr('Eigene Farbe (wie im Spiel) = schon gehalten, weiß = Ziele dieses Tages · antippen zum Vergrößern');
    if ((plan.actual || []).some((o) => o.state === 'claim')) cap.textContent += ' · ' + tr('gestrichelt mit „?“ = beantragt');
    cap.textContent += s7HistCap();
  }
}

// Bild antippen: in voller Groesse (seitlich scrollbar) bzw. wieder eingepasst
function s7ToggleImage(el) {
  el?.closest('.s7-figure, .s7-daymap-wrap')?.classList.toggle('s7-zoom');
}
window.s7ToggleImage = s7ToggleImage;

// ── Karte in Mein Bereich ──
function s7RenderMeCard() {
  const card = document.getElementById('me-s7-card');
  const content = document.getElementById('me-s7-content');
  if (!card || !content) return;
  if (!s7HasPlan()) { card.hidden = true; content.innerHTML = ''; return; }
  const sub = document.getElementById('me-s7-sub');
  if (sub) sub.textContent = tr('Was heute ansteht') + ' · ' + s7FormatDate(s7Data.today);
  const valid = s7Data.plans.filter((p) => !p.variant); // Planspiel nicht in Mein Bereich
  content.innerHTML = valid.map((plan) => `
    <div class="s7-me-plan">
      ${valid.length > 1 ? `<div class="s7-plan-title">${escHtml(plan.title)}</div>` : ''}
      ${s7CurrentHtml(plan)}
    </div>`).join('');
  card.hidden = false;
}
