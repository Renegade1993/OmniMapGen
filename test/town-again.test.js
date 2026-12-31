/**
 * town-again.test.js - a neutral town that stood in the only way between two pieces of its land is set down again in the same land (seatTownAgain, plan.js; the player's review of castles, S748,
 * 2026-12-24: 2 of 77 were given up without a word): clear of the way opened, on no pickup or road, reached at its gate, and cutting nothing off.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { seatTownAgain } = require('../src/biome/plan');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const { blockingCells, visitableCells, OCCUPIED } = require('../src/biome/content');

const W = 26, H = 20, N = W * H, at = (x, y) => y * W + x;
function land(extra = []) {
	const blocked = new Uint8Array(N), objects = [];
	const wall = { type: 'mine', x: 0, y: 0, l: 0 };
	// a rock wall across row 9, the way through it at columns 12 to 14 where the town stood
	const openMask = new Uint8Array(N).fill(1);
	for (let x = 0; x < W; x++) if (x < 11 || x > 15) openMask[at(x, 9)] = 0;
	for (let c = 0; c < N; c++) if (!openMask[c]) blocked[c] |= OCCUPIED;
	void wall;
	for (const o of extra) { objects.push(o); blocked[at(o.x, o.y)] |= OCCUPIED; }
	const zone = new Int32Array(N); // one zone
	const path = new Set([at(13, 7), at(13, 8), at(13, 9), at(13, 10), at(13, 11)]);
	return { pl: { zone, openMask, objects, openings: [], roadCells: new Set(Array.from({ length: 6 }, (_, k) => at(18 + k, 13))), p: {} }, blocked, path };
}
const town = () => ({ type: 'town', instanceName: 'town_1', x: 15, y: 10, l: 0, template: OBJECT_TEMPLATES.randomTown, options: {} });

test('the town comes back beside the way it stood in, and cuts nothing off', () => {
	const loot = [];
	for (let x = 2; x < 24; x += 5) loot.push({ type: 'treasureChest', x, y: 12, l: 0, template: OBJECT_TEMPLATES.treasureChest });
	const { pl, blocked, path } = land(loot), o = town(), reg = [{ instanceName: 'town_1', x: 15, y: 10, l: 0, gates: [[13, 10]] }];
	assert.ok(seatTownAgain(pl, 0, W, H, blocked, o, 0, path, { isScen: () => false, towns: reg }));
	const body = blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y));
	assert.ok(pl.objects.includes(o));
	for (const c of body) {
		assert.ok(!path.has(c), 'off the way just opened');
		assert.ok(pl.openMask[c] && !pl.roadCells.has(c) && !loot.some(q => at(q.x, q.y) === c), 'on free ground');
		assert.ok(blocked[c] & OCCUPIED);
	}
	assert.deepStrictEqual(reg[0].gates, visitableCells(o.template, o.x, o.y));
	const seen = new Set([at(13, 9)]), q = [at(13, 9)];
	for (let h = 0; h < q.length; h++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
		const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, m = at(x, y);
		if (x < 0 || y < 0 || x >= W || y >= H || seen.has(m) || (blocked[m] & OCCUPIED && !loot.some(p => at(p.x, p.y) === m))) continue;
		seen.add(m); q.push(m);
	}
	for (let c = 0; c < N; c++) if (pl.openMask[c] && !body.includes(c)) assert.ok(seen.has(c), `tile ${c % W},${(c / W) | 0} is still reached`);
});

test('a land with no room says so and keeps the rest as it was', () => {
	const { pl, blocked, path } = land(), before = blocked.slice();
	for (let c = 0; c < N; c++) if (!path.has(c)) { pl.openMask[c] = 0; }
	assert.strictEqual(seatTownAgain(pl, 0, W, H, blocked, town(), 0, path, { isScen: () => false }), false);
	assert.deepStrictEqual(blocked, before);
	assert.strictEqual(pl.objects.length, 0);
});

test('with loot on all the ground the town takes some of it, and the loot under it moves to a free tile', () => {
	const loot = [], { pl, blocked, path } = land();
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (pl.openMask[at(x, y)] && !path.has(at(x, y)) && !pl.roadCells.has(at(x, y)) && (x + y) % 3 === 0) { const q = { type: 'treasureChest', x, y, l: 0, template: { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } }; loot.push(q); pl.objects.push(q); blocked[at(x, y)] |= OCCUPIED; }
	const o = town(); assert.ok(seatTownAgain(pl, 0, W, H, blocked, o, 0, path, { isScen: () => false }));
	const body = new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y))), tiles = loot.map(q => at(q.x, q.y));
	assert.ok(tiles.every(c => !body.has(c) && (blocked[c] & OCCUPIED) && pl.openMask[c])); assert.strictEqual(new Set(tiles).size, loot.length); assert.ok([...body].every(c => blocked[c] & OCCUPIED));
});

test('a land with no room at all sends the town to the next land that is no start\'s', () => {
	const { pl, blocked, path } = land(); pl.objects.push({ type: 'town', instanceName: 'home', x: 4, y: 4, l: 0, template: OBJECT_TEMPLATES.randomTown, options: { owner: 'red' } });
	for (let c = 0; c < N; c++) pl.zone[c] = ((c / W) | 0) > 9 ? 2 : 1;                      // the start's land above the wall, another below it
	const small = new Set([at(12, 8), at(13, 8), at(14, 8)]); for (const c of small) pl.zone[c] = 0;
	const o = town(); o.x = 14; o.y = 8; assert.ok(seatTownAgain(pl, 0, W, H, blocked, o, 0, new Set([at(13, 8)]), { isScen: () => false }));
	assert.ok(blockingCells(o.template, o.x, o.y).every(([x, y]) => pl.zone[at(x, y)] === 2));
});
test('a town set down again does not take the last way into a mine, a dwelling or a shipyard, one under loot counted (the Reviewer, F4)', () => {
	const first = (() => { const { pl, blocked, path } = land(), o = town(); assert.ok(seatTownAgain(pl, 0, W, H, blocked, o, 0, path, { isScen: () => false })); return blockingCells(o.template, o.x, o.y); })();
	for (const type of ['mine', 'creatureGenerator1', 'shipyard']) for (const under of [false, true]) {
		// a building of one tile beside the place the town takes by itself, rock round it but for the side that town would shut
		const { pl, blocked, path } = land(), body = new Set(first.map(([x, y]) => at(x, y))), D = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
		const spot = first.flatMap(([x, y]) => D.slice(0, 4).map(([a, b]) => [x + a, y + b])).find(([x, y]) => !body.has(at(x, y)) && !path.has(at(x, y)) && pl.openMask[at(x, y)] && !pl.roadCells.has(at(x, y)) && D.some(([a, b]) => body.has(at(x + a, y + b))));
		const q = { type, x: spot[0], y: spot[1], l: 0, template: { animation: type, mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } }; pl.objects.push(q); blocked[at(q.x, q.y)] |= OCCUPIED;
		const front = D.map(([a, b]) => at(q.x + a, q.y + b)); for (const c of front) if (!body.has(c) && !path.has(c)) { pl.openMask[c] = 0; blocked[c] |= OCCUPIED; }
		if (under) for (const c of front) if (body.has(c)) { pl.objects.push({ type: 'treasureChest', x: c % W, y: (c / W) | 0, l: 0, template: { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] } }); blocked[c] |= OCCUPIED; }
		const o = town(); if (!seatTownAgain(pl, 0, W, H, blocked, o, 0, path, { isScen: () => false })) continue;
		const now = new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y))); assert.ok(front.some(c => pl.openMask[c] && !now.has(c)), `${type}${under ? ' under loot' : ''}: shut in by the town at (${o.x},${o.y})`);
	}
});
