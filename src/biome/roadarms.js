'use strict';
const { netsOf, keepsNets } = require('./roadswing');
/**
 * roadarms.js - a net without spare arms (S824, the lead 2026-12-29: "The original has one road through and at most one fork near the castle"). Read on the 30 originals of the type with roads (armsof.js, characters.json `arms`): on four of them every road ends at a castle or at the
 * map's edge, on the others 0.3 to 7 roads to 1,000 tiles of land end at a mine or another door; 1.7 percent of Shadow Valleys' road has another arm within four tiles that hangs together with it only far off, ours had 15, and eight arms to mines where it has none.
 *
 * spareArms({ W, H, cells, gate(c), piece(c), towns, goal, passes, rng }) -> { cells: Set, off: tiles taken up, was, now: ends at a door that is no town's }
 *   the arms that end at no town are counted; those over `goal` go, up to the fork they leave from: first the ones that run beside another road, last the ones that are a way from one ground to the next while the map has no more than `passes` of those.
 *   gate(c): a castle's gate and the tiles before it; an arm that is a castle's only road stays. least: the road tiles the map keeps whatever `goal` says (S295: on 108x108 144 of 220 tiles went, for the original has no road to a mine, and the land looked bare)
 * oneOfTwo({ W, H, cells, gate, door(c), piece, towns, open(c), soft(c), goal, passes, rng }) -> { cells: Set, from: Map(new tile -> the old tile it comes from), joined, was, now: percent of the road with an arm beside it }
 *   where two arms run side by side the one goes over to the other by a few tiles and its own way on is taken up, until no more than `goal` percent lie so. No castle and no town leaves the net it stands on
 */
