/**
 * startroads.js - every start town lies on the one road network (K, 2026-11-16, S277: green's town sat on an 11-tile piece of its own
 * and ended in open ground, while the other three starts shared a 698-tile piece; "path out routing completely failed, and that
 * player has an extremely unfair disadvantage").
 *
 * The road passes before this one each make a road that is right for the plan they saw; a later pass can still cut it (the zone
 * join scenery took a road tile, 2026-11-17, the cause on K's map: guardZoneJoins). This pass is the check at the end and the repair
 * for what is left: the pieces of road (eight-way connected) are counted per level, the piece most start towns touch is the network,
 * and each start that touches another piece or none gets a road to it, over open ground first and then over scenery that may go.
 * Before that, a start whose way out is a gate or monolith gets a road to it (S295).
 * A start with no walk at all to the network (water or rock between, an islands layout) is left, and says so. A start that has a walk
 * and still has no road after this is an error: the map is not written (VMAPGEN_START_ROAD_FAIL=0 only logs).
 */
'use strict';
const { stackTile } = require('./content');

const { route, addElbows, DIRS8 } = require('./roadnet');

const D8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const D4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];

// pieces of road: { of: Map(cell -> index), list: [[cells]] }
function roadPieces(R, W, H) {
	const of = new Map(), list = [];
	for (const c of R) {
		if (of.has(c)) continue;
		const k = list.length, q = [c];
		of.set(c, k);
		for (let h = 0; h < q.length; h++) {
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (const [dx, dy] of D8) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (R.has(m) && !of.has(m)) { of.set(m, k); q.push(m); }
			}
		}
		list.push(q);
	}
	return { of, list };
}

// the start towns of a level: owned towns, each with the cells its road would touch (a road tile within two of its anchor, the way
// the lead's reading and mapsight count it) and its visiting cells
function startTowns(plan, l, W, H, visitableCells) {
	const out = [];
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template || !/^(town|randomTown)$/.test(o.type) || !(o.options && o.options.owner)) continue;
		const vis = visitableCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
		out.push({ o, vis, at: [o.x, o.y] });
	}
	return out;
}

function touched(R, st, W, H) {
	const hit = new Set();
	const [ax, ay] = st.at;
	for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
		const x = ax + dx, y = ay + dy;
		if (x >= 0 && y >= 0 && x < W && y < H && R.has(y * W + x)) hit.add(y * W + x);
	}
	return hit;
}

/**
 * Which scenery may go for a road: a piece that keeps two grounds apart stays. Two grounds are apart where a hero walks from one to the other only through a fight (every stack's ring shut): scenery beside a doorway's
 * guard, taken for the road, let a hero walk past the guard (Coldshadow 144 sea seed 6, 123,45; the first form, 2026-12-22). A ground under 12 tiles with nothing in it is no ground of its own. Returns joins(pieces): do they, gone together, join two.
 * pastGuard: only grounds a hero comes to from one another by a fight count. Two that no way at all joins have no guard to walk past, and a start walled in by scenery alone has to be let out.
 */
function groundRule({ W, H, d, solid, decor, ring, goods, decorOf, pastGuard = false }) {
	const N = W * H;
	const of = new Int32Array(N).fill(-1), big = [];
	for (let s = 0; s < N; s++) {
		if (of[s] >= 0 || solid[s] || decor[s] || ring[s]) continue;
		const q = [s], id = big.length; let rich = false; of[s] = id;
		for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; if (goods[q[h]]) rich = true; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && of[n] < 0 && !solid[n] && !decor[n] && !ring[n]) { of[n] = id; q.push(n); } } }
		big.push(rich || q.length >= 12);
	}
	// by a fight: the pieces of ground with every stack beaten
	const wide = pastGuard ? new Int32Array(N).fill(-1) : null;
	if (wide) for (let s = 0, id = 0; s < N; s++) {
		if (wide[s] >= 0 || solid[s] || decor[s]) continue;
		const q = [s]; wide[s] = id;
		for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && wide[n] < 0 && !solid[n] && !decor[n]) { wide[n] = id; q.push(n); } } }
		id++;
	}
	const at = new Map(); if (wide) for (let c = 0; c < N; c++) if (of[c] >= 0 && !at.has(of[c])) at.set(of[c], wide[c]);
	return pieces => {
		const gone = new Set(pieces), open = new Set(), seen = new Set();
		for (const o of gone) for (const [x, y] of d.blockingCells(o.template, o.x, o.y)) { const c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && !solid[c] && !ring[c] && (decorOf.get(c) || []).every(k => gone.has(k))) open.add(c); }
		for (const s of open) {
			if (seen.has(s)) continue;
			const q = [s], met = new Set(); seen.add(s);
			for (let h = 0; h < q.length; h++) for (const [dx, dy] of D8) { const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, n = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || seen.has(n)) continue; if (of[n] >= 0 && big[of[n]]) { met.add(of[n]); continue; } if (open.has(n) || of[n] >= 0) { seen.add(n); q.push(n); } }
			if (met.size > 1 && (!wide || new Set([...met].map(k => at.get(k))).size < met.size)) return true;
		}
		return false;
	};
}

/**
 * Check and repair. d: { blockingCells, visitableCells, isDecor, clearScenery, blocked (the plan's blocked array) } .
 * Returns { starts, pieces, joined, tiles, cleared, noWalk: [colour], left: [colour], network }.
 */
