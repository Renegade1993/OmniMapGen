/**
 * latescenery.js - on a template map's surface the loot goes down before the scenery, as in the engine (S654, S166, S195; the lead's decision of 2026-12-21 23:27). The engine shuts one tile along every zone line
 * (createBorder) and the ground too far from the zone's ways (Zone::fractalize), places its treasures, and only then covers what is shut or left with obstacles (ObstaclePlacer after TreasurePlacer). Ours laid the
 * whole depth of its walls, its packs and its ridges first: on Golems Aplenty 72 they took 35 to 40 percent of a zone before the first pile, and the banks found no room.
 *
 * liftScenery takes the level's scenery off the plan and shuts in its place the line's own tiles that were closed and the far ground. The fill then runs as ever: to it a shut tile is a wall. layScenery puts the
 * pieces back in their order where they still fit, covers every tile of the line that is still bare, and opens the rest. A line is never open in between: a shut tile is only given up to the piece that covers it.
 */
'use strict';

const { wallClusters, singleTemplate } = require('./decor');
const { blockingCells, visitableCells, footprintFits, footprintBlock, makeConnectivityGuard, OCCUPIED, RESERVED, APPROACH } = require('./content');
const { barrierTemplate } = require('./economy');

const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

/** The engine's cut (Zone::fractalize): the squared distance from a zone's ways past which its ground is shut, from the worth and the number of its treasures. */
function farCut(bands, underground = false) {
	const bs = (bands || []).filter(b => b.density > 0), worth = bs.reduce((s, b) => s + (b.min + b.max) / 2 * b.density / 1000, 0), density = bs.reduce((s, b) => s + b.density, 0);
	let span = underground ? 0.3 : 0.45;
	if (worth > 250) span *= 0.6 + Math.max(0, 600 - worth) / 350 * 0.4;
	else if (worth < 100) span = Math.max(0.15, span * (0.5 + 0.5 * worth / 100));
	if (density <= 10) span = Math.min(span, 0.1 + 0.01 * density);
	return 81 * span;
}

/** How far (squared) a tile of a zone may lie from a way before the engine runs one to it: nine tiles, less in a zone of much treasure. */
function freeReach(bands) {
	const worth = (bands || []).filter(b => b.density > 0).reduce((s, b) => s + (b.min + b.max) / 2 * b.density / 1000, 0);
	return Math.max(16, 81 * (worth > 250 ? 0.6 + Math.max(0, 600 - worth) / 350 * 0.4 : 1));
}

/** The least part of a land cut off by water that gets loot and scenery like the rest, in tiles (plan.js CUT_OFF_TILES says the same of a part cut off). */
const CUT_PART = 40;

/** Whether a level's scenery goes down after its loot: a template's zones on open ground. */
const appliesTo = plan => !plan.openMask && !!(plan.zoneMeta && plan.zoneMeta.some(m => m && m.spec));

/**
 * Takes the scenery off level l. isDecor(o): a piece with nothing to visit. Returns the state layScenery needs: { pieces, shut (Uint8Array: 1 the line, 2 far ground), ways (1: a way run to ground far from the others,
 * open while the loot goes down), counts }.
 */
