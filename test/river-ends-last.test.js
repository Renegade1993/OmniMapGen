'use strict';
/**
 * river-ends-last.test.js - the river ends asked once more on the finished map (S679, S981; biome/riverhide.js with last): a pass after the plan's own
 * had removed the mountain a river ended under, and the end stayed bare. An end beside a mountain or at the map's edge is not touched and the map keeps
 * every byte; an open end is cut back until the river ends where it may, or the river goes.
 */
const test = require('node:test');
const assert = require('node:assert');
const { hideRiverEnds } = require('../src/biome/riverhide');
const { solveRiverTiles } = require('../src/exporter/roads');
const { FLIP_CODES } = require('../src/exporter/vmapWriter');

const W = 20, H = 12;
const rows = tiles => Array.from({ length: H }, (_, y) => Array.from({ length: W }, (__, x) => (tiles.has(`${x},${y}`) ? 'gr0_rw1_' : 'gr0_')));
const mountain = (x, y) => ({ type: 'mountain', x, y, template: { animation: 'm', mask: ['BB', 'BB'] } });
const run = (r, objects, pixels = () => []) => { let s = 7; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647; return hideRiverEnds({ last: true, W, H, rows: r, objects, pixels, solve: solveRiverTiles, flips: FLIP_CODES, rng }); };
// a picture that fills every tile of its mask
const solid = t => t.mask.flatMap((row, i) => [...row].map((k, j) => [-(row.length - 1 - j), -(t.mask.length - 1 - i), new Uint32Array(32).fill(0xffffffff)]));
const river = r => r.flatMap((row, y) => row.map((c, x) => (/rw\d/.test(c) ? `${x},${y}` : null)).filter(Boolean));
const line = (from, to, y) => new Set(Array.from({ length: to - from + 1 }, (_, i) => `${from + i},${y}`));

test('a river from the map edge to a mountain is left as it is, byte for byte', () => {
	const r = rows(line(0, 9, 6)), was = JSON.stringify(r);
	assert.strictEqual(run(r, [mountain(11, 6)]), null);
	assert.strictEqual(JSON.stringify(r), was);
});

test('a river whose far end has lost its mountain, with nothing to run into on the way, goes whole', () => {
	const r = rows(line(0, 9, 6));
	const out = run(r, []);
	assert.ok(out && out.cut > 0);
	assert.deepStrictEqual(river(r), []);
});

// the Reviewer's test of finding 51: beside a picture is no end for a river that has to be cut
test('a mountain that covers nothing and only stands beside tile 8 of ten leaves no stub', () => {
	const r = rows(line(0, 9, 6));
	run(r, [{ type: 'mountain', x: 7, y: 5, template: { animation: 'm', mask: ['B'] } }]);   // beside tiles 7 to 9 of the ten, not beside the far end
	assert.deepStrictEqual(river(r), []);
});

test('a river goes back to where it runs under a mountain, and stops there', () => {
	const r = rows(line(0, 14, 6));
	run(r, [mountain(9, 6)], solid);
	const left = river(r);
	assert.ok(left.includes('0,6') && left.includes('7,6'), String(left));
	assert.ok(!left.includes('12,6') && !left.includes('14,6'), String(left));
});
