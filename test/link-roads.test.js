/**
 * link-roads.test.js - a link that carries a road has one across its doorway (joinLinkRoads, startroads.js; S277, the player 2026-11-16: "path out routing completely failed, and that player has an extremely unfair
 * disadvantage"). The engine keeps as many of a template's random roads as every town needs to hang on one net (CRoadRandomizer.cpp). Ours settles the links the same way, but some never got their road across the
 * zone line: 34 of 681 on the template sweep of 5e3a90fa, and 27 of 360 starts off their map's net. No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { joinLinkRoads, roadPieces } = require('../src/biome/startroads');

const W = 24, H = 12, at = (x, y) => y * W + x, ROCK = { animation: 'rock', mask: ['B'] };

/** Zone 0 left of x = 12, zone 1 right of it, a wall of scenery two tiles thick on the line but for the doorway at y = 5; each zone has a road that stops four tiles short of the line. */
const level = ({ door = true } = {}) => {
	const zone = new Int32Array(W * H), objects = [], roadCells = new Set();
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { zone[at(x, y)] = x < 12 ? 0 : 1; if ((x === 11 || x === 12) && !(door && y === 5)) objects.push({ type: 'rock', x, y, l: 0, template: ROCK }); }
	for (let x = 1; x <= 7; x++) roadCells.add(at(x, 9));
	for (let x = 16; x <= 22; x++) roadCells.add(at(x, 2));
	const plan = { zone, objects, roadCells, p: {} };
	const deps = { zone, blocked: new Uint8Array(W * H), blockingCells: (t, x, y) => [[x, y]], visitableCells: () => [], isDecor: () => true, clearScenery: (pl, l, w, h, b, { gone }) => { pl.objects = pl.objects.filter(o => !gone.has(o)); return gone.size; } };
	return { plan, deps, walls: () => plan.objects.length };
};
const doors = new Map([['0,1', new Set([at(11, 5), at(12, 5)])]]);

test('the road runs through the doorway and the two pieces are one', () => {
	const { plan, deps, walls } = level(), before = walls();
	const r = joinLinkRoads(plan, W, H, 0, { ...deps, links: [[0, 1]], doors });
	assert.strictEqual(r.joined, 1);
	assert.strictEqual(new Set(roadPieces(plan.roadCells, W, H).of.values()).size, 1, 'one piece of road');
	const crossing = [...plan.roadCells].filter(c => c % W === 11 || c % W === 12).map(c => (c / W) | 0);
	assert.ok(crossing.length && crossing.every(y => Math.abs(y - 5) <= 1), `crosses at y ${crossing}`);
	assert.strictEqual(walls(), before, 'no wall is opened');
});

test('where the doorway is shut the road does not open the wall elsewhere', () => {
	const { plan, deps, walls } = level({ door: false }), before = walls();
	const far = new Map([['0,1', new Set([at(11, 5)])]]);
	joinLinkRoads(plan, W, H, 0, { ...deps, links: [[0, 1]], doors: far });
	const gone = before - walls();
	assert.ok(gone <= 4, `${gone} pieces of the wall cleared`);
	for (const c of plan.roadCells) if (c % W === 11 || c % W === 12) assert.ok(Math.abs(((c / W) | 0) - 5) <= 1, `the road crosses at (${c % W},${(c / W) | 0})`);
});

test('zones whose link carries no road are not asked, and a pair that has one is left as it is', () => {
	const { plan, deps } = level(), n = plan.roadCells.size;
	assert.strictEqual(joinLinkRoads(plan, W, H, 0, { ...deps, links: [], doors }).joined, 0);
	assert.strictEqual(plan.roadCells.size, n);
	joinLinkRoads(plan, W, H, 0, { ...deps, links: [[0, 1]], doors });
	const m = plan.roadCells.size;
	assert.strictEqual(joinLinkRoads(plan, W, H, 0, { ...deps, links: [[0, 1]], doors }).joined, 0);
	assert.strictEqual(plan.roadCells.size, m);
});

