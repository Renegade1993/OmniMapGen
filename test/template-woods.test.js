// The woods pass of a template (templatewoods.js, S829) lays land scenery again and leaves what stands on water, or half on it, alone. No map is made here.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { shapeTemplateWoods } = require('../src/biome/templatewoods');

const W = 16, H = 16, goal = [50, 8, 20, 60, 36, 24, 2, 7, 6, 1, 11, 17, 8, 0, 4, 18];
const rock = (x, y, id) => ({ id, l: 0, x, y, type: 'rock', template: { animation: id, mask: ['B'] } });

test('scenery on water stays and no land scenery is put on water', () => {
	const sea = c => c % W >= 10, objects = [];
	for (let y = 0; y < H; y += 2) { objects.push(rock(12, y, `reef${y}`)); objects.push(rock(2 + (y % 6), y, `land${y}`)); }
	const reefs = objects.filter(o => o.x >= 10);
	let s = 3;
	shapeTemplateWoods({ W, H, objects, goal, rng: () => { s = (Math.imul(s, 48271) >>> 0) % 2147483647; return s / 2147483647; }, ground: c => (sea(c) ? null : 'dt'), road: () => false, zone: () => 0,
		isScenery: o => o.type === 'rock', cells: o => [[o.x, o.y]], ways: () => ({ at: [], from: [] }), single: c => rock(c % W, (c / W) | 0, 'new') });
	for (const r of reefs) assert.ok(objects.includes(r), `${r.id} stays`);
	assert.deepStrictEqual(objects.filter(o => o.id === 'new' && o.x >= 10), [], 'nothing new on the water');
});
