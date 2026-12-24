// Sunseat – Sonnen-Karte mit Cafés und Bars
import { SunLayer, MIN_ZOOM } from './sunlayer.js';
import { clearLocalFeedback } from './db.js';
import { API_URL } from './config.js';
import { loadProfiles, intersectsHamburg, covers, sunFraction, timeline } from './profiles.js';
import { RegionLayer, REGION_MAX_ZOOM } from './regionlayer.js';
import { LiveProfiles } from './liveprofiles.js';
import { Terrain } from './terrain.js';
import { sunVector } from './shadow.js';
import { Places, SUNNY, openTimeline, subLabel, weekHours, preciseContext, preciseTimeline } from './places.js';

/* global maplibregl, SunCalc */

const STYLE = 'https://tiles.openfreemap.org/styles/positron';
const TILES = 'https://tiles.openfreemap.org/planet';
const START = { lng: 9.9662, lat: 53.5636, zoom: 16.4 }; // Sternschanze
const STEP = 5;              // Minuten
const PLACES_ZOOM = 15;      // ab hier alle Cafés und Bars
const OVERVIEW_ZOOM = 13;    // ab hier die Orte in der Sonne
const MAX_LIST = 120;
const PROFILE_ZOOM = 10;     // ab hier vorab berechnete Sonnenplätze (Hamburg)
const MAX_TILES = 40;        // mehr Kacheln (sehr großer Bildschirm, weit herausgezoomt) werden nicht geladen

const $ = (id) => document.getElementById(id);
const fmtTime = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: 'numeric' });
const fmtWeekday = new Intl.DateTimeFormat('de-DE', { weekday: 'long' });
const fmtDate = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
// Apple-Geräte (iPhone, iPad, Mac): zusätzlich Route in Apple Karten
const APPLE = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
const uhr = (d) => `${fmtTime.format(d)} Uhr`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const store = {
  get(k, d) { try { const v = localStorage.getItem('sunseat.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sunseat.' + k, JSON.stringify(v)); } catch { /* egal */ } },
};

const state = {
  dayOffset: 0, steps: [], suns: [], idx: 0, dayKey: '',
  clouds: null, cloudsAt: null,
  filters: { open: false, cafe: false, bar: false, bench: false, ...store.get('filters3', {}) },
  places: [], source: 'osm', rows: [], selected: null, placesKey: '',
  detent: 'medium',
  reported: new Map(),   // Ort -> letzte Meldung in dieser Sitzung (nur im Speicher)
};

/* ================= Karte ================= */

// Jedes Gerät startet mit seiner eigenen Ansicht: zuletzt gesehene Stelle auf diesem Gerät,
// danach der eigene Standort. Positionen aus Links anderer Geräte werden ignoriert.
if (location.hash) history.replaceState(null, '', location.pathname + location.search);
const lastView = store.get('view', null);
const map = new maplibregl.Map({
  container: 'map', style: STYLE,
  center: lastView ? [lastView.lng, lastView.lat] : [START.lng, START.lat], zoom: lastView?.zoom ?? START.zoom,
  minZoom: 1, maxZoom: 19, renderWorldCopies: false,
  dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Wetter <a href="https://open-meteo.com">Open-Meteo</a> · 3D-Stadtmodell und Baumkataster © Freie und Hansestadt Hamburg (<a href="https://www.govdata.de/dl-de/by-2-0">dl-de/by-2.0</a>)' }), 'bottom-right');

let layer, places, me, region, live;
// Hügel und Berge: neu zeichnen und rechnen, sobald Geländehorizonte da sind
const terrain = new Terrain(() => { layer?.refresh(); renderPlaces(); });

// Start, sobald Kartenstil und Kachelquelle bereit sind (vor Schriften und erstem Bild)
let started = false;
map.on('sourcedata', (e) => { if (e.sourceId === 'openmaptiles' && e.sourceDataType === 'metadata' && map.getSource('openmaptiles')?.tiles) start(); });
map.on('load', () => start());

async function start() {
  if (started) return;
  started = true;
  for (const l of map.getStyle().layers) if (/housenum|poi/i.test(l.id)) map.setLayoutProperty(l.id, 'visibility', 'none');
  const firstLabel = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  // Gebäude aus denselben Kacheln wie die Karte (bereits geladen, kein zweiter Abruf)
  let tileUrl = map.getSource('openmaptiles')?.tiles?.[0];
  if (!tileUrl) try { tileUrl = (await (await fetch(TILES)).json()).tiles[0]; } catch { notice('Karte lässt sich gerade nicht laden'); return; }
  layer = new SunLayer(map, tileUrl, { beforeId: firstLabel, onStatus, onTrees: () => { clearTimeout(state.treeTimer); state.treeTimer = setTimeout(refreshPlaces, 400); } });
  region = new RegionLayer(map, { beforeId: 'sunlayer' });
  live = new LiveProfiles(layer);
  places = new Places(layer);
  places.terrain = terrain;
  layer.terrain = terrain;
  addPlaceLayers();
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  selectDay(0);
  loadClouds();
  refreshPlaces();
}

map.on('moveend', () => {
  const c = map.getCenter();
  store.set('view', { lng: +c.lng.toFixed(5), lat: +c.lat.toFixed(5), zoom: +map.getZoom().toFixed(2) });
  updateSun();
  refreshPlaces();
  if (!state.cloudsAt || distKm(c, state.cloudsAt) > 5) loadClouds();
  // Tagesablauf für die neue Gegend: bei großer Verschiebung oder beim Wechsel zwischen Tages- und 24-Stunden-Regler
  if (state.steps.length && (distKm(c, state.stepsAt) > 50 || fullDayMode() !== state.fullDay)) selectDay(state.dayOffset, state.steps[state.idx]);
});

function addPlaceLayers() {
  map.addSource('places', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'places-hit', type: 'circle', source: 'places', paint: { 'circle-radius': 16, 'circle-opacity': 0 } });
  map.addLayer({
    id: 'places', type: 'circle', source: 'places',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, ['case', ['get', 'selected'], 7, ['get', 'bench'], 3, 4.5], 16, ['case', ['get', 'selected'], 9, ['get', 'bench'], 4.5, 6.5]],
      'circle-color': ['match', ['get', 'state'], 'sun', '#f5a524', 'part', '#f8c56a', 'cloudsun', '#fbe6c0', 'closed', '#ffffff', '#8a8f99'],
      'circle-stroke-color': ['case', ['get', 'selected'], '#111318', ['==', ['get', 'state'], 'closed'], '#8a8f99', ['==', ['get', 'state'], 'cloudsun'], '#f5a524', '#ffffff'],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 13, ['case', ['get', 'selected'], 2.5, 1.5], 16, ['case', ['get', 'selected'], 3, 2]],
    },
  });
  map.addLayer({
    id: 'places-label', type: 'symbol', source: 'places', minzoom: 16.5,
    layout: {
      'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12,
      'text-anchor': 'top', 'text-offset': [0, 0.9], 'text-max-width': 9, 'text-optional': true,
      'symbol-sort-key': ['get', 'rank'],
    },
    paint: { 'text-color': '#111318', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 },
  });
  map.on('click', 'places-hit', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    if (String(f.properties.id).startsWith('h:')) goToProfilePlace(state.profileIndex?.get(f.properties.id));
    else select(f.properties.id);
  });
  map.on('mouseenter', 'places-hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'places-hit', () => { map.getCanvas().style.cursor = ''; });
}

function onStatus(s) {
  if (s === 'zoom') notice('');
  else if (s === 'loading') notice('Gebäude werden geladen');
  else if (s === 'error') notice('Gebäude lassen sich gerade nicht laden');
  else notice('');
}

