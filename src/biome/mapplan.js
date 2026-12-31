'use strict';
/**
 * mapplan.js - the plan of an Open Country map, laid before anything else (S752; the player, 2026-12-24, on two maps that had every amount of the originals: "These aren't even close.").
 *
 * 27 of the 28 originals of the type have an idea one can say in a sentence, and it is carried by how the lands lie: walls of scenery on their seams with few doors, castles in lands of their own, roads for one purpose, sides
 * alike (roster\STUDY-S752-open-country.md). Until then ours drew amounts and strewed them over one field. A plan is drawn from a family; this file has the first, "middle": a middle that everybody faces
 * (And One for All, Crimson and Clover, Elbow Room, Hold the Middle, Sands of Blood, Rebellion, Rumble in the Bogs, Overthrow Thy Neighbors).
 *
 * drawPlan({ W, H, players, seed }) -> plan: { family, say, starts: [[x, y]], roads, towns, ... }     what the map is, by the seed alone
 * layPlan(plan, W, H, playerStarts) -> { zone, seeds, roles, grounds }     every tile's land; the lands of the starts first, in the order of playerStarts
 * links(roles, edges) -> Map(key -> kind)     which seams have a door
 */
const { xorshift } = require('../wfc/solver');
const TAU = 2 * Math.PI;
// how far a border between countries waves, in tiles (long, middle, short waves), and the small waves of the shores: read on planned lands after the smoothing that takes off teeth the engine's ground tiles do not fit (shore.js,
// 120 maps of 72 and 108): 17 to 24 percent of the outline in straight runs of four and more, the originals 16 / 22 / 29. Steps of two tiles, which need no smoothing, came to 57.
const WAVES = [2.4, 1.8, 0.8, 1.5], ROUND = 0.74;   // ROUND: a round country is what a disc of that share of its half width touches, rolled inside it (0.62 with five and more, whose sectors are wedges)

/**
 * What the family may be, from its eight originals. Drawn by the seed; only what works for the number of players.
 *   behind   starts in an inner ring, ranges from the middle to the edge, a foreign land behind every castle (And One for All)
 *   between  starts in an inner ring, the foreign lands lie at the ends of the ranges, each between two countries: all of them, or every other one (Rebellion; Crimson and Clover)
 *   ends     starts far out, the middle a large wild country everybody has a gate to, walled round (Sands of Blood, Hold the Middle)
 *   knots    starts far out with ranges between them, foreign lands between the countries (Overthrow Thy Neighbors)
 *   belt     the middle is a wild belt from edge to edge, countries on both sides of it (Rumble in the Bogs)
 *   star     the middle reaches out to the map's edge between the countries, one arm to a seam (Hold the Middle's brown cross)
 *   leaves   round countries, each ringed by its wall, in one wild land (Crimson and Clover, without its water)
 *   lanes    the wild land is long lanes side by side across the map, walled on both sides, the countries lie between them; one changes from lane to lane at their ends alone (When Dragons Clash; S883, the player, 2026-12-29: "missing the long "lanes" from the original").
 *            Never drawn: only a map that follows an original with lanes has them (LANES). Read on that original (smk mini.js, lanes.js): three lanes from the upper left to the lower right, 4 to 7 tiles wide between the walls, 55 to 95 long, the middle one of bare earth with the road along it, joined at both ends
 * With the first four alone three maps or more of eight in a row were of one kind in 96 rows of 100; with seven it is 59 (the lead, 2026-12-24: "three of eight maps being the same kind").
 * The grounds of the lands are those of the ONE original whose row the map follows, dealt so that each takes the share it has there (ownlands.js dress; until 2026-12-26 weights over all originals), and so are the castles to take and the kinds of mines.
 * The middle: a keep on open stones, a pyramid behind a wall, or a castle to take. The countries: one ground, or each its own. The sides: alike, or a little off.
 */
const LAYOUTS = ['behind', 'between', 'ends', 'knots', 'belt', 'star', 'leaves'], BIG = new Set(['belt', 'star', 'leaves', 'lanes']);
/** The originals whose open ground runs in long lanes: how many, which way (radians; x to the right, y down), and half a lane's width as a share of the map's side. By the number of countries: the lanes, and in how many countries each band between two lanes is cut. */
/* town: a town to take stands in a wide place of the middle lane, that far from the middle of the map as a share of its side (the original's gray town in its pale ridge at 30,19; S893) */ const LANES = { When_Dragons_Clash: { phi: Math.PI / 4, half: 0.041, town: -0.21 } }, BANDS = { 2: [1, 1], 3: [2, 1], 4: [3, 1], 5: [2, 3], 6: [3, 2], 8: [3, 3] };
/** The kinds a map of this size with this many countries can be: a star and round countries take three and more, five and six of them a large map (on 72x72 the arms came out thinner than their walls), eight are too many for either. */
/** How far apart two players' castles stand at least, in tiles (S830; the player, 2026-12-27: "Vary like the originals, but never nearer than about two fifths of the map's side"); seven and eight round one middle come as near as the size makes them. */
const apartFor = (players, side) => side * Math.min(0.4, 0.72 * Math.sin(Math.PI / Math.max(2, players)));
/* with five and more no foreign land has room behind a castle that far out */ const kindsFor = (n, side) => LAYOUTS.filter(k => (k !== 'behind' || n <= 4) && ((k !== 'star' && k !== 'leaves') || (n >= 3 && n <= 6 && (n <= 4 || side >= 100))));
/** How many countries come to one player: where one would be larger than 3,600 tiles the others are nobody's, each with a castle to take (108x108, two players, seed 48214: two fields of 4,500 tiles with nothing to divide them). Eight at most. */
const countriesEach = (players, area, most = 3600) => Math.max(1, Math.min(Math.floor(8 / players), Math.ceil(area / players / most)));
/**
 * What the player's own sliders do to a plan (the player: every slider changes the map). Read only where the player moved one, so a map without any is what it was.
 *   Biome size          how large a country may be before it is divided, and how large the middle, the side lands and the wild land are
 *   Start biome size    more of the land for the countries, less for all others, and the other way round
 *   Most biomes         nobody's countries go first, then side lands
 *   Biome size variety  side lands large and small, and the middle out of the map's center (the countries are evened after it)
 *   Neutral town biomes the castles to take, as a share of the plan's: 0 none, more than the plan has where a land without a player has room
 *   Keymaster pockets   a kind of map that has side lands, or there would be nothing to shut
 *   Border wobble       the waves of every border and shore; 0 draws them with a ruler
 */
function byLevers(l = {}) { const v = (k, d) => (l[k] === undefined || !Number.isFinite(Number(l[k])) ? d : Number(l[k])); return { most: 3600 * v('zoneCells', 400) / 400, wide: Math.pow(v('zoneCells', 400) / 400, 0.2) * Math.pow((1 - v('startZoneShare', 0.5)) / 0.5, 0.6), cap: v('zoneCap', 1e9), variety: v('zoneSizeVariety', 0), wobble: v('biomeWobble', 0.6) / 0.6, towns: v('townRatio', 0.1) / 0.1, pockets: Math.round(v('keymasterPockets', 0)) }; }
const COUNT = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'], NAME = { grass: 'grass', dirt: 'bare earth', snow: 'snow', swamp: 'swamp', sand: 'sand', rough: 'stones', lava: 'lava' }, nameOf = g => NAME[g] || g;

/** The ground of every country: its own, the middle and the side lands that touch it, in tiles. Nobody's countries are no side land here, and a wild land that crosses the map is left out: it is so large that it hid countries of 895 and 547 tiles. */
function groundsOf(plan, W, H) {
	const { zone, roles, owners, own } = layPlan(plan, W, H, null), size = roles.map(() => 0), touch = roles.map(() => new Map()), side = z => z > plan.n && z <= plan.n + plan.heads.length;
	for (let c = 0; c < W * H; c++) { const z = zone[c]; if (plan.sea && plan.sea[c]) continue; size[z]++; for (const q of [c % W < W - 1 ? c + 1 : -1, c + W < W * H ? c + W : -1]) { if (q < 0 || zone[q] === z) continue; for (const [a, b] of [[z, zone[q]], [zone[q], z]]) if (a !== plan.n && !side(a) && side(b)) touch[a].set(b, (touch[a].get(b) || 0) + 1); } }
	return own.map(i => size[i] + (plan.big ? 0 : size[plan.n]) + [...touch[i]].filter(v => v[1] >= 3 && (!owners[v[0]] || owners[v[0]].includes(i))).reduce((n, v) => n + size[v[0]], 0));
}
/** The same for a belt: the cuts between the countries of one side, and the belt itself, which moves toward the side with fewer of them. */
function evenBelt(plan, W, H) {
	const b = plan.belt, deep = plan.side / 2 - b.half; let best = null; for (let t = 0; t < 24; t++) {
		const g = groundsOf(plan, W, H), even = Math.min(...g) / Math.max(...g); if (!best || even > best.even) best = { even, cuts: b.cuts.map(l => l.slice()), shift: b.shift }; if (even >= 0.95) break;
		const by = [0, 1].map(k => g.filter((_, i) => b.sides[i] === k)), mean = by.map(l => l.reduce((n, v) => n + v, 0) / Math.max(1, l.length));
		b.cuts.forEach((l, k) => l.forEach((_, i) => { l[i] += 0.7 * (by[k][i + 1] - by[k][i]) / 2 / deep; })); b.shift = Math.max(-0.24 * plan.side, Math.min(0.24 * plan.side, b.shift + 0.7 * (mean[0] - mean[1]) / (plan.side * (1 / by[0].length + 1 / by[1].length)))); }
	b.cuts = best.cuts; b.shift = best.shift; plan.even = best.even; return plan;
}
/** The same for lanes: how far the outer ones lie from the middle one, on each side, and where the bands between them are cut. */
function evenLanes(plan, W, H) {
	const l = plan.lanes, inner = l.k > 1, S = plan.side, wet = require('./lakes').wetOf(plan, W, H); let best = null; const keep = () => ({ off: l.off.slice(), cuts: l.cuts.map(c => c.slice()) }), put = b => { l.off = b.off.slice(); l.cuts = b.cuts.map(c => c.slice()); };
	for (let t = 0; t < 30; t++) { const g = groundsOf(plan, W, H).map((v, k) => v - wet[k]), even = Math.min(...g) / Math.max(...g); if (!best || even > best.even) best = { even, ...keep() }; if (even >= 0.95 || !inner) break;
		// the countries in their order: the corner on the one side, the bands piece by piece, the corner on the other
		const bands = l.cuts.length, by = [[g[0]]]; let i = 1; for (let b = 0; b < bands; b++) { by.push(g.slice(i, i + l.cuts[b].length + 1)); i += l.cuts[b].length + 1; } by.push([g[i]]); const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
		for (let b = 0; b < bands; b++) for (let c = 0; c < l.cuts[b].length; c++) l.cuts[b][c] += 0.5 * (by[b + 1][c + 1] - by[b + 1][c]) / (0.3 * S);
		const left = by[0][0] - mean(by[1]), right = by[by.length - 1][0] - mean(by[by.length - 2]), n1 = l.cuts[0].length + 1; l.off[0] += 0.3 * Math.max(-0.06 * S, Math.min(0.06 * S, -left / S * n1)); l.off[l.k - 1] += 0.3 * Math.max(-0.06 * S, Math.min(0.06 * S, right / S * n1)); }
	put(best); plan.even = best.even; return plan;
}
/** No castle's picture over a lake, nor its gate at the water: six rows over the gate and three tiles before it. */
const offLakes = (p, W) => p.starts.every(([x, y]) => p.lakes.every(q => q.tiles.every(c => { const a = c % W - x + 2, b = ((c / W) | 0) - y - 1; return b > 0 ? b > 3 || Math.abs(a) > 2 : b < -6 || a < -5 || a > 4; })));
/** The plan's lands with its lakes taken out (lakes.js): no castle stands nearer to one than to a border. */
function dryPlan(plan, W, H, starts = null, under = 0) { const l = layPlan(plan, W, H, starts); if (plan.lakes) { l.zone = l.zone.slice(); for (const q of plan.lakes) for (const c of q.tiles) for (let k = 0; k <= under; k++) if (c + k * W < W * H) l.zone[c + k * W] = -9; } if (plan.sea) { l.zone = l.zone.slice(); for (let c = 0; c < W * H; c++) if (plan.sea[c]) for (let k = 0; k <= under; k++) if (c + k * W < W * H) l.zone[c + k * W] = -9; } return l; }   // under: rows below a lake too, a castle is drawn seven tiles high over its gate
/** The heart of every country: the tile farthest from its borders, of several the one nearest to its middle. A castle stands there; its anchor is two tiles to the right and one below. */
function heartsOf(plan, W, H) {
	const { zone, own } = dryPlan(plan, W, H, null, 3), N = W * H; return own.map(k => {
		const d = new Int16Array(N), q = []; let sx = 0, sy = 0, n = 0; for (let c = 0; c < N; c++) { if (zone[c] !== k) continue; const x = c % W, y = (c / W) | 0; sx += x; sy += y; n++; if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => { const u = x + a, v = y + b; return u < 0 || v < 0 || u >= W || v >= H || zone[v * W + u] !== k; })) { d[c] = 1; q.push(c); } }
		for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, c = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && zone[c] === k && !d[c]) { d[c] = d[q[h]] + 1; q.push(c); } } }
		let most = 0; for (const c of q) most = Math.max(most, d[c]); let at = q[0], v = Infinity; for (const c of q) if (d[c] >= 0.8 * most) { const w = Math.hypot(c % W - sx / n, ((c / W) | 0) - sy / n); if (w < v) { v = w; at = c; } }
		return { x: Math.max(6, Math.min(W - 5, at % W + 2)), y: Math.max(6, Math.min(H - 5, ((at / W) | 0) + 1)), deep: most, n }; });
}
/**
 * Where the castle stands in its country. The originals put it far from the country's middle more often than near it (its rank by that distance among all tiles of the country: 3 / 29 / 77 at the 10th, middle and 90th percent,
 * ours 1 / 10 / 46; Crimson and Clover has all four in the outer corners, the way out at the other end). One draw a map, the same in every country: out, to one side (all the same way round), or in the middle.
 */
