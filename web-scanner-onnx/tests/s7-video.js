// S7-Scanner mit einer Aufnahme nachstellen (Video der Fenster-Freigabe oder Bildschirmaufnahme), wie s7-page.js:
// Bilder dort nehmen, wo die Karte nach einer Bewegung stillsteht, Texterkennung, Auswertung, Zusammenfuehren.
//   node s7-video.js VIDEO [--debug=ORDNER] [--all] [--step=2]
// --all nimmt jedes --step-te Bild statt der Auswahl der Seite. Braucht ffmpeg im PATH.
// OCR-Ergebnisse werden je Bild im Temp-Ordner zwischengespeichert.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ort = require('onnxruntime-node');
const { PNG } = require('pngjs');
const { OcrEngine, fromRGBA, resizeLanczos } = require('../js/ocr-engine.js');
const S7Map = require('../js/s7-map.js');

const argv = process.argv.slice(2);
const VIDEO = argv.find((a) => !a.startsWith('--'));
const args = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')).map(([k, v]) => [k, v ?? true]));
if (!VIDEO) { console.error('node s7-video.js VIDEO [--debug=ORDNER] [--all] [--step=2]'); process.exit(2); }
const MODELS = path.resolve(__dirname, '../models');
const key = path.basename(VIDEO) + ':' + fs.statSync(VIDEO).size;
const CACHE_DIR = path.join(os.tmpdir(), 'lwhub-s7-video', key.replace(/[^\w.-]/g, '_'));
fs.mkdirSync(CACHE_DIR, { recursive: true });

// ── Video lesen ──
function probe() {
  const out = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height,r_frame_rate', '-of', 'json', VIDEO]).toString();
  const s = JSON.parse(out).streams[0];
  const [a, b] = s.r_frame_rate.split('/').map(Number);
  return { W: s.width, H: s.height, fps: a / (b || 1) };
}
function rawFrames(w, h) {
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', VIDEO, '-vf', `scale=${w}:${h}:flags=area`, '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  const n = Math.floor(buf.length / (w * h * 4));
  return Array.from({ length: n }, (_, k) => buf.subarray(k * w * h * 4, (k + 1) * w * h * 4));
}
function fullFrame(k, W, H) {
  const file = path.join(CACHE_DIR, `f${k}.rgba`);
  if (!fs.existsSync(file)) {
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', VIDEO, '-vf', `select=eq(n\\,${k})`, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
    fs.writeFileSync(file, buf);
  }
  return { width: W, height: H, data: new Uint8ClampedArray(fs.readFileSync(file).buffer.slice(0)) };
}

// ── Bewegung wie in s7-page.js (makeSampler) ──
const MOTION_W = 96;
function grayOfRGBA(d, w, h) {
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
function diffAt(a, b, w, h, dx, dy) {
  let sum = 0, n = 0;
  const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy);
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { sum += Math.abs(a[(y + dy) * w + x + dx] - b[y * w + x]); n++; }
  return n > (w * h) / 3 ? sum / n : Infinity;
}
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
  return { x: fine.x, y: fine.y, d: fine.d, ok: fine.d < 18 };
}
function pickFrames(small, mh) {
  let prev = null, cum = { x: 0, y: 0 }, lost = true, taken = 0;
  const picks = [];
  small.forEach((rgba, k) => {
    const gray = grayOfRGBA(rgba, MOTION_W, mh);
    let still = false, m = null;
    if (prev) {
      m = shiftOf(prev, gray, MOTION_W, mh);
      if (!m.ok) lost = true;
      else { cum.x += m.x / MOTION_W; cum.y += m.y / mh; still = Math.hypot(m.x / MOTION_W, m.y / mh) < 0.012; }
    }
    prev = gray;
    const far = lost || Math.abs(cum.x) > 0.3 || Math.abs(cum.y) > 0.3;
    const tooFar = Math.abs(cum.x) > 0.6 || Math.abs(cum.y) > 0.6;
    if (args.trace) console.log(`  #${k} shift ${m ? `${m.x},${m.y} d=${m.d.toFixed(1)}${m.ok ? '' : ' LOST'}` : '-'} cum ${cum.x.toFixed(2)},${cum.y.toFixed(2)}${still ? ' still' : ''}`);
    if ((far && (still || taken === 0)) || tooFar) {
      picks.push(k); taken++;
      cum = { x: 0, y: 0 }; lost = false;
    }
  });
  return picks;
}

