<?php
declare(strict_types=1);

// ─── Season-Plaene (S7 Plan, Seite /s7/plan) ─────────────────────────────────────────────────────
// Startstand aus Dateien in api/data/s7/ (per api/data/.htaccess nicht direkt abrufbar):
//   *.json: { "<allianz>": { "title", "base_image", "crop", "model": { "days": [ … ] } } } – erzeugt von
//           s7/tools/export_plan.py. Statt eines Plans darf auch eine Liste stehen. Allianz Gross/Klein egal.
//   map.json: Raster der Karte (Kachel-Mittelpunkte, Tempel/Handelsposten, Gesamtkarte full-karte.jpg) und die
//             Endposition je Allianz (goal, Bild ziel-karte.jpg, nur R4/R5).
// Aendern: R4/R5 im Editor der App (pages/s7-editor.js). Jede Speicherung ist eine neue Zeile in
// s7_plan_versions; die neueste gilt, „Rueckgaengig“ loescht sie wieder. Neue Plaene aus der App ("app-…")
// liegen nur in der Datenbank und nutzen die Gesamtkarte.
//
// Modell eines Tages: { date, takes: [[c,r]], cities: [[i,j]], release: [{ t: [c,r], to }], drops: [[i,j]],
//   drops_to: { "i,j": Name } (optional: wer eine zurueckgegebene Stadt bekommt, fehlt = frei) }
//   Dieselbe Kachel am selben Tag in takes UND release (bzw. cities UND drops) = „gleich wieder abgeben“: kurz
//   einnehmen und sofort aufgeben (seasonQuick). Zaehlt als Einnahme des Tages, nicht zum Bestand am Tagesende.
//   c/r = Stronghold-Raster 0..12, i/j = Stadt-Raster 1..12 (zwischen den Strongholds).
// Daraus rechnet der Server Nummern, Stufen (Ring: Rand = L1), Positionen, Zusammenfassung und Warnungen.
//
// Sichtbarkeit: jede Allianz sieht nur ihre eigenen Plaene. R4/R5 (auch Ehren-R4, Betreiber) bekommen alle
// Tage, das Modell und das Raster, alle anderen Mitglieder nur den heutigen Eintrag (sonst den naechsten).

const SEASON_PLAN_DIR = __DIR__ . '/../data/s7';
const SEASON_PLAN_TZ = 'Europe/Berlin';
const SEASON_BASE_HOLD = 6;   // Strongholds ohne Staedte, + 1 je Stadt; nur ohne feste Grenze (map.json hold_max)
const SEASON_MAX_CITIES = 8;
const SEASON_MAX_TAKES = 2; // hoechstens 2 Strongholds und 2 Staedte am Tag einnehmen (Spielregel)
// Wieder einnehmen (Antwort des Spiel-Supports vom 23.12.2026): eine aufgegebene Stadt erst 120 Stunden nach dem Aufgeben
// (das dauert selbst 1 Stunde). Strongholds haben keine Sperre, nur ihr Schutz nach einem Kampf (bis zu 36 Stunden)
// laeuft weiter. Aufgeben startet nirgends einen neuen Schutz.
const SEASON_CITY_RETAKE_DAYS = 5;
// Schutzzeit einer Stadt: 7 Tage ab der Einnahme, Ende um 15:00. Laeuft weiter, egal wann sie aufgegeben wird; erst danach
// kann die naechste Allianz sie nehmen (Leitung 30.12.2026, an acht Spiel-Timern geprueft).
const SEASON_CITY_GUARD_DAYS = 7;
const SEASON_CITY_GUARD_TIME = '15:00';
const SEASON_SH_SHIELD_DAYS = 2; // 36 Stunden ab der Einnahme am Abend: am uebernaechsten Tag sicher vorbei
const SEASON_RESI_TOLERANCE = 500; // so weit unter dem benoetigten Wert gilt eine Stufe schon als machbar
const SEASON_WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** Text auf $n Zeichen kuerzen (UTF-8, ohne mbstring). */
function seasonCut(string $s, int $start, int $n): string {
    return implode('', array_slice(preg_split('//u', $s, -1, PREG_SPLIT_NO_EMPTY) ?: [], $start, $n));
}

// ── Karte ──
function seasonMap(): array {
    static $map = null;
    if ($map === null) {
        $map = json_decode((string)@file_get_contents(SEASON_PLAN_DIR . '/map.json'), true) ?: [];
    }
    return $map;
}

/** Ende der Schutz-Phase einer Stadtstufe ('YYYY-MM-DD HH:MM', Europe/Berlin) aus map.json, sonst null (L1: frei). */
function seasonCityUnlock(int $level): ?string {
    $v = seasonMap()['city_unlock'][(string)$level] ?? null;
    return is_string($v) && preg_match('/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/', $v) ? $v : null;
}

/** Hoechstzahl Strongholds an einem Tag: vor map.json hold_max.until fest hold_max.max (S7: 8, egal wie viele Staedte), sonst 6 + 1 je Stadt. */
function seasonHoldCap(string $date, int $cities): int {
    $cap = SEASON_BASE_HOLD + $cities;
    $h = seasonMap()['hold_max'] ?? null;
    if (is_array($h) && is_string($h['until'] ?? null) && $date < $h['until']) $cap = (int)($h['max'] ?? $cap);
    return $cap;
}

function seasonShLevel(int $c, int $r): int { return min($c, $r, 12 - $c, 12 - $r) + 1; }
function seasonCityLevel(int $i, int $j): int { return min($i, $j, 13 - $i, 13 - $j); }

function seasonIsSpecialCity(int $i, int $j): bool {
    foreach ((array)(seasonMap()['special_cities'] ?? []) as $s) {
        if ((int)$s[0] === $i && (int)$s[1] === $j) return true;
    }
    return false;
}

/** Position (Anteil 0..1) eines Punkts der 1820er-Skala im Ausschnitt $crop (Pixel des Originalbilds). */
function seasonPos(array $crop, float $px, float $py): array {
    $k = (float)(seasonMap()['k'] ?? 1);
    $cw = max(1, $crop[2] - $crop[0]);
    $ch = max(1, $crop[3] - $crop[1]);
    return ['x' => round(($px * $k - $crop[0]) / $cw, 4), 'y' => round(($py * $k - $crop[1]) / $ch, 4)];
}
function seasonShPos(array $crop, int $c, int $r): array {
    $m = seasonMap();
    return seasonPos($crop, (float)$m['sx'][$c], (float)$m['sy'][$r]);
}
function seasonCityPos(array $crop, int $i, int $j): array {
    $m = seasonMap();
    return seasonPos($crop, (float)$m['cx'][$i - 1], (float)$m['cx'][$j - 1]);
}

/** Spielkoordinaten (map.json game_xy) eines Stronghold-Rasterpunkts; Stadt (i,j) = (i - 0.5, j - 0.5). */
function seasonGameXY(float $c, float $r): ?array {
    $g = seasonMap()['game_xy'] ?? null;
    if (!is_array($g['x'] ?? null) || !is_array($g['y'] ?? null)) return null;
    return [(int)round($g['x'][0] + $g['x'][1] * $c), (int)round($g['y'][0] + $g['y'][1] * $r)];
}

/** Achsen fuer die Karte: Position (0..1 im Ausschnitt) und Spielkoordinate jeder Stronghold-Spalte und -Zeile. */
function seasonAxes(array $crop): ?array {
    if (seasonGameXY(0, 0) === null) return null;
    $x = []; $y = [];
    for ($n = 0; $n <= 12; $n++) {
        $x[] = [seasonShPos($crop, $n, 0)['x'], seasonGameXY($n, 0)[0]];
        $y[] = [seasonShPos($crop, 0, $n)['y'], seasonGameXY(0, $n)[1]];
    }
    return ['x' => $x, 'y' => $y];
}

/** Groesse der Markierungen als Anteil der Bildbreite (Stronghold 304x156, Stadt 184 Pixel im Original). */
function seasonMarker(array $crop): array {
    $cw = max(1, $crop[2] - $crop[0]);
    return ['sh_w' => round(304 / $cw, 4), 'sh_h' => round(156 / $cw, 4), 'city' => round(184 / $cw, 4)];
}

/**
 * Ausschnitt um das Routengebiet: alle Kacheln des Plans plus ringsum ein Stronghold und eine Stadt, hoechstens
 * die Gesamtkarte. Waechst mit dem Plan mit (im Editor sofort: s7EdFitView in pages/s7-editor.js, gleicher Rand).
 * null ohne Kacheln oder ohne Gesamtkarte.
 */
const SEASON_ROUTE_MARGIN = 1.85; // in Kachel-Abstaenden (140 der 1820er-Skala) ab der Kachelmitte
function seasonRouteCrop(array $model): ?array {
    $m = seasonMap();
    $full = $m['full']['crop'] ?? null;
    if (!is_array($full)) return null;
    $xs = []; $ys = [];
    foreach ($model['days'] ?? [] as $d) {
        foreach ([...($d['takes'] ?? []), ...array_column($d['release'] ?? [], 't')] as $t) { $xs[] = $m['sx'][$t[0]]; $ys[] = $m['sy'][$t[1]]; }
        foreach ([...($d['cities'] ?? []), ...($d['drops'] ?? [])] as $c) { $xs[] = $m['cx'][$c[0] - 1]; $ys[] = $m['cx'][$c[1] - 1]; }
    }
    if (!$xs) return null;
    $k = (float)($m['k'] ?? 1);
    $pad = SEASON_ROUTE_MARGIN * 140;
    return [
        max((int)$full[0], (int)round((min($xs) - $pad) * $k)), max((int)$full[1], (int)round((min($ys) - $pad) * $k)),
        min((int)$full[2], (int)round((max($xs) + $pad) * $k)), min((int)$full[3], (int)round((max($ys) + $pad) * $k)),
    ];
}

/** Lage des Ausschnitts in der Gesamtkarte (full-karte.jpg) als Anteile: [x, y, Breite, Hoehe]. */
function seasonView(array $crop): ?array {
    $f = seasonMap()['full']['crop'] ?? null;
    if (!is_array($f)) return null;
    $w = max(1, $f[2] - $f[0]); $h = max(1, $f[3] - $f[1]);
    return [round(($crop[0] - $f[0]) / $w, 5), round(($crop[1] - $f[1]) / $h, 5),
        round(($crop[2] - $crop[0]) / $w, 5), round(($crop[3] - $crop[1]) / $h, 5)];
}

/** Alle Kacheln im Ausschnitt (fuer den Editor): [{t:'s'|'c', a, b, level, x, y}]. */
function seasonCells(array $crop): array {
    $out = [];
    $in = static fn(array $p) => $p['x'] > 0.005 && $p['x'] < 0.995 && $p['y'] > 0.005 && $p['y'] < 0.995;
    $cap = seasonMap()['capitol'] ?? [6, 6];
    for ($c = 0; $c <= 12; $c++) {
        for ($r = 0; $r <= 12; $r++) {
            if ($c === (int)$cap[0] && $r === (int)$cap[1]) continue;
            $p = seasonShPos($crop, $c, $r);
            if ($in($p)) $out[] = ['t' => 's', 'a' => $c, 'b' => $r, 'level' => seasonShLevel($c, $r)] + $p;
        }
    }
    for ($i = 1; $i <= 12; $i++) {
        for ($j = 1; $j <= 12; $j++) {
            if (seasonIsSpecialCity($i, $j)) continue;
            $p = seasonCityPos($crop, $i, $j);
            if ($in($p)) $out[] = ['t' => 'c', 'a' => $i, 'b' => $j, 'level' => seasonCityLevel($i, $j)] + $p;
        }
    }
    return $out;
}

// ── Modell → Tage ──
/** Am selben Tag eingenommen und gleich wieder abgegeben: ['s' => ['c,r' => Kachel], 'c' => ['i,j' => Kachel]]. */
function seasonQuick(array $d): array {
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $rel = array_map(static fn($r) => $key($r['t']), $d['release'] ?? []);
    $drops = array_map($key, $d['drops'] ?? []);
    $out = ['s' => [], 'c' => []];
    foreach ($d['takes'] ?? [] as $t) if (in_array($key($t), $rel, true)) $out['s'][$key($t)] = $t;
    foreach ($d['cities'] ?? [] as $c) if (in_array($key($c), $drops, true)) $out['c'][$key($c)] = $c;
    return $out;
}

function seasonDayLabel(string $date, ?string $firstMonth): string {
    $ts = strtotime($date . ' 12:00:00 UTC');
    $label = SEASON_WEEKDAYS[(int)gmdate('w', $ts)] . ' ' . (int)gmdate('j', $ts) . '.';
    return ($firstMonth !== null && gmdate('m', $ts) !== $firstMonth) ? $label . (int)gmdate('n', $ts) . '.' : $label;
}

/** Modell pruefen und saeubern (Eingaben aus dem Editor). Wirft InvalidArgumentException. */
function seasonCleanModel(mixed $model): array {
    if (!is_array($model) || !is_array($model['days'] ?? null)) throw new InvalidArgumentException('Plan ohne Tage');
    $pt = static function (mixed $v, int $min, int $max): array {
        if (!is_array($v) || count($v) !== 2) throw new InvalidArgumentException('Ungültige Kachel');
        $a = (int)$v[0]; $b = (int)$v[1];
        if ($a < $min || $a > $max || $b < $min || $b > $max) throw new InvalidArgumentException('Kachel außerhalb der Karte');
        return [$a, $b];
    };
    $days = [];
    foreach ($model['days'] as $d) {
        $date = (string)($d['date'] ?? '');
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) throw new InvalidArgumentException('Ungültiges Datum');
        $takes = array_map(static fn($t) => $pt($t, 0, 12), array_values((array)($d['takes'] ?? [])));
        $cityTakes = array_map(static fn($t) => $pt($t, 1, 12), array_values((array)($d['cities'] ?? [])));
        // erledigt (bestaetigt): nur Kacheln, die an diesem Tag auch genommen werden
        $done = static fn(string $k, array $in, int $min) => array_values(array_filter(
            array_map(static fn($t) => $pt($t, $min, 12), array_values((array)($d[$k] ?? []))),
            static fn($t) => in_array($t, $in, true)));
        $release = array_map(static fn($r) => ['t' => $pt($r['t'] ?? null, 0, 12),
            'to' => seasonCut(trim((string)($r['to'] ?? 'frei')), 0, 30) ?: 'frei'], array_values((array)($d['release'] ?? [])));
        $drops = array_map(static fn($t) => $pt($t, 1, 12), array_values((array)($d['drops'] ?? [])));
        // Empfaenger zurueckgegebener Staedte: nur fuer Staedte, die an diesem Tag zurueckgegeben werden
        $dropsTo = [];
        foreach ((array)($d['drops_to'] ?? []) as $k => $v) {
            $v = seasonCut(trim((string)$v), 0, 30);
            $t = array_map('intval', explode(',', (string)$k));
            if ($v !== '' && strcasecmp($v, 'frei') !== 0 && count($t) === 2 && in_array($t, $drops, true)) $dropsTo[$t[0] . ',' . $t[1]] = $v;
        }
        $released = $done('released', array_map(static fn($r) => $r['t'], $release), 0);
        $dropped = $done('dropped', $drops, 1);
        // Zeitpunkt des Abgabe-Hakens (Unix-Sekunden) je "s<a>,<b>" / "c<i>,<j>": Timer der Abklingzeit
        $okAt = array_merge(array_map(static fn($t) => 's' . $t[0] . ',' . $t[1], $released), array_map(static fn($t) => 'c' . $t[0] . ',' . $t[1], $dropped));
        $goneAt = [];
        foreach ((array)($d['gone_at'] ?? []) as $k => $v) {
            if (in_array((string)$k, $okAt, true) && is_numeric($v) && $v > 1700000000 && $v < 4102444800) $goneAt[(string)$k] = (int)$v;
        }
        $days[] = [
            'date'    => $date,
            'done'    => $done('done', $takes, 0),
            'done_cities' => $done('done_cities', $cityTakes, 1),
            // bestaetigte Abgaben: nur Kacheln, die an diesem Tag auch abgegeben bzw. zurueckgegeben werden
            'released' => $released,
            'dropped' => $dropped,
            'takes'   => array_map(static fn($t) => $pt($t, 0, 12), array_values((array)($d['takes'] ?? []))),
            'cities'  => array_map(static fn($t) => $pt($t, 1, 12), array_values((array)($d['cities'] ?? []))),
            'release' => $release,
            'drops'   => $drops,
        ] + ($dropsTo ? ['drops_to' => $dropsTo] : []) + ($goneAt ? ['gone_at' => $goneAt] : []);
        if (count($days) > 120) throw new InvalidArgumentException('Zu viele Tage');
    }
    usort($days, static fn($a, $b) => strcmp($a['date'], $b['date']));
    return ['days' => $days];
}

