/**
 * classic-starts.test.js - S042 (the player, 2026-11-05: "are we so sure that notalgia and other classic templates always start in corners"): the free layout's
 * starts are drawn from the map's seed where the original scenarios' and stock Nostalgia's stand (src/rmg/classicStarts.js). The numbers are the
 * spec's (! LLM Files\2026-12-21_S042-spec-classic-starts.md). No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { classicStarts } = require('../src/rmg/classicStarts');

const median = v => v.slice().sort((a, b) => a - b)[v.length >> 1];
const middle = ([x, y]) => [x - 2, y];   // the town's middle, two tiles left of its anchor
const SEEDS = Array.from({ length: 200 }, (_, i) => i + 1);

test('the starts leave the corners: distance from the edge, share in a corner area and nearest start as on the originals', () => {
	const NEAREST = { 2: 0.85, 3: 0.67, 4: 0.44, 6: 0.35, 8: 0.27 };   // the originals' medians, share of the side
	for (const [W, n] of [[72, 2], [72, 3], [108, 4], [108, 6], [144, 8]]) {
		const edge = [], corner = [], near = [];
		for (const s of SEEDS) {
			const p = classicStarts(W, W, n, s).spots.map(middle);
			for (const a of p) {
				const dx = Math.min(a[0], W - 1 - a[0]), dy = Math.min(a[1], W - 1 - a[1]);
				edge.push(Math.min(dx, dy) / W);
				corner.push(Math.max(dx, dy) < 0.2 * W);
				near.push(Math.min(...p.filter(b => b !== a).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))) / W);
			}
		}
		const e = median(edge), c = corner.filter(Boolean).length / corner.length, m = median(near);
		// eight stand nearer the edge than fewer do (the originals: 0.05 against 0.11 to 0.14), and none deep inside, where the others' zones shut it in
		const [lo, hi] = n >= 7 ? [0.05, 0.10] : [0.10, 0.16];
		assert.ok(e >= lo && e <= hi, `${W} wide ${n} players: median edge distance ${e.toFixed(3)}`);
		if (n >= 7) assert.ok(Math.max(...edge) <= 0.25, `${W} wide ${n} players: a start ${Math.max(...edge).toFixed(2)} of the side in`);
		assert.ok(c >= 0.28 && c <= 0.55, `${W} wide ${n} players: ${(100 * c).toFixed(0)} percent in a corner area`);
		assert.ok(Math.abs(m / NEAREST[n] - 1) <= 0.25, `${W} wide ${n} players: median nearest start ${m.toFixed(2)}, the originals ${NEAREST[n]}`);
	}
});

test('another seed is another set of spots, the same seed the same', () => {
	assert.deepStrictEqual(classicStarts(144, 144, 4, '7'), classicStarts(144, 144, 4, 7));
	const seen = new Set(SEEDS.map(s => JSON.stringify(classicStarts(144, 144, 4, s).spots)));
	assert.strictEqual(seen.size, SEEDS.length);
});

test('every size and player count gets its starts: on the map, five tiles in, a town\'s room apart, and a set that breaks the floor says so', () => {
	for (const [W, H] of [[36, 36], [72, 72], [108, 72], [144, 144], [252, 252]])
		for (let n = 1; n <= 8; n++)
			for (let s = 1; s <= 15; s++) {
				const r = classicStarts(W, H, n, s), p = r.spots.map(middle), at = `${W}x${H} ${n} players seed ${s}`;
				assert.strictEqual(r.spots.length, n, at);
				for (const [x, y] of p) assert.ok(x >= 5 && y >= 5 && x <= W - 6 && y <= H - 6, `${at}: (${x},${y})`);
				for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
					const d = Math.hypot(p[i][0] - p[j][0], p[i][1] - p[j][1]);
					assert.ok(d >= (r.legal ? 13 : 9), `${at}: two starts ${d.toFixed(1)} tiles apart, legal ${r.legal}`);
				}
			}
	assert.strictEqual(classicStarts(36, 36, 8, 1).legal, false, 'eight players on 36x36 cannot keep the floor, and the result says it');
	assert.strictEqual(classicStarts(72, 72, 8, 1).legal, true);
});

test('starts 1 and 2 are the farthest pair', () => {
	for (const s of SEEDS.slice(0, 40)) {
		const p = classicStarts(108, 108, 5, s).spots, d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
		for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) assert.ok(d(p[i], p[j]) <= d(p[0], p[1]) + 1e-9);
	}
});
