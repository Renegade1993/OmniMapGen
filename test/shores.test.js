/**
 * shores.test.js - ground reached from the sea alone (shores.js, waterfill.js mendHarbours): loot does not lie on the only tile a boat can land on, and a sea is stocked only where a hero gets a boat (2026-12-25).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/biome/content');
const { heroWays } = require('../src/biome/heroways');
const { openLandings } = require('../src/biome/shores');
const { mendHarbours, waterBodies } = require('../src/biome/waterfill');

const W = 24, H = 12, ALL = ['+++', '+-+', '+++'], LOW = ['---', '+-+', '+++'], at = (x, y) => y * W + x;
const put = (type, x, y, mask, visitableFrom) => ({ type, subtype: 'object', x, y, l: 0, template: { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) } });
const water = c => c % W >= 8 && c % W <= 13, ground = c => !water(c), town = () => put('town', 3, 3, ['BA'], LOW);
const ways = objects => heroWays({ W, H, C, ground, water, objects });

test('a pile of ore on the one landing place of a walled-in shore steps inland, and the hive behind it is reached', () => {
	// right of the sea all rock but (14,6), (15,6) and (16,6); the hive's door is (17,5), entered from (16,6)
	const open = new Set(['14,6', '15,6', '16,6']), rocks = []; for (let y = 0; y < H; y++) for (let x = 14; x < W; x++) if (!open.has(x + ',' + y) && !(y === 5 && (x === 16 || x === 17))) rocks.push(put('rock', x, y, ['B']));
	const ore = put('resource', 14, 6, ['A'], ALL), objects = [town(), put('creatureBank', 17, 5, ['BA'], LOW), ore, ...rocks];
	assert.strictEqual(ways(objects).sails(at(16, 6)), false);
	assert.deepStrictEqual(openLandings({ W, H, objects, ground, water, C }), { moved: 1, left: 0 });
	assert.strictEqual(ways(objects).sails(at(16, 6)), true); assert.strictEqual(ways(objects).sails(at(ore.x, ore.y)), true, 'and the ore too'); assert.ok(ore.x > 14);
	assert.deepStrictEqual(openLandings({ W, H, objects, ground, water, C }), { moved: 0, left: 0 }, 'nothing more to do');
});

test('a pile by the water with another landing place beside it stays', () => {
	const objects = [town(), put('resource', 14, 6, ['A'], ALL)];
	assert.deepStrictEqual(openLandings({ W, H, objects, ground, water, C }), { moved: 0, left: 0 }); assert.strictEqual(objects[1].x, 14);
});

test('a sea whose shipyard is gone gets a boat where a hero comes to the shore; one nobody comes to is left out; a standing shipyard stays the harbour', () => {
	const sea = new Uint8Array(W * H); for (let c = 0; c < W * H; c++) sea[c] = water(c) ? 1 : 0;
	const run = objects => mendHarbours({ W, H, l: 0, water: sea, harbours: [{ body: waterBodies(sea, W, H).id[at(8, 6)], cell: at(8, 6), kind: 'shipyard' }], objects, playerStarts: [{ x: 3, y: 3 }], blocked: new Uint8Array(W * H), waysOver: sail => heroWays({ W, H, C, ground, water: sail, objects }),
		objectEntry: (type, x, y, l, template, subtype) => ({ type, x, y, l, template, subtype }) });
	const gone = [town()], a = run(gone), boat = gone.find(o => o.type === 'boat'); assert.strictEqual(a.boats, 1); assert.ok(boat); assert.strictEqual(a.harbours.length, 1); assert.ok(water(a.harbours[0].cell));
	const yard = [town(), put('shipyard', 7, 5, ['BAB'], LOW)], b = run(yard); assert.deepStrictEqual([b.boats, b.dry, b.harbours.length], [0, 0, 1]); assert.ok(!yard.some(o => o.type === 'boat'));
	const far = [town(), put('shipyard', 16, 5, ['BAB'], LOW)]; for (let y = 0; y < H; y++) far.push(put('rock', 7, y, ['B'])); const d = run(far); assert.deepStrictEqual([d.boats, d.dry, d.harbours.length], [0, 1, 0], 'a shipyard on the far shore launches no boat for anybody');
	const walled = [town()]; for (let y = 0; y < H; y++) walled.push(put('rock', 7, y, ['B']), put('rock', 14, y, ['B'])); const c = run(walled); assert.deepStrictEqual([c.boats, c.dry, c.harbours.length], [0, 1, 0]);
});

test('a start whose island has no boat it can walk to gets one; with one on its shore it gets none', () => {
	const sea = new Uint8Array(W * H); for (let c = 0; c < W * H; c++) sea[c] = water(c) ? 1 : 0;
	const run = objects => mendHarbours({ W, H, l: 0, water: sea, harbours: [], objects, playerStarts: [{ x: 3, y: 3 }], blocked: new Uint8Array(W * H), waysOver: sail => heroWays({ W, H, C, ground, water: sail, objects }), waysFrom: () => heroWays({ W, H, C, ground, objects }),
		objectEntry: (type, x, y, l, template, subtype) => ({ type, x, y, l, template, subtype }) });
	const bare = [town()]; assert.strictEqual(run(bare).freed, 1); assert.strictEqual(bare.filter(o => o.type === 'boat').length, 1); assert.strictEqual(run(bare).freed, undefined, 'asked again it has its boat');
});
