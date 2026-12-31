/**
 * behind-town.test.js - no stack and no building is put where a quarter or more of its picture lies behind a town (the player's review of castles, S748, 2026-12-24): a player's random town counts as the
 * nine pictures it may get, a neutral town as its own. Beside and before the town the same things stand as they did.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const { TOWN_MASK } = require('../src/biome/zoneTowns');
const { behindTown, guardBehindTown, footprintFits, footprintBlock } = require('../src/biome/content');

const W = 40, H = 40, stack = OBJECT_TEMPLATES.randomMonster;
const neutral = { animation: 'AVCcasx0', mask: TOWN_MASK, visitableFrom: OBJECT_TEMPLATES.randomTown.visitableFrom };

for (const [name, town] of [['a player\'s random town', OBJECT_TEMPLATES.randomTown], ['a neutral castle with a fort', neutral]])
	test(`${name} keeps stacks from behind its towers, on its level alone`, () => {
		const blocked = new Uint8Array(2 * W * H);
		assert.ok(footprintBlock(town, 22, 25, 0, W, H, blocked));
		assert.ok(behindTown(stack, 20, 22, 0, W, H, blocked), 'right behind the towers');
		assert.ok(!footprintFits(stack, 20, 22, 0, W, H, blocked));
		for (const [x, y] of [[20, 28], [27, 25], [13, 25], [20, 14]]) assert.ok(!behindTown(stack, x, y, 0, W, H, blocked), `free at ${x},${y}`);
		assert.ok(!behindTown(stack, 20, 22, 1, W, H, blocked), 'the level below has no town there');
	});

for (const [name, town] of [['a player\'s random town', OBJECT_TEMPLATES.randomTown], ['a neutral castle with a fort', neutral]])
	test(`a mine or a dear piece with a way in that lies behind ${name} finds another place, for its guard would stand there unseen (S829)`, () => {
		const blocked = new Uint8Array(2 * W * H), mine = { animation: 'AVMcrdr0', mask: ['VVV', 'VBB', 'BAB'], visitableFrom: ['---', '---', '+++'] }, box = { animation: 'ava0128', mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] }, chest = { ...box, animation: 'AVTchst0' };
		assert.ok(footprintBlock(town, 22, 25, 0, W, H, blocked));
		// the door at 20,21: the tiles before it lie under the towers
		assert.ok(guardBehindTown(mine, 21, 21, 0, W, H, blocked), 'the mine right behind the towers'); assert.ok(!footprintFits(mine, 21, 21, 0, W, H, blocked));
		assert.ok(!guardBehindTown(mine, 28, 21, 0, W, H, blocked) && !guardBehindTown(mine, 21, 17, 0, W, H, blocked) && !guardBehindTown(mine, 21, 21, 1, W, H, blocked), 'beside it, farther behind it, on the other level');
		assert.ok(guardBehindTown(box, 20, 21, 0, W, H, blocked), 'a box at the edge of the picture: a guard on the tile below it is hidden'); assert.ok(!guardBehindTown(box, 27, 22, 0, W, H, blocked)); assert.ok(!guardBehindTown(chest, 20, 21, 0, W, H, blocked), 'a chest needs no guard');
	});
