/**
 * room-reached.test.js - a building a late pass finds room for (plan.js sceneryRoom: a template's extra dwellings, a start's sawmill, the signature dwelling) stands where a hero comes to its door. Two free tiles before the
 * door were enough: a Golem Factory went into the mouth of a dead end and shut its own door off (Golems Aplenty 72x72, four players, two levels, seed 8, 2026-12-25).
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/biome/content');
const { sceneryRoom } = require('../src/biome/plan');
const { heroWays } = require('../src/biome/heroways');

const W = 24, H = 24, LOW = ['---', '+-+', '+++'], tpl = { animation: 'f', mask: ['BA'], visitableFrom: LOW };
test('the mouth of a dead end is passed over for a spot whose door a hero comes to, though it scores best', () => {
	// open ground above y 11; below it rock but for a dead end two tiles wide, x 10 and 11, down to y 16
	const objects = [], blocked = new Uint8Array(W * H), put = (type, x, y, template) => { objects.push({ type, x, y, l: 0, template }); C.footprintBlock(template, x, y, 0, W, H, blocked); };
	put('town', 4, 4, { animation: 't', mask: ['BA'], visitableFrom: LOW });
	for (let y = 11; y < H; y++) for (let x = 0; x < W; x++) if (!((x === 10 || x === 11) && y <= 16)) put('mountain', x, y, { animation: 'm', mask: ['B'] });
	const plan = { objects, zone: new Int32Array(W * H), roadCells: new Set(), p: {} };
	for (const o of objects) if (o.type === 'mountain') plan.zone[o.y * W + o.x] = 1;   // the rock is another zone's, so none of it is cleared for the spot
	for (let y = 9; y <= 17; y++) for (let x = 8; x <= 13; x++) plan.zone[y * W + x] = 0;
	const s = sceneryRoom(plan, 0, W, H, blocked, tpl, z => z === 0, (x, y) => Math.abs(x - 11) + Math.abs(y - 13));
	assert.ok(s, 'there is room');
	const h = heroWays({ W, H, C, ground: () => true, objects: [...objects.filter(o => !s.gone.has(o)), { type: 'creatureGeneratorSpecial', x: s.x, y: s.y, l: 0, template: tpl }] });
	assert.ok([-1, 0, 1].some(d => h.reached((s.y + 1) * W + s.x + d)), `a hero comes to its door (${s.x},${s.y})`);
});
