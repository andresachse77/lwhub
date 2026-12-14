// LWHub – Fehlerprotokoll aus dem Browser. Laedt als ERSTES Script (vor i18n.js), damit auch Fehler beim
// Laden der anderen Dateien ankommen. Schickt an POST /client-error (api/src/client-errors.php);
// anschauen: Admin-Seite, Reiter „Fehler“ (/admin/errors).
// Hier nichts aus spaeteren Dateien oben benutzen: api.js, auth.js usw. sind beim Laden noch nicht da,
// erst beim Senden (dann mit typeof-Pruefung).
//
// lwLogError(kind, message, detail): selbst etwas melden, z. B. der Start-Waechter in start.js.

(function () {
  'use strict';
  if (window.location.protocol === 'file:') return;

  const MAX_PER_PAGE = 15;   // je Seitenaufruf hoechstens so viele Meldungen
  let sent = 0;
  const seen = new Set();    // gleiche Meldung nur einmal je Seitenaufruf

  function apiBase() {
    try { if (typeof window.getApiBase === 'function') return window.getApiBase(); } catch (_) {}
    let override = '';
    try { override = (localStorage.getItem('iny_api_base') || '').replace(/\/$/, ''); } catch (_) {}
    return override || new URL('api', document.baseURI).href;
  }

  function who() {
    let m = null;
    try { if (typeof authMember !== 'undefined' && authMember) m = authMember; } catch (_) {}
    if (!m) {
      try { m = typeof readAuthState === 'function' ? readAuthState() : null; } catch (_) {}
    }
    let alliance = '';
    try { alliance = typeof getEffectiveAllianceForApi === 'function' ? getEffectiveAllianceForApi() : ''; } catch (_) {}
    return {
      alliance: alliance || m?.active_alliance || m?.alliance || '',
      member_name: m?.member_name || '',
      discord_id: m?.discord_id || ''
    };
  }

  function lwLogError(kind, message, detail) {
    try {
      const msg = String(message || '').slice(0, 1000) || '(leer)';
      const key = kind + '|' + msg;
      if (seen.has(key) || sent >= MAX_PER_PAGE) return;
      seen.add(key);
      sent += 1;
      const build = (document.querySelector('meta[name="lwhub-build"]') || {}).content || '';
      const body = JSON.stringify({
        kind: String(kind || 'error'),
        message: msg,
        detail: String(detail || '').slice(0, 4000),
        page: (location.pathname + location.search).slice(0, 255),
        app_version: build,
        ...who()
      });
      fetch(apiBase() + '/client-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true
      }).catch(() => {});
    } catch (_) { /* das Protokoll darf nie selbst stoeren */ }
  }
  window.lwLogError = lwLogError;

  window.addEventListener('error', (ev) => {
    // Bild/Script nicht geladen: ev.target ist das Element, keine Fehlermeldung
    const t = ev.target;
    if (t && t !== window && (t.src || t.href)) {
      if (t.tagName === 'SCRIPT' || t.tagName === 'LINK') lwLogError('load', `${t.tagName} nicht geladen: ${t.src || t.href}`);
      return;
    }
    const where = ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : '';
    lwLogError('error', ev.message || 'Fehler', [where, ev.error?.stack || ''].filter(Boolean).join('\n'));
  }, true);

  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    const msg = r?.message || (typeof r === 'string' ? r : JSON.stringify(r ?? null));
    // Netzwerk weg oder abgelaufene Anmeldung sind kein Programmfehler
    if (r?.authExpired) return;
    lwLogError('promise', msg, r?.stack || '');
  });
})();
