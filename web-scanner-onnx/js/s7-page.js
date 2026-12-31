// LWHub-Scanner – S7 Ist-Stand aus Screenshots oder einer Bildschirmaufnahme der Kriegszonen-Karte (s7.html).
// Texterkennung im Browser (ocr-client.js, Modus 'text'), Auswertung in js/s7-map.js. Gespeichert wird wie im
// LWHub-Editor (pages/s7-editor.js, „Ist-Stand“): POST /s7-actual {others} = Kacheln anderer Allianzen.
// Bilder und Video verlassen das Geraet nicht.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ocr = new BrowserOcr();
const COLOR_NAMES_KEY = 'lwhub.s7scan.colors'; // { '#rrggbb': 'Name' } vom Nutzer benannte Farben
const FIXED_OWNERS = ['ZpA', 'Wolf', 'Nxu1', 'Nxu2']; // wie S7_ACT_OWNERS in pages/s7-editor.js
const MAX_FRAMES = 200;

let apiUrl = null;
let ocrReady = null;
let frames = [];      // { label, status, lines, blob, result, error }
let merged = null;    // S7Map.merge(...)
let plan = null;      // Antwort von GET /s7-plan (actual, world)
let changes = [];     // Aenderungen gegen den gespeicherten Ist-Stand
let inflight = 0;
let busy = false; // eine Auswertung laeuft

// ── Hilfen ──
const tagKey = (t) => S7Map.tagKey(t);
const alliance = () => $('allianceSelect').value;
function readNames() {
  try { return JSON.parse(localStorage.getItem(COLOR_NAMES_KEY) || '{}') || {}; } catch (_) { return {}; }
}
function writeNames(names) {
  try { localStorage.setItem(COLOR_NAMES_KEY, JSON.stringify(names)); } catch (_) {}
}
function setBadge(text, kind = '') {
  const b = $('ocrStatusBadge');
  b.className = 'badge-stat' + (kind ? ' ' + kind : '');
  b.textContent = text;
}
function setProgress(done, total, text) {
  $('progress').hidden = false;
  $('progressBar').style.width = total ? Math.round((done / total) * 100) + '%' : '0%';
  $('progressText').textContent = text;
}
const shLevel = (c, r) => Math.min(c, r, 12 - c, 12 - r) + 1;
const tileName = (t, a, b) => (t === 's' ? `Stronghold L${shLevel(a, b)} (${a}|${b})` : `Stadt Lv.${S7Map.cityLevel(a, b)} (${a}|${b})`);

// Bekannte Namen: feste, gespeicherte und die des Ist-Stands. Kuerzel aus dem Scan werden auf diese Schreibweise gebracht.
function knownNames() {
  const a = plan?.actual;
  const names = [...FIXED_OWNERS, ...(a?.others || []).map((o) => o.by), ...(a?.linked || []), alliance()];
  const seen = new Set();
  return names.filter((n) => { const k = tagKey(n); if (!n || seen.has(k)) return false; seen.add(k); return true; });
}
function displayName(tag) {
  if (!tag) return '';
  return knownNames().find((n) => tagKey(n) === tagKey(tag)) || tag;
}
// Discord-ID wie im LWHub (pages/s7-editor.js schickt sie mit; zaehlt nur, solange der Server Tokens nicht erzwingt)
const discordId = () => String(LwhubAccess.readStorageJson('iny_auth_state_v1')?.discord_id || '');
const isOwn = (name) => tagKey(name) === tagKey(alliance());

// ── Texterkennung ──
// Grafikkarte oder CPU: dieselbe Einstellung wie im Hauptscanner (scanner-app.js), Vorgabe Grafikkarte, wenn der Browser sie kann
const OCR_BACKEND_KEY = 'lwhub.scanner.ocrBackend';
(() => {
  const sel = $('ocrBackendSelect');
  let stored = null;
  try { stored = localStorage.getItem(OCR_BACKEND_KEY); } catch (_) {}
  if (!navigator.gpu) sel.querySelector('[value="webgpu"]').disabled = true;
  // iPhone/iPad: WebGPU bleibt dort nach einigen Bildern haengen, also nur auf ausdrueckliche Wahl
  const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  sel.value = !navigator.gpu ? 'wasm' : ['webgpu', 'wasm'].includes(stored) ? stored : apple ? 'wasm' : 'webgpu';
  sel.addEventListener('change', () => {
    try { localStorage.setItem(OCR_BACKEND_KEY, sel.value); } catch (_) {}
    ocrReady = null; // naechster Scan startet mit der neuen Wahl
    if (!busy) setBadge('OCR startet mit dem nächsten Bild', '');
  });
})();

function startOcr() {
  if (ocrReady) return ocrReady;
  const backend = $('ocrBackendSelect').value;
  setBadge('OCR startet…', 'warning');
  const init = (b) => ocr.init(b, (text) => setBadge(text, 'warning'));
  ocrReady = init(backend)
    .catch((err) => { if (backend !== 'webgpu') throw err; $('ocrBackendSelect').value = 'wasm'; return init('wasm'); })
    .then((info) => {
      setBadge(`OCR bereit (${info.backend === 'webgpu' ? 'WebGPU' : 'CPU'}${info.workers > 1 ? ` × ${info.workers}` : ''})`, 'success');
      return info;
    })
    .catch((err) => { ocrReady = null; setBadge('OCR-Fehler', ''); throw err; });
  return ocrReady;
}

function canvasOf(source, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, w, h);
  return c;
}

async function imageDataOf(blob) {
  const bmp = await createImageBitmap(blob);
  const c = canvasOf(bmp, bmp.width, bmp.height);
  bmp.close?.();
  return c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
}

// Ein Bild: Texterkennung im Worker, dann Auswertung hier (die Farben brauchen die Pixel)
async function processCanvas(canvas, label) {
  const fr = { label, status: 'wait' };
  frames.push(fr);
  renderFrames();
  inflight++;
  try {
    const [res, blob] = await Promise.all([
      ocr.process(canvas, true, { mode: 'text' }),
      new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92)),
    ]);
    const img = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    fr.lines = res.lines || [];
    fr.blob = blob;
    // 1. Durchgang (ganzes Bild) nur fuer die Lage; Besitzer aus den Schildern der Kacheln (2. Durchgang)
    const first = S7Map.analyzeFrame(fr.lines, img, { tags: allTags() });
    if (first.ok) await readCityLabels(fr, first, canvas);
    fr.result = analyzeWithLabels(fr, img);
    fr.status = fr.result.ok ? 'ok' : 'bad';
  } catch (err) {
    fr.status = 'bad';
    fr.error = err.message;
  } finally {
    inflight--;
    renderFrames();
  }
}

