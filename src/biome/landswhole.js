/**
 * landswhole.js - no land of a planned map falls apart (S944, S956; mapsight check "split zones"; the player on his 36x36 seed 641954708: "top right biome is half untraversable").
 *
 * The scenery passes keep a land joined when they lay a piece, but some lands come to them in two already: a country cut in halves by the range at its middle (108x108, seed 6022: 198 and 121 open
 * tiles, each with its own way into the wild land), the arms of a star that never meet. So on the finished objects every land whose open ground is in pieces is opened where the fewest scenery pieces
 * part them. Only plain scenery goes, only inside the land, and a tile beside another land's open ground only when there is no other way: the border stays shut.
 *
 * zone(c): the land of a tile, below 0 none. wall(c): water, rock. isScenery(o): plain scenery that may go. least: a piece smaller than this stays by itself.
 * Returns { gone: Set of objects, joined: [[land, tiles of the piece]], left: pieces no way was found for }.
 */
'use strict';

const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function landsWhole({ W, H, objects, zone, wall, isScenery, isSoft, blockingCells, visitableCells, least = 20 }) {
	const N = W * H, at = new Map(), gone = new Set(), joined = [], hard = new Uint8Array(N);
	const cells = l => l.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x), tree = new Map();
	for (let c = 0; c < N; c++) if (wall(c)) hard[c] = 1;
	for (const o of objects) {
		if (!o.template || !o.template.mask || isSoft(o)) continue;
		if (isScenery(o)) { const l = cells(blockingCells(o.template, o.x, o.y)); tree.set(o, l); for (const c of l) { if (!at.has(c)) at.set(c, []); at.get(c).push(o); } } else for (const c of cells([...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)])) hard[c] = 1;
	}
	const near = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D8) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push(c + b * W + a); return l; };
	const over = c => (at.get(c) || []).filter(o => !gone.has(o)), open = c => !hard[c] && !over(c).length;
	const pieces = z => { const seen = new Uint8Array(N), out = []; for (let s = 0; s < N; s++) { if (seen[s] || zone(s) !== z || !open(s)) continue; const q = [s]; seen[s] = 1; for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (!seen[u] && zone(u) === z && open(u)) { seen[u] = 1; q.push(u); } out.push(q); } return out.sort((a, b) => b.length - a.length); };
	const lands = new Set(); for (let c = 0; c < N; c++) if (zone(c) >= 0) lands.add(zone(c));
	let left = 0;
	for (const z of [...lands].sort((a, b) => a - b)) for (let turn = 0; turn < 8; turn++) {
		const l = pieces(z), sum = l.reduce((n, p) => n + p.length, 0); if (sum < 100 || l.length < 2 || l[1].length < least) break;
		// the cheapest way from the second piece to any larger or later one, by the pieces of scenery it takes away
		const goal = new Uint8Array(N); l.forEach((p, i) => { if (i !== 1 && p.length >= least) for (const c of p) goal[c] = 1; });
		const cost = new Map(l[1].map(c => [c, 0])), from = new Map(), heap = [l[1].slice()]; let end = -1;
		for (let d = 0; d < heap.length && end < 0; d++) for (const c of heap[d] || []) { if (cost.get(c) !== d) continue; if (goal[c]) { end = c; break; }
			for (const u of near(c)) { if (zone(u) !== z || hard[u]) continue; const t = over(u), price = !t.length ? 0 : 2 * t.length + t.reduce((n, o) => n + tree.get(o).length, 0) + (near(u).some(v => zone(v) !== z && zone(v) >= 0 && open(v)) ? 40 : 0), v = d + price; if (cost.has(u) && cost.get(u) <= v) continue; cost.set(u, v); from.set(u, c); (heap[v] = heap[v] || []).push(u); } }
		if (end < 0) { left++; break; }
		let took = 0; for (let c = end; c !== undefined; c = from.get(c)) for (const o of over(c)) { gone.add(o); took++; }
		if (!took) break; joined.push([z, l[1].length]);
	}
	return { gone, joined, left };
}

