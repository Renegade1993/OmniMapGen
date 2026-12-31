/**
 * road-off-portal.test.js - a road laid to a town keeps off the ground under a portal's picture while there is another way (S754P; the player, S053: "the road connects to the monolith's front by running underneath it").
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/biome/content');
const { joinBareTowns, portalPictures } = require('../src/biome/gateroad');

const W = 30, H = 20, LOW = ['---', '+-+', '+++'], at = (x, y) => y * W + x;
const make = walls => {
	const blocked = new Uint8Array(W * H), objects = [], put = (type, x, y, mask, visitableFrom) => { const template = { animation: type, mask, ...(visitableFrom ? { visitableFrom } : {}) }; objects.push({ type, x, y, l: 0, subtype: 'object', template }); C.footprintBlock(template, x, y, 0, W, H, blocked); };
	put('town', 5, 9, ['BAB'], LOW); put('monolithTwoWay', 15, 11, ['VV', 'VA'], LOW); for (const [x, y] of walls) put('rock', x, y, ['B']);
	const roadCells = new Set(); for (let y = 2; y < 19; y++) roadCells.add(at(25, y));
	return { plan: { objects, zone: new Int32Array(W * H), roadCells }, blocked };
};
const under = plan => { const m = plan.objects.find(o => /^monolith/.test(o.type)); return [[m.x - 1, m.y - 1], [m.x, m.y - 1], [m.x - 1, m.y]].filter(([x, y]) => plan.roadCells.has(at(x, y))).length; };
const join = s => joinBareTowns(s.plan, W, H, 0, s.blocked, C.OCCUPIED, C.visitableCells, false, C.blockingCells);

test('the straight way to the road lies under a monolith: the road goes round it', () => {
	const s = make([]); assert.strictEqual(portalPictures(s.plan, W, H, 0).size, 3);
	assert.strictEqual(join(s).joined, 1); assert.strictEqual(under(s.plan), 0);
});

test('with the only gap of a wall under the picture the town still gets its road', () => {
	const walls = []; for (let y = 0; y < H; y++) if (y !== 10 && y !== 11) walls.push([14, y]);
	const s = make(walls); assert.strictEqual(join(s).joined, 1); assert.ok(under(s.plan) > 0);
});