function seatsOf(plan, W, H, hearts) {
	const { zone, own } = dryPlan(plan, W, H, null, 3), N = W * H, seat = plan.seat; if (seat.kind === 'middle') return hearts.map(h => [h.x, h.y]);
	return hearts.map((h, k) => {
		const z = own[k], d = new Int16Array(N), q = []; for (let c = 0; c < N; c++) { if (zone[c] !== z) continue; const x = c % W, y = (c / W) | 0; if (!x || !y || x === W - 1 || y === H - 1 || [c - 1, c + 1, c - W, c + W].some(u => zone[u] !== z)) { d[c] = 1; q.push(c); } }
		for (let i = 0; i < q.length; i++) { const x = q[i] % W, y = (q[i] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, c = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && zone[c] === z && !d[c]) { d[c] = d[q[i]] + 1; q.push(c); } } }
		// a castle is six wide and stands five deep: seven tiles from the border, less where the country is narrow
		const hx = h.x - 2, hy = h.y - 1, least = Math.min(7, Math.max(5, 0.62 * h.deep)), a = Math.atan2(hy - plan.cy, hx - plan.cx) + (seat.kind === 'side' ? seat.sign * Math.PI / 2 : 0), ux = Math.cos(a), uy = Math.sin(a); let far = 0, at = null;
		for (const c of q) { if (d[c] < least) continue; const s = (c % W - hx) * ux + (((c / W) | 0) - hy) * uy - 0.35 * Math.abs((c % W - hx) * uy - (((c / W) | 0) - hy) * ux); if (s > far) { far = s; at = c; } } if (at === null) return [h.x, h.y];
		const tx = hx + seat.how * (at % W - hx), ty = hy + seat.how * (((at / W) | 0) - hy); let best = at, v = Infinity; for (const c of q) { if (d[c] < least) continue; const w = Math.hypot(c % W - tx, ((c / W) | 0) - ty); if (w < v) { v = w; best = c; } }
		return [Math.max(6, Math.min(W - 5, best % W + 2)), Math.max(6, Math.min(H - 5, ((best / W) | 0) + 1))]; });
}
/** Moves the seams until every start has as much ground as the others (equal angles give unequal land on a square: with five players the poorest had 0.62 of the richest's). */
function evenOut(plan, W, H) {
	if (plan.layout === 'belt') return evenBelt(plan, W, H); if (plan.layout === 'lanes') return evenLanes(plan, W, H);
	plan.give = plan.axis.map(() => 0); let best = null; for (let t = 0; t < (plan.side > 144 ? 7 : 14); t++) {   // (S952: a plan of 180 by 180 took 46 seconds to draw)
		const g = groundsOf(plan, W, H), even = Math.min(...g) / Math.max(...g); if (!best || even > best.even) best = { even, give: plan.give.slice() }; if (even >= 0.95) break;
		// which axis is whose start: starts are drawn in the order of the axes
		const mean = g.reduce((a, b) => a + b, 0) / g.length; plan.give = plan.give.map((v, i) => Math.max(plan.sea ? -0.8 : -0.35, Math.min(plan.sea ? 0.8 : 0.35, v + 0.5 * (mean - g[i]) / mean))); }
	plan.give = best.give; plan.even = best.even; return plan;
}

function drawPlan(o) {
	// a draw whose starts stand too near each other or outside their own country is drawn again
	const dressed = p => { if (p.lakes) require('./lakes').keepMouths(p, o.W, o.H, layPlan(p, o.W, o.H, null).zone); require('./ownlands').dress(p, layPlan(p, o.W, o.H, null), o.W, o.H, o.seed); p.say = tell(p); return p; };
	let p = null, best = null; for (let t = 0; t < (Math.min(o.W, o.H) > 144 ? 10 : 40); t++) {
		p = evenOut(drawOnce(p && t < 30 ? { ...o, layout: p.layout, center: p.center } : o, t), o.W, o.H);   // the kind of map stays, or the kinds that are redrawn more would grow rare
		const asks = p.layout === 'lanes' && !(o.levers || {}).noLakes /* Water content None is a dry map */ && require('./lakes').LAKES[p.of]; p.lakes = asks ? require('./lakes').placeLakes(p, o.W, o.H, layPlan(p, o.W, o.H, null)) : null;
		const hearts = heartsOf(p, o.W, o.H); p.lands = hearts.map(h => ({ x: h.x - 2, y: h.y - 1, r: Math.sqrt(h.n / Math.PI), a: Math.atan2(h.y - 1 - p.cy, h.x - 2 - p.cx) }));
		if (BIG.has(p.layout) || ((p.layout === 'ends' || p.layout === 'knots') && p.seat.kind !== 'middle') || p.sea) { p.places = seatsOf(p, o.W, o.H, hearts); p.starts = p.mine.map(k => p.places[k]); }
		if (BIG.has(p.layout)) { p.frames = hearts.map(h => ({ x: h.x - 2, y: h.y - 1, r: Math.sqrt(h.n / Math.PI), a: Math.atan2(h.y - 1 - p.cy, h.x - 2 - p.cx) })); }
		if (p.lanes && p.lanes.town) { const t0 = p.lanes.town, l = TOWN_AT.map((v, k) => { p.lanes.town = t0 + v; return [clearTown(p), -k, t0 + v]; }).sort((a, b) => b[0] - a[0] || b[1] - a[1]); p.lanes.town = l[0][2]; if (l[0][2] !== t0) { const wet = require('./lakes').wetOf(p, o.W, o.H), g = groundsOf(p, o.W, o.H).map((v, k) => v - wet[k]); p.even = Math.min(...g) / Math.max(...g); } }
		const gap = Math.min(Infinity, ...p.starts.flatMap((a, i) => p.starts.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1])))), worth = 6 * Math.min(1, gap / apartFor(o.players, p.side)) + 0.5 * Math.min(1, p.even / 0.88) + (asks ? (p.lakes ? (offLakes(p, o.W) ? 0 : -3) : -20) : 0) /* the lakes of the original come before the last tile between two starts */ + (clearTown(p) >= 13 ? 0.1 * (clearTown(p) - 9) : -2); if (!best || worth > best.worth) best = { worth, p };
		if (p.even < 0.88 || clearTown(p) < 15 || (asks && !(p.lakes && offLakes(p, o.W))) || gap < 0.98 * apartFor(o.players, p.side)) continue; const { zone } = dryPlan(p, o.W, o.H, p.starts.map(([x, y]) => ({ x, y }))), near = Math.min(...p.places.flatMap((a, i) => p.places.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))));
		if (near >= Math.min(13, 0.18 * p.side) && p.starts.every(([x, y], i) => (o.players <= 4 ? [[0, 0], [-4, 0], [4, 0], [0, -4], [0, 4], [-3, -3], [3, 3], [-3, 3], [3, -3]] : [[0, 0], [-3, 0], [3, 0], [0, -3], [0, 3]]).every(([a, b]) => { const u = x + a, v = y + b; return u < 0 || v < 0 || u >= o.W || v >= o.H || zone[v * o.W + u] === i; }))) return dressed(p); }
	return dressed(best.p);   // none in forty draws: the one that comes nearest to it
}

/**
 * The roads and rivers of a map, by the counts of the 28 originals: no road at any castle on 8, each castle's own to its sawmill and ore pit on 13, a net on 7; earth, gravel or stones 17 / 7 / 4; rivers on 20, 12 to 37 tiles to 1,000.
 * Of the 23 large ones (72 tiles and more) 4 have no road at all and 6 a net, so none on 5 of 28 and a net on 8 (roadmaps.js, 2026-12-25: eight of twenty of ours had none).
 * Rivers: 94 of 100 large originals have one, 6 / 22 / 40 tiles to 1,000 of land; ours came out at 24 / 41 / 48 on three maps of four, and a reader sees bits of river everywhere (riverbits.js). 1 of this number gives 17 tiles.
 */
// own: the row of the one original the map follows (bodies.js drawCharacter): how many road tiles it has to 1,000 of land (S752, the lead on December 25th, 2026: "both originals have one through the whole square, neither of ours has any"). Of 100 large originals
// 11 have no road, 44 up to 45 tiles, each for a purpose of its own, 45 a net of 45 to 150; the shares above gave 25 / 54 / 21 and 13 tiles at the middle, theirs 38 (roadcount.js, roadrows.js)
function waysOf(r, own = null) { const a = r() * 28, b = r() * 28, c = r() * 28, d = r(); return { roads: own && own.roads !== undefined ? (own.roads < 50 ? 'own' : 'net') : a < 5 ? 'none' : a < 20 ? 'own' : 'net', roadType: own && Number.isInteger(own.roadKind) ? own.roadKind : b < 17 ? 0 : b < 24 ? 1 : 2, rivers: own && own.rivers !== undefined ? (own.rivers < 1 ? 0 : own.rivers / 13) : c < 3 ? 0 : 0.12 + 2.47 * d, rings: (e => (e < 0.5 ? 0 : e < 0.7 ? 1 : e < 0.85 ? 2 : e < 0.95 ? 4 : 5))(r()) }; }   // rings: how many a net keeps (roadswing.js openRings)
/** The seat of a map's castles and its spurs, drawn with a stream of their own. */
function seatOf(h, own = null) { const r = xorshift((h ^ 0x5ea7b0a7) >>> 0 || 1); for (let k = 0; k < 6; k++) r(); const u = r(); return { kind: u < 0.5 ? 'out' : u < 0.75 ? 'side' : 'middle', how: 0.65 + 0.35 * r(), sign: r() < 0.5 ? -1 : 1, spurs: r() < 0.55 ? 2 : 1, turn: r(), lean: r() < 0.5 ? -1 : 1, thick: r() * TAU, lone: r() < 0.67, ...waysOf(r, own) }; }

