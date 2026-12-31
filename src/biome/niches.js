'use strict';
/**
 * niches.js - treasure in rows and blocks, in a niche of a wood or a range, with one stack before it (S752, Open Country's planned maps). Read on the 28 originals (planmeas.js): the rim of a treasure group is 79 percent
 * closed, on the same layers slid against each other 57, on ours 45 to 62; 71 percent of the groups have a stack within two steps, ours 8 to 40. "Treasure in rows and blocks, tidy, with one guard, in a niche. Not sprinkled."
 *
 * layNiches({ W, H, zone, open, keep, wall, loot, stacks, towns, groups, walk, calm, close, move, post, rng }) -> { groups, pieces, closed, sites }
 *   open(c)   bare ground: no scenery, no building, no loot, no stack; keep(c) a road, a way in, a stack's ring: nothing is laid there
 *   loot      [{ c, zone, worth, .. }]   the loose pieces that may move, by land
 *   groups(z) how many niches land z gets, and how many pieces each: [n, ...]
 *   walk(cells), calm(cells)   the ground still hangs together without these tiles, with fights and without one
 *   kind(piece)  what it is: a group is of mixed things (of the originals' groups of three and more 80 percent are, a tenth all resources; ours were 50, a third all resources and a fifth all chests, for the dearest left went together)
 *   close(c, look)  a piece of scenery on tile c, false where none fits (look: only asked); move(piece, c); post(c, worth)   a stack of the strength its worth asks for
 *   bar(c)    no stack of ours may stand there: the ground before a gold mine is its own guard's (goldfront.js, S110; until 2026-12-26 three of 472 gold mines had a niche's stack as well)
 */
const SHAPES = [[3, 2], [2, 3], [2, 2], [3, 1], [1, 3]], WIDE = [[4, 2], [2, 4], [3, 3]];   // WIDE: for groups of seven and more

function layNiches({ W, H, zone, zones, open, keep, loot, stacks, towns, groups, walk, calm, close, move, post, rng, first = null, kind = null, bar = () => false }) {
	const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), out = { groups: 0, pieces: 0, closed: 0, sites: [] }, taken = [];
	const free = c => c >= 0 && open(c) && !keep(c);
	for (const z of zones) {
		const mine = loot.filter(p => p.zone === z).sort((a, b) => b.worth - a.worth), cells = []; for (let c = 0; c < W * H; c++) if (zone[c] === z && free(c)) cells.push(c);
		for (const asked of groups(z)) for (const n of asked > 3 ? [asked, 3] : [asked]) {   // no room for the whole group: one of three
			const left = mine.filter(p => !p.moved); if (left.length < Math.min(3, n)) break; const good = [];
			for (let t = 0; t < 2500; t++) {
				const s = cells[(rng() * cells.length) | 0]; if (s === undefined) break; const [w, h] = n > 6 ? WIDE[(rng() * 3) | 0] : SHAPES.filter(([a, b]) => a * b >= Math.min(n, 3) && a * b <= n + 1)[(rng() * 9) | 0] || SHAPES[(rng() * 3) | 0], x = s % W, y = (s / W) | 0, body = [];
				for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) body.push(at(x + i, y + j)); if (!body.every(c => free(c) && zone[c] === z) || body.some(c => taken.some(q => far(q, c) < 7)) || (towns.some(q => far(q, s) < 6))) continue;
				const has = new Set(body), rim = [...new Set(body.flatMap(c => D8.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b))))].filter(c => c < 0 || !has.has(c)), bare = rim.filter(c => c >= 0 && open(c)); if (bare.length > rim.length * 0.6 || !bare.length) continue;
				// the stack stands before it, on a tile that touches the group; what its ring does not take is closed with scenery
				for (const g of bare) { if (keep(g) || bar(g) || stacks.some(q => far(q, g) < 4)) continue; const loose = bare.filter(c => far(c, g) > 1); if (loose.length > 8 || loose.some(keep)) continue; const v = loose.length + 6 * bare.length / rim.length + (first ? first(z, g) : 0) + rng(); good.push({ v, g, body, loose }); }
			}
			const best = good.sort((a, b) => a.v - b.v).slice(0, 25).find(({ g, body, loose }) => { const ring = [g, ...D8.map(([a, b]) => at(g % W + a, ((g / W) | 0) + b))].filter(c => c >= 0);   /* tiles with treasure on them too: under the stack's eye they are a fight (seed 48219: one stack cut a start off from 253 tiles) */ return walk([...body, ...loose]) && calm([...new Set([...body, ...loose, ...ring])]) && loose.every(c => close(c, true)); });
			if (!best) continue; const { g, body, loose } = best; let shut = 0; for (const c of loose) if (close(c)) shut++;
			const from = pickMixed(left, Math.min(n, body.length), kind && rng() < 0.85 ? kind : null); from.forEach((p, i) => { p.moved = true; move(p, body[i]); }); post(g, from.reduce((a, p) => a + p.worth, 0), z); stacks.push(g); taken.push(...body);
			out.groups++; out.pieces += from.length; out.closed += shut; out.sites.push(g); break;
		}
	}
	return out;
}

/**
 * Treasure rooms dug into the thick of a wood or a range: a body of two to nine tiles with scenery all round it and one way in, a tile wide, with a stack in it (S752, 2026-12-25). An original has 0.7 to 6 such rooms to 1,000 tiles of land,
 * and a tenth of its windows of 6x6 tiles are over eight tenths scenery, ours a fifth: the rooms go where the scenery is thickest, so both come right together. On open ground there was place for none of seven (72x72, five players).
 *
 * carveRooms({ W, H, zone, zones, wood, open, near, stacks, towns, groups, loot, kind, calm, cut, move, post, rng }) -> { rooms, pieces, tiles, by: Map(land -> rooms), at: [the tiles of the rooms] }
 *   wood(c)    scenery that may be taken off; open(c) bare ground
 *   near(c)    a tile the way in may lead to: walked without a fight, no road and no door of anything
 *   calm(cells)   the ground still hangs together when these tiles lie under a stack's eye; cut(cells) takes the scenery off; groups, loot, kind, move and post as in layNiches
 */
