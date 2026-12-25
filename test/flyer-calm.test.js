/**
 * flyer-calm.test.js - S048: the last guard pass (guardhigh.js, flyer) shuts no start in. It runs after the starts' floor and the evened takes, and the guard it
 * set beside an artifact next to a start town left that start 59 tiles of its 289 (Classic 72x72 eight players, seed 4).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { guardHigh } = require('../src/biome/guardhigh');
const content = require('../src/biome/content');

const W = 24, H = 24, tpl = content.FILL_TYPES.creeps[0].tpl;
const pile = (type, x, y) => ({ type, x, y, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } });
/** `loss(x, y)`: what a guard at (x, y) takes of a start's ground. */
function run(objects, loss) {
	const blocked = new Uint8Array(W * H); for (const o of objects) blocked[o.y * W + o.x] |= content.OCCUPIED;
	const plan = { objects, zone: new Int16Array(W * H), roadCells: new Set(), p: {} };
	const r = guardHigh(plan, W, H, 0, blocked, { OCCUPIED: content.OCCUPIED, RESERVED: content.RESERVED, APPROACH: content.APPROACH, blockingCells: content.blockingCells,
		visitableCells: content.visitableCells, allowedDirs: content.allowedDirs, footprintFits: content.footprintFits, footprintBlock: content.footprintBlock,
		markApproach: content.markApproach, objectEntry: (type, x, y, l, t, subtype, options) => ({ type, x, y, l, template: t, subtype, options }), monsterTpl: tpl,
		monsterOptions: () => ({}), rng: () => 0.5, flyer: true, calm: () => (g, x, y) => loss(x, y) });
	return { r, guards: objects.filter(o => /^randomMonster/.test(o.type)) };
}

test('the guard goes where it takes no more of a start\'s ground than its own tiles', () => {
	const { r, guards } = run([pile('artifact', 12, 12)], (x, y) => (x === 11 && y === 13 ? 9 : 90));
	assert.strictEqual(r.guarded, 1);
	assert.deepStrictEqual([guards[0].x, guards[0].y], [11, 13]);
});

const stack = (x, y, level) => ({ type: `randomMonsterLevel${level}`, x, y, l: 0, template: tpl });
const rock = (x, y) => ({ type: 'mountain', x, y, l: 0, template: { mask: ['B'] } });
/** A cheap piece at (x, y) behind the stack west of it: its other sides, east, are rock. */
const pocket = (piece, level) => [piece, stack(piece.x - 1, piece.y, level), rock(piece.x + 1, piece.y - 1), rock(piece.x + 1, piece.y), rock(piece.x + 1, piece.y + 1)];

test('with no such tile the pile trades places with a cheap one that lies behind a stack, and no guard is set', () => {
	const art = pile('artifact', 12, 12), chest = pile('treasureChest', 5, 5), far = pile('treasureChest', 20, 20);
	const { r, guards } = run([art, ...pocket(chest, 6), far], () => 90);
	assert.deepStrictEqual([r.guarded, r.traded, guards.length], [0, 1, 1]);
	assert.deepStrictEqual([art.x, art.y, chest.x, chest.y], [5, 5, 12, 12]);
	assert.deepStrictEqual([far.x, far.y], [20, 20], 'a chest no stack watches is no place for it');
});

test('no dear piece goes behind a stack weaker than its own guard would be, nor to a place with a side past the stack (S110, the Reviewer: a relic behind 53 imps)', () => {
	const at = objects => { const art = pile('randomArtifactRelic', 12, 12), { r } = run([art, ...objects], () => 90); return [r.traded || 0, art.x]; };
	assert.deepStrictEqual(at(pocket(pile('treasureChest', 5, 5), 5)), [0, 12], 'a level 5 stack, a relic asks for 6');
	assert.deepStrictEqual(at(pocket(pile('treasureChest', 5, 5), 6)), [1, 5]);
	assert.deepStrictEqual(at([pile('treasureChest', 5, 5), stack(4, 5, 7)]), [0, 12], 'an open side past the stack');
	// a creature is judged by its worth, whatever its level: nobody knows what this one is worth
	const [chest, m, ...rocks] = pocket(pile('treasureChest', 5, 5), 7); assert.deepStrictEqual(at([chest, { ...m, guardCreature: 'core:imp', options: { amount: 53 } }, ...rocks]), [0, 12]);
});

