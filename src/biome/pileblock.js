/**
 * pileblock.js - a treasure pile is one thing (S654, S166; the player: "still lots of apparently unintentionally open loot around monsters seemingly placed to protect it"). The engine builds a pile and its guard as one
 * block and puts it down whole or drops it (TreasurePlacer.cpp constructTreasurePile, ObjectManager.cpp addGuard, RmgObject.cpp). Ours drew the same piles, took them apart, let each object find a tile of its
 * own and gave the guard to some object of some pile. This module is the engine's building of the block; spec: ! LLM Files\2026-12-21_S654-spec-whole-piles.md, step 1.
 *
 * A part is { tpl: { mask, visitableFrom }, value, shut }: shut for the few objects a hero uses from outside and that stay (the engine's blockVisit without removable, read from its object files while the map is
 * made; false for banks, dwellings, chests and artifacts). Offsets are whole tiles from the first part's anchor, the anchor being the bottom right cell of the mask as everywhere here.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs } = require('./content');

const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const key = (x, y) => (y + 512) * 1024 + x + 512, at = k => [k % 1024 - 512, ((k / 1024) | 0) - 512];

/** One part's tiles with its anchor at (x, y): own (blocked, its entry among them), entry (the tile a hero steps on), ways (tiles he may come from). */
function partTiles(part, x, y) {
	const vis = visitableCells(part.tpl, x, y), entry = vis.length ? vis[0] : [x, y];
	const own = new Set(blockingCells(part.tpl, x, y).map(([a, b]) => key(a, b)));
	if (vis.length || !own.size) own.add(key(...entry));
	const ways = new Set();
	for (const [dx, dy] of allowedDirs(part.tpl)) { const k = key(entry[0] + dx, entry[1] + dy); if (!own.has(k)) ways.add(k); }
	return { own, entry: key(...entry), ways };
}

const fromTop = tpl => { const v = tpl.visitableFrom; return !!(v && v.length && /\+/.test(String(v[0]))); };

/** The tiles round a set of tiles, the set itself left out. */
function border(tiles) {
	const out = new Set();
	for (const k of tiles) { const [x, y] = at(k); for (const [dx, dy] of D8) { const n = key(x + dx, y + dy); if (!tiles.has(n)) out.add(n); } }
	return out;
}

/** Whether a building's tiles would lie on or beside those of a building placed already; what a hero takes away counts for nothing. */
const touches = (own, placed) => { const round = new Set(own); for (const k of border(own)) round.add(k); return placed.some(p => p.part.pickup === false && [...p.t.own].some(k => round.has(k))); };

/** What a block of placed parts covers and how it is entered: area, open (entry tiles a hero can stand on), ways (tiles from which a part is used, outside the area). */
function shapeOf(placed) {
	const area = new Set(), open = new Set(), ways = new Set();
	for (const p of placed) { for (const k of p.t.own) area.add(k); if (!p.part.shut) open.add(p.t.entry); }
	for (const p of placed) for (const k of p.t.ways) if (!area.has(k)) ways.add(k);
	return { area, open, ways };
}

/**
 * The block of a drawn pile, by constructTreasurePile: the first part (the large one, preparePile puts it first) at the origin, each other one on a random tile from which a part is used that also lies beside an
 * open entry, tried until it overlaps nothing and can itself be used from such a tile. parts: in the engine's order; rng: () => [0, 1).
 * Returns { placed: [{ part, x, y }], area, ways, value } or null where a part finds no tile (the caller tries again once, then the pile is not made).
 */
function buildBlock(parts, rng) {
	const placed = [];
	for (const part of parts) {
		const shape = shapeOf(placed);
		let where = placed.length ? shape.ways : new Set([key(0, 0)]);
		if (shape.open.size) { const round = border(shape.open); where = new Set([...where].filter(k => round.has(k))); }
		const tiles = [...where].sort((a, b) => a - b);
		for (;;) {
			if (!tiles.length) return null;
			const i = (rng() * tiles.length) | 0, [x, y] = at(tiles[i]), t = partTiles(part, x, y);
			// a one-tile object that can be entered from above may be used from its own tile (the hero stands where it was)
			const reach = t.own.size === 1 && fromTop(part.tpl) && !part.shut ? new Set([...t.ways, t.entry]) : t.ways;
			// the tiles still open to this part: the engine takes a tile that failed out of them before it tries the next
			// two buildings of one pile keep a tile between them, as everywhere (S608, S249; the player: "deserter tower too close to a hill fort")
			if (!placed.length || (![...t.own].some(k => shape.area.has(k)) && tiles.some(k => reach.has(k)) && !(part.pickup === false && touches(t.own, placed)))) { placed.push({ part, x, y, t }); break; }
			tiles.splice(i, 1);
		}
	}
	const { area, ways } = shapeOf(placed);
	return { placed, area, ways, value: parts.reduce((s, p) => s + (p.value || 0), 0) };
}

