/**
 * portalends.test.js - a monster taken off a portal's end leaves its tiles
 * free, its own tile included (findings-oe.md, portalends.js).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { clearPortalEnds } = require('../src/biome/portalends');
const { blockingCells, visitableCells, allowedDirs, OCCUPIED } = require('../src/biome/content');

test('clearPortalEnds: a removed 1x1 monster frees its own tile', () => {
	const W = 10, H = 10;
	const blocked = new Uint8Array(W * H);
	const monolith = { type: 'monolithTwoWay', x: 4, y: 4, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } };
	const monster = { type: 'randomMonsterLevel3', x: 5, y: 5, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } };
	blocked[4 * W + 4] |= OCCUPIED;
	blocked[5 * W + 5] |= OCCUPIED;
	const plan = { objects: [monolith, monster] };
	const r = clearPortalEnds(plan, W, H, 0, blocked, { OCCUPIED, blockingCells, visitableCells, allowedDirs });
	assert.strictEqual(r.removed, 1);
	assert.deepStrictEqual(plan.objects, [monolith]);
	assert.strictEqual(blocked[5 * W + 5] & OCCUPIED, 0);
});

test('Off: the stack that shuts a pocket round a portal end goes, the one with nothing dear first; wide ground, a line of two lands and a pocket no single stack opens stay as they are (S754)', () => {
	const { pocketStacks } = require('../src/biome/portalends'), content = require('../src/biome/content'), W2 = 24, H2 = 24, ALL = ['+++', '+-+', '+++'], ONE = { mask: ['A'], visitableFrom: ALL };
	// a room of 5 by 5 in rock with the end in it, its one door at (7,5), wide ground past it
	const run = ({ doors = [[7, 5]], stacks = [[8, 5]], more = [], split = 99 } = {}) => {
		const objects = [{ type: 'monolithTwoWay', x: 4, y: 4, l: 0, template: ONE }, ...stacks.map(([x, y, n = 5], k) => ({ id: k, type: 'randomMonsterLevel1', x, y, l: 0, template: ONE, options: { amount: n } })), ...more];
		const rock = (x, y) => x < 1 || y < 1 || (x <= 7 && y <= 7 && (x === 1 || y === 1 || x === 7 || y === 7) && !doors.some(([a, b]) => a === x && b === y));
		const out = pocketStacks(objects, W2, H2, { blockingCells: content.blockingCells, visitableCells: content.visitableCells, allowedDirs: content.allowedDirs, ground: (l, c) => !rock(c % W2, (c / W2) | 0), zone: (l, c) => (c % W2 >= split ? 1 : 0) });
		return [...out].map(m => m.id);
	};
	assert.deepStrictEqual(run(), [0]); assert.deepStrictEqual(run({ stacks: [[14, 14]] }), [], 'the door is open'); assert.deepStrictEqual(run({ split: 9 }), [], 'the guard of a passage between two lands');
	assert.deepStrictEqual(run({ doors: [[7, 5], [5, 7]], stacks: [[8, 5], [5, 8, 40]], more: [{ type: 'mine', x: 9, y: 4, l: 0, template: ONE }] }), [1], 'the mine keeps its guard');
	assert.deepStrictEqual(run({ stacks: [[8, 5], [8, 4]] }), [], 'two stacks at the one door');
});
