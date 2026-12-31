// Open Country bends to the settings (S951, S954, S956): the pieces of it that need no map made. The maps themselves are the gate chain's.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawPlan, layPlan } = require('../src/biome/mapplan');
const { buildWaterPlan } = require('../src/biome/water');
const { homeGrounds, repaint } = require('../src/biome/homeground');
const { landsWhole } = require('../src/biome/landswhole');

const planOf = (side, players, seed, water) => {
	const sea = water ? buildWaterPlan(side, side, { waterCoverage: water[0], waterShape: water[1] }, [], seed, null).mask : null;
	return { sea, plan: drawPlan({ W: side, H: side, players, seed: String(seed), ...(sea ? { sea } : {}), levers: sea ? { noLakes: true } : {} }) };
};

test('with a sea every castle stands on dry land in its own country, and the countries share the dry ground evenly', () => {
	for (const shape of [0, 1, 2, 3, 4]) for (const seed of [7012, 7013, 7014]) {
		const { sea, plan } = planOf(108, 4, seed, [0.25, shape]), zone = layPlan(plan, 108, 108, null).zone;
		plan.starts.forEach(([x, y], i) => { assert.ok(!sea[y * 108 + x], `shape ${shape} seed ${seed}: start ${i + 1} in the water`); assert.strictEqual(zone[y * 108 + x], i, `shape ${shape} seed ${seed}: start ${i + 1} in another country`); });
		assert.ok(plan.even >= 0.85, `shape ${shape} seed ${seed}: the smallest country has ${plan.even.toFixed(2)} of the largest`);
	}
});

test('a settled town brings its ground, as many tiles for every player; the others keep the plan\'s', () => {
	for (const [side, players, seed] of [[72, 4, 6004], [108, 6, 6022], [144, 3, 6008]]) {
		const { plan } = planOf(side, players, seed), before = plan.ground1 ? plan.ground1.grounds.map((g, k) => g) : null, was = plan.ground1 && plan.ground1.at.slice(), zone = layPlan(plan, side, side, null).zone;
		const grounds = ['snow', 'swamp', 'rough', 'lava', 'dirt', null].slice(0, players), r = homeGrounds(plan, side, side, plan.starts.map(([x, y], i) => ({ x, y, ground: grounds[i] })));
		plan.starts.forEach(([x, y], i) => { if (grounds[i]) assert.strictEqual(plan.ground1.grounds[plan.ground1.at[y * side + x - 2]], grounds[i]); });
		const n = r.filter(Boolean).map(v => v[1]); assert.ok(Math.min(...n) >= 0.75 * Math.max(...n), `tiles ${n.join(', ')}`);
		if (was) for (let c = 0; c < side * side; c++) if (!(zone[c] < players && grounds[zone[c]])) assert.strictEqual(plan.ground1.grounds[plan.ground1.at[c]], before[was[c]], 'a tile outside the countries of settled towns changed');
	}
	const { plan } = planOf(72, 2, 6002), at = plan.ground1 && plan.ground1.at; assert.strictEqual(homeGrounds(plan, 72, 72, plan.starts.map(([x, y]) => ({ x, y, ground: null }))), null); assert.strictEqual(plan.ground1 && plan.ground1.at, at);
});

test('a mod\'s ground is painted last, on the tiles that still have the ground it was laid out as; roads and rivers stay', () => {
	const W = 6, rows = Array.from({ length: 6 }, () => Array(6).fill('rg1_')); rows[2][2] = 'rg1_pd3+'; rows[1][1] = 'gr4_';
	const n = repaint({ W, H: 6, rows, paint: [['hl', [7, 14, 15]]], from: () => 'rg', smooth: () => {}, views: ids => ({ views: ids.map(() => 9), flips: ids.map(() => 0) }), flips: ['_', '|'] });
	assert.strictEqual(n, 2); assert.strictEqual(rows[2][2], 'hl9_pd3+'); assert.strictEqual(rows[2][3], 'hl9_'); assert.strictEqual(rows[1][1], 'gr9_');
});

test('a land in two pieces is joined where the fewest scenery pieces part it, and no building goes', () => {
	const W = 24, H = 12, tree = (x, y) => ({ type: 'oakTrees', x, y, template: { mask: ['B'] } }), objects = []; for (let y = 0; y < H; y++) { objects.push(tree(12, y)); if (y !== 7) objects.push(tree(13, y)); }
	const mine = { type: 'mine', x: 12, y: 3, template: { mask: ['A'] } }; objects.push(mine);
	const r = landsWhole({ W, H, objects, zone: () => 0, wall: () => false, isScenery: o => o.type === 'oakTrees', isSoft: () => false, blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => (t === mine.template ? [[x, y]] : []) });
	assert.strictEqual(r.gone.size, 1); const [o] = r.gone; assert.deepStrictEqual([o.x, o.y], [12, 7]); assert.strictEqual(r.left, 0);
});