function liftScenery(plan, l, W, H, blocked, isDecor, rng = () => 0.5) {
	const N = W * H, base = l * N, { zone } = plan, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, shut = new Uint8Array(N);
	const cellsOf = o => blockingCells(o.template, o.x, o.y).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const pieces = [], rest = [], stays = new Uint8Array(N);
	for (const o of plan.objects) {
		if ((o.l || 0) === l && o.template && o.template.mask && isDecor(o) && !visitableCells(o.template, o.x, o.y).length) pieces.push(o);
		else { rest.push(o); if ((o.l || 0) === l && o.template && o.template.mask) for (const c of cellsOf(o)) stays[c] = 1; }
	}
	const lifted = new Uint8Array(N);
	for (const o of pieces) for (const c of cellsOf(o)) if (!stays[c]) { lifted[c] = 1; blocked[base + c] &= ~OCCUPIED; }
	plan.objects.length = 0; for (const o of rest) plan.objects.push(o);
	// the line: a tile that was closed and touches another zone
	let line = 0, far = 0;
	for (let c = 0; c < N; c++) {
		if (!lifted[c] || zone[c] < 0) continue;
		const x = c % W, y = (c / W) | 0;
		if (D8.some(([dx, dy]) => inb(x + dx, y + dy) && zone[(y + dy) * W + x + dx] !== zone[c])) { shut[c] = 1; line++; blocked[base + c] |= OCCUPIED; }
	}
	// The two-tile corridors that kept the old inner scenery apart (plan.js corridorWeb) held a seventh of a zone's ground: given back, the engine has one-tile ways only, run below.
	const roads = plan.roadCells || new Set(); let freed = 0; for (const c of plan.corridorWeb || []) if (!roads.has(c) && (blocked[base + c] & RESERVED)) { blocked[base + c] &= ~RESERVED; freed++; }
	// The second tile of the line: ConnectionsPlacer::createBorder shuts a border tile and its four straight neighbours in the zone, so on the engine's maps the line is dressed two tiles deep: 87 percent of the second tile
	for (let c = 0; c < N; c++) {
		if (shut[c] !== 1) continue; const x = c % W, y = (c / W) | 0;
		// a border tile that was open is a doorway's and stays open
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const n = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && zone[n] === zone[c] && !shut[n] && !blocked[base + n] && !D8.some(([ex, ey]) => inb(x + dx + ex, y + dy + ey) && zone[(y + dy + ey) * W + x + dx + ex] !== zone[c]) &&!(plan.p && plan.p.water && plan.p.water[n])) shut[n] = 3; }
	}
	for (let c = 0; c < N; c++) if (shut[c] === 3) { shut[c] = 1; line++; blocked[base + c] |= OCCUPIED; }
	// The ways and the far ground, zone by zone (Zone::fractalize). A way: a road, ground held open, the way in to something. Ground farther than freeReach from every way gets one, the pieces of the ways are joined,
	// and what then lies past the engine's cut from all of them is shut.
	const water = plan.p && plan.p.water, ways = new Uint8Array(N), byZone = new Map(); let run = 0;
	for (let c = 0; c < N; c++) {
		const z = zone[c]; if (z < 0 || shut[c]) continue; if (!byZone.has(z)) byZone.set(z, { ground: [], from: [] });
		const t = byZone.get(z), b = blocked[base + c]; if (roads.has(c) || (b & (RESERVED | APPROACH))) t.from.push(c); else if (!b && !(water && water[c])) t.ground.push(c);
	}
	for (const [z, { ground, from }] of byZone) {
		if (!from.length) continue;
		const spec = plan.zoneMeta[z] && plan.zoneMeta[z].spec, bands = spec && spec.treasure, own = new Set([...ground, ...from]), lim = farCut(bands), reach = freeReach(bands);
		const paint = (mask, c, d2) => { const r = Math.floor(Math.sqrt(d2)), x = c % W, y = (c / W) | 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= d2 && inb(x + dx, y + dy)) mask[(y + dy) * W + x + dx] = 1; };
		const known = new Uint8Array(N), near = new Uint8Array(N), way = new Set(from); for (const c of from) paint(known, c, reach);
		// the pieces of the ways, the largest first: every other one is a node to join
		const left = new Set(from), pieces2 = [];
		for (const c of from) { if (!left.delete(c)) continue; const g = [c]; for (let h = 0; h < g.length; h++) for (const [dx, dy] of D8) { const x = g[h] % W + dx, y = ((g[h] / W) | 0) + dy; if (inb(x, y) && left.delete(y * W + x)) g.push(y * W + x); } pieces2.push(g); }
		const nodes = pieces2.sort((p, q) => q.length - p.length).slice(1), old = nodes.length; for (const g of nodes) for (const c of g) way.delete(c);
		// the new ones in random order, none along the map's edge; a junction zone has only its own ways
		if (!(spec && spec.type === 'junction')) {
			const order = ground.filter(c => { const x = c % W, y = (c / W) | 0; return x >= 3 && y >= 3 && x <= W - 3 && y <= H - 3; });
			for (let k = order.length - 1; k > 0; k--) { const j = (rng() * (k + 1)) | 0; [order[k], order[j]] = [order[j], order[k]]; }
			for (const c of order) if (!known[c]) { nodes.push([c]); paint(known, c, reach); }
		}
		nodes.forEach((g, i) => {
			if (way.has(g[0])) return;
			const prev = new Map(g.map(c => [c, -1])), q = g.slice(); let hit = -1;
			for (let h = 0; h < q.length && hit < 0; h++) for (const [dx, dy] of D8) { const x = q[h] % W + dx, y = ((q[h] / W) | 0) + dy, n = y * W + x; if (!inb(x, y) || prev.has(n) || !own.has(n)) continue; if (way.has(n)) { hit = q[h]; break; } prev.set(n, q[h]); q.push(n); }
			if (hit >= 0) { run++; for (let n = hit; n >= 0; n = prev.get(n)) if (!way.has(n)) { way.add(n); if (i >= old || !g.includes(n)) ways[n] = 1; } }
			// the search read this whole part of the land and met no way: the water has cut it off from the rest (six tiles in a hundred of a land had all the ways, the other part none). Its first node is its way, and the
			// others join that one; without it the whole part was far ground, shut while the loot goes down and given back bare (Golems Aplenty 72x72 with lakes, seed 2: 649 tiles; the Opus Reviewer, 2026-12-24).
			// A dry map's part without a way is a sealed pocket and stays shut, and so does a small one here
			else if (water && i >= old && q.length >= CUT_PART) { way.add(g[0]); ways[g[0]] = 1; run++; }
			if (i < old) for (const c of g) way.add(c);   // a new node with no way to the others is far ground, as the engine blocks it
		});
		for (const c of way) paint(near, c, lim);
		for (const c of ground) if (!near[c]) { shut[c] = 2; far++; blocked[base + c] |= OCCUPIED; }
	}
	return { pieces, shut, ways, counts: { pieces: pieces.length, tiles: lifted.reduce((s, v) => s + v, 0), line, far, run, freed } };
}

