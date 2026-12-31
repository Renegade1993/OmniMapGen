'use strict';
/**
 * roadsplines.js - the road spline layer (VCMIMapGen\! LLM Files\Generation-Paradigm-Brainstorm-2026-10-02.md, 2h).
 *
 * A zone's roads are a tree drawn whole: from its town gate a short stub to a junction T, from T one curved edge to
 * each link end. Each edge follows a cubic Bezier through two control points inside the zone (the engine's
 * replaceWithCurvedPath), rasterised as a 4-neighbour path whose cost is the ground's plus the squared distance to
 * the curve, with a penalty for long straight runs where the curve runs diagonally, so it steps in short stairs as
 * the engine's roads do (stair share 0.94 to 1, straight runs 2 to 3 tiles). No repair pass is needed after it.
 * On a template map (opts.free === false) none of that: with opts.cost (roadplan.js roadCosts, the engine's own step
 * cost) each end takes the cheapest way to the roads so far, no curve, no junction drawn (S654); without the cost the
 * curve is free within two tiles.
 *
 * routeEdge(from, to, opts) -> [cells]   one edge
 * zoneTree(zone, opts) -> Set of cells   one zone's tree
 * All cells are y * W + x on one level. Not wired into plan.js yet.
 */

const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function bezier(P0, P1, P2, P3, n = 64) {
	const pts = [];
	for (let i = 0; i <= n; i++) {
		const t = i / n, u = 1 - t;
		const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
		pts.push([a * P0[0] + b * P1[0] + c * P2[0] + d * P3[0], a * P0[1] + b * P1[1] + c * P2[1] + d * P3[1]]);
	}
	return pts;
}

/**
 * One edge from cell `from` to any cell of `to` (array or Set). opts: W, H, open(c) -> bool (passable for a road),
 * cost(c) -> ground cost (default 1), ctrl: [[x, y], [x, y]] the curve's two control points, k (curve weight,
 * default 0.15), stair (penalty for a straight run past 3 tiles where the curve is diagonal, default 0.6).
 * Dijkstra over (cell, direction, run length up to 4).
 */
const TURN = Number(process.env.VMAPGEN_ROAD_TURN ?? 0.3);
// S428: a straight run past RUN tiles costs RUNPEN a tile more, in every direction (the stair penalty below covers diagonals only). The 127 originals' longest run of road is 12 to 14
// tiles at the median and 18 to 21 at the 90th percentile at every map size, 8 to 16 percent of maps have a run of 20 or more; ours had 17 to 23 at the median and 27 to 75 percent.
// S428 second measure (72 wide x30, 108 two-level x10, run limit 13 and 0.4 a tile): the longest run's median stayed 16 and 21 against the originals' 12 and 13, because two edges that each end under 13 meet in
// line (a zone's link edge and the tree edge it joins) and the run limit counts each alone; limit 5 at 0.8 a tile gave 12 and 14, 90th percentile 18 and 17, runs of 20 or more 3 and 0 percent (originals 8 and 11).
// S428 at the player's live settings (2026-11-26; Classic, Nostalgia preset, 144x144 four players one level, his sidecar's options, 25 seeds, direct generation, 83a99b6): the limit 5 at 0.8 left
// 1.08 runs of 15 or more a road level (originals 0.49) and a 23-tile dead-straight road on his own seed (30 on 0.3.37). Limit 3 at 1.6 gives 0.48 a level, longest run median 13 (15 before), bends
// 41.9 per 100 road tiles (37.6 before; originals 42 to 45), road tiles +2.1 percent, piles +0.8, guards +0.5, mines -0.5. The two numbers are constants now (no switch; VMAPGEN_ROAD_RUN and
// VMAPGEN_ROAD_RUN_PEN are gone): the player's ask ships on.
const RUN = 3, RUNPEN = 1.6;
// S428 applies to the free layout only (opts.free, set by roadplan.js where the plan has no template zones): a named template keeps the routing 0.3.37 drew
/**
 * The engine's own way for a template map's road (S654): RoadPlacer::createRoad and rmg::Path::search (RoadPlacer.cpp, RmgPath.cpp, VCMI 1.7.5). No curve and no turn cost: four ways, a step into a
 * cell costs opts.cost, 1 to 1.7 over the squared distance to the zone's border (roadplan.js roadCosts), so roads settle on a zone's middle line and run straight there. A cell keeps the first way found
 * to it unless a later one is cheaper by the whole part of its cost, as the engine's int bestDistanceSoFar does. On the engine's own 20 Golems maps this gives their figures back (straight 42.5 of 36.5
 * per 100 road tiles, sharp 6.9 of 6.2, runs of 4 2.8 of 3.2); on ours it draws 30.6 straight against the 18.6 of our curve (.tmp\m1201\road_stock.js, 2026-12-21).
 */
