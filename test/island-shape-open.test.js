/**
 * island-shape-open.test.js - the lever Island shape on a map without a template (S811, the lead's control reading of December 28th, 2026: 0, Template and 1.5 gave
 * the same Classic map with Water on Islands). The water plan alone, no map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildWaterPlan, WATER_SHAPES } = require('../src/biome/water');

const W = 108, H = 108, STARTS = [{ x: 8, y: 8 }, { x: 99, y: 99 }, { x: 99, y: 8 }, { x: 8, y: 99 }];
/** The sea mask and its outline length against the land's area (1 is a disc's, higher is more ragged). */
function sea(shape, seed, islandShape) {
	const p = { waterCoverage: 0.55, waterShape: WATER_SHAPES.findIndex(s => s.id === shape) };
	if (islandShape !== undefined) p.islandShape = islandShape;
	const m = buildWaterPlan(W, H, p, STARTS.map(s => ({ ...s })), seed).mask;
	let land = 0, edge = 0;
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!m[y * W + x]) {
		land++;
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && m[v * W + u]) edge++; }
	}
	return { key: Buffer.from(m).toString('base64'), rough: edge * edge / (4 * Math.PI * land) };
}

for (const shape of ['islands', 'archipelago'])
	test(`${shape}: Island shape 0 rounds the islands, 1.5 makes them more ragged, and 1 is the map with the lever untouched`, () => {
		const mean = v => [1, 2, 3, 4, 5].reduce((a, seed) => a + sea(shape, seed, v).rough, 0) / 5;
		for (const seed of [1, 2, 3, 4, 5]) assert.strictEqual(sea(shape, seed, 1).key, sea(shape, seed).key, `seed ${seed}`);
		const [round, plain, ragged] = [mean(0), mean(1), mean(1.5)];
		assert.ok(round < 0.95 * plain, `round ${round.toFixed(1)} against ${plain.toFixed(1)}`);
		assert.ok(ragged > 1.05 * plain, `ragged ${ragged.toFixed(1)} against ${plain.toFixed(1)}`);
	});
