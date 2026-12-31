'use strict';
/**
 * ownroads.js - the roads of a planned map that have a purpose of their own (S752): each castle's road, from its gate to its own sawmill and ore pit and on to the next doors of its land, and the branches of a net. On the 28 originals of
 * Open Country's type 8 have no road at a castle, on 13 every castle has a road of its own (25 to 35 tiles, one trunk with two arms) and 7 have a net. Read on their 5,600 road tiles: the road lies on the gate tile and on the mine's own
 * door; it steps, half of its straight runs are two tiles long and nine in ten at most five; two tiles that meet at a corner are always joined by a third. Nearly every end stands at a door (roadrows.js: 48 of 48, 24 of 24, 19 of 20 on
 * one map after the other), at mines more than at other buildings, and the amount goes from 10 to 101 tiles to 1,000 of land, map by map.
 *
 * ownRoads({ W, H, castles: [{ gate, front, goals: [[{ door, front }]], share, more: [{ door, front }] }], open, dear, rng, most }) -> { cells: Set, roads: [length], none: number of mines without one, why, on: doors reached beyond the goals }
 *   goals  one list for each mine it wants, the one that is reached first of a list gets the road
 *   share, more   how many tiles this castle's road may come to, and the further doors it goes on to, the nearest first, until it has them. Without a share: the goals and nothing else
 *   open(c, castle)  ground this castle's road may take; dear(c)  what a tile costs on top (a stack's ring, loose ground beside loot); most  the longest arm
 * branches({ W, H, cells, goals: [{ door, front }], open, dear, rng, want, most }) -> { cells: Set, from: Map, laid }   a net's branches to the doors nearest to it, each inside one land (land(c)), until it has `want` tiles; from: new tile -> the road tile
 *   its branch leaves. shut(c): a building's own tile, where a road ends: no branch leaves from there and none goes on through it (a wheel's back is no way, S780). ends: how many of the doors that are no town's (first is set) may get one (S824)
 */
/** A way finder over the map: seek(starts, goal: Map front -> door, open, joined) -> { hit, way } or null. It bends as a drawn road does. */
function finder({ W, H, dear, rng }) {
	const N = W * H;
	// slow random hills under the way, so that it bends as a drawn road does
	const G = 5, gw = Math.ceil(W / G) + 2, hill = Float32Array.from({ length: gw * (Math.ceil(H / G) + 2) }, () => rng()), grain = Float32Array.from({ length: N }, () => rng()), rise = c => { const x = (c % W) / G, y = ((c / W) | 0) / G, i = x | 0, j = y | 0, u = x - i, v = y - j; return (hill[j * gw + i] * (1 - u) + hill[j * gw + i + 1] * u) * (1 - v) + (hill[(j + 1) * gw + i] * (1 - u) + hill[(j + 1) * gw + i + 1] * u) * v; };
	const cost = c => 0.7 + 2.2 * rise(c) + 0.5 * grain[c] + dear(c);
	return (starts, goal, open, joined = null) => {
		let hit = -1; const d = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), by = new Int32Array(N).fill(-1), heap = []; const push = (v, c) => { let i = heap.push([v, c]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
		for (const c of starts) { d[c] = 0; push(0, c); }
		while (heap.length) { const [v, c] = pop(); if (v > d[c]) continue; if (goal.has(c)) { hit = c; break; } const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, w = y + b, e = w * W + u; if ((!a && !b) || u < 0 || w < 0 || u >= W || w >= H || !open(e) || (joined && !joined(c, e))) continue;
			// a slanted step is drawn with the third tile that joins its two
			let t = cost(e), mid = -1; if (a && b) { const p = [y * W + u, w * W + x].filter(open).sort((m, n) => cost(m) - cost(n))[0]; if (p === undefined) continue; mid = p; t += 0.45 * cost(p); } if (v + t < d[e]) { d[e] = v + t; from[e] = c; by[e] = mid; push(d[e], e); } } }
		if (hit < 0) return null; const way = []; let last = hit; for (let c = hit; c >= 0; c = from[c]) { way.push(c); last = c; if (by[c] >= 0) way.push(by[c]); } return { hit, way, start: last };
	};
}
const beside = (W, a, b) => Math.abs(a % W - b % W) + Math.abs(((a / W) | 0) - ((b / W) | 0)) === 1;   // never over a corner onto a door: such a step is no road to the eye