function joinStartRoads(plan, W, H, l, d) {
	const R = plan.roadCells, N = W * H;
	const out = { starts: 0, pieces: 0, joined: 0, tiles: 0, cleared: 0, noWalk: [], left: [], network: 0 };
	// a level with no road tile left is looked at too: a cave start whose only roads led to portals that carry none had them all taken back, and the pass passed over it
	// (S295, K: "yes, they should all have a road out"; Classic 72x72 two players two levels seed 3, red at (59,59) below)
	if (!R) return out;
	const towns = startTowns(plan, l, W, H, d.visitableCells);
	out.starts = towns.length;
	if (!towns.length) return out;
	const water = l === 0 && plan.p && plan.p.water, om = plan.openMask;   // water lies on the surface only
	// ground the road may not use at all (a building, a mine, a town, a gate: anything that is not scenery, a pickup or a stack) and
	// scenery that may go for it
	const hard = new Uint8Array(N), decor = new Uint8Array(N), decorOf = new Map(), goods = new Uint8Array(N);   // goods: the tiles something stands on or is entered from (groundRule)
	for (let c = 0; c < N; c++) if ((water && water[c]) || (om && !om[c])) hard[c] = 1;
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		if (/^(randomMonster|monster)/.test(o.type)) continue;
		if (/^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox)/.test(o.type)) { for (const [x, y] of d.blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) goods[y * W + x] = 1; continue; }
		const cells = d.blockingCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H);
		const scen = d.isDecor && d.isDecor(o) && !d.visitableCells(o.template, o.x, o.y).length;
		for (const [x, y] of cells) {
			if (scen) { decor[y * W + x] = 1; if (!decorOf.has(y * W + x)) decorOf.set(y * W + x, []); decorOf.get(y * W + x).push(o); }
			else hard[y * W + x] = 1;
		}
		if (!scen) for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of D8) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) goods[v * W + u] = 1; }
	}
	// route() reads (blocked[l * N + c] & 1) as occupied: a level-offset array of this pass's own
	// S647 (Opus Map Vision on Headquarters 144x144 four players: 2 passages a map between zones the template does not link, stock 0; 31 of 34 carry a road): the
	// repair below laid its road by the shortest way over any open ground and scenery, through the wall between two zones no link joins, and the scenery it
	// cleared was that wall. line marks the ground within one tile of a zone another than its own that the template does not link to it (d.zone: each tile's
	// zone, d.linked: the pairs a*100000+b the plan opens); a road first tries without it. Always on.
	const zl = d.zone, line = zl && d.linked ? new Uint8Array(N) : null;
	// edge: any zone line; the strict try also leaves the scenery on those lines standing (a road crosses a linked border where the wall already has its opening, and
	// does not clear a wider one: the widest passage on linked borders went 1.5 to 1.75 with the first version, stock 1)
	const edge = line ? new Uint8Array(N) : null;
	if (line) for (let c = 0; c < N; c++) {
		const z = zl[c]; if (z < 0) continue;
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy; if (u < 0 || v < 0 || u >= W || v >= H) continue;
			const w = zl[v * W + u];
			if (w >= 0 && w !== z) { edge[c] = 1; if (!d.linked.has(z * 100000 + w)) line[c] = 1; }
		}
	}
	const mk = (withDecor, strict) => { const b = new Uint8Array((l + 1) * N); for (let c = 0; c < N; c++) if (hard[c] || (!withDecor && decor[c]) || (strict && (line[c] || (edge[c] && decor[c])))) b[l * N + c] = 1; return b; };
	// is there a walk at all (eight ways, over what a road could be laid on) from a cell to a set
	const walkTo = (from, goal) => {
		const seen = new Uint8Array(N), q = [];
		for (const c of from) if (!hard[c] && !seen[c]) { seen[c] = 1; q.push(c); }
		for (let h = 0; h < q.length; h++) {
			if (goal.has(q[h])) return true;
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (const [dx, dy] of D8) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!seen[m] && !hard[m]) { seen[m] = 1; q.push(m); }
			}
		}
		return false;
	};
	const colour = t => (t.o.options && t.o.options.owner) || '?';
	// A path out is a road to the rest of the map or a portal (a monolith or a gate) reached from the start's own ground with no stack in the way (K,
	// 2026-11-17, S294: "not necessarily always a road out, but a path out, yes. Could be also through a portal"). The start's ground: eight-way
	// walking from its town's door over ground no building stands on and no stack's ring covers; a portal whose visiting tile lies on it counts
	// (every portal here has its partner elsewhere: the pair passes keep a pair out of one pocket). VMAPGEN_START_PORTAL_OUT=0 counts roads only.
	const ringOf = new Uint8Array(N);
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !/^(monster|randomMonster)/.test(o.type)) continue;
		const [mx, my] = stackTile(o); for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = mx + dx, v = my + dy; if (u >= 0 && v >= 0 && u < W && v < H) ringOf[v * W + u] = 1; }
	}
	const portals = [];
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template || !/^(monolithTwoWay|monolithOneWayEntrance|subterraneanGate)/.test(o.type)) continue;
		for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) portals.push(y * W + x);
	}
	// S048 (the Checker's read of Coldshadow 200 six players two levels: four starts took 1,106,150 with no fight, the other two 239,550 and 423,500, because the four start zones walked
	// into each other over roads this repair laid): a portal end's own guard does not make it no way out. Every junction gate and monolith of a template is guarded, so no start had
	// "a path out by a portal", the repair joined each start to the network overland, across the walls of zones the template does not link, and the starts shared one free region.
	// The way to a portal end may now pass the ring of a stack within two tiles of the end (its guard: a hero fights it there). Always on.
	const nearPortal = new Uint8Array(N);
	const monAt = new Set();   // a stack standing ON a portal's visiting tile still shuts it (K, S294)
	for (const o of plan.objects || []) if ((o.l || 0) === l && /^(monster|randomMonster)/.test(o.type)) { const [mx, my] = stackTile(o); monAt.add(my * W + mx); }
	for (const p of portals) { const px = p % W, py = (p / W) | 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const u = px + dx, v = py + dy; if (u >= 0 && v >= 0 && u < W && v < H) nearPortal[v * W + u] = 1; } }
	const portalOut = t => {
		if (!portals.length || process.env.VMAPGEN_START_PORTAL_OUT === '0') return false;
		const seen = new Uint8Array(N), q = [];
		for (const c of t.vis) if (!seen[c]) { seen[c] = 1; q.push(c); }
		const want = new Set(portals);
		for (let h = 0; h < q.length; h++) {
			if (want.has(q[h]) && !monAt.has(q[h])) return true;
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (const [dx, dy] of D8) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (seen[m] || (ringOf[m] && !nearPortal[m])) continue;
				// a portal's own visiting tile is body to the hard grid: stand on it as a goal, do not walk on from it
				if (want.has(m)) { if (monAt.has(m)) continue; return true; }
				if (hard[m]) continue;
				seen[m] = 1; q.push(m);
			}
		}
		return false;
	};
	out.portal = [];
	for (const t of towns) if (portalOut(t)) out.portal.push(colour(t));
	// S277-GUARD (2026-12-22): this pass took scenery beside a guard for its road, and a hero walked past him: on published 0.3.38 (5SB0b, five players, seed 1) three of five starts met without a fight.
	// Scenery that keeps two grounds apart stays (groundRule), as in joinLinkRoads: the road looks for another way, under a doorway's guard if need be, which stops no road. A start with no such way
	// goes without, and is named (out.guarded)
	let rule = null, told = new Map();
	const stays = new Set(), shut = c => (decorOf.get(c) || []).some(o => { if (!told.has(o)) told.set(o, rule([o])); return stays.has(o) || told.get(o); });
	const search = (seeds, goal, fr, frD) => {
		if (!rule) { rule = groundRule({ W, H, d, solid: hard, decor, ring: ringOf, goods, decorOf, pastGuard: true }); told = new Map(); }
		const open = route(seeds, goal, W, H, fr, l, R, D4);
		if (open) return { path: open, withScenery: false };
		for (let turn = 0; turn < 12; turn++) {
			const b = frD.slice(); for (let c = 0; c < N; c++) if (decor[c] && !b[l * N + c] && !R.has(c) && shut(c)) b[l * N + c] = 1;
			const r = any(seeds, goal, fr, b), taken = r.path ? [...new Set(r.path.filter(c => !R.has(c)).flatMap(c => decorOf.get(c) || []))] : [];
			if (!r.path) r.guarded = !!any(seeds, goal, fr, frD).path;
			if (!taken.length || !rule(taken)) return r;
			for (const o of taken) stays.add(o);   // several pieces that open a way past a guard only together all stay
		}
		return { path: null, withScenery: false, guarded: true };
	};
	out.guarded = [];   // starts whose only way for a road opens a way past a guard: none is laid
	const any = (seeds, goal, fr, frD) => {
		let path = route(seeds, goal, W, H, fr, l, R, D4);
		let withScenery = false;
		if (!path) { path = route(seeds, goal, W, H, frD, l, R, D4); withScenery = !!path; }
		// a way that needs a diagonal step (two tiles meeting at a corner between blocked tiles): the eight-way run, with an elbow tile added where one is free
		// (36x36 eight players two levels seed 4x: pink's way to the others was corner steps only; the map was refused)
		if (!path) {
			const p8 = route(seeds, goal, W, H, frD, l, R, DIRS8, null, { elbow: 1.2, corner: 3 });
			if (p8) { path = addElbows(p8, W, H, frD, l); withScenery = true; }
		}
		return { path, withScenery };
	};
	// where a start's road begins: its road pieces, and with none at the door the open tiles a hero steps in from (the door tile itself is the building's, no road is laid from it:
	// a town with no road beside it had no tile to begin at and was given up)
	const seedsOf = (t, pieces) => {
		const s = [...new Set([...t.vis, ...pieces])].filter(c => !hard[c]);
		if (s.length) return s;
		const { allowedDirs } = require('./content');
		return [...new Set(t.vis.flatMap(c => allowedDirs(t.o.template).filter(([dx, dy]) => !dx !== !dy).map(([dx, dy]) => [c % W + dx, ((c / W) | 0) + dy]).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x)))].filter(c => !hard[c]);
	};
	const lay = path => {
		for (const c of path) {
			if (R.has(c)) continue;
			if (decor[c]) {
				const gone = new Set(decorOf.get(c) || []);
				if (gone.size && d.clearScenery) {
					d.clearScenery(plan, l, W, H, d.blocked, { gone });
					rule = null;   // the grounds are others now
					out.cleared += gone.size;
					for (const [k, v] of [...decorOf]) {
						const keep = v.filter(o => !gone.has(o));
						if (keep.length === v.length) continue;
						if (keep.length) decorOf.set(k, keep); else { decorOf.delete(k); decor[k] = 0; }
					}
				}
			}
			R.add(c); out.tiles++;
		}
	};
	// S295 (K: "yes, they should all have a road out"; S294: "Could be also through a portal"): every start's own road leaves its zone or reaches a gate or monolith. A start with a walk to a portal was
	// let off the network below, and its road could end anywhere in its zone (p4_144L2_s3 green, 19 tiles, on group 1's build; Coldshadow 200 seed 10 orange, 101 tiles). Every start is looked at once the network is
	// joined below, one joined to another start only as well, and gets a road to the
	// nearest way out: a portal's approach, or a road that leads out already. Out is neutral ground (S638, a road that only runs into another player's base): another start's zone does not count, nor a
	// portal whose other end stands in one (d.comesOut, by its exit for a one-way entrance), and the way there keeps off those zones. Only where no such way exists does any zone or portal do, named in
	// roadOutFallback: a start is never left without its road. First by a way that keeps off every line with a zone the template does not link (S647, S048), any way only where none is.
	out.roadOut = [];
	out.noRoadOut = [];
	out.roadOutFallback = [];
	out.portals = [];   // the gates and monoliths these roads lead to
	const leadOut = () => {
		if (!zl) return out;
		const { allowedDirs } = require('./content'), fronts = new Map(), anyFront = new Map(), portalAt = new Map();   // approach tile -> the portal's own tile: of a portal that comes out on neutral ground, of any portal
		const homes = new Map(towns.map(t => [t, zl[t.vis[0]]]));
		for (const o of plan.objects || []) {
			if ((o.l || 0) !== l || !o.template || !/^(monolithTwoWay|monolithOneWayEntrance|subterraneanGate)/.test(o.type)) continue;
			const good = !d.comesOut || d.comesOut(o);
			for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) {
				if (monAt.has(y * W + x)) continue;
				portalAt.set(y * W + x, o);
				for (const [dx, dy] of allowedDirs(o.template)) { const u = x + dx, v = y + dy, c = v * W + u; if (!dx !== !dy && u >= 0 && v >= 0 && u < W && v < H && !hard[c]) { anyFront.set(c, y * W + x); if (good) fronts.set(c, y * W + x); } }
			}
		}
		const doors = new Set(fronts.values()), anyDoor = new Set(anyFront.values());
		for (const t of towns) {
			const P = roadPieces(R, W, H), z = homes.get(t), others = new Set([...homes].filter(([q]) => q !== t).map(([, v]) => v).filter(v => v !== z)), own = new Set([...touched(R, t, W, H)].map(c => P.of.get(c)));
			const leads = cells => cells.some(c => doors.has(c) || (zl[c] >= 0 && zl[c] !== z && !others.has(zl[c]) && !anyDoor.has(c))), leadsAny = cells => cells.some(c => anyDoor.has(c) || (zl[c] >= 0 && zl[c] !== z));
			if ([...own].some(k => leads(P.list[k]))) continue;
			const seeds = seedsOf(t, [...own].flatMap(k => P.list[k]));
			const goals = (f, good) => { const g = new Set(f.keys()); P.list.forEach((cells, k) => { if (!own.has(k) && good(cells)) for (const c of cells) g.add(c); }); return g; };
			// the grid with the other starts' zones shut
			const keepOff = b => { for (let c = 0; c < N; c++) if (others.has(zl[c])) b[l * N + c] = 1; return b; };
			const goal = goals(fronts, leads);
			let path = line ? search(seeds, goal, keepOff(mk(false, true)), keepOff(mk(true, true))).path : null, f = fronts, guarded = false;
			if (!path) ({ path } = search(seeds, goal, keepOff(mk(false)), keepOff(mk(true))));
			if (!path) {
				out.roadOutFallback.push(colour(t));
				if ([...own].some(k => leadsAny(P.list[k]))) continue;   // its road leads into another start's zone, and nothing better can be laid
				const any = goals(anyFront, leadsAny); f = anyFront;
				path = line ? search(seeds, any, mk(false, true), mk(true, true)).path : null;
				if (!path) ({ path, guarded } = search(seeds, any, mk(false), mk(true)));
			}
			if (!path) { out.noRoadOut.push(colour(t)); if (guarded) out.guarded.push(colour(t)); continue; }
			lay(path);
			const end = path[path.length - 1];
			if (f.has(end)) { const q = f.get(end); if (!R.has(q)) { R.add(q); out.tiles++; } if (portalAt.has(q)) out.portals.push(portalAt.get(q)); }
			out.roadOut.push(colour(t));
		}
		return out;
	};
	if (towns.length < 2 || !R.size) return leadOut();
	for (let round = 0; round < towns.length + 1; round++) {
		const free = mk(false), freeDecor = mk(true), freeS = line ? mk(false, true) : null, freeDecorS = line ? mk(true, true) : null;
		const P = roadPieces(R, W, H);
		out.pieces = P.list.length;
		const hits = towns.map(t => { const s = new Set(); for (const c of touched(R, t, W, H)) s.add(P.of.get(c)); return s; });
		// the network: the piece the most starts touch (the larger on a tie)
		const votes = new Map();
		for (const s of hits) for (const k of s) votes.set(k, (votes.get(k) || 0) + 1);
		let main = -1;
		for (const [k, n] of votes) if (main < 0 || n > votes.get(main) || (n === votes.get(main) && P.list[k].length > P.list[main].length)) main = k;
		if (main < 0) main = 0;
		if (round === 0) out.network = P.list[main] ? P.list[main].length : 0;
		const off = towns.filter((t, i) => !hits[i].has(main) && !out.portal.includes(colour(t)) && !out.noWalk.includes(colour(t)) && !out.left.includes(colour(t)));
		if (!off.length) break;
		const goal = new Set(P.list[main]);
		// the start with the shortest way first, one per round (a join can serve the next)
		let best = null;
		for (const t of off) {
			const i = towns.indexOf(t);
			const src = new Set(t.vis);
			for (const k of hits[i]) for (const c of P.list[k]) src.add(c);
			const seeds = seedsOf(t, src);
			const find = (fr, frD) => search(seeds, goal, fr, frD);
			// first a way that keeps off every zone line with an unlinked zone, then the old way when none exists (a start is never left without its road for it)
			let guarded = false, { path, withScenery } = line ? find(freeS, freeDecorS) : { path: null, withScenery: false };
			const strict = !!path;
			if (!path) ({ path, withScenery, guarded } = find(free, freeDecor));
			if (!path) {
				if (guarded) out.guarded.push(colour(t));
				if (walkTo(src, goal)) out.left.push(colour(t)); else out.noWalk.push(colour(t));
				continue;
			}
			if (!best || path.length < best.path.length) best = { t, path, withScenery, strict };
		}
		if (!best) break;
		lay(best.path);
		out.joined++;
		if (best.strict) out.strict = (out.strict || 0) + 1;
	}
	return leadOut();
}

