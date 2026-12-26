/**
 * linefill.js - a line between two lands stays shut when scenery is taken off it (S754, the Reviewer's L1, 2026-12-25). The export's last pass takes a piece that hangs over cave rock or a shoreline off whole
 * (generate.js sceneryEndFate), long after the lines between the lands were checked and guarded; its other tiles may be what closed one (72x72 two levels two players, level 1: (23,34) to (24,35), a start's land and the next).
 *
 *   reopened({ W, H, tiles, walks, zone }) -> the tiles to close again, fewest first come: of `tiles` (what the pieces stood on) each that a hero now walks on and that touches, corners too, ground of another land he walks on
 *     walks(c): a hero stands on c now, loot and stacks aside; zone: the land of each tile, below 0 for none
 */
'use strict';

function reopened({ W, H, tiles, walks, zone }) {
	const shut = new Set(), out = [], on = c => !shut.has(c) && walks(c);
	for (const c of tiles) {
		if (shut.has(c) || zone[c] < 0 || !on(c)) continue;
		const x = c % W, y = (c / W) | 0; let over = false;
		for (let b = -1; b <= 1 && !over; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && zone[n] >= 0 && zone[n] !== zone[c] && on(n)) { over = true; break; } }
		if (over) { shut.add(c); out.push(c); }
	}
	return out;
}

/** clearScenery (plan.js) with a memory: every piece it takes off goes into `list` as well, so that a line it closed can be closed again when the road it made room for is taken up later. */
const noting = (list, clear) => (pl, l, W, H, blocked, spot) => { list.push(...spot.gone); return clear(pl, l, W, H, blocked, spot); };

/**
 * What stands on the map while the export's passes run. `objects`, the list to be written, was gathered from the plans before them and still holds the scenery a road pass has cleared since (clearScenery gives the plan a new
 * list); it follows the plans only at the sync before writing. A pass in between that asks `objects` sees a wall where none is left: the guard of the opened walls (breachguard.js) posted none on 134 maps (the Reviewer,
 * 2026-12-25). objects: the list to be written; plans; gathered: the Set of what was gathered.
 */
function standing(objects, plans, gathered) {
	const now = new Set(plans.flatMap(p => p.objects || [])), listed = new Set(objects);
	return [...objects.filter(o => !gathered.has(o) || now.has(o)), ...[...now].filter(o => !listed.has(o) && !gathered.has(o))];
}

module.exports = { reopened, noting, standing };