/**
 * Sinnvolle Reihenfolge fuer alles, was an dem Tag ansteht (z. B. Stadt einnehmen, bevor der Stronghold daneben abgegeben
 * wird). Abgehaktes ist schon passiert und steht vorn. $held/$cities = Bestand zu Tagesbeginn, $capOf(Staedte) = Platz.
 * Schritte: '+s1,2' einnehmen, '-s1,2' abgeben, ebenso mit c. Liefert ok (alles geht in dieser Reihenfolge), seq
 * [Schritt => Nummer] und reach (Einnahmen, die irgendwann angrenzen). Gleich: s7EdDayOrder in pages/s7-editor.js.
 */
function seasonDayOrder(array $d, array $held, array $cities, callable $capOf): array {
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $tiles = []; $done = [];
    $add = static function (string $pre, array $list, array $doneList) use (&$tiles, &$done, $key): void {
        $ok = array_map($key, $doneList);
        foreach ($list as $t) { $k = $pre . $key($t); $tiles[$k] = $t; if (in_array($key($t), $ok, true)) $done[$k] = true; }
    };
    $add('+c', $d['cities'] ?? [], $d['done_cities'] ?? []);
    $add('+s', $d['takes'] ?? [], $d['done'] ?? []);
    $add('-s', array_map(static fn($r) => $r['t'], $d['release'] ?? []), $d['released'] ?? []);
    $add('-c', $d['drops'] ?? [], $d['dropped'] ?? []);
    $start = !$held && !$cities; // Einstieg: L1 am Rand
    $apply = static function (string $op, array &$h, array &$c) use ($tiles): void {
        $k = substr($op, 2);
        if ($op[1] === 's') { if ($op[0] === '+') $h[$k] = $tiles[$op]; else unset($h[$k]); }
        elseif ($op[0] === '+') $c[$k] = $tiles[$op]; else unset($c[$k]);
    };
    foreach ($done as $op => $_) $apply($op, $held, $cities);
    $adjacent = static function (string $op, array $h, array $c) use ($tiles, $key, $start): bool {
        [$a, $b] = $tiles[$op];
        if ($op[1] === 'c') return isset($h[$key([$a - 1, $b - 1])]) || isset($h[$key([$a, $b - 1])]) || isset($h[$key([$a - 1, $b])]) || isset($h[$key([$a, $b])]);
        if ($start && seasonShLevel($a, $b) === 1) return true;
        return isset($h[$key([$a + 1, $b])]) || isset($h[$key([$a - 1, $b])]) || isset($h[$key([$a, $b + 1])]) || isset($h[$key([$a, $b - 1])])
            || isset($c[$key([$a, $b])]) || isset($c[$key([$a + 1, $b])]) || isset($c[$key([$a, $b + 1])]) || isset($c[$key([$a + 1, $b + 1])]);
    };
    $reach = []; $seen = [];
    $search = static function (array $open, array $h, array $c) use (&$search, &$seen, &$reach, $apply, $adjacent, $capOf): ?array {
        if (!$open) return [];
        $id = implode('|', $open);
        if (isset($seen[$id]) || count($seen) > 3000) return null;
        $seen[$id] = true;
        foreach ($open as $op) if ($op[0] === '+' && $adjacent($op, $h, $c)) $reach[$op] = true;
        foreach ($open as $n => $op) {
            $k = substr($op, 2);
            if ($op[0] === '+') {
                $have = $op[1] === 's' ? isset($h[$k]) : isset($c[$k]);
                $room = $op[1] === 's' ? count($h) < $capOf(count($c)) : count($c) < SEASON_MAX_CITIES;
                if (!$have && !($room && $adjacent($op, $h, $c))) continue;
            } elseif (in_array('+' . substr($op, 1), $open, true)) continue; // gleich wieder abgeben: erst einnehmen
            $h2 = $h; $c2 = $c;
            $apply($op, $h2, $c2);
            $rest = $open;
            array_splice($rest, $n, 1);
            $tail = $search($rest, $h2, $c2);
            if ($tail !== null) return [$op, ...$tail];
        }
        return null;
    };
    $open = array_keys(array_diff_key($tiles, $done));
    $order = $search($open, $held, $cities);
    return ['ok' => $order !== null, 'seq' => array_flip([...array_keys($done), ...($order ?? $open)]), 'reach' => $reach];
}

/**
 * Tage wie fruehe (export_plan.py) aus dem Modell: Nummern (Reihenfolge der Einnahme), Stufen, Positionen,
 * Bestand (held/max) und Warnungen nach den Spielregeln (angrenzend, max. Kacheln, max. 8 Staedte).
 * $actual + $from: ab Tag $from mit dem Ist-Stand ({sh, cities}) statt dem geplanten Bestand rechnen. An diesem
 * ersten Tag kann schon einiges erledigt sein, darum dort keine Warnung fuer „schon gehalten“/„nicht gehalten“.
 * Kacheln, die laut Ist-Stand eine andere Allianz haelt ($actual['others']), warnen ab $from bei jeder Einnahme.
 */
function seasonBuildDays(array $model, array $crop, ?array $actual = null, int $from = -1): array {
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $order = []; $cityNo = [];
    $held = []; $cities = [];
    $firstMonth = null;
    $out = [];
    // aufgegeben am (Tag): Stadt erst SEASON_CITY_RETAKE_DAYS Tage danach wieder einnehmbar. Stronghold: keine Sperre,
    // aber der Schutz seit der letzten eigenen Einnahme ($lastTake) kann noch laufen
    $gone = ['s' => [], 'c' => []]; $lastTake = [];
    $plus = static fn(string $date, int $days): string => gmdate('Y-m-d', (int)strtotime($date . ' UTC') + $days * 86400);
    $dm = static fn(string $date): string => gmdate('d.m.', (int)strtotime($date . ' UTC'));
    $retakeCity = static function (array $c, string $date, string $label) use (&$gone, $key, $plus, $dm): ?string {
        $at = $gone['c'][$key($c)] ?? null;
        if ($at === null || $date >= ($ok = $plus($at, SEASON_CITY_RETAKE_DAYS))) return null;
        return "$label erst ab {$dm($ok)} wieder einnehmbar (aufgegeben {$dm($at)})";
    };
    $retakeSh = static function (array $t, string $date, string $label) use (&$gone, &$lastTake, $key, $plus, $dm): ?string {
        $took = $lastTake[$key($t)] ?? null;
        if ($took === null || !isset($gone['s'][$key($t)]) || $date >= $plus($took, SEASON_SH_SHIELD_DAYS)) return null;
        return "$label kann noch Schutz haben (bis zu 36 Stunden nach der Einnahme am {$dm($took)})";
    };
    $foreign = ['s' => [], 'c' => []]; $claimed = ['s' => [], 'c' => []];
    foreach ($actual['others'] ?? [] as $o) {
        if (!empty($o['claim'])) $claimed[$o['t']][$o['a'] . ',' . $o['b']] = $o['by'];
        else $foreign[$o['t']][$o['a'] . ',' . $o['b']] = $o['by'];
    }
    foreach ($model['days'] as $i => $d) {
        $firstMonth ??= substr($d['date'], 5, 2);
        $warn = [];
        $fresh = $actual !== null && $i === $from;
        if ($fresh) {
            $held = []; $cities = [];
            foreach ($actual['sh'] as $t) $held[$key($t)] = $t;
            foreach ($actual['cities'] as $c) $cities[$key($c)] = $c;
        }
        $foreignNow = $actual !== null && $i >= $from;
        $plan = seasonDayOrder($d, $held, $cities, static fn(int $n): int => seasonHoldCap($d['date'], $n));
        $seq = static fn(string $op, array $t): array => ['seq' => $plan['seq'][$op . $key($t)] ?? 99];
        // gleich wieder abgegeben: erst einnehmen, dann aufgeben; schon Abgehaktes braucht keine Pruefung mehr
        $quick = seasonQuick($d);
        $gave = ['s' => array_map($key, $d['released'] ?? []), 'c' => array_map($key, $d['dropped'] ?? [])];
        $took = ['s' => array_map($key, $d['done'] ?? []), 'c' => array_map($key, $d['done_cities'] ?? [])];
        if ($fresh) {
            foreach ($quick['s'] as $k => $_) unset($held[$k]);
            foreach ($quick['c'] as $k => $_) unset($cities[$k]);
        }
        foreach ($d['release'] as $r) {
            if (isset($quick['s'][$key($r['t'])])) continue;
            if (!$fresh && !isset($held[$key($r['t'])])) $warn[] = 'Abgabe einer Kachel, die nicht gehalten wird';
            unset($held[$key($r['t'])]);
            $gone['s'][$key($r['t'])] = $d['date'];
        }
        foreach ($d['drops'] as $c) {
            if (isset($quick['c'][$key($c)])) continue;
            if (!$fresh && !isset($cities[$key($c)])) $warn[] = 'Rückgabe einer Stadt, die nicht gehalten wird';
            unset($cities[$key($c)]);
            $gone['c'][$key($c)] = $d['date'];
        }
        $citiesBase = count($cities);
        foreach ($d['cities'] as $c) {
            if (seasonIsSpecialCity($c[0], $c[1])) $warn[] = 'Keine Stadt (Tempel/Handelsposten)';
            $isQuick = isset($quick['c'][$key($c)]);
            if (!$plan['ok'] && !isset($plan['reach']['+c' . $key($c)]) && !in_array($key($c), $took['c'], true)) $warn[] = 'Stadt ' . ($cityNo[$key($c)] ?? count($cityNo) + 1) . ' grenzt an keinen eigenen Stronghold';
            $cityNo[$key($c)] ??= count($cityNo) + 1;
            if ($foreignNow && isset($foreign['c'][$key($c)]) && !in_array($key($c), $gave['c'], true)) $warn[] = "Stadt {$cityNo[$key($c)]} gehört {$foreign['c'][$key($c)]} (Stand jetzt)";
            if ($foreignNow && isset($claimed['c'][$key($c)])) $warn[] = "Stadt {$cityNo[$key($c)]} hat {$claimed['c'][$key($c)]} beantragt";
            $unlock = seasonCityUnlock(seasonCityLevel($c[0], $c[1]));
            if ($unlock !== null && $d['date'] < substr($unlock, 0, 10)) {
                $warn[] = "Stadt {$cityNo[$key($c)]} hat noch Schutz bis " . gmdate('d.m. H:i', (int)strtotime($unlock . ' UTC'));
            }
            elseif ($foreignNow && !in_array($key($c), $took['c'], true) && ($g = $actual['guard'][$key($c)] ?? null) && $d['date'] < $g['to']) {
                $until = ($g['from'] === $g['to'] ? '' : $dm($g['from']) . ' oder ') . $dm($g['to']) . ' ' . SEASON_CITY_GUARD_TIME;
                $warn[] = "Stadt {$cityNo[$key($c)]} " . ($d['date'] < $g['from'] ? "hat noch Schutz bis $until" : "kann noch Schutz haben (bis $until)");
            }
            if (!in_array($key($c), $took['c'], true) && ($w = $retakeCity($c, $d['date'], "Stadt {$cityNo[$key($c)]}"))) $warn[] = $w;
            if (!$isQuick) { $cities[$key($c)] = $c; continue; }
            if (isset($cities[$key($c)])) { $warn[] = "Stadt {$cityNo[$key($c)]} wird schon gehalten"; unset($cities[$key($c)]); }
            elseif (!$plan['ok'] && $citiesBase + 1 > SEASON_MAX_CITIES && !in_array($key($c), $took['c'], true)) {
                $warn[] = "Kein Platz, um Stadt {$cityNo[$key($c)]} kurz zu halten: " . ($citiesBase + 1) . ' von ' . SEASON_MAX_CITIES;
            }
            $gone['c'][$key($c)] = $d['date'];
        }
        if (count($cities) > SEASON_MAX_CITIES) $warn[] = 'Mehr als ' . SEASON_MAX_CITIES . ' Städte';
        $cap = seasonHoldCap($d['date'], count($cities));
        $start = !$held && !$cities; // Einstieg: L1 am Rand
        $adjacent = static function (array $t) use (&$held, &$cities, $key, $start): bool {
            if ($start && seasonShLevel($t[0], $t[1]) === 1) return true;
            foreach ([[1, 0], [-1, 0], [0, 1], [0, -1]] as $o) {
                if (isset($held[$key([$t[0] + $o[0], $t[1] + $o[1]])])) return true;
            }
            foreach ($cities as $c) {
                if (in_array($t, [[$c[0] - 1, $c[1] - 1], [$c[0], $c[1] - 1], [$c[0] - 1, $c[1]], [$c[0], $c[1]]], true)) return true;
            }
            return false;
        };
        if (count($d['takes']) > SEASON_MAX_TAKES) $warn[] = 'Mehr als ' . SEASON_MAX_TAKES . ' Strongholds an einem Tag';
        if (count($d['cities']) > SEASON_MAX_TAKES) $warn[] = 'Mehr als ' . SEASON_MAX_TAKES . ' Städte an einem Tag';
        foreach ($d['takes'] as $t) {
            $order[$key($t)] ??= count($order) + 1;
            if (!$fresh && isset($held[$key($t)])) $warn[] = "Stronghold {$order[$key($t)]} wird schon gehalten";
            if ($foreignNow && isset($foreign['s'][$key($t)]) && !in_array($key($t), $gave['s'], true)) $warn[] = "Stronghold {$order[$key($t)]} gehört {$foreign['s'][$key($t)]} (Stand jetzt)";
            if ($foreignNow && isset($claimed['s'][$key($t)])) $warn[] = "Stronghold {$order[$key($t)]} hat {$claimed['s'][$key($t)]} beantragt";
            if (!in_array($key($t), $took['s'], true) && ($w = $retakeSh($t, $d['date'], "Stronghold {$order[$key($t)]}"))) $warn[] = $w;
            $lastTake[$key($t)] = $d['date'];
        }
        foreach ($quick['s'] as $k => $_) unset($held[$k]);
        // gleich wieder abgegeben: vor oder nach den anderen Einnahmen, es muss angrenzen und ein Platz frei sein
        $quickOk = [];
        $tryQuick = static function () use (&$quickOk, &$held, $quick, $adjacent, $cap): void {
            foreach ($quick['s'] as $k => $t) {
                $q = $quickOk[$k] ?? ['adj' => false, 'ok' => false, 'n' => 0];
                if ($adjacent($t)) {
                    $n = count($held) + 1;
                    $q = ['adj' => true, 'ok' => $q['ok'] || $n <= $cap, 'n' => $q['adj'] ? min($q['n'], $n) : $n];
                }
                $quickOk[$k] = $q;
            }
        };
        $tryQuick();
        // Reihenfolge innerhalb des Tages egal: so lange nehmen, wie etwas angrenzt
        $open = array_values(array_filter($d['takes'], static fn($t) => !isset($held[$key($t)]) && !isset($quick['s'][$key($t)])));
        for ($progress = true; $open && $progress;) {
            $progress = false;
            foreach ($open as $t) {
                if ($adjacent($t)) { $held[$key($t)] = $t; $progress = true; }
            }
            $open = array_values(array_filter($open, static fn($t) => !isset($held[$key($t)])));
        }
        foreach ($open as $t) {
            // abgehakt oder in passender Reihenfolge (z. B. vor einer Abgabe) angrenzend: kein Grund zu warnen
            if (!$plan['ok'] && !in_array($key($t), $took['s'], true) && !isset($plan['reach']['+s' . $key($t)])) $warn[] = "Stronghold {$order[$key($t)]} grenzt nicht an eigenes Gebiet";
            $held[$key($t)] = $t;
        }
        $tryQuick();
        foreach ($quick['s'] as $k => $t) {
            $gone['s'][$k] = $d['date'];
            if ($plan['ok'] || in_array($k, $took['s'], true)) continue;
            if (!$quickOk[$k]['adj'] && !isset($plan['reach']['+s' . $k])) $warn[] = "Stronghold {$order[$k]} grenzt nicht an eigenes Gebiet";
            elseif (!$quickOk[$k]['ok']) $warn[] = "Kein Platz, um Stronghold {$order[$k]} kurz zu halten: {$quickOk[$k]['n']} von {$cap}";
        }
        if (count($held) > $cap) $warn[] = 'Zu viele Strongholds: ' . count($held) . " von {$cap}";

        // quick = gleich wieder abgeben, gone = davon schon als abgegeben bestaetigt
        $quickInfo = static fn(string $t, array $tile): array => isset($quick[$t][$key($tile)])
            ? ['quick' => true, 'gone' => in_array($key($tile), $gave[$t], true)] : [];
        $e = [
            'date' => $d['date'],
            'label' => seasonDayLabel($d['date'], $firstMonth),
            'strongholds' => array_map(static fn($t) => ['nr' => $order[$key($t)], 'level' => seasonShLevel($t[0], $t[1]),
                'done' => in_array($t, $d['done'] ?? [], true), 'needs_zpa_clear' => seasonShLevel($t[0], $t[1]) >= 2, 'tile' => $t,
                'xy' => seasonGameXY($t[0], $t[1])] + $seq('+s', $t) + $quickInfo('s', $t) + seasonShPos($crop, $t[0], $t[1]), $d['takes']),
            'cities' => array_map(static fn($c) => ['nr' => $cityNo[$key($c)], 'level' => seasonCityLevel($c[0], $c[1]),
                'done' => in_array($c, $d['done_cities'] ?? [], true), 'tile' => $c,
                'xy' => seasonGameXY($c[0] - 0.5, $c[1] - 0.5)]
                + $seq('+c', $c) + $quickInfo('c', $c) + seasonCityPos($crop, $c[0], $c[1]), $d['cities']),
            'release' => array_map(static fn($r) => ['nr' => $order[$key($r['t'])] ?? 0, 'to' => $r['to'], 'tile' => $r['t'],
                'done' => in_array($r['t'], $d['released'] ?? [], true), 'at' => $d['gone_at']['s' . $key($r['t'])] ?? null]
                + $seq('-s', $r['t']) + $quickInfo('s', $r['t']) + seasonShPos($crop, $r['t'][0], $r['t'][1]), $d['release']),
            'cities_return' => array_map(static fn($c) => $cityNo[$key($c)] ?? 0, $d['drops']),
            // dieselben Staedte mit Kachel und Bestaetigung (fuer den Knopf „abgegeben“)
            'cities_return_items' => array_map(static fn($c) => ['nr' => $cityNo[$key($c)] ?? 0, 'tile' => $c,
                'to' => $d['drops_to'][$key($c)] ?? 'frei', 'done' => in_array($c, $d['dropped'] ?? [], true),
                'at' => $d['gone_at']['c' . $key($c)] ?? null] + $seq('-c', $c) + $quickInfo('c', $c), $d['drops']),
            'held' => count($held), 'max' => $cap, 'city_count' => count($cities),
            'warnings' => array_values(array_unique($warn)),
        ];
        $parts = [];
        if ($e['cities']) $parts[] = 'Städte ' . implode(' + ', array_map(static fn($c) => "{$c['nr']} (Lv.{$c['level']})", $e['cities']));
        if ($e['strongholds']) $parts[] = 'Strongholds ' . implode(' + ', array_map(static fn($s) => "{$s['nr']} (L{$s['level']})", $e['strongholds']));
        if ($e['release']) $parts[] = 'abgeben: ' . implode(', ', array_map(static fn($r) => "{$r['nr']} an {$r['to']}", $e['release']));
        if ($e['cities_return']) $parts[] = 'Städte ' . implode(' + ', array_map(static fn($c) => $c['nr'] . ($c['to'] !== 'frei' ? " an {$c['to']}" : ''),
            $e['cities_return_items'])) . ' zurückgeben';
        $e['summary'] = implode(' · ', $parts);
        $out[] = $e;
    }
    return $out;
}

