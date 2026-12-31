'use strict';

/**
 * Roads that swing (S752, S730, 2026-12-25). Read on the 21 originals of the type that have roads: a right angle between two straight legs of four tiles and more comes 0.84 times to 100 road tiles (0 to 1.8), on ours 3.4 on planned
 * maps, 3.3 on Golems Aplenty, 3.0 on Headquarters; 59 percent of their road lies in straight runs of four and more, ours 72 to 76. Theirs cut a corner in a slant and bend on a long stretch.
 *
 * Only the road moves, over open ground or through scenery that may go (soft): there only where everything round the tiles it opens is one ground already (region(c), the ground walked without a fight), so no way is opened or shut by it. A tile that has to keep its road stays (fixed: a gate, a door the road passes, a stack's ring, a junction).
 *
 * swing({ W, H, cells, open(c), fixed(c), rng }) -> { cells: Set, corners, bends, from: Map(new tile -> the old tile it comes from), before, after } (before, after: right angles between two legs of four tiles and more)
 */
function swing({ W, H, cells, open, fixed, rng, soft = () => false, region = () => -1, legs = 4, most = 7 }) {
	const R = new Set(cells), from = new Map(), D = [[1, 0], [-1, 0], [0, 1], [0, -1]], at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x), is = (x, y) => { const c = at(x, y); return c >= 0 && R.has(c); };
	const sides = c => { const x = c % W, y = (c / W) | 0; return D.filter(([a, b]) => is(x + a, y + b)); }, leg = (c, a, b) => { let n = 0, x = c % W, y = (c / W) | 0; while (is(x + a, y + b)) { x += a; y += b; n++; } return n; };
	// a tile beside road that is not its neighbor on the way would make the road two tiles wide
	const lone = (c, own) => { const x = c % W, y = (c / W) | 0; return D.every(([a, b]) => { const q = at(x + a, y + b); return q < 0 || !R.has(q) || own.has(q); }); };
	const square = own => { for (const c of own) for (const [a, b] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) { const x = c % W + a, y = ((c / W) | 0) + b; if ([[0, 0], [1, 0], [0, 1], [1, 1]].every(([i, j]) => is(x + i, y + j) || own.has(at(x + i, y + j)))) return true; } return false; };
	const oneGround = (through, off) => { if (!through.length) return true; if (through.length > 6) return false; const ids = new Set(); for (const c of [...through, ...off]) { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = at(x + a, y + b); if (q >= 0 && region(q) >= 0) ids.add(region(q)); } } return ids.size <= 1; };
	const corners = () => [...R].filter(c => { const s = sides(c); return s.length === 2 && s[0][0] * s[1][0] + s[0][1] * s[1][1] === 0 && s.every(([a, b]) => leg(c, a, b) >= legs - 1); });
	/** Takes the tiles `off` out and lays `on` in their place where every one of them may go. */
	const move = (off, on) => {
		if (off.some(c => fixed(c) || sides(c).length !== 2)) return false; const own = new Set([...off, ...on]), fresh = on.filter(c => !R.has(c)); for (const c of off) R.delete(c);
		const ends = new Set(on); for (const c of on) for (const [a, b] of D) { const q = at(c % W + a, ((c / W) | 0) + b); if (R.has(q)) ends.add(q); }
		const ok = fresh.every(c => c >= 0 && (open(c) || soft(c)) && lone(c, ends)) && oneGround(fresh.filter(c => !open(c)), off) && !square(new Set(on)); if (!ok) { for (const c of off) R.add(c); return false; }
		for (const c of on) { if (!R.has(c) && !from.has(c)) from.set(c, off[Math.min(off.length - 1, Math.floor(on.indexOf(c) * off.length / on.length))]); R.add(c); } return own.size > 0;
	};
	/** The steps of a slant from p to q (both stay): ones and twos by turns, so that it is no ruler line. */
	const slant = (p, q) => { let x = p % W, y = (p / W) | 0; const X = q % W, Y = (q / W) | 0, sx = Math.sign(X - x), sy = Math.sign(Y - y), out = []; let flat = rng() < 0.5; while (x !== X || y !== Y) { const dx = Math.abs(X - x), dy = Math.abs(Y - y); let n = rng() < 0.7 ? 1 : 2; if (dx > 2 * dy + 1) { flat = true; n = 2; } else if (dy > 2 * dx + 1) { flat = false; n = 2; } if (flat && !dx) flat = false; if (!flat && !dy) flat = true;
		for (; n > 0 && (flat ? x !== X : y !== Y); n--) { if (flat) x += sx; else y += sy; out.push(at(x, y)); } flat = !flat; } return out.slice(0, -1); };
	const before = corners().length; let cut = 0, bends = 0;
	for (let round = 0; round < 4; round++) {
		let done = 0; for (const c of corners().map(q => [rng(), q]).sort((a, b) => a[0] - b[0]).map(v => v[1])) {
			const s = sides(c); if (s.length !== 2) continue; const [p, q] = s, x = c % W, y = (c / W) | 0, a = Math.min(most, leg(c, ...p)), b = Math.min(most, leg(c, ...q)); let laid = false;
			// the longest slant that fits, seldom an even one
			for (let k = Math.min(a, b); k >= 2 && !laid; k--) for (const [m, n] of rng() < 0.5 ? [[k, Math.min(b, k + 1)], [k, k]] : [[Math.min(a, k + 1), k], [k, k]]) {
				const A = at(x + p[0] * m, y + p[1] * m), B = at(x + q[0] * n, y + q[1] * n), off = [c]; for (let i = 1; i < m; i++) off.push(at(x + p[0] * i, y + p[1] * i)); for (let i = 1; i < n; i++) off.push(at(x + q[0] * i, y + q[1] * i));
				for (let t = 0; t < 5 && !laid; t++) { const on = slant(A, B); if (!on.includes(c) && move(off, on)) laid = true; } if (laid) break; }   // a short slant in steps of two can come out as the corner itself
			if (laid) { cut++; done++; } }
		if (!done) break;
	}
	// a long straight stretch steps aside once in its middle: its end lies one to three tiles over, so the leg behind it moves with it, which needs a free corridor; where there is none a part of it bows out and comes back
	for (const [dx, dy] of [[1, 0], [0, 1]]) for (const c0 of [...R]) {
		if (!R.has(c0) || is(c0 % W - dx, ((c0 / W) | 0) - dy)) continue; const n = leg(c0, dx, dy) + 1; if (n < 9 || rng() < 0.15) continue; const x = c0 % W, y = (c0 / W) | 0;
		for (let t = 0; t < 6; t++) { const len = 6 + ((rng() * Math.min(6, n - 7)) | 0), s = 1 + ((rng() * Math.max(1, n - len - 1)) | 0), side = rng() < 0.5 ? 1 : -1, deep = len >= 9 && rng() < 0.5 ? 2 : 1; if (s + len >= n) continue;
			const p = i => at(x + dx * (s + i), y + dy * (s + i)), o = (i, d) => at(x + dx * (s + i) + dy * side * d, y + dy * (s + i) + dx * side * d), off = [], on = []; for (let i = 0; i < len; i++) off.push(p(i)); on.push(p(0)); on.push(o(0, 1)); on.push(o(1, 1)); if (deep === 2) { on.push(o(2, 1)); on.push(o(2, 2)); } for (let i = deep + 1; i < len - deep - 1; i++) on.push(o(i, deep)); if (deep === 2) { on.push(o(len - 3, 2)); on.push(o(len - 3, 1)); } on.push(o(len - 2, 1)); on.push(o(len - 1, 1)); on.push(p(len - 1));
			if (move(off, [...new Set(on)])) { bends++; break; } }
	}
	// a road goes up and down again, or right and left, only round something (turns back with nothing in the way: none on half of the originals and 0.2 to 100 tiles at most, ours 0.3 and up to 2.1): elsewhere a slant takes the place of the wave
	let calmed = 0; for (let round = 0; round < 3; round++) { let done = 0; for (const w of stretches(R, W, H)) { let hit = false; for (const ax of [0, 1]) { let last = 0, was = 0; for (let i = 1; i < w.length && !hit; i++) {
		const d = Math.sign(ax ? ((w[i] / W) | 0) - ((w[i - 1] / W) | 0) : w[i] % W - w[i - 1] % W); if (!d) continue; if (last && d !== last) { const m = (was + i) >> 1; for (const n of [8, 7, 6, 5, 4]) { const a = Math.max(0, m - n), b = Math.min(w.length - 1, m + n); if (b - a < 5) continue; for (let t = 0; t < 4 && !hit; t++) if (move(w.slice(a + 1, b), slant(w[a], w[b]))) hit = true; if (hit) break; } } last = d; was = i; } if (hit) break; }
		if (hit) { calmed++; done++; } } if (!done) break; }
	const spare = unknot({ W, H, cells: R, fixed }); return { cells: R, corners: cut, bends, calmed, spare, from, before, after: corners().length };
}