function carveRooms({ W, H, zone, zones, wood, open, near, stacks, towns, groups, loot, kind = null, calm, cut, move, post, rng, bar = () => false }) {
	const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), out = { rooms: 0, pieces: 0, tiles: 0, by: new Map(), at: [] }, dug = [];
	// how much of the 7x7 round a tile is shut, the map's outside with it
	const sum = new Int32Array((W + 7) * (H + 7)), at7 = (x, y) => sum[y * (W + 7) + x]; for (let y = 1; y < H + 7; y++) for (let x = 1; x < W + 7; x++) { const c = at(x - 4, y - 4); sum[y * (W + 7) + x] = (c < 0 || !open(c) ? 1 : 0) + at7(x - 1, y) + at7(x, y - 1) - at7(x - 1, y - 1); }
	const thick = (x, y) => { const a = Math.max(0, x), b = Math.max(0, y), e = Math.min(W + 6, x + 7), f = Math.min(H + 6, y + 7); return (at7(e, f) - at7(a, f) - at7(e, b) + at7(a, b)) / 49; };
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], beside = c => D8.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b)).filter(u => u >= 0 && open(u)), touches = (c, x, y, w, h) => c % W >= x - 1 && c % W <= x + w && ((c / W) | 0) >= y - 1 && ((c / W) | 0) <= y + h;
	for (const z of zones) {
		const mine = loot.filter(p => p.zone === z).sort((a, b) => b.worth - a.worth), cells = []; for (let c = 0; c < W * H; c++) if (zone[c] === z && wood(c)) cells.push(c);
		for (const asked of groups(z)) {
			const left = mine.filter(p => !p.moved), n = Math.min(asked, left.length); if (n < 2) break; const good = [];
			for (const [w, h] of n <= 2 ? [[2, 1], [1, 2], [2, 2]] : n <= 4 ? [[2, 2], [3, 2], [2, 3]] : n <= 6 ? [[3, 2], [2, 3]] : [[3, 3], [4, 2], [2, 4]]) for (const s of cells) {
				const x = s % W, y = (s / W) | 0; if (x + w > W || y + h > H) continue; let ok = true; for (let j = 0; j < h && ok; j++) for (let i = 0; i < w && ok; i++) { const c = s + j * W + i; if (zone[c] !== z || !wood(c)) ok = false; } if (!ok) continue;
				if (dug.some(q => far(q, s) < 7) || towns.some(q => far(q, s) < 5)) continue; const rim = []; for (let j = -1; j <= h && ok; j++) for (let i = -1; i <= w && ok; i++) { if (i >= 0 && j >= 0 && i < w && j < h) continue; const c = at(x + i, y + j); if (c < 0) continue; if (open(c)) ok = false; else rim.push(c); } if (!ok) continue;
				const v = -3 * thick(x - 3 + (w >> 1), y - 3 + (h >> 1)) + 0.05 * Math.abs(w * h - n), inBody = c => c % W >= x && c % W < x + w && ((c / W) | 0) >= y && ((c / W) | 0) < y + h;
				for (const g of rim) { if (!wood(g) || zone[g] !== z || bar(g) || stacks.some(q => far(q, g) < 3)) continue; const out0 = beside(g), v1 = v + (stacks.some(q => far(q, g) < 5) ? 1.2 : 0);
					// the stack at the wood's edge: its eye lies on the open ground before it
					if (out0.length) { if (out0.every(u => zone[u] === z && near(u))) good.push({ v: v1 + 0.5 * rng(), s, w, h, g, o: out0, way: [] }); continue; }
					// or one or two tiles in, and a way through the trees leads to it: nothing outside comes under its eye
					for (const d1 of D8) { const p = at(g % W + d1[0], ((g / W) | 0) + d1[1]); if (p < 0 || inBody(p) || !wood(p) || zone[p] !== z || touches(p, x, y, w, h)) continue; const o1 = beside(p); if (o1.length) { if (o1.every(u => zone[u] === z)) good.push({ v: v1 + 0.1 + 0.5 * rng(), s, w, h, g, o: null, way: [p] }); continue; }
						for (const d2 of D8) { const q = at(p % W + d2[0], ((p / W) | 0) + d2[1]); if (q < 0 || inBody(q) || !wood(q) || zone[q] !== z || touches(q, x, y, w, h) || far(q, g) < 2) continue; const o2 = beside(q); if (o2.length && o2.every(u => zone[u] === z)) good.push({ v: v1 + 0.25 + 0.5 * rng(), s, w, h, g, o: null, way: [p, q] }); } } } }
			const best = good.sort((a, b) => a.v - b.v).slice(0, 40).find(p => !p.o || calm(p.o)); if (!best) break;
			const body = []; for (let j = 0; j < best.h; j++) for (let i = 0; i < best.w; i++) body.push(best.s + j * W + i); cut([...body, best.g, ...best.way]); out.tiles += best.way.length;
			// the pieces lie at the back, away from the way in
			const spots = body.map(c => [-far(c, best.g) + 0.5 * rng(), c]).sort((a, b) => a[0] - b[0]).map(v => v[1]), from = pickMixed(left, Math.min(n, spots.length), kind && rng() < 0.85 ? kind : null); from.forEach((p, i) => { p.moved = true; move(p, spots[i]); });
			post(best.g, from.reduce((a, p) => a + p.worth, 0), z); stacks.push(best.g); dug.push(...body); out.at.push(...body); out.rooms++; out.pieces += from.length; out.tiles += body.length + 1; out.by.set(z, (out.by.get(z) || 0) + 1);
		}
	}
	return out;
}

