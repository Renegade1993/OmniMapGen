'use strict';
/**
 * rivershape.js - the rivers of a planned map as a maker draws them (S752, S679, 2026-10-07: "instances of these creeks running through objects and dead-ending out in the open"; two blind readers named our maps by their rivers,
 * 2026-12-26). Counted by the pixels a player sees (31 originals, 28 maps of ours): where a river's water runs out it goes on under a picture at 90 of 100 ends there, two tiles deep as a rule (a mountain 22, trees 21, a water wheel 18, a
 * lake 17, a mine 5), 2 in 100 stop in plain ground; ours stopped there at 53. A blocked tile somewhere round the end, which is what the passes before asked for, says nothing of that. And 46 of 100 river tiles of ours lay in straight
 * runs of exactly three, theirs 29, runs of eight and more 2 against 7: the cost of the fourth tile in a line (riverends.js windRivers) made stairs with steps of three.
 */
const D4 = [[1, 0], [0, 1], [-1, 0], [0, -1]];   // E, S, W, N

/** How the tiles lie in straight runs: percent of the river's tiles in upright runs of 1 to 8 and more, then in lying ones (a tile counts with the longer of its two). on: Uint8Array, cells: iterable of its tiles. */
function runShares(on, cells, W, H) {
	const h = new Float64Array(16); let n = 0;
	for (const c of cells) {
		const x = c % W; let a = 1, b = 1;
		for (let u = c + 1; u % W > x && on[u]; u++) a++; for (let u = c - 1; u >= 0 && u % W < x && on[u]; u--) a++;
		for (let u = c + W; u < W * H && on[u]; u += W) b++; for (let u = c - W; u >= 0 && on[u]; u -= W) b++;
		n++; if (b >= a) h[Math.min(8, b) - 1]++; else h[7 + Math.min(8, a)]++;
	}
	for (let i = 0; i < 16; i++) h[i] *= 100 / Math.max(1, n); return h;
}

/** Runs of three tiles and more that go side by side, two to six tiles apart, over three lines and more: a ladder where a run across joins them, a pair where none does (none on 31 originals but for one in ten maps' lying ones). */
function sideBySide(on, cells, W, H) {
	let n = 0; for (const [step, len] of [[W, H], [1, W]]) {   // upright, then lying
		const runs = []; for (const c of cells) { const i = step === W ? (c / W) | 0 : c % W, j = step === W ? c % W : (c / W) | 0; if (i > 0 && on[c - step]) continue; let e = i; for (let u = c; e + 1 < len && on[u + step]; u += step) e++; if (e - i >= 2) runs.push([j, i, e]); }
		runs.sort((a, b) => a[0] - b[0]); for (let i = 0; i < runs.length; i++) for (let k = i + 1; k < runs.length && runs[k][0] - runs[i][0] <= 6; k++) if (runs[k][0] - runs[i][0] >= 2 && Math.min(runs[i][2], runs[k][2]) - Math.max(runs[i][1], runs[k][1]) >= 2) n++;
	}
	return n;
}

/**
 * The straight runs of the rivers as long as the map's own original has them. A stretch between two of its tiles is drawn anew with another hand each time (one that likes steps, one that likes long strokes), and it stays where the shares of
 * the runs come nearer to the goal or two runs side by side go. The ends, the forks and the fixed tiles stay, and so does the river's length, within a twentieth.
 * shapeRuns({ W, H, river: Set, free(c), fixed(c), goal: [16 shares], rng, tries, shy(c) }) -> { river, cost: [before, after], pairs: [before, after] }; shy(c): how little a river is wanted there, 0 to 1 (near a road)
 */