let noticeTimer;
function notice(text) {
  clearTimeout(noticeTimer);
  const el = $('notice');
  if (!text) { noticeTimer = setTimeout(() => { el.hidden = true; }, 150); return; }
  el.textContent = text;
  el.hidden = false;
}

/* ================= Zeit ================= */

function dayStart(offset) {
  const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + offset);
  return d;
}

/** Weit herausgezoomt (oder bei Polartag/-nacht) umfasst der Regler den ganzen Tag. */
function fullDayMode() {
  return map.getZoom() < 8;
}

function selectDay(offset, keepTime = null) {
  const c = map.getCenter();
  const times = SunCalc.getTimes(dayStart(offset), c.lat, c.lng);
  const now = new Date();
  state.dayOffset = offset;
  state.stepsAt = { lat: c.lat, lng: c.lng };
  const polar = isNaN(times.sunrise) || isNaN(times.sunset);
  state.fullDay = fullDayMode();
  // Heute reicht der Regler immer bis „jetzt“, auch vor Sonnenaufgang oder nach Sonnenuntergang
  let from = times.sunrise, to = times.sunset;
  if (state.fullDay || polar) {
    from = dayStart(offset); from.setHours(0, 0, 0, 0);
    to = new Date(from.getTime() + 24 * 3600e3 - STEP * 60000);
  }
  if (offset === 0) { if (now < from) from = now; if (now > to) to = now; }
  const start = new Date(from);
  start.setMinutes(Math.floor(start.getMinutes() / STEP) * STEP, 0, 0);
  state.steps = [];
  for (let t = start.getTime(); t <= to.getTime() + STEP * 60000 - 1; t += STEP * 60000) state.steps.push(new Date(t));
  state.suns = state.steps.map((t) => ({ ...sunVector(SunCalc.getPosition(t, c.lat, c.lng)), date: t }));
  state.dayKey = `${offset}:${start.getTime()}:${state.steps.length}:${c.lat.toFixed(2)},${c.lng.toFixed(2)}`;
  state.sunrise = times.sunrise; state.sunset = times.sunset;
  const target = keepTime || (offset === 0 ? now : polar ? new Date(dayStart(offset)) : times.solarNoon);
  state.idx = nearestIdx(target);
  const s = $('slider');
  s.max = state.steps.length - 1;
  s.value = state.idx;
  if (polar) {
    const alt = SunCalc.getPosition(dayStart(offset), c.lat, c.lng).altitude;
    $('rise').textContent = alt > 0 ? 'Polartag: Sonne geht nicht unter' : 'Polarnacht: Sonne geht nicht auf';
    $('set').textContent = '';
  } else {
    $('rise').textContent = `Sonnenaufgang ${uhr(times.sunrise)}`;
    $('set').textContent = `Sonnenuntergang ${uhr(times.sunset)}`;
  }
  // Uhrzeiten gelten in der Zeitzone des Geräts; weit entfernt darauf hinweisen
  const deviceLon = -new Date().getTimezoneOffset() / 4;   // grobe Längengrad-Entsprechung der Gerätezeitzone
  $('tzNote').textContent = Math.abs(((c.lng - deviceLon + 540) % 360) - 180) > 45 ? 'Uhrzeiten in der Zeitzone dieses Geräts' : '';
  renderDays();
  updateSun();
  renderPlaces();
}

function nearestIdx(t) {
  return state.steps.reduce((best, s, i) => (Math.abs(s - t) < Math.abs(state.steps[best] - t) ? i : best), 0);
}

function renderDays() {
  const nav = $('days');
  nav.replaceChildren();
  for (let o = 0; o < 7; o++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = o === 0 ? 'Heute' : o === 1 ? 'Morgen' : fmtDay.format(dayStart(o));
    b.setAttribute('aria-current', o === state.dayOffset);
    b.onclick = () => selectDay(o);
    nav.append(b);
  }
}


function updateSun() {
  if (!layer || !state.steps.length) return;
  const t = state.steps[state.idx];
  const sun = state.suns[state.idx];
  layer.setSun(sun);
  region?.setDate(t);
  $('time').textContent = uhr(t);
  $('now').setAttribute('aria-pressed', state.dayOffset === 0 && Math.abs(t - new Date()) <= STEP * 60000);
  const pct = (state.idx / Math.max(1, state.steps.length - 1)) * 100;
  $('slider').style.setProperty('--track', `linear-gradient(90deg, var(--sun) ${pct}%, var(--separator) ${pct}%)`);
  renderCloud(t);
}

/* ================= Bewölkung ================= */

async function loadClouds() {
  const c = map.getCenter();
  state.cloudsAt = { lat: c.lat, lng: c.lng };
  try {
    const u = `https://api.open-meteo.com/v1/forecast?latitude=${c.lat.toFixed(3)}&longitude=${c.lng.toFixed(3)}&hourly=cloud_cover,sunshine_duration&minutely_15=sunshine_duration&timezone=auto&forecast_days=7`;
    const j = await (await fetch(u)).json();
    // Nur gespeicherte Antworten (offline) tragen die Abrufzeit
    state.cloudsFrom = j.sunseatFetchedAt || null;
    state.cloudsVersion = (state.cloudsVersion || 0) + 1;
    state.clouds = new Map(j.hourly.time.map((t, i) => [t.slice(0, 13), {
      cloud: j.hourly.cloud_cover?.[i],
      sunMin: j.hourly.sunshine_duration?.[i] != null ? j.hourly.sunshine_duration[i] / 60 : null,
    }]));
    // Viertelstunden (Mitteleuropa: Wettermodell des DWD, 2 km, etwa 2 Tage); sonst nur Stunden
    const m = j.minutely_15;
    state.quarters = m?.time ? new Map(m.time.map((t, i) => [t.slice(0, 16), m.sunshine_duration?.[i]]).filter(([, v]) => v != null).map(([k, v]) => [k, v / 60])) : null;
  } catch { state.clouds = null; }
  if (state.steps.length) { updateSun(); renderPlaces(); }
}