const near4 = (W, H) => c => { const x = c % W, l = []; if (x < W - 1) l.push(c + 1); if (x) l.push(c - 1); if (c + W < W * H) l.push(c + W); if (c >= W) l.push(c - W); return l; };
const passages = (W, H, R, piece) => { const l = []; for (const c of R) for (const u of [c + 1, c + W]) { if (!R.has(u) || (u === c + 1 && c % W === W - 1) || piece(c) < 0 || piece(u) < 0 || piece(c) === piece(u)) continue; const x = c % W, y = (c / W) | 0, k = Math.min(piece(c), piece(u)) + '|' + Math.max(piece(c), piece(u)), hit = l.find(p => p.k === k && p.at.some(d => Math.max(Math.abs(d % W - x), Math.abs(((d / W) | 0) - y)) <= 1)); if (hit) hit.at.push(c); else l.push({ k, at: [c] }); } return l.length; };
/** The road tiles that have another arm within `reach` tiles, more than three times as many steps off along the road. */
function sideBySide(W, H, R, reach = 4) {
	const near = near4(W, H), out = new Map(); for (const c of R) { const x = c % W, y = (c / W) | 0, met = new Map([[c, 0]]), q = [c]; for (let h = 0; h < q.length; h++) { const n = met.get(q[h]); if (n >= 3 * reach) break; for (const u of near(q[h])) if (R.has(u) && !met.has(u)) { met.set(u, n + 1); q.push(u); } }
		for (let v = Math.max(0, y - reach); v <= Math.min(H - 1, y + reach); v++) for (let u = Math.max(0, x - reach); u <= Math.min(W - 1, x + reach); u++) { const d = v * W + u; if (R.has(d) && !met.has(d)) { if (!out.has(c)) out.set(c, []); out.get(c).push(d); } } }
	return out;
}
function spareArms({ W, H, cells, gate, piece = () => 0, towns = [], goal = 0, passes = 0, least = 0, rng }) {
	const R = new Set(cells), near = near4(W, H), on = c => near(c).filter(u => R.has(u)), rim = c => { const x = c % W, y = (c / W) | 0; return !x || !y || x === W - 1 || y === H - 1; }, nets = netsOf({ W, H, cells, towns }), more = (c, less) => { const q = [c], met = new Set(q); for (let h = 0; h < q.length && q.length < 16; h++) for (const u of on(q[h])) if (!less.has(u) && !met.has(u)) { met.add(u); q.push(u); } return q.length >= 16; } /* the castle has another road */, out = { off: 0, was: -1, now: 0 };
	for (let turn = 0; turn < 400; turn++) {
		const arms = []; for (const e of R) { if (on(e).length !== 1 || rim(e) || gate(e)) continue; const arm = [e]; let was = e, c = on(e)[0], stop = false; while (!stop) { const n = on(c); if (n.length !== 2 || gate(c) || rim(c)) { stop = true; break; } arm.push(c); const next = n.find(u => u !== was); was = c; c = next; } arms.push({ arm, fork: on(c).length > 2 || (gate(c) && more(c, new Set(arm))) }); }
		out.now = arms.length; if (out.was < 0) out.was = arms.length; if (arms.length <= goal) break;
		const side = sideBySide(W, H, R), few = passages(W, H, R, piece) <= passes, list = arms.filter(a => a.fork).map(a => ({ ...a, over: a.arm.some((c, i) => i && piece(c) !== piece(a.arm[i - 1])), v: 3 * a.arm.filter(c => side.has(c)).length / a.arm.length + 0.5 * rng() })).map(a => ({ ...a, v: a.v - (a.over && few ? 100 : 0) })).sort((p, q) => q.v - p.v);
		let done = false; for (const a of list) { if (a.v < -50) break; if (R.size - a.arm.length < least) continue; const S = new Set(R); for (const c of a.arm) S.delete(c); if (!keepsNets(nets, netsOf({ W, H, cells: S, towns }))) continue; for (const c of a.arm) R.delete(c); out.off += a.arm.length; done = true; break; } if (!done) break;
	}
	return { cells: R, ...out };
}
function oneOfTwo({ W, H, cells, gate, door = () => false, piece = () => 0, towns = [], open, soft = () => false, goal = 3, reach = 6, passes = 0, rng, turns = 14 }) {
	let R = new Set(cells); const near = near4(W, H), from = new Map(), nets = netsOf({ W, H, cells, towns }), rim = c => { const x = c % W, y = (c / W) | 0; return !x || !y || x === W - 1 || y === H - 1; }, share = m => 100 * m.size / Math.max(1, R.size); let side = sideBySide(W, H, R, reach); const out = { joined: 0, was: share(side), now: 0 };
	for (let turn = 0; turn < turns && share(side) > goal; turn++) {
		const pairs = [...side].flatMap(([a, l]) => l.filter(b => a < b && piece(a) === piece(b)).map(b => [rng(), a, b])).sort((p, q) => p[0] - q[0]).slice(0, 160); let best = null; const ways0 = passages(W, H, R, piece);
		for (const [, a, b] of pairs) {
			// over to the other arm by a few tiles of the one ground, beside no road but at its two ends
			const prev = new Map([[a, -1]]), q = [[a, 0]]; let hit = -1; for (let h = 0; h < q.length && hit < 0; h++) { const [c, n] = q[h]; for (const u of near(c)) { if (u === b) { if (c !== a) hit = c; break; } if (n > reach || prev.has(u) || R.has(u) || rim(u) || piece(u) !== piece(a) || !(open(u) || soft(u)) || near(u).some(w => R.has(w) && w !== a && w !== b)) continue; prev.set(u, c); q.push([u, n + 1]); } } if (hit < 0) continue;
			const link = []; for (let c = hit; c !== a; c = prev.get(c)) link.push(c);
			// the ring this closes, and of its stretches between two forks, gates or doors the longest goes
			const back = new Map([[a, -1]]), r = [a]; for (let h = 0; h < r.length && !back.has(b); h++) for (const u of near(r[h])) if (R.has(u) && !back.has(u)) { back.set(u, r[h]); r.push(u); } if (!back.has(b)) continue; const ring = []; for (let c = b; c !== -1; c = back.get(c)) ring.push(c);
			let run = [], runs = []; ring.forEach((c, i) => { if (!i || i === ring.length - 1 || gate(c) || door(c) || near(c).filter(u => R.has(u)).length > 2) { runs.push(run); run = []; } else run.push(c); }); runs = runs.filter(l => l.length >= link.length).sort((p, s) => s.length - p.length).slice(0, 3);
			for (const gone of runs) { const S = new Set(R); for (const c of gone) S.delete(c); for (const c of link) S.add(c); if (!keepsNets(nets, netsOf({ W, H, cells: S, towns }))) continue; const m = sideBySide(W, H, S, reach), ways = passages(W, H, S, piece); if (ways < ways0 && ways < passes) continue; const v = side.size - m.size + 0.3 * (R.size - S.size); if (side.size - m.size >= 3 && (!best || v > best.v)) best = { v, S, m, link, at: a }; }
		}
		if (!best) break; for (const c of best.link) if (!cells.has(c)) from.set(c, best.at); R = best.S; side = best.m; out.joined++;
	}
	out.now = share(side); return { cells: R, from, ...out };
}
/**
 * throughRoads({ W, H, cells, open(c), soft(c), piece(c), want, passes, dear(c), rng, least }) -> { cells, from, laid: roads, tiles, far: [before, after] }
 *   where a net has fewer tiles than its original (`want`), roads are led through the ground that lies farthest from any: from the net out to the middle of it and on to another part of the net, never a road that ends (Shadow Valleys' road rings the whole map and every end stands at a
 *   castle; ours had 288 tiles of 481 and none in three of its lands, S824). A step over the line between two grounds is a passage: where the two have one already it is dear, and the map gets no more than `passes`. far: the farthest a tile of open ground lies from a road
 */