/**
 * Every start comes to the middle of the map without setting foot in another start's land (rule R84, S634, S638: "the only path through to the rest of the map was through another player's area"). Where eight countries meet on 36x36 the woods
 * closed the narrow end of one or two, and five plans in a row were thrown away for it (S952). The cheapest way is opened, by the scenery it takes, and where it leaves the start's land in no stack's sight a stack stands on it.
 *
 * starts: [{ gate: tiles before the castle's gate, land }], middle: its land, kinOf(o): portals that lead to each other share it, isStack(o). Returns { gone: Set, posts: [{ tile, like: a stack to copy }], opened: [land], left: [land] }.
 */
function startWays({ W, H, objects, zone, wall, isScenery, isSoft, isStack, kinOf, blockingCells, visitableCells, starts, middle }) {
	const N = W * H, hard = new Uint8Array(N), at = new Map(), tree = new Map(), gone = new Set(), posts = [], opened = [], left = [], homes = new Set(starts.map(s => s.land)), eye = new Uint8Array(N), stacks = [], doors = new Map(), kin = new Map();
	const cells = l => l.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x), near = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D8) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push(c + b * W + a); return l; };
	for (let c = 0; c < N; c++) if (wall(c)) hard[c] = 1;
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const v = cells(visitableCells(o.template, o.x, o.y));
		if (isStack(o)) { for (const c of v) { stacks.push([c, o]); eye[c] = 1; for (const u of near(c)) eye[u] = 1; } continue; } if (isSoft(o)) continue;
		const b = cells(blockingCells(o.template, o.x, o.y)); if (isScenery(o)) { tree.set(o, b); for (const c of b) { if (!at.has(c)) at.set(c, []); at.get(c).push(o); } } else for (const c of [...b, ...v]) hard[c] = 1;
		const k = kinOf(o); if (k) { if (!kin.has(k)) kin.set(k, []); kin.get(k).push(v); for (const c of v) doors.set(c, k); }
	}
	const over = c => (at.get(c) || []).filter(o => !gone.has(o));
	for (const { gate, land } of starts) {
		const may = c => !hard[c] && (zone(c) === land || !homes.has(zone(c))), cost = new Map(), from = new Map(), heap = [[]]; for (const c of gate) if (may(c)) { cost.set(c, 0); heap[0].push(c); } let end = -1;
		for (let d = 0; d < heap.length && end < 0; d++) for (const c of heap[d] || []) { if (cost.get(c) !== d) continue; if (zone(c) === middle) { end = c; break; } const go = (u, v) => { if (cost.has(u) && cost.get(u) <= v) return; cost.set(u, v); from.set(u, c); (heap[v] = heap[v] || []).push(u); };
			for (const u of near(c)) { if (doors.has(u)) for (const v of kin.get(doors.get(u))) for (const w of v.flatMap(near)) if (may(w) && !over(w).length) go(w, d); if (!may(u)) continue; const t = over(u); go(u, d + (t.length ? 2 * t.length + t.reduce((n, o) => n + tree.get(o).length, 0) : 0)); } }
		if (end < 0) { left.push(land); continue; } if (!cost.get(end)) continue;
		const way = []; for (let c = end; c !== undefined; c = from.get(c)) way.push(c); way.reverse(); const cleared = new Set(); for (const c of way) for (const o of over(c)) { gone.add(o); for (const q of tree.get(o)) cleared.add(q); } opened.push(land);
		const out = way.findIndex((c, i) => i > 0 && zone(c) !== land && zone(way[i - 1]) === land); if (out > 0 && !eye[way[out]] && !eye[way[out - 1]] && stacks.length && way.slice(Math.max(0, out - 3), out + 3).some(c => cleared.has(c))) { const c = way[out - 1], far = q => Math.max(Math.abs(q % W - c % W), Math.abs(((q / W) | 0) - ((c / W) | 0))); posts.push({ tile: c, like: stacks.slice().sort((a, b) => far(a[0]) - far(b[0]))[0][1] }); for (const u of [c, ...near(c)]) eye[u] = 1; }
	}
	return { gone, posts, opened, left };
}