const hourKey = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`;
};
const quarterKey = (d) => `${hourKey(d)}:${String(d.getMinutes()).padStart(2, '0')}`;

/** Minuten, in denen die Sonne zwischen a und b über dem Horizont steht (am Ort der Vorhersage). */
function possibleMinutes(a, b) {
  const at = state.cloudsAt || { lat: 0, lng: 0 };
  const st = SunCalc.getTimes(new Date((a + b) / 2), at.lat, at.lng);
  if (isNaN(st.sunrise) || isNaN(st.sunset)) return SunCalc.getPosition(new Date((a + b) / 2), at.lat, at.lng).altitude > 0 ? (b - a) / 60000 : 0; // Polartag/-nacht
  return Math.max(0, Math.min(b, st.sunset.getTime()) - Math.max(a, st.sunrise.getTime())) / 60000;
}

/** Wetter zur Zeit t. Sonnenscheindauer ist bei Open-Meteo die Summe der vorangehenden Stunde. */
function weatherAt(t) {
  if (!state.clouds) return null;
  const cur = state.clouds.get(hourKey(t));
  const next = new Date(t); next.setMinutes(0, 0, 0); next.setHours(next.getHours() + 1);
  const sum = state.clouds.get(hourKey(next));
  if (!cur && !sum) return null;
  const cloud = cur?.cloud ?? sum?.cloud;
  const sunMin = sum?.sunMin ?? cur?.sunMin;
  // Sonnenschein im Verhältnis zur möglichen Sonnenzeit (bei Sonnenauf- und -untergang kürzer).
  // Viertelstunde, wenn vorhanden (Wert gilt für die vorangehenden 15 Minuten), sonst die Stunde.
  const q0 = new Date(t); q0.setMinutes(Math.floor(q0.getMinutes() / 15) * 15, 0, 0);
  const q1 = q0.getTime() + 900e3;
  const sunQ = state.quarters?.get(quarterKey(new Date(q1)));
  const h0 = new Date(t); h0.setMinutes(0, 0, 0);
  let possible, share = null;
  if (sunQ != null) {
    possible = possibleMinutes(q0.getTime(), q1);
    if (possible >= 3) share = Math.min(1, sunQ / possible);
    else possible = possibleMinutes(h0.getTime(), h0.getTime() + 3600e3); // Viertelstunde fast ohne Sonne: Stunde nehmen
  }
  if (share == null) {
    possible = possibleMinutes(h0.getTime(), h0.getTime() + 3600e3);
    if (sunMin != null && possible >= 5) share = Math.min(1, sunMin / possible);
  }
  // Bedeckt: weniger als ein Viertel der möglichen Sonnenzeit (ersatzweise ab 85 % Bewölkung)
  const cloudy = share != null ? share < 0.25 : cloud >= 85;
  const label = possible < 5 ? '' : cloudy ? 'Bedeckt' : share != null ? (share >= 0.75 ? 'Sonnig' : 'Teils bewölkt') : cloud < 30 ? 'Sonnig' : 'Teils bewölkt';
  return { cloud, sunMin, cloudy, label };
}


function renderCloud(t) {
  const w = weatherAt(t);
  state.cloudy = !!w?.cloudy;
  layer?.setCloudy(state.cloudy);
  // Länger ohne Verbindung (Vorhersage älter als 30 Minuten): Stand der Vorhersage nennen
  const old = state.cloudsFrom && Date.now() - state.cloudsFrom > 30 * 60000 ? `, Vorhersage von ${uhr(new Date(state.cloudsFrom))}` : '';
  $('cloud').textContent = w?.label ? w.label + old : '';
  $('cloud').classList.toggle('cloudy', state.cloudy);
}

function distKm(a, b) {
  const dx = (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180), dy = (a.lat - b.lat) * 111;
  return Math.hypot(dx, dy);
}

/* ================= Orte ================= */

let placesRun = 0;
async function refreshPlaces() {
  if (!places) return;
  const run = ++placesRun;
  // Weit herausgezoomt in Hamburg: vorab berechnete Profile, nichts live laden
  if (profileMode()) { refreshProfiles(); renderPlaces(); return; }
  if (state.filters.bench) refreshBenches();
  const keys = map.getZoom() >= OVERVIEW_ZOOM ? layer.visibleTiles() : [];
  if (!keys.length || keys.length > MAX_TILES) {
    state.places = [];
    state.placesKey = '';
    renderPlaces();
    return;
  }
  const key = keys.join(',');
  if (key !== state.placesKey) {
    state.placesKey = key;
    state.fullDone = false;
    state.haveOsm = false;
    listStatus('Orte werden geladen');
    const { fast, full } = places.inTiles(keys);
    state.fastP = fast
      .then((list) => { if (state.placesKey === key && !state.haveOsm) { state.places = list; state.source = 'tiles'; } })
      .catch(() => { if (state.placesKey === key) listStatus('Orte lassen sich gerade nicht laden'); });
    full.then(async (list) => {
      if (state.placesKey !== key) return;
      state.fullDone = true;
      if (list) { state.places = list; state.source = 'osm'; state.haveOsm = true; }
      try { await places.prepare(visiblePlaces(Infinity)); } catch { /* egal */ }
      if (state.placesKey === key) renderPlaces();
    });
  }
  await state.fastP;
  if (run !== placesRun) return;
  listStatus('Sonne wird berechnet');
  try { await places.prepare(visiblePlaces(Infinity)); } catch { return; }
  if (run !== placesRun) return;
  renderPlaces();
}

/** Titel der Liste während Laden oder bei Fehler (ersetzt Titel und Zusatz). */
function listStatus(text) {
  if (state.selected) return;
  $('listTitle').textContent = text;
  $('listMeta').textContent = '';
}

/** Bänke (zusätzlich zu Cafés und Bars, nur bei starkem Zoom): aus OpenStreetMap über Overpass. */
async function refreshBenches() {
  const keys = map.getZoom() >= PLACES_ZOOM ? layer.visibleTiles() : [];
  if (!keys.length || keys.length > MAX_TILES) return;
  const key = keys.join(',');
  if (key === state.benchKey) return;
  state.benchKey = key;
  state.benchError = false;
  const list = await places.benchesIn(keys);
  if (state.benchKey !== key) return;
  if (!list) { state.benchError = true; state.benchKey = ''; renderPlaces(); return; }
  state.benches = list;
  try { await places.prepare(visiblePlaces(Infinity)); } catch { /* Gebäude fehlen */ }
  renderPlaces();
}

/** Alle geladenen Orte: Cafés und Bars, dazu Bänke, wenn gewählt. */
function allPlaces() {
  return state.filters.bench && state.benches ? state.places.concat(state.benches) : state.places;
}

/** Gewählte Arten; ohne Auswahl Cafés und Bars (Bänke nur auf Wunsch). */
function shownKinds() {
  const f = state.filters;
  const k = ['cafe', 'bar', 'bench'].filter((x) => f[x]);
  return k.length ? k : ['cafe', 'bar'];
}
const kindOf = (p) => (p.bench ? 'bench' : p.kind);

function visiblePlaces(limit = MAX_LIST) {
  const b = map.getBounds();
  const c = map.getCenter();
  return allPlaces()
    .filter((p) => b.contains([p.lon, p.lat]) || p.id === state.selected)
    .map((p) => ({ p, d: distKm(c, { lat: p.lat, lng: p.lon }) }))
    .sort((a, b2) => a.d - b2.d)
    .slice(0, limit)
    .map((x) => x.p);
}

/** Sonne und Öffnung eines Ortes für den gewählten Tag (gecacht). */
function info(p) {
  if (!places?.index) return null;
  let { sun, facadeDeg, seat } = places.sunTimeline(p, state.dayKey, state.suns);
  // Im Gebiet des 3D-Stadtmodells genauer rechnen
  const ctx = state.precise?.ctx;
  let precise = false;
  if (ctx) {
    const [x, y] = layer.proj.toXY(p.lat, p.lon);
    if (ctx.lod.covers(x, y, 60)) { sun = preciseTimeline(places, p, ctx, state.dayKey, state.suns); precise = true; }
  }
  return { sun, open: openArr(p), facadeDeg, seat, precise };
}

function openArr(p) {
  p._open ??= new Map();
  if (!p._open.has(state.dayKey)) p._open.set(state.dayKey, openTimeline(p, state.steps));
  return p._open.get(state.dayKey);
}

function sunState(v) { return v < 0 ? 'night' : v >= SUNNY ? 'sun' : v > 0 ? 'part' : 'shade'; }

/** Bedeckt laut Vorhersage, je Zeitschritt des gewählten Tages (gemerkt). */
function cloudSteps(steps = state.steps) {
  const key = (steps === state.steps ? state.dayKey : steps[0]?.getTime()) + ':' + (state.cloudsVersion || 0);
  if (state._cloudSteps?.key !== key) state._cloudSteps = { key, arr: steps.map((t) => !!weatherAt(t)?.cloudy) };
  return state._cloudSteps.arr;
}

/** Ende der Sonne ab Schritt i: erster Schritt ohne Sonne (Schatten oder bedeckt). */
function sunEnd(sun, cl, i) {
  let j = i; while (j < sun.length && sun[j] >= SUNNY && !cl[j]) j++;
  return j;
}

/** Text zur Sonne am Platz, mit Wetter. Bedeckt: was bei klarem Himmel wäre. */
function sunText(sun, i, steps = state.steps, sunset = state.sunset) {
  const v = sun[i], st = sunState(v), cl = cloudSteps(steps);
  const bis = (j) => (j >= sun.length ? `bis Sonnenuntergang (${uhr(sunset)})` : `bis ${uhr(steps[j])}`);
  if (st === 'night') return { st, text: 'Keine Sonne' };
  if (st === 'sun' && cl[i]) {
    let j = i; while (j < sun.length && sun[j] >= SUNNY) j++;
    return { st, cloud: true, text: `Bedeckt. Bei klarem Himmel Sonne ${bis(j)}` };
  }
  if (st === 'sun') return { st, text: `Sonne ${bis(sunEnd(sun, cl, i))}` };
  let j = i; while (j < sun.length && !(sun[j] >= SUNNY && !cl[j])) j++;
  let later = j < sun.length ? `Sonne ab ${uhr(steps[j])}` : 'danach keine Sonne';
  if (j >= sun.length && sun.some((x, k) => k > i && x >= SUNNY)) later = 'danach bedeckt';
  return { st, text: st === 'part' ? `Halbschatten, ${later}` : `Schatten, ${later}` };
}

function openText(p, t, code) {
  if (!p.oh) return { cls: '', text: state.source === 'tiles' ? '' : 'Öffnungszeiten unbekannt' };
  if (p.oh === 'invalid') return { cls: '', text: 'Öffnungszeiten unbekannt' };
  if (code === 3) { // offenes Ende, z. B. „12:00+“
    let from = null;
    try { from = p.oh.getOpenIntervals(new Date(t - 864e5), new Date(t.getTime() + 60000)).find(([a, b]) => a <= t && b > t)?.[0]; } catch { /* egal */ }
    return { cls: 'is-open', text: from ? `Geöffnet seit ${uhr(from)}` : 'Geöffnet' };
  }
  if (code === 2) return { cls: '', text: 'Öffnungszeiten unbekannt' };
  let next = null;
  try { next = p.oh.getNextChange(t); } catch { /* egal */ }
  const when = (n) => {
    if (!n) return '';
    if (n.toDateString() === t.toDateString()) return uhr(n);
    if (n - t < 6 * 864e5) return `${fmtWeekday.format(n)} ${uhr(n)}`;
    return `am ${fmtDate.format(n)}`;
  };
  if (code === 1) return { cls: 'is-open', text: next ? `Geöffnet bis ${when(next)}` : 'Geöffnet' };
  return { cls: 'is-closed', text: next ? `Geschlossen, öffnet ${when(next)}` : 'Geschlossen' };
}

function passes(p, inf, i) {
  const f = state.filters;
  if (!shownKinds().includes(kindOf(p))) return false;
  // Bänke haben keine Öffnungszeiten und sind selbst der Sitzplatz
  // Ausdrücklich ohne Außenplätze: kein Sonnenplatz
  if (!p.bench && p.seating === false) return false;
  if (!p.bench && f.open && inf.open[i] !== 1 && inf.open[i] !== 3) return false;
  return true;
}

function renderPlaces() {
  if (!state.steps.length) return;
  if (profileMode()) { renderProfiles(); return; }
  const i = state.idx, t = state.steps[i];
  const zoom = map.getZoom();
  const zoomOk = zoom >= PLACES_ZOOM;
  const overview = !zoomOk && zoom >= OVERVIEW_ZOOM && state.places.length > 0;
  let inView = zoomOk ? visiblePlaces() : [];
  if (overview && places?.index) {
    // Weit herausgezoomt: nur Orte, die gerade Sonne haben (günstig: nur dieser Zeitpunkt)
    inView = visiblePlaces(Infinity).filter((p) => places.sunAt(p, state.dayKey, state.suns, i) >= SUNNY && openArr(p)[i] !== 0);
  }
  const rows = [];
  let unknownHours = 0;
  for (const [k, p] of inView.entries()) {
    // Volle Tageskurve nur für die Liste; für weitere Punkte reicht der aktuelle Zeitpunkt
    const inf = k < MAX_LIST || zoomOk ? info(p) : { sun: Object.assign([], { [i]: places.sunAt(p, state.dayKey, state.suns, i) }), open: openArr(p), lite: true };
    if (!inf) continue;
    if (state.filters.open && !p.bench && inf.open[i] === 2) unknownHours++;
    if (!passes(p, inf, i) && p.id !== state.selected) continue;
    rows.push({ p, inf });
  }
  const rank = ({ inf }) => {
    const v = inf.sun[i], closed = inf.open[i] === 0;
    if (closed) return 5;
    if (v >= SUNNY) return 0;
    if (v > 0) return 1;
    for (let j = i + 1; j < inf.sun.length; j++) if (inf.sun[j] >= SUNNY) return 2;
    return 3;
  };
  rows.sort((a, b) => rank(a) - rank(b));
  state.rows = rows;
  // Aus der Übersicht angetippter Ort: nach dem Heranzoomen den passenden Live-Ort öffnen
  const pend = state.pendingSelect;
  if (pend && zoomOk && !state.selected) {
    const hit = allPlaces().find((x) => x.name === pend.name && metersBetween(x, pend) < 60);
    if (hit) { state.pendingSelect = null; select(hit.id); return; }
    if (Date.now() - pend.at > 30000) state.pendingSelect = null;
  }

  // Karte
  map.getSource('places')?.setData({
    type: 'FeatureCollection',
    features: rows.map(({ p, inf }, k) => {
      let st = inf.open[i] === 0 ? 'closed' : sunState(inf.sun[i]);
      if (state.cloudy && (st === 'sun' || st === 'part')) st = 'cloudsun';
      return { type: 'Feature', properties: { id: p.id, name: p.bench ? '' : p.name, bench: !!p.bench, state: st, selected: p.id === state.selected, rank: k },
        geometry: { type: 'Point', coordinates: [p.lon, p.lat] } };
    }),
  });

  if (state.selected) { renderDetail(); return; }

  // Liste
  const sunny = rows.filter(({ inf }) => inf.sun[i] >= SUNNY && inf.open[i] !== 0).length;
  const kinds = shownKinds();
  const bench = kinds.length === 1 && kinds[0] === 'bench';
  const word = (n) => (bench ? (n === 1 ? 'Bank' : 'Bänke') : n === 1 ? 'Ort' : 'Orte');
  if (overview) {
    $('listTitle').textContent = rows.length ? `${rows.length} ${word(rows.length)} ${state.cloudy ? 'mit Sonne bei klarem Himmel' : 'in der Sonne'}` : 'Keine Orte in der Sonne';
    $('listMeta').textContent = 'im Kartenausschnitt';
  } else {
    $('listTitle').textContent = !zoomOk ? (bench ? 'Bänke' : 'Orte') : rows.length ? `${rows.length} ${word(rows.length)} im Kartenausschnitt` : `Keine ${bench ? 'Bänke' : 'Orte'}`;
    $('listMeta').textContent = zoomOk && rows.length ? (state.cloudy ? `davon ${sunny} in der Sonne bei klarem Himmel` : `davon ${sunny} in der Sonne`) : '';
  }
  const ul = $('list');
  ul.replaceChildren();
  const note = (text) => { const li = document.createElement('li'); li.className = 'empty'; li.textContent = text; ul.append(li); };
  if (!zoomOk && !overview) {
    note(bench ? 'Bänke erscheinen beim Heranzoomen.' : zoom < OVERVIEW_ZOOM || state.placesKey === '' ? 'Orte erscheinen beim Heranzoomen.' : 'Orte werden geladen.');
    return;
  }
  if (state.filters.bench && state.benchError) note('Bänke lassen sich gerade nicht laden.');
  if (overview) note(state.filters.bench ? 'Alle Orte und Bänke erscheinen beim Heranzoomen.' : 'Alle Orte erscheinen beim Heranzoomen.');
  if (state.source === 'tiles') note(state.fullDone ? 'Öffnungszeiten lassen sich gerade nicht laden.' : 'Öffnungszeiten werden geladen.');
  if (state.filters.open && unknownHours) note(`${unknownHours} ${unknownHours === 1 ? 'Ort' : 'Orte'} ohne Öffnungszeiten ausgeblendet.`);
  if (!rows.length) { note(`Keine ${bench ? 'Bänke' : 'Orte'} für die gewählten Filter.`); return; }
  for (const { p, inf } of rows) {
    if (inf.lite) continue;
    const s = sunText(inf.sun, i), o = p.bench ? { cls: '', text: '' } : openText(p, t, inf.open[i]);
    const li = document.createElement('li');
    const closed = inf.open[i] === 0;
    const cloudy = state.cloudy && (s.st === 'sun' || s.st === 'part');
    li.innerHTML = `<button type="button" class="row">
      <span class="status-dot ${closed ? 'closed' : cloudy ? 'cloudsun' : s.st}" aria-hidden="true"></span>
      <span class="row-main">
        <span class="row-title">${esc(p.bench ? subLabel(p) : p.name)}</span>
        <span class="row-sub"><span class="${s.st === 'sun' && !closed && !cloudy ? 'is-sun' : ''}">${s.text}</span></span>
        ${p.bench ? '' : o.text ? `<span class="row-sub"><span class="${o.cls}">${o.text}</span> · ${subLabel(p)}</span>` : `<span class="row-sub">${subLabel(p)}</span>`}
      </span>
    </button>`;
    li.firstChild.onclick = () => select(p.id);
    ul.append(li);
  }
}

/* ================= Vorab berechnete Sonnenplätze (weiter Zoom) ================= */

const LIVE_COMPUTE_ZOOM = 12;  // ab hier fehlende Kacheln im Browser berechnen
const LIVE_MAX_TILES = 60;     // höchstens so viele Kacheln auf einmal berechnen
const LIVE_MAX_LOOKUP = 400;   // höchstens so viele Kacheln im Zwischenspeicher nachsehen

/** Zoom 10–15: Sonnenplätze aus Horizontprofilen (Hamburg-Datei und/oder im Browser berechnet). */
function profileMode() {
  const z = map.getZoom();
  return !!live && z >= PROFILE_ZOOM && z < PLACES_ZOOM;
}

/** Profile für den Ausschnitt laden bzw. berechnen. */
function refreshProfiles() {
  // Vorab berechnete Hamburger Profile nur laden, wenn der Ausschnitt Hamburg berührt
  if (!state.profilesLoading && intersectsHamburg(map.getBounds())) {
    state.profilesLoading = loadProfiles().then((pr) => { state.profiles = pr; if (pr) refreshPlaces(); });
  }
  const keys = layer.visibleTiles();
  state.profileTiles = keys;
  if (keys.length > LIVE_MAX_LOOKUP) { state.profileProgress = null; renderPlaces(); return; }
  const compute = map.getZoom() >= LIVE_COMPUTE_ZOOM && keys.length <= LIVE_MAX_TILES;
  const run = (state.profileRun = (state.profileRun || 0) + 1);
  let last = 0;
  live.request(keys, {
    compute,
    onProgress: (done, total) => {
      if (run !== state.profileRun) return;
      state.profileProgress = { done, total, compute };
      if (done === total || Date.now() - last > 700) { last = Date.now(); renderPlaces(); }
    },
  });
}

function goToProfilePlace(pl) {
  if (!pl) return;
  state.pendingSelect = { name: pl.name, lat: pl.lat, lon: pl.lon, at: Date.now() };
  map.easeTo({ center: [pl.lon, pl.lat], zoom: 17, duration: 700 });
}

function renderProfiles() {
  const i = state.idx, sun = state.suns[i];
  const f = state.filters;
  const b = map.getBounds(), c = map.getCenter();
  // Hamburg-Datei (mit Bäumen) hat Vorrang, sonst im Browser berechnete Profile
  const seen = new Set(), all = [];
  for (const pl of state.profiles?.places || []) if (b.contains([pl.lon, pl.lat])) { seen.add(pl.id); all.push(pl); }
  for (const pl of live.placesIn(state.profileTiles || [])) if (!seen.has(pl.id) && b.contains([pl.lon, pl.lat])) { seen.add(pl.id); all.push(pl); }
  state.profileIndex = new Map(all.map((pl) => [pl.id, pl]));
  const sunny = [];
  const kinds = shownKinds();
  // Geländehorizont: weiter herausgezoomt gröber (weniger Rechnung)
  const z = map.getZoom(), cell = z >= 13 ? 0.005 : z >= 12 ? 0.02 : 0.05;
  for (const pl of all) {
    if (!kinds.includes(pl.kind)) continue;
    if (sunFraction(pl, sun, 36) >= SUNNY && !terrain.blocked(pl.lat, pl.lon, sun, cell)) sunny.push(pl);
  }
  const center = { lat: c.lat, lon: c.lng };
  sunny.sort((a, b2) => metersBetween(center, a) - metersBetween(center, b2));
  map.getSource('places')?.setData({
    type: 'FeatureCollection',
    features: sunny.map((pl, k) => ({
      type: 'Feature',
      properties: { id: pl.id, name: pl.name, state: state.cloudy ? 'cloudsun' : 'sun', selected: false, rank: k },
      geometry: { type: 'Point', coordinates: [pl.lon, pl.lat] },
    })),
  });
  if (state.selected) return;
  $('listTitle').textContent = sunny.length ? `${sunny.length} ${sunny.length === 1 ? 'Ort' : 'Orte'} ${state.cloudy ? 'mit Sonne bei klarem Himmel' : 'in der Sonne'}` : 'Keine Orte in der Sonne';
  $('listMeta').textContent = 'im Kartenausschnitt';
  const ul = $('list');
  ul.replaceChildren();
  const note = (text) => { const li = document.createElement('li'); li.className = 'empty'; li.textContent = text; ul.append(li); };
  const pg = state.profileProgress;
  if (f.bench) note('Bänke erscheinen beim Heranzoomen.');
  if ((state.profileTiles?.length || 0) > LIVE_MAX_LOOKUP) note('Orte erscheinen beim Heranzoomen.');
  else if (pg && pg.done < pg.total) note(pg.compute ? `Sonne wird berechnet: ${Math.round((pg.done / pg.total) * 100)} %.` : 'Weitere Orte erscheinen beim Heranzoomen.');
  if (sun.altDeg <= 0.5) { note(`Um ${uhr(state.steps[i])} steht die Sonne unter dem Horizont.`); return; }
  for (const pl of sunny.slice(0, MAX_LIST)) {
    const tl = timeline(pl, state.suns, 36).map((v, k) => (v > 0 && terrain.blocked(pl.lat, pl.lon, state.suns[k], cell) ? 0 : v));
    const until = sunText(tl, i).text;
    const li = document.createElement('li');
    li.innerHTML = `<button type="button" class="row">
      <span class="status-dot ${state.cloudy ? 'cloudsun' : 'sun'}" aria-hidden="true"></span>
      <span class="row-main">
        <span class="row-title">${esc(pl.name)}</span>
        <span class="row-sub"><span class="${state.cloudy ? '' : 'is-sun'}">${until}</span></span>
        <span class="row-sub">${subLabel(pl)}</span>
      </span>
    </button>`;
    li.firstChild.onclick = () => goToProfilePlace(pl);
    ul.append(li);
  }
}

/* ================= Detail ================= */

function select(id) {
  state.selected = id;
  const p = allPlaces().find((x) => x.id === id);
  if (p) loadPrecise(p);
  if (p) {
    const pad = window.innerWidth >= 760 ? 0 : Math.min(window.innerHeight * 0.55, sheetHeights().medium) / 2;
    map.easeTo({ center: [p.lon, p.lat], offset: [0, -pad], zoom: Math.max(map.getZoom(), 17), duration: 500 });
  }
  $('listView').hidden = true;
  $('detailView').hidden = false;
  $('content').scrollTop = 0;
  if (state.detent === 'small') setDetent('medium');
  renderPlaces();
}

/** 3D-Stadtmodell um den gewählten Ort laden (nur Hamburg). */
async function loadPrecise(p) {
  const ctx = state.precise?.ctx;
  if (ctx) {
    const [x, y] = layer.proj.toXY(p.lat, p.lon);
    if (ctx.lod.covers(x, y, 60)) return; // schon geladen
  }
  state.preciseAbort?.abort();
  const ac = new AbortController();
  state.preciseAbort = ac;
  state.preciseStatus = { id: p.id, status: 'loading' };
  renderPlaces();
  try {
    const next = await preciseContext(places, p, ac.signal);
    if (ac.signal.aborted) return;
    state.preciseStatus = { id: p.id, status: next ? 'ok' : 'none' };
    if (next) { state.precise = { ctx: next }; layer.setLod2(next.lod); }
  } catch {
    if (ac.signal.aborted) return;
    state.preciseStatus = { id: p.id, status: 'error' };
  }
  renderPlaces();
}

function deselect() {
  state.selected = null;
  state.rateFor = null;
  $('listView').hidden = false;
  $('detailView').hidden = true;
  renderPlaces();
}

function renderDetail() {
  const p = allPlaces().find((x) => x.id === state.selected);
  const v = $('detailView');
  if (!p) { deselect(); return; }
  const inf = info(p);
  if (!inf) return;
  const i = state.idx, t = state.steps[i];
  const s = sunText(inf.sun, i), o = p.bench ? { cls: '', text: '' } : openText(p, t, inf.open[i]);
  const tg = p.tags || {};
  const addr = [tg['addr:street'] && `${tg['addr:street']} ${tg['addr:housenumber'] || ''}`.trim(), tg['addr:postcode'] && `${tg['addr:postcode']} ${tg['addr:city'] || ''}`.trim()].filter(Boolean).join(', ');
  const web = tg.website || tg['contact:website'];
  const phone = tg.phone || tg['contact:phone'];
  const appleRoute = `https://maps.apple.com/?daddr=${p.lat},${p.lon}&q=${encodeURIComponent(p.name)}`;
  const googleRoute = `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lon}`;
  const cl = cloudSteps();
  const total = [...inf.sun].filter((x, j) => x >= SUNNY && !cl[j]).length * STEP;

  // Tagesleiste aus Sonnen-Abschnitten
  const n = state.steps.length;
  let segs = '';
  for (let j = 0; j < n;) {
    // Bedeckte Stunden grau statt orange
    const segState = (x) => { const st = sunState(inf.sun[x]); return (st === 'sun' || st === 'part') && cl[x] ? 'cloud' : st; };
    const st = segState(j);
    let k = j; while (k < n && segState(k) === st) k++;
    const col = st === 'sun' ? 'var(--sun)' : st === 'part' ? 'var(--sun-soft)' : st === 'cloud' ? 'var(--cloud-bar)' : 'transparent';
    if (col !== 'transparent') segs += `<i style="left:${(j / n) * 100}%;width:${((k - j) / n) * 100}%;background:${col}"></i>`;
    j = k;
  }
  const week = weekHours(p, t);
  const dayName = state.dayOffset === 0 ? 'heute' : state.dayOffset === 1 ? 'morgen' : `am ${fmtWeekday.format(t)}`;

  // Bewertungsbereich beim Neuzeichnen behalten (Zustand und Knöpfe)
  const keepRate = state.rateFor === p.id ? $('rateBox') : null;
  keepRate?.remove();
  v.innerHTML = `
    <button type="button" class="back" id="back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>Zurück</button>
    <h2>${esc(p.bench ? subLabel(p) : p.name)}</h2>
    <div class="subtitle">${[!p.bench && subLabel(p), !p.bench && p.seating === true && 'mit Außenplätzen', addr && esc(addr)].filter(Boolean).join(' · ')}</div>
    <div class="actions">
      ${APPLE ? `<a class="action primary" href="${appleRoute}" target="_blank" rel="noopener">Apple Karten</a>
      <a class="action primary" href="${googleRoute}" target="_blank" rel="noopener">Google Maps</a>`
        : `<a class="action primary" href="${googleRoute}" target="_blank" rel="noopener">Route</a>`}
    </div>
    ${web || phone ? `<div class="actions">
      ${web ? `<a class="action" href="${esc(web)}" target="_blank" rel="noopener">Website</a>` : ''}
      ${phone ? `<a class="action" href="tel:${esc(phone.replace(/\s/g, ''))}">Anrufen</a>` : ''}
    </div>` : ''}

    <section class="group">
      <h3>Sonne ${dayName}</h3>
      <div class="status-line ${s.st === 'sun' && !s.cloud ? 'is-sun' : ''}">${s.text}</div>
      <div class="dayline" aria-hidden="true">${segs}<i class="now" style="left:${(i / n) * 100}%"></i></div>
      <div class="dayline-scale"><span>Sonnenaufgang ${uhr(state.sunrise)}</span><span>Sonnenuntergang ${uhr(state.sunset)}</span></div>
      ${segs.includes('--cloud-bar') ? '<p class="note">Grau: Sonne am Platz, aber bedeckt laut Vorhersage.</p>' : ''}
      <p class="note">${total ? `Sonne an diesem Tag insgesamt ${total >= 60 ? Math.floor(total / 60) + ' h' : ''}${total >= 60 && total % 60 ? ' ' : ''}${total % 60 ? (total % 60) + ' min' : ''}.` : 'An diesem Tag keine Sonne.'}</p>
    </section>

    <section class="group" ${state.rateFor === p.id && state.rateVisible ? '' : 'hidden'}>
      <h3>Scheint hier gerade die Sonne?</h3>
      <div id="rateBox"></div>
    </section>

    ${p.bench ? '' : `<section class="group">
      <h3>Öffnungszeiten</h3>
      ${o.text ? `<div class="status-line ${o.cls}">${o.text}</div>` : ''}
      ${week ? `<ul class="kv">${week.map((r) => `<li class="${r.today ? 'today' : ''}"><span>${r.day}</span><span class="v">${r.text}</span></li>`).join('')}</ul>`
        : `<p class="note">${state.source === 'tiles' ? 'Lassen sich gerade nicht laden.' : 'Keine Öffnungszeiten eingetragen.'}</p>`}
    </section>`}

`;
  $('back').onclick = deselect;
  if (keepRate) $('rateBox').replaceWith(keepRate);
  else { state.rateFor = p.id; renderRating(p, inf); }
}

