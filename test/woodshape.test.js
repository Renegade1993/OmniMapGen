/**
 * woodshape.test.js (S752, 2026-12-26)
 *
 * The woods of a planned map stand as those of the one original it follows (src/biome/woodshape.js): how much, how thick, their edges, the lanes and rooms between them, all at once. Kept while single tiles change, the counts are the same as read anew; the woods come
 * to an original's counts; no way is shut, no wall between two lands is opened, kept ground stays bare, no land gains open ground against another, and what the map refuses is left as it was. No map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { woods, shapeTo, partTo, massesIn, NAMES } = require('../src/biome/woodshape');
const { staysJoined } = require('../src/biome/openfield');
const { xorshift } = require('../src/wfc/solver');
const TABLE = require('../src/biome/characters.json');

const W = 64, H = 48, N = W * H, stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
// two lands with a wall of four between them, small woods strewn over both, a road through each
const land = c => (c % W < W / 2 ? 0 : 1);
const level = seed => { const rng = stream(seed), wood = new Uint8Array(N), keep = new Uint8Array(N); for (let c = 0; c < N; c++) { const x = c % W; if (x >= 30 && x < 34) wood[c] = 1; if (((c / W) | 0) === 24 && !wood[c]) keep[c] = 1; } for (let k = 0; k < 150; k++) { const x0 = (rng() * W) | 0, y0 = (rng() * H) | 0, w = 1 + ((rng() * 4) | 0), h = 1 + ((rng() * 3) | 0); for (let y = y0; y < Math.min(H, y0 + h); y++) for (let x = x0; x < Math.min(W, x0 + w); x++) if (!keep[y * W + x]) wood[y * W + x] = 1; } return { wood, keep }; };
const near = (c, r, f) => { for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if ((a || b) && x >= 0 && y >= 0 && x < W && y < H) f(y * W + x); } };
const parts = wood => { const g = new Int32Array(N).fill(-1); let k = 0; for (let s = 0; s < N; s++) { if (wood[s] || g[s] >= 0) continue; const q = [s]; g[s] = k; for (let h = 0; h < q.length; h++) near(q[h], 1, c => { if (!wood[c] && g[c] < 0) { g[c] = k; q.push(c); } }); k++; } return g; };
const run = (seed, more = {}) => { const { wood, keep } = level(seed), was = wood.slice(), goal = TABLE.shapes[(seed * 4) % TABLE.shapes.length], open = c => !wood[c];
	const r = shapeTo({ W, H, land: () => true, wood: c => !!wood[c], full: c => !!wood[c], goal, may: c => wood[c] || !keep[c], country: land, rng: stream(seed + 50), tries: 20,
		fill: (c, back) => { if (!back && !staysJoined({ W, H, open, cells: [c] })) return false; wood[c] = 1; return true; },
		clear: (c, back) => { let ok = true; if (!back) near(c, 1, u => { if (!wood[u] && land(u) !== land(c)) ok = false; }); if (!ok) return false; wood[c] = 0; return true; }, ...more }); return { wood, was, keep, r, goal }; };

test('kept while tiles change, the counts are those read anew, with water and buildings on the map', () => {
	const rng = stream(3), dry = Uint8Array.from({ length: N }, () => (rng() < 0.95 ? 1 : 0)), house = Uint8Array.from({ length: N }, (_, c) => (dry[c] && rng() < 0.07 ? 1 : 0)), wood = Uint8Array.from({ length: N }, (_, c) => (dry[c] && !house[c] && rng() < 0.5 ? 1 : 0));
	const read = () => woods({ W, H, land: c => !!dry[c], wood: c => !!wood[c], full: c => !!wood[c] || !!house[c] }), M = read(); for (let n = 1; n <= 3000; n++) { const c = (rng() * N) | 0; if (!dry[c] || house[c]) continue; M.flip(c); wood[c] ^= 1; if (n % 500) continue; const a = M.features(), b = read().features(); NAMES.forEach((k, j) => assert.ok(Math.abs(a[j] - b[j]) < 1e-9, `${k}: ${a[j]} kept, ${b[j]} read after ${n}`)); }
});

test('the woods come to an original\'s counts, all of them together', () => {
	for (let seed = 1; seed <= 8; seed++) { const { r, goal } = run(seed); assert.ok(r.cost[1] < 6 && r.cost[1] < 0.1 * r.cost[0], `seed ${seed}: off by ${r.cost.map(v => v.toFixed(1)).join(' to ')}; ${NAMES.map((k, j) => `${k} ${r.to[j].toFixed(0)}/${goal[j]}`).join(' ')}`); assert.ok(Math.abs(r.to[0] - goal[0]) < 3, `seed ${seed}: ${r.to[0].toFixed(0)} percent of the land, ${goal[0]} asked`); }
});

test('no way is shut, no wall is opened, kept ground stays bare', () => {
	for (let seed = 1; seed <= 8; seed++) {
		const { wood, was, keep } = run(seed), a = parts(was), b = parts(wood); for (let c = 0; c < N; c++) if (keep[c]) assert.ok(!wood[c], `seed ${seed}: kept ground at ${c % W},${(c / W) | 0}`);
		// what hung together hangs together, and the two lands are still apart
		const to = new Map(); for (let c = 0; c < N; c++) if (!was[c] && !wood[c]) { if (!to.has(a[c])) to.set(a[c], b[c]); assert.strictEqual(b[c], to.get(a[c]), `seed ${seed}: ${c % W},${(c / W) | 0} is cut off`); }
		const sides = new Map(); for (let c = 0; c < N; c++) if (!wood[c]) { if (!sides.has(b[c])) sides.set(b[c], land(c)); assert.strictEqual(land(c), sides.get(b[c]), `seed ${seed}: the wall is open at ${c % W},${(c / W) | 0}`); }
	}
});

test('no land gains open ground against the other', () => {
	const share = wood => { const o = [0, 0], n = [0, 0]; for (let c = 0; c < N; c++) { n[land(c)]++; if (!wood[c]) o[land(c)]++; } return o[0] / n[0] - o[1] / n[1]; };
	for (let seed = 1; seed <= 8; seed++) { const { wood, was } = run(seed); assert.ok(Math.abs(share(wood) - share(was)) < 0.04, `seed ${seed}: one land had ${(100 * share(was)).toFixed(1)} points more open ground, now ${(100 * share(wood)).toFixed(1)}`); }
});

test('the ground round a castle stays as open as asked', () => {
	const weight = new Uint8Array(N); near(20 * W + 14, 3, c => { weight[c] = 1; }); near(30 * W + 50, 3, c => { weight[c] = 1; }); for (const goal of [30, 60]) { const { r } = run(2, { near: [{ weight, goal }] }); assert.ok(Math.abs(r.near[0] - goal) < 5, `${r.near[0].toFixed(0)} percent open, ${goal} asked`); }
});

test('one large mass is cut into several where it is narrow, and they do not grow together again', () => {
	// three woods of nine by seven that touch the wall between the lands by two tiles each: one mass; a cut may not open the wall, nor touch the kept road
	const wood = new Uint8Array(N), put = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) wood[y * W + x] = 1; }; put(30, 0, 4, H); for (const y of [3, 14, 25]) { put(18, y, 9, 7); put(27, y + 2, 3, 2); } const count = () => massesIn({ W, H }, c => wood[c]).map(m => m.length).sort((a, b) => b - a); assert.strictEqual(count().length, 1);
	const map = { W, H, land: () => true, wood: c => !!wood[c], fill: c => { wood[c] = 1; return true; }, clear: c => { let ok = true; near(c, 1, u => { if (!wood[u] && land(u) !== land(c)) ok = false; }); if (!ok) return false; wood[c] = 0; return true; } };
	const r = partTo({ ...map, goal: 20 }); assert.ok(r.cuts === 3 && r.tiles <= 6 && r.to < r.from - 15, JSON.stringify(r)); assert.strictEqual(count().length, 4, count().join(' ')); for (let y = 0; y < H; y++) for (let x = 30; x < 34; x++) assert.ok(wood[y * W + x], 'the wall is cut');
	const goal = woods({ ...map, full: c => !!wood[c] }).features(); goal[0] += 3; goal[3] += 6; shapeTo({ ...map, full: c => !!wood[c], goal, rng: stream(4), tries: 8, apart: 20 }); assert.ok(count().filter(n => n >= 20).length >= 4, count().join(' '));
	// and what may not go stays: the cut is taken back whole
	const was = wood.slice(); const none = partTo({ ...map, goal: 1, clear: () => false }); assert.strictEqual(none.cuts, 0); assert.deepStrictEqual([...wood], [...was]);
});

test('what the map refuses stays as it was, and is not counted', () => {
	const { wood, was, r } = run(5, { fill: () => false, clear: () => false }); assert.deepStrictEqual([...wood], [...was]); assert.deepStrictEqual(r.to, r.from); assert.strictEqual(r.filled + r.cleared, 0);
});
