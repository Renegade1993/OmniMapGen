/**
 * town-woods.test.js - a town leans on scenery as the originals' towns do (src/biome/townwoods.js; S727, rule 5). No map is made: a made-up level with a town, a road to its gate and a pile beside it.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { leanTowns, staysJoined, SPREAD } = require('../src/biome/townwoods'), { xorshift } = require('../src/wfc/solver');
const W = 40, H = 40, at = (x, y) => y * W + x, stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
const cells = []; for (let y = 18; y <= 20; y++) for (let x = 17; x <= 21; x++) cells.push(at(x, y)); const gate = [at(19, 20)];
/** The town at (17,18) to (21,20), a road straight down from its gate with a tile beside it, a pile at (16,18). */
const run = (seed, more = {}) => {
	const block = new Uint8Array(W * H), hold = new Set([at(16, 18)]), laid = []; for (const c of cells) block[c] = 1; for (let y = 21; y < H; y++) for (let x = 18; x <= 20; x++) hold.add(at(x, y));
	const r = leanTowns({ W, H, rng: stream(seed), towns: [{ cells, gate }], open: c => !block[c], scenery: c => laid.includes(c), hold: c => hold.has(c), accepts: q => staysJoined({ W, H, open: c => !block[c], cells: q }), lay: c => { block[c] = 1; laid.push(c); return true; }, ...more });
	return { r: r[0], laid, block, hold };
};

test('over many towns the ring is covered as on the more wooded originals, each town its own share', () => {
	const share = Array.from({ length: 200 }, (_, i) => { const { r } = run(i + 1); assert.ok(r.after / r.ring <= r.want + 1 / r.ring); return r.after / r.ring; }).sort((a, b) => a - b);
	assert.ok(share[100] > 0.6 && share[100] < 0.85, `median ${share[100].toFixed(2)}`); assert.ok(share[20] < 0.6 && share[180] > 0.75, `${share[20].toFixed(2)} to ${share[180].toFixed(2)}`); assert.strictEqual(SPREAD.length, 11);
});

test('the gate, what is held and every way stay open', () => {
	for (let seed = 1; seed <= 60; seed++) {
		const { laid, block, hold } = run(seed); for (const c of laid) { assert.ok(!hold.has(c)); const x = c % W, y = (c / W) | 0; assert.ok(!(Math.abs(x - 19) <= 1 && y >= 20 && y <= 22), `seed ${seed}: before the gate`); }
		const seen = new Uint8Array(W * H), q = [at(19, 21)]; seen[q[0]] = 1; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, n = at(x, y); if (x >= 0 && y >= 0 && x < W && y < H && !block[n] && !seen[n]) { seen[n] = 1; q.push(n); } }
		for (let c = 0; c < W * H; c++) assert.ok(block[c] || seen[c], `seed ${seed}: ${c % W},${(c / W) | 0} shut in`);
	}
});

test('where nothing may be laid the town stays as it is', () => { const { r, laid } = run(5, { hold: () => true }); assert.strictEqual(laid.length, 0); assert.strictEqual(r.after, r.before); });
