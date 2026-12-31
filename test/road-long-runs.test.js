/**
 * road-long-runs.test.js - no dead straight road past 18 tiles on a template map where the ground allows a step (S428, K 2026-11-21: "i don't think long straight narrow roads like this are supposed to be
 * normal"; the lead's bar for S654). The road stays one four-way line, its ends and the roads joined to it stay on it.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { stepLongRuns } = require('../src/biome/roadruns');
const W = 80, H = 40, at = (x, y) => y * W + x;
const longest = R => { let m = 0; for (const c of R) for (const d of [1, W]) { if (R.has(c - d)) continue; let n = 1; while (R.has(c + d * n)) n++; m = Math.max(m, n); } return m; };
const whole = (R, from) => { const s = new Set([from]), q = [from]; for (let i = 0; i < q.length; i++) for (const d of [1, -1, W, -W]) if (R.has(q[i] + d) && !s.has(q[i] + d)) { s.add(q[i] + d); q.push(q[i] + d); } return s.size === R.size; };

test('a run of 60 tiles, across and down, comes to 18 at most, in one piece, with its ends and its side road still on it', () => {
	const R = new Set(); for (let x = 8; x < 68; x++) R.add(at(x, 20)); for (let y = 21; y < 34; y++) R.add(at(30, y));
	const keep = new Set([at(8, 20), at(67, 20), at(30, 33)]);
	const r = stepLongRuns(R, W, H, { ok: () => true, keep });
	assert.ok(r.stepped >= 3 && r.left === 0, JSON.stringify(r));
	assert.ok(longest(R) <= 18, `longest run ${longest(R)}`);
	assert.ok(whole(R, at(8, 20)) && [...keep].every(c => R.has(c)));
	const V = new Set(); for (let y = 2; y < 38; y++) V.add(at(40, y));
	stepLongRuns(V, W, H, { ok: () => true });
	assert.ok(longest(V) <= 18 && whole(V, at(40, 2)), `longest run down ${longest(V)}`);
});

test('no ground beside it: the run stays as it is; a run of 18 is left alone', () => {
	const R = new Set(); for (let x = 8; x < 48; x++) R.add(at(x, 20));
	assert.deepStrictEqual(stepLongRuns(R, W, H, { ok: () => false }), { stepped: 0, left: 1 });
	assert.strictEqual(R.size, 40);
	const S = new Set(); for (let x = 8; x < 26; x++) S.add(at(x, 20));
	assert.deepStrictEqual(stepLongRuns(S, W, H, { ok: () => true }), { stepped: 0, left: 0 });
});

test('where no step of 6 tiles has ground, a step of 4 breaks the run (a run of 19 past a town, S295)', () => {
	const R = new Set(); for (let x = 8; x < 27; x++) R.add(at(x, 20));
	const r = stepLongRuns(R, W, H, { ok: c => Math.floor(c / W) === 21 && c % W >= 21 && c % W <= 24 });
	assert.deepStrictEqual(r, { stepped: 1, left: 0 }, JSON.stringify(r));
	assert.ok(longest(R) <= 18 && whole(R, at(8, 20)) && R.has(at(26, 20)) && R.has(at(22, 21)) && !R.has(at(22, 20)));
});

test('stepLateRuns: a run made longer by a later join gets its step on the finished map; a tile beside a building\'s entry or a stack stays, one beside a chest may move', () => {
	const { stepLateRuns } = require('../src/biome/roadruns'), { blockingCells, visitableCells } = require('../src/biome/content');
	const W2 = 40, H2 = 40, thing = (type, x, y) => ({ type, x, y, l: 0, template: { mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } });
	const go = objects => {
		const roadCells = new Set([...Array(25)].map((_, i) => (i + 7) * W2 + 20)), plan = { zone: new Int32Array(W2 * H2), roadCells, objects, p: {} }, r = stepLateRuns(plan, W2, H2, 0, { blockingCells, visitableCells });
		let longest = 0; for (const c of roadCells) { if (roadCells.has(c - W2)) continue; let n = 1; while (roadCells.has(c + n * W2)) n++; longest = Math.max(longest, n); }
		return { r, longest, roadCells };
	};
	const bare = go([]); assert.ok(bare.longest <= 18 && bare.r.stepped === 1, JSON.stringify(bare.r));
	const chests = go([thing('treasureChest', 19, 14), thing('treasureChest', 21, 24)]); assert.ok(chests.longest <= 18);
	assert.ok(!chests.roadCells.has(14 * W2 + 19) && !chests.roadCells.has(24 * W2 + 21), 'no road under a chest');
	// stacks all along the road: every tile of it stays
	const held = go([...Array(9)].map((_, i) => thing('monster', 19, 7 + 3 * i))); assert.strictEqual(held.r.stepped, 0); assert.strictEqual(held.longest, 25);
});

test('a run between woods takes a step where scenery alone stands beside it, and names the tiles (S746, S428)', () => {
	const { stepLateRuns } = require('../src/biome/roadruns'), W = 60, H = 20, at = (x, y) => y * W + x, tpl = { mask: ['B'] }, objects = []; for (let x = 1; x < 59; x++) for (const y of [8, 9, 11, 12]) objects.push({ type: 'mountain', l: 0, x, y, template: tpl });
	const run = clear => { const roadCells = new Set(); for (let x = 2; x < 58; x++) roadCells.add(at(x, 10)); const r = stepLateRuns({ roadCells, zone: new Int16Array(W * H), objects, p: {} }, W, H, 0, { blockingCells: (t, x, y) => [[x, y]], visitableCells: () => [], clear }); let most = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let n = 0; while (roadCells.has(at(x + n, y)) && x + n < W) n++; most = Math.max(most, n); } return [r, most, roadCells]; };
	const [a, long] = run(null); assert.deepStrictEqual([a.stepped, long, a.cleared.length], [0, 56, 0]); const [b, now, roads] = run(() => true); assert.ok(b.stepped >= 2 && now <= 18, `${now} tiles`); assert.ok(b.cleared.length >= 12 && b.cleared.every(c => roads.has(c)));
});