/** The middle of the dry land: half of it lies on either side, both ways (S951: a coast took a fifth of the map, and with the plan round the map's own middle nearly all of one country with it). */
function dryMiddle(sea, W, H) { const X = new Float64Array(W), Y = new Float64Array(H); let n = 0; for (let c = 0; c < W * H; c++) if (!sea[c]) { X[c % W]++; Y[(c / W) | 0]++; n++; } const half = l => { let s = 0; for (let i = 0; i < l.length; i++) { s += l[i]; if (s >= n / 2) return i; } return l.length >> 1; }; return [half(X), half(Y)]; }

function drawOnce({ W, H, players, seed, layout, center, levers, sea = null }, again) {
	const by = byLevers(levers);
	// seeds in a row must not draw alike: the seed is mixed well first (of the first 80 seeds 32 had one of the four layouts)
	let h = ((Number(seed) || 1) ^ Math.imul(again + 1, 0x9e3779b1)) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h = (h ^ (h >>> 16)) >>> 0;
	const row1 = require('./bodies').drawCharacter(seed), seat1 = seatOf(h, row1);
	const rng = xorshift(h || 1); for (let k = 0; k < 7; k++) rng();
	const pick = l => l[Math.min(l.length - 1, Math.floor(rng() * l.length))], mix = l => l.map(g => [rng(), g]).sort((a, b) => a[0] - b[0]).map(v => v[1]);
	// n countries, every one a player's or, on a large map with few players, one of `every`
	const P = Math.max(2, players), side = Math.min(W, H), every = (e => { while (e > 1 && P * e + 1 > by.cap) e--; return e; })(countriesEach(P, W * H, by.most)), n = P * every; const [mx, my] = sea ? dryMiddle(sea, W, H) : [W / 2, H / 2]; let cx = mx + (rng() - 0.5) * 0.05 * W, cy = my + (rng() - 0.5) * 0.05 * H; const own0 = LANES[row1.of], lay = (l => (layout ? layout : own0 && (!by.pockets || levers.rolledPockets) /* pockets the player asked for go before lanes, which have no place for one; pockets drawn by chance do not */ && BANDS[n] && W === H && !require('../rmg/classicTypes').OUT.includes('lanes') ? 'lanes' : l))(layout || pick(kindsFor(n, side).filter(k => !require('../rmg/classicTypes').OUT.includes(k)).filter(k => !by.pockets || k === 'between' || k === 'knots'))), mid0 = pick(['keep', 'temple', 'castle']); if (by.variety) { cx += (rng() - 0.5) * 0.24 * by.variety * W; cy += (rng() - 0.5) * 0.24 * by.variety * H; }
	// whose a country is: every second or third round the middle; along a belt the players have its corners, two of them across from each other. The side lands: behind every castle, or at the end of every range, or of every other one
	const down = Math.ceil(n / 2), ring = [...Array(n).keys()], mine = every === 1 ? ring : lay === 'belt' ? [0, ...(P === 2 ? [n - 1] : [down - 1, down, n - 1])].slice(0, P).sort((a, b) => a - b) : ring.filter(i => i % every === 0), free = ring.filter(i => !mine.includes(i));
	const half = rng() < 0.5 && (lay === 'between' || lay === 'knots') && n % 2 === 0 && n > 2, lands0 = lay === 'ends' || BIG.has(lay) ? [] : lay === 'behind' ? mine : ring.filter(i => !half || i % 2 === 0), lands = lands0.length + n + 1 > by.cap ? lands0.filter((_, k) => k < Math.max(0, by.cap - n - 1)) : lands0;
	// the castles to take are as many as the original of the map has to its land (ownlands.js); every player has as many beside him as the others, so all side lands have one, or every other one, or none; what is over stands in the middle
	const spots = BIG.has(lay) ? (n <= 4 || side >= 100 ? (lay === 'belt' || lay === 'lanes' ? 2 : n) : 0) : lands.length, even = lay === 'behind' || lay === 'belt' || half || spots !== n || n % 2 ? [0, spots] : [0, spots / 2, spots], want = require('./ownlands').castlesFor(seed, W * H, P) - free.length, off = [0, 1].map(c => Math.min(...even.map(x => Math.abs(want - c - x))));
	const mid = center || (lay === 'lanes' && own0 && own0.town && by.towns > 0 ? 'castle' : null) || (off[1] < off[0] && by.towns > 0 && (mid0 === 'castle' || rng() < 0.6) ? 'castle' : (off[0] < off[1] || by.towns === 0) && mid0 === 'castle' ? (rng() < 0.5 ? 'keep' : 'temple') : mid0), take = even.reduce((a, x) => (Math.abs(want - (mid === 'castle' ? 1 : 0) - x) < Math.abs(want - (mid === 'castle' ? 1 : 0) - a) ? x : a), 0);
	// four players: the ranges as an X or as a cross; a land at the end of a range has more room on a side than in a corner
	const crossed = rng() < 0.5, turn = n === 4 ? (lay === 'behind' || lay === 'between' ? -Math.PI / 2 : lay === 'knots' || lay === 'leaves' ? -Math.PI / 4 : crossed ? -Math.PI / 4 : -Math.PI / 2) + (rng() - 0.5) * (lay === 'leaves' ? 0.1 : 0.25) : rng() * TAU, loose = rng() < 0.4, axis = [...Array(n)].map((_, i) => turn + i * TAU / n + (loose ? (rng() - 0.5) * 0.3 : 0)), wave = [rng() * TAU, rng() * TAU, rng() * TAU];
	const far = lay === 'ends' || lay === 'knots' || BIG.has(lay), least = 7.5 / Math.sin(Math.PI / Math.max(3, n)), heart = (lay === 'ends' ? 0.2 : lay === 'star' ? 0.12 : lay === 'leaves' ? 0.11 : mid === 'castle' ? 0.115 : mid === 'temple' ? 0.09 : 0.085) * side * (by.wide === 1 ? 1 : Math.max(0.8, Math.min(1.8, by.wide))), inner = Math.max((lay === 'between' ? 0.2 : 0.155) * side, least, 1.12 * heart + 5, Math.min(0.4 * side, apartFor(P, side) / (2 * Math.sin(Math.PI / Math.max(2, P))) + 1)), clamp = (v, m) => Math.max(6, Math.min(m - 5, v));
	const at = a => { const [ex, ey] = edgeAt({ cx, cy, sea }, W, H, a), r = far ? Math.max(least, Math.hypot(ex - cx, ey - cy) - 0.13 * side) : inner; return [Math.round(clamp(cx + r * Math.cos(a) + 2, W)), Math.round(clamp(cy + r * Math.sin(a) + 1, H))]; }, places = axis.map(at);
	// the wild belt: level, upright or slantwise; its countries, more of them on the first side where they are odd
	const lean = rng(), belt = lay !== 'belt' ? null : { phi: (n <= 4 ? [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4] : [0, Math.PI / 2])[Math.floor(lean * (n <= 4 ? 4 : 2))] + (rng() - 0.5) * 0.22, half: 0.125 * side * (by.wide === 1 ? 1 : Math.max(0.65, Math.min(1.6, by.wide))), shift: 0, sides: axis.map((_, i) => (i < Math.ceil(n / 2) ? 0 : 1)), cuts: [Math.ceil(n / 2), Math.floor(n / 2)].map(k => [...Array(k - 1)].map((_, i) => (-0.5 + (i + 1) / k) * side)) };
	// the lanes: the way they run on the original, the middle one through the map's middle, the outer ones as far off as makes the countries alike (evenLanes)
	const lanes = lay !== 'lanes' ? null : (([k, cut]) => ({ k, town: mid === 'castle' && own0 && own0.town ? own0.town : 0, phi: (own0 || LANES.When_Dragons_Clash).phi + (rng() - 0.5) * 0.1, half: Math.max(2.9, (own0 || LANES.When_Dragons_Clash).half * side) * (by.wide === 1 ? 1 : Math.max(0.8, Math.min(1.5, by.wide))), shift: 0, off: k === 1 ? [0] : k === 2 ? [-0.17 * side, 0.17 * side] : [-0.3 * side, 0, 0.3 * side], cuts: [...Array(k - 1)].map(() => [...Array(cut - 1)].map((_, i) => (-0.5 + (i + 1) / cut) * side)) }))(BANDS[n] || BANDS[6]);
	const heads = lands.map(i => (lay === 'behind' ? axis[i] : axis[i] + ((axis[(i + 1) % n] + (i + 1 === n ? TAU : 0)) - axis[i]) / 2)), size = heads.map(() => (lay === 'behind' ? Math.min(0.2, Math.max(0.11, 0.5 - inner / side - 0.09)) : half ? 0.21 : 0.17) * side * (loose ? 0.92 + 0.16 * rng() : 1) * (by.wide === 1 ? 1 : Math.max(0.75, Math.min(1.35, by.wide))) * (by.variety ? 1 + 0.7 * by.variety * (rng() - 0.6) : 1));
	// homes, middle and bays (the grounds of the countries, of the middle and of the side lands) come last, when it is known how large each land is: ownlands.js dress
	return { ...(sea ? { sea } : {}), family: 'middle', layout: lay, ...(lanes && own0 ? { of: row1.of } : {}), center: mid, n: P, mine, free, places, headOf: lands, cx, cy, side, turn, axis, wave, ring: inner, starts: mine.map(i => places[i]), mid: heart, heads, half, size, bay: 0.2 * side, homes: axis.map(() => 'grass'), home: 'grass', middle: 'grass', bays: heads.map(() => 'grass'), bare: false, walled: lay === 'ends' || mid === 'temple' || BIG.has(lay), belt, lanes, big: BIG.has(lay), gates: !BIG.has(lay) ? 0 : lay === 'lanes' ? 1 : side >= 100 || lay !== 'belt' ? 2 : 1,
		arms: lay !== 'ends' && lay !== 'star' && lay !== 'leaves', shared: lay === 'between' || lay === 'knots', tone: row1.grounds === undefined ? 2.7 : row1.grounds, roads: seat1.roads, roadGoal: row1.roads === undefined ? undefined : Math.max(row1.roads, seat1.roads === 'own' ? (side >= 100 ? 24 : 16) : 0) /* S295, S953: no map without roads, and each castle's own go to its mines and on (an original has as few as none) */, roadKinds: row1.roadKinds, kinds: require('./mapkinds').buildingKinds(seed), towns: P, take, townShare: by.towns, seed, seat: { ...seat1, rings: row1.rings === undefined ? seat1.rings : Math.round(row1.rings * W * H / 1000) }, wobble: by.wobble, wide: by.wide, levers: levers || {}, levels: pick(LEVELS), far: mix([3, 4, 5, 6, 7]), amounts: amountsOf(seed, side) };
}

