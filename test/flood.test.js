/**
 * flood.test.js - the connectivity check's flood (content.js floodFrom) takes the very tiles a step to every neighbour of every tile takes, held tiles and levels included.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { floodFrom, largestRegion, heldFloor, OCCUPIED, RESERVED, APPROACH } = require('../src/biome/content');

function plain(blocked, l, W, H, seed, held) {
	const base = l * W * H, wall = i => (blocked[base + i] & OCCUPIED) && !held.has(base + i), seen = new Uint8Array(W * H);
	if (seed < 0 || wall(seed)) return { n: 0, seen };
	const q = [seed]; seen[seed] = 1;
	for (let h = 0; h < q.length; h++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, i = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && !seen[i] && !wall(i)) { seen[i] = 1; q.push(i); } }
	return { n: q.length, seen };
}

test('3,000 random levels: the same tiles and the same count', () => {
	let s = 20261224; const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }, R = k => (rnd() * k) | 0;
	for (let t = 0; t < 3000; t++) {
		const W = 1 + R(32), H = 1 + R(32), levels = 1 + R(2), l = R(levels), blocked = new Uint8Array(W * H * levels), p = rnd(), held = new Set();
		for (let i = 0; i < blocked.length; i++) blocked[i] = (rnd() < p ? OCCUPIED : 0) | (rnd() < 0.2 ? RESERVED : 0) | (rnd() < 0.2 ? APPROACH : 0);
		if (t % 2) for (let i = 0; i < blocked.length; i++) if (rnd() < 0.05) { heldFloor(blocked).add(i); held.add(i); }
		const seed = R(W * H + 1) - 1, out = new Uint8Array(W * H).fill(7), want = plain(blocked, l, W, H, seed, held);
		assert.strictEqual(floodFrom(blocked, l, W, H, seed, out), want.n, `level ${t}`);
		assert.deepStrictEqual(out, want.seen, `level ${t}`);
	}
});

test('the largest region in one pass: the size and the first tile of a flood from every open tile in turn, and a larger one asked for stands', () => {
	let s = 7; const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }, R = k => (rnd() * k) | 0;
	for (let t = 0; t < 1500; t++) {
		const W = 1 + R(28), H = 1 + R(28), levels = 1 + R(2), l = R(levels), N = W * H, blocked = new Uint8Array(N * levels), p = 0.3 + 0.5 * rnd(), held = new Set();
		for (let i = 0; i < blocked.length; i++) blocked[i] = (rnd() < p ? OCCUPIED : 0) | (rnd() < 0.2 ? RESERVED : 0);
		if (t % 2) for (let i = 0; i < blocked.length; i++) if (rnd() < 0.05) { heldFloor(blocked).add(i); held.add(i); }
		const seen = new Uint8Array(N); let size = 0, seed = -1;
		for (let i = 0; i < N; i++) { if (seen[i] || (blocked[l * N + i] & OCCUPIED)) continue; const f = plain(blocked, l, W, H, i, held); for (let k = 0; k < N; k++) if (f.seen[k]) seen[k] = 1; if (f.n > size) { size = f.n; seed = i; } }
		assert.deepStrictEqual(largestRegion(blocked, l, W, H), { size, seed }, `level ${t}`);
		assert.deepStrictEqual(largestRegion(blocked, l, W, H, size, 3), { size, seed: 3 }, 'one as large is not larger');
	}
});
