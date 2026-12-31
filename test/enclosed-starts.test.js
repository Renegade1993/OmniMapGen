/**
 * enclosed-starts.test.js - S042 and S638 (the player, 2026-11-02: "I swore the only path through to the rest of the map was through another player's area"):
 * openEnclosedStarts (src/biome/biomes.js) gives every start of a free layout a way to the middle that enters no other start's zone, and says which
 * starts it could not help. No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { openEnclosedStarts, biomeEdges, middleBiome } = require('../src/biome/biomes');

// 72x72, eight players, seed 4, the zones as 11daa21 laid them out: starts 0, 2 and 5 were shut in, each beside a dead-end zone. Rows of zone (base
// 36) and run length.
const SEED4 = [
	'821 415 736|821 417 734|821 421 730|822 421 729|822 421 727 a2|88 03 811 422 724 a4|87 09 86 422 723 a5|86 011 86 421 722 a6|85 015 84 419 722 a7|',
	'85 016 84 417 79 91 71 91 711 a7|86 015 84 415 710 96 75 a11|86 016 83 413 91 710 99 73 a11|86 016 83 412 92 79 912 a12|86 017 82 412 92 79 916 a8|',
	'86 017 83 411 93 78 917 a7|86 018 82 411 99 72 917 a7|88 018 410 929 a7|88 019 49 929 a7|89 018 48 61 929 a7|89 019 47 61 928 a8|810 018 46 63 927 a8|812 017 45 64 926 a8|',
	'811 24 015 43 65 925 a9|811 29 010 42 66 925 a9|810 211 09 41 67 924 a10|810 212 09 68 923 a10|810 213 07 69 923 a10|89 216 05 69 924 a9|84 23 81 218 01 612 924 a9|',
	'82 225 612 924 a9|81 225 613 924 a9|225 614 924 a9|224 614 925 a9|223 616 924 a9|b6 217 617 923 a9|b7 215 618 31 921 a10|b8 214 618 32 920 a10|b9 212 619 32 920 a10|',
	'b11 28 620 33 921 a9|b11 27 619 36 920 a9|b12 25 51 617 39 93 32 914 a9|b13 24 52 616 315 913 a9|b16 54 615 315 913 a9|b17 54 614 315 914 a8|b18 55 69 319 913 a8|',
	'b18 56 66 322 912 a8|b18 58 327 92 31 98 a8|b18 58 333 95 a8|b18 510 334 92 a8|b18 511 c2 34 c3 325 91 a8|b18 510 c11 325 a8|b18 58 c16 323 a7|b18 57 c18 320 11 31 a7|',
	'b18 57 c19 32 c3 36 111 a6|b17 58 c25 34 113 a5|b17 58 c25 33 114 a5|b17 58 c27 31 114 a5|b17 57 c28 116 a4|b15 59 c27 117 a4|b5 54 b5 59 c27 119 a2 11|',
	'b5 55 b4 59 c27 122|b5 518 c28 121|b5 518 c29 120|b5 518 c31 118|b5 518 c32 117|b6 516 c34 116|b7 515 c33 117|b7 513 c34 118|b7 513 c34 118|b8 511 c36 117|b8 511 c37 116|',
	'b8 511 c37 116',
].join('').split('|').flatMap(r => r.split(' ').flatMap(t => new Array(Number(t.slice(1))).fill(parseInt(t[0], 36))));
const TOWNS4 = [[14,14],[57,64],[10,30],[49,49],[30,9],[20,59],[29,30],[52,7],null,null,null,null,null];
const seedsOf = towns => towns.map(t => (t ? { x: t[0], y: t[1], player: 'p' } : { x: 0, y: 0 }));

/** The starts that cannot reach the middle without entering another start's zone, by the borders alone. */
function shutIn(zone, W, H, seeds) {
	const isStart = i => !!seeds[i].player, edges = biomeEdges(zone, W, H, seeds.length);
	const mid = middleBiome(zone, W, H, null, new Set(edges.flatMap(e => [e.a, e.b])), isStart);
	return seeds.map((_, i) => i).filter(isStart).filter(s => {
		const seen = new Set([s]);
		for (const z of seen) for (const e of edges) for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) if (a === z && !isStart(b)) seen.add(b);
		return !seen.has(mid);
	});
}
/** How many pieces each zone is in. */
function pieces(zone, W) {
	const seen = new Set(), n = {};
	zone.forEach((z, c) => {
		if (seen.has(c)) return;
		n[z] = (n[z] || 0) + 1; seen.add(c);
		for (const st = [c]; st.length;) { const q = st.pop(), x = q % W; for (const m of [x ? q - 1 : -1, x < W - 1 ? q + 1 : -1, q - W, q + W]) if (m >= 0 && m < zone.length && !seen.has(m) && zone[m] === z) { seen.add(m); st.push(m); } }
	});
	return n;
}
/** A map drawn as rows of zone digits. */
const drawn = rows => ({ zone: rows.flatMap(r => [...r].map(Number)), W: rows[0].length, H: rows.length });