const { joinTownNets, townNets } = require('../src/biome/startroads');
const town = (x, y) => ({ type: 'town', x, y, l: 0, template: { animation: 'town', mask: ['A'] } });
const deps = plan => ({ blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => (t.mask[0] === 'A' ? [[x, y]] : []), isDecor: o => o.type === 'rock', REMOVABLE_TYPES: new Set(), clearScenery: (pl, l, w, h, b, { gone }) => { pl.objects = pl.objects.filter(o => !gone.has(o)); return gone.size; }, plan });
const opening = kind => [{ kind, a: 0, b: 1, hole: [at(11, 5), at(12, 5)] }];

test('towns on two nets are brought onto one, through the doorway', () => {
	const { plan } = level(); plan.objects.push(town(1, 9), town(22, 2)); plan.openings = opening('openRoad');
	assert.strictEqual(townNets([plan], W, H, deps(plan)).nets, 2);
	const r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 1, 1]);
});

test('a map whose towns hang together comes back as it was, also where the net runs through a pair of portals', () => {
	const { plan } = level(); plan.objects.push(town(1, 9), town(22, 2)); plan.openings = opening('openRoad');
	const portal = (x, y) => ({ type: 'monolithTwoWay', subtype: 'monolith1', x, y, l: 0, template: { animation: 'portal', mask: ['A'] } });
	plan.objects.push(portal(5, 8), portal(18, 3));
	const roads = [...plan.roadCells], n = plan.objects.length, r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [1, 1, 0]);
	assert.deepStrictEqual([...plan.roadCells], roads); assert.strictEqual(plan.objects.length, n);
});

test('a link whose settled road is no gets none, whatever the towns', () => {
	const { plan } = level(); plan.objects.push(town(1, 9), town(22, 2)); plan.openings = opening('openNoRoad');
	const n = plan.roadCells.size, r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 2, 0]); assert.strictEqual(plan.roadCells.size, n);
});

/** Three zones side by side, a town in the outer two, the middle one with no town and no road; doorways at y = 5 on both lines. */
const chain = shut => {
	const zone = new Int32Array(W * H), objects = [], roadCells = new Set();
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { zone[at(x, y)] = x < 8 ? 0 : x < 16 ? 2 : 1; if ([7, 8, 15, 16].includes(x) && y !== 5) objects.push({ type: 'rock', x, y, l: 0, template: ROCK }); }
	if (shut) for (let y = 0; y < H; y++) objects.push({ type: 'wall', x: 12, y, l: 0, template: ROCK });
	for (let x = 1; x <= 5; x++) roadCells.add(at(x, 9));
	for (let x = 18; x <= 22; x++) roadCells.add(at(x, 2));
	objects.push(town(1, 9), town(22, 2));
	return { zone, objects, roadCells, p: {}, openings: [{ kind: 'openRoad', a: 0, b: 2, hole: [at(7, 5), at(8, 5)] }, { kind: 'openRoad', a: 1, b: 2, hole: [at(15, 5), at(16, 5)] }] };
};

test('a chain of links through a zone with no town and no road is laid from end to end', () => {
	const plan = chain(false), r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 1, 2]);
	for (const c of plan.roadCells) if ([7, 8, 15, 16].includes(c % W)) assert.ok(Math.abs(((c / W) | 0) - 5) <= 1, `crosses at (${c % W},${(c / W) | 0})`);
});

test('where one link of the chain finds no way nothing of it is laid', () => {
	const plan = chain(true), roads = [...plan.roadCells], n = plan.objects.length, r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 2, 0]);
	assert.deepStrictEqual([...plan.roadCells], roads); assert.strictEqual(plan.objects.length, n);
});

