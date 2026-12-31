'use strict';
// S953: two rows of three open tiles before a town's gate, rock and plain scenery taken away, another land's wall left standing.
const { test } = require('node:test');
const assert = require('node:assert');
const { openTownFronts } = require('../src/biome/gateroad');

const W = 14, H = 14, at = (x, y) => y * W + x, OCCUPIED = 1;
const town = { type: 'town', x: 7, y: 5, template: { mask: ['A'] } };
const d = { OCCUPIED, visitableCells: (t, x, y) => [[x, y]], blockingCells: () => [], clearScenery: () => 0, isDecor: () => false };
const FRONT = [[6, 6], [7, 6], [8, 6], [6, 7], [7, 7], [8, 7]];

function level(otherFrom) {
	const openMask = new Uint8Array(W * H).fill(1), zone = new Int32Array(W * H), blocked = new Uint8Array(W * H);
	for (let y = 0; y < H; y++) for (let x = otherFrom; x < W; x++) zone[at(x, y)] = 1;
	return { plan: { objects: [town], zone, openMask, p: {} }, blocked, openMask };
}

test('rock on the six tiles before a gate is opened', () => {
	const v = level(W);
	for (const [x, y] of [[8, 6], [6, 7], [8, 7]]) { v.openMask[at(x, y)] = 0; v.blocked[at(x, y)] = OCCUPIED; }
	const out = openTownFronts(v.plan, W, H, 0, v.blocked, d);
	for (const [x, y] of FRONT) assert.ok(v.openMask[at(x, y)] && !(v.blocked[at(x, y)] & OCCUPIED), `${x},${y}`);
	assert.strictEqual(out.rock, 3);
});

test('a tree on any of the six tiles is cleared, not only on the one under the gate', () => {
	const v = level(W), trees = [[6, 6], [7, 7], [8, 7]].map(([x, y]) => ({ type: 'oakTrees', x, y, template: { mask: ['B'] } }));
	for (const t of trees) v.blocked[at(t.x, t.y)] = OCCUPIED;
	v.plan.objects.push(...trees);
	const gone = [], with1 = { ...d, blockingCells: (t, x, y) => (t.mask[0] === 'B' ? [[x, y]] : []), isDecor: o => o.type === 'oakTrees', clearScenery: (plan, l, w, h, blocked, o) => { for (const q of o.gone) { gone.push(q); blocked[at(q.x, q.y)] = 0; } return o.gone.size; } };
	const out = openTownFronts(v.plan, W, H, 0, v.blocked, with1);
	assert.deepStrictEqual(gone.map(q => `${q.x},${q.y}`).sort(), ['6,6', '7,7', '8,7']);
	assert.strictEqual(out.left, 0);
});

test('a tile whose opening would join another land stays closed', () => {
	const v = level(9);   // the next land begins beside the third column
	v.openMask[at(8, 6)] = 0; v.blocked[at(8, 6)] = OCCUPIED;
	const out = openTownFronts(v.plan, W, H, 0, v.blocked, d);
	assert.ok(!v.openMask[at(8, 6)]);
	assert.strictEqual(out.left, 1);
});

// S953, December 31st: the water branch was never reached, water being held ground in the grid
test('a shore tile before the gate becomes land where the water stays whole; at the end of the export the shore stays', () => {
	const make = () => { const v = level(W), wet = new Uint8Array(W * H); for (let y = 6; y < H; y++) for (let x = 0; x <= 6; x++) { wet[at(x, y)] = 1; v.blocked[at(x, y)] = OCCUPIED; } v.plan.openMask = null; v.plan.p = { water: wet }; return { v, wet }; };
	const a = make(), r = openTownFronts(a.v.plan, W, H, 0, a.v.blocked, d);
	assert.strictEqual(r.water, 2); assert.ok(!a.wet[at(6, 6)] && !a.wet[at(6, 7)] && !(a.v.blocked[at(6, 6)] & OCCUPIED)); assert.ok(a.wet[at(5, 6)] && a.wet[at(6, 8)]);
	const b = make(), q = openTownFronts(b.v.plan, W, H, 0, b.v.blocked, { ...d, keepWater: true });
	assert.strictEqual(q.water, 0); assert.ok(b.wet[at(6, 6)]); assert.strictEqual(q.left, 2);
});

test('a place with a shore before its gate comes after every place without one, the order kept', () => {
	const { dryFirst } = require('../src/biome/plan'), { OBJECT_TEMPLATES } = require('../src/stitch/zones.js'), { visitableCells } = require('../src/biome/content'), S = 30, zone = new Int32Array(S * S), wet = new Uint8Array(S * S), grid = new Uint8Array(S * S), c = (x, y) => y * S + x;
	const [dx, dy] = (([x, y]) => [x - 15, y - 15])(visitableCells(OBJECT_TEMPLATES.randomTown, 15, 15)[0]); wet[c(12 + dx - 1, 12 + dy + 1)] = 1; zone[c(20 + dx, 20 + dy + 2)] = 1;
	assert.deepStrictEqual(dryFirst([c(12, 12), c(20, 20), c(18, 12), c(15, 21)], zone, 0, S, S, 0, grid, wet, null), [c(18, 12), c(15, 21), c(12, 12), c(20, 20)]);
});
