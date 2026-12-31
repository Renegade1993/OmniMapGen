/**
 * start-mine-pickup.test.js
 *
 * S617 (the player, 2026-11-29, his playtest map seed 149843160: "a player also can't get to these (right of his start)"): a treasure pile and a campfire
 * beside it had no tile a hero could reach. The pass that moves a start's wood and ore (plan.js startPrimaryGuards) put an ore pit on the one
 * open tile beside the campfire; the pile's only way in was the campfire's tile, so both were shut in, and no later sweep takes pickups
 * (the last one takes guards only). cutsOffPickup is the check a moved mine or pile now has to pass: its cells must not shut a pickup in.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { cutsOffPickup } = require('../src/biome/plan');

const W = 12, H = 12, c = (x, y) => y * W + x;
const tpl = { animation: 'x', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };
const pickup = (type, x, y) => ({ type, x, y, l: 0, template: tpl });
// bare ground below row 5 only; everything above is rock, except the pickups' own tiles
const stand = (objs) => {
	const occupied = new Set(objs.map(o => c(o.x, o.y)));
	const free = n => n % W >= 0 && ((n / W) | 0) >= 6;
	return { isOpen: n => free(n) || occupied.has(n), isFree: free };
};
const RE = /^(resource|randomResource|treasureChest|campfire)$/;

test('covering every open tile beside a campfire shuts it in', () => {
	const camp = pickup('campfire', 5, 5), o = stand([camp]);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [camp], 0, W, H, o.isOpen, o.isFree, RE), true);
});

test('covering one of its open tiles leaves it a way: not shut in', () => {
	const camp = pickup('campfire', 5, 5), o = stand([camp]);
	assert.strictEqual(cutsOffPickup([c(4, 6)], [camp], 0, W, H, o.isOpen, o.isFree, RE), false);
});

test('a pile whose only way in is the campfire beside it is shut in with it (the player\'s seed: the pair counted each other as open)', () => {
	const camp = pickup('campfire', 5, 5), chest = pickup('treasureChest', 5, 4), o = stand([camp, chest]);
	// the chest has no free tile of its own; the campfire's three tiles below are its only ground
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [camp, chest], 0, W, H, o.isOpen, o.isFree, RE), true);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6)], [camp, chest], 0, W, H, o.isOpen, o.isFree, RE), false);
});

test('cells far from every pickup, and a pickup already shut in, are not this check\'s', () => {
	const camp = pickup('campfire', 5, 5), lost = pickup('resource', 1, 1), o = stand([camp, lost]);
	assert.strictEqual(cutsOffPickup([c(9, 10), c(10, 10)], [camp, lost], 0, W, H, o.isOpen, o.isFree, RE), false);
	assert.strictEqual(cutsOffPickup([c(1, 2), c(2, 2)], [lost], 0, W, H, o.isOpen, o.isFree, RE), false);
});

// S631 (the player, 2026-11-29: "blocked veterans hall"): a building is shut in when the tiles before its visiting cell are all covered
test('covering every entrance tile of a building shuts it in (buildings on), one left does not, and off it is not this check\'s', () => {
	const hall = { type: 'veteransHall', x: 5, y: 5, l: 0, template: tpl }, o = stand([hall]);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [hall], 0, W, H, o.isOpen, o.isFree, RE, true), true);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6)], [hall], 0, W, H, o.isOpen, o.isFree, RE, true), false);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [hall], 0, W, H, o.isOpen, o.isFree, RE), false);
});

test('a stack is not a building, and a building far from the cells is not this check\'s', () => {
	const mon = { type: 'monster', x: 5, y: 5, l: 0, template: tpl }, hall = { type: 'veteransHall', x: 5, y: 5, l: 0, template: tpl }, o = stand([mon]);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [mon], 0, W, H, o.isOpen, o.isFree, RE, true), false);
	assert.strictEqual(cutsOffPickup([c(9, 10), c(10, 10)], [hall], 0, W, H, o.isOpen, o.isFree, RE, true), false);
});

test('only the pickup types named count, and only on the level asked', () => {
	const tree = { type: 'trees', x: 5, y: 5, l: 0, template: tpl }, camp1 = { ...pickup('campfire', 5, 5), l: 1 }, o = stand([tree]);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [tree], 0, W, H, o.isOpen, o.isFree, RE), false);
	assert.strictEqual(cutsOffPickup([c(4, 6), c(5, 6), c(6, 6)], [camp1], 0, W, H, o.isOpen, o.isFree, RE), false);
});
