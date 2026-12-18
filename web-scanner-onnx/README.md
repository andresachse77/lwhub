# Scanner-Cockpit mit Browser-OCR (ONNX)

Scanner-Cockpit, dessen Texterkennung komplett im Browser läuft
(onnxruntime-web in einem Web Worker). Es gibt keinen OCR-Server, und die Screenshots verlassen
den Rechner nicht. Die Seite lässt sich deshalb mit dem normalen FTP-Deploy auf lwhub.de betreiben:
`https://lwhub.de/web-scanner-onnx/`.

## Aufbau

| Datei | Inhalt |
|---|---|
| `js/ocr-engine.js` | Port von RapidOCR 1.4.4: PP-OCRv4-Detektion und -Erkennung, Modelle und Parameter aus `rapidocr_onnxruntime` (ohne Winkel-Klassifikator) |
| `js/scanner-pipeline.js` | Gruppierung der erkannten Zeilen (Karten, Rangliste, Leader-Banner, Shield-Rescue). Einzige Implementierung; der alte Python-Server `web-scanner/server.py` ist entfernt (letzter Stand: `git show 4871b61:web-scanner/server.py`) |
| `js/ocr-worker.js` | Web Worker: lädt onnxruntime-web 1.30.0 von jsDelivr und die Modelle aus `models/` |
| `js/ocr-client.js` | `BrowserOcr.process(canvas)`: verteilt Bilder auf den Worker-Pool |
| `models/` | `ch_PP-OCRv4_det_infer.onnx`, `ch_PP-OCRv4_rec_infer.onnx` (aus `rapidocr_onnxruntime`), `ppocr_keys_v1.txt` (Zeichenliste aus den Metadaten des Erkennungsmodells) |
| `.htaccess` | COOP/COEP-Header, damit WASM mehrere Threads nutzen kann |

Matching (`js/matching.js`), Drag-and-Drop (`js/drag-drop.js`) und `css/cockpit.css` lagen früher in `../web-scanner/`.

## Zugang (nur R4/R5)

- **Seite:** Der Scanner übernimmt den lwhub-Login aus dem `localStorage` (`discord_token`) und fragt
  `GET /api/scans/access?alliance=X` mit `Authorization: Bearer <discord_token>`. Ohne Zugang bleibt
  die Arbeitsfläche gesperrt, und es werden keine Mitglieder geladen.
- **Server:** `api/src/caller-auth.php` prüft das Token bei Discord (`/users/@me`, 15 Minuten Cache in
  `api_auth_cache`). Durchgelassen werden R4/R5 der Ziel-Allianz ohne Ehrenrolle sowie Site-Admins.
  `POST /scans/sync` prüft dasselbe für die Allianz im Body. Jede Ablehnung landet in `api_auth_log`.
- **Ausnahme:** Requests vom lokalen PHP-Server (127.0.0.1) sind wie in der übrigen API ausgenommen.
- **Notschalter:** `define('LWHUB_SCANNER_AUTH_MODE', 'log');` (nur protokollieren) oder `'off'` in
  `config.php`. Standard ist `'enforce'`.

## Lokal starten

`start.bat` startet `node tests/serve.js` und öffnet dann `http://127.0.0.1:8796/web-scanner-onnx/`.
Der PHP-Router (`scripte/router.php`) eignet sich dafür nicht, weil er keine Verzeichnis-Index-Seiten
und keine COOP/COEP-Header ausliefert. Die API wird lokal über `https://lwhub.de/api` erreicht;
ist sie nicht erreichbar, verwendet das Cockpit Mock-Mitglieder.

## Geschwindigkeit

Mehrere Bilder werden parallel verarbeitet, in einem Pool aus Web Workern mit je eigener
ONNX-Session. Mehr als 4 Threads pro Session bringen nichts: Auf einem i9 mit 32 Threads lag eine
Session mit 4 Threads bei 1,7 s/Frame, mit 16 bei 1,9 s und mit 32 bei 2,9 s. Deshalb gibt es im
Cockpit die Auswahl **CPU-Kerne** (Standard: alle logischen Prozessoren minus 1). Daraus ergibt
sich ein Worker mit 4 Threads je 4 Kerne, höchstens 8 Worker. Jeder Worker belegt etwa 600 MB RAM.

