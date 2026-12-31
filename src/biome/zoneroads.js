/**
 * zoneroads.js - the roads that lead out of a zone meet inside it (S277, the player, 2026-11-16: "path out routing completely failed, and that player has an extremely unfair disadvantage"; S294: "always ... a
 * path out"). A hero steps past a corner between two blocked tiles, a road does not (four ways), and the fill keeps ground open for a hero only: scenery and a mine set beside three corners of a cave zone left
 * its two road networks apart, one with two starts' roads, one with the gate to the hub (Coldshadow 200 two levels, seed 2, zones 5 and 6). Here two such networks get a road between them inside the zone, over
 * open ground, and over the fewest pieces of scenery that let it through.
 *
 * What it never does (the lead's limits of 2026-12-21, after an edge road opened zone walls): take a piece that stands on a line between two zones, one whose going gives a guarded thing an open way in (it
 * closed the guard's ring), gives a start more ground without a fight or joins two ways out of the zone, or one beside a gold mine's front; cut cave rock (named in out.left); touch a zone whose networks meet, on this level or by way of a gate or
 * monolith, or one no hero can walk through either.
 */
'use strict';

const { roadPieces } = require('./startroads');

const D4 = [[0, -1], [1, 0], [0, 1], [-1, 0]], D8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const LOOSE = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|randomMonster|monster)/, STACK = /^(randomMonster|monster)/, PORTAL = /^(monolithTwoWay|subterraneanGate)/;

/** Pieces of road over all levels, those a gate or a monolith pair joins as one: (level, cell) => name of the network, or undefined. */
function networks(plans, W, H, visitableCells) {
	const P = plans.map(pl => (pl.roadCells ? roadPieces(pl.roadCells, W, H) : { of: new Map(), list: [] })), up = new Map(), key = (l, k) => l * 100000 + k;
	const root = k => { let r = k; while (up.has(r)) r = up.get(r); return r; };
	const ends = [];
	plans.forEach((pl, l) => { for (const o of pl.objects || []) {
		if ((o.l || 0) !== l || !o.template || !PORTAL.test(o.type)) continue;
		const at = new Set();
		for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy, k = u >= 0 && v >= 0 && u < W && v < H ? P[l].of.get(v * W + u) : undefined; if (k !== undefined) at.add(key(l, k)); }
		if (at.size) ends.push({ o, l, at: [...at] });
	} });
	const tie = (a, b) => { const p = root(a), q = root(b); if (p !== q) up.set(p, q); };
	for (const e of ends) {
		for (const k of e.at) tie(e.at[0], k);
		for (const f of ends) if (f !== e && f.o.type === e.o.type && (e.o.type === 'subterraneanGate' ? f.l !== e.l && Math.abs(f.o.x - e.o.x) <= 2 && Math.abs(f.o.y - e.o.y) <= 2 : f.o.subtype === e.o.subtype)) tie(e.at[0], f.at[0]);
	}
	return { P, name: (l, c) => { const k = P[l].of.get(c); return k === undefined ? undefined : root(key(l, k)); }, ends };
}

/**
 * plans: every level's plan (zone, roadCells, objects, openMask, p.water); l: the level to repair. d: { blockingCells, visitableCells, allowedDirs, isDecor, clearScenery, blocked, off }.
 * off: tiles under a gate's or a monolith's picture; the road goes round them, and over them only where the zone has no other way (S754P, S449).
 * Returns { joined, tiles, cleared, left: [text], at: [text] }.
 */
