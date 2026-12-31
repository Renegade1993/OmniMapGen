/**
 * startfree.js - no start is shut in by a fight (the lead, S956: a start that can't leave without a fight is absolute). Many passes post and move stacks after the planner's own checks (a monolith's
 * guard carried off with scenery, a ring sealed, a passage given its stack), so the last word on stacks is here, on the finished objects of one level: each player's town walks at least the floor of
 * open ground without entering a stack's ring, and reaches every other town of its own zone. Where it does not, the stacks that shut it go. Where walls alone shut it (it stays short with every
 * stack gone), no stack is taken; one whose going gains nothing is put back. A stack that alone guards something is moved aside, where it still guards it and the way is open. The only guard of a
 * relic, artifact, chest or dwelling of level 4 and up is never taken (the Reviewer, finding 26): where no tile does both, it stays, at level 4 at most, and is logged. No road, pile or building moves.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs } = require('./content');

const STACK = /^(monster|randomMonster)/, TOWN = /^(town|randomTown)$/, ART = /^(randomArtifact\w*|artifact|pandoraBox|treasureChest)$/, DWELL = /^(creatureGenerator|randomDwelling)/, MINE = /^(mine|abandonedMine)$/, PORTAL = /^(monolith\w*|subterraneanGate)$/;
const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact\w*|artifact|spellScroll|pandoraBox)$/;
const D8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/**
 * ground(c): dry open floor; zone(c); level(o): a stack's creature level or 0; lower(o): make a stack level 4; tier(o): a dwelling's creature level; road(c).
 * apart: a planned map, whose stacks stand between the players' lands on purpose: none goes where a start would then walk to another player's castle without a fight (the player, S781, R140; it took them off on two of 20 Open Country maps, S972).
 * Returns { gone, moved: stacks, kept: only guards left in the way, weakened, open: portals, mines and low dwellings left unguarded (notes says which), shut: starts still short }.
 */
