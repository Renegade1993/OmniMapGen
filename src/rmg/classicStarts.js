/**
 * classicStarts.js - where the starts of the free layout (Classic) stand.
 *
 * the player, 2026-11-05 (S042): "are we so sure that notalgia and other classic templates always start in corners"; "make sure our template complies and
 * conforms to those pretty accurately while giving enough gameplay variation". They do not. Until 2026-12-21 every Classic map stood its towns on
 * [4,4] and its mirrors. Measured that day (spec ! LLM Files\2026-12-21_S042-spec-classic-starts.md): on 118 original scenarios and 43 maps of the
 * engine's Nostalgia and Mini Nostalgia a town stands a median 0.12 and 0.13 of the side from the nearest edge, 38 and 48 percent in a corner
 * area, and the starts are nearer each other the more players there are.
 *
 * Each start draws its distance from the nearest edge from EDGE, a side, and a place along that side; CORNER of them draw a second edge distance
 * for that place, which makes the corner starts. A set is legal when no two starts are nearer than FLOOR (by player count). Of SETS legal
 * sets the one whose starts own the most even land is taken (the originals: largest share over smallest 1.45 with four starts, these 1.6).
 * Starts 1 and 2 are the farthest pair, start 3 the nearest to start 1, start 4 to start 2, and so on in turn, as the corner list had it
 * (colorStarts.js and the teams count on that order).
 *
 * The draw has a stream of its own, so it moves no other roll. When the map is too small for the floor, no legal set is found: the
 * starts are then set as far apart as the draw can put them, and the caller logs it. Named templates do not come here, nor does a map whose
 * sea lies inside the land (seaInside).
 */
'use strict';
const { WATER_SHAPES } = require('../biome/water');

// quantile -> distance from the nearest edge, as a share of the side
const EDGE = [[0, 0.05], [0.1, 0.075], [0.5, 0.13], [0.75, 0.19], [0.9, 0.31], [1, 0.40]];
const CORNER = 0.5, SETS = 4, TRIES = 1600;
// With seven or eight starts the ones deep inside the map lie between the others' zones: at 72x72 with eight players 9 of 96 were shut in and the
// starts further in took less (S042, 2026-12-21, 12 seeds). The originals with eight stand a median 0.05 from the edge (4 maps only). So the edge
// distance is scaled there, which leaves no start deeper than a quarter of the side, and more sets are tried, since a ring divides the land less evenly.
const CROWD = 7, CROWD_EDGE = 0.6, CROWD_SETS = 30;
// the least distance between two starts, as a share of the side (the originals' 10th percentile or a little over)
const FLOOR = [0, 0, 0.60, 0.36, 0.28, 0.22, 0.19, 0.17, 0.15];
// and in tiles: a town is five wide and needs ground of its own (the old list put eight towns at 36x36 14 tiles apart)
const FLOOR_TILES = 13;
const EDGE_TILES = 5;
// the town's anchor is the right end of its mask: its middle, which is what these distances are measured to, is two tiles to the left
const TOWN_DX = 2;

/**
 * Whether the settings ask for water that lies inside the land: Lakes or Mediterranean, whichever way they were chosen (the levers as stockChoices.applyWaterContent leaves them; no layout named is Lakes). Such a map keeps its
 * starts in the corners: a start further in stands where the water goes, and the ground kept dry round its town came out as a square block of land in the sea (S754, 2026-12-24: Mediterranean and Lakes 72x72, seed 11).
 * Islands on the smallest map too: 36 tiles hold four square islands and no more once the starts leave the corners (seed 12 with four players).
 */
function seaInside(biomes, W = Infinity, H = Infinity) {
	const b = biomes || {}, shape = (WATER_SHAPES[Math.round(Number(b.waterShape) || 0)] || {}).id;
	return Number(b.waterCoverage) > 0 && (shape === 'lakes' || shape === 'mediterranean' || (shape === 'islands' && Math.min(W, H) <= 36));
}