/**
 * The guard's tile on a block, by addGuard: of the tiles from which a part is used that lie beside an open entry, the lowest one, and of those the nearest to the last part's entry.
 * First the tiles beside which every building of the pile keeps a way in: a door watched by nobody is ground a flyer lands on, beside the loot round it, and it cannot be shut (S110, 2026-12-24, the shrine at (89,26)).
 * Returns [x, y] or null (the block then stands without a guard, as the engine's does).
 */
function guardTile(block) {
	const { ways, open } = shapeOf(block.placed), last = block.placed[block.placed.length - 1].t.entry, entries = open.size ? open : new Set([last]), round = border(entries), [px] = at(last);
	const doors = block.placed.filter(p => !p.part.pickup && !p.part.shut).map(p => [...p.t.ways].filter(k => ways.has(k)).map(at)).filter(w => w.length);
	const unseen = ([x, y]) => doors.filter(w => !w.some(([a, b]) => Math.abs(a - x) <= 1 && Math.abs(b - y) <= 1)).length;
	const tiles = [...ways].filter(q => round.has(q)).sort((a, b) => a - b), least = Math.min(...tiles.map(k => unseen(at(k))));
	let best = null;
	for (const k of tiles) { const [x, y] = at(k); if (unseen([x, y]) > least) continue; if (!best || y > best[1] || (y === best[1] && Math.abs(x - px) < Math.abs(best[0] - px))) best = [x, y]; }
	return best;
}

/** The block of a pile and its guard's tile, two tries as the engine gives it. guarded: the pile's worth asks for one. Returns the block with guard: [x, y] or null, or null. */
function pileBlock(parts, guarded, rng) {
	if (!parts.length) return null;
	for (let n = 0; n < 2; n++) {
		const b = buildBlock(parts, rng);
		if (!b) continue;
		b.guard = guarded ? guardTile(b) : null;
		if (b.guard) b.area.add(key(...b.guard));
		return b;
	}
	return null;
}

/** The block's tiles with its first part's anchor at (x, y). */
const areaAt = (block, x, y) => [...block.area].map(k => { const [a, b] = at(k); return [x + a, y + b]; });

/**
 * The ground of a zone while its piles go down, as the engine keeps it (Zone.cpp, ObjectManager.cpp): possible (a pile may lie there), free (ways a hero walks, kept open), road, and for every tile the squared
 * distance to the nearest object placed. zone: its cells; at(o): fills dist from the objects that stand already, given as lists of cells.
 */
function zoneGround(W, H, { zone, possible, free, road, objects = [] }) {
	const N = W * H, dist = new Float64Array(N).fill(Infinity), byRoad = new Uint8Array(N), used = new Uint8Array(N);   // used: the entry tiles of what stands there
	for (const c of zone) if (road[c]) { const x = c % W, y = (c / W) | 0; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && !road[v * W + u]) byRoad[v * W + u] = 1; } }
	const g = { W, H, zone, possible, free, road, dist, byRoad, used };
	for (const o of objects) near(g, o);
	return g;
}
/** Distances after an object on `cells` went down. */
function near(g, cells) {
	const { W, dist } = g, xs = cells.map(c => c % W), ys = cells.map(c => (c / W) | 0);
	for (const c of g.zone) { const x = c % W, y = (c / W) | 0; let d = dist[c]; for (let i = 0; i < xs.length; i++) { const e = (x - xs[i]) ** 2 + (y - ys[i]) ** 2; if (e < d) d = e; } dist[c] = d; }
}

/** The way from a block's entries to the zone's free ways, eight ways round, over free and possible ground the block leaves; every apart group of entries needs one. Returns the cells or null. */
function wayTo(g, from, shut) {
	const { W, H, possible, free } = g, out = new Set(), ok = c => (possible[c] || free[c]) && !shut.has(c), left = new Set(from.filter(ok));
	if (!left.size) return null;
	while (left.size) {
		const [first] = left, group = [first]; left.delete(first);
		for (let h = 0; h < group.length; h++) { const x = group[h] % W, y = (group[h] / W) | 0; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && left.has(n)) { left.delete(n); group.push(n); } } }
		// a free tile costs one, possible ground two: three buckets
		const cost = new Map(group.map(c => [c, 0])), prev = new Map(), B = [group.slice(), [], []]; let hit = -1;
		for (let d = 0, idle = 0; hit < 0 && idle < 3; d++) {
			const q = B[d % 3]; B[d % 3] = []; if (!q.length) { idle++; continue; } idle = 0;
			for (const c of q) { if (cost.get(c) !== d) continue; if (free[c] || out.has(c)) { hit = c; break; } const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D8) { const u = x + dx, v = y + dy, n = v * W + u; if (u < 0 || v < 0 || u >= W || v >= H || !ok(n)) continue; const e = d + (free[n] ? 1 : 2); if (e < (cost.has(n) ? cost.get(n) : Infinity)) { cost.set(n, e); prev.set(n, c); B[e % 3].push(n); } } }
		}
		if (hit < 0) return null;
		for (let c = hit; c !== undefined; c = prev.get(c)) out.add(c);
	}
	return [...out];
}

