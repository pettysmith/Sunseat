# Sunseat

Sonnen-Karte für Hamburg (und überall sonst): Wo fällt gerade Sonne auf den Boden? Die Web-App läuft ohne Server, Konto oder API-Schlüssel.

## Was die Karte zeigt

- **Warme Fläche:** Hier fällt zur gewählten Zeit Sonne auf den Boden.
- **Leicht abgedunkelt:** Schatten von Gebäuden und Dachflächen
- **Wasser** bleibt neutral.
- Zeitregler von Sonnenaufgang bis -untergang in 5-Minuten-Schritten, dazu Tage für die nächste Woche, Sonnenhöhe und -richtung und die Bewölkung als Vorhersage
- **Start:** Jedes Gerät öffnet mit seiner eigenen Ansicht, also der zuletzt dort gesehenen Stelle und dann dem eigenen Standort, und mit der aktuellen Uhrzeit. „Jetzt“ springt jederzeit dorthin zurück, auch nachts. Nach mehr als 10 Minuten im Hintergrund springt die App von selbst auf jetzt.

## Weltweit, bei jedem Zoom

| Zoom | Anzeige |
|---|---|
| unter 4 (Welt, Kontinent) | Tag, Dämmerung (Sonne 0 bis 6° unter dem Horizont) und Nacht für die gewählte Uhrzeit |
| 4–13 (Land bis Stadt) | dazu Sonne (warm) oder Wolken (grau) aus der Sonnenscheindauer der Wettervorhersage |
| ab 14 | Gebäude- und Baumschatten, Cafés und Bars |

- **Rechnung:** Die Sonnenhöhe wird an einem Raster mit etwa 3 Pixeln Abstand berechnet. Das Wetter kommt an 7 × 7 Punkten aus einer einzigen Open-Meteo-Abfrage und wird dazwischen weich interpoliert. Ohne Wetterdaten bleibt der Tag neutral.
- **Zeitregler:** Unter Zoom 8 und bei Polartag oder Polarnacht umfasst er den ganzen Tag. Wird die Karte um mehr als 50 km verschoben, rechnet die App Sonnenauf- und -untergang für die neue Kartenmitte.
- **Zeitzone:** Alle Uhrzeiten gelten in der Zeitzone des Geräts. Liegt die Kartenmitte deutlich in einer anderen Zeitzone, steht ein Hinweis darunter.

## Sonnenplätze bei Zoom 10 bis 15, weltweit

- **Berechnung im Browser:** Für jede Kartenkachel der Stufe 14 berechnet die App die Horizontprofile aller Cafés und Bars selbst (`liveprofiles.js`), mit derselben Methode wie die Hamburg-Datei, aber vereinfacht: ein Sitzpunkt pro Ort, nur die Himmelsrichtungen, in denen die Sonne ±40 Tage um heute steht. Gerechnet wird in Blöcken von 3×3 Kacheln von der Mitte nach außen; Nachbarkacheln nur, wenn sie schon geladen sind (in Großstädten ist eine Kachel bis zu 650 KB groß).
- **Zwischenspeicher:** 30 Tage auf dem Gerät. Das ist ein Speicher für Kartendaten, keine Bewertungen.
- **Ab Zoom 12** rechnet die App fehlende Kacheln nach, höchstens 60 auf einmal. Darunter zeigt sie die bereits berechneten Kacheln.
- **Dauer:** In Berlin bei Zoom 12,6 (18 Kacheln) erscheinen die ersten Sonnenplätze nach etwa 4 Sekunden, nach etwa 12 Sekunden ist alles fertig.
- **Bäume:** Nur in Hamburg, aus dem Baumkataster. Dort hat die vorab berechnete Datei Vorrang.

## Weit herausgezoomt: vorab berechnete Horizontprofile

Für das Gebiet Bahrenfeld bis Hamm und Wilhelmsburg-Nord bis Barmbek-Nord (1557 Cafés und Bars) liegt in `data/horizons.json` ein **Horizontprofil** pro Ort.

