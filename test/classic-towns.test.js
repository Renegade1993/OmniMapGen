/**
 * classic-towns.test.js - S676 step 3: a Classic map draws its neutral towns from the originals' own counts (src/rmg/classicTowns.js), and shares them out over the
 * zones that are no start's. No map is generated here; neutral-town-slider.test.js makes them.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawTowns, townsAStart, townZones, ORIGINALS } = require('../src/rmg/classicTowns');
const { xorshift: raw } = require('../src/wfc/solver');
// small seeds in a row give alike first draws; the generator's own stream is long past them
const xorshift = s => { const r = raw(Math.imul(s, 0x9e3779b1) >>> 0 || 1); for (let i = 0; i < 9; i++) r(); return r; };

const many = (o, N = 2000) => Array.from({ length: N }, (_, i) => drawTowns({ seed: String(i + 1), ...o }));
const at = (v, q) => v.slice().sort((a, b) => a - b)[Math.floor(q * v.length)];

test('the counts span the originals: none to about three a start at 72x72, and at least half as wide as theirs at every size', () => {
	const wide = at(ORIGINALS, 0.9) - at(ORIGINALS, 0.1);
	for (const W of [72, 108, 144]) {
		const v = many({ players: 4, land: W * W }).map(r => (r.above + r.below) / 4);
		assert.ok(at(v, 0.9) - at(v, 0.1) >= 0.5 * wide, `${W}: ${at(v, 0.1)} to ${at(v, 0.9)}`);
		assert.ok(v.some(x => x === 0), `${W}: some maps have none`);
	}
	const v72 = many({ players: 4, land: 72 * 72 }).map(r => r.above / 4);
	assert.ok(at(v72, 0.5) >= 0.25 && at(v72, 0.5) <= 0.5, `median at 72 ${at(v72, 0.5)}`);
	assert.ok(Math.max(...v72) >= 2.5, `most at 72 ${Math.max(...v72)}`);
});

test('more land a start, more towns; never outside the originals', () => {
	const mean = land => { let s = 0; for (let u = 0; u <= 1; u += 0.01) s += townsAStart(u, land); return s; };
	assert.ok(mean(324) < mean(1296) && mean(1296) < mean(2916) && mean(2916) < mean(5184));
	for (const land of [100, 1296, 60000]) { assert.strictEqual(townsAStart(0, land), 0); assert.strictEqual(townsAStart(1, land), 3); }
});

test('two levels: about a quarter stand below; one level: none', () => {
	const v = many({ players: 6, land: 2 * 108 * 108, levels: 2 }), below = v.reduce((a, r) => a + r.below, 0), all = v.reduce((a, r) => a + r.above + r.below, 0);
	assert.ok(Math.abs(below / all - 0.25) < 0.04, `${(below / all).toFixed(2)}`);
	assert.ok(many({ players: 6, land: 108 * 108 }, 200).every(r => r.below === 0));
});

test('the slider is law: 0 gives none, and each step up gives no map fewer and every map more in the end', () => {
	for (let seed = 1; seed <= 200; seed++) {
		const n = [0, 0.5, 1, 2, 5].map(scale => { const r = drawTowns({ seed, players: 4, land: 5184, scale }); return r.above + r.below; });
		assert.strictEqual(n[0], 0);
		for (let i = 1; i < n.length; i++) assert.ok(n[i] >= n[i - 1], `seed ${seed}: ${n.join(' ')}`);
		assert.ok(n[4] > n[2], `seed ${seed}: ${n.join(' ')}`);
	}
});

test('zones: one town each before any has two, no more than its ground takes, and not always the middle zone', () => {
	const starts = [{ x: 10, y: 10 }, { x: 62, y: 62 }];
	const zones = [{ id: 5, x: 36, y: 36, cells: 1000 }, { id: 6, x: 60, y: 12, cells: 900 }, { id: 7, x: 12, y: 60, cells: 300 }];
	let middle = 0;
	for (let s = 1; s <= 200; s++) {
		assert.deepStrictEqual(townZones({ count: 3, zones, starts, rng: xorshift(s) }).sort(), [5, 6, 7]);
		const five = townZones({ count: 9, zones, starts, rng: xorshift(s) });
		assert.strictEqual(five.length, 5, 'zones of 1000 and 900 tiles take two, the one of 300 one');
		if (townZones({ count: 1, zones: [zones[0], { ...zones[1], x: 50 }], starts, rng: xorshift(s) })[0] === 5) middle++;
	}
	assert.ok(middle > 100 && middle < 200, `the middle on ${middle} of 200`);
	assert.deepStrictEqual(townZones({ count: 0, zones, starts, rng: xorshift(1) }), []);
	assert.deepStrictEqual(townZones({ count: 2, zones: [], starts, rng: xorshift(1) }), []);
});
