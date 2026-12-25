/**
 * thin-floor-marks.test.js - widening a cave passage takes no mark off a tile an object stands on (thinFloorWiden, plan.js; 2026-12-24). A lake half on rock lost three marks, the pass that evens the starts read the
 * pocket behind it as open ground and laid a chest there no hero reaches (72x72 two levels, seed 2054186282, (51,33)).
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { thinFloorWiden } = require('../src/biome/plan');

const W = 20, H = 12, at = (x, y) => y * W + x;
function cave(objects) {
	const open = new Uint8Array(W * H), zone = new Int32Array(W * H), blocked = new Uint8Array(W * H).fill(1);
	for (let y = 2; y <= 9; y++) { open[at(8, y)] = 1; blocked[at(8, y)] = 0; }   // a passage one tile wide
	const pl = { openMask: open, zone, objects, biomeTerrain: null };
	thinFloorWiden(pl, 0, W, H, blocked, () => 0.5);
	return { open, taken: (x, y) => !!(blocked[at(x, y)] & 1) };
}

test('bare rock beside the passage becomes ground to walk on', () => {
	const c = cave([]); assert.ok([2, 3, 4, 5, 6, 7].some(y => (c.open[at(9, y)] && !c.taken(9, y)) || (c.open[at(7, y)] && !c.taken(7, y))));
});
test('rock under a lake becomes floor and stays taken', () => {
	// a lake two tiles wide and eight high on each side of the passage
	const mask = Array.from({ length: 8 }, () => 'BB'), lake = x => ({ type: 'lake', x, y: 9, l: 0, template: { animation: 'x', mask } }), c = cave([lake(10), lake(7)]);
	for (let y = 2; y <= 9; y++) for (const x of [6, 7, 9, 10]) assert.ok(c.taken(x, y), `${x},${y}`);
	assert.ok([3, 4, 5, 6, 7].some(y => c.open[at(9, y)] || c.open[at(7, y)]), 'the floor is widened for the art');
});