function throughRoads({ W, H, cells, open, soft = () => false, piece = () => 0, want, passes = Infinity, shy = () => false /* no new passage from ground to ground here */, dear = () => 0, rng, least = 9, most = 12 }) {
	const N = W * H, near = near4(W, H), R = new Set(cells), from = new Map(), out = { laid: 0, tiles: 0, far: [0, 0] }, grain = Float32Array.from({ length: N }, () => rng()), rim = c => { const x = c % W, y = (c / W) | 0; return x < 2 || y < 2 || x > W - 3 || y > H - 3; };
	const round = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const line9 = new Int32Array(N), field = (seeds, d = new Int16Array(N).fill(9999), most1 = 9999) => { /* with a field given, the new seeds go into it: the same distances as made anew; none above most1 */ let end = 0; for (const c of seeds) if (d[c]) { d[c] = 0; line9[end++] = c; } for (let h = 0; h < end; h++) { const c = line9[h], x = c % W, y = (c / W) | 0, n = d[c] + 1; if (n > most1) break; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if (x + a < 0 || y + b < 0 || x + a >= W || y + b >= H) continue; const u = c + b * W + a; if (d[u] > n) { d[u] = n; line9[end++] = u; } } } return d; };
	/** The cheapest way from one tile to the road, keeping off `off` (a field of distances to the way laid before); ends(c): a road tile it may end at. */
	const lead = (s, d, off, ends, pairs) => {
		const v = new Float64Array(N).fill(Infinity), by = new Int32Array(N).fill(-1), heap = [], push = (k, c) => { let i = heap.push([k, c]) - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; const a = 2 * i + 1, b = a + 1; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
		v[s] = 0; push(0, s); while (heap.length) { const [k, c] = pop(); if (k > v[c]) continue; if (R.has(c)) { const way = []; for (let u = by[c]; u >= 0; u = by[u]) way.push(u); return { hit: c, way, v: k }; }
			for (const u of near(c)) { const road = R.has(u); if (road ? !ends(u) || near(c).filter(w => R.has(w)).length > 1 : rim(u) || !(open(u) || soft(u))) continue; if (piece(u) !== piece(c) && (road || shy(u) || shy(c))) continue;
				const line = piece(u) !== piece(c) ? (pairs.has(Math.min(piece(u), piece(c)) + '|' + Math.max(piece(u), piece(c))) ? 60 : 10) : 0, t = k + 0.6 + 0.9 * grain[u] + (road || open(u) ? 0 : 1.6) + dear(u) + line + (road ? 0 : d[u] < 2 ? 6 : d[u] < 4 ? 2 : 0) + (off && off[u] < 5 && off[s] !== 9999 && off[u] >= 0 && Math.max(Math.abs(u % W - s % W), Math.abs(((u / W) | 0) - ((s / W) | 0))) > 5 ? 5 : 0); if (t < v[u]) { v[u] = t; by[u] = c; push(t, u); } } }
		return null; };
	// a second round where the first leaves the net well short of the original's: nearer goals, a ring inside one land where the original has such (S882: 649725946 had 355 of 481 tiles and no road in its north snow, and which land went without was chance)
	const refused = new Set(), d = field(R); let round2 = false;
	for (let turn = 0; turn < 160 && out.laid < most && R.size < want; turn++) {
		let far = 0; const list = []; for (let c = 0; c < N; c++) if (d[c] < 9999 && open(c) && !rim(c) && piece(c) >= 0) { if (d[c] > far) far = d[c]; if (d[c] >= least && !refused.has(c)) list.push(c); } if (!turn) out.far[0] = far; out.far[1] = far; far = list.reduce((m, c) => Math.max(m, d[c]), 0);
		// one of the farthest tiles that has open ground round it
		const s = list.filter(c => !refused.has(c) && d[c] >= 0.75 * far && round(c).filter(open).length >= 6).map(c => [d[c] + 3 * rng(), c]).sort((a, b) => b[0] - a[0]).map(v => v[1])[0]; if (s === undefined) { if (!list.length) { if (round2 || R.size >= 0.92 * want) break; round2 = true; refused.clear(); continue; } for (const c of list) if (d[c] >= 0.75 * far) refused.add(c); continue; }
		const no = () => { for (const u of list) if (Math.max(Math.abs(u % W - s % W), Math.abs(((u / W) | 0) - ((s / W) | 0))) <= (round2 ? 3 : 6)) refused.add(u); };
		const pairs = new Set(); for (const c of R) for (const u of near(c)) if (R.has(u) && piece(u) !== piece(c)) pairs.add(Math.min(piece(u), piece(c)) + '|' + Math.max(piece(u), piece(c)));
		const a = lead(s, d, null, () => true, pairs); if (!a) { no(); continue; }
		// the other end: well away from the first, along the road as well as over land
		const met = new Map([[a.hit, 0]]), q = [a.hit]; for (let h = 0; h < q.length; h++) for (const u of near(q[h])) if (R.has(u) && !met.has(u)) { met.set(u, met.get(q[h]) + 1); q.push(u); }
		const own = new Set(a.way), wall = new Set(a.way.slice(0, -1).flatMap(c => [c, ...near(c)]).filter(c => c !== s && !near(s).includes(c))), b = [wall, new Set(a.way.slice(0, -1))].map(w => () => lead2(s, d, field(own, undefined, 5), c => (met.get(c) === undefined || met.get(c) >= (round2 ? 14 : 18)) && Math.max(Math.abs(c % W - a.hit % W), Math.abs(((c / W) | 0) - ((a.hit / W) | 0))) >= 8, pairs, w, open, soft)).reduce((v, f) => v || f(), null);
		if (!b) { no(); continue; } // where the way comes back within five tiles of itself the bend between goes: out and back side by side is no road
		let P = [...a.way, s, ...b.way.slice().reverse()]; const at = (c, u) => Math.max(Math.abs(c % W - u % W), Math.abs(((c / W) | 0) - ((u / W) | 0)));
		let hook = false; for (let n = 0; n < 12; n++) { const list = []; for (let i = 0; i < P.length; i++) for (let j = i + 12; j < P.length; j++) if (at(P[i], P[j]) <= 5) list.push([i, j]); hook = list.length > 0; if (!hook) break; let done = false;
			for (const [i, j] of list.sort((p, q) => q[1] - q[0] - p[1] + p[0]).slice(0, 60)) { const prev = new Map([[P[i], -1]]), q1 = [P[i]]; for (let h = 0; h < q1.length && !prev.has(P[j]); h++) for (const u of near(q1[h])) if (!prev.has(u) && (u === P[j] || (!R.has(u) && piece(u) === piece(P[i]) && (open(u) || soft(u)) && at(u, P[i]) <= 6))) { prev.set(u, q1[h]); q1.push(u); } if (!prev.has(P[j])) continue; const l = []; for (let u = prev.get(P[j]); u !== P[i]; u = prev.get(u)) l.unshift(u); if (l.length >= j - i - 4) continue; P = [...P.slice(0, i + 1), ...l, ...P.slice(j)]; done = true; break; } if (!done) break; }
		if (hook) { no(); continue; } const fresh = new Set(P); if (fresh.size < 12) { no(); continue; }
		// a ring inside one land only where that land is wide and empty: the lead, "no loop inside one land unless two passages need it" (two on Shadow Valleys and two on Daeyan's Ford)
		if (d[s] < (round2 ? 10 : 14) && P.every(c => piece(c) === piece(s))) { no(); continue; } if (R.size + fresh.size > 1.12 * want) { no(); continue; }
		const S = new Set([...R, ...fresh]); if (passages(W, H, S, piece) > passes) { no(); continue; }
		for (const c of fresh) { R.add(c); if (!cells.has(c)) from.set(c, a.hit); } out.laid++; out.tiles += fresh.size; out.far[1] = field(fresh, d).reduce((m, v, c) => (v < 9999 && open(c) && !rim(c) && piece(c) >= 0 && v > m ? v : m), 0);
	}
	return { cells: R, from, ...out };
	function lead2(s, d, off, ends, pairs, shutW, o, z) { const open0 = open, soft0 = soft; open = c => !shutW.has(c) && o(c); soft = c => !shutW.has(c) && z(c); const r = lead(s, d, off, ends, pairs); open = open0; soft = soft0; return r; }
}
/**
 * A road that goes out and back round nothing goes straight over: where two of its tiles lie at most four steps apart over open ground and at least four steps farther apart along it, with no fork, door or gate between them, the link replaces the way round (a castle's road went
 * three tiles down, two across and three up again, seed 649725917 at 9,65, S824). shortcuts({ W, H, cells, open(c), soft(c), piece(c), keep(c), at(c): where such a bend may begin }) -> { cells, from, cut: bends taken out, off: tiles fewer }
 */
