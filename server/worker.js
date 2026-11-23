// Sunseat API (Cloudflare Worker + D1): sammelt Meldungen „Sonne hier? Ja/Nein“.
//
// POST /reports   – eine Meldung; der Server prüft selbst, ob sie vor Ort und bei Tageslicht
//                   abgegeben wurde. Gespeichert werden Ort, Antwort, Prognose und Entfernung,
//                   nicht der Standort der meldenden Person.
// GET  /summary?bbox=w,s,e,n – Meldungen der letzten 60 Tage je Ort (für die spätere Auswertung)
import SunCalc from './suncalc.js';

const MAX_DIST_M = 300;
const MAX_ACC_M = 100;
const MAX_CLOCK_SKEW_MS = 5 * 60e3;
const PER_PLACE_INTERVAL_MIN = 10;
const PER_CLIENT_PER_DAY = 40;

function json(body, status, cors) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors } });
}

function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/localhost(:\d+)?$/.test(origin);
  return ok ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {};
}

function meters(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const str = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);

/** Anonyme, täglich wechselnde Kennung (für Häufigkeitsgrenzen); das Salz liegt nur in der Datenbank. */
async function clientHash(req, env, day) {
  let row = await env.DB.prepare('SELECT salt FROM salts WHERE day = ?').bind(day).first();
  if (!row) {
    const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await env.DB.prepare('INSERT OR IGNORE INTO salts (day, salt) VALUES (?, ?)').bind(day, salt).run();
    row = await env.DB.prepare('SELECT salt FROM salts WHERE day = ?').bind(day).first();
  }
  const ip = req.headers.get('CF-Connecting-IP') || '';
  const data = new TextEncoder().encode(`${row.salt}|${ip}|${req.headers.get('User-Agent') || ''}`);
  const h = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(h)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function postReport(req, env, cors) {
  let b;
  try { b = await req.json(); } catch { return json({ error: 'invalid json' }, 400, cors); }
  const now = new Date();
  const answer = b?.answer;
  const place = b?.place || {}, user = b?.user || {};
  const p = { lat: num(place.lat), lon: num(place.lon) }, u = { lat: num(user.lat), lon: num(user.lon) };
  if (answer !== 'sun' && answer !== 'shade') return json({ error: 'answer' }, 400, cors);
  if (p.lat == null || p.lon == null || u.lat == null || u.lon == null || !str(place.id)) return json({ error: 'position' }, 400, cors);
  const acc = num(user.accuracy);
  if (acc == null || acc > MAX_ACC_M) return json({ error: 'accuracy' }, 422, cors);
  const dist = meters(u, p);
  if (dist > MAX_DIST_M) return json({ error: 'distance' }, 422, cors);
  const observed = new Date(b.observedAt);
  if (!(Math.abs(observed - now) <= MAX_CLOCK_SKEW_MS)) return json({ error: 'time' }, 422, cors);
  // Tageslicht, nicht in der Stunde vor/nach Sonnenuntergang (Serverzeit, Ort des Platzes)
  const t = SunCalc.getTimes(now, p.lat, p.lon);
  const alt = (SunCalc.getPosition(now, p.lat, p.lon).altitude * 180) / Math.PI;
  if (alt <= 0 || (!isNaN(t.sunset) && Math.abs(now - t.sunset) <= 3600e3)) return json({ error: 'daylight' }, 422, cors);

  const day = now.toISOString().slice(0, 10);
  const client = await clientHash(req, env, day);
  const since = new Date(now - PER_PLACE_INTERVAL_MIN * 60e3).toISOString();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE client_hash = ? AND place_id = ? AND received_at > ?')
    .bind(client, str(place.id), since).first();
  if (recent.n > 0) return json({ error: 'too soon' }, 429, cors);
  const today = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE client_hash = ? AND received_at > ?').bind(client, `${day}T00:00:00`).first();
  if (today.n >= PER_CLIENT_PER_DAY) return json({ error: 'limit' }, 429, cors);

  const pr = b.prediction || {}, sun = b.sun || {}, w = b.weather || {};
  await env.DB.prepare(`INSERT INTO reports (received_at, observed_at, answer, place_id, place_osm, place_name, place_kind, place_lat, place_lon,
      distance_m, accuracy_m, pred_fraction, pred_state, pred_buildings, pred_trees, pred_seat, facade_deg, samples, sun_alt, sun_az, cloud, sun_min, app, client_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(now.toISOString(), observed.toISOString(), answer, str(place.id), str(place.osm), str(place.name), str(place.kind, 40), p.lat, p.lon,
      Math.round(dist), Math.round(acc), num(pr.fraction), str(pr.state, 10), str(pr.buildings, 30), str(pr.trees, 40), str(pr.seat, 20),
      num(pr.facadeDeg) == null ? null : Math.round(pr.facadeDeg), JSON.stringify(Array.isArray(pr.samples) ? pr.samples.slice(0, 5) : []).slice(0, 2000),
      +alt.toFixed(2), num(sun.azimuth), num(w.cloud), num(w.sunMin), str(b.app, 40), client)
    .run();
  return json({ ok: true }, 201, cors);
}

async function getSummary(req, env, cors) {
  const bbox = (new URL(req.url).searchParams.get('bbox') || '').split(',').map(Number);
  if (bbox.length !== 4 || bbox.some((v) => !isFinite(v))) return json({ error: 'bbox' }, 400, cors);
  const [w, s, e, n] = bbox;
  if (e - w > 0.5 || n - s > 0.5) return json({ error: 'bbox too large' }, 400, cors);
  const since = new Date(Date.now() - 60 * 864e5).toISOString();
  const { results } = await env.DB.prepare(`SELECT place_id, place_name, AVG(place_lat) AS lat, AVG(place_lon) AS lon,
      SUM(answer = 'sun') AS sun, SUM(answer = 'shade') AS shade, MAX(received_at) AS last
      FROM reports WHERE place_lon BETWEEN ? AND ? AND place_lat BETWEEN ? AND ? AND received_at > ? GROUP BY place_id LIMIT 500`)
    .bind(w, e, s, n, since).all();
  return json({ places: results }, 200, { ...cors, 'Cache-Control': 'public, max-age=300' });
}

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const { pathname } = new URL(req.url);
    try {
      // Meldungen nur von der eigenen App (CORS allein verhindert das Schreiben nicht)
      if (req.method === 'POST' && pathname === '/reports') return cors['Access-Control-Allow-Origin'] ? await postReport(req, env, cors) : json({ error: 'origin' }, 403, cors);
      if (req.method === 'GET' && pathname === '/summary') return await getSummary(req, env, cors);
      if (req.method === 'GET' && pathname === '/') return json({ service: 'sunseat-api', ok: true }, 200, cors);
      return json({ error: 'not found' }, 404, cors);
    } catch (err) {
      return json({ error: 'server' }, 500, cors);
    }
  },
};
