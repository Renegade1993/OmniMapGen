'use strict';
/**
 * Golems Aplenty toward its original scenario (S730, S809): its scenery is laid with the scenario's own pieces as often as its maker used them (templatepieces.js), groves stand on its wide lawns (templatelawns.js), no
 * stack stands in the open guarding nothing (idlestacks.js), a castle's road takes the short way out (roadshort.js) and loose treasure lies in nooks (lootnooks.js). No map is made here.
 */
const test = require('node:test'), assert = require('node:assert');
const { kindOf, kindFor, isPlainScenery } = require('../src/biome/artpass'), CORE = require('../src/biome/decor.sets.json').sets;
const { templateSets, hasPieces } = require('../src/biome/templatepieces'), LIST = require('../src/biome/templatepieces.json')['Golems Aplenty'];
const { idleStacks } = require('../src/biome/idlestacks'), { dressLawns, STAMPS } = require('../src/biome/templatelawns'), { shortWays } = require('../src/biome/roadshort'), { gatherLoot } = require('../src/biome/lootnooks'), { watchStarts } = require('../src/biome/startwatch');
const { visitableCells, blockingCells } = require('../src/biome/content'), { OBJECT_TEMPLATES } = require('../src/stitch/zones');

const T = 'Golems Aplenty', look = a => String(a).toLowerCase();
const all = sets => Object.values(sets).flat().flatMap(s => s.templates);

test('the scenario has a list, other templates have none and keep the sets they had', () => {
	assert.ok(hasPieces(T)); for (const n of ['Classic', 'Headquarters', 'Jebus Cross', 'Coldshadow\'s Fantasy']) assert.ok(!hasPieces(n), n);
	const base = g => CORE[g]; assert.strictEqual(templateSets('Headquarters', base, { kindOf, kindFor })('dt'), CORE.dt);
	assert.strictEqual(templateSets(T, base, { kindOf, kindFor })('sw'), CORE.sw, 'a ground the scenario does not have');
});

test('its pieces weigh as the scenario has them, a mod\'s as one of the game\'s own, and what a mod took out is gone', () => {
	const mine = { type: 'pineTrees', subtype: 'object', animation: 'modTree1', mask: ['VV', 'VB'] };
	const with_ = g => ({ ...CORE[g], tree: [...CORE[g].pineTrees || [], ...(CORE[g].tree || []), { name: 'x:woods', templates: [mine] }] });
	const sets = templateSets(T, with_, { kindOf, kindFor })('dt'), own = sets.own.flatMap(s => s.templates), n = LIST.grounds.dt;
	const a = own.find(t => look(t.animation) === 'avlpntr4'), b = own.find(t => look(t.animation) === 'avlautr4'); assert.ok(a && b);
	assert.ok(Math.abs(a.use / b.use - n.avlpntr4 / n.avlautr4) < 1e-9, 'two trees weigh as their numbers on the scenario');
	const trees = sets.own.filter(s => kindOf(s.templates[0].type) === 'tree'), games = new Set(); for (const l of Object.values(CORE.dt)) for (const s of l) if (!(s.factions && s.factions.length)) for (const t of s.templates) if (kindOf(t.type) === 'tree') games.add(look(t.animation));
	assert.ok(Math.abs(trees.reduce((s, q) => s + q.w, 0) - games.size) < 1e-6, 'together they weigh as many pieces as the game has of the kind');
	assert.strictEqual(all(sets).find(t => t.animation === 'modTree1').use, 1);
	assert.ok(!own.some(t => /^(reef|kelp)/i.test(t.type)), 'no sea plant on land (S060)');
	const without = g => Object.fromEntries(Object.entries(CORE[g]).map(([k, l]) => [k, l.map(s => ({ ...s, templates: s.templates.filter(t => look(t.animation) !== 'avlpntr4') }))]));
	assert.ok(!all(templateSets(T, without, { kindOf, kindFor })('dt')).some(t => look(t.animation) === 'avlpntr4'), 'a piece a mod took out of the game\'s sets');
});

const W = 40, H = 30, stack = (x, y) => ({ type: 'randomMonsterLevel3', l: 0, x, y, template: OBJECT_TEMPLATES.randomMonster });
const mineTpl = { animation: 'x', mask: ['VVV', 'VVV', 'BAB'], visitableFrom: ['---', '+-+', '+++'] };
const run = (objects, zone = () => 0) => idleStacks({ W, H, objects, ground: () => true, zone, may: () => true });