/** The plan in a sentence. */
function tell(p) {
	const n = p.axis.length, names = l => [...new Set(l)].map(nameOf).join(', '), kinds = new Set(p.homes), what = { keep: 'a dragon utopia on open ground', temple: 'a pyramid behind a wall', castle: 'a castle to take' }[p.center], holds = { keep: 'a dragon utopia', temple: 'a pyramid', castle: 'a castle to take' }[p.center], b = p.belt;
	const ground = kinds.size > 1 && !p.free.length ? `${kinds.size === n ? 'each on its own ground' : p.townGrounds ? 'on the grounds of their towns' : 'by turns on two grounds'} (${names(p.homes)})` : `on ${nameOf(p.homes[p.mine[0]])}`, foreign = names(p.bays), take = !p.take ? '' : p.take < p.heads.length ? ', every other one with a castle to take' : ' with a castle to take', wild = NAME[p.middle];
	const say = p.layout === 'lanes' ? `${COUNT[p.lanes.k]} long lane${p.lanes.k > 1 ? 's run side by side' : ' runs'} slantwise across the map, walled by rock and wood, ${p.lanes.k > 2 ? 'the middle one' : 'one'} of ${wild} with ${holds}; ${COUNT[n]} countries lie between them ${ground}, with a gate for each${p.lanes.k > 1 ? ', and one goes from lane to lane at their ends alone' : ''}`
		: p.layout === 'belt' ? `A wild belt of ${wild} crosses the map ${Math.abs(Math.sin(2 * b.phi)) > 0.7 ? 'slantwise' : Math.abs(Math.sin(b.phi)) > 0.7 ? 'from top to bottom' : 'from side to side'} and holds ${holds}; ${COUNT[n]} countries lie along it (${kinds.size > 1 && !p.free.length && !p.townGrounds ? `${NAME[p.homes[b.sides.indexOf(0)]]} on one side, ${NAME[p.homes[b.sides.indexOf(1)]]} on the other` : ground}), walled off from it, with gates for each`
		: p.layout === 'star' ? `A wild country of ${wild} reaches as a star of ${COUNT[n]} arms from the middle to the map's edge, between ${COUNT[n]} countries ${ground}, walled all along with gates for each; where the arms meet stands ${holds}`
		: p.layout === 'leaves' ? `${COUNT[n]} round countries ${ground}, each ringed by rock with its gates, lie in one wild land of ${wild} that holds ${holds}`
		: p.layout === 'behind' ? `${COUNT[n]} castles stand back to back round ${what}, ranges part their countries from there to the edge, and behind each lies a foreign land (${foreign})${take}; the countries ${ground}`
		: p.layout === 'between' ? `${COUNT[n]} countries ${ground} meet at ${what}, ranges run out between them, and ${p.half ? 'at every other range' : 'at the end of every range'} lies a foreign land (${foreign})${take} that two neighbors share`
			: p.layout === 'ends' ? `${COUNT[n]} castles sit out at the edge ${ground} round one large walled country of ${wild} that holds ${holds}, with a gate for each`
				: `${COUNT[n]} castles sit out at the edge ${ground}, ranges run between them to ${what} in the middle, and ${COUNT[p.heads.length]} foreign lands (${foreign})${take} lie between neighbors`;
	const f = p.free, others = f.length ? `; ${COUNT[f.length]} of the countries ${f.length > 1 ? 'are' : 'is'} nobody's${f.every(i => p.homes[i] === p.homes[p.mine[0]]) ? '' : ` (${names(f.map(i => p.homes[i]))})`}, with a castle to take in ${f.length > 1 ? 'each' : 'it'}` : ''; return say[0].toUpperCase() + say.slice(1) + others + (p.lakes ? '; a lake lies on either side of the lanes' : '');
}

/** Where the ray from the center at angle a leaves the map. */
function edgeAt(plan, W, H, a) { const c = Math.cos(a), s = Math.sin(a), t = Math.min(c > 1e-9 ? (W - 1 - plan.cx) / c : c < -1e-9 ? -plan.cx / c : Infinity, s > 1e-9 ? (H - 1 - plan.cy) / s : s < -1e-9 ? -plan.cy / s : Infinity); let k = t; if (plan.sea) { while (k > 0.3 * t && plan.sea[Math.round(plan.cy + k * s) * W + Math.round(plan.cx + k * c)]) k--; if (k <= 0.3 * t) k = t; } /* where the sea begins the land ends */ return [plan.cx + k * c, plan.cy + k * s]; }

/** The seam after country i: { m: its angle, at: [x, y] where the castle of the wild land stands on it, town: how far that is from the center, 0 where the map is too small for one }. */
function armOf(plan, W, H, i) { const n = plan.axis.length, a = plan.axis[i], m = a + ((plan.axis[(i + 1) % n] + (i + 1 === n ? TAU : 0)) - a) / 2, [ex, ey] = edgeAt(plan, W, H, m), q = plan.layout === 'leaves' ? 0.84 : 0.78; return { m, at: [plan.cx + q * (ex - plan.cx), plan.cy + q * (ey - plan.cy)], town: n <= 4 || plan.side >= 100 ? q * Math.hypot(ex - plan.cx, ey - plan.cy) : 0 }; }

/** Every land in one piece: what is cut off from the largest part of its land goes to the land it borders on most. */
function tidy(zone, lands, W, H) {
	const N = W * H; for (let round = 0; round < 4; round++) {
		const id = new Int32Array(N).fill(-1), parts = []; for (let c0 = 0; c0 < N; c0++) { if (id[c0] >= 0) continue; const z = zone[c0], q = [c0], k = parts.length, by = new Map(); id[c0] = k;
			for (let h = 0; h < q.length; h++) { const c = q[h], x = c % W; for (const u of [x ? c - 1 : -1, x < W - 1 ? c + 1 : -1, c - W, c + W]) { if (u < 0 || u >= N) continue; if (zone[u] !== z) by.set(zone[u], (by.get(zone[u]) || 0) + 1); else if (id[u] < 0) { id[u] = k; q.push(u); } } } parts.push({ z, q, by }); }
		if (parts.length === lands) return; const most = new Map(); for (const p of parts) if (!most.has(p.z) || p.q.length > most.get(p.z).q.length) most.set(p.z, p);
		for (const p of parts) if (most.get(p.z) !== p && p.by.size) { const to = [...p.by].sort((a, b) => b[1] - a[1])[0][0]; for (const c of p.q) zone[c] = to; } }
}

/** A place for a castle or a landmark in land z near where it is wanted: five tiles from the border of the land and of the map where the land is that wide there. Returns f(x, y) -> [x, y]. */
function deepOf(zone, z, W, H) {
	const N = W * H, d = new Int16Array(N), q = []; for (let c = 0; c < N; c++) { if (zone[c] !== z) continue; const x = c % W, y = (c / W) | 0; if (!x || !y || x === W - 1 || y === H - 1 || [c - 1, c + 1, c - W, c + W].some(u => zone[u] !== z)) { d[c] = 1; q.push(c); } }
	for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, c = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && zone[c] === z && !d[c]) { d[c] = d[q[h]] + 1; q.push(c); } } }
	return (wx, wy) => { let at = q[0], v = Infinity; for (const c of q) { const w = Math.hypot(c % W - wx, ((c / W) | 0) - wy) + 4 * Math.max(0, 5 - d[c]); if (w < v) { v = w; at = c; } } return [at % W, (at / W) | 0]; };
}

/** The nearest marked tile of every tile and how far it is, in a straight line (two passes: along the columns, then along the rows). Returns [{ d, at }]. */
function nearest(W, H, marked) {
	const N = W * H, up = new Int32Array(N).fill(-1), out = new Array(N); for (let x = 0; x < W; x++) { let last = -1; for (let y = 0; y < H; y++) { if (marked(y * W + x)) last = y; up[y * W + x] = last; } last = -1; for (let y = H - 1; y >= 0; y--) { if (marked(y * W + x)) last = y; const c = y * W + x; if (last >= 0 && (up[c] < 0 || last - y < y - up[c])) up[c] = last; } }
	for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let d = Infinity, at = 0; for (let u = 0; u < W; u++) { const v = up[y * W + u]; if (v < 0) continue; const q = (u - x) * (u - x) + (v - y) * (v - y); if (q < d) { d = q; at = v * W + u; } } out[y * W + x] = { d: Math.sqrt(d), at }; }
	return out;
}

/** The land of every country, by its axis: a player's has the number of the start that stands nearest to where the plan put it, each once; nobody's come after the middle and the side lands. */
function whose(plan, playerStarts) {
	const own = plan.axis.map(() => -1), l = [], stand = playerStarts || plan.starts.map(([x, y]) => ({ x, y })), left = new Set(stand.map((_, i) => i)); plan.free.forEach((k, j) => { own[k] = plan.n + 1 + plan.heads.length + j; }); if (!playerStarts) { plan.mine.forEach((k, i) => { own[k] = i; }); return own; }
	plan.starts.forEach(([x, y], j) => stand.forEach((s, i) => l.push([Math.hypot(s.x - x, s.y - y), plan.mine[j], i])));
	for (const [, k, i] of l.sort((a, b) => a[0] - b[0])) if (own[k] < 0 && left.has(i)) { own[k] = i; left.delete(i); } return own;
}

/** Where the town beside the middle lane has its gate: at the lane's edge on the upper side, its back in the bay the lane has there (the original's stands so at 30,19; in the lane itself it cut the road that runs the whole length of it). */
function besideLane(plan) { const l = plan.lanes, S = plan.side, u = l.town * S, v = -(l.half + 1.2) + plan.wobble * (0.022 * S * Math.sin(u / S * 6 + plan.wave[0]) + 1.1 * Math.sin(u * 0.33 + plan.wave[1])), co = Math.cos(l.phi), si = Math.sin(l.phi); return [Math.round(plan.cx + u * co - v * si) + 2, Math.round(plan.cy + u * si + v * co)]; }
/** A town to take stands twelve tiles and more from every start (plan.js), so once the castles stand its place in the lane goes a little up or down, the nearest to the original's that is far enough. */
const TOWN_AT = [0, 0.04, -0.04, 0.08, -0.08, 0.12, -0.12, 0.16], clearTown = p => { if (!p.lanes || !p.lanes.town) return 15; const [x, y] = besideLane(p); return Math.min(15, ...p.starts.map(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)))); };   // more than 15 steps from castle to castle would move the town to the middle of the lane, the original's stands above it
/** The lane tile c lies in (its number, or the number of lanes where it is one of the ways from lane to lane along the map's edge), or -1; and the country (by its order) where it lies in none. */
function laneAt(plan, W, H) {
	const l = plan.lanes, co = Math.cos(l.phi), si = Math.sin(l.phi), S = plan.side, w = plan.wave, wob = plan.wobble, out = Math.min(...l.off), far = Math.max(...l.off), rim = 1.9 * l.half;
	return c => { const x = c % W, y = (c / W) | 0, dx = x - plan.cx, dy = y - plan.cy, u = dx * co + dy * si, v = -dx * si + dy * co, swing = wob * (0.022 * S * Math.sin(u / S * 6 + w[0]) + 1.1 * Math.sin(u * 0.33 + w[1]));
		for (let j = 0; j < l.k; j++) { const h = l.half * (1 + 0.18 * Math.sin(u * 0.21 + w[2] + 2 * j)) + 0.5 * wob * Math.sin(u * 0.9 + w[1] + j) + (j === (l.k >> 1) ? (l.town ? (v - swing - l.off[j] < 0 ? 2.3 * Math.exp(-(((u - l.town * S + 1.5) / 5.5) ** 2)) * l.half : 0) : 0.9 * Math.exp(-((u / 6) ** 2)) * l.half) : 0); if (Math.abs(v - swing - l.off[j]) < h) return [j, -1]; }
		// from lane to lane: along the map's edge at both ends of the bands, one tile of wood left at the rim
		const edge = Math.min(x, y, W - 1 - x, H - 1 - y); if (l.k > 1 && v - swing > out && v - swing < far && edge < rim + 0.8 * Math.sin(v * 0.5 + w[0])) return [l.k, -1];
		let k = 0; const b = l.off.filter(o => v - swing > o).length; if (b === 0) return [-1, 0]; for (let i = 0; i < l.cuts.length; i++) { const n = l.cuts[i].length + 1; if (b === i + 1) return [-1, 1 + k + l.cuts[i].filter(q => u + 1.5 * wob * Math.sin(v * 0.4 + w[1]) > q).length]; k += n; } return [-1, 1 + k]; };
}
/**
 * The road along every lane, from end to end, and the outer lanes joined to the middle one at both ends (S883: on When Dragons Clash the road runs the whole length of the three). laneRoads(plan, W, H, zone, may(c)) -> Set of tiles; may: ground a road can take.
 */