test('two zones linked several times, one link with a road: their one doorway carries it, whatever link was named last', () => {
	const { plan } = level(); plan.objects.push(town(1, 9), town(22, 2)); plan.openings = opening('openNoRoad');
	const link = road => ({ road, aRef: { l: 0, i: 1 }, bRef: { l: 0, i: 0 } });
	const r = joinTownNets([plan], 0, W, H, { ...deps(plan), connections: [link(false), link(true), link(false)] });
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 1, 1]);
});

test('a passage that runs along the zone line beyond its doorway carries the road (3SM3d, zones 13 and 7)', () => {
	// the line: zone 1 begins at x = 12 above y = 6 and at x = 8 from there down; the doorway is at (12, 5), and behind it the only way on is the row y = 6 under zone 0's wall, x = 8 to 12
	const zone = new Int32Array(W * H), objects = [], roadCells = new Set(), open = new Set();
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) zone[at(x, y)] = y < 6 ? (x < 12 ? 0 : 1) : (x < 8 ? 0 : 1);
	for (let x = 1; x <= 12; x++) open.add(at(x, 5));
	for (let x = 8; x <= 12; x++) open.add(at(x, 6));
	for (let y = 6; y < H; y++) open.add(at(8, y));
	for (let x = 8; x <= 20; x++) open.add(at(x, 11));
	for (let x = 7; x <= 10; x++) open.delete(at(x, 5));                                    // zone 0's wall over the passage
	open.add(at(1, 4)); for (let x = 1; x <= 12; x++) open.add(at(x, 3)); for (let y = 3; y <= 5; y++) open.add(at(11, y));
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!open.has(at(x, y))) objects.push({ type: 'wall', x, y, l: 0, template: ROCK });
	for (let x = 1; x <= 4; x++) roadCells.add(at(x, 3));
	for (let x = 14; x <= 20; x++) roadCells.add(at(x, 11));
	const plan = { zone, objects, roadCells, p: {}, openings: [{ kind: 'openRoad', a: 0, b: 1, hole: [at(11, 5), at(12, 5)] }] };
	objects.push(town(1, 3), town(20, 11));
	const r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 1, 1], JSON.stringify(r.leftWhy));
	for (const c of plan.roadCells) assert.ok(open.has(c), `road under a wall at (${c % W},${(c / W) | 0})`);
});

test('two pieces of road in one zone, each with a town: joined on that zone\'s ground, and no zone line is crossed (8XM12, zone 33)', () => {
	const { plan, walls } = level({ door: false }); plan.roadCells = new Set();
	for (let x = 1; x <= 9; x++) { plan.roadCells.add(at(x, 1)); plan.roadCells.add(at(x, 10)); }
	plan.objects.push(town(1, 1), town(1, 10)); plan.openings = [];
	const n = walls(), r = joinTownNets([plan], 0, W, H, deps(plan));
	assert.deepStrictEqual([r.before, r.after, r.joined], [2, 1, 1]);
	assert.strictEqual(walls(), n); for (const c of plan.roadCells) assert.strictEqual(plan.zone[c], 0);
});

test('the road goes round loot where it can, and under it where there is no other way', () => {
	const chest = (x, y) => ({ type: 'treasureChest', x, y, l: 0, template: { animation: 'chest', mask: ['A'] } });
	const run = more => { const { plan, deps } = level(); plan.objects.push(...more); const r = joinLinkRoads(plan, W, H, 0, { ...deps, links: [[0, 1]], doors }); assert.strictEqual(r.joined, 1); return more.filter(o => plan.roadCells.has(at(o.x, o.y))).length; };
	const plain = level(); joinLinkRoads(plain.plan, W, H, 0, { ...plain.deps, links: [[0, 1]], doors });
	const own = level().plan.roadCells, on = [...plain.plan.roadCells].filter(c => !own.has(c) && ![10, 11, 12, 13].includes(c % W)).slice(0, 2);
	assert.strictEqual(run(on.map(c => chest(c % W, (c / W) | 0))), 0, 'loot on the way it would take: gone round');
	assert.strictEqual(run([chest(11, 5)]), 1, 'loot in the doorway: under it');
});

