/**
 * open-field.test.js - Classic's Open Country is one field (src/biome/openfield.js; S728, S676): two to four wide lands of another ground, clumps of scenery in the bare ground, no way cut and no pickup shut in. No map is made.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { wideLands, scatterClumps, staysJoined, drawBare, homeLands, guardsToWoods } = require('../src/biome/openfield'), { xorshift } = require('../src/wfc/solver');
const W = 50, H = 50, at = (x, y) => y * W + x, stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; }, SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

test('the second grounds are wide lands, at the edge or none, and a town stands wholly in one or wholly out of it (S746)', () => {
	const G = 72, tile = (x, y) => y * G + x, codeOf = n => ({ grass: 'gr', dirt: 'dt', snow: 'sn', swamp: 'sw', sand: 'sa', lava: 'lv', rough: 'rg' })[n] || null, towns = [[12, 12], [60, 12], [12, 60], [60, 60], [36, 36]]; let none = 0, lands = 0, inOne = 0;
	for (let seed = 1; seed <= 60; seed++) {
		const out = new Array(G * G).fill('gr'), laid = wideLands({ W: G, H: G, out, lead: 'gr', towns, codeOf, rng: stream(seed) }); if (!laid.length) none++; lands += laid.length; assert.ok(laid.length <= 4);
		const seen = new Set(), sizes = []; for (let s = 0; s < G * G; s++) { if (seen.has(s) || out[s] === 'gr') continue; const q = [s]; seen.add(s); let edge = false; for (let h = 0; h < q.length; h++) { const x = q[h] % G, y = (q[h] / G) | 0; if (!x || !y || x === G - 1 || y === G - 1) edge = true; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + a, v = y + b, n = tile(u, v); if (u >= 0 && v >= 0 && u < G && v < G && !seen.has(n) && out[n] === out[s]) { seen.add(n); q.push(n); } } } sizes.push(q.length); }
		assert.strictEqual(sizes.length, laid.length, `seed ${seed}`); for (const n of sizes) assert.ok(n >= 250, `seed ${seed}: a land of ${n}`); assert.ok(out.filter(c => c === 'gr').length > G * G * 0.4, `seed ${seed}: the field leads`);
		for (const [x, y] of towns) { const g = out[tile(x, y)]; if (g !== 'gr') inOne++; for (let v = y - 5; v <= y + 2; v++) for (let u = x - 3; u <= x + 3; u++) assert.strictEqual(out[tile(u, v)], g, `seed ${seed}: the town at ${x},${y} stands on two grounds`); }
	}
	assert.ok(none >= 5 && none <= 30 && lands > 80, `${none} of 60 without, ${lands} lands`); assert.ok(inOne > 5 && inOne < 200, `${inOne} of 300 towns in one`);
	const wet = new Array(G * G).fill('wt'); assert.deepStrictEqual(wideLands({ W: G, H: G, out: wet, lead: 'gr', towns: [], codeOf, rng: stream(1) }), []);
});

test('clumps bring the bare ground down, take no kept tile and shut nothing in', () => {
	for (const seed of SEEDS) {
		const rng = stream(seed), block = new Uint8Array(W * H), keep = new Uint8Array(W * H); for (let x = 0; x < W; x++) keep[at(x, 25)] = 1; for (let k = 0; k < 60; k++) keep[(rng() * W * H) | 0] = 1;
		for (let k = 0; k < 120; k++) { const c = (rng() * W * H) | 0; if (!keep[c]) block[c] = 1; } const start = at(0, 25), was = block.slice();
		const reach = () => { const s = new Uint8Array(W * H), q = [start]; s[start] = 1; for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && !s[n] && !block[n]) { s[n] = 1; q.push(n); } } } return s; };
		const before = reach(), r = scatterClumps({ W, H, rng, open: c => !block[c], keep: c => !!keep[c], accepts: cells => staysJoined({ W, H, open: c => !block[c], cells }), lay: c => { block[c] = 1; return true; } }), after = reach();
		assert.ok(r.before > 0.2 && r.after < 0.1, `seed ${seed}: ${r.before.toFixed(2)} to ${r.after.toFixed(2)}`);
		for (let c = 0; c < W * H; c++) { if (keep[c]) assert.strictEqual(block[c], was[c], 'a kept tile'); if (before[c] && !block[c]) assert.ok(after[c], `seed ${seed}: ${c % W},${(c / W) | 0} shut in`); }
	}
});

test('how bare a map stays is one draw over the originals, never past the 90th in a hundred, and wide bare places get large woods', () => {
	const v = Array.from({ length: 400 }, (_, i) => drawBare(stream(i + 1))).sort((a, b) => a - b); assert.ok(v[0] >= 0.003 && v[399] <= 0.121, `${v[0]} to ${v[399]}`); assert.ok(v[200] > 0.05 && v[200] < 0.085, `median ${v[200]}`);
	for (const seed of SEEDS) { const block = new Uint8Array(W * H), r = scatterClumps({ W, H, rng: stream(seed), open: c => !block[c], keep: () => false, accepts: cells => staysJoined({ W, H, open: c => !block[c], cells }), lay: c => { block[c] = 1; return true; } }); assert.ok(r.large >= 8 && r.large > r.clumps / 2, `seed ${seed}: ${r.large} large of ${r.clumps}`); }
});

test('the lands a start walks to with no fight: through free links only, none known means none left open', () => {
	const o = (a, b, guarded) => ({ a, b, guarded });
	assert.deepStrictEqual([...homeLands({ starts: [0, 1], openings: [o(0, 2, true), o(3, 0, false), o(3, 4, false), o(4, 5, true), o(6, 7, false), o(1, 6, true)] })].sort(), [0, 1, 3, 4]);
	assert.strictEqual(homeLands({ starts: [-1], openings: [o(0, 1, false)] }), null);
});

test('a clump stands in for a guard only where its ring opens nothing and the ways still join', () => {
	const block = new Uint8Array(W * H); for (let y = 0; y < H; y++) if (y % 10 !== 5) block[at(25, y)] = 1;   // a line with five gaps, a guard in each; a road runs through the first, a pile lies in the ring of the second, a held tile on one side in the third's
	const guards = [5, 15, 25, 35, 45].map(y => at(25, y)), firm = new Set([at(24, 5), at(25, 5), at(26, 5), at(24, 16), at(24, 24)]), lay = (c, look) => { if (!look) block[c] = 1; return true; }, rings = c => guards.some(g => Math.abs(g % W - c % W) <= 1 && Math.abs(((g / W) | 0) - ((c / W) | 0)) <= 1);
	const args = { W, H, open: c => !block[c], mine: c => !firm.has(c), prize: c => c === at(24, 16), land: c => (block[c] || rings(c) ? -1 : c % W < 25 ? 0 : 1), accepts: cells => staysJoined({ W, H, open: c => !block[c], cells }), lay, rng: stream(3) };
	const gone = guardsToWoods({ ...args, guards, most: 9 }); assert.deepStrictEqual([...gone].sort((a, b) => a - b), guards.slice(2)); assert.deepStrictEqual([gone.why.opens, gone.why.prize], [1, 1]); assert.ok(!block[at(24, 24)] && block[at(25, 25)]);
	assert.strictEqual(guardsToWoods({ ...args, guards: guards.slice(0, 2), most: 9 }).length, 0);
	const one = new Uint8Array(W * H); for (let y = 0; y < H; y++) if (y !== 5) one[at(25, y)] = 1; assert.strictEqual(guardsToWoods({ ...args, open: c => !one[c], mine: () => true, accepts: cells => staysJoined({ W, H, open: c => !one[c], cells }), guards: [at(25, 5)], most: 9 }).length, 0, 'the only way between two lands');
});
