/**
 * townwalls.js - roads keep off a town's walls (S727; the lead, 2026-12-24: "a road leaves the gate straight for two or three tiles, then turns, and keeps off the walls").
 *
 * On 94 originals a road touches a town with one tile at the median, the one before its gate; on Classic with eight: the way from the gate to a road on the town's other side ran along the wall, and the scenery the originals
 * have there found no room. the player's words on roads bind it: no long dead straight road (S428, S430), so the straight way is two or three tiles; no road under a town's picture (S174).
 *
 * Every town of the game and of the mods blocks the same tiles: five wide and three deep, the gate in the middle of the lowest row; its picture is six wide and six high.
 */
'use strict';

/** Step costs added on the tiles round towns: what a road pays to run at a wall or under the picture, one tile farther out (the tile beside a road stays open, so a road there still keeps scenery off the wall), and two. */
const WALL = 12, NEXT = 6, THIRD = 2;

/** The tiles that touch a town's walls, its own left out. gate: [x, y]. The way straight out of the gate is no wall; with `front`, neither is the row before the gate. */
function wallTiles([gx, gy], W, H, front = false) {
	const out = []; for (let y = gy - 3; y <= gy + (front ? 0 : 1); y++) for (let x = gx - 3; x <= gx + 3; x++) { if (x < 0 || y < 0 || x >= W || y >= H || (Math.abs(x - gx) <= 2 && y >= gy - 2 && y <= gy) || (x === gx && y > gy)) continue; out.push(y * W + x); }
	return out;
}
/** The tiles under the part of a town's picture that stands above its walls. */
function pictureTiles([gx, gy], W, H) {
	const out = []; for (let y = gy - 5; y <= gy - 3; y++) for (let x = gx - 3; x <= gx + 2; x++) if (x >= 0 && y >= 0 && x < W && y < H) out.push(y * W + x);
	return out;
}
/** Per tile the cost to add for a road, 0 away from towns. */
function wallCost(gates, W, H, front = false) {
	const add = new Float64Array(W * H);
	for (const g of gates) {
		for (const [r, v] of [[2, THIRD], [1, NEXT]]) for (let y = g[1] - 3 - r; y <= g[1] + (front ? 0 : 1 + r); y++) for (let x = g[0] - 3 - r; x <= g[0] + 3 + r; x++) if (x >= 0 && y >= 0 && x < W && y < H && !(x === g[0] && y > g[1])) add[y * W + x] = Math.max(add[y * W + x], v);
		for (const c of [...wallTiles(g, W, H, front), ...pictureTiles(g, W, H)]) add[c] = WALL;
	}
	return add;
}

/**
 * The roads laid again where they still run at a wall: the passes that join and mend roads take the shortest way and know no walls. roads: Set of tiles, changed in place; open(c): a new road may be laid on the tile;
 * shore: what a new tile costs near water (roadplan.js shoreTerm), so a road taken off a wall does not land on the beach (S190; MapGen Dev). zone: a new way stays in the lands the old one ran in; doors: one list of tiles per place a road serves (a town's three front tiles, the sides a mine or a portal is entered from): a place with a road at its door keeps one.
 * A piece at the wall goes when its loose ends join by a way with fewer tiles at walls, at most MORE tiles longer; an arm that serves nothing goes; everything else stays. A road may step corner to corner, so ends and nets are
 * counted eight ways (MapGen Dev, 2026-12-24: counted by sides alone a trunk was taken for an arm and parted); what hung together by its sides still does. Returns { towns, moved, left }.
 */
const MORE = 16;
// `front` (templates, S811): the row before a town's gate is left to a road that runs past below the town. VCMI's own maps of a template have road on 35 percent of the tiles that touch a town, ours 9: moved off the front
// row, a passing road left the town one short road to its gate.
function offWalls({ roads, W, H, gates, open, zone, doors = [], shore = null, front = false }) {
	const out = { towns: 0, moved: 0, left: 0 }, add = wallCost(gates, W, H, front);
	const around = (c, D) => { const x = c % W, y = (c / W) | 0, r = []; for (const [dx, dy] of D) if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H) r.push((y + dy) * W + x + dx); return r; };
	const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]], D8 = [...D4, [1, 1], [1, -1], [-1, 1], [-1, -1]], four = c => around(c, D4), eight = c => around(c, D8);
	const netOf = (R, c, beside) => { const net = new Set([c]), q = [c]; for (let h = 0; h < q.length; h++) for (const n of beside(q[h])) if (R.has(n) && !net.has(n)) { net.add(n); q.push(n); } return net; };
	const at = new Set(gates.flatMap(g => [...wallTiles(g, W, H, front), ...pictureTiles(g, W, H)])), bad = R => { let n = 0; for (const c of at) if (R.has(c)) n++; return n; };
	const places = [...doors, ...gates.map(([x, y]) => [x - 1, x, x + 1].filter(u => u >= 0 && u < W && y + 1 < H).map(u => (y + 1) * W + u))], served = R => places.map(d => d.some(c => R.has(c)));
	for (const g of gates) {
		const mine = new Set([...wallTiles(g, W, H, front), ...pictureTiles(g, W, H)].filter(c => roads.has(c))); let did = false;
		while (mine.size) {
			const piece = [mine.values().next().value]; mine.delete(piece[0]); for (let h = 0; h < piece.length; h++) for (const n of eight(piece[h])) if (mine.delete(n)) piece.push(n);
			const inP = new Set(piece), ends = [...new Set(piece.flatMap(eight).filter(n => roads.has(n) && !inP.has(n)))], now = new Set(roads); for (const c of piece) now.delete(c);
			const lands = new Set([...piece, ...ends].map(c => zone[c])), sides = ends.length > 1 ? netOf(roads, ends[0], four) : null; let ok = true;
			for (const e of ends.slice(1)) {
				const net = netOf(now, ends[0], sides.has(e) ? four : eight); if (net.has(e)) continue;
				const dist = new Map([[e, 0]]), prev = new Map(), todo = new Set([e]); let hit = -1;
				while (todo.size) { let c = -1, v = Infinity; for (const t of todo) if (dist.get(t) < v) { v = dist.get(t); c = t; } todo.delete(c); if (net.has(c)) { hit = c; break; } if (v > 200) break;
					for (const n of four(c)) { if (!now.has(n) && (!open(n) || !lands.has(zone[n]))) continue; const w = v + (now.has(n) ? 0.2 : shore ? shore[n] : 1) + add[n]; if (!dist.has(n) || w < dist.get(n)) { dist.set(n, w); prev.set(n, c); todo.add(n); } } }
				if (hit < 0) { ok = false; break; } for (let c = hit; c !== undefined; c = prev.get(c)) now.add(c);
			}
			const fresh = [...now].filter(c => !roads.has(c));
			if (ok) { const was = served(roads), is = served(now); ok = was.every((v, i) => !v || is[i]); }
			if (!ok || bad(now) >= bad(roads) || fresh.length > piece.length + MORE) { out.left++; continue; }
			for (const c of piece) if (!now.has(c)) roads.delete(c); for (const c of fresh) roads.add(c); out.moved += piece.length; did = true;
		}
		if (did) out.towns++;
	}
	return out;
}

module.exports = { wallCost, wallTiles, pictureTiles, offWalls, WALL };