function shortcuts({ W, H, cells, open, soft = () => false, piece = () => 0, keep = () => false, at = () => true }) {
	const R = new Set(cells), near = near4(W, H), on = c => near(c).filter(u => R.has(u)), from = new Map(), out = { cut: 0, off: 0 };
	for (let turn = 0; turn < 60; turn++) { let best = null;
		for (const a of R) if (at(a)) for (const first of on(a)) { const way = [a, first]; while (way.length < 26) { const c = way[way.length - 1]; if (keep(c) || on(c).length !== 2) break; way.push(on(c).find(u => u !== way[way.length - 2])); }
			for (let k = way.length - 1; k >= 6; k--) { const b = way[k], far = Math.abs(a % W - b % W) + Math.abs(((a / W) | 0) - ((b / W) | 0)); if (far > 4 || k < far + 4 || (best && k - far <= best.v) || piece(a) !== piece(b)) continue; const own = new Set(way.slice(0, k + 1)), prev = new Map([[a, -1]]), q = [[a, 0]]; let ok = false;
				for (let h = 0; h < q.length && !ok; h++) { const [c, n] = q[h]; for (const u of near(c)) { if (u === b && c !== a) { prev.set(u, c); ok = true; break; } if (n >= far + 1 || prev.has(u) || R.has(u) || piece(u) !== piece(a) || !(open(u) || soft(u)) || near(u).some(w => R.has(w) && !own.has(w))) continue; prev.set(u, c); q.push([u, n + 1]); } }
				if (!ok) continue; const link = []; for (let u = prev.get(b); u !== a; u = prev.get(u)) link.push(u); if (link.length < k - 3) best = { v: k - link.length - 1, link, gone: way.slice(1, k), at: a }; } }
		if (!best || best.v < 4) break; for (const c of best.gone) R.delete(c); for (const c of best.link) { R.add(c); if (!cells.has(c)) from.set(c, best.at); } out.cut++; out.off += best.gone.length - best.link.length; }
	return { cells: R, from, ...out };
}
/** The ends of road that stand at no castle and not at the map's edge. */
const endsOf = ({ W, H, cells, gate }) => { const near = near4(W, H); let n = 0; for (const c of cells) { const x = c % W, y = (c / W) | 0; if (x && y && x < W - 1 && y < H - 1 && !gate(c) && near(c).filter(u => cells.has(u)).length === 1) n++; } return n; };
/**
 * The through roads drawn a few times: the first draw stands unless another comes at least 20 points nearer to the original. A point is a tile of road up to the original's number; a land of 60 tiles and more that the road comes to over one passage only costs 25 (on seed 649725946 the
 * road round the map had left out the land in the north-east by chance, S882). fullestRoads(the same, { draws, rngs(k) }) -> what throughRoads gives, and draw: which one, lone: its lands with one passage.
 */
