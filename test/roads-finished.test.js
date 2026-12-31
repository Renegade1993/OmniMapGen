'use strict';
// S944, S046, S477: the finished map's roads asked once more (biome/roadlast.js finishRoads), after the last pass that moves or takes a building
const { test } = require('node:test');
const assert = require('node:assert');
const { finishRoads, strictEnds } = require('../src/biome/roadlast');

const W = 20, H = 20, at = (x, y) => y * W + x, FRONT = [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const thing = (type, x, y, more = {}) => ({ type, x, y, template: { mask: ['A'], shut: /^(mountain|trees)$/.test(type), ...(more.body ? { body: more.body } : {}) }, ...more });
const d = { visitableCells: (t, x, y) => (t.shut ? [] : [[x, y]]), blockingCells: (t, x, y) => t.body || [[x, y]], allowedDirs: () => FRONT, isDecor: o => o.type === 'trees' };
const level = (l, cells, objects, dry = () => true) => ({ l, W, H, R: new Set(cells.map(([x, y]) => at(x, y))), objects, zone: new Int32Array(W * H), dry });
const line = (x0, x1, y) => Array.from({ length: x1 - x0 + 1 }, (_, i) => [x0 + i, y]);
const corners = R => [...R].filter(c => [1, -1].some(s => R.has(c + W + s) && !R.has(c + s) && !R.has(c + W))).length;

test('a corner step gets the tile that joins it; where none may lie, no two tiles are left touching at a corner', () => {
	const ends = [thing('town', 2, 4), thing('town', 12, 5)], a = level(0, [...line(2, 7, 5), ...line(8, 12, 6)], ends.slice());
	const r = finishRoads([a], d); assert.equal(corners(a.R), 0); assert.ok(a.R.has(at(8, 5)) || a.R.has(at(7, 6))); assert.equal(r.left.length, 0);
	const b = level(0, [...line(2, 7, 5), ...line(8, 12, 6)], [...ends, thing('mountain', 8, 5), thing('mountain', 7, 6)]);
	finishRoads([b], d); assert.equal(corners(b.R), 0); assert.ok(b.R.has(at(2, 5)) && b.R.has(at(12, 6)), 'both towns keep the road at their gates');
});

test('an end above a mine\'s door has not arrived there, one below or beside it has', () => {
	const roads = [...line(2, 9, 10), [9, 9], [9, 8], [9, 7]], above = level(0, roads, [thing('town', 2, 9), thing('mine', 9, 8 + 3, { body: [[9, 11], [8, 11], [10, 11]] })], c => c < 12 * W);
	above.R = new Set([...line(2, 9, 10)].map(([x, y]) => at(x, y))); finishRoads([above], d); assert.ok(!above.R.has(at(9, 10)) && !above.R.has(at(6, 10)) && above.R.has(at(2, 10)));
	const below = level(0, line(2, 9, 10), [thing('town', 2, 9), thing('mine', 9, 9)]); finishRoads([below], d); assert.equal(below.R.size, 8);
	const plan = { roadCells: new Set(line(2, 9, 10).map(([x, y]) => at(x, y))), objects: [thing('town', 2, 9), thing('mine', 9, 11, { body: [[9, 11], [8, 11], [10, 11]] })] };
	strictEnds(plan, W, H, 0, { ...d, blocked: new Uint8Array(W * H), clearScenery: () => 0 }); assert.ok(!plan.roadCells.has(at(9, 10)));
});

test('both doors of a pair have a road or neither, on two levels', () => {
	const gate = (l, y) => ({ ...thing('subterraneanGate', 10, y), _pair: 'g', l });
	const up = level(0, line(2, 10, 6), [thing('town', 2, 5), gate(0, 5)]); up.R.add(at(10, 5));
	const near = level(1, line(2, 6, 12), [thing('town', 2, 11), thing('mine', 6, 11), gate(1, 5)]);
	const r = finishRoads([up, near], d); assert.equal(r.doors, 1); assert.ok(up.R.has(at(10, 5)) && near.R.has(at(10, 5)));
	const up2 = level(0, line(2, 10, 6), [{ ...thing('town', 2, 5), options: { owner: 'red' } }, gate(0, 5)]); up2.R.add(at(10, 5));
	const shut = level(1, line(2, 6, 12), [thing('town', 2, 11), thing('mine', 6, 11), gate(1, 5)], c => c >= 9 * W || c === at(10, 5));
	const q = finishRoads([up2, shut], d); assert.equal(q.given, 1); assert.ok(!up2.R.has(at(10, 5)) && !shut.R.has(at(10, 5)) && up2.R.has(at(2, 6)));
});

test('one road tile on a portal\'s own door is no road: the door gets one, or the pair has none', () => {
	const gate = (l, y) => ({ ...thing('subterraneanGate', 10, y), _pair: 'g', l });
	const up = () => { const v = level(0, line(2, 10, 6), [{ ...thing('town', 2, 5), options: { owner: 'red' } }, gate(0, 5)]); v.R.add(at(10, 5)); return v; };
	const a = up(), b = level(1, [[10, 5], ...line(2, 6, 12)], [thing('town', 2, 11), thing('mine', 6, 11), gate(1, 5)]);
	const r = finishRoads([a, b], d); assert.equal(r.doors, 1); assert.ok(b.R.has(at(10, 5)) && [[9, 5], [11, 5], [10, 6]].some(([x, y]) => b.R.has(at(x, y))) && a.R.has(at(10, 5)));
	const c = up(), e = level(1, [[10, 5], ...line(2, 6, 12)], [thing('town', 2, 11), thing('mine', 6, 11), gate(1, 5)], q => q >= 9 * W || q === at(10, 5));
	const s = finishRoads([c, e], d); assert.equal(s.given, 1); assert.ok(!c.R.has(at(10, 5)) && !e.R.has(at(10, 5)) && c.R.has(at(2, 6)));
});

test('a town whose road is two tiles is led on to the nearest road; where no way is, its two tiles stay and nothing else changes', () => {
	const stub = [[4, 5], [4, 6]], far = line(8, 17, 14), things = () => [thing('town', 4, 5), thing('town', 8, 13), thing('mine', 17, 13), thing('townGate', 4, 9)];
	const a = level(0, [...stub, ...far], things()), r = finishRoads([a], d); assert.equal(r.towns, 1);
	const q = [at(4, 5)], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const s of [1, -1, W, -W]) if (a.R.has(q[h] + s) && !seen.has(q[h] + s)) { seen.add(q[h] + s); q.push(q[h] + s); } assert.ok(seen.has(at(8, 14)), 'side to side to the other road');
	const b = level(0, [...stub, ...far], things(), c => c % W < 6 && c < 8 * W || c >= 10 * W), s = finishRoads([b], d); assert.equal(s.towns, 0); assert.equal(b.R.size, stub.length + far.length);
});