test('a stack that guards nothing goes, one before a door or at a way between two lands stays', () => {
	const door = visitableCells(mineTpl, 10, 10)[0], mine = { type: 'mine', subtype: 'goldMine', l: 0, x: 10, y: 10, template: mineTpl };
	const guard = stack(door[0], door[1] + 1), idle = stack(30, 20), way = stack(20, 5);
	assert.deepStrictEqual(run([mine, guard, idle]), [idle]);
	assert.deepStrictEqual(run([mine, guard, way], c => (c % W <= 20 ? 0 : 1)), []);
	assert.strictEqual(run([mine, guard, stack(door[0], door[1] + 1)]).length, 1, 'of two over one door one goes, never both');
});

const draw = seed => { let s = seed; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const whole = shut => { const open = []; for (let c = 0; c < W * H; c++) if (!shut.has(c)) open.push(c); const seen = new Set([open[0]]), q = [open[0]]; for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && !shut.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } } } return seen.size === open.length; };

test('groves come onto a bare field in the shapes of broad pieces, until little of it is bare, and its ways stay whole', () => {
	const objects = [stack(20, 15)], road = c => ((c / W) | 0) === 8, r = dressLawns({ W, H, objects, ground: () => 'dt', road, isScenery: isPlainScenery, bare: 0.05, feet: 0.5, groves: [[13, 40, 4], [5, 12, 3.3]], rng: draw(7) });
	assert.ok(r.bare[0] > 0.7 && r.bare[1] <= 0.12, `bare ${r.bare}`); assert.ok(r.groves[0] >= 3, `groves ${r.groves}`); assert.ok(r.feet[1] <= 0.52);
	const shut = new Set(objects.slice(1).flatMap(o => blockingCells(o.template, o.x, o.y)).map(([x, y]) => y * W + x));
	for (const c of shut) { assert.ok(!road(c), 'a tree on the road'); assert.ok(Math.max(Math.abs(c % W - 20), Math.abs(((c / W) | 0) - 15)) > 1, 'a tree in the stack\'s ring'); }
	assert.ok(whole(shut), 'a corner of the field is shut in');
	const broad = [...shut].filter(c => STAMPS.some(s => s.some(([ox, oy]) => s.every(([a, b]) => shut.has(c + (b - oy) * W + a - ox))))).length; assert.ok(broad / shut.size > 0.85, `room for a broad piece over ${broad} of ${shut.size} tiles`);
});

test('a road that goes round its castle takes the short way, and a door on the old one keeps its road', () => {
	const at = (x, y) => y * W + x, roads = new Set(), line = (x0, y0, x1, y1) => { for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) roads.add(at(x, y)); };
	// gate at (12, 12); the road goes left, up, over the castle and right into the next land at x = 30
	line(12, 13, 12, 15); line(4, 15, 12, 15); line(4, 3, 4, 15); line(4, 3, 26, 3); line(26, 3, 26, 14); line(26, 14, 31, 14);
	const zone = Int32Array.from({ length: W * H }, (_, c) => (c % W < 30 ? 0 : 1)), door = [at(4, 8)], n = roads.size, r = shortWays({ roads, W, H, gates: [[12, 12]], doors: [door], zone, open: () => true });
	assert.strictEqual(r.moved.length, 1); assert.ok(r.moved[0][1] < 0.6 * r.moved[0][0], `${r.moved[0]}`); assert.ok(roads.has(door[0]), 'the door lost its road'); assert.ok(roads.size < n);
	assert.ok(roads.has(at(12, 13)) && roads.has(at(12, 14)), 'straight out of the gate');
	const same = new Set(roads); assert.strictEqual(shortWays({ roads, W, H, gates: [[12, 12]], doors: [door], zone, open: () => true }).moved.length, 0, 'a short road stays'); assert.deepStrictEqual([...roads], [...same]);
});

