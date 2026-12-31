/**
 * road-swing.test.js (S752, S730)
 *
 * Roads cut their corners in slants and bend on long stretches (biome/roadswing.js): right angles between two long legs go, the road stays one road from end to end, one tile wide, on open ground, and what has to keep its road keeps it.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { swing, openRings, formTo } = require('../src/biome/roadswing');
const { xorshift } = require('../src/wfc/solver');

const W = 60, H = 50, at = (x, y) => y * W + x, line = (...p) => { const s = new Set(); for (let i = 1; i < p.length; i++) { let [x, y] = p[i - 1]; const [X, Y] = p[i]; s.add(at(x, y)); while (x !== X || y !== Y) { x += Math.sign(X - x); y += Math.sign(Y - y); s.add(at(x, y)); } } return s; };
const beside = c => [c - 1, c + 1, c - W, c + W].filter(q => q >= 0 && q < W * H && Math.abs(q % W - c % W) <= 1);
const joined = (s, a, b) => { const seen = new Set([a]), q = [a]; for (let h = 0; h < q.length; h++) for (const u of beside(q[h])) if (s.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } return seen.has(b) && seen.size === s.size; };
const wide = s => [...s].some(c => [0, 1, W, W + 1].every(d => s.has(c + d)));
// a town road that goes down, across and up round a patch, and a long straight one with a branch
const ring = line([5, 5], [5, 25], [25, 25], [25, 8]), net = new Set([...line([2, 40], [55, 40]), ...line([30, 40], [30, 30], [45, 30])]);

test('the right angles go, the road stays one road and one tile wide', () => {
	let before = 0, after = 0; for (let seed = 1; seed <= 20; seed++) for (const [cells, a, b] of [[ring, at(5, 5), at(25, 8)], [net, at(2, 40), at(45, 30)]]) {
		const r = swing({ W, H, cells, open: () => true, fixed: () => false, rng: xorshift(seed * 77) }); before += r.before; after += r.after; assert.ok(joined(r.cells, a, b), `seed ${seed}: the road is torn`); assert.ok(!wide(r.cells), `seed ${seed}: two tiles wide`); }
	assert.ok(before >= 60, `${before}`); assert.ok(after <= 0.1 * before, `${after} right angles left of ${before}`);
});

test('nothing but open ground is taken, and a fixed tile keeps its road', () => {
	const wall = new Set(); for (let y = 0; y < 24; y++) for (let x = 6; x < 25; x++) wall.add(at(x, y)); const gate = new Set([at(5, 5), at(25, 25), at(12, 40), at(40, 30)]);
	for (let seed = 1; seed <= 20; seed++) for (const cells of [ring, net]) { const r = swing({ W, H, cells, open: c => !wall.has(c), fixed: c => gate.has(c), rng: xorshift(seed * 31) }); for (const c of r.cells) assert.ok(!wall.has(c) || cells.has(c), `seed ${seed}: over a wall`); for (const c of gate) if (cells.has(c)) assert.ok(r.cells.has(c), `seed ${seed}: ${c % W},${(c / W) | 0} lost its road`); }
	const shut = swing({ W, H, cells: ring, open: () => false, fixed: () => false, rng: xorshift(3) }); assert.deepStrictEqual([...shut.cells].sort((a, b) => a - b), [...ring].sort((a, b) => a - b), 'with no room the road stays');
});

test('the same seed swings the same way, and a new tile knows the one it comes from', () => {
	const run = s => swing({ W, H, cells: ring, open: () => true, fixed: () => false, rng: xorshift(s) }), a = run(9), b = run(9); assert.deepStrictEqual([...a.cells], [...b.cells]); for (const c of a.cells) if (!ring.has(c)) assert.ok(ring.has(a.from.get(c)) || a.from.has(a.from.get(c)), `${c}`);
});

const warm = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let k = 0; k < 8; k++) r(); return r; };

test('through a wood only where both sides are one ground already', () => {
	// a wood three tiles thick lies along the inside of the bend and shuts a yard off from the road
	const wood = new Set(); for (let y = 2; y < 25; y++) for (let x = 6; x < 25; x++) if (x < 9 || y > 21 || x > 21 || y < 5) wood.add(at(x, y)); const yard = c => c % W > 8 && c % W < 22 && c >= 5 * W && c < 22 * W;
	const run = (seed, region) => swing({ W, H, cells: ring, open: c => !wood.has(c) && !yard(c), fixed: () => false, soft: c => wood.has(c), region: c => (wood.has(c) ? -1 : region(c)), rng: warm(seed) });
	const reaches = cells => { const seen = new Set([at(2, 40)]), q = [at(2, 40)]; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, c = at(x, y); if (x < 0 || y < 0 || x >= W || y >= H || seen.has(c) || (wood.has(c) && !cells.has(c))) continue; seen.add(c); q.push(c); } return [...seen].some(yard); };
	let through = 0; for (let seed = 1; seed <= 30; seed++) { const two = run(seed, c => (yard(c) ? 1 : 0)); assert.ok(!reaches(two.cells), `seed ${seed}: a way into the yard`); if ([...run(seed, () => 0).cells].some(c => wood.has(c))) through++; } assert.ok(through >= 20, `${through} of 30 went through the wood where it is allowed`);
});

test('a corner that is cut is gone: every one counted was a corner before and none after', () => {
	for (let seed = 1; seed <= 30; seed++) { const small = line([10, 10], [14, 10], [14, 14]), r = swing({ W, H, cells: small, open: () => true, fixed: () => false, rng: warm(seed) }); assert.strictEqual(r.before, 1); assert.ok(r.corners <= 1, `seed ${seed}: one corner cut ${r.corners} times`); assert.strictEqual(r.after, 0); assert.ok(!r.cells.has(at(14, 10))); }
});

test('a long straight road bends', () => { let bends = 0; const cells = line([2, 20], [57, 20]); for (let seed = 1; seed <= 10; seed++) bends += swing({ W, H, cells, open: () => true, fixed: () => false, rng: warm(seed) }).bends; assert.ok(bends >= 10, `${bends} bends on ten roads of 56 tiles`); });

const { relay } = require('../src/biome/roadswing');
test('a stretch laid anew joins the same ends over open ground, one tile wide, and no road gets lost', () => {
	const wall = new Set(); for (let y = 30; y < 38; y++) for (let x = 0; x < 52; x++) if (x < 20 || x > 24) wall.add(at(x, y)); const gate = new Set([at(5, 5), at(2, 45)]), cells = new Set([...line([5, 5], [22, 5], [22, 45], [2, 45]), ...line([22, 20], [50, 20], [50, 8])]);
	let moved = 0; for (let seed = 1; seed <= 25; seed++) { const r = relay({ W, H, cells, open: c => !wall.has(c), fixed: c => gate.has(c), rng: warm(seed) }); assert.ok(joined(r.cells, at(5, 5), at(2, 45)) && r.cells.has(at(50, 8)), `seed ${seed}: torn`); assert.ok(!wide(r.cells), `seed ${seed}: two tiles wide`); for (const c of r.cells) assert.ok(!wall.has(c), `seed ${seed}: over a wall`); for (const c of gate) assert.ok(r.cells.has(c)); assert.ok(r.cells.size <= 1.5 * cells.size + 12); moved += [...r.cells].filter(c => !cells.has(c)).length; }
	assert.ok(moved > 25 * 30, `${moved} tiles moved on 25 maps`);
});

test('a road does not double: a square of four loses a tile, a ring round one tile its longer side, and all of it still hangs together', () => {
	const { unknot } = require('../src/biome/roadswing'), W1 = 12, H1 = 9, of = rows => { const R = new Set(); rows.forEach((r, y) => [...r].forEach((k, x) => { if (k === '#') R.add(y * W1 + x); })); return R; }, show = R => [...Array(H1)].map((_, y) => [...Array(W1)].map((_, x) => (R.has(y * W1 + x) ? '#' : '.')).join(''));
	const joined = R => { const q = [[...R][0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const d of [1, -1, W1, -W1]) { const u = q[h] + d; if (R.has(u) && !met.has(u)) { met.add(u); q.push(u); } } return met.size === R.size; };
	const square = of(['............', '..#####.....', '..#..##.....', '..#...#.....', '..#...####..']); assert.strictEqual(unknot({ W: W1, H: H1, cells: square }), 1); assert.ok(joined(square)); assert.ok(!show(square).some((r, y, l) => y && /##/.test(r) && [...r].some((k, x) => x && k === '#' && r[x - 1] === '#' && l[y - 1][x] === '#' && l[y - 1][x - 1] === '#')), show(square).join('\n'));
	const ring = of(['............', '.####.......', '....###.....', '....#.#.....', '....#####...']); const was = ring.size, n = unknot({ W: W1, H: H1, cells: ring }); assert.ok(n >= 1 && ring.size === was - n); assert.ok(joined(ring) && ring.has(1 * W1 + 1) && ring.has(4 * W1 + 8), show(ring).join('\n'));
	// what is fixed stays, and a road that does not double is left as it is
	const held = of(['............', '..##........', '..##........']); assert.strictEqual(unknot({ W: W1, H: H1, cells: held, fixed: () => true }), 0); const plain = of(['............', '..####......', '.....#......', '.....####...']); assert.strictEqual(unknot({ W: W1, H: H1, cells: plain }), 0);
});

test('a road waves only where something is in its way', () => {
	const G1 = 40, wave = [...Array(30)].flatMap((_, i) => { const x = 5 + i, y = i < 8 ? 20 : i < 16 ? 17 : i < 24 ? 20 : 17, l = [y * G1 + x]; if (i === 8 || i === 24) l.push(19 * G1 + x, 18 * G1 + x, 20 * G1 + x); if (i === 16) l.push(18 * G1 + x, 19 * G1 + x, 17 * G1 + x); return l; });
	const turns = R => { const l = [...R].sort((a, b) => a % G1 - b % G1 || a - b), ys = new Map(); for (const c of l) { const x = c % G1; if (!ys.has(x)) ys.set(x, []); ys.get(x).push((c / G1) | 0); } const m = [...ys.values()].map(v => v.reduce((a, b) => a + b, 0) / v.length); let n = 0, last = 0; for (let i = 1; i < m.length; i++) { const d = Math.sign(m[i] - m[i - 1]); if (d && last && d !== last) n++; if (d) last = d; } return n; };
	let free = 0, held = 0; for (let seed = 1; seed <= 10; seed++) {
		const a = swing({ W: G1, H: G1, cells: new Set(wave), open: () => true, fixed: () => false, rng: xorshift(seed * 53) }); free += turns(a.cells); assert.ok(a.calmed >= 1, `seed ${seed}`);
		// woods in every bend: the way has its reason and stays
		const wood = c => { const x = c % G1, y = (c / G1) | 0; return (x >= 5 && x <= 12 && y <= 19) || (x >= 14 && x <= 20 && y >= 18) || (x >= 22 && x <= 28 && y <= 19) || (x >= 30 && y >= 18); }; const b = swing({ W: G1, H: G1, cells: new Set(wave), open: c => !wood(c), fixed: () => false, rng: xorshift(seed * 53) }); held += turns(b.cells); }
	assert.ok(free <= 6, `${free} turns left on ten open maps`); assert.ok(held >= 20, `${held} turns round the woods of ten maps`);
});

test('a net keeps as many rings as drawn, every door it had and all of them joined; tails that end at nothing go', () => {
	// three meshes side by side, doors at some crossings and at the end of two arms, a stack on one stretch
	const mesh = new Set([...line([5, 5], [50, 5]), ...line([5, 20], [50, 20]), ...line([5, 35], [50, 35]), ...line([5, 5], [5, 35]), ...line([20, 5], [20, 35]), ...line([35, 5], [35, 35]), ...line([50, 5], [50, 35]), ...line([28, 35], [28, 44]), ...line([42, 5], [42, 1])]);
	const doors = [at(5, 5), at(50, 20), at(28, 44), at(42, 1), at(12, 20), at(20, 28)], door = c => doors.includes(c), rings = s => { let e = 0, f = 0; for (const c of s) { if (c % W < W - 1 && s.has(c + 1)) e++; if (s.has(c + W)) e++; if (c % W < W - 1 && s.has(c + 1) && s.has(c + W) && s.has(c + W + 1)) f++; } return e - s.size + 1 - f; };
	assert.strictEqual(rings(mesh), 6);
	for (let seed = 1; seed <= 20; seed++) for (const keep of [0, 1, 3]) {
		const r = openRings({ W, H, cells: mesh, door, stack: c => c === at(43, 20), rng: xorshift(seed * 91), keep }); assert.strictEqual(r.from, 6); assert.strictEqual(r.to, keep, `seed ${seed}: ${r.to} rings, ${keep} drawn`); assert.strictEqual(rings(r.cells), keep);
		for (const d of doors) assert.ok(r.cells.has(d), `seed ${seed}: a door lost its road`); assert.ok(joined(r.cells, doors[0], doors[1]), `seed ${seed}: the net is torn`); assert.strictEqual(r.off, mesh.size - r.cells.size);
		for (const c of r.cells) assert.ok(mesh.has(c)); for (const c of r.cells) if (beside(c).filter(u => r.cells.has(u)).length === 1) assert.ok(door(c) || c === at(42, 20) || c === at(43, 20) || c === at(44, 20), `seed ${seed}, ${keep} kept: a tail ends at nothing at ${c % W},${(c / W) | 0}`);
	}
	assert.strictEqual(openRings({ W, H, cells: mesh, door, rng: xorshift(4), keep: 9 }).cells.size, mesh.size, 'nothing to open');
});

test('the road runs as on the original: straight, on a slant and with right angles as often as asked, whole and as long as before', () => {
	const form = cells => formTo({ W, H, cells, open: () => false, fixed: () => true, rng: () => 0.5, goal: [0, 0, 0], tries: 0 }).was, wall = new Set([at(13, 33), at(38, 34)]), gate = new Set([at(5, 5), at(25, 8), at(2, 40), at(45, 30)]);
	for (let seed = 1; seed <= 12; seed++) for (const goal of [[60, 19, 1], [78, 9, 2]]) {
		const r = formTo({ W, H, cells: ring, open: c => !wall.has(c), fixed: c => gate.has(c), rng: xorshift(seed * 57), goal }), now = form(r.cells); r.now.forEach((v, j) => assert.ok(Math.abs(v - now[j]) < 1e-9, `seed ${seed}: count ${j} kept as ${v}, read as ${now[j]}`));
		assert.ok(joined(r.cells, at(5, 5), at(25, 8)), `seed ${seed}: the road is torn`); assert.ok(!wide(r.cells)); assert.strictEqual(r.cells.size, ring.size); for (const c of r.cells) assert.ok(!wall.has(c)); for (const c of gate) if (ring.has(c)) assert.ok(r.cells.has(c), `seed ${seed}: ${c % W},${(c / W) | 0} lost its road`);
		assert.ok(Math.abs(now[0] - goal[0]) < 9 && Math.abs(now[1] - goal[1]) < 8, `seed ${seed}: ${now.map(v => v.toFixed(0))} of ${goal}`); for (const [to, was] of r.from) { assert.ok(!ring.has(to)); assert.ok(ring.has(was)); }
	}
	const shut = formTo({ W, H, cells: net, open: () => false, fixed: () => false, rng: xorshift(3), goal: [30, 30, 0] }); assert.deepStrictEqual([...shut.cells].sort((a, b) => a - b), [...net].sort((a, b) => a - b), 'with no room the road stays');
});

test('a road ends at a building or passes beside it, never through it, and the building keeps its road (S796)', () => {
	const { endAtDoors } = require('../src/biome/roadswing'), D4 = [1, -1, W, -W], on = (R, c) => D4.filter(d => R.has(c + d)).length, whole = (R, skip) => { const l = [...R].filter(c => c !== skip), q = [l[0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const d of D4) { const u = q[h] + d; if (R.has(u) && u !== skip && !met.has(u)) { met.add(u); q.push(u); } } return met.size === l.length; };
	const door = at(20, 20), sides = [at(20, 21), at(21, 20), at(19, 20)], back = new Set([at(19, 19), at(20, 19), at(18, 20), at(19, 20)]), open = c => c !== door && !back.has(c), run = (cells, seed, more = {}) => endAtDoors({ W, H, cells, doors: [{ at: door, sides }], open, rng: xorshift(seed), ...more });
	// the player's obelisk: up to the door from below and on to the side; the same with a fork at the side; and a road that goes on through the back
	const cases = { obelisk: [...line([10, 21], [20, 21]), door, ...line([21, 20], [21, 10])], fork: [...line([10, 21], [20, 21]), door, ...line([21, 20], [30, 20]), ...line([21, 20], [21, 10])], back: [...line([20, 30], [20, 21]), door, ...line([20, 19], [20, 10])] };
	for (const [name, l] of Object.entries(cases)) for (let seed = 1; seed <= 20; seed++) {
		const cells = new Set(l), r = run(cells, seed), said = `${name}, seed ${seed}`; assert.strictEqual(r.led, 1, said); assert.ok(!r.cells.has(door) || on(r.cells, door) === 1, `${said}: the road runs on through the door`); assert.ok(sides.some(c => r.cells.has(c)), `${said}: no road at the door`); assert.ok(whole(r.cells, door), `${said}: the road is torn`);
		for (const c of [l[0], l[l.length - 1]]) assert.ok(r.cells.has(c), said); for (const c of r.cells) assert.ok(cells.has(c) || open(c), said); for (const [to, was] of r.from) { assert.ok(!cells.has(to)); assert.ok(cells.has(was)); } }
	// a road that ends there, and one that passes in front, stay as they are; with walls all round it nothing is torn
	for (const l of [[...line([10, 21], [20, 21]), door], line([10, 21], [30, 21])]) { const r = run(new Set(l), 3); assert.strictEqual(r.led, 0); assert.deepStrictEqual([...r.cells], [...new Set(l)]); }
	const shut = run(new Set(cases.obelisk), 3, { open: () => false }); assert.strictEqual(shut.left, 1); assert.strictEqual(shut.cells.size, new Set(cases.obelisk).size);
	// a tree makes way where one ground lies all round it, and not where it parts two
	const tree = at(21, 21), wood = c => c !== at(21, 21) ? c % W >= 20 && c !== door && !cases.obelisk.includes(c) : true, more = k => ({ open: c => open(c) && !wood(c) && c % W > 17 && ((c / W) | 0) < 21, soft: c => c === tree, region: c => (c === at(22, 22) ? k : c === at(20, 21) || c === at(21, 20) ? 1 : -1) });
	assert.ok(run(new Set(cases.obelisk), 5, more(1)).cells.has(tree)); assert.strictEqual(run(new Set(cases.obelisk), 5, more(2)).left, 1);
});

test('a ring of road round nothing opens, one round two buildings stays, and no door and no road is parted (R8)', () => {
	const { openIdle } = require('../src/biome/roadswing'), box = (x, y, w, h) => [...line([x, y], [x + w, y]), ...line([x, y + h], [x + w, y + h]), ...line([x, y], [x, y + h]), ...line([x + w, y], [x + w, y + h])];
	const cells = new Set([...box(5, 5, 10, 8), ...box(25, 5, 10, 8), ...line([15, 9], [25, 9]), ...line([2, 5], [5, 5])]), doors = [at(5, 9), at(30, 5), at(2, 5)], things = [[at(8, 8)], [at(28, 8), at(29, 8)], [at(31, 11)]];
	const r = openIdle({ W, H, cells, door: c => doors.includes(c), things }); assert.strictEqual(r.opened, 1); assert.strictEqual(r.off, cells.size - r.cells.size); for (const d of doors) { assert.ok(r.cells.has(d)); assert.ok(joined(r.cells, doors[0], d)); }
	for (const c of box(25, 5, 10, 8)) assert.ok(r.cells.has(c), 'the ring round two buildings'); assert.ok(box(5, 5, 10, 8).some(c => !r.cells.has(c)));
	const held = openIdle({ W, H, cells, door: c => doors.includes(c), things, fixed: () => true }); assert.strictEqual(held.opened, 0); assert.strictEqual(held.cells.size, cells.size);
});

test('no road runs dead straight for more than 18 tiles where the ground beside it is open (R10)', () => {
	const { stepLong } = require('../src/biome/roadswing'), longest = R => { let m = 0; for (const [d, s, A, B] of [[1, W, W, H], [W, 1, H, W]]) for (let b = 0; b < B; b++) for (let a = 0, n = 0; a < A; a++) { n = R.has(b * s + a * d) ? n + 1 : 0; m = Math.max(m, n); } return m; };
	for (const cells of [new Set(line([5, 20], [45, 20])), new Set([...line([12, 2], [12, 38]), ...line([12, 9], [20, 9])])]) { const r = stepLong({ W, H, cells, open: () => true }); assert.ok(r.stepped >= 1); assert.ok(longest(r.cells) <= 18, `${longest(r.cells)}`); assert.ok(!wide(r.cells)); const l = [...cells]; assert.ok(joined(r.cells, l[0], l[l.length - 1])); }
	const held = stepLong({ W, H, cells: new Set(line([5, 20], [45, 20])), open: () => false }); assert.strictEqual(held.stepped, 0); assert.ok(held.left >= 1);
});
test('no road lies under a portal\'s picture, and none on a portal whose other end has none (R5, R6)', () => {
	const { endAtDoors } = require('../src/biome/roadswing'), W = 15, H = 15, at = (x, y) => y * W + x, line = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(y => at(7, y))), door = at(7, 7), pic = new Set([at(6, 6), at(7, 6), at(6, 7)]), sides = [at(7, 8), at(8, 7), at(6, 7), at(7, 6)];
	const go = more => endAtDoors({ W, H, cells: line, doors: [{ at: door, sides, pic, ...more }], open: c => c !== door, rng: () => 0.5 }).cells, joined = R => { const q = [at(7, 2)], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of [q[h] + 1, q[h] - 1, q[h] + W, q[h] - W]) if (R.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met.has(at(7, 12)); };
	const a = go({}), b = go({ bare: true }); for (const R of [a, b]) { for (const c of pic) assert.ok(!R.has(c), 'a tile under the picture has road'); assert.ok(joined(R), 'the road is torn'); }
	assert.ok(a.has(door)); assert.ok(!b.has(door));
	// a road that comes to it from the side, its last tiles but one under the picture; and one that ends on a portal without a road at its other end
	const bend = new Set([2, 3, 4, 5, 6, 7].map(y => at(6, y)).concat(door)), c = endAtDoors({ W, H, cells: bend, doors: [{ at: door, sides, pic: new Set([at(6, 6), at(7, 6)]) }], open: q => q !== door, rng: () => 0.5 }).cells; assert.ok(c.has(door)); assert.ok(!c.has(at(6, 6)) && !c.has(at(7, 6)));
	assert.ok(!endAtDoors({ W, H, cells: bend, doors: [{ at: door, sides, pic: new Set(), bare: true }], open: q => q !== door, rng: () => 0.5 }).cells.has(door));
	// its guard's ring lets no road round it: the branch goes back to its fork, the road it left stays whole
	const fork = new Set([3, 4, 5, 6, 7, 8, 9, 10].map(x => at(x, 3)).concat([4, 5, 6, 7, 8].map(y => at(6, y)), [at(7, 8), door])), d = endAtDoors({ W, H, cells: fork, doors: [{ at: door, sides, pic, bare: true }], open: () => false, rng: () => 0.5 }).cells; assert.deepStrictEqual([...d].sort((p, q) => p - q), [3, 4, 5, 6, 7, 8, 9, 10].map(x => at(x, 3)));
});
test('from one piece of ground to the next a road goes through one passage (S850)', () => {
	const { onePassage } = require('../src/biome/roadswing'), W = 30, H = 30, at = (x, y) => y * W + x, piece = c => (((c / W) | 0) < 15 ? 0 : 1), line = (x0, y0, x1, y1) => { const l = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) l.push(at(x, y)); return l; };
	const cross = R => [...R].filter(c => ((c / W) | 0) === 14 && R.has(c + W)).length, whole = R => { const q = [[...R][0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of [q[h] + 1, q[h] - 1, q[h] + W, q[h] - W]) if (R.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met.size === R.size; }, run = (cells, more = {}) => onePassage({ W, H, cells: new Set(cells), piece, open: () => true, rng: xorshift(9), ...more });
	// a ring over the line in two places loses one of them, and nothing is torn
	const ring = run([...line(5, 5, 20, 5), ...line(5, 25, 20, 25), ...line(5, 5, 5, 25), ...line(20, 5, 20, 25)], { door: c => [at(5, 5), at(20, 5), at(5, 25), at(20, 25)].includes(c) }); assert.strictEqual(ring.was, 2); assert.strictEqual(ring.now, 1); assert.strictEqual(cross(ring.cells), 1); assert.ok(whole(ring.cells));
	// two arms of one road, each over the line to a door of its own: the second comes to the first one's passage inside the land
	const doors = new Set([at(5, 5), at(5, 25), at(14, 25)]), arms = run([...line(5, 5, 14, 5), ...line(5, 5, 5, 25), ...line(14, 5, 14, 25)], { door: c => doors.has(c) }); assert.strictEqual(arms.now, 1); assert.ok(whole(arms.cells)); for (const d of doors) assert.ok(arms.cells.has(d)); assert.strictEqual(arms.joined, 1);
	// too far apart they part, and what is left ends at a door; an original with two passages keeps both
	const far = run([...line(2, 5, 27, 5), ...line(2, 5, 2, 25), ...line(27, 5, 27, 25)], { door: c => c === at(2, 25) || c === at(27, 25) || c === at(2, 5) }); assert.strictEqual(far.now, 1); assert.strictEqual(far.parted, 1);
	// two ends that would face each other over the line within four tiles: one goes back to the door before it
	const gap = run(line(5, 3, 5, 27), { goal: 0, door: c => [at(5, 3), at(5, 9), at(5, 13), at(5, 16), at(5, 27)].includes(c), houses: [[5, 3], [5, 9], [5, 13], [5, 16], [5, 27]].map(v => ({ at: [at(...v)], keep: v[1] === 27 })) }).cells, rows = [...gap].map(c => (c / W) | 0), up = Math.max(...rows.filter(y => y < 15)), low = Math.min(...rows.filter(y => y > 14)); assert.ok(low - up > 4, `${up} to ${low}`);
	// what serves one building alone after the cut goes too, a castle's stays
	const near1 = [at(2, 25), at(27, 5), at(2, 5)], lone = keep => run([...line(2, 5, 27, 5), ...line(2, 5, 2, 25)], { goal: 0, door: c => near1.includes(c), houses: near1.map((c, i) => ({ at: [c], keep: keep && !i })) }).cells; assert.ok(!lone(false).has(at(2, 25))); assert.ok(lone(true).has(at(2, 25))); assert.ok(lone(false).has(at(15, 5)));
	assert.strictEqual(run([...line(5, 5, 20, 5), ...line(5, 5, 5, 25), ...line(20, 5, 20, 25)], { cap: 2 }).now, 2); assert.strictEqual(run([...line(5, 5, 5, 25)], { goal: 0 }).now, 0);
});
test('no road lies under a castle\'s picture but at its gate (S850)', () => {
	const { clearOf } = require('../src/biome/roadswing'), W = 30, H = 30, at = (x, y) => y * W + x, pic = new Set(); for (let y = 10; y <= 14; y++) for (let x = 10; x <= 15; x++) if (!(x === 13 && y >= 14)) pic.add(at(x, y));
	const whole = R => { const q = [[...R][0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of [q[h] + 1, q[h] - 1, q[h] + W, q[h] - W]) if (R.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met.size === R.size; };
	const doors = [at(10, 3), at(10, 25)], road = new Set(); for (let y = 3; y <= 25; y++) road.add(at(10, y)); const r = clearOf({ W, H, cells: road, pics: [pic], door: c => doors.includes(c), open: c => !pic.has(c), rng: xorshift(4) }); for (const c of pic) assert.ok(!r.cells.has(c)); assert.ok(whole(r.cells)); for (const d of doors) assert.ok(r.cells.has(d)); assert.strictEqual(r.moved, 1);
	const shut = clearOf({ W, H, cells: road, pics: [pic], door: c => doors.includes(c), open: () => false, rng: xorshift(4) }); assert.strictEqual(shut.left, 1); assert.deepStrictEqual([...shut.cells], [...road]);
});
test('a passage closes only when every castle and town stays on the net it was on (S850)', () => {
	const { onePassage, rejoin, netsOf, keepsNets } = require('../src/biome/roadswing'), W = 60, H = 30, at = (x, y) => y * W + x, piece = c => (((c / W) | 0) < 15 ? 0 : 1), line = (x0, y0, x1, y1) => { const l = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) l.push(at(x, y)); return l; };
	// two starts above and two below, joined over the line at both sides of the map, far apart
	const cells = new Set([...line(3, 5, 55, 5), ...line(3, 5, 3, 25), ...line(55, 5, 55, 25)]), gates = [[3, 5], [55, 5], [3, 25], [55, 25]], towns = gates.map(([x, y]) => [at(x, y)]), door = c => towns.some(t => t[0] === c), was = netsOf({ W, H, cells, towns }), whole = R => keepsNets(was, netsOf({ W, H, cells: R, towns }));
	const a = onePassage({ W, H, cells, piece, door, open: () => true, rng: xorshift(5), towns }); assert.strictEqual(a.now, 1); assert.ok(whole(a.cells)); assert.strictEqual(a.joined, 1); assert.strictEqual(a.parted, 0);
	// no way inside the lower land: both passages stay
	const wall = c => c % W === 30 && ((c / W) | 0) > 14, b = onePassage({ W, H, cells, piece, door, open: c => !wall(c), rng: xorshift(5), towns }); assert.strictEqual(b.now, 2); assert.ok(whole(b.cells));
	assert.strictEqual(onePassage({ W, H, cells, piece, door, open: c => !wall(c), rng: xorshift(5), towns, goal: 0 }).now, 2);
	// a net that later steps tore is joined again, and what cannot be is counted
	const torn = new Set([...cells].filter(c => c !== at(20, 5) && c !== at(21, 5))), r = rejoin({ W, H, cells: torn, towns, was, open: () => true, rng: xorshift(5) }); assert.ok(whole(r.cells)); assert.strictEqual(r.left, 0); assert.ok(rejoin({ W, H, cells: torn, towns, was, open: () => false, rng: xorshift(5) }).left > 0);
});