function shapeRuns({ W, H, river, free, fixed = () => false, goal, rng, tries = 1600, shy = () => 0 }) {
	const { stretches } = require('./roadswing'), R = new Set(river), on = new Uint8Array(W * H); for (const c of R) on[c] = 1;
	const size0 = R.size, near4 = c => { const x = c % W, y = (c / W) | 0, l = []; for (const [a, b] of D4) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const read = () => { const h = runShares(on, R, W, H), p = sideBySide(on, R, W, H); let v = 0; for (let i = 0; i < 8; i++) v += Math.abs(h[i] + h[i + 8] - goal[i] - goal[i + 8]) + 0.15 * (Math.abs(h[i] - goal[i]) + Math.abs(h[i + 8] - goal[i + 8])); /* the lengths first: which way a river runs is given by its two ends */ let near = 0; for (const c of R) near += shy(c); return { v: v + 40 * near / R.size + 3000 * p / Math.max(60, R.size) + 200 * Math.max(0, Math.abs(R.size - size0) / size0 - 0.05), p }; };
	let now = read(); const first = now; if (R.size < 12) return { river: R, cost: [first.v, now.v], pairs: [first.p, now.p] };
	let ways = null; for (let t = 0; t < tries && now.v > 8; t++) {
		if (!ways) { ways = stretches(R, W, H).filter(w => w.length >= 5); if (!ways.length) break; }
		// a part of a stretch, taken by its length, between two tiles that stay
		let k = rng() * ways.reduce((s, w) => s + w.length, 0), w = ways[0]; for (const q of ways) { k -= q.length; if (k < 0) { w = q; break; } }
		const n = Math.min(w.length, 5 + ((rng() * 16) | 0)), a = (rng() * (w.length - n + 1)) | 0, part = w.slice(a, a + n), mid = part.slice(1, -1); if (mid.some(fixed) || part[0] === part[n - 1]) continue;
		for (const c of mid) { on[c] = 0; R.delete(c); }
		const way = draw(part[0], part[n - 1], n, a ? w[a - 1] : -1); let ok = !!way; if (ok) for (const c of way) { on[c] = 1; R.add(c); }
		const then = ok ? read() : null; if (ok && then.v < now.v - 1e-9) { now = then; ways = null; continue; }
		if (ok) for (const c of way) { on[c] = 0; R.delete(c); } for (const c of mid) { on[c] = 1; R.add(c); }
	}
	return { river: R, cost: [first.v, now.v], pairs: [first.p, now.p] };

	/** One way from A to B, the tiles between them; null where there is none at most half as long again. */
	function draw(A, B, n, before) {
		const steps = rng() < 0.5, keen = 1 + ((rng() * (steps ? 2 : 7)) | 0), line = steps ? 1 + 2 * rng() : 0.6 * rng(), corner = steps ? 0 : 1 + 2.5 * rng(), back = 2.5, rough = 1.2 * rng(), grain = new Map(), most = 1.5 * n + 3;
		const xs = part2(A, B, n), can = c => c === B || (!on[c] && !fixed(c) && free(c) && !near4(c).some(q => on[q] && q !== A && q !== B));
		// a state: the tile, the way it was entered, how many in that line (1 to 8), the last side it stepped to across it
		const key = (c, d, m, s) => ((c * 4 + d) * 8 + m - 1) * 3 + s, best = new Map(), prev = new Map(), heap = [], push = (v, q) => { let i = heap.push([v, q]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
		const pop = () => { const top = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
		const g = c => { let v = grain.get(c); if (v === undefined) grain.set(c, v = rough * rng() + 2 * shy(c)); return v; }, side = d => (d < 2 ? 1 : 2), visit = (v, q, from) => { if (v < (best.has(q) ? best.get(q) : Infinity)) { best.set(q, v); prev.set(q, from); push(v, q); } };
		const d0 = before < 0 ? -1 : D4.findIndex(([a, b]) => before + b * W + a === A); let end = -1, pops = 0;
		for (let d = 0; d < 4; d++) { if (d0 >= 0 && d === (d0 + 2) % 4) continue; const x = A % W + D4[d][0], y = ((A / W) | 0) + D4[d][1], c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && can(c)) visit(1 + g(c), key(c, d, d === d0 ? 2 : 1, 0), -1); }
		while (heap.length && pops++ < 6000) {
			const [v, q] = pop(); if (v > best.get(q)) continue; const s = q % 3, m = ((q / 3) | 0) % 8 + 1, d = ((q / 24) | 0) % 4, c = (q / 96) | 0; if (c === B) { end = q; break; } const x = c % W, y = (c / W) | 0;
			for (let e = 0; e < 4; e++) { if (e === (d + 2) % 4) continue; const u = x + D4[e][0], t = y + D4[e][1], c2 = t * W + u; if (u < xs[0] || u > xs[1] || t < xs[2] || t > xs[3] || !can(c2)) continue;
				let z = 1 + g(c2), m2 = 1, a = s; if (e === d) { m2 = Math.min(8, m + 1); if (m2 > keen) z += line; } else { a = side(d); if (s && s !== side(e)) z += back; if (m < keen) z += corner; } visit(v + z, key(c2, e, m2, a), q); }
		}
		if (end < 0) return null; const out = []; for (let q = end; q >= 0; q = prev.get(q)) { const c = (q / 96) | 0; if (c !== B) out.push(c); } const set = new Set(out); if (out.length > most || set.size !== out.length || !out.length) return null;
		// no tile of it beside two others that do not follow each other
		const all = [A, ...out.reverse(), B], at = new Map(all.map((c, i) => [c, i])); for (const c of out) if (near4(c).some(q => at.has(q) && Math.abs(at.get(q) - at.get(c)) > 1)) return null; return out;
	}
	function part2(A, B, n) { const m = 3 + (n >> 2), x = [A % W, B % W], y = [(A / W) | 0, (B / W) | 0]; return [Math.max(0, Math.min(...x) - m), Math.min(W - 1, Math.max(...x) + m), Math.max(0, Math.min(...y) - m), Math.min(H - 1, Math.max(...y) + m)]; }
}

/**
 * Every end of a river lies under a picture. An end whose water is seen to the tile's edge runs on, over free ground, to the nearest tile where a picture covers it, and one tile further where that one is covered too; or it goes back to the
 * last tile that is covered, or to the fork it left. What is shorter is done, the longer way where the rivers have lost or gained too much by then.
 * hideEnds({ W, H, river: Set, under(c, side), free(c), done(c), rng, reach }) -> { river, on, back, gone, left }
 *   drop  a river of so many tiles and fewer that can end nowhere goes whole
 *   under(c, side)  how much of the water a picture covers in the last quarter of tile c on that side (0 E, 1 S, 2 W, 3 N): 0 to 1; side -1: in the middle of the tile
 *   free(c)   the river may run here;  done(c)  an end that is right as it is (the sea, the map's edge, a water wheel's pool);  out(c, side)  that side leads off the map or into the sea;  bar(c)  no river ends here (at no mountain and no lake, or near a road: the player, 2026-12-26, "terminates on the road dead-end style")
 */
function hideEnds({ W, H, river, under, free, done = () => false, rng, reach = 9, least = 4, drop = 14, bar = () => false, out: leaves = () => false, shy = () => 0 }) {
	const R = new Set(river), near4 = c => { const x = c % W, y = (c / W) | 0, l = []; D4.forEach(([a, b], d) => { if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push([(y + b) * W + x + a, d]); }); return l; }, sides = c => near4(c).filter(([q]) => R.has(q)), out = { on: 0, back: 0, gone: 0, left: 0 }, first = R.size, COVER = 0.6;
	// the side the water leaves an end by: across from its one neighbor
	const wayOut = c => { const l = sides(c); return l.length === 1 ? (l[0][1] + 2) % 4 : -2; }, good = (c, d) => leaves(c, d) || (under(c, d) >= COVER && !bar(c)), hidden = c => { const d = wayOut(c); return d === -2 ? sides(c).length > 1 : good(c, d); };
	// what finds nothing within reach looks twice as far
	for (const lim of [reach, 2 * reach]) for (let round = 0, given = new Set(); round < 5; round++) {
		const ends = [...R].filter(c => sides(c).length <= 1 && !done(c) && !given.has(c) && !hidden(c)).map(c => [rng(), c]).sort((a, b) => a[0] - b[0]).map(v => v[1]); if (!ends.length) break;
		for (const e of ends) {
			if (!R.has(e) || sides(e).length > 1 || hidden(e)) continue;
			// back: the tiles up to one that is hidden as an end, or up to the fork
			const arm = [e]; let from = -1, stop = null; for (let c = e; ;) { const l = sides(c).filter(([q]) => q !== from); if (l.length !== 1) { stop = l.length ? 'fork' : 'all'; break; } const q = l[0][0]; if (sides(q).length > 2) { stop = 'fork'; break; } if (done(q)) { stop = 'end'; break; } arm.push(q); from = c; c = q; const r = sides(c).filter(([u]) => u !== from); if (r.length === 1 && good(c, (r[0][1] + 2) % 4)) { stop = 'under'; break; } }
			const cuts = stop === 'under' ? arm.slice(0, -1) : stop === 'fork' ? arm.slice() : null, whole = stop === 'all' && arm.length <= (lim > reach ? drop : least + 2) ? arm.slice() : null;
			// on: the cheapest way over free ground to a tile whose far side is covered; not beside another part of the river
			const own = new Set(arm.slice(0, 7)), l0 = sides(e), d0 = l0.length ? (l0[0][1] + 2) % 4 : -1, far = c => { let v = 9; const x = c % W, y = (c / W) | 0; for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) { const u = x + a, t = y + b; if (u >= 0 && t >= 0 && u < W && t < H && R.has(t * W + u) && !own.has(t * W + u)) v = Math.min(v, Math.max(Math.abs(a), Math.abs(b))); } return v; };
			const best = new Map([[e * 4 + Math.max(0, d0), 0]]), prev = new Map(), layers = [[[0, e, d0]]]; let hit = null;
			for (let k = 0; k <= lim * 4 && !hit; k++) for (const [v, c, d] of (layers[k] || [])) {
				if (d >= 0 && v > (best.get(c * 4 + d) ?? Infinity)) continue; if (c !== e && good(c, d)) { hit = [v, c, d]; break; }
				for (const [q, g] of near4(c)) { if ((d >= 0 && g === (d + 2) % 4) || R.has(q) || !free(q) || near4(q).some(([u]) => u !== c && R.has(u))) continue; const f = far(q), z = v + 1 + (d >= 0 && g !== d ? 0.25 : 0) + (f <= 2 ? 3 : f <= 4 ? 1 : 0) + 1.5 * shy(q), s = q * 4 + g; if (z > lim || z >= (best.has(s) ? best.get(s) : Infinity)) continue; best.set(s, z); prev.set(s, c * 4 + Math.max(0, d)); const i = Math.floor(z * 4); (layers[i] || (layers[i] = [])).push([z, q, g]); }
			}
			const on = []; if (hit) { let s = hit[1] * 4 + hit[2]; while (((s / 4) | 0) !== e) { on.push((s / 4) | 0); s = prev.get(s); } on.reverse(); const t = new Set(on); if (t.size !== on.length || on.some((c, i) => near4(c).some(([q]) => t.has(q) && Math.abs(on.indexOf(q) - i) > 1))) on.length = 0; }
			const drift = (R.size - first) / Math.max(20, first), a = on.length ? on.length + 40 * Math.max(0, drift) : Infinity, b = cuts ? cuts.length + 40 * Math.max(0, -drift) + (cuts.length > 12 ? 6 : 0) : Infinity;
			if (a <= b && a < Infinity) { for (const c of on) R.add(c); out.on += on.length; // and one tile deeper, where the picture goes on
				const c = on[on.length - 1], d = hit[2], q = c + D4[d][1] * W + D4[d][0], x = c % W + D4[d][0], y = ((c / W) | 0) + D4[d][1]; if (x >= 0 && y >= 0 && x < W && y < H && free(q) && !R.has(q) && under(q, -1) >= COVER && under(q, d) >= COVER && !bar(q) && !near4(q).some(([u]) => u !== c && R.has(u))) { R.add(q); out.on++; }
			} else if (b < Infinity) { for (const c of cuts) R.delete(c); out.back += cuts.length; } else if (whole) { for (const c of whole) R.delete(c); out.gone += whole.length; } else given.add(e);
		}
	}
	// what is left of a river after that is a river still
	const met = new Set(); for (const c0 of [...R]) { if (met.has(c0)) continue; const g = [c0]; met.add(c0); for (let h = 0; h < g.length; h++) for (const [u] of near4(g[h])) if (R.has(u) && !met.has(u)) { met.add(u); g.push(u); } if (g.length < least && !g.some(done)) { for (const c of g) R.delete(c); out.gone += g.length; } }
	out.left = [...R].filter(c => sides(c).length <= 1 && !done(c) && !hidden(c)).length; return { river: R, ...out };
}

/**
 * Short bits of river between two pictures (S780, S752). Our rivers run more under the woods than the originals' and came out of them in bits of one to three tiles: 7.4 to 100 seen river tiles on 14 planned maps, 4.1 on 94 originals
 * (smk/seenbits.js; characters.json `stubs`, a number to each original). The shortest go first, down to the number asked for, and with them what is left of a river nobody sees; its new ends are hideEnds' to look after.
 * What cannot go without an end left in the open stays, found by halves: with all of a map's bits in one try, one bad end had kept 48 of them.
 * noStubs({ W, H, river: Set, seen(c), keep(c), goal, least, rng, fits(river) }) -> { river, off, stubs: [before, after] }; seen(c): most of the tile's water shows; keep(c): the tile has to stay (a mill's own river); goal: bits to 100 seen tiles;
 *   fits(river)  the river with its new ends mended, or null where that cannot be done
 */
function noStubs({ W, H, river, seen, keep = () => false, goal, least = 3, rng, fits = r => r }) {
	let R = new Set(river); const near4 = (c, S) => { const x = c % W, y = (c / W) | 0; return D4.map(([a, b]) => [x + a, y + b]).filter(([u, v]) => u >= 0 && v >= 0 && u < W && v < H).map(([u, v]) => v * W + u).filter(q => S.has(q)); };
	// a stretch goes on over one covered tile: a tree over a river does not cut it in two
	const eye = new Set([...R].filter(seen)), met = new Set(), bits = []; for (const c0 of eye) { if (met.has(c0)) continue; const g = [c0]; met.add(c0); for (let h = 0; h < g.length; h++) for (const q of near4(g[h], R)) for (const u of eye.has(q) ? [q] : near4(q, R)) if (eye.has(u) && !met.has(u)) { met.add(u); g.push(u); } bits.push(g); }
	const short = bits.filter(g => g.length <= least), over = short.length - Math.round(goal * eye.size / 100), out = { stubs: [short.length, short.length] };
	const cut = list => {
		if (!list.length) return; const N = new Set(R); for (const g of list) for (const c of g) N.delete(c);
		const done = new Set(); for (const c0 of [...N]) { if (done.has(c0)) continue; const g = [c0]; done.add(c0); for (let h = 0; h < g.length; h++) for (const q of near4(g[h], N)) if (!done.has(q)) { done.add(q); g.push(q); } if (!g.some(c => eye.has(c) || keep(c))) for (const c of g) N.delete(c); }
		const m = fits(N); if (m) { R = new Set(m); out.stubs[1] -= list.length; } else if (list.length > 1) { const k = list.length >> 1; cut(list.slice(0, k)); cut(list.slice(k)); } };
	cut(short.filter(g => !g.some(keep)).map(g => [g.length + rng(), g]).sort((a, b) => a[0] - b[0]).map(v => v[1]).slice(0, Math.max(0, over)));
	return { river: R, off: river.size - R.size, ...out };
}

/**
 * Every water wheel has its river, and it begins at the wheel's pool (S058, S614, the player 2026-11-28 on a river that ended a tile short of one: "incorrect river start"). A wheel at whose pool a stack or a road stood when the rivers were laid had
 * its river beside the building, and the trimming of a planned map's rivers took that for a river that leads nowhere (test/wheel-river-start.test.js, 108x108, seed 3: two wheels of four dry). From the pool the shortest way to another river, or to
 * a tile five steps off and more where a picture covers the river's end; beside a road only on its first two tiles.
 * feedWheels({ W, H, river: Set, pools: [[c, ..]], under, free(c), near(c), rng }) -> { river, fed, dry }; pools: the tiles of a wheel's pool, the one a hero enters first; near(c): 3 on or beside a road
 */
function feedWheels({ W, H, river, pools, under, free, near = () => 0, rng, least = 5, reach = 20 }) {
	const R = new Set(river), out = { fed: 0, dry: 0 }, near4 = c => { const x = c % W, y = (c / W) | 0, l = []; D4.forEach(([a, b], d) => { if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push([(y + b) * W + x + a, d]); }); return l; };
	for (const pool of pools) {
		// water in the pool alone, or a tile or two beyond, is no river: it is laid anew, and stays where there is no way (108x108, seed 649725935: a road beside the mill had taken the rest)
		if (!pool.length) continue; const rest = pool.filter(c => R.has(c)); { const met = new Set(rest); for (let h = 0; h < rest.length && rest.length < least; h++) for (const [u] of near4(rest[h])) if (R.has(u) && !met.has(u)) { met.add(u); rest.push(u); } } if (rest.length >= least) continue; for (const c of rest) R.delete(c); const dry = () => { out.dry++; for (const c of rest) R.add(c); };
		const own = new Set(pool), best = new Map(), prev = new Map(), layers = [[]], grain = new Map(), g = c => { let v = grain.get(c); if (v === undefined) grain.set(c, v = 0.8 * rng()); return v; }; let hit = null;
		// a state: the tile and the side it was entered by; with it the number of steps
		pool.forEach((c, i) => { const s = c * 4 + 3, z = 0.6 * i + (near(c) === 3 ? 6 : 0); best.set(s, z); const k = Math.floor(2 * z); (layers[k] || (layers[k] = [])).push([z, c, -1, 0]); });
		for (let k = 0; k < layers.length && !hit; k++) for (const [v, c, d, n] of layers[k] || []) {
			if (v > best.get(c * 4 + (d < 0 ? 3 : d))) continue; if (d >= 0 && (R.has(c) || near4(c).some(([u]) => R.has(u)) || (n >= least && under(c, d) >= 0.6))) { hit = [c, d]; break; }
			for (const [q, e] of near4(c)) { if ((d >= 0 && e === (d + 2) % 4) || own.has(q) || n >= reach) continue; const joins = R.has(q); if (!joins && (!free(q) || (near(q) === 3 && n >= 2))) continue;
				const z = v + 1 + g(q) + (d >= 0 && e !== d ? 0.2 : 0) + (near(q) === 3 ? 8 : near(q) === 2 ? 9 : 0) /* two tiles off a road it ran along it for five, R20 */, s = q * 4 + e; if (z >= (best.has(s) ? best.get(s) : Infinity)) continue; best.set(s, z); prev.set(s, c * 4 + (d < 0 ? 3 : d)); const i = Math.floor(2 * z); (layers[i] || (layers[i] = [])).push([z, q, e, n + 1]); }
		}
		if (!hit) { dry(); continue; } const way = []; for (let s = hit[0] * 4 + hit[1]; s !== undefined; s = prev.get(s)) way.push((s / 4) | 0); if (new Set(way).size !== way.length) { dry(); continue; } for (const c of way) R.add(c); out.fed++;
	}
	return { river: R, ...out };
}

/**
 * How much of a tile's water the pictures cover: { under(c, side) } as hideEnds asks it. objects: those of one level that stand still; pixels(template): [[dx, dy, rows], ..], a picture's opaque pixels by tile from its foot, 32 rows of 32 bits each
 * (content.js artPix, the pictures the scenery is laid by).
 */
function coverOf({ W, H, objects, pixels }) {
	const rows = new Map();
	for (const o of objects) { if (!o.template || !o.template.mask) continue; for (const [a, b, r] of pixels(o.template)) { const x = o.x + a, y = o.y + b; if (x < 0 || y < 0 || x >= W || y >= H) continue; const c = y * W + x; let q = rows.get(c); if (!q) rows.set(c, q = new Uint32Array(32)); for (let i = 0; i < 32; i++) q[i] |= r[i]; } }
	// the water leaves a tile through its pixels 10 to 21, whatever the picture of the river
	const share = (c, x0, x1, y0, y1) => { const q = rows.get(c); if (!q) return 0; let n = 0; for (let y = y0; y <= y1; y++) for (let x = x0, v = q[y]; x <= x1; x++) if ((v >>> x) & 1) n++; return n / ((x1 - x0 + 1) * (y1 - y0 + 1)); };
	return { under: (c, side) => (side < 0 ? share(c, 10, 21, 10, 21) : side === 0 ? share(c, 24, 31, 10, 21) : side === 1 ? share(c, 10, 21, 24, 31) : side === 2 ? share(c, 0, 7, 10, 21) : share(c, 10, 21, 0, 7)) };
}

/**
 * Rivers keep off the roads (S345, S449, the player 2026-11-21: "IT CAN CROSS, BUT RUNNING UNDER IT, ACTUALLY UNDER IT AND PARALLEL WITH IT SHOULD NEVER HAPPEN"; and 2026-12-26, on a planned map, where the roads were laid anew over finished
 * rivers: "a river running paralllel with multiple roads, and then one that terminates on the road dead-end style"). The roads stay. A crossing that is right stays: one river tile on the road, the river straight through it and the road
 * straight across, and nothing else of the river touches the road, not with a corner either. Every other river tile on a road or beside one goes, and so does a straight run of four and more that has a road one to three tiles off all along; what
 * they joined is joined again by a way that keeps three tiles off every road and crosses one only so, two tiles straight on either side of it.
 * clearOfRoads({ W, H, river: Set, road(c), free(c), fixed(c), rng }) -> { river, off, joined, open, crossings, still, near }; open: joints for which there was no such way (their ends are looked after by hideEnds)
 */
function clearOfRoads({ W, H, river, road, free, fixed = () => false, rng }) {
	const N = W * H, R = new Set(river), at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), go = (c, d, k = 1) => at(c % W + k * D4[d][0], ((c / W) | 0) + k * D4[d][1]), near4 = c => [0, 1, 2, 3].map(d => go(c, d)).filter(q => q >= 0), isRoad = c => c >= 0 && !!road(c);
	const by = new Uint8Array(N); for (let c = 0; c < N; c++) if (isRoad(c)) for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const q = at(c % W + a, ((c / W) | 0) + b), m = 4 - Math.max(Math.abs(a), Math.abs(b)); if (q >= 0 && m > by[q]) by[q] = m; }   // 4 on a road, 3 beside one, then 2 and 1
	const right = c => { for (const d of [0, 1]) if (R.has(go(c, d)) && R.has(go(c, d + 2)) && !R.has(go(c, 1 - d)) && !R.has(go(c, 3 - d)) && !isRoad(go(c, d)) && !isRoad(go(c, d + 2)) && isRoad(go(c, 1 - d)) && isRoad(go(c, 3 - d)) && [d, d + 2].every(e => ![1 - d, 3 - d].some(f => isRoad(go(go(c, e), f))))) return d; return -1; };
	const cross = new Set(), doors = new Set(); for (const c of R) if (isRoad(c)) { const d = right(c); if (d >= 0) { cross.add(c); doors.add(go(c, d)); doors.add(go(c, d + 2)); } }
	/** the tiles of straight runs of four and more with a road one to three tiles off, on one side, beside every one of four in a row */
	const along = () => { const bad = new Set(); for (const c of R) for (const d of [0, 1]) { const l = [c]; for (let k = 1; k < 4; k++) { const q = go(l[k - 1], d); if (q < 0 || !R.has(q)) break; l.push(q); } if (l.length === 4) for (const e of [(d + 1) % 4, (d + 3) % 4]) for (const k of [1, 2, 3]) if (l.every(q => isRoad(go(q, e, k)))) for (const q of l) bad.add(q); } return bad; };
	const beside = along(), off = new Set([...R].filter(c => (by[c] === 4 && !cross.has(c)) || (by[c] === 3 && !doors.has(c) && !fixed(c)) || (beside.has(c) && !fixed(c)))), out = { off: off.size, joined: 0, open: 0 }, seen = new Set(), joints = [];
	for (const c0 of off) { if (seen.has(c0)) continue; const g = [c0], ends = new Set(); seen.add(c0); for (let h = 0; h < g.length; h++) for (const q of near4(g[h])) { if (!R.has(q)) continue; if (off.has(q)) { if (!seen.has(q)) { seen.add(q); g.push(q); } } else ends.add(q); } if (ends.size > 1) joints.push([...ends]); }
	for (const c of off) R.delete(c);
	const plain = c => c >= 0 && by[c] < 2 && !R.has(c) && free(c);
	/** across a road from p to the sixth tile that way: the road lies straight over the middle one of the five between and beside none of the others */
	const over = (p, d, own, next) => { const a2 = go(p, d), a = go(p, d, 2), m = go(p, d, 3), b = go(p, d, 4), b2 = go(p, d, 5), e = go(p, d, 6), s = (d + 1) % 4, t = (d + 3) % 4; if (e < 0 || !isRoad(m) || [a2, a, b, b2].some(q => isRoad(q) || !free(q)) || [a2, a, m, b, b2].some(q => R.has(q) && !own.has(q) && !next.has(q))) return null; for (const q of [a, b]) if (isRoad(go(q, s)) || isRoad(go(q, t))) return null; if (!isRoad(go(m, s)) || !isRoad(go(m, t)) || fixed(m)) return null; return [a2, a, m, b, b2]; };
	/** the last tiles of the river before c, c first: up to eight, not past a fork, a crossing or a tile that stays */
	const armOf = c => { const l = [c]; for (let from = -1; l.length < 8;) { const q = near4(l[l.length - 1]).filter(u => R.has(u) && u !== from); if (q.length !== 1 || (l.length > 1 && near4(l[l.length - 1]).filter(u => R.has(u)).length > 2) || cross.has(q[0]) || fixed(q[0]) || near4(q[0]).filter(u => R.has(u)).length > 2) break; from = l[l.length - 1]; l.push(q[0]); } return l; };
	const one = (a, b) => { const q = [a], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of near4(q[h])) if (R.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met.has(b); };
	for (const l of joints) for (const other of l.slice(1)) {
		const first = l[0]; if (!R.has(first) || !R.has(other)) { out.open++; continue; } if (one(first, other)) continue;   // still one river by another way, or by a joint made just now
		// from any tile of the one arm to any of the other: a river that comes at right angles to a road has to turn off, or to go straight over it, some tiles before it. What hangs over then goes
		const A = armOf(first), B = armOf(other), atA = new Map(A.map((c, k) => [c, k])), atB = new Map(B.map((c, k) => [c, k])), grain = new Map(), g = c => { let v = grain.get(c); if (v === undefined) grain.set(c, v = 0.9 * rng()); return v; };
		const far = Math.abs(first % W - other % W) + Math.abs(((first / W) | 0) - ((other / W) | 0)), most = 3 * far + 30, best = new Map(), prev = new Map(), layers = [], put = (z, q) => { const i = Math.floor(2 * z); (layers[i] || (layers[i] = [])).push([z, q]); }, clear = (c, from) => !near4(c).some(u => u !== from && R.has(u) && !atA.has(u) && !atB.has(u));
		for (const [c, k] of atA) { best.set(c, 0.8 * k); put(0.8 * k, c); } let hit = -1;
		for (let k = 0; k < layers.length && hit < 0 && k <= 2 * most; k++) for (const [v, c] of layers[k] || []) {
			if (v > best.get(c)) continue; if (atB.has(c)) { hit = c; break; }
			const visit = (q, z, way) => { if (z > most || z >= (best.has(q) ? best.get(q) : Infinity)) return; best.set(q, z); prev.set(q, [c, way]); put(z, q); };
			for (let d = 0; d < 4; d++) {
				const q = go(c, d); if (q < 0 || atA.has(q)) continue; if (atB.has(q)) { visit(q, v + 1 + 0.8 * atB.get(q), []); continue; } if (plain(q) && clear(q, c)) visit(q, v + 1 + g(q) + (by[q] === 1 ? 0.8 : 0), []);
				else if (by[q] >= 2) { const w = over(c, d, atA, atB); if (w) { const e = go(c, d, 6); if (atB.has(e)) visit(e, v + 11 + 0.8 * atB.get(e), w); else if (plain(e) && clear(e, w[4]) && w.every((u, n) => clear(u, n ? w[n - 1] : c))) visit(e, v + 11, w); } }
			}
		}
		if (hit < 0) { out.open++; continue; } const way = [hit]; let bridge = []; for (let c = hit; prev.has(c);) { const [p, w] = prev.get(c); for (const u of w.slice().reverse()) way.push(u); if (w.length) bridge.push(w[2]); way.push(p); c = p; }
		// the way with what stays of the two arms: every tile follows the one before it and touches no other, else the river stays apart
		const from = atA.get(way[way.length - 1]), to = atB.get(hit), drop = [...A.slice(0, from), ...B.slice(0, to)], was = [...R], set = new Set(way); for (const c of drop) R.delete(c); for (const c of way) R.add(c);
		if (set.size !== way.length || way.slice(1, -1).some(c => near4(c).filter(u => R.has(u)).length !== 2)) { R.clear(); for (const c of was) R.add(c); out.open++; continue; } for (const c of bridge) cross.add(c); out.joined++;
	}
	const still = new Set(cross); for (const c of cross) for (let d = 0; d < 4; d++) for (let k = 1; k < 4 && R.has(go(c, d, k)); k++) still.add(go(c, d, k));
	// near(c): 3 on or beside a road, 2 and 1 the next two rows; still: the crossings and the three tiles on either side of them, which no later step moves
	return { river: R, ...out, crossings: cross.size, still, near: c => Math.min(3, by[c]) };
}

