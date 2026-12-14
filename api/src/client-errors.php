<?php
declare(strict_types=1);

// Fehlerprotokoll aus dem Browser (assets/js/core/errlog.js).
// POST /client-error: JS-Fehler, abgelehnte Promises und haengende Starts (start.js, Start-Waechter).
//   Ohne Anmeldung erlaubt (der Fehler kann vor dem Login passieren). Name und Discord-ID sind nur
//   die Angaben des Browsers, ungeprueft. Keine IP-Adresse. Alles wird gekuerzt; Eintraege aelter
//   als 30 Tage fliegen raus, und ab 2000 Eintraegen am Tag wird nichts mehr gespeichert.
// GET /client-errors: R5 sieht die eigene Allianz, Betreiber (site_admins) alle. Admin-Seite, Reiter „Fehler“.

const CLIENT_ERRORS_MAX_PER_DAY = 2000;
const CLIENT_ERRORS_KEEP_DAYS = 30;

function ensureClientErrorsTable(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS client_errors (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            alliance VARCHAR(50) NULL,
            discord_id VARCHAR(32) NULL,
            member_name VARCHAR(100) NULL,
            kind VARCHAR(30) NOT NULL,
            message VARCHAR(1000) NOT NULL,
            detail TEXT NULL,
            page VARCHAR(255) NULL,
            user_agent VARCHAR(400) NULL,
            app_version VARCHAR(64) NULL,
            PRIMARY KEY (id),
            KEY idx_created (created_at),
            KEY idx_alliance (alliance, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

function clientErrorCut(mixed $v, int $max): ?string {
    if ($v === null || is_array($v) || is_object($v)) return null;
    $s = trim((string)$v);
    if ($s === '') return null;
    if (function_exists('mb_substr')) return mb_substr($s, 0, $max);
    // ohne mbstring: nach Bytes kuerzen und ein angeschnittenes UTF-8-Zeichen am Ende entfernen
    return strlen($s) <= $max ? $s : (preg_replace('/[\x80-\xBF]*[\xC0-\xFF]?$/', '', substr($s, 0, $max)) ?? '');
}

function handlePostClientError(PDO $pdo, array $body): never {
    ensureClientErrorsTable($pdo);
    $message = clientErrorCut($body['message'] ?? '', 1000);
    if ($message === null) jsonOut(400, ['ok' => false, 'error' => 'message fehlt']);
    $kind = clientErrorCut($body['kind'] ?? '', 30) ?? 'error';
    if (!preg_match('/^[a-z0-9_-]+$/', $kind)) $kind = 'error';

    $today = (int)$pdo->query("SELECT COUNT(*) FROM client_errors WHERE created_at >= CURDATE()")->fetchColumn();
    if ($today >= CLIENT_ERRORS_MAX_PER_DAY) jsonOut(200, ['ok' => true, 'stored' => false]);

    $discordId = clientErrorCut($body['discord_id'] ?? '', 32);
    if ($discordId !== null && !preg_match('/^\d{5,25}$/', $discordId)) $discordId = null;

    $pdo->prepare("
        INSERT INTO client_errors (alliance, discord_id, member_name, kind, message, detail, page, user_agent, app_version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ")->execute([
        clientErrorCut($body['alliance'] ?? '', 50),
        $discordId,
        clientErrorCut($body['member_name'] ?? '', 100),
        $kind,
        $message,
        clientErrorCut($body['detail'] ?? '', 4000),
        clientErrorCut($body['page'] ?? '', 255),
        clientErrorCut($_SERVER['HTTP_USER_AGENT'] ?? '', 400),
        clientErrorCut($body['app_version'] ?? '', 64),
    ]);
    // Aufraeumen nur ab und zu, nicht bei jedem Fehler
    if (random_int(1, 20) === 1) {
        $pdo->exec("DELETE FROM client_errors WHERE created_at < NOW() - INTERVAL " . CLIENT_ERRORS_KEEP_DAYS . " DAY");
    }
    jsonOut(200, ['ok' => true, 'stored' => true]);
}

function handleListClientErrors(PDO $pdo, string $discordId): never {
    if ($discordId === '' && !isLocalRequest()) jsonOut(401, ['error' => 'Discord-ID fehlt']);
    $me = requireR5($pdo, $discordId);
    ensureClientErrorsTable($pdo);
    $all = isLocalRequest() || isSiteAdmin($pdo, resolveCallerId($pdo, '', $discordId, 'r5')['id']);
    $limit = max(1, min(500, (int)($_GET['limit'] ?? 200)));
    if ($all) {
        $stmt = $pdo->query("SELECT * FROM client_errors ORDER BY id DESC LIMIT $limit");
    } else {
        $stmt = $pdo->prepare("SELECT * FROM client_errors WHERE alliance = ? ORDER BY id DESC LIMIT $limit");
        $stmt->execute([(string)($me['alliance'] ?? '')]);
    }
    jsonOut(200, ['ok' => true, 'all' => $all, 'errors' => $stmt->fetchAll()]);
}
