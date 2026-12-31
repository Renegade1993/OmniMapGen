/**
 * river-road-parallel.test.js - S449 (K 2026-11-21: "IT CAN CROSS, BUT RUNNING UNDER IT, ACTUALLY UNDER IT AND PARALLEL WITH IT SHOULD NEVER HAPPEN"; S345 on 11-19). rivernet.js routeRivers: a river crosses a road one tile
 * at a time and never runs parallel with it. The river tiles on or within one tile of a road form groups of at most two tiles, or at most four round a crossing that holds one road tile.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { routeRivers } = require('../src/biome/rivernet');

const mulberry = a => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const W = 72, H = 72;
const near = (road, c) => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && road[v * W + u]) return true; } return false; };
// connected groups (eight ways) of river tiles that are on or within one tile of a road, and the ones that break the rule
function violations(cells, road) {
	const bad = [], seen = new Set();
	for (const c0 of cells) {
		if (!near(road, c0) || seen.has(c0)) continue;
		const q = [c0]; seen.add(c0);
		for (let i = 0; i < q.length; i++) { const c = q[i], x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && cells.has(n) && near(road, n) && !seen.has(n)) { seen.add(n); q.push(n); } } }
		const roads = q.filter(c => road[c]).length;
		if (!(roads <= 1 && q.length <= (roads ? 4 : 2))) bad.push(q.length + ' tiles, ' + roads + ' road tile(s) at (' + (c0 % W) + ',' + ((c0 / W) | 0) + ')');
	}
	return bad;
}

test('no river runs parallel with a road: groups of road-near river tiles stay at 2 (4 round a crossing)', () => {
	for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
		const road = new Uint8Array(W * H);
		for (let y = 6; y < H - 6; y++) road[y * W + 36] = 1;                 // a long straight road down the middle
		for (let x = 6; x < 36; x++) road[20 * W + x] = 1;                    // and one across the left half
		const cells = routeRivers(W, H, mulberry(seed), 0.03, { road });
		assert.deepStrictEqual(violations(cells, road), [], 'seed ' + seed);
	}
});

test('where the only open ground is a strip along the road, no river is laid (the earlier routing ran one down it, the 30 tiles of K\'s map)', () => {
	const road = new Uint8Array(W * H), open = new Uint8Array(W * H);
	for (let y = 0; y < H; y++) for (let x = 34; x <= 38; x++) open[y * W + x] = 1;
	for (let y = 6; y < H - 6; y++) road[y * W + 36] = 1;
	let earlier = 0;
	for (const seed of [1, 2, 3, 4]) {
		assert.deepStrictEqual(violations(routeRivers(W, H, mulberry(seed), 0.03, { road, open }), road), [], 'seed ' + seed);
		process.env.VMAPGEN_RIVER_PARALLEL = '0';
		try { earlier += violations(routeRivers(W, H, mulberry(seed), 0.03, { road, open }), road).length; } finally { delete process.env.VMAPGEN_RIVER_PARALLEL; }
	}
	assert.ok(earlier > 0, 'the strip case is one the earlier routing broke (the test can see the fault)');
});

test('a river neither begins nor ends beside a road, though a mountain or a lake stands there (S780, Kaylan, 2026-12-26: "one that terminates on the road dead-end style")', () => {
	const road = new Uint8Array(W * H), mountain = new Uint8Array(W * H), lake = new Uint8Array(W * H), forbid = new Uint8Array(W * H), put = (m, x, y) => { for (const c of [y * W + x, y * W + x + 1]) m[c] = forbid[c] = 1; };
	for (let x = 4; x < W - 4; x++) road[36 * W + x] = 1;
	// two rows of each: two tiles from the road, so that the tile between lies beside it, and far from it
	for (let x = 6; x < W - 8; x += 9) { put(mountain, x, 34); put(lake, x + 4, 38); put(mountain, x + 2, 12); put(lake, x, 60); put(lake, x + 5, 22); }
	const by = (m, c) => [1, -1, W, -W].some(d => m[c + d]); let ends = 0;
	for (let seed = 1; seed <= 12; seed++) {
		const cells = routeRivers(W, H, mulberry(seed), 0.03, { road, forbid, mountain, lake, open: new Uint8Array(W * H).fill(1) });
		for (const c of cells) { if ([1, -1, W, -W].filter(d => cells.has(c + d)).length > 1 || !(by(mountain, c) || by(lake, c))) continue; ends++; assert.ok(!near(road, c), `seed ${seed}: a river ends at (${c % W},${(c / W) | 0}), beside the road`); }
	}
	assert.ok(ends >= 12, `${ends} ends at a mountain or a lake`);
});

test('no river keeps two tiles from a road for five tiles (S780, the reading is rulecheck\'s R20)', () => {
	const { besides } = require('../src/rulecheck/rules'), road = new Uint8Array(W * H); let rivers = 0;
	for (const x of [12, 24, 36, 48, 60]) for (let y = 4; y < H - 4; y++) road[y * W + x] = 1;
	for (let seed = 1; seed <= 24; seed++) {
		const cells = routeRivers(W, H, mulberry(seed), 0.03, { road }), river = new Uint8Array(W * H); for (const c of cells) river[c] = 1; if (cells.size) rivers++;
		const M = { W, H, NL: 1, road, river, objs: [], inb: (x, y) => x >= 0 && y >= 0 && x < W && y < H, idx: (l, x, y) => y * W + x };
		for (const [d, run] of [[1, 3], [2, 5]]) assert.deepStrictEqual(besides(M, 0, d, run).map(p => p.length), [], `seed ${seed}, ${d} tile(s) off`);
	}
	assert.ok(rivers >= 20, `${rivers} seeds with a river`);
});

test('a water wheel\'s river keeps the same two tiles (S780, the lead, 2026-12-26: "a water wheel\'s river gets the same rule as the others")', () => {
	// a road along row 36, the wheel's pool at (20,40), a lake at (50,38); one way to it runs two tiles under the road, the other goes round by row 44
	const level = way => {
		const road = new Uint8Array(W * H), open = new Uint8Array(W * H), mountain = new Uint8Array(W * H), lake = new Uint8Array(W * H), forbid = new Uint8Array(W * H), at = (m, x, y) => { m[y * W + x] = 1; };
		for (let x = 4; x < W - 4; x++) at(road, x, 36);
		for (let x = 20; x <= 48; x++) at(open, x, 38);
		at(open, 20, 39); at(open, 20, 40);
		for (const y of [39, 40]) at(open, 48, y);
		if (way) { for (let x = 20; x <= 48; x++) at(open, x, 44); for (let y = 40; y <= 44; y++) { at(open, 20, y); at(open, 48, y); } }
		at(lake, 49, 40); at(forbid, 49, 40);
		return { road, open, mountain, lake, forbid, nodes: [[40 * W + 20]] };
	};
	const by = (road, c) => { const x = c % W, y = (c / W) | 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && road[v * W + u]) return true; } return false; };
	for (let seed = 1; seed <= 8; seed++) {
		const round = level(true), cells = routeRivers(W, H, mulberry(seed), 0.001, round);
		assert.ok(cells.has(40 * W + 20) && cells.has(40 * W + 48), `seed ${seed}: the wheel has its river to the lake`);
		assert.ok([...cells].filter(c => by(round.road, c)).length <= 4, `seed ${seed}: ${[...cells].filter(c => by(round.road, c)).length} tiles within two of the road`);
		// with the way along the road alone the wheel is named dry, and a garden takes its place (wheelswap.js)
		assert.deepStrictEqual(routeRivers(W, H, mulberry(seed), 0.001, level(false)).dryNodes, [0], `seed ${seed}: no legal way`);
	}
	// a pool with one tile beside the road and one off it: the river begins at the one off it
	const L = level(true), open = new Uint8Array(W * H).fill(1);
	for (let seed = 1; seed <= 8; seed++) {
		const cells = routeRivers(W, H, mulberry(seed), 0.001, { ...L, open, nodes: [[37 * W + 20, 38 * W + 20]] });
		assert.ok(cells.has(38 * W + 20) && !cells.has(37 * W + 20), `seed ${seed}: the river begins off the road`);
	}
});
