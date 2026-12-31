/**
 * middle.js - the area in the middle of a free-layout map (S484; the player, 2026-11-22: "the middle biomes always being tiny, and for that to be always where the towns
 * are, its just not at all capturing the random nature of what i want classic to be about").
 *
 * The neutral areas start from random points kept clear of the towns. On a crowded map those points land in the middle and one of two or three areas takes it (the
 * largest one, on 35 of 40 layouts at 72x72 with eight players); on a large map with ten areas and more the middle one is seldom the largest (1 of 16 at 144x144
 * with four). On the original scenarios the area at the centre is the largest on 24 of 53 maps at 72x72 and on 32 of the 68 at the other sizes.
 *
 * So the map draws once whether its middle area is the largest, or LOW to HIGH of the largest, and a layout that does not fit is drawn again. The areas' number,
 * size setting, start zones and town room are the layout's own on every try. LOW is above the least of the originals (0.03) on purpose: a tiny middle is what the player
 * complained about.
 */
'use strict';

const { xorshift } = require('../wfc/solver');

// The share that is drawn, not the share that comes out: about one map in twenty drawn smaller still ends with the middle the largest (no layout of its tries fits), so 0.42 drawn finishes at the
// originals' 24 of 53. With 24 / 53 drawn, 48 maps ended at 30 against a bar of 16 to 28 (the lead, 2026-12-22).
const SHARE = 0.42, LOW = 0.3, HIGH = 0.9;
// a layout takes about a second at 252x252, so a large map gets fewer tries; it needs fewer too (ten areas and more to choose among)
const TRIES = 16, TRIES_LARGE = 8, LARGE = 144 * 144;

/** The size of the area nearest the centre that is no start's, over the largest area that is no start's: 1 when it is the largest. NaN without such an area. */
function middleRatio(zone, W, H, isStart) {
	const area = [];
	let mid = -1, bd = Infinity;
	for (let c = 0; c < W * H; c++) {
		const z = zone[c];
		if (z < 0 || isStart(z)) continue;
		area[z] = (area[z] || 0) + 1;
		const d = (c % W + 0.5 - W / 2) ** 2 + (((c / W) | 0) + 0.5 - H / 2) ** 2;
		if (d < bd) { bd = d; mid = z; }
	}
	return mid < 0 ? NaN : area[mid] / area.reduce((a, b) => Math.max(a, b), 0);
}

/** How far a layout is from what the map drew: 0 when it fits. */
function middleGap(ratio, largest) {
	if (!Number.isFinite(ratio)) return 0;
	if (largest) return 1 - ratio;
	return ratio >= 1 ? 1 : Math.max(0, ratio - HIGH, LOW - ratio);
}

const baseOf = seed => (((Number(seed) || 1) ^ 0x484a1) >>> 0) || 1;
/** What a map draws from its seed: true when its middle area is to be the largest. */
const drawLargest = (seed, share = SHARE) => xorshift(Math.imul(baseOf(seed), 0x9e3779b1) >>> 0 || 1)() < share;

/**
 * lay(rng) draws a layout { zone, seeds }. The first is drawn from the caller's own stream, and kept when it fits; every other from a stream of its own, so the
 * caller's stream stands where one layout leaves it whatever happens here. Returns { zone, seeds, largest, ratio, tries }.
 */
function layMiddle({ W, H, seed, rng, lay, share = SHARE }) {
	const base = baseOf(seed), largest = drawLargest(seed, share);
	const read = l => ({ ...l, largest, ratio: middleRatio(l.zone, W, H, z => l.seeds[z].player) });
	let best = read(lay(rng)), gap = middleGap(best.ratio, largest), tries = 1;
	const most = W * H > LARGE ? TRIES_LARGE : TRIES;
	for (; tries < most && gap > 0; tries++) {
		const l = read(lay(xorshift((base + tries * 104729) >>> 0 || 1))), g = middleGap(l.ratio, largest);
		if (g < gap) { best = l; gap = g; }
	}
	return { ...best, tries };
}

module.exports = { layMiddle, drawLargest, middleRatio, middleGap, SHARE, LOW, HIGH };