/**
 * Link roads (S650 bug, the lead 2026-12-03: two of 20 two-level Coldshadow 200 maps, seeds 6 and 19, had a start whose road reached only its own door zone). Since the start-road
 * repair no longer joins a start overland when it has a path out by a portal (S048), the underground roads alone carry a start to the middle, and on those maps the road
 * of a linked zone pair stopped at the doorway: the 18 side ran up to the doorway guard of 17-18 and the 17 side had none within 20 tiles, so zone 17's road, its door zone's and the
 * gates' belonged to different pieces. For every linked pair of zones (d.links: [a, b] zone numbers) whose two zones both have road but no one piece in both, a road is laid
 * between the two main pieces over ground of those two zones only (a doorway guard's tile is passable: the road runs under it as the engine's does), at most 400 tiles long (seed 19 needed 181: the junction cave is a long thin way).
 * d.doors (Map from "a,b" to the tiles of that link's doorway): the road crosses the zone line there and nowhere else, so no wall between two zones opens (S277, 2026-12-22: on 5e3a90fa 34 of the 681 links a
 * template gives a road had none across the line, and 27 of 360 starts stood off their map's road net; the engine's maps 0 of 330).
 * VMAPGEN_LINK_ROADS=0 skips it. Returns { pairs, joined, tiles, cleared, left }.
 */