function laneRoads(plan, W, H, zone, may, cost = () => 0) {
	const l = plan.lanes, at = laneAt(plan, W, H), co = Math.cos(l.phi), si = Math.sin(l.phi), N = W * H, lane = new Int8Array(N).fill(-1), U = c => (c % W - plan.cx) * co + (((c / W) | 0) - plan.cy) * si, mid = l.k >> 1, out = new Set();
	// how deep in its lane a tile lies: the road keeps to the middle
	const deep = new Int16Array(N), q0 = []; for (let c = 0; c < N; c++) { if (zone[c] !== plan.n) continue; lane[c] = at(c)[0]; const x = c % W; if ([x ? c - 1 : -1, x < W - 1 ? c + 1 : -1, c - W, c + W].some(u => u >= 0 && u < N && zone[u] !== plan.n)) { deep[c] = 1; q0.push(c); } } const near = c => { const x = c % W, r = []; if (x > 1) r.push(c - 1); if (x < W - 2) r.push(c + 1); if (c >= 2 * W) r.push(c - W); if (c + 2 * W < N) r.push(c + W); return r; }; for (let h = 0; h < q0.length; h++) for (const u of near(q0[h])) if (zone[u] === plan.n && !deep[u]) { deep[u] = deep[q0[h]] + 1; q0.push(u); }
	const way = (from, to, ok) => { const d = new Map([[from, 0]]), by = new Map(), done = new Set(), heap = [[0, from]]; while (heap.length) { let i = 0; for (let k = 1; k < heap.length; k++) if (heap[k][0] < heap[i][0]) i = k; const [v, c] = heap[i]; heap[i] = heap[heap.length - 1]; heap.pop(); if (done.has(c)) continue; done.add(c); if (to(c)) { for (let u = c; u !== undefined; u = by.get(u)) out.add(u); return true; } for (const u of near(c)) { if (done.has(u) || zone[u] !== plan.n || !may(u) || !ok(u)) continue; const n = v + 1 + 1.2 * Math.max(0, 3 - deep[u]) + cost(u); if (n < (d.has(u) ? d.get(u) : Infinity)) { d.set(u, n); by.set(u, c); heap.push([n, u]); } } } return false; };
	const tiles = j => { const r = []; for (let c = 0; c < N; c++) if (lane[c] === j && deep[c] >= 2 && may(c) && c % W > 1 && c % W < W - 2 && c >= 2 * W && c < N - 2 * W) r.push(c); return r; }, main = tiles(mid); if (!main.length) return out; const first = main.reduce((a, c) => (U(c) < U(a) ? c : a)), last = main.reduce((a, c) => (U(c) > U(a) ? c : a));
	if (!way(first, c => c === last, c => lane[c] === mid || lane[c] === l.k)) {
		// something stands across the lane: the road comes up to it from both ends (seed 649725905 had none above its town)
		const go = (s, sign) => { const by = new Map([[s, -1]]), q = [s]; let end = s; for (let h = 0; h < q.length; h++) { if (sign * U(q[h]) > sign * U(end)) end = q[h]; for (const u of near(q[h])) if (!by.has(u) && zone[u] === plan.n && may(u) && (lane[u] === mid || lane[u] === l.k) && deep[u] >= 2) { by.set(u, q[h]); q.push(u); } } way(s, c => c === end, c => lane[c] === mid || lane[c] === l.k); }; go(first, 1); go(last, -1); } for (let j = 0; j < l.k; j++) { if (j === mid) continue; const own = tiles(j); if (!own.length) continue; const m = own.reduce((a, c) => (Math.abs(U(c)) - deep[c] < Math.abs(U(a)) - deep[a] ? c : a)); for (const s of [-1, 1]) way(m, c => out.has(c) && (lane[c] === mid || lane[c] === l.k) && c !== m, c => (lane[c] === j && s * (U(c) - U(m)) > -3) || lane[c] === l.k || (lane[c] === mid && s * U(c) > 0.3 * plan.side)); }
	return out;
}
/** The grounds of a map with lanes (generate-cli.js, ground1): the middle lane, and what joins it to the others where the original has more of that ground, on the ground of the wild land, everything else on the countries'. */
function laneGround(plan, W, H) { const at = laneAt(plan, W, H), mid = plan.lanes.k >> 1, home = plan.homes[plan.mine[0]], wild = plan.middle, co = Math.cos(plan.lanes.phi), si = Math.sin(plan.lanes.phi); const l = Array.from({ length: W * H }, (_, c) => { const [j] = at(c); return j === mid || (j === plan.lanes.k && (c % W - plan.cx) * co + (((c / W) | 0) - plan.cy) * si < 0) ? 1 : 0; }), n = l.reduce((a, v) => a + v, 0), rim = c => c % W === 0 || c % W === W - 1 || c < W || c >= W * (H - 1), edge = k => l.filter((v, c) => v === k && rim(c)).length / (2 * W + 2 * H - 4) * 100; return { grounds: [home, wild], at: l, have: [[home, 100 - 100 * n / (W * H), edge(0)], [wild, 100 * n / (W * H), edge(1)]] }; }

