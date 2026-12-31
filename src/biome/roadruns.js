/**
 * roadruns.js - no dead straight road past a length (S428, K 2026-11-21, a road "running dead straight down" about 30 tiles: "i don't think long straight narrow roads like this are supposed to be
 * normal"; S430). The engine's search (roadsplines.js engineWay) runs straight down a zone's middle line for as long as the zone goes: its own Coldshadow maps have a longest run of 45 tiles at the median.
 * On a template map every run of more than `limit` tiles gets a step where the ground allows it: 6 to 10 of its tiles, near its middle, move one tile to the side, the two corners stay, so the road is still
 * one four-way line and nothing joined to it is cut off.
 *
 * stepLongRuns(roads, W, H, { ok, keep, limit }) -> { stepped, left }   roads: Set of cells, changed in place. ok(c, from): the road tile `from` may move to c. keep: cells that stay road (towns' gates, link ends, doorways).
 */
'use strict';

const LIMIT = 18;

function stepLongRuns(roads, W, H, { ok, keep = null, limit = LIMIT } = {}) {
	const out = { stepped: 0, left: 0 }, has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && roads.has(y * W + x), done = new Set();
	for (let guard = 0; guard < 500; guard++) {
		let run = null;
		for (const c of roads) {
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of [[1, 0], [0, 1]]) {
				if (has(x - dx, y - dy) || !has(x + dx, y + dy) || done.has(c * 2 + dy)) continue;
				let n = 1; while (has(x + dx * n, y + dy * n)) n++;
				if (n > limit && (!run || n > run.n)) run = { c, x, y, dx, dy, n };
			}
		}
		if (!run) break;
		const { x, y, dx, dy, n } = run, at = (i, s) => [x + dx * i + dy * s, y + dy * i + dx * s];
		let best = null;
		// the moved part runs from i to i + m - 1; its two end tiles stay as corners. The longest run left is the least, then the longer moved part, then the side by the place (no draw is taken)
		// 6 to 10 tiles; where none of those has ground (a gate and a side road on a run past a town left 19 tiles straight), 4 or 5 will do
		const sizes = [10, 9, 8, 7, 6, 5, 4];
		for (const m of sizes) for (let i = 2; i + m <= n - 2 && !(best && m < 6 && best.m >= 6); i++) for (const s of ((x + y) & 1 ? [1, -1] : [-1, 1])) {
			const worst = Math.max(i + 1, n - i - m + 1, m);
			if (best && (worst > best.worst || (worst === best.worst && m <= best.m))) continue;
			let fits = true;
			for (let k = i; k < i + m && fits; k++) {
				const [u, v] = at(k, s), [p, q] = at(k, 0), c = v * W + u;
				if (u < 1 || v < 1 || u >= W - 1 || v >= H - 1 || roads.has(c) || !ok(c, q * W + p)) fits = false;
				// no other road beside the new line, and nothing joined to the tiles that go
				const [u2, v2] = at(k, 2 * s), [u3, v3] = at(k, -s);
				if (has(u2, v2) || (k > i && k < i + m - 1 && (has(u3, v3) || (keep && keep.has(q * W + p))))) fits = false;
			}
			for (const k of [i - 1, i + m]) { const [u, v] = at(k, s); if (has(u, v)) fits = false; }
			if (fits) best = { i, m, s, worst };
		}
		if (!best || best.worst >= n) { done.add(run.c * 2 + dy); out.left++; continue; }
		for (let k = best.i; k < best.i + best.m; k++) {
			const [u, v] = at(k, best.s), [p, q] = at(k, 0);
			roads.add(v * W + u);
			if (k > best.i && k < best.i + best.m - 1) roads.delete(q * W + p);
		}
		out.stepped++;
	}
	return out;
}

/**
 * The step once more on the finished roads of a level: a join laid after planRoads made a run longer than it left it (Coldshadow 200 seed 2: 25 tiles from (179,41), in one map of 24). A road tile moves only onto
 * ground nothing stands on, in its own zone; one beside a building's entry or within a stack's reach stays. plan: { zone, roadCells, objects, openMask, p.water }.
 * refuse(c): a tile the step keeps off too (a town's wall, townwalls.js). clear(c): scenery alone stands on the tile and may go for the road; the caller takes it off (a road between woods along the map's edge ran 68 tiles
 * straight, 72x72 seed 7064). Returns { stepped, left, cleared: the tiles a step took from scenery }.
 */
function stepLateRuns(plan, W, H, l, { blockingCells, visitableCells, refuse = () => false, clear = null }) {
	const roads = plan.roadCells, taken = new Uint8Array(W * H), keep = new Set(), water = l === 0 && plan.p && plan.p.water, mark = (x, y, r, f) => { for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H) f((y + dy) * W + x + dx); };
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) mark(x, y, 0, c => { taken[c] = 1; });
		if (!/^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) mark(x, y, 1, c => { if (roads.has(c)) keep.add(c); });
	}
	const was = clear ? new Set(roads) : null, open = c => !taken[c] || !!(clear && clear(c));
	const out = stepLongRuns(roads, W, H, { ok: (c, from) => open(c) && !refuse(c) && !(water && water[c]) && !(plan.openMask && !plan.openMask[c]) && plan.zone[c] === plan.zone[from], keep });
	out.cleared = was ? [...roads].filter(c => !was.has(c) && taken[c]) : []; return out;
}

module.exports = { stepLongRuns, stepLateRuns, LIMIT };
