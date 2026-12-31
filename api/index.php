<?php
declare(strict_types=1);

// ─── Config ───────────────────────────────────────────────────────────────────
$configFile = __DIR__ . '/../config.php';
if (file_exists($configFile)) {
    require $configFile;
}

$ALLIANCE           = getenv('INY_ALLIANCE') ?: (defined('INY_ALLIANCE') ? INY_ALLIANCE : 'INY');

$DB_HOST   = getenv('MYSQL_HOST')     ?: (defined('MYSQL_HOST')     ? MYSQL_HOST     : '');
$DB_PORT   = (int)(getenv('MYSQL_PORT') ?: (defined('MYSQL_PORT')   ? MYSQL_PORT     : 3306));
$DB_NAME   = getenv('MYSQL_DATABASE') ?: (defined('MYSQL_DATABASE') ? MYSQL_DATABASE : '');
$DB_USER   = getenv('MYSQL_USER')     ?: (defined('MYSQL_USER')     ? MYSQL_USER     : '');
$DB_PASS   = getenv('MYSQL_PASSWORD') ?: (defined('MYSQL_PASSWORD') ? MYSQL_PASSWORD : '');
$DB_SSL_CA = getenv('MYSQL_SSL_CA')   ?: (defined('MYSQL_SSL_CA')   ? MYSQL_SSL_CA   : '');

// Auth-Pruefung (Konzept v2): 'off' = wie bisher, 'log' = nur protokollieren, 'enforce' = blockieren.
// Standard 'log' blockiert nichts, daher muss config.php auf dem Server nicht angepasst werden.
// Ausgewertet in lwhubAuthMode() (src/caller-auth.php); Ehrenrollen sind in jedem Modus nur Leser.
$AUTH_MODE = strtolower(trim((string)(getenv('LWHUB_AUTH_MODE') ?: (defined('LWHUB_AUTH_MODE') ? LWHUB_AUTH_MODE : 'log'))));
if (!in_array($AUTH_MODE, ['off', 'log', 'enforce'], true)) {
    $AUTH_MODE = 'log';
}

// ─── CORS ─────────────────────────────────────────────────────────────────────
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET,POST,PUT,DELETE,OPTIONS');
header('Access-Control-Allow-Headers: content-type,authorization,x-discord-id');
header('Cache-Control: no-store');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

header('Content-Type: application/json; charset=utf-8');

// ─── Modules ──────────────────────────────────────────────────────────────────
// helpers.php must be first — it defines parseProtectedR4Names() used above
require_once __DIR__ . '/src/helpers.php';

$PROTECTED_R4_NAMES = parseProtectedR4Names(getenv('INY_PROTECTED_R4_NAMES') ?: (defined('INY_PROTECTED_R4_NAMES') ? INY_PROTECTED_R4_NAMES : 'Lion Tooth'));

require_once __DIR__ . '/src/db-setup.php';
require_once __DIR__ . '/src/auth.php';
require_once __DIR__ . '/src/caller-auth.php';
require_once __DIR__ . '/src/power-trend.php';
require_once __DIR__ . '/src/scan-flags.php';
require_once __DIR__ . '/src/week-roster.php';
require_once __DIR__ . '/src/event-compare.php';
require_once __DIR__ . '/src/special-events.php';
require_once __DIR__ . '/src/alliance.php';
require_once __DIR__ . '/src/presence-chat.php';
require_once __DIR__ . '/src/members.php';
require_once __DIR__ . '/src/beruf-history.php';
require_once __DIR__ . '/src/entries.php';
require_once __DIR__ . '/src/week-retention.php';
require_once __DIR__ . '/src/access-requests.php';
require_once __DIR__ . '/src/admin.php';
require_once __DIR__ . '/src/api-tokens.php';
require_once __DIR__ . '/src/archive.php';
require_once __DIR__ . '/src/my-chars.php';
require_once __DIR__ . '/src/teams.php';
require_once __DIR__ . '/src/zug.php';
require_once __DIR__ . '/src/scan-uploads.php';
require_once __DIR__ . '/src/season-plans.php';
require_once __DIR__ . '/src/client-errors.php';