test('every town has a road and two rows of open ground before its gate, through small scenery where it must; with no road on the map it goes to the nearest mine (S953)', () => {
	const { planRoadEnds } = require('../src/biome/planroadends'), W = 20, H = 14, rows = Array.from({ length: H }, () => Array(W).fill('gr1_'));
	const at = (type, x, y) => ({ type, x, y, template: { mask: ['A'] } }), tree = (x, y) => ({ type: 'oakTrees', x, y, template: { mask: ['B'] } }), wood = []; for (let y = 0; y < H; y++) wood.push(tree(10, y));
	const objects = [at('town', 5, 4), at('mine', 15, 4), tree(4, 5), tree(5, 5), tree(6, 6), ...wood];
	const r = planRoadEnds({ W, H, rows, objects, solve: set => new Map([...set].map(c => [c, { dir: 1, flip: 0 }])), flips: ['_'], rng: () => 0.5, zone: new Array(W * H).fill(0), isScenery: o => o.type === 'oakTrees', isSoft: () => false,
		blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => (t.mask[0] === 'A' ? [[x, y]] : []), allowedDirs: () => [[0, 1], [-1, 1], [1, 1], [-1, 0], [1, 0]] });
	assert.strictEqual(r.towns, 1); assert.ok(/pd/.test(rows[5][5]) || /pd/.test(rows[4][5]), 'a road at the gate'); assert.ok(/pd/.test(rows[4][15]) || /pd/.test(rows[5][15]), 'and at the mine');
	const gone = [...r.gone]; assert.ok(gone.some(o => o.x === 4) && gone.some(o => o.x === 5) && gone.some(o => o.x === 6), 'the front is open'); assert.strictEqual(gone.filter(o => o.x === 10).length, 1, 'one tree of the wall');
});

test('a relic walled in with its stack by the woods laid last is opened inside its own land, by the fewest pieces; what stands open is left alone (R63)', () => {
	const { openShut } = require('../src/biome/landswhole'), W = 24, H = 12, at = (type, x, y) => ({ type, x, y, template: { mask: ['B'] } }), objects = [at('town', 2, 5), at('artifact', 16, 5), at('monster', 17, 5), at('artifact', 5, 9)];
	for (let y = 3; y <= 7; y++) for (let x = 14; x <= 19; x++) if (y === 3 || y === 7 || x === 14 || x === 15 || x === 19) objects.push(at('oakTrees', x, y));   // two trees thick to the west; the east wall, one thick, is beside the next land
	const r = openShut({ W, H, objects, zone: c => (c % W < 20 ? 0 : 1), wall: () => false, isScenery: o => o.type === 'oakTrees', isSoft: o => o.type === 'artifact', isStack: o => o.type === 'monster', blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => (objects.find(o => o.template === t).type === 'oakTrees' ? [] : [[x, y]]), allowedDirs: () => [[0, 1], [1, 0], [-1, 0]] });
	assert.strictEqual(r.opened, 1); assert.deepStrictEqual(r.left, []); assert.strictEqual(r.gone.size, 1); const [o] = r.gone; assert.ok(o.x < 19 && (o.y === 3 || o.y === 7), `${o.x},${o.y}`);
});

test('with a sea every start has a way of its own to the middle on dry ground, through no other country (R84, S972), and every castle keeps its own', () => {
	const { ownWays } = require('../src/biome/mapplan'), W = 72; let led = 0;
	for (const seed of [9021, 9023, 7013]) {
		const { sea, plan } = planOf(W, 8, seed, [0.25, 0]), real = sea.slice(); for (const [x, y] of plan.starts) for (let b = -7; b <= 7; b++) for (let a = -7; a <= 7; a++) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < W) real[(y + b) * W + x + a] = 0;
		const r = ownWays(plan, W, W, real), zone = layPlan(plan, W, W, null).zone; led += r[0];
		plan.starts.forEach(([x, y], k) => { const s = y * W + x - 2; assert.strictEqual(zone[s], k, `seed ${seed}: castle ${k + 1} stands in land ${zone[s]}`); const met = new Set([s]), q = [s]; let hit = false; for (let h = 0; h < q.length && !hit; h++) for (const d of [1, -1, W, -W]) { const u = q[h] + d; if (u < 0 || u >= W * W || Math.abs(u % W - q[h] % W) > 1 || met.has(u) || real[u] || (zone[u] < plan.n && zone[u] !== k)) continue; met.add(u); q.push(u); if (zone[u] === plan.n) hit = true; } assert.ok(hit || r[2] > 0, `seed ${seed}: start ${k + 1} has no way of its own`); });
	}
	assert.ok(led > 0, 'no seed here had a start cut off: the test asks nothing');
});

test('two road tiles at a neutral town\'s gate are led on to the nearest mine, and what was laid is not given back (S972)', () => {
	const { planRoadEnds } = require('../src/biome/planroadends'), W = 24, H = 12, rows = Array.from({ length: H }, () => Array(W).fill('gr1_')); rows[4][5] = 'gr1_pd1_'; rows[5][5] = 'gr1_pd1_';
	const at = (type, x, y) => ({ type, x, y, template: { mask: ['A'] } }), objects = [at('town', 5, 4), at('mine', 18, 4)];
	const r = planRoadEnds({ W, H, rows, objects, solve: set => new Map([...set].map(c => [c, { dir: 1, flip: 0 }])), flips: ['_'], rng: () => 0.5, zone: new Array(W * H).fill(0), isScenery: () => false, isSoft: () => false, blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => [[x, y]], allowedDirs: () => [[0, 1], [-1, 1], [1, 1], [-1, 0], [1, 0]] });
	assert.strictEqual(r.towns, 1); assert.ok(r.tiles[1] >= 13, `${r.tiles[1]} tiles`); assert.ok(/pd/.test(rows[5][18]) || /pd/.test(rows[4][18]), 'the road comes to the mine');
});
