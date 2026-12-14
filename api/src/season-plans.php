<?php
declare(strict_types=1);

// ─── Season-Plaene (S7 Plan, Seite /s7/plan) ─────────────────────────────────────────────────────
// Daten liegen als Dateien in api/data/s7/ (per api/data/.htaccess nicht direkt abrufbar):
//   *.json: { "<allianz>": { "title", "image", "days": [ { "date": "2026-12-14", "label", "summary", … } ] } }
//           Statt eines Plans darf auch eine Liste von Plaenen stehen. Allianz Gross/Klein egal.
//   Bilder: Dateiname aus "image" (ganzer Plan, nur R4/R5) und "base_image" (Kartenausschnitt ohne Eintraege,
//           fuer alle: darauf zeichnet die Seite die heutigen Kacheln ein, Positionen x/y je Kachel im JSON).
// Neuer oder geaenderter Plan: JSON und Bild in den Ordner legen und deployen, sonst nichts.
//
// Sichtbarkeit: jede Allianz sieht nur ihre eigenen Plaene. R4/R5 (auch Ehren-R4, Betreiber) bekommen alle
// Tage und das Bild, alle anderen Mitglieder nur den heutigen Eintrag (an Tagen ohne Eintrag den naechsten).

const SEASON_PLAN_DIR = __DIR__ . '/../data/s7';
const SEASON_PLAN_TZ = 'Europe/Berlin';

/** Alle Plaene der Allianz, je mit 'id', 'title', 'image' (Dateiname oder ''), 'days' (nach Datum sortiert). */
function seasonPlansForAlliance(string $alliance): array {
    $plans = [];
    $files = glob(SEASON_PLAN_DIR . '/*.json') ?: [];
    sort($files);
    foreach ($files as $file) {
        $data = json_decode((string)file_get_contents($file), true);
        if (!is_array($data)) continue;
        $base = strtolower((string)preg_replace('/[^a-z0-9]+/i', '-', basename($file, '.json')));
        foreach ($data as $key => $entry) {
            if (strcasecmp((string)$key, $alliance) !== 0 || !is_array($entry)) continue;
            $list = array_is_list($entry) ? $entry : [$entry];
            foreach ($list as $i => $plan) {
                if (!is_array($plan) || !is_array($plan['days'] ?? null)) continue;
                $days = array_values(array_filter($plan['days'], static fn($d) =>
                    is_array($d) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($d['date'] ?? ''))));
                usort($days, static fn($a, $b) => strcmp($a['date'], $b['date']));
                $image = basename((string)($plan['image'] ?? ''));
                $baseImage = basename((string)($plan['base_image'] ?? ''));
                $plans[] = [
                    'id'    => $base . '-' . strtolower((string)$key) . '-' . $i,
                    'title' => (string)($plan['title'] ?? 'Plan'),
                    'image' => ($image !== '' && is_file(SEASON_PLAN_DIR . '/' . $image)) ? $image : '',
                    'base_image' => ($baseImage !== '' && is_file(SEASON_PLAN_DIR . '/' . $baseImage)) ? $baseImage : '',
                    'marker' => is_array($plan['marker'] ?? null) ? $plan['marker'] : null,
                    'days'  => $days,
                ];
            }
        }
    }
    return $plans;
}

/** Heute (Europe/Berlin). Lokal laesst sich das Datum zum Testen mit ?today=YYYY-MM-DD setzen. */
function seasonPlanToday(): string {
    $override = (string)($_GET['today'] ?? '');
    if (isLocalRequest() && preg_match('/^\d{4}-\d{2}-\d{2}$/', $override)) return $override;
    return (new DateTimeImmutable('now', new DateTimeZone(SEASON_PLAN_TZ)))->format('Y-m-d');
}

