/**
 * last-ways.test.js (S752)
 *
 * The step that closes the side of a guarded artifact took the last way into a mystical garden beside it (72x72, four players, seed 1327941889 with the player's mods, 2026-12-25). lastWays (biome/niches.js) says which tile a building cannot lose.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { lastWays } = require('../src/biome/niches');

test('the last open tile before a door, and only that one', () => {
	const shut = new Set([10, 12]), last = lastWays([[10, 11, 12], [11, 20], [30, 31]], c => !shut.has(c));
	assert.strictEqual(last(11), true, 'the first building has no other'); assert.strictEqual(last(20), false, 'the second still has 11'); assert.strictEqual(last(30), false); assert.strictEqual(last(99), false, 'no door there');
	// asked anew after every tile that is closed
	shut.add(20); assert.strictEqual(lastWays([[11, 20]], c => !shut.has(c))(11), true); shut.add(30); assert.strictEqual(last(31), true);
});
