/**
 * free-town-fort.test.js - the free layout's neutral towns have a fort by a draw of the seed (the player's review of castles, S748, 2026-12-24): 64 percent of them, between the originals' 87 and
 * Nostalgia's 40. Before, not one of 314 had. The finished maps are read by towns.js (heroes3-mapgen-checks).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { freeTownFort } = require('../src/biome/plan');

test('near 64 of 100 neutral towns have a fort, on every level and in every zone, the same on the same seed', () => {
	let n = 0, forts = 0; const byZone = new Map(), alike = [0, 0];
	for (let seed = 1; seed <= 2000; seed++) for (const level of [0, 1]) for (let z = 0; z < 6; z++) {
		const f = freeTownFort(seed, level, z);
		assert.strictEqual(freeTownFort(seed, level, z), f);
		n++; forts += f; byZone.set(z, (byZone.get(z) || 0) + f);
		if (z) { alike[1]++; alike[0] += f === freeTownFort(seed, level, z - 1); }
	}
	assert.ok(Math.abs(forts / n - 0.635) < 0.015, `${forts} of ${n}`);
	for (const [z, k] of byZone) assert.ok(Math.abs(k / 4000 - 0.635) < 0.03, `zone ${z}: ${k} of 4000`);
	assert.ok(Math.abs(alike[0] / alike[1] - (0.635 ** 2 + 0.365 ** 2)) < 0.02, `neighbouring zones agree on ${alike[0]} of ${alike[1]}`);
});
