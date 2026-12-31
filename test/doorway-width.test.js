/**
 * doorway-width.test.js
 *
 * S586 (the player, 2026-11-28, on the doorway guard of his Jebus Cross 108 water 0.3 seed 2 map, S578): "Both: wider doorways and no wide creature on a
 * narrow one." Part one: a zone line's doorway is two cells wide, not one. The rim band (boundaries.js addRimBand) cuts one path through the
 * band; each cell of it that steps across the line now has the cell beside it held open, in its own zone, so the guard that stands on the
 * crossing cell has free ground to a side. This file pins that on a straight zone line and on a diagonal one (a line that runs in steps has no
 * cell beside both crossing cells on one side, so each side takes its own), and the way staying joined.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { carveBoundaries } = require('../src/biome/boundaries');
const { biomeEdges } = require('../src/biome/biomes');
const { xorshift } = require('../src/wfc/solver');

function carve(W, H, zoneOf, kind = 'openRoad') {
	const zone = new Int16Array(W * H);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) zone[y * W + x] = zoneOf(x, y);
	const edges = biomeEdges(zone, W, H, 2);
	const connections = new Map([[0 * 100000 + 1, kind]]);
	return { zone, ...carveBoundaries(edges, connections, zone, W, H, {}, xorshift(5), new Map()) };
}

/** The width of the way at cell c: the smaller of the open run along its row and along its column (open = not a barrier), as the sweep measures it. */
function widthAt(W, H, barriers, c) {
	const open = (x, y) => x >= 0 && y >= 0 && x < W && y < H && !barriers.has(y * W + x);
	const x = c % W, y = (c / W) | 0;
	const run = (ax, ay) => { let n = 1; for (let k = 1; k < 9 && open(x + ax * k, y + ay * k); k++) n++; for (let k = 1; k < 9 && open(x - ax * k, y - ay * k); k++) n++; return n; };
	return Math.min(run(1, 0), run(0, 1));
}

for (const [name, zoneOf] of [
	['a straight zone line', (W, H) => (x) => (x < W / 2 ? 0 : 1)],
	['a diagonal zone line', (W, H) => (x, y) => (x + y < W ? 0 : 1)],
]) {
	test(`doorway width: ${name} gets a doorway two cells wide at the crossing`, () => {
		const W = 28, H = 28;
		const r = carve(W, H, zoneOf(W, H));
		const o = r.openings.find(q => q.kind === 'openRoad');
		assert.ok(o && o.hole.length === 2, 'one doorway, a crossing pair');
		// the crossing pair's two cells, and the cell the guard stands on (the middle hole cell: the second one of a pair)
		const [h, n] = o.hole;
		assert.ok(!r.barriers.has(h) && !r.barriers.has(n));
		assert.ok(widthAt(W, H, r.barriers, n) >= 2, `the way at the guard's cell is ${widthAt(W, H, r.barriers, n)} wide, wanted 2 or more`);
		assert.ok(widthAt(W, H, r.barriers, h) >= 2, `the way at the other crossing cell is ${widthAt(W, H, r.barriers, h)} wide, wanted 2 or more`);
		// the cells beside the path are kept open with it: the planner reserves o.inner, so nothing can be built on them
		const beside = (o.inner || []).filter(c => !r.barriers.has(c));
		assert.ok(beside.length >= 4, 'the path and the cells beside it are in the doorway cells the planner keeps clear');
	});
}

test('doorway width: the doorway keeps joining the two zones', () => {
	const W = 28, H = 28;
	const r = carve(W, H, (x) => (x < W / 2 ? 0 : 1));
	const o = r.openings.find(q => q.kind === 'openRoad');
	const from = o.hole[0], to = o.hole[1];
	// a flood from one crossing cell over the cells that are not barriers reaches the other zone's far side
	const seen = new Uint8Array(W * H), st = [from]; seen[from] = 1;
	while (st.length) {
		const c = st.pop(), x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
			const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const k = ny * W + nx; if (seen[k] || r.barriers.has(k)) continue; seen[k] = 1; st.push(k);
		}
	}
	assert.ok(seen[to]);
	let farA = false, farB = false;
	for (let y = 0; y < H; y++) { if (seen[y * W + 0]) farA = true; if (seen[y * W + W - 1]) farB = true; }
	assert.ok(farA && farB, 'both zones are reached through the doorway');
});