test('loose treasure moves a few steps into nooks, on the same peaceful ground; what a stack watches stays', () => {
	const pile = (x, y) => ({ type: 'resource', subtype: 'wood', l: 0, x, y, template: { animation: 'AVTwood0', mask: ['VA'] } }), tree = (x, y) => ({ type: 'pineTrees', subtype: 'object', l: 0, x, y, template: { animation: 't', mask: ['B'] } });
	const objects = [stack(30, 20), pile(31, 21)]; for (let x = 0; x < W; x++) objects.push(tree(x, 2)); for (let x = 5; x < 36; x += 6) objects.push(tree(x, 5), tree(x + 1, 5), tree(x, 4)); for (const x of [6, 12, 18, 24, 30]) objects.push(pile(x, 9));
	const watched = objects[1], before = objects.filter(o => o.type === 'resource').length, zone = c => (c % W < 20 ? 0 : 1), was = new Map(objects.map(o => [o, zone(o.y * W + o.x)]));
	const r = gatherLoot({ W, H, objects, ground: () => 'dt', road: () => false, zone, beside: 1, leaning: 1, rng: draw(3) });
	assert.ok(r.moved >= 3 && r.beside[1] > r.beside[0] && r.leaning[1] > r.leaning[0], JSON.stringify(r)); assert.strictEqual(objects.filter(o => o.type === 'resource').length, before);
	assert.deepStrictEqual([watched.x, watched.y], [31, 21]); for (const o of objects) assert.strictEqual(zone(o.y * W + o.x), was.get(o), 'a piece left its land');
	const tiles = objects.filter(o => o.type === 'resource').map(o => o.y * W + o.x); assert.strictEqual(new Set(tiles).size, tiles.length, 'two pieces on one tile');
});

const castle = (x, y) => ({ type: 'randomTown', subtype: 'object', l: 0, x, y, options: { owner: 'red' }, template: OBJECT_TEMPLATES.randomTown }), pileAt = (x, y, type = 'treasureChest') => ({ type, subtype: type === 'resource' ? 'wood' : 'treasureChest', l: 0, x, y, template: { animation: 'c', mask: ['VA'] } }), rock = (x, y) => ({ type: 'rock', subtype: 'object', l: 0, x, y, template: { animation: 'r', mask: ['B'] } });

test('no more loose treasure lies round a start castle than its limits say; the surplus lies farther out in the same land (S829)', () => {
	const t = castle(14, 12), [gx, gy] = visitableCells(t.template, t.x, t.y)[0], d = o => Math.max(Math.abs(visitableCells(o.template, o.x, o.y)[0][0] - gx), Math.abs(visitableCells(o.template, o.x, o.y)[0][1] - gy));
	const objects = [t]; for (let x = 0; x < W; x += 3) objects.push(rock(x, 26), rock(x, 27), rock(x + 1, 26)); for (let i = 0; i < 12; i++) objects.push(pileAt(gx - 5 + (i % 6) * 2, gy + 4 + ((i / 6) | 0)));
	const loot = () => objects.filter(o => o.type === 'treasureChest'), n = loot().length; assert.strictEqual(loot().filter(o => d(o) <= 6).length, 12);
	const r = gatherLoot({ W, H, objects, ground: () => 'dt', road: () => false, zone: () => 0, beside: 0.8, leaning: 0.8, limits: [[6, 5], [10, 8]], rng: draw(5) });
	assert.ok(r.out >= 7, `moved out ${r.out}`); assert.ok(loot().filter(o => d(o) <= 6).length <= 5); assert.ok(loot().filter(o => d(o) <= 10).length <= 8); assert.strictEqual(loot().length, n);
});

