/**
 * road-ways-flood.test.js - waysTo (roadsplines.js) says for every cell at once what routeEdge finds by a search from each: a way or none, and never
 * a length over the way routeEdge lays. The join of a zone's road pieces asks it first; without it Headquarters 144x144, four players, seed 3 made
 * no map in 300 seconds (2026-12-24).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { routeEdge, waysTo } = require('../src/biome/roadsplines');

test('the flood and the search agree on 150 random grounds', () => {
	let r = 12345; const rnd = () => { r = (Math.imul(r, 1103515245) + 12345) & 0x7fffffff; return r / 0x7fffffff; };
	let none = 0, some = 0;
	for (let n = 0; n < 150; n++) {
		const W = 14 + (n % 5), H = 12 + (n % 4), ground = Uint8Array.from({ length: W * H }, () => (rnd() < 0.62 ? 1 : 0)), open = c => !!ground[c];
		const goal = new Set(Array.from({ length: 1 + (n % 4) }, () => (rnd() * W * H) | 0));
		const all = waysTo(goal, { W, H, open }), near = waysTo(goal, { W, H, open, most: 8 });
		for (let k = 0; k < 12; k++) {
			const from = (rnd() * W * H) | 0;
			if (goal.has(from)) continue;
			const p = routeEdge(from, goal, { W, H, open }), len = all(from);
			assert.strictEqual(len === Infinity, p === null, `ground ${n}, cell ${from}`);
			if (p) { some++; assert.ok(len <= p.length, `${len} against ${p.length}`); } else none++;
			assert.strictEqual(near(from), len <= 8 ? len : Infinity);
		}
	}
	assert.ok(none > 100 && some > 100, `${none} without a way, ${some} with one`);
});