/**
 * A start walks `least` tiles and more before its first fight (rule R95 and the playable gate: 50, on a map of 48 and less 8). Where a stack stands so near that it does not, the stack steps outward on its own way, up to six tiles, to the
 * nearest place that gives the room: it still holds the way (what lies past it is not come to without a fight, no other start's land and no town), and it leaves nothing dear or built alone that it watched.
 * dear(c): a tile with something a stack is there for. Moves the stacks and returns { moved, left, gone: Set of stacks to take off }.
 */
function startRoom({ W, H, objects, zone, wall, isSoft, isStack, dear, blockingCells, visitableCells, starts, least }) {
	const N = W * H, shut = new Uint8Array(N), cells = l => l.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x), near = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D8) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push(c + b * W + a); return l; }, used = new Set(), stacks = [];
	for (let c = 0; c < N; c++) if (wall(c)) shut[c] = 1;
	for (const o of objects) { if (!o.template || !o.template.mask) continue; const v = cells(visitableCells(o.template, o.x, o.y)), b = cells(blockingCells(o.template, o.x, o.y)); for (const c of [...v, ...b]) used.add(c); if (isStack(o)) stacks.push({ o, at: v[0] }); else if (!isSoft(o)) for (const c of [...v, ...b]) shut[c] = 1; }
	const eyes = but => { const e = new Uint8Array(N); for (const s of stacks) if (s !== but && s.at !== undefined) { e[s.at] = 1; for (const u of near(s.at)) e[u] = 1; } return e; }, walk = (gate, e) => { const met = new Set(gate.filter(c => c >= 0 && c < N && !shut[c] && !e[c])), q = [...met]; for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (!met.has(u) && !shut[u] && !e[u]) { met.add(u); q.push(u); } return met; };
	const homes = new Set(starts.map(s => s.land)), gone = new Set(); let moved = 0, left = 0;
	for (const { gate, land } of starts) { let room = walk(gate, eyes(null)); if (room.size >= least) continue; let done = false;
		for (const s of stacks.filter(q => q.at !== undefined && near(q.at).some(c => near(c).some(u => room.has(u))) && ![q.at, ...near(q.at)].some(dear)).sort((a, b) => a.at - b.at)) {
			const e = eyes(s), d = new Map([[s.at, 0]]), q = [s.at]; for (let h = 0; h < q.length; h++) if (d.get(q[h]) < 6) for (const u of near(q[h])) if (!d.has(u) && !shut[u] && !room.has(u)) { d.set(u, d.get(q[h]) + 1); q.push(u); }
			for (const c of q.slice(1)) { if (used.has(c) || !(zone(c) === land || !homes.has(zone(c)))) continue; const e2 = e.slice(); e2[c] = 1; for (const u of near(c)) e2[u] = 1; const now = walk(gate, e2); if (now.size < least || now.size > 400 || [...now].some(u => homes.has(zone(u)) && zone(u) !== land)) continue;
				const v = visitableCells(s.o.template, 0, 0)[0] || [0, 0]; s.o.x = c % W - v[0]; s.o.y = ((c / W) | 0) - v[1]; s.o.instanceName = `${s.o.type}_${s.o.x}_${s.o.y}_o`; used.delete(s.at); used.add(c); s.at = c; moved++; done = true; room = now; break; }
			if (done) break; }
		// none could: one that watches nothing dear goes, where that alone gives the room and opens no way
		if (!done) for (const s of stacks.filter(q => q.at !== undefined && ![q.at, ...near(q.at)].some(dear) && [q.at, ...near(q.at)].some(c => near(c).some(u => room.has(u))))) { const now = walk(gate, eyes(s)); if (now.size < least || now.size > 400 || [...now].some(u => zone(u) !== land && homes.has(zone(u)))) continue; gone.add(s.o); stacks.splice(stacks.indexOf(s), 1); done = true; break; }
		if (!done) left++; }
	return { moved, left, gone };
}

