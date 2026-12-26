/**
 * behind-town.test.js - no stack and no building is put where a quarter or more of its picture lies behind a town (K's review of castles, S748, 2026-12-24): a player's random town counts as the
 * nine pictures it may get, a neutral town as its own. Beside and before the town the same things stand as they did.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const { TOWN_MASK } = require('../src/biome/zoneTowns');
const { behindTown, footprintFits, footprintBlock } = require('../src/biome/content');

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