/** The n first of a list (the dearest first), or, by kind, each time the first of a kind there are fewest of among those taken. */
function pickMixed(list, n, kind = null) {
	if (!kind) return list.slice(0, n); const rest = list.slice(), out = [];
	while (out.length < n && rest.length) { const had = p => out.filter(q => kind(q) === kind(p)).length; let best = 0, b = Infinity; for (let i = 0; i < rest.length && b > 0; i++) { const h = had(rest[i]); if (h < b) { b = h; best = i; } } out.push(rest.splice(best, 1)[0]); }
	return out;
}

/**
 * Fewer kinds of building, each more often, and the like of it in the other countries (the originals: 2.5 buildings a kind and 39 percent of the kinds once, ours 1.9 and 59). The kinds that come least become one of
 * those that come more, where such a one fits on the ground of the old one, dealt round so that every country gets each. list: [{ o, key, land }]; fits(b, d) d may stand where b stands;
 * apply(b, d) makes b like d. Returns the changed ones. A planned map draws its kinds beforehand (mapkinds.js) and asks for 2.2 to a kind only: at 3.1 a map of 72 by 72 went from 20 kinds to 12, and witch huts, on 27 of the 30 dry originals, stood on 20 of 28 of ours.
 */
function repeatKinds(list, rng, fits, apply, each = 3.1, most = 6) {
	const out = [], num = k => list.filter(b => b.key === k).length, want = Math.round(list.length / each), tried = new Set();
	for (;;) {
		const kinds = [...new Set(list.map(b => b.key))]; if (kinds.length <= want) break;
		const k = kinds.filter(q => !tried.has(q) && num(q) <= 2).map(q => [num(q) + rng(), q]).sort((a, b) => a[0] - b[0]).map(v => v[1])[0]; if (k === undefined) break; tried.add(k);
		// all of a rare kind change or none, else the kind stays
		const plan = []; for (const b of list.filter(q => q.key === k)) { const d = list.filter(q => q.key !== k && num(q.key) < most && fits(b, q)).map(q => [list.filter(c => c.land === b.land && c.key === q.key).length * 10 - num(q.key) + rng(), q]).sort((x, y) => x[0] - y[0])[0]; if (d) plan.push([b, d[1]]); }
		if (plan.length < num(k)) continue; for (const [b, d] of plan) { apply(b, d); b.key = d.key; out.push(b); }
	}
	return out;
}

/**
 * More doors into a land that has too few (a bay's rim was 5 percent open, the originals' seams 17): where the wall round land z is thinnest a way three tiles wide is cut through it, eight tiles and more from every other
 * door, and a stack stands in it. scenery(c) the pieces of scenery on tile c, null where something else stands; cut(objects, cells) takes the pieces off and closes their other tiles; post(c).
 */
function cutDoors({ W, H, zone, z, to, n, open, scenery, keep, cut, post, rng, apart = 8, deep = 9, prefer = null }) {
	const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], doors = [], sites = [], out = [], no = out.no = { land: 0, thick: 0, stands: 0, side: 0 };
	for (let c = 0; c < W * H; c++) if (zone[c] === z) for (const [a, b] of D4) { const q = at(c % W + a, ((c / W) | 0) + b); if (q >= 0 && zone[q] === to) { if (open(c) && open(q)) doors.push(c); sites.push([c, a, b]); } }
	const cand = []; for (const [c, a, b] of sites) {
		const row = t => [-1, 0, 1].map(s => at(c % W + a * t - b * s, ((c / W) | 0) + b * t + a * s)), mid = t => row(t)[1], bare = t => mid(t) >= 0 && open(mid(t)) && row(t).filter(q => q >= 0 && open(q)).length > 1;
		let from = 0, till = 1; while (from > -deep && !bare(from)) from--; while (till < deep && !bare(till)) till++; if (!bare(from) || !bare(till) || zone[mid(from)] !== z || zone[mid(till)] !== to) { no.land++; continue; }   // and it comes out in the two lands it joins: from a clearing of the one it led back into the same land
		if (till - from < 3 || till - from > deep + 2) { no.thick++; continue; }
		// the middle row goes free; beside it a building or a piece of loot stays and the way is narrower there
		const cells = []; let bad = false; for (let t = from + 1; t < till; t++) { const r = row(t); if (keep(r[1]) || (!open(r[1]) && !scenery(r[1]))) bad = true; for (const q of r) if (q >= 0 && !keep(q) && (open(q) || scenery(q))) cells.push(q); } if (bad) { no.stands++; continue; }
		// the walls of the way stand: beside its middle row both sides are closed, so that nobody walks round the stack
		// and nobody comes into it from the side behind the stack: along the whole way open ground beside it belongs to the land on that end, else the stack moves along it or the way is cut elsewhere. With the middle row alone looked at, a clearing of the
		// start's own country opened into a way ten tiles deep past its stack (108x108, seed 488453321; the lead, 2026-12-25: a way into another land without a guard is red, whoever owns the land)
		const sideAt = t => [-2, 2].map(s => at(c % W + a * t - b * s, ((c / W) | 0) + b * t + a * s)).filter(q => q >= 0 && open(q)), rows = []; for (let t = from + 1; t < till; t++) rows.push(t);
		const m = rows.sort((p, q) => Math.abs(p - (from + till) / 2) - Math.abs(q - (from + till) / 2)).find(r => !sideAt(r).length && rows.every(t => t === r || sideAt(t).every(q => zone[q] === (t < r ? z : to)))); if (m === undefined) { no.side++; continue; }
		// nor does what it opens on one side of its stack touch the ground of both lands, aslant at its mouth either (72x72, seed 573194608: a start walked round the stack into the side land over one such corner)
		const g = mid(m), fresh = new Set(cells.filter(q => far(q, g) > 1)), met = new Set(); let leak = false; for (const s of fresh) { if (met.has(s)) continue; const q = [s], lands = new Set(); met.add(s); for (let h = 0; h < q.length; h++) { if (open(q[h])) lands.add(zone[q[h]]); for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const u = at(q[h] % W + i, ((q[h] / W) | 0) + j); if (u < 0 || met.has(u) || far(u, g) <= 1) continue; if (fresh.has(u)) { met.add(u); q.push(u); } else if (open(u)) lands.add(zone[u]); } } if (lands.has(z) && lands.has(to)) leak = true; }
		if (leak) { no.side++; continue; } cand.push({ v: till - from - cells.length / (till - from) + rng() + (prefer ? prefer(c) : 0), c, cells, g: mid(m) });
	}
	for (const k of cand.sort((p, q) => p.v - q.v)) { if (out.length >= n) break; if ([...doors, ...out].some(q => far(q, k.c) < apart)) continue; cut(new Set(k.cells.flatMap(q => scenery(q) || [])), new Set(k.cells)); post(k.g); out.push(k.c); }
	return out;
}