/** The stretches of a road: [[tile, ..]] from a junction or an end to the next one, along the tiles between. */
function stretches(R, W, H) {
	const near = c => { const x = c % W, y = (c / W) | 0, l = []; if (x && R.has(c - 1)) l.push(c - 1); if (x < W - 1 && R.has(c + 1)) l.push(c + 1); if (y && R.has(c - W)) l.push(c - W); if (y < H - 1 && R.has(c + W)) l.push(c + W); return l; }, seen = new Set(), out = [];
	for (const a of R) { if (near(a).length === 2) continue; for (const s of near(a)) { if (seen.has(s) || near(s).length !== 2) continue; const w = [a, s]; seen.add(s); for (;;) { const c = w[w.length - 1], n = near(c).find(q => q !== w[w.length - 2]); if (n === undefined) break; w.push(n); if (near(n).length !== 2) break; seen.add(n); } out.push(w); } }
	return out;
}

/**
 * Roads that double: of a square of four road tiles one goes, and of a ring round one to three tiles the longer side that nothing else hangs on (squares to 100 road tiles: 0.30 on 10 planned maps, 0.11 on 22 originals). What is
 * left hangs together as before. cells (a Set) is changed. unknot({ W, H, cells, fixed(c) }) -> how many tiles went
 */
function unknot({ W, H, cells: R, fixed = () => false }) {
	const D = [[1, 0], [-1, 0], [0, 1], [0, -1]], at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x), near4 = c => D.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b)).filter(q => q >= 0), sides = c => near4(c).filter(q => R.has(q)); let n = 0;
	// a tile may go when its neighbors on the road reach each other round it, within one step of it
	const spare = c => { const l = sides(c); if (fixed(c) || l.length < 2) return false; const x = c % W, y = (c / W) | 0, q = [l[0]], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of sides(q[h])) if (u !== c && !met.has(u) && Math.max(Math.abs(u % W - x), Math.abs(((u / W) | 0) - y)) <= 1) { met.add(u); q.push(u); } return l.every(u => met.has(u)); };
	for (const c of [...R]) { const x = c % W, y = (c / W) | 0, sq = [c, at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)]; if (!sq.every(q => q >= 0 && R.has(q))) continue; const go = sq.filter(spare).sort((a, b) => sides(a).length - sides(b).length)[0]; if (go !== undefined) { R.delete(go); n++; } }
	// rings: ground of one to three tiles that road shuts in on every side
	const seen = new Set(); for (const s of [...R]) for (const c0 of near4(s)) { if (R.has(c0) || seen.has(c0)) continue; const q = [c0], met = new Set(q); let rim = false; for (let h = 0; h < q.length && q.length <= 3; h++) { if (near4(q[h]).length < 4) rim = true; for (const u of near4(q[h])) if (!R.has(u) && !met.has(u)) { met.add(u); q.push(u); } } if (q.length > 3 || rim) continue; for (const u of q) seen.add(u);
		const ring = new Set(q.flatMap(c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at(x + a, y + b); if (R.has(u)) l.push(u); } return l; })), plain = c => ring.has(c) && !fixed(c) && sides(c).length === 2, done = new Set(); let best = [];
		for (const c of ring) { if (done.has(c) || !plain(c)) continue; const l = [c]; done.add(c); for (let h = 0; h < l.length; h++) for (const u of sides(l[h])) if (plain(u) && !done.has(u)) { done.add(u); l.push(u); } if (l.length > best.length && l.length < ring.size) best = l; }
		for (const c of best) R.delete(c); if (!best.length) continue;
		// with two such rings beside each other the longest stretch of the one can be the only way into the other: then it stays (S752, 2026-12-25)
		const ends = [...new Set(best.flatMap(c => near4(c).filter(u => R.has(u))))], q1 = ends.slice(0, 1), got = new Map(q1.map(c => [c, 0])); /* close by: the way round the whole map is none (S883: the road of a lane was cut so, 649725917) */ for (let h = 0; h < q1.length; h++) if (got.get(q1[h]) < 2 * ring.size) for (const u of near4(q1[h])) if (R.has(u) && !got.has(u)) { got.set(u, got.get(q1[h]) + 1); q1.push(u); }
		if (ends.every(u => got.has(u))) n += best.length; else for (const c of best) R.add(c); }
	return n;
}

/**
 * Every stretch of road between two tiles that keep their road (a junction, an end, a fixed tile) is laid anew: the cheapest way over the same open ground, with slow random hills under it, so that it swings as a drawn road does (the
 * way ownroads.js lays a castle's own road). A stretch keeps its old line where no way is found that is at most half as long again, or where the new one would run beside another road.
 * relay({ W, H, cells, open(c), fixed(c), soft(c), region(c), dear(c): what a tile costs on top (the line between two grounds, S824), rng, steep: how high the hills are }) -> { cells, laid, kept, from }
 */