/**
 * The river tiles the roads cost are laid elsewhere, so that a map keeps as much river as its original has: new rivers of 8 to 26 tiles (theirs are 8 / 16 / 25 long) from one piece of scenery to another, three tiles off every road and every
 * other river. moreRivers({ W, H, river: Set, want, free(c), near(c), wood(c), rng }) -> { river, laid }; near(c): 0 three tiles and more off a road; wood(c): scenery whose picture will lie over an end
 */
function moreRivers({ W, H, river, want, free, near = () => 0, wood, rng }) {
	const N = W * H, R = new Set(river), at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), near4 = c => D4.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b)).filter(q => q >= 0), by = new Uint8Array(N); let laid = 0;
	const mark = c => { for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const q = at(c % W + a, ((c / W) | 0) + b); if (q >= 0) by[q] = 1; } }; for (const c of R) mark(c);
	const ok = c => !by[c] && !near(c) && free(c), deep = []; for (let c = 0; c < N; c++) if (wood(c) && ok(c) && near4(c).filter(wood).length >= 3) deep.push(c); const isDeep = new Uint8Array(N); for (const c of deep) isDeep[c] = 1;
	for (let t = 0; t < 60 && deep.length && want - R.size >= 7; t++) {
		const s = deep[(rng() * deep.length) | 0]; if (!ok(s)) continue; const long = Math.min(want - R.size + 3, 8 + 18 * rng()), step = 6, gw = Math.ceil(W / step) + 2, hill = Float32Array.from({ length: gw * (Math.ceil(H / step) + 2) }, () => rng()), cost = c => 1 + 1.6 * hill[(((c / W) | 0) / step | 0) * gw + ((c % W) / step | 0)] + 0.7 * rng();
		const best = new Map([[s, 0]]), prev = new Map(), n = new Map([[s, 1]]), layers = [[[0, s]]]; let hit = -1;
		for (let k = 0; k < layers.length && hit < 0; k++) for (const [v, c] of layers[k] || []) {
			if (v > best.get(c)) continue; if (n.get(c) >= long && isDeep[c]) { hit = c; break; } if (n.get(c) > 1.6 * long + 4) continue;
			for (const q of near4(c)) { if (!ok(q)) continue; const z = v + cost(q); if (z >= (best.has(q) ? best.get(q) : Infinity)) continue; best.set(q, z); prev.set(q, c); n.set(q, n.get(c) + 1); const i = Math.floor(2 * z); (layers[i] || (layers[i] = [])).push([z, q]); }
		}
		if (hit < 0) continue; const way = []; for (let c = hit; c !== undefined; c = prev.get(c)) way.push(c); const set = new Set(way); if (way.some((c, i) => near4(c).some(q => set.has(q) && Math.abs(way.indexOf(q) - i) > 1))) continue; for (const c of way) R.add(c); for (const c of way) mark(c); laid++;
	}
	return { river: R, laid };
}