function joinLinkRoads(plan, W, H, l, d) {
	const R = plan.roadCells, N = W * H, zl = d.zone;
	const out = { pairs: 0, joined: 0, tiles: 0, cleared: 0, left: 0 };
	if (process.env.VMAPGEN_LINK_ROADS === '0' || !R || !R.size || !zl || !d.links || !d.links.length) return out;
	const water = l === 0 && plan.p && plan.p.water, om = plan.openMask;
	const hard = new Uint8Array(N), decor = new Uint8Array(N), loot = new Uint8Array(N), decorOf = new Map();
	const solid = new Uint8Array(N), ring = new Uint8Array(N), goods = new Uint8Array(N);   // for the walk without a fight: what shuts a tile but scenery, the stacks' rings, the tiles something stands on or is entered from
	for (let c = 0; c < N; c++) if ((water && water[c]) || (om && !om[c])) hard[c] = solid[c] = 1;
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		if (/^(randomMonster|monster)/.test(o.type)) { const [mx, my] = stackTile(o); for (const [dx, dy] of [[0, 0], ...D8]) { const x = mx + dx, y = my + dy; if (x >= 0 && y >= 0 && x < W && y < H) ring[y * W + x] = 1; } continue; }
		if (/^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox)/.test(o.type)) { for (const [x, y] of d.blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) loot[y * W + x] = goods[y * W + x] = 1; continue; }
		const cells = d.blockingCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H);
		const scen = d.isDecor && d.isDecor(o) && !d.visitableCells(o.template, o.x, o.y).length;
		for (const [x, y] of cells) {
			if (scen) { decor[y * W + x] = 1; if (!decorOf.has(y * W + x)) decorOf.set(y * W + x, []); decorOf.get(y * W + x).push(o); }
			else hard[y * W + x] = solid[y * W + x] = 1;
		}
		if (!scen) for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of D8) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) goods[v * W + u] = 1; }
		// and no road over a portal's picture (S477): its see-through tiles too, but for a road that lies there
		if (/^(monolith|subterraneanGate)/.test(o.type)) o.template.mask.forEach((r, i) => [...r].forEach((k, j) => { const x = o.x - (r.length - 1 - j), y = o.y - (o.template.mask.length - 1 - i), c = y * W + x; if (k !== '0' && x >= 0 && y >= 0 && x < W && y < H && !R.has(c)) hard[c] = 1; }));
	}
	const MAX = 400;
	const grounds = () => groundRule({ W, H, d, solid, decor, ring, goods, decorOf });
	for (const [a, b] of d.links) {
		out.pairs++;
		const P = roadPieces(R, W, H);
		const tally = z => { const m = new Map(); for (const c of R) if (zl[c] === z) { const k = P.of.get(c); m.set(k, (m.get(k) || 0) + 1); } return m; };
		const ma = tally(a), mb = tally(b);
		if (!ma.size || (!mb.size && !d.toDoor)) continue;
		if (!d.mine && [...ma.keys()].some(k => mb.has(k))) continue;       // one piece reaches both zones: joined (d.mine: the tiles of one net, which is the one to be joined, whatever other piece reaches both)
		// from every road tile of one zone to every road tile of the other: the shortest way is the one across the doorway (the two zones share no piece, so any such way joins two pieces);
		// the first version took each zone's largest piece and needed 181 tiles on seed 19 where the pieces' ends lay 3 tiles apart
		// (d.toDoor: a zone with no road yet is entered as far as its side of the doorway, where the next link of a chain goes on)
		const goal = new Set([...R].filter(c => zl[c] === b && !(d.mine && d.mine.has(c)) && !(d.aim && !d.aim.has(c))));
		if (!goal.size) for (const c of (d.doors && d.doors.get(d.doors.has(`${a},${b}`) ? `${a},${b}` : `${b},${a}`)) || []) if (zl[c] === b && !hard[c]) goal.add(c);
		if (!goal.size && d.doors) for (const c of d.doors.get(d.doors.has(`${a},${b}`) ? `${a},${b}` : `${b},${a}`) || []) for (const [dx, dy] of D8) { const x = c % W + dx, y = ((c / W) | 0) + dy, n = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && zl[n] === b && !hard[n]) goal.add(n); }
		// the wall between the two: the tiles of either zone that touch the other, but for the doorway and a tile round it. A tile with no scenery on it is wall only where open floor of the other zone lies beside it (a second
		// way over the line): the passage of a doorway often runs along the line for some tiles, and shut there the road found no way through a door every hero walks (3SM3d 13-7, the first form)
		const door = d.doors && (d.doors.get(`${a},${b}`) || d.doors.get(`${b},${a}`)), atDoor = c => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy; if (x >= 0 && y >= 0 && x < W && y < H && door.has(y * W + x)) return true; } return false; };
		const wall = c => {
			if (!door || R.has(c) || atDoor(c)) return false;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy, n = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || zl[n] === zl[c] || (zl[n] !== a && zl[n] !== b)) continue; if (decor[c] || (!hard[n] && !decor[n])) return true; }
			return false;
		};
		const joins = grounds(), stays = new Set(), told = new Map(), piece = c => (decorOf.get(c) || []).some(o => { if (!told.has(o)) told.set(o, joins([o])); return stays.has(o) || told.get(o); });
		const mk = (withDecor, underLoot) => { const bl = new Uint8Array((l + 1) * N); for (let c = 0; c < N; c++) if (hard[c] || (decor[c] && (!withDecor || (zl[c] !== a && zl[c] !== b) || (!R.has(c) && piece(c)))) || (!underLoot && loot[c] && !R.has(c)) || (zl[c] !== a && zl[c] !== b) || wall(c)) bl[l * N + c] = 1; return bl; };
		const seeds = [...R].filter(c => zl[c] === a && !hard[c] && (!d.mine || d.mine.has(c)));
		// over open floor first and round the loot, under loot only where there is no other way (a pile on a road reads as one that shuts it), and scenery goes only where neither is
		// (several pieces that open a way past a guard only together all stay, and the road looks for another way)
		let path = null;
		for (let turn = 0; turn < 12; turn++) {
			path = null;
			for (const bl of [mk(false, false), mk(false, true), mk(true, false), mk(true, true)]) { path = route(seeds, goal, W, H, bl, l, R, D4); if (path) break; }
			if (!path) { const freeDecor = mk(true, true), p8 = route(seeds, goal, W, H, freeDecor, l, R, DIRS8, null, { elbow: 1.2, corner: 3 }); if (p8) path = addElbows(p8, W, H, freeDecor, l); }
			const taken = path ? [...new Set(path.filter(c => !R.has(c)).flatMap(c => decorOf.get(c) || []))] : [];
			if (!taken.length || !joins(taken)) break;
			for (const o of taken) stays.add(o);
			path = null;
		}
		if (!path || path.length > MAX) { out.left++; (out.leftWhy || (out.leftWhy = [])).push(`${a}-${b} ${path ? 'length ' + path.length : 'no way over those two zones'}`); continue; }
		for (const c of path) {
			if (R.has(c)) continue;
			if (decor[c]) {
				const gone = new Set(decorOf.get(c) || []);
				if (gone.size && d.clearScenery) {
					d.clearScenery(plan, l, W, H, d.blocked, { gone });
					out.cleared += gone.size;
					for (const [k, v] of [...decorOf]) {
						const keep = v.filter(o => !gone.has(o));
						if (keep.length === v.length) continue;
						if (keep.length) decorOf.set(k, keep); else { decorOf.delete(k); decor[k] = 0; }
					}
				}
			}
			R.add(c); out.tiles++;
		}
		out.joined++;
	}
	return out;
}

