/**
 * art-pass.test.js - Classic's scenery laid as hand-made maps lay it (src/biome/artpass.js; S480, S483). No map is made: a made-up 60 x 60 level of grass and snow
 * with walls, chests, a road and a building, laid anew under many seeds. What is asked: the blocked tiles stay the same, the pictures on a tile reach what the map drew,
 * the kinds follow the drawn row, nothing a player needs to see goes under a picture, the maps differ, and a map drawn toward Nostalgia takes a Nostalgia row.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layArt, drawStyle, kindOf } = require('../src/biome/artpass');
const { setsFor, blockedOffsets } = require('../src/biome/retile');
const { xorshift } = require('../src/wfc/solver');
const STYLES = require('../src/biome/artstyles.json');

const W = 60, H = 60;
const feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]);
const visits = o => { const out = []; o.template.mask.forEach((r, i) => [...r].forEach((k, j) => { if (/[AT]/.test(k)) out.push([o.x - (r.length - 1 - j), o.y - (o.template.mask.length - 1 - i)]); })); return out; };
// a picture here is its mask: every V, B or A tile full
const full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };

/** Walls four tiles thick in a grid of rooms, chests in the rooms with a one-tile piece beside each, a road through the middle, one building. */
function level() {
	const objects = [], wall = (x, y) => { const a = (x + 6) % 20, b = (y + 6) % 20; return (a < 5 || b < 5) && !(y >= 28 && y <= 32) && !(x >= 28 && x <= 32); };
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall(x, y)) objects.push({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } });
	for (let y = 12; y < 28; y += 5) for (let x = 12; x < 28; x += 5) if (!wall(x, y)) {
		objects.push({ type: 'treasureChest', l: 0, x, y, template: { animation: 'chest', mask: ['A'] } });
		if (!wall(x + 1, y)) objects.push({ type: 'rock', l: 0, x: x + 1, y, template: { animation: 'old', mask: ['B'] } });
	}
	objects.push({ type: 'school', l: 0, x: 40, y: 30, template: { animation: 'school', mask: ['VVV', 'BBB', 'BAB'] } });
	return objects;
}
const ground = c => (c % W < 36 ? 'gr' : 'sn'), line = c => ((c / W) | 0) === 30;
const run = (seed, feel = 0, extra = {}, pix = pixels) => {
	const rng = stream(seed), style = { ...drawStyle(rng, feel), ...extra }, objects = level();
	const r = layArt({ W, H, objects, ground, line, setsOf: setsFor, isScenery: o => /crater|rock/.test(o.type) && !visits(o).length, blocks: feet, visits, pixels: pix, style, rng, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) });
	return { ...r, style, was: objects };
};
const grid = list => { const g = new Uint8Array(W * H); for (const o of list) for (const [x, y] of feet(o)) if (x >= 0 && y >= 0 && x < W && y < H) g[y * W + x] = 1; return [...g].join(''); };

test('the blocked tiles are the same, and everything that is not scenery is where it was', () => {
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed);
		assert.strictEqual(grid(r.objects), grid(r.was), `seed ${seed}`);
		for (const o of r.was) if (/Chest|school/.test(o.type)) assert.ok(r.objects.includes(o), `seed ${seed}: ${o.type} (${o.x},${o.y})`);
	}
});

const LAYERS = require('../src/biome/artstyles.json').originals.layers;
test('the pictures on a tile come near what the map drew from the originals', () => {
	const off = [];
	// 36 seeds: twelve moved the median by 0.18 (0.54 on seeds 1 to 12, 0.36 on 60)
	for (let seed = 1; seed <= 36; seed++) { const r = run(seed); off.push(r.stats.layers - r.style.layers); assert.ok(LAYERS.includes(r.style.layers), `drawn ${r.style.layers}, no original has it`); }
	off.sort((a, b) => a - b);
	assert.ok(off[18] > -0.35 && off[18] < 0.5, `off by ${off.map(v => v.toFixed(2)).join(' ')}`);
});