/* ================= Panel ================= */

function sheetHeights() {
  const H = window.innerHeight;
  const small = $('grabber').offsetHeight + $('timebar').offsetHeight + 1;
  const top = document.querySelector('.chips').getBoundingClientRect().bottom + 8;
  return { small, medium: Math.max(small + 120, Math.round(H * 0.45)), large: H - top };
}

function setDetent(d, animate = true) {
  if (window.innerWidth >= 760) return;
  state.detent = d;
  const s = $('sheet');
  s.classList.toggle('animate', animate);
  s.dataset.detent = d;
  document.body.classList.toggle('sheet-large', d === 'large');
  const h = sheetHeights()[d];
  document.documentElement.style.setProperty('--sheet-h', h + 'px');
}

function bindSheet() {
  const s = $('sheet');
  let y0 = 0, h0 = 0, drag = false, moved = false;
  const start = (e) => {
    if (e.target.closest('button, input, nav')) return;
    drag = true; moved = false; y0 = e.clientY; h0 = s.offsetHeight;
    s.classList.remove('animate');
  };
  const move = (e) => {
    if (!drag) return;
    const dy = y0 - e.clientY;
    if (Math.abs(dy) > 4) moved = true;
    const hs = sheetHeights();
    document.documentElement.style.setProperty('--sheet-h', Math.max(hs.small, Math.min(hs.large, h0 + dy)) + 'px');
  };
  const end = (e) => {
    if (!drag) return;
    drag = false;
    const order = ['small', 'medium', 'large'];
    if (!moved) { setDetent(order[(order.indexOf(state.detent) + 1) % 3]); return; }
    const hs = sheetHeights(), h = s.offsetHeight, v = y0 - e.clientY;
    let d = order.reduce((a, b) => (Math.abs(hs[b] - h) < Math.abs(hs[a] - h) ? b : a));
    if (Math.abs(v) > 50 && d === state.detent) d = order[Math.max(0, Math.min(2, order.indexOf(d) + (v > 0 ? 1 : -1)))];
    setDetent(d);
  };
  $('grabber').addEventListener('pointerdown', start);
  $('timebar').addEventListener('pointerdown', start);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  $('grabber').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = ['small', 'medium', 'large']; setDetent(o[(o.indexOf(state.detent) + 1) % 3]); }
  });
}