function relay({ W, H, cells, open, fixed, rng, soft = () => false, region = () => -1, dear = () => 0, least = 5, steep = 2.2 }) {
	const R = new Set(cells), from = new Map(), N = W * H, D = [[1, 0], [-1, 0], [0, 1], [0, -1]], at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : y * W + x), near4 = c => { const x = c % W, y = (c / W) | 0; return D.map(([a, b]) => at(x + a, y + b)).filter(q => q >= 0); };
	const G = 5, gw = Math.ceil(W / G) + 2, hill = Float32Array.from({ length: gw * (Math.ceil(H / G) + 2) }, () => rng()), grain = Float32Array.from({ length: N }, () => rng()), rise = c => { const x = (c % W) / G, y = ((c / W) | 0) / G, i = x | 0, j = y | 0, u = x - i, v = y - j; return (hill[j * gw + i] * (1 - u) + hill[j * gw + i + 1] * u) * (1 - v) + (hill[(j + 1) * gw + i] * (1 - u) + hill[(j + 1) * gw + i + 1] * u) * v; };
	const deg = c => near4(c).filter(q => R.has(q)).length, anchor = c => fixed(c) || deg(c) !== 2, out = { laid: 0, kept: 0 };
	// the stretches: from an anchor along tiles that are none to the next anchor
	const seen = new Set(), ways = []; for (const a of [...R].filter(anchor)) for (const s of near4(a)) { if (!R.has(s) || anchor(s) || seen.has(s)) continue; const w = [a, s]; seen.add(s); for (;;) { const c = w[w.length - 1], n = near4(c).find(q => R.has(q) && q !== w[w.length - 2]); if (n === undefined) break; w.push(n); if (anchor(n)) break; seen.add(n); } if (w.length >= least + 2 && w[0] !== w[w.length - 1]) ways.push(w); }
	for (const w of ways.map(v => [rng(), v]).sort((p, q) => p[0] - q[0]).map(v => v[1])) {
		const A = w[0], B = w[w.length - 1], mid = w.slice(1, -1); if (mid.some(c => !R.has(c) || deg(c) !== 2)) { out.kept++; continue; } for (const c of mid) R.delete(c);
		const xs = w.map(c => c % W), ys = w.map(c => (c / W) | 0), x0 = Math.min(...xs) - 9, x1 = Math.max(...xs) + 9, y0 = Math.min(...ys) - 9, y1 = Math.max(...ys) + 9, other = c => near4(c).some(q => R.has(q) && q !== A && q !== B), can = c => c === B || (!R.has(c) && !fixed(c) && (open(c) || soft(c)) && !other(c)), cost = c => 0.7 + steep * rise(c) + 0.5 * grain[c] + (open(c) ? 0 : 4) + dear(c);
		const d = new Map([[A, 0]]), prev = new Map(), by = new Map(), heap = [[0, A]], push = (v, c) => { let i = heap.push([v, c]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
		let hit = false; while (heap.length) { const [v, c] = pop(); if (v > d.get(c)) continue; if (c === B) { hit = true; break; } const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, t = y + b, e = at(u, t); if ((!a && !b) || e < 0 || u < x0 || u > x1 || t < y0 || t > y1 || !can(e)) continue;
			let z = cost(e), m = -1; if (a && b) { const l = [at(u, y), at(x, t)].filter(q => q !== B && can(q)).sort((p, q) => cost(p) - cost(q)); if (!l.length) continue; m = l[0]; z += 0.45 * cost(m); } if (v + z < (d.has(e) ? d.get(e) : Infinity)) { d.set(e, v + z); prev.set(e, c); by.set(e, m); push(v + z, e); } } }
		const way = []; if (hit) for (let c = B; c !== A; c = prev.get(c)) { if (c !== B) way.push(c); if (by.get(c) >= 0) way.push(by.get(c)); }
		const through = way.filter(c => !open(c)), ids = new Set(); if (through.length) for (const c of [...through, ...mid]) { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const q = at(x + a, y + b); if (q >= 0 && region(q) >= 0) ids.add(region(q)); } }
		const all = new Set([...way, A, B]), wide = way.some(c => { const x = c % W, y = (c / W) | 0; return [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([i, j]) => [[0, 0], [1, 0], [0, 1], [1, 1]].every(([p, q]) => { const e = at(x + i + p, y + j + q); return e >= 0 && (R.has(e) || all.has(e)); })); });
		if (!way.length || way.length > 1.5 * mid.length + 4 || through.length > 8 || ids.size > 1 || wide) { for (const c of mid) R.add(c); out.kept++; continue; }
		way.reverse(); way.forEach((c, i) => { if (!cells.has(c) && !from.has(c)) from.set(c, mid[Math.min(mid.length - 1, Math.floor(i * mid.length / way.length))]); R.add(c); }); out.laid++;
	}
	return { cells: R, from, ...out };
}

/**
 * Rings: a net that goes round everything reads as made by a machine. On the originals a net is nearly a tree, 0 / 0.45 / 0.96 rings to 1,000 tiles of land on the six large maps of the type that have one, 0 / 0 / 0.41 on 42 others; ours
 * had 0.19 / 0.96 / 1.16, up to six on a map (roadrings.js, 2026-12-25). Of the stretches that can go without parting what the road joins the longest goes first, one past a stack later, until `keep` rings are left; a tail that then ends at
 * nothing is taken back to the next junction, door or stack.
 * openRings({ W, H, cells, door(c), stack(c), rng, keep }) -> { cells: Set, from, to: rings before and after, off: tiles taken up }
 */
function openRings({ W, H, cells, door, stack = () => false, rng, keep = 0 }) {
	const R = new Set(cells), near = c => { const x = c % W, y = (c / W) | 0, l = []; if (x && R.has(c - 1)) l.push(c - 1); if (x < W - 1 && R.has(c + 1)) l.push(c + 1); if (y && R.has(c - W)) l.push(c - W); if (y < H - 1 && R.has(c + W)) l.push(c + W); return l; };
	const count = () => { let edges = 0, squares = 0, pieces = 0; const seen = new Set(); for (const c of R) { const r = c % W < W - 1 && R.has(c + 1), d = R.has(c + W); edges += (r ? 1 : 0) + (d ? 1 : 0); if (r && d && R.has(c + W + 1)) squares++; if (seen.has(c)) continue; pieces++; const q = [c]; seen.add(c); for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (!seen.has(u)) { seen.add(u); q.push(u); } } return edges - R.size + pieces - squares; };
	const first = count(); let now = first, off = 0;
	while (now > keep) {
		const anchor = c => near(c).length !== 2 || door(c), seen = new Set(), ways = [];
		for (const a of R) { if (!anchor(a)) continue; for (const s of near(a)) { if (anchor(s) || seen.has(s)) continue; const w = [a, s]; seen.add(s); for (;;) { const n = near(w[w.length - 1]).find(q => q !== w[w.length - 2]); if (n === undefined) break; w.push(n); if (anchor(n)) break; seen.add(n); } if (w.length >= 5) ways.push(w); } }
		const joined = w => { const a = w[0], b = w[w.length - 1]; if (a === b) return true; const own = new Set(w.slice(1, -1)), q = [a], met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of near(q[h])) { if (own.has(u) || met.has(u)) continue; if (u === b) return true; met.add(u); q.push(u); } return false; };
		const hit = ways.map(w => [w.length * (w.some(stack) ? 0.6 : 1) * (0.85 + 0.3 * rng()), w]).sort((p, q) => q[0] - p[0]).map(v => v[1]).find(joined); if (!hit) break;
		for (const c of hit.slice(1, -1)) { R.delete(c); off++; } for (let c of [hit[0], hit[hit.length - 1]]) while (c !== undefined && R.has(c) && near(c).length === 1 && !door(c) && !stack(c)) { const n = near(c)[0]; R.delete(c); off++; c = n; }
		now = count();
	}
	return { cells: R, from: first, to: now, off };
}

/**
 * How the roads run, as on the one original a map follows (S752, 2026-12-26): 38 / 60 / 75 percent of an original's road tiles lie in straight runs of four and more, 10 / 19 / 27 in runs of one and two, 0 / 0.9 / 2.2 right angles between two legs of four and more
 * come to 100 tiles; ours had 49 / 62 / 70, 10 / 13 / 24 and 0.8 / 2.0 / 3.0 whatever it followed (roadown.js). A corner of the road steps over to the other corner of its square, so the way stays whole and as long as it was, and a step stays when the three come nearer.
 * formTo({ W, H, cells, open(c), fixed(c), soft(c), region(c), rng, goal: [straight, slant, corners], tries }) -> { cells: Set, from: Map(new tile -> the old tile it comes from), was, now }
 */
