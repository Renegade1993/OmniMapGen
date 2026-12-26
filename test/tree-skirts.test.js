/**
 * tree-skirts.test.js - in Classic's scenery mountains take the inside of a clump and trees grow round them, and no wood is an orchard of single trees (src/biome/artpass.js; S727). No map is made: a made-up 60 x 60 level
 * of one ground with large blocked fields, laid anew under many seeds. The numbers of the originals (90 maps): beside open ground 28 percent mountain, two tiles in 53, three 62; a tree at 58 percent of the mountains' rim.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { layArt, drawStyle, kindOf, WOODS } = require('../src/biome/artpass'), { setsFor, blockedOffsets } = require('../src/biome/retile'), { xorshift } = require('../src/wfc/solver');
const W = 60, H = 60, feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]), full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
/** Fields of 12 by 12 blocked tiles with ways of three tiles between them. */
const wall = (x, y) => x % 15 < 12 && y % 15 < 12, depth = (x, y) => Math.min(x % 15, 11 - x % 15, y % 15, 11 - y % 15) + 1;
const run = (seed, ground, more = {}) => {
	const objects = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wall(x, y)) objects.push({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } });
	const rng = stream(seed), r = layArt({ W, H, objects, ground: () => ground, line: () => false, setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style: drawStyle(rng, 0), rng, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }), ...more });
	const kind = new Array(W * H).fill(''), row = new Int32Array(W * H).fill(-1); for (const o of r.objects) for (const [x, y] of feet(o)) if (o.y > row[y * W + x]) { row[y * W + x] = o.y; kind[y * W + x] = kindOf(o.type); }
	return { objects: r.objects, kind };
};
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

test('mountains lie inside a clump, trees at its edge and round the mountains', () => {
	const by = [0, 0, 0, 0].map(() => [0, 0]); let rim = 0, tree = 0;
	for (const s of SEEDS) {
		const { kind } = run(s, 'gr');
		for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
			if (!wall(x, y)) continue; const d = Math.min(3, depth(x, y)), k = kind[y * W + x], north = y % 15 < 2; if (!north) by[d][1]++; if (k !== 'mountain') continue; if (!north) by[d][0]++;   // north: every picture here is solid, so no tree fits along a field's upper edge, and a mountain is all that may stand there
			let other = false, t = false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = kind[(y + dy) * W + x + dx]; if (q !== 'mountain') other = true; if (q === 'tree') t = true; } if (other) { rim++; if (t) tree++; }
		}
	}
	const share = by.map(([a, b]) => 100 * a / b); assert.ok(share[3] > share[1] + 15, `mountain ${share.slice(1).map(v => v.toFixed(0)).join(', ')} percent one, two, three tiles in`);
	assert.ok(100 * tree / rim >= 50, `a tree at ${(100 * tree / rim).toFixed(0)} percent of the mountains' rim`);
});

test('a set of single trees leads no wood', () => {
	let single = 0, trees = 0; const three = new Set(setsFor('dt').tree.filter(s => s.templates.every(t => blockedOffsets(t.mask).length < 4)).flatMap(s => s.templates.map(t => t.animation)));
	assert.ok(three.size, 'dirt has such a set');
	for (const s of SEEDS) for (const o of run(s, 'dt').objects) if (kindOf(o.type) === 'tree') { trees++; if (three.has(o.template.animation)) single++; }
	assert.ok(100 * single / trees < 12, `${(100 * single / trees).toFixed(0)} percent of the tree pieces on dirt (originals 5)`);
});

test('a map has no more mountains than it drew, and its woods are woods, not single groves (S727, December 24th: 4 to 11 points over, a tree in a wood of 6 tiles)', () => {
	// pictures of the foot row alone: every piece fits everywhere, so the shares are the pass's own doing; what is seen is counted, so a picture over another adds a few points to both
	const none = { pixels: t => pixels(t).map(([x, y]) => [x, y, full]).filter(([, y]) => y === 0) }, sizes = kind => { const seen = new Set(), out = []; for (let c = 0; c < W * H; c++) { if (kind[c] !== 'tree' || seen.has(c)) continue; const q = [c]; seen.add(c); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, n = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && kind[n] === 'tree' && !seen.has(n)) { seen.add(n); q.push(n); } } for (const _ of q) out.push(q.length); } return out.sort((a, b) => a - b); };
	let over = 0, was = 0; const wood = [], first = []; for (const s of SEEDS) {
		const { kind } = run(s, 'gr', none), all = kind.filter(Boolean).length, drawn = drawStyle(stream(s), 0).shares('gr'), sum = Object.values(drawn).reduce((a, b) => a + b, 0);
		over += 100 * kind.filter(k => k === 'mountain').length / all - 100 * drawn.mountain / sum; const old = run(s, 'gr', { ...none, deal: null }).kind; was += 100 * old.filter(k => k === 'mountain').length / all - 100 * drawn.mountain / sum; wood.push(...sizes(kind)); first.push(...sizes(old));
	}
	assert.ok(over / SEEDS.length < 8 && over < was - 2 * SEEDS.length, `${(over / SEEDS.length).toFixed(1)} points over the share drawn, before ${(was / SEEDS.length).toFixed(1)}`); const m = a => a.sort((x, y) => x - y)[a.length >> 1];
	assert.ok(m(wood) >= 12 && m(wood) > m(first), `a tree stands in a wood of ${m(wood)} tiles, before ${m(first)}`); assert.ok(WOODS.gap >= 4);
});
