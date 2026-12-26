/**
 * lean.test.js - a building of the free layout leans on scenery as the originals' do (src/biome/lean.js; S727, rule 5). No map is made.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/biome/content');
const { pilesApart, kindOf, drawLean, ringOf, leanAt, leanPick } = require('../src/biome/lean');

const rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const MINE = { mask: ['VVV', 'BBB', 'BAB'], visitableFrom: ['---', '+-+', '+++'] };

test('the draw has the originals\' middle: mines 69 of 100 tiles, dwellings 71, others 63', () => {
	for (const [k, want] of [['mine', 0.69], ['dwelling', 0.71], ['other', 0.63]]) { const g = rngOf(9); let s = 0; for (let i = 0; i < 20000; i++) s += drawLean(k, g); assert.ok(Math.abs(s / 20000 - want) < 0.05, `${k}: ${(s / 20000).toFixed(3)}`); }
});

test('a mine, a dwelling and a bank lean; a pickup, a stack, a town and a gate do not', () => {
	assert.deepStrictEqual(['mine', 'randomDwelling', 'creatureGeneratorCommon', 'creatureBank', 'windmill', 'resource', 'monster', 'town', 'subterraneanGate', 'monolithTwoWay', 'shipyard', 'prison'].map(kindOf), ['mine', 'dwelling', 'dwelling', 'other', 'other', null, null, null, null, null, null, null]);
});

test('the ring leaves the way in out, and the place taken is the one that leans as asked', () => {
	const W = 40, H = 20, ring = ringOf(MINE, C); assert.strictEqual(ring.some(([x, y]) => y === 1 && x >= -2 && x <= 0), false, 'below the door is the way in'); assert.ok(ring.length >= 5);
	const scenery = c => ((c / W) | 0) < 5 || c % W < 3, share = c => leanAt(ring, c % W, (c / W) | 0, W, H, scenery);
	const list = []; for (let y = 6; y < 18; y++) for (let x = 5; x < 38; x++) list.push(y * W + x);
	const mean = want => { const g = rngOf(4); let s = 0; for (let i = 0; i < 400; i++) s += share(leanPick(list, want, { ring, W, H, scenery, fits: () => true, rng: g })); return s / 400; };
	assert.ok(mean(0.9) > mean(0) + 0.3, `${mean(0.9)} against ${mean(0)}`); assert.strictEqual(leanPick(list, 0.5, { ring, W, H, scenery, fits: () => false, rng: rngOf(2) }), undefined);
});

test('an old school map keeps the piles off its mines, a Nostalgia map lays them there, and the feel is the chance', () => {
	const n = f => { let k = 0; for (let i = 1; i <= 4000; i++) if (pilesApart(i * 104729, f)) k++; return k; };
	assert.strictEqual(n(0), 4000); assert.strictEqual(n(1), 0); assert.ok(Math.abs(n(0.4) - 2400) < 150, String(n(0.4)));
});
