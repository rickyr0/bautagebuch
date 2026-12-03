# Bautagebuch

Kostenloses digitales Bautagebuch als Offline-App (PWA). Alle Daten bleiben auf dem Gerät.

- App öffnen: https://rickyr0.github.io/bautagebuch/
- Dateien: `index.html`, `app.js`, `sw.js`, `manifest.webmanifest`, Icons
- Neue Version veröffentlichen: Änderungen hochladen und in `sw.js` die Zahl bei `CACHE` erhöhen.
- Datenschutz: kein Server, kein Tracking, keine Fremd-Skripte. Nur der freiwillige Wetter-Abruf (api.brightsky.dev (DWD-Wetterdaten)) ist optional.

## Update veröffentlichen
Bei jeder neuen Version: `VERSION` in `app.js`, `version.json` und `CACHE` in `sw.js` hochzählen. Die App zeigt dann beim nächsten Start einen Hinweis "Neue Version verfügbar".
