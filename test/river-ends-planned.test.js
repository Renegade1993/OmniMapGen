/**
 * river-ends-planned.test.js (S752, S679)
 *
 * A planned map's rivers: an end on bare ground goes back to the last tile beside scenery, a piece with nothing to end at goes, a water wheel's stays; a straight run past seven tiles gets a bend and stays one river.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { trimEnds, bendRuns, endsOf } = require('../src/biome/riverends');

const read = rows => { const W = rows[0].length, H = rows.length, river = new Set(), wood = new Set(), wheel = new Set(); rows.forEach((r, y) => [...r].forEach((k, x) => { const c = y * W + x; if (k === '~' || k === 'w') river.add(c); if (k === '#') wood.add(c); if (k === 'w') wheel.add(c); })); return { W, H, river, wheel, holds: c => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && x + a < W && y + b >= 0 && y + b < H && wood.has((y + b) * W + x + a)) return true; return false; } }; };
const show = (s, W, H) => Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => (s.has(y * W + x) ? '~' : '.')).join(''));
const pieces = (s, W) => { const seen = new Set(); let n = 0; for (const c0 of s) { if (seen.has(c0)) continue; n++; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (const u of [g[h] + 1, g[h] - 1, g[h] + W, g[h] - W]) if (s.has(u) && !seen.has(u) && Math.abs(u % W - g[h] % W) <= 1) { seen.add(u); g.push(u); } } return n; };

test('an end on bare ground goes back to the scenery', () => {
	const g = read(['##............', '#~~~~~~~~~~...', '.........##...', '..............']);
	assert.deepStrictEqual(show(trimEnds(g), g.W, g.H), ['..............', '.~~~~~~~~~~...', '..............', '..............']);
	const h = read(['##............', '#~~~~~~~~~~~~~', '......##......', '..............']);
	assert.deepStrictEqual(show(trimEnds({ ...h, least: 3 }), h.W, h.H)[1], '.~~~~~~~~.....');
});

test('a river with nothing to end at goes, a wheel\'s stays', () => {
	const g = read(['..............', '..~~~~~~~~~...', '..............']); assert.strictEqual(trimEnds(g).size, 0);
	const h = read(['..............', '..w~~.........', '..............']); assert.deepStrictEqual([...trimEnds({ ...h, keeps: c => h.wheel.has(c) })].length, 1);
});

test('a long straight run bends, stays one river and keeps its ends', () => {
	const g = read(['....................', '....................', '.~~~~~~~~~~~~~~~~~~.', '....................', '....................']); let s = 5; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
	const r = bendRuns({ ...g, free: () => true, rng }); assert.strictEqual(pieces(r, g.W), 1); assert.deepStrictEqual(endsOf(r, g.W, g.H).sort((a, b) => a - b), endsOf(g.river, g.W, g.H).sort((a, b) => a - b));
	let run = 0; for (const row of show(r, g.W, g.H)) for (const l of row.split('.')) run = Math.max(run, l.length); assert.ok(run <= 9, `run ${run}`);
	assert.deepStrictEqual([...bendRuns({ ...g, free: () => false, rng })].sort((a, b) => a - b), [...g.river].sort((a, b) => a - b));
});

test('a river in stairs winds: the same ends, one river, fewer straight runs and hardly a right angle', () => {
	const { windRivers } = require('../src/biome/riverends'), W = 50, H = 40, stairs = new Set(); let x = 3, y = 4; const go = (dx, dy, n) => { for (let i = 0; i < n; i++) { stairs.add(y * W + x); x += dx; y += dy; } }; for (let i = 0; i < 4; i++) { go(1, 0, 10); go(0, 1, 7); } stairs.add(y * W + x);
	const wheel = [...stairs][30], stone = new Set(); for (let v = 0; v < H; v += 6) for (let u = 5; u < W; u += 9) if (!stairs.has(v * W + u)) stone.add(v * W + u);
	const straight = s => { const is = (u, v) => u >= 0 && v >= 0 && u < W && v < H && s.has(v * W + u), run = (u, v, a, b) => { let n = 1; for (const k of [1, -1]) for (let i = 1; is(u + a * i * k, v + b * i * k); i++) n++; return n; }; return [...s].filter(c => Math.max(run(c % W, (c / W) | 0, 1, 0), run(c % W, (c / W) | 0, 0, 1)) >= 4).length / s.size; };
	let sum = 0; for (let seed = 1; seed <= 12; seed++) { let s = seed * 7919; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647, r = windRivers({ W, H, river: stairs, free: c => !stone.has(c), fixed: c => c === wheel, rng });
		assert.strictEqual(pieces(r, W), 1, `seed ${seed}`); assert.deepStrictEqual(endsOf(r, W, H).sort((a, b) => a - b), endsOf(stairs, W, H).sort((a, b) => a - b)); assert.ok(r.has(wheel), 'the wheel keeps its water'); for (const c of r) assert.ok(!stone.has(c)); assert.ok(r.size < 1.6 * stairs.size); sum += straight(r); }
	assert.ok(straight(stairs) > 0.95 && sum / 12 < 0.6, `${(100 * sum / 12).toFixed(0)} percent in straight runs`);
	const shut = windRivers({ W, H, river: stairs, free: () => false, fixed: () => false, rng: () => 0.5 }); assert.deepStrictEqual([...shut].sort((a, b) => a - b), [...stairs].sort((a, b) => a - b), 'with no room it stays');
});

test('covered stretches of a river are bared, the shortest first, but none that would open a way or that a range runs over', () => {
	const { showRivers } = require('../src/biome/riverends'), W = 40, H = 20, at = (x, y) => y * W + x, rng = () => 0.5;
	// a river along row 10; woods on it at 4-5, 10, 15-20, 25-26 (a range) and 30; a wall of wood down column 30, so that the tile there parts west from east
	const river = new Set(Array.from({ length: 36 }, (_, i) => at(i + 2, 10))), wood = new Set([4, 5, 10, 15, 16, 17, 18, 19, 20, 25, 26].map(x => at(x, 10))); for (let y = 0; y < H; y++) wood.add(at(30, y));
	const args = { W, H, river, under: c => wood.has(c) && river.has(c), calm: c => !wood.has(c), keep: c => [25, 26].includes(c % W), rng }, xs = s => [...s].map(c => c % W).sort((a, b) => a - b);
	assert.deepStrictEqual(xs(showRivers({ ...args, goal: 0 })), [4, 5, 10], 'the long stretch, the range and the wall stay'); assert.deepStrictEqual(xs(showRivers({ ...args, goal: 0.31 })), [10]); assert.strictEqual(showRivers({ ...args, goal: 0.5 }).size, 0);
	assert.deepStrictEqual(xs(showRivers({ ...args, goal: 0, most: 8 })), [4, 5, 10, 15, 16, 17, 18, 19, 20]);
});