/**
 * Puts the scenery back after the loot. entry(type, x, y, tpl, subtype): a new scenery object of this level. Returns { back, gone, covered, bare, opened }: pieces put back, pieces whose place is taken, new pieces on
 * the line, line tiles no piece could cover (they stay shut in `blocked`; the caller has to say so), far tiles given back as open ground.
 */
function layScenery(plan, l, W, H, blocked, state, rng, entry) {
	const N = W * H, base = l * N, { shut } = state, { zone, biomeTerrain } = plan, out = { back: 0, gone: 0, covered: 0, bare: [], opened: 0 }, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	// a shut tile that something of the fill covers is no longer ours to give
	const guard = makeConnectivityGuard(blocked, l, W, H, 2);
	const tryPiece = (o, need = 0) => {
		const cells = blockingCells(o.template, o.x, o.y);
		if (cells.some(([x, y]) => !inb(x, y))) return false;
		const own = cells.map(([x, y]) => y * W + x), ours = own.filter(c => shut[c]);
		if (ours.filter(c => shut[c] === 1).length < need) return false;
		// what stands beside a shut tile was placed while that tile was a wall, so the way in it marked there (APPROACH) was never one it needs; a way held open (RESERVED) under a wall was closed by it already
		const was = ours.map(c => blocked[base + c]);
		for (const c of ours) blocked[base + c] &= ~(OCCUPIED | APPROACH | RESERVED);
		const spill = own.filter(c => !shut[c]);
		const ok = footprintFits(o.template, o.x, o.y, l, W, H, blocked) && (!spill.length || guard.accepts(spill));
		if (!ok) { ours.forEach((c, i) => { blocked[base + c] = was[i]; }); return false; }
		footprintBlock(o.template, o.x, o.y, l, W, H, blocked);
		for (const c of ours) shut[c] = 0;
		if (spill.length) guard.refresh();
		plan.objects.push(o);
		return true;
	};
	for (const o of state.pieces) if (tryPiece(o)) out.back++; else out.gone++;
	// the line's bare tiles: a pack that covers two or more with a third of itself, else a single
	const bare = []; for (let c = 0; c < N; c++) if (shut[c] === 1) bare.push(c);
	for (let sweep = 0; sweep < 2; sweep++) for (const c of bare) {
		if (shut[c] !== 1) continue;
		const x = c % W, y = (c / W) | 0, terrain = biomeTerrain[zone[c]]; let done = false;
		if (sweep === 0) {
			for (const d of wallClusters(terrain, rng, 14)) {
				if (d.cells < 2) continue;
				const o = entry(d.type, x, y, d.tpl, d.subtype), n = blockingCells(d.tpl, x, y).length;
				if (n > 1 && tryPiece(o, Math.max(2, Math.ceil(n / 3)))) { done = true; out.covered++; break; }
			}
			continue;
		}
		for (let k = 0; k < 6 && !done; k++) { const b = (k === 0 && rng() < 0.33 ? singleTemplate(terrain, rng) : null) || barrierTemplate(terrain, rng); if (b && tryPiece(entry(b.type, x, y, b.tpl, b.subtype), 1)) { done = true; out.covered++; } }
		if (!done) out.bare.push(c);
	}
	for (let c = 0; c < N; c++) if (shut[c] === 2) { shut[c] = 0; blocked[base + c] &= ~OCCUPIED; out.opened++; }
	return out;
}

