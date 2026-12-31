/**
 * river-wheels.test.js - one check for the three rules a water wheel's river answers to, so that a change for one cannot break another unseen (the lead, 2026-12-21: S449's rule left 13 of 90 wheels dry on Classic 144):
 *   S058 (K 2026-11-11: "we should determine if the water wheel is usually on a stream in VCMI, and make it so if so"): every wheel has a river where a legal way exists, and one without is named
 *   (cells.dryNodes), for wheelswap.js to put another building in its place (the lead, 2026-12-21: "No dry wheel and no parallel river");
 *   S449 (K 2026-11-21: "IT CAN CROSS, BUT RUNNING UNDER IT, ACTUALLY UNDER IT AND PARALLEL WITH IT SHOULD NEVER HAPPEN"): the river tiles on or beside a road stay in groups of two, four round a crossing of one road tile;
 *   S614: the river begins at the wheel (a tile of the wheel's own group), whatever stands there.
 * rivernet.js routeRivers alone, on random roads; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { routeRivers } = require('../src/biome/rivernet');

const W = 60, H = 60, at = (x, y) => y * W + x;
const mulberry = a => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const near = (road, c) => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && road[at(u, v)]) return true; } return false; };
// groups (four ways, as a river runs: the rule reads the path tile by tile, so a clear tile between two of them ends a run) of river tiles on or beside a road that break S449; the tiles within four of a wheel are its river's free first tiles and are left out
function violations(cells, road, wheels) {
	const bad = [], seen = new Set();
	const mine = new Set([...cells].filter(c => near(road, c)));
	for (const c0 of mine) {
		if (seen.has(c0)) continue;
		const q = [c0]; seen.add(c0);
		for (let i = 0; i < q.length; i++) { const x = q[i] % W, y = (q[i] / W) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy, n = at(u, v); if (u >= 0 && v >= 0 && u < W && v < H && mine.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } }
		const roads = q.filter(c => road[c]).length;
		// four at a wheel beside a road, its own tile among them, to leave it by
		if (roads > 1 || q.length > (roads || wheels.some(g => g.some(c => q.includes(c))) ? 4 : 2)) bad.push(`${q.length} tiles, ${roads} road at (${c0 % W},${(c0 / W) | 0})`);
	}
	return bad;
}
// roads and closed ground (buildings, guards' rings) as a crowded map has them: stepping lines across the level, blobs a river may not cross; a wheel beside a road and one off it
function scene(seed, lines) {
	const rng = mulberry(seed), road = new Uint8Array(W * H);
	for (let k = 0; k < lines; k++) {
		let x = 4 + ((rng() * (W - 8)) | 0), y = 4 + ((rng() * (H - 8)) | 0); const sx = rng() < 0.5 ? 1 : -1, sy = rng() < 0.5 ? 1 : -1;
		for (let i = 0; i < 45 && x > 2 && y > 2 && x < W - 3 && y < H - 3; i++) { road[at(x, y)] = 1; if (rng() < 0.55) x += sx; else y += sy; }
	}
	const forbid = new Uint8Array(W * H);
	for (let k = 0; k < 95; k++) { const bx = (rng() * W) | 0, by = (rng() * H) | 0, w = 1 + ((rng() * 5) | 0), h = 1 + ((rng() * 5) | 0); for (let y = by; y < Math.min(H, by + h); y++) for (let x = bx; x < Math.min(W, bx + w); x++) if (!road[at(x, y)]) forbid[at(x, y)] = 1; }
	const wheels = [];
	for (let tries = 0; wheels.length < 2 && tries < 4000; tries++) {
		const x = 8 + ((rng() * (W - 16)) | 0), y = 8 + ((rng() * (H - 16)) | 0), g = [at(x, y), at(x + 1, y), at(x, y + 1)];
		if (g.some(c => road[c] || forbid[c]) || (wheels.length === 0) !== near(road, g[0]) || wheels.some(o => Math.abs(o[0] % W - x) + Math.abs(((o[0] / W) | 0) - y) < 12)) continue;
		wheels.push(g);
	}
	return { road, forbid, wheels };
}

// 60 layouts of two wheels: the dry ones; S449 and S614 are asserted on the way
function run(lines) {
	const dry = [];
	for (let seed = 1; seed <= 60; seed++) {
		const { road, forbid, wheels } = scene(seed, lines), cells = routeRivers(W, H, mulberry(seed * 7), 0.004, { road, forbid, nodes: wheels });
		assert.strictEqual(wheels.length, 2, `seed ${seed}: two wheels stand`);
		assert.deepStrictEqual(violations(cells, road, wheels), [], `seed ${seed}`);
		wheels.forEach((g, i) => { if (!g.some(c => cells.has(c))) dry.push(`seed ${seed} wheel ${i}`); assert.strictEqual(cells.dryNodes.includes(i), !g.some(c => cells.has(c)), `seed ${seed} wheel ${i}: named as dry when it is`); });
	}
	return dry;
}

test('S058, S449, S614: on 60 road layouts the wheels have their river, it begins at the wheel, and none runs beside a road', () => { const d = run(9); assert.ok(d.length <= 3, d.join(', ')); });

// thirteen roads: 5 of 120 have no legal way since the wheel's own first tiles count too (2026-12-21; 3 when they did not), and 8 since a wheel's river keeps two tiles off a road as every river does (S780, 2026-12-26; 3 with nine roads, 1 before; none of them has a way when the search is let loose either); generate.js puts another building there
test('the same with thirteen roads: at most 8 of 120 wheels without a legal way', () => { const d = run(13); assert.ok(d.length <= 8, d.join(', ')); });

test('a wheel whose cheapest way runs down the side of a road takes a dearer legal one', () => {
	// open ground is a lane beside the road (cheap: straight to the edge) and a second lane, longer, three tiles off it; scenery (under) makes the second one dear
	const road = new Uint8Array(W * H), open = new Uint8Array(W * H), under = new Uint8Array(W * H);
	for (let y = 0; y < H; y++) { road[at(20, y)] = y > 1 ? 1 : 0; open[at(21, y)] = open[at(20, y)] = 1; }
	for (let x = 21; x <= 30; x++) open[at(x, 40)] = 1;
	for (let y = 0; y <= 40; y++) { open[at(30, y)] = 1; under[at(30, y)] = y > 0 ? 1 : 0; }
	const wheel = [at(21, 40)], cells = routeRivers(W, H, mulberry(3), 0.004, { road, open, under, nodes: [wheel] });
	assert.ok(cells.has(wheel[0]), 'the wheel has its river');
	assert.ok(cells.has(at(30, 10)), 'by the lane off the road');
	assert.deepStrictEqual(violations(cells, road, [wheel]), []);
});

test('no legal way at all: the wheel stays dry and nothing is laid beside the road', () => {
	const road = new Uint8Array(W * H), open = new Uint8Array(W * H);
	for (let y = 0; y < H; y++) { road[at(20, y)] = 1; open[at(21, y)] = open[at(20, y)] = 1; }
	const wheel = [at(21, 30)], cells = routeRivers(W, H, mulberry(3), 0.004, { road, open, nodes: [wheel] });
	assert.ok(!cells.has(wheel[0]));
	assert.deepStrictEqual(violations(cells, road, [wheel]), []);
});