test('the ring round a start castle gets stacks that guard something, and the starts stay even (S829)', () => {
	const A = castle(12, 12), B = castle(32, 12), gates = [A, B].map(t => visitableCells(t.template, t.x, t.y)[0]), model = { ...stack(38, 28), options: { amount: 10 } }, objects = [A, B, model];
	// before each castle, eight tiles down, pairs of chests in nooks of rock, four before the one and three before the other
	gates.forEach(([gx, gy], k) => { for (const dx of k ? [-5, -1, 3] : [-6, -2, 2, 6]) { const x = gx + dx, y = gy + 9; objects.push(pileAt(x, y), pileAt(x + 1, y)); for (const [a, b] of [[-1, -1], [0, -1], [1, -1], [2, -1], [-1, 0], [2, 0]]) objects.push(rock(x + a, y + b)); } });
	for (let y = 0; y < H; y++) objects.push(rock(22, y));   // each start walks its own land
	const posted = [], r = watchStarts({ W, H, objects, gates, ground: () => 'dt', road: () => false, zone: c => (c % W < 22 ? 0 : 1), worth: () => 1000, want: { stacks: 3, within: 11, from: 7 }, rng: draw(2),
		post: (like, x, y) => { posted.push([x, y]); return {}; }, lay: () => true });
	assert.ok(r.posted >= 1, JSON.stringify(r)); assert.strictEqual(posted.length, r.posted);
	for (const [x, y] of posted) { const d = Math.min(...gates.map(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)))); assert.ok(d >= 7 && d <= 11, `a stack ${d} tiles from a gate`); assert.ok(objects.filter(o => o.type === 'treasureChest').some(o => { const [a, b] = visitableCells(o.template, o.x, o.y)[0]; return Math.max(Math.abs(a - x), Math.abs(b - y)) <= 2; }), 'a stack with nothing beside it'); }
	const ends = r.starts.map(s => s[3]); assert.ok(Math.min(...ends) >= 0.85 * Math.max(...ends) || Math.min(...ends) === Math.min(...r.starts.map(s => s[2])), `free takes ${ends}`);
});

test('where one start is shut in by its own stacks, the richer one hands loose pieces on to a land that is no start\'s (S829)', () => {
	const A = castle(9, 12), B = castle(33, 12), gates = [A, B].map(t => visitableCells(t.template, t.x, t.y)[0]), objects = [A, B]; for (let y = 0; y < H; y++) objects.push(rock(16, y), rock(25, y)); for (let y = 1; y < H; y += 2) objects.push(rock(18, y), rock(19, y), rock(22, y));
	for (const x of [30, 32, 34, 36, 38]) objects.push(pileAt(x, 20), pileAt(x, 24)); objects.push(pileAt(8, 20), pileAt(6, 20)); const n = objects.length, zone = c => (c % W < 16 ? 0 : c % W > 25 ? 1 : 2);
	const go = move => watchStarts({ W, H, objects, gates, ground: () => 'dt', road: () => false, zone, worth: () => 0, want: { stacks: 0, within: 10, from: 7 }, rng: draw(3), post: () => null, lay: () => true, move });

test('a start above the most that no land can relieve has its farthest chests written as piles, never under the least (S829)', () => {
	const A = castle(9, 12), gates = [visitableCells(A.template, A.x, A.y)[0]], objects = [A]; for (const x of [3, 5, 7, 9, 11]) objects.push(pileAt(x, 20), pileAt(x, 24));
	const go = (free, on = true) => { const o = objects.map(q => ({ ...q })), r = watchStarts({ W, H, objects: o, gates, ground: () => 'dt', road: () => false, zone: () => 0, worth: () => 0, want: { stacks: 0, within: 10, from: 7, free }, rng: draw(3), post: () => null, lay: () => false, ...(on ? { lessen: q => { q.type = q.subtype = 'randomResource'; } } : {}) }); return { r, piles: o.filter(q => q.type === 'randomResource').length }; };
	const was = go([0, 1e9]).r.starts[0][3], most = Math.round(was * 0.8), least = Math.round(was * 0.6), q = go([least, most]); assert.ok(q.piles >= 1 && q.r.lessened === q.piles); assert.ok(q.r.starts[0][3] <= most && q.r.starts[0][3] >= least, `${was} to ${q.r.starts[0][3]}, wanted ${least} to ${most}`); assert.strictEqual(go([least, most], false).piles, 0);
});

test('starts that are even and both above the most hand loose pieces on too, down to it and never under the least (S829)', () => {
	const A = castle(9, 12), B = castle(33, 12), gates = [A, B].map(t => visitableCells(t.template, t.x, t.y)[0]), objects = [A, B]; for (let y = 0; y < H; y++) objects.push(rock(16, y), rock(25, y)); for (let y = 1; y < H; y += 2) objects.push(rock(18, y), rock(19, y), rock(22, y));
	for (const x of [3, 5, 7, 9, 11, 30, 32, 34, 36, 38]) objects.push(pileAt(x, 20), pileAt(x, 24)); const zone = c => (c % W < 16 ? 0 : c % W > 25 ? 1 : 2), go = free => watchStarts({ W, H, objects: objects.map(o => ({ ...o })), gates, ground: () => 'dt', road: () => false, zone, worth: () => 0, want: { stacks: 0, within: 10, from: 7, free }, rng: draw(3), post: () => null, lay: () => true, move: (o, dx, dy) => { o.x += dx; o.y += dy; } });
	assert.strictEqual(go(null).handed, 0, 'even starts are left alone'); const all = go(null).starts.map(s => s[2]), most = Math.round(all[0] * 0.7), least = Math.round(all[0] * 0.5), r = go([least, most]);
	assert.ok(r.handed >= 2, JSON.stringify(r)); for (const s of r.starts) assert.ok(s[3] <= most && s[3] >= least, `${s[2]} to ${s[3]}, wanted ${least} to ${most}`);
});
	const before = go(null); assert.strictEqual(before.handed, 0); const r = go((o, dx, dy) => { o.x += dx; o.y += dy; }), [a, b] = r.starts.map(s => s[3]);
	assert.ok(r.handed >= 6 && a >= 0.85 * b, JSON.stringify(r)); assert.strictEqual(objects.length, n); assert.strictEqual(a, before.starts[0][2], 'the poor one keeps what it has');
	const gone = objects.filter(o => o.type === 'treasureChest').map(o => visitableCells(o.template, o.x, o.y)[0]).filter(([x, y]) => zone(y * W + x) === 2); assert.strictEqual(gone.length, r.handed);
});

