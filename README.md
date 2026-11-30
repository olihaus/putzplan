# To-do-list – Reinigung, Unterhalt & Erledigungen

Webapp für mehrere Personen: einmalige und wiederkehrende Aufgaben planen, zuteilen, abhaken – mit Fotos und Push-Nachrichten.

**Stack:** statisches Frontend (Vanilla JS, als App installierbar) · Netlify Functions (`/api/*` + stündlicher Job) · Netlify Blobs als Datenspeicher · Web Push.

## Funktionen
- **Termine**
  - *Einmalig* – mit Datum oder „ohne Termin“; verschwindet nach dem Abhaken (unter „Alle“ weiter einsehbar)
  - *Wiederholen ab Erledigung* oder *im festen Takt* (alle X Tage/Wochen/Monate/Jahre)
  - *Jede Woche an bestimmten Tagen* (z. B. Mo + Do, auch alle 2 Wochen)
  - *Jeden Monat an einem Tag* (z. B. am 15. oder am Monatsletzten)
  - *Jedes Jahr an festen Daten* – ein oder mehrere Daten, z. B. Reifenwechsel 1.4. und 15.10.
- **Zuteilung:** niemand fest, bestimmte Person oder abwechselnd
- **Abhaken** mit einem Tipp (mit Rückgängig) oder mit Datum, Notiz und Fotos
- **Fotos** an Aufgaben (Anleitung, Ersatzteil) und an Erledigungen; werden vor dem Hochladen verkleinert
- **Push-Nachrichten:** tägliche Übersicht zur gewünschten Uhrzeit und Meldung, wenn man eine Aufgabe zugeteilt bekommt oder an der Reihe ist
- **Vorlagen** für Küche, Bad, Geräte, Haus & Technik, Garten, Fahrzeuge
- **Verlauf** und Team-Übersicht

## Deployment
Push auf `main` → Netlify deployt automatisch.

Umgebungsvariablen in Netlify:
- `SESSION_SECRET` – langer Zufallsstring (Pflicht)
- `TEAM_CODE` – Code für die Registrierung
- optional `TRMNL_KEY` (für das TRMNL-Display), `ICAL_URLS` (ICS-Kalender fürs TRMNL, kommagetrennt), `CALDAV_USER` / `CALDAV_PASSWORD` / `CALDAV_CALENDARS` (iCloud-Kalender privat per CalDAV), `APP_TIMEZONE` (Standard `Europe/Zurich`), `VAPID_SUBJECT` (Standard: Site-URL)

Die Schlüssel für Push (VAPID) erzeugt die App beim ersten Gebrauch selbst und legt sie in Netlify Blobs ab.

## TRMNL-Display
Offene Aufgaben und Termine aus iCalendar-Feeds lassen sich zusammen auf einem TRMNL anzeigen.
Farbig (TRMNL Framework v3), standardmässig für Displays mit Schwarz/Weiss/Rot/Gelb: heute/überfällig/Wochenende rot, heute fällig gelb, Kalender je nach iCloud-Farbe rot, gelb oder schwarz. Mit `palette=full` in der URL werden alle Farbtöne genutzt (andere Farbdisplays).
Vollbild: links ein Wochenraster (2 oder 4 Wochen, ein Feld pro Tag), rechts ein Streifen (¼) mit den Aufgaben pro Person, nach Fälligkeit sortiert.

1. In Netlify die Umgebungsvariablen setzen und neu deployen:
   - `TRMNL_KEY` – langer Zufallsstring
   - `ICAL_URLS` – ICS-Links, kommagetrennt (iCloud: Kalender teilen → „Öffentlicher Kalender“; Google: Einstellungen → „Privatadresse im iCal-Format“; `webcal://` geht auch)
   - **oder privat über iCloud (CalDAV), ohne öffentlichen Kalender:**
     - `CALDAV_USER` – Apple-ID (E-Mail)
     - `CALDAV_PASSWORD` – app-spezifisches Passwort (account.apple.com → Anmeldung und Sicherheit → App-spezifische Passwörter)
     - `CALDAV_CALENDARS` – optional, Kalendernamen kommagetrennt (leer = alle). Verfügbare Namen: `/api/trmnl?key=<TRMNL_KEY>&calendars=1`
     - `CALDAV_URL` – optional für andere CalDAV-Server (z. B. Synology), Standard iCloud
2. In TRMNL: **Plugins → Private Plugin** → Strategy **Polling**
   - Polling URL: `https://<deine-seite>.netlify.app/api/trmnl?days=7&limit=8`
   - Polling Headers: `authorization=bearer <TRMNL_KEY>`
3. **Edit Markup** → die Dateien aus `trmnl/` in die gleichnamigen Tabs kopieren (Full, Half vertical, Half horizontal, Quadrant).
4. Zur Playlist hinzufügen – als Vollbild oder in einem Mashup.

Parameter der URL:
- `days` – wie viele Tage voraus (Standard 7; Überfälliges kommt immer mit)
- `limit` – maximale Anzahl Einträge (Standard 10)
- `person` – Name, um nur deren Aufgaben + nicht zugeteilte zu zeigen
- `undated=0` – Aufgaben ohne Termin ausblenden
- `weeks` – Wochen im Kalenderraster der Vollbild-Ansicht, z. B. `2` oder `4` (Standard 2, ab Montag dieser Woche)
- `per_user` – Aufgaben pro Person im rechten Streifen (Standard 6)
- `caldays` – wie viele Tage Termine voraus in den kleinen Ansichten (Standard 7)
- `cal=0` – Kalender ausblenden

Das Projekt muss in Netlify öffentlich sein, sonst kann TRMNL die Daten nicht abrufen. Der Schlüssel gibt nur Lesezugriff auf offene Aufgaben und die Termine der konfigurierten Kalender.

## Push auf dem iPhone
Push funktioniert auf iOS ab 16.4 nur, wenn die App zum Home-Bildschirm hinzugefügt wurde:
Safari → Teilen → „Zum Home-Bildschirm“ → App von dort öffnen → Konto → Benachrichtigungen → Einschalten.

## Struktur
```
netlify/functions/api.mjs        # Function: API (/api/*)
netlify/functions/reminders.mjs  # Function: stündlicher Job
netlify/lib/api.mjs              # API-Logik, Auth, Aufgaben, Fotos, Push-Abos
netlify/lib/schedule.mjs         # Termin-Berechnung
netlify/lib/push.mjs             # Web Push (VAPID)
netlify/lib/notify.mjs           # tägliche Übersicht
netlify/lib/trmnl.mjs            # Daten für TRMNL (Aufgaben)
netlify/lib/calendar.mjs         # Termine aus ICS-Feeds/CalDAV für TRMNL
netlify/lib/caldav.mjs           # CalDAV-Zugriff (iCloud)
trmnl/                           # Liquid-Vorlagen für TRMNL
public/                          # Frontend, Service Worker, Icons
```
