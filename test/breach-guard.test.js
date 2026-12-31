/**
 * breach-guard.test.js - S048 (the lead, 2026-12-21: "No start walks into another start's zone without a fight"): the last road call clears a wall between two zones
 * for a step that touches at a corner only (the player, 2026-10-22), and the export then posts a guard there (src/biome/breachguard.js).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const content = require('../src/biome/content');
const { closeDiagonalSteps } = require('../src/biome/gateroad');
const { clearScenery } = require('../src/biome/plan');
const { guardBreaches } = require('../src/biome/breachguard');

const W = 14, H = 12, N = W * H;
const { OCCUPIED, blockingCells, visitableCells, allowedDirs } = content;
const ROCK = { animation: 'rock', mask: ['B'] };
const HUT = { animation: 'hut', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };
const WOLF = { animation: 'wolf', mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] };
const cellsOf = o => ({ block: blockingCells(o.template, o.x, o.y), visit: visitableCells(o.template, o.x, o.y) });

/** Two zones, the line between x 6 and 7, a wall of rocks on x 7; a road that meets at a corner through it; a stack far off in zone 0. */
function level() {
	const blocked = new Uint8Array(N), zone = new Int16Array(N), objects = [];
	for (let y = 0; y < H; y++) { for (let x = 0; x < W; x++) zone[y * W + x] = x < 7 ? 0 : 1; objects.push({ instanceName: `rock${y}`, l: 0, x: 7, y, type: 'rock', subtype: 'object', template: ROCK }); }
	objects.push({ instanceName: 'hut', l: 0, x: 6, y: 6, type: 'faerieRing', subtype: 'object', template: HUT });
	objects.push({ instanceName: 'wolf', l: 0, x: 2, y: 2, type: 'monster', subtype: 'core:wolf', template: WOLF, options: { amount: 20 } });
	for (const o of objects) for (const [x, y] of blockingCells(o.template, o.x, o.y)) blocked[y * W + x] |= OCCUPIED;
	// (6,5) and (7,6): the hut fills (6,6), so only the rock on (7,5) can join them; (7,6) is a road tile whose rock went before
	objects.splice(objects.findIndex(o => o.instanceName === 'rock6'), 1); blocked[6 * W + 7] = 0;
	const roadCells = new Set([5 * W + 5, 5 * W + 6, 6 * W + 7, 6 * W + 8]);
	return { plan: { objects, zone, roadCells, p: {} }, blocked };
}

const guard = plan => guardBreaches({ W, H, l: 0, objects: plan.objects, zone: plan.zone, closed: () => false, breaches: plan.roadBreaches || [], cellsOf });

/** Can a hero cross from zone 0 into zone 1 with no fight? */
function crosses(objects, zone) {
	const solid = new Set(), ring = new Set();
	for (const o of objects) { for (const [x, y] of blockingCells(o.template, o.x, o.y)) solid.add(y * W + x); if (o.type === 'monster') for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) ring.add((o.y + b) * W + o.x + a); }
	const q = [10 * W + 1], seen = new Set(q);
	for (const c of q) { if (zone[c] === 1) return true; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const x = c % W + a, y = ((c / W) | 0) + b, n = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || seen.has(n) || solid.has(n) || ring.has(n)) continue; seen.add(n); q.push(n); } }
	return false;
}

test('the wall the last road call takes is written down and gets a guard, a copy of the nearest stack', () => {
	const { plan, blocked } = level();
	closeDiagonalSteps(plan, W, H, 0, blocked, OCCUPIED, blockingCells, { allowBlock: true, clearScenery, isDecor: o => !o.template.visitableFrom, visitOf: visitableCells, dirsOf: allowedDirs, finalClear: true });
	assert.ok(plan.roadCells.has(5 * W + 7), 'the road takes (7,5)');
	assert.ok((plan.roadBreaches || []).includes(5 * W + 7), 'the tile is written down');
	assert.ok(crosses(plan.objects, plan.zone), 'the premise: a hero crosses with no fight');
	const r = guard(plan);
	assert.ok(r.posted.length >= 1 && r.posted.length <= 2, `${r.posted.length} posted`);
	assert.strictEqual(r.open, 0);
	assert.deepStrictEqual([r.posted[0].type, r.posted[0].subtype, r.posted[0].options.amount], ['monster', 'core:wolf', 20]);
	assert.ok(!crosses(plan.objects.concat(r.posted), plan.zone), 'and now only by a fight');
});

test('a breach a stack already watches gets none, nor one between zones a link joins with no guard', () => {
	const { plan } = level();
	plan.objects = plan.objects.filter(o => o.instanceName !== 'rock5'); plan.roadBreaches = [5 * W + 7];
	assert.strictEqual(guardBreaches({ W, H, l: 0, objects: plan.objects, zone: plan.zone, closed: () => false, breaches: plan.roadBreaches, free: new Set(['0-1']), cellsOf }).posted.length, 0);
	const near = { ...plan.objects.find(o => o.instanceName === 'wolf'), x: 7, y: 5 };
	assert.strictEqual(guard({ ...plan, objects: plan.objects.concat(near) }).posted.length, 0);
});