function joinZoneNetworks(plans, W, H, l, d) {
	const plan = plans[l], R = plan.roadCells, zone = plan.zone, N = W * H, out = { joined: 0, tiles: 0, cleared: 0, left: [], at: [] };
	if (!R || !R.size || !zone) return out;
	const water = l === 0 && plan.p && plan.p.water, om = plan.openMask, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	for (let turn = 0; turn < 40; turn++) {
		// each zone's networks that lead out of it: over its line, or to a gate or monolith
		const { P, name, ends } = networks(plans, W, H, d.visitableCells), zonesOf = P[l].list.map(cells => new Set(cells.map(c => zone[c]).filter(z => z >= 0))), portal = new Set(ends.filter(e => e.l === l).flatMap(e => e.at.map(k => k % 100000)));
		const inZone = new Map();
		P[l].list.forEach((cells, k) => { if (zonesOf[k].size < 2 && !portal.has(k)) return; for (const c of cells) { const z = zone[c]; if (z < 0) continue; if (!inZone.has(z)) inZone.set(z, new Map()); const m = inZone.get(z), n = name(l, c); if (!m.has(n)) m.set(n, []); m.get(n).push(c); } });
		const apart = [...inZone].filter(([z, m]) => m.size > 1 && !out.left.some(t => t.startsWith(`zone ${z}:`))).sort((a, b) => a[0] - b[0])[0];
		if (!apart) break;
		const [z, nets] = apart, list = [...nets.values()].sort((a, b) => b.length - a.length);
		const hard = new Uint8Array(N), rock = new Uint8Array(N), piece = new Map(), stacks = [], fixed = new Set();
		for (let c = 0; c < N; c++) if ((water && water[c]) || (om && !om[c])) hard[c] = rock[c] = 1;
		const near = (o, r, f) => { for (const [x, y] of d.blockingCells(o.template, o.x, o.y)) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (inb(x + dx, y + dy) && f((y + dy) * W + x + dx)) return true; return false; };
		const gold = new Set(), dirs = d.allowedDirs || (() => D8);
		for (const o of plan.objects) if ((o.l || 0) === l && o.template && o.type === 'mine' && o.subtype === 'goldMine') for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of dirs(o.template)) if (inb(x + dx, y + dy)) gold.add((y + dy) * W + x + dx);
		for (const o of plan.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
			if (STACK.test(o.type)) { const [q] = d.visitableCells(o.template, o.x, o.y); stacks.push(q || [o.x, o.y]); }
			if (LOOSE.test(o.type)) continue;
			const cells = d.blockingCells(o.template, o.x, o.y).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x), scen = d.isDecor(o) && !d.visitableCells(o.template, o.x, o.y).length;
			// a piece on a line between two zones (another zone's floor beside it; cave rock and water open nothing), or on a gold mine's front, stays
			if (scen && (near(o, 1, c => zone[c] !== z && !rock[c]) || near(o, 1, c => gold.has(c)))) fixed.add(o);
			for (const c of cells) if (scen && !fixed.has(o)) { if (!piece.has(c)) piece.set(c, []); piece.get(c).push(o); } else hard[c] = 1;
		}
		const ring = new Uint8Array(N); for (const [x, y] of stacks) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(x + dx, y + dy)) ring[(y + dy) * W + x + dx] = 1;
		const flood = (from, ok) => { const s = new Uint8Array(N), q = []; for (const c of from) if (!s[c]) { s[c] = 1; q.push(c); } for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [dx, dy] of D8) { const c = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && !s[c] && ok(c)) { s[c] = 1; q.push(c); } } } return s; };
		const taken = gone => c => { const p = piece.get(c); return !p || p.every(o => gone.has(o)); }, none = new Set();
		// a hero walks between them inside the zone already
		const walk = flood(list[0], c => !hard[c] && taken(none)(c) && zone[c] === z);
		if (!list.slice(1).some(cells => cells.some(c => walk[c]))) { out.left.push(`zone ${z}: no walk between its roads`); continue; }
		// the ground's parts a hero moves about in with no fight, on the whole level: a cleared way may not join two of them
		const calm = () => { const id = new Int32Array(N).fill(-1); let k = 0; return { id, of: gone => { id.fill(-1); k = 0; const ok = c => !hard[c] && taken(gone)(c) && !ring[c]; for (let c0 = 0; c0 < N; c0++) { if (id[c0] >= 0 || !ok(c0)) continue; const q = [c0]; id[c0] = k; for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [dx, dy] of D8) { const c = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && id[c] < 0 && ok(c)) { id[c] = k; q.push(c); } } } k++; } return id; } }; };
		const before = calm().of(none);
		// what a hero may get at from each side without a fight: a visited thing or a pickup whose every open way in lies in a stack's ring now has to stay so; a start's own ground may not grow into another
		// part; and of the parts a cleared way joins, only one may reach out of the zone
		const things = plan.objects.filter(o => (o.l || 0) === l && o.template && !STACK.test(o.type) && d.visitableCells(o.template, o.x, o.y).length).map(o => { const own = new Set(d.blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x)); return d.visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => dirs(o.template).map(([dx, dy]) => [x + dx, y + dy])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x).filter(c => !own.has(c)); });
		const freeWay = (cells, gone) => cells.some(c => !hard[c] && taken(gone)(c) && !ring[c]), guarded = things.filter(cells => !freeWay(cells, none)), startAt = new Set(), outside = new Set();
		for (const o of plan.objects) if ((o.l || 0) === l && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template) for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of D8) if (inb(x + dx, y + dy) && before[(y + dy) * W + x + dx] >= 0) startAt.add(before[(y + dy) * W + x + dx]);
		for (let c = 0; c < N; c++) if (before[c] >= 0 && zone[c] !== z) outside.add(before[c]);
		const opens = gone => {
			if (guarded.some(cells => freeWay(cells, gone))) return true;
			const after = calm().of(gone), parts = new Map();
			for (let c = 0; c < N; c++) if (before[c] >= 0) { if (!parts.has(after[c])) parts.set(after[c], new Set()); parts.get(after[c]).add(before[c]); }
			return [...parts.values()].some(g => g.size > 1 && ([...g].some(a => startAt.has(a)) || [...g].filter(a => outside.has(a)).length > 1));
		};
		// the way with the fewest pieces, then the fewest tiles: four ways, inside the zone
		const kept = new Set(), goal = new Set(list.slice(1).flat());
		let path = null, gone = null;
		for (const off of d.off && d.off.size ? [d.off, null] : [null]) for (let k = 0; k < 24 && !path; k++) {
			const cost = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), B = new Map(); let hit = -1;
			const put = (c, v) => { const i = Math.floor(v); if (!B.has(i)) B.set(i, []); B.get(i).push(c); };
			for (const c of list[0]) { cost[c] = 0; put(c, 0); }
			for (let i = 0, idle = 0; hit < 0 && idle < 5000; i++) { const q = B.get(i); if (!q) { idle++; continue; } idle = 0; B.delete(i); for (const c of q) { if (Math.floor(cost[c]) !== i) continue; if (goal.has(c)) { hit = c; break; } const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D4) { const u = x + dx, v = y + dy, n = v * W + u; if (!inb(u, v) || zone[n] !== z || (hard[n] && !R.has(n)) || (off && off.has(n))) continue; const ps = (piece.get(n) || []).filter(o => !(piece.get(c) || []).includes(o)); if ((piece.get(n) || []).some(o => kept.has(o))) continue;
					const nv = cost[c] + (R.has(n) ? 0 : 1) + 1000 * ps.length + (ring[n] && !R.has(n) ? 2 : 0); if (nv < cost[n]) { cost[n] = nv; prev[n] = c; put(n, nv === cost[c] ? i + 0 : nv); if (nv === cost[c]) q.push(n); } } } }
			if (hit < 0) break;
			const p = []; for (let c = hit; c >= 0; c = prev[c]) p.push(c);
			const g = new Set(p.flatMap(c => piece.get(c) || []));
			if (g.size && opens(g)) { const bad = [...g].filter(o => opens(new Set([o]))); for (const o of bad.length ? bad : g) kept.add(o); continue; }
			path = p; gone = g;
		}
		if (!path) { out.left.push(`zone ${z}: no way for a road${kept.size ? ` without opening a guarded way (${kept.size} piece(s) kept)` : ', only through rock, a building or a piece on the zone\'s line'}`); continue; }
		if (gone.size) { d.clearScenery(plan, l, W, H, d.blocked, { gone }); out.cleared += gone.size; }
		let laid = 0; for (const c of path) if (!R.has(c)) { R.add(c); laid++; }
		out.tiles += laid; out.joined++; const a = path[path.length - 1], b = path[0];
		out.at.push(`zone ${z} (${a % W},${(a / W) | 0}) to (${b % W},${(b / W) | 0}), ${laid} tile(s), ${gone.size ? [...gone].map(o => `${o.type} (${o.x},${o.y})`).join(' ') + ' taken' : 'open ground'}`);
	}
	return out;
}

module.exports = { joinZoneNetworks, networks };
