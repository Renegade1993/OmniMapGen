/**
 * shores.js - ground a hero comes to from the sea alone, on the map as it stands at the end.
 *
 * A hero lands from a boat on a free tile only, with nothing to visit on it (the engine's LayerTransitionRule). The fill lays loot while a piece of shore still hangs together with the land behind it; scenery laid later closes
 * the land side, and a pile of ore on the last tile by the water shut off a dragon fly hive (Classic 252x252, Archipelago, four players, 2026-12-25). No pass that lays something can know, so it is asked at the end.
 *
 *   openLandings({ W, H, objects, ground, water, C, held }) -> { moved, left }
 *     a pickup of one tile on such a landing place steps to the nearest free tile of the same piece of shore; objects: this level's; ground(c), water(c); C: content.js; held(c): a tile nothing is laid on
 */
'use strict';
const { heroWays } = require('./heroways');
const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

function openLandings({ W, H, objects, ground, water, C, held = () => false }) {
	const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES } = C, out = { moved: 0, left: 0 }, tried = new Set();
	const beside = c => D8.map(([dx, dy]) => [c % W + dx, ((c / W) | 0) + dy]).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
	for (let round = 0; round < 200; round++) {
		const ways = heroWays({ W, H, objects, ground, water, C }), at = new Map(), door = new Set();
		for (const o of objects) {
			if (!o.template || !o.template.mask) continue;
			for (const [x, y] of blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y))) at.set(y * W + x, o);
		}
		const stuck = objects.find(o => !tried.has(o) && o.template && o.template.mask && REMOVABLE_TYPES.has(o.type) && !/^(monster|randomMonster|boat|hero|randomHero)/.test(o.type) && blockingCells(o.template, o.x, o.y).length === 1
			&& allowedDirs(o.template).length === 8 && ground(o.y * W + o.x) && !ways.sails(o.y * W + o.x) && beside(o.y * W + o.x).some(c => water(c) && ways.sails(c)));
		if (!stuck) return out;
		tried.add(stuck);
		// the nearest free tile of its piece of shore, over loot and through stacks, not itself by the water: there it would only take the next landing place
		const from = stuck.y * W + stuck.x, seen = new Set([from]), q = [from]; let to = -1, wet = -1;
		for (let h = 0; h < q.length && to < 0; h++) for (const c of beside(q[h])) {
			if (seen.has(c) || !ground(c) || !ways.goes(c)) continue;
			seen.add(c); q.push(c);
			if (at.has(c) || held(c)) continue;
			if (!beside(c).some(water)) { to = c; break; }
			if (wet < 0) wet = c;
		}
		if (to < 0) to = wet;
		if (to < 0) { out.left++; continue; }
		stuck.x = to % W; stuck.y = (to / W) | 0; out.moved++;
	}
	return out;
}

/**
 * The landing places a late pass that lays scenery keeps free: one tile for every piece of ground and every piece of sea a boat lands from, the ground taken once with its stacks beaten and once walked without a fight. A pass
 * that keeps the ground joined and these tiles free leaves every shore that can be landed on so (the Reviewer, 2026-12-25, F1: towns' woods and an open field's clumps asked only whether the ground still joined).
 *   lastLandings({ W, H, objects, ground, water, C }) -> Set of tiles
 */
function lastLandings({ W, H, objects, ground, water, C }) {
	const N = W * H, ways = heroWays({ W, H, objects, ground, water, C }), on = new Uint8Array(N), ring = new Uint8Array(N), out = new Set();
	const beside = c => D8.map(([dx, dy]) => [c % W + dx, ((c / W) | 0) + dy]).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue;
		const own = C.visitableCells(o.template, o.x, o.y); for (const [x, y] of C.blockingCells(o.template, o.x, o.y).concat(own)) if (x >= 0 && y >= 0 && x < W && y < H) on[y * W + x] = 1;
		if (/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of own.length ? own : [[o.x, o.y]]) { ring[y * W + x] = 1; for (const c of beside(y * W + x)) ring[c] = 1; }
	}
	const pieces = ok => { const of = new Int32Array(N).fill(-1); let n = 0; for (let s = 0; s < N; s++) { if (of[s] >= 0 || !ok(s)) continue; const q = [s]; of[s] = n; for (let h = 0; h < q.length; h++) for (const c of beside(q[h])) if (of[c] < 0 && ok(c)) { of[c] = n; q.push(c); } n++; } return of; };
	const sea = pieces(c => water(c) && !ground(c) && ways.sails(c));
	for (const land of [pieces(c => ways.goes(c)), pieces(c => ways.goes(c) && !ring[c])]) {
		const at = new Map(); for (let c = 0; c < N; c++) if (land[c] >= 0 && !on[c]) for (const k of new Set(beside(c).map(n => sea[n]).filter(k => k >= 0))) { const key = land[c] + ',' + k; if (!at.has(key)) at.set(key, []); at.get(key).push(c); }
		for (const list of at.values()) if (!list.some(c => out.has(c))) out.add(list[list.length >> 1]);
	}
	return out;
}

module.exports = { openLandings, lastLandings };
