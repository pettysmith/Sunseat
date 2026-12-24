// Sunseat – Geländehorizont: Hügel und Berge, die die tief stehende Sonne verdecken.
// Höhendaten: AWS Terrain Tiles (Terrarium-PNG, weltweit). Bis 2 km Zoomstufe 12 (≈ 25–40 m je Pixel),
// darüber Zoomstufe 10 (≈ 100–150 m). Pro Zelle (~200 m) wird einmal ein Horizont in 36 Himmelsrichtungen
// berechnet: höchster Geländewinkel zwischen 300 m und 20 km Entfernung, mit Erdkrümmung.
// Näheres verdecken Gebäude.

const Z = 10, ZN = 12, NEAR_FINE = 2000, BINS = 36, CELL = 0.002, NEAR = 300, FAR = 20000, EYE = 1.5;
const URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const R = 6371000, REFRACT = 0.13; // Erdradius, Lichtbrechung (übliche Näherung)

const lon2x = (lon) => (lon + 180) / 360;
const lat2y = (lat) => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };

/**
 * Horizont (Grad je Fächer) aus einer Höhenabfrage elev(lat, lon, entfernung) → Meter oder null.
 * Reine Rechnung, für Tests ohne Browser nutzbar.
 */
export function computeHorizon(elev, lat, lon) {
  const h0 = elev(lat, lon, 0);
  const out = new Float32Array(BINS);
  if (h0 == null) return out;
  const eye = h0 + EYE;
  const mLat = 111320, mLon = 111320 * Math.cos((lat * Math.PI) / 180);
  for (let b = 0; b < BINS; b++) {
    let best = 0;
    for (const off of [-3.3, 0, 3.3]) { // drei Strahlen je 10°-Fächer
      const az = ((b + 0.5) * (360 / BINS) + off) * (Math.PI / 180);
      const dx = Math.sin(az), dy = Math.cos(az);
      for (let d = NEAR; d <= FAR; d *= 1.04) {
        const h = elev(lat + (dy * d) / mLat, lon + (dx * d) / mLon, d);
        if (h == null) continue;
        const drop = ((d * d) / (2 * R)) * (1 - REFRACT);
        const ang = (Math.atan2(h - drop - eye, d) * 180) / Math.PI;
        if (ang > best) best = ang;
      }
    }
    out[b] = best;
  }
  return out;
}

/** Ist die Sonne (altDeg, bearingDeg) hinter dem Geländehorizont? */
export function behindTerrain(horizon, sun) {
  if (!horizon) return false;
  const f = sun.bearingDeg / (360 / BINS) - 0.5;
  const i0 = ((Math.floor(f) % BINS) + BINS) % BINS, i1 = (i0 + 1) % BINS, w = f - Math.floor(f);
  return sun.altDeg <= horizon[i0] * (1 - w) + horizon[i1] * w;
}

export class Terrain {
  constructor(onChange = () => {}) {
    this.onChange = onChange;
    this.tiles = new Map();  // "x/y" -> Promise<Float32Array | null>
    this.cells = new Map();  // Zelle -> Float32Array | null (null = wird berechnet)
    this.version = 0;
  }

  _cellKey(lat, lon, cell) { return `${cell}:${Math.round(lat / cell)},${Math.round(lon / cell)}`; }

  /** Horizont für einen Ort, wenn schon berechnet; sonst Berechnung anstoßen und null. cell = Rastergröße in Grad. */
  horizonAt(lat, lon, cell = CELL) {
    const k = this._cellKey(lat, lon, cell);
    if (this.cells.has(k)) return this.cells.get(k);
    this.cells.set(k, null);
    this._compute(k).catch(() => this.cells.delete(k));
    return null;
  }

  blocked(lat, lon, sun, cell = CELL) { return sun.altDeg > 30 ? false : behindTerrain(this.horizonAt(lat, lon, cell), sun); }

  async _compute(k) {
    const [cell, rest] = k.split(':');
    const [a, b] = rest.split(',').map(Number);
    const lat = a * +cell, lon = b * +cell;
    // Kacheln im Umkreis laden: grob bis 20 km, fein bis 2 km
    const keysFor = (z, dist) => {
      const n = 2 ** z, dLat = dist / 111320, dLon = dist / (111320 * Math.cos((lat * Math.PI) / 180)), keys = [];
      for (let x = Math.floor(lon2x(lon - dLon) * n); x <= Math.floor(lon2x(lon + dLon) * n); x++)
        for (let y = Math.floor(lat2y(lat + dLat) * n); y <= Math.floor(lat2y(lat - dLat) * n); y++) keys.push(`${z}/${x}/${y}`);
      return keys;
    };
    const keys = [...keysFor(Z, FAR), ...keysFor(ZN, NEAR_FINE)];
    const data = new Map();
    await Promise.all(keys.map(async (key) => data.set(key, await this._tile(key))));
    if ([...data.values()].every((v) => !v)) throw new Error('keine Höhendaten');
    const sample = (z, la, lo) => {
      const n = 2 ** z, fx = lon2x(lo) * n, fy = lat2y(la) * n;
      const t = data.get(`${z}/${Math.floor(fx)}/${Math.floor(fy)}`);
      if (!t) return null;
      const px = Math.min(255, Math.floor((fx - Math.floor(fx)) * 256)), py = Math.min(255, Math.floor((fy - Math.floor(fy)) * 256));
      return t[py * 256 + px];
    };
    const elev = (la, lo, d) => (d <= NEAR_FINE ? sample(ZN, la, lo) ?? sample(Z, la, lo) : sample(Z, la, lo));
    this.cells.set(k, computeHorizon(elev, lat, lon));
    this.version++;
    clearTimeout(this._t);
    this._t = setTimeout(() => this.onChange(), 200); // mehrere Zellen zusammen melden
  }

  _tile(key) {
    if (!this.tiles.has(key)) {
      const p = (async () => {
        const [z, x, y] = key.split('/');
        const r = await fetch(URL.replace('{z}', z).replace('{x}', x).replace('{y}', y));
        if (!r.ok) return null;
        const img = await createImageBitmap(await r.blob());
        const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, 256, 256).data;
        const out = new Float32Array(256 * 256);
        for (let i = 0; i < out.length; i++) out[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
        return out;
      })().catch(() => null);
      this.tiles.set(key, p);
    }
    return this.tiles.get(key);
  }
}