/** Index des heutigen Tages, sonst des naechsten anstehenden; null, wenn der Plan vorbei ist. */
function seasonPlanCurrentIndex(array $days, string $today): ?int {
    foreach ($days as $i => $d) {
        if ($d['date'] >= $today) return $i;
    }
    return null;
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

/** GET /s7-plan – Plaene der Allianz; R4/R5 alles, sonst nur der aktuelle Tag. */
function handleSeasonPlans(PDO $pdo, string $alliance): never {
    $caller = seasonPlanCaller($pdo, $alliance);
    $today = seasonPlanToday();
    $out = [];
    foreach (seasonPlansForAlliance($alliance) as $plan) {
        $idx = seasonPlanCurrentIndex($plan['days'], $today);
        $current = $idx === null ? null : $plan['days'][$idx];
        $item = [
            'id'      => $plan['id'],
            'title'   => $plan['title'],
            'current' => $current,
            'is_today' => $current !== null && $current['date'] === $today,
            'has_base' => $plan['base_image'] !== '',
            'marker'  => $plan['marker'],
        ];
        if ($caller['full']) {
            $item['days'] = $plan['days'];
            $item['current_index'] = $idx;
            $item['has_image'] = $plan['image'] !== '';
        }
        $out[] = $item;
    }
    try {
        $resi = seasonResiSummary(seasonResiRows($pdo, $alliance), $today, $caller['full']);
    } catch (\PDOException) {
        $resi = null; // Resi-Log ist eine Zugabe: ohne Tabelle trotzdem den Plan zeigen
    }
    jsonOut(200, ['ok' => true, 'today' => $today, 'full' => $caller['full'], 'plans' => $out, 'resi' => $resi]);
}

/**
 * GET /s7-plan/image?plan=<id>[&kind=base] – Bild eines Plans. Ganzer Plan nur fuer R4/R5,
 * kind=base (Kartenausschnitt ohne Eintraege) fuer alle Mitglieder der Allianz.
 */
function handleSeasonPlanImage(PDO $pdo, string $alliance): never {
    $caller = seasonPlanCaller($pdo, $alliance);
    $base = ($_GET['kind'] ?? '') === 'base';
    if (!$base && !$caller['full']) jsonOut(403, ['ok' => false, 'error' => 'Nur R4/R5']);
    $want = (string)($_GET['plan'] ?? '');
    foreach (seasonPlansForAlliance($alliance) as $plan) {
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

/** Benoetigte Resi je Stronghold-Stufe: [stufe => resi], aufsteigend. */
function seasonResiRequirements(): array {
    $data = json_decode((string)@file_get_contents(SEASON_PLAN_DIR . '/resi.json'), true);
    $out = [];
    foreach ((array)($data['stronghold_resi'] ?? []) as $level => $resi) {
        if ((int)$level > 0 && (int)$resi > 0) $out[(int)$level] = (int)$resi;
    }
    ksort($out);
    return $out;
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
function seasonResiSummary(array $rows, string $today, bool $withPlayers): array {
    $byPlayer = [];
    foreach ($rows as $r) {
        $byPlayer[$r['player_id']]['name'] = $r['name'];
        $byPlayer[$r['player_id']]['points'][] = ['date' => $r['log_date'], 'resi' => (int)$r['resi']];
    }
    $day = static fn(string $d): int => intdiv((int)strtotime($d . ' 00:00:00 UTC'), 86400);
    $players = [];
    foreach ($byPlayer as $id => $p) {
        $last = end($p['points']);
        // Steigung je Tag (kleinste Quadrate) aus den letzten 14 Tagen vor dem letzten Eintrag
        $recent = array_values(array_filter($p['points'], static fn($pt) => $day($last['date']) - $day($pt['date']) <= SEASON_RESI_TREND_DAYS));
        $slope = null;
        if (count($recent) >= 2) {
            $n = count($recent);
            $xs = array_map(static fn($pt) => $day($pt['date']), $recent);
            $ys = array_column($recent, 'resi');
            $mx = array_sum($xs) / $n; $my = array_sum($ys) / $n;
            $num = 0.0; $den = 0.0;
            foreach ($xs as $i => $x) { $num += ($x - $mx) * ($ys[$i] - $my); $den += ($x - $mx) ** 2; }
            if ($den > 0) $slope = $num / $den;
        }
        $players[] = ['id' => $id, 'name' => $p['name'], 'resi' => $last['resi'], 'date' => $last['date'],
                      'per_day' => $slope !== null ? round($slope, 1) : null, 'points' => $p['points']];
    }
    usort($players, static fn($a, $b) => $b['resi'] <=> $a['resi']);

    $levels = [];
    foreach (seasonResiRequirements() as $level => $need) {
        $reached = false; $eta = null;
        foreach ($players as $p) {
            if ($p['resi'] >= $need) { $reached = true; break; }
            if ($p['per_day'] !== null && $p['per_day'] > 0) {
                $days = (int)ceil(($need - $p['resi']) / $p['per_day']);
                $date = gmdate('Y-m-d', ($day($p['date']) + $days) * 86400);
                if ($eta === null || $date < $eta) $eta = $date;
            }
        }
        $levels[] = ['level' => $level, 'resi' => $need, 'reached' => $reached, 'eta' => $reached ? null : $eta];
    }

    $best = $players ? ['resi' => $players[0]['resi'], 'date' => $players[0]['date']] : null;
    if ($best && $withPlayers) $best['name'] = $players[0]['name'];
    return ['best' => $best, 'levels' => $levels, 'players' => $withPlayers ? $players : []];
}

/** POST /s7-resi {player, resi (leer = Eintrag loeschen), date?} – nur R4/R5. */
function handleSaveSeasonResi(PDO $pdo, string $alliance, array $body): never {
    $writer = requireAllianceWriter($pdo, $alliance, 4, true, (string)($body['discord_id'] ?? ''));
    if ($writer['rank'] === null || $writer['rank'] < 4) jsonOut(403, ['ok' => false, 'error' => 'Nur R4/R5 darf das.']);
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
        ')->execute([$alliance, $player['player_id'], $date, $resi, $writer['discord_id']]);
    }
    jsonOut(200, ['ok' => true, 'player' => $player['current_name'], 'date' => $date]);
}
