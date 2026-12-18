// Prueft den Text-Parser (js/text-vs.js) an Thomas' Testdaten (Last-War-Tracker/testdaten, vs_*).
// Aus den Woertern mit Position (*.ocr.txt) entsteht reiner Text in zwei moeglichen Reihenfolgen, wie
// Apples "Text aus Bild" sie liefern koennte:
//   zeilen  – alle Textstuecke von oben nach unten (Punkte zwischen Name und Allianz-Zeile)
//   spalten – erst die linke Seite (Namen, Allianz), dann die rechte (Punkte)
//
//   node text-vs-test.js [Pfad zu testdaten] [--verbose]
const fs = require('fs');
const path = require('path');
const { parse, merge } = require('../js/text-vs.js');

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const root = args.find((a) => !a.startsWith('--')) || 'C:/Git/lwt/Last-War-Tracker/testdaten';

function readBoxes(file) {
  let width = 1080;
  const words = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const size = line.match(/^size (\d+)x(\d+)/);
    if (size) width = +size[1];
    const m = line.match(/^(\d+),(\d+),(\d+),(\d+)\t(.+)$/);
    if (m) words.push({ left: +m[1], top: +m[2], right: +m[3], bottom: +m[4], text: m[5] });
  }
  return { width, words };
}

// Woerter zu Textstuecken: gleiche Hoehe und kleiner Abstand → ein Stueck (wie eine Vision-Beobachtung)
function segments(words) {
  const sorted = [...words].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const w of sorted) {
    const cy = (w.top + w.bottom) / 2;
    const line = lines.find((l) => Math.abs(l.cy - cy) < (w.bottom - w.top) * 0.5);
    if (line) line.words.push(w); else lines.push({ cy, words: [w] });
  }
  const segs = [];
  for (const l of lines) {
    l.words.sort((a, b) => a.left - b.left);
    let cur = null;
    for (const w of l.words) {
      const h = w.bottom - w.top;
      if (cur && w.left - cur.right < h * 1.5) { cur.text += ' ' + w.text; cur.right = w.right; }
      else { cur = { text: w.text, left: w.left, right: w.right, top: w.top }; segs.push(cur); }
    }
  }
  return segs;
}

function asText(file, order) {
  const { width, words } = readBoxes(file);
  const segs = segments(words);
  if (order === 'zeilen') return segs.sort((a, b) => a.top - b.top || a.left - b.left).map((s) => s.text).join('\n');
  const left = segs.filter((s) => s.left < width * 0.6).sort((a, b) => a.top - b.top);
  const right = segs.filter((s) => s.left >= width * 0.6).sort((a, b) => a.top - b.top);
  return [...left, ...right].map((s) => s.text).join('\n');
}

const clean = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
function similarity(a, b) {
  if (a === b) return 1;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return (Math.max(m, n) - prev[n]) / Math.max(m, n, 1);
}

const dirs = fs.readdirSync(root).filter((d) => /^vs_/.test(d) && fs.existsSync(path.join(root, d, 'layout.txt')));
const totals = { zeilen: { ok: 0, wrong: 0, missing: 0, unsure: 0 }, spalten: { ok: 0, wrong: 0, missing: 0, unsure: 0 } };
let expectedTotal = 0;

for (const dir of dirs) {
  for (const f of fs.readdirSync(path.join(root, dir)).filter((x) => x.endsWith('.ocr.txt'))) {
    const base = f.replace(/\.ocr\.txt$/, '');
    const expFile = path.join(root, dir, `${base}.expected.txt`);
    if (!fs.existsSync(expFile)) continue;
    const expected = fs.readFileSync(expFile, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => {
      const [name, value, tag] = l.split('\t');
      return { name: name.replace(/^~/, '').replace(/\s*\(.*\)$/, ''), onlyValue: name.startsWith('~'), value: +value, tag };
    });
    expectedTotal += expected.length;
    for (const order of ['zeilen', 'spalten']) {
      const text = asText(path.join(root, dir, f), order);
      const blocks = parse(text);
      const rows = merge(blocks);
      const t = totals[order];
      const problems = [];
      for (const e of expected) {
        const hit = e.onlyValue
          ? rows.find((r) => r.points === e.value)
          : rows.find((r) => similarity(clean(r.name), clean(e.name)) >= 0.75);
        if (!hit) { t.missing++; problems.push(`fehlt: ${e.name} ${e.value}`); continue; }
        if (hit.points !== e.value) { t.wrong++; problems.push(`falsch: ${e.name} soll ${e.value}, ist ${hit.points}`); continue; }
        t.ok++;
        if (hit.unsure) { t.unsure++; problems.push(`unsicher (${hit.unsure}): ${e.name}`); }
      }
      if (problems.length || verbose) {
        console.log(`${dir}/${base} [${order}] Methode ${blocks.map((b) => b.method).join(',')}, Typ ${blocks[0]?.type}`);
        for (const p of problems) console.log(`   ${p}`);
        if (verbose) { console.log(text.split('\n').map((l) => `     | ${l}`).join('\n')); console.log(rows); }
      }
    }
  }
}

console.log(`\n${expectedTotal} Soll-Werte`);
for (const [order, t] of Object.entries(totals)) {
  console.log(`${order.padEnd(8)} richtig ${t.ok} (davon unsicher ${t.unsure}) · falsch ${t.wrong} · fehlt ${t.missing}`);
}