/**
 * Nothing a hero comes for stays shut behind trees (rule R63): a whole planned 252x252 map was thrown away for two artifacts, each walled in with its stack by the woods laid last. From everything that is entered or picked up (a building's
 * door tiles, a pickup's own tile) and that no ground joined to a town or a portal comes to, the way that takes the fewest scenery pieces is opened, inside its own land, so that no border opens; the stack in there with it still stands on the way.
 *
 * objects of one level; coast(c): a tile a boat lands on counts as come to. Returns { gone: Set of objects, opened: number of things, left: [[type, x, y]] }.
 */
function openShut({ W, H, objects, zone, wall, coast = () => false, isScenery, isSoft, isStack, blockingCells, visitableCells, allowedDirs }) {
	const N = W * H, hard = new Uint8Array(N), at = new Map(), tree = new Map(), gone = new Set(), things = [], hubs = [], left = [];
	const cells = l => l.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
	for (let c = 0; c < N; c++) if (wall(c)) hard[c] = 1;
	for (const o of objects) {
		if (!o.template || !o.template.mask || isStack(o)) continue;
		const own = visitableCells(o.template, o.x, o.y);
		if (own.length && cells(own).every(c => wall(c))) { for (const c of cells(blockingCells(o.template, o.x, o.y))) hard[c] = 1; continue; }   // on the water: a boat comes for it
		if (isSoft(o)) { things.push([o, cells(own)]); continue; }
		if (isScenery(o)) { const l = cells(blockingCells(o.template, o.x, o.y)); tree.set(o, l); for (const c of l) { if (!at.has(c)) at.set(c, []); at.get(c).push(o); } continue; }
		for (const c of cells([...blockingCells(o.template, o.x, o.y), ...own])) hard[c] = 1;
		if (!own.length) continue; const doors = cells(own.flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])));
		things.push([o, doors]); if (/^(town|randomTown|subterraneanGate|monolith\w*)$/.test(o.type)) hubs.push(...doors);
	}
	const near = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D8) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push(c + b * W + a); return l; };
	const over = c => (at.get(c) || []).filter(o => !gone.has(o)), open = c => !hard[c] && !over(c).length, seen = new Uint8Array(N);
	const flood = from => { const q = from.filter(c => open(c) && !seen[c]); for (const c of q) seen[c] = 1; for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (!seen[u] && open(u)) { seen[u] = 1; q.push(u); } };
	flood(hubs); if (!hubs.length) return { gone, opened: 0, left }; { const l = []; for (let c = 0; c < N; c++) if (!seen[c] && !hard[c] && coast(c)) l.push(c); flood(l); }
	let opened = 0;
	for (const [o, doors] of things) {
		if (!doors.length || doors.some(c => seen[c])) continue;
		const own = zone(doors[0]), price = u => { const t = over(u); return !t.length ? 0 : 2 * t.length + t.reduce((n, q) => n + tree.get(q).length, 0) + (near(u).some(v => zone(v) !== own && zone(v) >= 0 && open(v)) ? 40 : 0); };
		const cost = new Map(), from = new Map(), heap = []; for (const c of doors) if (!hard[c]) { const v = price(c); cost.set(c, v); (heap[v] = heap[v] || []).push(c); }
		let end = -1; for (let d = 0; d < heap.length && end < 0; d++) for (const c of heap[d] || []) { if (cost.get(c) !== d) continue; if (seen[c]) { end = c; break; } for (const u of near(c)) { if (zone(u) !== own || hard[u]) continue; const v = d + price(u); if (cost.has(u) && cost.get(u) <= v) continue; cost.set(u, v); from.set(u, c); (heap[v] = heap[v] || []).push(u); } }
		if (end < 0) { left.push([o.type, o.x, o.y]); continue; }
		const way = []; for (let c = end; c !== undefined; c = from.get(c)) way.push(c); for (const c of way) for (const q of over(c)) gone.add(q); opened++; flood(way);
	}
	return { gone, opened, left };
}

module.exports = { landsWhole, startWays, startRoom, openShut };
