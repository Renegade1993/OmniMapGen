/**
 * peel-joinable.test.js - the pass that takes scenery away to open shut ground (plan.js openSealedByObjects) leaves ground alone that no piece it may take can join: past a lake it stripped a whole part of a land, 129 pieces,
 * and opened nothing (Golems Aplenty 72x72 with lakes, seed 2; S654, the Opus Reviewer, 2026-12-24). Ground shut by scenery is opened as before.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { openSealedByObjects } = require('../src/biome/plan'), { OCCUPIED } = require('../src/biome/content');
const W = 30, H = 20, C = (x, y) => y * W + x, ROCK = { animation: 'AVLrk1g0', mask: ['B'] };

/** Red's town in the west, a wall from edge to edge at x 14 and 15, and in the east twenty single rocks. */
function level(wall) {
	const blocked = new Uint8Array(W * H), water = new Uint8Array(W * H), objects = [];
	const put = (type, x, y, template, options) => { const o = { instanceName: `${type}_${objects.length}`, type, subtype: 'object', l: 0, x, y, template, options }; objects.push(o); return o; };
	const rock = (x, y) => { put('rock', x, y, ROCK); blocked[C(x, y)] |= OCCUPIED; };
	put('randomTown', 6, 10, { animation: 'AVCRAND0', mask: ['VVV', 'VBB', 'BAB'], visitableFrom: ['---', '+-+', '+++'] }, { owner: 'red' });
	for (const [x, y] of [[4, 10], [5, 10], [6, 10], [5, 9], [6, 9]]) blocked[C(x, y)] |= OCCUPIED;
	for (let y = 0; y < H; y++) for (const x of [14, 15]) if (wall === 'water') { water[C(x, y)] = 1; blocked[C(x, y)] |= OCCUPIED; } else rock(x, y);
	for (let k = 0; k < 20; k++) rock(18 + (k % 5) * 2, 3 + ((k / 5) | 0) * 4);
	return { blocked, water, objects };
}
const run = wall => { const L = level(wall), n = openSealedByObjects(L.objects, W, H, 0, L.blocked, [{ x: 5, y: 12 }], null, [], L.water, false, null, false, { filled: true }); return { n, east: L.objects.filter(o => o.type === 'rock' && o.x > 16).length }; };

test('a part past the water keeps its scenery', () => assert.deepStrictEqual(run('water'), { n: 0, east: 20 }));
test('a wall of rocks is opened', () => { const r = run('rocks'); assert.ok(r.n >= 1 && r.n < 30, `${r.n} taken`); });