function formTo({ W, H, cells, open, fixed, rng, goal, soft = () => false, region = () => -1, tries = 80 }) {
	const R = new Set(cells), from = new Map(), D = [[1, 0], [-1, 0], [0, 1], [0, -1]], is = (x, y) => x >= 0 && y >= 0 && x < W && y < H && R.has(y * W + x), leg = (x, y, a, b) => { let n = 0; while (is(x + a * (n + 1), y + b * (n + 1))) n++; return n; }, k = 100 / Math.max(1, R.size), sum = [0, 0, 0];
	const count = (c, s) => { if (!R.has(c)) return; const x = c % W, y = (c / W) | 0, [r, l, d, u] = D.map(([a, b]) => leg(x, y, a, b)), m = Math.max(r + l, d + u) + 1; if (m >= 4) sum[0] += s; if (m <= 2) sum[1] += s; if ((r > 0) !== (l > 0) && (d > 0) !== (u > 0) && r + l >= 3 && d + u >= 3) sum[2] += s; };
	for (const c of R) count(c, 1); const read = () => sum.map(v => k * v), off = () => { const v = read(); return ((v[0] - goal[0]) / 4) ** 2 + ((v[1] - goal[1]) / 3) ** 2 + ((v[2] - goal[2]) / 0.4) ** 2; }, was = read(), list = [...R], rounds = tries * list.length; let now = off();
	for (let n = 0; n < rounds && now > 0.05; n++) {
		const i = (rng() * list.length) | 0, c = list[i], x = c % W, y = (c / W) | 0; if (fixed(c)) continue; const s = D.filter(([a, b]) => is(x + a, y + b)); if (s.length !== 2 || s[0][0] * s[1][0] + s[0][1] * s[1][1] !== 0) continue; const a = s[0][0] || s[1][0], b = s[0][1] || s[1][1], u = x + a, v = y + b, d = v * W + u;
		// no road beside the new corner but the two it joins, and ground that is open, or scenery with one ground on both its sides
		if (R.has(d) || is(u + a, v) || is(u, v + b) || is(u + a, v + b) /* over a corner alone (R3) */ || !(open(d) || soft(d))) continue;
		// scenery with one ground on all its sides alone, and the pieces the road already goes through beside it count with it: tile by tile a bend had cut through a wall between two lands (S824, seeds 649725946 and 649725917)
		if (!open(d)) { const ids = new Set(), q = [d], met = new Set([c, d]); for (let h = 0; h < q.length; h++) for (let j = -1; j <= 1; j++) for (let p = -1; p <= 1; p++) { const X = q[h] % W + p, Y = ((q[h] / W) | 0) + j, e = Y * W + X; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; if (region(e) >= 0) ids.add(region(e)); if (!met.has(e) && R.has(e) && region(e) < 0 && !open(e)) { met.add(e); q.push(e); } } if (ids.size > 1) continue; }
		const near = [c, d]; for (const [X, Y, p, q] of [[u, y, a, 0], [u, y, 0, -b], [x, v, 0, b], [x, v, -a, 0]]) for (let t = p || q ? 0 : 1; is(X + p * t, Y + q * t); t++) { const e = (Y + q * t) * W + X + p * t; if (!near.includes(e)) near.push(e); }
		for (const e of near) count(e, -1); R.delete(c); R.add(d); for (const e of near) count(e, 1); const then = off(), heat = 8 * (1 - n / rounds) ** 3 + 0.001;   // warm at first: a slant of ones and twos comes out of a straight leg over runs of three, which are neither
		if (then < now || rng() < Math.exp((now - then) / heat)) { list[i] = d; now = then; if (!cells.has(d)) from.set(d, from.has(c) ? from.get(c) : c); continue; }
		for (const e of near) count(e, -1); R.delete(d); R.add(c); for (const e of near) count(e, 1);
	}
	return { cells: R, from, was, now: read() };
}

/**
 * A road ends at a building's own tile or passes beside it: nobody walks through a building (S796, the player 2026-12-26: "obelisk blocking a road, right in front of you"; places where a road runs on through a small building: 15 on 28 originals, 48 on 16 of ours).
 * They came where a square of four tiles before a door was thinned and the open tile went, and where the first net was laid from door to door. For every door with road on it and two or more road tiles beside it: the tiles beside go,
 * each arm is led to the tile before the door, and the door's own tile keeps its road where that is then its only neighbor.
 * endAtDoors({ W, H, cells, doors: [{ at, sides: [tiles it is entered from, straight, the best first] }], open(c), soft(c): scenery that may go, region(c): the ground walked without a fight, dear(c), fixed(c), stay(c): another door's road, rng, reach }) -> { cells: Set, from: Map(new tile -> the tile of the arm it comes from), led, off: doors left with road beside them only, left: doors with no way round }
 */
