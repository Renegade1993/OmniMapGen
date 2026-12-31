/** river-hide.test.js - every end of a river lies under the picture of a mountain or a lake (biome/riverhide.js; S780, S829). On drawn ground, no map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { hideRiverEnds } = require('../src/biome/riverhide'), { solveRiverTiles } = require('../src/exporter/roads'), { tileLayers } = require('../src/rulecheck/sight');
const W = 40, H = 30, FLIPS = ['_', '-', '|', '+'], FULL = new Array(32).fill(0xffffffff), at = (x, y) => y * W + x;
const draw = s => () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// a mountain four tiles wide and three high, its foot row blocked; its picture covers all of it
const hill = (x, y) => ({ type: 'mountain', subtype: 'object', l: 0, x, y, template: { animation: 'hill', mask: ['VVVV', 'VVVV', 'BBBB'] } }), chest = (x, y) => ({ type: 'treasureChest', subtype: 'treasureChest', l: 0, x, y, template: { animation: 'chest', mask: ['VA'] } });
const pixels = t => (t.animation === 'hill' ? [0, 1, 2].flatMap(j => [0, 1, 2, 3].map(i => [i - 3, j - 2, FULL])) : []);
const land = (river, { road = [], ground = () => 'dt' } = {}) => { const art = solveRiverTiles(new Set(river), W, H, draw(1)); return Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => { const w = art.get(at(x, y)); return `${ground(x, y)}24_${road.includes(at(x, y)) ? 'pc3_' : ''}${w ? `rw${w.dir}${FLIPS[w.flip]}` : ''}`; })); };
const kind = (rows, c) => tileLayers(rows[(c / W) | 0][c % W]).find(k => k[0] === 'r'), water = rows => rows.flatMap((r, y) => r.map((s, x) => (kind(rows, at(x, y)) ? at(x, y) : -1))).filter(c => c >= 0), ends = l => { const R = new Set(l); return l.filter(c => [c - 1, c + 1, c - W, c + W].filter(q => R.has(q)).length < 2); };
const across = (y, a, b) => Array.from({ length: b - a + 1 }, (_, i) => at(a + i, y)), under = (c, ...hills) => hills.some(o => c % W >= o.x - 3 && c % W <= o.x && ((c / W) | 0) >= o.y - 2 && ((c / W) | 0) <= o.y);

test('a river that stops in front of two mountains goes in under both, and nothing else of the map changes', () => {
	const west = hill(8, 14), east = hill(33, 14), old = across(13, 9, 29), rows = land(old), was = rows.map(r => r.slice()), r = hideRiverEnds({ W, H, rows, objects: [west, east], pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) });
	const now = water(rows), e = ends(now); assert.deepStrictEqual([r.ends, r.hidden, r.open], [2, [0, 2], 0]); assert.strictEqual(e.length, 2); assert.ok(e.every(c => under(c, west, east)), `ends at ${e.map(c => `${c % W},${(c / W) | 0}`).join(' ')}`);
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!now.includes(at(x, y)) && !old.includes(at(x, y))) assert.strictEqual(rows[y][x], was[y][x]);
});

test('an end in the open with a mountain out of reach goes back or the river goes; new water keeps off loot, roads and castles and is of the river\'s own kind', () => {
	const west = hill(8, 14), one = land(across(13, 5, 9)); hideRiverEnds({ W, H, rows: one, objects: [hill(38, 28)], pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) }); assert.deepStrictEqual(water(one), [], 'a short river that ends at nothing stays');
	// the way straight on is taken by a chest, a road lies above it, and the ground turns to snow before the mountain
	const east = hill(34, 14), road = across(8, 20, 39), rows = land(across(13, 9, 25), { road, ground: x => (x > 27 ? 'sn' : 'dt') }), shut = new Set(across(14, 26, 30)), r = hideRiverEnds({ W, H, rows, objects: [west, east, chest(28, 13)], shut: c => shut.has(c), pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) }), now = water(rows);
	assert.strictEqual(r.open, 0, JSON.stringify(r)); assert.ok(now.length > 17 && !now.includes(at(28, 13)) && now.every(c => !shut.has(c)), 'over the chest or behind the castle'); assert.ok(now.every(c => ((c / W) | 0) > 10), 'beside the road');
	assert.ok(now.some(c => c % W > 27) && now.every(c => kind(rows, c) === 'rw'), 'the water changes with the ground'); assert.ok(rows[8][25].includes('pc3_') && rows[13][30].startsWith('sn24_'), 'the road or the ground is lost');
});

test('an end at the map\'s edge, a mill\'s pool and a river at the sea stay as they are', () => {
	const west = hill(8, 14), rows = land(across(13, 9, 39)), r = hideRiverEnds({ W, H, rows, objects: [west], pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) }); assert.strictEqual(r.open, 0); assert.ok(water(rows).includes(at(39, 13)));
	const coast = land(across(13, 9, 30), { ground: x => (x > 30 ? 'wt' : 'dt') }); hideRiverEnds({ W, H, rows: coast, objects: [west], pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) }); assert.ok(water(coast).includes(at(30, 13)));
	assert.strictEqual(hideRiverEnds({ W, H, rows: land([]), objects: [west], pixels, solve: solveRiverTiles, flips: FLIPS, rng: draw(3) }), null);
});