function engineWay(from, goal, { W, H, open, cost }) {
	const best = new Map([[from, 0]]), prev = new Map(), closed = new Set(), heap = [[0, from]];
	const push = (v, c) => { heap.push([v, c]); for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
	const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; for (let i = 0; ;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
	while (heap.length) {
		const c = pop()[1];
		if (closed.has(c)) continue;
		closed.add(c);
		if (goal.has(c) && c !== from) { const path = []; for (let e = c; e !== undefined; e = prev.get(e)) path.push(e); return path.reverse(); }
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of [[0, 1], [0, -1], [-1, 0], [1, 0]]) {
			const nx = x + dx, ny = y + dy, m = ny * W + nx;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H || closed.has(m) || (!goal.has(m) && !open(m))) continue;
			const w = cost(m), v = best.get(c) + (Number.isFinite(w) ? w : 1);   // a goal off the zones (a gate's tile) has no cost of its own
			if (best.has(m) && v >= Math.trunc(best.get(m))) continue;
			best.set(m, v); prev.set(m, c); push(v, m);
		}
	}
	return null;
}
function routeEdge(from, to, opts) {
	if (opts.free === false && opts.cost) return engineWay(from, to instanceof Set ? to : new Set(to), opts);
	const RUNL = opts.free === true ? RUN : 0, RC = RUNL > 0 ? RUNL + 3 : 4;   // run lengths tracked up to RC (4 when the rule is off)
	const { W, H, open } = opts;
	const cost = opts.cost || (() => 1);
	const goal = to instanceof Set ? to : new Set(to);
	const fx = from % W, fy = (from / W) | 0;
	// the curve aims at the goal's nearest tile: aimed at its first (the town end of a tree), an edge ran beside the
	// tree all the way back to the town and two roads went side by side (2026-10-03)
	let tc = -1, td = Infinity;
	for (const g of goal) { const d = (g % W - fx) ** 2 + (((g / W) | 0) - fy) ** 2; if (d < td) { td = d; tc = g; } }
	const tx = tc % W, ty = (tc / W) | 0;
	let ctrl = opts.ctrl;
	if (!ctrl) {
		// on the straight line at a third and two thirds; with opts.bend (and opts.rng) pushed sideways, both to one side, by
		// a share of the edge's length: one gentle arc. Control points anywhere in the zone made edges meander round half of
		// it (2026-10-03: a C round a hill between two towns, a box beside a town)
		const len = Math.hypot(tx - fx, ty - fy) || 1, nx = -(ty - fy) / len, ny = (tx - fx) / len;
		let side = 1, m1 = 0, m2 = 0;
		if (opts.bend && opts.rng) {
			side = opts.rng() < 0.5 ? -1 : 1;
			m1 = (0.3 + 0.7 * opts.rng()) * opts.bend * len;
			m2 = (0.3 + 0.7 * opts.rng()) * opts.bend * len;
		}
		const mk = s => [[fx + (tx - fx) / 3 + nx * s * m1, fy + (ty - fy) / 3 + ny * s * m1], [fx + 2 * (tx - fx) / 3 + nx * s * m2, fy + 2 * (ty - fy) / 3 + ny * s * m2]];
		ctrl = mk(side);
		// S428 (the player, 2026-11-21: "long straight narrow roads like this are [not] supposed to be normal"; the 30-tile run on his 144 map): the bow was drawn with no look at the
		// zone's ground, so an arc that left the open ground (a start in a map corner, the arc pushed past the rim) was followed to the edge of the open ground and ran there
		// dead straight for the whole overshoot. The drawn side stands when its arc leaves no more of the curve off open ground than the straight line does; else the other
		// side; else no bow. The draws are taken as before, so no later draw moves. VMAPGEN_ROAD_FIT=0 gives the earlier routing.
		if ((m1 || m2) && opts.free === true && process.env.VMAPGEN_ROAD_FIT !== '0') {
			const offOpen = ct => bezier([fx, fy], ct[0], ct[1], [tx, ty], 32).filter(([px, py]) => {
				const x = Math.round(px), y = Math.round(py), c = y * W + x;
				return x < 0 || y < 0 || x >= W || y >= H || (c !== from && !goal.has(c) && !open(c));
			}).length;
			const base = offOpen(mk(0));
			const pick = [side, -side].find(s => offOpen(mk(s)) <= base);
			ctrl = pick === undefined ? mk(0) : mk(pick);
		}
	}
	const curve = bezier([fx, fy], ctrl[0], ctrl[1], [tx, ty]);
	// S654 (the player; template maps only, opts.free === false): the engine's roads are one-tile stairs and long straights. Per 100 road tiles the straight runs of 2, 3 and 4 tiles are 26.6, 7.2 and 2.5 on its
	// Coldshadow (20 maps) and 20.8 to 28.4, 4.7 to 8.5 and 3.0 to 3.5 on its Golems, Headquarters and Jebus (12 maps each); ours read 16.7, 8.9 and 8.3, and where runs of 3 and 4 meet the road turns
	// sharp: 14.4 tiles per 100 against 5.2 to 7.3 (measure-019, 2026-12-21). TURN had been set to the engine's mean run (2.6 to 2.8), which runs of 3 and 4 give as well as stairs with straights between.
	// So on a template: no turn cost, no stair penalty, and the curve costs nothing within 2 tiles, which leaves room for the straights.
	const tpl = opts.free === false, turn = tpl ? 0 : TURN, dead = tpl ? 4 : 0;
	const k = opts.k ?? 0.15, stair = opts.stair ?? (tpl ? 0 : 0.6);
	const off = new Map();
	const near = c => {
		let v = off.get(c);
		if (v !== undefined) return v;
		const x = c % W, y = (c / W) | 0;
		let best = Infinity, bi = 0;
		curve.forEach(([px, py], i) => { const e = (px - x) ** 2 + (py - y) ** 2; if (e < best) { best = e; bi = i; } });
		const j = Math.min(curve.length - 1, bi + 1), i0 = Math.max(0, bi - 1);
		const dx = curve[j][0] - curve[i0][0], dy = curve[j][1] - curve[i0][1];
		const diag = Math.abs(dx) > 0.35 * Math.hypot(dx, dy) && Math.abs(dy) > 0.35 * Math.hypot(dx, dy);
		v = { d2: best, diag };
		off.set(c, v);
		return v;
	};
	// state = cell * 4 * (RC + 1) + dir * (RC + 1) + run
	const SR = RC + 1, SC = 4 * SR;
	const S = (c, d, r) => c * SC + d * SR + r;
	const dist = new Map(), prev = new Map(), heap = [];
	const push = (s, v) => { heap.push([v, s]); for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
	const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; for (let i = 0; ;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
	for (let d = 0; d < 4; d++) { const s = S(from, d, 0); dist.set(s, 0); push(s, 0); }
	let end = -1;
	while (heap.length) {
		const [v, s] = pop();
		if (v > dist.get(s)) continue;
		const c = Math.floor(s / SC), d = Math.floor((s % SC) / SR), r = s % SR;
		if (goal.has(c) && c !== from) { end = s; break; }
		const x = c % W, y = (c / W) | 0;
		for (let nd = 0; nd < 4; nd++) {
			if (RUNL > 0 && r > 0 && nd === (d + 2) % 4) continue;   // a step straight back is never part of a road (with the run cost it would reset the run)
			const nx = x + DIRS[nd][0], ny = y + DIRS[nd][1];
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const m = ny * W + nx;
			if (!goal.has(m) && !open(m)) continue;
			const nr = nd === d ? Math.min(RC, r + 1) : 1;
			const nb = near(m);
			let w = cost(m) + k * Math.max(0, nb.d2 - dead);
			// beside the road it is joining but not on it: join now rather than run alongside (a two-wide road)
			if (!goal.has(m) && DIRS.some(([ax, ay]) => goal.has((ny + ay) * W + nx + ax))) w += opts.besidePenalty ?? 2;
			if (nb.diag && nr > 3) w += stair;
			if (RUNL > 0 && nr > RUNL) w += RUNPEN;
			// a turn costs a little, so a diagonal steps two or three tiles at a time as the engine's roads do (mean straight
			// run 2.6-2.8 on Coldshadow; ours turned every tile, 1.7-2.0, 2026-10-04). VMAPGEN_ROAD_TURN sets it (0 off).
			if (nd !== d && r > 0) w += turn;
			const ns = S(m, nd, nr), nv = v + w;
			if (!dist.has(ns) || nv < dist.get(ns)) { dist.set(ns, nv); prev.set(ns, s); push(ns, nv); }
		}
	}
	if (end < 0) return null;
	const path = [];
	for (let s = end; s !== undefined; s = prev.get(s)) { const c = Math.floor(s / SC); if (path[path.length - 1] !== c) path.push(c); }
	return path.reverse();
}

/**
 * One zone's tree. opts: W, H, open(c), cost(c), zoneCells (array), town (cell of the gate's road tile, or -1),
 * ends (array of cells, the link ends' road tiles), rng (0..1), stub (tiles, default 7). Returns a Set of road cells,
 * or null if an end cannot be reached.
 */
function zoneTree(opts) {
	const { W, open, zoneCells, ends, rng } = opts;
	const roads = new Set();
	if (!ends.length && opts.town < 0) return roads;
	// a template zone, as the engine (RoadPlacer::connectRoads): the first node is the road, and each other node in map order (row, then column) takes the cheapest way to the roads so far
	if (opts.free === false && opts.cost) {
		const nodes = ends.map(e => (Array.isArray(e) ? e : [e])).sort((a, b) => a[0] - b[0]), have = new Set(opts.existing || []);
		if (!have.size) { if (opts.town >= 0) { have.add(opts.town); roads.add(opts.town); } else { const c = nodes[0].find(q => open(q)) ?? nodes[0][0]; nodes.shift(); have.add(c); roads.add(c); if (opts.edges) opts.edges.push({ end: c, cells: [c] }); } }
		for (const e of nodes) {
			let p = null;
			if (e.some(c => have.has(c))) continue;
			for (const st of e) { p = routeEdge(st, have, opts); if (p) break; }
			if (!p) { if (opts.missed) opts.missed.push(e); continue; }
			for (const c of p) { have.add(c); roads.add(c); }
			if (opts.edges) opts.edges.push({ end: p[0], cells: p.slice() });
		}
		return roads;
	}
	// a zone that has roads already (a late gate or monolith): each new end joins them
	if (opts.existing && opts.existing.size) {
		const xy0 = c => [c % W, (c / W) | 0], inner0 = opts.inner || zoneCells, pick0 = () => xy0(inner0[Math.floor(rng() * inner0.length)]);
		for (const e of ends) { let p = null; for (const st of (Array.isArray(e) ? e : [e])) { p = routeEdge(st, new Set([...opts.existing, ...roads]), { ...opts, ...((process.env.VMAPGEN_ROAD_BEND === 'pick' ? null : Number(process.env.VMAPGEN_ROAD_BEND || 0.2)) === null ? { ctrl: [pick0(), pick0()] } : { ctrl: null, bend: (process.env.VMAPGEN_ROAD_BEND === 'pick' ? null : Number(process.env.VMAPGEN_ROAD_BEND || 0.2)) }) }); if (p) break; } if (!p) { if (opts.missed) opts.missed.push(e); continue; } p.forEach(c => roads.add(c)); if (opts.edges) opts.edges.push({ end: p[0], cells: p.slice() }); }
		return roads;
	}
	const xy = c => [c % W, (c / W) | 0];
	const mean = ends.length ? ends.map(e => xy(Array.isArray(e) ? e[0] : e)).reduce((a, b) => [a[0] + b[0] / ends.length, a[1] + b[1] / ends.length], [0, 0]) : xy(opts.town);
	// interior tiles for control points: zone tiles far from its border (top third by distance to the zone's edge)
	const inner = opts.inner || zoneCells;
	const pick = () => xy(inner[Math.floor(rng() * inner.length)]);
	let T;
	const chosen = new Set();
	// the open tiles a road from `from` can reach (routeEdge's four steps over open ground): T is chosen among them, so the
	// stub and the ends meet at a tile joined to the town (a tile nearest the aim but walled in left the town off the tree)
	const reach = from => {
		const seen = new Set([from]), q = [from];
		for (let i = 0; i < q.length; i++) {
			const c = q[i], x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of DIRS) {
				const nx = x + dx, ny = y + dy, m = ny * W + nx;
				if (nx < 0 || ny < 0 || nx >= W || ny >= opts.H || seen.has(m) || !open(m)) continue;
				seen.add(m); q.push(m);
			}
		}
		return seen;
	};
	if (opts.town >= 0) {
		// T: about `stub` tiles from the gate, toward the mean of the link ends, on open ground of the zone
		const [gx, gy] = xy(opts.town), L = Math.hypot(mean[0] - gx, mean[1] - gy) || 1, stub = opts.stub ?? 7;
		const want = [gx + (mean[0] - gx) * Math.min(1, stub / L), gy + (mean[1] - gy) * Math.min(1, stub / L)];
		const fromTown = reach(opts.town);
		T = zoneCells.filter(c => open(c) && fromTown.has(c)).reduce((b, c) => { const [x, y] = xy(c), e = (x - want[0]) ** 2 + (y - want[1]) ** 2 + (opts.cost && opts.cost(c) > 2 ? 400 : 0); return !b || e < b.e ? { c, e } : b; }, null);   // no junction at a town's wall
		T = T ? T.c : opts.town;
		const s = routeEdge(opts.town, [T], { ...opts, ctrl: null });
		if (s) s.forEach(c => roads.add(c));
	} else {
		let sx = 0, sy = 0; for (const c of zoneCells) { sx += c % W; sy += (c / W) | 0; }
		const ctr = [sx / zoneCells.length, sy / zoneCells.length];
		const fromEnd = reach(Array.isArray(ends[0]) ? ends[0][0] : ends[0]);
		const best = zoneCells.filter(c => open(c) && fromEnd.has(c)).reduce((b, c) => { const [x, y] = xy(c), e = (x - ctr[0]) ** 2 + (y - ctr[1]) ** 2; return !b || e < b.e ? { c, e } : b; }, null);
		T = best ? best.c : (Array.isArray(ends[0]) ? ends[0][0] : ends[0]);
	}
	for (const e of ends) {
		let p = null;
		for (const st of (Array.isArray(e) ? e : [e])) { p = routeEdge(st, roads.size ? roads : new Set([T]), { ...opts, ...((process.env.VMAPGEN_ROAD_BEND === 'pick' ? null : Number(process.env.VMAPGEN_ROAD_BEND || 0.2)) === null ? { ctrl: [pick(), pick()] } : { ctrl: null, bend: (process.env.VMAPGEN_ROAD_BEND === 'pick' ? null : Number(process.env.VMAPGEN_ROAD_BEND || 0.2)) }) }); if (p) break; }
		// an end the zone's open ground does not reach (a doorway at the tip of a thin arm whose whole width is wall band, the player's and a player's
		// game 2026-11-02: the start's one road toward the middle was never laid) is routed once more through the zone's own wall band
		// (opts.openLoose: the zone's cells nothing occupies); the neighbour's band beside it still stands. VMAPGEN_ROAD_WALL_RETRY=0 off.
		if (!p && opts.openLoose && process.env.VMAPGEN_ROAD_WALL_RETRY !== '0') for (const st of (Array.isArray(e) ? e : [e])) { p = routeEdge(st, roads.size ? roads : new Set([T]), { ...opts, open: opts.openLoose, ctrl: null }); if (p) { if (opts.wallRetried) opts.wallRetried.push(p.length); if (process.env.VMAPGEN_LINK_DUMP) (global.__wallRetriedCells || (global.__wallRetriedCells = [])).push(...p); break; } }
		if (!p && process.env.VMAPGEN_ROAD_TRACE) { const g = roads.size ? roads : new Set([T]); const st0 = Array.isArray(e) ? e : [e]; const seen = new Set(st0), q = [...st0]; let hit = false; for (let i = 0; i < q.length && !hit; i++) { const c = q[i], x = c % W, y = (c / W) | 0; for (const [dx, dy] of DIRS) { const m = (y + dy) * W + x + dx; if (seen.has(m)) continue; if (g.has(m)) { hit = true; break; } if (!open(m)) continue; seen.add(m); q.push(m); } } console.error(`[roads] zoneTree miss: starts ${st0.length} (${st0.map(c => (c % W) + ',' + ((c / W) | 0)).join(' ')}), goal ${g.size}${roads.size ? '' : ' (T ' + (T % W) + ',' + ((T / W) | 0) + ')'}, bfs reaches ${hit} over ${seen.size}`); }
		if (!p) { if (opts.missed) opts.missed.push(e); continue; }
		p.forEach(c => roads.add(c));
		chosen.add(p[0]);
		if (opts.edges) opts.edges.push({ end: p[0], cells: p.slice() });
	}
	// the stub past the point where the edges joined it leads nowhere: cut back every end that is not the town or a
	// link end (part of drawing the tree, not a repair of anything else)
	const keep = new Set([opts.town, ...chosen]);
	for (let changed = true; changed;) {
		changed = false;
		for (const c of [...roads]) {
			if (keep.has(c)) continue;
			const x = c % W, y = (c / W) | 0;
			if (DIRS.filter(([dx, dy]) => roads.has((y + dy) * W + x + dx)).length <= 1) { roads.delete(c); changed = true; }
		}
	}
	return roads;
}

/**
 * Real roads are one tile wide (none of the 71 real maps has a 2x2 block of road). Where two branches meet in a 2x2
 * block, the tile of the block with no road neighbour outside it goes; the other three stay joined (an L), and
 * nothing outside loses its link. A block whose every tile has an outside neighbour stays. Returns tiles removed.
 */
function thinSafe(roads, W, H, keep = null) {
	let cut = 0;
	const has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && roads.has(y * W + x);
	for (let changed = true; changed;) {
		changed = false;
		for (const c of [...roads]) {
			const x = c % W, y = (c / W) | 0;
			if (!(has(x + 1, y) && has(x, y + 1) && has(x + 1, y + 1))) continue;
			const block = [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]];
			const inB = (a, b2) => block.some(([p, q]) => p === a && q === b2);
			const outside = ([a, b2]) => DIRS.filter(([dx, dy]) => !inB(a + dx, b2 + dy) && has(a + dx, b2 + dy)).length;
			const t = block.find(q => outside(q) === 0 && !(keep && keep.has(q[1] * W + q[0])));
			if (!t) continue;
			roads.delete(t[1] * W + t[0]); cut++; changed = true;
		}
	}
	return cut;
}

