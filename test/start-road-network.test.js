/**
 * start-road-network.test.js - every start town lies on the one road network (the player, 2026-11-16, S277, his 108x108 four players seed 125077493:
 * "path out routing completely failed, and that player has an extremely unfair disadvantage"; green's town sat on an 11-tile piece of road of its
 * own, the other three starts on one of 698 tiles, and the generator wrote the map).
 *
 * Cause: guardZoneJoins closed a zone step with scenery on a ROAD tile and cut the road (plan.js; a guard stands on the road tile now).
 * Backstop: startroads.js joins any start on a piece of its own, and a start with a walk to the others and no road is an error.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const sight = require('../tools/mapsight/lib/sight');
const { joinStartRoads, roadPieces } = require('../src/biome/startroads');

// road pieces of a map and the pieces each start town touches (the lead's reading, .tmp\lead\kmap1116\pieces.js: a road tile within two of the town)
function startPieces(file) {
	const M = sight.load(file), { W, H, idx } = M;
	const R = new Set();
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (M.road[idx(0, x, y)]) R.add(y * W + x);
	const P = roadPieces(R, W, H);
	return sight.starts(M).filter(s => (s.l || 0) === 0).map(s => {
		const hit = new Set();
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const c = (s.at[1] + dy) * W + s.at[0] + dx; if (R.has(c)) hit.add(P.of.get(c)); }
		return { colour: s.colour, pieces: [...hit] };
	});
}

// the player's recorded options of that map (the paths, the seed and declaremods dropped: the test install has no mods)
const K = JSON.parse('{"w":"108","h":"108","players":"4","humans":"4","factions":"random,random,random,random","bio.compOnly":"0","teams":"red,tan;blue,green","humancolors":"red","preset":"nostalgia","bio.artifactDensity":"0.006","bio.artifactRichness":"0.5","bio.biomeWobble":"0.6","bio.bonusDensity":"1","bio.borderSolidity":"1","bio.chokeGuardRatio":"0.7","bio.decorDensity":"1","bio.dragonIslandLayout":"0","bio.dwellingDensity":"1","bio.guardBottlenecks":"1","bio.guardDensity":"1","bio.guardDistance":"0","bio.guardDwellings":"1","bio.guardGradient":"0","bio.guardMines":"1","bio.guardPortals":"2","bio.guardShare":"1","bio.guardTreasure":"1","bio.highLootRatio":"0.25","bio.interconnectPortal":"0.2","bio.interconnectivity":"0.6","bio.islandShape":"1","bio.layoutFamily":"7","bio.lootGuardWeight":"1","bio.lowLootRatio":"0.25","bio.mineDensity":"1","bio.mineGuardWeight":"1","bio.monsterStrength":"0","bio.objectGuardShare":"0.75","bio.openPathNoRoad":"0.55","bio.openPathRoad":"0.26","bio.pickupDensity":"1","bio.resourceDensity":"1","bio.richPlacement":"3","bio.riverAmount":"1","rivers":"1","bio.roadCobblestone":"1","bio.roadDirt":"1","bio.roadGravel":"1","bio.roadNetwork":"1","bio.roadType":"2","bio.stackScale":"1","bio.startZoneShare":"0.5","bio.starterMines":"1","bio.subterraneanGateRatio":"1","bio.subterraneanNarrow":"0.6","bio.subterraneanOpen":"0.57","bio.teams":"1","bio.townRatio":"0.1","bio.undergroundStarts":"4","bio.waterAccess":"2","bio.waterBuildings":"1","bio.waterContent":"0","bio.waterCoverage":"0","bio.waterShape":"8","bio.waterTreasure":"1","bio.zoneCap":"300","bio.zoneCells":"400","bio.zoneSizeVariety":"0"}');

const gen = (seed, extra = [], opts = null) => {
	const out = path.join(testTmp(), `vmapgen_startroad_${seed}.vmap`);
	const a = [path.join(__dirname, '../src/main/generate-cli.js'), '--out', out, '--declaremods', '0', '--seed', String(seed), ...extra];
	if (opts) for (const [k, v] of Object.entries(opts)) a.push('--' + k, String(v));
	else a.push('--bio.roadNetwork', '1', '--w', '108', '--h', '108', '--players', '4', '--humans', '1');   // a planned map has the net only where its plan or the player asks for it (S752)
	const r = spawnSync(process.execPath, a, { encoding: 'utf8', timeout: 380000, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });
	assert.strictEqual(r.status, 0, (r.stderr || '').slice(-800));
	return out;
};

test('a start on a road piece of its own is joined to the network (a plan with two pieces)', () => {
	const W = 40, H = 20;
	const R = new Set();
	for (let x = 2; x <= 8; x++) R.add(5 * W + x);        // piece of the first town
	for (let x = 20; x <= 30; x++) R.add(5 * W + x);      // piece of the second town
	const town = (x, y, owner) => ({ type: 'town', l: 0, x, y, template: { mask: ['x'] }, options: { owner } });
	const plan = { roadCells: R, objects: [town(3, 5, 'red'), town(28, 5, 'blue')], p: {}, openMask: null };
	const d = { blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => [[x, y]], isDecor: () => false, clearScenery: () => 0, blocked: new Uint8Array(W * H) };
	const r = joinStartRoads(plan, W, H, 0, d);
	assert.strictEqual(r.joined, 1);
	assert.deepStrictEqual(r.left, []);
	assert.strictEqual(roadPieces(plan.roadCells, W, H).list.length, 1, 'one piece after the join');
});

test('a start with a portal reached from its own ground and no stack in the way has a path out and gets no road; a stack on the portal takes it back (S294)', () => {
	const W = 40, H = 20;
	const mk = () => {
		const R = new Set();
		for (let x = 2; x <= 8; x++) R.add(5 * W + x);
		for (let x = 20; x <= 30; x++) R.add(5 * W + x);
		const town = (x, y, owner) => ({ type: 'town', l: 0, x, y, template: { mask: ['x'] }, options: { owner } });
		const portal = { type: 'monolithTwoWay', l: 0, x: 6, y: 7, template: { mask: ['x'] }, options: {} };
		return { R, town, portal };
	};
	const d = { blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => [[x, y]], isDecor: () => false, clearScenery: () => 0, blocked: new Uint8Array(W * H) };
	const a = mk();
	const planA = { roadCells: a.R, objects: [a.town(3, 5, 'red'), a.town(28, 5, 'blue'), a.portal], p: {}, openMask: null };
	const rA = joinStartRoads(planA, W, H, 0, d);
	assert.ok(rA.portal.includes('red'), 'red has a portal out (the open ground is shared with blue, who has it too)');
	assert.strictEqual(rA.joined, 0, 'no road is added');
	const b = mk();
	const stack = { type: 'randomMonster', l: 0, x: 6, y: 7, template: { mask: ['x'] }, options: {} };
	const planB = { roadCells: b.R, objects: [b.town(3, 5, 'red'), b.town(28, 5, 'blue'), b.portal, stack], p: {}, openMask: null };
	const rB = joinStartRoads(planB, W, H, 0, d);
	assert.deepStrictEqual(rB.portal, [], 'a stack on the portal: no path out by it');
	assert.strictEqual(rB.joined, 1, 'the road is added');
});

test('a start on a level with no road tile left gets a road from its door to the portal out (S295: "yes, they should all have a road out")', () => {
	const W = 40, H = 20;
	// the door tile is the town's own body, as in the game's towns; the portal is entered from below and from the sides
	const town = { type: 'town', l: 0, x: 5, y: 5, template: { mask: ['BAB'], visitableFrom: ['---', '+-+', '+++'] }, options: { owner: 'red' } };
	const portal = { type: 'monolithTwoWay', l: 0, x: 20, y: 5, template: { mask: ['A'], visitableFrom: ['---', '+-+', '+++'] }, options: {} };
	const d = { blockingCells: (t, x, y) => (t.mask[0].length === 3 ? [[x - 1, y], [x, y], [x + 1, y]] : [[x, y]]), visitableCells: (t, x, y) => [[x, y]], isDecor: () => false, clearScenery: () => 0,
		blocked: new Uint8Array(W * H), zone: new Int32Array(W * H), linked: new Set() };
	const plan = { roadCells: new Set(), objects: [town, portal], p: {}, openMask: null };
	const r = joinStartRoads(plan, W, H, 0, d);
	assert.deepStrictEqual(r.roadOut, ['red']);
	assert.ok(plan.roadCells.has(6 * W + 5), 'the road begins in front of the door');
	assert.ok(plan.roadCells.has(5 * W + 20), 'and runs onto the portal');
	assert.strictEqual(roadPieces(plan.roadCells, W, H).list.length, 1);
});

test('a road that passes a portal without a road of its own stays whole where it steps corner to corner beside it (S477, S277)', () => {
	const { portalPictureRoads } = require('../src/biome/gateroad'), W = 40, H = 20, at = (x, y) => y * W + x;
	// east along row 10, a step corner to corner two tiles off the portal's door, on along row 11; a spur of two tiles ends at the door
	const R = new Set();
	for (let x = 2; x <= 20; x++) R.add(at(x, 10));
	for (let x = 21; x <= 36; x++) R.add(at(x, 11));
	const portal = { type: 'monolithTwoWay', subtype: 'monolith1', l: 0, x: 21, y: 8, _roadWanted: false, template: { mask: ['VV', 'VA'], visitableFrom: ['---', '+-+', '+++'] }, options: {} };
	const plan = { roadCells: R, objects: [portal], zone: new Int32Array(W * H), p: {} };
	portalPictureRoads(plan, W, H, 0, new Uint8Array(W * H), { visitableCells: (t, x, y) => [[x, y]], allowedDirs: () => [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] });
	const P = roadPieces(plan.roadCells, W, H);
	assert.strictEqual(P.list.length, 1, `${P.list.map(c => c.length)} tiles`);
	assert.ok(plan.roadCells.has(at(2, 10)) && plan.roadCells.has(at(36, 11)), 'the road still leads from one side to the other');
});

test('a trunk with no way round a portal\'s picture stays, and its arm to the portal\'s door goes when the portal carries no road (S046, S477)', () => {
	const { portalPictureRoads } = require('../src/biome/gateroad'), W = 40, H = 20, at = (x, y) => y * W + x;
	// the only gap in a wall leads under the portal's picture: the road runs through it down column 20, and an arm ends at the door (22,8)
	const R = new Set(), blocked = new Uint8Array(W * H);
	for (let x = 0; x < W; x++) if (x < 20 || x > 22) blocked[at(x, 7)] = 1;
	for (let y = 1; y <= 15; y++) R.add(at(20, y));
	for (const [x, y] of [[21, 10], [22, 10], [22, 9], [22, 8]]) R.add(at(x, y));
	const portal = { type: 'subterraneanGate', subtype: 'object', l: 0, x: 22, y: 8, _roadWanted: false, template: { mask: ['VVV', 'VVA'], visitableFrom: ['---', '+-+', '+++'] }, options: {} };
	const plan = { roadCells: R, objects: [portal], zone: new Int32Array(W * H), p: {} };
	const r = portalPictureRoads(plan, W, H, 0, blocked, { visitableCells: (t, x, y) => [[x, y]], allowedDirs: () => [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] });
	assert.strictEqual(r.left, 1, 'the premise: no way round');
	for (let y = 1; y <= 15; y++) assert.ok(plan.roadCells.has(at(20, y)), `the trunk at row ${y}`);
	assert.ok(!plan.roadCells.has(at(22, 8)) && !portal._roadStays, 'no road on the door');
});

test('a start walled off from the network by an object no road may cross is reported, not joined', () => {
	const W = 40, H = 10;
	const R = new Set();
	for (let x = 2; x <= 8; x++) R.add(5 * W + x);
	for (let x = 30; x <= 36; x++) R.add(5 * W + x);
	const town = (x, y, owner) => ({ type: 'town', l: 0, x, y, template: { mask: ['x'] }, options: { owner } });
	const wall = [];
	for (let y = 0; y < H; y++) wall.push({ type: 'mine', l: 0, x: 15, y, template: { mask: ['x'] }, options: {} });
	const plan = { roadCells: R, objects: [town(3, 5, 'red'), town(33, 5, 'blue'), ...wall], p: {}, openMask: null };
	const d = { blockingCells: (t, x, y) => [[x, y]], visitableCells: (t, x, y) => (t.mask && /town/.test(String(t.name || '')) ? [[x, y]] : []), isDecor: () => false, clearScenery: () => 0, blocked: new Uint8Array(W * H) };
	const r = joinStartRoads(plan, W, H, 0, d);
	assert.strictEqual(r.joined, 0);
	assert.deepStrictEqual(r.noWalk.concat(r.left).length, 1, 'the cut-off start is named');
});

test("The player's recorded options, seed 125077493 (108x108 four players, the nostalgia preset): every start town touches one and the same road piece", { timeout: 400000 }, () => {
	const out = gen(125077493, [], K);
	const st = startPieces(out);
	for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json'), out + '.log']) fs.rmSync(f, { force: true });
	assert.ok(st.length >= 4, 'the starts are read: ' + JSON.stringify(st));
	const first = new Set(st[0].pieces);
	assert.ok(st.every(s => s.pieces.some(p => first.has(p))), 'one network: ' + JSON.stringify(st));
});

for (const seed of [125077493, 7]) {
	test(`108x108 four players free layout, seed ${seed}: every start town touches one and the same road piece`, { timeout: 400000 }, () => {
		const out = gen(seed);
		const st = startPieces(out);
		for (const f of [out, out + '.zones.json', out.replace(/\.vmap$/, '.zonedump.json'), out + '.log']) fs.rmSync(f, { force: true });
		assert.ok(st.length >= 4, 'the starts are read: ' + JSON.stringify(st));
		const first = new Set(st[0].pieces);
		assert.ok(st.every(s => s.pieces.some(p => first.has(p))), 'one network: ' + JSON.stringify(st));
	});
}
