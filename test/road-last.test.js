'use strict';
// S944, S956, S477: the last word on the roads (biome/roadlast.js). Every end stands on a door's own tile or beside it on a side, or its arm goes; no road stays under a portal's picture, way round or not.
const { test } = require('node:test');
const assert = require('node:assert');
const { settleRoads, strictEnds, doorRoads } = require('../src/biome/roadlast');
const { portalPictureRoads } = require('../src/biome/gateroad');

const W = 18, H = 18, at = (x, y) => y * W + x, SIDES8 = [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const thing = (type, x, y, body) => ({ type, x, y, template: { mask: ['A'], body, shut: /^(mountain|trees)$/.test(type) } });   // a mountain and a tree have no door
const tools = (plan, extra = {}) => ({ visitableCells: (t, x, y) => (t.shut ? [] : [[x, y]]), blockingCells: (t, x, y) => t.body || [[x, y]], allowedDirs: () => SIDES8, isDecor: o => o.type === 'trees', blocked: new Uint8Array(W * H),
	clearScenery: (p, l, w, h, b, spot) => { p.objects = p.objects.filter(o => !spot.gone.has(o)); }, ...extra });
// a trunk from a town's door at (2,10) to a gate's at (14,10) and an arm north to (8,7), a corner off the mine's door (7,6); the mine's body is (8,6)
const make = extra => {
	const roads = new Set(); for (let x = 2; x <= 14; x++) roads.add(at(x, 10)); for (const y of [9, 8, 7]) roads.add(at(8, y));
	return { roadCells: roads, objects: [thing('town', 2, 9), thing('subterraneanGate', 14, 9), thing('mine', 7, 6, [[7, 6], [8, 6]]), ...extra] };
};

test('a small tree before the door goes and the road takes its last step', () => {
	const tree = thing('trees', 7, 7), plan = make([tree]), r = strictEnds(plan, W, H, 0, tools(plan));
	assert.equal(r.step, 1); assert.ok(plan.roadCells.has(at(7, 7))); assert.ok(!plan.objects.includes(tree)); assert.ok(plan.roadCells.has(at(8, 7)), 'the arm stays');
});

test('with a building before the door the arm goes back to its junction, the trunk and another road to that door stay', () => {
	const plan = make([thing('mountain', 7, 7)]); for (const [x, y] of [[6, 9], [6, 8], [6, 7], [6, 6]]) plan.roadCells.add(at(x, y));
	const r = strictEnds(plan, W, H, 0, tools(plan));
	assert.equal(r.step, 0); for (const y of [9, 8, 7]) assert.ok(!plan.roadCells.has(at(8, y)), `(8,${y}) still road`);
	for (let x = 2; x <= 14; x++) assert.ok(plan.roadCells.has(at(x, 10)), `trunk (${x},10)`); for (const y of [9, 8, 7, 6]) assert.ok(plan.roadCells.has(at(6, y)), `the good road (6,${y})`);
});

test('a big piece of scenery, and a tree that shuts the way past the stack at the door, stay where they are', () => {
	const big = thing('trees', 7, 7, [[7, 7], [6, 7], [5, 7], [4, 7], [3, 7], [2, 7]]), a = make([big]); strictEnds(a, W, H, 0, tools(a));
	assert.ok(a.objects.includes(big) && !a.roadCells.has(at(8, 7)));
	// the stack at (9,8) watches the end (8,7) and not the tile before the door
	const tree = thing('trees', 7, 7), b = make([tree, thing('monster', 9, 8)]); strictEnds(b, W, H, 0, tools(b));
	assert.ok(b.objects.includes(tree) && !b.roadCells.has(at(7, 7)));
});

test('an end two tiles beside a door on nothing goes, one on the door or straight below it stays', () => {
	const plan = { roadCells: new Set([at(5, 6), at(5, 7), at(6, 7), at(7, 7)]), objects: [thing('mine', 5, 5)] };
	strictEnds(plan, W, H, 0, tools(plan));
	assert.deepEqual([...plan.roadCells], [at(5, 6)]);
});

test('a road under a portal with no way round it is taken up and never put back; without giveUp it was', () => {
	// a two by two portal at (9,10), its door (9,10); the road runs west to east through its upper row, cliffs above and below
	const set = () => { const o = { type: 'monolithTwoWay', x: 9, y: 10, template: { mask: ['VV', 'VA'] } }, objects = [o, thing('town', 2, 8), thing('town', 15, 8)]; for (let x = 0; x < W; x++) { objects.push(thing('mountain', x, 8 - (x === 2 || x === 15 ? 1 : 0))); if (x < 8 || x > 9) objects.push(thing('mountain', x, 10)); objects.push(thing('mountain', x, 11)); }
		const roads = new Set(); for (let x = 2; x <= 15; x++) roads.add(at(x, 9)); return { roadCells: roads, objects }; };
	const grid = p => { const b = new Uint8Array(W * H), { OCCUPIED } = require('../src/biome/content'); for (const o of p.objects) if (o.type !== 'monolithTwoWay') b[at(o.x, o.y)] = OCCUPIED; return b; };
	const d = p => ({ ...tools(p), blocked: grid(p), isDecor: () => false, blockingCells: (t, x, y) => [[x, y]] }), under = p => [at(8, 9), at(9, 9)].filter(c => p.roadCells.has(c)).length;
	const old = set(), r0 = portalPictureRoads(old, W, H, 0, grid(old), d(old)); assert.equal(r0.left, 1); assert.equal(under(old), 2);
	const now = set(), r1 = settleRoads(now, W, H, 0, d(now)); assert.equal(r1.parted, 1); assert.equal(under(now), 0);
	assert.ok(now.roadCells.has(at(2, 9)) && now.roadCells.has(at(15, 9)), 'both towns keep the road at their gates');
});

// S046, Headquarters 108x108 seed 7110: a door in a pocket had no road while its pair's door had one
// findings 39 and 40 (the lead, December 31st): a tree that is all that shuts the pocket stays, for nothing sets a guard after the roads; here a hero gets round it by a corner at (10,8), where no road can lie
test('a portal door gets its road through a small tree of its own land where a hero gets round it already, never through one that shuts a pocket, stands beside an artifact or at another land', () => {
	const make = other => {
		const a = { ...thing('monolithTwoWay', 3, 3), _pair: 'p' }, b = { ...thing('monolithTwoWay', 14, 14), _pair: 'p' }, tree = thing('trees', 3, 8), objects = [a, b, tree]; for (let x = 0; x < W; x++) if (x !== 3 && (x !== 10 || other === 'pocket')) objects.push(thing('mountain', x, 8)); objects.push(thing('mountain', 10, 7), thing('mountain', 10, 9));
		const zone = new Int32Array(W * H), roads = new Set([at(14, 14), at(13, 14), at(12, 14)]); if (other === 'land') for (let x = 0; x < W; x++) for (let y = 9; y < H; y++) zone[at(x, y)] = 1; if (other === 'artifact') objects.push(thing('randomArtifactRelic', 4, 7));
		const plan = { roadCells: roads, objects, zone }, d = tools(plan); for (const o of objects) if (!/^monolith/.test(o.type)) d.blocked[at(o.x, o.y)] = require('../src/biome/content').OCCUPIED; return { plan, tree, d };
	};
	const a = make(), r = doorRoads(a.plan, W, H, 0, a.d); assert.equal(r.length, 1); assert.ok(a.plan.roadCells.has(at(3, 3)) && a.plan.roadCells.has(at(3, 8)) && !a.plan.objects.includes(a.tree));
	for (const k of ['pocket', 'land', 'artifact']) { const b = make(k), q = doorRoads(b.plan, W, H, 0, b.d); assert.equal(q.length, 0, k); assert.ok(b.plan.objects.includes(b.tree) && b.plan.roadCells.size === 3, k); }
});
