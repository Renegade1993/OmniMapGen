/**
 * start-half.test.js - S638 (the player, 2026-11-02: "I swore the only path through to the rest of the map was through another player's area"): every start of a free
 * layout reaches at least half of the ground that is no start's without entering another start's zone (startExits, src/biome/biomes.js). No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { startExits, biomeEdges } = require('../src/biome/biomes');

// 72x72, six players, seed 4 at d2400a4, as startExits is given it: rows of zone (base 36) and run length, the chosen links, the portal pairs. Every start had a
// way to the middle, and three of them reached under half of the ground: zone 10, the largest, opened to two starts only.
const SEED4 = [
	'622 013 437|621 014 437|619 016 437|618 017 437|617 018 437|616 019 437|612 023 437|612 024 436|612 025 434 81|613 025 430 84|614 025 421 32 46 84|614 026 33 415 36 44 84|',
	'615 025 35 47 32 43 39 42 84|616 025 31 02 32 44 316 86|618 026 33 42 315 88|619 025 316 812|619 024 317 812|620 022 318 812|621 019 321 811|621 018 323 810|',
	'615 24 62 211 04 73 323 810|614 219 75 324 810|614 219 75 324 810|612 221 74 325 810|68 225 74 325 810|67 226 76 323 810|65 228 76 322 811|232 77 321 812|232 77 321 812|',
	'231 79 319 813|230 711 316 815|229 713 313 84 72 811|93 226 713 312 72 82 73 811|98 220 51 715 39 78 811|98 219 53 730 812|98 218 57 726 813|99 21 94 211 91 58 725 813|',
	'917 25 94 59 725 812|916 24 96 59 726 811|926 59 727 810|925 510 727 810|924 511 a2 725 810|922 514 a5 721 810|922 515 a6 717 812|921 517 a6 714 13 811|',
	'920 517 a10 77 18 810|919 518 a11 75 19 810|918 517 a13 74 110 810|917 517 a15 72 112 89|917 515 a19 112 89|917 513 a20 114 88|917 511 a21 117 86|916 511 a21 118 86|',
	'915 511 a22 119 85|914 511 a24 118 85|913 511 a26 118 84|913 510 a27 119 83|913 510 a27 120 82|914 59 a28 120 81|915 58 a30 119|915 58 a31 118|914 58 a33 117|',
	'913 59 a35 115|912 59 a37 114|99 511 a38 114|99 511 a38 114|99 511 a39 113|99 510 a40 18 a2 11 a2|99 510 a40 18 a5|910 58 a42 16 a6|910 58 a43 15 a6|913 53 a56',
].join('').split('|').flatMap(r => r.split(' ').flatMap(t => new Array(Number(t.slice(1))).fill(parseInt(t[0], 36))));
const LINKS4 = [[6,"portal"],[4,"openNoRoad"],[400008,"openNoRoad"],[300004,"openRoad"],[3,"openRoad"],[300008,"blocked"],[200006,"blocked"],[2,"openRoad"],[7,"blocked"],[300007,"openNoRoad"],[200007,"portal"],[700008,"openNoRoad"],[200009,"portal"],[200005,"openRoad"],[500007,"blocked"],[500009,"blocked"],[700010,"blocked"],[500010,"blocked"],[100007,"blocked"],[100008,"portal"],[100010,"openNoRoad"]];
const PAIRS4 = [];
const SEEDS4 = [[16,8,1],[57,56,1],[12,30,1],[52,21,1],[51,7,1],[21,58,1],[2,6,0],[54,40,0],[66,39,0],[8,52,0],[35,67,0]];

/** The share of the ground that is no start's each start reaches over the open links and the pairs, out of every other start's zone. */
function shares(zone, out, pairs, isStart, n) {
	const size = new Array(n).fill(0); for (const z of zone) size[z]++;
	const adj = new Map(), add = (a, b) => { for (const [u, v] of [[a, b], [b, a]]) { if (!adj.has(u)) adj.set(u, []); adj.get(u).push(v); } };
	for (const [k, kind] of out) if (/^open|portal/.test(kind)) add(Math.floor(k / 100000), k % 100000);
	for (const [a, b] of pairs) add(a, b);
	const all = size.reduce((t, v, i) => t + (isStart(i) ? 0 : v), 0), res = {};
	for (let s = 0; s < n; s++) {
		if (!isStart(s)) continue;
		const seen = new Set([s]);
		for (const z of seen) for (const m of adj.get(z) || []) if (!isStart(m)) seen.add(m);
		res[s] = [...seen].reduce((t, z) => t + (z === s ? 0 : size[z]), 0) / all;
	}
	return res;
}

function run(zone, W, H, seeds, links, pairs) {
	const isStart = i => !!seeds[i].player, out = new Map(links), left = pairs.map(p => p.slice());
	startExits(out, biomeEdges(zone, W, H, seeds.length), seeds, left, { seeds, W, H, zone, water: null }, isStart);
	return { out, share: shares(zone, out, left, isStart, seeds.length), isStart };
}

test('seed 4 at 72x72 with six players: every start reaches half of the neutral ground, and no border of another start is opened for it', () => {
	const seeds = SEEDS4.map(([x, y, p]) => ({ x, y, player: p ? 'p' : null }));
	const { out, share } = run(SEED4, 72, 72, seeds, LINKS4, PAIRS4);
	for (const [s, v] of Object.entries(share)) assert.ok(v >= 0.5, `start ${s} reaches ${(100 * v).toFixed(0)} percent`);
	assert.strictEqual(out.get(7 * 100000 + 10), 'openRoad', 'the middle opens to the largest zone');
});

test('neutral ground that only another start touches is left, and the log names the start', () => {
	// three bands: start 0 with the small middle 2, start 1 across the whole width, and the large zone 3 behind it
	const W = 30, H = 30, zone = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) zone.push(y < 8 ? (x < 15 ? 0 : 2) : y < 14 ? 1 : 3);
	const seeds = [[5, 4, 1], [15, 11, 1], [22, 4, 0], [15, 22, 0]].map(([x, y, p]) => ({ x, y, player: p ? 'p' : null }));
	const { out } = run(zone, W, H, seeds, [[2, 'openRoad'], [100002, 'openRoad'], [100003, 'openRoad'], [1, 'blocked']], []);
	assert.match(out.startExitLog, /start 0 LEFT at \d+ percent of the neutral ground/);
	assert.strictEqual(out.get(1), 'blocked', 'the border between the two starts stays shut');
});
