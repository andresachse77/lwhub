// LWHub-Scanner – VS-Rangliste aus Text (text.html). Den Text liefert der iOS-Kurzbefehl („Text aus Bild
// extrahieren“, Apple Vision) per #text=… in der Adresse oder ueber die Zwischenablage. Ausgewertet wird mit
// js/text-vs.js, zugeordnet mit MatchingEngine (matching.js) wie im Cockpit, uebertragen ueber
// POST /scans/sync im Format des Web-Scanners (entries[].vs). Die Bilder bleiben auf dem iPhone.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n === null || n === undefined ? '' : Math.round(n).toLocaleString('de-DE'));

let apiUrl = null;
let members = [];
let rows = [];        // Plaetze der eigenen Allianz (bzw. ohne lesbares Kuerzel)
let others = [];      // Plaetze anderer Allianzen (werden nicht uebertragen)
let typeTouched = false;
// Eine Erfassung = eine scan_id: erneutes Uebertragen derselben Liste ersetzt die Werte (Konzept v2, A12)
let scanId = newScanId();

function newScanId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

// Spieltag nach Serverzeit (UTC-2, wie scanGameTime() in api/src/members.php): 0 = Mo … 6 = So
function gameDayIndex() {
  const t = new Date(Date.now() - 2 * 3600 * 1000);
  return (t.getUTCDay() + 6) % 7;
}

// Allianz-Kuerzel vergleichen wie im Cockpit (scanner-app.js): 1/l/I/i/| und 0/O gleich, sonst exakt
function sameAllianceTag(a, b) {
  const n = (t) => String(t || '').trim().toLowerCase().replace(/[il|]/g, '1').replace(/o/g, '0').replace(/[^a-z0-9]/g, '');
  return n(a) === n(b);
}

function setupDays() {
  const sel = $('daySelect');
  sel.innerHTML = LwTextVs.DAYS.slice(0, 6).map((d, i) => `<option value="${d}">${d}</option>`).join('');
  sel.value = LwTextVs.DAYS[Math.min(gameDayIndex(), 5)];
}

function updateTypeUi(detected) {
  const type = $('typeSelect').value;
  $('dayLabel').hidden = type !== 'VS_DAY';
  let hint = type === 'VS_DAY'
    ? 'Welcher Tag im Spiel hell hinterlegt war, steht nicht im Text. Vorgewählt ist heute (Serverzeit).'
    : 'Wochen-Rang: ein Wert je Spieler für die ganze Woche.';
  if (detected && detected !== type) hint += ' ⚠️ Im Text sieht es nach ' + (detected === 'VS_DAY' ? 'Tagesrang' : 'Wochen-Rang') + ' aus.';
  $('typeHint').textContent = hint;
}

// ─── Auswerten ────────────────────────────────────────────────────────────────────────────────
let lastDetected = null;

// Genau ein Mitglied (Name ab 5 Zeichen), dessen Name im gelesenen Text steckt; sonst null
function containedMember(read) {
  const text = MatchingEngine.cleanName(read);
  const hits = members.filter((m) => {
    const n = MatchingEngine.cleanName(m.name);
    return n.length >= 5 && text.includes(n);
  });
  return hits.length === 1 ? hits[0] : null;
}

function evaluate() {
  const alliance = $('allianceSelect').value;
  const text = $('textInput').value;
  const blocks = LwTextVs.parse(text);
  const detectedDay = blocks.some((b) => b.type === 'VS_DAY');
  lastDetected = blocks.length ? (detectedDay ? 'VS_DAY' : 'VS_WEEK') : null;
  if (lastDetected && !typeTouched) $('typeSelect').value = lastDetected;
  updateTypeUi(lastDetected);

  const merged = LwTextVs.merge(blocks);
  const own = merged.filter((r) => !r.tag || sameAllianceTag(r.tag, alliance));
  others = merged.filter((r) => r.tag && !sameAllianceTag(r.tag, alliance));
  rows = own.map((r) => {
    const m = MatchingEngine.findMatch({ name: r.name }, members);
    const sure = !!m && m.score >= 0.75 && !r.unsure && !!r.tag && r.points !== null;
    let note = r.unsure || '';
    if (!r.tag) note = note || 'Allianz nicht lesbar';
    if (!m) {
      // Reste vom Avatar vor dem Namen ("EAD BIbia Balduranos"): Mitglied vorschlagen, dessen Name darin steckt
      const hint = containedMember(r.name);
      if (hint) return { ...r, memberId: hint.id, checked: false, sure: false, note: `Vorschlag: ${hint.name} steckt im Text` };
      note = note ? `${note} · kein Mitglied gefunden` : 'kein Mitglied gefunden';
    } else if (!m.exact && !note) note = `ähnlich (${Math.round(m.score * 100)} %)`;
    return { ...r, memberId: m ? m.member.id : '', checked: sure, sure, note };
  });

  const warnings = [...new Set(blocks.flatMap((b) => b.warnings))];
  const cut = blocks.reduce((s, b) => s + b.cut, 0);
  if (cut) warnings.push(`${cut} angeschnittene Zeile(n) am Bildrand übersprungen – sie stehen meist im nächsten Screenshot.`);
  $('warnBox').hidden = !warnings.length;
  $('warnBox').textContent = warnings.join(' · ');

  render(blocks.length);
  $('result').hidden = true;
}