test('loose piles are of the kinds the scenario writes, and near a start castle chests lie where boxes and scrolls lay (S829)', () => {
	const { templateLoot } = require('../src/biome/templateloot'), RND = { animation: 'rnd', mask: ['VV', 'VA'] }, CH = { animation: 'chest', mask: ['VA'] }, res = (k, x, y, l = 0) => ({ type: 'resource', subtype: k, l, x, y, instanceName: `resource_${x}_${y}_${l}`, template: { animation: k, mask: ['VA'] } });
	const make = () => [...Array.from({ length: 6 }, (_, i) => res(['gems', 'crystal', 'mercury', 'sulfur', 'wood', 'ore'][i], 3 + 2 * i, 5)), ...Array.from({ length: 4 }, (_, i) => res('gold', 3 + 2 * i, 9)), res('gems', 7, 0), res('gems', 5, 5, 1), { ...pileAt(10, 12), type: 'spellScroll', options: { spell: 'x' } }, { ...pileAt(35, 12), type: 'pandoraBox' }];
	const go = more => { const o = make(), r = templateLoot({ objects: o, gates: [[8, 14]], random: RND, chest: CH, rng: draw(4), ...more }), n = {}; for (const q of o) if (!q.l) n[q.type === 'resource' ? q.subtype : q.type] = (n[q.type === 'resource' ? q.subtype : q.type] || 0) + 1; return { o, r, n }; };
	const a = go({ piles: { wood: 1, ore: 1, gold: 0.2 }, plain: 14 }); assert.deepStrictEqual(a.n, { randomResource: 6, wood: 1, ore: 1, gold: 2, gems: 1, treasureChest: 1, pandoraBox: 1 }, 'the gems in the top row stay: the random pile\'s picture would hang over the edge'); assert.deepStrictEqual(a.r, { random: 6, chests: 1, kept: 1 });
	assert.strictEqual(a.o.find(q => q.l).subtype, 'gems', 'the surface alone'); assert.deepStrictEqual(a.o.map(q => [q.x, q.y]), make().map(q => [q.x, q.y])); const c = a.o.find(q => q.type === 'treasureChest'); assert.deepStrictEqual([c.options, c.template.animation, c.instanceName], [undefined, 'chest', 'treasureChest_10_12_0']);
	assert.deepStrictEqual(go({ piles: { wood: 1, ore: 1, gold: 0.2 }, gold: { animation: 'gold', mask: ['VA'] } }).n.gems, undefined, 'or as gold, where its picture is given');
	const b = go({}); assert.deepStrictEqual(b.o, make(), 'a template that says nothing keeps what it had');
});

