/**
 * declip.test.js - no pickup under a monster's sprite (the player, 2026-10-04: "multi-grid creatures improperly placed clipping onto
 * loot"). A creature's map sprite covers its own tile, the tile to its left, the tile above and the one up and to the left
 * (every core creature's is 64x64, bottom-right on its tile); a pickup there moves to a free tile ahead of the sprite.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { declipMonsters } = require('../src/biome/declip');
const { blockingCells, footprintCells } = require('../src/biome/content');

const W = 16, H = 16;
const chest = (x, y) => ({ type: 'treasureChest', l: 0, x, y, template: { mask: ['A'] } });
const horse = (x, y) => ({ type: 'randomMonsterLevel6', l: 0, x, y, template: { mask: ['A'] } });
const run = objects => {
	const blocked = new Uint8Array(W * H);
	for (const o of objects) blocked[o.y * W + o.x] |= 1;
	const plan = { objects, roadCells: new Set(), openMask: null, p: {}, zone: new Uint8Array(W * H) };
	return { r: declipMonsters(plan, W, H, 0, blocked, blockingCells, footprintCells), objects, blocked };
};

test('a chest on the monster\'s own tile moves ahead of its sprite', () => {
	const c = chest(8, 8), m = horse(8, 8);
	const { r } = run([c, m]);
	assert.strictEqual(r.moved, 1);
	assert.ok(c.x >= 8 && c.y >= 8 && !(c.x === 8 && c.y === 8), `chest at ${c.x},${c.y}`);
});

test('a wagon, entered from the sides and below alone, is never moved onto the one way through: what lies behind it stays in reach (the Checker, 2026-12-24)', () => {
	// two rooms, rock between them but for the gap (8,9), which a hero passes from above; the town above, a mine below; the wagon on the stack's own tile
	const rock = [], W2 = 16; for (let x = 0; x < W2; x++) if (x !== 8) rock.push({ type: 'mountain', l: 0, x, y: 9, template: { mask: ['B'] } });
	const wagon = { type: 'treasureChest', subtype: 'lostWagon', l: 0, x: 8, y: 7, template: { mask: ['A'], visitableFrom: ['---', '+++', '+++'] } }, m = horse(8, 7);
	const town = { type: 'town', l: 0, x: 3, y: 3, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }, options: { owner: 'red' } }, mine = { type: 'mine', l: 0, x: 8, y: 13, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } };
	// the free tiles ahead of the stack are taken, so that the gap two tiles below is the first left; then the sides
	const near = [[9, 6], [9, 7], [9, 8], [8, 8], [7, 8], [10, 7]].map(([x, y]) => chest(x, y));
	run([town, mine, m, wagon, ...rock, ...near]);
	assert.notDeepStrictEqual([wagon.x, wagon.y], [8, 9]);
	const gold = chest(8, 7); run([town, mine, horse(8, 7), gold, ...rock, ...near]);
	assert.deepStrictEqual([gold.x, gold.y], [8, 9], 'the premise: a chest, taken from every side, does go there');
});

test('a chest to the monster\'s left, above or up and left moves; one to its right or below stays', () => {
	for (const [dx, dy] of [[-1, 0], [0, -1], [-1, -1]]) {
		const c = chest(8 + dx, 8 + dy), m = horse(8, 8);
		assert.strictEqual(run([c, m]).r.moved, 1, `${dx},${dy}`);
	}
	for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) {
		const c = chest(8 + dx, 8 + dy), m = horse(8, 8);
		const { r } = run([c, m]);
		assert.strictEqual(r.moved, 0, `${dx},${dy}`);
		assert.deepStrictEqual([c.x, c.y], [8 + dx, 8 + dy]);
	}
});

test('a pickup that has nowhere clear to go stays where it is', () => {
	const c = chest(8, 8), m = horse(8, 8), objs = [c, m];
	for (let y = 6; y <= 11; y++) for (let x = 6; x <= 11; x++) if (x > 8 || y > 8) objs.push({ type: 'rock', l: 0, x, y, template: { mask: ['B'] } });
	const { r } = run(objs);
	assert.strictEqual(r.moved, 0);
	assert.strictEqual(r.left, 1);
});

test('the pickup does not land on a road or in another monster\'s sprite', () => {
	const c = chest(8, 8), m = horse(8, 8), other = horse(10, 10);
	const blocked = new Uint8Array(W * H);
	for (const o of [c, m, other]) blocked[o.y * W + o.x] |= 1;
	const plan = { objects: [c, m, other], roadCells: new Set([8 * W + 9, 9 * W + 8]), openMask: null, p: {}, zone: new Uint8Array(W * H) };
	declipMonsters(plan, W, H, 0, blocked, blockingCells, footprintCells);
	for (const [x, y] of footprintCells(c.template, c.x, c.y)) {
		assert.ok(!plan.roadCells.has(y * W + x));
		assert.ok(!(x >= 9 && x <= 10 && y >= 9 && y <= 10), 'not under the second monster');
	}
});

test('nor does it trade places with a cheap pickup that has such a way in, though the guard\'s ring covers it (S166)', () => {
	// the ground west of the artifact is shut; the gold at (9,9) is in the ring of the stack at (8,8) and open from the east and from below. The other tiles ahead of the stack are taken, so that a trade is all there is
	const go = shut => {
		const a = { type: 'randomArtifactRelic', l: 0, x: 7, y: 8, template: { mask: ['A'] } }, m = horse(8, 8), gold = { type: 'resource', l: 0, x: 9, y: 9, template: { mask: ['A'] } }, openMask = new Uint8Array(W * H).fill(1);
		for (const y of [7, 8, 9]) openMask[y * W + 6] = 0;
		if (shut) for (let y = 6; y <= 12; y++) for (let x = 7; x <= 12; x++) if (x > 9 || y > 9) openMask[y * W + x] = 0;
		const rocks = [[9, 7], [9, 8], [7, 9], [8, 9]].map(([x, y]) => ({ type: 'rock', l: 0, x, y, template: { mask: ['B'] } })), objects = [a, m, gold, ...rocks];
		const blocked = new Uint8Array(W * H); for (const o of objects) blocked[o.y * W + o.x] |= 1;
		declipMonsters({ objects, roadCells: new Set(), openMask, p: {}, zone: new Uint8Array(W * H) }, W, H, 0, blocked, blockingCells, footprintCells);
		return [a.x, a.y];
	};
	assert.deepStrictEqual(go(false), [7, 8]);
	assert.deepStrictEqual(go(true), [9, 9], 'a place as well shut as its own is still taken');
});

test('an artifact its guard shuts in stays under the sprite where every clear tile has a way in without a fight (S048)', () => {
	// the ground west of the artifact is shut, so each tile beside it is in the guard's ring; ahead of the guard the ground is open
	const go = () => {
		const a = { type: 'randomArtifactMajor', l: 0, x: 7, y: 8, template: { mask: ['A'] } }, m = horse(8, 8), openMask = new Uint8Array(W * H).fill(1);
		for (const y of [7, 8, 9]) openMask[y * W + 6] = 0;
		const blocked = new Uint8Array(W * H); for (const o of [a, m]) blocked[o.y * W + o.x] |= 1;
		declipMonsters({ objects: [a, m], roadCells: new Set(), openMask, p: {}, zone: new Uint8Array(W * H) }, W, H, 0, blocked, blockingCells, footprintCells);
		return [a.x, a.y];
	};
	assert.deepStrictEqual(go(), [7, 8]);
});
