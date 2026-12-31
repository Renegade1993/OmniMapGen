/**
 * hero-ways.test.js - a late pass that puts something down shuts no way a hero walks (heroways.js; the Reviewer, 2026-12-23, G-C: an added obelisk shut off a Dragon Utopia, its guard and two treasures).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/biome/content');
const { heroWays } = require('../src/biome/heroways');

const W = 20, H = 12, at = (x, y) => y * W + x, ALL = ['+++', '+-+', '+++'], LOW = ['---', '+-+', '+++'];
const put = (type, x, y, mask, visitableFrom) => ({ type, x, y, l: 0, template: { mask, ...(visitableFrom ? { visitableFrom } : {}) } });
// a wall at x 10 with one gap at y 6; a town left of it, a bank right of it
const level = (...more) => heroWays({ W, H, ground: () => true, C, objects: [put('town', 3, 3, ['BA'], LOW), put('creatureBank', 15, 5, ['BA'], LOW), ...Array.from({ length: H }, (_, y) => y).filter(y => y !== 6).map(y => put('rock', 10, y, ['B'])), ...more] });

test('the one gap of a wall is a way, with nothing on it, with a chest and with a stack; open ground is not', () => {
	for (const more of [[], [put('treasureChest', 10, 6, ['A'], ALL)], [put('randomMonster', 10, 6, ['A'], ALL)]]) {
		const w = level(...more);
		assert.strictEqual(w.loses([at(10, 6)]), true); assert.strictEqual(w.loses([at(9, 6)]), false, 'beside the gap there is room to go round'); assert.strictEqual(w.loses([at(5, 8), at(6, 8)]), false);
	}
	assert.strictEqual(level().loses([at(9, 5), at(9, 6), at(9, 7)]), true, 'three tiles before the gap');
});

test('the last way in to something is kept, though no ground is parted', () => {
	const w = level(...[[14, 6], [16, 6], [16, 5], [13, 5]].map(([x, y]) => put('rock', x, y, ['B'])));
	assert.strictEqual(w.loses([at(15, 6)]), true); assert.strictEqual(level().loses([at(15, 6)]), false, 'with four other ways in');
});

test('a tile is reached from a town, over loot and through stacks, and not behind a closed wall', () => {
	assert.strictEqual(level(put('randomMonster', 10, 6, ['A'], ALL)).reached(at(17, 9)), true);
	const shut = level(put('rock', 10, 6, ['B'])); assert.strictEqual(shut.reached(at(17, 9)), false); assert.strictEqual(shut.reached(at(2, 9)), true);
});

const wagon = (x, y) => put('treasureChest', x, y, ['A'], ['---', '+++', '+++']);
test('a lost wagon stays when it has been visited: no way leads over it to a side it is not entered from; a prison opened is free ground (C1, R63)', () => {
	// the engine asks the sides for the step onto the tile and for the step off it (CMap::canMoveBetween). The gap has a wagon, or a prison, entered from below and the sides; the town lies below, the bank above it
	const gap = (thing) => heroWays({ W, H, ground: () => true, C, objects: [put('town', 3, 9, ['BA'], LOW), put('creatureBank', 15, 2, ['BA'], LOW), ...Array.from({ length: W }, (_, x) => x).filter(x => x !== 10).map(x => put('rock', x, 6, ['B'])), thing] });
	assert.strictEqual(gap(wagon(10, 6)).reached(at(15, 4)), false, 'not over the wagon to the bank');
	const turned = gap(put('prison', 10, 6, ['A'], ['---', '+++', '+++'])); assert.strictEqual(turned.reached(at(15, 4)), true, 'over the opened prison to the bank');
	assert.strictEqual(turned.loses([at(10, 5), at(9, 5), at(11, 5)]), true, 'the tiles above the prison');
	const other = heroWays({ W, H, ground: () => true, C, objects: [put('town', 3, 3, ['BA'], LOW), put('creatureBank', 15, 9, ['BA'], LOW), ...Array.from({ length: W }, (_, x) => x).filter(x => x !== 10).map(x => put('rock', x, 6, ['B'])), wagon(10, 6)] });
	assert.strictEqual(other.reached(at(15, 11)), false, 'and not down over it');
});

test('an open tile beside a door that nobody comes to is no way in (C2)', () => {
	// the bank's door at 15,5 is entered from 14,6 to 16,6 and from the sides: 14,5 is the bank's body, 16,5 open but closed in on every side
	const w = level(...[[15, 6], [16, 6], [17, 6], [17, 5], [17, 4], [16, 4], [15, 4]].map(([x, y]) => put('rock', x, y, ['B'])));
	assert.strictEqual(w.reached(at(16, 5)), false); assert.strictEqual(w.loses([at(14, 6)]), true);
});

test('the only landing place of a shore is kept, though nobody walks there (C3)', () => {
	// sea at x 8 to 11; the far land's shore is rock but for 12,6, and the bank lies behind it
	const sea = c => c % W >= 8 && c % W <= 11, make = open => heroWays({ W, H, C, ground: c => !sea(c), water: sea, objects: [put('town', 3, 3, ['BA'], LOW), put('creatureBank', 16, 5, ['BA'], LOW), ...Array.from({ length: H }, (_, y) => y).filter(y => !open.includes(y)).map(y => put('rock', 12, y, ['B']))] });
	assert.strictEqual(make([6]).loses([at(12, 6)]), true); assert.strictEqual(make([2, 6]).loses([at(12, 6)]), false, 'with a second landing place');
	assert.strictEqual(make([6]).loses([at(13, 6), at(13, 5), at(13, 7)]), true, 'right behind it');
});

test('a dead end of a few empty tiles may go where the caller says so, never a held tile', () => {
	const rocks = [[1, 9], [2, 9], [3, 9], [4, 9], [4, 11], [4, 10]].filter(([x, y]) => !(x === 4 && y === 10)).map(([x, y]) => put('rock', x, y, ['B'])), objects = [put('town', 3, 3, ['BA'], LOW), put('rock', 0, 9, ['B']), ...rocks];
	const w = heroWays({ W, H, ground: () => true, C, objects }), h = heroWays({ W, H, ground: () => true, C, objects, held: c => c === at(1, 10) });
	assert.strictEqual(w.loses([at(4, 10)]), true); assert.strictEqual(w.loses([at(4, 10)], 8), false); assert.strictEqual(h.loses([at(4, 10)], 8), true);
	const g = heroWays({ W, H, ground: () => true, C, objects: [...objects, put('monster', 2, 10, ['A'], ALL)] });
	assert.strictEqual(g.loses([at(4, 10)], 8), true, 'a dead end with a stack in it is not empty (the Checker, 2026-12-24)');
});

test('a town gate is a building a hero comes to, no place he comes from', () => {
	// the wall is shut but for its gap at (10,6), and a town gate stands behind it: with the gap shut nobody reaches it
	const w = heroWays({ W, H, ground: () => true, C, objects: [put('town', 3, 3, ['BA'], LOW), put('townGate', 15, 5, ['BAB'], ['---', '---', '+++']), ...Array.from({ length: H }, (_, y) => y).filter(y => y !== 6).map(y => put('rock', 10, y, ['B']))] });
	assert.strictEqual(w.loses([at(10, 6)]), true);
	const shut = heroWays({ W, H, ground: () => true, C, objects: [put('town', 3, 3, ['BA'], LOW), put('townGate', 15, 5, ['BAB'], ['---', '---', '+++']), ...Array.from({ length: H }, (_, y) => put('rock', 10, y, ['B']))] });
	assert.strictEqual(shut.reached(at(15, 8)), false);
});

// a strait at x 8 to 11 and an island right of it; its shore column x 12 is rock but for one tile, y 6
const isle = (...more) => { const sea = c => c % W >= 8 && c % W <= 11; return heroWays({ W, H, C, ground: c => !sea(c), water: sea, objects: [put('town', 3, 3, ['BA'], LOW), ...Array.from({ length: H }, (_, y) => y).filter(y => y !== 6).map(y => put('rock', 12, y, ['B'])), ...more] }); };
test('a hero lands from a boat on a free tile, never on a stack or a chest: what lies behind it is out of reach', () => {
	assert.strictEqual(isle(put('artifact', 14, 6, ['A'], ALL)).sails(at(14, 6)), true);
	assert.strictEqual(isle(put('artifact', 14, 6, ['A'], ALL), put('randomMonster', 12, 6, ['A'], ALL)).sails(at(14, 6)), false, 'a stack on the one landing place');
	assert.strictEqual(isle(put('artifact', 14, 6, ['A'], ALL), put('treasureChest', 12, 6, ['A'], ALL)).sails(at(14, 6)), false, 'a chest on it');
});

test('the water beside a shipyard is no way in to it: the last land tile before its door is kept', () => {
	const yard = more => { const sea = c => c % W >= 8 && c % W <= 11; return heroWays({ W, H, C, ground: c => !sea(c), water: sea, objects: [put('town', 3, 3, ['BA'], LOW), put('shipyard', 7, 6, ['BA'], LOW), ...more] }); };
	assert.strictEqual(yard([put('rock', 6, 7, ['B'])]).loses([at(7, 7)]), true, 'only (8,7) is left, and that is sea'); assert.strictEqual(yard([]).loses([at(7, 7)]), false, 'with (6,7) free');
});
