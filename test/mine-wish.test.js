// S433 (the player, on a fellow player's find: "a fellow player found 2 alchemist labs right next to each other on this map as well"): on the free layout a mine first looks
// for a spot with no mine of its own kind within 9 tiles of its door; other kinds do not count.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const content = require('../src/biome/content');

const tpl = { animation: 'AVMsawr0', mask: ['VVV', 'BAB'], visitableFrom: ['---', '+++', '+++'] };
const W = 60;
const at = (x, y) => y * W + x;

test('a spot within 9 tiles of a mine of the same kind is turned down, a farther one and another kind are not', () => {
	const objects = [{ type: 'mine', subtype: 'sawmill', x: 20, y: 20, template: tpl }, { type: 'mine', subtype: 'orePit', x: 40, y: 20, template: tpl }];
	const far = content.mineWish(objects, 'sawmill', tpl, W, 9);
	assert.strictEqual(far(at(29, 20)), false);
	assert.strictEqual(far(at(20, 29)), false);
	assert.strictEqual(far(at(30, 20)), true);
	assert.strictEqual(far(at(40, 24)), true);   // beside the ore pit, far from the sawmill
	assert.strictEqual(content.mineWish(objects, 'goldMine', tpl, W, 9)(at(21, 20)), true);
});