const allTags = () => [...S7Map.DEFAULT_TAGS, ...knownNames()];

// Schilder der sichtbaren Staedte ausschneiden, vergroessern und lesen (nur dort, kein Text ausserhalb der Kacheln)
async function readCityLabels(fr, res, source) {
  const regions = S7Map.labelRegions(res);
  if (!regions.length) { fr.regions = []; fr.regionLines = []; return; }
  const out = await ocr.process(source, true, { mode: 'regions', regions });
  fr.regions = regions;
  fr.regionLines = out.regions || [];
}
function analyzeWithLabels(fr, img, extra = {}) {
  const tags = allTags();
  const cityLabels = fr.regions ? S7Map.cityLabels(fr.regions, fr.regionLines, tags) : new Map();
  return S7Map.analyzeFrame(fr.lines, img, { ...extra, tags, cityLabels });
}

// Nicht zu viele Bilder gleichzeitig im Speicher (je ~9 MB): warten, bis die Worker nachkommen
async function backpressure() {
  const limit = Math.max(2, ocr.size * 2);
  while (inflight >= limit) await new Promise((r) => setTimeout(r, 50));
}

// ── Video: Bilder dort nehmen, wo die Karte kurz stillsteht und sich seit dem letzten Bild genug bewegt hat ──
const MOTION_W = 96;
function grayOf(ctx, w, h) {
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
  return g;
}
function halve(g, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = 2 * y * w + 2 * x;
    out[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) / 4;
  }
  return out;
}
// Mittlerer Unterschied, wenn b um (dx, dy) gegen a verschoben ist (nur der ueberlappende Teil)
function diffAt(a, b, w, h, dx, dy) {
  let sum = 0, n = 0;
  const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy);
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { sum += Math.abs(a[(y + dy) * w + x + dx] - b[y * w + x]); n++; }
  return n > (w * h) / 3 ? sum / n : Infinity;
}
/** Verschiebung von a nach b in Pixeln der 96er-Vorschau: { x, y, ok } (grob halb so gross, dann fein). */
function shiftOf(a, b, w, h) {
  const a2 = halve(a, w, h), b2 = halve(b, w, h), w2 = w >> 1, h2 = h >> 1;
  let best = { d: Infinity, x: 0, y: 0 };
  for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
    const d = diffAt(a2, b2, w2, h2, dx, dy);
    if (d < best.d) best = { d, x: dx, y: dy };
  }
  let fine = { d: Infinity, x: 0, y: 0 };
  for (let dy = best.y * 2 - 2; dy <= best.y * 2 + 2; dy++) for (let dx = best.x * 2 - 2; dx <= best.x * 2 + 2; dx++) {
    const d = diffAt(a, b, w, h, dx, dy);
    if (d < fine.d) fine = { d, x: dx, y: dy };
  }
  return { x: fine.x, y: fine.y, ok: fine.d < 18 };
}

/**
 * Entscheidet je Vorschaubild, ob ein volles Bild genommen wird: wenn die Karte seit dem letzten Bild weit genug
 * gewandert ist und gerade stillsteht (oder schon sehr weit, oder die Spur verloren ging). Fuer Video und Live.
 */
function makeSampler(W, H) {
  const mh = Math.round((MOTION_W * H) / W);
  const small = document.createElement('canvas');
  small.width = MOTION_W; small.height = mh;
  const sctx = small.getContext('2d', { willReadFrequently: true });
  let prev = null, cum = { x: 0, y: 0 }, lost = true, taken = 0;
  return {
    get taken() { return taken; },
    /** true = jetzt ein volles Bild nehmen */
    feed(source) {
      sctx.drawImage(source, 0, 0, MOTION_W, mh);
      const gray = grayOf(sctx, MOTION_W, mh);
      let still = false;
      if (prev) {
        const m = shiftOf(prev, gray, MOTION_W, mh);
        if (!m.ok) lost = true;
        else { cum.x += m.x / MOTION_W; cum.y += m.y / mh; still = Math.hypot(m.x / MOTION_W, m.y / mh) < 0.012; }
      }
      prev = gray;
      const far = lost || Math.abs(cum.x) > 0.3 || Math.abs(cum.y) > 0.3;
      const tooFar = Math.abs(cum.x) > 0.6 || Math.abs(cum.y) > 0.6;
      if ((far && (still || taken === 0)) || tooFar) {
        taken++;
        cum = { x: 0, y: 0 }; lost = false;
        return true;
      }
      return false;
    },
  };
}