// ── Plaene laden ──
function seasonFilePlans(string $alliance): array {
    $plans = [];
    $files = glob(SEASON_PLAN_DIR . '/*.json') ?: [];
    sort($files);
    $ok = static fn(string $n) => $n !== '' && is_file(SEASON_PLAN_DIR . '/' . $n);
    foreach ($files as $file) {
        $data = json_decode((string)file_get_contents($file), true);
        if (!is_array($data)) continue;
        $base = strtolower((string)preg_replace('/[^a-z0-9]+/i', '-', basename($file, '.json')));
        foreach ($data as $key => $entry) {
            if (strcasecmp((string)$key, $alliance) !== 0 || !is_array($entry)) continue;
            foreach (array_is_list($entry) ? $entry : [$entry] as $i => $plan) {
                if (!is_array($plan)) continue;
                $image = basename((string)($plan['image'] ?? ''));
                $baseImage = basename((string)($plan['base_image'] ?? ''));
                $plans[] = [
                    'id' => $base . '-' . strtolower((string)$key) . '-' . $i,
                    'title' => (string)($plan['title'] ?? 'Plan'),
                    'image' => $ok($image) ? $image : '',
                    'base_image' => $ok($baseImage) ? $baseImage : '',
                    'crop' => is_array($plan['crop'] ?? null) ? array_map('intval', $plan['crop']) : null,
                    'model' => is_array($plan['model'] ?? null) ? $plan['model'] : null,
                    'days' => is_array($plan['days'] ?? null) ? $plan['days'] : [],
                    'source' => 'file',
                    // 'planspiel' = zweite Version zum Durchspielen (nur R4/R5), der gueltige Plan hat keine
                    'variant' => (string)($plan['variant'] ?? ''),
                ];
            }
        }
    }
    return $plans;
}