test('the kinds follow the drawn row: trees and mountains lead, lakes and craters are few on grass', () => {
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed), n = {}; let all = 0;
		for (const o of r.objects) if (!r.was.includes(o) && ground(o.y * W + o.x) === 'gr') { const k = kindOf(o.type); n[k] = (n[k] || 0) + feet(o).length; all += feet(o).length; }
		const want = r.style.shares('gr');
		assert.ok(100 * (n.lake || 0) / all <= want.lake + 10, `seed ${seed}: lakes ${(100 * (n.lake || 0) / all).toFixed(0)}, drawn ${want.lake}`);
		assert.ok((n.tree || 0) + (n.mountain || 0) > all / 2, `seed ${seed}: trees ${n.tree}, mountains ${n.mountain} of ${all}`);
	}
});

test('no picture lies over a chest, the road or the ground before a building where a hero stands', () => {
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed), chest = new Set(r.was.filter(o => o.type === 'treasureChest').map(o => o.y * W + o.x)), wall = new Set(); for (const o of r.was) for (const [x, y] of feet(o)) wall.add(y * W + x);
		for (const o of r.objects) if (!r.was.includes(o)) for (const [dx, dy] of pixels(o.template)) {
			const x = o.x + dx, y = o.y + dy, c = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || y >= o.y || wall.has(c)) continue;
			assert.ok(!chest.has(c), `seed ${seed}: ${o.type} (${o.x},${o.y}) over the chest (${x},${y})`);
			assert.ok(!(line(c) || (y === 31 && x >= 38 && x <= 40)), `seed ${seed}: ${o.type} (${o.x},${o.y}) over (${x},${y})`);
		}
	}
});

test('maps differ from each other as the originals do, and the feel is the chance of a Nostalgia row', () => {
	const trees = [], from = { o: 0, n: 0 };
	for (let seed = 1; seed <= 200; seed++) { const s = drawStyle(stream(seed), 0); trees.push(s.shares('gr').tree); assert.strictEqual(s.from, 'the originals'); if (drawStyle(stream(seed), 0.5).from === 'Nostalgia') from.n++; else from.o++; }
	trees.sort((a, b) => a - b);
	assert.ok(trees[180] - trees[20] >= 25, `trees on grass ${trees[20]} to ${trees[180]}`);
	assert.ok(from.n > 70 && from.n < 130, JSON.stringify(from));
	const n = drawStyle(stream(3), 1); assert.strictEqual(n.from, 'Nostalgia'); assert.ok(n.layers >= STYLES.originals.layers[0], 'the pictures on a tile are the originals\' on every map');
	const other = drawStyle(stream(3), 0).shares('zz'); assert.ok(Object.values(other).reduce((a, b) => a + b, 0) >= 95, 'a ground with no row of its own takes one from the others');
});

test('no blocked tile looks like open ground: small pieces with hardly any picture are passed over, and what is left is covered', () => {
	const faint = new Uint32Array(32); faint.fill(0xff, 24);   // 64 of 1,024 pixels, on every small piece whose name ends in an odd sign
	const thinPix = t => pixels(t).map(([dx, dy, rows]) => [dx, dy, blockedOffsets(t.mask).length <= 2 && t.animation.charCodeAt(t.animation.length - 1) % 2 ? faint : rows]);
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed, 0, {}, thinPix), show = new Set(), wall = new Set();
		for (const o of r.objects) { if (/Chest|school/.test(o.type)) continue; for (const [dx, dy, rows] of thinPix(o.template)) if (rows === full) show.add((o.y + dy) * W + o.x + dx); for (const [x, y] of feet(o)) if (x >= 0 && y >= 0 && x < W && y < H) wall.add(y * W + x); }
		const bare = [...wall].filter(c => !show.has(c)).length;
		assert.ok(bare <= wall.size * 0.005, `seed ${seed}: ${bare} of ${wall.size} blocked tiles look open`);
	}
});

