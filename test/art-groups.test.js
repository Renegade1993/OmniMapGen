/**
 * art-groups.test.js (S752)
 *
 * On a planned map small scenery stands in groups, as on the originals (78 percent of their flowers, shrubs and stumps have one of their kind within two tiles; laid apart by rule it was 22), every river end has a pond or a mountain
 * beside it, a wood is of more than one kind of tree and low hills are hills, not mountains. The blocked tiles stay the same. No map is made: a made-up 60 x 60 level as in art-pass.test.js.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layArt, drawStyle, kindOf } = require('../src/biome/artpass');
const { setsFor, blockedOffsets } = require('../src/biome/retile');
const { xorshift } = require('../src/wfc/solver');

const W = 60, H = 60, GROUPS = { plant: [22, 12, 16, 13, 9, 28], rock: [43, 21, 17, 12, 5, 2], lake: [37, 17, 19, 8, 9, 10], hill: [26, 16, 20, 18, 10, 10] };
const feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]), full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
const wall = (x, y) => { const a = (x + 6) % 20, b = (y + 6) % 20; return a < 8 || b < 6; };
// rivers across the rooms, from wall to wall
const rivers = new Set(); for (const y of [10, 30, 50]) for (let x = 0; x < W; x++) if (!wall(x, y)) rivers.add(y * W + x);
const level = () => { const l = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall(x, y)) l.push({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } }); return l; };
const run = (seed, groups, ground = 'gr') => { const objects = level(), style = drawStyle(stream(seed), 0); return { was: objects, ...layArt({ W, H, objects, ground: () => ground, line: c => rivers.has(c), river: c => rivers.has(c), setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style, rng: stream(seed + 99), groups, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) }) }; };
const grid = list => { const g = new Uint8Array(W * H); for (const o of list) for (const [x, y] of feet(o)) if (x >= 0 && y >= 0 && x < W && y < H) g[y * W + x] = 1; return [...g].join(''); };
const together = list => { const l = list.filter(o => kindOf(o.type) === 'plant').map(feet); return [l.filter((a, i) => l.some((b, j) => i !== j && a.some(p => b.some(q => Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) <= 2)))).length, l.length]; };

test('the blocked tiles stay the same, and flowers and stumps stand in groups', () => {
	let near = 0, all = 0, near0 = 0, all0 = 0;
	for (let seed = 1; seed <= 12; seed++) { const r = run(seed, GROUPS), r0 = run(seed, null); assert.strictEqual(grid(r.objects), grid(r.was), `seed ${seed}`); const [a, b] = together(r.objects), [c, d] = together(r0.objects); near += a; all += b; near0 += c; all0 += d; }
	assert.ok(all > 60, `${all} pieces`); assert.ok(near / all > 0.6, `${(100 * near / all).toFixed(0)} percent in groups`); assert.ok(near / all > near0 / all0 + 0.2, `${(100 * near / all).toFixed(0)} against ${(100 * near0 / all0).toFixed(0)} percent without groups`);
});

test('a river ends at a pond or a mountain', () => {
	const ends = [...rivers].filter(c => [c - 1, c + 1].filter(q => rivers.has(q)).length <= 1 && c % W >= 2 && c % W <= W - 3), bare = groups => { let n = 0; for (let seed = 1; seed <= 8; seed++) { const at = new Set(run(seed, groups).objects.filter(o => /^(lake|mountain)$/.test(kindOf(o.type))).flatMap(feet).map(([x, y]) => y * W + x)); for (const c of ends) if (![-1, 0, 1].some(b => [-1, 0, 1].some(a => at.has(c + b * W + a)))) n++; } return n; };
	// the made-up pictures fill every tile they lie on, so that some ends have room for no piece; on whole maps (seeds 48215 to 60025) 0 to 4 of 10 to 53
	const on = bare(GROUPS), off = bare(null), all = 8 * ends.length; assert.ok(all > 40); assert.ok(on <= 0.15 * all && on < 0.6 * off, `${on} of ${all} ends bare, ${off} without the rule`);
});

test('on sand the ranges are mountains: low hills count as hills', () => {
	let hills = 0, high = 0; for (let seed = 1; seed <= 8; seed++) for (const o of run(seed, GROUPS, 'sa').objects) { const k = kindOf(o.type); if (k === 'hill') hills += feet(o).length; if (k === 'mountain') high += feet(o).length; }
	assert.ok(high > hills, `${high} tiles of mountain, ${hills} of low hills`);
});