/** Closes the rim of every group of three and more pieces but for its mouth: the open tiles beside it that no stack watches, where the ways hold. loot(c), watched(c). Returns the tiles closed. */
function closeRims({ W, H, loot, open, keep, watched, walk, calm, close, mouth = 3 }) {
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], round = c => D8.map(([a, b]) => { const x = c % W + a, y = ((c / W) | 0) + b; return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; }).filter(q => q >= 0), seen = new Set(); let n = 0;
	for (let c = 0; c < W * H; c++) {
		if (!loot(c) || seen.has(c)) continue; const g = [c]; seen.add(c); for (let h = 0; h < g.length; h++) for (const q of round(g[h])) if (loot(q) && !seen.has(q)) { seen.add(q); g.push(q); } if (g.length < 3) continue;
		const rim = [...new Set(g.flatMap(round))].filter(q => !loot(q)), bare = () => rim.filter(open);
		for (const q of bare().sort((a, b) => round(b).filter(v => !open(v)).length - round(a).filter(v => !open(v)).length)) { if (bare().length <= mouth) break; if (keep(q) || watched(q) || !walk([q]) || !calm([q])) continue; if (close(q)) n++; }
	}
	return n;
}

/**
 * A way for every country into the open ground of the middle (S752: on three of the first four plans one start had none, or came into a corner of it only). lands: the homes, or { door: tile } for the way from the landmark's door, which gets no stack of its own; mid: the middle's id; open(c); scenery(c) the
 * pieces on a tile that may go, null where something else stands. The shortest way through scenery is cut, one tile wide, a stack on its first tile;
 * hold(c) is told every tile of every country's way, so that nothing later closes it. Returns { cut: [[land, tiles]], none: [land] }.
 */
function gatesToMiddle({ W, H, zone, lands, mid, open, scenery, cut, post, hold = () => {} }) {
	const N = W * H, round = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; }, out = { cut: [], none: [] };
	const flood = (from, inside) => { const seen = new Set(from), q = [...from]; for (let h = 0; h < q.length; h++) for (const u of round(q[h])) if (!seen.has(u) && open(u) && inside(u)) { seen.add(u); q.push(u); } return seen; };
	const largest = inside => { const done = new Set(); let best = new Set(); for (let c = 0; c < N; c++) if (open(c) && inside(c) && !done.has(c)) { const g = flood([c], inside); for (const q of g) done.add(q); if (g.size > best.size) best = g; } return best; };
	for (const land of lands) {
		const door = typeof land === 'object' ? land.door : -1, z = door >= 0 ? mid : land, main = largest(c => zone[c] === mid), own = door >= 0 ? new Set([door]) : largest(c => zone[c] === z); if (!main.size || !own.size) { out.none.push(land); continue; }
		// 0 a step on open ground, 1 through scenery: a deque walk
		const dist = new Int32Array(N).fill(1e9), from = new Int32Array(N).fill(-1); let layer = [...own]; for (const c of own) dist[c] = 0; let hit = -1;
		for (let d = 0; layer.length && hit < 0 && d < 40; d++) { const next = []; for (let h = 0; h < layer.length; h++) { const c = layer[h]; if (dist[c] !== d) continue; if (main.has(c)) { hit = c; break; } for (const u of round(c)) { if (zone[u] !== z && zone[u] !== mid) continue; const o = open(u), w = o ? d : d + 1; if ((!o && !scenery(u)) || dist[u] <= w) continue; dist[u] = w; from[u] = c; (o ? layer : next).push(u); } } layer = next; }
		if (hit < 0) { out.none.push(land); continue; } const way = []; for (let c = hit; c >= 0; c = from[c]) { hold(c); if (!open(c)) way.push(c); } if (!way.length) continue; way.reverse(); cut(new Set(way.flatMap(c => scenery(c) || [])), new Set(way)); if (door < 0) post(way[0]); out.cut.push([land, way.length, way.map(c => `${c % W},${(c / W) | 0}`).join(' ')]);
	}
	return out;
}

/**
 * No start walks into another's land, into the middle or into a land it shares without a fight (seed 7003: two did, through one tile of the seam). from: [[tile, land]] the starts; calm(c) ground without a fight;
 * mine(land, z) z is ground that start may walk into. Every step out of it is shut with scenery where the ways hold (shut(c)), else a stack stands there (post(c)). A step where neither goes is left and the next one looked at: until
 * 2026-12-25 the first such step, often into a hollow of a few tiles, ended the search, and a gate three tiles wide with no stack stayed open behind it (6 of 47 starts on the 13 maps of the first blind test walked into another
 * start's land). Returns { shut, posted, left: starts that still walk on `small` tiles and more of ground that is not theirs, steps: [[tile, land]] where }.
 */
