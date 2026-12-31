/**
 * portal-roads.test.js - roads at portals follow the originals (S477). the player, S046: "its not necessary to put a road to every portal, but every portal to a road
 * should go to a portal with a road"; S053: "the road connects to the monolith's front by running underneath it"; 2026-11-22: "incorrect portal road approaches
 * and endings still". The originals' door has a road on about one portal in ten (the Checker's table of 1,116 portal objects: two-way monoliths 9.8 percent,
 * gates 9.3, one-way 3.4); a pair carries a road on both doors or neither; the road reaches the door from outside the picture and no road lies on the
 * picture's other cells.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { teleportRoads, pickPortalRoads, portalPictureRoads } = require('../src/biome/gateroad');
const { allowedDirs } = require('../src/biome/content');

const W = 14, H = 14, OCC = 1;
const at = (x, y) => y * W + x;
// a two-way monolith: the door is the bottom right cell of its mask, the other three cells are picture a hero may walk
const MONO = { mask: ['VV', 'VA'], visitableFrom: ['---', '+-+', '+++'] };
const visit = (tpl, x, y) => [[x, y]];
const mono = (x, y, wanted) => ({ type: 'monolithTwoWay', subtype: 'monolith1', l: 0, x, y, template: MONO, _roadWanted: wanted });
const level = (objects, road, wall = []) => {
	const blocked = new Uint8Array(W * H);
	for (const [x, y] of wall) blocked[at(x, y)] |= OCC;
	return { plan: { objects, roadCells: new Set(road.map(([x, y]) => at(x, y))), openMask: null, p: {} }, blocked };
};
const picture = (x, y) => [[x - 1, y - 1], [x, y - 1], [x - 1, y]];
const joined = (R, a, b) => { const seen = new Set([a]), q = [a]; for (let i = 0; i < q.length; i++) { const x = q[i] % W, y = (q[i] / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = at(x + dx, y + dy); if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && R.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } } return seen.has(b); };

test('pairs are picked whole and the share is the originals\'', () => {
	const mk = n => { const plans = [{ objects: [] }, { objects: [] }]; for (let i = 0; i < n; i++) for (const l of [0, 1]) plans[l].objects.push({ type: 'monolithTwoWay', l, x: i, y: 1, template: MONO, _pair: `mono_sub_${i}` }); return plans; };
	const plans = mk(2000);
	const r = pickPortalRoads(plans, 7);
	assert.strictEqual(r.pairs, 2000);
	for (let i = 0; i < 2000; i++) assert.strictEqual(plans[0].objects[i]._roadWanted, plans[1].objects[i]._roadWanted, 'both ends alike');
	const share = r.wanted / r.pairs;
	assert.ok(share > 0.08 && share < 0.12, `share ${share}`);
	// the same seed picks the same
	const again = mk(2000); pickPortalRoads(again, 7);
	assert.deepStrictEqual(again[0].objects.map(o => o._roadWanted), plans[0].objects.map(o => o._roadWanted));
});

test('nine in a hundred gates carry a road, as the originals\': as many are picked as those that carry one anyway leave open (S733; 1.4 in a hundred on the merged line of 2026-12-25)', () => {
	const mk = stays => { const plans = [{ objects: [] }, { objects: [] }]; for (let i = 0; i < 4000; i++) for (const l of [0, 1]) plans[l].objects.push({ type: 'subterraneanGate', l, x: i, y: 1, template: MONO, _pair: `gate_${i}_1`, ...(l && i % 1000 < stays ? { _roadStays: true } : {}) }); return plans; };
	const none = pickPortalRoads(mk(0), 7), some = pickPortalRoads(mk(73), 7);
	const many = pickPortalRoads(mk(150), 7);
	for (const r of [none, some]) assert.ok(r.wanted / r.pairs > 0.08 && r.wanted / r.pairs < 0.105, `with a road ${r.wanted / r.pairs}`);
	assert.strictEqual(many.wanted / many.pairs, 0.15, 'where more than that carry one anyway none is picked');
});

test('a template\'s link decides whether its portals carry a road, both ends alike, whatever the share; a road that has to stay comes first', () => {
	const mk = (i, l, link, more = {}) => ({ type: l ? 'subterraneanGate' : 'monolithTwoWay', l, x: i, y: 1, template: MONO, _pair: `p${i}`, ...(link === null ? {} : { _linkRoad: link }), ...more });
	const plans = [{ objects: [] }, { objects: [] }];
	for (let i = 0; i < 100; i++) for (const l of [0, 1]) plans[l].objects.push(mk(i, l, i % 2 === 0));
	plans[0].objects.push(mk(200, 0, false, { _roadStays: true })); plans[1].objects.push(mk(200, 1, false));
	pickPortalRoads(plans, 7);
	for (const l of [0, 1]) for (let i = 0; i < 100; i++) assert.strictEqual(plans[l].objects[i]._roadWanted, i % 2 === 0, `pair ${i} level ${l}`);
	for (const l of [0, 1]) assert.strictEqual(plans[l].objects[100]._roadWanted, true, 'a start\'s way out keeps its road on both ends');
});

test('a link that asks a road puts one on a gate and on a one-way exit, past their share', () => {
	const plans = [{ objects: [{ type: 'subterraneanGate', l: 0, x: 3, y: 3, template: {}, _pair: 'gate_3_3', _linkRoad: true }, { type: 'monolithOneWayExit', l: 0, x: 5, y: 5, template: MONO, _pair: 'ow_monolith2', _linkRoad: true }] }];
	pickPortalRoads(plans, 1);
	assert.ok(plans[0].objects.every(o => o._roadWanted === true));
});

test('a portal that carries no road is given none', () => {
	const m = level([mono(7, 7, false)], [[2, 7], [3, 7], [4, 7], [5, 7]]);
	const r = teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit);
	assert.deepStrictEqual(r, { onto: 0, joined: 0, none: 0 });
	assert.ok(!m.plan.roadCells.has(at(7, 7)));
});

test('a portal that carries a road gets it from outside the picture: the run never touches the other cells', () => {
	// road far above; the door's west is the picture's own cell, north is forbidden, so the run goes round by the east or south
	const m = level([mono(7, 7, true)], [[7, 2], [6, 2], [5, 2], [8, 2]]);
	const r = teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit);
	assert.strictEqual(r.joined, 1);
	assert.ok(m.plan.roadCells.has(at(7, 7)), 'the door is road');
	for (const [x, y] of picture(7, 7)) assert.ok(!m.plan.roadCells.has(at(x, y)), `no road on the picture cell (${x},${y})`);
	assert.ok(joined(m.plan.roadCells, at(7, 7), at(7, 2)), 'the door joins the road');
});

test('a door whose only way in is across its own picture is left without a road', () => {
	// every free side of the door walled but the west, which is the picture's own bottom left cell, with road two tiles beyond it
	const m = level([mono(7, 7, true)], [[4, 7], [3, 7]], [[8, 7], [8, 8], [7, 8], [6, 8]]);
	const r = teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit);
	assert.strictEqual(r.none, 1);
	assert.ok(!m.plan.roadCells.has(at(6, 7)) && !m.plan.roadCells.has(at(7, 7)));
});

test('a road that ran across the picture is cut off it and rejoined round; the door of a portal with no road goes too', () => {
	// a road along row 6 over the picture's top cells, the door below it at (7,7); no road wanted
	const road = []; for (let x = 2; x <= 11; x++) road.push([x, 6]); road.push([7, 7]);
	const m = level([mono(7, 7, false)], road);
	const r = portalPictureRoads(m.plan, W, H, 0, m.blocked, { visitableCells: visit, allowedDirs });
	assert.strictEqual(r.cut, 1);
	assert.strictEqual(r.left, 0);
	const R = m.plan.roadCells;
	for (const [x, y] of [...picture(7, 7), [7, 7]]) assert.ok(!R.has(at(x, y)), `(${x},${y}) is off the road`);
	assert.ok(joined(R, at(2, 6), at(11, 6)), 'the two halves of the road meet round the picture');
});

test('a portal that carries a road keeps its door and loses the picture cells; the door is still entered from a side', () => {
	const road = []; for (let x = 2; x <= 11; x++) road.push([x, 6]); road.push([7, 7]);
	const m = level([mono(7, 7, true)], road);
	portalPictureRoads(m.plan, W, H, 0, m.blocked, { visitableCells: visit, allowedDirs });
	const R = m.plan.roadCells;
	for (const [x, y] of picture(7, 7)) assert.ok(!R.has(at(x, y)));
	assert.ok(joined(R, at(2, 6), at(11, 6)));
	// the door lost the one way it was joined (from above, a forbidden side): a way in from a side is laid by the next teleport pass
	assert.ok(!R.has(at(7, 7)) || [[6, 7], [8, 7], [6, 8], [7, 8], [8, 8]].some(([x, y]) => R.has(at(x, y))));
	teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit);
	assert.ok(R.has(at(7, 7)));
	for (const [x, y] of picture(7, 7)) assert.ok(!R.has(at(x, y)));
});

test('where trees stand against the picture the road goes round it through them, never where that opens a line between two lands (R5, S811)', () => {
	// a gate's see-through left column is the only strip left: road down column 6 over the monolith's picture, trees from (5,5) to (5,8), a wall on the other side
	const run = ({ zone = null, big = false } = {}) => {
		const road = [[6, 3], [6, 4], [6, 5], [6, 6], [6, 7], [6, 8], [6, 9], [7, 9], [8, 9], [9, 9], [10, 9], [11, 9], [12, 9]], trees = [[5, 5], [5, 6], [5, 7], [5, 8]].map(([x, y]) => ({ type: 'oakTrees', subtype: 'object', l: 0, x, y, template: { animation: 't', mask: ['B'] } })), wall = [];
		for (let y = 4; y <= 8; y++) for (let x = 8; x < 14; x++) wall.push([x, y]); for (let y = 0; y < 14; y++) if (y < 5 || y > 8) wall.push([5, y]);
		const m = level([mono(7, 7, false), ...trees, ...[[6, 2], [13, 9]].map(([x, y]) => ({ type: 'town', subtype: 'castle', l: 0, x, y, template: { animation: 'c', mask: ['A'] } }))], road, [...wall, ...trees.map(t => [t.x, t.y])]); if (zone) m.plan.zone = Int32Array.from({ length: W * H }, (_, c) => zone(c % W)); if (big) for (const t of trees) t.isBig = true; let gone = 0;
		const r = portalPictureRoads(m.plan, W, H, 0, m.blocked, { visitableCells: (t, x, y) => [[x, y]], allowedDirs, isDecor: o => o.type === 'oakTrees' && !o.isBig, clearScenery: (pl, l, w, h, b, spot) => { for (const o of spot.gone) { b[at(o.x, o.y)] &= ~OCC; gone++; } pl.objects = pl.objects.filter(o => !spot.gone.has(o)); } });
		return { r, gone, on: picture(7, 7).filter(([x, y]) => m.plan.roadCells.has(at(x, y))).length, joined: joined(m.plan.roadCells, at(6, 3), at(12, 9)) };
	};
	const q = run(); assert.deepStrictEqual([q.on, q.joined, q.r.left], [0, true, 0]); assert.ok(q.gone >= 1 && q.gone <= 4 && q.r.cleared === q.gone);
	const line = run({ zone: x => (x < 5 ? 1 : 0) }); assert.deepStrictEqual([line.gone, line.r.left, line.joined], [0, 1, true], 'the trees are the line to the next land: they stay, and so does the road');
	const rock = run({ big: true }); assert.deepStrictEqual([rock.gone, rock.r.left], [0, 1], 'nothing but plain scenery gives way');
});

test('a road that reaches the door of a portal across its picture comes off the picture though the door is one of the loose ends', () => {
	const m = level([mono(7, 7, true)], [...Array.from({ length: 10 }, (_, i) => [i + 2, 5]), [6, 6], [6, 7], [7, 7]]), r = portalPictureRoads(m.plan, W, H, 0, m.blocked, { visitableCells: visit, allowedDirs });
	assert.deepStrictEqual([r.cut, r.left], [1, 0]); for (const [x, y] of picture(7, 7)) assert.ok(!m.plan.roadCells.has(at(x, y)));
	teleportRoads(m.plan, W, H, 0, m.blocked, OCC, visit); assert.ok(m.plan.roadCells.has(at(7, 7)), 'and the door gets its road from a side'); for (const [x, y] of picture(7, 7)) assert.ok(!m.plan.roadCells.has(at(x, y)));
});
