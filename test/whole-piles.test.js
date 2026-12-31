/**
 * whole-piles.test.js - a template zone's treasure goes down pile by pile, each whole with its guard, or not at all (S654, S166; the player: "still lots of apparently unintentionally open loot around monsters seemingly
 * placed to protect it"; TreasurePlacer.cpp createTreasures). wholepiles.js on an open field; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawPiles, leanTiers, layPiles } = require('../src/biome/wholepiles');
const { zoneGround, partTiles } = require('../src/biome/pileblock');

const rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const LOW = ['---', '+-+', '+++'], ALL = ['+++', '+-+', '+++'], W = 48, H = 48;
const entry = (type, value, probability, large) => ({ key: type, type, value, probability, large, left: Infinity });
const pool = () => [entry('resource', 750, 300, false), entry('treasureChest', 1500, 200, false), entry('randomArtifactTreasure', 2000, 150, false), entry('creatureBank', 3000, 200, true),
	entry('randomArtifactMinor', 5000, 150, false), entry('randomArtifactMajor', 10000, 150, false), entry('randomArtifactRelic', 20000, 150, false)].sort((a, b) => a.value - b.value);
const look = o => ({ type: o.type, value: o.value, pickup: !o.large, tpl: o.large ? { mask: ['VVV', 'VBB', 'VBA'], visitableFrom: LOW } : { mask: ['VA'], visitableFrom: ALL } });
const BANDS = [{ min: 300, max: 3000, density: 9 }, { min: 10000, max: 20000, density: 3 }, { min: 3000, max: 9000, density: 6 }];
const field = (cut = () => false) => {
	const cells = [], possible = new Uint8Array(W * H), free = new Uint8Array(W * H), road = new Uint8Array(W * H);
	for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) { const c = y * W + x; cells.push(c); if (y === 24) free[c] = 1; else if (!cut(x, y)) possible[c] = 1; }
	return zoneGround(W, H, { zone: cells, possible, free, road });
};
const draw = (seed, lever) => drawPiles({ bands: BANDS, tiles: () => 1936, pool: pool(), lever, rng: rngOf(seed) });
const lay = (g, rows, seed, more = {}) => {
	const laid = [], posts = [];
	const res = layPiles(g, rows, { partFor: look, guardFor: v => (v > 3000 ? { strength: v } : null), dearFrom: 6667, rng: rngOf(seed), lay: (q, x, y, pile) => laid.push([q, x, y, pile]), post: (guard, x, y, pile) => posts.push([x, y, pile]), ...more });
	return { res, laid, posts };
};

test('each band asks for its tiles times its density over 400, the richest band first', () => {
	const rows = draw(7);
	assert.deepStrictEqual(rows.map(r => r.band.max), [20000, 9000, 3000]);
	assert.deepStrictEqual(rows.map(r => r.asked), [14, 29, 43]);
	for (const r of rows) { assert.strictEqual(r.piles.length, r.asked); for (const p of r.piles) assert.ok(p.objects.reduce((s, o) => s + o.value, 0) <= r.band.max); }
	assert.ok(rows[0].least2 > rows[2].least2, 'rich piles keep farther off');
});

test('a share asked for is reached by drawing a lost pile again, nearer at the last but never under three tiles from anything else (2026-10-12: "loot sparse in a lot of the middle biomes")', () => {
	// ground in strips: most big piles as first drawn find no tile
	const strips = () => field((x, y) => x % 9 > 5 || y % 11 > 7), band = BANDS[1], share = b => (b === band ? 0.85 : 0);
	const small = { objects: [pool().find(o => o.type === 'randomArtifactMajor')] };
	let short = 0;
	for (let seed = 1; seed <= 6; seed++) {
		const bare = lay(strips(), draw(seed), seed).res.find(r => r.max === band.max), { res, posts } = lay(strips(), draw(seed), seed, { shareOf: share, again: () => small }), r = res.find(q => q.max === band.max);
		if (bare.placed < Math.round(0.85 * bare.asked)) short++;
		assert.ok(r.placed >= bare.placed && r.placed >= Math.ceil(Math.round(0.85 * r.asked) / 2), `seed ${seed}: ${bare.placed} without, ${r.placed} with, of ${r.asked}`);
		assert.ok(r.again <= 3 * r.asked);
		for (let i = 0; i < posts.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.max(Math.abs(posts[i][0] - posts[j][0]), Math.abs(posts[i][1] - posts[j][1])) >= 2, 'two stacks side by side');
	}
	assert.ok(short > 0, 'the premise: the ground alone lands fewer');
});

test('piles the sliders emptied are not drawn again, and only a land that got under half of its share takes them nearer (the Reviewer, 2026-12-24)', () => {
	const share = () => 0.85, small = { objects: [pool().find(o => o.type === 'randomArtifactMajor')] };
	for (let seed = 1; seed <= 4; seed++) {
		const rows = draw(seed, o => (o.type === 'resource' ? 1 : 0)), { res } = lay(field(), rows, seed, { shareOf: share, again: () => small });
		rows.forEach((r, i) => assert.ok(res[i].placed <= Math.max(Math.round(0.85 * r.piles.length), r.piles.length), `seed ${seed}: ${res[i].placed} placed of ${r.piles.length} the sliders left`));
		assert.ok(rows.some(r => r.piles.length < r.asked / 2), 'the premise');
	}
});

test('a slider at nought takes a kind out of every pile, at two it doubles the kind, and nothing else changes', () => {
	const count = (rows, type) => rows.reduce((s, r) => s + r.piles.reduce((n, p) => n + p.objects.filter(o => o.type === type).length, 0), 0);
	const plain = draw(11), none = draw(11, o => (o.type === 'treasureChest' ? 0 : 1)), two = draw(11, o => (o.type === 'treasureChest' ? 2 : 1));
	assert.ok(count(plain, 'treasureChest') > 5);
	assert.strictEqual(count(none, 'treasureChest'), 0);
	const half = draw(11, o => (o.type === 'treasureChest' ? 1.0000001 : 1)); assert.ok(count(half, 'treasureChest') >= 5);
	assert.ok(count(two, 'treasureChest') > 1.4 * count(plain, 'treasureChest'), `${count(two, 'treasureChest')} against ${count(plain, 'treasureChest')}`);
});

test('the quality slider moves artifacts up the tiers and keeps their number', () => {
	const T = ['randomArtifactTreasure', 'randomArtifactMinor', 'randomArtifactMajor', 'randomArtifactRelic'], per = rows => T.map(t => rows.reduce((s, r) => s + r.piles.reduce((n, p) => n + p.objects.filter(o => o.type === t).length, 0), 0)), sum = a => a.reduce((x, y) => x + y, 0);
	const rows = draw(5), before = per(rows), P = pool();
	leanTiers(rows, 4, t => P.find(o => o.type === t));
	const after = per(rows);
	assert.strictEqual(sum(after), sum(before));
	assert.ok(after[2] + after[3] > before[2] + before[3], `${before} to ${after}`);
});

test('30 zones: a pile is laid whole or not at all, nothing overlaps, and every guard stands beside a way into its own pile', () => {
	for (let s = 1; s <= 30; s++) {
		const rows = draw(s * 31), { res, laid, posts } = lay(field(), rows, s), taken = new Map();
		const per = new Map(); for (const [q, x, y, pile] of laid) { if (!per.has(pile)) per.set(pile, []); per.get(pile).push([q, x, y]); }
		assert.strictEqual(per.size, res.reduce((n, r) => n + r.placed, 0));
		for (const [pile, l] of per) assert.strictEqual(l.length, pile.parts, 'seed ' + s);
		const cover = (k, who) => { assert.ok(!taken.has(k), `seed ${s}: two things on one tile`); taken.set(k, who); };
		for (const [q, x, y, pile] of laid) for (const k of partTiles(q, x, y).own) cover(k, pile);
		for (const [x, y, pile] of posts) {
			cover((y + 512) * 1024 + x + 512, pile);
			assert.ok(per.get(pile).some(([q, a, b]) => partTiles(q, a, b).ways.has((y + 512) * 1024 + x + 512)), `seed ${s}: a guard off its pile`);
		}
		// a pile that asks for a guard and is worth it has one, but for the few blocks with no tile for it
		const asks = [...per.keys()].filter(p => p.value > 3000).length; assert.ok(posts.length >= asks - res.reduce((n, r) => n + r.bare, 0));
	}
});

test('on little ground piles are left out, none is cut, and no guard takes a tile that is another owner\'s', () => {
	const tight = field((x, y) => (x + 3 * y) % 7 < 3), rows = draw(3), { res, laid, posts } = lay(tight, rows, 3, { noGuard: c => c % W > 24 });
	const placed = res.reduce((n, r) => n + r.placed, 0), asked = res.reduce((n, r) => n + r.asked, 0);
	assert.ok(placed < asked, `${placed} of ${asked}`);
	const per = new Map(); for (const [, , , pile] of laid) per.set(pile, (per.get(pile) || 0) + 1);
	for (const [pile, n] of per) assert.strictEqual(n, pile.parts);
	for (const [x] of posts) assert.ok(x <= 24);
});

test('a side of a guarded pile that a later pass opened is shut again, but never a road, held ground, another thing\'s way in or the only way through', () => {
	const { shutAgain } = require('../src/biome/wholepiles'), { footprintBlock, OCCUPIED, RESERVED } = require('../src/biome/content'), w = 30, h = 30, at = (x, y) => y * w + x;
	const ROCK = { animation: 'rock', mask: ['B'] }, CHEST = { animation: 'AVTchst0', mask: ['VA'], visitableFrom: ALL }, MON = { animation: 'AVWmrnd0', mask: ['VV', 'VA'], visitableFrom: ALL }, BANK = { animation: 'bank', mask: ['VVV', 'VBB', 'VBA'], visitableFrom: LOW };
	// a relic at (15,15), its guard at (14,16), rock on every other side but (16,14)
	const level = (more, seed = 3) => {
		const blocked = new Uint8Array(w * h), objects = [], put = (type, x, y, template, extra = {}) => { objects.push({ type, x, y, l: 0, template, subtype: 'object', ...extra }); footprintBlock(template, x, y, 0, w, h, blocked); };
		put('randomArtifactRelic', 15, 15, CHEST, { __pile: 1, __pileGuard: true }); put('randomMonsterLevel5', 14, 16, MON, { __pile: 1 });
		for (const [x, y] of [[14, 14], [15, 14], [16, 15], [16, 16]]) put('rock', x, y, ROCK);
		const plan = { objects, zone: new Int32Array(w * h), biomeTerrain: ['gr'], roadCells: new Set(), p: {} }; if (more) more(plan, blocked, put);
		const { open, shut, left, moved, chain } = shutAgain(plan, w, h, 0, blocked, rngOf(seed), (type, x, y, tpl, subtype) => ({ type, x, y, l: 0, template: { animation: tpl.animation, mask: tpl.mask }, subtype })); return { r: { open, shut, left }, moved, chain, plan, blocked };
	};
	const plain = level(); assert.deepStrictEqual(plain.r, { open: 1, shut: 1, left: 0 }); assert.ok(plain.blocked[at(16, 14)] & OCCUPIED); assert.strictEqual(plain.plan.objects.filter(o => o.x === 16 && o.y === 14).length, 1);
	assert.deepStrictEqual(level(p => p.roadCells.add(at(16, 14))).r, { open: 1, shut: 0, left: 1 }, 'a road');
	assert.deepStrictEqual(level((p, b) => { b[at(16, 14)] |= RESERVED; }).r, { open: 1, shut: 0, left: 1 }, 'held ground');
	assert.deepStrictEqual(level((p, b, put) => put('creatureBank', 17, 13, BANK)).r, { open: 1, shut: 0, left: 1 }, 'the way in to a bank');
	// a wall two diagonals thick, so no corner step slips through it: past the stack's ring the one way across is the open side itself; with a second way beside it the side is shut
	const wall = gap => (p, b, put) => { for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if ((x + y === 30 && x !== 16 || x + y === 31 && x !== 16 && x !== 15 && x !== 14) && x !== gap && !(b[at(x, y)] & OCCUPIED)) put('rock', x, y, ROCK); };
	assert.deepStrictEqual(level(wall(-1)).r, { open: 1, shut: 0, left: 1 }, 'the only way through a wall'); assert.deepStrictEqual(level(wall(25)).r, { open: 1, shut: 1, left: 0 }, 'a wall with another way through');
	// a dead end of a few empty tiles behind the side is shut off with it; one that something is entered from is not
	const nook = more => (p, b, put) => { for (let x = 14; x <= 18; x++) for (let y = 11; y <= 13; y++) if (!(y === 13 && (x === 15 || x === 16)) && !(more && x === 15 && y === 12)) put('rock', x, y, ROCK); put('rock', 17, 14, ROCK); if (more) put('treasureChest', 15, 12, CHEST); };
	assert.deepStrictEqual(level(nook(false)).r, { open: 1, shut: 1, left: 0 }, 'two empty tiles behind it'); assert.deepStrictEqual(level(nook(true)).r, { open: 1, shut: 0, left: 1 }, 'a chest is reached through them');
	// ways that run over loot and through stacks are ways (the Reviewer, 2026-12-23: a gold mine and a crystal cavern walled in on Jebus Cross 72, two levels, seed 11). Behind the side lies a room whose one way on is a
	// chest or a stack in a gap of the wall; a mine stands in the room
	const MINE = { animation: 'mine', mask: ['BA'], visitableFrom: LOW };
	const room = plug => (p, b, put) => { for (let x = 12; x <= 20; x++) for (let y = 7; y <= 13; y++) if ((x === 12 || x === 20 || y === 7 || y === 13) && !(y === 13 && x >= 15 && x <= 17)) put('rock', x, y, ROCK); put('rock', 17, 14, ROCK); put('rock', 18, 14, ROCK); put('mine', 18, 9, MINE); if (plug) plug(put); };
	for (const [name, plug] of [['a chest', put => { put('rock', 15, 13, ROCK); put('rock', 17, 13, ROCK); put('treasureChest', 16, 13, CHEST); }], ['a stack', put => { for (let x = 13; x <= 19; x++) if (x !== 16) put('rock', x, 11, ROCK); put('randomMonsterLevel3', 16, 11, MON); }], ['nothing', null]])
		assert.deepStrictEqual(level(room(plug)).r, { open: 1, shut: 0, left: 1 }, `the way to a mine, ${name} on it`);
	// the last way in to a bank of the pile itself stays (a treasury on Jebus Cross 72, seed 11, and a prison on seed 62); with another way in, by its guard, the side is shut
	const own = shutIn => (p, b, put) => { put('creatureBank', 17, 13, BANK, { __pile: 1 }); if (shutIn) for (const [x, y] of [[17, 14], [18, 14], [18, 13]]) put('rock', x, y, ROCK); };
	assert.deepStrictEqual(level(own(true)).r, { open: 1, shut: 0, left: 1 }, 'the last way in to its own bank'); assert.deepStrictEqual(level(own(false)).r, { open: 1, shut: 1, left: 0 }, 'one of three ways in to its own bank');
	const PRISON = { animation: 'AVXprsn0', mask: ['VVV', 'VVV', 'VBA'], visitableFrom: LOW }, cell = (p, b, put) => { put('prison', 17, 13, PRISON, { __pile: 1 }); for (const [x, y] of [[17, 14], [18, 14], [18, 13]]) put('rock', x, y, ROCK); };
	assert.deepStrictEqual(level(cell).r, { open: 1, shut: 0, left: 1 }, 'the last way in to its own prison');
	// the piece blocks the very tile that was asked about: a mod's dead tree blocks a tile beside its anchor (here the one above), and one of them shut the only way out of a pocket next to the side (Coldshadow 108, seed 653780714)
	const D = require('../src/biome/decor'), tree = { type: 'deadVegetation', animation: 'zqTree', mask: ['B', 'V'] }, plainRock = { type: 'rock', animation: 'zqRock', mask: ['B'] };
	try {
		D.registerTerrainDecor('zq', { clusters: [], single: [tree] });
		const beside = level(p => { p.biomeTerrain = ['zq']; }), added = beside.plan.objects.filter(o => o.x === 16 && o.y === 14);
		assert.ok(beside.blocked[at(16, 14)] & OCCUPIED, 'the side stands open'); assert.ok(!(beside.blocked[at(16, 13)] & OCCUPIED), 'the tile beside it is shut'); assert.ok(!added.some(o => o.template.animation === 'zqTree'));
		D.registerTerrainDecor('zq', { clusters: [], single: [plainRock] }); assert.strictEqual(level(p => { p.biomeTerrain = ['zq']; }).r.shut, 1);
	} finally { D.clearTerrainDecor(); }
	// a pile with no guard of its own, and one whose every side is a wall or a ring, are left alone
	const bare = level(p => { delete p.objects[0].__pileGuard; }); assert.strictEqual(bare.r.open, 0);
});

test('loot a hero takes for nothing is an open way in: the pile\'s own chest is shut in again, a stranger\'s chest beside the relic moves off and its tile is shut', () => {
	const { shutAgain } = require('../src/biome/wholepiles'), { footprintBlock, OCCUPIED } = require('../src/biome/content'), w = 30, h = 30, at = (x, y) => y * w + x;
	const ROCK = { animation: 'rock', mask: ['B'] }, CHEST = { animation: 'AVTchst0', mask: ['VA'], visitableFrom: ALL }, MON = { animation: 'AVWmrnd0', mask: ['VV', 'VA'], visitableFrom: ALL };
	// a relic at (15,15) behind a chest at (15,14), the stack at (14,16) by the relic's other sides; the chest's side (15,13) stands open, the rest is rock. The relic is out of the stack's ring
	const level = (own, road) => {
		const blocked = new Uint8Array(w * h), objects = [], put = (type, x, y, template, extra = {}) => { objects.push({ type, x, y, l: 0, template, subtype: 'object', ...extra }); footprintBlock(template, x, y, 0, w, h, blocked); };
		put('randomArtifactRelic', 15, 15, CHEST, { __pile: 1, __pileGuard: true }); put('treasureChest', 15, 14, CHEST, own ? { __pile: 1, __pileGuard: true } : { __pile: 2 }); put('randomMonsterLevel5', 13, 17, MON, { __pile: 1 });
		for (const [x, y] of [[14, 13], [16, 13], [14, 14], [16, 14], [14, 15], [16, 15], [15, 16], [16, 16]]) put('rock', x, y, ROCK);
		const plan = { objects, zone: new Int32Array(w * h), biomeTerrain: ['gr'], roadCells: new Set(road ? [at(15, 13)] : []), p: {} };
		const r = shutAgain(plan, w, h, 0, blocked, rngOf(3), (type, x, y, tpl, subtype) => ({ type, x, y, l: 0, template: { animation: tpl.animation, mask: tpl.mask }, subtype })); return { r, blocked, chest: objects.find(o => o.type === 'treasureChest'), n: objects.filter(o => /^(treasureChest|randomArtifact)/.test(o.type)).length };
	};
	const own = level(true); assert.deepStrictEqual(own.r, { open: 1, shut: 1, left: 0, moved: 0, chain: 0 }); assert.ok(own.blocked[at(15, 13)] & OCCUPIED);
	const strange = level(false); assert.strictEqual(strange.r.moved, 1); assert.strictEqual(strange.r.chain, 0); assert.strictEqual(strange.n, 2, 'no loot is lost'); assert.ok(strange.blocked[at(15, 14)] & OCCUPIED);
	assert.ok(Math.max(Math.abs(strange.chest.x - 15), Math.abs(strange.chest.y - 15)) > 1, 'the chest stands clear of the relic');
	// the pile's own chest whose open side is a road, which stays: the chest moves off and its tile is shut
	const road = level(true, true); assert.deepStrictEqual([road.r.shut, road.r.moved, road.r.chain, road.n], [0, 1, 0, 2]); assert.ok(road.blocked[at(15, 14)] & OCCUPIED); assert.ok(!(road.blocked[at(15, 13)] & OCCUPIED));
});

test('a whole pile keeps the engine\'s own guard decision: no second stack beside its dwelling, none for a cheap pile the engine leaves unguarded', () => {
	const plan = require('../src/biome/plan'), C = require('../src/biome/content'), { closeApproaches } = require('../src/biome/approachclose'), w = 30, h = 30, N = w * h;
	const SCROLL = { animation: 'AVTscrl0', mask: ['VA'], visitableFrom: ALL }, HOUSE = { animation: 'AVGcent0', mask: ['VVV', 'VBB', 'VBA'], visitableFrom: LOW }, MON = { animation: 'AVWmrnd0', mask: ['VV', 'VA'], visitableFrom: ALL };
	const run = marks => {
		const blocked = new Uint8Array(N), objects = [], put = (type, x, y, template, extra) => { objects.push({ type, x, y, l: 0, template, subtype: 'object', ...extra }); C.footprintBlock(template, x, y, 0, w, h, blocked); };
		put('spellScroll', 8, 8, SCROLL, marks.cheap); put('creatureGeneratorCommon', 20, 20, HOUSE, marks.guarded);
		const pl = { objects, zone: new Int32Array(N), biomeTerrain: ['gr'], roadCells: new Set(), p: {} }, count = () => objects.filter(o => /^randomMonster/.test(o.type)).length;
		plan.guardDearLoot(pl, 0, w, h, blocked, {}, rngOf(5)); const beside = count(), things = objects.length;
		closeApproaches(pl, 0, w, h, blocked, {}, { OCCUPIED: C.OCCUPIED, RESERVED: C.RESERVED, APPROACH: C.APPROACH, markApproach: C.markApproach, blockingCells: C.blockingCells, visitableCells: C.visitableCells, allowedDirs: C.allowedDirs, footprintBlock: C.footprintBlock, footprintFits: C.footprintFits,
			objectEntry: (type, x, y, l, template, subtype, options) => ({ type, x, y, l, template, subtype, options }), singleTemplate: () => null, monsterTpl: MON, monsterOptions: () => ({}), rng: rngOf(6) });
		return { beside, approach: count() - beside, scroll: objects.filter(o => o.type === 'spellScroll').length, things };
	};
	const now = run({ cheap: { __pile: 1 }, guarded: { __pile: 2, __pileGuard: true } }), loose = run({ cheap: {}, guarded: {} });
	assert.strictEqual(now.beside, 0, 'a second stack beside the dwelling of a guarded pile'); assert.ok(loose.beside >= 1, 'a dwelling in no pile still gets its stack');
	assert.ok(loose.approach > now.approach, 'a scroll in no pile still gets its stack, one in a cheap whole pile none');
});

test('a guarded pile is used past its guard from no open tile: each way in is by the guard, taken, or handed over to be covered', () => {
	for (let s = 1; s <= 20; s++) {
		const shut = new Set(), g = field(), before = g.possible.slice(), { laid, posts } = lay(g, draw(s * 17), s, { shut: l => l.forEach(c => shut.add(c)) }), taken = new Set();
		for (const [q, x, y] of laid) for (const k of partTiles(q, x, y).own) taken.add((((k / 1024) | 0) - 512) * W + k % 1024 - 512);
		for (const [gx, gy, pile] of posts) for (const [q, x, y, p] of laid) if (p === pile) for (const k of partTiles(q, x, y).ways) {
			const u = k % 1024 - 512, v = ((k / 1024) | 0) - 512, c = v * W + u;
			assert.ok(Math.max(Math.abs(u - gx), Math.abs(v - gy)) <= 1 || taken.has(c) || shut.has(c) || !(before[c] || g.free[c]), `seed ${s}: (${u},${v}) leads past the guard at (${gx},${gy})`);
		}
	}
});

for (const wagon of [false, true]) test(`a cheap pile moved away from a stranger's guard goes where a hero comes to it: ${wagon ? 'a wagon entered from the sides and below, never onto a tile reached from above alone' : 'never into a closed pocket'}`, () => {
	// the first free tile clear of the guard's reach is (19,13), one tile with rock on every side (the Checker, 2026-12-24: gold on Jebus Cross 72, a crystal on 144)
	const C = require('../src/biome/content'), { closeApproaches } = require('../src/biome/approachclose'), { heroWays } = require('../src/biome/heroways'), w = 30, h = 30, N = w * h, blocked = new Uint8Array(N), objects = [];
	const put = (type, x, y, mask, visitableFrom, subtype = 'object') => { const template = { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) }; objects.push({ type, x, y, l: 0, template, subtype }); C.footprintBlock(template, x, y, 0, w, h, blocked); return objects[objects.length - 1]; };
	put('town', 4, 4, ['BA'], LOW); put('monster', 15, 15, ['VA'], ALL); const gold = wagon ? put('treasureChest', 17, 15, ['VA'], ['---', '+++', '+++'], 'lostWagon') : put('resource', 17, 15, ['VA'], ALL, 'gold');
	for (let y = 12; y <= 14; y++) for (let x = 18; x <= 20; x++) if ((x !== 19 || y !== 13) && !(wagon && x === 19 && y === 12)) put('rock', x, y, ['B']);
	if (wagon) for (let y = 14; y <= 16; y++) for (let x = 14; x <= 16; x++) if (x !== 15 || y !== 15) put('rock', x, y, ['B']);   // no room beside the guard, where a cheap pile goes first
	const pl = { objects, zone: new Int32Array(N), biomeTerrain: ['gr'], roadCells: new Set(), p: {} };
	const r = closeApproaches(pl, 0, w, h, blocked, {}, { OCCUPIED: C.OCCUPIED, RESERVED: C.RESERVED, APPROACH: C.APPROACH, markApproach: C.markApproach, blockingCells: C.blockingCells, visitableCells: C.visitableCells, allowedDirs: C.allowedDirs, footprintBlock: C.footprintBlock, footprintFits: C.footprintFits,
		objectEntry: (type, x, y, l, template, subtype, options) => ({ type, x, y, l, template, subtype, options }), singleTemplate: () => null, monsterTpl: { animation: 'm', mask: ['VA'], visitableFrom: ALL }, monsterOptions: () => ({}), rng: rngOf(6) });
	assert.strictEqual(r.pileAway, 1, 'the pile moves'); assert.ok(heroWays({ W: w, H: h, objects, ground: () => true, C }).reached(gold.y * w + gold.x), `the gold stands at (${gold.x},${gold.y})`);
});

test('closing a building\'s open sides keeps the way a hero comes by, not a pocket beside its door', () => {
	// the factory's door at (10,10) has two open sides: (9,11) toward the field and (11,10), one tile shut off with the guard beside it (Golems 108, two levels, the Checker's seed 1202325136)
	const C = require('../src/biome/content'), { closeApproaches } = require('../src/biome/approachclose'), { heroWays } = require('../src/biome/heroways'), w = 30, h = 30, N = w * h, blocked = new Uint8Array(N), objects = [];
	const put = (type, x, y, mask, visitableFrom) => { const template = { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) }; objects.push({ type, x, y, l: 0, template, subtype: 'object' }); C.footprintBlock(template, x, y, 0, w, h, blocked); };
	put('town', 4, 24, ['BA'], LOW); put('creatureGeneratorSpecial', 10, 10, ['BA'], LOW); put('monster', 12, 11, ['VA'], ALL);
	for (const [x, y] of [[10, 9], [11, 9], [12, 9], [12, 10], [10, 11], [11, 11], [9, 9], [8, 9], [8, 10], [13, 10], [13, 11], [13, 12], [12, 12], [11, 12]]) put('rock', x, y, ['B']);
	const pl = { objects, zone: new Int32Array(N), biomeTerrain: ['gr'], roadCells: new Set(), p: {} };
	closeApproaches(pl, 0, w, h, blocked, {}, { OCCUPIED: C.OCCUPIED, RESERVED: C.RESERVED, APPROACH: C.APPROACH, markApproach: C.markApproach, blockingCells: C.blockingCells, visitableCells: C.visitableCells, allowedDirs: C.allowedDirs, footprintBlock: C.footprintBlock, footprintFits: C.footprintFits,
		objectEntry: (type, x, y, l, template, subtype, options) => ({ type, x, y, l, template, subtype, options }), singleTemplate: () => ({ type: 'rock', subtype: 'object', tpl: { animation: 'r', mask: ['B'] } }), monsterTpl: { animation: 'm', mask: ['VA'], visitableFrom: ALL }, monsterOptions: () => ({}), rng: rngOf(6) });
	const ways = heroWays({ W: w, H: h, objects, ground: () => true, C });
	assert.ok([[9, 11], [10, 11], [11, 11], [11, 10]].some(([x, y]) => ways.reached(y * w + x)), 'a hero still comes to the factory');
});

test('a wagon a hero comes into from some sides only is not moved into a guard\'s ring; a chest in its place is', () => {
	// moved onto the only way to a dwelling it was a wall from above (Classic 144x144, four players, 2026-12-25)
	const C = require('../src/biome/content'), { closeApproaches } = require('../src/biome/approachclose'), w = 30, h = 30, N = w * h, moved = sides => {
		const blocked = new Uint8Array(N), objects = [], put = (type, x, y, mask, visitableFrom) => { const template = { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) }, o = { type, x, y, l: 0, template, subtype: 'object' }; objects.push(o); C.footprintBlock(template, x, y, 0, w, h, blocked); return o; };
		put('town', 4, 24, ['BA'], LOW); put('monster', 15, 15, ['VA'], ALL); const q = put('treasureChest', 17, 15, ['A'], sides), pl = { objects, zone: new Int32Array(N), biomeTerrain: ['gr'], roadCells: new Set([15 * w + 18]), p: {} };   // the road beside it cannot be closed, so it stays open and goes to the stack
		closeApproaches(pl, 0, w, h, blocked, {}, { OCCUPIED: C.OCCUPIED, RESERVED: C.RESERVED, APPROACH: C.APPROACH, markApproach: C.markApproach, blockingCells: C.blockingCells, visitableCells: C.visitableCells, allowedDirs: C.allowedDirs, footprintBlock: C.footprintBlock, footprintFits: C.footprintFits,
			objectEntry: (type, x, y, l, template, subtype, options) => ({ type, x, y, l, template, subtype, options }), singleTemplate: () => ({ type: 'rock', subtype: 'object', tpl: { animation: 'r', mask: ['B'] } }), monsterTpl: { animation: 'm', mask: ['VA'], visitableFrom: ALL }, monsterOptions: () => ({}), rng: rngOf(6) });
		return Math.max(Math.abs(q.x - 15), Math.abs(q.y - 15)) <= 1;
	};
	assert.strictEqual(moved(ALL), true); assert.strictEqual(moved(['---', '+++', '+++']), false);
});

test('a dwelling\'s stack stands on the way a hero comes by, not in the dead end beside the door, unless it guards something there (S829, S055)', () => {
	// the door at (10,10), a wall under it: (9,11) is a pocket with the stack in it, (11,11) the way in from the field; 28 of 31 open dwellings on 18 Classic maps were such ones
	const C = require('../src/biome/content'), { closeApproaches } = require('../src/biome/approachclose'), { heroWays } = require('../src/biome/heroways'), w = 30, h = 30, N = w * h;
	const run = ({ road = [], more = null } = {}) => {
		const blocked = new Uint8Array(N), objects = [], put = (type, x, y, mask, visitableFrom) => { const template = { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) }, o = { type, x, y, l: 0, template, subtype: 'object' }; objects.push(o); C.footprintBlock(template, x, y, 0, w, h, blocked); return o; };
		put('town', 4, 24, ['BA'], LOW); const house = put('creatureGeneratorCommon', 10, 10, ['A'], LOW), m = put('randomMonsterLevel4', 9, 11, ['A'], ALL);
		for (const [x, y] of [[9, 9], [10, 9], [11, 9], [9, 10], [11, 10], [10, 11], [8, 10], [8, 11], [8, 12], [9, 12], [10, 12], [12, 10]]) put('rock', x, y, ['B']); if (more) { const i = objects.findIndex(o => o.x === 8 && o.y === 11 && o.type === 'rock'); blocked[11 * w + 8] = 0; objects.splice(i, 1); put(more, 8, 11, ['A'], ALL); }
		const r = closeApproaches({ objects, zone: new Int32Array(N), biomeTerrain: ['gr'], roadCells: new Set(road), p: {} }, 0, w, h, blocked, {}, { OCCUPIED: C.OCCUPIED, RESERVED: C.RESERVED, APPROACH: C.APPROACH, markApproach: C.markApproach, blockingCells: C.blockingCells, visitableCells: C.visitableCells, allowedDirs: C.allowedDirs, footprintBlock: C.footprintBlock, footprintFits: C.footprintFits,
			objectEntry: (type, x, y, l, template, subtype, options) => ({ type, x, y, l, template, subtype, options }), singleTemplate: () => ({ type: 'rock', subtype: 'object', tpl: { animation: 'r', mask: ['B'] } }), monsterTpl: { animation: 'm', mask: ['A'], visitableFrom: ALL }, monsterOptions: () => ({}), rng: rngOf(6) });
		const ways = heroWays({ W: w, H: h, objects, ground: () => true, C }), stacks = objects.filter(o => /onster/.test(o.type)), front = C.visitableCells(house.template, house.x, house.y).flatMap(([x, y]) => C.allowedDirs(house.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => ways.reached(y * w + x));
		return { r, at: [m.x, m.y], stacks: stacks.length, comes: front.length, bare: front.filter(([x, y]) => !stacks.some(q => Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) <= 1)) };
	};
	const q = run(); assert.strictEqual(q.r.toWay, 1); assert.deepStrictEqual(q.bare, [], `the stack at ${q.at}`); assert.ok(q.comes > 0, 'he still comes to it'); assert.strictEqual(q.stacks, 1, 'the same stack, no second one');
	const held = run({ more: 'randomArtifactMajor' }); assert.deepStrictEqual([held.r.toWay, held.at], [0, [9, 11]], 'it stays where it guards an artifact');
});