function duplicates() {
  const seen = new Map();
  const dup = new Set();
  for (const r of rows) {
    if (!r.checked || !r.memberId) continue;
    if (seen.has(r.memberId)) dup.add(r.memberId); else seen.set(r.memberId, r);
  }
  return dup;
}

function render(imageCount) {
  const sorted = [...members].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
  const options = (sel) => ['<option value="">– nicht übernehmen –</option>',
    ...sorted.map((m) => `<option value="${esc(m.id)}"${m.id === sel ? ' selected' : ''}>${esc(m.name)}</option>`)].join('');

  const dup = duplicates();
  $('rowList').innerHTML = rows.map((r, i) => {
    const warn = !r.sure || dup.has(r.memberId);
    const note = dup.has(r.memberId) ? 'Mitglied doppelt zugeordnet' : r.note;
    return `<div class="tx-row${warn ? ' unsure' : ''}${r.checked ? '' : ' off'}" data-i="${i}">
      <input type="checkbox" class="tx-check" aria-label="übernehmen"${r.checked ? ' checked' : ''}>
      <div class="tx-read">${esc(r.name)}${r.tag ? ` <span class="muted">[${esc(r.tag)}]</span>` : ''}
        ${note ? `<small class="${warn ? '' : 'ok'}">${esc(note)}</small>` : ''}</div>
      <div class="tx-fields">
        <select class="tx-member" aria-label="Mitglied">${options(r.memberId)}</select>
        <input class="tx-points" inputmode="numeric" aria-label="Punkte" value="${esc(fmt(r.points))}">
      </div>
    </div>`;
  }).join('');

  for (const el of document.querySelectorAll('.tx-row')) {
    const r = rows[+el.dataset.i];
    el.querySelector('.tx-check').addEventListener('change', (e) => { r.checked = e.target.checked; render(imageCount); });
    el.querySelector('.tx-member').addEventListener('change', (e) => {
      r.memberId = e.target.value;
      r.checked = !!r.memberId && r.points !== null;
      r.note = r.memberId ? 'von Hand zugeordnet' : r.note;
      r.sure = !!r.memberId;
      render(imageCount);
    });
    el.querySelector('.tx-points').addEventListener('change', (e) => {
      const v = parseInt(String(e.target.value).replace(/[^0-9]/g, ''), 10);
      r.points = Number.isFinite(v) ? v : null;
      e.target.value = fmt(r.points);
      updateSummary(imageCount);
    });
  }

  $('otherBox').hidden = !others.length;
  $('otherSummary').textContent = `${others.length} Plätze anderer Allianzen (werden nicht übertragen)`;
  $('otherList').innerHTML = others.map((r) => `<div>${esc(r.name)} [${esc(r.tag)}] ${esc(fmt(r.points))}</div>`).join('');
  updateSummary(imageCount);
}

function selectedEntries() {
  const byMember = new Map();
  for (const r of rows) {
    if (!r.checked || !r.memberId || r.points === null) continue;
    const old = byMember.get(r.memberId);
    if (!old || r.points > old.points) byMember.set(r.memberId, r);
  }
  return [...byMember.values()];
}

function updateSummary(imageCount = 0) {
  const sel = selectedEntries();
  const unsure = rows.filter((r) => !r.sure).length;
  const chips = [
    imageCount ? `<span class="tx-chip">${imageCount} Bild(er)</span>` : '',
    `<span class="tx-chip">${rows.length} Plätze ${esc($('allianceSelect').value)}</span>`,
    `<span class="tx-chip ok">${sel.length} ausgewählt</span>`,
    unsure ? `<span class="tx-chip warn">${unsure} prüfen</span>` : '',
  ];
  $('summary').innerHTML = rows.length || imageCount ? chips.join('') : '<span class="muted">Keine Plätze im Text gefunden.</span>';
  $('btnSync').disabled = !sel.length;
  $('btnSync').textContent = `🚀 ${sel.length} übertragen`;
}