async function sampleVideo(file, jobs) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await new Promise((resolve, reject) => {
      v.onloadeddata = resolve;
      v.onerror = () => reject(new Error(`${file.name}: Video kann nicht gelesen werden (Format?)`));
    });
    // Aufnahmen aus dem Browser (MediaRecorder, auch unsere eigene) haben keine Laenge im Kopf: ans Ende springen,
    // dann kennt der Browser sie
    if (!Number.isFinite(v.duration)) {
      await new Promise((r) => { v.ondurationchange = () => { if (Number.isFinite(v.duration)) r(); }; v.currentTime = 1e9; setTimeout(r, 10000); });
      v.ondurationchange = null;
    }
    const W = v.videoWidth, H = v.videoHeight, dur = v.duration;
    if (!W || !H || !Number.isFinite(dur)) throw new Error(`${file.name}: Video ohne Länge oder Bild`);
    if (Math.max(W, H) < 1500) frames.push({ label: `${file.name}: nur ${W}×${H} – Schrift evtl. zu klein, besser in voller Auflösung aufnehmen`, status: 'bad' });
    const sampler = makeSampler(W, H);
    const seek = (t) => new Promise((r) => { v.onseeked = () => r(); v.currentTime = t; });
    const STEP = 0.2;
    for (let t = 0; t < dur; t += STEP) {
      await seek(Math.min(t, dur - 0.05));
      if (sampler.feed(v)) {
        if (frames.length >= MAX_FRAMES) break;
        jobs.push(processCanvas(canvasOf(v, W, H), `${file.name} ${t.toFixed(1)} s`));
        await backpressure();
      }
      setProgress(t, dur, `${file.name}: ${t.toFixed(0)} / ${dur.toFixed(0)} s · ${sampler.taken} Bilder genommen`);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ── Live: Fenster teilen (getDisplayMedia), die Seite nimmt die Bilder selbst ──
// Geht nur am PC (Chrome/Edge/Firefox); Safari auf iPhone/iPad kann keinen Bildschirm an Webseiten geben.
const canShareScreen = !!navigator.mediaDevices?.getDisplayMedia;
let live = null; // { stream, timer, sampler, jobs, pending, taken, stopped, startedAt, recorder }

function setLiveStatus(text) { $('liveStatus').textContent = text; }
function updateLiveButtons() {
  $('btnLiveStart').hidden = !!live;
  $('btnLiveStop').hidden = !live;
  $('btnLiveStart').disabled = busy && !live;
}

// ── Speichern: Aufnahme als Video und genommene Bilder als ZIP (zum Nachstellen von Fehlern) ──
let recording = null; // { blob, ext, at } der letzten Freigabe

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Schneidet die Freigabe mit (hohe Bitrate, damit die Schrift lesbar bleibt). null, wenn der Browser es nicht kann. */
function startRecorder(stream) {
  if (typeof MediaRecorder === 'undefined') return null;
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
  const mimeType = types.find((t) => MediaRecorder.isTypeSupported?.(t));
  let rec;
  try { rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 8000000 }); } catch (_) { return null; }
  const chunks = [];
  const at = new Date();
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  rec.onstop = () => {
    if (!chunks.length) return;
    const type = rec.mimeType || mimeType || 'video/webm';
    recording = { blob: new Blob(chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm', at };
    $('btnSaveVideo').hidden = false;
    $('btnSaveVideo').textContent = `💾 Aufnahme als Video speichern (${(recording.blob.size / 1048576).toFixed(0)} MB)`;
  };
  rec.start(1000);
  return rec;
}

function saveVideo() {
  if (recording) download(recording.blob, `s7-aufnahme-${stamp(recording.at)}.${recording.ext}`);
}

// ZIP ohne Kompression (JPEGs lassen sich ohnehin kaum packen)
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function makeZip(files) { // [{ name, data: Blob|string }]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : new Uint8Array(await f.data.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);
    head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    parts.push(head, name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(cd, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

/** Alle genommenen Bilder plus das, was die Texterkennung darin gelesen hat (frames.json). */
async function saveFrames() {
  const withImg = frames.filter((f) => f.blob);
  if (!withImg.length) return;
  const btn = $('btnSaveFrames');
  btn.disabled = true;
  try {
    const files = withImg.map((f, k) => ({ name: `bild-${String(k + 1).padStart(3, '0')}.jpg`, data: f.blob }));
    const info = withImg.map((f, k) => ({
      file: files[k].name, label: f.label, status: f.status, error: f.error || null,
      reason: f.result?.reason || null, origin: f.result?.origin || null, lines: f.lines || [],
      regions: f.regions || [], regionLines: f.regionLines || [],
    }));
    files.push({ name: 'frames.json', data: JSON.stringify({ alliance: alliance(), at: new Date().toISOString(), frames: info }, null, 1) });
    download(await makeZip(files), `s7-bilder-${stamp()}.zip`);
  } finally {
    btn.disabled = false;
  }
}

async function startLive() {
  if (live || busy) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 10, displaySurface: 'window' }, audio: false });
  } catch (err) {
    setLiveStatus(err.name === 'NotAllowedError' ? 'Freigabe abgebrochen.' : `Teilen geht nicht: ${err.message}`);
    return;
  }
  const v = $('liveVideo');
  v.srcObject = stream;
  v.hidden = false;
  try { await v.play(); } catch (_) {}
  live = { stream, timer: null, sampler: null, jobs: [], pending: [], taken: 0, stopped: false, startedAt: Date.now(), ticking: false };
  live.recorder = startRecorder(stream);
  stream.getVideoTracks()[0].addEventListener('ended', stopLive);
  const l = live;
  // Bilder gleich nehmen, auch waehrend die Texterkennung noch laedt (beim ersten Mal die Modelle)
  l.timer = setInterval(() => liveTick(l), 200);
  updateLiveButtons();
  setLiveStatus('Aufnahme läuft – jetzt langsam über die Karte wischen und zwischendurch kurz anhalten.');
  // Als ein Durchgang in die Warteschlange, damit nichts mit hineingezogenen Dateien durcheinanderkommt
  queue = queue.then(() => runLive(l));
}

async function runLive(l) {
  busy = true;
  $('dropZone').classList.add('busy');
  try {
    await startOcr();
    // Genommene Bilder nacheinander erkennen; die Aufnahme laeuft dabei weiter und verliert nichts
    const limit = Math.max(2, ocr.size * 2);
    while (!(l.stopped && !l.pending.length)) {
      if (!l.pending.length || inflight >= limit) { await new Promise((r) => setTimeout(r, 100)); continue; }
      const p = l.pending.shift();
      const blob = await p.blob;
      if (!blob) continue;
      const bmp = await createImageBitmap(blob);
      l.jobs.push(processCanvas(canvasOf(bmp, bmp.width, bmp.height), p.label));
      bmp.close?.();
      if (!live) setLiveStatus(`Aufnahme beendet · ${l.pending.length} Bilder warten noch auf die Texterkennung…`);
    }
    setProgress(0, 1, 'Texterkennung läuft…');
    let done = 0;
    await Promise.all(l.jobs.map((j) => j.then(() => { done++; setProgress(done, l.jobs.length, `Texterkennung: ${done} von ${l.jobs.length} Bildern`); })));
    if (l.jobs.length) {
      await finishAnalysis();
      setLiveStatus(`Aufnahme ausgewertet · ${l.jobs.length} Bilder. Fehlt etwas, einfach noch einmal teilen: die neuen Bilder kommen dazu.`);
    }
    else setProgress(0, 1, 'Keine Bilder genommen – die Karte muss sich bewegen und zwischendurch stillstehen.');
  } catch (err) {
    setProgress(0, 1, `Fehler: ${err.message}`);
    stopLive();
  } finally {
    busy = false;
    $('dropZone').classList.remove('busy');
    updateLiveButtons();
  }
}

