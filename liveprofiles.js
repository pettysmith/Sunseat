// Sunseat – Horizontprofile weltweit im Browser berechnen (gleiches Format wie data/horizons.json).
// Pro Kartenkachel (Zoomstufe 14): Cafés und Bars aus der Kachel, Gebäude aus der Kachel und
// ihren Nachbarn (für Schatten von außerhalb), Straßenbäume, wo vorhanden. Ergebnis 30 Tage
// im Zwischenspeicher des Geräts.
import { ShadowIndex, terraceSamples } from './shadow.js';
import { TreeIndex } from './trees.js';
import { cacheGet, cacheSet } from './db.js';

const BINS = 36, EYE = 1.2, MAX_AGE = 30 * 864e5, VERSION = 'prof1';
const deg = (t) => Math.min(90, Math.max(0, Math.round((Math.atan(t) * 180) / Math.PI)));

function neighbors(key) {
  const [x, y] = key.split('/').map(Number);
  const out = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) out.push(`${x + dx}/${y + dy}`);
  return out;
}

export class LiveProfiles {
  constructor(sunLayer) {
    this.sl = sunLayer;
    this.tiles = new Map();   // Kachel -> Orte[] (fertig)
    this.pending = new Map(); // Kachel -> Promise
    this.queue = [];
    this.busy = false;
  }

  /** Fertige Profile der Kacheln (ohne zu warten). */
  placesIn(keys) {
    return keys.flatMap((k) => this.tiles.get(k) || []);
  }

  /** Aus dem Zwischenspeicher holen; compute = fehlende auch berechnen. onProgress(done, total). */
  async request(keys, { compute, onProgress } = {}) {
    const todo = keys.filter((k) => !this.tiles.has(k));
    let done = keys.length - todo.length;
    const total = keys.length;
    await Promise.all(todo.map(async (k) => {
      const cached = await cacheGet(`${VERSION}:${k}`, MAX_AGE);
      if (cached) { this.tiles.set(k, cached); done++; }
    }));
    onProgress?.(done, total);
    if (!compute) return;
    for (const k of keys) {
      if (this.tiles.has(k)) continue;
      if (!this.pending.has(k)) this.pending.set(k, this._compute(k));
      try { await this.pending.get(k); } catch { /* Kachel überspringen */ }
      done++;
      onProgress?.(done, total);
      await new Promise((r) => setTimeout(r, 0)); // Oberfläche zwischendurch reagieren lassen
    }
  }

  async _compute(key) {
    const ring = neighbors(key);
    const { buildings } = await this.sl.load(ring);
    const { pois } = await this.sl.load([key]);
    const index = new ShadowIndex(buildings);
    const trees = new TreeIndex(this.sl.treesFor(ring));
    const proj = this.sl.proj;
    const out = [];
    for (const p of pois) {
      const [x, y] = proj.toXY(p.lat, p.lon);
      const ts = terraceSamples(index, x, y);
      const bytes = new Uint8Array(ts.samples.length * BINS * 3);
      ts.samples.forEach(([sx, sy], si) => {
        const ex = index.buildingsAt(sx, sy);
        const exSet = ex.length ? new Set(ex) : null;
        const o = si * BINS * 3;
        for (let b = 0; b < BINS; b++) {
          const az = (((b + 0.5) * 360) / BINS) * (Math.PI / 180);
          const dx = Math.sin(az), dy = Math.cos(az);
          bytes[o + b] = deg(index.horizonTan(sx, sy, dx, dy, EYE, exSet));
          const [lo, hi] = trees.bandTan(sx, sy, dx, dy, EYE);
          bytes[o + BINS + b] = deg(lo);
          bytes[o + 2 * BINS + b] = deg(hi);
        }
      });
      out.push({ id: 'h:' + p.id, tileId: p.id, name: p.name, sub: p.sub, kind: p.kind,
        lat: p.lat, lon: p.lon, facadeDeg: ts.facadeDeg, n: ts.samples.length, bytes });
    }
    this.tiles.set(key, out);
    this.pending.delete(key);
    cacheSet(`${VERSION}:${key}`, out);
    return out;
  }
}