function fullestRoads(args, { draws = 6, rngs }) {
	const { W, H, piece = () => 0, want } = args, size = new Map(); for (let c = 0; c < W * H; c++) size.set(piece(c), (size.get(piece(c)) || 0) + 1);
	const lone = R => { const ways = new Map(); for (const c of R) if (piece(c) >= 0 && size.get(piece(c)) >= 60 && !ways.has(piece(c))) ways.set(piece(c), []); for (const c of R) for (const u of [c + 1, c + W]) { if (!R.has(u) || (u === c + 1 && c % W === W - 1) || piece(c) === piece(u)) continue; for (const k of [piece(c), piece(u)]) { const l = ways.get(k); if (l && !l.some(d => Math.max(Math.abs(d % W - c % W), Math.abs(((d / W) | 0) - ((c / W) | 0))) <= 2)) l.push(c); } } return [...ways.values()].filter(l => l.length === 1).length; };
	let best = null, first = 0; for (let k = 0; k < draws; k++) { const e = throughRoads({ ...args, cells: new Set(args.cells), rng: k ? rngs(k) : args.rng }), l = lone(e.cells), v = Math.min(want, e.cells.size) - 25 * l; if (!k) first = v; if (!best || v > Math.max(best.v, first + 19)) best = { v, e, l, k }; if (!best.l && best.v >= 0.92 * want) break; }
	return { ...best.e, draw: best.k, lone: best.l };
}
/**
 * Small boxes of road: of two ways from one fork to the next that together are `most` tiles and fewer, the longer one goes, or the one without a door on it (the Reviewer, 2026-12-30: "road boxes at the lane's ends"). Returns { cells: Set, off, boxes }.
 */
