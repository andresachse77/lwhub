/*
 * S7-Ist-Stand aus Screenshots bzw. Bildern einer Bildschirmaufnahme der Season-Karte (Kriegszone).
 * Ohne DOM: laeuft im Browser (s7-page.js) und in Node (tests/s7-test.js).
 *
 * Ablauf je Bild (analyzeFrame):
 *  1. Die Texterkennung liefert die Schilder der Staedte („Stadt“, „[ZpA]Dorf“, „Sturmtempel“ …).
 *  2. Aus den Abstaenden der Schilder folgt die Kamera: Stadt-Abstand s(y) waechst nach unten linear (schraege
 *     Ansicht), Zeilenabstand = kappa * s(y1) * s(y2) / s0. Die mittlere Reihe/Spalte (Grosse Pyramide) ist um
 *     CENTER_EXTRA breiter.
 *  3. Wo das Bild auf der Karte liegt: Name und Stufe der Schilder gegen das feste Raster (12 x 12 Staedte,
 *     Tempel, Handelsposten, Konsolen) – die Lage mit den meisten passenden Schildern gewinnt.
 *     Dieser erste Durchgang liest das ganze (verkleinerte) Bild und dient nur der Lage.
 *  3b. Wem eine Stadt gehoert, steht im Kuerzel auf ihrem Schild: zweiter Durchgang nur auf Ausschnitten um die
 *     Schilder, vergroessert (labelRegions, ocrRegions, cityLabels). Text ausserhalb der Kacheln (Allianzzentren,
 *     Spielernamen) zaehlt nie.
 *  3c. Naeher herangezoomt zeigt das Spiel auch an den Strongholds ein Schild („[ZpA]Bergbaustützpunkt“): Dann werden sie
 *     genauso gelesen, das geht vor der Farbe (weiter weg gibt es dort kein Schild).
 *  4. Farbe jeder sichtbaren Kachel: Strongholds (Kreuze zwischen den Staedten) in der Mitte und auf den Armen,
 *     Staedte in den Ecken ihres Quadrats.
 * Ueber alle Bilder (merge): Kuerzel auf den Staedten lehren die Farben der Allianzen; Strongholds und Staedte
 * ohne lesbares Schild bekommen ihren Besitzer ueber die Farbe. Farben ohne Kuerzel bleiben „unbekannt“ und
 * werden auf der Seite einmal benannt.
 *
 * Koordinaten wie im LWHub (api/data/s7/map.json, pages/s7-editor.js): Stronghold (c, r) mit c, r = 0..12,
 * Stadt (i, j) mit i, j = 1..12, i/c = Spalte (links → rechts), j/r = Zeile (oben → unten). Stadt (i, j) liegt
 * an der Ecke der Strongholds (i-1, j-1) … (i, j).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.S7Map = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  // ── Raster ──
  const N = 12;
  const CAPITOL = [6, 6];            // Stronghold der Grossen Pyramide (nicht einnehmbar)
  const CENTER_EXTRA = 0.35;         // mittlere Reihe/Spalte im Spiel breiter (Einheiten des Stadt-Abstands)
  const ANCHOR = { x: 0, y: -0.17 }; // Schild (Textmitte) relativ zur Stadtmitte, in Karten-Einheiten
  const SH_TYPE = 'sh';              // Schild eines Strongholds, zaehlt nicht fuer Kamera und Lage

  // Sonderstaedte (map.json special_cities) mit ihrem Typ; nicht einnehmbar wie normale Staedte
  const SPECIAL = {
    sternenlicht: [[2, 1], [11, 1], [1, 2], [12, 2], [1, 11], [12, 11], [2, 12], [11, 12]],
    handel: [[1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [8, 8], [9, 9], [10, 10], [11, 11], [12, 12]],
    konsole: [[12, 1], [11, 2], [2, 11], [1, 12]],
    sandwurm: [[3, 2], [10, 2], [2, 3], [11, 3], [2, 10], [11, 10], [3, 11], [10, 11]],
    brunnen: [[4, 3], [3, 4], [10, 9], [9, 10]],
    sturm: [[9, 3], [10, 4], [3, 9], [4, 10]],
    blitz: [[10, 3], [3, 10]],
    inferno: [[9, 4], [4, 9]],
    mond: [[8, 5], [5, 8]],
  };
  const specialAt = new Map();
  for (const [k, list] of Object.entries(SPECIAL)) for (const [i, j] of list) specialAt.set(i + ',' + j, k);

  // Namen auf den Schildern (deutscher Client). Normale Staedte heissen nach ihrer Stufe.
  const LEVEL_NAMES = { 1: 'Dorf', 2: 'Altar', 3: 'Stadt', 4: 'Sonnentempel', 5: 'Antikes Mausoleum', 6: 'Gerichtsplatz' };
  const SPECIAL_NAMES = {
    sternenlicht: 'Sternenlichttempel', handel: 'Handelsposten', konsole: 'Konsole', sandwurm: 'Sandwurmtempel',
    brunnen: 'Brunnentempel', sturm: 'Sturmtempel', blitz: 'Blitztempel', inferno: 'Infernotempel', mond: 'Mondlichttempel',
  };
  const TYPES = [
    ...Object.entries(LEVEL_NAMES).map(([lv, name]) => ({ key: 'L' + lv, name })),
    ...Object.entries(SPECIAL_NAMES).map(([key, name]) => ({ key, name })),
    { key: 'capitol', name: 'Große Pyramide' },
    { key: SH_TYPE, name: 'Bergbaustützpunkt' },
  ];

  const DEFAULT_TAGS = ['ZpA', 'NxU1', 'NxU2', 'Mads', 'IvX', '1DVA', 'FkD', 'wOLF', 'Zx7', 'CHuB', '6w9', 'O5O', 'xq2', 'Go4T', 'WiLD', 'DVU', 'Nw4', 'UKr'];

  const cityLevel = (i, j) => Math.min(i, j, 13 - i, 13 - j);
  const cityType = (i, j) => specialAt.get(i + ',' + j) || 'L' + cityLevel(i, j);
  const isSpecial = (i, j) => specialAt.has(i + ',' + j);
  /** Kartenposition einer Stadtreihe/-spalte (1..12) in Einheiten des Stadt-Abstands. */
  const W = (i, extra) => i + (i >= 7 ? extra : 0);
  /** Mitte eines Strongholds (0..12) auf derselben Achse; am Rand ein halbes Feld. */
  const WS = (c, extra) => (c === 0 ? W(1, extra) - 0.45 : c === N ? W(N, extra) + 0.45 : (W(c, extra) + W(c + 1, extra)) / 2);

  // ── Texterkennung der Schilder ──
  // Zeichen, die die Texterkennung leicht verwechselt, kosten weniger
  const CONFUSE = new Set(['il', 'li', 'i1', '1i', 'l1', '1l', 'o0', '0o', 'tf', 'ft', 'pd', 'dp', 'ij', 'ji', 'lj', 'jl', 'uv', 'vu', 'nu', 'un', 'rn', 'nr',
    'z2', '2z', 't1', '1t', 'od', 'do', '0d', 'd0', 'ef', 'fe', 'cp', 'pc', 'n1', '1n']); // kleine Schrift: „[NxUz]“ = NxU2, „[NxUT]“ = NxU1
  function editCost(a, b) {
    const m = a.length, n = b.length;
    let prev = new Array(n + 1), cur = new Array(n + 1);
    for (let k = 0; k <= n; k++) prev[k] = k;
    for (let x = 1; x <= m; x++) {
      cur[0] = x;
      for (let y = 1; y <= n; y++) {
        const s = a[x - 1] === b[y - 1] ? 0 : CONFUSE.has(a[x - 1] + b[y - 1]) ? 0.3 : 1;
        cur[y] = Math.min(prev[y] + 1, cur[y - 1] + 1, prev[y - 1] + s);
      }
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }
  const norm = (t) => String(t || '').toLowerCase().replace(/ß/g, 'ss').replace(/[äÄ]/g, 'a').replace(/[öÖ]/g, 'o').replace(/[üÜ]/g, 'u').replace(/\s+/g, '');
  const tagKey = (t) => String(t || '').toLowerCase().replace(/[il|!]/g, '1').replace(/o/g, '0').replace(/[^a-z0-9]/g, '');
  const TYPE_NORM = TYPES.map((t) => ({ ...t, n: norm(t.name) }));

  /** Bekanntes Kuerzel zum gelesenen Text (Gross/Klein wie im Spiel) oder null. */
  function matchTag(raw, known) {
    const k = tagKey(raw);
    if (k.length < 2) return null;
    let best = null, bestCost = Infinity, second = Infinity;
    const seen = new Set(); // dasselbe Kuerzel in anderer Schreibweise (NxU1/Nxu1) ist kein Gleichstand
    for (const tag of known) {
      const tk = tagKey(tag);
      if (seen.has(tk)) continue;
      seen.add(tk);
      const c = editCost(k, tk);
      if (c < bestCost) { second = bestCost; bestCost = c; best = tag; }
      else if (c < second) second = c;
    }
    // Passt gleich gut zu zwei Kuerzeln (z. B. „NxUn“ zu NxU1 und NxU2): nicht raten, dann entscheidet die Farbe
    if (best && bestCost <= (k.length >= 4 ? 1 : 0.5)) return second - bestCost < 0.25 ? null : best;
    // ein Zeichen verloren (z. B. „[DVA]“ statt „[1DVA]“)
    if (k.length >= 2) { const hit = known.filter((tag) => tagKey(tag).includes(k) && tagKey(tag).length === k.length + 1); if (hit.length === 1) return hit[0]; }
    return null;
  }

  /**
   * Schild einer Stadt aus einer Textzeile: { type, tag, rawTag, full } oder null.
   * full = vollstaendig gelesen (Textmitte taugt fuer die Lage); tag = Besitzer laut Kuerzel (bekanntes Kuerzel
   * oder der gelesene Text), '' = frei.
   */
  function parseLabel(text, known = DEFAULT_TAGS) {
    const raw = String(text || '').trim();
    const t = norm(raw);
    if (t.length < 3) return null;
    let best = null;
    for (const ty of TYPE_NORM) {
      for (let len = Math.max(3, ty.n.length - 3); len <= Math.min(t.length, ty.n.length + 2); len++) {
        const suffix = t.slice(t.length - len);
        const cost = editCost(suffix, ty.n);
        // Endung fehlt (abgeschnitten): nicht doppelt bestrafen, aber als unvollstaendig merken
        const rel = cost / ty.n.length;
        if (rel <= 0.34 && (!best || rel < best.rel - 1e-9 || (Math.abs(rel - best.rel) < 1e-9 && len > best.len))) {
          best = { ty, len, rel, cost };
        }
      }
    }
    if (!best) return null;
    // Vorsilbe = Kuerzel in Klammern; Rest des Originaltexts (ohne Leerzeichen) vor dem Typnamen
    const compact = raw.replace(/\s+/g, '');
    let prefix = compact.slice(0, compact.length - best.len);
    const bracket = /^[[({]/.test(prefix);
    if (prefix && !bracket && prefix.length > 6) return null; // langer Text davor: kein Schild
    // ein, zwei Zeichen ohne Klammer davor: das Stufen-Wappen links vom Schild („mStadt“), kein Kuerzel
    if (prefix && !bracket && (prefix.length <= 2 || /^\d+$/.test(prefix))) prefix = ''; // auch „776“ aus „Kriegszone #776“
    let rawTag = '';
    if (prefix) {
      // schliessende Klammer, oft als j, J, ) oder | gelesen
      rawTag = prefix.replace(/^[[({]/, '');
      if (/[\])}]$/.test(rawTag) || (rawTag.length > 2 && /[jJ|lI]$/.test(rawTag))) rawTag = rawTag.slice(0, -1);
    }
    const tag = rawTag ? (matchTag(rawTag, known) || rawTag) : '';
    // Kurze Woerter ohne Kuerzel (z. B. „Dorf“) nur, wenn sie fast genau passen
    if (!prefix && best.ty.n.length <= 5 && best.cost > 0.6) return null;
    const missing = best.ty.n.length - best.len;
    const full = best.rel <= 0.2 && missing <= 2 && (!prefix || bracket);
    return { type: best.ty.key, tag, rawTag, full, known: !rawTag || !!matchTag(rawTag, known) };
  }

  // ── Farben ──
  function srgbToLab(r, g, b) {
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const R = lin(r), G = lin(g), B = lin(b);
    const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
    const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
    const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
  }
  const labDist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function saturation([r, g, b]) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    return mx === 0 ? 0 : (mx - mn) / mx;
  }
  const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

  /** Median-Farbe eines (2r+1)²-Felds; img = { width, height, data (RGBA) }. */
  function sampleRGB(img, x, y, r) {
    const xs = [], ys = [], zs = [];
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const px = Math.round(x + dx), py = Math.round(y + dy);
        if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
        const o = (py * img.width + px) * 4;
        xs.push(img.data[o]); ys.push(img.data[o + 1]); zs.push(img.data[o + 2]);
      }
    }
    if (!xs.length) return null;
    const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    return [med(xs), med(ys), med(zs)];
  }

  // Bedienelemente des Spiels (Anteile von Breite/Hoehe): dort keine Kacheln lesen
  const UI_ZONES = [
    [0, 0, 0.055, 0.09],      // Profilbild oben links
    [0.405, 0, 0.565, 0.1],   // Kriegszone/Praesident oben in der Mitte
    [0.915, 0, 1, 0.185],     // Minikarte, Anleitung
    [0.925, 0.895, 1, 1],     // Knopf „Basis“
  ];
  // Anteile gelten fuer 16:9. Die Knoepfe wachsen mit der Fensterhoehe: im schmaleren Fenster sind sie anteilig breiter,
  // vom linken bzw. rechten Rand oder von der Mitte aus.
  const inUi = (x, y, w, h) => {
    const k = Math.max(1, (16 / 9) * h / w);
    return UI_ZONES.some(([x0, y0, x1, y1]) => {
      const base = x0 === 0 ? 0 : x1 === 1 ? 1 : (x0 + x1) / 2;
      return x >= (base + (x0 - base) * k) * w && x <= (base + (x1 - base) * k) * w && y >= y0 * h && y <= y1 * h;
    });
  };

  // ── Kamera ──
  const UNIT_STEPS = [];
  for (let n = 1; n <= 7; n++) { UNIT_STEPS.push(n); UNIT_STEPS.push(n + CENTER_EXTRA); }
  const nearestStep = (m) => UNIT_STEPS.reduce((b, n) => (Math.abs(m - n) < Math.abs(m - b) ? n : b), UNIT_STEPS[0]);

  /**
   * Kamera aus den Schildern: s0 = Stadt-Abstand (px) in Bildmitte, beta = relative Zunahme von s ueber die
   * Bildhoehe, kappa = Zeilen-/Spaltenabstand. Feste Kamera (Sitzung) wird uebernommen.
   */
  function fitCamera(rows, w, h, fixed) {
    const sAt = (cam, y) => cam.s0 * (1 + cam.beta * (y / h - 0.5));
    if (fixed) return { ...fixed, sAt: (y) => sAt(fixed, y) };
    const gaps = [];
    for (const row of rows) {
      const xs = row.labels.map((l) => l.cx).sort((a, b) => a - b);
      for (let k = 1; k < xs.length; k++) gaps.push({ y: row.y, g: xs[k] - xs[k - 1] });
    }
    let cam = { s0: w * 0.1435, beta: 0.13, kappa: 0.81, guessed: true };
    if (gaps.length) {
      let best = null;
      for (let beta = 0; beta <= 0.4001; beta += 0.02) {
        for (let s0 = w / 1.8; s0 >= w / 16; s0 *= 0.995) {
          let score = 0;
          for (const { y, g } of gaps) {
            const m = g / (s0 * (1 + beta * (y / h - 0.5)));
            if (Math.abs(m - nearestStep(m)) < 0.07 && m > 0.85) score++;
          }
          // groesseres s bei Gleichstand (sonst passt s/2 genauso), Steigung nahe am ueblichen Wert
          if (!best || score > best.score || (score === best.score && Math.abs(beta - 0.13) < Math.abs(best.beta - 0.13) - 1e-9 && Math.abs(s0 - best.s0) < best.s0 * 0.02)) best = { s0, beta, score };
        }
      }
      // Feinabgleich (kleinste Quadrate: g/n = s0 + s0*beta*t)
      const pts = gaps.map(({ y, g }) => {
        const m = g / (best.s0 * (1 + best.beta * (y / h - 0.5)));
        const n = nearestStep(m);
        return Math.abs(m - n) < 0.07 ? { t: y / h - 0.5, v: g / n } : null;
      }).filter(Boolean);
      const ts = new Set(pts.map((p) => Math.round(p.t * 50)));
      if (pts.length >= 3 && ts.size >= 2) {
        const mt = pts.reduce((a, p) => a + p.t, 0) / pts.length, mv = pts.reduce((a, p) => a + p.v, 0) / pts.length;
        let num = 0, den = 0;
        for (const p of pts) { num += (p.t - mt) * (p.v - mv); den += (p.t - mt) ** 2; }
        const slope = den ? num / den : 0;
        const s0 = mv - slope * mt;
        const beta = s0 > 0 ? slope / s0 : best.beta;
        cam = { s0, beta: Math.min(0.4, Math.max(0, beta)), kappa: 0.81 };
      } else if (pts.length) {
        cam = { s0: pts.reduce((a, p) => a + p.v / (1 + best.beta * p.t), 0) / pts.length, beta: best.beta, kappa: 0.81 };
      }
    }
    // Zeilenabstand
    const sA = (y) => sAt(cam, y);
    const qs = [];
    for (let k = 1; k < rows.length; k++) {
      const y1 = rows[k - 1].y, y2 = rows[k].y;
      qs.push((y2 - y1) * cam.s0 / (sA(y1) * sA(y2)));
    }
    if (qs.length) {
      let best = null;
      for (let kappa = 0.55; kappa <= 1.05; kappa += 0.005) {
        let score = 0;
        for (const q of qs) { const m = q / kappa; if (Math.abs(m - nearestStep(m)) < 0.08 && m > 0.85) score++; }
        if (!best || score > best.score || (score === best.score && Math.abs(kappa - 0.81) < Math.abs(best.kappa - 0.81))) best = { kappa, score };
      }
      const ks = qs.map((q) => { const n = nearestStep(q / best.kappa); return Math.abs(q / best.kappa - n) < 0.08 ? q / n : null; }).filter((v) => v != null);
      cam.kappa = ks.length ? ks.reduce((a, b) => a + b, 0) / ks.length : best.kappa;
    }
    return { ...cam, sAt: sA };
  }

  /** Bild (px) → Karten-Einheiten relativ zur Bildmitte. */
  function toRel(cam, x, y, w, h) {
    const d = y - h / 2;
    return { X: (x - w / 2) / cam.sAt(y), Y: d / (cam.kappa * cam.s0 * (1 + cam.beta * d / h)) };
  }
  /** Karten-Einheiten relativ zur Bildmitte → Bild (px). */
  function fromRel(cam, X, Y, w, h) {
    const k = cam.kappa * cam.s0;
    const d = (Y * k) / (1 - (Y * k * cam.beta) / h);
    const y = h / 2 + d;
    return { x: w / 2 + X * cam.sAt(y), y };
  }

  // ── Lage eines Bilds ──
  const nearestIndex = (v, extra) => {
    let best = null;
    for (const i of [Math.round(v), Math.round(v - extra)]) {
      if (i < 1 || i > N) continue;
      const e = Math.abs(W(i, extra) - v);
      if (!best || e < best.e) best = { i, e };
    }
    return best;
  };

  function typeMatches(label, i, j) {
    return label.type === cityType(i, j);
  }

  /**
   * Bild auswerten. lines = Ergebnis der Texterkennung ([{ text, box: [[x,y]x4] }]), img = { width, height, data }.
   * opts: { tags: bekannte Kuerzel, camera: feste Kamera aus der Sitzung, extra: CENTER_EXTRA }.
   * Liefert { ok, reason, camera, origin: {X, Y}, score, labels, cities: [...], strongholds: [...] }.
   */
  function analyzeFrame(lines, img, opts = {}) {
    const w = img.width, h = img.height;
    const extra = opts.extra ?? CENTER_EXTRA;
    const tags = opts.tags || DEFAULT_TAGS;
    const labels = [];
    for (const line of lines || []) {
      const p = parseLabel(line.text, tags);
      if (!p) continue;
      const xs = line.box.map((q) => q[0]), ys = line.box.map((q) => q[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      labels.push({ ...p, text: line.text, cx, cy, x0: Math.min(...xs), x1: Math.max(...xs) });
    }
    const out = { ok: false, reason: '', labels, cities: [], strongholds: [], width: w, height: h };
    const geo = labels.filter((l) => l.full && l.type !== SH_TYPE);
    if (geo.length < 3) { out.reason = 'zu wenige Schilder erkannt'; return out; }
    // Zeilen nach Hoehe
    const sorted = geo.slice().sort((a, b) => a.cy - b.cy);
    const rows = [];
    for (const l of sorted) {
      const last = rows[rows.length - 1];
      if (last && l.cy - last.y < h * 0.03) { last.labels.push(l); last.y = last.labels.reduce((a, q) => a + q.cy, 0) / last.labels.length; }
      else rows.push({ y: l.cy, labels: [l] });
    }
    const cam = fitCamera(rows, w, h, opts.camera);
    out.camera = { s0: cam.s0, beta: cam.beta, kappa: cam.kappa };
    for (const l of labels) Object.assign(l, toRel(cam, l.cx, l.cy, w, h));

    // Hypothesen: jedes Schild an jede passende Stelle → Ursprung (Kartenposition der Bildmitte)
    const hyps = new Map();
    for (const l of geo) {
      for (let i = 1; i <= N; i++) {
        for (let j = 1; j <= N; j++) {
          if (!typeMatches(l, i, j)) continue;
          const X = W(i, extra) + ANCHOR.x - l.X, Y = W(j, extra) + ANCHOR.y - l.Y;
          const key = Math.round(X * 4) + ',' + Math.round(Y * 4);
          if (!hyps.has(key)) hyps.set(key, { X, Y });
        }
      }
    }
    const evaluate = (o) => {
      let score = 0; const hits = [];
      for (const l of labels) {
        if (l.type === SH_TYPE) continue;
        const wx = o.X + l.X - ANCHOR.x, wy = o.Y + l.Y - ANCHOR.y;
        const ni = nearestIndex(wx, extra), nj = nearestIndex(wy, extra);
        const weight = l.full ? 1 : 0.5;
        const special = l.type !== 'capitol' && !l.type.startsWith('L');
        if (l.type === 'capitol') {
          const cx = WS(CAPITOL[0], extra), cy = WS(CAPITOL[1], extra);
          if (Math.hypot(wx - cx, wy - cy) < 0.35) { score += 2 * weight; hits.push({ l, cap: true }); }
          else score -= weight;
          continue;
        }
        if (!ni || !nj || ni.e > 0.3 || nj.e > 0.3) { score -= weight; continue; }
        if (typeMatches(l, ni.i, nj.i)) { score += (special ? 2 : 1) * weight; hits.push({ l, i: ni.i, j: nj.i, ex: wx - W(ni.i, extra), ey: wy - W(nj.i, extra) }); }
        else score -= weight;
      }
      return { score, hits };
    };
    const ranked = [];
    for (const o of hyps.values()) ranked.push({ o, ...evaluate(o) });
    ranked.sort((a, b) => b.score - a.score);
    const top = ranked[0];
    if (!top || top.score < 3) { out.reason = 'Lage auf der Karte nicht gefunden'; return out; }
    // Zweitbeste, deutlich andere Lage
    const rival = ranked.find((r) => Math.hypot(r.o.X - top.o.X, r.o.Y - top.o.Y) > 0.6);
    out.score = top.score;
    out.rival = rival ? rival.score : null;
    if (rival && top.score - rival.score < 2) { out.reason = 'Lage nicht eindeutig'; out.ambiguous = true; return out; }
    // Ursprung verfeinern: mittlere Abweichung der vollstaendigen Treffer
    const fine = top.hits.filter((t) => !t.cap && t.l.full);
    const origin = { ...top.o };
    if (fine.length) {
      origin.X -= fine.reduce((a, t) => a + t.ex, 0) / fine.length;
      origin.Y -= fine.reduce((a, t) => a + t.ey, 0) / fine.length;
    }
    out.ok = true;
    out.origin = origin;
    out.residual = fine.length ? Math.sqrt(fine.reduce((a, t) => a + (t.ex - fine.reduce((p, q) => p + q.ex, 0) / fine.length) ** 2 + (t.ey - fine.reduce((p, q) => p + q.ey, 0) / fine.length) ** 2, 0) / fine.length) : null;
    const labelAt = new Map();
    for (const t of evaluate(origin).hits) if (!t.cap) labelAt.set(t.i + ',' + t.j, t.l);
    // Kein Schild fuer eine Stadt, aber eine unvollstaendige Zeile mit Kuerzel nahe dran: Kuerzel trotzdem nehmen
    for (const l of labels) {
      if (l.full || !l.tag || !l.known || l.type === SH_TYPE) continue;
      const ni = nearestIndex(origin.X + l.X - ANCHOR.x, extra), nj = nearestIndex(origin.Y + l.Y - ANCHOR.y, extra);
      if (ni && nj && ni.e < 0.4 && nj.e < 0.4 && !labelAt.has(ni.i + ',' + nj.i)) labelAt.set(ni.i + ',' + nj.i, l);
    }

    // Kacheln abtasten
    const toPx = (X, Y) => fromRel(cam, X - origin.X, Y - origin.Y, w, h);
    // Bis knapp an den Bildrand messen: die Mittelspalte neben der Pyramide liegt bei Bildern links/rechts der Mitte
    // oft nur wenige Pixel im Bild (s6,8 war sonst in keinem Bild zu sehen)
    const r = Math.max(2, Math.round(cam.s0 * 0.015));
    const margin = r + 3;
    const visible = (p) => p.x > margin && p.y > margin && p.x < w - margin && p.y < h - margin && !inUi(p.x, p.y, w, h);
    const samplePoints = (pts) => {
      const got = [];
      for (const [X, Y] of pts) {
        const p = toPx(X, Y);
        if (!visible(p)) continue;
        const c = sampleRGB(img, p.x, p.y, r);
        // fast weiss = Meldung des Spiels ueber der Karte, keine Kachelfarbe (sonst gaelte die Kachel als frei)
        if (c && Math.min(...c) < 215) got.push({ x: p.x, y: p.y, rgb: c });
      }
      return got;
    };
    for (let i = 1; i <= N; i++) {
      for (let j = 1; j <= N; j++) {
        const X = W(i, extra), Y = W(j, extra);
        const center = toPx(X, Y);
        if (!visible(center)) continue;
        // Unter dem Symbol ist die Fuellfarbe gleichmaessig; zum Rand hin wird sie heller (Leuchtrand)
        const pts = samplePoints([[X - 0.12, Y + 0.16], [X, Y + 0.16], [X + 0.12, Y + 0.16]]);
        if (pts.length < 2) continue;
        let label = null;
        if (opts.cityLabels) label = opts.cityLabels.get(i + ',' + j) || null; // aus dem Ausschnitt der Kachel
        else { const l = labelAt.get(i + ',' + j); if (l) label = { tag: l.tag, known: l.known, full: l.full, text: l.text }; }
        out.cities.push({ i, j, x: center.x, y: center.y, points: pts, label });
      }
    }
    for (let c = 0; c <= N; c++) {
      for (let rr = 0; rr <= N; rr++) {
        if (c === CAPITOL[0] && rr === CAPITOL[1]) continue;
        const X = WS(c, extra), Y = WS(rr, extra);
        const center = toPx(X, Y);
        if (!visible(center)) continue;
        const arm = c === 0 || c === N || rr === 0 || rr === N ? 0.2 : 0.33;
        const pts = samplePoints([[X, Y], [X - arm, Y], [X + arm, Y], [X, Y - arm], [X, Y + arm]]);
        if (pts.length < 3) continue;
        out.strongholds.push({ c, r: rr, x: center.x, y: center.y, points: pts, label: opts.cityLabels?.get('s' + c + ',' + rr) || null });
      }
    }
    out.toPx = (X, Y) => toPx(X, Y);
    out.extra = extra;
    return out;
  }

  // ── Schilder der Staedte einzeln lesen ──
  // Der erste Durchgang (ganzes Bild, verkleinert) dient nur der Lage auf der Karte. Wem eine Stadt gehoert, wird
  // aus einem Ausschnitt um ihr Schild gelesen, vergroessert wie im Ranglisten-Scanner: So stoert kein Text
  // ausserhalb der Kacheln (Allianzzentren, Spielernamen, Hinweise), und die kleine Schrift wird sicher gelesen.
  const LABEL_BOX = { x0: -0.38, x1: 0.38, y0: ANCHOR.y - 0.1, y1: ANCHOR.y + 0.08 }; // um das Schild, Karten-Einheiten
  const SH_EDGE = 0.15;
  const LABEL_TEXT_H = 0.067; // Schrifthoehe in Stadt-Abstaenden
  const LABEL_TEXT_PX = 36;   // darauf bringen (gut fuer Texterkennung, Tafel bleibt klein)

  /** Am Kartenrand steht das Schild eines Strongholds weiter aussen als die Mitte seines Arms. */
  const shShift = (c) => (c === 0 ? -SH_EDGE : c === N ? SH_EDGE : 0);
  /** Ausschnitte um die Schilder der sichtbaren Staedte und Strongholds (t: 's'): [{ i, j, x0, y0, x1, y1, scale }] in Bildpixeln. */
  function labelRegions(res) {
    if (!res || !res.ok || !res.toPx) return [];
    const w = res.width, h = res.height, extra = res.extra ?? CENTER_EXTRA;
    const out = [];
    const shLabels = res.labels.some((l) => l.type === SH_TYPE); // nah genug, dass auch Strongholds ein Schild haben
    const spots = [...res.cities.map((c) => ({ i: c.i, j: c.j, X: W(c.i, extra), Y: W(c.j, extra) })),
      ...(shLabels ? res.strongholds : []).map((s) => ({ t: 's', i: s.c, j: s.r, X: WS(s.c, extra) + shShift(s.c), Y: WS(s.r, extra) + shShift(s.r) }))];
    for (const c of spots) {
      const { X, Y } = c;
      const corners = [[LABEL_BOX.x0, LABEL_BOX.y0], [LABEL_BOX.x1, LABEL_BOX.y0], [LABEL_BOX.x0, LABEL_BOX.y1], [LABEL_BOX.x1, LABEL_BOX.y1]]
        .map(([dx, dy]) => res.toPx(X + dx, Y + dy));
      const mid = res.toPx(X, Y + ANCHOR.y);
      if (mid.x < 0 || mid.y < 0 || mid.x > w || mid.y > h || inUi(mid.x, mid.y, w, h)) continue;
      const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x))));
      const x1 = Math.min(w, Math.ceil(Math.max(...corners.map((p) => p.x))));
      const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y))));
      const y1 = Math.min(h, Math.ceil(Math.max(...corners.map((p) => p.y))));
      if (x1 - x0 < 16 || y1 - y0 < 8) continue;
      const unit = res.toPx(X + 0.5, Y).x - res.toPx(X - 0.5, Y).x; // Pixel je Stadt-Abstand hier
      const scale = Math.min(3, Math.max(0.75, LABEL_TEXT_PX / (LABEL_TEXT_H * unit)));
      out.push({ ...(c.t ? { t: c.t } : {}), i: c.i, j: c.j, x0, y0, x1, y1, scale: Math.round(scale * 100) / 100 });
    }
    return out;
  }

  /**
   * Texterkennung der Ausschnitte (im Worker bzw. in Node): image = { w, h, data } (RGB wie ocr-engine.js),
   * resize = LwOcrEngine.resizeLanczos. Jeder Ausschnitt wird auf gut lesbare Schriftgroesse gebracht, alle
   * zusammen auf eine Tafel gelegt und in einem Durchgang gelesen (einzeln wuerde die Texterkennung jeden kleinen
   * Ausschnitt auf 736 px Hoehe aufblasen und braucht ein Vielfaches). Liefert je Ausschnitt [{ text, score, box }]
   * in Bildpixeln.
   */
  async function ocrRegions(engine, image, regions, resize) {
    const PAD = 24, MAXW = 1960;
    const cells = regions.map((r) => {
      const cw = r.x1 - r.x0, ch = r.y1 - r.y0;
      let crop = { w: cw, h: ch, data: new Uint8Array(cw * ch * 3) };
      for (let y = 0; y < ch; y++) crop.data.set(image.data.subarray(((r.y0 + y) * image.w + r.x0) * 3, ((r.y0 + y) * image.w + r.x1) * 3), y * cw * 3);
      const k = r.scale || 1;
      if (k !== 1) crop = resize(crop, Math.max(1, Math.round(cw * k)), Math.max(1, Math.round(ch * k)));
      return { r, k, crop };
    });
    const out = regions.map(() => []);
    // Regal-Packung: Zeilen bis MAXW breit, Tafeln bis MAXW hoch
    let boards = [], board = null, x = 0, y = 0, rowH = 0;
    for (const c of cells) {
      const cw = Math.min(c.crop.w, MAXW - 2 * PAD);
      if (!board || x + cw + PAD > MAXW) { y += rowH + PAD; x = PAD; rowH = 0; }
      if (!board || y + c.crop.h + PAD > MAXW) { board = { cells: [], w: 0, h: 0 }; boards.push(board); x = PAD; y = PAD; rowH = 0; }
      c.bx = x; c.by = y;
      board.cells.push(c);
      x += cw + PAD; rowH = Math.max(rowH, c.crop.h);
      board.w = Math.max(board.w, x); board.h = Math.max(board.h, y + rowH + PAD);
    }
    for (const b of boards) {
      const img = { w: b.w, h: b.h, data: new Uint8Array(b.w * b.h * 3).fill(128) };
      for (const c of b.cells) {
        const cw = Math.min(c.crop.w, b.w - c.bx);
        for (let yy = 0; yy < c.crop.h; yy++) img.data.set(c.crop.data.subarray(yy * c.crop.w * 3, (yy * c.crop.w + cw) * 3), ((c.by + yy) * b.w + c.bx) * 3);
      }
      const lines = await engine.ocr(img);
      for (const l of lines) {
        const mx = l.box.reduce((a, p) => a + p[0], 0) / 4, my = l.box.reduce((a, p) => a + p[1], 0) / 4;
        const c = b.cells.find((q) => mx >= q.bx && mx < q.bx + q.crop.w && my >= q.by && my < q.by + q.crop.h);
        if (!c) continue;
        out[cells.indexOf(c)].push({ text: l.text, score: l.score, box: l.box.map(([px, py]) => [c.r.x0 + (px - c.bx) / c.k, c.r.y0 + (py - c.by) / c.k]) });
      }
    }
    return out;
  }

  /** Schild je Stadt ('i,j') und Stronghold ('sc,r') aus den gelesenen Ausschnitten: Map → { tag, known, full, text } (fehlt = nichts gelesen). */
  function cityLabels(regions, regionLines, tags = DEFAULT_TAGS) {
    const map = new Map();
    regions.forEach((r, k) => {
      const lines = (regionLines?.[k] || []).slice().sort((a, b) => Math.min(...a.box.map((p) => p[0])) - Math.min(...b.box.map((p) => p[0])));
      const want = r.t === 's' ? SH_TYPE : cityType(r.i, r.j);
      const cands = [];
      for (const l of lines) { const p = parseLabel(l.text, tags); if (p) cands.push({ p, text: l.text }); }
      // Kuerzel und Name als getrennte Zeilen gelesen: zusammen versuchen (ohne die Stufe im Wappen davor)
      const joined = lines.map((l) => l.text).filter((t) => !/^\d{1,2}$/.test(t.trim())).join('');
      if (joined) { const p = parseLabel(joined, tags); if (p) cands.push({ p, text: joined }); }
      const best = cands.find((c) => c.p.type === want && c.p.tag) || cands.find((c) => c.p.type === want) || (want !== SH_TYPE && cands.find((c) => c.p.tag && c.p.type !== SH_TYPE));
      if (best) map.set((r.t || '') + r.i + ',' + r.j, { tag: best.p.tag, known: best.p.known, full: best.p.full, text: best.text });
    });
    return map;
  }

  // ── Zusammenfuehren ──
  const FREE_SAT = 0.47;   // darunter: Gelaende (frei)
  const SAND_SAT = 0.68;   // Sandtoene (Farbton 15–60°) bis hierhin frei: roetlicher Sand um die Pyramide, im Video
                           // noch kraeftiger; Allianzen in diesem Farbbereich (ZpA, NxU2) liegen ueber 0,85
  const SAME_COLOR = 9;    // Lab-Abstand: gleiche Allianzfarbe (Messstreuung ~1–3; IvX/NxU1 liegen 14 auseinander)
  const UNNAMED_COLOR = 4.5; // Farben ohne Kuerzel (kleine Allianzen am Rand) liegen dichter: xq2 oben links und das Gruen
                           // unten links nur 7 auseinander (Aufnahme 30.12.2026), Streuung in einer Aufnahme bis 3
  const NAMED_COLOR = 20;  // vom Nutzer benannte Farbe: Screenshot und Video weichen voneinander ab

  function hue([r, g, b]) {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (!d) return 0;
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  }
  /** Gelaende (freie Kachel): wenig gesaettigt oder Sandton. */
  function isTerrain(color) {
    if (color.sat < FREE_SAT) return true;
    const h = hue(color.rgb);
    return h >= 15 && h <= 60 && color.sat < SAND_SAT;
  }

  /** Farbe einer Kachel aus ihren Messpunkten: { rgb, lab, sat, spread } (Median, Streuung in Lab). */
  function tileColor(points) {
    const med = (k) => { const a = points.map((p) => p.rgb[k]).sort((x, y) => x - y); return a[a.length >> 1]; };
    const rgb = [med(0), med(1), med(2)];
    const lab = srgbToLab(...rgb);
    const agree = points.filter((p) => labDist(srgbToLab(...p.rgb), lab) < SAME_COLOR).length;
    return { rgb, lab, sat: saturation(rgb), agree, n: points.length };
  }

  /**
   * Alle ausgewerteten Bilder zusammenfuehren. names = { 'farbe-hex': 'Name' } (vom Nutzer benannte Farben,
   * Schluessel = hex der Farbgruppe). Ein Name gilt nur fuer die eine Farbe der Aufnahme, die am naechsten liegt. Liefert { tiles: [{t, a, b, owner, source, color, votes}], palette, unknown }.
   * owner: '' = frei, Kuerzel = Allianz, '?n' = unbekannte Farbe n.
   */
  function merge(frames, names = {}) {
    const obs = new Map(); // 's3,4' → [{ color, label }]
    const add = (key, o) => { if (!obs.has(key)) obs.set(key, []); obs.get(key).push(o); };
    for (const f of frames) {
      if (!f || !f.ok) continue;
      for (const c of f.cities) add('c' + c.i + ',' + c.j, { color: tileColor(c.points), label: c.label });
      for (const s of f.strongholds) add('s' + s.c + ',' + s.r, { color: tileColor(s.points), label: s.label || null });
    }
    // Farben der Allianzen aus den Kuerzeln (nur eindeutig gefaerbte Staedte)
    const palette = []; // { tag, lab, rgb, n }
    const learn = (tag, color) => {
      const p = palette.find((q) => q.tag === tag && labDist(q.lab, color.lab) < SAME_COLOR);
      if (p) { p.n++; p.lab = p.lab.map((v, k) => v + (color.lab[k] - v) / p.n); p.rgb = p.rgb.map((v, k) => v + (color.rgb[k] - v) / p.n); }
      else palette.push({ tag, lab: color.lab.slice(), rgb: color.rgb.slice(), n: 1 });
    };
    for (const list of obs.values()) {
      for (const o of list) {
        if (o.label?.tag && o.label.known !== false && !isTerrain(o.color) && o.color.agree >= Math.min(3, o.color.n)) learn(o.label.tag, o.color);
      }
    }
    // Farben ohne Kuerzel in dieser Aufnahme
    const groups = []; // { lab, rgb, n }
    for (const list of obs.values()) {
      for (const { color } of list) {
        if (isTerrain(color) || color.agree < Math.min(3, color.n) || palette.some((p) => labDist(p.lab, color.lab) < SAME_COLOR)) continue;
        const g = groups.find((q) => labDist(q.lab, color.lab) < UNNAMED_COLOR);
        if (g) g.n++; else groups.push({ lab: color.lab, rgb: color.rgb, n: 1 });
      }
    }
    // Vom Nutzer benannte Farben (gespeichert) dazu, wenn das Kuerzel nicht schon mit derselben Farbe da ist
    const wanted = [];
    for (const [hx, tag] of Object.entries(names || {})) {
      const m = /^#?([0-9a-f]{6})$/i.exec(hx);
      if (!m || !tag) continue;
      const rgb = [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16));
      const lab = srgbToLab(...rgb);
      if (palette.some((p) => p.tag === tag || labDist(p.lab, lab) < SAME_COLOR)) continue;
      for (const g of groups) { const d = labDist(g.lab, lab); if (d < NAMED_COLOR) wanted.push({ g, tag, d }); }
    }
    // naechste Paare zuerst, jede Farbe und jeder Name nur einmal
    wanted.sort((x, y) => x.d - y.d);
    for (const { g, tag } of wanted) {
      if (g.used || palette.some((p) => p.tag === tag)) continue;
      g.used = true;
      palette.push({ tag, lab: g.lab.slice(), rgb: g.rgb.slice(), n: 0, named: true });
    }
    // Eine Allianz hat genau eine Farbe: weitere Farben unter demselben Kuerzel sind falsch gelesene Schilder
    // (z. B. „NxU1“ auf einer gelben NxU2-Stadt). Gleiche Farbe fuer zwei Kuerzel: das haeufigere gilt.
    palette.sort((a, b) => b.n - a.n);
    for (let k = palette.length - 1; k >= 0; k--) {
      if (palette.findIndex((p) => p.tag === palette[k].tag) < k) palette.splice(k, 1);
    }
    const unknown = []; // { id, lab, rgb, n }
    const classify = (color) => {
      if (isTerrain(color)) return { owner: '', dist: 0 };
      let best = null;
      for (const p of palette) { const d = labDist(p.lab, color.lab); if (!best || d < best.d) best = { p, d }; }
      if (best && best.d < (best.p.named ? UNNAMED_COLOR : SAME_COLOR)) return { owner: best.p.tag, dist: best.d };
      let u = unknown.find((q) => labDist(q.lab, color.lab) < UNNAMED_COLOR);
      if (!u) { u = { id: '?' + (unknown.length + 1), lab: color.lab.slice(), rgb: color.rgb.slice(), n: 0 }; unknown.push(u); }
      u.n++;
      return { owner: u.id, dist: labDist(u.lab, color.lab) };
    };
    const tiles = [];
    for (const [key, list] of obs) {
      const t = key[0];
      const [a, b] = key.slice(1).split(',').map(Number);
      if (t === 'c' && isSpecial(a, b)) continue;
      const votes = new Map();
      let source = 'color';
      for (const o of list) {
        let owner;
        const solid = !isTerrain(o.color) && o.color.agree >= Math.min(3, o.color.n);
        if (o.label && o.label.tag && o.label.known) {
          owner = o.label.tag;
          source = 'label';
          // Farbe gehoert eindeutig einer anderen bekannten Allianz: Kuerzel falsch gelesen
          if (solid) {
            const c = classify(o.color).owner;
            if (c && !c.startsWith('?') && c !== owner && !palette.some((p) => p.tag === owner && labDist(p.lab, o.color.lab) < SAME_COLOR)) owner = c;
          }
        }
        else if (o.label && o.label.tag) {
          // unbekanntes Kuerzel: Farbe entscheidet, sonst der gelesene Text
          const c = !isTerrain(o.color) ? classify(o.color).owner : '';
          owner = c && !c.startsWith('?') ? c : o.label.tag;
          source = 'label';
        } else if (o.label && isTerrain(o.color)) { owner = ''; source = 'label'; }
        else {
          if (o.color.agree < Math.min(3, o.color.n)) continue; // Messpunkte uneinig (Hinweis, Figur …)
          owner = classify(o.color).owner;
        }
        votes.set(owner, (votes.get(owner) || 0) + 1);
      }
      if (!votes.size) continue;
      const ranked = [...votes.entries()].sort((x, y) => y[1] - x[1]);
      const total = ranked.reduce((s, v) => s + v[1], 0);
      const color = tileColor(list.map((o) => ({ rgb: o.color.rgb })));
      tiles.push({ t, a, b, owner: ranked[0][0], votes: ranked, sure: ranked[0][1] / total >= 0.75, source, color: hex(color.rgb) });
    }
    tiles.sort((x, y) => (x.t === y.t ? (x.b - y.b) || (x.a - y.a) : x.t < y.t ? -1 : 1));
    return { tiles, palette: palette.map((p) => ({ tag: p.tag, color: hex(p.rgb), n: p.n, named: !!p.named })), unknown: unknown.filter((u) => tiles.some((t) => t.owner === u.id)).map((u) => ({ id: u.id, color: hex(u.rgb), n: u.n })) };
  }

  const MAX_HOLD = 8; // hoechstens 8 Strongholds und 8 Staedte je Allianz (Spielregel)
  const AREA_GAP = 2; // Kacheln mit hoechstens so viel Abstand gehoeren zum selben Gebiet

  /**
   * Gleiche Farbe fuer zwei Allianzen: Haelt ein Kuerzel mehr als erlaubt und liegt es in getrennten Gebieten, kann nur
   * das groesste zu ihm gehoeren. Liefert die uebrigen Gebiete [{ tag, key, tiles }] (tiles = Eintraege aus merge().tiles).
   */
  function splitAreas(tiles) {
    const byTag = new Map();
    for (const t of tiles) {
      if (!t.owner || t.owner.startsWith('?')) continue;
      if (!byTag.has(t.owner)) byTag.set(t.owner, []);
      byTag.get(t.owner).push(t);
    }
    const pos = (t) => (t.t === 's' ? [t.a, t.b] : [t.a - 0.5, t.b - 0.5]);
    const out = [];
    for (const [tag, list] of byTag) {
      if (['s', 'c'].every((k) => list.filter((t) => t.t === k).length <= MAX_HOLD)) continue;
      const rest = new Set(list);
      const areas = [];
      while (rest.size) {
        const first = rest.values().next().value;
        rest.delete(first);
        const area = [first];
        for (const t of area) {
          const [x, y] = pos(t);
          for (const o of [...rest]) {
            const [ox, oy] = pos(o);
            if (Math.max(Math.abs(ox - x), Math.abs(oy - y)) <= AREA_GAP) { rest.delete(o); area.push(o); }
          }
        }
        areas.push(area);
      }
      areas.sort((x, y) => y.length - x.length);
      for (const area of areas.slice(1)) out.push({ tag, key: tag + '@' + area[0].t + area[0].a + ',' + area[0].b, tiles: area });
    }
    return out;
  }

  /** Kamera einer Sitzung aus den einzelnen Bildern (Median), damit Bilder mit wenig Schildern sicherer liegen. */
  function sessionCamera(frames) {
    const ok = frames.filter((f) => f && f.ok && f.camera);
    if (ok.length < 2) return null;
    const med = (k) => { const a = ok.map((f) => f.camera[k]).sort((x, y) => x - y); return a[a.length >> 1]; };
    return { s0: med('s0'), beta: med('beta'), kappa: med('kappa') };
  }

  return {
    N, CAPITOL, CENTER_EXTRA, SPECIAL, LEVEL_NAMES, SPECIAL_NAMES, DEFAULT_TAGS,
    cityLevel, cityType, isSpecial, parseLabel, matchTag, tagKey,
    analyzeFrame, merge, splitAreas, MAX_HOLD, sessionCamera, srgbToLab, hex, labelRegions, ocrRegions, cityLabels,
  };
});