/**
 * A block's place, by createTreasures: least2 the band's least squared distance to any object, dear a pile whose guard may not stand beside a road, noGuard(c) a tile no guard may take, fits(x, y) the caller's own test of the block with its anchor there. With a guard the tile whose nearest object is farthest from
 * the whole block; without one the first that fits, farthest first. Every tile of the block on possible ground at least that far off; no free way, road or used entry shut by it; a way to the free ground.
 * On success the ground is updated (the block taken, the ways its guard shuts closed, its own way opened) and { x, y, way, closed } returned, else null. closed: the tiles, open now or not, from which the pile could be used past
 * its guard; the engine shuts them and its obstacles have to stand there (ObjectManager placeObject, ObstaclePlacer), so the caller has to see them covered.
 */
function placeBlock(g, block, { least2, dear = false, noGuard = null, fits = null }) {
	const { W, H, possible, free, road, dist, byRoad, used } = g, area = [...block.area].map(at), stay = block.placed.some(p => !p.part.pickup);
	const own = new Set(block.area), gd = block.guard, ways = [...shapeOf(block.placed).ways].filter(k => !own.has(k)).map(at);
	const round = gd ? new Set(D8.map(([dx, dy]) => key(gd[0] + dx, gd[1] + dy))) : null, inside = gd ? ways.filter(([a, b]) => round.has(key(a, b))) : ways, shutWays = gd ? ways.filter(([a, b]) => !round.has(key(a, b))) : [];
	const top = Math.min(...block.placed.map(p => p.y - (p.part.tpl.mask.length - 1)));
	const okay = c => possible[c] && dist[c] >= least2 && !((gd || stay) && road[c]);
	const list = g.zone.filter(okay).sort((a, b) => dist[b] - dist[a] || a - b), dead = new Set();
	const cell = (x, y, [a, b]) => { const u = x + a, v = y + b; return u >= 0 && v >= 0 && u < W && v < H ? v * W + u : -1; };
	for (;;) {
		let best = 0, spot = -1;
		for (const c of list) {
			if (dead.has(c)) continue; if (dist[c] <= best) break;
			const x = c % W, y = (c / W) | 0; if (y + top < 0) continue;
			let d = Infinity, bad = false;
			for (const o of area) { const n = cell(x, y, o); if (n < 0 || !okay(n)) { bad = true; break; } if (dist[n] < d) d = dist[n]; }
			if (bad || !ways.some(o => { const n = cell(x, y, o); return n >= 0 && okay(n); })) continue;
			if (gd) {
				if (dear && byRoad[cell(x, y, gd)]) continue;
				if (noGuard && noGuard(cell(x, y, gd))) continue;
				if (shutWays.some(o => { const n = cell(x, y, o); return n >= 0 && (free[n] || road[n] || used[n]); })) continue;
			}
			if (d > best) { if (fits && !fits(x, y)) continue; best = d; spot = c; if (!gd) break; }
		}
		if (spot < 0) return null;
		const x = spot % W, y = (spot / W) | 0, cells = area.map(o => cell(x, y, o)), body = new Set(cells), shut = new Set(cells), from = inside.map(o => cell(x, y, o)).filter(n => n >= 0);
		if (gd) { const n = cell(x, y, gd); shut.delete(n); from.push(n); for (const o of shutWays) { const q = cell(x, y, o); if (q >= 0) shut.add(q); } }
		const way = wayTo(g, from, shut);
		if (!way) { dead.add(spot); continue; }
		for (const c of way) if (!body.has(c)) { possible[c] = 0; free[c] = 1; }
		for (const c of cells) { possible[c] = 0; free[c] = 0; }
		const closed = []; for (const o of shutWays) { const n = cell(x, y, o); if (n >= 0 && !body.has(n)) { closed.push(n); possible[n] = 0; } }
		for (const p of block.placed) { const [a, b] = at(p.t.entry), n = cell(x, y, [a, b]); if (n >= 0) used[n] = 1; }
		near(g, cells);
		return { x, y, way, closed };
	}
}

/** The band's least squared distance to other objects: sqrt(min(least value, 30,000) / 10 / the densities so far), one at the least. */
const bandLeast2 = (min, densities) => Math.max(1, Math.sqrt(Math.min(min || 0, 30000) / 10 / Math.max(1, densities)));

module.exports = { pileBlock, buildBlock, guardTile, areaAt, shapeOf, partTiles, zoneGround, placeBlock, bandLeast2, near };
