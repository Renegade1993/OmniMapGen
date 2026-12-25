/**
 * pile-block.test.js - a treasure pile and its guard are one block, built as the engine builds it (S654, S166; K: "still lots of apparently unintentionally open loot around monsters seemingly placed to protect
 * it"; TreasurePlacer.cpp constructTreasurePile, ObjectManager.cpp addGuard). pileblock.js alone; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { pileBlock, buildBlock, areaAt, partTiles } = require('../src/biome/pileblock');

const rngOf = seed => { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; };
const LOW = ['---', '+-+', '+++'], ALL = ['+++', '+-+', '+++'];
const bank = { name: 'bank', tpl: { mask: ['VVV', 'VBB', 'VBA'], visitableFrom: LOW }, value: 5000 }, chest = { name: 'chest', tpl: { mask: ['VA'], visitableFrom: ALL }, value: 1500 };
const art = { name: 'artifact', tpl: { mask: ['VA'], visitableFrom: ALL }, value: 10000 }, shut = { name: 'sign', tpl: { mask: ['A'], visitableFrom: LOW }, value: 100, shut: true };
const next = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) === 1;
const spot = p => { const [k] = [partTiles(p.part, p.x, p.y).entry]; return [k % 1024 - 512, ((k / 1024) | 0) - 512]; };

test('200 piles: no two parts overlap, every part can be used, each stands beside the entry of another', () => {
	for (let s = 1; s <= 200; s++) {
		const parts = [bank, art, chest, chest].slice(0, 2 + s % 3), b = pileBlock(parts, false, rngOf(s * 7919));
		assert.ok(b, 'seed ' + s);
		const all = b.placed.flatMap(p => [...partTiles(p.part, p.x, p.y).own]);
		assert.strictEqual(new Set(all).size, all.length, 'overlap, seed ' + s);
		assert.strictEqual(b.area.size, all.length);
		b.placed.slice(1).forEach((p, i) => assert.ok(b.placed.slice(0, i + 1).some(q => next(spot(p), spot(q))), `seed ${s}: part ${i + 1} stands apart`));
	}
});

test('the guard stands on a way in, the lowest one, and covers an entry of its own pile', () => {
	for (let s = 1; s <= 200; s++) {
		const b = pileBlock([bank, art, chest], true, rngOf(s * 104729));
		assert.ok(b.guard, 'seed ' + s);
		assert.ok(b.placed.some(p => next(spot(p), b.guard)), `seed ${s}: the guard covers nothing`);
		const own = new Set(b.placed.flatMap(p => [...partTiles(p.part, p.x, p.y).own]));
		assert.ok(!own.has((b.guard[1] + 512) * 1024 + b.guard[0] + 512), `seed ${s}: the guard stands on a part`);
		assert.strictEqual(b.area.size, own.size + 1);
	}
	// a bank alone is entered from its sides and from below: its guard stands straight below the entry
	assert.deepStrictEqual(pileBlock([bank], true, rngOf(5)).guard, [0, 1]);
});

test('the guard watches a door of the building in its pile wherever a tile of the pile lets it (S110: a flyer lands on a door nobody watches, beside the loot)', () => {
	const goods = { ...art, pickup: true }, coin = { ...chest, pickup: true };
	let could = 0;
	for (let seed = 1; seed <= 300; seed++) {
		const b = pileBlock([{ ...bank, tpl: { mask: ['BA'], visitableFrom: LOW } }, goods, coin, goods, coin], true, rngOf(seed));
		if (!b || !b.guard) continue;
		const own = new Set(b.placed.flatMap(p => [...p.t.own])), tile = k => [k % 1024 - 512, ((k / 1024) | 0) - 512], door = [...b.placed[0].t.ways].filter(k => !own.has(k)).map(tile), sees = ([x, y]) => door.some(([u, v]) => Math.abs(u - x) <= 1 && Math.abs(v - y) <= 1);
		// the tiles the guard may take: a way in beside an entry
		const may = b.placed.flatMap(p => [...p.t.ways]).filter(k => !own.has(k)).map(tile).filter(t => b.placed.some(p => next(t, spot(p))));
		if (!door.length || !may.some(sees)) continue;
		could++; assert.ok(sees(b.guard), `seed ${seed}: guard (${b.guard}), door ${door.join(' ')}`);
	}
	assert.ok(could > 100, `${could} piles`);
});

test('the pile is worth the sum of its parts, and the first part stays at the origin', () => {
	const b = pileBlock([bank, art, chest], true, rngOf(11));
	assert.strictEqual(b.value, 16500);
	assert.deepStrictEqual([b.placed[0].x, b.placed[0].y], [0, 0]);
	assert.deepStrictEqual(areaAt(b, 20, 30).filter(([x, y]) => x === 20 && y === 30).length, 1);
});

test('an object that cannot be stood on offers no tile to the next one: the pile is not made', () => {
	// the only part is used from outside and stays; the engine still takes the tiles round it, as the entries are none
	const b = buildBlock([shut, chest], rngOf(3));
	assert.ok(b);
	// a part no hero may come to from any side leaves nothing to build on
	const walled = { name: 'walled', tpl: { mask: ['A'], visitableFrom: ['---', '---', '---'] }, value: 1 };
	assert.strictEqual(pileBlock([walled, chest], false, rngOf(3)), null);
});

test('the same draw gives the same block', () => {
	const one = () => pileBlock([bank, art, chest, chest], true, rngOf(77)), f = b => JSON.stringify([b.placed.map(p => [p.x, p.y]), b.guard]);
	assert.strictEqual(f(one()), f(one()));
});