function endAtDoors({ W, H, cells, doors, open, soft = () => false, region = () => -1, dear = () => 0, fixed = () => false, stay = () => false, rng, reach = 7 }) {
	const R = new Set(cells), from = new Map(), own = new Set(doors.map(d => d.at)), near4 = c => { const x = c % W, y = (c / W) | 0, l = []; if (y < H - 1) l.push(c + W); if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (y) l.push(c - W); return l; }, on = c => near4(c).filter(u => R.has(u)); let led = 0, off = 0, left = 0;
	// scenery makes way only where everything round its tile is the one ground the door stands on: no way is opened by it
	const gives = (c, k) => { if (k < 0 || !soft(c)) return false; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if (x < 0 || y < 0 || x >= W || y >= H) return false; const q = region(y * W + x); if (q >= 0 && q !== k) return false; } return true; };
	const squares = c => [[0, 0], [-1, 0], [0, -1], [-1, -1]].filter(([a, b]) => { const x = c % W + a, y = ((c / W) | 0) + b; return x >= 0 && y >= 0 && x < W - 1 && y < H - 1 && [0, 1, W, W + 1].every(k => y * W + x + k === c || R.has(y * W + x + k)); }).length;
	/** The cheapest way from a to one of the goals round the door, side by side at every step; null where there is none. */
	const round = (a, goals, at, k, was, pic = null) => {
		const d = new Map([[a, 0]]), prev = new Map(), done = new Set(), far = c => Math.max(Math.abs(c % W - at % W), Math.abs(((c / W) | 0) - ((at / W) | 0)));
		for (;;) { let c = -1; for (const [u, v] of d) if (!done.has(u) && (c < 0 || v < d.get(c))) c = u; if (c < 0) return null; done.add(c); if (goals.has(c)) { const way = []; for (let u = c; u !== undefined; u = prev.get(u)) way.push(u); return way; }
			for (const u of near4(c)) { if (own.has(u) || (pic && pic.has(u)) || far(u) > reach || !(R.has(u) || was.has(u) || goals.has(u) || open(u) || gives(u, k))) continue; const v = d.get(c) + (R.has(u) ? 0.6 : 1 + dear(u) + (open(u) || was.has(u) ? 0 : 6) + 5 * squares(u) + (near4(at).includes(u) && !goals.has(u) ? 2 : 0) + near4(u).filter(q => R.has(q) && q !== c && !goals.has(q)).length + 0.4 * rng()); if (v < (d.has(u) ? d.get(u) : Infinity)) { d.set(u, v); prev.set(u, c); } } } };
	/** Takes tiles up and what led to them alone, back to its fork, where the rest still hangs together. */
	const takeUp = cut => { const was = new Set(R), loose = cut.flatMap(on).filter(c => !cut.includes(c)); for (const c of cut) R.delete(c); for (let c of loose) for (let n = 0; c !== undefined && n < 12 && R.has(c) && on(c).length <= 1; n++) { const u = on(c)[0]; R.delete(c); c = u; }
		const ends = [...new Set([...was].filter(c => !R.has(c)).flatMap(on))], q = ends.slice(0, 1), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of on(q[h])) if (!met.has(u)) { met.add(u); q.push(u); } if (ends.every(c => met.has(c))) return true; R.clear(); for (const c of was) R.add(c); return false; };
	// pic: the tiles under a portal's picture, where no road lies (R5): an arm there is led round. bare: a portal whose other end has no road keeps none either (R6): the road passes it
	for (const { at, sides: all, pic = null, bare = false } of doors) {
		const sides = pic ? all.filter(f => !pic.has(f)) : all, under = pic ? [...pic].filter(u => R.has(u)) : []; if (!R.has(at)) { if (under.length && takeUp(under)) { off++; led++; } continue; } if (bare && on(at).length < 2) { /* and the road that led to it alone goes back to its fork */ let c = on(at)[0]; R.delete(at); for (let n = 0; c !== undefined && n < 12 && on(c).length === 1 && (!stay(c) || near4(at).includes(c) || (pic && pic.has(c))); n++) { const u = on(c)[0]; R.delete(c); c = u; } off++; led++; if (under.some(u => R.has(u))) takeUp(under); continue; } if ((on(at).length < 2 && !under.length) || !sides.length) continue; const was = new Set(R), arms = on(at), k = [...sides, ...arms].map(region).find(q => q >= 0); let best = null;
		for (const f of sides) {
			if (!R.has(f) && !open(f)) continue; R.delete(at); const added = []; let ok = true; const ends = []; for (const u of under) R.delete(u); for (const u of under) for (const q of on(u)) if (q !== f && !ends.includes(q)) ends.push(q);
			// an arm's last tile goes with the door where nothing else needs it, and a tile that led to the door alone goes for good
			for (const a of arms) { if (a === f || !R.has(a)) continue; if (fixed(a) || on(a).length > 1) { ends.push(a); continue; } R.delete(a); ends.push(...on(a)); }
			const goals = new Set([f]); for (const e of ends) { const w = round(e, goals, at, k === undefined ? -1 : k, was, pic); if (!w || w.filter(c => !R.has(c)).length > 2 * reach) { ok = false; break; } for (const c of w) { goals.add(c); if (!R.has(c)) added.push([c, e]); } for (const c of w) R.add(c); }
			// an arm that hangs together with the rest another way and now stops beside the door goes back to its fork
			if (ok) for (const a of arms) { let c = a; for (let n = 0; c !== undefined && n < 8 && c !== f && R.has(c) && on(c).length === 1 && (sides.includes(c) || c === a || !stay(c)); n++) { const u = on(c)[0]; R.delete(c); c = u; } }
			if (ok) { if (!R.has(f)) { R.add(f); added.push([f, arms[0]]); } const beside = on(at).length, l4 = on(at), torn = l4.flatMap((p, i) => l4.slice(i + 1).map(q => [p, q])).filter(([p, q]) => Math.abs(p % W - q % W) === 1 && !R.has(p + q - at)).length /* two arms that then meet over a corner alone (R3) */, score = 3 * (beside - 1) + 9 * torn + added.length + 6 * sides.indexOf(f) / 4; if (!best || score < best.score) best = { score, R: new Set(R), added, beside }; }
			R.clear(); for (const c of was) R.add(c);
		}
		if (!best && bare) {
			// no way round it (its guard's ring, a wall): the branch that leads to it goes, back to its fork, where the rest still hangs together
			if (takeUp([at, ...under])) { off++; led++; continue; }
		}
		if (!best) { left++; continue; } R.clear(); for (const c of best.R) R.add(c); if (best.beside === 1 && !bare) R.add(at); else off++; led++;
		for (const [c, e] of best.added) if (!cells.has(c) && !from.has(c)) from.set(c, from.has(e) ? from.get(e) : e);
	}
	// a door's tile whose road meets another only over a corner carries none: the road before it is enough (R3)
	for (const { at, sides } of doors) { if (!R.has(at) || !sides.some(f => R.has(f))) continue; const x = at % W; if ([[1, 1], [-1, 1], [1, -1], [-1, -1]].some(([a, b]) => { const u = at + b * W + a; return x + a >= 0 && x + a < W && R.has(u) && !R.has(at + a) && !R.has(at + b * W); })) { R.delete(at); off++; } }
	return { cells: R, from, led, off, left };
}

/**
 * No ring of road goes round nothing, or round one building alone (R8; the player: "weird loops abound", "look at that loop on the left....makes no sense"; none on the 28 originals, 5 on 16 of ours): the longest stretch of its rim that can go without parting the road goes.
 * openIdle({ W, H, cells, door(c), things: [[tiles of one building or pickup]], towns: [[tiles of a castle]], fixed(c) }) -> { cells: Set, opened, off: tiles taken up }
 */
function openIdle({ W, H, cells, door, things, towns = [], fixed = () => false }) {
	const R = new Set(cells), N = W * H, near = c => { const x = c % W, l = []; if (x && R.has(c - 1)) l.push(c - 1); if (x < W - 1 && R.has(c + 1)) l.push(c + 1); if (R.has(c - W)) l.push(c - W); if (R.has(c + W)) l.push(c + W); return l; }, ways = () => { const anchor = c => near(c).length !== 2 || door(c), seen = new Set(), out = []; for (const a of R) { if (!anchor(a)) continue; for (const s of near(a)) { if (anchor(s) || seen.has(s)) continue; const w = [a, s]; seen.add(s); for (;;) { const n = near(w[w.length - 1]).find(q => q !== w[w.length - 2]); if (n === undefined) break; w.push(n); if (anchor(n)) break; seen.add(n); } out.push(w); } } return out; };
	let opened = 0, off = 0; for (let round = 0; round < 12; round++) {
		const id = new Int32Array(N).fill(-1), faces = []; for (let s = 0; s < N; s++) { if (id[s] >= 0 || R.has(s)) continue; const q = [s], k = faces.length; id[s] = k; let edge = false; for (let h = 0; h < q.length; h++) { const c = q[h], x = c % W, y = (c / W) | 0; if (!x || !y || x === W - 1 || y === H - 1) edge = true; for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + i, Y = y + j, u = Y * W + X; if (X >= 0 && Y >= 0 && X < W && Y < H && id[u] < 0 && !R.has(u)) { id[u] = k; q.push(u); } } } faces.push({ edge, tiles: q, n: 0 }); }
		for (const t of things) for (const k of new Set(t.map(c => (c >= 0 && c < N ? id[c] : -1)))) if (k >= 0) faces[k].n++;
		// a ring round a castle and next to nothing else: the road goes round it in a square, where the originals' runs on past (the lead, 2026-12-27)
		for (const t of towns) for (const k of new Set(t.map(c => (c >= 0 && c < N ? id[c] : -1)))) if (k >= 0 && !faces[k].edge && faces[k].tiles.length <= 260 && t.filter(c => id[c] === k).length > t.length / 2) faces[k].town = true;
		let done = false; const all = ways(); for (const f of faces) { if (f.edge || (f.n > 1 && !(f.town && f.n < 9)) || f.tiles.length < 2) continue; const rim = new Set(f.tiles.flatMap(c => [c - 1, c + 1, c - W, c + W])), hit = all.filter(w => w.length > 2 && w.slice(1, -1).every(c => !fixed(c) && R.has(c)) && w.slice(1, -1).some(c => rim.has(c))).sort((a, b) => b.length - a.length).find(w => { const own = new Set(w.slice(1, -1)), q = [w[0]], met = new Set(q); if (w[0] === w[w.length - 1]) return true; for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (!own.has(u) && !met.has(u)) { met.add(u); q.push(u); } return met.has(w[w.length - 1]); });
			if (!hit) continue; for (const c of hit.slice(1, -1)) { R.delete(c); off++; } opened++; done = true; break; }
		if (!done) break; }
	return { cells: R, opened, off };
}

