# Bautagebuch

Kostenloses digitales Bautagebuch als Offline-App (PWA). Alle Daten bleiben auf dem Gerät.

- App öffnen: https://rickyr0.github.io/bautagebuch/
- Dateien: `index.html`, `app.js`, `sw.js`, `manifest.webmanifest`, `version.json`, Symbole (`*.png`)
- Datenschutz: kein Server, kein Tracking, keine Fremd-Skripte. Nur der freiwillige Wetter-Abruf (api.brightsky.dev, DWD-Wetterdaten) ist optional. Die Texte stehen in der App unter Einstellungen, „Datenschutz und Rechtliches“.

## Update veröffentlichen
Bei jeder neuen Version die Versionsnummer in `app.js` (Block `CFG`, Zweig Live) und in `version.json` hochzählen. Die Datei `sw.js` ändert sich dabei nicht. Die App zeigt beim nächsten Start einen Hinweis in der Karte „Neuigkeiten“. Erst ein Tipp auf „Jetzt aktualisieren“ lädt die neuen Dateien und stellt die App um.
