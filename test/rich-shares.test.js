/**
 * rich-shares.test.js - "Rich zones" Centre or Between on zones alike in treasure (S811: Coldshadow's zones 9 to 16 are one bundle, so dealing them out again moved
 * no loot). The dealing's factors alone, no map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { richShares, richKeys } = require('../src/biome/plan');

test('a run of equal zones gives the best placed more and the worst placed less, the total kept; a zone of its own keeps its bundle', () => {
	const f = richShares([840000, 308660, 308660, 308660, 308660]);
	assert.strictEqual(f[0], 1, 'the richest alone');
	assert.deepStrictEqual([f[1], f[4]], [1.5, 0.5]);
	assert.ok(f[1] > f[2] && f[2] > f[3] && f[3] > f[4], `falling with the place: ${f}`);
	assert.ok(Math.abs(f.slice(1).reduce((a, b) => a + b, 0) - 4) < 1e-9, `total kept: ${f}`);
});

test('at the template\'s own value (0, or untouched) nothing is dealt out, so no zone\'s treasure moves', () => {
	const zone = new Int32Array(16).map((_, c) => c % 2), starts = [{ x: 0, y: 0 }, { x: 3, y: 3 }];
	for (const p of [{}, { richPlacement: 0 }, { richPlacement: '0' }]) assert.strictEqual(richKeys(p, zone, 4, 4, starts, [0, 1]).key, null, JSON.stringify(p));
	for (const v of [1, 2]) assert.ok(richKeys({ richPlacement: v }, zone, 4, 4, starts, [0, 1]).key, `the premise: ${v} deals`);
});

test('bundles that differ are dealt as they are, and zones with no treasure are left alone', () => {
	assert.deepStrictEqual(richShares([500, 400, 300]), [1, 1, 1]);
	assert.deepStrictEqual(richShares([0, 0, 0]), [1, 1, 1]);
});
