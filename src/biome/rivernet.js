/**
 * rivernet.js - run a few watercourses across a level.
 *
 * Rivers were never generated at all. Measured over 26 installed VCMI random
 * maps, 25 of 26 have them and they cover 1.8% of the surface, so a map with
 * none reads as flat in a way that is hard to name and easy to notice.
 *
 * A river does not block movement and does not change its cost, so unlike a
 * road it can run anywhere, including under objects. That makes the planning
 * simple: start on one edge, wander toward the far side, stop at the other
 * edge or when it meets water already laid. The wander is what stops a river
 * looking like a ruler.
 *
 * The river TYPE is the one the ground declares. terrains.json gives each
 * terrain a `river`, so dirt and sand run mud, snow runs ice, lava runs lava
 * and everything else runs water, which is why a real map's rivers change
 * colour as they cross a biome boundary.
 */
'use strict';

/**
 * Cells for one river, four-connected so the art reads as a continuous run.
 * `budget` caps how much water this river may add, so a single wander cannot
 * blow the map's whole allowance: the first version checked the total only
 * between rivers and a 36x36 asked for 23 tiles and got 68.
 */
function traceRiver(W, H, rng, cells, budget = Infinity) {
	const horizontal = rng() < 0.5;
	// start on one edge, aim for the opposite
	const forward = rng() < 0.5;
	let x, y, dx, dy;
	if (horizontal) {
		x = forward ? 0 : W - 1;
		y = 2 + ((rng() * (H - 4)) | 0);
		dx = forward ? 1 : -1; dy = 0;
	} else {
		x = 2 + ((rng() * (W - 4)) | 0);
		y = forward ? 0 : H - 1;
		dx = 0; dy = forward ? 1 : -1;
	}

	const added = [];
	const limit = Math.min((W + H) * 2, budget);  // a wander cannot run forever
	for (let step = 0; step < limit; step++) {
		if (x < 0 || y < 0 || x >= W || y >= H) break;
		const cell = y * W + x;
		if (cells.has(cell) && added.length) break;   // joined an existing run
		cells.add(cell);
		added.push(cell);
		// advance, with a sideways wobble about a third of the time
		if (rng() < 0.34) {
			if (horizontal) y += rng() < 0.5 ? 1 : -1;
			else x += rng() < 0.5 ? 1 : -1;
		} else {
			x += dx; y += dy;
		}
	}
	return added;
}

/**
 * Rivers routed over free ground (the player, 2026-10-07 18:3x: "instances of these creeks running through objects and dead-ending out in the open";
 * the lead's option C, 2026-10-08: under plain scenery allowed, never under anything visited, a pickup or a guard ring).
 * A river starts at a map edge, at water or at another river, and ends at one of those at least `minLen` tiles away; it never crosses a tile
 * `forbid` marks (an object's footprint, a guard's ring) nor closed ground (`open` 0, rock underground) nor water; one that cannot reach an
 * end is not laid. The way is the cheapest by a coarse noise field, which bends it the way the random wander did, and a tile beside a river
 * already laid costs more, so two rivers meet at an end rather than run side by side. Measured before this on the player's eight case maps: 109 of
 * 176 river ends in the open, 52% of river tiles under an object (the engine's own maps: 76 of 119 and 9%; the player's rule is stricter).
 * Returns the set of river cells.
 */