async function main() {
  const { W, H, fps } = probe();
  const mh = Math.round((MOTION_W * H) / W);
  const small = rawFrames(MOTION_W, mh);
  console.log(`${path.basename(VIDEO)}: ${W}×${H}, ${small.length} Bilder, ${fps.toFixed(1)} fps`);
  const step = Number(args.step) || 1;
  const picks = args.all ? small.map((_, k) => k).filter((k) => k % step === 0) : pickFrames(small, mh);
  console.log(`genommen: ${picks.length} Bilder (${picks.join(', ')})`);

  let engine = null;
  const getEngine = async () => (engine ??= await OcrEngine.create({
    ort,
    detModel: path.join(MODELS, 'ch_PP-OCRv4_det_infer.onnx'),
    recModel: path.join(MODELS, 'ch_PP-OCRv4_rec_infer.onnx'),
    keysText: fs.readFileSync(path.join(MODELS, 'ppocr_keys_v1.txt'), 'utf8'),
  }));
  const frames = [];
  for (const k of picks) {
    const img = fullFrame(k, W, H);
    const ocrFile = path.join(CACHE_DIR, `f${k}.ocr.json`);
    if (!fs.existsSync(ocrFile)) {
      await getEngine();
      const lines = (await engine.ocr(fromRGBA(img.data, W, H))).map((l) => ({ text: l.text, box: l.box }));
      fs.writeFileSync(ocrFile, JSON.stringify(lines));
    }
    frames.push({ k, img, lines: JSON.parse(fs.readFileSync(ocrFile, 'utf8')) });
    process.stdout.write('.');
  }
  console.log();

  // 2. Durchgang wie auf der Seite: Schilder der Staedte einzeln ausschneiden, vergroessern, lesen
  const readLabels = async (fr, res) => {
    const regions = S7Map.labelRegions(res);
    const file = path.join(CACHE_DIR, `f${fr.k}.regions.json`);
    let cached = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    if (!cached || JSON.stringify(cached.regions) !== JSON.stringify(regions)) {
      await getEngine();
      cached = { regions, lines: await S7Map.ocrRegions(engine, fromRGBA(fr.img.data, W, H), regions, resizeLanczos) };
      fs.writeFileSync(file, JSON.stringify(cached));
    }
    fr.regions = cached.regions; fr.regionLines = cached.lines;
  };
  const analyze = (fr, extra = {}) => S7Map.analyzeFrame(fr.lines, fr.img, { ...extra, ...(fr.regions && !args.pass1 ? { cityLabels: S7Map.cityLabels(fr.regions, fr.regionLines) } : {}) });
  let results = [];
  for (const fr of frames) {
    const r = S7Map.analyzeFrame(fr.lines, fr.img);
    if (r.ok) await readLabels(fr, r);
    results.push(analyze(fr));
  }
  const cam = S7Map.sessionCamera(results);
  if (cam) {
    const again = [];
    for (const [i, fr] of frames.entries()) {
      let r = analyze(fr, { camera: cam });
      if (r.ok && !fr.regions) { await readLabels(fr, r); r = analyze(fr, { camera: cam }); }
      again.push(r.ok || !results[i].ok ? r : results[i]);
    }
    results = again;
  }
  console.log('Kamera:', cam && Object.fromEntries(Object.entries(cam).map(([k, v]) => [k, +v.toFixed(4)])));
  results.forEach((r, i) => {
    const o = r.origin ? `Mitte (${r.origin.X.toFixed(2)}, ${r.origin.Y.toFixed(2)})` : '';
    console.log(`#${frames[i].k}: ${r.ok ? 'ok' : 'FEHLER ' + r.reason} ${o} Punkte ${r.score ?? '-'} (2. ${r.rival ?? '-'}), ` +
      `${r.labels.length} Schilder (${r.labels.filter((l) => l.full).length} voll), ${r.cities.length} Staedte, ${r.strongholds.length} Strongholds`);
    if (args.verbose) for (const c of r.cities) if (c.label) console.log(`    c${c.i},${c.j} „${c.label.text}“ → ${c.label.tag || 'frei'}${c.label.known === false ? ' (unbekannt)' : ''}`);
  });

  const merged = S7Map.merge(results);
  console.log('Farben:', merged.palette.map((p) => `${p.tag} ${p.color} (${p.n})`).join(', '));
  console.log('Unbekannt:', merged.unknown.map((u) => `${u.id} ${u.color} (${u.n})`).join(', ') || '-');
  const at = new Map(merged.tiles.map((t) => [t.t + t.a + ',' + t.b, t]));
  const cell = (t) => (!t ? '   .   ' : (t.owner || '-').slice(0, 5).padEnd(5) + (t.sure ? '  ' : '? '));
  for (let r = 0; r <= 12; r++) {
    let line = 'S' + String(r).padStart(2) + ' ';
    for (let c = 0; c <= 12; c++) line += cell(at.get('s' + c + ',' + r));
    console.log(line);
    if (r < 12) {
      let cl = 'C' + String(r + 1).padStart(2) + '    ';
      for (let i = 1; i <= 12; i++) cl += S7Map.isSpecial(i, r + 1) ? '  ***  ' : cell(at.get('c' + i + ',' + (r + 1)));
      console.log(cl);
    }
  }
  if (args.tiles) {
    for (const t of merged.tiles) console.log(`${t.t}${t.a},${t.b} ${t.owner || 'frei'} ${t.color} ${t.votes.map((v) => v[0] + ':' + v[1]).join(' ')}`);
  }

  if (args.debug) {
    const out = path.resolve(String(args.debug));
    fs.mkdirSync(out, { recursive: true });
    const colorOf = new Map(merged.palette.map((p) => [p.tag, p.color]));
    results.forEach((r, i) => {
      const { img } = frames[i];
      const png = new PNG({ width: img.width, height: img.height });
      png.data.set(img.data);
      const dot = (x, y, rgb, rad) => {
        for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
          const px = Math.round(x + dx), py = Math.round(y + dy);
          if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
          const o = (py * img.width + px) * 4;
          png.data[o] = rgb[0]; png.data[o + 1] = rgb[1]; png.data[o + 2] = rgb[2];
        }
      };
      const ring = (x, y, rad, rgb) => { for (let a = 0; a < 360; a += 1) dot(x + rad * Math.cos(a * Math.PI / 180), y + rad * Math.sin(a * Math.PI / 180), rgb, 2); };
      for (const s of [...r.cities.map((c) => ({ ...c, key: 'c' + c.i + ',' + c.j })), ...r.strongholds.map((s) => ({ ...s, key: 's' + s.c + ',' + s.r }))]) {
        for (const p of s.points) dot(p.x, p.y, [0, 0, 0], 5);
        const t = at.get(s.key);
        const hx = t ? (t.owner === '' ? '#ffffff' : colorOf.get(t.owner) || '#000000') : '#888888';
        const rgb = [1, 3, 5].map((q) => parseInt(hx.slice(q, q + 2), 16));
        ring(s.x, s.y, 30, rgb); ring(s.x, s.y, 36, [0, 0, 0]);
      }
      for (const l of r.labels) dot(l.cx, l.cy, l.full ? [0, 255, 0] : [255, 0, 0], 7);
      fs.writeFileSync(path.join(out, `f${frames[i].k}.png`), PNG.sync.write(png));
    });
    console.log('Debug-Bilder:', out);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
