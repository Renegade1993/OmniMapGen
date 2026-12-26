/**
 * cut-land-ways.test.js - a part of a land the water has cut off gets ways of its own, so loot and scenery go down in it as in the rest (latescenery.js liftScenery; the Opus Reviewer, 2026-12-24: Golems Aplenty 72x72 with
 * lakes, seed 2, 649 tiles left bare). On a dry map a part without a way is a sealed pocket and stays shut, as before.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { liftScenery } = require('../src/biome/latescenery');

const W = 60, H = 30, N = W * H, at = (x, y) => y * W + x;
function land(wet) {
	const zone = new Int32Array(N), blocked = new Uint8Array(N), water = new Uint8Array(N), road = new Set();
	for (let y = 0; y < H; y++) for (const x of [19, 20]) { if (wet) water[at(x, y)] = 1; blocked[at(x, y)] = 1; }   // the strait, or a wall, from edge to edge
	for (let y = 5; y < 25; y++) road.add(at(8, y));                                                              // every way lies in the western part
	const plan = { zone, objects: [], roadCells: road, corridorWeb: [], p: wet ? { water } : {}, zoneMeta: [{ spec: { type: 'treasure', treasure: [] } }] };
	let r = 1; const s = liftScenery(plan, 0, W, H, blocked, () => false, () => ((r = (r * 16807) % 2147483647) / 2147483647));
	let shut = 0, all = 0; for (let y = 3; y < H - 3; y++) for (let x = 23; x < W - 3; x++) { all++; if (s.shut[at(x, y)] === 2) shut++; }
	return shut / all;
}
test('the eastern part is open to the loot when water cut it off', () => assert.ok(land(true) < 0.5, `${land(true)} of it shut`));
test('a dry part no way leads to stays shut', () => assert.strictEqual(land(false), 1));
