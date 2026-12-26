/**
 * shore-term.test.js - what a tile near water costs a road (shoreTerm, roadplan.js; S190). The free layout's roads had none of it after S727's walls and ran along the lakes: a coast tile taken 1.55 times as often as
 * any other land, on 94 originals 0.33 (2026-12-24). Finished maps with lakes are read by shoreroad.js (heroes3-mapgen-checks).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { shoreTerm, cheapestPath } = require('../src/biome/roadplan');

const W = 24, H = 14, at = (x, y) => y * W + x;

test('dearer the nearer the water, nothing on a dry map', () => {
	const water = new Uint8Array(W * H); water[at(10, 5)] = 1;
	const s = shoreTerm(water, W, H, [8, 3, 1.5]);
	assert.deepStrictEqual([11, 12, 13, 14, 20].map(x => s[at(x, 5)]), [8, 3, 1.5, 1, 1]);
	assert.strictEqual(shoreTerm(null, W, H, [8, 3, 1.5]), null);
});
test('a road goes round a lake off the beach where the land is wide', () => {
	const water = new Uint8Array(W * H); for (let x = 6; x <= 17; x++) for (let y = 4; y <= 6; y++) water[at(x, y)] = 1;
	const s = shoreTerm(water, W, H, [8, 3, 1.5]), beach = c => s[c] === 8;
	const go = cost => cheapestPath([at(2, 5)], [at(21, 5)], W, H, c => !water[c], cost).filter(beach).length;
	assert.ok(go(() => 1) >= 10 && go(c => s[c]) <= 2, `${go(() => 1)} beach tiles without the term, ${go(c => s[c])} with it`);
});