- **Inhalt:** Für jeden der drei geschätzten Sitzpunkte steht dort in 36 Richtungen (alle 10°), bis zu welcher Höhe Gebäude den Himmel verdecken. Dazu kommt das Höhenband der Baumkronen.
- **Auswertung in der App:** Ob Sonne ist, ist dann nur noch ein Vergleich „Sonnenhöhe > Horizont in Sonnenrichtung“, für jeden Zeitpunkt und jeden Tag ohne neue Rechnung.
- **Anzeige:** Ab Zoomstufe 10 bis unter 15 zeigt die Karte so alle Sonnenplätze im Ausschnitt, auch über halb Hamburg. Beim Heranzoomen übernimmt wie bisher die genaue Rechnung, mit Öffnungszeiten und 3D-Modell.
- **Genauigkeit:** Gegen die genaue Strahlrechnung geprüft (zufällige Sonnenstände über das Jahr) liegt das Profil in 95 % der Fälle bei „Sonne oder nicht“ richtig. Die Abweichungen kommen von den 10°-Schritten.
- **Neu erzeugen** (etwa für ein anderes Gebiet oder neue Cafés):

  ```
  NODE_USE_ENV_PROXY=1 node tools/precompute-horizons.mjs 9.83 53.515 10.16 53.635 > data/horizons.json
  ```

  Mit `VERIFY=1` wird zusätzlich die Übereinstimmung mit der Strahlrechnung ausgegeben. Für das ganze Gebiet dauert der Lauf einige Minuten, vor allem wegen des Baumkatasters. Das Rechnen selbst braucht etwa 1 Sekunde.

## Außenbereiche aus OpenStreetMap

Ist zu einem Café oder einer Bar ein Außenbereich eingetragen (`leisure=outdoor_seating`, als Fläche oder Punkt), rechnet die App dort statt 3 m vor der Fassade.
- **Zuordnung:** Ein gleicher Name hat Vorrang (bis 80 m Abstand), sonst gilt der nächste Ort im Umkreis von 40 m.
- **Sitzpunkte bei einer Fläche:** die Mitte und zwei Punkte entlang der längsten Ausdehnung.
- **Sitzpunkte bei einem Punkt:** der Punkt und je einer 2,5 m daneben entlang der Fassade.
- **Grenze:** Die vorab berechneten Profile bei weitem Zoom nutzen das noch nicht, weil sie ohne Overpass erzeugt werden.

## Listenansicht

- **Der Knopf „Listenansicht“** öffnet eine Liste: geöffnete Cafés und Bars, die jetzt Sonne haben, im Umkreis von 2 km um deinen Standort. Sortiert nach Entfernung, mit Gehzeit, „Sonne bis …“ und Öffnungszeit.
- **Leere Liste:** Nach Sonnenuntergang, bei bedecktem Himmel oder wenn laut Berechnung nichts in der Sonne liegt, bleibt die Liste leer. Ein Satz sagt, warum.
- **Bewertung „Sonne hier?“ (Ja/Nein)** in der Einzelansicht eines Ortes. Sie erscheint nur, wenn alle Bedingungen erfüllt sind:
  - Der Standort ist höchstens 300 m entfernt und auf ±100 m genau.
  - Es ist Tag, aber nicht die Stunde vor oder nach Sonnenuntergang.
  - In config.js ist eine Server-Adresse eingetragen.
- **Meldungen gehen an den Server** (`server/worker.js`, Cloudflare Worker mit D1-Datenbank „sunseat“). Auf dem Gerät wird nichts gespeichert, frühere lokale Einträge werden gelöscht.
- **Der Server prüft jede Meldung selbst:**
  - Entfernung zum Ort höchstens 300 m, Genauigkeit höchstens ±100 m, Zeitstempel höchstens 5 Minuten Abweichung.
  - Tageslicht am Ort, nicht in der Stunde um Sonnenuntergang.
  - Herkunft nur aus der eigenen App.
  - Höchstens eine Meldung pro Ort und Gerät in 10 Minuten und 40 pro Tag. Erkannt wird das Gerät über eine anonyme, täglich wechselnde Kennung.
- **Gespeichert werden:** Ort, Antwort, Entfernung, Genauigkeit, Prognose mit Sitzpunkten, Sonnenstand und Wetter. Der Standort der meldenden Person wird nicht gespeichert.
- **Auswertung:** `GET /summary?bbox=w,s,e,n` liefert die Meldungen der letzten 60 Tage je Ort.
- **Veröffentlichen:** `.github/workflows/deploy-api.yml` veröffentlicht den Worker bei Änderungen unter `server/`. Dafür braucht das Repository die Secrets `CLOUDFLARE_API_TOKEN` und `CLOUDFLARE_ACCOUNT_ID`. Danach die Worker-Adresse in config.js eintragen.

## Zwischenspeicher

- Kartenkacheln, Schriften und Kartenstil: 7 Tage (Service Worker)
- Baumkataster und 3D-Stadtmodell: 30 Tage (Service Worker)
- Cafés und Bars aus Overpass: 24 Stunden pro Kachel (IndexedDB, weil Overpass per POST abgefragt wird)
- Wetter: frisch aus dem Netz, ohne Netz bis 3 Stunden alt aus dem Speicher