// Of three further doors two are reached from the one before (S752): the makers run one long road past several doors, on their nets an end comes every 40 tiles at the middle, on ours every 11 while each door had a branch of its own (roadrows.js, 2026-12-25).
// The new stretch keeps off the roads that lie there, but for its first tiles: no two run side by side
const ON = 0.8, around = (W, c) => [c - 1, c + 1, c - W, c + W];
function ownRoads({ W, H, castles, open: may, dear = () => 0, rng, most = 48 }) {
	const apart = (on, from) => (a, b) => !on.has(b) && (Math.max(Math.abs(b % W - from % W), Math.abs(((b / W) | 0) - ((from / W) | 0))) <= 2 || !around(W, b).some(u => on.has(u))), cells = new Set(), roads = [], why = [], reached = []; let none = 0, on = 0; const seek = finder({ W, H, dear, rng });
	for (const k of castles) {
		// the tile before a mine's door is taken whatever lies on it: a mine has its first pile there
		const share = k.share === undefined ? Infinity : k.share, ends = new Set(k.goals.flat().map(g => g.front)), open = c => ends.has(c) || may(c, k); const own = new Set(), start = [k.front]; if (!open(k.front)) { none += k.goals.length; why.push('gate shut'); continue; }
		const starts = () => (own.size ? [...own].filter(open) : start), lay = (w, door) => { for (const c of w.way) own.add(c); for (const [a, b] of [[w.hit, door], [k.front, k.gate]]) if (beside(W, a, b)) own.add(b); };
		for (const list of k.goals) {
			const goal = new Map(list.map(g => [g.front, g.door])), w = seek(starts(), goal, open); if (!w) { none++; why.push('no way'); continue; } if (w.way.length > most) { none++; why.push(`${w.way.length} tiles`); continue; }
			if (own.size && own.size + w.way.length / 2 > share) continue; lay(w, goal.get(w.hit)); }
		// and on to the next doors of its land, while the map's roads are fewer than its original's
		let left = share === Infinity ? [] : (k.more || []).slice(), tail = -1; while (own.size && own.size < share) {
			left = left.filter(g => !own.has(g.front) && !own.has(g.door)); if (!left.length) break; const goal = new Map(left.map(g => [g.front, g.door])), free = c => goal.has(c) || may(c, k), on1 = tail >= 0 && rng() < ON ? seek([tail], goal, free, apart(own, tail)) : null, w = on1 && on1.way.length <= most ? on1 : seek(starts(), goal, free); if (!w || w.way.length > most) break;
			const door = goal.get(w.hit); left = left.filter(g => g.front !== w.hit); if (own.size + w.way.filter(c => !own.has(c)).length / 2 > share) continue; lay(w, door); reached.push(w.hit, door); tail = w.hit; on++; }
		if (own.size) { roads.push(own.size); for (const c of own) cells.add(c); }
	}
	// where two arms ran side by side for a tile or two (roadswing.js)
	const held = new Set([...castles.flatMap(k => [k.gate, k.front, ...k.goals.flat().flatMap(g => [g.door, g.front])]), ...reached]); require('./roadswing').unknot({ W, H, cells, fixed: c => held.has(c) });
	return { cells, roads, none, why, on };
}

function branches({ W, H, cells: net, goals, open, land = () => 0, dear = () => 0, shut = () => false, rng, want, most = 30, ends = Infinity }) {
	const apart = (on, at) => (a, b) => !on.has(b) && (Math.max(Math.abs(b % W - at % W), Math.abs(((b / W) | 0) - ((at / W) | 0))) <= 2 || !around(W, b).some(u => on.has(u))), cells = new Set(net), from = new Map(), seek = finder({ W, H, dear, rng }), held = new Set(net); let left = goals.slice(), laid = 0, short = 0, tail = -1;
	while (cells.size < want) {
		left = left.filter(g => !cells.has(g.front) && !cells.has(g.door) && (ends > 0 || g.first === undefined)); if (!left.length) break; const goal = new Map(left.map(g => [g.front, g.door])), free = c => (cells.has(c) && !shut(c)) || goal.has(c) || open(c), one = (a, b) => land(a) === land(b), off = tail >= 0 ? apart(cells, tail) : null, on1 = tail >= 0 && rng() < ON ? seek([tail], goal, free, (a, b) => one(a, b) && off(a, b)) : null, w = on1 && on1.way.length <= most ? on1 : seek([...cells].filter(c => !shut(c)), goal, free, one); if (!w) break;
		const door = goal.get(w.hit), kin = left.find(g => g.front === w.hit).first; left = left.filter(g => g.front !== w.hit); const fresh = w.way.filter(c => !cells.has(c)); if (fresh.length > most || cells.size + fresh.length / 2 > want) continue;
		// a door a few steps from the road gets a spur of its own seldom: of the last stretches of the originals' nets 26 in 100 are under five tiles long, ours had 45 (endlen.js, S752, 2026-12-26)
		if (fresh.length < 5 && w.start !== tail) { if (short >= 0.25 * (laid + 1)) continue; short++; }
		const root = from.get(w.start) === undefined ? w.start : from.get(w.start), all = beside(W, w.hit, door) ? [...fresh, door] : fresh; for (const c of all) { cells.add(c); from.set(c, root); held.add(c); } laid++; if (kin !== undefined) ends--; tail = w.hit; }
	return { cells, from, laid, ends };
}
module.exports = { ownRoads, branches };
