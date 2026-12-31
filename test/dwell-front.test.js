'use strict';
// dwell-front.test.js - on an open field a dwelling of level 4 or more is not entered past its stack (src/biome/dwellfront.js; S055)
const test = require('node:test'), assert = require('node:assert');
const { coverFronts } = require('../src/biome/dwellfront');
const W = 12, H = 12, at = (x, y) => y * W + x, front = [at(4, 5), at(4, 6), at(5, 6), at(6, 6), at(6, 5)];   // a door at (5,5): beside it and below
function run({ stacks, closes = () => true, joined = () => true, spot = () => true, watched = () => [], more = [] }) {
	const taken = new Set([at(5, 5), at(4, 4), at(5, 4), at(6, 4)]), laid = [], placed = [];
	const r = coverFronts({ W, H, dwellings: [{ front, level: 5 }, ...more], stacks, open: c => !taken.has(c), spot, watched, holds: () => () => true, joined, place: g => placed.push(g), closes, close: c => { taken.add(c); laid.push(c); return true; }, post: (x, y, like) => ({ x, y, like }) });
	const ringed = c => stacks.some(g => Math.max(Math.abs(c % W - g.x), Math.abs(((c / W) | 0) - g.y)) <= 1);
	return { r, laid, placed, open: front.filter(c => !taken.has(c) && !ringed(c)), ways: front.filter(c => !taken.has(c)) };
}
test('a front the ring covers whole is left alone', () => { const q = run({ stacks: [{ x: 5, y: 6 }] }); assert.deepStrictEqual([q.r.fronts, q.laid.length, q.placed.length], [0, 0, 0]); });
test('the tiles past the ring get scenery, and a way in stays, under the stack', () => {
	const q = run({ stacks: [{ x: 7, y: 6 }] }); assert.deepStrictEqual(q.open, []); assert.ok(q.ways.length > 0); assert.strictEqual(q.r.moved + q.r.posted, 0); assert.strictEqual(q.r.closed, 3);
});
test('where scenery would cut a way the stack moves to cover the front, unless something it watches would stand open', () => {
	const q = run({ stacks: [{ x: 7, y: 6 }], closes: () => false }); assert.deepStrictEqual(q.open, []); assert.deepStrictEqual([q.r.moved, q.r.posted, q.r.closed], [1, 0, 0]);
	const s = run({ stacks: [{ x: 7, y: 6 }], closes: () => false, watched: () => [[at(8, 7)]] }); assert.deepStrictEqual([s.r.moved, s.r.posted, s.r.left], [0, 1, 0], 'it stays and a second one is set');
	const own = { x: 8, y: 6 }, t = run({ stacks: [own, { x: 0, y: 10 }], closes: () => false, watched: () => [[at(9, 7)]], more: [{ front: [at(9, 6)], level: 5 }] }); assert.deepStrictEqual([t.r.posted, t.r.left], [1, 0]); assert.deepStrictEqual(t.open, []);
});
test('a dear piece with its stack beside it is shut from behind by scenery or by that stack, never by a new one (S166, R40)', () => {
	const round = [at(1, 8), at(2, 8), at(3, 8), at(1, 9), at(3, 9), at(1, 10), at(2, 10), at(3, 10)], shut = (stacks, closes, spot = () => true) => {
		const taken = new Set([at(1, 8), at(3, 8), at(1, 9), at(1, 10)]), r = coverFronts({ W, H, dwellings: [{ front: round }], stacks, open: c => !taken.has(c) && c !== at(2, 9), spot, watched: (g, d) => { assert.strictEqual(d.front, round); return [[at(2, 9)]]; }, holds: () => () => true, joined: () => true, place: () => { }, closes: () => closes, close: c => { taken.add(c); return true; }, post: null });
		return { r, open: round.filter(c => !taken.has(c) && !stacks.some(g => Math.max(Math.abs(c % W - g.x), Math.abs(((c / W) | 0) - g.y)) <= 1)) }; };
	const a = shut([{ x: 3, y: 8 }], true); assert.deepStrictEqual([a.r.closed, a.r.moved, a.open.length], [2, 0, 0]);
	const g = { x: 3, y: 8 }, b = shut([g], false); assert.deepStrictEqual([b.r.closed, b.r.moved, b.open.length], [0, 1, 0]); assert.deepStrictEqual([g.x, g.y], [3, 9]);
	const c = shut([{ x: 3, y: 8 }], false, () => false); assert.deepStrictEqual([c.r.posted, c.r.left], [0, 1]);
});
test('a front with no place for a stack and no tile to close is counted, not forced', () => { const q = run({ stacks: [{ x: 7, y: 6 }], closes: () => false, spot: () => false }); assert.strictEqual(q.r.left, 1); assert.strictEqual(q.laid.length, 0); });