## Genauigkeit in Hamburg

- **Straßenbäume:** Das Baumkataster der Stadt (über 1000 Bäume pro km²) fließt überall in die Karte und in die Berechnung an den Sitzplätzen ein. Jede Krone wird als Kugel angenähert, Radius aus dem Kronendurchmesser. Die Höhe ist geschätzt (4 m + 1,2 × Kronendurchmesser), weil das Kataster keine Höhe enthält. Laubbäume zählen nur von Ende April bis Ende Oktober, Nadelbäume immer.
- **3D-Stadtmodell (LoD2):** Tippst du einen Ort an, lädt die App das 3D-Gebäudemodell für 500 × 500 m drumherum (dauert einige Sekunden). Dort ersetzt es die OSM-Gebäude: Jede Dach- und Wandfläche wird entlang der Sonnenrichtung projiziert, so zählen auch Giebel und Staffelgeschosse. Die Detailansicht zeigt, womit gerechnet wurde. Die Koordinaten liefert die Schnittstelle auf 1 m gerundet.
- **Wetter:** Sonnenscheindauer und Bewölkung von Open-Meteo. Bei weniger als 15 Minuten Sonnenschein in der Stunde gilt es als bedeckt. Dann werden Sonnenflächen und Punkte blass, und statt „Sonne“ steht „Frei, aber bewölkt“.

## Cafés und Bars

- Weiter herausgezoomt (Zoomstufe 13 bis 15) zeigt die Karte nur die Orte, die gerade Sonne haben. Die Liste heißt dann „N Sonnenplätze im Ausschnitt“.
- Ab Zoomstufe 15 erscheinen alle Cafés, Bars, Kneipen und Biergärten als Punkte: orange in der Sonne, halb orange im Halbschatten, grau im Schatten, hohl bei geschlossen.
- Die Sonne wird am geschätzten Sitzplatz berechnet: 3 m vor der nächsten Fassade, an drei Punkten nebeneinander.
- Die Liste im Panel ist sortiert nach Sonne jetzt, Sonne später, Schatten und geschlossen. Zu jedem Ort steht dort „Sonne bis …“ oder „Sonne ab …“ und „Geöffnet bis …“ oder „Geschlossen · öffnet …“.
- Filter: Geöffnet (zur gewählten Uhrzeit, Orte ohne Angaben werden ausgeblendet und gezählt), Cafés, Bars, Bänke. Orte, die in OpenStreetMap ausdrücklich keine Außenplätze haben (`outdoor_seating=no`), erscheinen nicht.
- Detailansicht: Sonnenverlauf des Tages, Öffnungszeiten der Woche, Route, Website, Telefon.
- Die Daten kommen aus OpenStreetMap über Overpass (mit `opening_hours`, ausgewertet von opening_hours.js inkl. Hamburger Feiertagen). Antwortet Overpass nicht, zeigt die App sofort Name und Lage aus den Kartenkacheln, dann ohne Öffnungszeiten.

## Bänke

Der Filter „Bänke“ blendet Bänke ein (`amenity=bench` aus OpenStreetMap, über Overpass, 24 Stunden zwischengespeichert), ab Zoom 15. Er wirkt wie „Cafés“ und „Bars“: ohne Auswahl erscheinen Cafés und Bars, mit „Bänke“ allein nur Bänke, mit „Cafés“ und „Bänke“ beides. Bänke sind auf der Karte kleiner und ohne Namen; Sitzplatz ist die Bank selbst. „Geöffnet“ gilt nur für Cafés und Bars.

## Gelände und Wetter

- **Hügel und Berge:** Aus weltweiten Höhendaten (AWS Terrain Tiles, `terrain.js`; bis 2 km Zoomstufe 12 mit etwa 25–40 m je Pixel, darüber Zoomstufe 10) berechnet die App je Zelle von etwa 200 m einen Geländehorizont in 36 Richtungen (300 m bis 20 km, mit Erdkrümmung). Steht die Sonne darunter, ist der Platz im Schatten; auf der Karte liegt dann der ganze Ausschnitt im Schatten. Höhendaten 90 Tage zwischengespeichert.
- **Wetter in Viertelstunden:** Wo Open-Meteo 15-Minuten-Werte liefert (Mitteleuropa, Wettermodell des DWD, etwa 2 Tage), gilt die Viertelstunde, sonst die Stunde.
- **Wetter im Tagesverlauf:** Stunden, die laut Vorhersage bedeckt sind, zählen nicht als Sonne. Der Balken zeigt sie grau, der Text lautet dann z. B. „Bedeckt. Bei klarem Himmel Sonne bis 14:50 Uhr“, die Tagessumme zählt nur Stunden mit Aussicht auf Sonne.

