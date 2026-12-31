/**
 * doorway-wide-guard.test.js
 *
 * S586 (the player, 2026-11-28, on the doorway guard of his Jebus Cross 108 water 0.3 seed 2 map, S578): "Both: wider doorways and no wide creature on a
 * narrow one." Part two: where a doorway's way is still one tile wide, its guard is never a creature two hexes wide in battle ("doubleWide"):
 * another creature of the same level, own faction first, nearest in value, at the same strength (the amount scaled by the values). A guard that
 * is no doorway's, or a doorway whose way is wider, is left as it was. concretizeGuards (the engine's pick) and rollPlaceholders (the game's roll).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { concretizeGuards, rollPlaceholders } = require('../src/biome/guardCreatures');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');

const reg = () => new Map([
	['bigwing', { id: 'bigwing', name: 'bigwing', scope: 'mod', level: 6, aiValue: 2000, advMin: 4, advMax: 7, faction: 'a', doubleWide: true, map: 'bigwing.def', mapMask: ['VV', 'VA'] }],
	['slim', { id: 'slim', name: 'slim', scope: 'mod', level: 6, aiValue: 1000, advMin: 4, advMax: 7, faction: 'a', doubleWide: false, map: 'slim.def', mapMask: ['VV', 'VA'] }],
	['other', { id: 'other', name: 'other', scope: 'mod', level: 6, aiValue: 1500, advMin: 4, advMax: 7, faction: 'b', map: 'other.def', mapMask: ['VV', 'VA'] }],
]);
const guard = doorway => ({ type: 'randomMonsterLevel6', subtype: 'object', x: 59, y: 72, l: 0, template: OBJECT_TEMPLATES.randomMonster, options: { character: 'hostile', amount: 10 }, ...(doorway ? { doorway: true } : {}) });
const figure = narrow => ({ legal: () => true, narrow: () => narrow, offsetOf: () => ({ dx: 0, dy: 0 }) });
const run = (g, narrow, extra = {}) => concretizeGuards([g], new Map([[g, 'bigwing']]), { registry: reg(), h3: null, useMods: true, W: 180, H: 180, figure: figure(narrow), ...extra });

test('a doorway guard on a one-tile way is written as a creature that is not two hexes wide, at the same strength', () => {
	const g = guard(true);
	const r = run(g, true);
	assert.strictEqual(r.wideSwapped, 1);
	assert.strictEqual(g.subtype, 'slim', 'own faction first');
	assert.strictEqual(g.options.amount * 1000, 10 * 2000, 'the same strength');
});

test('a doorway guard on a way wider than one tile keeps its creature', () => {
	const g = guard(true);
	const r = run(g, false);
	assert.strictEqual(r.wideSwapped, 0);
	assert.strictEqual(g.subtype, 'bigwing');
});

test('a guard that is no doorway\'s keeps its creature on a one-tile way', () => {
	const g = guard(false);
	const r = run(g, true);
	assert.strictEqual(r.wideSwapped, 0);
	assert.strictEqual(g.subtype, 'bigwing');
});

test('with no creature of its level that is not two hexes wide, the one picked stays and is counted', () => {
	const g = guard(true);
	const r = run(g, true, { poolAt: () => [{ id: 'bigwing' }] });
	assert.strictEqual(r.wideSwapped, 0);
	assert.strictEqual(r.wideLeft, 1);
	assert.strictEqual(g.subtype, 'bigwing');
});

test('the swap draws only from the creatures the guard\'s zone allows', () => {
	const g = guard(true);
	run(g, true, { poolAt: () => [{ id: 'bigwing' }, { id: 'other' }] });
	assert.strictEqual(g.subtype, 'other');
});

test('a rolled doorway guard on a one-tile way is never two hexes wide; off a one-tile way the roll stands', () => {
	const rollOn = (doorway, narrow) => {
		const g = guard(doorway);
		const r = rollPlaceholders([g], new Map(), { registry: reg(), h3: null, useMods: true, W: 180, H: 180, rng: () => 0, figure: figure(narrow) });
		return { g, r };
	};
	const a = rollOn(true, true);
	assert.notStrictEqual(a.g.subtype, 'bigwing');
	assert.strictEqual(a.r.wideRestricted, 1);
	assert.strictEqual(rollOn(true, false).g.subtype, 'bigwing');
	assert.strictEqual(rollOn(false, true).g.subtype, 'bigwing');
});

// the player's picture S578 is of a pathway, and the rule above was asked of the ways between two lands alone: 26 stacks on 21 Classic maps stood so inside a land (rulecheck R50, December 27th, 2026)
test('narrowWays: a wide creature in a way one tile wide inside a land becomes another of its level and strength; one in a nook, one in a wider way and a narrow creature stay', () => {
	const { narrowWays, swapper } = require('../src/biome/guardCreatures'), { visitableCells } = require('../src/biome/content'), W = 21, H = 21, C = (id, aiValue, faction, doubleWide) => [id, { id, name: id, scope: 'core', level: 6, aiValue, faction, special: false, noRandom: false, index: 1, doubleWide }];
	const registry = new Map([C('champion', 2100, 'castle', true), C('knight', 1050, 'castle', false), C('naga', 2016, 'tower', false)]), h3 = new Map([[1, { animation: 'x', mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] }]]);
	const put = (x, y, subtype) => ({ type: 'monster', subtype, x, y, l: 0, options: { amount: 10 }, template: { animation: 'x', mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] } });
	const run = (o, wall) => { const r = narrowWays([o], { W, H, swapper: swapper([o], { registry, h3, useMods: false, W, H }), walk: (l, x, y) => !wall(x, y), stand: q => visitableCells(q.template, q.x, q.y)[0] }); return [r.swapped, o.subtype, o.options.amount, o.x, o.y]; };
	const way = (x, y) => y === 10 && x !== 10;
	assert.deepStrictEqual(run(put(10, 10, 'champion'), way), [1, 'knight', 20, 10, 10], 'of its own faction, twice as many at half the worth');
	assert.deepStrictEqual(run(put(10, 10, 'champion'), (x, y) => way(x, y) && x !== 11), [0, 'champion', 10, 10, 10], 'two tiles wide');
	assert.deepStrictEqual(run(put(10, 10, 'champion'), (x, y) => way(x, y) || (y < 10 && !(x === 10 && y === 9))), [0, 'champion', 10, 10, 10], 'a nook of one tile behind it');
	assert.deepStrictEqual(run(put(10, 10, 'champion'), (x, y) => (y < 10 && x > 9) || (y > 10 && x < 11) || (y === 10 && x !== 10)), [1, 'knight', 20, 10, 10], 'aslant, from one corner to the other');
	assert.deepStrictEqual(run(put(10, 10, 'knight'), way), [0, 'knight', 10, 10, 10]);
});