function ensureSeasonPlanTable(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS s7_plan_versions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            alliance VARCHAR(50) NOT NULL,
            plan_id VARCHAR(80) NOT NULL,
            title VARCHAR(120) NOT NULL,
            model MEDIUMTEXT NULL,
            created_by VARCHAR(64) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY idx_plan (alliance, plan_id, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

/** Neueste Version je Plan aus der Datenbank: [plan_id => [title, model|null (geloescht), versions, saved_at]]. */
function seasonDbPlans(PDO $pdo, string $alliance): array {
    try {
        ensureSeasonPlanTable($pdo);
        $stmt = $pdo->prepare('
            SELECT v.id, v.plan_id, v.title, v.model, v.created_at, c.n
            FROM s7_plan_versions v
            JOIN (SELECT plan_id, MAX(id) AS id, COUNT(*) AS n FROM s7_plan_versions WHERE alliance = ? GROUP BY plan_id) c
              ON c.id = v.id
            ORDER BY v.plan_id
        ');
        $stmt->execute([$alliance]);
    } catch (\PDOException) {
        return [];
    }
    $out = [];
    foreach ($stmt->fetchAll() as $r) {
        $out[$r['plan_id']] = ['title' => $r['title'], 'model' => $r['model'] !== null ? json_decode($r['model'], true) : null,
            'versions' => (int)$r['n'], 'saved_at' => $r['created_at'], 'rev' => (int)$r['id']];
    }
    return $out;
}

/** Alle Plaene der Allianz (Datei + Aenderungen aus der App), je mit fertigen 'days'. */
function seasonPlansForAlliance(PDO $pdo, string $alliance): array {
    $map = seasonMap();
    $db = seasonDbPlans($pdo, $alliance);
    $plans = seasonFilePlans($alliance);
    foreach ($db as $id => $row) {
        if (!str_starts_with($id, 'app-')) continue;
        $plans[] = ['id' => $id, 'title' => $row['title'], 'image' => '', 'base_image' => (string)($map['full']['base_image'] ?? ''),
            'crop' => $map['full']['crop'] ?? null, 'model' => null, 'days' => [], 'source' => 'app'];
    }
    $out = [];
    foreach ($plans as $p) {
        $p['versions'] = 0;
        $p['saved_at'] = null;
        $p['rev'] = 0; // neueste Version (0 = nur Datei): Speichern erkennt daran einen veralteten Stand
        if (isset($db[$p['id']])) {
            $row = $db[$p['id']];
            if ($row['model'] === null) {
                if ($p['source'] === 'app') continue; // in der App geloescht
            } else {
                $p['model'] = $row['model'];
                $p['title'] = $row['title'];
                $p['image'] = ''; // das gezeichnete Bild passt nicht mehr: Uebersicht kommt aus den Daten
            }
            $p['versions'] = $row['versions'];
            $p['saved_at'] = $row['saved_at'];
            $p['rev'] = $row['rev'];
        }
        if ($p['crop'] && $p['model'] && $map) {
            try {
                $p['model'] = seasonCleanModel($p['model']);
                $p['crop'] = seasonRouteCrop($p['model']) ?? $p['crop'];
                $p['days'] = seasonBuildDays($p['model'], $p['crop']);
            } catch (InvalidArgumentException) {
                $p['model'] = null;
            }
        }
        $days = array_values(array_filter($p['days'], static fn($d) =>
            is_array($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($d['date'] ?? ''))));
        usort($days, static fn($a, $b) => strcmp($a['date'], $b['date']));
        $p['days'] = $days;
        if (($p['variant'] ?? '') === '' && $p['model']) $p['scan'] = seasonScanRow($pdo, $alliance); // Scan-Stand (nur map.json friends.scan)
        $out[] = $p;
    }
    return $out;
}

/** Heute (Europe/Berlin). Lokal laesst sich das Datum zum Testen mit ?today=YYYY-MM-DD setzen. */
function seasonPlanToday(): string {
    $override = (string)($_GET['today'] ?? '');
    if (isLocalRequest() && preg_match('/^\d{4}-\d{2}-\d{2}$/', $override)) return $override;
    return (new DateTimeImmutable('now', new DateTimeZone(SEASON_PLAN_TZ)))->format('Y-m-d');
}

/** Hat der Tag Kacheln, die noch nicht als erledigt bestaetigt sind? */
function seasonDayOpen(array $day): bool {
    foreach (['strongholds', 'cities'] as $k) {
        foreach ($day[$k] ?? [] as $x) if (empty($x['done'])) return true;
    }
    return false;
}

/**
 * Aktueller Tag: zuerst der frueheste vergangene Tag mit noch Offenem (erst die alten Ziele schaffen,
 * dann kommen die neuen), sonst heute bzw. der naechste anstehende; null, wenn der Plan vorbei ist.
 * $backlog = false (Planspiel): nur nach Datum, dort wird nichts bestaetigt.
 */
function seasonPlanCurrentIndex(array $days, string $today, bool $backlog = true): ?int {
    foreach ($days as $i => $d) {
        if ($backlog && $d['date'] < $today && seasonDayOpen($d)) return $i;
        if ($d['date'] >= $today) return $i;
    }
    return null;
}

/**
 * Was wir laut Bestaetigung schon halten: bestaetigte Einnahmen bis heute, abzueglich der Abgaben und
 * Stadt-Rueckgaben der Tage vor dem aktuellen Tag und der als abgegeben bestaetigten (released/dropped). Fuer die Karte (auch Mitglieder): Nummer + Position.
 */
function seasonPlanOwned(array $plan, ?int $idx, string $today, bool $withTiles = false): array {
    $model = $plan['model'] ?? null;
    if (!$model || !$plan['crop']) return [];
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $nrSh = []; $nrCity = [];
    foreach ($plan['days'] as $d) {
        foreach ($d['strongholds'] as $s) $nrSh[$key($s['tile'])] ??= $s['nr'];
        foreach ($d['cities'] as $c) $nrCity[$key($c['tile'])] ??= $c['nr'];
    }
    $sh = []; $cities = [];
    foreach ($model['days'] as $i => $d) {
        if ($d['date'] > $today) break;
        if ($idx === null || $i < $idx) {
            foreach ($d['release'] ?? [] as $r) unset($sh[$key($r['t'])]);
            foreach ($d['drops'] ?? [] as $c) unset($cities[$key($c)]);
        }
        foreach ($d['done'] ?? [] as $t) $sh[$key($t)] = $t;
        foreach ($d['done_cities'] ?? [] as $t) $cities[$key($t)] = $t;
        // gleich wieder abgegeben: wie andere Abgaben spaetestens mit dem naechsten Tag weg
        if ($idx === null || $i < $idx) {
            $quick = seasonQuick($d);
            $sh = array_diff_key($sh, $quick['s']); $cities = array_diff_key($cities, $quick['c']);
        }
        // als abgegeben bestaetigt: ab sofort frei, auch am aktuellen Tag
        foreach ($d['released'] ?? [] as $t) unset($sh[$key($t)]);
        foreach ($d['dropped'] ?? [] as $t) unset($cities[$key($t)]);
    }
    if (!empty($plan['scan'])) {
        $sh = []; $cities = [];
        foreach (seasonScanHeld($plan['scan'], $model, $today) as $k => $t) { if ($k[0] === 's') $sh[$key($t)] = $t; else $cities[$key($t)] = $t; }
    }
    $out = [];
    $tile = static fn(array $t) => $withTiles ? ['a' => $t[0], 'b' => $t[1]] : [];
    foreach ($sh as $k => $t) $out[] = ['t' => 's', 'nr' => $nrSh[$k] ?? 0, 'level' => seasonShLevel($t[0], $t[1])] + $tile($t) + seasonShPos($plan['crop'], $t[0], $t[1]);
    foreach ($cities as $k => $t) $out[] = ['t' => 'c', 'nr' => $nrCity[$k] ?? 0, 'level' => seasonCityLevel($t[0], $t[1])] + $tile($t) + seasonCityPos($plan['crop'], $t[0], $t[1]);
    return $out;
}

// ── Scan-Stand: Allianzen, deren Kacheln der S7-Scanner setzt (map.json friends.scan, z. B. 1dva) ──
// Eigene Zeilen in s7_actual_versions (alliance = '*scan:<allianz>'): {others: [{t, a, b, by}] = was sie haelt,
// ticked: ['s1,2', …] = Haken im Plan zu diesem Zeitpunkt}. Haken, die danach von Hand dazukommen oder wegfallen,
// gelten weiter (seasonScanHeld). Ohne Zeile zaehlen nur die Haken.

/** Allianzen (klein), bei denen der Scan vor den Haken geht. */
function seasonScanAlliances(): array {
    return array_values(array_map(static fn($a) => strtolower((string)$a), (array)(seasonMap()['friends']['scan'] ?? [])));
}

/** Neuester Scan-Stand der Allianz: ['others' => […], 'ticked' => […]] oder null. */
function seasonScanRow(PDO $pdo, string $alliance): ?array {
    $a = strtolower($alliance);
    if (!in_array($a, seasonScanAlliances(), true)) return null;
    try {
        ensureSeasonActualTable($pdo);
        $stmt = $pdo->prepare('SELECT state FROM s7_actual_versions WHERE alliance = ? ORDER BY id DESC LIMIT 1');
        $stmt->execute(['*scan:' . $a]);
        $row = $stmt->fetch();
    } catch (\PDOException) {
        return null;
    }
    $state = $row ? json_decode((string)$row['state'], true) : null;
    return is_array($state) ? ['others' => (array)($state['others'] ?? []), 'ticked' => (array)($state['ticked'] ?? [])] : null;
}

/** Haken im Plan bis heute (eingenommen, abzueglich als abgegeben bestaetigt): [Schluessel => [a, b]]. */
function seasonTickSet(array $model, string $today): array {
    $out = [];
    foreach ($model['days'] as $d) {
        if ((string)($d['date'] ?? '') > $today) break;
        foreach (['s' => 'done', 'c' => 'done_cities'] as $t => $list) foreach ($d[$list] ?? [] as $x) $out["$t$x[0],$x[1]"] = [(int)$x[0], (int)$x[1]];
        foreach (['s' => 'released', 'c' => 'dropped'] as $t => $list) foreach ($d[$list] ?? [] as $x) unset($out["$t$x[0],$x[1]"]);
    }
    return $out;
}

/** Scan-Stand mit den seither geaenderten Haken: [Schluessel => [a, b]]. */
function seasonScanHeld(array $scan, array $model, string $today): array {
    $held = [];
    foreach ($scan['others'] as $o) $held[$o['t'] . (int)$o['a'] . ',' . (int)$o['b']] = [(int)$o['a'], (int)$o['b']];
    $before = array_flip($scan['ticked']);
    $now = seasonTickSet($model, $today);
    return array_diff_key($held, array_diff_key($before, $now)) + array_diff_key($now, $before);
}

/**
 * Scan fuer eine Scan-Allianz uebernehmen: $gone weg, $added dazu ([Schluessel => egal]); im Plan bis heute Geplantes wird
 * dabei abgehakt. $before = was sie vor diesem Speichern hielt. Liefert die abgehakten Einnahmen [Schluessel => Tag].
 */
function seasonScanSave(PDO $pdo, string $a, array $before, array $gone, array $added, ?string $by): array {
    $held = array_diff_key($before, $gone) + $added;
    if (!array_diff_key($held, $before) && !array_diff_key($before, $held)) return [];
    $ticked = $added ? seasonTickPlanned($pdo, $a, $added, $by) : [];
    $plan = seasonValidPlan($pdo, $a);
    if ($plan === null) return $ticked;
    $label = seasonAllianceLabel($a);
    $others = [];
    foreach (array_keys($held) as $k) {
        [$x, $y] = array_map('intval', explode(',', substr($k, 1)));
        $others[] = ['t' => $k[0], 'a' => $x, 'b' => $y, 'by' => $label];
    }
    ensureSeasonActualTable($pdo);
    $pdo->prepare('INSERT INTO s7_actual_versions (alliance, state, created_by) VALUES (?, ?, ?)')
        ->execute(['*scan:' . $a, json_encode(['others' => $others, 'ticked' => array_keys(seasonTickSet($plan['model'], seasonPlanToday()))]), $by]);
    return $ticked;
}

/**
 * Fremde Kacheln eines Scans von nxu1/nxu2 bei der Scan-Allianz $a eintragen: nur Kacheln, die der Scan gesehen hat ($seen).
 * $owners = Besitzer dort [Schluessel => Name]. Beantragtes bleibt, solange die Kachel frei ist.
 */
function seasonScanSync(PDO $pdo, string $a, array $seen, array $owners, ?string $by): bool {
    $row = seasonOthersLoad($pdo, $a);
    $skip = strtolower(seasonAllianceLabel($a));
    $out = [];
    foreach ($row['others'] as $o) {
        $k = $o['t'] . $o['a'] . ',' . $o['b'];
        if (!isset($seen[$k]) || (!empty($o['claim']) && !isset($owners[$k]))) $out[$k] = $o;
    }
    foreach (array_intersect_key($owners, $seen) as $k => $name) {
        if (strtolower($name) === $skip) continue;
        [$x, $y] = array_map('intval', explode(',', substr($k, 1)));
        $out[$k] = ['t' => $k[0], 'a' => $x, 'b' => $y, 'by' => $name];
    }
    $norm = static function (array $list): array {
        $m = [];
        foreach ($list as $o) $m[$o['t'] . $o['a'] . ',' . $o['b']] = strtolower($o['by']) . (empty($o['claim']) ? '' : '?');
        ksort($m);
        return $m;
    };
    if ($norm($out) === $norm($row['others'])) return false;
    $pdo->prepare('INSERT INTO s7_actual_versions (alliance, state, created_by) VALUES (?, ?, ?)')
        ->execute([$a, json_encode(['sh' => [], 'cities' => [], 'others' => array_values($out), 'free' => $row['free']]), $by]);
    return true;
}

// ── Ist-Stand ──
// Was gerade auf der Karte wem gehoert. Eigene Kacheln kommen nur aus den Haken (erledigt) im gueltigen Plan; im
// Ist-Stand tragen R4/R5 nur Kacheln anderer Allianzen ein (ZpA, Wolf …, pages/s7-editor.js). Alle Allianzen mit
// einem Plan in api/data/s7/*.json spielen dieselbe Karte (nxu1, nxu2): fuer sie stehen die fremden Kacheln einmal
// gemeinsam (alliance = SEASON_SHARED_KEY), und was die andere davon abgehakt hat, erscheint als fremde Kachel mit
// ihrem Namen. Befreundete Allianzen (map.json friends, z. B. 1dva) haben einen eigenen Plan und eigene fremde Kacheln,
// ihre Haken und die der Karten-Allianzen sehen sie aber gegenseitig (wie bei nxu1/nxu2). Gilt fuer alle Plaene (Hauptplan und Planspiele): Karte und Warnungen rechnen ab dem aktuellen Tag
// damit. Jede Aenderung ist eine neue Zeile in s7_actual_versions (Verlauf), die neueste gilt.

function ensureSeasonActualTable(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS s7_actual_versions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            alliance VARCHAR(50) NOT NULL,
            state TEXT NOT NULL,
            created_by VARCHAR(64) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            KEY idx_alliance (alliance, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

/**
 * Ist-Stand pruefen und saeubern: {sh: [[c,r]], cities: [[i,j]], others: [{t: 's'|'c', a, b, by}]}; others = Kacheln
 * anderer Allianzen (by = Name, frei waehlbar; claim = nur beantragt, noch nicht eingenommen). Doppelte weg, Hauptstadt/Tempel weg; was wir halten, ist nicht fremd.
 */
function seasonCleanActual(mixed $in): array {
    if (!is_array($in)) throw new InvalidArgumentException('Ungültiger Ist-Stand');
    $cap = seasonMap()['capitol'] ?? [6, 6];
    $out = ['sh' => [], 'cities' => []];
    foreach (['sh' => [0, 12], 'cities' => [1, 12]] as $k => [$min, $max]) {
        $seen = [];
        foreach (array_values((array)($in[$k] ?? [])) as $t) {
            if (!is_array($t) || count($t) !== 2) throw new InvalidArgumentException('Ungültige Kachel');
            $a = (int)$t[0]; $b = (int)$t[1];
            if ($a < $min || $a > $max || $b < $min || $b > $max) throw new InvalidArgumentException('Kachel außerhalb der Karte');
            if ($k === 'sh' && $a === (int)$cap[0] && $b === (int)$cap[1]) continue;
            if ($k === 'cities' && seasonIsSpecialCity($a, $b)) continue;
            if (isset($seen["$a,$b"])) continue;
            $seen["$a,$b"] = true;
            $out[$k][] = [$a, $b];
        }
        if (count($out[$k]) > 200) throw new InvalidArgumentException('Zu viele Kacheln');
    }
    $own = ['s' => array_flip(array_map(static fn($t) => "$t[0],$t[1]", $out['sh'])),
            'c' => array_flip(array_map(static fn($t) => "$t[0],$t[1]", $out['cities']))];
    $out['others'] = [];
    $seen = [];
    foreach (array_values((array)($in['others'] ?? [])) as $o) {
        if (!is_array($o)) throw new InvalidArgumentException('Ungültige Kachel');
        $t = ($o['t'] ?? '') === 'c' ? 'c' : 's';
        $a = (int)($o['a'] ?? -1); $b = (int)($o['b'] ?? -1);
        [$min, $max] = $t === 's' ? [0, 12] : [1, 12];
        if ($a < $min || $a > $max || $b < $min || $b > $max) throw new InvalidArgumentException('Kachel außerhalb der Karte');
        $by = seasonCut(trim(preg_replace('/\s+/u', ' ', (string)($o['by'] ?? '')) ?? ''), 0, 30);
        if ($by === '' || isset($own[$t]["$a,$b"]) || isset($seen["$t$a,$b"])) continue;
        if ($t === 's' && $a === (int)$cap[0] && $b === (int)$cap[1]) continue;
        if ($t === 'c' && seasonIsSpecialCity($a, $b)) continue;
        $seen["$t$a,$b"] = true;
        $out['others'][] = ['t' => $t, 'a' => $a, 'b' => $b, 'by' => $by] + (!empty($o['claim']) ? ['claim' => true] : []);
    }
    if (count($out['others']) > 300) throw new InvalidArgumentException('Zu viele Kacheln');
    // free = von der Vorbesitzerin fuer uns freigegeben (z. B. Stadt, die ZpA schon hatte): ueberdeckt in der Planung
    // den Verlauf („ZpA✓“, „neu“). Nicht zugleich fremd.
    $out['free'] = [];
    $seen = [];
    foreach (array_values((array)($in['free'] ?? [])) as $o) {
        if (!is_array($o)) throw new InvalidArgumentException('Ungültige Kachel');
        $t = ($o['t'] ?? '') === 'c' ? 'c' : 's';
        $a = (int)($o['a'] ?? -1); $b = (int)($o['b'] ?? -1);
        [$min, $max] = $t === 's' ? [0, 12] : [1, 12];
        if ($a < $min || $a > $max || $b < $min || $b > $max) throw new InvalidArgumentException('Kachel außerhalb der Karte');
        if (isset($seen["$t$a,$b"])) continue;
        $seen["$t$a,$b"] = true;
        $out['free'][] = ['t' => $t, 'a' => $a, 'b' => $b];
    }
    if (count($out['free']) > 300) throw new InvalidArgumentException('Zu viele Kacheln');
    return $out;
}

const SEASON_SHARED_KEY = '*s7';

/** Allianzen (klein) mit eigenem Plan in den Dateien = Allianzen auf derselben Karte. */
function seasonMapAlliances(): array {
    static $out = null;
    if ($out !== null) return $out;
    $out = [];
    $friends = seasonFriendAlliances();
    foreach (glob(SEASON_PLAN_DIR . '/*.json') ?: [] as $file) {
        if (in_array(basename($file), ['map.json', 'resi.json'], true)) continue; // Raster bzw. Resi, keine Plaene
        $data = json_decode((string)file_get_contents($file), true);
        if (!is_array($data)) continue;
        foreach ($data as $key => $entry) {
            if (!is_array($entry) || str_starts_with((string)$key, '_')) continue;
            $first = array_is_list($entry) ? ($entry[0] ?? null) : $entry;
            $k = strtolower((string)$key);
            if (is_array($first) && isset($first['crop'], $first['model']) && !in_array($k, $friends, true)) $out[$k] = true;
        }
    }
    return $out = array_keys($out);
}

/** Befreundete Allianzen (klein, map.json friends.list): eigener Plan und eigene fremde Kacheln, Haken gegenseitig sichtbar. */
function seasonFriendAlliances(): array {
    return array_values(array_map(static fn($a) => strtolower((string)$a), (array)(seasonMap()['friends']['list'] ?? [])));
}

/** Allianzen, deren Haken sich gegenseitig als fremde Kacheln zeigen: Karten-Allianzen und befreundete. */
function seasonLinkedAlliances(): array {
    return array_values(array_unique([...seasonMapAlliances(), ...seasonFriendAlliances()]));
}

/** Anzeigename einer Allianz als Besitzer fremder Kacheln: „nxu1“ → „Nxu1“, mit Ziffer vorn ganz gross („1dva“ → „1DVA“). */
function seasonAllianceLabel(string $alliance): string {
    $a = strtolower($alliance);
    return preg_match('/^\d/', $a) ? strtoupper($a) : ucfirst($a);
}

/** Neueste gespeicherte Zeile (roh): [state (ungeprueft), created_at, versions] oder null. */
function seasonActualRow(PDO $pdo, string $key): ?array {
    try {
        ensureSeasonActualTable($pdo);
        $stmt = $pdo->prepare('SELECT state, created_at, (SELECT COUNT(*) FROM s7_actual_versions WHERE alliance = ?) AS n
                               FROM s7_actual_versions WHERE alliance = ? ORDER BY id DESC LIMIT 1');
        $stmt->execute([$key, $key]);
        $row = $stmt->fetch();
    } catch (\PDOException) {
        return null;
    }
    if (!$row) return null;
    try {
        $state = seasonCleanActual(json_decode((string)$row['state'], true));
    } catch (InvalidArgumentException) {
        return null;
    }
    return ['state' => $state, 'at' => (string)$row['created_at'], 'versions' => (int)$row['n']];
}

/** Laut Haken gehaltene Kacheln im gueltigen Plan der Allianz (bis heute, abzueglich Abgaben): [[t, [a, b]]]. */
function seasonDoneTiles(PDO $pdo, string $alliance): array {
    $today = seasonPlanToday();
    foreach (seasonPlansForAlliance($pdo, $alliance) as $plan) {
        if (($plan['variant'] ?? '') !== '' || !$plan['model']) continue;
        $idx = seasonPlanCurrentIndex($plan['days'], $today, true);
        return array_map(static fn($x) => [$x['t'], [$x['a'], $x['b']]], seasonPlanOwned($plan, $idx, $today, true));
    }
    return [];
}

/** Zeile mit den fremden Kacheln: gemeinsam fuer die Allianzen der Karte, sonst je Allianz. */
function seasonOthersKey(string $alliance): string {
    $me = strtolower($alliance);
    return in_array($me, seasonMapAlliances(), true) ? SEASON_SHARED_KEY : $me;
}

/**
 * Fremde Kacheln, wie zuletzt gespeichert. Noch keine gemeinsame Zeile: aus den bisher je Allianz eingetragenen
 * zusammensetzen (neuester Stand gewinnt bei derselben Kachel). Dazu Zeitpunkt und Anzahl Versionen.
 */
function seasonOthersLoad(PDO $pdo, string $alliance): array {
    $key = seasonOthersKey($alliance);
    $row = seasonActualRow($pdo, $key);
    if ($row !== null) return ['others' => $row['state']['others'], 'free' => $row['state']['free'], 'at' => $row['at'], 'versions' => $row['versions']];
    if ($key !== SEASON_SHARED_KEY) return ['others' => [], 'free' => [], 'at' => null, 'versions' => 0];
    $rows = [];
    foreach (seasonMapAlliances() as $a) if (($r = seasonActualRow($pdo, $a)) !== null) $rows[] = $r;
    usort($rows, static fn($x, $y) => strcmp($y['at'], $x['at']));
    $out = [];
    foreach ($rows as $r) foreach ($r['state']['others'] as $o) $out[$o['t'] . $o['a'] . ',' . $o['b']] ??= $o;
    return ['others' => array_values($out), 'free' => [], 'at' => $rows[0]['at'] ?? null, 'versions' => 0];
}

/**
 * Ist-Stand fuer die Allianz: {sh, cities (= laut Haken), others, linked, at, versions} oder null (nichts Fremdes
 * eingetragen, dann reichen die Haken). others = eingetragene fremde Kacheln + was die anderen Allianzen der Karte
 * abgehakt haben; linked = Namen dieser Allianzen (fuer sie gibt es im Editor keinen Knopf).
 */
function seasonActualLoad(PDO $pdo, string $alliance): ?array {
    $me = strtolower($alliance);
    $own = ['sh' => [], 'cities' => []];
    foreach (seasonDoneTiles($pdo, $me) as [$t, $tile]) $own[$t === 's' ? 'sh' : 'cities'][] = $tile;
    $others = []; $linked = []; $ticked = [];
    foreach (seasonLinkedAlliances() as $a) {
        if ($a === $me || !in_array($me, seasonLinkedAlliances(), true)) continue;
        $linked[] = seasonAllianceLabel($a);
        foreach (seasonDoneTiles($pdo, $a) as [$t, $tile]) {
            $others[] = ['t' => $t, 'a' => $tile[0], 'b' => $tile[1], 'by' => seasonAllianceLabel($a)];
            $ticked[$t . $tile[0] . ',' . $tile[1]] = true;
        }
    }
    // gespeicherte: andere Allianzen und was verbundene Allianzen ausserhalb ihrer Haken halten (z. B. aus Versehen
    // eingenommen); die Haken stehen zuerst und gewinnen bei derselben Kachel
    $stored = seasonOthersLoad($pdo, $me);
    $skip = strtolower(seasonAllianceLabel($me));
    foreach ($stored['others'] as $o) if (strtolower($o['by']) !== $skip) $others[] = $o;
    if (!$others && $stored['at'] === null) return null;
    // saeubern wie beim Speichern: doppelte weg, was wir abgehakt haben ist nie fremd
    $state = seasonCleanActual($own + ['others' => $others, 'free' => $stored['free']]);
    // plan = kommt aus den Haken einer verbundenen Allianz (dort aendern, nicht im Ist-Stand)
    $labels = array_map('strtolower', $linked);
    foreach ($state['others'] as $i => $o) {
        if (isset($ticked[$o['t'] . $o['a'] . ',' . $o['b']]) && in_array(strtolower($o['by']), $labels, true)) $state['others'][$i]['plan'] = true;
    }
    return $state + ['linked' => $linked, 'at' => $stored['at'], 'versions' => $stored['versions']];
}

/**
 * Verlauf: wer war schon wo (fuer die Planung, nur R4/R5). Eine Kachel, die heute leer ist, auf der aber noch keiner
 * war, hat fuer die Ersteinnahme noch Anspruch (z. B. ZpA); auf einer, wo die andere Allianz
 * schon war, nicht mehr. Quellen: die gespeicherten Versionen der fremden Kacheln (ohne „beantragt“, nur was mindestens
 * 15 Minuten drin stand) und alle Haken
 * (erledigt) in den gueltigen Plaenen der verbundenen Allianzen, auch der eigenen.
 * [{t, a, b, seen: {Name: 'YYYY-MM-DD' (zuerst gesehen)}}]
 */
/** So lange muss ein fremder Besitz im Ist-Stand stehen, damit er im Verlauf als „war dort“ zaehlt (15 Minuten). */
const SEASON_HISTORY_MIN_SECONDS = 900;

function seasonHistory(PDO $pdo, string $alliance): array {
    $me = strtolower($alliance);
    $seen = [];
    $add = static function (string $t, int $a, int $b, string $by, string $date) use (&$seen): void {
        if ($by === '' || $date === '') return;
        $k = "$t$a,$b";
        $seen[$k] ??= ['t' => $t, 'a' => $a, 'b' => $b, 'seen' => []];
        $old = $seen[$k]['seen'][$by] ?? null;
        if ($old === null || $date < $old) $seen[$k]['seen'][$by] = $date;
    };
    $keys = [seasonOthersKey($me)];
    if ($keys[0] === SEASON_SHARED_KEY) $keys = [...$keys, ...seasonMapAlliances()]; // fruehere Zeilen je Allianz
    if (in_array($me, seasonLinkedAlliances(), true)) foreach (seasonScanAlliances() as $a) $keys[] = '*scan:' . $a;
    try {
        ensureSeasonActualTable($pdo);
        $stmt = $pdo->prepare('SELECT alliance, state, created_at FROM s7_actual_versions WHERE alliance IN ('
            . implode(',', array_fill(0, count($keys), '?')) . ') ORDER BY id');
        $stmt->execute($keys);
        $now = strtotime((string)$pdo->query('SELECT NOW()')->fetchColumn()) ?: time();
        // Je Zeile (alliance) der Reihe nach: wie lange stand ein Besitz (nicht beantragt) ununterbrochen drin? Nur was
        // mindestens SEASON_HISTORY_MIN_SECONDS blieb, zaehlt. Zwischenstaende beim Antippen (z. B. beantragt → kurz
        // eingenommen → wieder weg) und gleich zurueckgenommene Eintraege sind kein Besuch.
        $open = []; // [alliance][t a,b|by] => [Beginn (Unix), Datum, t, a, b, by]
        $close = static function (array $run, int $end) use ($add): void {
            if ($end - $run[0] >= SEASON_HISTORY_MIN_SECONDS) $add($run[2], $run[3], $run[4], $run[5], $run[1]);
        };
        foreach ($stmt->fetchAll() as $row) {
            $state = json_decode((string)$row['state'], true);
            $at = strtotime((string)$row['created_at']) ?: $now;
            $date = substr((string)$row['created_at'], 0, 10);
            $line = (string)$row['alliance'];
            $cur = [];
            foreach ((array)($state['others'] ?? []) as $o) {
                if (!is_array($o) || !empty($o['claim'])) continue;
                $t = ($o['t'] ?? '') === 'c' ? 'c' : 's';
                $a = (int)($o['a'] ?? -1); $b = (int)($o['b'] ?? -1);
                $by = seasonCut(trim((string)($o['by'] ?? '')), 0, 30);
                $k = "$t$a,$b|" . strtolower($by);
                $cur[$k] = $open[$line][$k] ?? [$at, $date, $t, $a, $b, $by];
            }
            foreach ($open[$line] ?? [] as $k => $run) if (!isset($cur[$k])) $close($run, $at);
            $open[$line] = $cur;
        }
        foreach ($open as $runs) foreach ($runs as $run) $close($run, $now);
    } catch (\PDOException) {
        // ohne Tabelle nur die Haken
    }
    $alliances = in_array($me, seasonLinkedAlliances(), true) ? seasonLinkedAlliances() : [$me];
    $today = seasonPlanToday();
    foreach ($alliances as $a) {
        foreach (seasonPlansForAlliance($pdo, $a) as $plan) {
            if (($plan['variant'] ?? '') !== '' || !$plan['model']) continue;
            foreach ($plan['model']['days'] as $d) {
                $date = (string)($d['date'] ?? '');
                if ($date > $today) continue;
                foreach ($d['done'] ?? [] as $t) $add('s', (int)$t[0], (int)$t[1], seasonAllianceLabel($a), $date);
                foreach ($d['done_cities'] ?? [] as $t) $add('c', (int)$t[0], (int)$t[1], seasonAllianceLabel($a), $date);
            }
            break;
        }
    }
    // gleiche Namen in anderer Schreibweise (zpa/ZpA) zusammenlegen, die zuerst gesehene Schreibweise bleibt
    foreach ($seen as $k => $x) {
        $merged = [];
        foreach ($x['seen'] as $by => $date) {
            $low = strtolower($by);
            $prev = $merged[$low] ?? null;
            if ($prev === null || $date < $prev[1]) $merged[$low] = [$prev[0] ?? $by, $date];
        }
        $seen[$k]['seen'] = (object)array_column(array_values($merged), 1, 0);
    }
    return array_values($seen);
}

/**
 * Gesamtkarte (ganze Serverkarte map.json full) mit allem, was eingetragen bzw. abgehakt ist: eigene Allianz
 * aus den Haken, die anderen Allianzen der Karte aus ihren Haken, alle weiteren aus dem Ist-Stand.
 * {cells, marker, axes, tiles: [{t, a, b, by, claim?}], at, goal} oder null ohne Gesamtkarte.
 * goal = Endposition je Allianz ({Name: {sh, cities}}), nur mit $withGoal (R4/R5), sonst null.
 */
function seasonWorld(PDO $pdo, string $alliance, ?array $actual, bool $withGoal = false): ?array {
    $crop = seasonMap()['full']['crop'] ?? null;
    if (!is_array($crop) || (string)(seasonMap()['full']['base_image'] ?? '') === '') return null;
    $label = seasonAllianceLabel($alliance);
    $tiles = [];
    $own = $actual ?? ['sh' => [], 'cities' => []];
    if ($actual === null) foreach (seasonDoneTiles($pdo, strtolower($alliance)) as [$t, $tile]) $own[$t === 's' ? 'sh' : 'cities'][] = $tile;
    foreach ($own['sh'] as $t) $tiles[] = ['t' => 's', 'a' => $t[0], 'b' => $t[1], 'by' => $label];
    foreach ($own['cities'] as $c) $tiles[] = ['t' => 'c', 'a' => $c[0], 'b' => $c[1], 'by' => $label];
    foreach ($actual['others'] ?? [] as $o) $tiles[] = $o;
    return ['cells' => seasonCells($crop), 'marker' => seasonMarker($crop), 'axes' => seasonAxes($crop),
        'tiles' => $tiles, 'at' => $actual['at'] ?? null, 'goal' => $withGoal ? (seasonMap()['goal']['tiles'] ?? null) : null];
}

/** Geplanter Bestand vor Tag $idx (ohne Spielregeln): [sh => [key => tile], cities => [key => tile]]. */
function seasonPlannedBefore(array $model, int $idx): array {
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $sh = []; $cities = [];
    foreach ($model['days'] as $i => $d) {
        if ($i >= $idx) break;
        foreach ($d['release'] as $r) unset($sh[$key($r['t'])]);
        foreach ($d['drops'] as $c) unset($cities[$key($c)]);
        foreach ($d['cities'] as $c) $cities[$key($c)] = $c;
        foreach ($d['takes'] as $t) $sh[$key($t)] = $t;
        $quick = seasonQuick($d);
        $sh = array_diff_key($sh, $quick['s']); $cities = array_diff_key($cities, $quick['c']);
    }
    return ['sh' => $sh, 'cities' => $cities];
}

/**
 * Ist-Stand gegen den Plan am aktuellen Tag $idx. Je Kachel: state 'ok' (gehalten wie geplant), 'early' (gehalten,
 * im Plan erst heute oder spaeter), 'extra' (gehalten, steht in diesem Plan gar nicht), 'missing' (laut Plan schon
 * da, fehlt aber; mit by, wenn laut Ist-Stand eine andere Allianz sie haelt), 'foreign' (haelt eine andere Allianz,
 * by = Name), 'claim' (eine andere Allianz hat sie nur beantragt, by = Name). Dazu Nummer im Plan, Stufe und Position; Rasterkoordinaten nur fuer R4/R5.
 */
function seasonActualCompare(array $plan, ?int $idx, array $actual, bool $withTiles): array {
    if (!$plan['crop'] || !$plan['model']) return [];
    $key = static fn(array $t) => $t[0] . ',' . $t[1];
    $nrSh = []; $nrCity = [];
    foreach ($plan['days'] as $d) {
        foreach ($d['strongholds'] as $s) $nrSh[$key($s['tile'])] ??= $s['nr'];
        foreach ($d['cities'] as $c) $nrCity[$key($c['tile'])] ??= $c['nr'];
    }
    $planned = seasonPlannedBefore($plan['model'], $idx ?? count($plan['model']['days']));
    // heute schon als abgegeben abgehakt: nicht mehr "fehlt", haelt sie jemand, steht sie als fremde Kachel da
    $today = $idx !== null ? ($plan['model']['days'][$idx] ?? null) : null;
    foreach ($today['released'] ?? [] as $t) unset($planned['sh'][$key($t)]);
    foreach ($today['dropped'] ?? [] as $c) unset($planned['cities'][$key($c)]);
    $item = static function (string $t, array $tile, string $state) use ($plan, $withTiles, $nrSh, $nrCity, $key): array {
        $sh = $t === 's';
        return ['t' => $t, 'nr' => ($sh ? $nrSh : $nrCity)[$key($tile)] ?? 0, 'state' => $state,
                'level' => $sh ? seasonShLevel($tile[0], $tile[1]) : seasonCityLevel($tile[0], $tile[1])]
            + ($withTiles ? ['a' => $tile[0], 'b' => $tile[1]] : [])
            + ($sh ? seasonShPos($plan['crop'], $tile[0], $tile[1]) : seasonCityPos($plan['crop'], $tile[0], $tile[1]));
    };
    $foreign = ['s' => [], 'c' => []];
    foreach ($actual['others'] ?? [] as $o) if (empty($o['claim'])) $foreign[$o['t']][$o['a'] . ',' . $o['b']] = $o['by'];
    $out = [];
    foreach (['s' => ['sh', $nrSh], 'c' => ['cities', $nrCity]] as $t => [$k, $nr]) {
        $have = [];
        foreach ($actual[$k] as $tile) {
            $have[$key($tile)] = true;
            $state = isset($planned[$k][$key($tile)]) ? 'ok' : (isset($nr[$key($tile)]) ? 'early' : 'extra');
            $out[] = $item($t, $tile, $state);
        }
        foreach ($planned[$k] as $kk => $tile) {
            if (!isset($have[$kk])) $out[] = $item($t, $tile, 'missing') + (isset($foreign[$t][$kk]) ? ['by' => $foreign[$t][$kk]] : []);
        }
        foreach ($actual['others'] ?? [] as $o) {
            if ($o['t'] !== $t) continue;
            // beantragt (claim): immer zeigen; besetzt: geplant steht schon als missing da
            if (!empty($o['claim'])) { $out[] = $item($t, [$o['a'], $o['b']], 'claim') + ['by' => $o['by']]; continue; }
            if (isset($planned[$k][$o['a'] . ',' . $o['b']])) continue;
            $out[] = $item($t, [$o['a'], $o['b']], 'foreign') + ['by' => $o['by']];
        }
    }
    return $out;
}

/**
 * Schutzzeit je Stadt aus gespeicherten Staenden und Haken (ohne Datenbank, siehe seasonCityGuard).
 * $rows: [[Zeile, 'YYYY-MM-DD HH:MM:SS', others]] der Reihe nach, $ticks: [[a, b, Name, Tag]] abgehakte Einnahmen.
 * Ein Scan zeigt nur, dass die Stadt seit dem vorigen Stand genommen wurde: darum fruehester (from) und spaetester
 * (to) Tag, an dem der Schutz endet. Bei Haken ist der Tag bekannt (from = to).
 * $manual: von Hand korrigiert ('i,j' => {to: Tag | 'free' = kein Schutz, auto: berechnetes Ende beim Eintragen}). Gilt, bis
 * die Stadt neu genommen wird, das berechnete Ende also spaeter liegt als beim Eintragen.
 */
function seasonGuardDates(array $rows, array $ticks, string $today, array $manual = []): array {
    $plus = static fn(string $date, int $days): string => gmdate('Y-m-d', (int)strtotime($date . ' UTC') + $days * 86400);
    $byLine = [];
    foreach ($rows as [$line, $at, $others]) $byLine[$line][] = [$at, $others];
    $cand = []; // Stadt => [[Name, frueheste Einnahme, spaeteste Einnahme]]
    foreach ($byLine as $list) {
        $run = []; $prev = null;
        foreach ($list as $n => [$at, $others]) {
            // Zwischenstaende beim Antippen (kuerzer als 15 Minuten gueltig) nicht als Besitzerwechsel zaehlen
            if (isset($list[$n + 1]) && strtotime($list[$n + 1][0]) - strtotime($at) < SEASON_HISTORY_MIN_SECONDS) continue;
            $date = substr($at, 0, 10);
            foreach ($others as $o) {
                if (!is_array($o) || !empty($o['claim']) || ($o['t'] ?? '') !== 'c') continue;
                $k = (int)($o['a'] ?? -1) . ',' . (int)($o['b'] ?? -1);
                $by = strtolower(trim((string)($o['by'] ?? '')));
                if ($by === '') continue;
                // kurz weg und wieder da = nicht neu genommen (wieder einnehmen geht erst nach SEASON_CITY_RETAKE_DAYS)
                if (($run[$k][0] ?? null) !== $by || $date >= $plus($run[$k][3], SEASON_CITY_RETAKE_DAYS)) $run[$k] = [$by, $prev ?? '', $date, $date]; // '' = stand schon im ersten Stand, Beginn unbekannt
                $run[$k][3] = $date;
            }
            $prev = $date;
        }
        foreach ($run as $k => $x) $cand[$k][] = $x;
    }
    foreach ($ticks as [$a, $b, $by, $date]) $cand["$a,$b"][] = [strtolower($by), $date, $date, $date];
    $out = [];
    foreach ($cand as $k => $list) {
        usort($list, static fn($x, $y) => [$y[2], $y[1]] <=> [$x[2], $x[1]]);
        [$by, $lo, $hi] = $list[0];
        // dieselbe Einnahme aus mehreren Quellen: engster Zeitraum
        foreach ($list as $x) {
            if ($x[0] !== $by) break; // davor hielt sie eine andere Allianz
            if ($lo === '' || $plus($x[2], SEASON_CITY_RETAKE_DAYS) > $hi) { $hi = min($hi, $x[2]); $lo = max($lo, $x[1]); }
        }
        if ($lo === '') $lo = $hi;
        [$a, $b] = array_map('intval', explode(',', $k));
        $lo = min($hi, max($lo, substr((string)seasonCityUnlock(seasonCityLevel($a, $b)), 0, 10)));
        $to = $plus($hi, SEASON_CITY_GUARD_DAYS);
        $from = $plus($lo, SEASON_CITY_GUARD_DAYS);
        if ($to >= $today) $out[$k] = ['from' => $from, 'to' => $to];
    }
    foreach ($manual as $k => $m) {
        $auto = $out[$k]['to'] ?? '';
        if ($auto > (string)($m['auto'] ?? '')) continue; // inzwischen neu genommen
        $to = (string)($m['to'] ?? '');
        if ($to === 'free') $out[$k] = ['from' => '', 'to' => '', 'manual' => true, 'auto' => $auto];
        elseif ($to >= $today) $out[$k] = ['from' => $to, 'to' => $to, 'manual' => true, 'auto' => $auto];
        else unset($out[$k]);
    }
    return $out;
}

/** Laufende Schutzzeiten der Staedte: ['i,j' => {from, to}] (Tag, an dem sie um 15:00 frei wird). $auto = ohne Korrekturen. */
function seasonCityGuard(PDO $pdo, string $alliance, bool $auto = false): array {
    $me = strtolower($alliance);
    $linked = in_array($me, seasonLinkedAlliances(), true);
    $keys = [seasonOthersKey($me)];
    if ($keys[0] === SEASON_SHARED_KEY) $keys = [...$keys, ...seasonMapAlliances()];
    if ($linked) foreach (seasonScanAlliances() as $a) $keys[] = '*scan:' . $a;
    $rows = [];
    try {
        ensureSeasonActualTable($pdo);
        $stmt = $pdo->prepare('SELECT alliance, state, created_at FROM s7_actual_versions WHERE alliance IN ('
            . implode(',', array_fill(0, count($keys), '?')) . ') ORDER BY id');
        $stmt->execute($keys);
        foreach ($stmt->fetchAll() as $row) {
            $rows[] = [(string)$row['alliance'], (string)$row['created_at'], (array)(json_decode((string)$row['state'], true)['others'] ?? [])];
        }
    } catch (\PDOException) {
        // ohne Tabelle nur die Haken
    }
    $today = seasonPlanToday();
    $ticks = [];
    foreach ($linked ? seasonLinkedAlliances() : [$me] as $a) {
        foreach (seasonPlansForAlliance($pdo, $a) as $plan) {
            if (($plan['variant'] ?? '') !== '' || !$plan['model']) continue;
            foreach ($plan['model']['days'] as $d) {
                if ((string)$d['date'] > $today) continue;
                foreach ($d['done_cities'] ?? [] as $t) $ticks[] = [(int)$t[0], (int)$t[1], seasonAllianceLabel($a), (string)$d['date']];
            }
            break;
        }
    }
    return seasonGuardDates($rows, $ticks, $today, $auto ? [] : seasonGuardManual($pdo, $alliance));
}

/** Von Hand korrigierte Schutzzeiten, gemeinsam fuer die Allianzen der Karte (eigene Zeile in s7_actual_versions). */
function seasonGuardKey(string $alliance): string { return '*guard:' . seasonOthersKey($alliance); }

/** ['i,j' => {to, auto}], siehe seasonGuardDates. */
function seasonGuardManual(PDO $pdo, string $alliance): array {
    try {
        ensureSeasonActualTable($pdo);
        $stmt = $pdo->prepare('SELECT state FROM s7_actual_versions WHERE alliance = ? ORDER BY id DESC LIMIT 1');
        $stmt->execute([seasonGuardKey($alliance)]);
        $guard = json_decode((string)$stmt->fetchColumn(), true)['guard'] ?? [];
    } catch (\PDOException) {
        return [];
    }
    return is_array($guard) ? array_filter($guard, 'is_array') : [];
}

/** POST /s7-guard {a, b, to} – Schutzzeit einer Stadt korrigieren (R4/R5): Tag, 'free' = kein Schutz, '' = wieder automatisch. */
function handleSeasonGuardSave(PDO $pdo, string $alliance, array $body): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    $a = $body['a'] ?? null; $b = $body['b'] ?? null; $to = $body['to'] ?? null;
    if (!is_int($a) || !is_int($b) || $a < 1 || $a > 12 || $b < 1 || $b > 12 || seasonIsSpecialCity($a, $b)) {
        jsonOut(400, ['ok' => false, 'error' => 'Stadt ungültig']);
    }
    $valid = $to === '' || $to === 'free';
    if (!$valid && is_string($to) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $to, $m)) {
        $days = (strtotime($to . ' UTC') - strtotime(seasonPlanToday() . ' UTC')) / 86400;
        $valid = checkdate((int)$m[2], (int)$m[3], (int)$m[1]) && $days >= 0 && $days <= SEASON_CITY_GUARD_DAYS;
    }
    if (!$valid) jsonOut(400, ['ok' => false, 'error' => 'Datum ungültig (heute bis in ' . SEASON_CITY_GUARD_DAYS . ' Tagen)']);
    $guard = seasonGuardManual($pdo, $alliance);
    if ($to === '') unset($guard["$a,$b"]);
    else $guard["$a,$b"] = ['to' => $to, 'auto' => seasonCityGuard($pdo, $alliance, true)["$a,$b"]['to'] ?? ''];
    ensureSeasonActualTable($pdo);
    $pdo->prepare('INSERT INTO s7_actual_versions (alliance, state, created_by) VALUES (?, ?, ?)')
        ->execute([seasonGuardKey($alliance), json_encode(['guard' => (object)$guard]), $by]);
    jsonOut(200, ['ok' => true]);
}

/** Tage ab $idx mit dem Ist-Stand neu rechnen: Bestand und Warnungen von dort an, Tag bekommt from_actual. */
function seasonApplyActual(array $plan, ?int $idx, array $actual): array {
    if ($idx === null || !$plan['crop'] || !$plan['model']) return $plan['days'];
    $re = seasonBuildDays($plan['model'], $plan['crop'], $actual, $idx);
    $days = $plan['days'];
    foreach ($days as $i => $d) {
        if ($i < $idx || !isset($re[$i])) continue;
        foreach (['held', 'max', 'city_count', 'warnings'] as $k) $days[$i][$k] = $re[$i][$k];
        $days[$i]['from_actual'] = true;
    }
    return $days;
}

/** Rechnet das Abhaken (ohne Speichern): [Modell mit den neuen Haken, [Schluessel => Tag]]. Siehe seasonTickPlanned. */
function seasonTickModel(array $model, array $tiles, string $today): array {
    $out = [];
    foreach ($model['days'] as $i => $d) {
        if ((string)($d['date'] ?? '') > $today) break;
        foreach (['s' => ['takes', 'done'], 'c' => ['cities', 'done_cities']] as $t => [$list, $doneList]) {
            $done = array_map(static fn($x) => (int)$x[0] . ',' . (int)$x[1], $d[$doneList] ?? []);
            foreach ($d[$list] ?? [] as $tile) {
                $k = $t . (int)$tile[0] . ',' . (int)$tile[1];
                if (!isset($tiles[$k]) || isset($out[$k]) || in_array((int)$tile[0] . ',' . (int)$tile[1], $done, true)) continue;
                $model['days'][$i][$doneList][] = [(int)$tile[0], (int)$tile[1]];
                $out[$k] = (string)$d['date'];
            }
        }
    }
    return [$model, $out];
}

/**
 * Kacheln im gueltigen Plan der Allianz $a abhaken, die dort bis heute geplant (Einnahme bzw. Stadt) und noch nicht
 * abgehakt sind ($tiles: Schluessel 't' + 'a,b'). Jeweils am ersten passenden Tag; neue Planversion mit $by.
 * Liefert [Schluessel => Tag] der abgehakten.
 */
function seasonTickPlanned(PDO $pdo, string $a, array $tiles, ?string $by): array {
    foreach (seasonPlansForAlliance($pdo, $a) as $plan) {
        if (($plan['variant'] ?? '') !== '' || !$plan['model']) continue;
        [$model, $out] = seasonTickModel($plan['model'], $tiles, seasonPlanToday());
        if (!$out) return [];
        try {
            $model = seasonCleanModel($model);
        } catch (InvalidArgumentException) {
            return [];
        }
        ensureSeasonPlanTable($pdo);
        $pdo->prepare('INSERT INTO s7_plan_versions (alliance, plan_id, title, model, created_by) VALUES (?, ?, ?, ?, ?)')
            ->execute([$a, $plan['id'], $plan['title'], json_encode($model, JSON_UNESCAPED_UNICODE), $by]);
        return $out;
    }
    return [];
}

/**
 * Geplante Abgaben bis heute, die noch nicht als abgegeben abgehakt sind, obwohl die Kachel laut Haken gehalten wird:
 * [Schluessel 't' + 'a,b' => ['day' => Index, 'to' => Empfaenger]]. Je Kachel zaehlt die erste Abgabe nach der letzten Einnahme.
 */
function seasonOpenReleases(array $model, string $today): array {
    $held = []; $open = [];
    foreach ($model['days'] as $i => $d) {
        if ((string)($d['date'] ?? '') > $today) break;
        foreach (['s' => 'done', 'c' => 'done_cities'] as $t => $list) {
            foreach ($d[$list] ?? [] as $x) { $k = "$t$x[0],$x[1]"; $held[$k] = true; unset($open[$k]); }
        }
        $gone = [];
        foreach (['s' => 'released', 'c' => 'dropped'] as $t => $list) foreach ($d[$list] ?? [] as $x) $gone["$t$x[0],$x[1]"] = true;
        $plan = [];
        foreach ($d['release'] ?? [] as $r) $plan["s{$r['t'][0]},{$r['t'][1]}"] = $r['to'] ?? 'frei';
        foreach ($d['drops'] ?? [] as $c) $plan["c$c[0],$c[1]"] = $d['drops_to']["$c[0],$c[1]"] ?? 'frei';
        foreach ($plan as $k => $to) if (isset($held[$k]) && !isset($gone[$k])) $open[$k] ??= ['day' => $i, 'to' => $to];
        foreach ($gone as $k => $_) unset($held[$k], $open[$k]);
    }
    return $open;
}

/** Hakt die Abgaben $tiles (Schluessel => egal) ab, ohne Speichern: [Modell, [Schluessel => Tag]]. */
function seasonReleaseModel(array $model, array $tiles, string $today, int $now): array {
    $out = [];
    foreach (array_intersect_key(seasonOpenReleases($model, $today), $tiles) as $k => $o) {
        $i = $o['day'];
        $model['days'][$i][$k[0] === 's' ? 'released' : 'dropped'][] = array_map('intval', explode(',', substr($k, 1)));
        $model['days'][$i]['gone_at'][$k] = $now; // Timer der Abklingzeit, wie beim Haken von Hand
        $out[$k] = (string)$model['days'][$i]['date'];
    }
    return [$model, $out];
}

/** Gueltiger Plan der Allianz mit Modell oder null. */
function seasonValidPlan(PDO $pdo, string $a): ?array {
    foreach (seasonPlansForAlliance($pdo, $a) as $plan) if (($plan['variant'] ?? '') === '' && $plan['model']) return $plan;
    return null;
}

/** Die eigene und die verbundenen Allianzen (klein). */
function seasonSelfAndLinked(string $me): array {
    return in_array($me, seasonLinkedAlliances(), true) ? seasonLinkedAlliances() : [$me];
}

/** Fuer den S7-Scanner: offene geplante Abgaben gehaltener Kacheln, auch der verbundenen Allianzen: [{t, a, b, by, to, date}]. */
function seasonHandovers(PDO $pdo, string $alliance): array {
    $today = seasonPlanToday();
    $out = [];
    foreach (seasonSelfAndLinked(strtolower($alliance)) as $a) {
        $plan = seasonValidPlan($pdo, $a);
        if ($plan === null) continue;
        $held = [];
        foreach (seasonDoneTiles($pdo, $a) as [$t, $x]) $held["$t$x[0],$x[1]"] = $x;
        foreach (array_intersect_key(seasonOpenReleases($plan['model'], $today), $held) as $k => $o) {
            $out[] = ['t' => $k[0], 'a' => $held[$k][0], 'b' => $held[$k][1], 'by' => seasonAllianceLabel($a), 'to' => $o['to'],
                'date' => $plan['model']['days'][$o['day']]['date']];
        }
    }
    return $out;
}

/** Fuer den S7-Scanner: eigene Einnahmen, die bis heute geplant und noch nicht abgehakt sind: [{t, a, b, date}] (je Kachel der erste Tag). */
function seasonOpenTakes(PDO $pdo, string $alliance): array {
    $plan = seasonValidPlan($pdo, $alliance);
    if ($plan === null) return [];
    $today = seasonPlanToday();
    $all = [];
    foreach ($plan['model']['days'] as $d) {
        if ((string)$d['date'] > $today) break;
        foreach (['s' => 'takes', 'c' => 'cities'] as $t => $list) foreach ($d[$list] as $x) $all["$t$x[0],$x[1]"] = [$x[0], $x[1]];
    }
    $out = [];
    foreach (seasonTickModel($plan['model'], $all, $today)[1] as $k => $date) {
        $out[] = ['t' => $k[0], 'a' => $all[$k][0], 'b' => $all[$k][1], 'date' => $date];
    }
    return $out;
}

/** Geplante Abgaben $tiles im gueltigen Plan der Allianz abhaken (neue Planversion). Liefert [Schluessel => Tag]. */
function seasonTickReleases(PDO $pdo, string $a, array $tiles, ?string $by): array {
    $plan = seasonValidPlan($pdo, $a);
    if ($plan === null) return [];
    [$model, $out] = seasonReleaseModel($plan['model'], $tiles, seasonPlanToday(), time());
    if (!$out) return [];
    try {
        $model = seasonCleanModel($model);
    } catch (InvalidArgumentException) {
        return [];
    }
    ensureSeasonPlanTable($pdo);
    $pdo->prepare('INSERT INTO s7_plan_versions (alliance, plan_id, title, model, created_by) VALUES (?, ?, ?, ?, ?)')
        ->execute([$a, $plan['id'], $plan['title'], json_encode($model, JSON_UNESCAPED_UNICODE), $by]);
    return $out;
}

/**
 * POST /s7-actual {others, gone?} – fremde Kacheln (R4/R5). gone (nur S7-Scanner) = [{t, a, b, by}]: haelt laut Scan nicht
 * mehr die Allianz by; ist die Abgabe bis heute geplant, wird sie in deren Plan abgehakt, sonst passiert nichts.
 * scan: true + seen: ['s1,2', …] (S7-Scanner, gesehene Kacheln ohne abgewaehlte): Kacheln der Scan-Allianzen (1DVA) gelten
 * dann wie gescannt, und bei einem Scan von nxu1/nxu2 kommen die fremden Kacheln auch in deren Ist-Stand.
 * taken (nur S7-Scanner) = [{t, a, b}]: haelt laut Scan die eigene Allianz; bis heute geplante Einnahmen werden im eigenen
 * Plan abgehakt, alles andere bleibt unveraendert. Eigene (sh, cities) werden nicht mehr gespeichert, die kommen
 * aus den Haken; ebenso nicht die Kacheln einer Allianz der Karte (kommen aus deren Haken).
 */
function handleSeasonActualSave(PDO $pdo, string $alliance, array $body): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    try {
        $state = seasonCleanActual(['sh' => [], 'cities' => [], 'others' => $body['others'] ?? [], 'free' => $body['free'] ?? []]);
    } catch (InvalidArgumentException $e) {
        jsonOut(400, ['ok' => false, 'error' => $e->getMessage()]);
    }
    $me = strtolower($alliance);
    $skip = strtolower(seasonAllianceLabel($me));
    // Abgaben zuerst: danach gilt der alte Haken nicht mehr und der neue Besitzer wird unten uebernommen
    $gone = [];
    foreach (array_slice(array_values((array)($body['gone'] ?? [])), 0, 300) as $o) {
        if (!is_array($o)) continue;
        $gone[strtolower((string)($o['by'] ?? ''))][(($o['t'] ?? '') === 'c' ? 'c' : 's') . (int)($o['a'] ?? -1) . ',' . (int)($o['b'] ?? -1)] = true;
    }
    $scan = !empty($body['scan']);
    $scanBefore = []; // was die Scan-Allianzen vor diesem Speichern hielten
    if ($scan) foreach (array_intersect(seasonScanAlliances(), seasonSelfAndLinked($me)) as $a) {
        $scanBefore[$a] = [];
        foreach (seasonDoneTiles($pdo, $a) as [$t, $x]) $scanBefore[$a]["$t$x[0],$x[1]"] = true;
    }
    $released = [];
    foreach ($gone ? seasonSelfAndLinked($me) : [] as $a) {
        $label = seasonAllianceLabel($a);
        foreach (seasonTickReleases($pdo, $a, $gone[strtolower($label)] ?? [], $by) as $k => $date) {
            [$x, $y] = array_map('intval', explode(',', substr($k, 1)));
            $released[] = ['by' => $label, 't' => $k[0], 'a' => $x, 'b' => $y, 'date' => $date];
        }
    }
    $ticked = [];
    foreach ($scanBefore as $a => $before) {
        $label = seasonAllianceLabel($a);
        $taken = []; // laut Haken einer anderen Allianz: geht vor
        foreach (seasonSelfAndLinked($me) as $x) if ($x !== $a) foreach (seasonDoneTiles($pdo, $x) as [$t, $y]) $taken["$t$y[0],$y[1]"] = true;
        $added = [];
        foreach ($state['others'] as $o) {
            $k = $o['t'] . $o['a'] . ',' . $o['b'];
            if (strtolower($o['by']) === strtolower($label) && empty($o['claim']) && !isset($taken[$k])) $added[$k] = true;
        }
        foreach (seasonScanSave($pdo, $a, $before, $gone[strtolower($label)] ?? [], $added, $by) as $k => $date) {
            [$x, $y] = array_map('intval', explode(',', substr($k, 1)));
            $ticked[] = ['by' => $label, 't' => $k[0], 'a' => $x, 'b' => $y, 'date' => $date];
        }
    }
    // Eigene Einnahmen laut Scan im eigenen Plan abhaken, vor $mine: danach gelten sie als unsere
    $taken = [];
    if ($scan) foreach (array_slice(array_values((array)($body['taken'] ?? [])), 0, 300) as $o) {
        if (is_array($o)) $taken[(($o['t'] ?? '') === 'c' ? 'c' : 's') . (int)($o['a'] ?? -1) . ',' . (int)($o['b'] ?? -1)] = true;
    }
    foreach ($taken ? seasonTickPlanned($pdo, $alliance, $taken, $by) : [] as $k => $date) {
        [$x, $y] = array_map('intval', explode(',', substr($k, 1)));
        $ticked[] = ['by' => seasonAllianceLabel($me), 't' => $k[0], 'a' => $x, 'b' => $y, 'date' => $date];
    }
    $mine = [];
    foreach (seasonDoneTiles($pdo, $me) as [$t, $tile]) $mine[$t . $tile[0] . ',' . $tile[1]] = true;
    // Verbundene Allianzen (Nxu1, Nxu2, 1DVA): was schon abgehakt ist, kommt aus den Haken und wird nicht gespeichert.
    // Eine eingenommene Kachel, die in ihrem Plan bis heute geplant und noch nicht abgehakt ist, wird dort abgehakt;
    // alles andere (z. B. aus Versehen eingenommen) bleibt hier mit ihrem Namen stehen.
    $linkedBy = [];
    if (in_array($me, seasonLinkedAlliances(), true)) {
        foreach (seasonLinkedAlliances() as $a) if ($a !== $me) $linkedBy[strtolower(seasonAllianceLabel($a))] = $a;
    }
    $done = []; $toTick = [];
    foreach ($linkedBy as $a) foreach (seasonDoneTiles($pdo, $a) as [$t, $tile]) $done[$a][$t . $tile[0] . ',' . $tile[1]] = true;
    $others = [];
    foreach ($state['others'] as $o) {
        $k = $o['t'] . $o['a'] . ',' . $o['b'];
        if (strtolower($o['by']) === $skip || isset($mine[$k])) continue;
        $a = empty($o['claim']) ? ($linkedBy[strtolower($o['by'])] ?? null) : null;
        if ($a !== null && isset($done[$a][$k])) continue;
        if ($a !== null) $toTick[$a][$k] = $o;
        $others[] = $o;
    }
    foreach ($toTick as $a => $tiles) {
        foreach (seasonTickPlanned($pdo, $a, $tiles, $by) as $k => $date) {
            $ticked[] = ['by' => seasonAllianceLabel($a), 't' => $tiles[$k]['t'], 'a' => $tiles[$k]['a'], 'b' => $tiles[$k]['b'], 'date' => $date];
            $others = array_values(array_filter($others, static fn($o) => $o['t'] . $o['a'] . ',' . $o['b'] !== $k || strtolower($o['by']) !== strtolower(seasonAllianceLabel($a))));
        }
    }
    ensureSeasonActualTable($pdo);
    $pdo->prepare('INSERT INTO s7_actual_versions (alliance, state, created_by) VALUES (?, ?, ?)')
        ->execute([seasonOthersKey($me), json_encode(['sh' => [], 'cities' => [], 'others' => $others, 'free' => $state['free']]), $by]);
    $synced = [];
    if ($scan && in_array($me, seasonMapAlliances(), true)) {
        $seen = array_flip(array_filter(array_slice((array)($body['seen'] ?? []), 0, 400), static fn($k) => is_string($k) && preg_match('/^[sc]\d{1,2},\d{1,2}$/', $k)));
        $owners = [];
        foreach ($others as $o) if (empty($o['claim'])) $owners[$o['t'] . $o['a'] . ',' . $o['b']] = $o['by'];
        foreach (array_keys($scanBefore) as $a) if ($seen && seasonScanSync($pdo, $a, $seen, $owners, $by)) $synced[] = seasonAllianceLabel($a);
    }
    jsonOut(200, ['ok' => true, 'ticked' => $ticked, 'released' => $released, 'synced' => $synced]);
}

/** Fuer Mitglieder nur, was der Tag braucht (keine Warnungen, keine Rasterkoordinaten). */
function seasonPublicDay(?array $day): ?array {
    if ($day === null) return null;
    unset($day['warnings']);
    foreach (['strongholds', 'cities', 'release', 'cities_return_items'] as $k) {
        foreach ($day[$k] ?? [] as $i => $x) unset($day[$k][$i]['tile']);
    }
    return $day;
}

/**
 * Aufrufer pruefen: Mitglied der Allianz (oder Betreiber). Wie die uebrigen Lese-Routen zaehlt im Modus
 * 'log' die behauptete Discord-ID, unter 'enforce' nur das gepruefte Token (resolveCallerId).
 * Liefert ['member' => Zeile, 'full' => darf alles sehen (R4/R5, Ehren-R4, Betreiber)].
 */
function seasonPlanCaller(PDO $pdo, string $alliance): array {
    $claim = isset($_GET['discord_id']) ? (string)$_GET['discord_id'] : null;
    $caller = resolveCallerId($pdo, $alliance, $claim);
    $id = $caller['id'];
    if ($id === '') jsonOut(401, ['ok' => false, 'error' => 'Discord-ID fehlt – bitte in lwhub anmelden.', 'code' => 'no_caller']);
    $member = getDiscordMember($pdo, $alliance, $id);
    if (!$member && isSiteAdmin($pdo, $id)) $member = siteViewerMember($id);
    if (!$member) jsonOut(403, ['ok' => false, 'error' => 'Nicht berechtigt']);
    return ['member' => $member, 'full' => memberCanViewAsR4($member)];
}

/** Schreibzugriff fuer den Editor und die Resi: R4/R5 ohne Ehrenrolle. Liefert die Discord-ID. */
function seasonPlanWriter(PDO $pdo, string $alliance, array $body): ?string {
    $w = requireAllianceWriter($pdo, $alliance, 4, true, (string)($body['discord_id'] ?? ''));
    if ($w['rank'] === null || $w['rank'] < 4) jsonOut(403, ['ok' => false, 'error' => 'Nur R4/R5 darf das.']);
    return $w['discord_id'];
}

/** GET /s7-plan – Plaene der Allianz; R4/R5 alles (mit Modell und Raster fuer den Editor), sonst nur der aktuelle Tag. */
function handleSeasonPlans(PDO $pdo, string $alliance): never {
    $caller = seasonPlanCaller($pdo, $alliance);
    $today = seasonPlanToday();
    $actual = seasonActualLoad($pdo, $alliance);
    $guard = seasonCityGuard($pdo, $alliance);
    if ($actual !== null) $actual['guard'] = $guard; // fuer die Warnungen (seasonBuildDays)
    // Mitglieder (nicht R4/R5) sehen nicht, was andere Allianzen nur beantragt haben (z. B. ZpA): weder auf den
    // Karten (actual je Plan, world) noch in Warnungen. Eingenommenes anderer Allianzen bleibt sichtbar.
    if ($actual !== null && !$caller['full']) {
        $actual['others'] = array_values(array_filter($actual['others'] ?? [], static fn($o) => empty($o['claim'])));
    }
    $out = [];
    foreach (seasonPlansForAlliance($pdo, $alliance) as $plan) {
        $variant = $plan['variant'] ?? '';
        if ($variant !== '' && !$caller['full']) continue; // Mitglieder sehen nur den gueltigen Plan
        $idx = seasonPlanCurrentIndex($plan['days'], $today, $variant === '');
        if ($actual !== null) $plan['days'] = seasonApplyActual($plan, $idx, $actual);
        $current = $idx === null ? null : $plan['days'][$idx];
        $item = [
            'id'       => $plan['id'],
            'title'    => $plan['title'],
            'variant'  => $variant,
            'current'  => $caller['full'] ? $current : seasonPublicDay($current),
            'is_today' => $current !== null && $current['date'] === $today,
            'overdue'  => $current !== null && $current['date'] < $today,
            'owned'    => seasonPlanOwned($plan, $idx, $today, $caller['full']),
            'actual'   => $actual !== null ? seasonActualCompare($plan, $idx, $actual, $caller['full']) : null,
            'has_base' => $plan['base_image'] !== '',
            // Ausschnitt der Gesamtkarte, auf den sich alle Positionen dieses Plans beziehen
            'view'     => $plan['crop'] ? seasonView($plan['crop']) : null,
            'marker'   => $plan['crop'] ? seasonMarker($plan['crop']) : null,
            'axes'     => $plan['crop'] ? seasonAxes($plan['crop']) : null,
            // Raster (Lage jeder Kachel) fuer „Wer war wo“ auf allen Karten
            'cells'    => ($plan['crop'] && $plan['model'] !== null) ? seasonCells($plan['crop']) : [],
        ];
        if ($caller['full']) {
            $item['days'] = $plan['days'];
            $item['current_index'] = $idx;
            $item['has_image'] = $plan['image'] !== '';
            $item['source'] = $plan['source'];
            $item['versions'] = $plan['versions'];
            $item['saved_at'] = $plan['saved_at'];
            $item['rev'] = $plan['rev'];
            $item['model'] = $plan['model'];
        }
        $out[] = $item;
    }
    try {
        $resi = seasonResiSummary($pdo, $alliance, seasonResiRows($pdo, $alliance), $today, $caller['full']);
    } catch (\PDOException) {
        $resi = null; // Resi-Log ist eine Zugabe: ohne Tabelle trotzdem den Plan zeigen
    }
    // Ist-Stand selbst (Rasterkoordinaten) nur fuer R4/R5, Mitglieder sehen ihn ueber 'actual' je Plan
    $actualOut = $caller['full'] && $actual !== null
        ? ['sh' => $actual['sh'], 'cities' => $actual['cities'], 'others' => $actual['others'], 'free' => $actual['free'], 'linked' => $actual['linked'],
           'at' => $actual['at'], 'versions' => $actual['versions']] : null;
    // Schutz-Phase je Stadtstufe (Schild auf der Karte)
    $unlock = [];
    for ($lv = 1; $lv <= 7; $lv++) if (($u = seasonCityUnlock($lv)) !== null) $unlock[$lv] = $u;
    jsonOut(200, ['ok' => true, 'today' => $today, 'full' => $caller['full'], 'plans' => $out, 'resi' => $resi, 'actual' => $actualOut,
        // offene geplante Abgaben (S7-Scanner hakt sie ab, wenn die Karte einen anderen Besitzer zeigt)
        'handovers' => $caller['full'] ? seasonHandovers($pdo, $alliance) : [],
        // eigene geplante Einnahmen ohne Haken (S7-Scanner hakt sie ab, wenn die Karte uns dort zeigt)
        'open_takes' => $caller['full'] ? seasonOpenTakes($pdo, $alliance) : [],
        // Allianzen, deren Kacheln der Scan setzt (1DVA), und ob dieser Scan auch deren fremde Kacheln mit eintraegt
        'scan_owners' => array_map('seasonAllianceLabel', array_values(array_intersect(seasonScanAlliances(), seasonSelfAndLinked(strtolower($alliance))))),
        'scan_sync' => in_array(strtolower($alliance), seasonMapAlliances(), true),
        // laufende Schutzzeit je Stadt (7 Tage ab der Einnahme)
        'city_guard' => (object)$guard,
        'city_unlock' => (object)$unlock, 'hold_max' => seasonMap()['hold_max'] ?? null,
        // Verlauf (wer war wo) und fuer uns freigegebene Kacheln: alle Karten, auch fuer Mitglieder (ohne Beantragtes)
        'history' => seasonHistory($pdo, $alliance), 'free' => $actual['free'] ?? [],
        'world' => seasonWorld($pdo, $alliance, $actual, $caller['full'])]);
}

/** Plan der Allianz mit dieser ID oder 404. */
function seasonFindPlan(PDO $pdo, string $alliance, string $id): array {
    foreach (seasonPlansForAlliance($pdo, $alliance) as $p) {
        if ($p['id'] === $id) return $p;
    }
    jsonOut(404, ['ok' => false, 'error' => 'Plan nicht gefunden']);
}

/** Haken eines Plans: [Tag|Liste|a,b => {date, kind, a, b}]. */
function seasonTicks(?array $model): array {
    $out = [];
    foreach ($model['days'] ?? [] as $d) foreach (['done', 'done_cities', 'released', 'dropped'] as $list) foreach ($d[$list] ?? [] as $x) {
        $out["{$d['date']}|$list|$x[0],$x[1]"] = ['date' => $d['date'], 'kind' => $list, 'a' => (int)$x[0], 'b' => (int)$x[1]];
    }
    return $out;
}

/**
 * Haken, die seit dem Stand $base dazukamen (in $now) und durch $new verloren gingen. $base = null (Stand nicht mehr
 * bekannt): alle, die in $new fehlen.
 */
function seasonLostTicks(?array $base, array $now, ?array $new): array {
    $lost = array_diff_key(seasonTicks($now), seasonTicks($new));
    return array_values($base === null ? $lost : array_diff_key($lost, seasonTicks($base)));
}

/**
 * Speichern und Zuruecknehmen nur auf dem neuesten Stand: body.rev = Version, die der Nutzer vor sich hatte. Gibt es eine neuere,
 * wird nichts gespeichert und { ok: false, stale: { at, lost } } geliefert; mit body.force: true gilt es trotzdem.
 * Ohne rev (alte, noch offene Seite) immer 409, damit sie nichts ueberschreibt. $new = Modell nach dem Speichern.
 */
function seasonRequireFresh(PDO $pdo, string $alliance, array $plan, array $body, ?array $new): void {
    if (!isset($body['rev'])) jsonOut(409, ['ok' => false, 'error' => 'Seite ist veraltet, bitte neu laden.']);
    $rev = (int)$body['rev'];
    if ($rev === $plan['rev'] || $plan['model'] === null) return;
    // force gilt nur fuer den Stand, vor dem gewarnt wurde
    if (isset($body['force']) && (int)$body['force'] === $plan['rev']) return;
    $stmt = $pdo->prepare('SELECT model FROM s7_plan_versions WHERE alliance = ? AND plan_id = ? AND id = ?');
    $stmt->execute([$alliance, $plan['id'], $rev]);
    $base = json_decode((string)($stmt->fetchColumn() ?: ''), true);
    jsonOut(200, ['ok' => false, 'stale' => ['rev' => $plan['rev'], 'at' => $plan['saved_at'],
        'lost' => seasonLostTicks(is_array($base) ? $base : null, $plan['model'], $new)]]);
}

/** POST /s7-plan/save {plan, rev, title, model, force?} – neue Version (R4/R5), siehe seasonRequireFresh. */
function handleSeasonPlanSave(PDO $pdo, string $alliance, array $body): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    $plan = seasonFindPlan($pdo, $alliance, (string)($body['plan'] ?? ''));
    try {
        $model = seasonCleanModel($body['model'] ?? null);
    } catch (InvalidArgumentException $e) {
        jsonOut(400, ['ok' => false, 'error' => $e->getMessage()]);
    }
    seasonRequireFresh($pdo, $alliance, $plan, $body, $model);
    $title = seasonCut(trim((string)($body['title'] ?? '')), 0, 120) ?: $plan['title'];
    $pdo->prepare('INSERT INTO s7_plan_versions (alliance, plan_id, title, model, created_by) VALUES (?, ?, ?, ?, ?)')
        ->execute([$alliance, $plan['id'], $title, json_encode($model, JSON_UNESCAPED_UNICODE), $by]);
    jsonOut(200, ['ok' => true]);
}

/** POST /s7-plan/new {title} – leerer Plan auf der Gesamtkarte (R4/R5). */
function handleSeasonPlanNew(PDO $pdo, string $alliance, array $body): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    ensureSeasonPlanTable($pdo);
    $id = 'app-' . bin2hex(random_bytes(4));
    $title = seasonCut(trim((string)($body['title'] ?? '')), 0, 120) ?: 'Neuer Plan';
    $today = seasonPlanToday();
    $pdo->prepare('INSERT INTO s7_plan_versions (alliance, plan_id, title, model, created_by) VALUES (?, ?, ?, ?, ?)')
        ->execute([$alliance, $id, $title, json_encode(['days' => [['date' => $today, 'takes' => [], 'cities' => [], 'release' => [], 'drops' => []]]]), $by]);
    jsonOut(200, ['ok' => true, 'plan' => $id]);
}

/**
 * POST /s7-plan/undo {plan, rev, force?} – letzte Speicherung zuruecknehmen (vorige Version gilt wieder).
 * POST /s7-plan/reset {plan} – Datei-Plan: alle Aenderungen weg (Startstand); App-Plan: loeschen.
 */
function handleSeasonPlanUndoReset(PDO $pdo, string $alliance, array $body, bool $reset): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    $plan = seasonFindPlan($pdo, $alliance, (string)($body['plan'] ?? ''));
    if ($reset && $plan['source'] === 'app') {
        $pdo->prepare('INSERT INTO s7_plan_versions (alliance, plan_id, title, model, created_by) VALUES (?, ?, ?, NULL, ?)')
            ->execute([$alliance, $plan['id'], $plan['title'], $by]);
    } elseif ($reset) {
        $pdo->prepare('DELETE FROM s7_plan_versions WHERE alliance = ? AND plan_id = ?')->execute([$alliance, $plan['id']]);
    } else {
        $prev = $pdo->prepare('SELECT model FROM s7_plan_versions WHERE alliance = ? AND plan_id = ? AND id < ? ORDER BY id DESC LIMIT 1');
        $prev->execute([$alliance, $plan['id'], $plan['rev']]);
        $prevModel = json_decode((string)($prev->fetchColumn() ?: ''), true);
        seasonRequireFresh($pdo, $alliance, $plan, $body, is_array($prevModel) ? $prevModel : null);
        if ($plan['source'] === 'app' && $plan['versions'] <= 1) jsonOut(400, ['ok' => false, 'error' => 'Nichts zum Zurücknehmen']);
        $pdo->prepare('DELETE FROM s7_plan_versions WHERE alliance = ? AND plan_id = ? ORDER BY id DESC LIMIT 1')
            ->execute([$alliance, $plan['id']]);
    }
    jsonOut(200, ['ok' => true]);
}

