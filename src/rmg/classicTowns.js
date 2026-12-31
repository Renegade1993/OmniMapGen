/**
 * classicTowns.js - how many neutral towns a Classic map of the Open Country type has, and which zones get them (S676 step 3).
 *
 * the player, S676: "All six, with these names."; S226: "be very carefuly about over-generalizing the classic maps ... adapt our maps to any and all of them". So the count
 * is no average: each map draws its towns a start from the list of the 28 Open Country originals, 0 (Warmongers, Dragon Pass) to 3 (And One for All). Before, the
 * land alone set it, and every 72x72 map with three players had two.
 *
 * On all 121 originals a start with more land has more neutral towns, though loosely (rank correlation 0.43): the median is 0 at 36x36, 0.4 at 72, 0.8 at 108 and
 * 1.0 at 144. So the whole range can come up at every size and the land a start has tilts the draw. A quarter of the neutral towns of the two-level originals stand
 * below ground (99 of 380; 13 of 59 on the Open Country ones).
 *
 * The player's Neutral town biomes slider scales the count round its default, as on a template: 0 gives none, and above 1x every map gains towns, also one that drew none.
 */
'use strict';

const { xorshift } = require('../wfc/solver');

// neutral towns a start on the 28 Open Country originals (orig.tsv, both levels), least first
const ORIGINALS = [0, 0, 0, 0, 0, 0, 0, 0.14, 0.17, 0.2, 0.25, 0.25, 0.25, 0.33, 0.33, 0.33, 0.33, 0.33, 0.5, 0.5, 0.57, 0.67, 0.67, 0.8, 0.8, 1.83, 2, 3];
const MEDIAN = 0.33, LAND = 72 * 72 / 4, BELOW = 0.25;

function hash(seed, name) {
	let h = 2166136261 >>> 0;
	for (const ch of `${seed}|${name}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
	h = Math.imul(h ^ (h >>> 15), h | 1) >>> 0;
	h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
	return ((h ^ (h >>> 14)) >>> 0) || 1;
}

/** Towns a start at the share u (0 to 1) of the originals, for starts with `land` tiles each. */
function townsAStart(u, land) {
	const v = Math.max(0, Math.min(1, u)) ** Math.sqrt(LAND / Math.max(1, land)), at = v * (ORIGINALS.length - 1), i = Math.floor(at);
	return i + 1 < ORIGINALS.length ? ORIGINALS[i] + (at - i) * (ORIGINALS[i + 1] - ORIGINALS[i]) : ORIGINALS[i];
}

/** The map's neutral towns: { above, below, aStart }. land: all levels' tiles without water; scale: the slider over its default. */
function drawTowns({ seed, players, land, levels = 1, scale = 1 }) {
	const rng = xorshift(hash(seed, 'classic-towns')), n = Math.max(1, players);
	for (let k = 0; k < 3; k++) rng();
	const drawn = townsAStart(rng(), land / n), aStart = scale > 1 ? drawn * scale + MEDIAN * (scale - 1) : drawn * Math.max(0, scale);
	const total = Math.round(aStart * n);
	let below = 0;
	if (levels > 1) for (let k = 0; k < total; k++) if (rng() < BELOW) below++;
	return { above: total - below, below, aStart };
}

/**
 * The zones that get a level's towns, one entry a town. zones: [{ id, x, y, cells }], none of them a start's; starts: [{ x, y }]. A zone gets a second town only
 * when every zone has one, and holds one a `room` tiles at most (at least one). Two orders are drawn, large zones likelier to come first, and the one that treats
 * the starts most alike is kept: the nearest neutral town of the start that is worst off against that of the best off (S309). Always taking the most even one would
 * put a single town in the middle on every map (S484).
 */
function townZones({ count, zones, starts, rng, room = 400, orders = 2 }) {
	if (!(count > 0) || !zones.length) return [];
	let best = null, least = Infinity;
	for (let k = 0; k < orders; k++) {
		const out = [];
		for (let round = 0; out.length < count; round++) {
			const left = zones.filter(z => round === 0 || z.cells >= (round + 1) * room);
			if (!left.length) break;
			while (left.length && out.length < count) {
				let u = rng() * left.reduce((a, z) => a + z.cells, 0), i = 0;
				while (i < left.length - 1 && (u -= left[i].cells) >= 0) i++;
				out.push(left.splice(i, 1)[0]);
			}
		}
		const near = starts.map(s => Math.min(...out.map(z => Math.hypot(z.x - s.x, z.y - s.y)))), gap = near.length ? Math.max(...near) - Math.min(...near) : 0;
		if (gap < least) { least = gap; best = out; }
	}
	return best.map(z => z.id);
}

module.exports = { drawTowns, townsAStart, townZones, ORIGINALS };
