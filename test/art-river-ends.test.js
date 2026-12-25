/**
 * art-river-ends.test.js - Classic's scenery pass (src/biome/artpass.js, S480) leaves a mountain or a lake where a river begins or ends (S679, K 2026-10-12: "strange creek beginning and
 * ends"; 2026-10-07: "dead-ending out in the open"). The pass runs after the rivers and laid every piece anew: on the 80 lobby cells of 5e3a90fa three to four river ends in ten had lost
 * the mountain or lake they stood by (published 0.3.38: none of 94), and two maps made with the pass off had none. No map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { layArt, drawStyle } = require('../src/biome/artpass');
const { setsFor, blockedOffsets } = require('../src/biome/retile');
const { xorshift } = require('../src/wfc/solver');

const W = 60, H = 60;
const feet = o => blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]);
const full = new Uint32Array(32).fill(0xffffffff);
const pixels = t => { const out = []; t.mask.forEach((r, i) => [...r].forEach((k, j) => { if (k !== '0') out.push([-(r.length - 1 - j), -(t.mask.length - 1 - i), full]); })); return out; };
const stream = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); return r; };
const piece = (type, x, y, mask) => ({ type, l: 0, x, y, template: { animation: 'old', mask } });

/** Four rivers across open ground, each from a mountain in one wall to a lake in the next; the rest of the walls is craters. */
function level() {
	const objects = [], river = new Set(), taken = new Set();
	const lay = o => { objects.push(o); for (const [x, y] of feet(o)) taken.add(y * W + x); };
	const ends = [];
	for (const y of [8, 22, 36, 50]) {
		lay(piece('mountain', 9, y, ['BBB', 'BBB'])); lay(piece('lake', 32, y, ['BB', 'BB']));
		for (let x = 10; x <= 30; x++) river.add(y * W + x);
		ends.push([10, y, 'mountain'], [30, y, 'lake']);
	}
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x >= 3 && x <= 9 || x >= 31 && x <= 37) && !taken.has(y * W + x)) lay(piece('crater', x, y, ['B']));
	return { objects, river, ends };
}
const run = seed => {
	const L = level(), rng = stream(seed), style = drawStyle(rng, 0);
	const r = layArt({ W, H, objects: L.objects, ground: () => 'gr', line: c => L.river.has(c), river: c => L.river.has(c), setsOf: setsFor, isScenery: () => true, blocks: feet, visits: () => [], pixels, style, rng,
		entry: (type, x, y, template, subtype) => ({ type, subtype, l: 0, x, y, template }) });
	return { ...L, laid: r.objects };
};
const touches = (list, x, y) => list.some(o => /^(mountain|lake)$/.test(o.type) && feet(o).some(([a, b]) => Math.abs(a - x) + Math.abs(b - y) <= 1));

test('every river end keeps a mountain or a lake beside it', () => {
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed);
		for (const [x, y, what] of r.ends) assert.ok(touches(r.laid, x, y), `seed ${seed}: the river end (${x},${y}) lost its ${what}`);
	}
});

test('the blocked tiles stay the same, and only the pieces at the river ends are kept', () => {
	const grid = list => { const g = new Uint8Array(W * H); for (const o of list) for (const [x, y] of feet(o)) if (x >= 0 && y >= 0 && x < W && y < H) g[y * W + x] = 1; return [...g].join(''); };
	for (let seed = 1; seed <= 12; seed++) {
		const r = run(seed);
		assert.strictEqual(grid(r.laid), grid(r.objects), `seed ${seed}`);
		assert.ok(r.objects.filter(o => r.laid.includes(o)).length <= r.ends.length, `seed ${seed}: ${r.objects.filter(o => r.laid.includes(o)).length} old pieces kept for ${r.ends.length} river ends`);
	}
});