function keepApart({ W, H, zone, from, calm, mine, shut, post, rounds = 40, small = 10 }) {
	const out = { shut: 0, posted: 0, left: 0, steps: [] }, near = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	// the ground a start walks, and the steps by which it leaves its own; beyond: it walks on over them
	const walk = (start, land, beyond) => { const seen = new Set([start]), q = [start], steps = []; for (let h = 0; h < q.length; h++) for (const c of near(q[h])) { if (seen.has(c) || !calm(c)) continue; if (!mine(land, zone[c])) { steps.push([q[h], c]); if (!beyond) continue; } seen.add(c); q.push(c); } return { seen, steps }; };
	for (const [start, land] of from) {
		const given = new Set();
		for (let t = 0; t < rounds; t++) {
			let done = 0; for (const [a, b] of walk(start, land, false).steps) { if (!calm(a) || !calm(b) || given.has(b)) continue; if (shut(b) || (a !== start && shut(a))) { out.shut++; done++; } else if (post(b) || (a !== start && post(a))) { out.posted++; done++; } else given.add(b); }
			if (!done) break;
		}
		const w = walk(start, land, true); let n = 0; for (const c of w.seen) if (!mine(land, zone[c])) n++; if (n >= small) { out.left++; out.steps.push(...w.steps.slice(0, 1).map(([, c]) => [c, land])); }
	}
	return out;
}

/** No kind of building more often than `cap` (108x108, seed 48214: 26 shrines of the first level; on the originals of 108 and 144 the commonest comes to 14): what is over becomes the rarest kind of the map that fits there. */
function capKinds(list, rng, fits, apply, cap) {
	const out = [], num = new Map(); for (const b of list) num.set(b.key, (num.get(b.key) || 0) + 1);
	for (const [k, n] of [...num]) { let over = n - cap; if (over <= 0) continue;
		for (const b of list.filter(q => q.key === k).map(q => [rng(), q]).sort((p, q) => p[0] - q[0]).map(v => v[1])) { if (over <= 0) break;
			const d = list.filter(q => q.key !== k && num.get(q.key) < Math.max(3, cap / 2) && fits(b, q)).map(q => [num.get(q.key) + rng(), q]).sort((p, q) => p[0] - q[0])[0]; if (!d) continue;
			apply(b, d[1]); num.set(k, num.get(k) - 1); num.set(d[1].key, num.get(d[1].key) + 1); b.key = d[1].key; out.push(b); over--; } }
	return out;
}

/**
 * Buildings of one kind stand apart (S752; two readers who did not build it named "the same building two or three times in one screen", December 26th, 2026). On the maps' own originals 10 of 100 buildings have one of their kind within 12 tiles
 * and 24 within 18, ours 19 and 37, nearly what chance gives (twins.js). Two buildings of one land whose feet and doors are alike change places while that brings the like apart, until the map stands where its own original does. No land gains or
 * loses a building, so no player does.
 * partKinds({ list: [{ c, key, pool }], W, goal: [percent within 12, within 18], swap(i, j), rng }) -> { from, to, swaps }; pool: only two of one pool may change places, and only where may(i, j); swap(i, j) does it on the map
 */
function partKinds({ list, W, goal, swap, rng, tries = 9000, may = () => true }) {
	const far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), out = { from: null, to: null, swaps: 0 }, pools = new Map(); list.forEach((b, i) => { if (!pools.has(b.pool)) pools.set(b.pool, []); pools.get(b.pool).push(i); });
	const read = () => { const d = list.map((b, i) => list.reduce((m, q, j) => (j !== i && q.key === b.key ? Math.min(m, far(b.c, q.c)) : m), 999)); return [12, 18].map(r => 100 * d.filter(v => v <= r).length / Math.max(1, d.length)); }, right = v => v.every((n, k) => n <= goal[k] + 0.5);
	const pain = i => { let v = 0; list.forEach((q, j) => { if (j === i || q.key !== list[i].key) return; const d = far(list[i].c, q.c); if (d < 26) v += (26 - d) ** 2; }); return v; }, free = [...pools.values()].filter(l => l.length > 1), all = free.reduce((n, l) => n + l.length, 0); let now = out.from = read();
	for (let t = 0; t < tries && free.length && !right(now); t++) {
		let u = rng() * all, l = free[0]; for (const g of free) { u -= g.length; if (u < 0) { l = g; break; } } const i = l[(rng() * l.length) | 0], j = l[(rng() * l.length) | 0], a = list[i], b = list[j]; if (a.key === b.key || !may(i, j)) continue;
		const was = pain(i) + pain(j); [a.key, b.key] = [b.key, a.key]; if (pain(i) + pain(j) >= was) { [a.key, b.key] = [b.key, a.key]; continue; } swap(i, j); out.swaps++; now = read();
	}
	out.to = now; return out;
}

/** How often a kind of building stands on the originals, per 1,000 tiles (the mean of 23 maps of 72x72 and larger, Heroes III's own; read 2026-12-25). A kind that is not here (a mod's) stays as it is. */
const KIND_SHARE = { tavern: 0.03, freelancersGuild: 0.05, idolOfFortune: 0.31, rallyFlag: 0.17, denOfThieves: 0.18, altarOfSacrifice: 0.15, temple: 0.18, schoolOfMagic: 0.3, schoolOfWar: 0.27, redwoodObservatory: 0.27, libraryOfEnlightenment: 0.11,
	shrineOfMagicLevel1: 0.5, shrineOfMagicLevel2: 0.29, shrineOfMagicLevel3: 0.32, arena: 0.19, starAxis: 0.33, marlettoTower: 0.39, university: 0.09, mysticalGarden: 0.31, learningStone: 0.81, refugeeCamp: 0.26, blackMarket: 0.17, stables: 0.1,
	mercenaryCamp: 0.46, warMachineFactory: 0.24, windmill: 0.58, tradingPost: 0.19, witchHut: 0.62, sanctuary: 0.09, hillFort: 0.12, gardenOfRevelation: 0.34, fountainOfFortune: 0.36, treeOfKnowledge: 0.36, faerieRing: 0.15, magicWell: 0.64, fountainOfYouth: 0.2 };
/**
 * The kinds of building toward the originals' numbers (S752: a tavern on 15 of 16 maps and 4 to a map, on the originals on 4 of 23): what stands more than one and a half times as often as there becomes the kind the map is
 * shortest of among those it has. list: [{ key, type, ... }], fits and apply as in repeatKinds, tiles: the map's; kinds: what this very map has of each (mapkinds.js), 0 for a kind it lacks: that one goes. Returns the changed ones.
 */