/**
 * A river that runs from one kind of water into another (blue, ice, lava, by the ground) keeps its longest stretch of one kind; where the other has a mill the two are parted at the line between the grounds instead (S824).
 * oneKind({ W, H, river: Set, kind(c), turn(c): at that line, keep(c): a mill's tile }) -> [tiles to take up]
 */
function oneKind({ W, H, river, kind, turn, keep }) {
	const near8 = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H && river.has(c + b * W + a)) l.push(c + b * W + a); return l; }, off = [], seen = new Set();
	const flood = (s, met, same) => { const q = [s]; met.add(s); for (let h = 0; h < q.length; h++) for (const u of near8(q[h])) if (!met.has(u) && (!same || kind(u) === kind(s))) { met.add(u); q.push(u); } return q; };
	for (const s of river) { if (seen.has(s)) continue; const all = flood(s, seen, false); if (all.every(c => kind(c) === kind(s))) continue; const met = new Set(), runs = []; for (const c of all) if (!met.has(c)) runs.push(flood(c, met, true)); runs.sort((a, b) => b.some(keep) - a.some(keep) || b.length - a.length);
		runs.forEach((l, k) => { if (k && !l.some(keep)) off.push(...l); else if (runs.some((q, j) => j !== k && (!j || q.some(keep)))) off.push(...l.filter(c => turn(c) && !keep(c))); }); }
	return off;
}

module.exports = { oneKind, runShares, sideBySide, clearOfRoads, moreRivers, shapeRuns, hideEnds, noStubs, feedWheels, coverOf };
