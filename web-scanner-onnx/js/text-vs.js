/*
 * VS-Rangliste aus reinem Text (ohne Positionen) lesen, z. B. aus dem iOS-Kurzbefehl
 * „Text aus Bild extrahieren“ (Apple Vision). Gegenstueck zu groupVsRows() in scanner-pipeline.js,
 * das die Zeilen ueber ihre Position zuordnet. Hier gibt es nur die Reihenfolge der Textzeilen.
 *
 * Layout je Platz (ParserConfig.VS_RANG): Name, darunter "[NxU1] Nexus United 1", rechts die Punkte.
 * Ob Apple die Punkte zwischen Name und Allianz-Zeile einreiht (zeilenweise) oder alle Punkte als
 * Block hinter den Namen (spaltenweise), ist offen. Der Parser kann beides:
 *   1. gleich viele Punkte wie Plaetze → der Reihe nach zuordnen
 *   2. sonst je Platz die Punkte zwischen seinem Anfang und dem naechsten Platz
 *   3. sonst nur volle Plaetze (Name + Allianz) bzw. vom Ende her zuordnen, alles als unsicher
 * Bilder trennt der Kurzbefehl mit einer Zeile aus "---" (oder "===", "###").
 *
 * Funktioniert im Browser (window.LwTextVs) und in Node (require).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LwTextVs = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const BLOCK_SEP_RE = /^\s*(?:-{3,}|={3,}|#{3,}).*$/;
  // Kopf und Fuss der Seite: nie ein Name
  // "Punkte" steht mit Info-Symbol im Kopf, OCR liest es als "Punktei" oder "Punkte (i)"
  const NOISE_RE = /^(?:-?rang|tagesrang|wochen[\s-]*rang|kommandant|punkte\s*\(?[iIl1ⓘ!]?\)?|deine\s+a\S*|allianz[\s-]*duell|rangliste|i|info)$/i;
  const DAY_TOKEN_RE = new RegExp(`^(?:${DAYS.join('|')})$`, 'i');
  // Punkte mit Tausender-Trennern ("17.909.136", "9,854,667", "1 200 000"); OCR liest 0 manchmal als O
  const SEP_NUMBER = '[0-9OoIl]{1,3}(?:[.,   ][0-9OoIl]{3})+';
  const POINTS_LINE_RE = new RegExp(`^${SEP_NUMBER}$`);
  const TRAILING_POINTS_RE = new RegExp(`^(.*?\\S)\\s+(${SEP_NUMBER})$`);
  const PLAIN_BIG_RE = /^[0-9]{4,12}$/;
  const SMALL_RE = /^[0-9]{1,3}$/;
  // Allianz-Zeile: "[NxU1] Nexus United 1", "[NXU2]Nexus", OCR liest Klammern auch als ( | { l
  const TAG_RE = /^[\[(|{lI]\s*([A-Za-z0-9]{2,5})\s*[\])|}lI1]/;
  const TAG_START_RE = /^[\[({]/;
  const LATE_TAG_RE = /^.{0,6}\[\s*([A-Za-z0-9]{2,5})\s*\]/;
  // Kuerzel ohne oeffnende Klammer ("Tow] Titans of War")
  const OPEN_MISSING_TAG_RE = /^([A-Za-z0-9]{2,5})\]\s*\S/;
  // Buchstaben (auch Kyrillisch, Chinesisch …) und Ziffern zaehlen: "=", ">" oder "iy" aus dem Avatar sind kein Name
  const alnumCount = (s) => (String(s).match(/[\p{L}\p{N}]/gu) || []).length;

  const toNumber = (s) => {
    const fixed = String(s).replace(/[Oo]/g, '0').replace(/[Il]/g, '1').replace(/[^0-9]/g, '');
    return fixed ? parseInt(fixed, 10) : null;
  };

  /** Eine Textzeile in Bausteine zerlegen: name | tag | points | small | noise */
  function classifyLine(raw) {
    // Raender aus Rahmen und Avataren ("| [NxU1] …", "= Me", "MelOnhead >") abschneiden
    let line = raw.replace(/\s+/g, ' ').trim().replace(/^[|=>&,;:•·]+\s*/, '').replace(/\s*[|=>&,;:•·]+$/, '');
    if (!line) return [];
    if (NOISE_RE.test(line)) return [{ kind: 'noise', text: line }];
    const words = line.split(' ');
    if (words.every((w) => DAY_TOKEN_RE.test(w))) return words.map((w) => ({ kind: 'day', text: w }));
    if (POINTS_LINE_RE.test(line)) return [{ kind: 'points', value: toNumber(line), text: line }];
    if (PLAIN_BIG_RE.test(line)) return [{ kind: 'points', value: toNumber(line), text: line }];
    if (SMALL_RE.test(line)) return [{ kind: 'small', value: parseInt(line, 10), text: line }];

    const out = [];
    let trailing = null;
    const tm = line.match(TRAILING_POINTS_RE);
    if (tm) { line = tm[1]; trailing = { kind: 'points', value: toNumber(tm[2]), text: tm[2] }; }

    // Kuerzel in eckigen Klammern auch nach ein paar Zeichen Muell ("i to [NxU1]Nexus United 1")
    const late = line.match(LATE_TAG_RE) || line.match(OPEN_MISSING_TAG_RE);
    if (TAG_START_RE.test(line) || late) {
      const m = line.match(TAG_RE) || late;
      out.push({ kind: 'tag', tag: m ? m[1] : null, text: line });
    } else if (alnumCount(line) < 2) {
      out.push({ kind: 'noise', text: line });
    } else {
      // Platznummer vor dem Namen ("4 CPU4n6") abtrennen, aber nur, wenn danach noch ein Name kommt
      const rm = line.match(/^([0-9]{1,3})\s+(\S.*)$/);
      if (rm && !/^[0-9\s.,]+$/.test(rm[2])) {
        out.push({ kind: 'small', value: parseInt(rm[1], 10), text: rm[1] });
        line = rm[2];
      }
      if (NOISE_RE.test(line)) out.push({ kind: 'noise', text: line });
      else out.push({ kind: 'name', text: line });
    }
    if (trailing) out.push(trailing);
    return out;
  }

  /** Plaetze bilden: Name + folgende Allianz-Zeile; Allianz ohne Name (oben angeschnitten); Name ohne Allianz. */
  function buildUnits(items) {
    const units = [];
    let cur = null;
    items.forEach((it, idx) => {
      if (it.kind === 'name') {
        // Kurzes Bruchstueck direkt nach einem Namen (noch ohne Allianz-Zeile) gehoert zum Avatar
        if (cur && cur.name && cur.tag === undefined && !cur.hasPoints && alnumCount(it.text) < 3 && alnumCount(cur.name) >= 3) return;
        cur = { start: idx, name: it.text, tag: undefined, tagText: null };
        units.push(cur);
      } else if (it.kind === 'tag') {
        if (cur && cur.tag === undefined) {
          cur.tag = it.tag; cur.tagText = it.text; cur.tagIdx = idx;
        } else {
          cur = { start: idx, name: null, tag: it.tag, tagText: it.text, tagIdx: idx };
          units.push(cur);
        }
      } else if (it.kind === 'points' && cur) {
        cur.hasPoints = true;
      }
    });
    return units;
  }

  /** Ein Bild (Textblock) auswerten. */
  function parseBlock(text) {
    const lines = text.split(/\r?\n/);
    const items = lines.flatMap(classifyLine);
    const dayCount = items.filter((i) => i.kind === 'day').length;
    // Kopf ueberspringen: alles bis einschliesslich "Punkte"/"Kommandant" (falls vorhanden)
    // Kopf ueberspringen: alles bis zum Spaltenkopf "Kommandant" (sonst "Punkte"), z. B. Systemmeldungen oben.
    // Nur der erste Treffer: bei spaltenweiser Reihenfolge kommt "Punkte" erst nach allen Namen.
    const headIdx = (re) => items.findIndex((it) => it.kind === 'noise' && re.test(it.text));
    const head = headIdx(/kommandant/i) >= 0 ? headIdx(/kommandant/i) : headIdx(/punkte/i);
    const first = head >= 0 ? head + 1 : 0;
    const body = items.slice(first).filter((i) => i.kind !== 'noise' && i.kind !== 'day');
    const units = buildUnits(body);
    const warnings = [];

    // Platznummern: aufsteigende Kette kleiner Zahlen (4, 5, 6 …) – keine Punkte
    const smalls = body.filter((i) => i.kind === 'small');
    let last = null;
    for (const s of smalls) {
      const next = smalls.find((o) => o !== s && o.value === s.value + 1);
      if ((last !== null && s.value === last + 1) || (last === null && next)) { s.rank = true; last = s.value; }
    }

    const points = body.filter((i) => i.kind === 'points');
    const pointIdx = body.map((it, i) => (it.kind === 'points' ? i : -1)).filter((i) => i >= 0);
    // Ende eines Platzes: seine Allianz-Zeile, ohne sie das Element vor dem naechsten Platz.
    // Abschnitt eines Platzes: nach dem Ende des vorigen bis zu seinem eigenen Ende (Name, Punkte, Allianz).
    units.forEach((u, k) => { u.end = u.tagIdx ?? (k + 1 < units.length ? units[k + 1].start - 1 : body.length - 1); });
    const segment = (k) => [k === 0 ? 0 : units[k - 1].end + 1, k + 1 === units.length ? body.length - 1 : units[k].end];
    let method;

    // je Platz die Punkte in seinem Abschnitt
    let positional = units.length > 0;
    const found = units.map((u, k) => {
      const [a, b] = segment(k);
      // Punkte vor dem Namen gehoeren zu einem Platz, dessen Name und Allianz-Zeile nicht lesbar waren
      const inSeg = pointIdx.filter((i) => i >= (u.name ? Math.max(a, u.start) : a) && i <= b);
      if (inSeg.length > 1) positional = false;
      return inSeg.length === 1 ? body[inSeg[0]].value : null;
    });
    if (positional) {
      units.forEach((u, k) => {
        u.points = found[k];
        if (u.points === null && u.name && u.tag !== undefined) {
          // kein grosser Wert: kleine Zahl im Abschnitt, die keine Platznummer ist (z. B. "0" Punkte)
          const [a, b] = segment(k);
          const small = body.slice(a, b + 1).find((i) => i.kind === 'small' && !i.rank);
          if (small) { u.points = small.value; u.unsure = 'kleiner Wert'; }
        }
      });
      method = 'abschnitt';
    } else {
      // Punkte als eigener Block (spaltenweise): der Reihe nach. Angeschnittene Plaetze oben (nur Allianz)
      // bzw. unten (nur Name) haben ihre Punkte mal im Bild, mal nicht: die Auswahl nehmen, deren Anzahl passt.
      const topCut = (u) => !u.name;
      const bottomCut = (u) => u.tag === undefined;
      const choices = [
        units,
        units.filter((u) => !topCut(u)),
        units.filter((u) => !bottomCut(u)),
        units.filter((u) => !topCut(u) && !bottomCut(u)),
      ];
      const fitting = choices.filter((c) => c.length === points.length);
      const distinct = new Set(fitting.map((c) => c.map((u) => u.start).join(',')));
      if (fitting.length) {
        fitting[0].forEach((u, k) => {
          u.points = points[k].value;
          // Fehlt links ein ganzer Platz (Name und Allianz nicht gelesen), verrutscht alles darunter,
          // ohne dass es auffaellt. Deshalb bei Punkten als Block immer pruefen lassen.
          u.unsure = distinct.size > 1 ? 'Zuordnung nicht eindeutig' : 'Punkte als Block gelesen';
        });
        method = 'reihe';
        warnings.push('Die Punkte stehen im Text als eigener Block: Zuordnung bitte prüfen');
      } else {
        // vom Ende her: die eigene Zeile unten ist immer vollstaendig
        const n = Math.min(points.length, units.length);
        for (let k = 0; k < n; k++) {
          units[units.length - 1 - k].points = points[points.length - 1 - k].value;
          units[units.length - 1 - k].unsure = 'Anzahl Namen/Punkte passt nicht';
        }
        method = 'ende';
        warnings.push(`${units.length} Plätze, aber ${points.length} Punktwerte – Zuordnung bitte prüfen`);
      }
    }

    const rows = [];
    let cut = 0;
    for (const u of units) {
      if (!u.name) { cut++; continue; } // oben angeschnitten: Name fehlt
      if (u.points === undefined || u.points === null) {
        if (u.tag === undefined) { cut++; continue; } // unten angeschnitten
        rows.push({ name: u.name, tag: u.tag ?? null, points: null, unsure: 'keine Punkte gefunden' });
        continue;
      }
      rows.push({
        name: u.name,
        tag: u.tag === undefined ? null : u.tag,
        points: u.points,
        unsure: u.unsure || (u.tag === undefined ? 'Allianz nicht lesbar' : null),
      });
    }
    return { type: dayCount >= 3 ? 'VS_DAY' : 'VS_WEEK', rows, cut, method, warnings };
  }

  /** Ganzer Text vom Kurzbefehl (mehrere Bilder). */
  function parse(text) {
    const blocks = [];
    let cur = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      if (BLOCK_SEP_RE.test(line)) { if (cur.length) blocks.push(cur.join('\n')); cur = []; } else cur.push(line);
    }
    if (cur.join('').trim()) blocks.push(cur.join('\n'));
    return blocks.map(parseBlock);
  }

  /**
   * Plaetze aller Bilder zusammenfuehren: je Name (Gross/Klein und Leerzeichen egal) der hoechste Wert.
   * Unsicher nur, wenn der Platz in keinem Bild sicher gelesen wurde.
   */
  function merge(blocks) {
    const byKey = new Map();
    for (const b of blocks) {
      for (const r of b.rows) {
        const key = r.name.toLowerCase().replace(/\s+/g, '');
        const old = byKey.get(key);
        if (!old) { byKey.set(key, { ...r, seen: 1 }); continue; }
        old.seen++;
        if ((r.points ?? -1) > (old.points ?? -1)) { old.points = r.points; old.name = r.name; }
        if (!r.unsure) old.unsure = null;
        if (!old.tag && r.tag) old.tag = r.tag;
      }
    }
    return [...byKey.values()].sort((a, b) => (b.points ?? -1) - (a.points ?? -1));
  }

  return { parse, parseBlock, merge, classifyLine, DAYS };
});