test('no patch near a start castle is fuller than the scenario\'s fullest: the surplus lies in nooks elsewhere (S829)', () => {
	const t = castle(14, 8), [gx, gy] = visitableCells(t.template, t.x, t.y)[0], objects = [t]; for (let x = 0; x < W; x += 3) objects.push(rock(x, 28), rock(x + 1, 28), rock(x, 27)); for (let y = 2; y < H - 3; y += 3) objects.push(rock(36, y), rock(37, y), rock(36, y + 1));
	for (let i = 0; i < 16; i++) objects.push(pileAt(gx - 6 + (i % 8), gy + 7 + 2 * ((i / 8) | 0))); const loot = () => objects.filter(o => o.type === 'treasureChest').map(o => visitableCells(o.template, o.x, o.y)[0]);
	const fullest = () => { let b = 0; for (const [w, h] of [[9, 12], [12, 9]]) for (let x = Math.max(0, gx - 14); x + w - 1 <= gx + 14; x++) for (let y = Math.max(0, gy - 14); y + h - 1 <= gy + 14; y++) b = Math.max(b, loot().filter(([u, v]) => u >= x && u < x + w && v >= y && v < y + h).length); return b; };
	assert.strictEqual(fullest(), 16); const r = gatherLoot({ W, H, objects, ground: () => 'dt', road: () => false, zone: () => 0, beside: 0.8, leaning: 0.8, patch: { tiles: [9, 12], most: 10, within: 14 }, rng: draw(5) });
	assert.ok(r.thinned >= 6 && !r.thick, JSON.stringify(r)); assert.ok(fullest() <= 10, `${fullest()}`); assert.strictEqual(loot().length, 16);
});

test('no more than five loose pieces hang together and no more than four lie in one row: the others go to nooks elsewhere, none is lost (S829)', () => {
	const { heapAt } = require('../src/biome/lootnooks'), objects = []; for (let x = 0; x < W; x++) objects.push(rock(x, 2)); for (let x = 4; x < W - 4; x += 5) for (const y of [8, 15, 22]) objects.push(rock(x, y), rock(x + 1, y), rock(x, y - 1));
	for (let i = 0; i < 7; i++) objects.push(pileAt(10 + i, 12)); for (let i = 0; i < 3; i++) objects.push(pileAt(25, 17 + i), pileAt(26, 17 + i)); objects.push(pileAt(27, 18));
	const tiles = () => objects.filter(o => o.type === 'treasureChest').map(o => { const [x, y] = visitableCells(o.template, o.x, o.y)[0]; return y * W + x; }), worst = () => { const t = tiles(), on = new Set(t), h = t.map(c => heapAt(c, n => n !== c && on.has(n), W, H)); return [Math.max(...h.map(q => q.heap)), Math.max(...h.map(q => q.row))]; };
	assert.deepStrictEqual(worst(), [7, 7]); const n = objects.length, r = gatherLoot({ W, H, objects, ground: () => 'dt', road: () => false, zone: () => 0, beside: 0.8, leaning: 0.8, most: { heap: 5, row: 4 }, rng: draw(5) });
	const [heap, row] = worst(); assert.ok(heap <= 5 && row <= 4 && r.heaps === 0, JSON.stringify([heap, row, r])); assert.strictEqual(objects.length, n); assert.strictEqual(new Set(tiles()).size, 14);
});

test('at the very end the poorest start gets chests in place of random piles until it has its share, and no more (S829)', () => {
	const A = castle(12, 12), B = castle(32, 12), gates = [A, B].map(t => visitableCells(t.template, t.x, t.y)[0]), objects = [A, B]; for (let y = 0; y < H; y++) objects.push(rock(22, y));
	for (let i = 0; i < 6; i++) objects.push(pileAt(7 + 2 * i, 20, 'randomResource')); for (let i = 0; i < 6; i++) objects.push(pileAt(26 + 2 * i, 20)); const n = objects.length;
	const go = become => watchStarts({ W, H, objects, gates, ground: () => 'dt', road: () => false, zone: () => 1, worth: () => 0, want: { stacks: 0, within: 10, from: 7 }, rng: () => 0.5, post: () => null, lay: () => false, become });
	const r = go(o => { o.type = o.subtype = 'treasureChest'; }); assert.deepStrictEqual(r.starts.map(s => [s[2], s[3]]), [[4500, 8250], [9000, 9000]]); assert.strictEqual(r.turned, 5); assert.strictEqual(objects.length, n); assert.strictEqual(go(() => assert.fail('even already')).turned, 0);
});

