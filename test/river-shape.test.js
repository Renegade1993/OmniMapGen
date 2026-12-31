'use strict';
/**
 * The rivers of a planned map (biome/rivershape.js; S752, S780, S345, S449, S614): off the roads but for straight crossings, every end under a picture, runs as long as the original's, a river at every mill. No map is made here.
 */
const test = require('node:test'), assert = require('node:assert'), RS = require('../src/biome/rivershape');
const seeded = s => { let a = (s * 7919 + 17) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const W = 60, H = 60, at = (x, y) => y * W + x, row = (y, a, b) => Array.from({ length: b - a + 1 }, (_, i) => at(a + i, y)), col = (x, a, b) => Array.from({ length: b - a + 1 }, (_, i) => at(x, a + i)), xy = c => [c % W, (c / W) | 0], far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
const sides = (R, c) => [c - 1, c + 1, c - W, c + W].filter(q => R.has(q));

test('a river under a road, beside it or along it goes, and is joined again off the road or straight across it', () => {
	const road = new Set(row(30, 5, 54)), river = new Set([...col(20, 8, 28), ...row(29, 20, 34), ...row(30, 34, 34), ...col(34, 31, 50)]);
	for (let s = 1; s <= 20; s++) {
		const r = RS.clearOfRoads({ W, H, river, road: c => road.has(c), free: () => true, rng: seeded(s) }), R = r.river, on = [...R].filter(c => road.has(c)); assert.strictEqual(r.joined, 1, `seed ${s}`); assert.strictEqual(on.length, 1, `seed ${s}: ${on.length} tiles on the road`);
		const [x] = xy(on[0]); for (const d of [-2, -1, 1, 2]) assert.ok(R.has(at(x, 30 + d)), `seed ${s}: not straight over the road at ${x}`); assert.ok(!R.has(at(x - 1, 30)) && !R.has(at(x + 1, 30)));
		for (const c of R) { const d = Math.min(...[...road].map(q => far(c, q))); assert.ok(d >= 3 || xy(c)[0] === x, `seed ${s}: ${xy(c)} is ${d} from the road`); }
		const q = [at(20, 8)], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of sides(R, q[h])) if (!met.has(u)) { met.add(u); q.push(u); } assert.ok(met.has(at(34, 50)), `seed ${s}: the river is in two`); }
	// a crossing that is right stays as it is, and a river three tiles off a road for its whole length does not
	const good = new Set(col(25, 10, 50)); assert.deepStrictEqual([...RS.clearOfRoads({ W, H, river: good, road: c => road.has(c), free: () => true, rng: seeded(3) }).river].sort((a, b) => a - b), [...good].sort((a, b) => a - b));
	const along = RS.clearOfRoads({ W, H, river: new Set(row(33, 10, 40)), road: c => road.has(c), free: () => true, rng: seeded(4) }); assert.ok([...along.river].every(c => !row(33, 10, 40).includes(c) || sides(along.river, c).length < 2 || along.river.size < 8), 'it still runs along the road');
});

test('an end goes on under a picture near it, or back to one, and none ends beside a road', () => {
	const hid = new Set(); for (let y = 10; y < 14; y++) for (let x = 40; x < 45; x++) hid.add(at(x, y)); for (let y = 30; y < 34; y++) for (let x = 4; x < 8; x++) hid.add(at(x, y));
	for (let s = 1; s <= 20; s++) { const river = new Set(row(31, 6, 36)), r = RS.hideEnds({ W, H, river: new Set([...river, ...col(36, 15, 30)]), under: c => (hid.has(c) ? 1 : 0), free: () => true, rng: seeded(s) }), ends = [...r.river].filter(c => sides(r.river, c).length <= 1); assert.strictEqual(r.left, 0, `seed ${s}`); assert.ok(ends.length >= 2 && ends.every(c => hid.has(c)), `seed ${s}: ends at ${ends.map(xy).join(' ')}`); }
	const none = RS.hideEnds({ W, H, river: new Set(row(31, 6, 36)), under: c => (hid.has(c) ? 1 : 0), free: () => true, bar: c => c % W > 30, rng: seeded(2) }); assert.ok([...none.river].filter(c => sides(none.river, c).length <= 1).every(c => c % W <= 30), 'it ends where no river may');
	// off the map's edge it may run in the open
	assert.strictEqual(RS.hideEnds({ W, H, river: new Set(row(31, 5, 59)), under: c => (hid.has(c) ? 1 : 0), free: () => true, out: (c, d) => d === 0 && c % W === W - 1, rng: seeded(2) }).left, 0);
});