/** Depth classes of a tile in its patch of terrain: steps, eight ways, to another terrain, water or the map's edge (.claude tools dress_depth.js; S195). */
const CLASSES = [[1, 2], [3, 5], [6, 9], [10, 9999]];
/** The share of land under blocking scenery by depth, one for all lands (dress_depth.js, 2026-12-21: 20 maps). */
const PROFILES = { 'Golems Aplenty': [0.79, 0.35, 0.26, 0.36], Headquarters: [0.81, 0.34, 0.32, 0.31] };   // Headquarters by land (VCMI: starts 0.76, 0.32, 0.28, 0.26, others 0.84, 0.35, 0.33, 0.34) gained nothing on three seeds and one start came out poorer: off until the cause is known (the lead, December 29th, 2026, S881)
/**
 * The same by the land: VCMI leaves the lands of the starts emptier than the others (depthby.js, S881, December 29th, 2026: 20 to 40 maps each at 144x144). With one share for all a start of Coldshadow's Fantasy had 32 percent of its land under scenery, VCMI's has 25, and 561 tiles to walk within
 * thirty steps where VCMI's has 877.
 */
const BY_LAND = { 'Jebus Cross': { start: [0.68, 0.24, 0.20, 0.21], other: [0.93, 0.37, 0.38, 0.40] }, "Coldshadow's Fantasy": { start: [0.74, 0.29, 0.26, 0.25], other: [0.86, 0.37, 0.33, 0.29] } };
/** A template not read: the middle of the six sets of VCMI's maps read so (those two, Headquarters, Golems Aplenty, a two-level Coldshadow at 200x200 and the open layout), the start lands emptier on every one. Golems Aplenty has its scenario's shares, one for all lands. */
const MIDDLE = { start: [0.75, 0.31, 0.25, 0.25], other: [0.87, 0.37, 0.33, 0.32] };
const profileFor = name => { const b = BY_LAND[name] || (PROFILES[name] ? null : MIDDLE); return { classes: CLASSES, share: b ? b.other : PROFILES[name], start: b ? b.start : null, spread: null }; };