/* ================= Sonne in der Nähe ================= */

const NEAR_RADIUS = 2000; // Meter
const NEAR_MAX = 25;
let nearRun = 0;

function metersBetween(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function closeNearby() {
  nearRun++;
  $('nearby').hidden = true;
  refreshPlaces();
}

async function openNearby() {
  const run = ++nearRun;
  $('nearby').hidden = false;
  $('nearbyList').replaceChildren();
  const status = (t) => { if (run === nearRun) $('nearbyStatus').textContent = t; };
  status('Standort wird ermittelt.');
  let origin = state.me && Date.now() - state.me.at < 5 * 60000 ? state.me : await locate(false);
  let originLabel = ' um den Standort';
  if (!origin) {
    const c = map.getCenter();
    origin = { lat: c.lat, lon: c.lng };
    originLabel = ' um die Kartenmitte, weil der Standort unbekannt ist';
  }
  if (run !== nearRun) return;
  const now = new Date();
  $('nearbySub').textContent = `Geöffnete Orte mit Sonne um ${uhr(now)}, im Umkreis von 2 km${originLabel}.`;

  // Sonne überhaupt da?
  const times = SunCalc.getTimes(now, origin.lat, origin.lon);
  if (now < times.sunrise || now > times.sunset) {
    status(now > times.sunset ? `Die Sonne ist um ${uhr(times.sunset)} untergegangen.` : `Die Sonne geht um ${uhr(times.sunrise)} auf.`);
    return;
  }
  const wx = weatherAt(now);
  if (wx?.cloudy) {
    status(`Für ${uhr(now)} ist bedeckter Himmel vorhergesagt.`);
    return;
  }

  // Orte im Umkreis
  status('Cafés und Bars werden geladen.');
  const keys = layer.tilesAround(origin.lat, origin.lon, NEAR_RADIUS);
  const { fast, full } = places.inTiles(keys);
  let list = await Promise.race([full, new Promise((r) => setTimeout(() => r(null), 15000))]);
  if (!list) list = await fast.catch(() => []);
  if (run !== nearRun) return;
  const cand = list
    .map((p) => ({ p, d: metersBetween(origin, p) }))
    .filter(({ p, d }) => d <= NEAR_RADIUS && p.seating !== false)
    .sort((a, b) => a.d - b.d);

  status('Sonne wird berechnet.');
  try { await places.prepare(cand.map((x) => x.p)); } catch { status('Gebäude lassen sich gerade nicht laden.'); return; }
  if (run !== nearRun) return;

  // Heutige Zeitschritte am Standort
  const steps = [];
  const start = new Date(times.sunrise); start.setMinutes(Math.ceil(start.getMinutes() / STEP) * STEP, 0, 0);
  for (let t = start.getTime(); t <= times.sunset.getTime(); t += STEP * 60000) steps.push(new Date(t));
  const suns = steps.map((t) => ({ ...sunVector(SunCalc.getPosition(t, origin.lat, origin.lon)), date: t }));
  const dayKey = `near:${now.toDateString()}:${origin.lat.toFixed(2)},${origin.lon.toFixed(2)}`;
  const i = steps.reduce((b, t, k) => (Math.abs(t - now) < Math.abs(steps[b] - now) ? k : b), 0);

  const hits = [];
  for (const { p, d } of cand) {
    if (places.sunAt(p, dayKey, suns, i) < SUNNY) continue;
    p._open ??= new Map();
    if (!p._open.has(dayKey)) p._open.set(dayKey, openTimeline(p, steps));
    if (p._open.get(dayKey)[i] === 0) continue; // geschlossen
    hits.push({ p, d });
    if (hits.length >= NEAR_MAX) break;
  }
  if (run !== nearRun) return;
  if (!hits.length) {
    status(`Um ${uhr(now)} ist im Umkreis von 2 km kein geöffnetes Café und keine Bar in der Sonne.`);
    return;
  }
  status('');
  const ul = $('nearbyList');
  for (const { p, d } of hits) {
    const sun = places.sunTimeline(p, dayKey, suns).sun;
    const until = sunText(sun, i, steps, times.sunset).text;
    const o = openText(p, now, p._open.get(dayKey)[i]);
    const li = document.createElement('li');
    li.innerHTML = `<button type="button" class="near-main">
        <span class="row-title">${esc(p.name)}</span>
        <span class="row-sub">${subLabel(p)} · ${d < 1000 ? Math.round(d / 10) * 10 + ' m' : (d / 1000).toFixed(1).replace('.', ',') + ' km'} · ${Math.max(1, Math.round(d / 80))} min zu Fuß</span>
        <span class="row-sub"><span class="is-sun">${until}</span></span>
        ${o.text ? `<span class="row-sub"><span class="${o.cls}">${o.text}</span></span>` : ''}
      </button>`;
    li.querySelector('.near-main').onclick = () => {
      if (!state.places.some((x) => x.id === p.id)) state.places.push(p);
      closeNearby();
      if (state.dayOffset !== 0) selectDay(0);
      select(p.id);
    };
    ul.append(li);
  }
}

const FB_MAX_DIST = 300;        // Meter: bewerten nur vor Ort
const FB_MAX_ACC = 100;         // Meter: GPS muss halbwegs genau sein
const FB_INTERVAL = 10 * 60000; // höchstens eine Bewertung pro Ort alle 10 Minuten

/** Frische Position (höchstens 2 Minuten alt); fragt GPS nur, wenn nötig. */
let locating = null;
async function freshPosition(force = false) {
  if (!force && state.me && Date.now() - state.me.at < 2 * 60000) return state.me;
  if (!locating) locating = locate(false).finally(() => { locating = null; });
  return locating;
}

/**
 * Bewertung in der Einzelansicht: „Ist es hier jetzt sonnig?“
 * Nur bis 300 m Entfernung vom aktuellen Standort (gegen Fern-Bewertungen); beim Absenden wird
 * die Position erneut geprüft. Gespeichert werden Antwort, Prognose und die Werte dafür.
 */
async function renderRating(p, inf) {
  const box = $('rateBox');
  if (!box) return;
  const show = (v) => { state.rateVisible = v; const sec = $('rateBox')?.closest('section'); if (sec) sec.hidden = !v; };
  show(false);
  if (!API_URL || !ratingTimeOk(p)) return;
  // Nur für diese Sitzung im Speicher: Ort wurde gerade gemeldet (keine Speicherung auf dem Gerät)
  const recent = state.reported.get(p.id);
  if (recent && Date.now() - recent.at < FB_INTERVAL) {
    box.innerHTML = `<p class="fb-done">Gemeldet: ${recent.answer === 'sun' ? 'Sonne' : 'keine Sonne'} (${uhr(new Date(recent.at))}).</p>`;
    show(true);
    return;
  }
  const me = await freshPosition();
  if ($('rateBox') !== box || state.selected !== p.id) return;
  if (ratingBlocked(me, p)) return;
  showRatingButtons(box, p);
  show(true);
}

/** Bewerten nur bei Tageslicht und nicht eine Stunde vor bis eine Stunde nach Sonnenuntergang. */
function ratingTimeOk(p, now = new Date()) {
  const t = SunCalc.getTimes(now, p.lat, p.lon);
  if (now < t.sunrise || now > t.sunset.getTime() + 3600e3) return false;
  return Math.abs(now - t.sunset) > 3600e3;
}

/** Bewerten nur vor Ort: frische Position, höchstens 300 m entfernt, auf ±100 m genau. */
function ratingBlocked(me, p) {
  return !me || me.accuracy > FB_MAX_ACC || metersBetween(me, p) > FB_MAX_DIST;
}

function showRatingButtons(box, p) {
  box.innerHTML = `<div class="fb-btns"><button type="button" data-a="sun">Ja</button><button type="button" data-a="shade">Nein</button></div>`;
  box.querySelectorAll('button[data-a]').forEach((b) => {
    b.onclick = async () => {
      box.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      // Position beim Absenden erneut prüfen
      if (!ratingTimeOk(p)) { state.rateVisible = false; box.closest('section').hidden = true; return; }
      const me = await freshPosition(true);
      const why = ratingBlocked(me, p);
      if (why) { state.rateVisible = false; box.closest('section').hidden = true; return; }
      const answer = b.dataset.a;
      const now = new Date();
      const s = sunVector(SunCalc.getPosition(now, p.lat, p.lon));
      const diag = places.diagnose(p, { ...s, date: now });
      const wx = weatherAt(now);
      // Prognose für jetzt: aus der Tageskurve, wenn heute angezeigt wird (inkl. 3D-Modell), sonst aus den Sitzpunkten
      let fraction = diag.samples.filter((x) => x.lit).length / diag.samples.length;
      let source = 'osm';
      const inf = info(p);
      if (inf && state.dayOffset === 0) { fraction = inf.sun[nearestIdx(now)]; if (inf.precise) source = 'lod2'; }
      const record = {
        observedAt: now.toISOString(),
        answer,                                       // 'sun' | 'shade'
        place: { id: p.id, osm: p.osm || null, name: p.name, kind: p.sub || p.kind, lat: p.lat, lon: p.lon },
        // Standort nur zur Prüfung „vor Ort“ auf dem Server; gespeichert wird dort nur die Entfernung
        user: { lat: me.lat, lon: me.lon, accuracy: Math.round(me.accuracy) },
        prediction: {
          fraction,                                   // Anteil der Sitzpunkte in der Sonne
          state: fraction >= SUNNY ? 'sun' : fraction > 0 ? 'part' : 'shade',
          buildings: source,                          // 'lod2' = 3D-Stadtmodell, 'osm' = OpenStreetMap-Höhen
          trees: inHamburgBox(p) ? 'baumkataster-hamburg' : 'keine',
          facadeDeg: diag.facadeDeg,
          seat: diag.seat,                            // 'osm-area' = eingetragener Außenbereich, 'estimated' = geschätzt
          samples: diag.samples,                      // je Sitzpunkt: von Gebäude / Baum beschattet? (OSM-Rechnung)
        },
        sun: { altitude: +s.altDeg.toFixed(2), azimuth: +s.bearingDeg.toFixed(2) },
        weather: wx ? { cloud: wx.cloud, sunMin: wx.sunMin } : null,
        app: 'sunseat-v33',
      };
      let ok = false;
      try {
        const r = await fetch(`${API_URL}/reports`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record) });
        ok = r.ok || r.status === 429; // 429: von diesem Gerät gerade schon gemeldet
      } catch { /* nicht erreichbar */ }
      if (ok) {
        state.reported.set(p.id, { answer, at: Date.now() });
        box.innerHTML = `<p class="fb-done">Gemeldet: ${answer === 'sun' ? 'Sonne' : 'keine Sonne'} (${uhr(now)}).</p>`;
      } else {
        box.innerHTML = '<p class="fb-done">Meldung ließ sich nicht senden.</p>';
      }
    };
  });
}