Der Browser kennt keine P- und E-Kerne; auf welchen Kernen die Threads laufen, entscheidet das
Betriebssystem.

**Backend:** Standard ist WebGPU, falls der Browser es anbietet. Startet WebGPU nicht, fällt das
Cockpit automatisch auf CPU zurück.

Durchsatz in Edge auf i9-14900K und RTX 4070 mit den 84 Captures (846×1394):

| Konfiguration | Durchsatz |
|---|---|
| WebGPU, 7 Worker (Standard bei 32 Threads) | 84 Frames in 14 s → 0,17 s/Frame |
| CPU, 7 × 4 Threads | 84 Frames in 40 s → 0,48 s/Frame |
| CPU, 1 × 4 Threads | ca. 1,7 s/Frame |
| CPU, 1 Thread (ohne COOP/COEP-Header, z. B. Safari) | ca. 2–4 s/Frame |

Was am meisten gebracht hat:

- **Shield-Rescue liest nur noch Schild-förmige Boxen** (Seitenverhältnis ≤ 2,5, gemessen 1,15–1,83).
  Dieser zweite, vergrößerte Durchlauf ist bei fast jedem Frame nötig; das halbiert seine Kosten.
  Die Ergebnisse bleiben gleich.
- **Scheduler:** Jeder freie Worker nimmt sofort das nächste Bild; die Ergebnisse werden trotzdem
  in Reihenfolge übernommen.
- **Dekodieren im Worker:** Das Dekodieren läuft per `createImageBitmap` außerhalb des Haupt-Threads,
  das Auslesen der Pixel im Worker.

Was nichts gebracht hat:

- **Größere Erkennungs-Batches:** kaum schneller, aber andere Ergebnisse, weil das Auffüllen der
  Zeilen sich ändert.
- **Zusätzliche CPU-Worker neben WebGPU:** langsamer, weil die CPU im GPU-Modus schon die Vor- und
  Nachbearbeitung erledigt.
- **Mehr als 4 Threads pro Worker.**

Jedes Ergebnis enthält `timings` (ms je Stufe) und `rescued` zur Analyse.

URL-Parameter für Messungen: `?workers=N` und `?threads=N` überschreiben die Aufteilung.

Beim ersten Aufruf werden etwa 15 MB Modelle und etwa 14 MB WASM-Laufzeit geladen; danach kommen
beide aus dem Browser-Cache.

## Tests (`tests/`)

`browser-test.js` nimmt die Bilder aus einer ZIP von „Aufnahmen herunterladen“ im Cockpit:
standardmäßig die neueste `scanner-aufnahmen-*.zip` in `Downloads`, sonst `--zip=PFAD`. Die ZIP wird
nur in einen temporären Ordner entpackt und danach gelöscht; im Repo liegen keine Testbilder.

```
cd web-scanner-onnx/tests
npm install
node browser-test.js --frames=10   # echter Browser (headless Edge), optional --zip=PFAD / --backend=wasm|webgpu / --no-coi / --throughput=84 / --verbose
node vs-test.js [Pfad]             # VS-Rangliste gegen Thomas' Sollwerte (siehe unten)
```

Der alte Python-Server ist keine Referenz mehr. Soll-Ergebnisse für die Mitgliederliste gibt es
noch nicht; `browser-test.js` zeigt die erkannten Zeilen nur an (`--verbose`).

## Kampfkraft-Trend (`trend.html`)

Die Seite `trend.html` ist im Cockpit über „📈 Trend“ erreichbar. Sie ist wie der Scanner nur für
R4/R5 und Site-Admins und lädt `GET /api/scans/power-history?alliance=X&weeks=N`
(`api/src/power-trend.php`): je Spieler ein Wert pro Tag. Gibt es mehrere Werte an einem Tag, hat
der genaue Ranglisten-Wert Vorrang vor dem gerundeten Wert aus der Mitgliederliste.

Die Auswertung steckt in `js/power-trend.js`:

