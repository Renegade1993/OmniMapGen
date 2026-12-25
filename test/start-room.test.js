/**
 * start-room.test.js - S042 (the lead, 2026-12-21: "a start zone has to be grown round its town"): on the free layout the line of a start's zone keeps clear of its
 * town, and the zone keeps the area it is owed. partitionBiomes alone, no map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { partitionBiomes } = require('../src/biome/biomes');
const { classicStarts } = require('../src/rmg/classicStarts');
const { xorshift } = require('../src/wfc/solver');

/** Per start: tiles from the town's middle (two left of its anchor and one up) to the nearest tile of another zone, and its area over the area owed. */
function layout(W, n, seed) {
	const st = classicStarts(W, W, n, seed).spots.map(([x, y]) => ({ x, y })), owed = 0.6 / n * W * W;
	const { zone } = partitionBiomes(W, W, st, n + 3, xorshift((seed * 7919 + 13) >>> 0), { startZoneShare: 0.6, zoneCells: 800 }, null, owed);
	return st.map((s, i) => {
		let d = 99, area = 0;
		zone.forEach((z, c) => { if (z === i) area++; else d = Math.min(d, Math.max(Math.abs(c % W - s.x + 2), Math.abs(((c / W) | 0) - s.y + 1))); });
		return { d, area: area / owed };
	});
}

test('no start town has its zone\'s line at its wall, and the start zones keep their area', () => {
	for (const [W, n, least] of [[72, 8, 4], [72, 6, 4], [108, 8, 5], [36, 4, 3]])
		for (let seed = 1; seed <= 12; seed++)
			layout(W, n, seed).forEach((r, i) => {
				assert.ok(r.d >= least, `${W}x${W} ${n} players seed ${seed} start ${i}: the line is ${r.d} tiles from the town's middle`);
				assert.ok(r.area > 0.6 && r.area < 1.4, `${W}x${W} ${n} players seed ${seed} start ${i}: ${(100 * r.area).toFixed(0)} percent of the area it is owed`);
			});
});

test('the premise: without the room some towns stand on the line', () => {
	process.env.VMAPGEN_START_ROOM = '0';
	try {
		let near = 0;
		for (let seed = 1; seed <= 12; seed++) near += layout(72, 8, seed).filter(r => r.d <= 2).length;
		assert.ok(near >= 5, `${near} of 96 towns`);
	} finally { delete process.env.VMAPGEN_START_ROOM; }
});
