/**
 * gate-shared-ground.test.js - S684 (the player: starts and roads as stock's): a gate between two levels stands on ground both its zones share, as far as can be from everything placed on either level, as the
 * engine picks it (ConnectionsPlacer::selfSideIndirectConnection). It was held nearest the mean of the zones it links, before the zones below were drawn: 25 steps from the doorway a start comes through
 * against the engine's 37 on Coldshadow 200. plan.js sharedGateGround alone; no map is generated.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { sharedGateGround } = require('../src/biome/plan');

const W = 60, H = 60, at = (x, y) => y * W + x, grid = f => Int32Array.from({ length: W * H }, (_, c) => f(c % W, (c / W) | 0));
// above: zone 0 the left half, zone 1 the right; below: zone 0 the top, zone 1 the bottom
const zone = grid(x => (x < 30 ? 0 : 1)), below = grid((x, y) => (y < 30 ? 0 : 1)), town = { neutralTowns: { towns: 1 } };

test('every cell offered lies in the zone above and has its lower half in the zone below', () => {
	const cells = sharedGateGround({ zone, below, zonesBelow: [{}, {}], W, H })(0, 1, [[5, 5]], []);
	assert.ok(cells.length > 300, String(cells.length));
	for (const c of cells) assert.ok(c % W < 30 && ((c / W) | 0) >= 30, `(${c % W},${(c / W) | 0})`);
});

test('the best cell is the farthest from the towns, stacks and gates of both levels', () => {
	const of = (zonesBelow, above, held) => { const [c] = sharedGateGround({ zone, below, zonesBelow, W, H })(0, 1, above, held); return [c % W, (c / W) | 0]; };
	// one thing above, in the upper left: the lower right of the shared ground (x 0 to 29, y 30 to 59)
	const [x, y] = of([{}, {}], [[0, 30]], []);
	assert.ok(x >= 25 && y >= 55, `(${x},${y})`);
	// the zone below has a town, which goes to its middle (30, 44): the gate keeps off that side
	const [x2, y2] = of([{}, town], [[0, 30]], []);
	assert.ok(Math.hypot(x2 - 30, y2 - 44) > Math.hypot(x - 30, y - 44) || y2 >= 55, `(${x2},${y2})`);
	assert.ok(Math.hypot(x2 - 30, y2 - 44) >= 14, `(${x2},${y2}) stands beside the town below`);
	// a gate held already stands on both levels: the next one goes elsewhere
	const [x3, y3] = of([{}, {}], [[0, 30], [x, y]], [{ x, y }]);
	assert.ok(Math.hypot(x3 - x, y3 - y) >= 15, `(${x3},${y3}) beside (${x},${y})`);
});

test('nothing within 3 tiles of an object, and no cell where the two zones share no ground', () => {
	const ground = sharedGateGround({ zone, below, zonesBelow: [{}, {}], W, H });
	for (const c of ground(0, 1, [[10, 40]], [])) assert.ok(Math.hypot(c % W - 10, ((c / W) | 0) - 40) >= 3);
	assert.deepStrictEqual(sharedGateGround({ zone, below: grid(() => 0), zonesBelow: [{}, {}], W, H })(0, 1, [], []), []);
});