/**
 * No road runs dead straight for more than `most` tiles (R10, S428): a piece of the run, near its middle, steps one tile aside where the ground beside it is open and no other road lies there.
 * stepLong({ W, H, cells, open(c), fixed(c), most }) -> { cells: Set, stepped, left, from: Map }
 */
function stepLong({ W, H, cells, open, fixed = () => false, most = 18 }) {
	const R = new Set(cells), from = new Map(); let stepped = 0, left = 0; for (const [d, s, A, B] of [[1, W, W, H], [W, 1, H, W]]) for (let b = 0; b < B; b++) for (let a = 0; a < A; a++) {
		let n = 0; while (a + n < A && R.has(b * s + (a + n) * d)) n++; if (n <= most) { a += n; continue; } let done = false; const at = i => b * s + (a + i) * d;
		for (let off = 0; off < n / 2 - 3 && !done; off++) for (const mid of [Math.floor(n / 2) + off, Math.floor(n / 2) - off]) { for (const len of [7, 5, 4]) { const i0 = mid - (len >> 1), i1 = i0 + len - 1; if (i0 < 2 || i1 > n - 3 || done) continue; for (const k of [s, -s]) { if ((b === 0 && k < 0) || (b === B - 1 && k > 0) || (b <= 1 && k < 0) || (b >= B - 2 && k > 0)) continue;
				const go = [], on = []; let ok = true; for (let i = i0; i <= i1; i++) { on.push(at(i) + k); if (i > i0 && i < i1) go.push(at(i)); } for (const c of go) if (fixed(c) || R.has(c - k) || R.has(c + k)) ok = false; for (const c of on) if (!open(c) || R.has(c) || R.has(c + k)) ok = false; if (R.has(on[0] - d) || R.has(on[on.length - 1] + d)) ok = false; if (!ok) continue;
				for (const c of go) R.delete(c); on.forEach((c, i) => { R.add(c); if (!cells.has(c)) from.set(c, at(i0 + i)); }); stepped++; done = true; break; } } if (done) break; }
		if (done) { a--; continue; } left++; a += n; }
	return { cells: R, stepped, left, from };
}