test('the road opens no way past a doorway\'s guard: scenery that keeps the two sides apart stays, one piece or several (Coldshadow sea seed 6)', () => {
	// zone 0's room x 1 to 9, zone 1's x 14 to 22; between them a passage with a corner, (10,5) (11,5) (12,6) (13,6), and a guard at (11,5). The straight way, row 7, runs over scenery outside the guard's ring
	const build = whole => {
		const zone = new Int32Array(W * H), objects = [], roadCells = new Set(), open = new Set([at(10, 5), at(11, 5), at(12, 6), at(13, 6)]);
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { zone[at(x, y)] = x < 12 ? 0 : 1; if (y > 0 && y < 11 && ((x > 0 && x < 10) || (x > 13 && x < 23))) open.add(at(x, y)); }
		const row = [10, 11, 12, 13].map(x => [x, 7]), rock = cells => objects.push({ type: 'rock', x: cells[0][0], y: cells[0][1], l: 0, template: { ...ROCK, cells } });
		if (whole) rock(row);
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!open.has(at(x, y)) && !(whole && y === 7 && x > 9 && x < 14)) rock([[x, y]]);
		for (let x = 3; x <= 9; x++) roadCells.add(at(x, 7));
		for (let x = 14; x <= 20; x++) roadCells.add(at(x, 7));
		objects.push({ type: 'randomMonster', x: 11, y: 5, l: 0, template: { animation: 'm', mask: ['A'], cells: [[11, 5]] } }, town(3, 7), town(20, 7));
		return { zone, objects, roadCells, p: {}, openings: [{ kind: 'openRoad', a: 0, b: 1, hole: [at(11, 5), at(12, 6)] }] };
	};
	for (const whole of [true, false]) {
		const plan = build(whole), dd = { ...deps(plan), blockingCells: (t, x, y) => t.cells || [[x, y]] }, r = joinTownNets([plan], 0, W, H, dd);
		assert.deepStrictEqual([r.before, r.after], [2, 1], JSON.stringify(r.leftWhy));
		const shut = new Set(); for (const o of plan.objects) if (o.type === 'rock') for (const [x, y] of o.template.cells) shut.add(at(x, y)); for (let y = 4; y <= 6; y++) for (let x = 10; x <= 12; x++) shut.add(at(x, y));
		const seen = new Set([at(5, 3)]), q = [at(5, 3)]; for (const c of q) for (let v = -1; v < 2; v++) for (let u = -1; u < 2; u++) { const n = c + v * W + u; if (!shut.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } }
		assert.ok(!seen.has(at(18, 3)), `a hero walks past the guard (${whole ? 'one piece' : 'several pieces'})`);
	}
});

test('fewer passages with road than the template\'s own: the pass lays none; at the template\'s own weight or more it does (2026-10-05: every setting acts on every template)', () => {
	const run = p => { const { plan } = level(); plan.p = p; plan.objects.push(town(1, 9), town(22, 2)); plan.openings = opening('openRoad'); const n = plan.roadCells.size, r = joinTownNets([plan], 0, W, H, deps(plan)); return [r.joined, plan.roadCells.size > n]; };
	assert.deepStrictEqual(run({ openPathNoRoad: 0.55, openPathRoad: 0.02 }), [0, false], 'passages with road lowered');
	assert.deepStrictEqual(run({ openPathNoRoad: 1, openPathRoad: 0.26 }), [0, false], 'passages without road raised');
	assert.deepStrictEqual(run({ openPathNoRoad: 0.55, openPathRoad: 0 }), [0, false], 'no passage with road at all');
	assert.deepStrictEqual(run({ openPathNoRoad: 0.55, openPathRoad: 0.26 }), [1, true], 'the template\'s own');
	assert.deepStrictEqual(run({ openPathNoRoad: 0.55, openPathRoad: 0.5 }), [1, true], 'more road');
	assert.deepStrictEqual(run({}), [1, true], 'nothing said');
});