function routeRivers(W, H, rng, share, { forbid = null, water = null, open = null, under = null, nodes = null, road = null, mountain = null, lake = null, drawnLength = false, long = false, mouths = null } = {}) {
	const cells = new Set();
	const target = Math.round(W * H * share);
	if (target < 4) return cells;
	const N = W * H;
	// S060 (the player, 2026-11-02: "streams incorrectly interfacing with the beach"): with `mouths` (riverdelta.js findMouths) a river reaches the sea only where a delta fits: at a mouth's entry tile, from the tile behind
	// it; the mouth's other tiles are shut to every river. Without them (a bare grid) any tile beside water ends a river, as before. cells.mouths: the ones a river took.
	const mouthAt = new Map((mouths || []).map(m => [m.entry, m])), shutBy = new Uint8Array(mouths ? N : 0), took = cells.mouths = [];
	for (const m of mouths || []) for (const c of m.shut) shutBy[c] = 1;
	const free = c => (!forbid || !forbid[c]) && (!open || open[c]) && !(water && water[c]) && !(mouths && shutBy[c]);
	const intoMouth = (c, n) => { const m = mouthAt.get(n); return !m || m.from === c; };
	const take = path => { for (const c of path) if (mouthAt.has(c)) { took.push(mouthAt.get(c)); mouthAt.delete(c); } };
	// S345 (the player, 2026-11-19: "rivers should generally avoid roads, or perhaps run under them, but they should never run longwise under a road, that looks awful"):
	// a river may cross a road, one tile of it at a time, and never goes from a road tile to the next (that is a run along it), and no river starts or ends on a road.
	// The roads are laid before the rivers (generate.js), so `road` is the finished road layer. VMAPGEN_RIVER_ROAD=0 gives the earlier routing.
	if (process.env.VMAPGEN_RIVER_ROAD === '0') road = null;
	const onRoad = c => !!(road && road[c]);
	// a road tile is also refused when another river already crosses the road on the tile beside it: two rivers each crossing once, side by side where the road
	// steps, join into a river that runs two tiles along the road (the 8 runs of two on the 80-map grid, S345 follow-up, 2026-11-19)
	const roadRiverBeside = n => {
		if (!onRoad(n)) return false;
		const x = n % W, y = (n / W) | 0;
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && onRoad(v * W + u) && cells.has(v * W + u)) return true; }
		return false;
	};
	const alongRoad = (c, n) => (onRoad(c) && onRoad(n)) || roadRiverBeside(n);
	// S449 (the player, 2026-11-21: "IT CAN CROSS, BUT RUNNING UNDER IT, ACTUALLY UNDER IT AND PARALLEL WITH IT SHOULD NEVER HAPPEN"; S345 the same on 11-19): a river never runs parallel with a road. roadNear marks a tile on a
	// road or within one tile of it (eight ways); a path is refused when it has a run of roadNear tiles of more than two, or, when the run crosses the road (one road tile at most), of more than four: a crossing
	// is the approach, the road tile and the way out. The tiles cost more, so a river keeps off roads and crosses them only where it must. VMAPGEN_RIVER_PARALLEL=0 gives the S345 routing.
	const PARALLEL = !!road && process.env.VMAPGEN_RIVER_PARALLEL !== '0';
	const roadNear = new Uint8Array(PARALLEL ? W * H : 0);
	if (PARALLEL) for (let c = 0; c < W * H; c++) if (road[c]) { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) roadNear[v * W + u] = 1; } }
	const NEAR_COST = 10;
	// S780 (the player, 2026-12-26: "there's a river running paralllel with multiple roads"; the lead the same day: five tiles two tiles off look parallel): roadBy marks a tile within two of a road. A river
	// has at most four such tiles in a row, eight where it crosses the road; one that winds along it, a tile off and back again, passed for several crossings before (rulecheck R20)
	const roadBy = new Uint8Array(PARALLEL ? W * H : 0);
	if (PARALLEL) for (let c = 0; c < W * H; c++) if (roadNear[c]) { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) roadBy[v * W + u] = 1; } }
	const BY_COST = 3;
	const winds = path => { let run = 0, roads = 0; if (PARALLEL) for (const c of path) { if (!roadBy[c]) { run = 0; roads = 0; continue; } run++; if (onRoad(c)) roads++; if (run > (roads ? 8 : 4)) return true; } return false; };
	const parallelRun = path => {
		if (!PARALLEL) return false;
		let run = 0, roads = 0;
		for (const c of path) {
			if (!roadNear[c]) { run = 0; roads = 0; continue; }
			run++; if (onRoad(c)) roads++;
			if (roads > 1 || run > (roads ? 4 : 2)) return true;
		}
		return false;
	};
	// a path that doubles back across the road beside its own crossing (a U round the road's step) is no crossing either: refused when laid
	const touchesItself = path => {
		const on = new Set(path.filter(onRoad));
		for (const c of on) { const x = c % W, y = (c / W) | 0; for (const [dx, dy] of [[1, 0], [0, 1]]) { const u = x + dx, v = y + dy; if (u < W && v < H && on.has(v * W + u)) return true; } }
		return false;
	};
	// nor does one river, with those it joins, cross roads three times within 16 tiles (rulecheck R19): the crossings of it that do, none when it is fine
	const weaves = path => {
		const wet = new Set(path), q = [...path], on = [], far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
		for (let h = 0; h < q.length; h++) { const c = q[h], x = c % W, y = (c / W) | 0; if (onRoad(c)) on.push(c); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && cells.has(n) && !wet.has(n)) { wet.add(n); q.push(n); } } }
		return on.find(c => on.filter(d => far(c, d) <= 16).length >= 3 && path.includes(c));
	};
	// a coarse value noise, 0..1, one knot every 6 tiles
	const G = 6, gw = Math.ceil(W / G) + 2, gh = Math.ceil(H / G) + 2, knots = new Float32Array(gw * gh);
	for (let i = 0; i < knots.length; i++) knots[i] = rng();
	const noise = (x, y) => {
		const fx = x / G, fy = y / G, ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
		const k = (a, b) => knots[(iy + b) * gw + ix + a];
		const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
		return (k(0, 0) * (1 - sx) + k(1, 0) * sx) * (1 - sy) + (k(0, 1) * (1 - sx) + k(1, 1) * sx) * sy;
	};
	const cost = new Float32Array(N);
	// under plain scenery (the lead's option C, 2026-10-08) a river may pass, at a cost, so it keeps to open ground and ducks under a wall to cross it
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) cost[y * W + x] = 1 + 6 * noise(x, y) + (under && under[y * W + x] ? 5 : 0);
	const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
	const wetBeside = c => { if (!water) return false; const x = c % W, y = (c / W) | 0; return N4.some(([dx, dy]) => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < W && v < H && water[v * W + u]; }); };
	// a level with a sea (a body of 200 tiles or more): a river runs between water and water or another river, never to the map edge (the player,
	// 2026-10-12, his XL Mediterranean on Coldshadow, "strange creek beginning and ends": 6 of his rivers' 9 ends lay on the map edge and
	// 1 at the sea; the engine's own Coldshadow 144 with water has none on the edge). VMAPGEN_RIVER_SEA_ENDS=0 keeps the edge.
	let sea = false;
	if (water && process.env.VMAPGEN_RIVER_SEA_ENDS !== '0') {
		const seen = new Uint8Array(N);
		for (let c0 = 0; c0 < N && !sea; c0++) {
			if (!water[c0] || seen[c0]) continue;
			const q = [c0]; seen[c0] = 1;
			for (let h = 0; h < q.length; h++) { const c = q[h], x = c % W, y = (c / W) | 0; for (const [dx, dy] of N4) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && water[v * W + u] && !seen[v * W + u]) { seen[v * W + u] = 1; q.push(v * W + u); } } }
			if (q.length >= 200) sea = true;
		}
	}
	// where a river may end at the sea: at a mouth, or on any tile beside water where no mouths were looked for
	const seaEnd = c => (mouths ? mouthAt.has(c) : wetBeside(c));
	// nor does one begin or end at a mountain or a lake that stands on the beach: within two tiles of the water it reads as a river that stops short of the sea (39 of 103 ends at the sea on 20 water maps)
	const onBeach = new Uint8Array(mouths && water ? N : 0);
	if (onBeach.length) for (let c = 0; c < N; c++) if (water[c]) { const x = c % W, y = (c / W) | 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) onBeach[v * W + u] = 1; } }
	// and it keeps off the beach while there is another way (the player's picture of 11-02: a stream that runs along the shore before it stops; 47 tiles at the longest before S679, stock's longest 19)
	for (let c = 0; c < onBeach.length; c++) if (onBeach[c]) cost[c] += 10;
	const onEdge = c => { if (sea) return false; const x = c % W, y = (c / W) | 0; return x === 0 || y === 0 || x === W - 1 || y === H - 1; };
	const riverBeside = c => { const x = c % W, y = (c / W) | 0; return N4.some(([dx, dy]) => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < W && v < H && cells.has(v * W + u); }); };
	// a river joins one already laid only where the join closes no 2x2 ring of river tiles, and where the two do not add up to a longer run beside a road (S449: on Coldshadow seed 2 a wheel's excused tiles
	// and a second river's crossing made 10 in a row); a tile beside a river that is no such join is not run over (Opus Map Vision, 2026-12-21: rings 0.09 to 0.84 per 100 tiles on Golems)
	const ring4 = c => { const x = c % W, y = (c / W) | 0, on = (u, v) => u >= 0 && v >= 0 && u < W && v < H && cells.has(v * W + u); return [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dy]) => on(x + dx, y) && on(x, y + dy) && on(x + dx, y + dy)); };
	const nearBoth = c => PARALLEL && roadNear[c] && N4.some(([dx, dy]) => { const x = c % W + dx, y = ((c / W) | 0) + dy, n = y * W + x; return x >= 0 && y >= 0 && x < W && y < H && cells.has(n) && roadNear[n]; });
	const joins = c => riverBeside(c) && !(RULE && (ring4(c) || nearBoth(c)));
	// an end: free ground on the edge, beside water, or beside a river already laid
	// an end is in view: not under scenery
	const isEnd = c => free(c) && !onRoad(c) && !(under && under[c]) && (onEdge(c) || seaEnd(c) || riverBeside(c));
	// S679 (the player, 2026-10-12: "strange creek beginning and ends"; 2026-10-07: "dead-ending out in the open"): a river runs from a mountain to a lake, as the engine's do. It starts on a free tile
	// beside a mountain's picture and ends beside a lake's, at the sea, or in a river already laid; the map's edge takes one end of a river in EDGE_RIVERS of them, and of a wheel's river where nothing better is near (the originals: 8 percent of ends).
	// Without the two maps (a caller with a bare grid) the ends are the edge, water and other rivers, as before.
	const RULE = !!(mountain && lake);
	const beside = (m, c) => { const x = c % W, y = (c / W) | 0; return N4.some(([dx, dy]) => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < W && v < H && m[v * W + u]; }); };
	const inView = c => free(c) && !onRoad(c) && !(under && under[c]);
	// S780 (the player, 2026-12-26: "one that terminates on the road dead-end style (illegal as far as i knew)"): a river neither begins nor ends within a tile of a road. Its way was held off the roads, its two ends were not asked:
	// a mountain or a lake with a road beside it took the river up to the road, and there it stopped (rulecheck R22: 40 places on 32 of 84 Classic maps of 0.3.41)
	const offRoad = c => !(PARALLEL && roadNear[c]);
	const EDGE_RIVERS = 0.1, SPENT_AFTER = 120;
	const starts = [];
	for (let c = 0; c < N; c++) if (inView(c) && offRoad(c) && (RULE ? beside(mountain, c) && !mouthAt.has(c) && !onBeach[c] : onEdge(c) || seaEnd(c))) starts.push(c);
	const T =process.env.VMAPGEN_RIVER_TRACE ? { starts: starts.length, target, nogoal: 0, toolong: 0, laid: 0, skip: 0 } : null;
	if (!starts.length && !(nodes && nodes.length)) { if (T) console.error("[river] " + JSON.stringify(T)); return cells; }
	let failed = 0;
	const dist = new Float64Array(N), prev = new Int32Array(N);   // doubles, as the heap holds them: a float32 store skipped tiles
	// River nodes first, as the engine's RiverPlacer connects its nodes before anything (ObjectManager: a Water Wheel's visiting tile is
	// a river node; the engine's 98 maps: 158 of 159 wheels within a tile of a river, ours 4 of 81; the player, 2026-11-02, item 21). Each node
	// is the free ground beside one object; the cheapest way from any of it to an end (edge, water, a river) is laid, of any length.
	// S058 (the player, 2026-11-11: "we should determine if the water wheel is usually on a stream in VCMI, and make it so if so"; stock 145 of 145). The way was the cheapest one, and when it ran beside a road
	// (S449, parallelRun) the wheel's river was dropped with no second try: dry wheels 0 of 91 before that rule, 13 of 90 after it (Classic 144, Opus Map Vision, 2026-12-21). So the search obeys the rule:
	// a state is a tile and what parallelRun would know there, and the way found is the cheapest legal one. The search runs from the wheel: a run of road-near tiles may contain one road tile, up to three
	// tiles before it and two after it, four in all; without a road tile, two. A run of three with no road tile yet is open: only a road tile may follow it.
	// A wheel that stands beside a road may leave it: up to four road-near tiles from the wheel, the wheel's own among them, with no road tile, or four with the crossing. (Its first four tiles were not counted
	// at all until the lead's ruling of 2026-12-21, the player's "PARALLEL WITH IT SHOULD NEVER HAPPEN": Coldshadow seed 2 had 7 in a row, 2 of them on the road.) A wheel with no such way is named in cells.dryNodes,
	// and generate.js puts another building in its place (wheelswap.js).
	//   k 0..3: one to four road-near tiles from the wheel. 4: off the road's side. 5, 6, 7: one, two, three road-near tiles. 8..: a road tile met, run r (1..4), a tiles after it (0..2): 8 + (r - 1) * 3 + a.
	// S780 (the Reviewer and the lead, 2026-12-26: "a water wheel's river gets the same rule as the others"): and the state knows the run of tiles within two of a road (roadBy) as `winds` counts it, so the cheapest
	// way found keeps that rule too. Before, a wheel's river knew the tiles beside a road alone and ran nine tiles along one at two tiles (Classic 144, p3_144L2_s4).
	//   b 0: none. 1 to 4: so many, no road tile among them. 5 to 12: one to eight with a road tile among them. A state is (tile * KS + k) * BS + b.
	const BS = 13;
	const byStep = (b, n) => (!roadBy[n] ? 0 : b > 4 ? (b < 12 ? b + 1 : -1) : onRoad(n) ? b + 5 : b < 4 ? b + 1 : -1);
	const KS = PARALLEL ? 20 : 1, OPEN = 7;
	const step = (k, n) => {
		if (!PARALLEL) return 0;
		if (!roadNear[n]) return k === OPEN ? -1 : 4;
		if (k < 4) return onRoad(n) ? (k < 3 ? 8 + (k + 1) * 3 : -1) : k < 3 ? k + 1 : -1;
		if (k < 8) { const r = k - 4; return onRoad(n) ? 8 + r * 3 : r < 3 ? 5 + r : -1; }
		const r = ((k - 8) / 3 | 0) + 1, a = (k - 8) % 3;
		return onRoad(n) || r > 3 || a > 1 ? -1 : 8 + r * 3 + a + 1;
	};
	const tileOf = s => Math.floor(s / BS / KS);
	let nodeRivers = 0;
	const dry = [], dryNodes = [];
	for (const [gi, group] of (nodes || []).entries()) {
		if (group.some(c => cells.has(c))) continue;
		const src = group.filter(c => free(c) && !onRoad(c));
		let path = null;
		// it begins on a tile of the pool that is not beside a road where there is one with a legal way (S780); a pool that lies beside a road whole keeps its river at the wheel (S058)
		const away = src.filter(offRoad), firsts = away.length && away.length < src.length ? [away, src] : [src];
		for (const from of firsts) {
		if (path) break;
		// a way that comes back to its own road crossing further on (touchesItself) shuts that road tile to this wheel and is looked for again
		const shut = new Set();
		for (let turn = 0; turn < 12 && from.length && !path; turn++) {
			const sd = new Map(), sp = new Map();
			const hp = [];
			const hpush = (d, s) => { hp.push([d, s]); let i = hp.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (hp[p][0] <= hp[i][0]) break; [hp[p], hp[i]] = [hp[i], hp[p]]; i = p; } };
			const hpop = () => { const top = hp[0], last = hp.pop(); if (hp.length) { hp[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hp.length && hp[l][0] < hp[m][0]) m = l; if (r < hp.length && hp[r][0] < hp[m][0]) m = r; if (m === i) break; [hp[m], hp[i]] = [hp[i], hp[m]]; i = m; } } return top; };
			for (const c of from) { const s0 = (c * KS + (PARALLEL && !roadNear[c] ? 4 : 0)) * BS + (roadBy[c] ? 1 : 0); sd.set(s0, 0); hpush(0, s0); }
			let goal = -1, edgeGoal = -1, edgeAt = Infinity;
			const EDGE_PAY = 80;
			while (hp.length) {
				const [d, s] = hpop();
				if (d > sd.get(s)) continue;
				const c = tileOf(s), k = Math.floor(s / BS) % KS, b = s % BS;
				if (k !== OPEN && !onRoad(c) && (seaEnd(c) || joins(c) || (RULE && inView(c) && offRoad(c) && sp.has(s) && !onBeach[c] && (beside(lake, c) || beside(mountain, c))) || (!RULE && onEdge(c)))) { goal = s; break; }
				// the map's edge only when no better end comes within EDGE_PAY of it
				if (RULE && k !== OPEN && offRoad(c) && !onRoad(c) && onEdge(c) && edgeGoal < 0) { edgeGoal = s; edgeAt = d + EDGE_PAY; }
				if (edgeGoal >= 0 && d > edgeAt) break;
				const cx = c % W, cy = (c / W) | 0;
				// the last tiles of the way so far: a step beside one of them (its own last tile aside) would leave the road's side for a tile and come straight back, which the count alone allows
				const back = [];
				if (PARALLEL) for (let q = sp.get(s), i = 0; q !== undefined && i < 8; q = sp.get(q), i++) back.push(tileOf(q));
				for (const [dx, dy] of N4) {
					const u = cx + dx, v = cy + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const n = v * W + u;
					if (!free(n) || cells.has(n) || shut.has(n) || !intoMouth(c, n) || alongRoad(c, n) || (riverBeside(n) && !joins(n))) continue;
					if (back.some(q => Math.abs(q % W - u) + Math.abs(((q / W) | 0) - v) <= 1)) continue;
					const nk = step(k, n), nb = byStep(b, n);
					if (nk < 0 || nb < 0) continue;
					const nd = d + cost[n] + (roadNear[n] ? NEAR_COST : roadBy[n] ? BY_COST : 0), ns = (n * KS + nk) * BS + nb;
					if (!(nd >= sd.get(ns))) { sd.set(ns, nd); sp.set(ns, s); hpush(nd, ns); }
				}
			}
			if (goal < 0) goal = edgeGoal;
			if (goal < 0) break;
			const p0 = [];
			for (let s = goal; s !== undefined; s = sp.get(s)) p0.push(tileOf(s));
			if (touchesItself(p0)) { const on = p0.filter(onRoad), bad = on.find(c => on.some(q => q !== c && Math.abs(q % W - c % W) + Math.abs(((q / W) | 0) - ((c / W) | 0)) === 1)); shut.add(bad); continue; }
			{ const c = PARALLEL ? weaves(p0) : undefined; if (c !== undefined) { shut.add(c); continue; } }
			if (parallelRun(p0.slice(0, Math.max(0, p0.length - 4))) || winds([...p0].reverse())) { console.error(`[river] a wheel's way at (${p0[p0.length - 1] % W},${(p0[p0.length - 1] / W) | 0}) runs beside a road although its search forbids it: not laid`); break; }
			path = p0;
		}
		}
		if (!path) { const c = group[0]; dryNodes.push(gi); dry.push(c === undefined ? '?' : `(${c % W},${(c / W) | 0})${src.length ? '' : ' no free ground beside it'}`); continue; }
		for (const c of path) cells.add(c);
		take(path);
		nodeRivers++;
	}
	if (nodes && nodes.length) console.error(`[gen] rivers from ${nodeRivers} of ${nodes.length} water wheel(s)` + (dry.length ? `; ${dry.length} left dry, no way that keeps off the roads: ${dry.join(', ')}` : ''));
	cells.dryNodes = dryNodes;
	const TRIES = RULE ? 400 : 80;
	for (let tries = 0; tries < TRIES && cells.size < target && starts.length; tries++) {
		const s = starts[(rng() * starts.length) | 0];
		if (cells.has(s) || riverBeside(s)) continue;
		const sx = s % W, sy = (s / W) | 0;
		const toEdge = RULE && rng() < EDGE_RIVERS, toRock = long && RULE && rng() < 0.5;
		// S754R: where no lake, sea or river is left to run to, a river runs from one mountain to another, as a wheel's may: 2 of 12 maps of 36x36 had the same two rivers at River amount 2 as at 1, 290 of 400 tries with no end
		const spent = RULE && failed >= SPENT_AFTER;
		const ends = RULE ? c => inView(c) && (toEdge ? onEdge(c) && offRoad(c) : ((beside(lake, c) || ((toRock || spent) && beside(mountain, c))) && !onBeach[c] && offRoad(c)) || seaEnd(c) || joins(c)) : isEnd;
		// end to end 15 to 35% of the map's span: a river that reads as one, crossing a zone wall or two under its scenery
		// shorter after each try that found no end, down to 8 (an island is smaller than the span: the player's islands map had none)
		// a mountain and its lake are 5 to 14 tiles apart at the least (stock's rivers: median 23 to 38 tiles long, the originals' 17), nearer after many tries without one
		// drawnLength (a free layout): and the river is at most twice that long, a little more after each try without one. With no upper end the cheapest way from a mountain with no lake near it ran on to one far off or into another river
		// (Classic 144, 20 maps: 4.5 rivers a 10,000 land of 26 tiles at the median, 63 percent of the water in rivers over 60; the 159 originals 10.3, 17 and 25). Such a mountain is passed over and another drawn. A template's
		// rivers keep the engine's way: its Coldshadow 200 has 2.6 a 10,000 land, 80 percent of the water in rivers over 60.
		// long (a planned map, S752, rivercount.js 2026-12-25): the originals of its type have 0.97 rivers to 1,000 tiles of land, 8 / 16 / 27 tiles long and the longest of a map 41, ours 1.35 of 8 / 13 / 23; and of their ends 34 of 100 are at a mountain, 30 at a lake
		const draw = rng(), span = long ? 9 + 26 * draw * draw : 5 + 9 * draw, maxLen = RULE && drawnLength ? Math.round(2 * span * Math.pow(1.01, failed)) : Infinity;
		const minLen = RULE ? Math.max(5, Math.round(span * Math.pow(0.97, failed))) : Math.max(8, Math.round((W + H) * (0.15 + 0.2 * draw) * Math.pow(0.8, failed)));
		dist.fill(Infinity); prev.fill(-1);
		dist[s] = 0;
		// a binary heap of [cost, cell]
		const heap = [[0, s]];
		const push = (d, c) => { heap.push([d, c]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
		const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
		let goal = -1;
		while (heap.length) {
			const [d, c] = pop();
			if (d > dist[c]) continue;
			const cx = c % W, cy = (c / W) | 0;
			if (c !== s && ends(c) && Math.max(Math.abs(cx - sx), Math.abs(cy - sy)) >= minLen) { goal = c; break; }
			for (const [dx, dy] of N4) {
				const u = cx + dx, v = cy + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const n = v * W + u;
				if (!free(n) || cells.has(n) || !intoMouth(c, n) || alongRoad(c, n) || Math.abs(u - sx) + Math.abs(v - sy) >= maxLen) continue;
				if (RULE && riverBeside(n) && !(ends(n) && Math.max(Math.abs(u - sx), Math.abs(v - sy)) >= minLen)) continue;
				// short of the goal, a tile on the edge, beside water or beside a river is a way along it, not into it
				const along = (onEdge(n) || wetBeside(n) || riverBeside(n)) && Math.max(Math.abs(u - sx), Math.abs(v - sy)) < minLen ? 8 : 0;
				const nd = d + cost[n] + along + (PARALLEL ? (roadNear[n] ? NEAR_COST : roadBy[n] ? BY_COST : 0) : 0);
				if (nd < dist[n]) { dist[n] = nd; prev[n] = c; push(nd, n); }
			}
		}
		if (goal < 0) { failed++; if (T) T.nogoal++; continue; }
		const path = [];
		for (let c = goal; c >= 0; c = prev[c]) path.push(c);
		if (path.length > maxLen) { failed++; if (T) T.toolong++; continue; }
		// the river the network asked for, not much more: a river longer than what is left (and a quarter) is passed over and the next try is shorter
		if (cells.size + path.length > target * 1.25 + 4) { failed++; if (T) T.toolong++; continue; }
		if (touchesItself(path) || parallelRun(path) || winds(path) || (PARALLEL && weaves(path) !== undefined)) { failed++; if (T) T.nogoal++; continue; }
		for (const c of path) cells.add(c);
		take(path);
		if (T) T.laid++;
	}
	if (T) console.error("[river] " + JSON.stringify(T) + " cells " + cells.size);
	return cells;
}

/**
 * Lay rivers over a level until roughly `share` of it carries water.
 * Returns the set of river cells. With `route` (the tiles to keep off and the water), rivers are routed by routeRivers.
 */
function buildRiverNetwork(W, H, rng, share = 0.018, route = null) {
	if (route) return routeRivers(W, H, rng, share, route);
	const cells = new Set();
	const target = Math.round(W * H * share);
	if (target < 4) return cells;
	// A river wants to be long enough to read as one, so aim for a span and a
	// half each and let the total decide how many there are: one on a small
	// map, three or four on a large one.
	const each = Math.max(8, Math.round((W + H) * 0.75));
	for (let tries = 0; tries < 12 && cells.size < target; tries++)
		traceRiver(W, H, rng, cells, Math.min(each, target - cells.size + 2));
	return cells;
}

/**
 * What the finished level says to a river: { forbid, under, nodes, mountain, lake }, tiles of level li.
 * forbid: every visited object's tiles, every pickup's, every stack's 3x3, and the pictures of the mountains and lakes a river runs between (the player, 2026-10-07: no river under an
 * object or its guard's ring, and none that ends in the open). under: plain scenery (nothing to visit), which a river may pass beneath (the lead's option C).
 * nodes: per water wheel the tiles its river may begin on. mountain, lake: the pictures of the objects whose type is exactly `mountain` or `lake`, the engine's own river
 * source and sink (ObstaclePlacer.cpp 155 to 160, by type name, so a mod's count too and none is listed here). Only their blocked tiles, 80 percent drawn at the median; the
 * see-through ones round them are empty at the median, and a river that ended beside one stopped on grass a tile short of the water (2026-12-21, cover_BV.js).
 */
function riverGround(objects, li, W, H, road) {
	const { blockingCells, visitableCells } = require('./content');
	const forbid = new Uint8Array(W * H), under = new Uint8Array(W * H), mountain = new Uint8Array(W * H), lake = new Uint8Array(W * H);
	const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, mark = (x, y) => { if (inb(x, y)) forbid[y * W + x] = 1; };
	const wheelRule = process.env.VMAPGEN_WHEEL_RIVER !== '0';
	// S614 round 2: the tiles of a water wheel its pool is drawn over, the bottom row of its mask (BBA: the pool, the visiting tile among them); a river may begin under them
	const wheelPool = o => {
		const m = o.template.mask, last = m[m.length - 1], out = [];
		for (let j = 0; j < last.length; j++) if (last[j] === 'B' || last[j] === 'A') out.push([o.x - (last.length - 1 - j), o.y]);
		return out;
	};
	const wheels = [];
	for (const o of objects) {
		if ((o.l || 0) !== li || !o.template || !o.template.mask) continue;
		if (/^(monster|randomMonster)/.test(String(o.type))) {
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) mark(vx + dx, vy + dy);
			continue;
		}
		if (o.type === 'mountain' || o.type === 'lake') {
			const m = o.template.mask, to = o.type === 'lake' ? lake : mountain;
			m.forEach((row, r) => [...row].forEach((k, j) => { const x = o.x - (row.length - 1 - j), y = o.y - (m.length - 1 - r); if (k !== '0' && inb(x, y)) { forbid[y * W + x] = 1; if (k !== 'V') to[y * W + x] = 1; } }));
			continue;
		}
		const vis = visitableCells(o.template, o.x, o.y);
		if (!vis.length) { for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inb(x, y)) under[y * W + x] = 1; continue; }
		const wheel = o.type === 'waterWheel' && wheelRule;
		if (wheel) wheels.push(o);
		const door = wheel ? new Set([...vis, ...wheelPool(o)].map(([x, y]) => x + ',' + y)) : null;
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (!(door && door.has(x + ',' + y))) mark(x, y);
		// S614 (the player, 2026-11-28, his playtest map: "incorrect river start", a river ending on grass one tile short of a water wheel's pool): the wheel's
		// visiting tile lies on its pool and is where the engine's river starts (RiverPlacer takes the object's visitable position as the node), so a
		// river may lie on it; ours kept off every visiting tile and began beside the building's body, a tile off the pool
		if (!wheel) for (const [x, y] of vis) mark(x, y);
	}
	// a Water Wheel is a river node (the engine's ObjectManager). VMAPGEN_WHEEL_RIVER=0 off. S614: its own visiting tile, on its pool, is the river's first tile where nothing
	// forbids it (no stack's ring, no road); where something does, the pool's other tiles under the bottom row of the mask take the river (the lead, 2026-11-29: 18 of 128 wheel
	// river ends still stopped short); the free ground beside the body only where none of them is free
	const nodes = !wheelRule ? null : wheels.map(o => {
		const vis = visitableCells(o.template, o.x, o.y);
		const pool = [...vis, ...wheelPool(o)].filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x).filter(c => !forbid[c] && !(road && road[c]));
		if (pool.length) return [...new Set(pool)];
		const out = new Set();
		for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...vis]) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (inb(x + dx, y + dy)) out.add((y + dy) * W + x + dx);
		return [...out];
	});
	return { forbid, under, nodes, mountain, lake, wheels };
}

/**
 * A level's rivers with every wheel on one: the network is laid; a wheel no legal way leaves is replaced (`swap(wheel)`, wheelswap.js) and the network is laid again from the same draws, until none is dry.
 * rngOf() gives the river stream from its start. Returns { cells, swapped }.
 */
function riversForWheels(W, H, rngOf, share, ground, extra, swap) {
	const swapped = [];
	for (let turn = 0; ; turn++) {
		const on = ground(), cells = buildRiverNetwork(W, H, rngOf(), share, { ...on, ...extra }), dry = cells.dryNodes || [];
		if (!dry.length || !on.nodes || turn > 12) return { cells, swapped, places: on.mouths && on.mouths.length };
		for (const i of dry) { const o = on.wheels[i]; swapped.push(`(${o.x},${o.y})`); swap(o); }
	}
}

module.exports = { riversForWheels, buildRiverNetwork, traceRiver, routeRivers, riverGround };