/**
 * Small loops go (the player, 2026-10-02: "busted road logic....look at that loop on the left....makes no sense"). A road
 * tile with two road neighbours that are joined to each other by another road path of at most MAXLOOP steps sits on
 * a small loop; it goes, and the dangling ends left by it are cut back unless they are in `keep` (town gates, link
 * ends). The engine's roads are trees between their nodes. Returns tiles removed.
 */
// zoneOf (optional): a loop that stays inside one zone goes at any length up to 400 steps (a zone's road is a tree)
// straightFirst: tiles whose two road neighbours lie opposite each other are cut first, so the cut leaves no two tiles meeting at a corner only
// (the last loop pass in generate.js runs after the corner joins; MapGen Dev, 2026-10-31)
function breakLoops(roads, W, H, keep = null, MAXLOOP = 30, zoneOf = null, straightFirst = false) {
	let cut = 0, mark = 0;
	const N = W * H, met = new Int32Array(N), line = new Int32Array(N), far = new Int16Array(N);   // the search below runs for every road tile, round after round: plain fields, no sets (S951)
	const nb = c => { const x = c % W, y = (c / W) | 0; return DIRS.map(([dx, dy]) => [x + dx, y + dy]).filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H && roads.has(b * W + a)).map(([a, b]) => b * W + a); };
	const reach = (from, to, skip, z = null) => {
		const lim = z === null ? MAXLOOP : 400; let end = 1; mark++; met[from] = met[skip] = mark; line[0] = from; far[0] = 0;
		for (let h = 0; h < end; h++) {
			const c = line[h], d = far[h];
			if (c === to) return true;
			if (d >= lim) continue;
			const x = c % W;
			for (let k = 0; k < 4; k++) {
				const m = k === 0 ? (x < W - 1 ? c + 1 : -1) : k === 1 ? c + W : k === 2 ? (x ? c - 1 : -1) : c - W;
				if (m < 0 || m >= N || met[m] === mark || !roads.has(m) || (z !== null && zoneOf(m) !== z)) continue;
				met[m] = mark; line[end] = m; far[end++] = d + 1;
			}
		}
		return false;
	};
	for (const straightOnly of straightFirst ? [true, false] : [false])
	for (let changed = true, guard = 0; changed && guard < 50; guard++) {
		changed = false;
		for (const c of [...roads]) {
			if (!roads.has(c) || (keep && keep.has(c))) continue;
			const n = nb(c);
			if (n.length !== 2) continue;
			if (straightOnly && n[0] % W !== n[1] % W && ((n[0] / W) | 0) !== ((n[1] / W) | 0)) continue;
			if (!reach(n[0], n[1], c) && !(zoneOf && reach(n[0], n[1], c, zoneOf(c)))) continue;
			roads.delete(c); cut++; changed = true;
			// cut back what now dangles
			for (let e of n) for (let k = 0; k < 200 && roads.has(e) && !(keep && keep.has(e)) && nb(e).length <= 1; k++) { const nx = nb(e)[0]; roads.delete(e); cut++; if (nx === undefined) break; e = nx; }
		}
	}
	return cut;
}