test('seed 4 at 72x72 with eight players: the three starts shut in are let out, no start zone is split and no town moves zone', () => {
	const zone = SEED4.slice(), seeds = seedsOf(TOWNS4), was = pieces(SEED4, 72);
	assert.strictEqual(zone.length, 72 * 72);
	assert.deepStrictEqual(shutIn(zone, 72, 72, seeds), [0, 2, 5]);
	const r = openEnclosedStarts(zone, 72, 72, seeds, null);
	assert.strictEqual(r.cut, 3);
	assert.deepStrictEqual(r.left, []);
	assert.deepStrictEqual(shutIn(zone, 72, 72, seeds), []);
	const now = pieces(zone, 72);
	TOWNS4.forEach((t, i) => { if (!t) return; assert.ok(now[i] <= was[i], `start ${i}'s zone went from ${was[i]} to ${now[i]} pieces`); assert.strictEqual(zone[t[1] * 72 + t[0]], SEED4[t[1] * 72 + t[0]]); });
	for (const m of r.moves) assert.ok(m.cells <= 0.3 * m.had, `start ${m.from} gave ${m.cells} of ${m.had} cells`);
});

test('a dead-end zone beside a start does not count as a way out, and the corridor ends in a zone that reaches the middle', () => {
	// start 0 in the corner, 2 a dead-end zone beside it, start 1 round both, 3 the rest with the middle
	const rows = Array.from({ length: 30 }, (_, y) => Array.from({ length: 30 }, (_, x) => (y < 8 && x < 8 ? 0 : y < 8 && x < 11 ? 2 : y < 14 && x < 17 ? 1 : 3)).join(''));
	const { zone, W, H } = drawn(rows), seeds = seedsOf([[3, 3], [6, 11], null, null]);
	assert.deepStrictEqual(shutIn(zone, W, H, seeds), [0]);
	const r = openEnclosedStarts(zone, W, H, seeds, null);
	assert.deepStrictEqual([r.cut, r.moved, r.left], [1, 1, []]);
	assert.strictEqual(r.moves[0].to, 3);
	assert.deepStrictEqual(shutIn(zone, W, H, seeds), []);
	assert.strictEqual(pieces(zone, W)[1], 1);
});

test('two starts shut in together: let out by two corridors where the ground allows, and named as left where it does not', () => {
	// a strip: start 0, start 1, start 2, then 3 with the middle
	const strip = H => drawn(Array.from({ length: H }, () => '0'.repeat(14) + '1'.repeat(14) + '2'.repeat(14) + '3'.repeat(48)));
	const wide = strip(24), at = y => seedsOf([[6, y], [20, y], [34, y], null]);
	assert.deepStrictEqual(shutIn(wide.zone, wide.W, wide.H, at(12)), [0, 1]);
	const r = openEnclosedStarts(wide.zone, wide.W, wide.H, at(12), null);
	assert.deepStrictEqual([r.cut, r.moved, r.left], [2, 2, []]);
	assert.deepStrictEqual(shutIn(wide.zone, wide.W, wide.H, at(12)), []);
	// five tiles high, a corridor would take the town's own tile: nothing is cut and both are named
	const low = strip(5), kept = low.zone.slice(), q = openEnclosedStarts(low.zone, low.W, low.H, at(2), null);
	assert.deepStrictEqual([q.cut, q.moved, q.left], [2, 0, [0, 1]]);
	assert.deepStrictEqual(low.zone, kept);
});

test('a map with no start shut in is left as it was', () => {
	const { zone, W, H } = drawn(Array.from({ length: 24 }, (_, y) => (y < 8 ? '0'.repeat(12) + '1'.repeat(12) : '2'.repeat(24))));
	const kept = zone.slice(), r = openEnclosedStarts(zone, W, H, seedsOf([[5, 3], [18, 3], null]), null);
	assert.deepStrictEqual([r.cut, r.moved, r.left], [0, 0, []]);
	assert.deepStrictEqual(zone, kept);
});
