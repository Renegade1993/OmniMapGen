'use strict';

/**
 * S752 (and S679, K 2026-10-12: "strange creek beginning and ends"): a planned map gathers its woods after the rivers are laid, and what stood at a river's end is gone. Read on the 21 originals that have rivers
 * (2026-12-25): 44 percent of the ends lie at a lake, 27 at a mountain, 10 at a water wheel, 10 at other scenery, 8 at the map's rim or in water, none on bare ground; the longest straight run is 7 tiles (6 to 9). Ours: 8 in 100
 * on bare ground, runs of 10 (8 to 18). An end: a river tile with at most one river tile beside it.
 */
const beside = (c, W, H) => { const x = c % W, y = (c / W) | 0, l = []; if (x + 1 < W) l.push(c + 1); if (x > 0) l.push(c - 1); if (y + 1 < H) l.push(c + W); if (y > 0) l.push(c - W); return l; };
const endsOf = (river, W, H) => [...river].filter(c => beside(c, W, H).filter(u => river.has(u)).length <= 1);

/** Every end goes back to the last tile that has something to end at (holds(c)); a piece left with fewer than `least` tiles goes altogether, but one that must stay (keeps(c), a water wheel's). Returns a new Set. */
function trimEnds({ W, H, river, holds, keeps = () => false, least = 5 }) {
	const out = new Set(river); let q = endsOf(out, W, H);
	while (q.length) { const next = []; for (const c of q) { if (!out.has(c) || holds(c) || keeps(c) || beside(c, W, H).filter(u => out.has(u)).length > 1) continue; out.delete(c); for (const u of beside(c, W, H)) if (out.has(u)) next.push(u); } q = next; }
	const seen = new Set(); for (const c0 of [...out]) { if (seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (const u of beside(g[h], W, H)) if (out.has(u) && !seen.has(u)) { seen.add(u); g.push(u); } if (g.length < least && !g.some(keeps)) for (const c of g) out.delete(c); }
	return out;
}

/** A straight run longer than `most` tiles gets a bend: three to five of its tiles move one tile aside where free(c) allows and no other water comes near. Returns a new Set. */
function bendRuns({ W, H, river, free, rng, most = 7 }) {
	const out = new Set(river), has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && out.has(y * W + x);
	for (let round = 0; round < 4; round++) {
		let bent = 0;
		for (const flat of [true, false]) for (let v = 0; v < (flat ? H : W); v++) for (let u = 0, n = flat ? W : H; u < n; u++) {
			const at = (i, j) => (flat ? [i, v + j] : [v + j, i]), on = (i, j) => has(...at(i, j)), key = (i, j) => { const [x, y] = at(i, j); return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; };
			if (!on(u, 0) || on(u - 1, 0)) continue; let e = u; while (on(e + 1, 0)) e++; if (e - u + 1 <= most) { u = e; continue; }
			// the part that moves lies inside the run, off its ends, and nothing joins the river there
			const tries = []; for (let len = 3; len <= 5; len++) for (let a = u + 2; a + len - 1 <= e - 2; a++) for (const j of [-1, 1]) tries.push([rng() + Math.abs(a + len / 2 - (u + e) / 2) / n, a, a + len - 1, j]); tries.sort((p, q) => p[0] - q[0]);
			for (const [, a, b, j] of tries) {
				let ok = true; for (let i = a; i <= b && ok; i++) { const k = key(i, j); if (k < 0 || !free(k) || on(i, j) || on(i, 2 * j) || (i > a && i < b && on(i, -j))) ok = false; } if (!ok || on(a - 1, j) || on(b + 1, j)) continue;
				for (let i = a; i <= b; i++) out.add(key(i, j)); for (let i = a + 1; i < b; i++) out.delete(key(i, 0)); bent++; break;
			}
			u = e;
		}
		if (!bent) break;
	}
	return out;
}

/**
 * Rivers that wind (S752, 2026-12-25). On the originals (20 of the 28, and 96 of 127) 41 percent of the river tiles lie in straight runs of four and more and 29 on a slant, steps of one and two; there are no right angles between
 * longer legs and the way turns back three times to 100 tiles; 26 to 28 percent lie in runs of five and more, the longest seven or eight tiles (with the fourth tile in a line at 1.6 and runs of nine left alone ours had 37 and 9; riveragain.js). Ours, laid by splines and bent afterwards, had 67, 11, 2.5 angles to 100 tiles and seven turns: stairs, the plainest sign that no hand drew them.
 * Every stretch between two tiles that stay (an end, a fork, a wheel, a bridge: fixed(c)) is laid anew: the cheapest way over free ground where the fourth tile in a line and every one after it cost more, a corner after a long
 * leg too, and most of all a turn back. A stretch for which there is no way at most half as long again stays. Returns a new Set.
 */
function windRivers({ W, H, river, free, fixed = () => false, rng, third = 0.3, long = 2.6, corner = 0.6, turn = 3, rough = 0.5, hills = 1.4 }) {
	const { stretches } = require('./roadswing'), R = new Set(river), N = W * H, D = [[1, 0], [0, 1], [-1, 0], [0, -1]], near4 = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const G = 7, gw = Math.ceil(W / G) + 2, hill = Float32Array.from({ length: gw * (Math.ceil(H / G) + 2) }, () => rng()), grain = Float32Array.from({ length: N }, () => rng()), rise = c => { const x = (c % W) / G, y = ((c / W) | 0) / G, i = x | 0, j = y | 0, u = x - i, v = y - j; return (hill[j * gw + i] * (1 - u) + hill[j * gw + i + 1] * u) * (1 - v) + (hill[(j + 1) * gw + i] * (1 - u) + hill[(j + 1) * gw + i + 1] * u) * v; };
	// a stretch ends at a tile that stays as well: cut there
	const ways = []; for (const w of stretches(R, W, H)) { let from = 0; for (let i = 1; i < w.length; i++) if (i === w.length - 1 || fixed(w[i])) { if (i - from >= 4) ways.push(w.slice(from, i + 1)); from = i; } }
	for (const w of ways.map(v => [rng(), v]).sort((p, q) => p[0] - q[0]).map(v => v[1])) {
		const A = w[0], B = w[w.length - 1], mid = w.slice(1, -1); if (A === B) continue; for (const c of mid) R.delete(c);
		const xs = w.map(c => c % W), ys = w.map(c => (c / W) | 0), x0 = Math.min(...xs) - 7, x1 = Math.max(...xs) + 7, y0 = Math.min(...ys) - 7, y1 = Math.max(...ys) + 7;
		const can = c => c === B || (!R.has(c) && !fixed(c) && free(c) && !near4(c).some(q => R.has(q) && q !== A && q !== B));
		// a state: the tile, the way it was entered (4), how many in that line (1 to 4), the last side it stepped to across it (0 none, 1, 2)
		const key = (c, d, n, s) => ((c * 4 + d) * 4 + n - 1) * 3 + s, best = new Map(), prev = new Map(), heap = [], push = (v, k) => { let i = heap.push([v, k]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
		const most = 1.5 * w.length + 4, sideOf = d => (d === 0 || d === 1 ? 1 : 2); let end = -1; const visit = (v, k, from) => { if (v < (best.has(k) ? best.get(k) : Infinity)) { best.set(k, v); prev.set(k, from); push(v, k); } };
		for (let d = 0; d < 4; d++) { const x = A % W + D[d][0], y = ((A / W) | 0) + D[d][1], c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && can(c)) visit(1 + rough * grain[c] + hills * rise(c), key(c, d, 1, 0), -1); }
		while (heap.length) {
			const [v, k] = pop(); if (v > best.get(k)) continue; const s = k % 3, n = ((k / 3) | 0) % 4 + 1, d = ((k / 12) | 0) % 4, c = (k / 48) | 0; if (c === B) { end = k; break; } if (v > 2.6 * most) break; const x = c % W, y = (c / W) | 0;
			for (let e = 0; e < 4; e++) { if (e === (d + 2) % 4) continue; const u = x + D[e][0], t = y + D[e][1], q = t * W + u; if (u < 0 || t < 0 || u >= W || t >= H || u < x0 || u > x1 || t < y0 || t > y1 || !can(q)) continue;
				// along its line, or across it: across to the side it came from last is going on in a slant, to the other side a turn back
				let z = 1 + rough * grain[q] + hills * rise(q), m = 1, a = s; if (e === d) { m = Math.min(4, n + 1); z += n >= 2 ? long : third; } else { a = sideOf(d); const was = s; if (was && was !== sideOf(e)) z += turn; if (n >= 2) z += corner; }
				visit(v + z, key(q, e, m, a), k); }
		}
		const way = []; for (let k = end; k >= 0; k = prev.get(k)) { const c = (k / 48) | 0; if (c !== B) way.push(c); } const set = new Set(way);
		if (end < 0 || way.length > most || set.size !== way.length || way.some(c => { const l = near4(c).filter(q => set.has(q)); return l.length > 2; })) { for (const c of mid) R.add(c); continue; } for (const c of way) R.add(c);
	}
	return R;
}

/**
 * The rivers are seen (S752, riverhid.js, 2026-12-25): of the originals' river tiles 19 / 34 / 54 percent have scenery on them, from map to map, ours 35 / 45 / 50, and a river showed only in short pieces between the woods. The shortest covered
 * stretches are bared first, until the share is the goal. A stretch stays covered where a range or the border of a land runs (keep), and where baring it would join two pieces of ground that a hero cannot walk between without a fight.
 * showRivers({ W, H, river: Set, under(c): scenery on the tile, calm(c): open ground no stack watches, keep(c), goal: 0..1, most: longest stretch }) -> Set of the tiles to bare
 */
function showRivers({ W, H, river, under, calm, keep, goal, rng, most = 4 }) {
	const round = (c, all) => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && (all || !a || !b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const part = new Int32Array(W * H).fill(-1); let parts = 0; for (let c0 = 0; c0 < W * H; c0++) if (calm(c0) && part[c0] < 0) { const q = [c0]; part[c0] = parts; for (let h = 0; h < q.length; h++) for (const u of round(q[h], true)) if (calm(u) && part[u] < 0) { part[u] = parts; q.push(u); } parts++; }
	const seen = new Set(), runs = [], out = new Set(); let hid = 0; for (const c0 of river) { if (!under(c0)) continue; hid++; if (seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (const u of round(g[h], false)) if (river.has(u) && under(u) && !seen.has(u)) { seen.add(u); g.push(u); } runs.push([g.length + rng(), g]); }
	for (const [, g] of runs.sort((a, b) => a[0] - b[0])) {
		if (hid <= goal * river.size) break; if (g.length > most || g.some(keep)) continue;
		if (new Set(g.flatMap(c => round(c, true)).map(u => part[u]).filter(v => v >= 0)).size > 1) continue; for (const c of g) out.add(c); hid -= g.length;
		// what is bare now belongs to the ground beside it
		const at = g.flatMap(c => round(c, true)).map(u => part[u]).find(v => v >= 0); for (const c of g) part[c] = at === undefined ? parts++ : at;
	}
	return out;
}

module.exports = { showRivers, trimEnds, bendRuns, endsOf, windRivers };