test('a piece whose tiles all stand within two of another stack trades only where a hero or a flyer comes to it past every ring (S110)', () => {
	for (const open of [true, false]) {
		// two stacks two tiles off, west and east: with the rows above and below it open the piece lies free; with rock there its free sides are all in the two rings
		const art = pile('randomArtifactMajor', 12, 12), chest = pile('treasureChest', 5, 5), shut = open ? [] : [rock(12, 11), rock(12, 13)];
		const { r, guards } = run([art, ...pocket(chest, 5), stack(14, 12, 5), stack(10, 12, 5), ...shut], () => 0);
		assert.deepStrictEqual([r.guarded, r.traded || 0, guards.length], [0, open ? 1 : 0, 3]);
	}
});

test('a cheap piece of a guarded whole pile trades too, and the pile\'s mark stays with the place; one of an unguarded pile does not; a box stays (S110)', () => {
	for (const [type, guarded] of [['artifact', true], ['artifact', false], ['pandoraBox', true]]) {
		const art = { ...pile(type, 12, 12), __walled: [12, 12], __pile: 1 }, chest = { ...pile('treasureChest', 5, 5), __walled: [5, 5], __pile: 2, ...(guarded ? { __pileGuard: true } : {}) }, goes = guarded && type === 'artifact';
		const { r } = run([art, ...pocket(chest, 6), stack(14, 12, 5), stack(10, 12, 5)], () => 0);
		assert.strictEqual(r.traded || 0, goes ? 1 : 0);
		if (goes) assert.deepStrictEqual([art.x, art.__pile, art.__pileGuard, chest.x, chest.__pile, chest.__pileGuard], [5, 2, true, 12, 1, undefined]);
	}
});

test('a piece that lies free, with no spaced tile and nothing to trade, gets its guard two tiles from another stack, never beside one, and none that takes a start its ground (S110)', () => {
	const at = [stack(14, 12, 5), stack(10, 12, 5)], art = () => pile('randomArtifactMajor', 12, 12);
	const { r, guards } = run([art(), ...at], () => 0), g = guards[2];
	assert.deepStrictEqual([r.guarded, r.close], [1, 1]);
	for (const m of at) assert.strictEqual(Math.max(Math.abs(g.x - m.x), Math.abs(g.y - m.y)), 2);
	assert.strictEqual(run([art(), ...at], () => 90).guards.length, 2);
	// its free sides all lie in rings: a fight already
	assert.strictEqual(run([art(), ...at, rock(12, 11), rock(12, 13)], () => 0).guards.length, 2);
});

test('a piece whose one free side lies on the map\'s last column is seen as open: no guard stands there, so it trades (S110)', () => {
	const art = pile('randomArtifactRelic', W - 2, 12), chest = pile('treasureChest', 5, 5), round = [[-1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]].map(([dx, dy]) => rock(W - 2 + dx, 12 + dy));
	const { r } = run([art, ...round, ...pocket(chest, 6)], () => 0);
	assert.deepStrictEqual([r.traded, art.x, chest.x], [1, 5, W - 2]);
});

test('with nothing to trade the start keeps its ground and the pile is counted', () => {
	const { r, guards } = run([pile('artifact', 12, 12)], () => 90);
	assert.deepStrictEqual([r.guarded, r.left, r.why.start, guards.length], [0, 1, 1, 0]);
	process.env.VMAPGEN_FLYER_CALM = '0';
	try { assert.strictEqual(run([pile('artifact', 12, 12)], () => 90).r.guarded, 1, 'the premise: the old rule set a guard there'); } finally { delete process.env.VMAPGEN_FLYER_CALM; }
});
