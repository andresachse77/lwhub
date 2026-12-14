<?php
declare(strict_types=1);

// ─── Season-Plaene (S7 Plan, Seite /s7/plan) ─────────────────────────────────────────────────────
// Daten liegen als Dateien in api/data/s7/ (per api/data/.htaccess nicht direkt abrufbar):
//   *.json: { "<allianz>": { "title", "image", "days": [ { "date": "2026-12-14", "label", "summary", … } ] } }
//           Statt eines Plans darf auch eine Liste von Plaenen stehen. Allianz Gross/Klein egal.
//   Bilder: Dateiname aus "image", im selben Ordner.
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
                $plans[] = [
                    'id'    => $base . '-' . strtolower((string)$key) . '-' . $i,
                    'title' => (string)($plan['title'] ?? 'Plan'),
                    'image' => ($image !== '' && is_file(SEASON_PLAN_DIR . '/' . $image)) ? $image : '',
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
        ];
        if ($caller['full']) {
            $item['days'] = $plan['days'];
            $item['current_index'] = $idx;
            $item['has_image'] = $plan['image'] !== '';
        }
        $out[] = $item;
    }
    jsonOut(200, ['ok' => true, 'today' => $today, 'full' => $caller['full'], 'plans' => $out]);
}

/** GET /s7-plan/image?plan=<id> – Bild eines Plans, nur fuer R4/R5. */
function handleSeasonPlanImage(PDO $pdo, string $alliance): never {
    $caller = seasonPlanCaller($pdo, $alliance);
    if (!$caller['full']) jsonOut(403, ['ok' => false, 'error' => 'Nur R4/R5']);
    $want = (string)($_GET['plan'] ?? '');
    foreach (seasonPlansForAlliance($alliance) as $plan) {
        if ($plan['id'] !== $want || $plan['image'] === '') continue;
        $file = SEASON_PLAN_DIR . '/' . $plan['image'];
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