function towardShares(list, rng, fits, apply, tiles, kinds = null) {
	const share = t => (kinds && kinds[t] !== undefined ? kinds[t] : KIND_SHARE[t]), out = [], want = t => (share(t) || 0) * tiles / 1000, odds = t => Math.max(0.05, want(t)), count = new Map(); for (const b of list) count.set(b.type, (count.get(b.type) || 0) + 1);
	for (const [t, n] of [...count].filter(([t, n]) => share(t) !== undefined && n > 1.5 * want(t)).sort((a, b) => b[1] / odds(b[0]) - a[1] / odds(a[0]))) {
		let over = n - Math.floor(1.2 * want(t) + rng()); for (const b of list.filter(q => q.type === t).map(q => [rng(), q]).sort((p, q) => p[0] - q[0]).map(v => v[1])) { if (over <= 0) break;
			const d = list.filter(q => q.type !== t && share(q.type) > 0 && count.get(q.type) + 1 <= 1.2 * want(q.type) + 0.5 && fits(b, q)).map(q => [(count.get(q.type) + rng()) / want(q.type), q]).sort((p, q) => p[0] - q[0])[0]; if (!d) continue;
			apply(b, d[1]); count.set(t, count.get(t) - 1); count.set(d[1].type, count.get(d[1].type) + 1); b.key = d[1].key; b.type = d[1].type; out.push(b); over--; } }
	return out;
}

/**
 * The game's guarded places by the originals' numbers (952 on 127 maps, in parts of all of them). A dragon fly hive blocks no tile but its door, so it fitted wherever another had stood: 37 percent of ours were hives, theirs 10, and a
 * crypt was counted as a plain building and gave way to those: 5 percent, theirs 20. list: [{ kind, land, .. }]; place(b, kind) makes b one of that kind where its feet find room, false where not. Returns how many changed.
 */
const BANK_SHARE = { crypt: 0.21, dwarvenTreasury: 0.155, impCache: 0.11, dragonFlyHive: 0.11, cyclopsStockpile: 0.107, griffinConservatory: 0.1, nagaBank: 0.097, medusaStore: 0.095 };
function bankShares(list, rng, place) {
	const banks = list.filter(b => BANK_SHARE[b.kind]), n = banks.length, count = k => banks.filter(b => b.kind === k).length, off = k => count(k) - BANK_SHARE[k] * n, tried = new Set(); let done = 0;
	for (let t = 0; t < 6 * n; t++) {
		const over = Object.keys(BANK_SHARE).filter(k => off(k) > 0.6).sort((a, b) => off(b) - off(a)).flatMap(k => { const of = z => banks.filter(b => b.kind === k && b.land === z).length; return banks.filter(b => b.kind === k && !tried.has(b)).map(b => [of(b.land) + rng(), b]).sort((p, q) => q[0] - p[0]).map(v => v[1]); })[0]; if (!over) break;
		tried.add(over); for (const k of Object.keys(BANK_SHARE).filter(k => off(k) < -0.4).map(k => [off(k) + 0.8 * rng(), k]).sort((a, b) => a[0] - b[0]).map(v => v[1])) if (place(over, k)) { over.kind = k; done++; break; }
	}
	return done;
}

/**
 * The same thing beside itself (S752, lootpairs.js on 100 originals, 2026-12-25): of the loot things that touch 14 / 45 / 67 percent are alike there, from map to map, two chests, two heaps of ore, three of gems in a row. Every maker has
 * his habit: on one map nearly every heap lies beside its like, on the next none. Ours had 12 / 21 / 35. Pieces change places, each within its own pool (a land, watched by a stack or not), until the share of alike pairs is the goal or no
 * change brings it nearer, so no land gains or loses a thing.
 * A place at a mine's door asks for a kind (`wants`): a heap beside a mine is of the mine's own there, 0.1 others to a mine, ours 0.2 to 0.6 (mineheaps.js). Those are set right first, and no later change takes that back.
 * pairLoot({ list: [{ c, kind, pool, wants }], W, goal, rng }) -> { order, alike: [before, after] }: order[i] is the piece that lies at place i now; pool null: the piece stays and only counts as a neighbor; goal and alike in percent
 */
function pairLoot({ list, W, goal, rng, tries = 12000 }) {
	const at = new Map(list.map((p, i) => [p.c, i])), order = list.map((_, i) => i), kind = i => list[order[i]].kind;
	const near = list.map(p => { const x = p.c % W, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if ((!a && !b) || x + a < 0 || x + a >= W) continue; const j = at.get(p.c + b * W + a); if (j !== undefined) l.push(j); } return l; });
	const pairs = near.reduce((s, l) => s + l.length, 0) / 2, same = i => near[i].filter(j => kind(j) === kind(i)).length, first = list.reduce((s, _, i) => s + same(i), 0) / 2, want = goal / 100 * pairs, pools = new Map(), suits = (k, i) => !list[i].wants || list[i].wants.includes(k);
	list.forEach((p, i) => { if (p.pool === null) return; if (!pools.has(p.pool)) pools.set(p.pool, []); pools.get(p.pool).push(i); }); const free = list.map((_, i) => i).filter(i => list[i].pool !== null && pools.get(list[i].pool).length > 1);
	for (const i of free) if (!suits(kind(i), i)) { const l = pools.get(list[i].pool).filter(j => suits(kind(j), i) && suits(kind(i), j)).map(j => [list[i].wants.indexOf(kind(j)) + rng(), j]).sort((a, b) => a[0] - b[0])[0]; if (l) [order[i], order[l[1]]] = [order[l[1]], order[i]]; }
	if (pairs < 3) return { order, alike: [0, 0] }; let now = list.reduce((s, _, i) => s + same(i), 0) / 2;
	for (let t = 0; t < tries && free.length && Math.abs(now - want) >= 0.5; t++) {
		const i = free[(rng() * free.length) | 0], l = pools.get(list[i].pool), j = l[(rng() * l.length) | 0]; if (kind(i) === kind(j) || (suits(kind(i), i) && !suits(kind(j), i)) || (suits(kind(j), j) && !suits(kind(i), j))) continue;
		// two that differ are no alike pair before or after, so what each has round it is counted once
		const was = same(i) + same(j), swap = () => { [order[i], order[j]] = [order[j], order[i]]; }; swap(); const gain = same(i) + same(j) - was;
		if (gain ? Math.abs(now + gain - want) < Math.abs(now - want) : rng() < 0.3) now += gain; else swap();
	}
	return { order, alike: [100 * first / pairs, 100 * now / pairs] };
}