function layPlan(plan, W, H, playerStarts) {
	const { n, axis, cx, cy, wave } = plan, m = axis.length, N = W * H, zone = new Int32Array(N), away = (a, b) => { const d = Math.abs(a - b) % TAU; return Math.min(d, TAU - d); };
	// n is the middle's number, the players' countries have 0 to n - 1
	const own = whose(plan, playerStarts), heads = plan.heads.map(a => edgeAt(plan, W, H, a));
	// waves in tiles along a border: long ones, middle ones, short ones
	const WAVE = plan.wobble === 1 ? WAVES : WAVES.map(v => v * plan.wobble), broad = plan.side / 72, tiles = (t, p) => WAVE[0] * broad * Math.sin(t * 0.5 + p) + WAVE[1] * Math.sin(t * 1.13 + 1.7 * p) + WAVE[2] * Math.sin(t * 2.1 + 2.3 * p);
	if (plan.lanes) { const at = laneAt(plan, W, H); for (let c = 0; c < N; c++) { const [j, k] = at(c); zone[c] = j >= 0 ? n : own[k]; } }
	else if (plan.belt) { const b = plan.belt, co = Math.cos(b.phi), si = Math.sin(b.phi), first = [0, b.sides.indexOf(1)]; for (let c = 0; c < N; c++) {
		const dx = c % W - cx, dy = ((c / W) | 0) - cy, u = dx * co + dy * si, v0 = -dx * si + dy * co, v = v0 - b.shift - 0.05 * plan.side * plan.wobble * Math.sin(u / plan.side * 7 + wave[0]);
		const up = b.half * (1 + 0.16 * Math.sin(u / plan.side * 11 + wave[1])) + 0.75 * tiles(u, wave[2]), down = b.half * (1 + 0.16 * Math.sin(u / plan.side * 9 + wave[2])) + 0.75 * tiles(u, wave[0] + 1);
		if (v < up && v > -down) { zone[c] = n; continue; } const k = v > 0 ? 0 : 1, w = u + 0.04 * plan.side * plan.wobble * Math.sin(v0 / plan.side * 9 + wave[1]) + tiles(v0, wave[2]); zone[c] = own[first[k] + b.cuts[k].filter(q => q < w).length]; } }
	else if (plan.layout === 'leaves') {
		// each country is its sector, set in from the seams, from the map's edge and from the middle, and rounded: what a disc rolled inside it touches. One wild strip parts them all
		const f = new Float32Array(N), sector = new Int8Array(N), lane = new Uint8Array(N), strip = (2.3 + 0.018 * plan.side) * plan.wide, rim = (2 + 0.02 * plan.side) * plan.wide, round = m > 4 ? 0.62 : ROUND, most = axis.map(() => 0); for (let c = 0; c < N; c++) {
			const x = c % W, y = (c / W) | 0, r = Math.hypot(x - cx, y - cy), th = Math.atan2(y - cy, x - cx); let k = 0, d = Infinity, next = Infinity; axis.forEach((a, i) => { const v = away(th, a) - (plan.give ? plan.give[i] : 0); if (v < d) { next = d; d = v; k = i; } else if (v < next) next = v; });
			sector[c] = k; if ((next - d) / 2 * r < 1.6 || x < 2 || y < 2 || x > W - 3 || y > H - 3 || r < 0.6 * plan.mid) lane[c] = 1; f[c] = Math.min((next - d) / 2 * r - strip, x - rim, y - rim, W - 1 - x - rim, H - 1 - y - rim, r - plan.mid); if (f[c] > most[k]) most[k] = f[c]; }
		const core = nearest(W, H, c => f[c] > round * most[sector[c]]), hub = axis.map(() => [0, 0, 0]); for (let c = 0; c < N; c++) if (f[c] > round * most[sector[c]]) { const h = hub[sector[c]]; h[0] += c % W; h[1] += (c / W) | 0; h[2]++; }
		for (let c = 0; c < N; c++) {
			const { d, at } = core[c], k = sector[at], [hx, hy] = [hub[k][0] / hub[k][2], hub[k][1] / hub[k][2]], lean = Math.atan2(((c / W) | 0) - hy, c % W - hx) - axis[k], z = Math.sqrt(N / m) * 0.42;
			zone[c] = !lane[c] && d <= round * most[k] + broad * Math.sin(3 * lean + wave[1]) + 0.7 * Math.sin(0.65 * z * lean + wave[2]) + WAVE[3] * (0.65 * Math.sin(1.2 * z * lean + wave[0]) + 0.5 * Math.sin(2.1 * z * lean + 2 * wave[1])) ? own[k] : n; } }
	else for (let c = 0, star = plan.layout === 'star', arms = star ? axis.map((_, i) => armOf(plan, W, H, i)) : null; c < N; c++) {
		const x = c % W, y = (c / W) | 0, dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
		// the seams swing a little, alike in every quarter: they go by the distance from the center alone
		const wide = plan.side / 72, swing = plan.wobble * (0.09 * Math.sin(r / plan.side * 9 + wave[0]) + 0.05 * Math.sin(r / plan.side * 23 + wave[1]))
			// and in tiles, or a border that runs along the grid is drawn with a ruler (108x108, seed 48220)
			+ (star ? 0.5 * WAVE[0] * wide * Math.sin(r * 0.5 + wave[2]) : WAVE[0] * wide * Math.sin(r * 0.5 + wave[2]) + WAVE[1] * Math.sin(r * 1.13 + wave[0]) + WAVE[2] * Math.sin(r * 2.1 + wave[1])) / Math.max(r, 7); let k = 0, d = Infinity; axis.forEach((a, i) => { const v = away(th + swing, a) - (plan.give ? plan.give[i] : 0); if (v < d) { d = v; k = i; } });
		if (r < plan.mid * (1 + 0.12 * Math.sin(3 * th + wave[2]) + 0.07 * Math.sin(8 * th + wave[0]) + 0.035 * Math.sin(15 * th + wave[1]) + WAVE[3] * (plan.mid > 10 ? 0.7 / plan.mid * Math.sin(Math.round(1.5 * plan.mid) * th + wave[2]) + 0.6 / plan.mid * Math.sin(Math.round(2.6 * plan.mid) * th + wave[0]) : 0))) { zone[c] = n; continue; }
		// an arm of the star along every seam, wider toward the edge and round its castle; never so narrow that it breaks
		if (star) { let q = k, next = Infinity; axis.forEach((a, i) => { const v = i === k ? Infinity : away(th + swing, a) - (plan.give ? plan.give[i] : 0); if (v < next) { next = v; q = i; } }); const left = (q - k + m) % m === 1, arm = arms[left ? k : q], bulge = arm.town ? 0.035 * plan.side * Math.exp(-(((r - arm.town) / (0.075 * plan.side)) ** 2)) : 0;
			if ((next - d) / 2 * r < Math.max(2.7 + 0.8 * Math.sin(1.7 * r + wave[left ? 2 : 1]), (m > 4 ? 0.75 : 1) * plan.wide * plan.side * (0.042 + 0.03 * r / plan.side) + bulge + 0.5 * tiles(r, wave[left ? 1 : 2] + 2 * (left ? k : q)) + WAVE[3] * (0.6 * Math.sin(1.35 * r + wave[left ? 0 : 2] + k) + 0.5 * Math.sin(2.35 * r + 2 * wave[left ? 1 : 0] + k)))) { zone[c] = n; continue; } }
		zone[c] = own[k]; heads.forEach(([hx, hy], i) => { const far = Math.hypot(x - hx, y - hy), lean = Math.atan2(y - hy, x - hx) - plan.heads[i];
			// a ragged shore, alike on every side; a land behind a castle ends before the range does, it is not cut off along it
			const z = plan.size[i] / 14, shore = 1 + 0.1 * Math.sin(4 * lean + wave[1]) + 0.07 * Math.sin(9 * z * lean + wave[2]) + WAVE[3] * (0.06 * Math.sin(17 * z * lean + wave[0]) + 0.05 * Math.sin(29 * z * lean + 2 * wave[1])) / z;
			if (far >= plan.size[i] * shore) return; if (plan.layout === 'behind') { if (plan.headOf[i] !== k) return; const others = Math.min(...axis.map((a, q) => (q === k ? 9 : away(th + swing, a) - (plan.give ? plan.give[q] : 0)))); if ((others - d) / 2 * r < 2.6 + 1.3 * Math.sin(r * 1.1 + wave[2]) + 0.9 * Math.sin(r * 2.3 + wave[0])) return; }
			zone[c] = n + 1 + i; });
	}
	tidy(zone, n + 1 + plan.heads.length + plan.free.length, W, H);
	if (plan.strips) for (const c of plan.strips) if (zone[c] < n) zone[c] = n;   // ownWays
	const stand = playerStarts || plan.starts.map(([x, y]) => ({ x, y })), seeds = stand.map(s => ({ x: s.x, y: s.y, player: true })), roles = stand.map(() => 'home'), grounds = stand.map((_, i) => plan.homes[own.indexOf(i)] || plan.home);
	seeds.push({ x: Math.round(cx), y: Math.round(cy) }); roles.push('middle'); grounds.push(plan.middle);
	plan.heads.forEach((a, k) => { const [hx, hy] = heads[k]; seeds.push({ x: Math.round(hx - 0.45 * plan.size[k] * Math.cos(a)), y: Math.round(hy - 0.45 * plan.size[k] * Math.sin(a)) }); roles.push('bay'); grounds.push(plan.bays[k]); });
	// nobody's countries: lands with a castle to take that everybody beside them may come into; each stands where a player would
	const nobody = plan.free.map((k, j) => { const [x, y] = plan.places[k]; seeds.push({ x: x - 2, y: y - 1 }); roles.push('bay'); grounds.push(plan.homes[k]); return n + 1 + plan.heads.length + j; });
	// whose a side land is: behind a castle it is that castle's alone, between two it is of all it touches (null)
	const owners = roles.map(() => null); if (plan.layout === 'behind') plan.heads.forEach((_, k) => { owners[n + 1 + k] = [own[plan.headOf[k]]]; });
	// the castles to take, as many as the map's own original has: one in each of nobody's countries, one in the middle where the plan says so, and plan.take of them in the side lands, or in a large wild land at the ends of the belt, of the star's arms and between
	// the leaves (four players and fewer, or a large map): in all of them, in every other one or in none
	const some = l => l.filter((_, k) => Math.floor((k + 1) * plan.take / l.length + 1e-9) > Math.floor(k * plan.take / l.length + 1e-9)), towns = [...some(plan.heads.map((_, k) => n + 1 + k)), ...nobody].map(z => ({ zone: z, x: seeds[z].x, y: seeds[z].y })), b = plan.belt || plan.lanes, onBelt = q => [cx + q * plan.side * Math.cos(b.phi) - b.shift * Math.sin(b.phi), cy + q * plan.side * Math.sin(b.phi) + b.shift * Math.cos(b.phi)];
	if (plan.big && playerStarts) { const deep = deepOf(zone, n, W, H), at = plan.lanes && plan.lanes.town ? (([bx, by]) => { let best = [bx, by], d = Infinity; for (let y = by - 12; y <= by + 12; y++) for (let x = bx - 12; x <= bx + 12; x++) if (x >= 6 && y >= 6 && x < W - 5 && y < H - 5 && zone[y * W + x] === n && zone[y * W + x - 2] === n && Math.hypot(x - bx, y - by) < d) { d = Math.hypot(x - bx, y - by); best = [x, y]; } return best; })(besideLane(plan)) : deep(...(b ? onBelt(0) : [cx, cy])); seeds[n] = { x: at[0], y: at[1] }; if (plan.center === 'castle') towns.push({ zone: n, x: at[0], y: at[1] });
		if (m <= 4 || plan.side >= 100) for (const [x, y] of some(b ? [onBelt(0.33), onBelt(plan.lanes && plan.lanes.town ? 0 : -0.33)] : axis.map((_, i) => armOf(plan, W, H, i).at))) { const p = deep(x, y); towns.push({ zone: n, x: p[0], y: p[1] }); } }
	else if (plan.center === 'castle') towns.push({ zone: n, x: seeds[n].x, y: seeds[n].y });
	if (playerStarts && plan.townShare !== 1) {
		// the player's own word on how many: fewer are taken out evenly, more stand where they are farthest from every other castle, also on a map whose original has none to take
		const want = Math.round(plan.townShare < 1 ? towns.length * plan.townShare : towns.length + (plan.townShare - 1) * Math.max(towns.length, roles.length - n)); if (want < towns.length) { const l = towns.splice(0); l.forEach((t, i) => { if (Math.floor((i + 1) * plan.townShare + 1e-9) > Math.floor(i * plan.townShare + 1e-9)) towns.push(t); }); }
		const spots = want > towns.length ? roles.flatMap((r, z) => { if (r === 'home') return []; const f = deepOf(zone, z, W, H), l = []; for (let y = 6; y < H - 5; y += 3) for (let x = 6; x < W - 5; x += 3) if (zone[y * W + x] === z) { const [u, v] = f(x, y); if (u > 5 && v > 5 && u < W - 4 && v < H - 4) l.push({ zone: z, x: u, y: v }); } return l; }) : [];
		while (towns.length < want && spots.length) { const all = [...towns, ...stand], far = p => Math.min(...all.map(t => Math.hypot(t.x - p.x, t.y - p.y))), best = spots.reduce((a, b) => (far(b) > far(a) ? b : a)); if (far(best) < 13) break; towns.push(best); } }
	return { zone, seeds, roles, grounds, owners, towns, own, free: nobody };
}

/**
 * Every start's own way to the middle on dry ground (rule R84, S634: "the only path through to the rest of the map was through another player's area"). A sea can cut a country off from the middle but for its neighbor's, and every new try of the
 * same map number has the same sea: 72x72 with eight players failed five times, 144x144 three, and the player got another layout (S972). The cheapest way, along shores and borders and eight tiles off the neighbor's castle, becomes a strip of
 * the middle land, five tiles wide; what it cuts off from the neighbor's castle goes with it. Sets plan.strips (tiles, read by layPlan); returns [starts led, tiles, starts with no way].
 */
function ownWays(plan, W, H, sea) {
	const N = W * H, n = plan.n, zone = layPlan(plan, W, H, null).zone, dry = c => !(sea && sea[c]), near = (c, all) => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && (all || !a || !b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push(c + b * W + a); return l; };
	const rim = (c, r) => { const x = c % W, y = (c / W) | 0; return x < r || y < r || x >= W - r || y >= H - r; }, castles = plan.starts.map(([x, y]) => [x - 2, y]), strip = new Set(), out = [0, 0, 0];
	// how deep a tile lies in its land
	const deep = new Int16Array(N).fill(-1), q0 = []; for (let c = 0; c < N; c++) if (dry(c) && near(c).some(u => !dry(u) || zone[u] !== zone[c])) { deep[c] = 0; q0.push(c); } for (let h = 0; h < q0.length; h++) for (const u of near(q0[h])) if (deep[u] < 0) { deep[u] = deep[q0[h]] + 1; q0.push(u); }
	for (let k = 0; k < n; k++) {
		let end = -1, from; const [sx, sy] = castles[k];
		// eight tiles off a neighbor's castle and three off the edge; where no way is left (castles stand 13 apart on 72x72 with eight players) five and one
		for (const [off, edge] of [[8, 3], [5, 1]]) { if (end >= 0) break; const price = c => { if (!dry(c) || rim(c, edge)) return -1; const z = strip.has(c) ? n : zone[c]; if (z === k || z >= n) return 1; const [x, y] = castles[z]; return Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y)) < off ? -1 : 6 + 2 * Math.min(6, deep[c]); };
		const cost = new Map(), heap = [[]]; from = new Map(); for (let b = 1; b <= 3; b++) for (let a = -1; a <= 1; a++) { const c = (sy + b) * W + sx + a; if (c >= 0 && c < N && price(c) >= 0) { cost.set(c, 0); heap[0].push(c); } }
		for (let d = 0; d < heap.length && end < 0; d++) for (const c of heap[d] || []) { if (cost.get(c) !== d) continue; if ((strip.has(c) ? n : zone[c]) === n) { end = c; break; } for (const u of near(c)) { const p = price(u); if (p < 0) continue; const v = d + p; if (cost.has(u) && cost.get(u) <= v) continue; cost.set(u, v); from.set(u, c); (heap[v] = heap[v] || []).push(u); } } }
		if (end < 0) { out[2]++; continue; }
		const way = []; for (let c = end; c !== undefined; c = from.get(c)) if (zone[c] !== k && zone[c] < n && !strip.has(c)) way.push(c); if (!way.length) continue;
		for (const c of way) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = c % W + a, y = ((c / W) | 0) + b, u = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && zone[u] < n && zone[u] !== k && Math.max(Math.abs(x - castles[zone[u]][0]), Math.abs(y - castles[zone[u]][1])) >= 5) strip.add(u); }
		out[0]++;
	}
	if (!strip.size) return out;
	// what a strip cuts off from its castle is the middle's too
	for (let k = 0; k < n; k++) { const [x, y] = castles[k], s = y * W + x, met = new Set([s]), q = [s]; for (let h = 0; h < q.length; h++) for (const u of near(q[h], true)) if (!met.has(u) && zone[u] === k && !strip.has(u)) { met.add(u); q.push(u); } if (met.size > 50) for (let c = 0; c < N; c++) if (zone[c] === k && !met.has(c) && dry(c) && near(c, true).some(u => strip.has(u))) { const p = [c], got = new Set(p); for (let h = 0; h < p.length; h++) for (const u of near(p[h], true)) if (zone[u] === k && !met.has(u) && !strip.has(u) && !got.has(u)) { got.add(u); p.push(u); } for (const u of p) strip.add(u); } }
	plan.strips = [...strip].sort((a, b) => a - b); out[1] = strip.size; return out;
}

