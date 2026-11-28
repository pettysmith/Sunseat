// Sunseat – Horizontprofile weltweit im Browser berechnen (gleiches Format wie data/horizons.json).
// Kacheln (Zoomstufe 14) werden in Blöcken von 3×3 berechnet: Gebäude und Bäume des Blocks einmal
// laden und einmal indizieren. Nachbarkacheln (Schatten von jenseits des Blockrands) nur, wenn sie
// schon geladen sind – in Großstädten ist eine Kachel bis zu 650 KB groß. Pro Ort ein Sitzpunkt (Übersicht, nicht metergenau),
// nur die Himmelsrichtungen, in denen die Sonne ±40 Tage um heute stehen kann (sonst 255 = unbekannt).
// Ergebnis 30 Tage im Zwischenspeicher des Geräts.
/* global SunCalc */
import { ShadowIndex, terraceSamples } from './shadow.js';
import { TreeIndex } from './trees.js';
import { cacheGet, cacheSet } from './db.js';

const BINS = 36, EYE = 1.2, MAX_AGE = 30 * 864e5, VERSION = 'prof2', BLOCK = 3, UNKNOWN = 255;
const deg = (t) => Math.min(90, Math.max(0, Math.round((Math.atan(t) * 180) / Math.PI)));
const parse = (k) => k.split('/').map(Number);

/** Himmelsrichtungen (Fächer), in denen die Sonne ±40 Tage um heute über dem Horizont stehen kann. */
function sunBins(lat, lon) {
  const used = new Uint8Array(BINS);
  const now = Date.now();
  for (let d = -40; d <= 40; d += 5) {
    const day = now + d * 864e5;
    for (let m = 0; m < 1440; m += 20) {
      const pos = SunCalc.getPosition(new Date(day + m * 60e3), lat, lon);
      if (pos.altitude <= 0) continue;
      const bearing = ((pos.azimuth * 180) / Math.PI + 540) % 360;
      used[Math.floor(bearing / (360 / BINS)) % BINS] = 1;
    }
  }
  // Nachbarfächer mitnehmen (zwischen zwei Fächern wird interpoliert)
  const out = new Uint8Array(BINS);
  for (let b = 0; b < BINS; b++) if (used[b]) for (const o of [-1, 0, 1]) out[(b + o + BINS) % BINS] = 1;
  return out;
}

export class LiveProfiles {
  constructor(sunLayer) {
    this.sl = sunLayer;
    this.tiles = new Map();   // Kachel -> Orte[] (fertig)
    this.pending = new Map(); // Kachel -> Promise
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
    const cached = await Promise.all(todo.map((k) => cacheGet(`${VERSION}:${k}`, MAX_AGE)));
    todo.forEach((k, i) => { if (cached[i]) { this.tiles.set(k, cached[i]); done++; } });
    onProgress?.(done, total);
    if (!compute) return;
    const missing = keys.filter((k) => !this.tiles.has(k));
    if (!missing.length) return;

    // Blöcke bilden, von der Mitte nach außen
    const pts = missing.map(parse);
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const blocks = new Map();
    for (const k of missing) {
      const [x, y] = parse(k);
      const bk = `${Math.floor(x / BLOCK)}/${Math.floor(y / BLOCK)}`;
      if (!blocks.has(bk)) blocks.set(bk, []);
      blocks.get(bk).push(k);
    }
    const order = [...blocks.values()].sort((a, b) => {
      const d = (ks) => { const [x, y] = parse(ks[0]); return (x - cx) ** 2 + (y - cy) ** 2; };
      return d(a) - d(b);
    });

    for (let i = 0; i < order.length; i++) {
      // Kacheln des nächsten Blocks schon laden, während dieser rechnet
      if (order[i + 1]) this.sl.load(order[i + 1]).catch(() => {});
      const ks = order[i].filter((k) => !this.tiles.has(k));
      if (!ks.length) { done += order[i].length; onProgress?.(done, total); continue; }
      let p = this.pending.get(ks[0]);
      if (!p) {
        p = this._computeBlock(ks);
        for (const k of ks) this.pending.set(k, p);
      }
      try { await p; } catch { /* Block überspringen */ }
      done += order[i].length;
      onProgress?.(done, total);
    }
  }

  /** Kacheln eines Blocks plus bereits geladene Nachbarkacheln (Schatten von außerhalb). */
  _ring(keys) {
    const set = new Set(keys);
    for (const k of keys) {
      const [x, y] = parse(k);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const n = `${x + dx}/${y + dy}`;
        if (this.sl.tiles.has(n)) set.add(n);
      }
    }
    return [...set];
  }

  async _computeBlock(keys) {
    try {
      const ring = this._ring(keys);
      const { buildings } = await this.sl.load(ring);
      const index = new ShadowIndex(buildings);
      const trees = new TreeIndex(this.sl.treesFor(ring));
      const proj = this.sl.proj;
      for (const key of keys) {
        const { pois } = await this.sl.load([key]);
        const out = [];
        let bins = null;
        for (const p of pois) {
          bins ||= sunBins(p.lat, p.lon);
          const [x, y] = proj.toXY(p.lat, p.lon);
          const ts = terraceSamples(index, x, y);
          const [sx, sy] = ts.samples[0];
          const bytes = new Uint8Array(BINS * 3);
          const ex = index.buildingsAt(sx, sy);
          const exSet = ex.length ? new Set(ex) : null;
          for (let b = 0; b < BINS; b++) {
            if (!bins[b]) { bytes[b] = UNKNOWN; continue; }
            const az = (((b + 0.5) * 360) / BINS) * (Math.PI / 180);
            const dx = Math.sin(az), dy = Math.cos(az);
            bytes[b] = deg(index.horizonTan(sx, sy, dx, dy, EYE, exSet));
            const [lo, hi] = trees.bandTan(sx, sy, dx, dy, EYE);
            bytes[BINS + b] = deg(lo);
            bytes[2 * BINS + b] = deg(hi);
          }
          out.push({ id: 'h:' + p.id, tileId: p.id, name: p.name, sub: p.sub, kind: p.kind,
            lat: p.lat, lon: p.lon, facadeDeg: ts.facadeDeg, n: 1, bytes });
        }
        this.tiles.set(key, out);
        cacheSet(`${VERSION}:${key}`, out);
        await new Promise((r) => setTimeout(r, 0)); // Oberfläche zwischendurch reagieren lassen
      }
    } finally {
      for (const k of keys) this.pending.delete(k);
    }
  }
}