test('the scenery that closes a nook for a stack never takes the last way into a mine (S829)', () => {
	// two chests in rock, the row before them open; a stack two tiles down shuts all of it but the right end, and that tile is the one way into a mine
	const A = castle(12, 8), gates = [visitableCells(A.template, A.x, A.y)[0]], [gx, gy] = gates[0], x = gx, y = gy + 7, m = { type: 'mine', subtype: 'crystalCavern', l: 0, x: x + 4, y, template: mineTpl };
	const go = withMine => {
		const laid = [], o = [A, ...(withMine ? [m] : [rock(x + 2, y), rock(x + 3, y), rock(x + 4, y)]), pileAt(x, y), pileAt(x + 1, y), { ...stack(38, 28), options: { amount: 10 } }]; for (let a = x - 2; a <= x + 5; a++) o.push(rock(a, y - 1)); for (const [a, b] of [[x - 1, y], [x - 2, y], [x + 3, y + 1], [x + 4, y + 1], [x + 5, y], [x + 5, y + 1], [x + 1, y + 2], [x + 2, y + 2], [x + 3, y + 2]]) o.push(rock(a, b));
		const r = watchStarts({ W, H, objects: o, gates, ground: () => 'dt', road: () => false, zone: () => 0, worth: () => 1000, want: { stacks: 1, within: 11, from: 7 }, rng: draw(3), post: () => ({}), lay: c => { laid.push(`${c % W - x},${((c / W) | 0) - y}`); return true; } }); return [r.posted, laid];
	};
	const [posted, laid] = go(false); assert.ok(posted === 1 && laid.includes('2,1'), `without the mine the end is closed: ${laid}`); assert.ok(!go(true)[1].includes('2,1'), 'with it the way stays open');
});

test('a start that finds too much without a fight gets stacks before its mines, then its chests trade places with held piles; nothing goes (S829)', () => {
	const A = castle(16, 8), gates = [visitableCells(A.template, A.x, A.y)[0]], [gx, gy] = gates[0], mineAt = (x, y) => ({ type: 'mine', subtype: 'crystalCavern', l: 0, x, y, template: mineTpl });
	const mines = [mineAt(gx - 6, gy + 9), mineAt(gx + 8, gy + 9)], objects = [A, ...mines, { ...stack(gx + 1, gy + 16), options: { amount: 10 } }, { ...stack(38, 28), options: { amount: 10 } }];
	for (let i = 0; i < 6; i++) objects.push(pileAt(gx - 7 + 3 * i, gy + 5)); const held = [[gx, gy + 17], [gx + 1, gy + 17], [gx + 2, gy + 17]].map(([x, y]) => pileAt(x, y, 'randomResource')); objects.push(...held); for (let x = gx - 1; x <= gx + 3; x++) objects.push(rock(x, gy + 18)); objects.push(rock(gx - 1, gy + 17), rock(gx + 3, gy + 17));
	const n = objects.length, go = free => { const o = objects.map(q => ({ ...q })), posted = [], r = watchStarts({ W, H, objects: o, gates, ground: () => 'dt', road: () => false, zone: () => 0, worth: () => 1000, want: { stacks: 0, within: 10, from: 7, free }, rng: draw(3), post: (like, x, y) => { posted.push([x, y]); return {}; }, lay: () => true, trade: (a, b) => { [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y]; }, veiled: c => c % W < 4 }); return { r, posted, o }; };
	const was = go(null); assert.deepStrictEqual([was.r.posted, was.r.traded, was.r.starts[0][2]], [0, 0, 15000]);
	const { r, posted, o } = go([5000, 8000]); assert.ok(r.starts[0][3] >= 5000 && r.starts[0][3] <= 8000, JSON.stringify(r)); assert.ok(r.posted >= 2 && r.traded >= 1, JSON.stringify(r)); assert.strictEqual(o.length, n);
	for (const m of mines) { const [x, y] = visitableCells(m.template, m.x, m.y)[0]; assert.ok(posted.some(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)) <= 2), `a stack before the mine at ${x},${y}`); } assert.ok(posted.every(([x]) => x >= 4));
	// below the most the mines are shut all the same, and nothing else: no mine lies free on the scenario
	const low = go([5000, 20000]); assert.deepStrictEqual([low.r.posted, low.r.traded, low.r.starts[0][3]], [2, 0, 9000], JSON.stringify(low.r));
	assert.strictEqual(go([14000, 20000]).r.posted, 0, 'but never below the least');
});