// ─── Route parsing ────────────────────────────────────────────────────────────
$requestUri = $_SERVER['REQUEST_URI'] ?? '/';
$scriptDir  = rtrim(dirname($_SERVER['SCRIPT_NAME'] ?? ''), '/');
$path       = parse_url($requestUri, PHP_URL_PATH) ?? '/';
// Nur ganze Segmente abschneiden: sonst wird aus /api-tokens "-tokens"
if ($scriptDir !== '' && ($path === $scriptDir || str_starts_with($path, $scriptDir . '/'))) {
    $path = substr($path, strlen($scriptDir));
}
$path     = '/' . ltrim($path, '/');
$segments = array_values(array_filter(explode('/', $path)));
$segments = array_map('rawurldecode', $segments);
$method   = $_SERVER['REQUEST_METHOD'];

$rawBody = file_get_contents('php://input');
$body    = [];
if ($rawBody !== '' && $rawBody !== false) {
    $body = json_decode($rawBody, true, 512, JSON_THROW_ON_ERROR) ?? [];
}

// ─── Main dispatch ────────────────────────────────────────────────────────────
try {
    if (empty($DB_HOST) || empty($DB_NAME) || empty($DB_USER)) {
        jsonOut(500, ['error' => 'Datenbank nicht konfiguriert. Bitte config.php anlegen.']);
    }

    $pdo = openDb($DB_HOST, $DB_PORT, $DB_NAME, $DB_USER, $DB_PASS, $DB_SSL_CA);
    ensureRankChangeLogTable($pdo, $ALLIANCE);
    ensureAlliancesTable($pdo);
    upsertAllianceFromConfig($pdo, $ALLIANCE);
    ensureSiteAdminsTable($pdo);
    ensurePreferredLanguageColumn($pdo);
    ensureBerufColumns($pdo);
    ensureBerufHistoryTable($pdo);
    ensureHonorRoleColumn($pdo);
    ensureMemberTeamTables($pdo);
    ensureScannerColumns($pdo);
    ensurePlayerMetricsTable($pdo);
    ensureApiTokensTable($pdo);
    ensureScannerV2Columns($pdo);
    ensureMetricsValueKey($pdo);
    ensureApiAuthTables($pdo);
    ensureVsSparFlag($pdo);
    ensureEventStoerFlag($pdo);
    ensureScanFlagLocksTable($pdo);
    seedProtectedAdmins($pdo, $PROTECTED_R4_NAMES);
    enforceProtectedRanks($pdo, $ALLIANCE, $PROTECTED_R4_NAMES);
    try {
        $pdo->exec("ALTER TABLE player_identities DROP INDEX uq_player_discord");
    } catch (\PDOException) { /* already dropped or doesn't exist */ }

    if (isset($_GET['alliance']) && trim($_GET['alliance']) !== '') {
        $ALLIANCE = trim($_GET['alliance']);
    }

    // GET /health
    if ($method === 'GET' && $path === '/health') {
        handleHealth($pdo, $ALLIANCE);
    }

    // Fehlerprotokoll aus dem Browser (src/client-errors.php)
    if ($method === 'POST' && $path === '/client-error') {
        handlePostClientError($pdo, $body);
    }
    if ($method === 'GET' && $path === '/client-errors') {
        $dId = '';
        try { $dId = normalizeDiscordId($_GET['discord_id'] ?? ''); } catch (\InvalidArgumentException) {}
        handleListClientErrors($pdo, $dId);
    }

    // GET /verify-discord
    if ($method === 'GET' && $path === '/verify-discord') {
        handleVerifyDiscord($pdo, $ALLIANCE);
    }

    // GET /member-history
    if ($method === 'GET' && $path === '/member-history') {
        handleMemberHistory($pdo, $ALLIANCE);
    }

    // GET /tab-html
    if ($method === 'GET' && $path === '/tab-html') {
        handleTabHtml($pdo, $ALLIANCE);
    }

    // GET /s7-plan, /s7-plan/image (Season-Plaene, src/season-plans.php)
    if ($method === 'GET' && $path === '/s7-plan') {
        handleSeasonPlans($pdo, $ALLIANCE);
    }
    if ($method === 'GET' && $path === '/s7-plan/image') {
        handleSeasonPlanImage($pdo, $ALLIANCE);
    }
    if ($method === 'POST' && $path === '/s7-resi') {
        handleSaveSeasonResi($pdo, $ALLIANCE, $body);
    }
    if ($method === 'POST' && $path === '/s7-resi/levels') {
        handleSaveSeasonResiLevels($pdo, $ALLIANCE, $body);
    }
    if ($method === 'POST' && $path === '/s7-plan/save') {
        handleSeasonPlanSave($pdo, $ALLIANCE, $body);
    }
    if ($method === 'POST' && $path === '/s7-plan/new') {
        handleSeasonPlanNew($pdo, $ALLIANCE, $body);
    }
    if ($method === 'POST' && ($path === '/s7-plan/undo' || $path === '/s7-plan/reset')) {
        handleSeasonPlanUndoReset($pdo, $ALLIANCE, $body, $path === '/s7-plan/reset');
    }
    if ($method === 'POST' && $path === '/s7-actual') {
        handleSeasonActualSave($pdo, $ALLIANCE, $body);
    }
    if ($method === 'POST' && $path === '/s7-guard') {
        handleSeasonGuardSave($pdo, $ALLIANCE, $body);
    }

    // POST /discord-profile-cache
    if ($method === 'POST' && $path === '/discord-profile-cache') {
        handleCacheDiscordProfile($pdo, $ALLIANCE, $body);
    }

    // GET /rank-change-log
    if ($method === 'GET' && $path === '/rank-change-log') {
        handleListRankChangeLog($pdo, $ALLIANCE);
    }

    // presence
    if ($method === 'GET' && $path === '/presence') {
        handlePresenceList($pdo, $ALLIANCE);
    }
    if ($method === 'POST' && $path === '/presence') {
        handlePresencePing($pdo, $ALLIANCE, $body);
    }

    // chat
    if ($method === 'GET' && $path === '/chat') {
        handleGetChat($pdo, $ALLIANCE);
    }
    if ($method === 'POST' && $path === '/chat') {
        handlePostChat($pdo, $ALLIANCE, $body);
    }
    if ($method === 'DELETE' && count($segments) === 2 && $segments[0] === 'chat') {
        handleDeleteChatMessage($pdo, $ALLIANCE, $segments[1], $body);
    }

    // GET /members
    if ($method === 'GET' && count($segments) === 1 && $segments[0] === 'members') {
        handleGetMembers($pdo, $ALLIANCE);
    }

    // teams
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'my-teams') {
        handleGetMyTeams($pdo, $ALLIANCE, $segments[1]);
    }
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'teams') {
        handleGetMemberTeams($pdo, $ALLIANCE, $segments[1]);
    }
    if ($method === 'POST' && count($segments) === 2 && $segments[0] === 'my-teams') {
        handleSaveMyTeams($pdo, $ALLIANCE, $segments[1], $body);
    }
    if ($method === 'POST' && count($segments) === 2 && $segments[0] === 'teams') {
        handleSaveMemberTeams($pdo, $ALLIANCE, $segments[1], $body);
    }
    if ($method === 'GET' && $path === '/alliance-teams') {
        handleGetAllianceTeams($pdo, $ALLIANCE);
    }

    // POST /members
    if ($method === 'POST' && count($segments) === 1 && $segments[0] === 'members') {
        handleAddMember($pdo, $ALLIANCE, $body, $PROTECTED_R4_NAMES);
    }

    // POST /members/{name}/swap-id-to-discord
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'swap-id-to-discord') {
        handleSwapIdToDiscord($pdo, $ALLIANCE, $segments[1]);
    }

    // Berufe-Verlauf (beruf-history.php)
    if ($method === 'GET' && $path === '/beruf-history') {
        handleGetBerufHistory($pdo, $ALLIANCE);
    }
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'beruf-history') {
        handleGetBerufSnapshot($pdo, $ALLIANCE, $segments[1]);
    }
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'beruf-history' && $segments[2] === 'restore') {
        handleRestoreBerufSnapshot($pdo, $ALLIANCE, $segments[1], $body);
    }

    // PUT /members/{name}/beruf
    if ($method === 'PUT' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'beruf') {
        handleSaveMemberBeruf($pdo, $ALLIANCE, $segments[1], $body);
    }

    // PUT /members/{name}/language
    if ($method === 'PUT' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'language') {
        handleSetMemberLanguage($pdo, $ALLIANCE, $segments[1], $body);
    }

    // PUT /members/{name}
    if ($method === 'PUT' && count($segments) === 2 && $segments[0] === 'members') {
        handleUpdateMember($pdo, $ALLIANCE, $segments[1], $body, $PROTECTED_R4_NAMES);
    }

    // POST /members/{name}/transfer
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'transfer') {
        handleTransferPlayer($pdo, $ALLIANCE, $segments[1], $body);
    }

    // POST /members/{name}/merge – Duplikat (aktiv oder archiviert) in diesen Spieler zusammenfuehren
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'merge') {
        handleMergePlayer($pdo, $ALLIANCE, $segments[1], $body);
    }

    // DELETE /members/{name}
    if ($method === 'DELETE' && count($segments) === 2 && $segments[0] === 'members') {
        handleDeleteMember($pdo, $ALLIANCE, $segments[1], $body);
    }

    // access-requests
    if ($segments[0] === 'access-requests') {
        if ($method === 'GET'  && count($segments) === 1) handleListAccessRequests($pdo, $ALLIANCE);
        if ($method === 'POST' && count($segments) === 1) handleSubmitAccessRequest($pdo, $ALLIANCE, $body);
        if ($method === 'POST' && count($segments) === 3 && $segments[2] === 'resolve') {
            handleResolveAccessRequest($pdo, $ALLIANCE, $segments[1], $body);
        }
    }

    // GET /scans/uploads – wer hat wann gescannt (scan-uploads.php)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'uploads') {
        handleListScanUploads($pdo, $ALLIANCE);
    }

    // GET /scans/my-alliances – Allianzen mit eigenen Chars (fuer die Allianz-Auswahl im Scanner)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'my-alliances') {
        handleScannerMyAlliances($pdo);
    }

    // GET /scans/access – darf der angemeldete Nutzer fuer ?alliance= scannen? (R4/R5 oder Site-Admin)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'access') {
        handleScannerAccess($pdo, $ALLIANCE);
    }

    // GET /scans/vs-week – gescannte VS-Wochenpunkte je Spieler fuer das VS-Event (R4/R5)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'vs-week') {
        handleVsWeek($pdo, $ALLIANCE);
    }

    // GET /scans/donation-week – gescannte Wochenspenden je Spieler fuer das Spenden-Event (R4/R5)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'donation-week') {
        handleDonationWeek($pdo, $ALLIANCE);
    }

    // POST /scans/sparwoche – KW als VS-Sparwoche markieren (R4/R5)
    if ($method === 'POST' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'sparwoche') {
        handleSetSparwoche($pdo, $ALLIANCE, $body);
    }

    // GET /scans/power-history – Kampfkraft je Spieler und Tag fuer die Trend-Seite (R4/R5)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'power-history') {
        handlePowerHistory($pdo, $ALLIANCE);
    }

    // GET /scans/event-compare – Kampfkraft und Kills vor/nach einem Event (Ansehen wie der Trend)
    if ($method === 'GET' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'event-compare') {
        handleEventCompare($pdo, $ALLIANCE);
    }

    // POST /scans/desert-flags – Wueste-Haekchen einer KW aus dem Scanner (scan-flags.php)
    if ($method === 'POST' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'desert-flags') {
        handleDesertFlags($pdo, $ALLIANCE, $body);
    }

    // POST /scans/sync
    if ($method === 'POST' && count($segments) === 2 && $segments[0] === 'scans' && $segments[1] === 'sync') {
        handleSyncScans($pdo, $ALLIANCE, $body, $PROTECTED_R4_NAMES);
    }

    // GET /week-roster?year_week=2642 – wer in dieser Woche in der Allianz war (week-roster.php)
    if ($method === 'GET' && $path === '/week-roster') {
        handleWeekRoster($pdo, $ALLIANCE);
    }

    // entries
    if ($segments[0] === 'entries') {
        $kw = (int)($segments[1] ?? 0);
        if (!$kw) jsonOut(400, ['error' => 'Ungueltige KW']);
        if ($method === 'GET'    && count($segments) === 2) handleGetEntries($pdo, $ALLIANCE, $kw);
        if ($method === 'POST'   && count($segments) === 2) handleSaveEntry($pdo, $ALLIANCE, $kw, $body, $PROTECTED_R4_NAMES);
        if ($method === 'DELETE' && count($segments) === 3) handleDeleteEntry($pdo, $ALLIANCE, $kw, $segments[2], $body);
    }

    // GET/POST /special-events – Spezialevent je KW (Name, Tag, Zeitfenster oder "kein Event")
    if (count($segments) === 1 && $segments[0] === 'special-events') {
        if ($method === 'GET') handleGetSpecialEvents($pdo, $ALLIANCE);
        if ($method === 'POST') handleSaveSpecialEvent($pdo, $ALLIANCE, $body);
    }
    // POST /alliance-events – eigene Events der Allianz (anlegen, aendern, loeschen, aus Spezialevent umwandeln)
    if ($method === 'POST' && count($segments) === 1 && $segments[0] === 'alliance-events') {
        handleSaveAllianceEvent($pdo, $ALLIANCE, $body);
    }

    // GET /se-inactive
    if ($method === 'GET' && count($segments) === 1 && $segments[0] === 'se-inactive') {
        handleGetSeInactive($pdo, $ALLIANCE);
    }

    // GET /ranking-history
    if ($method === 'GET' && count($segments) === 1 && $segments[0] === 'ranking-history') {
        handleGetRankingHistory($pdo, $ALLIANCE);
    }

    // POST /apply-rank-change
    if ($method === 'POST' && count($segments) === 1 && $segments[0] === 'apply-rank-change') {
        handleApplyRankChange($pdo, $ALLIANCE, $body, $PROTECTED_R4_NAMES);
    }

    // GET /alliance-config
    if ($method === 'GET' && $path === '/alliance-config') {
        handleGetAllianceConfig($pdo, $ALLIANCE);
    }
    // POST /alliance-config
    if ($method === 'POST' && $path === '/alliance-config') {
        handleSetAllianceConfig($pdo, $ALLIANCE, $body);
    }

    // GET /alliances
    if ($method === 'GET' && $path === '/alliances') {
        handleGetAlliances($pdo);
    }
    // GET /alliances/open
    if ($method === 'GET' && $path === '/alliances/open') {
        handleGetOpenAlliances($pdo);
    }
    // POST /alliances
    if ($method === 'POST' && $path === '/alliances') {
        handleCreateAlliance($pdo, $body);
    }
    // PUT /alliances/{short_name}
    if ($method === 'PUT' && count($segments) === 2 && $segments[0] === 'alliances') {
        handleUpdateAlliance($pdo, $segments[1], $body);
    }

    // GET /archived-players
    if ($method === 'GET' && $path === '/archived-players') {
        $dId = '';
        try { $dId = normalizeDiscordId($_GET['discord_id'] ?? ''); } catch (\InvalidArgumentException) {}
        handleGetArchivedPlayers($pdo, $dId);
    }
    // POST /archived-players/{archive_id}/restore
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'archived-players' && $segments[2] === 'restore') {
        handleRestorePlayer($pdo, $segments[1], $body);
    }

    // GET /admins
    if ($method === 'GET' && $path === '/admins') {
        $dId = '';
        try { $dId = normalizeDiscordId($_GET['discord_id'] ?? ''); } catch (\InvalidArgumentException) {}
        handleGetAdmins($pdo, $dId);
    }
    // POST /admins
    if ($method === 'POST' && $path === '/admins') {
        handleGrantAdmin($pdo, $body);
    }
    // DELETE /admins/{discord_id}
    if ($method === 'DELETE' && count($segments) === 2 && $segments[0] === 'admins') {
        handleRevokeAdmin($pdo, $segments[1], $body);
    }

    // GET /api-tokens?alliance= – App-Tokens der Allianz (nur R5 dieser Allianz, ohne Hash)
    if ($method === 'GET' && $path === '/api-tokens') {
        handleListApiTokens($pdo, $ALLIANCE);
    }
    // POST /api-tokens – Token anlegen, Klartext steht nur in dieser Antwort
    if ($method === 'POST' && $path === '/api-tokens') {
        handleCreateApiToken($pdo, $ALLIANCE, $body);
    }
    // DELETE /api-tokens/{token_id} – widerrufen (is_active = 0)
    if ($method === 'DELETE' && count($segments) === 2 && $segments[0] === 'api-tokens') {
        handleRevokeApiToken($pdo, $ALLIANCE, $segments[1], $body);
    }

    // GET /my-chars
    if ($method === 'GET' && $path === '/my-chars') {
        $dId = '';
        try { $dId = normalizeDiscordId($_GET['discord_id'] ?? ''); } catch (\InvalidArgumentException) {}
        handleGetMyChars($pdo, $dId);
    }
    // POST /my-chars/active
    if ($method === 'POST' && $path === '/my-chars/active') {
        handleSetActiveChar($pdo, $body);
    }

    // POST /members/{name}/self-rename
    if ($method === 'POST' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'self-rename') {
        handleSelfRename($pdo, $ALLIANCE, $segments[1], $body);
    }
    // GET /members/{name}/name-history
    if ($method === 'GET' && count($segments) === 3 && $segments[0] === 'members' && $segments[2] === 'name-history') {
        handleGetNameHistory($pdo, $ALLIANCE, $segments[1]);
    }

    // ─── Zug-Scheduler routes ─────────────────────────────────────────────────
    if (count($segments) >= 2 && $segments[0] === 'zug') {
        ensureZugTables($pdo, $ALLIANCE);
        $zugSub   = $segments[1] ?? '';
        $zugId    = rawurldecode($segments[2] ?? '');
        $zugExtra = $segments[3] ?? '';

        if ($method === 'GET'    && $zugSub === 'rulesets' && $zugId === '')   handleGetZugRulesets($pdo, $ALLIANCE);
        if ($method === 'POST'   && $zugSub === 'rulesets' && $zugId === '')   { requireZugR4($pdo, $ALLIANCE, $body); handleSaveZugRuleset($pdo, $ALLIANCE, $body); }
        if ($method === 'DELETE' && $zugSub === 'rulesets' && $zugId !== '')   { requireZugR4($pdo, $ALLIANCE, $body); handleDeleteZugRuleset($pdo, $ALLIANCE, $zugId); }
        if ($method === 'GET'    && $zugSub === 'queue'    && $zugId === '')   handleGetZugQueue($pdo, $ALLIANCE);
        if ($method === 'POST'   && $zugSub === 'queue'    && $zugId === 'sync')    { requireZugR4($pdo, $ALLIANCE, $body); handleSyncZugQueue($pdo, $ALLIANCE, $body); }
        if ($method === 'POST'   && $zugSub === 'queue'    && $zugId === 'reorder') { requireZugR4($pdo, $ALLIANCE, $body); handleReorderZugQueue($pdo, $ALLIANCE, $body); }
        if ($method === 'GET'    && $zugSub === 'schedule' && $zugId === '')   handleGetZugSchedule($pdo, $ALLIANCE);
        if ($method === 'POST'   && $zugSub === 'schedule' && $zugId === 'swap')    { requireZugR4($pdo, $ALLIANCE, $body); handleSwapZugSchedule($pdo, $ALLIANCE, $body); }
        if ($method === 'POST'   && $zugSub === 'schedule' && $zugId === '')   { requireZugR4($pdo, $ALLIANCE, $body); handleCreateZugSchedule($pdo, $ALLIANCE, $body); }
        if ($method === 'PUT'    && $zugSub === 'schedule' && $zugId !== '' && $zugExtra === '') { requireZugR4($pdo, $ALLIANCE, $body); handleUpdateZugSchedule($pdo, $ALLIANCE, $zugId, $body); }
        if ($method === 'DELETE' && $zugSub === 'schedule' && $zugId !== '' && $zugExtra === '') { requireZugR4($pdo, $ALLIANCE, $body); handleDeleteZugSchedule($pdo, $ALLIANCE, $zugId); }
        if ($method === 'POST'   && $zugSub === 'schedule' && $zugId !== '' && $zugExtra === 'noshow') { requireZugR4($pdo, $ALLIANCE, $body); handleNoShowZugSchedule($pdo, $ALLIANCE, $zugId, $body); }
        if ($method === 'GET'    && $zugSub === 'suggest')  handleGetZugSuggest($pdo, $ALLIANCE);
        if ($method === 'GET'    && $zugSub === 'my-turns') handleGetZugMyTurns($pdo, $ALLIANCE);
        jsonOut(404, ['error' => "Zug-Route nicht gefunden: {$method} {$path}"]);
    }

    jsonOut(404, ['error' => "Route not found: {$method} {$path}"]);

} catch (\Throwable $e) {
    jsonOut(500, ['error' => $e->getMessage()]);
}