| Kennzahl | Berechnung |
|---|---|
| Wochenzuwachs | letzter Wert der Woche gegen letzten Wert der Vorwoche |
| Samstag-Opfer | letzter Wert Mo–Fr gegen Tiefstwert am Sa/So |
| Wiederaufbau | Höchstwert der Folgewoche gegen das Opfer (100 % = komplett wieder aufgebaut) |
| Bewegung / Tag | mittlere Veränderung zwischen zwei Messungen |

Einstufung: 🔥 opfert (& baut auf), 📈 wächst, ➖ normal, ⚠️ stagniert (Gesprächskandidat),
❔ zu wenig Daten (unter 6 Tagen Verlauf). Die Schwellen lassen sich in der Seite anpassen.

Am aussagekräftigsten sind Scans am Freitag (vor dem Event), am Sonntag (danach) und einmal unter
der Woche.

## VS (Allianz-Duell)

Der Scanner erkennt die VS-Rangliste („Rang → Tagesrang / Wochen-Rang“) am Spaltenkopf
„Kommandant … Punkte“. Mit Wochentag-Leiste ist es der **Tagesrang** (der gewählte Tag ist hell
hinterlegt), ohne ist es der **Wochen-Rang**. Layout und Testbilder stammen aus Thomas'
Last-War-Tracker (`ParserConfig.VS_RANG`).

- **Zeile:** Name, darunter das Allianz-Kürzel „[NxU1] …“, rechts die Punkte.
- **Gegner-Allianz:** Zeilen mit fremdem Kürzel (gemischter Wochen-Rang) werden verworfen.
  Ein Zeichen Abweichung zählt noch als eigene Allianz (OCR liest „NxU7“/„NxUi“).
- **Cockpit:** VS-Kacheln sind eine eigene Kachelart je Tag bzw. Woche. Beim Zusammenführen
  zählt der höchste Wert.
- **Sync:** Gespeichert wird in `player_metrics` als `VS_DAY` (`game_day` 1 = Mo … 6 = Sa) bzw.
  `VS_WEEK`, je Spieler, Woche (`year_week`, z. B. 2642) und Tag genau ein Wert; ein höherer Wert
  ersetzt einen niedrigeren.
- **Kills- und Spenden-Rangliste:** werden erkannt und übertragen (`KILLS`, `DONATION_DAY`/`_WEEK`), die
  Spenden-Häkchen setzt der Hub beim Upload (`api/src/scan-flags.php`).

Test gegen Thomas' Sollwerte: `node tests/vs-test.js [Pfad zu Last-War-Tracker/testdaten]`.
Stand 17.10.2026 über 17 Seiten:

| Prüfung | Ergebnis |
|---|---|
| Ansicht (VS, Tag oder Woche) | 17/17 |
| Punkte | 119/119 |
| Namen | 98/103 (I/l, 0/O, ß) |
| Kürzel | 116/117 |

### VS aus Text (`text.html`, iOS-Kurzbefehl, Versuch seit 07.12.2026)

Für unterwegs ohne PC: Ein Kurzbefehl auf dem iPhone liest die Screenshots mit „Text aus Bild extrahieren“
(Apple Vision, auf dem Gerät) und öffnet `text.html#text=…`. Die Seite wertet den Text mit `js/text-vs.js`
aus, ordnet wie das Cockpit zu (`MatchingEngine`) und überträgt nach Prüfung über `POST /scans/sync`
(`source: ios_shortcut`, eigene `scan_id`). Die Bilder verlassen das iPhone nicht. Die Anleitung für den
Kurzbefehl steht in der Seite.

- Ohne Positionen zählt nur die Reihenfolge der Zeilen: Name, Punkte, Allianz-Zeile je Platz. Kommen die
  Punkte als Block hinter allen Namen, ordnet die Seite sie der Reihe nach zu und lässt jede Zeile prüfen.
- Welcher Tag beim Tagesrang gewählt war, steht nicht im Text: Vorauswahl ist heute (Serverzeit).
- Test: `node tests/text-vs-test.js [Pfad zu testdaten]` macht aus Thomas' OCR-Dumps reinen Text
  (zeilen- und spaltenweise). Stand 07.12. auf den ML-Kit-Bildern zeilenweise 69 von 81 richtig,
  0 falsch (der Rest fehlt schon in der OCR, z. B. chinesische Namen).

