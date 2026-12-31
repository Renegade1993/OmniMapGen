/**
 * kind-shares.test.js (S752)
 *
 * The kinds of building of a planned map toward the originals' numbers: four taverns on a map of 72x72 become the kinds it is shortest of, a mod's building and a kind within its number stay, nothing is changed that does not fit.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { towardShares, KIND_SHARE } = require('../src/biome/niches');

const make = o => Object.entries(o).flatMap(([type, n]) => Array.from({ length: n }, (_, i) => ({ type, key: `${type}|${type}`, i })));
const count = l => { const m = {}; for (const b of l) m[b.type] = (m[b.type] || 0) + 1; return m; };
const rngOf = s => () => (s = (s * 16807) % 2147483647) / 2147483647;

test('taverns become the kinds the map is short of', () => {
	const l = make({ tavern: 5, magicWell: 1, windmill: 1, witchHut: 3, 'some-mod:thing': 4 }), changed = [], r = towardShares(l, rngOf(7), () => true, (b, d) => changed.push([b.type, d.type]), 72 * 72), m = count(l);
	assert.ok((m.tavern || 0) <= 1, JSON.stringify(m)); assert.strictEqual(m['some-mod:thing'], 4); assert.strictEqual(l.length, 14); assert.strictEqual(r.length, changed.length); assert.ok(changed.every(([, d]) => KIND_SHARE[d])); assert.ok(m.magicWell > 1);
});

test('what does not fit stays, and a map within the numbers is left alone', () => {
	const l = make({ tavern: 4, magicWell: 1 }); assert.strictEqual(towardShares(l, rngOf(3), () => false, () => assert.fail('changed'), 72 * 72).length, 0);
	const k = make({ magicWell: 3, witchHut: 3, windmill: 3, learningStone: 4 }); assert.strictEqual(towardShares(k, rngOf(3), () => true, () => assert.fail('changed'), 72 * 72).length, 0);
});