test('a town in a land whose one way out is a portal gets its road to the portal, and the partner a road too', () => {
	const gate = (l, x) => ({ ...thing('subterraneanGate', x, 5), _pair: 'g', l }), land = c => c % W < 14 && c < 9 * W;
	const a = level(0, [[4, 5], [4, 6]], [thing('town', 4, 5), gate(0, 11)], land), b = level(1, line(2, 9, 10), [thing('town', 2, 9), thing('mine', 9, 9), gate(1, 11)]);
	const r = finishRoads([a, b], d); assert.equal(r.towns, 1); assert.ok(a.R.has(at(11, 5)) && b.R.has(at(11, 5))); assert.equal(r.left.length, 0);
	const c = level(0, [[4, 5], [4, 6]], [thing('town', 4, 5), gate(0, 11)], land), e = level(1, line(2, 9, 14), [thing('town', 2, 13), thing('mine', 9, 13), gate(1, 11)], q => q >= 12 * W || q === at(11, 5));
	const s = finishRoads([c, e], d); assert.ok(!c.R.has(at(11, 5)) && !e.R.has(at(11, 5)) && !c.R.size); assert.ok(/the town at 4,5 on level 0 without a road/.test(s.left.join())); assert.equal(s.bare, 1);   // finding 44: the portal is its way out, two tiles that lead nowhere go
});

test('a town no road can be led from: a neutral one has none where a hero gets out past the stack, a player\'s own keeps its tiles', () => {
	const wall = [...Array(H).keys()].filter(y => ![4, 16].includes(y)).map(y => thing('mountain', 7, y)), make = more => level(0, [[2, 5], [2, 4], ...line(9, 18, 14)], [{ ...thing('town', 2, 4), ...more }, ...wall, thing('trees', 7, 4), thing('monster', 7, 16), thing('town', 9, 13), thing('mine', 18, 13)], c => c !== at(6, 16) && c !== at(8, 16));
	const a = make({}), r = finishRoads([a], d); assert.ok(!a.R.has(at(2, 4)) && !a.R.has(at(2, 5)), r.left.join()); assert.equal(r.bare, 1);
	const b = make({ options: { owner: 'red' } }), s = finishRoads([b], d); assert.ok(b.R.has(at(2, 4)) && b.R.has(at(2, 5))); assert.ok(/the START town at 2,4/.test(s.left.join()));
});

test('the new road crosses a river straight, in one tile, and does not follow it', () => {
	const far = line(4, 12, 14), v = level(0, [[4, 5], [4, 6], ...far], [thing('town', 4, 5), thing('town', 12, 13), thing('mine', 5, 13)]); const wet = new Set([...line(0, 19, 10), [4, 7], [4, 8], [4, 9]].map(([x, y]) => at(x, y))); v.river = c => wet.has(c);
	const had = new Set(v.R), r = finishRoads([v], d); assert.equal(r.towns, 1); const on = [...v.R].filter(c => !had.has(c) && wet.has(c)); assert.equal(on.length, 1); assert.ok(v.R.has(on[0] - W) && v.R.has(on[0] + W));
});

