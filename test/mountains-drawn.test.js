/**
 * mountains-drawn.test.js (S773)
 *
 * A planned map has the mountains of the original it drew (the player, December 25th, 2026: "alot less mountains in ours is about all i see at the moment"): their share of the scenery, as many of them in large pieces, and those pieces laid as
 * the makers lay them: side by side, across the border of two grounds, over the edge of the map. The blocked tiles stay the same. No map is made: one level of thick woods on two grounds, laid with the numbers of two originals.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layArt, makersStyle, kindOf } = require('../src/biome/artpass');
const { setsFor, blockedOffsets } = require('../src/biome/retile');
const { characterOf } = require('../src/biome/bodies');
const { xorshift } = require('../src/wfc/solver');

const W = 60, H = 60, GROUPS = { plant: [22, 12, 16, 13, 9, 28], rock: [43, 21, 17, 12, 5, 2], lake: [37, 17, 19, 8, 9, 10], hill: [26, 16, 20, 18, 10, 10] };
const feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]), inMap = ([x, y]) => x >= 0 && y >= 0 && x < W && y < H, full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
// woods eleven tiles wide along the rim and through the middle, clearings between them; grass on the left, dirt on the right with a wavy border
const wood = (x, y) => (x + 5) % 25 < 11 + ((y * 7) % 5 < 2 ? 1 : 0) || (y + 5) % 25 < 11 + ((x * 5) % 6 < 2 ? 1 : 0), ground = c => (c % W + 3 * Math.sin(((c / W) | 0) / 4) < 30 ? 'gr' : 'dt');
const level = () => { const l = []; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (wood(x, y)) l.push({ type: 'crater', l: 0, x, y, template: { animation: 'old', mask: ['B'] } }); return l; };
const lay = (seed, makers) => { const objects = level(); return { was: objects, now: layArt({ W, H, objects, ground, line: () => false, setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style: makersStyle(stream(seed), makers), rng: stream(seed + 99), groups: GROUPS, makers, entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) }).objects }; };
const grid = list => { const g = new Uint8Array(W * H); for (const o of list) for (const [x, y] of feet(o).filter(inMap)) g[y * W + x] = 1; return [...g].join(''); };
const read = list => {
	const all = new Set(), rock = new Set(), big = new Set(), r = { feet: 0, large: 0, pieces: 0, across: 0, over: 0, most: 0 };
	for (const o of list) { const f = feet(o), at = f.filter(inMap).map(([x, y]) => y * W + x); for (const c of at) all.add(c); if (f.length > at.length) { r.over++; r.most = Math.max(r.most, (f.length - at.length) / f.length); } if (kindOf(o.type.replace('DUPLICATE', '')) !== 'mountain') continue;
		r.feet += f.length; for (const c of at) rock.add(c); if (f.length < 8) continue; r.large += f.length; r.pieces++; for (const c of at) big.add(c); if (new Set(at.map(ground)).size > 1) r.across++; r.inside = (r.inside || 0) + at.length; }
	return { ...r, share: 100 * rock.size / all.size, largeOf: 100 * r.large / Math.max(1, r.feet), pile: (r.inside || 0) / Math.max(1, big.size) };
};
const named = of => characterOf(require('../src/biome/characters.json').names.indexOf(of)), MANY = named('Dwarven_Tunnels'), FEW = named('War_of_the_Mighty'), many = [1, 2, 3, 4].map(s => lay(s, MANY)), few = [1, 2, 3, 4].map(s => lay(s, FEW)), mean = (l, f) => l.reduce((a, r) => a + f(read(r.now)), 0) / l.length;

test('the two originals differ: one has mountains on more than half of its scenery, one on a fifth', () => { assert.ok(MANY.mount > 50, `${MANY.mount}`); assert.ok(FEW.mount < 25, `${FEW.mount}`); });

test('the blocked tiles stay the same, whatever the original', () => { for (const r of [...many, ...few]) assert.strictEqual(grid(r.now), grid(r.was)); });

test('the map has the mountains of its original', () => {
	const m = mean(many, r => r.share), f = mean(few, r => r.share); assert.ok(m > MANY.mount - 6 && m < MANY.mount + 14, `${m.toFixed(0)} percent of the scenery, the original ${MANY.mount}`); assert.ok(f < FEW.mount + 10, `${f.toFixed(0)} percent, the original ${FEW.mount}`);
	assert.ok(mean(many, r => r.largeOf) > 45, `${mean(many, r => r.largeOf).toFixed(0)} percent of their feet in large pieces, the original ${MANY.largeM}`);
});

test('large mountains stand side by side, and some across a border and over the edge, at most half of a piece outside', () => {
	const pile = mean(many, r => r.pile), across = mean(many, r => 100 * r.across / Math.max(1, r.pieces)); assert.ok(pile < 1.5, `${pile.toFixed(2)} feet to a tile, 1.6 before, theirs 1.23`);
	assert.ok(across > 2 && across < 45, `${across.toFixed(0)} percent across the border`); assert.ok(mean(many, r => r.over) > 1, 'some hang over the edge'); assert.ok(many.every(r => read(r.now).most <= 0.5), 'half of a piece at most');
});
