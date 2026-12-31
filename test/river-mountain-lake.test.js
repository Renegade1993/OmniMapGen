/**
 * river-mountain-lake.test.js - a river runs from a mountain to a lake (S679; the player, 2026-10-12: "strange creek beginning and ends", 2026-10-07: "instances of these creeks running
 * through objects and dead-ending out in the open"). Router level: 40 random grids of mountains, lakes, trees and buildings; every river end lies beside a mountain or a lake, at
 * the sea, or on the map's edge, no river tile lies on a mountain, a lake or a building, and at most a quarter of the ends are on the edge.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { routeRivers, riverGround } = require('../src/biome/rivernet');

const W = 72, H = 72, N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const piece = (type, x, y, w, h, visited = false) => ({ type, x, y, l: 0, template: { mask: Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => (visited && r === h - 1 && c === w - 1 ? 'A' : 'B')).join('')), visitableFrom: ['+++', '+-+', '+++'] } });

function field(seed, { lakes = 14 } = {}) {
	const rng = rngOf(seed * 7919), objects = [];
	const drop = (type, n, w, h, v) => { for (let k = 0; k < n; k++) objects.push(piece(type, w + ((rng() * (W - w)) | 0), h + ((rng() * (H - h)) | 0), w, h, v)); };
	drop('mountain', 30, 3, 2); drop('lake', lakes, 3, 2); drop('oakTrees', 40, 2, 1); drop('creatureBank', 25, 2, 2, true);
	return { rng, objects };
}
const beside = (m, c) => { const x = c % W, y = (c / W) | 0; return N4.some(([dx, dy]) => x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && m[(y + dy) * W + x + dx]); };
const endsOf = cells => [...cells].filter(c => { const x = c % W, y = (c / W) | 0; return N4.filter(([dx, dy]) => x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && cells.has((y + dy) * W + x + dx)).length === 1; });
const onEdge = c => { const x = c % W, y = (c / W) | 0; return x === 0 || y === 0 || x === W - 1 || y === H - 1; };

test('40 fields: rivers are laid, every end is beside a mountain or a lake or on the edge, none on a mountain, a lake or a building', () => {
	let ends = 0, edge = 0, dryMaps = 0; const bad = [];
	for (let s = 1; s <= 40; s++) {
		const { rng, objects } = field(s), on = riverGround(objects, 0, W, H, null), cells = routeRivers(W, H, rng, 0.018, on);
		if (!cells.size) dryMaps++;
		for (const c of cells) if (on.mountain[c] || on.lake[c] || on.forbid[c]) bad.push(`field ${s} (${c % W},${(c / W) | 0}) on an object`);
		for (const c of endsOf(cells)) {
			ends++;
			if (beside(on.mountain, c) || beside(on.lake, c)) continue;
			if (onEdge(c)) edge++; else bad.push(`field ${s} end (${c % W},${(c / W) | 0}) at nothing`);
		}
	}
	assert.deepStrictEqual(bad, []);
	assert.strictEqual(dryMaps, 0);
	assert.ok(edge <= ends / 4, `${edge} of ${ends} ends on the map's edge`);
});

test('a map with mountains and no lake: a river ends at the sea, or on the edge where there is none', () => {
	const { rng, objects } = field(5, { lakes: 0 }), on = riverGround(objects, 0, W, H, null);
	const dry = routeRivers(W, H, rng, 0.018, on);
	assert.ok(dry.size > 0, 'rivers from the mountains to the edge');
	const water = new Uint8Array(W * H); for (let c = 0; c < 10 * W; c++) water[c] = 1;
	const { rng: r2, objects: o2 } = field(6, { lakes: 0 }), o = riverGround(o2, 0, W, H, null), wet = routeRivers(W, H, r2, 0.018, { ...o, water });
	assert.ok(wet.size > 0);
	const open = endsOf(wet).filter(c => !beside(water, c) && !beside(o.mountain, c));
	assert.deepStrictEqual(open.map(c => `${c % W},${(c / W) | 0}`), []);
});

test('no closed ring: no 2x2 block of river tiles on 40 fields, and two rivers do not add up beside a road', () => {
	const rings = [], long = [];
	for (let s = 1; s <= 40; s++) {
		const { rng, objects } = field(s), road = new Uint8Array(W * H);
		for (const y of [18, 40, 58]) for (let x = 0; x < W; x++) road[y * W + x] = 1;
		const on = riverGround(objects, 0, W, H, road), cells = routeRivers(W, H, rng, 0.03, { ...on, road }), near = c => cells.has(c) && [0, 1, -1].some(d => road[c + d * W]);
		for (const c of cells) if (c % W < W - 1 && cells.has(c + 1) && cells.has(c + W) && cells.has(c + W + 1)) rings.push(`field ${s} (${c % W},${(c / W) | 0})`);
		const seen = new Set();
		for (const c of cells) if (near(c) && !seen.has(c)) { const q = [c]; seen.add(c); for (let i = 0; i < q.length; i++) for (const d of [1, -1, W, -W]) { const n = q[i] + d; if (near(n) && !seen.has(n)) { seen.add(n); q.push(n); } } if (q.length > 4) long.push(`field ${s} (${c % W},${(c / W) | 0}): ${q.length}`); }
	}
	assert.deepStrictEqual([rings, long], [[], []]);
});

test('drawnLength (a free layout): rivers as long as the originals\' (median 17, a quarter of the water in rivers over 60), without it the way to a far lake is taken whatever its length', () => {
	const lengths = drawnLength => {
		const out = [];
		for (let s = 1; s <= 40; s++) {
			const { rng, objects } = field(s, { lakes: 5 }), cells = routeRivers(W, H, rng, 0.03, { ...riverGround(objects, 0, W, H, null), drawnLength }), seen = new Set();
			for (const c of cells) { if (seen.has(c)) continue; const q = [c]; seen.add(c); for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [dx, dy] of N4) { const n = (y + dy) * W + x + dx; if (x + dx >= 0 && x + dx < W && cells.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } } out.push(q.length); }
		}
		out.sort((a, b) => a - b);
		return { median: out[out.length >> 1], over: out.filter(v => v > 60).reduce((a, b) => a + b, 0) / out.reduce((a, b) => a + b, 0), total: out.reduce((a, b) => a + b, 0) };
	};
	const free = lengths(true), tpl = lengths(false);
	assert.ok(free.median <= 0.75 * tpl.median && free.over <= 0.6 * tpl.over, `free ${JSON.stringify(free)}, template ${JSON.stringify(tpl)}`);
	assert.ok(free.total >= 0.9 * tpl.total, `as much water: ${free.total} of ${tpl.total}`);
});