// S190, findings 34 and 35
test('a road over rock or water is taken off and the roads on land led together again; the towns keep theirs', () => {
	const wet = new Set([[8, 10], [9, 10], [10, 10]].map(([x, y]) => at(x, y))), v = level(0, line(2, 16, 10), [thing('town', 2, 9), thing('town', 16, 9)], c => !wet.has(c));
	const r = finishRoads([v], d); assert.equal(r.wet, 3); assert.ok(![...v.R].some(c => wet.has(c)));
	const q = [at(2, 10)], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const s of [1, -1, W, -W]) if (v.R.has(q[h] + s) && !seen.has(q[h] + s)) { seen.add(q[h] + s); q.push(q[h] + s); } assert.ok(seen.has(at(16, 10)), 'one road again');
});

test('towns joined only by a road over a bay are led together round it, however wide the bay; where no land leads round, each keeps its own road', () => {
	const bay = new Set(); for (let x = 7; x <= 13; x++) for (let y = 9; y <= 11; y++) bay.add(at(x, y)); const make = more => level(0, line(0, 18, 10), [thing('town', 0, 9), thing('town', 18, 9)], c => !bay.has(c) && !(more && c % W === 10));
	const one = v => { const q = [at(0, 10)], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const s of [1, -1, W, -W]) if (v.R.has(q[h] + s) && !seen.has(q[h] + s)) { seen.add(q[h] + s); q.push(q[h] + s); } return seen.has(at(18, 10)); };
	const v = make(false), r = finishRoads([v], d); assert.ok(one(v)); assert.equal(r.nets, 1); assert.ok(![...v.R].some(c => bay.has(c)));
	const w = make(true), q = finishRoads([w], d); assert.ok(!one(w)); assert.ok(w.R.has(at(0, 10)) && w.R.has(at(18, 10))); assert.ok(q.left.some(t => /not led together/.test(t)));
});

// findings 39 and 40: nothing sets a guard after this step
test('no road opens a way past a guard: a wall with a tree in it and its one gap held by a stack', () => {
	const wall = [...Array(H).keys()].filter(y => ![4, 16].includes(y)).map(y => thing('mountain', 10, y)), tree = thing('trees', 10, 4), stack = thing('monster', 10, 16), towns = [thing('town', 2, 4), thing('town', 17, 4)];
	// two roads: led together through the gap the stack holds, or left apart, never through the tree
	const v = level(0, line(2, 17, 5), [...towns, ...wall, tree, stack], c => c !== at(10, 5)); finishRoads([v], d); assert.ok(v.objects.includes(tree)); assert.ok(!v.R.has(at(10, 4)));
});

test('a town shut off by a tree in a wall gets no road through it when that opens the wall', () => {
	const wall = [...Array(H).keys()].filter(y => ![10, 16].includes(y)).map(y => thing('mountain', 6, y)), tree = thing('trees', 6, 10), v = level(0, [[2, 10]], [thing('town', 2, 9), ...wall, tree, thing('monster', 6, 16), thing('mine', 12, 9)]);
	finishRoads([v], d); assert.ok(v.objects.includes(tree));
});

test('a relic shut in by trees stays shut in when two roads are led together past it', () => {
	const sea = new Set(); for (let x = 8; x <= 10; x++) for (let y = 8; y < H; y++) sea.add(at(x, y)); const trees = [[8, 6], [10, 6], [8, 7], [9, 7], [10, 7]].map(([x, y]) => thing('trees', x, y)), wall = [...Array(W).keys()].map(x => thing('mountain', x, 5));
	const v = level(0, line(0, 18, 9), [thing('town', 0, 8), thing('town', 18, 8), ...wall, ...trees, thing('randomArtifactRelic', 9, 6)], c => !sea.has(c)); finishRoads([v], d); for (const t of trees) assert.ok(v.objects.includes(t));
});

// finding 43: the thing's own tile is shut and the ground on the tree's sides hangs together far to the left, so only the thing's ways in tell
test('a tree that closes the side of a guarded dwelling, mine, prison or artifact stays; with a free way in beside it, it may go', () => {
	const { opensWay } = require('../src/biome/roadlast');
	for (const kind of ['creatureGeneratorCommon', 'mine', 'prison', 'randomArtifactRelic']) {
		const tree = thing('trees', 14, 8), wall = [...Array(W).keys()].filter(x => x && x !== 14 && x !== 15).map(x => thing('mountain', x, 8)).concat([14, 15, 16].map(x => thing('mountain', x, 7))), rest = [thing(kind, 15, 8), tree, ...wall];
		assert.equal(opensWay([...rest, thing('monster', 15, 10)], W, H, d, () => true)([tree]), true, kind);
		assert.equal(opensWay(rest, W, H, d, () => true)([tree]), false, kind + ' with nobody before it');
	}
});