function freeStarts({ W, H, objects, li, ground, zone, level, lower = null, tier = () => 4, road = () => false, apart = false }) {
	const out = { gone: 0, moved: 0, kept: 0, weakened: 0, open: 0, shut: 0, notes: [] }, inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H, at = (x, y) => y * W + x;
	const here = objects.filter(o => (o.l || 0) === li && o.template && o.template.mask);
	const solid = new Set();
	for (const o of here) if (!STACK.test(o.type)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inMap(x, y)) solid.add(at(x, y));
	const gateOf = o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y];
	const tileOf = o => at(...gateOf(o));
	const doors = o => { const [x, y] = gateOf(o); return allowedDirs(o.template).map(([a, b]) => [x + a, y + b]).filter(([u, v]) => inMap(u, v) && ground(at(u, v)) && !solid.has(at(u, v))).map(([u, v]) => at(u, v)); };
	const ringOf = m => { const [p, q] = gateOf(m); return [[0, 0], ...D8].filter(([a, b]) => inMap(p + a, q + b)).map(([a, b]) => at(p + a, q + b)); };
	const stacks = new Set(here.filter(o => STACK.test(o.type)));
	const towns = here.filter(o => TOWN.test(o.type)), starts = towns.filter(o => o.options && o.options.owner);
	const dear = o => ART.test(o.type) || (DWELL.test(o.type) && tier(o) >= 4);
	const precious = here.filter(o => ART.test(o.type) || DWELL.test(o.type) || MINE.test(o.type) || PORTAL.test(o.type));
	// 5 over the gate's floor: its walk and this one part by a tile or two at a town's door
	const low = W <= 48 ? 8 : 50, floor = low + 5;
	const step = (c, f) => { for (const [a, b] of D8) { const x = (c % W) + a, y = ((c / W) | 0) + b; if (inMap(x, y)) f(at(x, y)); } };
	const walk = (town, skip, all = stacks, walls = solid) => {
		const ringed = new Set(); for (const m of all) if (m !== skip) for (const c of ringOf(m)) ringed.add(c);
		const seen = new Set(), q = [], put = c => { if (!seen.has(c) && ground(c) && !walls.has(c) && !ringed.has(c)) { seen.add(c); q.push(c); } };
		doors(town).forEach(put);
		for (let h = 0; h < q.length; h++) step(q[h], put);
		return seen;
	};
	const ownOf = t => { const z = zone(tileOf(t)); return z === undefined || z === null || z < 0 ? [] : towns.filter(o => o !== t && zone(tileOf(o)) === z && doors(o).length); };
	const score = (t, seen) => { const own = ownOf(t); return { n: seen.size, own: own.filter(o => doors(o).some(c => seen.has(c))).length, far: towns.filter(o => o !== t && !own.includes(o) && doors(o).some(c => seen.has(c))).length }; };
	/** How many other players' castles the starts walk to in all, with the stacks of `less` gone. Loot is no wall here: a hero takes it and walks on (72x72, seed 9018: the way to blue lay over a pile). */
	const firm = new Set(); if (apart) for (const o of here) if (!STACK.test(o.type) && !(PICKUP.test(o.type) && allowedDirs(o.template).length === 8)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inMap(x, y)) firm.add(at(x, y));
	const met = (less = []) => { if (!apart) return 0; const all = less.length ? [...stacks].filter(m => !less.includes(m)) : stacks; return starts.reduce((n, t) => { const seen = walk(t, null, all, firm); return n + starts.filter(o => o !== t && doors(o).some(c => seen.has(c))).length; }, 0); };
	/** What m alone stands beside. */
	const sole = m => { const r = new Set(ringOf(m)), rest = new Set(); for (const n of stacks) if (n !== m) for (const c of ringOf(n)) rest.add(c); return precious.filter(p => r.has(tileOf(p)) && !rest.has(tileOf(p))); };
	/** m, out of the stacks, goes back in on a tile within two of its own where it still guards what it held and every start stays as open as without it; true when there is one. */
	const moveAside = (m, held) => {
		const was = starts.map(t => score(t, walk(t))), [p, q] = gateOf(m), [ox, oy] = [m.x, m.y];
		const taken = new Set([...stacks].map(tileOf)), loot = new Set(here.filter(o => PICKUP.test(o.type)).map(tileOf));
		const spots = [];
		for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
			const x = p + a, y = q + b;
			if ((!a && !b) || x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
			const c = at(x, y);
			if (!ground(c) || solid.has(c) || taken.has(c)) continue;
			// its picture lies over the tile, the one to the left, the one above and the one up and left: a tile off the road with no pickup there comes first
			const worse = ([c, c - 1, c - W, c - W - 1].some(u => loot.has(u)) ? 2 : 0) + (road(c) ? 1 : 0);
			if (held.every(o => { const [u, v] = gateOf(o); return Math.max(Math.abs(u - x), Math.abs(v - y)) <= 1; })) spots.push([10 * worse + Math.max(Math.abs(a), Math.abs(b)), a, b]);
		}
		for (const [, a, b] of spots.sort((u, v) => u[0] - v[0])) {
			m.x = ox + a; m.y = oy + b; stacks.add(m);
			if (starts.every((t, i) => { const s = score(t, walk(t)); return s.own >= was[i].own && s.far <= was[i].far && s.n >= Math.min(floor, was[i].n); })) { m.instanceName = `${m.type}_${m.x}_${m.y}_${li}`; return true; }
			stacks.delete(m); m.x = ox; m.y = oy;
		}
		return false;
	};
	for (const t of starts) {
		const own = ownOf(t), dropped = [], kept = new Set();
		// what the walls allow: with every stack gone. Where that is under the gate's floor no stack shuts the walk in
		const bare = score(t, walk(t, null, [])), goal = bare.n < low ? 0 : Math.min(floor, bare.n);
		/** m is taken out of the way: where it alone guards something it moves aside; the only guard of a dear thing that no tile suits stays. */
		const take = m => {
			stacks.delete(m);
			const held = sole(m);
			if (!held.length) { dropped.push(m); return; }
			if (moveAside(m, held)) { out.moved++; return; }
			if (!held.some(dear)) { dropped.push(m); return; }
			stacks.add(m); kept.add(m); out.kept++;
			if (lower && level(m) > 4) { lower(m); out.weakened++; }
		};
		for (let round = 0; round < 12; round++) {
			const seen = walk(t), now = score(t, seen);
			if (now.n >= goal && now.own >= bare.own) break;
			const start = new Set(doors(t));
			const edge = [...stacks].filter(m => !kept.has(m) && ringOf(m).some(c => { if (start.has(c)) return true; let hit = false; step(c, u => { if (seen.has(u)) hit = true; }); return hit; }));
			// what it opens: a town of its own first, then ground up to the floor. A dear thing's only guard comes after one that is not, one that lets it walk to a stranger's town after one that does not,
			// then one that is nothing's only guard, then the weaker
			const gain = m => { const s = score(t, walk(t, m)), held = sole(m); return { m, own: s.own - now.own, n: Math.min(goal, s.n) - Math.min(goal, now.n), far: s.far - now.far, dear: held.some(dear) ? 1 : 0, held: held.length }; };
			const best = edge.map(gain).filter(v => v.own > 0 || v.n > 0).sort((a, b) => b.own - a.own || a.dear - b.dear || a.far - b.far || a.held - b.held || b.n - a.n || level(a.m) - level(b.m)).find(v => !apart || met([v.m]) <= met());
			if (best) { take(best.m); continue; }
			// no one stack opens it: the way with the fewest stacks to the town still out of reach, and they go
			const lost = now.own < bare.own && own.find(o => !doors(o).some(c => seen.has(c)));
			if (!lost) { if (apart) edge.splice(0, edge.length, ...edge.filter(m => met([m]) <= met())); if (edge.length) { take(edge.sort((a, b) => sole(a).length - sole(b).length || level(a) - level(b))[0]); continue; } break; }
			const ringAt = new Map(), shut = new Set(); for (const m of stacks) for (const c of ringOf(m)) { if (kept.has(m)) shut.add(c); if (!ringAt.has(c)) ringAt.set(c, []); ringAt.get(c).push(m); }
			const end = new Set(doors(lost)), cost = new Map(), prev = new Map(), q = [[]];
			for (const s of doors(t)) { cost.set(s, 0); q[0].push(s); }
			let found = -1;
			for (let k = 0; k < q.length && found < 0; k++) for (let h = 0; q[k] && h < q[k].length; h++) {
				const c = q[k][h]; if (cost.get(c) !== k) continue;
				if (end.has(c)) { found = c; break; }
				step(c, u => { if (!ground(u) || solid.has(u) || shut.has(u)) return; const n = k + (ringAt.has(u) && !ringAt.has(c) ? 1 : 0); if (cost.has(u) && cost.get(u) <= n) return; cost.set(u, n); prev.set(u, c); (q[n] = q[n] || []).push(u); });
			}
			const onWay = new Set(); for (let c = found; c >= 0; c = prev.has(c) ? prev.get(c) : -1) for (const m of ringAt.get(c) || []) onWay.add(m);
			if (!onWay.size || (apart && met([...onWay]) > met())) break;
			for (const m of onWay) take(m);
		}
		// what opened nothing is put back
		const last = score(t, walk(t));
		if (last.n < low || last.own < own.length) out.shut++;
		for (const m of dropped.slice().reverse()) {
			stacks.add(m);
			const s = score(t, walk(t));
			if (s.own >= last.own && s.n >= Math.min(goal, last.n)) continue;
			stacks.delete(m);
		}
		for (const m of dropped.filter(d => !stacks.has(d))) {
			const left = sole(m); out.open += left.length;
			if (left.length) out.notes.push(`L${li} stack (${gateOf(m)}) off, left open: ${left.map(o => `${o.type} (${gateOf(o)})`).join(', ')}`);
			objects.splice(objects.indexOf(m), 1); out.gone++;
		}
	}
	return out;
}

module.exports = { freeStarts };