## Wüstensturm (angemeldet, aber nicht erschienen)

`js/desert-storm.js` erkennt zwei Ansichten aus den OCR-Zeilen (sie ergeben keine Kacheln):

- **Mail „[Wüstensturm]-Kampfergebnis!“**: Kampfzeit unten, darüber „Individuelle Punkte“ mit
  `[NxU1]Name` und Punkten. Das sind alle, die auf dem Schlachtfeld waren. Die Liste bis ganz unten
  durchscrollen.
- **Events → Wüstensturm → Protokolle**: „… hat X als Teilnehmer an die Einsatztruppe A gesendet“,
  „… schickte X an die Einsatztruppe B als Stellvertreter“, „… entfernt X aus der Einsatztruppe A“.
  Bis Montag der Kampfwoche zurückscrollen.

Aus dem Protokoll wird die Aufstellung zum Kampfzeitpunkt nachgespielt (ab Montag der Kampfwoche) und
mit der Mail verglichen. Am selben Tag ist der frühere Kampf Team B (Mittag), der spätere Team A
(Abend); ein einzelner Kampf vor 16 Uhr gilt als Team B. Fehlende **Teilnehmer** stehen als „nicht
erschienen“ im Kasten über dem Kachel-Pool, Stellvertreter nicht.

- **Namen auf dem Kopf** (z. B. „ʞnsɥɯınz“, gelesen als „zuiwysny“) werden zusätzlich gedreht gegen
  die Mitgliederliste abgeglichen.
- **Zeilen** gehen von den Punkten in der Punktespalte aus, der Name ist die Zeile direkt darüber.
  Ein verlesenes Kürzel („INxU1]“, „[NxU1j“) kostet so keine Zeile mehr.
- **Unlesbare Namen** (nur Punkte erkannt, z. B. gespiegeltes „ɘ| Docco“, ab zwei Ansichten) zeigen den
  Bildausschnitt der Mail-Zeile und eine Auswahl „Wer ist das?“. „war da“ markiert einen Spieler ohne
  Zuordnung als erschienen.
- **Lückenprüfung:** Die Platznummern links (ab Platz 4) ergeben die Zahl der Spieler auf dem Feld und
  welche Plätze nie gelesen wurden („Nicht erfasst: Platz 13“). Liest die OCR eine Ziffer nicht, wird
  der Platz nur zwischen zwei gelesenen Ziffern mit passendem Abstand ergänzt. Solange Zeilen fehlen,
  ist „Häkchen nach LWHub“ gesperrt.
- **📋 Ergebnis kopieren** legt den Text für Discord oder eine Allianzmail in die Zwischenablage.

Test mit den JSON-Dateien einer Aufnahmen-ZIP (7.11.2026: 130 Ansichten, 2 Mails, 195 Protokolleinträge):
Team B 20 angemeldet, 2 nicht erschienen; Team A 20 angemeldet, 3 nicht erschienen (davon El Docco
mit unlesbarem Namen).

**🚀 Häkchen nach LWHub** setzt auf der Eventseite (Wüste) die Häkchen der Kampfwoche
(`POST /api/scans/desert-flags`, `api/src/scan-flags.php`). Ersetzt werden nur `wuesteAnmeldung`,
`wuesteTeilnahme` und `wuesteFehlen`; Rang und alle anderen Häkchen bleiben. Regel (7.11.2026):

| Fall | Häkchen |
|---|---|
| Teilnehmer, erschienen | Anmeldung + Teilnahme (+35) |
| Teilnehmer, nicht erschienen | Fehlen (−15) |
| Stellvertreter, eingesprungen | Anmeldung + Teilnahme (+35) |
| Stellvertreter, nicht dabei | Anmeldung (+10), keine Strafe |
| Auf dem Feld, laut Protokoll nicht im Team | Anmeldung + Teilnahme (+35) |

Der Button ist gesperrt, solange zu einem Kampf kein Protokoll erfasst ist. Vor dem Übertragen
zeigt eine Rückfrage die Zahlen und alle Namen mit „Fehlen“. Thomas1/Thomas2 und Ehrenmitglieder
bekommen keine Häkchen.
