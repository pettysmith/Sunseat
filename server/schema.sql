-- Sunseat: Meldungen „Sonne hier?“ (Standort der meldenden Person wird nicht gespeichert, nur die Entfernung)
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  answer TEXT NOT NULL CHECK (answer IN ('sun','shade')),
  place_id TEXT NOT NULL,
  place_osm TEXT,
  place_name TEXT,
  place_kind TEXT,
  place_lat REAL NOT NULL,
  place_lon REAL NOT NULL,
  distance_m INTEGER NOT NULL,
  accuracy_m INTEGER NOT NULL,
  pred_fraction REAL,
  pred_state TEXT,
  pred_buildings TEXT,
  pred_trees TEXT,
  pred_seat TEXT,
  facade_deg INTEGER,
  samples TEXT,
  sun_alt REAL,
  sun_az REAL,
  cloud INTEGER,
  sun_min REAL,
  app TEXT,
  client_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_place ON reports(place_id, received_at);
CREATE INDEX IF NOT EXISTS reports_client ON reports(client_hash, received_at);
CREATE INDEX IF NOT EXISTS reports_geo ON reports(place_lat, place_lon);
-- Täglich wechselndes Salz für die anonyme Kennung (Häufigkeitsgrenzen)
CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
