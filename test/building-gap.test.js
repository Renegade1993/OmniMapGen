/**
 * building-gap.test.js
 *
 * S608 (the player, 2026-11-28, his playtest map seed 149843160, with a picture of a stone tower against a wooden hill fort: "deserter tower too close to a
 * hill fort near purple's start"). The placers refused a building drawn a quarter over another's body (artStacks) and nothing closer: two buildings'
 * bodies (their blocked and visited cells) could stand side by side. Opus Map Vision, 20 maps of Coldshadow's Fantasy 216x216: 9.6 such pairs per 100
 * buildings, the engine's 2.4. artStacks now refuses a building whose body would be beside another building's body (eight neighbours), so one tile of
 * ground lies between them at least.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { footprintFits, footprintBlock } = require('../src/biome/content');

const W = 24, H = 24;
// a building two tiles wide, one body tile and the visiting tile, drawn over its own cells only (an animation no sprite archive holds: the mask's cells whole)
const HUT = { animation: 'zzgaptest0', mask: ['BA'], visitableFrom: ['+++', '+-+', '+++'] };
const fits = (blocked, x, y) => footprintFits(HUT, x, y, 0, W, H, blocked, false);

test('a building is refused beside another building\'s body, on any side, and stands with one tile of ground between them', () => {
	const blocked = new Uint8Array(W * H);
	footprintBlock(HUT, 10, 10, 0, W, H, blocked);        // body (9,10) (10,10)
	assert.strictEqual(fits(blocked, 12, 10), false, 'its body (11,10) (12,10) is beside (10,10)');
	assert.strictEqual(fits(blocked, 10, 11), false, 'one row below, side by side');
	assert.strictEqual(fits(blocked, 12, 11), false, 'touching across a corner');
	assert.strictEqual(fits(blocked, 8, 10), false, 'on the other side: its body (7,10) (8,10) is beside (9,10)');
});

test('with one free tile between the bodies it stands', () => {
	const blocked = new Uint8Array(W * H);
	footprintBlock(HUT, 10, 10, 0, W, H, blocked);
	assert.strictEqual(fits(blocked, 13, 10), true, 'body (12,10) (13,10) leaves (11,10) free');
	assert.strictEqual(fits(blocked, 10, 13), true);
	assert.strictEqual(fits(blocked, 6, 10), true, 'body (5,10) (6,10), tiles (7,10) and (8,10) free');
});

test('a pickup is no building: it may stand beside one', () => {
	const blocked = new Uint8Array(W * H);
	footprintBlock(HUT, 10, 10, 0, W, H, blocked);
	const chest = { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };
	assert.strictEqual(footprintFits(chest, 11, 11, 0, W, H, blocked, true), true);
});
