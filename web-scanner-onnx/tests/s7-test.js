// S7-Ist-Stand aus Karten-Screenshots (js/s7-map.js) gegen die Soll-Werte in s7/expected.json.
//   node s7-test.js [--debug=ORDNER] [--verbose] [--save-expected]
// --debug schreibt je Bild ein PNG mit den erkannten Kacheln (Punkte = Messstellen, Rahmen = Besitzer).
const fs = require('fs');
const os = require('os');
const path = require('path');
const ort = require('onnxruntime-node');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const { OcrEngine, fromRGBA, resizeLanczos } = require('../js/ocr-engine.js');
const S7Map = require('../js/s7-map.js');

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const DIR = path.join(__dirname, 's7');
const MODELS = path.resolve(__dirname, '../models');
const CACHE = path.join(os.tmpdir(), 'lwhub-s7-ocr-cache.json');

async function main() {
  const files = fs.readdirSync(DIR).filter((f) => /^karte-\d+\.jpg$/.test(f)).sort((a, b) => parseInt(a.slice(6)) - parseInt(b.slice(6)));
  const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};
  let engine = null;
  const getEngine = async () => (engine ??= await OcrEngine.create({
    ort,
    detModel: path.join(MODELS, 'ch_PP-OCRv4_det_infer.onnx'),
    recModel: path.join(MODELS, 'ch_PP-OCRv4_rec_infer.onnx'),
    keysText: fs.readFileSync(path.join(MODELS, 'ppocr_keys_v1.txt'), 'utf8'),
  }));
  const frames = [];
  for (const f of files) {
    const img = jpeg.decode(fs.readFileSync(path.join(DIR, f)), { useTArray: true });
    const key = f + ':' + fs.statSync(path.join(DIR, f)).size;
    if (!cache[key]) {
      await getEngine();
      cache[key] = (await engine.ocr(fromRGBA(img.data, img.width, img.height))).map((l) => ({ text: l.text, box: l.box }));
      fs.writeFileSync(CACHE, JSON.stringify(cache));
    }
    frames.push({ f, key, img: { width: img.width, height: img.height, data: img.data }, lines: cache[key] });
  }

  // 2. Durchgang wie auf der Seite: Schilder der Staedte einzeln ausschneiden, vergroessern, lesen
  // (--pass1: Besitzer aus dem ersten Durchgang wie frueher)
  const readLabels = async (fr, res) => {
    const regions = S7Map.labelRegions(res);
    const rk = fr.key + ':regions';
    if (!cache[rk] || JSON.stringify(cache[rk].regions) !== JSON.stringify(regions)) {
      await getEngine();
      cache[rk] = { regions, lines: await S7Map.ocrRegions(engine, fromRGBA(fr.img.data, fr.img.width, fr.img.height), regions, resizeLanczos) };
      fs.writeFileSync(CACHE, JSON.stringify(cache));
    }
    fr.regions = cache[rk].regions; fr.regionLines = cache[rk].lines;
  };
  const analyze = (fr, extra = {}) => S7Map.analyzeFrame(fr.lines, fr.img, { ...extra, ...(fr.regions && !args.pass1 ? { cityLabels: S7Map.cityLabels(fr.regions, fr.regionLines) } : {}) });

  // 1. Durchgang je Bild, 2. Durchgang mit der Kamera der Sitzung
  let results = [];
  for (const fr of frames) {
    const r = S7Map.analyzeFrame(fr.lines, fr.img);
    if (r.ok) await readLabels(fr, r);
    results.push(analyze(fr));
  }
  const cam = S7Map.sessionCamera(results);
  if (cam) {
    const again = [];
    for (const fr of frames) {
      let r = analyze(fr, { camera: cam });
      if (r.ok && !fr.regions) { await readLabels(fr, r); r = analyze(fr, { camera: cam }); }
      again.push(r);
    }
    results = again;
  }
  console.log('Kamera:', cam && Object.fromEntries(Object.entries(cam).map(([k, v]) => [k, +v.toFixed(4)])));
  results.forEach((r, k) => {
    const o = r.origin ? `Mitte (${r.origin.X.toFixed(2)}, ${r.origin.Y.toFixed(2)})` : '';
    console.log(`${frames[k].f}: ${r.ok ? 'ok' : 'FEHLER ' + r.reason} ${o} Punkte ${r.score ?? '-'} (2. ${r.rival ?? '-'}), Rest ${r.residual?.toFixed(3) ?? '-'}, ` +
      `${r.labels.length} Schilder, ${r.cities.length} Staedte, ${r.strongholds.length} Strongholds`);
    if (args.verbose) for (const c of r.cities) if (c.label) console.log(`    c${c.i},${c.j} „${c.label.text}“ → ${c.label.tag || 'frei'}${c.label.known === false ? ' (unbekannt)' : ''}`);
  });

  const merged = S7Map.merge(results);
  console.log('Farben:', merged.palette.map((p) => `${p.tag} ${p.color} (${p.n})`).join(', '));
  console.log('Unbekannt:', merged.unknown.map((u) => `${u.id} ${u.color} (${u.n})`).join(', ') || '-');

  // Karte als Text: Zeilen r = 0..12 (Strongholds) und Staedte dazwischen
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

  // Soll-Werte (--save-expected schreibt den jetzigen Stand als Soll, ohne unbekannte Farben)
  const expFile = path.join(DIR, 'expected.json');
  if (args['save-expected']) {
    const tiles = Object.fromEntries(merged.tiles.filter((t) => !t.owner.startsWith('?')).map((t) => [t.t + t.a + ',' + t.b, t.owner]));
    fs.writeFileSync(expFile, JSON.stringify({ _info: 'Besitzer je Kachel in karte-1..8.jpg (s = Stronghold c,r; c = Stadt i,j; "" = frei), von Hand gegen die Bilder geprueft', tiles }, null, 1) + '\n');
  }
  let failed = 0;
  if (fs.existsSync(expFile)) {
    const exp = JSON.parse(fs.readFileSync(expFile, 'utf8'));
    let ok = 0, n = 0;
    for (const [key, want] of Object.entries(exp.tiles)) {
      const got = at.get(key);
      n++;
      const g = got ? got.owner : 'nicht gesehen';
      if (got && g.toLowerCase() === want.toLowerCase()) ok++;
      else { failed++; console.log(`  ✗ ${key}: erwartet ${want || 'frei'}, erkannt ${g === '' ? 'frei' : g}`); }
    }
    console.log(`Soll-Werte: ${ok}/${n} richtig`);
  }

  if (args.debug) {
    const out = path.resolve(String(args.debug));
    fs.mkdirSync(out, { recursive: true });
    const colorOf = new Map(merged.palette.map((p) => [p.tag, p.color]));
    results.forEach((r, k) => {
      const { img } = frames[k];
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
      const ring = (x, y, rad, rgb) => { for (let a = 0; a < 360; a += 2) dot(x + rad * Math.cos(a * Math.PI / 180), y + rad * Math.sin(a * Math.PI / 180), rgb, 1); };
      for (const s of [...r.cities.map((c) => ({ ...c, key: 'c' + c.i + ',' + c.j })), ...r.strongholds.map((s) => ({ ...s, key: 's' + s.c + ',' + s.r }))]) {
        for (const p of s.points) dot(p.x, p.y, [0, 0, 0], 3);
        const t = at.get(s.key);
        const hx = t ? (t.owner === '' ? '#ffffff' : colorOf.get(t.owner) || '#000000') : '#888888';
        const rgb = [1, 3, 5].map((i) => parseInt(hx.slice(i, i + 2), 16));
        ring(s.x, s.y, 14, rgb); ring(s.x, s.y, 17, [0, 0, 0]);
      }
      for (const l of r.labels) dot(l.cx, l.cy, l.full ? [0, 255, 0] : [255, 0, 0], 4);
      fs.writeFileSync(path.join(out, frames[k].f.replace('.jpg', '.png')), PNG.sync.write(png));
    });
    console.log('Debug-Bilder:', out);
  }
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