// ─── Uebertragen ──────────────────────────────────────────────────────────────────────────────
async function sync() {
  const alliance = $('allianceSelect').value;
  const type = $('typeSelect').value;
  const day = type === 'VS_DAY' ? $('daySelect').value : null;
  const byId = new Map(members.map((m) => [m.id, m]));
  const entries = selectedEntries().map((r) => ({
    name: byId.get(r.memberId)?.name || r.name,
    player_id: r.memberId,
    confidence: r.sure ? 1 : 0.8,
    vs: [{ type, day, points: r.points }],
  }));
  if (!entries.length) return;
  const btn = $('btnSync');
  btn.disabled = true;
  btn.textContent = '⏳ Überträgt…';
  const box = $('result');
  try {
    const resp = await fetch(`${apiUrl}/scans/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...LwhubAccess.authHeaders() },
      body: JSON.stringify({
        alliance,
        source: 'ios_shortcut',
        recorded_at: new Date().toISOString(),
        scan_id: scanId,
        entries,
        archive_player_ids: [],
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    const s = data.summary || {};
    const lines = [`✅ ${entries.length} Werte übertragen (${type === 'VS_DAY' ? `VS ${day}` : 'VS Woche'}), davon gespeichert: ${s.vs ?? 0}.`];
    if ((data.unmatched || []).length) lines.push(`Nicht zugeordnet: ${data.unmatched.map((u) => u.name || u).join(', ')}`);
    if ((data.conflicts || []).length) lines.push(`Konflikte: ${data.conflicts.map((c) => c.name || c.reason).join(', ')}`);
    lines.push('Häkchen für VS setzt der Hub selbst. Ein erneutes Übertragen derselben Liste ersetzt die Werte.');
    box.className = 'tx-result ok';
    box.innerHTML = lines.map(esc).join('<br>');
  } catch (err) {
    box.className = 'tx-result err';
    box.textContent = `Übertragen fehlgeschlagen: ${err.message}`;
  } finally {
    box.hidden = false;
    updateSummary();
  }
}

// ─── Start ────────────────────────────────────────────────────────────────────────────────────
// Text aus der Adresse (#text=…) uebernehmen und gleich aus der Adresse nehmen (Verlauf, Teilen)
function takeTextFromHash() {
  const m = location.hash.match(/^#text=(.*)$/s);
  if (!m) return false;
  let text = '';
  try { text = decodeURIComponent(m[1].replace(/\+/g, ' ')); } catch (_) { text = m[1]; }
  history.replaceState(null, '', location.pathname + location.search);
  $('textInput').value = text;
  return true;
}

async function loadAccessAndMembers() {
  const alliance = $('allianceSelect').value;
  const access = await LwhubAccess.check(apiUrl, alliance, 'Die Texterfassung');
  if (!access) return;
  try {
    members = await MatchingEngine.fetchLwHubMembers(apiUrl, alliance);
  } catch (err) {
    members = [];
    $('warnBox').hidden = false;
    $('warnBox').textContent = `Mitglieder konnten nicht geladen werden: ${err.message}`;
  }
  scanId = newScanId();
  if ($('textInput').value.trim()) evaluate();
}

$('btnEvaluate').addEventListener('click', () => { scanId = newScanId(); evaluate(); });
$('btnClear').addEventListener('click', () => { $('textInput').value = ''; rows = []; others = []; render(0); $('result').hidden = true; });
$('btnPaste').addEventListener('click', async () => {
  try {
    $('textInput').value = await navigator.clipboard.readText();
    scanId = newScanId();
    evaluate();
  } catch (err) {
    $('textInput').focus();
    $('warnBox').hidden = false;
    $('warnBox').textContent = 'Zwischenablage nicht lesbar – bitte ins Textfeld tippen und „Einfügen“ wählen.';
  }
});
$('typeSelect').addEventListener('change', () => { typeTouched = true; updateTypeUi(lastDetected); });
$('allianceSelect').addEventListener('change', loadAccessAndMembers);
$('accessGateRetry').addEventListener('click', loadAccessAndMembers);
$('btnSync').addEventListener('click', sync);
window.addEventListener('hashchange', () => { if (takeTextFromHash()) { scanId = newScanId(); evaluate(); } });

(async function init() {
  setupDays();
  updateTypeUi(null);
  const fromHash = takeTextFromHash();
  if (!fromHash) $('helpBox').open = !localStorage.getItem('lwhub_text_help_seen');
  try { localStorage.setItem('lwhub_text_help_seen', '1'); } catch (_) {}
  const found = await LwhubAccess.findApi();
  apiUrl = found.apiUrl;
  await LwhubAccess.fillOwnAlliances($('allianceSelect'), apiUrl, found.alliances, LwhubAccess.preferredAlliance());
  await loadAccessAndMembers();
  LwhubAccess.reportReady();
})();