/**
 * Loot in heaps (S752, groupsize.js, 2026-12-25): on the original maps 47 percent of it lies alone, 20 in twos, 11 in threes and 21 in groups of four and more, and two thirds of such a group stand in one straight line. Ours had 65, 19, 11 and
 * 5, also where the map had drawn an original full of heaps. Pieces near each other are brought together until the map's own share lies in groups of three and more; none leaves its pool (a land, watched by a stack or not), none is added.
 * gatherLoot({ list: [{ c, pool }], W, H, open(c, pool), goal, move(i, to), rng }) -> [percent before, after]; pool null: the piece stays; open(c, pool): may a piece of that pool lie on tile c; fit(c): how badly the tile suits (0 well)
 */
function gatherLoot({ list, W, H, open, goal, move, rng, fit = () => 0, reach = 14, tries = 400 }) {
	const at = new Map(list.map((p, i) => [p.c, i])), D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], round = c => D8.map(([a, b]) => { const x = c % W + a, y = ((c / W) | 0) + b; return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; }).filter(u => u >= 0), far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	const groupOf = c0 => { const g = [c0], seen = new Set(g); for (let h = 0; h < g.length; h++) for (const u of round(g[h])) if (at.has(u) && !seen.has(u)) { seen.add(u); g.push(u); } return g; };
	const share = () => { const seen = new Set(); let n = 0; for (const c of at.keys()) { if (seen.has(c)) continue; const g = groupOf(c); g.forEach(u => seen.add(u)); if (g.length >= 3) n += g.length; } return 100 * n / Math.max(1, list.length); }, before = share(); let now = before;
	for (let t = 0; t < tries && list.length && now < goal; t++) {
		// how many this one gets: 48 of 100 groups there have three pieces, 27 four, 17 five and six, 8 more
		const u = rng(), n = u < 0.48 ? 3 : u < 0.75 ? 4 : u < 0.92 ? 5 + ((rng() * 2) | 0) : 7 + ((rng() * 2) | 0), i = (rng() * list.length) | 0; if (list[i].pool === null) continue; const g = groupOf(list[i].c); if (g.length >= 3) continue;
		const near = list.map((p, j) => [far(p.c, list[i].c), j]).filter(([d, j]) => list[j].pool === list[i].pool && d <= reach && !g.includes(list[j].c) && groupOf(list[j].c).length < 3).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, n - g.length); if (near.length < 3 - g.length) continue;
		const back = [];
		for (const [, j] of near) {
			const line = c => (g.some(q => { const d = c - q; return far(c, q) === 1 && g.includes(q - d) && far(q, q - d) === 1; }) ? 1 : 0);
			const spots = [...new Set(g.flatMap(round))].filter(c => !at.has(c) && open(c, list[j].pool) && round(c).every(q => !at.has(q) || g.includes(q) || q === list[j].c)).map(c => [2 * line(c) - fit(c) + rng(), c]).sort((a, b) => b[0] - a[0])[0]; if (!spots) break;
			const from = list[j].c, to = spots[1]; back.push([j, from]); at.delete(from); at.set(to, j); list[j].c = to; g.push(to); move(j, to);
		}
		// no room for a third: what came goes back
		if (g.length < 3) for (const [j, from] of back.reverse()) { at.delete(list[j].c); at.set(from, j); list[j].c = from; move(j, from); }
		now = share();
	}
	return [before, now];
}

/**
 * What a heap of resources is (S752; a blind reader's sign of December 26th, 2026: "a pair of its own resource beside every mine"). The makers lay random heaps, 64 in 100 at the middle and from none to all of them by the maker, and beside their
 * mines 70 to 100 mines, which show as anything; a heap of the mine's own kind lies at 54 of 100 sawmills and ore pits and at 32 of 100 of the five others. Ours: 30 in 100 random, three beside 100 mines, a heap of its own at 55 of the five others,
 * for every heap at a mine had been made the mine's own (minewhat.js). By land, so that every country has as many random ones in proportion; the number of heaps stays.
 * nameLoot({ list: [{ kind, land, mine: { id, own, dear, d } | null }], share, deck, rng }) -> kinds; kind: 'random' or a resource; share: percent random; deck: the kinds a named one is drawn from
 */
function nameLoot({ list, share, deck, rng }) {
	const out = list.map(p => p.kind), stay = new Set(), at = new Map(), other = own => { const l = deck.filter(k => k !== own); return l.length ? l[(rng() * l.length) | 0] : 'random'; };
	list.forEach((p, i) => { if (!p.mine) return; if (!at.has(p.mine.id)) at.set(p.mine.id, []); at.get(p.mine.id).push(i); });
	for (const l of at.values()) { const { own, dear } = list[l[0]].mine, u = rng(), n = dear ? (u < 0.5 ? 0 : u < 0.78 ? 1 : u < 0.97 ? 2 : 3) : u < 0.28 ? 0 : u < 0.5 ? 1 : u < 0.92 ? 2 : 3;   // of the mines that have a heap at all
		l.sort((a, b) => list[a].mine.d - list[b].mine.d || a - b).forEach((i, k) => { if (k < n) { out[i] = own; stay.add(i); } else if (rng() < 0.5 + share / 200) { out[i] = 'random'; stay.add(i); } else if (out[i] === own) out[i] = other(own); }); }
	const lands = new Map(); list.forEach((p, i) => { if (!lands.has(p.land)) lands.set(p.land, []); lands.get(p.land).push(i); });
	for (const l of lands.values()) { let off = Math.round(share / 100 * l.length + 0.4 * (rng() - 0.5)) - l.filter(i => out[i] === 'random').length; for (const [, i] of l.filter(i => !stay.has(i)).map(i => [rng(), i]).sort((a, b) => a[0] - b[0])) { if (!off) break; if (off > 0 && out[i] !== 'random') { out[i] = 'random'; off--; } else if (off < 0 && out[i] === 'random') { out[i] = other(list[i].mine && list[i].mine.own); off++; } } }
	return out;
}