test('a branch that ends in a ring goes to its junction, a ring on the way between two towns stays', () => {
	const ring = [[8, 14], [9, 14], [10, 14], [8, 15], [10, 15], [8, 16], [9, 16], [10, 16]], stem = [[9, 11], [9, 12], [9, 13]], v = level(0, [...line(2, 16, 10), ...stem, ...ring], [thing('town', 2, 9), thing('town', 16, 9)]);
	const r = finishRoads([v], d); assert.equal(r.rings, 1); assert.deepEqual([...v.R].sort((a, b) => a - b), line(2, 16, 10).map(([x, y]) => at(x, y)));
	const on = level(0, [...line(2, 7, 10), ...line(11, 16, 10), ...line(7, 11, 8), ...line(7, 11, 12), [7, 9], [7, 11], [11, 9], [11, 11]], [thing('town', 2, 9), thing('town', 16, 9)]), n = on.R.size; finishRoads([on], d); assert.equal(on.R.size, n);
});

test('two towns one road joined are led together again round the rock it was cut at; two that never were are left alone', () => {
	const rock = c => c % W >= 8 && c % W <= 10 && c < 14 * W, make = net => level(0, [...line(0, 7, 10), ...line(11, 18, 10)], [{ ...thing('town', 0, 9), _net: 1 }, { ...thing('town', 18, 9), _net: net }, thing('mine', 7, 9), thing('mine', 11, 9)], c => !rock(c));
	const a = make(1), r = finishRoads([a], d); assert.equal(r.nets, 1); assert.ok(a.R.size > 20 && ![...a.R].some(rock) && !r.left.length);
	const b = make(2), n = b.R.size; finishRoads([b], d); assert.equal(b.R.size, n);
});

test('a town gate is a small building and no end of a road', () => {
	const a = level(0, line(2, 9, 10), [thing('town', 2, 9), thing('townGate', 9, 9)]); finishRoads([a], d); assert.ok(!a.R.has(at(9, 10)) && a.R.has(at(2, 10)));
});

test('a break of three tiles between two roads is joined, and a map with nothing wrong is left as it is', () => {
	const a = level(0, [...line(2, 6, 6), ...line(9, 14, 6)], [thing('town', 2, 5), thing('mine', 6, 5), thing('mine', 9, 5), thing('town', 14, 5)]);
	const r = finishRoads([a], d); assert.equal(r.joined, 1); assert.ok(a.R.has(at(7, 6)) && a.R.has(at(8, 6)));
	const n = a.R.size, s = finishRoads([a], d); assert.equal(a.R.size, n); assert.deepEqual([s.under, s.corners, s.on, s.back, s.joined, s.doors, s.given, s.left.length], [0, 0, 0, 0, 0, 0, 0, 0]);
});

// the Reviewer, finding 46 (S972): four road tiles two by two are drawn as a small ring
test('a block of four road tiles is opened by one tile: in the run of a road, at a bend, beside a door, and a ring at the end of an arm goes with its arm', () => {
	const blocks = R => [...R].filter(c => R.has(c + 1) && R.has(c + W) && R.has(c + W + 1)).length, ends = R => [...R].filter(c => { let n = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && R.has(c + b * W + a)) n++; return n <= 1; }).length, two = () => [thing('town', 2, 9), thing('mine', 14, 9)];
	const run = (cells, objects = two()) => { const a = level(0, cells, objects), r = finishRoads([a], d); return { R: a.R, r }; };
	for (const [name, extra] of [['on one side', [[7, 11], [8, 11]]], ['two in a row', [[7, 11], [8, 11], [9, 11]]], ['at the gate', [[3, 11], [2, 11]]]]) { const { R, r } = run([...line(2, 14, 10), ...extra]); assert.equal(blocks(R), 0, name); assert.equal(ends(R), 2, name); assert.ok(r.blocks > 0 && line(2, 14, 10).every(([x, y]) => R.has(at(x, y))), name); assert.equal(R.size, 13, name); }
	const bend = run([...line(2, 8, 10), [8, 11], [8, 12], [7, 11], ...line(8, 14, 12)], [thing('town', 2, 9), thing('mine', 14, 11)]); assert.equal(blocks(bend.R), 0); assert.equal(ends(bend.R), 2); assert.equal(bend.R.size, 15);
	const arm = run([...line(2, 14, 10), [8, 11], [8, 12], [8, 13], [9, 12], [9, 13]]); assert.equal(blocks(arm.R), 0); assert.equal(arm.R.size, 13);
});
