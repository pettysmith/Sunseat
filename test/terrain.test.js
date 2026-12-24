import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeHorizon, behindTerrain } from '../terrain.js';

// Ebene auf 100 m, im Süden 5 km entfernt ein 600 m hoher Bergrücken (500 m über dem Ort)
const lat0 = 47.5, lon0 = 11;
const elev = (lat, lon) => (lat < lat0 - 4500 / 111320 && lat > lat0 - 5500 / 111320 ? 600 : 100);

test('Bergrücken im Süden ergibt hohen Horizont im Süden, flachen im Norden', () => {
  const h = computeHorizon(elev, lat0, lon0);
  const south = h[18], north = h[0]; // 180–190° bzw. 0–10°
  // atan(498.5 / ~4600) ≈ 6,2°
  assert.ok(south > 5 && south < 7, `Süden ${south}`);
  assert.ok(north < 0.5, `Norden ${north}`);
});

test('Sonne unter dem Geländehorizont ist verdeckt, darüber nicht', () => {
  const h = computeHorizon(elev, lat0, lon0);
  assert.equal(behindTerrain(h, { altDeg: 3, bearingDeg: 185 }), true);
  assert.equal(behindTerrain(h, { altDeg: 10, bearingDeg: 185 }), false);
  assert.equal(behindTerrain(h, { altDeg: 3, bearingDeg: 5 }), false);
  assert.equal(behindTerrain(null, { altDeg: 1, bearingDeg: 185 }), false);
});