/**
 * The road nets the towns of a map hang on (S277): the road pieces of every level (eight ways), joined where a pair of two-way monoliths or gates has a road within a tile of both entrances. Returns { nets: the number of nets
 * with a town, of(l, c): the net of a road tile, towns, roots: the nets that have a town }. A town with no road within a tile of its gate is a net of its own. Towns a spare start zone yields (plan.yielded) are taken off at the write and do not count.
 */
function townNets(plans, W, H, d) {
	const N = W * H, id = new Map(), parent = [], find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
	plans.forEach((pl, l) => { if (!pl.roadCells) return; const P = roadPieces(pl.roadCells, W, H), at = new Map(); for (const [c, k] of P.of) { if (!at.has(k)) { at.set(k, parent.length); parent.push(parent.length); } id.set(l * N + c, at.get(k)); } });
	const near = (o, l) => { const s = new Set(); for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy, k = id.get(l * N + v * W + u); if (u >= 0 && v >= 0 && u < W && v < H && k !== undefined) s.add(k); } return [...s]; };
	const merge = list => { for (let i = 1; i < list.length; i++) parent[find(list[0])] = find(list[i]); }, kinds = new Map(), gates = [], towns = [];
	plans.forEach((pl, l) => { const off = new Set(pl.yielded || []); for (const o of pl.objects || []) { if ((o.l || 0) !== l || !o.template || !o.template.mask || off.has(o)) continue;
		if (o.type === 'monolithTwoWay') { const k = String(o.subtype); if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push([o, l]); } else if (o.type === 'subterraneanGate') gates.push([o, l]); else if (/^(town|randomTown)$/.test(o.type)) towns.push([o, l]); } });
	const pair = (a, b) => { const p = near(...a), q = near(...b); merge(p); merge(q); if (p.length && q.length) merge([p[0], q[0]]); };
	for (const list of kinds.values()) for (let k = 1; k < list.length; k++) pair(list[0], list[k]);
	// the engine's pairing of gates (CGSubterraneanGate::postInit): each takes the nearest free one on a deeper level
	gates.sort((a, b) => a[1] - b[1] || a[0].y - b[0].y || a[0].x - b[0].x); const used = new Set();
	for (const g of gates) { if (used.has(g)) continue; used.add(g); let best = null, far = Infinity; for (const h of gates) if (!used.has(h) && h[1] > g[1]) { const e = (h[0].x - g[0].x) ** 2 + (h[0].y - g[0].y) ** 2; if (e < far) { far = e; best = h; } } if (best) { used.add(best); pair(g, best); } }
	for (const t of towns) merge(near(...t));
	const roots = new Set(); let alone = 0; for (const t of towns) { const p = near(...t); if (p.length) roots.add(find(p[0])); else alone++; }
	return { nets: roots.size + alone, towns: towns.length, roots, of: (l, c) => { const k = id.get(l * N + c); return k === undefined ? -1 : find(k); } };
}

