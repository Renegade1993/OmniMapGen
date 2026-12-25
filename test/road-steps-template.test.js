/**
 * road-steps-template.test.js - S654: on a template map a road steps one tile at a time or runs straight, as the engine's roads do (its maps: 26.6 straight runs of 2 tiles per 100 road tiles against
 * 9.7 of 3 and 4, and 4.4 corners where both runs are 3 or longer; ours had 16.7, 17.2 and 13.5: a staircase of 3 and 4 tile steps). The router alone, on 40 random edges over open ground with a few
 * blocked blobs; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { routeEdge } = require('../src/biome/roadsplines');

const W = 70, H = 70;
const mulberry = a => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// per 100 road tiles: straight runs of 2 tiles, of 3 and 4, and corners whose two runs are both 3 or longer
function shape(free) {
	let tiles = 0, two = 0, mid = 0, sharp = 0;
	for (let i = 0; i < 40; i++) {
		const rng = mulberry(1000 + i), bad = new Uint8Array(W * H);
		for (let b = 0; b < 22; b++) {
			const bx = rng() * W, by = rng() * H, r = 1 + rng() * 2.5;
			for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - bx) ** 2 + (y - by) ** 2 < r * r) bad[y * W + x] = 1;
		}
		const pick = () => { for (;;) { const c = Math.floor(rng() * W * H); if (!bad[c]) return c; } };
		let a, b, d;
		do { a = pick(); b = pick(); d = Math.hypot(a % W - b % W, ((a / W) | 0) - ((b / W) | 0)); } while (d < 10 || d > 45);
		const path = routeEdge(a, [b], { W, H, open: c => !bad[c], rng, bend: 0.2, free });
		if (!path) continue;
		const S = new Set(path), R = (x, y) => x >= 0 && y >= 0 && x < W && y < H && S.has(y * W + x);
		const len = (x, y, dx, dy) => { let n = 1; for (let j = 1; R(x + dx * j, y + dy * j); j++) n++; for (let j = 1; R(x - dx * j, y - dy * j); j++) n++; return n; };
		tiles += path.length;
		for (const c of S) {
			const x = c % W, y = (c / W) | 0, h = len(x, y, 1, 0), v = len(x, y, 0, 1);
			for (const n of [R(x - 1, y) ? 0 : h, R(x, y - 1) ? 0 : v]) { if (n === 2) two++; if (n === 3 || n === 4) mid++; }
			if (Math.min(h, v) >= 3) sharp++;
		}
	}
	return { two: 100 * two / tiles, mid: 100 * mid / tiles, sharp: 100 * sharp / tiles };
}

test('a template map\'s road takes single steps more often than steps of 3 and 4 tiles, and has under 10 sharp corners per 100 tiles', () => {
	const s = shape(false);
	assert.ok(s.two > s.mid, `runs of 2: ${s.two.toFixed(1)}, of 3 and 4: ${s.mid.toFixed(1)}`);
	assert.ok(s.sharp < 10, `sharp corners ${s.sharp.toFixed(1)}`);
});

test('control: with the turn cost and the stair penalty (no template flag) the same edges are a staircase of 3 and 4 tile steps', () => {
	const s = shape(undefined);
	assert.ok(s.mid > s.two && s.sharp > 12, `runs of 2: ${s.two.toFixed(1)}, of 3 and 4: ${s.mid.toFixed(1)}, sharp ${s.sharp.toFixed(1)}`);
});

test('with the engine\'s step cost a template zone\'s road runs down the zone\'s middle line, straight, and joins the road already there', () => {
	const { zoneTree } = require('../src/biome/roadsplines'), { roadCosts } = require('../src/biome/roadplan');
	const w = 60, h = 40, zone = new Int32Array(w * h).fill(-1), cells = [];
	for (let y = 4; y < 25; y++) for (let x = 4; x < 56; x++) { zone[y * w + x] = 1; cells.push(y * w + x); }
	const costs = roadCosts(zone, w, h, null), at = (x, y) => y * w + x, town = at(8, 14), ends = [at(55, 14), at(30, 24)], edges = [];
	const roads = zoneTree({ W: w, H: h, open: c => zone[c] === 1, cost: c => costs[c], zoneCells: cells, town, ends, rng: () => { throw new Error('the engine draws nothing for a road'); }, free: false, missed: [], edges });
	for (const c of [town, ...ends]) assert.ok(roads.has(c), `(${c % w},${(c / w) | 0}) is on the road`);
	const mid = [...roads].filter(c => c % w >= 14 && c % w <= 46 && Math.abs(((c / w) | 0) - 14) <= 3);
	assert.ok(mid.length >= 30, `${mid.length} tiles on the middle line`);
	assert.ok(roads.size <= 47 + 12 + 6, `${roads.size} tiles: the second end joins the first road instead of running beside it`);
	const seen = new Set([town]), q = [town]; for (let i = 0; i < q.length; i++) for (const d of [1, -1, w, -w]) if (roads.has(q[i] + d) && !seen.has(q[i] + d)) { seen.add(q[i] + d); q.push(q[i] + d); }
	assert.strictEqual(seen.size, roads.size, 'one piece');
});
