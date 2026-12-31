/**
 * loot-off-art.test.js
 *
 * S616 (the player, 2026-11-28, his playtest map seed 149843160, with a picture of a gold mine with piles of gold on its roof and against its ore cart:
 * "a player is griping that some loot items are too close to other objects and thus are too difficult to see"). The placers kept a building's 'V' cells
 * (drawn, walkable) free for walking, so a pickup could stand where a building's picture is drawn. artStacks (content.js) now refuses a pickup on a
 * tile where a building's picture has an eighth of a tile of opaque pixels or more, and a building whose picture would have that on a placed pickup's tile.
 * The building here has no sprite in any archive, so its mask's cells count whole; the chest's own art is read from the install where there is one.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { footprintFits, footprintBlock } = require('../src/biome/content');

const W = 24, H = 24;
// a hut: its roof is the two V cells above its body (B and the visiting A)
const HUT = { animation: 'zzroof0', mask: ['VV', 'BA'], visitableFrom: ['+++', '+-+', '+++'] };
const CHEST = { animation: 'AVTchst0', mask: ['A'], visitableFrom: ['+++', '+-+', '+++'] };
const chestAt = (blocked, x, y) => footprintFits(CHEST, x, y, 0, W, H, blocked, true);

test('a pickup is refused on a tile a building\'s picture is drawn over, and stands one tile clear of it', () => {
	const blocked = new Uint8Array(W * H);
	footprintBlock(HUT, 10, 10, 0, W, H, blocked);       // body (9,10) (10,10); roof (9,9) (10,9)
	assert.strictEqual(chestAt(blocked, 10, 9), false, 'on the roof tile');
	assert.strictEqual(chestAt(blocked, 9, 9), false, 'on the other roof tile');
	assert.strictEqual(chestAt(blocked, 10, 7), true, 'two rows above the roof');
	assert.strictEqual(chestAt(blocked, 12, 10), true, 'beside the body, not under any picture');
});

test('a building is refused where its picture would cover a placed pickup', () => {
	const blocked = new Uint8Array(W * H);
	footprintBlock(CHEST, 10, 9, 0, W, H, blocked);
	assert.strictEqual(footprintFits(HUT, 10, 10, 0, W, H, blocked, false), false, 'the roof would be over the chest');
	assert.strictEqual(footprintFits(HUT, 10, 13, 0, W, H, blocked, false), true, 'clear of it');
});
