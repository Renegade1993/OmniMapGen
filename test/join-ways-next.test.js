/**
 * join-ways-next.test.js - one piece of a zone that no way leads to does not keep the zone's other pieces apart.
 * 72x72 two levels, two players, seed 610084796 with the player's mods (2026-12-22): red's cave zone had four doorways, the first of them on the map's last column and
 * shut in. joinZoneWaysIn tried that one, gave the zone up, and never tried the doorways to zones 6 and 8: 659 tiles of the cave, two neutral towns and 312
 * objects were cut off. The same lines cut off 410 tiles on the 108x108 four player grid cell of December 1st.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { joinZoneWaysIn } = require('../src/biome/plan');

const W = 24, H = 24, N = W * H;
const at = (x, y) => y * W + x;

// zone 0 holds the body, x 2..12, and two small pieces with a doorway each; the piece found first (the rows above) lies inside zone 1's ground, so no way of zone 0 leads to it
const level = shutPiece => {
	const zone = new Int32Array(N).fill(0), openMask = new Uint8Array(N), blocked = new Uint8Array(N);
	for (let y = 6; y <= 18; y++) for (let x = 2; x <= 12; x++) openMask[at(x, y)] = 1;
	for (let y = 11; y <= 13; y++) for (let x = 16; x <= 18; x++) openMask[at(x, y)] = 1;
	const openings = [
		{ kind: 'openRoad', a: 0, b: 2, hole: [at(4, 8), at(4, 9), at(4, 10)] },
		{ kind: 'openRoad', a: 0, b: 3, hole: [at(17, 12)] },
	];
	if (shutPiece) {
		for (let y = 0; y <= 4; y++) for (let x = 15; x <= 23; x++) if (!(y >= 1 && y <= 2 && x >= 18 && x <= 20)) zone[at(x, y)] = 1;
		for (let y = 1; y <= 2; y++) for (let x = 18; x <= 20; x++) openMask[at(x, y)] = 1;
		openings.unshift({ kind: 'openRoad', a: 0, b: 1, hole: [at(19, 1)] });
	}
	for (let c = 0; c < N; c++) if (!openMask[c]) blocked[c] |= 1;
	return { pl: { zone, openMask, objects: [], openings, p: {} }, blocked };
};

/** The tiles a hero walks to from (5,12). */
const walked = open => {
	const seen = new Uint8Array(N), q = [at(5, 12)];
	seen[q[0]] = 1;
	while (q.length) {
		const c = q.pop(), x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy, m = v * W + u;
			if (u >= 0 && v >= 0 && u < W && v < H && open[m] && !seen[m]) { seen[m] = 1; q.push(m); }
		}
	}
	return seen;
};

test('the piece behind a shut-in one is joined to the body', () => {
	const { pl, blocked } = level(true);
	const r = joinZoneWaysIn(pl, 0, W, H, blocked);
	assert.ok(r.joined >= 1, 'a piece was joined');
	assert.ok(walked(pl.openMask)[at(17, 12)], 'a hero walks from the body to the doorway to zone 3');
	assert.ok(r.left >= 1, 'the shut-in piece is still counted as left');
});

test('without a shut-in piece the join is the one it always was', () => {
	const { pl, blocked } = level(false);
	const r = joinZoneWaysIn(pl, 0, W, H, blocked);
	assert.strictEqual(r.joined, 1);
	assert.strictEqual(r.left, 0);
	assert.ok(walked(pl.openMask)[at(17, 12)]);
});