test('short bits of river between two pictures go, down to the number asked for, and a long stretch and a mill\'s own stay', () => {
	// a lying river under woods, seen at 5 and 6, at 10, at 14 (one covered tile from 16: one stretch of three), and from 30 to 41; a second river nobody sees
	const eye = new Set([5, 6, 10, 14, 16, 17, ...Array.from({ length: 12 }, (_, i) => 30 + i)].map(x => at(x, 20))), river = new Set([...row(20, 2, 45), ...row(40, 5, 15)]), seen = c => eye.has(c);
	const a = RS.noStubs({ W, H, river, seen, goal: 0, rng: seeded(3) }); assert.deepStrictEqual(a.stubs, [3, 0]); assert.ok([5, 6, 10, 14, 16, 17].every(x => !a.river.has(at(x, 20)))); assert.ok(Array.from({ length: 12 }, (_, i) => at(30 + i, 20)).every(c => a.river.has(c))); assert.ok(row(40, 5, 15).every(c => !a.river.has(c)));
	const b = RS.noStubs({ W, H, river, seen, goal: 100 / eye.size, rng: seeded(3) }); assert.deepStrictEqual(b.stubs, [3, 1]); assert.ok(b.river.has(at(16, 20)), 'the shortest go first');
	const c = RS.noStubs({ W, H, river, seen, keep: q => q === at(10, 20), goal: 0, rng: seeded(3) }); assert.ok(c.river.has(at(10, 20))); assert.strictEqual(c.stubs[1], 1);
	// one that leaves an end in the open stays, the others go all the same
	const d = RS.noStubs({ W, H, river, seen, goal: 0, rng: seeded(3), fits: R => (R.has(at(10, 20)) ? R : null) }); assert.deepStrictEqual(d.stubs, [3, 1]); assert.ok(d.river.has(at(10, 20)) && [5, 6, 14, 16, 17].every(x => !d.river.has(at(x, 20))));
});

test('the straight runs come to the lengths asked for, the ends stay and the river stays one', () => {
	const goal = new Array(16).fill(0); goal[1] = 25; goal[2] = 12; goal[10] = 15; goal[3] = 10; goal[11] = 8; goal[4] = 8; goal[12] = 6; goal[7] = 8; goal[15] = 8;
	const cells = []; for (let k = 0, x = 4, y = 4; k < 17; k++) { for (let i = 0; i < 3; i++) cells.push(at(x + i, y)); x += 2; for (let i = 1; i < 3; i++) cells.push(at(x, y + i)); y += 2; } const river = new Set(cells), r = RS.shapeRuns({ W, H, river, free: () => true, goal, rng: seeded(5) });
	assert.ok(r.cost[1] < 0.4 * r.cost[0], `off by ${r.cost.map(v => v.toFixed(0)).join(' -> ')}`); const ends = R => [...R].filter(c => sides(R, c).length === 1).sort((a, b) => a - b); assert.deepStrictEqual(ends(r.river), ends(river)); assert.ok(Math.abs(r.river.size / river.size - 1) < 0.12);
	const q = [cells[0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of sides(r.river, q[h])) if (!met.has(u)) { met.add(u); q.push(u); } assert.strictEqual(met.size, r.river.size);
});

test('a mill without a river gets one from its pool, and lost river tiles are laid away from the roads', () => {
	const pool = [at(20, 20), at(19, 20), at(18, 20)], hid = new Set(); for (let y = 30; y < 34; y++) for (let x = 24; x < 30; x++) hid.add(at(x, y));
	const r = RS.feedWheels({ W, H, river: new Set(), pools: [pool], under: c => (hid.has(c) ? 1 : 0), free: c => ((c / W) | 0) > 20, rng: seeded(1) }); assert.strictEqual(r.fed, 1); assert.ok(pool.some(c => r.river.has(c))); assert.ok([...r.river].some(c => hid.has(c)));
	// water in the pool alone is no river, and it stays where nothing better can be laid
	const p = { W, H, river: new Set(pool), pools: [pool], under: c => (hid.has(c) ? 1 : 0), rng: seeded(1) }, q = RS.feedWheels({ ...p, free: c => ((c / W) | 0) > 20 }); assert.strictEqual(q.fed, 1); assert.ok(q.river.size >= 5 && [...q.river].some(c => hid.has(c)));
	const no = RS.feedWheels({ ...p, free: () => false }); assert.deepStrictEqual([no.fed, no.dry, [...no.river].sort()], [0, 1, [...pool].sort()]);
	const wood = c => { const [x, y] = xy(c); return (x < 6 || x > 53 || (x > 26 && x < 33)) && y > 3 && y < 56; }, road = new Set(row(30, 0, 59)), more = RS.moreRivers({ W, H, river: new Set(), want: 60, free: () => true, near: c => (Math.abs(((c / W) | 0) - 30) <= 3 ? 1 : 0), wood, rng: seeded(6) });
	assert.ok(more.river.size >= 45 && more.river.size <= 75, `${more.river.size} tiles`); assert.ok([...more.river].every(c => [...road].every(q => far(q, c) > 3))); assert.ok([...more.river].filter(c => sides(more.river, c).length <= 1).every(wood));
});
