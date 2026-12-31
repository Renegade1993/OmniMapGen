/**
 * river-delta.test.js - a river meets the sea only where its delta fits, and comes to it from the land side (S060; the player, 2026-11-02: "still have this issue of streams incorrectly interfacing with the beach").
 * riverdelta.js and rivernet.js on levels drawn here; no map is generated. The pictures' names are the engine's (RiverPlacer.cpp).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { findMouths, deltaName, PATTERNS } = require('../src/biome/riverdelta');
const { routeRivers } = require('../src/biome/rivernet');

const rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const W = 60, H = 60, N = W * H, at = (x, y) => y * W + x;

// an island in a sea, its coast stepped so that straight stretches lie on all four sides
const island = () => { const water = new Uint8Array(N); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (x < 10 || y < 10 || x > 49 || y > 49) water[at(x, y)] = 1; return water; };
const mouthsOf = (water, more = {}) => findMouths(W, H, { water: c => !!water[c], ground: c => !water[c], kind: () => 'clrdelt', rng: rngOf(9), ...more });

test('places are found on all four coasts, dry behind and wet before, and none touches another', () => {
	const water = island(), M = mouthsOf(water), arts = new Set(M.map(m => m.art)), seen = new Set();
	assert.deepStrictEqual([...arts].sort(), ['clrdelt1', 'clrdelt2', 'clrdelt3', 'clrdelt4'], 'one side has none (the old code could not place the west one)');
	for (const m of M) {
		assert.ok(!water[m.entry] && !water[m.from]);
		const drawn = []; for (let dy = -2; dy <= 0; dy++) for (let dx = -2; dx <= 0; dx++) drawn.push(at(m.x + dx, m.y + dy));
		assert.strictEqual(drawn.filter(c => water[c]).length, 3, `${m.art} at (${m.x},${m.y}) lies on ${drawn.filter(c => water[c]).length} water tiles`);
		assert.ok(!drawn.includes(m.entry), 'the river\'s last tile lies under the picture');
		for (const c of [m.entry, ...m.shut]) { assert.ok(!seen.has(c), 'two places overlap'); seen.add(c); }
	}
});

test('a ground whose river has no delta, or whose picture is not there, gets no place', () => {
	const water = island();
	assert.strictEqual(mouthsOf(water, { kind: () => null }).length, 0);
	assert.strictEqual(mouthsOf(water, { has: () => false }).length, 0);
	const half = mouthsOf(water, { kind: c => (c % W < 30 ? 'icedelt' : null) }); assert.ok(half.length && half.every(m => m.entry % W < 30));
});

test('the ice and mud pictures are turned as the engine turns them', () => {
	assert.deepStrictEqual([0, 1, 2, 3].map(t => deltaName('icedelt', t)), ['icedelt2', 'icedelt3', 'icedelt4', 'icedelt1']);
	assert.deepStrictEqual([0, 1, 2, 3].map(t => deltaName('muddelt', t)), ['muddelt4', 'muddelt3', 'muddelt1', 'muddelt2']);
	assert.deepStrictEqual([0, 1, 2, 3].map(t => deltaName('mod/clrdelt', t)), ['mod/clrdelt1', 'mod/clrdelt2', 'mod/clrdelt3', 'mod/clrdelt4']);
	for (const P of PATTERNS) assert.deepStrictEqual([P.length, P.filter(k => k === 1).length, P.filter(k => k >= 5).length], [25, 1, 1]);
});

test('40 networks: every river end at the sea is a mouth taken from behind, no river runs over a place\'s other tiles, and rivers do reach the sea', () => {
	const water = island(), mountain = new Uint8Array(N), lake = new Uint8Array(N), forbid = new Uint8Array(N); let reached = 0, laid = 0;
	// four mountains inland and one on the beach, where no river may begin
	for (const [x, y] of [[20, 20], [38, 22], [24, 38], [40, 40], [11, 30]]) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 3; dx++) { mountain[at(x + dx, y + dy)] = 1; forbid[at(x + dx, y + dy)] = 1; }
	for (let s = 1; s <= 40; s++) {
		const mouths = findMouths(W, H, { water: c => !!water[c], ground: c => !water[c] && !forbid[c], kind: () => 'clrdelt', rng: rngOf(s * 31) }), cells = routeRivers(W, H, rngOf(s * 7919), 0.03, { water, forbid, mountain, lake, mouths }), shut = new Set(mouths.flatMap(m => m.shut)), took = new Set(cells.mouths.map(m => m.entry));
		laid += cells.size; reached += took.size;
		for (const c of cells) {
			assert.ok(!shut.has(c) && !water[c], `seed ${s}: a river on a shut tile`);
			const x = c % W, y = (c / W) | 0, nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => at(x + dx, y + dy)), arms = nb.filter(n => cells.has(n));
			let beach = false; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (water[at(x + dx, y + dy)]) beach = true;
			if (arms.length === 1 && beach && !took.has(c)) assert.fail(`seed ${s}: a river ends on the beach at (${x},${y}) with no delta`);
			if (took.has(c)) assert.deepStrictEqual(arms, [cells.mouths.find(m => m.entry === c).from], `seed ${s}: the mouth is entered from the side`);
		}
	}
	assert.ok(laid > 0 && reached >= 20, `${reached} rivers reached the sea on 40 levels`);
});

test('a wheel beside the sea with no place for a delta near is led to a lake or a mountain, not to the beach', () => {
	const water = island(), lake = new Uint8Array(N), mountain = new Uint8Array(N), forbid = new Uint8Array(N); for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 3; dx++) { lake[at(24 + dx, 20 + dy)] = 1; forbid[at(24 + dx, 20 + dy)] = 1; }
	const cells = routeRivers(W, H, rngOf(5), 0.005, { water, forbid, mountain, lake, mouths: [], nodes: [[at(12, 20)]] });
	assert.deepStrictEqual(cells.dryNodes, []); assert.strictEqual(cells.mouths.length, 0);
	assert.ok([...cells].some(c => [1, -1, W, -W].some(d => lake[c + d])), 'the wheel\'s river does not reach the lake');
	// and one that can reach nothing is named, so that generate.js puts another building there: never dry (S058)
	const none = routeRivers(W, H, rngOf(5), 0.005, { water, forbid: new Uint8Array(N), mountain, lake: new Uint8Array(N), mouths: [], nodes: [[at(12, 20)]] });
	assert.deepStrictEqual(none.dryNodes, [0]);
});