// Jede Stelle, an der die Karte nach einer Bewegung stillsteht, gleich als JPEG festhalten (auch wenn die
// Texterkennung hinterherhinkt): frueher wurde in der Zeit nicht hingeschaut, und ganze Bereiche fehlten.
function liveTick(l) {
  const v = $('liveVideo');
  const W = v.videoWidth, H = v.videoHeight;
  if (live !== l || !W || !H || l.ticking) return;
  if (!l.sampler || l.sampler.W !== W || l.sampler.H !== H) { l.sampler = makeSampler(W, H); l.sampler.W = W; l.sampler.H = H; }
  l.ticking = true;
  try {
    if (l.sampler.feed(v)) {
      if (frames.length + l.pending.length >= MAX_FRAMES) { stopLive(); return; }
      const sec = ((Date.now() - l.startedAt) / 1000).toFixed(0);
      const c = canvasOf(v, W, H);
      l.pending.push({ blob: new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92)), label: `Live ${sec} s` });
      l.taken++;
    }
    const small = Math.max(W, H) < 1500 ? ` · Fenster nur ${W}×${H}, größer ziehen liest sich besser` : '';
    const wait = l.pending.length ? `, ${l.pending.length} warten` : '';
    setLiveStatus(`Aufnahme läuft · ${l.taken} Bilder genommen (${inflight} in Arbeit${wait})${small}`);
  } finally {
    l.ticking = false;
  }
}

function stopLive() {
  const l = live;
  if (!l) return;
  live = null;
  if (l.timer) clearInterval(l.timer);
  if (l.recorder && l.recorder.state !== 'inactive') l.recorder.stop();
  l.stream.getTracks().forEach((t) => t.stop());
  const v = $('liveVideo');
  v.srcObject = null;
  v.hidden = true;
  setLiveStatus(l.taken ? `Aufnahme beendet · ${l.taken} Bilder, werden ausgewertet…` : 'Aufnahme beendet.');
  updateLiveButtons();
  l.stopped = true;
}

const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name);
const isImage = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(f.name);

// Neue Dateien waehrend einer laufenden Auswertung: hinten anstellen
let queue = Promise.resolve();
function handleFiles(list) {
  const files = [...list].filter((f) => isVideo(f) || isImage(f));
  if (!files.length) return queue;
  queue = queue.then(() => runFiles(files));
  return queue;
}

async function runFiles(files) {
  busy = true;
  $('dropZone').classList.add('busy');
  try {
    setProgress(0, 1, 'OCR wird gestartet (beim ersten Mal werden die Modelle geladen)…');
    await startOcr();
    const jobs = [];
    let k = 0;
    for (const f of files) {
      k++;
      if (isVideo(f)) await sampleVideo(f, jobs);
      else {
        try {
          const bmp = await createImageBitmap(f);
          jobs.push(processCanvas(canvasOf(bmp, bmp.width, bmp.height), f.name));
          bmp.close?.();
        } catch (_) {
          frames.push({ label: `${f.name}: Bild kann nicht gelesen werden`, status: 'bad' });
        }
        await backpressure();
        setProgress(k, files.length, `Bild ${k} von ${files.length}`);
      }
    }
    setProgress(0, 1, 'Texterkennung läuft…');
    let done = 0;
    await Promise.all(jobs.map((j) => j.then(() => { done++; setProgress(done, jobs.length, `Texterkennung: ${done} von ${jobs.length} Bildern`); })));
    await finishAnalysis();
  } catch (err) {
    setProgress(0, 1, `Fehler: ${err.message}`);
  } finally {
    busy = false;
    $('dropZone').classList.remove('busy');
  }
}

// Zweiter Durchgang mit der Kamera aller Bilder (sicherer bei Bildern mit wenig Schildern), dann zusammenfuehren
async function finishAnalysis() {
  const cam = S7Map.sessionCamera(frames.map((f) => f.result));
  if (cam) {
    let k = 0;
    const withLines = frames.filter((f) => f.lines && f.blob);
    for (const fr of withLines) {
      k++;
      setProgress(k, withLines.length, `Auswertung: ${k} von ${withLines.length}`);
      const img = await imageDataOf(fr.blob);
      let r = analyzeWithLabels(fr, img, { camera: cam });
      // erst mit der Kamera der Sitzung gefunden: Schilder jetzt lesen
      if (r.ok && !fr.regions) {
        try {
          const bmp = await createImageBitmap(fr.blob);
          await readCityLabels(fr, r, bmp);
          bmp.close?.();
          r = analyzeWithLabels(fr, img, { camera: cam });
        } catch (_) {}
      }
      if (r.ok || !fr.result?.ok) fr.result = r;
      fr.status = fr.result.ok ? 'ok' : 'bad';
    }
  }
  const ok = frames.filter((f) => f.status === 'ok').length;
  setProgress(1, 1, `${ok} von ${frames.length} Bildern auf der Karte gefunden.`);
  renderFrames();
  remerge();
}

function remerge() {
  const results = frames.map((f) => f.result).filter(Boolean);
  if (!results.some((r) => r.ok)) {
    $('resultPanel').hidden = true;
    $('changesPanel').hidden = true;
    return;
  }
  const names = readNames();
  merged = S7Map.merge(results, names);
  // Farben ohne lesbares Kuerzel: Name aus dem gespeicherten Ist-Stand, wenn er dort schon steht
  const auto = namesFromActual(merged);
  if (Object.keys(auto).length) merged = S7Map.merge(results, { ...auto, ...names });
  autoNamed = new Set(Object.values(auto).map(tagKey));
  nameAreas();
  computeChanges();
  renderAll();
}

// ── Gleiche Farbe fuer zwei Allianzen ──
// S7Map.splitAreas findet Gebiete, die nicht zu ihrem Kuerzel gehoeren koennen (z. B. xq2 oben links und unten links).
// Name: hier gewaehlt, sonst der gespeicherte Ist-Stand, wenn dort ein anderer Name steht; sonst wird gefragt.
const areaNames = new Map(); // Gebiet (key) → Name, gilt fuer diese Sitzung
const areaColors = new Map(); // Name → Farbe, nur fuer die Anzeige
function nameAreas() {
  const stored = new Map((plan?.actual?.others || []).filter((o) => !o.claim).map((o) => [o.t + o.a + ',' + o.b, o.by]));
  areaColors.clear();
  S7Map.splitAreas(merged.tiles).forEach((area, n) => {
    const count = new Map();
    for (const t of area.tiles) {
      const by = stored.get(t.t + t.a + ',' + t.b);
      if (by && tagKey(by) !== tagKey(area.tag)) count.set(by, (count.get(by) || 0) + 1);
    }
    const best = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
    const name = areaNames.get(area.key) || (best && best[1] >= area.tiles.length / 2 ? best[0] : '');
    const color = area.tiles[0].color;
    const id = '?g' + (n + 1);
    for (const t of area.tiles) t.owner = name || id;
    if (name) areaColors.set(name, color);
    else merged.unknown.push({ id, color, n: area.tiles.length, area: area.key, like: area.tag, tiles: area.tiles.map((t) => `(${t.a}|${t.b})`) });
  });
}