/**
 * Where a map's towns hang on more than one road net, the links of level l that carry a road (an opening of kind openRoad, or one of whose template links has a road) and join two nets get one through their doorway (joinLinkRoads), until the towns are on one net or no
 * such link is left. A map whose towns hang together comes back untouched. Returns { before, after, joined, tiles, cleared, leftWhy }.
 */
function joinTownNets(plans, l, W, H, d) {
	const pl = plans[l], out = { before: 0, after: 0, joined: 0, tiles: 0, cleared: 0, leftWhy: [] };
	// a player who sets fewer passages with road keeps them away: below the template's own weight (every template's is the default) templateConnections takes roads off links, and this pass laid them again (Coldshadow 108 seed 1 at
	// 0.02: 875 road tiles without it, 1,069 with it; road-share.test.js). The value asked is the settled one, plan.p, after "Template" and "Random", by templateConnections' own sum (plan.js)
	if (fewerRoads(pl.p)) return out;
	let now = townNets(plans, W, H, d);
	out.before = out.after = now.nets;
	if (now.nets <= 1 || !pl.zone || !pl.roadCells) return out;
	// a template may link two zones several times, one link with a road and the others without; ours make one doorway of them, and the last link named decided its kind (plan.js templateConnections): 15 of the 34 links no road
	// crossed on the template sweep. The settled links themselves are asked (d.connections, zone numbers by level in aRef and bRef): a doorway carries a road when one of its links does
	const roaded = new Set((d.connections || []).filter(c => c.road === true && c.aRef && c.bRef && c.aRef.l === l && c.bRef.l === l).map(c => (c.aRef.i < c.bRef.i ? `${c.aRef.i}-${c.bRef.i}` : `${c.bRef.i}-${c.aRef.i}`)));
	const doors = new Map(), links = [];
	for (const op of pl.openings || []) if ((op.kind === 'openRoad' || (op.kind !== 'portal' && roaded.has(op.a < op.b ? `${op.a}-${op.b}` : `${op.b}-${op.a}`))) && op.hole && op.hole.length) { const k = `${op.a},${op.b}`; if (!doors.has(k)) { doors.set(k, new Set()); links.push([op.a, op.b]); } for (const c of op.hole) doors.get(k).add(c); }
	const blocked = new Uint8Array((l + 1) * W * H);
	for (const o of pl.objects || []) if ((o.l || 0) === l && o.template && o.template.mask && !d.REMOVABLE_TYPES.has(o.type)) for (const [x, y] of d.blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) blocked[l * W * H + y * W + x] = 1;
	const next = new Map(); for (const [a, b] of links) for (const [u, v] of [[a, b], [b, a]]) { if (!next.has(u)) next.set(u, []); next.get(u).push(v); }
	const dead = new Set(), key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);
	// from the zones of one net over the links that carry a road to the nearest zone of another, through zones no road enters yet: the engine's roads run through such a zone, ours stopped before it (Around A Marsh: three
	// links in a row). The whole chain is laid, or, where one link of it finds no way, nothing of it
	for (let turn = 0; turn < 40 && now.nets > 1; turn++) {
		const nets = new Map(); for (const c of pl.roadCells) { const z = pl.zone[c]; if (!nets.has(z)) nets.set(z, new Set()); nets.get(z).add(now.of(l, c)); }
		let best = null;
		for (const root of now.roots) {
			const from = new Map(), q = []; for (const [z, s] of nets) if (s.has(root)) { from.set(z, -1); q.push(z); }
			// a zone with road of two town nets, in pieces that do not meet: joined on its own ground, no zone line is crossed (the engine's roads of a zone are one piece, RoadPlacer.cpp)
			const own = q.find(z => !dead.has(key(z, z)) && [...nets.get(z)].some(k => k !== root && now.roots.has(k)));
			if (own !== undefined) { best = [[own, own]]; best.root = root; break; }
			for (let h = 0; h < q.length; h++) {
				const z = q[h]; let hit = false;
				for (const v of next.get(z) || []) { if (from.has(v) || dead.has(key(z, v))) continue; from.set(v, z); if (nets.has(v)) { hit = v; break; } q.push(v); }
				if (hit !== false) { const chain = []; for (let v = hit; from.get(v) !== -1; v = from.get(v)) chain.unshift([from.get(v), v]); if (!best || chain.length < best.length) { best = chain; best.root = root; } break; }
			}
		}
		if (!best) break;
		// the last zone of the chain is entered to a town's net where it has one, else to any piece of road
		const last = best[best.length - 1][1], towned = new Set([...pl.roadCells].filter(c => pl.zone[c] === last && now.of(l, c) !== best.root && now.roots.has(now.of(l, c))));
		const lay = (plan, clear) => { const sum = { tiles: 0, cleared: 0, bad: null, why: [] }, mine = new Set([...pl.roadCells].filter(c => now.of(l, c) === best.root));
			const grow = () => { const q = [...mine]; for (let h = 0; h < q.length; h++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, n = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && plan.roadCells.has(n) && !mine.has(n)) { mine.add(n); q.push(n); } } };
			for (const [a, b] of best) { const r = joinLinkRoads(plan, W, H, l, { ...d, clearScenery: clear, blocked, zone: pl.zone, links: [[a, b]], doors, toDoor: true, mine, aim: b === last && towned.size ? towned : null }); grow(); sum.tiles += r.tiles; sum.cleared += r.cleared; if (!r.joined) { sum.bad = [a, b]; sum.why = r.leftWhy || [`${a}-${b} no road to begin at`]; break; } } return sum; };
		const dry = lay({ ...pl, roadCells: new Set(pl.roadCells) }, (p, l2, w2, h2, b2, { gone }) => { p.objects = p.objects.filter(o => !gone.has(o)); return gone.size; });
		if (dry.bad) { dead.add(key(...dry.bad)); out.leftWhy.push(...dry.why); continue; }
		const r = lay(pl, d.clearScenery);
		out.tiles += r.tiles; out.cleared += r.cleared; out.joined += best.length; now = townNets(plans, W, H, d);
	}
	out.after = now.nets;
	return out;
}