/**
 * GET /s7-plan/image?plan=<id>[&kind=base] – Bild eines Plans. Gezeichneter Plan nur fuer R4/R5,
 * kind=base (Kartenausschnitt ohne Eintraege) fuer alle Mitglieder der Allianz, kind=full die ganze Serverkarte,
 * kind=goal die ganze Serverkarte mit der Endposition aller Allianzen (nur R4/R5).
 */
function handleSeasonPlanImage(PDO $pdo, string $alliance): never {
    $caller = seasonPlanCaller($pdo, $alliance);
    $base = in_array($_GET['kind'] ?? '', ['base', 'full'], true); // leere Karten: fuer alle Mitglieder
    if (!$base && !$caller['full']) jsonOut(403, ['ok' => false, 'error' => 'Nur R4/R5']);
    $want = (string)($_GET['plan'] ?? '');
    $plans = seasonPlansForAlliance($pdo, $alliance);
    if (($_GET['kind'] ?? '') === 'full') {
        $base = true; $want = 'full';
        $plans = [['id' => 'full', 'base_image' => basename((string)(seasonMap()['full']['base_image'] ?? '')), 'image' => '']];
    }
    if (($_GET['kind'] ?? '') === 'goal') { // nur R4/R5, oben schon geprueft
        $base = true; $want = 'goal';
        $plans = [['id' => 'goal', 'base_image' => basename((string)(seasonMap()['goal']['base_image'] ?? '')), 'image' => '']];
    }
    foreach ($plans as $plan) {
        $name = $base ? $plan['base_image'] : $plan['image'];
        if ($plan['id'] !== $want || $name === '') continue;
        $file = SEASON_PLAN_DIR . '/' . $name;
        $type = match (strtolower(pathinfo($file, PATHINFO_EXTENSION))) {
            'png' => 'image/png', 'jpg', 'jpeg' => 'image/jpeg', 'webp' => 'image/webp', default => '',
        };
        if ($type === '') break;
        header('Content-Type: ' . $type);
        header('Content-Length: ' . filesize($file));
        header('Cache-Control: private, no-store');
        header('X-Content-Type-Options: nosniff');
        readfile($file);
        exit;
    }
    jsonOut(404, ['ok' => false, 'error' => 'Kein Bild']);
}