/**
 * Treasure lies gathered or strewn as on the map's own original (the same reader: "piles spread evenly, where the originals gather them at a guarded place and leave other ground empty"). In fields of 9x9 tiles the pieces' variance over their mean
 * is 0.6 to 6.9 on the originals, 1.4 at the middle (1 is chance), and ours had 0.9 to 2.1 whatever original they followed, r 0.32 (gathered.js). A heap goes as it lies, or a single piece, from a field with few to one with many, or the other way,
 * until the goal is reached; none leaves its pool (a land, watched by a stack or not), none comes to touch another heap.
 * evenLoot({ list: [{ c, pool }], W, H, ground(c), open(c, pool), goal, move(i, to), rng }) -> [before, after]; pool null: the piece stays
 */
function evenLoot({ list, W, H, ground, open, goal, move, rng, tries = 5000, field = 9 }) {
	const gw = Math.floor(W / field), gh = Math.floor(H / field), k = c => { const i = ((c % W) / field) | 0, j = (((c / W) | 0) / field) | 0; return i < gw && j < gh ? j * gw + i : -1; }, bare = new Float64Array(gw * gh); for (let c = 0; c < W * H; c++) if (k(c) >= 0 && ground(c)) bare[k(c)]++;
	const ok = [...bare.keys()].filter(f => bare[f] >= field * field / 3), isOk = new Set(ok), n = new Float64Array(gw * gh), at = new Map(list.map((p, i) => [p.c, i])); for (const p of list) if (isOk.has(k(p.c))) n[k(p.c)]++;
	let sum = 0, sq = 0; for (const f of ok) { sum += n[f]; sq += n[f] ** 2; } const uneven = (s, q) => { const m = s / ok.length; return m > 0 ? (q / ok.length - m * m) / m : 0; }, round = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const first = uneven(sum, sq); let now = first; if (!ok.length || sum < 12) return [first, now]; const tiles = new Map(); for (let c = 0; c < W * H; c++) if (isOk.has(k(c)) && ground(c)) { if (!tiles.has(k(c))) tiles.set(k(c), []); tiles.get(k(c)).push(c); }
	for (let t = 0; t < tries && Math.abs(now - goal) > 0.04 * goal + 0.02; t++) {
		const up = now < goal, i0 = (rng() * list.length) | 0, f = k(list[i0].c); if (list[i0].pool === null || !isOk.has(f)) continue; const g = [i0], has = new Set(g); for (let h = 0; h < g.length; h++) for (const u of round(list[g[h]].c)) if (at.has(u) && !has.has(at.get(u))) { has.add(at.get(u)); g.push(at.get(u)); } if (g.length > 9 || g.some(i => list[i].pool === null)) continue;
		// the field it goes to: one of two or three drawn, the fullest or the emptiest
		let to = -1; for (let j = 0; j < 3; j++) { const q = ok[(rng() * ok.length) | 0]; if (q !== f && (to < 0 || (up ? n[q] > n[to] : n[q] < n[to]))) to = q; } if (to < 0 || (up ? n[to] < n[f] - g.length : n[to] >= n[f])) continue; const l = tiles.get(to);
		for (let j = 0; j < 14; j++) {
			const c0 = l[(rng() * l.length) | 0], dx = c0 % W - list[i0].c % W, dy = ((c0 / W) | 0) - ((list[i0].c / W) | 0), new1 = g.map(i => { const x = list[i].c % W + dx, y = ((list[i].c / W) | 0) + dy; return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; });
			if (!new1.every((c, m) => c >= 0 && open(c, list[g[m]].pool) && !at.has(c) && round(c).every(u => !at.has(u) || has.has(at.get(u))))) continue;
			const m = new Map(); g.forEach((i, z) => { const a = k(list[i].c), b = k(new1[z]); if (isOk.has(a)) m.set(a, (m.get(a) || 0) - 1); if (isOk.has(b)) m.set(b, (m.get(b) || 0) + 1); }); let s2 = sum, q2 = sq; for (const [a, v] of m) { s2 += v; q2 += (n[a] + v) ** 2 - n[a] ** 2; } const then = uneven(s2, q2); if (Math.abs(then - goal) >= Math.abs(now - goal)) break;
			for (const [a, v] of m) n[a] += v; sum = s2; sq = q2; now = then; for (const i of g) at.delete(list[i].c); g.forEach((i, z) => { list[i].c = new1[z]; at.set(new1[z], i); move(i, new1[z]); }); break;
		}
	}
	return [first, now];
}

/** Whether tile c is the last open one before some building's door. fronts: for every building the tiles it is entered from; open(c) as the ground stands when asked. */
function lastWays(fronts, open) { const at = new Map(); fronts.forEach(l => l.forEach(c => { if (!at.has(c)) at.set(c, []); at.get(c).push(l); })); return c => (at.get(c) || []).some(l => !l.some(q => q !== c && open(q))); }

module.exports = { bankShares, BANK_SHARE, pairLoot, gatherLoot, evenLoot, nameLoot, pickMixed, lastWays, towardShares, KIND_SHARE, capKinds, partKinds, layNiches, carveRooms, repeatKinds, cutDoors, closeRims, gatesToMiddle, keepApart };