/**
 * How long the shortest way is from a cell to the goal over the ground routeEdge walks, for every cell at once: a function cell -> number of cells
 * with both ends, Infinity where there is no way. One flood from the goal. routeEdge returns null exactly where it says Infinity, after a search of
 * the whole ground: a road piece of some hundred tiles with no way to the zone's tree asked from each of its tiles, up to three times over, and
 * Headquarters 144x144, four players, seed 3 had made no map after 300 seconds (the Opus Reviewer, 2026-12-24). most: no longer way is wanted.
 */
function waysTo(goal, { W, H, open, most = Infinity }) {
	const far = new Int32Array(W * H).fill(-1), q = [];
	for (const c of goal) if (c >= 0 && c < W * H && far[c] < 0) { far[c] = 0; q.push(c); }
	for (let h = 0; h < q.length; h++) {
		const c = q[h], x = c % W, y = (c / W) | 0;
		if (far[c] + 2 >= most) break;
		for (const [dx, dy] of DIRS) {
			const u = x + dx, v = y + dy, m = v * W + u;
			if (u < 0 || v < 0 || u >= W || v >= H || far[m] >= 0 || !open(m)) continue;
			far[m] = far[c] + 1; q.push(m);
		}
	}
	return c => {
		const x = c % W, y = (c / W) | 0; let best = Infinity;
		for (const [dx, dy] of DIRS) { const u = x + dx, v = y + dy, m = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && far[m] >= 0 && far[m] + 2 < best) best = far[m] + 2; }
		return best <= most ? best : Infinity;
	};
}

module.exports = { routeEdge, waysTo, zoneTree, bezier, thinSafe, breakLoops };