test('where one stack cannot hold every step, two stand with a tile between them, never side by side (S110)', () => {
	// a doorway five tiles wide whose wall is gone whole: from (7,5) no single tile holds every step
	const { plan } = level(), wide = new Set(['rock3', 'rock4', 'rock5', 'rock7', 'hut']);
	plan.objects = plan.objects.filter(o => !wide.has(o.instanceName)); plan.roadBreaches = [4 * W + 7, 5 * W + 7, 6 * W + 7];
	const r = guard(plan), s = r.posted;
	assert.ok(s.length >= 2, `${s.length} posted`); assert.strictEqual(r.open, 0);
	for (const a of s) for (const b of s) if (a !== b) assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) > 1, `(${a.x},${a.y}) beside (${b.x},${b.y})`);
	assert.ok(!crosses(plan.objects.concat(s), plan.zone));
});

// The lists as the generator hands them over (generate.js; the Reviewer, 2026-12-25): `objects`, to be written, was gathered from the plans before the road passes and still holds the piece they cleared; the plan has a new
// list without it. The guard was given the first and posted none on 134 maps
const fs = require('fs'), path = require('path'), { standing, noting, reopened } = require('../src/biome/linefill');
// a whole wall on x 7, one piece of it two tiles wide, (7,7) and (8,7); behind it, in zone 1, a road that meets at a corner, (8,6) and (9,7), with a hut on the other side of the step
const exported = () => {
	const { plan, blocked } = level(); blocked.fill(0); plan.objects = plan.objects.filter(o => !/^(rock|hut)/.test(o.instanceName)); const put = (instanceName, x, y, template) => plan.objects.push({ instanceName, l: 0, x, y, type: instanceName === 'hut' ? 'faerieRing' : 'rock', subtype: 'object', template });
	for (let y = 0; y < H; y++) if (y !== 7) put(`rock${y}`, 7, y, ROCK); put('wide', 8, 7, { animation: 'rock', mask: ['BB'] }); put('hut', 9, 6, HUT); plan.roadCells = new Set([5 * W + 8, 6 * W + 8, 7 * W + 9, 7 * W + 10]);
	for (const o of plan.objects) for (const [x, y] of blockingCells(o.template, o.x, o.y)) blocked[y * W + x] |= OCCUPIED;
	const objects = plan.objects.slice(), gathered = new Set(objects), takenOff = []; assert.ok(!crosses(objects, plan.zone), 'the wall is whole');
	closeDiagonalSteps(plan, W, H, 0, blocked, OCCUPIED, blockingCells, { allowBlock: true, clearScenery: noting(takenOff, clearScenery), isDecor: o => !o.template.visitableFrom, visitOf: visitableCells, dirsOf: allowedDirs, finalClear: true });
	return { plan, objects, gathered, takenOff };
};
const post = (plan, list) => guardBreaches({ W, H, l: 0, objects: list, zone: plan.zone, closed: () => false, breaches: plan.roadBreaches || [], cellsOf });

test('the guard is posted on a line a cleared piece opened, its road on it, from the lists of the export', () => {
	const { plan, objects, gathered } = exported(); assert.ok(objects.some(o => o.instanceName === 'wide') && !plan.objects.some(o => o.instanceName === 'wide'), 'the piece is still on the list to write');
	assert.strictEqual(post(plan, objects).posted.length, 0, 'the fault: asked of that list the wall still stands');
	const here = standing(objects, [plan], gathered), r = post(plan, here); assert.ok(crosses(here, plan.zone), 'the premise: a real way'); assert.ok(r.posted.length >= 1); assert.strictEqual(r.open, 0); assert.ok(!crosses(here.concat(r.posted), plan.zone));
});
test('where the road is gone again the line is closed first, and no stack is posted on it', () => {
	const { plan, objects, gathered, takenOff } = exported(); plan.roadCells.delete(7 * W + 8);
	const here = standing(objects, [plan], gathered), hard = new Set(here.flatMap(o => blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x))), tiles = takenOff.flatMap(o => blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x)).filter(c => !plan.roadCells.has(c));
	for (const c of reopened({ W, H, tiles, walks: c2 => !hard.has(c2), zone: plan.zone })) { const o = { instanceName: `again${c}`, l: 0, x: c % W, y: (c / W) | 0, type: 'rock', subtype: 'object', template: ROCK }; objects.push(o); plan.objects.push(o); }
	const now = standing(objects, [plan], gathered); assert.ok(!crosses(now, plan.zone), 'closed'); assert.strictEqual(now.length, new Set(now).size, 'nothing twice'); assert.strictEqual(post(plan, now).posted.length, 0);
});
test('generate.js closes the lines without a road, then gives the guard what stands', () => {
	const g = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), at = g.indexOf('.guardBreaches({'), before = g.lastIndexOf('\n\tcloseLines();', at); assert.ok(before > 0);
	assert.match(g.slice(at, at + 260), /objects: require\('\.\.\/biome\/linefill'\)\.standing\(objects, plans, gathered\)/); assert.ok(g.indexOf('\n\tcloseLines();', at) > at, 'and once more after the later passes');
});
