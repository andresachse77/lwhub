// LWHub – S7 Plan (/s7/plan, page-s7) und die Karte „S7 Plan“ in Mein Bereich (#me-s7-card).
// Daten: GET /s7-plan (api/src/season-plans.php). Der Server entscheidet, was ankommt: R4/R5 alle Tage samt
// Bild, alle anderen nur den heutigen Eintrag (an Tagen ohne Eintrag den naechsten). Das Bild kommt nur ueber
// GET /s7-plan/image mit Rangpruefung und wird per fetch als Blob angezeigt (keine feste, offene Adresse).
// Neue Plaene/Bilder: nur Dateien in api/data/s7/, hier ist nichts fest verdrahtet.

let s7Data = null;            // Antwort von /s7-plan oder null
const s7ImageUrls = {};       // Plan-ID → blob:-Adresse (einmal je Seitenaufruf laden)

function s7HasPlan() {
  return !!s7Data?.plans?.length;
}

// Nach der Anmeldung (start.js): Plaene holen, Reiter und Karte ein-/ausblenden
async function s7LoadStatus() {
  s7Data = null;
  try {
    const alliance = getEffectiveAllianceForApi();
    const params = new URLSearchParams();
    if (alliance) params.set('alliance', alliance);
    if (authMember?.discord_id) params.set('discord_id', authMember.discord_id);
    const data = await fetchJson('/s7-plan?' + params.toString());
    if (data?.ok) s7Data = data;
  } catch (_) { /* kein Plan oder kein Zugriff: Reiter bleibt aus */ }
  setTabVisible('tab-s7', s7HasPlan());
  s7RenderMeCard();
  if (document.getElementById('page-s7')?.classList.contains('active')) s7RenderPage();
}

// ── Darstellung eines Tages ──
function s7FormatDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[3]}.${m[2]}.${m[1]}` : String(iso || '');
}

function s7WeekdayLabel(day) {
  return escHtml(day.label || s7FormatDate(day.date));
}

function s7Chips(day) {
  const chips = [];
  for (const c of day.cities || []) {
    chips.push(`<span class="s7-chip s7-chip-city">🏙 ${escHtml(tr('Stadt'))} ${escHtml(c.nr)} · Lv.${escHtml(c.level)}</span>`);
  }
  for (const s of day.strongholds || []) {
    const zpa = s.needs_zpa_clear ? ` <span class="s7-zpa">${escHtml(tr('zpa räumt vorher'))}</span>` : '';
    chips.push(`<span class="s7-chip s7-chip-sh">🏯 Stronghold ${escHtml(s.nr)} · L${escHtml(s.level)}${zpa}</span>`);
  }
  for (const r of day.release || []) {
    const to = String(r.to || '').toLowerCase() === 'frei' ? tr('freigeben') : `${tr('an')} ${escHtml(r.to)}`;
    chips.push(`<span class="s7-chip s7-chip-release">↪ ${escHtml(tr('abgeben'))}: Stronghold ${escHtml(r.nr)} ${to}</span>`);
  }
  if ((day.cities_return || []).length) {
    chips.push(`<span class="s7-chip s7-chip-release">↩ ${escHtml(tr('Städte zurückgeben'))}: ${day.cities_return.map(escHtml).join(' + ')}</span>`);
  }
  return chips.join('');
}

// Grosse Karte „Heute“ bzw. „Als Nächstes“ (Mitglieder, Kopf der R4-Ansicht, Mein Bereich)
function s7CurrentHtml(plan) {
  const day = plan.current;
  if (!day) {
    return `<div class="s7-now s7-now-done">${escHtml(tr('Der Plan ist abgeschlossen.'))}</div>`;
  }
  const when = plan.is_today ? tr('Heute') : tr('Als Nächstes');
  const chips = s7Chips(day);
  return `<div class="s7-now${plan.is_today ? ' is-today' : ''}">
    <div class="s7-now-when">${escHtml(when)} · ${s7WeekdayLabel(day)} <span class="s7-date">${escHtml(s7FormatDate(day.date))}</span></div>
    ${chips ? `<div class="s7-chips">${chips}</div>` : `<div class="s7-summary">${escHtml(day.summary || '')}</div>`}
  </div>`;
}

function s7DayRowHtml(day, today) {
  const cls = day.date === today ? ' is-today' : day.date < today ? ' is-past' : '';
  const held = day.held != null && day.max != null ? `<span class="s7-held" title="${escHtml(tr('Strongholds gehalten / maximal'))}">${escHtml(day.held)}/${escHtml(day.max)}</span>` : '';
  return `<li class="s7-day${cls}">
    <div class="s7-day-head"><span class="s7-day-label">${s7WeekdayLabel(day)}</span> <span class="s7-date">${escHtml(s7FormatDate(day.date))}</span>${held}</div>
    <div class="s7-chips">${s7Chips(day) || `<span class="s7-summary">${escHtml(day.summary || '')}</span>`}</div>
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
  box.innerHTML = s7Data.plans.map((plan) => s7Data.full ? s7FullPlanHtml(plan) : `
    <section class="panel s7-plan">
      <div class="panel-head"><div class="s7-plan-title">${escHtml(plan.title)}</div></div>
      ${s7CurrentHtml(plan)}
    </section>`).join('');
  if (s7Data.full) s7Data.plans.forEach((plan) => { if (plan.has_image) s7LoadImage(plan.id); });
}

function s7FullPlanHtml(plan) {
  const days = (plan.days || []).map((d) => s7DayRowHtml(d, s7Data.today)).join('');
  const image = plan.has_image ? `
      <figure class="s7-figure">
        <img class="s7-img" id="s7-img-${escHtml(plan.id)}" alt="${escHtml(plan.title)}" data-action="s7ToggleImage" data-args="${lwArgs(LW_EL)}">
        <figcaption class="s7-figcap" id="s7-imgcap-${escHtml(plan.id)}">${escHtml(tr('Bild wird geladen …'))}</figcaption>
      </figure>` : '';
  return `
    <section class="panel s7-plan s7-plan-full">
      <div class="panel-head"><div class="s7-plan-title">${escHtml(plan.title)}</div></div>
      ${s7CurrentHtml(plan)}
      <div class="s7-full-grid${plan.has_image ? '' : ' s7-no-image'}">
        ${image}
        <ol class="s7-days">${days}</ol>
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
  if (s7ImageUrls[planId]) { show(s7ImageUrls[planId]); return; }
  try {
    const params = new URLSearchParams({ plan: planId });
    const alliance = getEffectiveAllianceForApi();
    if (alliance) params.set('alliance', alliance);
    if (authMember?.discord_id) params.set('discord_id', authMember.discord_id);
    const r = await fetch(`${window.getApiBase()}/s7-plan/image?${params}`, { headers: lwhubAuthHeaders() });
    if (!r.ok) throw new Error(String(r.status));
    s7ImageUrls[planId] = URL.createObjectURL(await r.blob());
    show(s7ImageUrls[planId]);
  } catch (_) {
    if (cap) cap.textContent = tr('Bild konnte nicht geladen werden.');
  }
}

// Bild antippen: in voller Groesse (seitlich scrollbar) bzw. wieder eingepasst
function s7ToggleImage(el) {
  el?.closest('.s7-figure')?.classList.toggle('s7-zoom');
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
  content.innerHTML = s7Data.plans.map((plan) => `
    <div class="s7-me-plan">
      ${s7Data.plans.length > 1 ? `<div class="s7-plan-title">${escHtml(plan.title)}</div>` : ''}
      ${s7CurrentHtml(plan)}
    </div>`).join('');
  card.hidden = false;
}
