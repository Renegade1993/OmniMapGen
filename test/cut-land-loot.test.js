/**
 * cut-land-loot.test.js - a part of a land the water has cut off counts as ground to fill where latescenery.js ran a way in it (plan.js zonePieces): a land's own piece alone is its larger part, and the other got ways and no loot
 * (Golems Aplenty 72x72 with lakes, seed 2; the Opus Reviewer, 2026-12-24).
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { zonePieces } = require('../src/biome/plan');

const W = 40, H = 10, N = W * H, at = (x, y) => y * W + x;
const zone = new Int32Array(N), blocked = new Uint8Array(N), ways = new Uint8Array(N);
for (let y = 0; y < H; y++) blocked[at(25, y)] = 1;   // one land, 25 columns west of the strait and 14 east of it
ways[at(32, 5)] = 1;
test('the smaller part counts where it has a way', () => { const r = zonePieces(W, H, 0, blocked, zone, [], ways); assert.ok(r[at(5, 5)] && r[at(32, 5)] && r[at(39, 0)] && !r[at(25, 5)]); });
test('with no way in it the land\'s own piece is the larger part alone', () => { const r = zonePieces(W, H, 0, blocked, zone, []); assert.ok(r[at(5, 5)] && !r[at(32, 5)]); });
