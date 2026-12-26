/**
 * lead-ground.test.js - S676 step 5: on an Open Country map one terrain takes the share of the land the map drew (src/biome/leadground.js). No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { leadGround, drawGround, ORIGINALS, NOSTALGIA, GROUNDS } = require('../src/biome/leadground');

// 12 x 12 in nine areas of 16 tiles, 0 1 2 / 3 4 5 / 6 7 8
const W = 12, zone = Array.from({ length: W * W }, (_, c) => ((((c / W) | 0) / 4) | 0) * 3 + (((c % W) / 4) | 0));
const run = (terrain, want, fixed = [], ground = null) => { const t = terrain.slice(); return { t, r: leadGround({ zone, W, H: W, count: 9, terrain: t, fixed: new Set(fixed), want, ground }) }; };
const own = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];

test('areas that touch join until the patch is as large as drawn', () => {
	for (const want of [0.25, 0.45, 0.7, 1]) {
		const { t, r } = run(own, want);
		assert.ok(Math.abs(r.after - want) <= 0.5 / 9 + 1e-9, `${want}: ${r.after}`);
		assert.strictEqual(t.filter(x => x === r.ground).length, Math.round(r.after * 9), 'all of the leading terrain is one patch');
	}
});

test('a settled start keeps its terrain, and the map falls short of the draw', () => {
	const { t, r } = run(own, 1, [0, 2, 6, 8]);
	assert.deepStrictEqual([t[0], t[2], t[6], t[8]], ['a', 'c', 'g', 'i']);
	assert.ok(Math.abs(r.after - 5 / 9) < 1e-9);
	assert.ok(r.zones.every(z => ![0, 2, 6, 8].includes(z)));
});

test('a patch that is large enough stays, and so does every other area', () => {
	const { t, r } = run(['a', 'a', 'a', 'a', 'e', 'f', 'g', 'h', 'i'], 0.4);
	assert.strictEqual(r.ground, null);
	assert.deepStrictEqual(t, ['a', 'a', 'a', 'a', 'e', 'f', 'g', 'h', 'i']);
});

test('areas already on the leading terrain beyond a joined one count with it', () => {
	const { r } = run(['a', 'b', 'a', 'd', 'e', 'f', 'g', 'h', 'i'], 3 / 9);
	assert.ok(r.after <= 3 / 9 + 1e-9 && r.after >= 2 / 9, `${r.after}`);
});

test('a ground that was drawn leads, also where the areas had a large patch of another; settled starts still keep theirs', () => {
	const { t, r } = run(['a', 'a', 'a', 'a', 'a', 'f', 'g', 'h', 'i'], 0.55, [0], 'z');
	assert.strictEqual(r.ground, 'z');
	assert.strictEqual(t[0], 'a');
	assert.strictEqual(t.filter(x => x === 'z').length, 5);
});

const draws = (feel, N = 2000) => Array.from({ length: N }, (_, i) => drawGround(i + 1, feel));
const at = (v, q) => v.map(d => d.want).sort((a, b) => a - b)[Math.floor(q * v.length)];

test('an old-school map draws the originals\' shares and grounds', () => {
	const v = draws(0), n = {};
	assert.ok(at(v, 0.1) < 0.25 && at(v, 0.5) > 0.35 && at(v, 0.5) < 0.5 && at(v, 0.9) > 0.7, `${at(v, 0.1)} ${at(v, 0.5)} ${at(v, 0.9)}`);
	assert.ok(at(v, 0) >= ORIGINALS[0]);
	for (const d of v) { n[d.grounds[0]] = (n[d.grounds[0]] || 0) + 1; assert.strictEqual(d.grounds.length, 7); }
	for (const [g, w] of Object.entries(GROUNDS)) assert.ok(Math.abs(n[g] / v.length - w / 28) < 0.04, `${g}: ${n[g]}`);
});

test('a Nostalgia map draws Nostalgia\'s shares and keeps its areas\' own ground; a map between draws from both lists', () => {
	for (const d of draws(1, 200)) { assert.strictEqual(d.grounds, null); assert.ok(d.want >= NOSTALGIA[0] && d.want <= NOSTALGIA[15]); }
	const half = draws(0.5).filter(d => d.from === 'Nostalgia').length / 2000;
	assert.ok(Math.abs(half - 0.5) < 0.05, `${half}`);
});