/**
 * How many mines a land gets: the original's to 1,000 tiles, every player's country as many as the others; its sawmill and ore pit are laid before these.
 */
const minesOf = (plan, role, tiles, home, by = {}) => Math.max(0, Math.round(plan.amounts.mines * (role === 'home' ? home : tiles) / 1000 * (by.mines === undefined ? 1 : by.mines)) - (role === 'home' ? 2 : 0));
/**
 * The mines of every land by kind (ownlands.js dealMines): over the whole map as many of each kind as its original has, every country the same kinds in the same order, and all side lands that are one player's own the same. lay: layPlan's lands, sizes:
 * their tiles. Returns one deck a land, { list, at }, read round and round (content.js): a kind that finds no room comes again.
 */
function mineDecks(plan, lay, sizes, by = {}) {
	const homes = lay.roles.map((r, z) => (r === 'home' ? sizes[z] : null)).filter(v => v !== null), home = homes.reduce((a, b) => a + b, 0) / Math.max(1, homes.length);
	return require('./ownlands').dealMines(lay.roles.map((role, z) => ({ home: role === 'home', group: lay.owners[z] ? 0 : undefined, count: minesOf(plan, role, sizes[z], home, by), tiles: sizes[z] })), plan.seed).map(list => ({ list, at: 0 }));
}

/**
 * What lies on the land, per 1,000 tiles: the 10th, middle and 90th percent of the originals (72x72 and smaller; 108x108 and larger). With the open layout's own settings a large planned map had two to three times their artifacts
 * and guarded places, a quarter of their mines at 144x144 and next to no dwellings (72x72, two players, seed 48219: none). One draw by the seed for all of them, a little off for each.
 */
// On December 25th, 2026: as many of each as the ONE original has whose row the map follows (characters.json). Drawn by themselves they had nothing to do with it (r -0.03 to 0.18 on 90 maps beside their originals, thingsown.js), so that every map was
// middling full: the originals have 39 to 107 things to 1,000 tiles and up to a fifth of their open ground empty, ours 59 to 99 and at most a fifteenth; "ours has no wide open ground and no groups" (the lead). The table below stays for a row without them
const AMOUNTS = { mines: [[4, 5.8, 7.6], [3.8, 4.5, 6.2]], dwellings: [[1.2, 2.7, 4.2], [2, 3.6, 4.9]], banks: [[0.8, 1.8, 3], [0.6, 1.2, 2]], artifacts: [[2, 4.6, 6.6], [2.5, 3.1, 4]], chests: [[3, 10, 18], [8, 9, 17]], piles: [[11, 20, 28], [13, 18, 25]] };
function amountsOf(seed, side) {
	const row = require('./bodies').drawCharacter(seed); if (row.mines !== undefined) return { mines: Math.max(3, row.mines), dwellings: row.dwellings, banks: row.guarded, artifacts: row.artifacts, chests: row.chests, piles: row.piles, others: row.others, stacks: row.stacks };
	let h = (Math.imul((Number(seed) || 1) ^ 0x51ab7, 0x9e3779b1)) >>> 0; h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0; const rng = xorshift((h ^ (h >>> 13)) >>> 0 || 1); for (let k = 0; k < 5; k++) rng();
	const u = rng(), at = ([a, b, c], v) => (v < 0.5 ? a + (b - a) * 2 * v : b + (c - b) * (2 * v - 1)); return Object.fromEntries(Object.entries(AMOUNTS).map(([k, l]) => [k, at(l[side >= 100 ? 1 : 0], Math.max(0, Math.min(1, u + (rng() - 0.5) * 0.5)))]));
}
/** The levels of the dwellings of a player's country, the first few of one of these rows: every country has the same (And One for All has 1, 3, 5 and 7 four times, Dragon Pass 1, 2 and 3, Tovar's Fortress 1 and 2). */
const LEVELS = [[1, 2, 3, 5, 7, 4, 6], [1, 3, 5, 7, 2, 4, 6], [1, 2, 7, 3, 5, 4, 6], [2, 1, 3, 4, 7, 5, 6]];
/**
 * What the fill puts on one land: { mines, dwellings: [level], banks } (which mines: mineDecks). role as in layPlan; tiles its size; home the mean size of a player's country, by which every country gets the same; by: the player's own sliders for
 * mines and dwellings as shares of their default.
 */
function dealOf(plan, role, tiles, home, by = {}) {
	const a = plan.amounts, k = (role === 'home' ? home : tiles) / 1000, n = (role === 'home' ? 1 : 1.2) * a.dwellings * k * (by.dwellings === undefined ? 1 : by.dwellings), row = role === 'home' ? plan.levels : role === 'middle' ? [7, 6, 5, 4, 3] : plan.far, dwellings = [];
	for (let i = 0; i < Math.round(n); i++) dwellings.push(row[i % row.length]);
	// most of what the open layout lays as spell scrolls is an artifact on the originals (23 of them, per 1,000 tiles: scrolls 0.28, ours 2.14; artifacts of the first class 1.21 and 0.14, relics 0.35 and 0.04)
	const arts = { scroll: 0.13, tiers: role === 'home' ? [0.72, 0.05, 0.13, 0.1] : [0.3, 0, 0.35, 0.35] };
	return { arts, mines: minesOf(plan, role, tiles, home, by), dwellings, banks: Math.round(a.banks * k * (role === 'home' ? 0.7 : 1.3)) };
}

/**
 * Which lands are treasure and which are poor, where the player moved Rich zones, Treasure biomes or Open low-loot biomes: { rich, poor } sets of land numbers, null when he moved none. The lands without a player in the
 * order the player asked for (0 far from the starts, 1 the center, 2 between two starts, 3 by the seed; the plan's own: the middle first), the shares of them.
 */
function richLands(plan, lay, rng) {
	const l = plan.levers || {}, v = k => (l[k] === undefined || !Number.isFinite(Number(l[k])) ? undefined : Number(l[k])), high = v('highLootRatio'), low = v('lowLootRatio'), where = v('richPlacement'); if (high === undefined && low === undefined && where === undefined) return null;
	const homes = lay.roles.map((r, z) => (r === 'home' ? lay.seeds[z] : null)).filter(Boolean), far = z => homes.map(h => Math.hypot(h.x - lay.seeds[z].x, h.y - lay.seeds[z].y)).sort((a, b) => a - b), order = z => (where === 0 ? -far(z)[0] : where === 1 ? Math.hypot(lay.seeds[z].x - plan.cx, lay.seeds[z].y - plan.cy) : where === 2 ? far(z)[1] - far(z)[0] : where === 3 ? rng() : z === plan.n ? 0 : z);
	const others = lay.roles.map((r, z) => (r === 'home' ? -1 : z)).filter(z => z >= 0).map(z => [order(z), z]).sort((a, b) => a[0] - b[0]).map(q => q[1]), rich = new Set(others.slice(0, high === undefined ? 1 : Math.round(high * others.length))), rest = others.filter(z => !rich.has(z)); return { rich, poor: new Set(rest.slice(rest.length - Math.round((low === undefined ? 0 : low) * rest.length))) };
}

/** Every seam of the plan has one door but those between two bays: a guard or scenery stands in it like in any other. */
function links(roles, edges, owners = [], free = [], road = null) { const m = new Map(), not = (b, h) => roles[b] === 'bay' && roles[h] === 'home' && owners[b] && !owners[b].includes(h); for (const e of edges) m.set(e.a * 100000 + e.b, (roles[e.a] === 'bay' && roles[e.b] === 'bay' && !(free.includes(e.a) && free.includes(e.b))) || not(e.a, e.b) || not(e.b, e.a) ? 'blocked' : road && road() ? 'openRoad' : 'openNoRoad'); return m; }

/**
 * Two-way monoliths between far lands (the lead, 2026-12-25: "a planned map may draw them too, on about half the maps as the originals, by the passes that exist"): 63 of 127 originals have them, two or three pairs on a map that does. What is
 * joined are side lands and nobody's countries, none that is one player's own, a third of the map's side and more apart: no start gets a way of its own into another's land. As many as the map wants for its keymaster's pockets are left out,
 * a pocket may have no portal. A plan without two such lands has none. The player's Portal share rules once it is set: 0 none, else as a share of its default. Returns [[land, land], ..], what plan.js makes monolith pairs of.
 */
function farLands(plan, lay, W, H, seed) {
	const levers = plan.levers || {}, set = Number(levers.interconnectPortal), share = levers.interconnectPortal === undefined || !Number.isFinite(set) ? 1 : set / 0.2, r = xorshift((Math.imul((Number(seed) || 1) ^ 0x3b9f1, 0x9e3779b1) >>> 0) || 1); for (let k = 0; k < 6; k++) r();
	if (r() >= share) return [];
	const u = r(), most = Math.max(1, Math.round((u < 0.3 ? 1 : u < 0.8 ? 2 : 3) * Math.max(1, share))), pockets = Math.min(3, Math.round(Number(levers.keymasterPockets) || 0)), at = z => lay.seeds[z], out = [], used = new Set(), pairs = [];
	const lands = lay.roles.map((role, z) => (role === 'bay' && !(lay.owners || [])[z] ? [r(), z] : null)).filter(Boolean).sort((p, q) => p[0] - q[0]).slice(pockets).map(v => v[1]);
	for (const a of lands) for (const b of lands) if (a < b) { const d = Math.hypot(at(a).x - at(b).x, at(a).y - at(b).y); if (d >= Math.min(W, H) / 3) pairs.push([d * (0.8 + 0.4 * r()), a, b]); }
	for (const [, a, b] of pairs.sort((p, q) => q[0] - p[0])) if (out.length < most && !used.has(a) && !used.has(b)) { used.add(a); used.add(b); out.push([a, b]); }
	return out;
}

module.exports = { ownWays, tell, laneRoads, laneAt, laneGround, LANES, drawPlan, layPlan, links, kindsFor, countriesEach, groundsOf, mineDecks, amountsOf, dealOf, richLands, waysOf, farLands };

/**
 * Where the plan has ranges: the seams between two countries, a wall two to five tiles thick from the middle to the map's edge. Returns Uint8Array: 1 the body of a range.
 * It thickens and thins along its way, alike on every arm (it goes by the distance from the center).
 */
