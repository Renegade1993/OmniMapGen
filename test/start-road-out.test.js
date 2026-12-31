/**
 * start-road-out.test.js - every start's own road leads out: it leaves the zone or reaches a gate or monolith (S295, the player: "yes, they should all have a road out"; S294: "Could be also through a portal").
 * startroads.js alone; no map is generated. The two starts it was made for: p4_144L2_s3 green (19 tiles of road, none out) and Coldshadow 200 seed 10 orange (101 tiles, all in its zone), 2026-12-21.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { joinStartRoads } = require('../src/biome/startroads');
const { blockingCells, visitableCells } = require('../src/biome/content');

const W = 40, H = 24, at = (x, y) => y * W + x, all = ['+++', '+-+', '+++'];
const town = (x, y, owner) => ({ type: 'town', l: 0, x, y, options: { owner }, template: { mask: ['A'], visitableFrom: all } });
const portal = (x, y) => ({ type: 'monolithTwoWay', l: 0, x, y, template: { mask: ['A'], visitableFrom: all } });
const tree = (x, y) => ({ type: 'oakTrees', l: 0, x, y, template: { mask: ['B'] } });
// zone 0 is x 0 to 19, zone 1 the rest
const zone = Int32Array.from({ length: W * H }, (_, c) => (c % W < 20 ? 0 : 1));
const run = (objects, road, linked = [[0, 1]]) => {
	const plan = { objects, roadCells: new Set(road), p: {} };
	const r = joinStartRoads(plan, W, H, 0, { blockingCells, visitableCells, isDecor: o => o.type === 'oakTrees', blocked: new Uint8Array(W * H), zone, linked: new Set(linked.flatMap(([a, b]) => [a * 100000 + b, b * 100000 + a])),
		clearScenery: (pl, l, w, h, b, { gone }) => { pl.objects = pl.objects.filter(o => !gone.has(o)); return gone.size; } });
	return { r, R: plan.roadCells, plan };
};
const joined = (R, a, b) => { const s = new Set([a]), q = [a]; for (let i = 0; i < q.length; i++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = q[i] + dy * W + dx; if (R.has(n) && !s.has(n)) { s.add(n); q.push(n); } } return s.has(b); };

test('a start alone on its level whose road ends in its own zone gets one to the monolith it can walk to', () => {
	const { r, R } = run([town(5, 5, 'green'), portal(15, 18)], [at(5, 6), at(5, 7), at(5, 8)]);
	assert.deepStrictEqual(r.roadOut, ['green']);
	assert.ok(joined(R, at(5, 6), at(15, 18)), 'the road reaches the monolith');
	assert.ok([...R].every(c => zone[c] === 0), 'and stays in the zone');
});

test('the nearer way out is taken: a road of the same zone that leaves it already', () => {
	const out = []; for (let x = 9; x < 30; x++) out.push(at(x, 8));
	const { r, R } = run([town(5, 5, 'green'), portal(15, 22)], [at(5, 6), ...out]);
	assert.deepStrictEqual(r.roadOut, ['green']);
	assert.ok(joined(R, at(5, 6), at(29, 8)));
	assert.ok(![...R].some(c => ((c / W) | 0) > 10), 'no road to the farther monolith');
});

test('a road that leaves the zone or stands at a monolith already: nothing is added', () => {
	const out = []; for (let x = 5; x < 30; x++) out.push(at(x, 6));
	assert.deepStrictEqual([run([town(5, 5, 'green'), portal(15, 18)], out).r.roadOut, run([town(5, 5, 'green'), portal(8, 6)], [at(5, 6), at(6, 6), at(7, 6), at(8, 6)]).r.roadOut], [[], []]);
	const short = run([town(5, 5, 'green'), portal(8, 6)], [at(5, 6), at(6, 6), at(7, 6)]);
	assert.deepStrictEqual([short.r.tiles, short.R.has(at(8, 6))], [1, true], 'a road one tile short of the monolith gets that tile');
});

test('never through the wall to a zone the template does not link while another way exists; scenery in the way goes', () => {
	// a wall of trees across the zone between the town and its monolith; the zone next door, not linked, is open ground
	const wall = []; for (let x = 0; x < 20; x++) wall.push(tree(x, 12));
	const { r, R, plan } = run([town(16, 5, 'green'), portal(16, 18), ...wall], [at(16, 6)], []);
	assert.deepStrictEqual(r.roadOut, ['green']);
	assert.ok([...R].every(c => c % W < 19), 'it keeps off the line with the unlinked zone');
	assert.strictEqual(plan.objects.filter(o => o.type === 'oakTrees').length, 19, 'one tree made way');
});

// zones for the two cases below: 0 the start's own (x 0 to 12), 1 another start's (13 to 26), 2 neutral ground (27 up)
const three = Int32Array.from({ length: W * H }, (_, c) => (c % W < 13 ? 0 : c % W < 27 ? 1 : 2));
const runOn = (zones, objects, road, more = {}) => {
	const plan = { objects, roadCells: new Set(road), p: {} }, linked = new Set([[0, 1], [1, 2]].flatMap(([a, b]) => [a * 100000 + b, b * 100000 + a]));
	const r = joinStartRoads(plan, W, H, 0, { blockingCells, visitableCells, isDecor: () => false, blocked: new Uint8Array(W * H), zone: zones, linked, clearScenery: () => 0, ...more });
	return { r, R: plan.roadCells };
};

test('a road that only runs into another start\'s zone is no road out: the start gets one to the monolith that comes out on neutral ground (S638)', () => {
	const road = []; for (let x = 5; x < 20; x++) road.push(at(x, 6));
	const { r, R } = runOn(three, [town(5, 5, 'green'), town(20, 5, 'red'), portal(4, 18)], [...road, at(20, 6)]);
	assert.ok(r.roadOut.includes('green'), JSON.stringify(r));
	assert.ok(joined(R, at(5, 6), at(4, 18)), 'to its own monolith');
	assert.ok(!r.roadOutFallback.includes('green'));
});

test('a gate whose other end is in another start\'s zone is no way out while another is there; with nothing else it is the fallback, and named', () => {
	const bad = { ...portal(4, 12), bad: true }, comesOut = o => !o.bad;
	const a = runOn(three, [town(5, 5, 'green'), bad, portal(4, 20)], [at(5, 6)], { comesOut });
	assert.deepStrictEqual([a.r.roadOut, a.r.roadOutFallback], [['green'], []]);
	assert.ok(joined(a.R, at(5, 6), at(4, 20)), 'past the near one, to the one that comes out on neutral ground');
	// the start shut in with that gate alone: a wall no road may cross down the zone's side
	const wall = []; for (let y = 0; y < H; y++) wall.push({ type: 'creatureBank', l: 0, x: 11, y, template: { mask: ['B'] } });
	const b = runOn(three, [town(5, 5, 'green'), bad, ...wall], [at(5, 6)], { comesOut });
	assert.deepStrictEqual([b.r.roadOut, b.r.roadOutFallback, b.r.noRoadOut], [['green'], ['green'], []]);
	assert.ok(joined(b.R, at(5, 6), at(4, 12)), 'never left without its road');
});

// S277-GUARD: on published 0.3.38 (5SB0b, five players, seed 1) the road took the trees beside a guard and three starts met without a fight. A wall of trees across the zone, with a door in it at x 3
const walled = door => { const l = []; for (let x = 0; x < 20; x++) if (!door || x !== 3) l.push(tree(x, 12)); return l; };
const stack = (x, y) => ({ type: 'randomMonster', l: 0, x, y, template: { mask: ['A'], visitableFrom: all } });
const shutEast = () => { const l = []; for (let y = 0; y < H; y++) l.push({ type: 'house', l: 0, x: 19, y, template: { mask: ['B'] } }); return l; };   // nothing goes round by the zone next door

test('the road goes under the guard of a door, and the trees beside him stay', () => {
	const { r, R, plan } = run([town(16, 5, 'green'), portal(16, 18), stack(3, 12), ...walled(true).filter(t => t.x < 19), ...shutEast()], [at(16, 6)], []);
	assert.deepStrictEqual([r.roadOut, r.guarded, r.cleared], [['green'], [], 0]);
	assert.ok(R.has(at(3, 12)), 'through the door');
	assert.strictEqual(plan.objects.filter(o => o.type === 'oakTrees').length, 18);
});

test('a start walled in by scenery with no guard in the wall is let out', () => {
	const { r } = run([town(16, 5, 'green'), portal(16, 18), ...walled(false).filter(t => t.x < 19), ...shutEast()], [at(16, 6)], []);
	assert.deepStrictEqual([r.roadOut, r.guarded, r.cleared], [['green'], [], 1]);
});

test('scenery inside the guard\'s ring may go for the road: a hero still meets him there', () => {
	// houses over the door: no road goes straight through it
	const house = (x, y) => ({ type: 'house', l: 0, x, y, template: { mask: ['B'] } });
	const { r, plan } = run([town(16, 5, 'green'), portal(16, 18), stack(3, 13), ...walled(true).filter(t => t.x < 19), ...shutEast(), house(2, 11), house(3, 11)], [at(16, 6)], []);
	assert.deepStrictEqual([r.roadOut, r.cleared], [['green'], 1]);
	const left = plan.objects.filter(o => o.type === 'oakTrees').map(o => o.x);
	for (let x = 5; x < 19; x++) assert.ok(left.includes(x), `the tree at ${x}, out of his ring, stays`);
});