function noBoxes({ W, H, cells, door = () => false, most = 30 }) {
	const R = new Set(cells), near = near4(W, H), on = c => near(c).filter(u => R.has(u)), out = { off: 0, boxes: 0 };
	for (let turn = 0; turn < 40; turn++) {
		const ways = [], seen = new Set(); for (const a of R) { if (on(a).length < 3) continue; for (const s of on(a)) { if (on(s).length > 2 || seen.has(s)) continue; const w = [a, s]; for (let was = a, c = s; ;) { seen.add(c); const n = on(c).find(u => u !== was); if (n === undefined) break; w.push(n); if (on(n).length > 2 || n === a) break; was = c; c = n; } if (on(w[w.length - 1]).length > 2) ways.push(w); } }
		const round = w => { const own = new Set(w.slice(1, -1)), b = w[w.length - 1], d = new Map([[w[0], 0]]), q = [w[0]]; if (w[0] === b) return 0; for (let h = 0; h < q.length; h++) { if (d.get(q[h]) > most) return Infinity; for (const u of on(q[h])) { if (own.has(u) || d.has(u)) continue; if (u === b) return d.get(q[h]) + 1; d.set(u, d.get(q[h]) + 1); q.push(u); } } return Infinity; };
		const hit = ways.filter(w => w.length >= 3 && !w.slice(1, -1).some(door)).map(w => [w.length - 1 + round(w), w]).filter(v => v[0] <= most).sort((p, q) => q[1].length - p[1].length)[0]; if (!hit) break;
		for (const c of hit[1].slice(1, -1)) { R.delete(c); out.off++; } out.boxes++;
	}
	return { cells: R, ...out };
}

module.exports = { noBoxes, fullestRoads, shortcuts, throughRoads, spareArms, oneOfTwo, sideBySide, endsOf };