/** The ranges that grow into every country from its border, one or two, thick at the rim and thin at the end, at the same place in each and away from its castle. Marks out[c] = 1. */
function spurs(plan, zone, W, H, own, out) {
	if (!plan.lands) return; const s = plan.seat; plan.lands.forEach((L, k) => {
		const cx = plan.places[k][0] - 2, cy = plan.places[k][1] - 1, off = Math.hypot(cx - L.x, cy - L.y), base = off > 3 ? Math.atan2(cy - L.y, cx - L.x) : L.a + s.turn * TAU;
		for (let j = 0; j < s.spurs; j++) {
			const th = base + s.lean * (j ? -(1.7 + 0.8 * (1 - s.turn)) : 2.1 + 0.9 * s.turn), x0 = L.x + 1.25 * L.r * Math.cos(th), y0 = L.y + 1.25 * L.r * Math.sin(th), to = th + Math.PI + s.lean * (j ? -0.45 : 0.45), ux = Math.cos(to), uy = Math.sin(to), long = (j ? 0.75 : 1) * L.r;
			for (let t = 0; t <= long; t += 0.5) { const w = 2.4 * (1 - 0.65 * t / long) + 0.5 * Math.sin(1.3 * t + plan.wave[0]), o = 1.5 * Math.sin(0.45 * t + plan.wave[1]), px = x0 + t * ux - o * uy, py = y0 + t * uy + o * ux; for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const x = Math.round(px) + a, y = Math.round(py) + b; if (x >= 0 && y >= 0 && x < W && y < H && Math.hypot(x - px, y - py) <= w && zone[y * W + x] === own[k] && Math.max(Math.abs(x - cx), Math.abs(y - cy)) > 6) out[y * W + x] = 1; } } } });
}

/** Walls across a wild land, so that each of its ends is a place of its own with one way in (a belt's two ends, a star's arms, the lanes between round countries): Uint8Array, 0 or the number of the end. Only where the ends have a castle. */
function roomWalls(plan, zone, W, H) {
	const N = W * H, out = new Uint8Array(N), m = plan.axis.length; if (!plan.big || plan.lanes || (m > 4 && plan.side < 100)) return out;
	if (plan.belt) { const b = plan.belt, co = Math.cos(b.phi), si = Math.sin(b.phi); for (let c = 0; c < N; c++) { if (zone[c] !== plan.n) continue; const dx = c % W - plan.cx, dy = ((c / W) | 0) - plan.cy, u = dx * co + dy * si, v = -dx * si + dy * co, w = 1.4 * Math.sin(0.55 * v + plan.wave[0]); for (const q of [1, -1]) if (Math.abs(q * u - 0.2 * plan.side - w) <= 1.4) out[c] = q > 0 ? 1 : 2; } return out; }
	plan.axis.forEach((_, i) => { const { m: a, town } = armOf(plan, W, H, i), r0 = Math.max(plan.mid + 4, 0.6 * town); if (!town || town - r0 < 5) return; for (let c = 0; c < N; c++) { if (zone[c] !== plan.n) continue; const dx = c % W - plan.cx, dy = ((c / W) | 0) - plan.cy, along = dx * Math.cos(a) + dy * Math.sin(a), side = -dx * Math.sin(a) + dy * Math.cos(a); if (Math.abs(side) < 0.75 * along && Math.abs(along - r0 - 1.2 * Math.sin(0.6 * side + plan.wave[1])) <= 1.4) out[c] = i + 1; } });
	return out;
}

function rangeBand(plan, roles, zone, W, H, own = whose(plan, null)) {
	const N = W * H, out = new Uint8Array(N), home = z => z >= 0 && (roles[z] === 'home' || z > plan.n + plan.heads.length), d = new Int16Array(N).fill(99), q = [];
	for (let c = 0; c < N; c++) { if (!home(zone[c])) continue; const x = c % W, y = (c / W) | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && home(zone[n]) && zone[n] !== zone[c]) { d[c] = 0; q.push(c); break; } } }
	for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && d[n] === 99 && home(zone[n])) { d[n] = d[q[h]] + 1; q.push(n); } } }
	// a wall round the middle: two tiles on its outer side
	// round a wild land it is one to five tiles thick, thick on one side of a country and thin on the other, alike in every country (a ring of one thickness gave ours away: the lead, 2026-12-25)
	const wall = new Uint8Array(N), landAt = plan.big && plan.lands ? z => plan.lands[own.indexOf(z)] : () => null, most = plan.big ? 5 : 2; if (plan.walled) for (let c = 0; c < N; c++) { if (!home(zone[c])) continue; const x = c % W, y = (c / W) | 0, L = landAt(zone[c]), t = L ? (q => 2.1 + 1.7 * Math.sin(q + plan.seat.thick) + 0.9 * Math.sin(3 * q + plan.wave[1]))(Math.atan2(y - L.y, x - L.x) - L.a) : 2; let near = 9;
		for (let b = -most; b <= most; b++) for (let a = -most; a <= most; a++) { const u = x + a, v = y + b; if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && roles[zone[v * W + u]] === 'middle') near = Math.min(near, L ? Math.hypot(a, b) : Math.abs(a) + Math.abs(b) < 4 && Math.abs(a) < 3 && Math.abs(b) < 3 ? 1 : 9); } if (near <= Math.max(1.5, t)) wall[c] = 1; }
	for (let c = 0; c < N; c++) { if (wall[c]) { out[c] = 1; continue; } if (!plan.arms) continue; const r = Math.hypot(c % W - plan.cx, ((c / W) | 0) - plan.cy) / plan.side; if (d[c] <= (plan.bare ? 1.7 : 0.9) + 0.8 * (plan.side / 72 - 1) + 1.1 * (0.5 + 0.5 * Math.sin(r * 31 + plan.wave[2]))) out[c] = 1; }
	spurs(plan, zone, W, H, own, out); return out;
}

/**
 * Closes what is open in the band but the doors. want: the tiles of the band; open(c); keep(c) no scenery may stand there; accepts(cells) the ways hold; lay(c). The widest gaps first from their ends, so that what stays
 * open is one door where a guard or a way needs it. Returns { band, before, after }.
 */
function closeRanges({ W, H, band, open, keep, accepts, lay }) {
	const cells = []; for (let c = 0; c < W * H; c++) if (band[c] && open(c)) cells.push(c); const before = cells.length, near = c => { let n = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = c % W + a, v = ((c / W) | 0) + b; if (u < 0 || v < 0 || u >= W || v >= H || !open(v * W + u)) n++; } return n; };
	for (let round = 0, more = true; round < 6 && more; round++) { more = false; for (const c of cells.filter(open).sort((a, b) => near(b) - near(a))) if (!keep(c) && accepts([c]) && lay(c)) more = true; }
	let total = 0; for (let c = 0; c < W * H; c++) if (band[c]) total++; return { band: total, before, after: cells.filter(open).length };
}
/**
 * The line where two grounds meet, as a band for scenery (S824; the player, 2026-12-27: "ours is the only one where biomes aren't completely delineated by decoration/not open on any interfaces"). On the originals 92 percent of it is closed at the median, the longest
 * gap four tiles; ours, with the walls on the borders of the lands alone, had 75 and eight. Now on this side of the line, now on the other, one tile and in places two and three; open where the original of the map is (seam: [percent closed, its longest gap]).
 * Where one side of the line cannot carry the wall (keep(c): a road that runs along it, a doorstep) the other side does; shut(c): blocked already.
 * seamBand({ W, H, ground(c): the ground of a tile, null for water and rock, seam, rng, keep, shut }) -> Uint8Array, with .more(): the pairs still open on both sides, to be asked again later
 */
function seamBand({ W, H, ground, seam, rng, keep = () => false, shut = () => false }) {
	const N = W * H, out = new Uint8Array(N), f = [0, 1, 2, 3, 4].map(() => rng() * TAU), side = c => { const x = c % W, y = (c / W) | 0; return Math.sin(x * 0.31 + f[0]) + Math.sin(y * 0.29 + f[1]) + 0.6 * Math.sin((x + y) * 0.17 + f[2]); }, thick = c => { const x = c % W, y = (c / W) | 0; return Math.sin(x * 0.43 + f[3]) + Math.sin(y * 0.39 + f[4]); }, line = [], names = new Map(), gapAt = new Uint8Array(N);
	const g = Array.from({ length: N }, (_, c) => { const v = ground(c); if (v === null) return -1; if (!names.has(v)) names.set(v, names.size); return names.get(v); }), near = c => { const x = c % W, l = []; if (x) l.push(c - 1); if (x < W - 1) l.push(c + 1); if (c >= W) l.push(c - W); if (c + W < N) l.push(c + W); return l; };
	for (let c = 0; c < N; c++) { if (g[c] < 0) continue; const l = near(c).filter(u => g[u] >= 0 && g[u] !== g[c]); if (!l.length) continue; line.push(c); const s = side(c), low = l.some(u => g[u] > g[c]), high = l.some(u => g[u] < g[c]); if ((low && s > -0.5) || (high && s < 0.5)) out[c] = 1; }
	const first = line.filter(c => out[c]); for (const c of first) { const t = thick(c); if (t < 0.5) continue; for (const u of near(c)) if (g[u] === g[c]) { out[u] = 1; if (t > 1.4) for (const v of near(u)) if (g[v] === g[c]) out[v] = 1; } }
	// what the original leaves open beside its roads and gates: stretches no longer than its longest gap
	const free = seam ? Math.max(0, 94 - seam[0]) / 100 * line.length : 0, r = seam ? Math.max(1, seam[1] / 2) : 1; let left = free; for (let t = 0; t < 400 && left > 0 && line.length; t++) { const c0 = line[(rng() * line.length) | 0], x0 = c0 % W, y0 = (c0 / W) | 0, q = r * (0.5 + 0.5 * rng()); if (line.some(c => !out[c] && gapAt[c] && Math.hypot(c % W - x0, ((c / W) | 0) - y0) < 2 * r + 3)) continue; for (let b = -Math.ceil(q) - 2; b <= Math.ceil(q) + 2; b++) for (let a = -Math.ceil(q) - 2; a <= Math.ceil(q) + 2; a++) { const x = x0 + a, y = y0 + b; if (x < 0 || y < 0 || x >= W || y >= H || Math.hypot(a, b) > q + 0.5) continue; const c = y * W + x; if (near(c).some(u => g[u] >= 0 && g[c] >= 0 && g[u] !== g[c])) left--; out[c] = 0; gapAt[c] = 1; } }
	const pairs = []; for (const c of line) for (const u of near(c)) if (u > c && g[u] >= 0 && g[u] !== g[c]) pairs.push([c, u]); for (const c of line) for (const u of near(c)) if (u < c && g[u] >= 0 && g[u] !== g[c] && false) pairs.push([u, c]);
	out.more = () => { let n = 0; for (const [c, u] of pairs) { if (gapAt[c] || gapAt[u] || shut(c) || shut(u) || (out[c] && !keep(c)) || (out[u] && !keep(u))) continue; const l = [c, u].filter(v => !keep(v)); if (!l.length) continue; out[l.length > 1 && side(c) < 0 ? l[1] : l[0]] = 1; n++; } return n; }; out.more();
	return out;
}
module.exports.seamBand = seamBand; module.exports.roomWalls = roomWalls; module.exports.rangeBand = (plan, roles, zone, W, H, own) => { const out = rangeBand(plan, roles, zone, W, H, own); for (const [sx, sy] of plan.starts) for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const x = sx + a, y = sy + b; if (x >= 0 && y >= 0 && x < W && y < H) out[y * W + x] = 0; } return out; }; module.exports.closeRanges = closeRanges;
