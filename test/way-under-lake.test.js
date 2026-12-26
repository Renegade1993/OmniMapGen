/**
 * way-under-lake.test.js - joining two halves of a cave land over a lake that stands on rock opens the rock too (joinZoneWaysIn, plan.js; found by the Opus Reviewer's reading, 2026-12-24): the lake was taken off, its
 * tiles stayed rock, and the way stayed shut.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { joinZoneWaysIn } = require('../src/biome/plan');

const W = 30, H = 14, N = W * H, at = (x, y) => y * W + x;
test('a hero walks from one half to the other after the join', () => {
	const open = new Uint8Array(N), blocked = new Uint8Array(N).fill(1), zone = new Int32Array(N);
	for (let y = 2; y < 12; y++) for (let x = 2; x < 28; x++) if (x < 13 || x > 16) { open[at(x, y)] = 1; blocked[at(x, y)] = 0; }   // rock from column 13 to 16
	const lake = { type: 'lake', x: 16, y: 11, l: 0, template: { animation: 'x', mask: Array.from({ length: 10 }, () => 'BBBB') } };   // it stands on all of it
	const pl = { openMask: open, zone, objects: [lake], openings: [{ kind: 'open', a: 0, b: 0, hole: [at(4, 6)] }, { kind: 'open', a: 0, b: 0, hole: [at(25, 6)] }], roadCells: new Set(), p: {} };
	const r = joinZoneWaysIn(pl, 0, W, H, blocked);
	assert.strictEqual(r.joined, 1);
	const seen = new Set([at(4, 6)]), q = [at(4, 6)];
	for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = q[h] + b * W + a; if (!seen.has(c) && open[c] && !(blocked[c] & 1)) { seen.add(c); q.push(c); } }
	assert.ok(seen.has(at(25, 6)), 'the way is open from side to side');
});