// ─── Resi-Log (Fluchresistenz) ────────────────────────────────────────────────────────────────────
// Resi gilt pro Spieler. R4/R5 tragen die Werte der Spieler ein (POST /s7-resi), je Spieler und Tag ein Wert.
// Machbar ist eine Stronghold-Stufe, wenn der beste eingetragene Spieler der Allianz ihre Resi erreicht
// (Werte je Stufe: api/data/s7/resi.json). Hochrechnung: je Spieler lineare Steigung der letzten 14 Tage,
// daraus fuer jede Stufe der fruehste Tag, an dem irgendein Spieler sie erreicht.

const SEASON_RESI_TREND_DAYS = 14;

/**
 * Benoetigte Resi je Stronghold-Stufe: [stufe => resi], aufsteigend. Startwerte aus api/data/s7/resi.json,
 * in der App von R4/R5 aenderbar (s7_resi_req, 0 = Stufe unbekannt/aus).
 */
function seasonResiRequirements(PDO $pdo, string $alliance): array {
    $data = json_decode((string)@file_get_contents(SEASON_PLAN_DIR . '/resi.json'), true);
    $out = [];
    foreach ((array)($data['stronghold_resi'] ?? []) as $level => $resi) {
        if ((int)$level > 0 && (int)$resi > 0) $out[(int)$level] = (int)$resi;
    }
    try {
        ensureSeasonResiReqTable($pdo);
        $stmt = $pdo->prepare('SELECT level, resi FROM s7_resi_req WHERE alliance = ?');
        $stmt->execute([$alliance]);
        foreach ($stmt->fetchAll() as $r) {
            if ((int)$r['resi'] > 0) $out[(int)$r['level']] = (int)$r['resi'];
            else unset($out[(int)$r['level']]);
        }
    } catch (\PDOException) { /* ohne Tabelle: Startwerte */ }
    ksort($out);
    return $out;
}

