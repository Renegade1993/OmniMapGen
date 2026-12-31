// A template that asks for more small corners gets its straight arms stepped aside (S829; biome/roadbumps.js): the road stays one tile wide and joined, fixed and shut tiles stay. No map is made here.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { bumps } = require('../src/biome/roadbumps');

const W = 60, H = 20, at = (x, y) => y * W + x;
const straight = () => new Set(Array.from({ length: 50 }, (_, i) => at(5 + i, 10)));
const rng = () => { let s = 7; return () => { s = (Math.imul(s, 48271) >>> 0) % 2147483647; return (s >>> 0) / 2147483647; }; };
const joined = cells => { const q = [cells.values().next().value], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const d of [1, -1, W, -W]) { const c = q[h] + d; if (cells.has(c) && !seen.has(c)) { seen.add(c); q.push(c); } } return seen.size === cells.size; };

test('a straight road gets corners until it has what is asked, one tile wide and in one piece', () => {
	const r = bumps({ W, H, cells: straight(), open: () => true, fixed: () => false, rng: rng(), want: 30 });
	assert.ok(r.bumps > 0 && r.before === 0 && r.after >= 30, `${r.bumps} steps, ${r.before} -> ${r.after}`);
	assert.ok(joined(r.cells), 'in one piece');
	for (const c of r.cells) assert.ok(!(r.cells.has(c + 1) && r.cells.has(c + W) && r.cells.has(c + W + 1)), 'no square of two');
	assert.ok(r.cells.has(at(5, 10)) && r.cells.has(at(54, 10)), 'both ends stay');
});

test('no arm steps to where it would meet other road at a corner only', () => {
	// single tiles of road two rows off every sixth column: a piece that steps toward one can end at a corner of it
	const cells = straight(), other = [9, 15, 21, 27, 33, 39, 45, 51].flatMap(x => [at(x, 12), at(x, 8)]);
	for (const c of other) cells.add(c);
	const r = bumps({ W, H, cells, open: () => true, fixed: c => other.includes(c), rng: rng(), want: 60 });
	for (const c of r.cells) for (const [a, b] of [[1, 1], [-1, 1]]) if (r.cells.has(c + a + b * W)) assert.ok(r.cells.has(c + a) || r.cells.has(c + b * W), `only a corner joins ${c % W},${(c / W) | 0}`);
});

test('nothing moves where the sides are shut or the road is fixed', () => {
	for (const [open, fixed] of [[() => false, () => false], [() => true, () => true]]) {
		const r = bumps({ W, H, cells: straight(), open, fixed, rng: rng(), want: 30 });
		assert.strictEqual(r.bumps, 0);
		assert.deepStrictEqual([...r.cells].sort((a, b) => a - b), [...straight()]);
	}
});
