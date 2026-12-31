/** start-lands.test.js - a start's land lies round its castle (S881, plan.js landLie, thinStart): of the layouts drawn that keep as many links, one with a start on a land curled round its neighbour, the castle on its edge, is seldom kept. No map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { beatsLayout, landLie, thinStart } = require('../src/biome/plan');
const W = 72, H = 72;
const drawn = keep => { const z = new Int32Array(W * H).fill(1); for (let c = 0; c < W * H; c++) if (keep(c % W, (c / W) | 0)) z[c] = 0; return z; };

test('a round land is no thin one; a strip, and a land bent round another, are', () => {
	const lacks = (keep, due) => thinStart(landLie(drawn(keep), W, H, 0, due)); assert.strictEqual(lacks((x, y) => Math.hypot(x - 30, y - 30) <= 14), 0); assert.strictEqual(lacks((x, y) => x < 24 && y < 26), 0, 'a corner of the map');
	assert.ok(lacks((x, y) => x < 6 && y < 70) > 0.2); assert.ok(lacks((x, y) => { const d = Math.hypot(x - 30, y - 30); return d <= 20 && d >= 12 && x < 38; }) > 0.3); assert.ok(lacks((x, y) => Math.hypot(x - 30, y - 30) <= 10, 616) > 0.1, 'half of what is due');
});

test('a layout whose starts lack less of their land is taken where lands, sizes and links are the same, never for a link', () => {
	const lie = keep => thinStart(landLie(drawn(keep), W, H, 0)), round = lie((x, y) => x < 24 && y < 26), strip = lie((x, y) => x < 6 && y < 70), of = (err, thin, more = {}) => ({ lost: 0, startStarved: 0, chainMissing: 0, starved: 0, missing: 0, shapeErr: err + thin, ...more });
	assert.ok(beatsLayout(of(0.24, round), of(0.16, strip), false)); assert.ok(!beatsLayout(of(0.16, strip), of(0.24, round), false)); assert.ok(beatsLayout(of(0.16, round), of(0.24, round), false), 'both round: the sizes decide, as before');
	for (const k of ['lost', 'starved', 'missing']) assert.ok(!beatsLayout(of(0.1, round, { [k]: 1 }), of(0.3, strip), false), k); for (const k of ['startStarved', 'chainMissing']) assert.ok(!beatsLayout(of(0.1, round, { [k]: 1 }), of(0.3, strip), true), k);
});