## Wie gerechnet wird

1. Gebäudeumrisse mit Höhen (`render_height`, aus OSM `height` bzw. `building:levels`) kommen aus den Vektorkacheln von OpenFreeMap (Zoomstufe 14). Geladen wird der sichtbare Ausschnitt plus 450 m Rand, damit auch Schatten von außerhalb ankommen.
2. Für den Sonnenstand (SunCalc) wirft jede Wand ein Schattenviereck vom Fuß bis zur Länge Höhe ÷ tan(Sonnenhöhe). Auch Wände zu Innenhöfen werfen Schatten.
3. Schatten und Dächer werden portionsweise in eine Maske gezeichnet und dann unter den Straßennamen auf die Karte gelegt. Ein einziger Riesenpfad wäre bei Zoom 14 minutenlang beim Füllen. Alles andere an Land bekommt die Sonnenfarbe.

**Ladezeit:** Karte, Gebäude und Orte starten parallel, sobald der Kartenstil da ist; die Gebäude kommen aus denselben Kacheln wie die Karte (kein zweiter Abruf). Die Öffnungszeiten-Bibliothek und die Hamburg-Datei werden erst nachgeladen, wenn sie gebraucht werden. Die Sonnenfläche wird bei Zoom unter 15 in einfacher Pixeldichte gezeichnet und bei Wetterwechsel nicht neu berechnet.

Aufbau: `liveprofiles.js` (Horizontprofile im Browser), `server/` (Cloudflare Worker für Meldungen), `config.js` (Server-Adresse), `regionlayer.js` (Tag/Nacht und Wetter bei weitem Zoom), `profiles.js` (vorab berechnete Horizontprofile), `tools/precompute-horizons.mjs` (erzeugt sie), `db.js` (IndexedDB: Zwischenspeicher, Rückmeldungen), `shadow.js` (Geometrie), `trees.js` (Baumkataster), `lod2.js` (3D-Stadtmodell), `sunlayer.js` (Kacheln laden, Sonne zeichnen), `places.js` (Cafés und Bars, Öffnungszeiten, Sonne am Sitzplatz), `app.js` (Karte und Bedienung). Tests: `npm test`.

## Grenzen

- Fehlt in OSM die Höhe eines Gebäudes, nutzen die Kacheln einen Standardwert.
- Bäume, Markisen und Gelände fehlen.
- Unter Zoomstufe 14 wird nichts gerechnet.

## Veröffentlichen

Settings → Pages → „Deploy from a branch“ → Branch und Ordner `/ (root)`. In Safari öffnen, dann Teilen → „Zum Home-Bildschirm“. Lokal: `python3 -m http.server`.

## Icon

`icons/icon.svg`: eine Sonnenscheibe, schräg geteilt in Sonne (#f5a524) und Schatten (#8a8f99). Die PNGs (180, 192, 512, maskierbar 512, Favicon 32) sind daraus gerendert.

## Quellen und Lizenzen

- Karte und Gebäude: [OpenFreeMap](https://openfreemap.org), © OpenMapTiles, Daten © OpenStreetMap-Mitwirkende (ODbL)
- Cafés und Bars: OpenStreetMap über Overpass-API
- 3D-Gebäudemodell LoD2-DE Hamburg und Straßenbaumkataster Hamburg: Freie und Hansestadt Hamburg, Landesbetrieb Geoinformation und Vermessung bzw. BUKEA, über die Urban Data Platform (api.hamburg.de), Lizenz Datenlizenz Deutschland – Namensnennung 2.0
- Bewölkung: Open-Meteo (CC BY 4.0)
- `vendor/maplibre-gl.js` MapLibre GL JS 5.24.1 (BSD-3-Clause), `vendor/suncalc.js` SunCalc 1.9.0 (BSD-2-Clause), `vendor/vector-tile.js` gebündelt aus @mapbox/vector-tile 2 (BSD-3-Clause), pbf 4 (BSD-3-Clause), @mapbox/point-geometry (ISC), `vendor/opening_hours.js` opening_hours.js 3.16.0, unverändert, und daraus mit terser verkleinert `vendor/opening_hours.min.js` (wird geladen; LGPL-3.0, `vendor/LICENSE-opening_hours-LGPL-3.0.txt`)