const inHamburgBox = (p) => p.lon > 8.42 && p.lon < 10.34 && p.lat > 53.39 && p.lat < 53.97;


/* ================= Standort ================= */

function locate(fly = true) {
  return new Promise((resolve) => {
  if (!navigator.geolocation) return resolve(null);
  navigator.geolocation.getCurrentPosition((pos) => {
    const ll = [pos.coords.longitude, pos.coords.latitude];
    state.me = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, at: Date.now() };
    resolve(state.me);
    if (!me) {
      const el = document.createElement('div');
      el.className = 'me';
      me = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
    } else me.setLngLat(ll);
    $('locate').classList.add('active');
    if (fly) map.easeTo({ center: ll, zoom: Math.max(map.getZoom(), 16.4), duration: 600 });
  }, () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
  });
}

/* ================= Bedienung ================= */

/** Filter, die in der aktuellen Ansicht nicht greifen, sind ausgegraut. */
function syncChips() {
  const z = map.getZoom();
  const off = { open: z < PLACES_ZOOM };
  document.querySelectorAll('[data-filter]').forEach((b) => {
    b.setAttribute('aria-pressed', !!state.filters[b.dataset.filter]);
    b.disabled = !!off[b.dataset.filter];
  });
}

document.querySelectorAll('[data-filter]').forEach((b) => {
  b.onclick = () => {
    const f = b.dataset.filter;
    state.filters[f] = !state.filters[f];
    store.set('filters3', state.filters);
    syncChips();
    if (f === 'bench' && state.filters.bench) {
      // Bänke gibt es nur bei starkem Zoom
      if (map.getZoom() < PLACES_ZOOM) { map.easeTo({ zoom: PLACES_ZOOM + 0.5, duration: 500 }); return; }
      refreshPlaces();
      return;
    }
    renderPlaces();
  };
});
map.on('zoomend', syncChips);
$('slider').addEventListener('input', (e) => { state.idx = +e.target.value; updateSun(); renderPlaces(); });
$('now').onclick = () => selectDay(0);
// Nach längerer Pause wieder auf jetzt und den eigenen Standort springen
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { state.hiddenAt = Date.now(); return; }
  if (state.hiddenAt && Date.now() - state.hiddenAt > 10 * 60000 && layer) { selectDay(0); locate(false); }
});
$('locate').onclick = () => locate(true);
$('nearbyBtn').onclick = openNearby;
$('nearbyBack').onclick = closeNearby;
window.addEventListener('resize', () => setDetent(state.detent, false));

syncChips();
bindSheet();
setDetent('medium', false);
locate(true);
clearLocalFeedback(); // frühere Versionen haben Bewertungen auf dem Gerät gespeichert
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
