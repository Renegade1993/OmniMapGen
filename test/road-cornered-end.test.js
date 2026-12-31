'use strict';
// S281, S944: a road that ends a corner off a mine's door, with the two tiles between built on, goes back to its junction.
const { test } = require('node:test');
const assert = require('node:assert');
const { trimRoadStubs } = require('../src/biome/gateroad');

const W = 16, H = 16, at = (x, y) => y * W + x;
const thing = (type, x, y) => ({ type, x, y, template: { mask: ['A'] } });
const d = [(t, x, y) => [[x, y]], (t, x, y) => (t.body || [[x, y]]), () => [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]];

test('the arm to a door a corner off, built on both ways between, is taken back to the junction', () => {
	// a trunk from a town's door at (2,10) to a gate's door at (14,10), an arm north-west to (8,7): the mine's door is (7,6), its body at (8,6), a mountain at (7,7)
	const roads = new Set();
	for (let x = 2; x <= 14; x++) roads.add(at(x, 10));
	for (const y of [9, 8, 7]) roads.add(at(8, y));
	const mine = thing('mine', 7, 6); mine.template.body = [[7, 6], [8, 6]];
	const plan = { roadCells: roads, objects: [thing('town', 2, 9), thing('subterraneanGate', 14, 9), mine, thing('mountain', 7, 7), thing('randomArtifactMajor', 8, 7)] };
	trimRoadStubs(plan, W, H, 0, ...d);
	for (const y of [9, 8, 7]) assert.ok(!roads.has(at(8, y)), `(8,${y}) still road`);
	assert.ok(roads.has(at(8, 10)) && roads.has(at(2, 10)) && roads.has(at(14, 10)), 'the trunk stays');
});

// the Reviewer, December 31st: a second road that comes to the same door properly was taken away with the cornered one
test('another road to the same door, ending where it can step to it, stays whole', () => {
	const roads = new Set();
	for (let x = 2; x <= 14; x++) roads.add(at(x, 10));
	for (const y of [9, 8, 7]) { roads.add(at(8, y)); roads.add(at(6, y)); }
	const mine = thing('mine', 7, 6); mine.template.body = [[7, 6], [8, 6]];
	const plan = { roadCells: roads, objects: [thing('town', 2, 9), thing('subterraneanGate', 14, 9), mine, thing('mountain', 7, 7), thing('randomArtifactMajor', 8, 7)] };
	trimRoadStubs(plan, W, H, 0, ...d);
	for (const y of [9, 8, 7]) assert.ok(roads.has(at(6, y)), `(6,${y}) was taken`);
	for (const y of [9, 8, 7]) assert.ok(!roads.has(at(8, y)), `(8,${y}) still road`);
});
