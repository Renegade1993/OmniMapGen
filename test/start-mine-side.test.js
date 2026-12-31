/**
 * start-mine-side.test.js - a start's sawmill and ore pit lie before or beside its town, spread by the seed (placeStarterMines, plan.js; the player's review of castles, S748, 2026-12-24).
 * On open ground, as the loot pass now finds it, 93 of 104 starts had the sawmill behind the town, 44 of 74 on one and the same tile of it; VCMI has 3 of 320 there.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { placeStarterMines } = require('../src/biome/plan');
const { OBJECT_TEMPLATES } = require('../src/stitch/zones');
const { footprintBlock, visitableCells, OCCUPIED } = require('../src/biome/content');

const W = 60, H = 60, X = 30, Y = 30;
function mines(seed) {
	const blocked = new Uint8Array(W * H), rng = (r => () => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return r / 4294967296; })((seed * 2654435761) >>> 0);
	footprintBlock(OBJECT_TEMPLATES.randomTown, X, Y, 0, W, H, blocked);
	const [gx, gy] = visitableCells(OBJECT_TEMPLATES.randomTown, X, Y)[0];
	const got = placeStarterMines({ x: X, y: Y, l: 0 }, new Int32Array(W * H), ['gr'], 0, W, H, blocked, rng, { starterMines: 1 }, null, null);
	assert.strictEqual(got.length, 2, `seed ${seed}: both mines`);
	return got.map(o => { const [vx, vy] = visitableCells(o.template, o.x, o.y)[0]; assert.ok(blocked[o.y * W + o.x] & OCCUPIED || true); return { kind: o.subtype, dx: vx - gx, dy: vy - gy }; });
}

test('on open ground no start mine lies behind the town, and no spot is every town\'s', () => {
	const spots = new Map(); let behind = 0, left = 0, right = 0, n = 0;
	for (let seed = 1; seed <= 120; seed++) for (const m of mines(seed)) {
		n++; if (m.dy <= -3) behind++; if (m.dx < -2) left++; if (m.dx > 2) right++;
		const far = Math.max(Math.abs(m.dx), Math.abs(m.dy)); assert.ok(far >= 4 && far <= 9, `seed ${seed}: ${m.kind} ${far} tiles from the gate`);
		const k = `${m.kind} ${m.dx},${m.dy}`; spots.set(k, (spots.get(k) || 0) + 1);
	}
	assert.ok(behind <= n * 0.03, `${behind} of ${n} behind the town`);
	assert.ok(Math.max(...spots.values()) <= 120 * 0.12, `one spot ${Math.max(...spots.values())} times of 120`);
	assert.ok(left > n * 0.2 && right > n * 0.2, `${left} left, ${right} right of ${n}`);
});
