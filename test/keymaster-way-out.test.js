/**
 * keymaster-way-out.test.js - S638 and S042 (K, 2026-11-02: "I swore the only path through to the rest of the map was through another player's area"): a
 * keymaster area (src/biome/keymaster.js) is never put on the only way out of a start that enters no other start's zone. No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { addKeymasterPockets } = require('../src/biome/keymaster');

const W = 48, H = 40;
const TOWN = { animation: 'AVTOWN', editorAnimation: '', mask: ['VBBBV', 'BBBBB', 'BBABB'], visitableFrom: ['---', '+-+', '+++'] };

/**
 * Start 0 top left, start 1 top right, zone 2 under start 0 (the only zone of an area's size), zone 3 the rest with the middle of the map. Walls between
 * them with one-tile doors: 0 to 1, 0 to 2, 2 to 3, 1 to 3; `own` adds one from start 0 to zone 3.
 */
function map(own) {
	const zone = new Int32Array(W * H), openMask = new Uint8Array(W * H).fill(1);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
		const c = y * W + x;
		zone[c] = y <= 13 ? (x <= 23 ? 0 : 1) : y <= 27 && x <= 23 ? 2 : 3;
		if (y === 13 || (x === 23 && y < 27) || (y === 27 && x <= 23)) openMask[c] = 0;
	}
	for (const [x, y] of [[23, 6], [10, 13], [10, 27], [36, 13], ...(own ? [[23, 13]] : [])]) openMask[y * W + x] = 1;
	const objects = [[12, 5], [38, 5]].map(([x, y]) => ({ l: 0, x, y, type: 'randomTown', subtype: 'object', template: TOWN }));
	let s = 7;
	const rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
	return { objects, plans: [{ zone, classes: ['player', 'player', 'standard', 'standard'], openMask, p: {}, roadCells: new Set() }], W, H, starts: [{ x: 12, y: 5 }, { x: 38, y: 5 }], rng, count: 1 };
}

test('an area that would leave a start no way but through another start\'s zone is not made, and the log says why', () => {
	const m = map(false), line = addKeymasterPockets(m);
	assert.match(line, /found no place .*"shutsIn":1/);
	assert.strictEqual(m.objects.length, 2, 'nothing was put on the map');
});

test('an area is not made when shutting it leaves a start under half of the open ground that is no other start\'s', () => {
	// start 0 with a door of its own to zone 3, the starts' zones cut to rows 4 to 12 and zone 3 to a strip round the middle: with zone 2 shut a start has 284 of 583 tiles
	const m = map(true), { zone, openMask } = m.plans[0];
	for (let c = 0; c < W * H; c++) { const x = c % W, y = (c / W) | 0; if (zone[c] < 2 ? y < 4 : zone[c] === 3 && (y > 24 || x > 30)) openMask[c] = 0; }
	for (const [x, y, o] of [[10, 27, 0], [36, 13, 0], [28, 13, 1], [23, 20, 1]]) openMask[y * W + x] = o;
	const line = addKeymasterPockets(m);
	assert.match(line, /found no place .*"half":1/);
	assert.strictEqual(m.objects.length, 2, 'nothing was put on the map');
});

test('with a way of its own to the middle the same start keeps the area beside it', () => {
	const m = map(true), line = addKeymasterPockets(m);
	assert.match(line, /pocket zone 2 .* shut by \d+ border guard/);
	const tent = m.objects.find(o => o.type === 'keymasterTent');
	assert.strictEqual(m.plans[0].zone[tent.y * W + tent.x], 3);
});

test('the tent never takes the last way in to a building', () => {
	// two places for the tent, every other tile a road: at (30,20) its body lies on the one tile the bank at (31,19) is entered from
	const free = (x, y) => (x >= 28 && x <= 30 && y >= 19 && y <= 21) || (x >= 36 && x <= 38 && y >= 30 && y <= 32), spots = new Set();
	for (let seed = 1; seed <= 20; seed++) {
		const m = map(true); let s = seed * 7919; m.rng = () => { s = (s * 48271) % 2147483647; return s / 2147483647; };
		for (let c = 0; c < W * H; c++) if (!free(c % W, (c / W) | 0)) m.plans[0].roadCells.add(c);
		m.objects.push({ l: 0, x: 31, y: 19, type: 'creatureBank', subtype: 'object', template: { animation: 'b', mask: ['A'], visitableFrom: ['---', '---', '+++'] } }, ...[[31, 20], [32, 20]].map(([x, y]) => ({ l: 0, x, y, type: 'rock', subtype: 'object', template: { animation: 'r', mask: ['B'] } })));
		addKeymasterPockets(m); const t = m.objects.find(o => o.type === 'keymasterTent'); assert.ok(t, `seed ${seed}: the area is made`); spots.add(t.x + ',' + t.y);
	}
	assert.deepStrictEqual([...spots], ['38,31']);
});