let autoNamed = new Set(); // Kuerzel, deren Farbe aus dem Ist-Stand benannt wurde

/**
 * Name je unbekannter Farbe aus dem gespeicherten Ist-Stand (alle fremden Allianzen, auch die verbundenen):
 * Steht die Mehrheit ihrer Kacheln dort unter einem Namen, der noch keine Farbe hat, gilt dieser. Beanspruchen zwei
 * Farben denselben Namen, bekommt ihn die mit mehr Kacheln; die andere muss benannt werden.
 */
function namesFromActual(m) {
  const stored = new Map((plan?.actual?.others || []).filter((o) => !o.claim).map((o) => [o.t + o.a + ',' + o.b, o.by]));
  const taken = new Set(m.palette.map((p) => tagKey(p.tag)));
  const out = {};
  const found = [];
  for (const u of m.unknown) {
    const count = new Map();
    let total = 0;
    for (const t of m.tiles) {
      if (t.owner !== u.id) continue;
      total++;
      const by = stored.get(t.t + t.a + ',' + t.b);
      if (by) count.set(by, (count.get(by) || 0) + 1);
    }
    const best = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
    if (best && best[1] >= Math.max(1, total / 2)) found.push({ color: u.color, name: best[0], n: best[1] });
  }
  found.sort((x, y) => y.n - x.n);
  for (const f of found) {
    if (taken.has(tagKey(f.name))) continue;
    out[f.color] = f.name;
    taken.add(tagKey(f.name));
  }
  return out;
}

// ── Vergleich mit dem gespeicherten Ist-Stand ──
// Eingetragene Kacheln (auch verbundene Allianzen ausserhalb ihrer Haken), ohne die aus den Haken (plan) und die eigenen
function currentOthers() {
  return (plan?.actual?.others || []).filter((o) => !o.plan && !isOwn(o.by));
}
// Kacheln aus den Haken der verbundenen Allianzen: Schluessel → Name
function plannedLinked() {
  return new Map((plan?.actual?.others || []).filter((o) => o.plan).map((o) => [o.t + o.a + ',' + o.b, o.by]));
}

function computeChanges() {
  const prevChecked = new Map(changes.map((c) => [c.key, c.checked]));
  const cur = new Map(currentOthers().map((o) => [o.t + o.a + ',' + o.b, o]));
  const haken = plannedLinked();
  const own = tickedOwners();
  const handovers = new Map((plan?.handovers || []).map((h) => [h.t + h.a + ',' + h.b, h.by]));
  // Allianzen, deren Kacheln der Scan setzt (1DVA): Haken im Plan gelten dort nicht gegen den Scan
  const scanOwned = new Set((plan?.scan_owners || []).map(tagKey));
  // Eigene geplante Einnahmen ohne Haken: zeigt der Scan uns dort, hakt der Server sie im Plan ab
  const openTakes = new Map((plan?.open_takes || []).map((o) => [o.t + o.a + ',' + o.b, o.date]));
  changes = [];
  for (const tile of merged.tiles) {
    if (tile.owner.startsWith('?')) continue; // unbekannte Farbe: erst benennen
    const key = tile.t + tile.a + ',' + tile.b;
    const name = displayName(tile.owner);
    const old = cur.get(key);
    // Abgehakt im Plan, laut Scan aber nicht mehr dort: geplante Abgabe anbieten (der Server hakt sie ab), sonst nur Hinweis
    const holder = own.get(key) || handovers.get(key) || '';
    const planned = handovers.has(key);
    const gone = holder && tagKey(holder) !== tagKey(name) && (planned || scanOwned.has(tagKey(holder))) ? holder : '';
    if (!gone && own.has(key) && tagKey(own.get(key)) !== tagKey(name)) continue;
    // eigene kommen aus den Haken; eine verbundene Allianz nur, wenn sie die Kachel dort schon abgehakt hat. Sonst
    // eintragen: der Server hakt sie in deren Plan ab, wenn sie bis heute geplant ist, sonst bleibt sie mit Namen stehen
    const ours = name && ((isOwn(name) && (!scanOwned.has(tagKey(name)) || tagKey(own.get(key) || '') === tagKey(name))) || tagKey(haken.get(key) || '') === tagKey(name));
    let kind = null;
    if (name && !ours) {
      if (!old) kind = 'add';
      else if (tagKey(old.by) !== tagKey(name) || old.claim) kind = 'change';
    } else if (old && (!old.claim || ours)) {
      kind = 'remove'; // frei oder unsere: fremder Eintrag ist veraltet (beantragt bleibt, das sieht man auf der Karte nicht)
    }
    if (!kind && gone) kind = 'remove';
    const tick = ours && isOwn(name) && (!own.has(key) || gone) ? openTakes.get(key) || '' : '';
    if (!kind && tick) kind = 'tick';
    if (!kind) continue;
    const c = { key, t: tile.t, a: tile.a, b: tile.b, kind, from: old ? old.by + (old.claim ? ' (beantragt)' : '') : '', to: name, toBy: ours ? '' : name, sure: tile.sure, gone, planned, tick };
    if (gone) c.from = planned ? `${gone} (Abgabe geplant)` : gone;
    c.checked = prevChecked.has(key) ? prevChecked.get(key) : tile.sure;
    changes.push(c);
  }
  // Scan-Allianz (1DVA) ueber dem Limit: Kacheln, die der Scan nicht bestaetigt hat, sind vermutlich veraltet. Zum
  // Entfernen anbieten, aber nicht vorauswaehlen: Der Scan hat sie nicht frei gesehen.
  for (const o of overLimit()) {
    if (!scanOwned.has(tagKey(o.name))) continue;
    for (const key of o.unseen) {
      if (changes.some((c) => c.key === key)) continue;
      const [a, b] = key.slice(1).split(',').map(Number);
      changes.push({ key, t: key[0], a, b, kind: 'remove', from: o.name, to: '', toBy: '', sure: false, gone: o.name, planned: false, tick: '', limit: true,
        checked: prevChecked.get(key) || false });
    }
  }
}