test('the ring round a start castle shrinks with a map smaller than the scenario, and nothing changes from its own size up (S829)', () => {
	const { settingsFor, templateSettings } = require('../src/rmg/template'), T = 'Golems Aplenty', own = templateSettings(T).startRing;
	for (const n of [72, 108, 144]) assert.deepStrictEqual(settingsFor(T, n, n).startRing, own); const small = settingsFor(T, 36, 36);
	assert.ok(small.startRing.mines <= 4 && small.startRing.stacks.from < small.startRing.stacks.within && small.startRing.stacks.within <= 5, JSON.stringify(small.startRing)); assert.deepStrictEqual(small.startRing.stacks.free, own.stacks.free.map(v => v / 2));
	assert.ok(small.startRing.loot.every(([d, n], i) => d < own.loot[i][0] && n < own.loot[i][1])); assert.strictEqual(small.ground.riverOff, templateSettings(T).ground.riverOff / 2); assert.deepStrictEqual(templateSettings(T).startRing, own, 'the settings themselves stay');
	assert.deepStrictEqual(settingsFor('Jebus Cross', 36, 36), templateSettings('Jebus Cross'), 'a template that names no size is left alone');
});

test('on a small map with no land between them a rich start hands loose pieces to the poorest itself (S829)', () => {
	const A = castle(9, 12), B = castle(33, 12), gates = [A, B].map(t => visitableCells(t.template, t.x, t.y)[0]), objects = [A, B]; for (let y = 0; y < H; y++) objects.push(rock(20, y));
	for (const x of [30, 32, 34, 36, 38]) objects.push(pileAt(x, 20), pileAt(x, 24)); objects.push(pileAt(8, 20), pileAt(6, 20)); const n = objects.length, zone = c => (c % W < 20 ? 0 : 1);
	const r = watchStarts({ W, H, objects, gates, ground: () => 'dt', road: () => false, zone, worth: () => 0, want: { stacks: 0, within: 10, from: 7 }, rng: draw(3), post: () => null, lay: () => true, move: (o, dx, dy) => { o.x += dx; o.y += dy; } }), [a, b] = r.starts.map(s => s[3]);
	assert.ok(r.handed >= 3 && a > r.starts[0][2] && Math.min(a, b) >= 0.8 * Math.max(a, b), JSON.stringify(r)); assert.strictEqual(objects.length, n); assert.strictEqual(a + b, r.starts[0][2] + r.starts[1][2], 'nothing is lost');
	const at = objects.filter(o => o.type === 'treasureChest').map(o => visitableCells(o.template, o.x, o.y)[0].join()); assert.strictEqual(new Set(at).size, at.length, 'no two on one tile');
});

test('no mod mountain joins the original\'s ranges, no tree stands on a ground it is not made for, and snow takes only snow pictures', () => {
	const mount = { type: 'mountain', subtype: 'object', animation: 'modMountain1', mask: ['VV', 'BB'] };
	const with_ = g => ({ ...CORE[g], mountain: [...CORE[g].mountain || [], { name: 'x:hills', templates: [mount] }] });
	const made = g => new Set(Object.values(CORE[g]).flat().filter(s => !(s.factions && s.factions.length)).flatMap(s => s.templates).map(t => look(t.animation)));
	for (const g of ['dt', 'gr', 'sn']) {
		const sets = templateSets(T, with_, { kindOf, kindFor })(g), games = made(g);
		assert.ok(!all(sets).some(t => t.animation === 'modMountain1'), `${g}: a mod's mountain`);
		for (const t of sets.own.flatMap(s => s.templates)) if (g === 'sn' || /^(tree|dead)$/.test(kindOf(t.type))) assert.ok(games.has(look(t.animation)), `${g}: ${t.animation}`);
	}
});
