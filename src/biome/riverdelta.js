/**
 * riverdelta.js - where a river may meet the sea (S060; the player, 2026-11-02: "still have this issue of streams incorrectly interfacing with the beach"). The game draws a mouth with an object, the river delta, laid across
 * the beach into the water. The engine finds the places it fits before it lays a river, and only those are ends (RiverPlacer.cpp calculate delta positions, deltaTemplates); ours let a river stop on any sand tile beside
 * the water, 214 of 311 of them bare on 20 water maps. The place is found here, rivernet.js ends a river at it, generate.js puts the object down. The art is the player's own (OBJECTS.TXT, class 143).
 */
'use strict';

// the engine's four, water south, north, east, west: 0 dry ground, 1 the river's last tile, 2 water, 3 anything, 4 no river, 5 dry ground and 6 water where the object stands
const PATTERNS = [
	[3, 4, 3, 4, 3, 3, 4, 1, 4, 3, 3, 0, 0, 0, 3, 3, 0, 0, 0, 3, 3, 2, 2, 6, 3],
	[3, 2, 2, 2, 3, 3, 0, 0, 0, 3, 3, 0, 0, 5, 3, 3, 4, 1, 4, 3, 3, 4, 3, 4, 3],
	[3, 3, 3, 3, 3, 4, 4, 0, 0, 2, 3, 1, 0, 0, 2, 4, 4, 0, 0, 6, 3, 3, 3, 3, 3],
	[3, 3, 3, 3, 3, 2, 0, 0, 4, 4, 2, 0, 0, 1, 3, 2, 0, 5, 4, 4, 3, 3, 3, 3, 3],
];
// the tile a river comes from: behind the entry, away from the water
const BEHIND = [[0, -1], [0, 1], [-1, 0], [1, 0]];
// the ice and mud pictures are numbered another way round (RiverPlacer.cpp: "deltas for ice rivers amd mud rivers are messed")
const TURNED = { icedelt: [2, 3, 4, 1], muddelt: [4, 3, 1, 2] };

/** The picture of a river kind's delta (stem: rivers.json "delta") with the water on side t. */
const deltaName = (stem, t) => `${stem}${TURNED[stem] ? TURNED[stem][t] : t + 1}`;

/**
 * The places for a delta on a level, none touching another. water(c), ground(c): dry open ground a delta may be drawn on; kind(c): the river's delta stem there, or null (a ground whose river has none gets no place);
 * has(name): the picture exists; rng picks among places that overlap, all: true gives every place, overlapping or not (lakeriver.js picks one itself). Returns [{ entry, from, x, y, art, shut }]: the river's last tile, the tile it comes from, the object's anchor, its picture, the tiles no river may take.
 */
function findMouths(W, H, { water, ground, kind, has = () => true, rng, all = false }) {
	const found = [];
	for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
		if (water(y * W + x) || !ground(y * W + x)) continue;
		for (let t = 0; t < 4; t++) {
			const P = PATTERNS[t], shut = [], all = []; let entry = -1, at = null, ok = true;
			for (let i = 0; i < 25 && ok; i++) {
				const k = P[i]; if (k === 3) continue;
				const u = x + (i % 5) - 2, v = y + ((i / 5) | 0) - 2, c = v * W + u;
				if (k === 2 || k === 6) { if (!water(c)) ok = false; } else if (k !== 4 && (water(c) || !ground(c))) ok = false;
				if (k === 1) entry = c; else if (k !== 2 && k !== 6) shut.push(c);
				if (k >= 5) at = [u, v];
				all.push(c);
			}
			if (!ok) continue;
			const ex = entry % W + BEHIND[t][0], ey = ((entry / W) | 0) + BEHIND[t][1], from = ey * W + ex, stem = kind(entry);
			if (ex < 0 || ey < 0 || ex >= W || ey >= H || water(from) || !ground(from) || !stem || !has(deltaName(stem, t))) continue;
			found.push({ entry, from, x: at[0], y: at[1], art: deltaName(stem, t), shut, all: [...all, from] });
		}
	}
	for (let i = found.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [found[i], found[j]] = [found[j], found[i]]; }
	if (all) return found.map(({ all: _, ...m }) => m);
	const taken = new Set(), out = [];
	for (const { all: own, ...m } of found) { if (own.some(c => taken.has(c))) continue; for (const c of own) taken.add(c); out.push(m); }
	return out;
}

module.exports = { findMouths, deltaName, PATTERNS };
