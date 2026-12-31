/**
 * road-arms.test.js (S824)
 *
 * A net has no more roads to mines than its original (biome/roadarms.js), two arms side by side become one, no castle loses its net or its road, and a river keeps one kind of water from end to end (biome/rivershape.js oneKind). No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { spareArms, oneOfTwo, sideBySide, endsOf } = require('../src/biome/roadarms');
const { netsOf } = require('../src/biome/roadswing');
const { oneKind } = require('../src/biome/rivershape');
const { drawCharacter } = require('../src/biome/bodies');
const { xorshift } = require('../src/wfc/solver');

const W = 60, H = 50, at = (x, y) => y * W + x, line = (...p) => { const s = new Set(); for (let i = 1; i < p.length; i++) { let [x, y] = p[i - 1]; const [X, Y] = p[i]; s.add(at(x, y)); while (x !== X || y !== Y) { if (x !== X) x += Math.sign(X - x); else y += Math.sign(Y - y); s.add(at(x, y)); } } return s; };
const join = (...l) => new Set(l.flatMap(s => [...s]));
// two castles at the ends of one road, three arms from it to mines, one of them on past a line between two grounds
const castles = [[at(5, 25), at(5, 24)], [at(55, 25), at(55, 24)]], gates = new Set(castles.flat()), road = line([5, 25], [55, 25]);
const net = join(road, line([15, 25], [15, 35]), line([30, 25], [30, 10]), line([45, 25], [45, 40]));
const base = { W, H, gate: c => gates.has(c), towns: castles };

test('the arms over the number go, the road between the castles stays', () => {
	for (let seed = 1; seed <= 20; seed++) for (const goal of [0, 1, 2, 3, 5]) {
		const r = spareArms({ ...base, cells: net, goal, rng: xorshift(seed * 91) });
		assert.strictEqual(r.was, 3); assert.strictEqual(r.now, Math.min(3, goal)); assert.strictEqual(endsOf({ W, H, cells: r.cells, gate: base.gate }), Math.min(3, goal));
		for (const c of road) assert.ok(r.cells.has(c), `seed ${seed}: the road between the castles lost ${c % W},${(c / W) | 0}`);
	}
});

test('an arm that is a way to another ground stays while the map has no more of those than its original', () => {
	const piece = c => (((c / W) | 0) < 15 ? 1 : 0);
	for (let seed = 1; seed <= 20; seed++) {
		assert.ok(spareArms({ ...base, cells: net, goal: 0, piece, passes: 1, rng: xorshift(seed * 91) }).cells.has(at(30, 10)), 'the only way to the other ground went');
		assert.ok(!spareArms({ ...base, cells: net, goal: 0, piece, passes: 0, rng: xorshift(seed * 91) }).cells.has(at(30, 10)), 'it stays though the original has no such way');
	}
});

test('a castle whose one road leads to a mine keeps it (S295)', () => {
	const own = line([5, 25], [5, 30], [20, 30]), r = spareArms({ W, H, cells: own, gate: base.gate, towns: [castles[0]], goal: 0, rng: xorshift(5) });
	assert.deepStrictEqual([...r.cells].sort((a, b) => a - b), [...own].sort((a, b) => a - b));
});

test('of two arms side by side one is left, and both castles stay on one net', () => {
	// from the crossroads at the left two roads run to the right four tiles apart, the upper one to a castle at (55,25), the lower one to a castle at (55,29)
	const two = [[at(55, 25)], [at(55, 29)]], g = new Set(two.flat()), cells = join(line([5, 27], [10, 27], [10, 25], [55, 25]), line([10, 27], [10, 29], [55, 29]));
	for (let seed = 1; seed <= 10; seed++) {
		const r = oneOfTwo({ W, H, cells, gate: c => g.has(c), towns: two, open: () => true, goal: 10, reach: 6, rng: xorshift(seed * 17) }), n = netsOf({ W, H, cells: r.cells, towns: two });
		assert.ok(r.was > 50 && r.now < 0.5 * r.was, `seed ${seed}: ${r.was} percent side by side before, ${r.now} after`); assert.ok(n[0] >= 0 && n[0] === n[1], `seed ${seed}: the castles are on nets ${n}`);
		assert.strictEqual(sideBySide(W, H, r.cells, 6).size, Math.round(r.now * r.cells.size / 100));
	}
	const shut = oneOfTwo({ W, H, cells, gate: c => g.has(c), towns: two, open: () => false, goal: 10, rng: xorshift(3) }); assert.strictEqual(shut.joined, 0); assert.strictEqual(shut.cells.size, cells.size, 'with no open ground nothing is taken up');
});

test('every original has its own number of such roads', () => { for (let seed = 1; seed <= 200; seed++) { const a = drawCharacter(seed).arms; assert.ok(a.length === 3 && a.every(v => Number.isFinite(v) && v >= 0), `seed ${seed}: ${a}`); } });

test('a river keeps one kind of water: the longest stretch stays, a mill keeps its river', () => {
	const river = line([5, 10], [20, 10]), kind = c => (c % W < 9 ? 0 : 2), turn = c => c % W === 8 || c % W === 9;
	const off = oneKind({ W, H, river, kind, turn, keep: () => false }); assert.deepStrictEqual(off.map(c => c % W).sort((a, b) => a - b), [5, 6, 7, 8]);
	const mill = oneKind({ W, H, river, kind, turn, keep: c => c === at(5, 10) }), left = new Set([...river].filter(c => !mill.includes(c))); assert.ok(left.has(at(5, 10)), 'the mill lost its river');
	for (const c of left) for (const u of [c + 1, c - 1]) assert.ok(!left.has(u) || kind(u) === kind(c), 'two kinds of water touch');
	assert.deepStrictEqual(oneKind({ W, H, river, kind: () => 0, turn: () => false, keep: () => false }), []);
});

test('a castle keeps a road of ten tiles where its only one crosses to the next ground (S295), a road between two mines there goes', () => {
	const { onePassage } = require('../src/biome/roadswing'), piece = c => (((c / W) | 0) < 15 ? 1 : 0), own = line([10, 17], [10, 5]), mines = line([40, 22], [40, 6]), g = [[at(10, 17), at(10, 16)]];
	const door = c => c === at(10, 5) || c === at(40, 22) || c === at(40, 6);
	for (let seed = 1; seed <= 10; seed++) { const r = onePassage({ W, H, cells: join(own, mines), piece, cap: 1, goal: 0, door, open: () => false, towns: g, rng: xorshift(seed * 7) }); for (const c of own) assert.ok(r.cells.has(c), `seed ${seed}: the castle's road lost a tile`); assert.ok([...mines].some(c => !r.cells.has(c)), `seed ${seed}: the road between the mines stays`); }
});

test('a road out and back round nothing goes straight over, one that passes a door stays (S824)', () => {
	const { shortcuts } = require('../src/biome/roadarms'), u = line([8, 6], [8, 9], [10, 9], [10, 6], [10, 5], [30, 5]), a = shortcuts({ W, H, cells: u, open: () => true });
	assert.ok(a.cut >= 1 && a.cells.has(at(9, 6)) && !a.cells.has(at(9, 9)), `cut ${a.cut}`); assert.ok(a.cells.has(at(8, 6)) && a.cells.has(at(30, 5)));
	assert.strictEqual(shortcuts({ W, H, cells: u, open: () => true, keep: c => c === at(9, 9) }).cut, 0, 'the door in the bend lost its road'); assert.strictEqual(shortcuts({ W, H, cells: u, open: () => false }).cut, 0);
	assert.strictEqual(shortcuts({ W, H, cells: line([5, 5], [5, 20], [30, 20]), open: () => true }).cut, 0, 'a plain corner is no way back');
});

test('a small box of road is opened, a wide ring and a box with a door stay (S893)', () => {
	const { noBoxes } = require('../src/biome/roadarms'), W = 40, H = 40, at = (x, y) => y * W + x, line = (x0, y0, x1, y1) => { const l = []; for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) l.push(at(x, y)); return l; };
	const box = new Set([...line(2, 10, 30, 10), ...line(10, 10, 10, 15), ...line(10, 15, 15, 15), ...line(15, 10, 15, 15)]), wide = new Set([...line(2, 20, 38, 20), ...line(5, 20, 5, 36), ...line(5, 36, 34, 36), ...line(34, 20, 34, 36)]);
	const a = noBoxes({ W, H, cells: box }); assert.equal(a.boxes, 1); assert.ok(line(2, 10, 9, 10).every(c => a.cells.has(c)) && line(16, 10, 30, 10).every(c => a.cells.has(c))); const q = [at(2, 10)], met = new Set(q); for (let h = 0; h < q.length; h++) for (const d of [1, -1, W, -W]) if (a.cells.has(q[h] + d) && !met.has(q[h] + d)) { met.add(q[h] + d); q.push(q[h] + d); } assert.ok(met.has(at(30, 10)) && met.size === a.cells.size, 'the road fell apart');
	const ladder = new Set([...line(5, 25, 5, 35), ...line(7, 25, 7, 35), ...[25, 27, 29, 31, 33].map(y => at(6, y)), ...line(5, 24, 5, 24)]), l = noBoxes({ W, H, cells: ladder }); assert.ok(l.boxes >= 4 && [...l.cells].every(c => ![c + 1, c + W, c + W + 1].every(u => l.cells.has(u))), 'a ladder stays');
	assert.equal(noBoxes({ W, H, cells: wide }).off, 0); const far = noBoxes({ W, H, cells: box, door: c => c === at(12, 15) }); assert.ok(far.cells.has(at(12, 15)), 'a road to a door went');
});