function ensureSeasonResiReqTable(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS s7_resi_req (
            alliance VARCHAR(50) NOT NULL,
            level TINYINT NOT NULL,
            resi INT NOT NULL,
            updated_by VARCHAR(64) NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (alliance, level)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

/** POST /s7-resi/levels {levels: {1: 5000, …, 6: 0}} – Resi je Stufe (R4/R5); 0 oder leer = unbekannt. */
function handleSaveSeasonResiLevels(PDO $pdo, string $alliance, array $body): never {
    $by = seasonPlanWriter($pdo, $alliance, $body);
    ensureSeasonResiReqTable($pdo);
    $stmt = $pdo->prepare('INSERT INTO s7_resi_req (alliance, level, resi, updated_by) VALUES (?, ?, ?, ?)
                           ON DUPLICATE KEY UPDATE resi = VALUES(resi), updated_by = VALUES(updated_by)');
    foreach ((array)($body['levels'] ?? []) as $level => $resi) {
        $level = (int)$level;
        $resi = max(0, min(1000000, (int)$resi));
        if ($level >= 1 && $level <= 7) $stmt->execute([$alliance, $level, $resi, $by]);
    }
    jsonOut(200, ['ok' => true]);
}

function ensureSeasonResiTable(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS s7_resi_log (
            alliance VARCHAR(50) NOT NULL,
            player_id VARCHAR(64) NOT NULL,
            log_date DATE NOT NULL,
            resi INT NOT NULL,
            updated_by VARCHAR(64) NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (alliance, player_id, log_date)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

/** Eintraege der Allianz (aktuelle Namen), aelteste zuerst. */
function seasonResiRows(PDO $pdo, string $alliance): array {
    ensureSeasonResiTable($pdo);
    $stmt = $pdo->prepare("
        SELECT r.player_id, COALESCE(p.current_name, r.player_id) AS name, r.log_date, r.resi
        FROM s7_resi_log r
        LEFT JOIN players p ON p.alliance = r.alliance AND p.player_id = r.player_id
        WHERE r.alliance = ?
        ORDER BY r.log_date, name
    ");
    $stmt->execute([$alliance]);
    return $stmt->fetchAll();
}

/**
 * Stand und Hochrechnung. $withPlayers: Namen und Verlauf je Spieler (nur fuer R4/R5).
 * Liefert ['best' => {resi, date[, name]} | null, 'levels' => [{level, resi, reached, eta}], 'players' => […]].
 */
function seasonResiSummary(PDO $pdo, string $alliance, array $rows, string $today, bool $withPlayers): array {
    $byPlayer = [];
    foreach ($rows as $r) {
        $byPlayer[$r['player_id']]['name'] = $r['name'];
        $byPlayer[$r['player_id']]['points'][] = ['date' => $r['log_date'], 'resi' => (int)$r['resi']];
    }
    $day = static fn(string $d): int => intdiv((int)strtotime($d . ' 00:00:00 UTC'), 86400);
    $todayN = $day($today);
    // Steigung je Tag: alle legen gleich schnell zu, nur der Startwert ist verschieden (z. B. weniger
    // Kartenpakete). Darum eine gemeinsame Steigung aus allen Spielern mit mind. zwei Eintraegen
    // (kleinste Quadrate je Spieler um seinen eigenen Mittelwert, zusammengefasst), letzte 14 Tage.
    $num = 0.0; $den = 0.0;
    $players = [];
    foreach ($byPlayer as $id => $p) {
        $pts = $p['points'];
        usort($pts, static fn($a, $b) => strcmp($a['date'], $b['date']));
        $last = end($pts);
        $recent = array_values(array_filter($pts, static fn($pt) => $day($last['date']) - $day($pt['date']) <= SEASON_RESI_TREND_DAYS));
        $own = null;
        if (count($recent) >= 2) {
            $xs = array_map(static fn($pt) => $day($pt['date']), $recent);
            $ys = array_column($recent, 'resi');
            $mx = array_sum($xs) / count($xs); $my = array_sum($ys) / count($ys);
            $pn = 0.0; $pd = 0.0;
            foreach ($xs as $i => $x) { $pn += ($x - $mx) * ($ys[$i] - $my); $pd += ($x - $mx) ** 2; }
            $num += $pn; $den += $pd;
            if ($pd > 0) $own = $pn / $pd;
        }
        // Stand heute: letzter Eintrag bis heute (ein Wert fuer morgen zaehlt erst ab morgen)
        $now = null;
        foreach ($pts as $pt) if ($day($pt['date']) <= $todayN) $now = $pt;
        $players[] = ['id' => $id, 'name' => $p['name'], 'resi' => $last['resi'], 'date' => $last['date'],
                      'per_day' => $own !== null ? round($own, 1) : null, 'points' => $pts, 'now' => $now];
    }
    $slope = $den > 0 ? $num / $den : null;
    usort($players, static fn($a, $b) => $b['resi'] <=> $a['resi']);

    $levels = [];
    foreach (seasonResiRequirements($pdo, $alliance) as $level => $need) {
        // bis SEASON_RESI_TOLERANCE unter dem Wert ist der Waechter schon zu schaffen (14.12.: 4.500 von 5.000)
        $goal = $need - SEASON_RESI_TOLERANCE;
        $reached = false; $eta = null;
        foreach ($players as $p) {
            if ($p['now'] !== null && $p['now']['resi'] >= $goal) { $reached = true; break; }
            $date = null;
            foreach ($p['points'] as $pt) {                       // eingetragener (auch kuenftiger) Wert reicht
                if ($pt['resi'] >= $goal) { $date = $pt['date']; break; }
            }
            if ($date === null && $slope !== null && $slope > 0) { // sonst gemeinsame Steigung ab dem letzten Wert
                $last = end($p['points']);
                $date = gmdate('Y-m-d', ($day($last['date']) + (int)ceil(($goal - $last['resi']) / $slope)) * 86400);
            }
            if ($date !== null && ($eta === null || $date < $eta)) $eta = $date;
        }
        $levels[] = ['level' => $level, 'resi' => $need, 'reached' => $reached, 'eta' => $reached ? null : $eta];
    }

    $bestNow = null;
    foreach ($players as $p) if ($p['now'] !== null && ($bestNow === null || $p['now']['resi'] > $bestNow['resi'])) $bestNow = $p['now'] + ['name' => $p['name']];
    $best = $bestNow ? ['resi' => $bestNow['resi'], 'date' => $bestNow['date']] : null;
    if ($best && $withPlayers) $best['name'] = $bestNow['name'];
    foreach ($players as &$p) unset($p['now']);
    unset($p);
    return ['best' => $best, 'levels' => $levels, 'tolerance' => SEASON_RESI_TOLERANCE,
            'per_day' => $slope !== null ? round($slope, 1) : null, 'players' => $withPlayers ? $players : []];
}

/** POST /s7-resi {player, resi (leer = Eintrag loeschen), date?} – nur R4/R5. */
function handleSaveSeasonResi(PDO $pdo, string $alliance, array $body): never {
    $writerId = seasonPlanWriter($pdo, $alliance, $body);
    $name = trim((string)($body['player'] ?? ''));
    $date = (string)($body['date'] ?? '');
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
        $date = (new DateTimeImmutable('now', new DateTimeZone(SEASON_PLAN_TZ)))->format('Y-m-d');
    }
    $stmt = $pdo->prepare('SELECT player_id, current_name FROM players WHERE alliance = ? AND is_active = 1 AND LOWER(current_name) = LOWER(?) LIMIT 1');
    $stmt->execute([$alliance, $name]);
    $player = $stmt->fetch();
    if (!$player) jsonOut(404, ['ok' => false, 'error' => 'Mitglied nicht gefunden']);
    ensureSeasonResiTable($pdo);
    $raw = $body['resi'] ?? null;
    if ($raw === null || $raw === '') {
        $pdo->prepare('DELETE FROM s7_resi_log WHERE alliance = ? AND player_id = ? AND log_date = ?')
            ->execute([$alliance, $player['player_id'], $date]);
    } else {
        $resi = (int)$raw;
        if ($resi < 0 || $resi > 1000000) jsonOut(400, ['ok' => false, 'error' => 'Ungültiger Resi-Wert']);
        $pdo->prepare('
            INSERT INTO s7_resi_log (alliance, player_id, log_date, resi, updated_by) VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE resi = VALUES(resi), updated_by = VALUES(updated_by)
        ')->execute([$alliance, $player['player_id'], $date, $resi, $writerId]);
    }
    jsonOut(200, ['ok' => true, 'player' => $player['current_name'], 'date' => $date]);
}