/**
 * Lays scenery until each depth class of the level has its share of land under it (S195, S480: the same pass with the originals' numbers for Classic). profile: { classes, share, spread }: spread, where given, is the
 * coefficient of variation of the dressed share over windows of 8 x 8 to end near: the barest windows are dressed first until it is met. keep(c): a tile that has to stay open besides what `blocked` says (roads and ways
 * held open, ways in, stacks and buildings are in it). A piece is refused where it takes ground from a hero's walk beyond its own tiles, with fights or without one. entry as for layScenery.
 * scale: the Scenery slider (S358, a value the player sets is law): the shares past the first class, the inside, times it, nothing asked at 0; the edge is Border solidity's.
 * profile.start with starts ([[x, y]], the castles): the grounds a castle stands on have these shares, their classes follow the others' in what is returned. There the scenery grows too: a piece goes beside scenery that stands, so that masses form with open ground
 * between them, no way narrowed to one tile, as VCMI's do (7.6 pieces to a hundred tiles of a start's land); strewn over the whole land the same tiles were 14.4 small ones, and no ground was open (S881).
 * Returns per class { land, before, after, want } in tiles.
 */
function fillByDepth(plan, l, W, H, blocked, rng, entry, { profile, keep = () => false, isDecor, scale = 1, starts = [] }) {
	const N = W * H, base = l * N, { zone, biomeTerrain } = plan, water = l === 0 && plan.p && plan.p.water, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, terr = c => (water && water[c] ? '~' : biomeTerrain[zone[c]]);
	const depth = new Int16Array(N).fill(-1), q = [];
	for (let c = 0; c < N; c++) { const x = c % W, y = (c / W) | 0; if (D8.some(([dx, dy]) => !inb(x + dx, y + dy) || terr((y + dy) * W + x + dx) !== terr(c))) { depth[c] = 1; q.push(c); } }
	for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [dx, dy] of D8) { const n = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && depth[n] < 0) { depth[n] = depth[q[h]] + 1; q.push(n); } } }
	const cls = new Int8Array(N).fill(-1), n0 = profile.classes.length; for (let c = 0; c < N; c++) if (!(water && water[c])) cls[c] = profile.classes.findIndex(([a, b]) => depth[c] >= a && depth[c] <= b);
	if (profile.start) {
		const home = new Uint8Array(N), hq = []; for (const [x, y] of starts) if (inb(x, y) && !home[y * W + x]) { home[y * W + x] = 1; hq.push(y * W + x); }
		for (let h = 0; h < hq.length; h++) { const x = hq[h] % W, y = (hq[h] / W) | 0; for (const [dx, dy] of D8) { const n = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && !home[n] && terr(n) === terr(hq[h])) { home[n] = 1; hq.push(n); } } }
		for (let c = 0; c < N; c++) if (home[c] && cls[c] >= 0) cls[c] += n0;
	}
	const dressed = new Uint8Array(N), win = c => ((((c / W) | 0) >> 3) * 1000) + ((c % W) >> 3), inWin = new Map(), shares = [...profile.share, ...(profile.start || [])], out = shares.map(() => ({ land: 0, before: 0, after: 0, want: 0 }));
	for (const o of plan.objects) if ((o.l || 0) === l && o.template && o.template.mask && isDecor(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inb(x, y)) dressed[y * W + x] = 1;
	for (let c = 0; c < N; c++) if (cls[c] >= 0) { const t = out[cls[c]]; t.land++; if (dressed[c]) t.before++; const w = win(c); if (!inWin.has(w)) inWin.set(w, [0, 0]); inWin.get(w)[1]++; if (dressed[c]) inWin.get(w)[0]++; }
	out.forEach((t, i) => { t.want = Math.round(t.land * Math.min(1, shares[i] * (i % n0 ? scale : 1))); t.after = t.before; });
	// a hero's walk: as it is, and with every stack's ring shut (no fight)
	const calm = blocked.slice(); for (const o of plan.objects) if ((o.l || 0) === l && o.template && /^(monster|randomMonster)/.test(o.type)) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(vx + dx, vy + dy)) calm[base + (vy + dy) * W + vx + dx] |= OCCUPIED;
	const walk = makeConnectivityGuard(blocked, l, W, H, 0), noFight = makeConnectivityGuard(calm, l, W, H, 0);
	// on a start's land a way two tiles wide stays so wide: left at one tile, the next stack or the next closing step shuts it (Headquarters 144x144, seed 5001: 482 of 740 open tiles to walk, 549 of 780 before the land had its whole share)
	const free = n => !(calm[base + n] & OCCUPIED), broad = (n, but) => { const x = n % W, y = (n / W) | 0; for (const [a, b] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) { let ok = true; for (let j = 0; j < 2 && ok; j++) for (let i = 0; i < 2 && ok; i++) { const u = x + a + i, v = y + b + j, m = v * W + u; ok = inb(u, v) && free(m) && !(but && but.has(m)); } if (ok) return true; } return false; };
	const narrows = mine => { const put = new Set(mine); for (const c of mine) for (const [dx, dy] of D8) { const x = c % W + dx, y = ((c / W) | 0) + dy, n = y * W + x; if (inb(x, y) && !put.has(n) && free(n) && broad(n, null) && !broad(n, put)) return true; } return false; };
	const spread = () => { const v = [...inWin.values()].filter(w => w[1] >= 32).map(w => w[0] / w[1]), m = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length); return m ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) / m : 0; };
	for (let i = 0; i < out.length; i++) {
		const t = out[i]; if (t.after >= t.want) continue;
		let cells = []; for (let c = 0; c < N; c++) if (cls[c] === i && !(blocked[base + c] & (OCCUPIED | RESERVED | APPROACH)) && !keep(c)) cells.push(c);
		for (let k = cells.length - 1; k > 0; k--) { const j = (rng() * (k + 1)) | 0; [cells[k], cells[j]] = [cells[j], cells[k]]; }
		if (profile.spread && spread() > profile.spread) { const at = c => { const w = inWin.get(win(c)); return w[0] / w[1]; }; cells = cells.map(c => [c, at(c)]).sort((a, b) => a[1] - b[1]).map(([c]) => c); }
		// growing: the tiles beside scenery first, the ones a piece just laid has joined after them, round and round; what is left without a mass to join is strewn as before
		const beside = n => D8.some(([dx, dy]) => { const x = n % W + dx, y = ((n / W) | 0) + dy; return inb(x, y) && dressed[y * W + x]; }), grow = profile.start && i % n0 ? 3 : 0;
		for (let sweep = -grow; sweep < 2 && t.after < t.want; sweep++) for (const c of cells) {
			if (t.after >= t.want) break;
			if (blocked[base + c] & OCCUPIED) continue;
			const x = c % W, y = (c / W) | 0, terrain = biomeTerrain[zone[c]];
			// packs first, then the single tiles they leave
			if (sweep < 0 && !beside(c)) continue;
			const tries = sweep < 0 ? wallClusters(terrain, rng, 10).filter(d => d.cells >= 3).sort((a, b) => b.cells - a.cells) : sweep === 0 ? wallClusters(terrain, rng, 6).filter(d => d.cells >= 2) : [singleTemplate(terrain, rng) || barrierTemplate(terrain, rng)];
			for (const d of tries) {
				if (!d) continue;
				const own = blockingCells(d.tpl, x, y); if (own.some(([a, b]) => !inb(a, b))) continue;
				const mine = own.map(([a, b]) => b * W + a);
				if (sweep < 0 && !mine.some(beside)) continue;
				// it stays in this class and in the ones that still want scenery
				if (mine.some(n => keep(n) || cls[n] < 0 || (cls[n] !== i && out[cls[n]].after >= out[cls[n]].want))) continue;
				if (!footprintFits(d.tpl, x, y, l, W, H, blocked) || !walk.accepts(mine) || !noFight.accepts(mine.filter(n => !(calm[base + n] & OCCUPIED))) || (cls[c] >= n0 && narrows(mine))) continue;
				footprintBlock(d.tpl, x, y, l, W, H, blocked); plan.objects.push(entry(d.type, x, y, d.tpl, d.subtype));
				for (const n of mine) { calm[base + n] |= OCCUPIED; dressed[n] = 1; out[cls[n]].after++; inWin.get(win(n))[0]++; }
				walk.refresh(); noFight.refresh(); break;
			}
		}
	}
	return out;
}

module.exports = { appliesTo, liftScenery, layScenery, fillByDepth, profileFor, farCut, freeReach };
