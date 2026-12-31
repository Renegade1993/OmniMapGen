'use strict';
// S956: a river tile the hiding pass lays away from every kept tile still names a water the game knows.
const { test } = require('node:test');
const assert = require('node:assert');

const shape = require('../src/biome/rivershape');
const W = 10, H = 10, at = (x, y) => y * W + x;
const moved = [at(6, 6), at(7, 6), at(8, 6)];
shape.hideEnds = () => ({ river: new Set(moved), on: 0, back: 0, gone: 0 });
shape.coverOf = () => ({ under: () => 0 });
const { hideRiverEnds } = require('../src/biome/riverhide');
const { solveRiverTiles } = require('../src/exporter/roads');

test('a new stretch that touches no kept tile takes the nearest river\'s water', () => {
	const rows = Array.from({ length: H }, () => Array(W).fill('sb1_'));
	for (const x of [1, 2, 3]) rows[1][x] = 'sb1_lr1_';
	hideRiverEnds({ W, H, rows, objects: [], pixels: () => null, solve: solveRiverTiles, flips: ['_', '-', '|', '+'], rng: () => 0.5 });
	for (const c of moved) assert.match(rows[(c / W) | 0][c % W], /^sb1_lr\d+[_|+-]$/);
	for (const x of [1, 2, 3]) assert.strictEqual(rows[1][x], 'sb1_');
});
