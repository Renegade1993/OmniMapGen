/**
 * stack-spacing.test.js - no stack beside another (src/biome/stackspacing.js; S110, S042). No map is made: small drawn grounds. A doorway's guard moves along its own doorway only where it still
 * reaches every step between the two zones it reached; a stack beside a portal's guard steps aside, goes, or stays, by what a hero could then do without a fight.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spaceDoorGuards, stepAside } = require('../src/biome/stackspacing');

/** A drawn level: '#' closed, all else open. */
const ground = rows => { const W = rows[0].length, H = rows.length, s = rows.join(''); return { W, H, s, at: ch => [...s].map((c, i) => (c === ch ? i : -1)).filter(i => i >= 0) }; };
const apart = (a, b, W) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
const ask = (rows, things = '') => { const g = ground(rows), walk = c => g.s[c] !== '#'; return { g, to: stepAside({ W: g.W, H: g.H, walk, stands: g.at('G'), from: g.at('F')[0], things: things ? g.at(things) : [], fits: c => g.s[c] === '.' }) }; };

test('two doorway guards side by side: one moves along its own doorway and still reaches every step it reached', () => {
	// zones 1 | 2 | 3 along a corridor one tile high; the doorways' middle tiles touch
	const W = 9, H = 3, zone = new Int32Array(W * H).fill(-1); for (let x = 0; x < W; x++) zone[W + x] = x < 4 ? 1 : x < 5 ? 2 : 3;
	const guards = [{ cell: W + 3, edge: [1, 2] }, { cell: W + 4, edge: [2, 3] }], openings = [{ kind: 'path', a: 1, b: 2, hole: [W + 3, W + 4], inner: [W + 2] }, { kind: 'path', a: 2, b: 3, hole: [W + 4, W + 5], inner: [W + 6] }];
	assert.strictEqual(spaceDoorGuards(guards, openings, () => false, zone, W, H).length, 1);
	assert.ok(apart(guards[0].cell, guards[1].cell, W) >= 2, guards.map(g => g.cell - W).join());
	for (const [g, u, v] of [[guards[0], 3, 4], [guards[1], 4, 5]]) assert.ok([u, v].some(x => Math.abs(g.cell - W - x) <= 1), `the step ${u} to ${v} is out of its guard's reach`);
});

test('a doorway guard with no other tile that holds the doorway stays', () => {
	const W = 5, H = 3, zone = new Int32Array(W * H).fill(-1); zone[W + 1] = 1; zone[W + 2] = 2; zone[W + 3] = 3;
	const guards = [{ cell: W + 1, edge: [1, 2] }, { cell: W + 2, edge: [2, 3] }], openings = [{ kind: 'path', a: 1, b: 2, hole: [W + 1], inner: [] }, { kind: 'path', a: 2, b: 3, hole: [W + 2], inner: [] }];
	assert.strictEqual(spaceDoorGuards(guards, openings, () => false, zone, W, H).length, 0);
});

test('a stack whose neighbour holds all it held goes, or stands clear of it', () => {
	const { g, to } = ask(['##########', '....GF####', '##########']);
	assert.ok(to === null || (to !== undefined && apart(to, g.at('G')[0], g.W) >= 2), String(to));
});

test('a stack that closes a way its neighbour leaves open moves to where the way stays closed', () => {
	// G holds the upper two rows of a corridor three high, F the lowest
	const { g, to } = ask(['##########', '...G......', '...F......', '..........', '##########']);
	assert.ok(Number.isInteger(to), 'it may not go: the lowest row would be free');
	assert.ok(apart(to, g.at('G')[0], g.W) >= 2 && ((to / g.W) | 0) >= 2, `(${to % g.W},${(to / g.W) | 0})`);
});

test('a stack that guards a thing alone does not go, and does not leave it', () => {
	const { g, to } = ask(['########', '#......#', '#.GF...#', '#....T.#', '########'], 'T');
	assert.notStrictEqual(to, null, 'gone, and the thing stands free');
	if (to !== undefined) assert.ok(apart(to, g.at('G')[0], g.W) >= 2 && apart(to, g.at('T')[0], g.W) <= 2, `(${to % g.W},${(to / g.W) | 0})`);
});

test('a stack is not taken away where a second way runs past it alone', () => {
	const { to: held } = ask(['###.###', '.GF....', '###.###']);
	assert.notStrictEqual(held, null, 'the way from above to below runs past F alone');
});

test('a tile left free between two guards is no way in: the stack between them goes', () => {
	// 36x36, seed 203: a campfire in a one-tile lane; with F gone its own tile lies outside both rings, and nobody comes to it without a fight
	const { to } = ask(['###########', '...GFT.G...', '###########'], 'T');
	assert.strictEqual(to, null);
});
