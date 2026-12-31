/**
 * road-before-town.test.js - on a template a road may run past a town along the row before its gate (S295, S824). That row was priced as wall, so no road took it: 8 percent of the tiles that touch a town had road on
 * Headquarters, VCMI's maps 35. No map is made: one zone, a town, a doorway to each side of it on the front row's height.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { planRoads } = require('../src/biome/roadplan');
const W = 44, H = 44, at = (x, y) => y * W + x, gx = 22, gy = 22;

function lay(seed, template) {
	const zone = new Int32Array(W * H), blocked = new Uint8Array(W * H);
	for (let y = gy - 2; y <= gy; y++) for (let x = gx - 2; x <= gx + 2; x++) blocked[at(x, y)] = 1;
	const plan = { zone, p: { seed, ...(template ? { zonePlan: { connections: [] } } : {}) }, roadCells: new Set(), openings: [{ kind: 'openRoad', hole: [at(2, gy + 1)] }, { kind: 'openRoad', hole: [at(41, gy + 1)] }] };
	planRoads({ plan, towns: [{ l: 0, gates: [[gx, gy]] }], W, H, blocked, l: 0, approach: () => [at(gx, gy + 1)] });
	for (const x of [2, gx, 41]) assert.ok(plan.roadCells.has(at(x, gy + 1)), `seed ${seed}: no road at ${x},${gy + 1}`);
	// the road on the row before the gate beside the walls, the tile straight out of the gate left out
	return [-3, -2, -1, 1, 2, 3].filter(d => plan.roadCells.has(at(gx + d, gy + 1))).length;
}

test('a template road runs past a town on the row before its gate', () => {
	let n = 0; for (let seed = 1; seed <= 10; seed++) n += lay(seed, true);
	assert.ok(n >= 20, `${n} tiles of road on the front row over ten draws`);
});

test('the free layout keeps that row clear, as before (S727)', () => {
	let n = 0; for (let seed = 1; seed <= 10; seed++) n += lay(seed, false);
	assert.ok(n <= 10, `${n} tiles of road on the front row over ten draws`);
});