/** A stream for this draw alone, from the map's seed as it was given (a number or a word). */
function stream(seed) {
	let h = 2166136261 >>> 0;
	for (const ch of `${seed}|classic-starts`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
	let a = h;
	return () => {
		a = (a + 0x6D2B79F5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function edgeShare(u) {
	for (let i = 1; i < EDGE.length; i++)
		if (u <= EDGE[i][0]) {
			const [q0, e0] = EDGE[i - 1], [q1, e1] = EDGE[i];
			return e0 + (e1 - e0) * (u - q0) / (q1 - q0);
		}
	return EDGE[EDGE.length - 1][1];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Largest over smallest share of the map that is nearest to each start, on a coarse grid. */
function unevenness(set, W, H) {
	const own = new Array(set.length).fill(0), G = 24;
	for (let gy = 0; gy < G; gy++)
		for (let gx = 0; gx < G; gx++) {
			const p = [(gx + 0.5) * W / G, (gy + 0.5) * H / G];
			let best = 0;
			for (let i = 1; i < set.length; i++) if (dist(set[i], p) < dist(set[best], p)) best = i;
			own[best]++;
		}
	return Math.max(...own) / Math.max(1, Math.min(...own));
}

/** Starts 1 and 2 the farthest pair, then each next start the one nearest to start 1, to start 2, and so on in turn. */
function ordered(set) {
	if (set.length < 3) return set;
	let pair = [0, 1];
	for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) if (dist(set[i], set[j]) > dist(set[pair[0]], set[pair[1]])) pair = [i, j];
	const out = pair.map(i => set[i]), rest = set.filter((_, i) => !pair.includes(i));
	while (rest.length) {
		const to = out[out.length % 2];
		let k = 0;
		for (let i = 1; i < rest.length; i++) if (dist(rest[i], to) < dist(rest[k], to)) k = i;
		out.push(rest.splice(k, 1)[0]);
	}
	return out;
}

/**
 * The start spots of a free-layout map. Returns { spots: [[x, y], ...] (town anchors, in start order), nearest (tiles between the two nearest
 * starts), uneven, legal }: legal is false when no set kept the floor.
 */
function classicStarts(W, H, n, seed) {
	if (n < 1) return { spots: [], nearest: Infinity, uneven: 1, legal: true };
	const rng = stream(seed), side = Math.min(W, H);
	const crowd = n >= CROWD, sets = crowd ? CROWD_SETS : SETS;
	const inset = (u, L, scale = 1) => Math.max(EDGE_TILES, Math.min(Math.round(scale * edgeShare(u) * L), (L >> 1) - 1));
	const spot = () => {
		const e = inset(rng(), side, crowd ? CROWD_EDGE : 1), s = Math.floor(rng() * 4), u = rng(), corner = rng() < CORNER, u2 = rng();
		const L = s < 2 ? W : H;
		// a corner start's second distance is never the smaller one, so the first stays its distance from the nearest edge
		const e2 = Math.max(e, inset(u2, L)), hi = L - 1 - e;
		const v = corner ? (u < 0.5 ? e2 : L - 1 - e2) : Math.round(e + u * (hi - e));
		return [[v, e], [v, H - 1 - e], [e, v], [W - 1 - e, v]][s];
	};
	const floor = Math.max((FLOOR[Math.min(n, FLOOR.length - 1)] || 0) * side, n > 1 ? FLOOR_TILES : 0);
	const nearestOf = set => { let m = Infinity; for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) m = Math.min(m, dist(set[i], set[j])); return m; };
	let best = null, found = 0;
	for (let t = 0; t < TRIES && found < sets; t++) {
		const set = [];
		for (let k = 0; k < 40 && set.length < n; k++) { const p = spot(); if (set.every(q => dist(p, q) >= floor)) set.push(p); }
		if (set.length < n) continue;
		found++;
		const uneven = unevenness(set, W, H);
		if (!best || uneven < best.uneven) best = { set, uneven };
	}
	const legal = !!best;
	if (!best) {
		// too tight for the floor: each start the farthest of many draws from those already set, and of the sets made so the widest apart
		for (let t = 0; t < 60; t++) {
			const set = [spot()];
			while (set.length < n) {
				let far = null, fd = -1;
				for (let k = 0; k < 60; k++) { const p = spot(), d = Math.min(...set.map(q => dist(p, q))); if (d > fd) { fd = d; far = p; } }
				set.push(far);
			}
			const near = nearestOf(set), uneven = unevenness(set, W, H);
			if (!best || near > best.near + 1e-9 || (Math.abs(near - best.near) <= 1e-9 && uneven < best.uneven)) best = { set, near, uneven };
		}
	}
	const spots = ordered(best.set);
	return { spots: spots.map(([x, y]) => [Math.min(W - 2, x + TOWN_DX), y]), nearest: nearestOf(spots), uneven: best.uneven, legal };
}

module.exports = { classicStarts, seaInside };
