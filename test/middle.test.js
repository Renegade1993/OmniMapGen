/**
 * middle.test.js - S484: on the free layout the area in the middle is the largest on about half the maps, by seed, and is never tiny because of the draw.
 * Layouts alone (partitionBiomes through layMiddle), no map is made here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { partitionBiomes } = require('../src/biome/biomes');
const { layMiddle, drawLargest, middleRatio, middleGap, SHARE, LOW, HIGH } = require('../src/biome/middle');
const { classicStarts } = require('../src/rmg/classicStarts');
const { xorshift } = require('../src/wfc/solver');

function setup(W, n, seed) {
	const starts = classicStarts(W, W, n, seed).spots.map(([x, y]) => ({ x, y })), owed = 0.6 / n * W * W;
	const lay = rng => partitionBiomes(W, W, starts, n + 2, rng, { startZoneShare: 0.6, zoneCells: 1000 }, null, owed);
	return { lay, stream: () => xorshift((seed * 7919 + 13) >>> 0) };
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

test('the draw: the share of the originals, over any run of seeds', () => {
	for (const from of [1, 100001, 1500000001]) {
		let n = 0;
		for (let k = 0; k < 1000; k++) if (drawLargest(from + k)) n++;
		assert.ok(Math.abs(n / 1000 - SHARE) < 0.05, `${n} of 1000 seeds from ${from}`);
	}
});

test('a map gets the middle it drew, where layouts as they come nearly always make it the largest', () => {
	let missed = 0, today = 0, drawn = 0, maps = 0;
	for (const [W, n] of [[72, 6], [72, 4]]) for (let k = 1; k <= 16; k++) {
		const seed = k * 104711, { lay, stream } = setup(W, n, seed);
		const r = layMiddle({ W, H: W, seed, rng: stream(), lay });
		maps++;
		if (r.largest) drawn++;
		if (middleRatio(lay(stream()).zone, W, W, z => z < n) === 1) today++;
		if (middleGap(r.ratio, r.largest) > 0) missed++;
		else if (r.largest) assert.strictEqual(r.ratio, 1, `seed ${seed}`);
		else assert.ok(r.ratio >= LOW && r.ratio <= HIGH, `seed ${seed}: ${r.ratio}`);
	}
	assert.ok(today >= 0.6 * maps, `the premise: as they come the middle is the largest on ${today} of ${maps}`);
	assert.ok(drawn < today, `drawn ${drawn}, as they come ${today}`);
	assert.ok(missed <= 0.15 * maps, `${missed} of ${maps} missed what they drew`);
});

test('a layout that fits is kept as it was, and the caller\'s stream stands where one layout leaves it', () => {
	let kept = 0, redrawn = 0;
	for (let seed = 1; seed <= 12; seed++) {
		const { lay, stream } = setup(72, 6, seed), a = stream(), b = stream();
		const plain = lay(a), r = layMiddle({ W: 72, H: 72, seed, rng: b, lay });
		assert.strictEqual(a(), b(), `seed ${seed}: the next draw`);
		if (r.tries === 1) { kept++; assert.ok(same(plain.zone, r.zone), `seed ${seed}: a layout that fits was changed`); } else redrawn++;
	}
	assert.ok(kept >= 2 && redrawn >= 2, `the seeds show both cases: kept ${kept}, redrawn ${redrawn}`);
});

test('the area is read at the centre and against the areas that are no start\'s', () => {
	// 6 wide, 2 high: zone 0 a start, zone 1 the middle and small, zone 2 large
	const zone = [0, 0, 1, 2, 2, 2, 0, 0, 0, 2, 2, 2];
	assert.strictEqual(middleRatio(zone, 6, 2, z => z === 0), 1 / 6, 'zones 1 and 2 are as near to the centre, the first one counts');
	assert.strictEqual(middleRatio([0, 0, 0, 0], 2, 2, () => true), NaN);
	assert.strictEqual(middleGap(0.2, false) > 0, true);
	assert.strictEqual(middleGap(0.5, false), 0);
	assert.strictEqual(middleGap(1, true), 0);
});
