'use strict';
/**
 * S717-NOROOM: once the level is filled, a building is given up to open a pocket only when the pocket has something in it a hero uses and
 * reaches from nowhere else. The pass took the smallest building beside any pocket: a start on Coldshadow's Fantasy (108x108, two levels, seed 2)
 * lost its sulfur dune and one of its ore pits for a few bare tiles behind them.
 */
const test = require('node:test');
const assert = require('node:assert');
const { openSealedByObjects } = require('../src/biome/plan');
const { mineTemplate } = require('../src/biome/economy');
const { blockingCells, visitableCells, allowedDirs, OCCUPIED } = require('../src/biome/content');

const W = 24, H = 24, C = (x, y) => y * W + x;

/** Red's town below a wall of rock (terrain, no object) with one gap that an ore pit fills; the mine's door is on red's side, the tiles above it are the pocket. */
function level(inPocket) {
	const blocked = new Uint8Array(W * H), objects = [];
	const put = (type, subtype, x, y, template, options) => {
		const o = { instanceName: `${type}_${objects.length}`, type, subtype, l: 0, x, y, template, options };
		objects.push(o);
		for (const [a, b] of blockingCells(template, x, y)) if (a >= 0 && b >= 0 && a < W && b < H) blocked[C(a, b)] |= OCCUPIED;
		return o;
	};
	const mine = put('mine', 'orePit', 12, 10, mineTemplate('orePit', 'gr'));
	const own = new Set(blockingCells(mine.template, 12, 10).map(([a, b]) => C(a, b))), rows = [...own].map(c => (c / W) | 0);
	const top = Math.min(...rows), low = Math.max(...rows);
	// everything down to the mine's lowest row is rock but the mine itself and three tiles straight above it
	const nook = new Set();
	for (const c of own) if (((c / W) | 0) === top) nook.add(c - W);
	for (let y = 0; y <= low; y++) for (let x = 0; x < W; x++) if (!own.has(C(x, y)) && !nook.has(C(x, y))) blocked[C(x, y)] |= OCCUPIED;
	put('randomTown', 'object', 12, 20, { animation: 'AVCRAND0', mask: ['VVV', 'VBB', 'BAB'], visitableFrom: ['---', '+-+', '+++'] }, { owner: 'red' });
	if (inPocket) { const c = [...nook][0]; put(inPocket, 'object', c % W, (c / W) | 0, { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] }); }
	return { blocked, objects, mine, nook };
}
const run = (L, opts) => openSealedByObjects(L.objects, W, H, 0, L.blocked, [{ x: 12, y: 21 }], null, [], null, false, null, false, opts);

test('the drawn level is what the test says: the mine is reached from below and the tiles above it are shut', () => {
	const L = level(false), door = visitableCells(L.mine.template, L.mine.x, L.mine.y)[0];
	assert.ok(allowedDirs(L.mine.template).some(([dx, dy]) => !(L.blocked[C(door[0] + dx, door[1] + dy)] & OCCUPIED)), 'no way to the mine\'s door');
	assert.ok(L.nook.size > 0 && [...L.nook].every(c => !(L.blocked[c] & OCCUPIED)));
});

test('after the fill a mine is not given up for a pocket with nothing in it', () => {
	const L = level(false);
	run(L, { filled: true });
	assert.ok(L.objects.includes(L.mine), 'the ore pit was taken away to open a few bare tiles');
});

test('before the fill the same pocket is opened as it was', () => {
	const L = level(false);
	run(L, {});
	assert.ok(!L.objects.includes(L.mine), 'the control does not reach the droppable stage, so the test above proves nothing');
});

test('after the fill a mine stays when a chest lies in the pocket, and goes when a way out stands there', () => {
	const L = level('treasureChest');
	run(L, { filled: true });
	assert.ok(L.objects.includes(L.mine), 'the ore pit was given up for a chest');
	const M = level('monolithTwoWay');
	run(M, { filled: true });
	assert.ok(!M.objects.includes(M.mine), 'the monolith stays shut in');
});