/** The net every castle or town stands on: the number of the piece of road that comes within a tile of its door, -1 for none. towns: [[tiles round the door], ..] */
function netsOf({ W, H, cells, towns }) {
	const id = new Map(), near4 = c => { const x = c % W, l = []; if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (c + W < W * H) l.push(c + W); if (c >= W) l.push(c - W); return l; }; let k = 0;
	return towns.map(t => { const s = t.find(c => cells.has(c)); if (s === undefined) return -1; if (!id.has(s)) { const q = [s]; id.set(s, k); for (let h = 0; h < q.length; h++) for (const u of near4(q[h])) if (cells.has(u) && !id.has(u)) { id.set(u, k); q.push(u); } k++; } return id.get(s); });
}
/** Whether the castles and towns that stood on one net stand on one net still. */
const keepsNets = (was, now) => was.every((n, i) => n < 0 || (now[i] >= 0 && was.every((m, j) => m !== n || now[j] === now[i])));
/** The cheapest way from the tiles `from` to a tile `to` says yes to: { way, hit, d }, or null. Over road it costs next to nothing. */
const REACH = { d: new Float64Array(0), prev: new Int32Array(0) };
function reachOf({ W, H, S, from, to, step, cost, far, near = null, join = 14 }) {
	const near4 = c => { const x = c % W, l = []; if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (c + W < W * H) l.push(c + W); if (c >= W) l.push(c - W); return l; }, apart = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), heap = [], push = (v, c) => { let i = heap.push([v, c]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const q of [2 * i + 1, 2 * i + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
	// distances and steps in two fields kept for all calls, wiped where they were written (S951)
	const N = W * H; if (REACH.d.length < N) { REACH.d = new Float64Array(N).fill(Infinity); REACH.prev = new Int32Array(N).fill(-1); } const { d, prev } = REACH, used = [], wipe = v => { for (const c of used) { d[c] = Infinity; prev[c] = -1; } return v; };
	for (const c of from.keys()) if (near === null || apart(c, near) <= join) { if (d[c] === Infinity) used.push(c); d[c] = 0; push(0, c); }
	while (heap.length) { const [v, c] = pop(); if (v > d[c]) continue; if (v > far * 1.6) return wipe(null); if (to(c)) { const way = []; for (let q = prev[c]; q >= 0 && !S.has(q); q = prev[q]) way.push(q); return wipe({ way, hit: c, d: v }); }
		for (const u of near4(c)) { if (!(to(u) || S.has(u) || step(c, u))) continue; const z = v + (to(u) || S.has(u) ? 0.1 : cost(u)); if (z < d[u]) { if (d[u] === Infinity) used.push(u); d[u] = z; prev[u] = c; push(z, u); } } }
	return wipe(null);
}
/**
 * The last look of the road steps (S850): castles and towns that stood on one net and do not any more are joined again by the cheapest way, over a line between two grounds where there is no other.
 * rejoin({ W, H, cells, towns, was: netsOf before the steps, open, soft, piece, rng }) -> { cells: Set, from: Map, joined, left: how many still stand apart }
 */
function rejoin({ W, H, cells, towns, was, open, soft = () => false, piece = () => 0, rng }) {
	const R = new Set(cells), from = new Map(); let joined = 0; const now = () => netsOf({ W, H, cells: R, towns });
	for (let turn = 0; turn < 40; turn++) { const n = now(); if (keepsNets(was, n)) break; let done = false;
		for (let i = 0; i < towns.length && !done; i++) for (let j = 0; j < towns.length && !done; j++) { if (i === j || was[i] < 0 || was[i] !== was[j] || (n[i] >= 0 && n[i] === n[j])) continue;
			const net = t => { const s = t.find(c => R.has(c)); if (s === undefined) return new Map(t.filter(c => open(c)).map(c => [c, 0])); const q = [s], m = new Map([[s, 0]]); for (let h = 0; h < q.length; h++) for (const u of [q[h] % W < W - 1 ? q[h] + 1 : -1, q[h] % W ? q[h] - 1 : -1, q[h] + W, q[h] - W]) if (R.has(u) && !m.has(u)) { m.set(u, 0); q.push(u); } return m; }, a = net(towns[i]), b = net(towns[j]); if (!a.size || !b.size) continue;
			const g = reachOf({ W, H, S: R, from: a, to: c => b.has(c), step: (c, u) => open(u) || soft(u), cost: u => 1 + 0.4 * rng() + (open(u) ? 0 : 3), far: 400 }); if (!g) continue; const way = [...g.way]; if (!R.has(g.hit)) way.push(g.hit); let s = g.way.length ? g.way[g.way.length - 1] : g.hit; if (!R.has(s) && !way.includes(s)) way.push(s); for (const c of a.keys()) if (!R.has(c) && way.some(w => Math.abs(w - c) === 1 || Math.abs(w - c) === W) && towns[i].includes(c)) { way.push(c); break; } for (const c of way) { R.add(c); from.set(c, g.hit); } joined++; done = true; }
		if (!done) break; }
	const n = now(); return { cells: R, from, joined, left: was.filter((m, i) => m >= 0 && (n[i] < 0 || was.some((w, j) => w === m && n[j] !== n[i]))).length };
}

/**
 * No road under or against a castle's picture but at its gate (S850, the lead 2026-12-28; seed 649725916: a road ran behind the left tower). What lies there goes, and its ends come together again round the picture, or go back to a fork or a door where that parts nothing.
 * clearOf({ W, H, cells, pics: [Set of tiles, the gate and the tile before it left out], piece, door, open, soft, rng, reach }) -> { cells: Set, from: Map, moved, gone, left: pictures that keep a road }
 */
function clearOf({ W, H, cells, pics, piece = () => 0, door = () => false, open, soft = () => false, rng, reach = 22 }) {
	let R = new Set(cells); const from = new Map(), out = { moved: 0, gone: 0, left: 0 }, near4 = c => { const x = c % W, l = []; if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (c + W < W * H) l.push(c + W); if (c >= W) l.push(c - W); return l; }, all = new Set(pics.flatMap(p => [...p])), apart = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	for (const pic of pics) {
		const under = [...pic].filter(c => R.has(c)); if (!under.length) continue; const S = new Set(R), added = []; for (const c of under) S.delete(c); const rim = [...new Set(under.flatMap(near4))].filter(c => S.has(c)); let ok = true;
		// each two parts of what is left come together by the cheapest way round
		for (let turn = 0; turn < 6; turn++) {
			const id = new Map(); let k = 0; for (const e of rim) { if (id.has(e) || !S.has(e)) continue; const q = [e]; id.set(e, k); for (let h = 0; h < q.length; h++) for (const u of near4(q[h])) if (S.has(u) && !id.has(u)) { id.set(u, k); q.push(u); } k++; } if (k < 2) break;
			const e0 = rim.find(c => id.get(c) === 0), d = new Map(), prev = new Map(), done = new Set(); for (const [c, n] of id) if (n === 0 && apart(c, e0) <= 6) d.set(c, c === e0 ? 0 : 0.2 * apart(c, e0)); let hit = -1;
			while (hit < 0) { let c = -1; for (const [u, v] of d) if (!done.has(u) && (c < 0 || v < d.get(c))) c = u; if (c < 0 || d.get(c) > 2 * reach) break; done.add(c); if (id.has(c) && id.get(c) !== 0) { hit = c; break; }
				for (const u of near4(c)) { const goal = id.has(u) && id.get(u) !== 0; if (done.has(u) || all.has(u) || apart(u, e0) > reach || !(goal || S.has(u) || ((open(u) || soft(u)) && piece(u) === piece(c)))) continue; const v = d.get(c) + (S.has(u) ? 0.2 : 1 + 0.4 * rng() + (open(u) ? 0 : 3) + 1.2 * Math.max(0, near4(u).filter(q => S.has(q)).length - 1)); if (v < (d.has(u) ? d.get(u) : Infinity)) { d.set(u, v); prev.set(u, c); } } }
			if (hit < 0) { ok = false; break; } for (let c = prev.get(hit); c !== undefined && !(id.has(c) && !prev.has(c)); c = prev.get(c)) if (!S.has(c)) { S.add(c); added.push([c, hit]); } }
		if (!ok) { out.left++; continue; }
		// ends that nothing needs any more
		for (const e of [...rim, ...added.map(v => v[0])]) { let c = e; for (let n = 0; c !== undefined && S.has(c) && n < 60; n++) { const l = near4(c).filter(u => S.has(u)); if (l.length > 1 || door(c)) break; S.delete(c); c = l[0]; } }
		for (const [c, e] of added) if (S.has(c) && !cells.has(c) && !from.has(c)) from.set(c, e); if (added.length) out.moved++; else out.gone++; R = S;
	}
	return { cells: R, from, ...out };
}

/**
 * From one piece of ground to the next a road goes through one passage, as on the original a map follows (S850; the lead, 2026-12-28: "two neighboring lands get one passage, at most, as in the originals"; "a road net joins inside a land, never on a seam";
 * "a second road that would cross the same seam uses the first one's passage"). On 35 originals 80 of 100 pairs of neighboring pieces have no road between them, 17 one, 3 more; ours had 50, 30 and 20. The dearest passage stays: one goes whose road still
 * hangs together without it, else one whose two ends come together again inside a land within `join` steps, else one that parts the net between buildings alone. What it leaves goes back to a fork or a door.
 * towns: [[tiles round a castle's or a town's door], ..]: those that stood on one net stand on one net after it, always.
 * onePassage({ W, H, cells, piece(c): the piece of ground, -1 for none, cap: the most for one pair, goal: the most in all, door(c): a tile where a road may end, stay(c): a tile that keeps its road, open(c), soft(c): scenery that may go, rng, join }) -> { cells: Set, from: Map(new tile -> a tile of the road it joins), was, now, joined, parted }
 */
function onePassage({ W, H, cells, piece, cap = 1, goal = Infinity, door = () => false, stay = () => false, open, soft = () => false, rng, join = 14, houses = null, towns = [] }) {
	let R = new Set(cells); const from = new Map(), out = { was: 0, now: 0, joined: 0, parted: 0 }, near4 = c => { const x = c % W, l = []; if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (c + W < W * H) l.push(c + W); if (c >= W) l.push(c - W); return l; }, apart = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	const passages = () => { const by = new Map(); for (const c of R) for (const u of [c + 1, c + W]) { if (!R.has(u) || (u === c + 1 && c % W === W - 1)) continue; const a = piece(c), b = piece(u); if (a < 0 || b < 0 || a === b) continue; const k = Math.min(a, b) + '|' + Math.max(a, b); if (!by.has(k)) by.set(k, []); const l = by.get(k), hit = l.find(q => q.some(([d]) => apart(d, c) <= 1)) /* two arms side by side are two to the eye */; if (hit) hit.push([c, u]); else l.push([[c, u]]); } return by; };
	const parts = (S, ends) => { const id = new Map(); let k = 0; for (const e of ends) { if (id.has(e) || !S.has(e)) continue; const q = [e]; id.set(e, k); for (let h = 0; h < q.length; h++) for (const u of near4(q[h])) if (S.has(u) && !id.has(u)) { id.set(u, k); q.push(u); } k++; } return { id, k }; };
	// a road of ten tiles and more at a castle's gate stays one of ten at least (S295: a start's road ran to a mine on the next ground, and with the passage it went down to the two tiles before the gate, seed 649725907)
	const lengths = S => towns.map(t => { const s = t.find(c => S.has(c)); if (s === undefined) return 0; const q = [s], met = new Set(q); for (let h = 0; h < q.length && q.length < 10; h++) for (const u of near4(q[h])) if (S.has(u) && !met.has(u)) { met.add(u); q.push(u); } return Math.min(10, q.length); }), long0 = lengths(R);
	const nets = netsOf({ W, H, cells, towns }), whole = S => keepsNets(nets, netsOf({ W, H, cells: S, towns })) && lengths(S).every((v, i) => v >= long0[i]);
	/** What it costs to take passage p up, and the road without it; null where a castle or a town would lose its net by it (S850: the first form of this step parted the net of Shadow Valleys' seed, and one start came to no other). */
	const without = p => {
		const S = new Set(R), gone = new Set(p.flat().filter(c => !stay(c))); if (p.some(([c, u]) => !gone.has(c) && !gone.has(u))) return null; for (const c of gone) S.delete(c);
		const rim = [...new Set([...gone].flatMap(near4))].filter(c => S.has(c)), ends = []; for (const e of rim) { let c = e; for (let n = 0; c !== undefined && S.has(c) && n < 200; n++) { const l = near4(c).filter(u => S.has(u)); if (l.length > 1 || door(c) || stay(c)) break; S.delete(c); c = l[0]; } if (c !== undefined && S.has(c)) ends.push(c); }
		const { k } = parts(S, ends); if (k < 2) return whole(S) ? { S, v: gone.size * 0.1 + rng(), way: null } : null;
		// the parts come together inside a land, by a way that steps over no line: near by where that is all it takes, as far as it must be where a castle or a town depends on it
		const must = !whole(S), far = must ? 120 : join, way = []; let v = 4, at = -1;
		for (let turn = 0; turn < 5; turn++) { const q = parts(S, ends); if (q.k < 2 || (turn && whole(S))) break; const g = reachOf({ W, H, S, from: new Map([...q.id].filter(([, n]) => n === 0)), to: c => q.id.has(c) && q.id.get(c) !== 0, step: (c, u) => piece(u) === piece(c) && !gone.has(u) && (open(u) || soft(u)) && !near4(u).some(w => S.has(w) && piece(w) !== piece(u)), cost: u => 1 + 0.5 * rng() + (open(u) ? 0 : 3) + 1.5 * Math.max(0, near4(u).filter(w => S.has(w)).length - 1), far, near: must ? null : ends[0], join }); if (!g) break; for (const c of g.way) { S.add(c); way.push(c); } v += g.d; at = g.hit; }
		if (!whole(S)) return null; if (way.length) return { S, v, way, at };
		const q = parts(S, ends), size = Array(q.k).fill(0); for (const n of q.id.values()) size[n]++; return { S, v: 40 + Math.min(...size), way: null, parted: true };
	};
	for (let turn = 0; turn < 400; turn++) {
		const by = passages(), all = [...by.values()], n = all.reduce((a, l) => a + l.length, 0); if (!turn) out.was = n; out.now = n; const over = all.filter(l => l.length > cap), most = over.length ? Math.max(...over.map(l => l.length)) : 0, list = over.length ? over.filter(l => l.length === most).flat() : n > goal ? all.flat() : []; if (!list.length) break;
		let best = null; for (const p of list) { const w = without(p); if (w && (!best || w.v < best.v)) best = w; } if (!best) { const rest = over.length ? over.filter(l => l.length < most).flat() : []; for (const p of rest) { const w = without(p); if (w && (!best || w.v < best.v)) best = w; } if (!best) break; }
		if (!over.length && best.way && best.v > 30) break; /* a long road inside a land only for the number's sake is none */ if (best.way) { out.joined++; for (const c of best.way) if (!cells.has(c) && !from.has(c)) from.set(c, best.at); } if (best.parted) out.parted++; R = best.S;
	}
	// two roads that end within four tiles of each other read as one with a gap (R2): the end with the shorter arm goes back to the door or fork before it, a castle's gate keeps its road
	// four tiles of road in a square show as a curl: the corner that nothing else needs goes
	for (const c of [...R]) { const l = [c, c + 1, c + W, c + W + 1]; if (c % W === W - 1 || !l.every(u => R.has(u))) continue; const t = l.find(u => !door(u) && !stay(u) && near4(u).filter(q => R.has(q)).length === 2) ?? l.find(u => near4(u).filter(q => R.has(q)).length === 2); if (t !== undefined) R.delete(t); }
	const gates = new Set((houses || []).filter(h => h.keep).flatMap(h => h.at)); if (houses) for (let turn = 0; turn < 40; turn++) {
		const ends = [...R].filter(c => near4(c).filter(u => R.has(u)).length <= 1), of = new Map(); { let k = 0; for (const s of ends) { if (of.has(s)) continue; const q = [s]; of.set(s, k); for (let h = 0; h < q.length; h++) for (const u of near4(q[h])) if (R.has(u) && !of.has(u)) { of.set(u, k); q.push(u); } k++; } }
		const armOf = e => { const l = [e]; for (let c = near4(e).find(u => R.has(u)), was = e; c !== undefined; ) { const n = near4(c).filter(u => R.has(u) && u !== was); if (n.length !== 1 || (door(c) && l.length > 1) || gates.has(c)) break; l.push(c); was = c; c = n[0]; } return l; };
		let best = null; for (const e of ends) { if (gates.has(e)) continue; const x = e % W, y = (e / W) | 0; if (!x || !y || x === W - 1 || y === H - 1) continue; let close = false; for (let b = -4; b <= 4 && !close; b++) for (let a = -4; a <= 4; a++) { const u = (y + b) * W + x + a; if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H && R.has(u) && of.has(u) && of.get(u) !== of.get(e)) { close = true; break; } } if (!close) continue; const arm = armOf(e); if (arm.some(c => gates.has(c))) continue; if (!best || arm.length < best.length) best = arm; }
		if (!best) break; for (const c of best) R.delete(c); }
	// a piece of road that serves one building alone leads nowhere: it goes, but for a castle's (houses: [{ at: [the tiles a road may end on], keep }])
	out.lone = 0; if (houses && (out.joined || out.parted || R.size < cells.size)) { const of = new Map(); houses.forEach((h, i) => { for (const c of h.at) { if (!of.has(c)) of.set(c, []); of.get(c).push(i); } }); const seen = new Set(); for (const s of [...R]) { if (seen.has(s)) continue; const q = [s], met = new Set(); seen.add(s); let rim = false; for (let h = 0; h < q.length; h++) { const x = q[h] % W; for (const i of of.get(q[h]) || []) met.add(i); if (!x || x === W - 1 || q[h] < W || q[h] >= W * (H - 1)) rim = true; for (const u of near4(q[h])) if (R.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } } if (rim || met.size > 1 || [...met].some(i => houses[i].keep)) continue; for (const c of q) R.delete(c); out.lone += q.length; } }
	out.now = [...passages().values()].reduce((a, l) => a + l.length, 0); return { cells: R, from, ...out };
}

module.exports = { swing, relay, unknot, stretches, openRings, formTo, endAtDoors, openIdle, stepLong, clearOf, onePassage, netsOf, keepsNets, rejoin };