/** Wer nach dem Uebernehmen mehr als erlaubt haelt: [{ name, t, n, unseen }], unseen = Kacheln, die der Scan dort nicht bestaetigt hat. */
function overLimit() {
  const held = new Map([...currentOthers().filter((o) => !o.claim).map((o) => [o.t + o.a + ',' + o.b, o.by]), ...tickedOwners()]);
  for (const c of changes) {
    if (!c.checked) continue;
    if (c.to) held.set(c.key, c.to); else held.delete(c.key);
  }
  const scanned = new Map(merged.tiles.map((t) => [t.t + t.a + ',' + t.b, displayName(t.owner)]));
  const groups = new Map();
  for (const [key, name] of held) {
    const g = tagKey(name) + key[0];
    if (!groups.has(g)) groups.set(g, { name, t: key[0], n: 0, unseen: [] });
    const o = groups.get(g);
    o.n++;
    if (tagKey(scanned.get(key) || '') !== tagKey(name)) o.unseen.push(key);
  }
  return [...groups.values()].filter((o) => o.n > S7Map.MAX_HOLD);
}

function newOthers() {
  const out = new Map(currentOthers().map((o) => [o.t + o.a + ',' + o.b, { t: o.t, a: o.a, b: o.b, by: o.by, ...(o.claim ? { claim: true } : {}) }]));
  for (const c of changes) {
    if (!c.checked || c.kind === 'tick') continue; // Haken im eigenen Plan: kein fremder Eintrag
    if (c.kind === 'remove') out.delete(c.key);
    else out.set(c.key, { t: c.t, a: c.a, b: c.b, by: c.toBy });
  }
  return [...out.values()];
}

// ── Anzeige ──
function renderFrames() {
  $('frameList').innerHTML = frames.map((f) => {
    const r = f.result;
    const txt = f.status === 'wait' ? '⏳' : r?.ok
      ? `✓ Mitte bei Spalte ${r.origin.X.toFixed(1)}, Reihe ${r.origin.Y.toFixed(1)}`
      : `⚠ ${f.error || r?.reason || ''}`;
    return `<span class="s7s-frame ${f.status}" title="${esc(f.label)}">${esc(f.label.length > 28 ? '…' + f.label.slice(-27) : f.label)} · ${esc(txt)}</span>`;
  }).join('');
}

function ownerColor(owner) {
  if (!owner) return '#cdbb96';
  const p = merged.palette.find((q) => q.tag === owner);
  if (p) return p.color;
  if (areaColors.has(owner)) return areaColors.get(owner);
  const u = merged.unknown.find((q) => q.id === owner);
  return u ? u.color : '#777777';
}