test('a mod\'s ground that names no sets is laid with its loose pieces, one set to a type', () => {
	const { registerTerrainDecor, clearTerrainDecor } = require('../src/biome/decor'), { setsOrPieces } = require('../src/biome/retile');
	const piece = (type, animation, ...mask) => ({ type, animation, mask, weight: 1 });
	registerTerrainDecor('zq', { clusters: [piece('mountain', 'zqMount', 'VVV', 'BBB'), piece('pineTrees', 'zqPine1', 'VV', 'BB'), piece('pineTrees', 'zqPine2', 'V', 'B')], single: [piece('rock', 'zqRock', 'B')] });
	try {
		assert.deepStrictEqual(Object.keys(setsOrPieces('zq')).sort(), ['mountain', 'pineTrees', 'rock']);
		assert.strictEqual(setsOrPieces('zq').pineTrees[0].templates.length, 2);
		assert.strictEqual(setsOrPieces('gr'), setsFor('gr'));
		assert.strictEqual(setsOrPieces('zz'), null);
		const rng = stream(4), objects = level(), r = layArt({ W, H, objects, ground: () => 'zq', line, setsOf: setsOrPieces, isScenery: o => /crater|rock/.test(o.type) && !visits(o).length, blocks: feet, visits, pixels, style: drawStyle(rng, 0), rng, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) });
		assert.ok(!r.objects.some(o => o.template.animation === 'old'), 'the old pieces are gone'); assert.strictEqual(grid(r.objects), grid(objects));
	} finally { clearTerrainDecor(); }
});

test('animals a mod adds to a ground where the game has no such pieces are a few among its stones (S744)', () => {
	const { registerModSet, clearModSets, setsOrPieces } = require('../src/biome/retile'); clearModSets(); let pigs = 0, stones = 0;
	registerModSet('gr', 'animal', { name: 'fixture:farm', factions: [], templates: ['fxPig', 'fxHen', 'fxCock'].map(a => ({ type: 'pig', animation: a, mask: ['B'] })) });
	try {
		for (let seed = 1; seed <= 12; seed++) {
			const rng = stream(seed), r = layArt({ W, H, objects: level(), ground: () => 'gr', line, setsOf: setsOrPieces, isScenery: o => /crater|rock/.test(o.type) && !visits(o).length, blocks: feet, visits, pixels, style: { from: 'test', wooded: 0, layers: 2.5, shares: () => ({ tree: 30, dead: 0, mountain: 30, lake: 0, hill: 0, rock: 10, plant: 0, other: 30 }) }, rng, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) });
			for (const o of r.objects) if (/^fx/.test(o.template.animation)) pigs++; else if (/rock|outcropping|mound|boulder/i.test(o.type)) stones++;
		}
	} finally { clearModSets(); }
	assert.ok(stones > 10 && pigs * 2 < stones, `${pigs} animals, ${stones} stones`);
});

test('a mountain kept at a river\'s end wears the ground it stands on (S746)', () => {
	const dirt = setsFor('dt').mountain.flatMap(s => s.templates), snow = new Set(setsFor('sn').mountain.flatMap(s => s.templates.map(t => t.animation))), t = dirt.find(q => !snow.has(q.animation) && q.mask.join('').replace(/[^B]/g, '').length >= 4), rng = stream(3);
	const at = [12, 12], end = { type: 'mountain', subtype: 'object', l: 0, x: at[0], y: at[1], template: { animation: t.animation, mask: t.mask } }, on = feet(end)[0], river = c => c === on[1] * W + on[0];
	const far = level().filter(o => visits(o).length && Math.max(Math.abs(o.x - 12), Math.abs(o.y - 12)) > 6), r = layArt({ W, H, objects: [...far, end], ground: () => 'sn', line: river, river, setsOf: setsFor, isScenery: o => !visits(o).length, blocks: feet, visits, pixels, style: drawStyle(rng, 0), rng, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) });
	const kept = r.objects.filter(o => !visits(o).length && o.type !== 'rock'), all = new Set(setsFor('sn') && Object.values(setsFor('sn')).flat().flatMap(s => s.templates.map(t => t.animation))); assert.ok(kept.length); for (const o of r.objects) if (!visits(o).length && o.template.animation !== 'old') assert.ok(all.has(o.template.animation), `${o.template.animation} on snow`);
	 const now = new Set(r.objects.flatMap(o => feet(o).map(String))); for (const f of feet(end)) assert.ok(now.has(String(f)), `${f} open`);
});
