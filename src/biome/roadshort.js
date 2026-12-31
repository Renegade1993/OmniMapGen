/**
 * roadshort.js - a castle's road takes the short way out of its land (S730; the lead, 2026-12-27: "the road that bends round its own castle ... the shortest way out"). For a template that sets the least a road tile costs
 * (template-settings.json `roadLeast`; Golems Aplenty).
 *
 * The plan lays roads before anything stands and keeps them off the walls it means to build; where a castle came to stand at the edge of its land the road went round the castle, 47 steps for a walk of 34. Now that everything
 * stands, the open ground itself is asked. A way counts as shorter at three quarters of the old one. It leaves the gate straight for two tiles, never runs behind the towers (S743, S748), and a tile beside the wall costs four. The old piece goes, but for what
 * leads to a door; when the net would fall apart or a door lose its road, all stays as it was.
 *
 * roads: Set of tiles, changed in place; gates: [[x, y]] of the castles to ask; open(c): a new road may be laid there; zone; doors: a list of tiles for each place a road serves. Returns { moved: [[was, is, gate], ...] }.
 */
'use strict';

const { wallTiles, pictureTiles, wallCost } = require('./townwalls');
const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function shortWays({ roads, W, H, gates, open, zone, doors = [], share = 0.75 }) {
	const out = { moved: [] }, four = c => { const x = c % W, y = (c / W) | 0, r = []; for (const [a, b] of D4) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) r.push((y + b) * W + x + a); return r; };
	const eight = c => { const x = c % W, y = (c / W) | 0, r = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) r.push((y + b) * W + x + a); return r; };
	const pieces = R => { const seen = new Set(); let n = 0; for (const s of R) { if (seen.has(s)) continue; n++; const q = [s]; seen.add(s); for (let h = 0; h < q.length; h++) for (const c of eight(q[h])) if (R.has(c) && !seen.has(c)) { seen.add(c); q.push(c); } } return n; };
	const places = [...doors, ...gates.map(([x, y]) => (y + 1 < H ? [(y + 1) * W + x] : []))], serves = new Map(); places.forEach((d, i) => { for (const c of d) { if (!serves.has(c)) serves.set(c, []); serves.get(c).push(i); } });
	const near = wallCost(gates, W, H, true), shut = new Set(gates.flatMap(g => pictureTiles(g, W, H))), wall = new Set(gates.flatMap(g => wallTiles(g, W, H, true)));   // templates only: the front row is free (S295)
	for (const [gx, gy] of gates) {
		const a = (gy + 1) * W + gx, from = (gy + 2) * W + gx, z = zone[gy * W + gx]; if (gy + 3 >= H || !roads.has(a)) continue;
		// the road as it is, to the first tile of another land
		const prev = new Map([[a, -1]]), q = [a]; let end = -1; for (let h = 0; h < q.length && end < 0; h++) { if (zone[q[h]] !== z) { end = q[h]; break; } for (const n of eight(q[h])) if (roads.has(n) && !prev.has(n)) { prev.set(n, q[h]); q.push(n); } }
		if (end < 0) continue; const old = []; for (let c = end; c >= 0; c = prev.get(c)) old.push(c);
		// the shortest way there over open ground
		const may = c => roads.has(c) || (open(c) && zone[c] === z); if (!may(from) || shut.has(from)) continue;
		const dist = new Map([[from, 0]]), back = new Map(), todo = new Set([from]); while (todo.size) { let c = -1, v = Infinity; for (const t of todo) if (dist.get(t) < v) { v = dist.get(t); c = t; } todo.delete(c); if (c === end || v > 300) break; for (const n of four(c)) { if (!may(n) || (shut.has(n) && !roads.has(n)) || (zone[n] !== z && n !== end)) continue; const w = v + (roads.has(n) ? 0.9 : 1) + (wall.has(n) ? 3 : Math.min(1, 0.15 * near[n])); if (!dist.has(n) || w < dist.get(n)) { dist.set(n, w); back.set(n, c); todo.add(n); } } }
		if (!dist.has(end)) continue; const way = [a]; const tail = []; for (let c = end; c !== undefined; c = back.get(c)) tail.push(c); way.push(...tail.reverse()); if (way.length > share * old.length) continue;
		// the old road's own tiles go, piece by piece from both ends, until something they serve; its longest piece without a side road or a door goes in any case, or the two ways would make a ring
		const now = new Set([...roads, ...way]), mine = new Set(way), gone = old.slice().reverse().filter(c => !mine.has(c)), side = c => eight(c).some(n => now.has(n) && !old.includes(n) && !mine.has(n)), held = c => serves.has(c) || side(c);
		let run = [], best = []; for (const c of [...gone, -1]) { if (c >= 0 && !held(c)) run.push(c); else { if (run.length > best.length) best = run; run = []; } } for (const c of best) now.delete(c);
		const oldOnly = new Set(gone); for (let again = true; again;) { again = false; for (const c of oldOnly) if (now.has(c) && !serves.has(c) && four(c).filter(n => now.has(n)).length <= 1) { now.delete(c); again = true; } }
		const had = new Set([...roads].flatMap(c => serves.get(c) || [])), has = new Set([...now].flatMap(c => serves.get(c) || [])); if ([...had].some(i => !has.has(i)) || pieces(now) > pieces(roads)) continue;
		roads.clear(); for (const c of now) roads.add(c); out.moved.push([old.length, way.length, gy * W + gx]);
	}
	return out;
}

module.exports = { shortWays };
