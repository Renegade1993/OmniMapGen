/**
 * rim-road-wall.test.js - S048 and S638: a road on the map's outermost column moves a tile in (closeDiagonalSteps, rimIn), but not through the scenery that
 * keeps two zones apart. In the final call that wall was cleared, and a start walked along the strip into the middle zone with no fight.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const content = require('../src/biome/content');
const { closeDiagonalSteps } = require('../src/biome/gateroad');
const { clearScenery } = require('../src/biome/plan');

const W = 14, H = 12, N = W * H;
const { OCCUPIED, blockingCells, visitableCells, allowedDirs } = content;
const ROCK = { animation: 'rock', mask: ['B'] };

/** A road down the last column (x 13) and a wall of rocks beside it (x 12). `lineAt`: the first column of the zone the road is in. */
function run(lineAt, gapAt = -1) {
	const blocked = new Uint8Array(N), zone = new Int16Array(N), objects = [], roadCells = new Set();
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) zone[y * W + x] = x < lineAt ? 0 : 1;
		roadCells.add(y * W + 13);
		if (y !== gapAt) objects.push({ instanceName: `rock${y}`, l: 0, x: 12, y, type: 'rock', subtype: 'object', template: ROCK });
	}
	for (const o of objects) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) blocked[fy * W + fx] |= OCCUPIED;
	const plan = { objects, zone, roadCells, p: {} };
	const out = closeDiagonalSteps(plan, W, H, 0, blocked, OCCUPIED, blockingCells,
		{ allowBlock: true, rimIn: true, finalClear: true, clearScenery, isDecor: o => !o.template.visitableFrom, visitOf: visitableCells, dirsOf: allowedDirs });
	return { out, plan };
}

test('the wall on a zone line stays, and the road with it', () => {
	const { plan } = run(13);
	assert.strictEqual(plan.objects.length, H, 'every rock stands');
	assert.ok([...plan.roadCells].every(c => c % W === 13), 'the road stays on the last column');
});

// S190, finding 40 (December 31st): a wall inside the zone that shuts the strip off stays too, for nothing sets a guard after the export's roads
test('a wall inside the road\'s own zone that shuts the strip off stays', () => {
	const { plan } = run(8);
	assert.strictEqual(plan.objects.length, H, 'every rock stands');
	assert.deepStrictEqual([...plan.roadCells].sort((a, b) => a - b), Array.from({ length: H }, (_, y) => y * W + 13), 'the road is as it was');
});

test('scenery inside the road\'s own zone still makes way where a hero gets round it, and the road leaves the edge', () => {
	const { plan } = run(8, 11);
	assert.ok(plan.objects.length <= 2, `${plan.objects.length} rocks left`);
	assert.ok([...plan.roadCells].filter(c => c % W === 13).length <= 2);
});
