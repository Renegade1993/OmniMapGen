/**
 * wheel-swap.test.js - a water wheel no river can reach off the roads gives its place to another building of its pool (the lead, 2026-12-21, on the player's S058 and S449: "No dry wheel and no parallel river").
 * wheelswap.js and rivernet.js riversForWheels alone; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { gardenFor } = require('../src/biome/wheelswap');
const { riversForWheels, riverGround } = require('../src/biome/rivernet');
const { blockingCells, visitableCells, allowedDirs } = require('../src/biome/content');
const { STRUCTURES } = require('../src/biome/economy');

const W = 40, H = 40, at = (x, y) => y * W + x;
const wheel = (x, y) => ({ instanceName: `waterWheel_${x}_${y}_0`, l: 0, x, y, type: 'waterWheel', subtype: 'waterWheel', template: { ...STRUCTURES.waterWheel }, options: { a: 1 } });
const rock = (x, y) => ({ type: 'rock', l: 0, x, y, template: { mask: ['B'] } });
const cells = o => blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y));

test('the garden stands on the wheel\'s own tiles and is entered from where the wheel was; the object is changed in place', () => {
	const o = wheel(20, 20), was = new Set(cells(o)), objects = [o];
	const add = gardenFor(o, { objects, W, H, ground: () => true });
	assert.strictEqual(o.type, 'mysticalGarden'); assert.strictEqual(o.options, undefined); assert.strictEqual(o.instanceName, 'mysticalGarden_20_20_0');
	assert.ok(cells(o).every(c => was.has(c)), 'no tile taken that was free');
	assert.deepStrictEqual(add, [], 'open ground all round: nothing to keep shut');
});

test('entered from its right only: the windmill on the wheel\'s own visiting tile', () => {
	const o = wheel(20, 20), entrance = visitableCells(o.template, o.x, o.y)[0], objects = [o, rock(19, 21), rock(20, 21)];
	gardenFor(o, { objects, W, H, ground: () => true });
	assert.strictEqual(o.type, 'windmill');
	assert.deepStrictEqual(visitableCells(o.template, o.x, o.y), [entrance]);
	assert.ok(allowedDirs(o.template).some(([dx, dy]) => !objects.some(q => q !== o && q.x === entrance[0] + dx && q.y === entrance[1] + dy)), 'a hero gets in');
});

test('a wheel that was part of a wall: the tiles it frees stay shut', () => {
	// a wall across the map at row 19 whose gap the wheel's upper row fills
	const o = wheel(20, 20), objects = [o]; for (let x = 0; x < W; x++) if (x < 18 || x > 20) objects.push(rock(x, 19));
	const add = gardenFor(o, { objects, W, H, ground: () => true, scenery: c => rock(c % W, (c / W) | 0) });
	assert.deepStrictEqual(add.map(q => at(q.x, q.y)).sort((a, b) => a - b), [at(18, 19), at(19, 19), at(20, 19)]);
});

test('riversForWheels: the wheel with no legal way is swapped, the other keeps its river, and no wheel is dry', () => {
	const road = new Uint8Array(W * H), open = new Uint8Array(W * H).fill(1); for (let y = 0; y < H; y++) road[at(9, y)] = 1;
	// the first wheel's entrance (10,20) opens on a lane one tile wide beside the road; the second stands on open ground
	for (let y = 0; y < H; y++) for (let x = 11; x < 16; x++) open[at(x, y)] = 0;
	for (let y = 0; y < H; y++) for (let x = 0; x < 9; x++) open[at(x, y)] = 0;
	const objects = [wheel(10, 20), wheel(30, 20), { type: 'mountain', l: 0, x: 26, y: 8, template: { mask: ['BBB'] } }, { type: 'lake', l: 0, x: 33, y: 33, template: { mask: ['BBB'] } }];
	let seed = 5; const rngOf = () => { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; }; };
	const { cells: river, swapped } = riversForWheels(W, H, rngOf, 0.018, () => riverGround(objects, 0, W, H, road), { road, open }, o => gardenFor(o, { objects, W, H, ground: c => !!open[c] }));
	assert.deepStrictEqual(swapped, ['(10,20)']);
	assert.deepStrictEqual(objects.filter(o => o.type === 'waterWheel').map(o => o.x), [30]);
	assert.deepStrictEqual(river.dryNodes, []);
	assert.ok([28, 29, 30].some(x => river.has(at(x, 20))), 'the other wheel has its river, from a tile of its pool');
});