function drawMap() {
  const canvas = $('mapCanvas');
  const css = Math.min(760, canvas.parentElement.clientWidth || 760);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(css * dpr); canvas.height = Math.round(css * dpr);
  canvas.style.height = css + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  const E = S7Map.CENTER_EXTRA;
  const Wc = (i) => i + (i >= 7 ? E : 0);
  const Ws = (c) => (c === 0 ? Wc(1) - 0.45 : c === 12 ? Wc(12) + 0.45 : (Wc(c) + Wc(c + 1)) / 2);
  const x0 = 0.2, span = Wc(12) + 0.8 - x0;
  const k = css / span;
  const P = (v) => (v - x0) * k;
  const at = new Map(merged.tiles.map((t) => [t.t + t.a + ',' + t.b, t]));
  const marked = new Set(changes.filter((c) => c.checked).map((c) => c.key));
  const box = (cx, cy, w, h, fill, label, mark) => {
    ctx.fillStyle = fill;
    ctx.beginPath(); ctx.roundRect(P(cx) - (w * k) / 2, P(cy) - (h * k) / 2, w * k, h * k, 3); ctx.fill();
    if (mark) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke(); }
    if (label) {
      ctx.fillStyle = '#111'; ctx.font = `600 ${Math.max(7, Math.round(k * Math.min(0.2, w * 0.36)))}px system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label.slice(0, 4), P(cx), P(cy));
    }
  };
  ctx.fillStyle = '#1b1f24'; ctx.fillRect(0, 0, css, css);
  for (let c = 0; c <= 12; c++) {
    for (let r = 0; r <= 12; r++) {
      if (c === 6 && r === 6) continue;
      const t = at.get('s' + c + ',' + r);
      const w = c === 0 || c === 12 ? 0.36 : 0.56, h = r === 0 || r === 12 ? 0.36 : 0.56;
      box(Ws(c), Ws(r), w, h, t ? ownerColor(t.owner) : '#2b3038', t?.owner ? displayName(t.owner) : '', marked.has('s' + c + ',' + r));
    }
  }
  for (let i = 1; i <= 12; i++) {
    for (let j = 1; j <= 12; j++) {
      if (S7Map.isSpecial(i, j)) { box(Wc(i), Wc(j), 0.3, 0.3, '#4a5059', '', false); continue; }
      const t = at.get('c' + i + ',' + j);
      box(Wc(i), Wc(j), 0.4, 0.4, t ? ownerColor(t.owner) : '#2b3038', t?.owner ? displayName(t.owner) : '', marked.has('c' + i + ',' + j));
    }
  }
  box(Ws(6), Ws(6), 0.9, 0.9, '#c9a227', '', false);
}

function renderColors() {
  const legend = merged.palette.map((p) => `<span><i class="s7s-sw" data-color="${esc(p.color)}"></i>${esc(displayName(p.tag))}${p.named && autoNamed.has(tagKey(p.tag)) ? ' <small class="s7s-muted">(Farbe aus dem Ist-Stand)</small>' : ''}</span>`);
  legend.push('<span><i class="s7s-sw" data-color="#cdbb96"></i>frei</span>', '<span><i class="s7s-sw" data-color="#2b3038"></i>nicht gesehen</span>', '<span><i class="s7s-sw" data-color="#4a5059"></i>Tempel u. ä.</span>');
  $('legend').innerHTML = legend.join('');
  // Auswahl: bekannte Namen und die Kuerzel der Karte, die noch keine Farbe haben (eine Allianz = eine Farbe)
  const taken = new Set(merged.palette.map((p) => tagKey(p.tag)));
  const seen = new Set();
  const uniq = [...knownNames(), ...S7Map.DEFAULT_TAGS.map(displayName)].filter((n) => {
    const k = tagKey(n);
    if (seen.has(k) || taken.has(k)) return false;
    seen.add(k);
    return true;
  });
  const areaNamesFor = (like) => [...new Map([...knownNames(), ...S7Map.DEFAULT_TAGS.map(displayName)].map((n) => [tagKey(n), n])).values()].filter((n) => tagKey(n) !== tagKey(like));
  $('colorsBox').innerHTML = merged.unknown.map((u) => u.area ? `
    <div class="s7s-unknown">
      <i class="s7s-sw" data-color="${esc(u.color)}"></i>
      <span>Gleiche Farbe wie ${esc(displayName(u.like))}, aber ein eigenes Gebiet: ${esc(u.tiles.join(', '))}. ${esc(displayName(u.like))} hätte damit mehr als ${S7Map.MAX_HOLD} – welche Allianz ist das?</span>
      <select data-area="${esc(u.area)}">
        <option value="">– wählen –</option>
        ${areaNamesFor(u.like).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}
        <option value="*other">Andere…</option>
      </select>
    </div>` : `
    <div class="s7s-unknown">
      <i class="s7s-sw" data-color="${esc(u.color)}"></i>
      <span>Farbe ohne lesbares Kürzel (${u.n} Kachel${u.n === 1 ? '' : 'n'}) – welche Allianz ist das?</span>
      <select data-unknown="${esc(u.color)}">
        <option value="">– wählen –</option>
        ${uniq.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}
        <option value="*other">Andere…</option>
      </select>
    </div>`).join('');
  for (const el of document.querySelectorAll('[data-color]')) el.style.background = el.dataset.color;
}

function renderChanges() {
  $('changesPanel').hidden = false;
  const unknownTiles = merged.tiles.filter((t) => t.owner.startsWith('?')).length;
  const rows = changes.map((c, idx) => {
    const cls = c.kind === 'add' ? 's7s-add' : c.kind === 'remove' ? 's7s-del' : 's7s-chg';
    const after = c.kind === 'remove' && !c.tick ? (c.to ? `${c.to} (aus den Haken)` : 'frei') : c.to;
    const tick = c.gone && c.planned ? ` <span class="s7s-muted">Abgabe wird im Plan von ${esc(c.gone)} abgehakt</span>`
      : c.tick ? ` <span class="s7s-muted">Einnahme vom ${esc(c.tick.slice(8, 10))}.${esc(c.tick.slice(5, 7))}. wird in eurem Plan abgehakt</span>`
      : c.limit ? ` <span class="s7s-muted">${esc(c.gone)} hätte sonst mehr als ${S7Map.MAX_HOLD}, vermutlich veraltet</span>` : '';
    return `<tr>
      <td class="s7s-check"><input type="checkbox" data-change="${idx}"${c.checked ? ' checked' : ''} aria-label="übernehmen"></td>
      <td>${esc(tileName(c.t, c.a, c.b))}</td>
      <td>${esc(c.from || '—')}</td>
      <td class="${cls}">${esc(after)}${c.sure ? '' : ' <span class="s7s-unsure">unsicher, bitte prüfen</span>'}${tick}</td>
    </tr>`;
  }).join('');
  const checked = changes.filter((c) => c.checked).length;
  $('changes').innerHTML = (unknownTiles ? `<p class="s7s-unsure">${unknownTiles} Kacheln haben eine Farbe ohne Namen und fehlen unten. Oben die Farbe benennen.</p>` : '') +
    (changes.length
      ? `<table class="s7s-table"><thead><tr><th></th><th>Kachel</th><th>bisher</th><th>laut Scan</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="s7s-muted">Keine Änderungen: der gespeicherte Ist-Stand passt zu allem, was der Scan gesehen hat.</p>');
  // Ohne Aenderung hier kann der Scan trotzdem fuer 1DVA neu sein
  $('btnSave').disabled = !checked && !(plan?.scan_sync && plan?.scan_owners?.length);
  $('btnSave').textContent = checked ? `✓ ${checked} Änderung${checked === 1 ? '' : 'en'} übernehmen` : '✓ Ist-Stand übernehmen';
  renderOwnHints();
}

// Was wir bzw. die verbundenen Allianzen laut Haken halten: Schluessel → Name
function tickedOwners() {
  const a = plan?.actual;
  const own = new Map();
  for (const t of a?.sh || []) own.set('s' + t[0] + ',' + t[1], displayName(alliance()));
  for (const t of a?.cities || []) own.set('c' + t[0] + ',' + t[1], displayName(alliance()));
  for (const o of a?.others || []) if (o.plan) own.set(o.t + o.a + ',' + o.b, o.by);
  return own;
}

// Haken gegen den Scan (nur Hinweis, aendern im Plan)
function renderOwnHints() {
  const own = tickedOwners();
  const offered = new Set(changes.filter((c) => c.gone || c.tick || isOwn(c.toBy)).map((c) => c.key)); // stehen oben als Aenderung
  const hints = [];
  for (const tile of merged.tiles) {
    if (tile.owner.startsWith('?')) continue;
    const key = tile.t + tile.a + ',' + tile.b;
    const name = displayName(tile.owner);
    const ours = name && isOwn(name); // verbundene Allianzen ohne Haken stehen oben als Aenderung
    const haken = own.get(key);
    if (offered.has(key)) continue;
    if (haken && tagKey(haken) !== tagKey(name)) hints.push(`${tileName(tile.t, tile.a, tile.b)}: im Plan abgehakt für ${haken}, laut Scan ${name || 'frei'}`);
    else if (!haken && ours) hints.push(`${tileName(tile.t, tile.a, tile.b)}: laut Scan ${name}, im Plan nicht abgehakt`);
  }
  for (const o of overLimit()) {
    hints.push(`${o.name} hätte ${o.n} ${o.t === 's' ? 'Strongholds' : 'Städte'}, erlaubt sind ${S7Map.MAX_HOLD}.`
      + (o.unseen.length ? ` Vom Scan nicht bestätigt: ${o.unseen.map((k) => '(' + k.slice(1).replace(',', '|') + ')').join(', ')}` : ''));
  }
  $('ownHints').innerHTML = hints.length
    ? `<div class="s7s-hints"><h3>Abweichungen zu den Haken im Plan (im LWHub unter S7 Plan ändern)</h3><ul>${hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>`
    : '';
}

function renderAll() {
  $('resultPanel').hidden = false;
  renderColors();
  drawMap();
  renderChanges();
}

// ── Server ──
async function loadPlan() {
  const q = new URLSearchParams({ alliance: alliance(), ...(discordId() ? { discord_id: discordId() } : {}) });
  const resp = await fetch(`${apiUrl}/s7-plan?${q}`, { headers: LwhubAccess.authHeaders() });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  if (!data.full) throw new Error('Den Ist-Stand dürfen nur R4 und R5 ändern.');
  if (!data.world && !(data.plans || []).length) throw new Error(`Für ${alliance()} gibt es keinen S7-Plan.`);
  plan = data;
}

async function save() {
  const others = newOthers();
  const gone = changes.filter((c) => c.checked && c.gone).map((c) => ({ t: c.t, a: c.a, b: c.b, by: c.gone }));
  const taken = changes.filter((c) => c.checked && c.tick).map((c) => ({ t: c.t, a: c.a, b: c.b }));
  // Gesehene Kacheln ohne abgewaehlte und unsichere: nur die traegt der Server auch bei 1DVA ein
  const off = new Set(changes.filter((c) => !c.checked).map((c) => c.key));
  const seen = merged.tiles.filter((t) => t.sure && !t.owner.startsWith('?')).map((t) => t.t + t.a + ',' + t.b).filter((k) => !off.has(k));
  const btn = $('btnSave');
  btn.disabled = true;
  const box = $('saveResult');
  try {
    const resp = await fetch(`${apiUrl}/s7-actual?alliance=${encodeURIComponent(alliance())}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...LwhubAccess.authHeaders() },
      // free (fuer uns freigegeben) unveraendert mitschicken, sonst ginge es beim Speichern verloren
      body: JSON.stringify({ others, gone, taken, scan: true, seen, free: plan?.actual?.free || [], discord_id: discordId() }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    // Karten und Plaene im LWHub neu laden (pages/s7.js), sonst zeigen sie bis zum Neuladen der Seite den alten Stand
    if (window.self !== window.top) window.parent.postMessage({ type: 'lwhub:s7-saved' }, location.origin);
    const sent = new Map(changes.filter((c) => c.checked).map((c) => [c.key, c]));
    await loadPlan();
    changes = [];
    computeChanges();
    renderAll();
    // Haken im Plan gehen vor: eine Kachel, die dort noch als gehalten steht, behaelt ihren alten Besitzer
    const own = tickedOwners();
    const blocked = [...sent.values()].filter((c) => own.has(c.key) && tagKey(own.get(c.key)) !== tagKey(c.to));
    const n = sent.size - blocked.length;
    box.className = 's7s-result ' + (blocked.length ? 'err' : 'ok');
    const ticked = (data.ticked || []).map((x) => `${tileName(x.t, x.a, x.b)} bei ${x.by}`);
    box.textContent = `✓ ${n} Änderung${n === 1 ? '' : 'en'} gespeichert. Im LWHub unter S7 Plan → Ist-Stand rechnen Karte und Warnungen ab jetzt damit.`
      + (ticked.length ? ` Im Plan abgehakt: ${ticked.join(', ')}.` : '')
      + (data.released?.length ? ` Abgabe im Plan abgehakt: ${data.released.map((x) => `${tileName(x.t, x.a, x.b)} bei ${x.by}`).join(', ')}.` : '')
      + (data.synced?.length ? ` Fremde Kacheln auch bei ${data.synced.join(', ')} eingetragen.` : '')
      + (blocked.length ? ` ⚠ Nicht übernommen, weil im Plan noch abgehakt: ${blocked.map((c) => `${tileName(c.t, c.a, c.b)} (Plan: ${own.get(c.key)}, Scan: ${c.to || 'frei'})`).join(', ')}. Dort die Abgabe abhaken bzw. den Haken entfernen.` : '');
  } catch (err) {
    box.className = 's7s-result err';
    box.textContent = `Speichern fehlgeschlagen: ${err.message}`;
    btn.disabled = false;
  } finally {
    box.hidden = false;
  }
}

function reset() {
  areaNames.clear();
  frames = []; merged = null; changes = [];
  $('frameList').innerHTML = '';
  $('progress').hidden = true;
  $('resultPanel').hidden = true;
  $('changesPanel').hidden = true;
  $('saveResult').hidden = true;
}

// ── Bedienung ──
const drop = $('dropZone');
drop.addEventListener('click', () => $('fileInput').click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
$('fileInput').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handleFiles(e.dataTransfer.files); });
$('btnReset').addEventListener('click', reset);
$('btnSaveFrames').addEventListener('click', saveFrames);
$('btnSaveVideo').addEventListener('click', saveVideo);
if (canShareScreen) {
  $('btnLiveStart').addEventListener('click', startLive);
  $('btnLiveStop').addEventListener('click', stopLive);
} else {
  $('btnLiveStart').hidden = true;
  setLiveStatus('Fenster teilen geht in diesem Browser nicht (z. B. Safari auf iPhone/iPad). Stattdessen eine Bildschirmaufnahme machen und das Video unten hineinziehen.');
}
$('btnSave').addEventListener('click', save);
$('changes').addEventListener('change', (e) => {
  const idx = e.target.dataset.change;
  if (idx === undefined) return;
  changes[Number(idx)].checked = e.target.checked;
  drawMap();
  renderChanges();
});
$('colorsBox').addEventListener('change', (e) => {
  const area = e.target.dataset.area;
  if (area) {
    let name = e.target.value;
    if (name === '*other') name = String(window.prompt('Kürzel der Allianz (wie im Spiel):', '') || '').trim().slice(0, 30);
    if (!name) { e.target.value = ''; return; }
    areaNames.set(area, name);
    remerge();
    return;
  }
  const hex = e.target.dataset.unknown;
  if (!hex) return;
  let name = e.target.value;
  if (name === '*other') name = String(window.prompt('Kürzel der Allianz (wie im Spiel):', '') || '').trim().slice(0, 30);
  if (!name) { e.target.value = ''; return; }
  const names = readNames();
  names[hex] = name;
  writeNames(names);
  remerge();
});
window.addEventListener('resize', () => { if (merged) drawMap(); });
$('allianceSelect').addEventListener('change', () => init());
$('accessGateRetry').addEventListener('click', () => init());

// Allein geoeffnet (nicht im LWHub eingebettet) fehlt dessen Navigation: eigener Zurueck-Knopf
if (window.self === window.top) $('btnBack').hidden = false;

async function init() {
  const data = await LwhubAccess.check(apiUrl, alliance(), 'Der S7-Scanner');
  if (!data) return;
  try {
    await loadPlan();
  } catch (err) {
    LwhubAccess.showGate('S7-Scanner nicht verfügbar', err.message, { retry: true });
    return;
  }
  if (merged) { computeChanges(); renderAll(); }
}

(async () => {
  const found = await LwhubAccess.findApi();
  apiUrl = found.apiUrl;
  const wanted = new URLSearchParams(location.search).get('alliance') || LwhubAccess.preferredAlliance();
  try {
    await LwhubAccess.fillOwnAlliances($('allianceSelect'), apiUrl, found.alliances, wanted);
    await init();
  } finally {
    LwhubAccess.reportReady();
  }
})();
