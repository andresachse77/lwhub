<?php // Meldung (toast) und Ladeanimation, JS: assets/js/core/ui.js ?>
<div class="toast" id="toast"></div>
<div class="battle-loader" id="battle-loader" aria-hidden="true">
  <div class="battle-loader-card">
    <div class="battle-loader-frame">
      <div class="battle-loader-stage">
        <img class="battle-loader-main-img battle-loader-media" src="img/load.png" alt="" loading="eager">
        <img class="battle-loader-final-img battle-loader-media" src="img/load2.png" alt="" loading="eager">
      </div>
      <div class="battle-loader-fallback" aria-hidden="true"><span></span></div>
    </div>
  </div>
</div>
<?php // Start-Waechter (start.js, lwStartWatch): erscheint, wenn ein Startschritt zu lange haengt ?>
<div class="start-stuck" id="start-stuck" role="alertdialog" aria-labelledby="start-stuck-title" hidden>
  <div class="start-stuck-card">
    <div class="start-stuck-title" id="start-stuck-title">Der Start dauert ungewöhnlich lange</div>
    <div class="start-stuck-text">Vielleicht ist die Verbindung schlecht oder etwas blockiert die Seite (VPN, Werbeblocker). Der Fehler wurde gemeldet.</div>
    <div class="start-stuck-step" id="start-stuck-step"></div>
    <div class="start-stuck-btns">
      <button class="btn btn-gold" type="button" data-action="lwReload">Neu laden</button>
      <button class="btn btn-ghost" type="button" data-action="discordLogout">Neu anmelden</button>
      <button class="btn btn-ghost" type="button" data-action="lwStartKeepWaiting">Weiter warten</button>
    </div>
  </div>
</div>