/** Whether the player asks for fewer passages with road than the default: templateConnections' own sum (plan.js), on the settled value. The lobby's slider goes in steps of 0.05 and the default is 0.26: its first notch towards more road gives 0.25, so a weight less than half a notch from the default is the default (S754, 2026-12-26). */
function fewerRoads(p) {
	const { BIOME_DEFAULTS: B0 } = require('./biomes'), q = p || {}, road = Math.abs(q.openPathRoad - B0.openPathRoad) < 0.025 ? B0.openPathRoad : q.openPathRoad;
	return road / (q.openPathNoRoad + road || 1) < B0.openPathRoad / (B0.openPathNoRoad + B0.openPathRoad);
}
/** The linked pairs of a level's lands whose roads joinLinkRoads makes one, [[a, b], ...]: every opening but a portal; where the player asks for fewer passages with road, not one that has none, or the pass laid again what the setting had taken away (Coldshadow 108, S754, 2026-12-26). */
function linkPairs(openings, p) {
	const few = fewerRoads(p), k = new Set((openings || []).filter(o => o.kind !== 'portal' && !(few && o.kind === 'openNoRoad')).map(o => Math.min(o.a, o.b) * 100000 + Math.max(o.a, o.b)));
	return [...k].map(c => [Math.floor(c / 100000), c % 100000]);
}

module.exports = { linkPairs, joinStartRoads, joinLinkRoads, joinTownNets, townNets, roadPieces, startTowns };
