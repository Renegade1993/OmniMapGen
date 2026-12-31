/**
 * makers-scenery.test.js (S752)
 *
 * A planned map's scenery is made of the pieces the makers of the original maps lay on each ground, as often as they lay them (src/biome/makers.json): VCMI's sets leave out 36 percent of what they have on dirt and 21 on grass, so
 * that one picture came again and again. Small things go where no larger tree fits, single trees seldom. The blocked tiles stay the same. No map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layArt, drawStyle, makersStyle, makersSets, kindOf } = require('../src/biome/artpass');
const { setsFor, blockedOffsets } = require('../src/biome/retile');
const { xorshift } = require('../src/wfc/solver');
const MAKERS = require('../src/biome/makers.json');

const W = 60, H = 60, GROUPS = { plant: [22, 12, 16, 13, 9, 28], rock: [43, 21, 17, 12, 5, 2], lake: [37, 17, 19, 8, 9, 10], hill: [26, 16, 20, 18, 10, 10] };
const feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]), full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
// walls with a ragged side, so that there are tiles on which no larger tree fits
const wall = (x, y) => { const a = (x + 6) % 20, b = (y + 6) % 20; return a < 7 + ((y * 7) % 3 === 0 ? 1 : 0) || b < 6 + ((x * 5) % 4 === 0 ? 1 : 0); };
const level = () => { const l = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall(x, y)) l.push({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } }); return l; };
const run = (seed, makers, ground) => { const objects = level(), style = makers ? makersStyle(stream(seed)) : drawStyle(stream(seed), 0); return { was: objects, ...layArt({ W, H, objects, ground: () => ground, line: () => false, setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style, rng: stream(seed + 99), groups: GROUPS, makers, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) }) }; };
const grid = list => { const g = new Uint8Array(W * H); for (const o of list) for (const [x, y] of feet(o)) if (x >= 0 && y >= 0 && x < W && y < H) g[y * W + x] = 1; return [...g].join(''); };

test('the table: every piece is known and blocks something, a map\'s shares make a hundred at most', () => {
	for (const [g, on] of Object.entries(MAKERS.grounds)) for (const a of Object.keys(on)) { const p = MAKERS.pictures[a]; assert.ok(p && p[0] && blockedOffsets(p[2]).length, `${g} ${a}`); assert.ok(!p[2].some(r => /[AT]/.test(r)), a); }
	for (const [g, rows] of Object.entries(MAKERS.shares)) for (const r of rows) assert.ok(r.length === MAKERS.keys.length && r.reduce((a, b) => a + b, 0) <= 103, `${g} ${r}`);
	const s = makersSets('dt'); assert.ok(s.tree.length > 5 && s.tree[0].w >= s.tree[1].w && s.tree.flat().every(p => p.use > 0 && p.use <= 1)); assert.strictEqual(makersSets('zz'), null);
});

test('the blocked tiles stay the same, and the pieces are the ground\'s own of the makers', () => {
	for (const g of ['gr', 'dt', 'sn', 'sa']) for (let seed = 1; seed <= 4; seed++) { const r = run(seed, true, g); assert.strictEqual(grid(r.objects), grid(r.was), `${g} ${seed}`); const odd = r.objects.filter(o => o.template.animation !== 'old' && !MAKERS.grounds[g][o.template.animation]); assert.strictEqual(odd.length, 0, `${g}: ${odd.slice(0, 3).map(o => o.template.animation)}`); }
});

// a tile of the walls on which no larger tree fits: its feet are two rows of two, a tile apart
const TREE = [[[0, 0], [1, 0], [1, -1], [2, -1]], [[0, -1], [1, -1], [1, 0], [2, 0]]], on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && wall(x, y), crumbs = new Set();
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall(x, y) && !TREE.some(s => s.some(([a, b]) => s.every(([i, j]) => on(x - a + i, y - b + j))))) crumbs.add(y * W + x);

test('more different pictures than out of VCMI\'s sets, and fewer single trees where no larger one fits', () => {
	const count = makers => { let kinds = 0, single = 0; for (let seed = 1; seed <= 6; seed++) { const l = run(seed, makers, 'dt').objects; kinds += new Set(l.map(o => o.template.animation)).size / 6; for (const o of l) if (kindOf(o.type) === 'tree') { const f = feet(o); if (f.length === 1 && crumbs.has(f[0][1] * W + f[0][0])) single++; } } return { kinds, single: 100 * single / 6 / crumbs.size }; };
	assert.ok(crumbs.size > 25, `${crumbs.size} such tiles`); const now = count(true), was = count(false); assert.ok(now.kinds > 1.25 * was.kinds, `${now.kinds.toFixed(0)} pictures a map, ${was.kinds.toFixed(0)} before`); assert.ok(now.single < 0.8 * was.single, `a single tree on ${now.single.toFixed(0)} percent of those tiles, on ${was.single.toFixed(0)} before`);
});

test('a snow mountain stands on dirt only beside snow', () => {
	// the left third of the level is snow, the rest dirt
	const objects = level(), ground = c => (c % W < 20 ? 'sn' : 'dt'), snow = /^avlmtsn|^avlsntr|^avlddsn/i; let far = 0, near = 0; assert.strictEqual(MAKERS.near.dt['avlmtsn#'], 'sn');
	for (let seed = 1; seed <= 6; seed++) for (const o of layArt({ W, H, objects, ground, line: () => false, setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style: makersStyle(stream(seed)), rng: stream(seed + 7), groups: GROUPS, makers: true, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) }).objects) if (snow.test(o.template.animation)) { if (feet(o).every(([x]) => x < 24)) near++; else if (feet(o).every(([x]) => x > 28)) far++; }
	assert.ok(near > 20, `${near} snow pieces on the snow and beside it`); assert.strictEqual(far, 0);
});

test('a stump stands on the tile the plan marked at a sawmill, a heap of earth on the two at an ore pit, and nothing else changes places', () => {
	const open = []; for (let y = 2; y < H - 2; y++) for (let x = 3; x < W - 2; x++) if (![-2, -1, 0, 1].some(a => [-1, 0, 1].some(b => wall(x + a, y + b)))) open.push([x, y]);
	for (const g of ['gr', 'dt', 'sn']) for (let seed = 1; seed <= 3; seed++) {
		const [mill, pit] = [open[7 * seed], open[open.length - 9 * seed]], one = (x, y) => ({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } }), objects = [...level(), one(...mill), one(...pit), one(pit[0] - 1, pit[1])], yard = new Map([[mill[1] * W + mill[0], 'stump'], [pit[1] * W + pit[0], 'mound']]);
		const r = layArt({ W, H, objects, ground: () => g, line: () => false, setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, entry: (type, x, y, tpl, subtype) => ({ type, subtype, l: 0, x, y, template: tpl }), style: makersStyle(stream(seed)), rng: stream(seed + 9), groups: GROUPS, makers: { draw: 0, pictures: 36 }, yard });
		const at = (x, y) => r.objects.filter(o => feet(o).some(([a, b]) => a === x && b === y)).map(o => o.type.replace('DUPLICATE', '')); assert.ok(at(...mill).includes('stump'), `${g} ${seed}: ${at(...mill)} at the mill`); assert.ok(at(...pit).includes('mound'), `${g} ${seed}: ${at(...pit)} at the pit`); assert.strictEqual(grid(r.objects), grid(objects));
	}
});

test('small things and trees come in the sizes the makers lay them, not in whatever fits everywhere', () => {
	// shrubs of two and three tiles were 0.65 of the originals' number and tree groups of six tiles and more 2.5 times theirs (41 maps beside their own originals, S752, 2026-12-26)
	const size = p => blockedOffsets(p[2] || p.mask).length, theirs = (g, k, is) => { let a = 0, b = 0; for (const [q, n] of Object.entries(MAKERS.grounds[g])) { const p = MAKERS.pictures[q]; if (kindOf(p[0]) !== k || /stump/.test(p[0])) continue; if (is(size(p))) a += n; b += n; } return a / b; };
	const ours = { plant: [0, 0], rock: [0, 0], tree: [0, 0] }, want = { plant: 0, rock: 0, tree: 0 }, is = { plant: n => n > 1, rock: n => n > 1, tree: n => n >= 6 }; for (const g of ['gr', 'dt', 'rg']) { for (const k in want) want[k] += theirs(g, k, is[k]) / 3; for (let seed = 1; seed <= 8; seed++) for (const o of run(seed, true, g).objects) { const k = kindOf(o.type); if (!ours[k] || o.template.animation === 'old' || /stump/.test(o.type)) continue; const n = feet(o).length; ours[k][1]++; if (is[k](n)) ours[k][0]++; } }
	for (const [k, least, most] of [['plant', 0.8, 1.5], ['rock', 0.8, 1.5], ['tree', 0.4, 1.6]]) { const v = ours[k][0] / ours[k][1] / want[k]; assert.ok(v > least && v < most, `${k}: ${v.toFixed(2)} of the makers' share of the larger ones (${want[k].toFixed(2)}), ${ours[k][1]} pieces`); }
});
