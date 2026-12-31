'use strict';
/**
 * woodshape.js - the outline of a planned map's woods as ONE original's (S752, 2026-12-26). Steps that each mend one count undo each other: fraying the straight edges made the woods thin, thickening them made blocks, and two counts together still told 97 squares
 * of ours in 100 from the originals'. So all counts are kept at once, exactly, while single tiles change, and a change stays when the counts together come nearer to the original's.
 *
 * woods({ W, H, land(c), wood(c), full(c) }) -> { flip(c), features(), wood, full }   the counts of a mask; land: a dry tile; wood: scenery; full: blocked by scenery or a building. Water and the rim of the map count as full
 * NAMES, the counts, in percent: share of the land under scenery; of the scenery no2, no3 (in no full 2x2, 3x3), in4, in6 (in a full 4x4, 6x6), above (open above), columns (open left and right), rows (open above and below), flat (in the middle of three with open
 *   ground above or below), steep (the same to the left or right); of the open ground lanes (shut left and right), alleys (shut above and below), open3, open5 (in an open 3x3, 5x5); and to 1,000 tiles of land necks (a mass one tile wide, wood going on on
 *   both sides) and apart (masses, touching at a corner at least, less the pockets of ground they shut in: Euler's number, read off the squares of two). With twice the originals' necks the woods hung together: the largest mass was 68 and 77 percent of
 *   the scenery of a square of 36 by 36 tiles, theirs 45 and 49 (massown.js, two sets of 14 maps)
 * shapeTo({ W, H, land, wood, full, goal, may(c), fill(c), clear(c), rng, tries }) -> { from, to, cost: [from, to], filled, cleared }   goal: the counts asked for, null where none; may(c): the tile may change at all; fill(c), clear(c): do it or return false
 */
const NAMES = ['share', 'no2', 'no3', 'in4', 'in6', 'above', 'columns', 'rows', 'flat', 'steep', 'lanes', 'alleys', 'open3', 'open5', 'necks', 'apart'];
// how far a count may be off, in points, to weigh as much as another: a fifth of what the middle eight tenths of the originals span (woodfeat.js)
const SCALE = [1.5, 1.8, 3.9, 6.5, 8.5, 2.6, 0.6, 1.2, 0.7, 0.25, 2.7, 4.4, 7.8, 1, 1.4, 6.7];
const KS = [2, 3, 4, 6], KO = [3, 5], P = 6;

function woods({ W, H, land, wood, full }) {
	const Q = W + 2 * P, R = H + 2 * P, N = Q * R, D = new Uint8Array(N), T = new Uint8Array(N), F = new Uint8Array(N).fill(1), at = c => ((c / W | 0) + P) * Q + c % W + P;
	for (let c = 0; c < W * H; c++) if (land(c)) { const i = at(c); D[i] = 1; T[i] = wood(c) ? 1 : 0; F[i] = T[i] || full(c) ? 1 : 0; }
	const open = i => D[i] && !F[i], sum = new Int32Array(NAMES.length), local = [0, 0, 0, 0, 0, 0, 0, 0];   // local: above, columns, rows, flat, steep, lanes, alleys, necks
	let nD = 0, nT = 0, nO = 0; for (let i = 0; i < N; i++) if (D[i]) { nD++; if (T[i]) nT++; if (!F[i]) nO++; }
	const inside = i => { const x = i % Q, y = (i / Q) | 0; return x > 0 && y > 0 && x < Q - 1 && y < R - 1; };
	const count = (i, s) => { if (!D[i] || !inside(i)) return;
		if (T[i]) { const u = open(i - Q), d = open(i + Q), l = open(i - 1), r = open(i + 1); if (u) local[0] += s; if (l && r) { local[1] += s; if (T[i - Q] && T[i + Q]) local[7] += s; } if (u && d) { local[2] += s; if (T[i - 1] && T[i + 1]) local[7] += s; }
			if ((u && T[i - 1] && T[i + 1] && open(i - Q - 1) && open(i - Q + 1)) || (d && T[i - 1] && T[i + 1] && open(i + Q - 1) && open(i + Q + 1))) local[3] += s;
			if ((l && T[i - Q] && T[i + Q] && open(i - Q - 1) && open(i + Q - 1)) || (r && T[i - Q] && T[i + Q] && open(i - Q + 1) && open(i + Q + 1))) local[4] += s;
		} else if (!F[i]) { if (F[i - 1] && F[i + 1]) local[5] += s; if (F[i - Q] && F[i + Q]) local[6] += s; } };
	for (let i = 0; i < N; i++) count(i, 1);
	// four times masses less pockets: every square of two with one tile of wood adds one, with three takes one off, with two across a corner takes two
	let euler = 0; const EU = [0, 1, 1, 0, 1, 0, -2, -1, 1, -2, 0, -1, 0, -1, -1, 0], square = i => EU[T[i] + 2 * T[i + 1] + 4 * T[i + Q] + 8 * T[i + Q + 1]], round4 = i => square(i) + square(i - 1) + square(i - Q) + square(i - Q - 1); for (let y = 0; y + 1 < R; y++) for (let x = 0; x + 1 < Q; x++) euler += square(y * Q + x);
	// windows: how many of its tiles are full (or open), and how many whole windows lie over a tile
	const win = (ks, is, member) => ks.map(k => { const n = new Uint8Array(N), over = new Uint8Array(N); let m = 0; for (let y = 0; y + k <= R; y++) for (let x = 0; x + k <= Q; x++) { let a = 0; for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) if (is((y + v) * Q + x + u)) a++; const i = y * Q + x; n[i] = a; if (a === k * k) for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) over[i + v * Q + u]++; } for (let i = 0; i < N; i++) if (member(i) && over[i]) m++; return { k, n, over, m }; });
	const shut = win(KS, i => F[i], i => T[i]), wide = win(KO, open, open);
	const change = (g, i, add, member) => { const { k, n, over } = g, x = i % Q, y = (i / Q) | 0; for (let b = Math.max(0, y - k + 1); b <= y && b + k <= R; b++) for (let a = Math.max(0, x - k + 1); a <= x && a + k <= Q; a++) { const j = b * Q + a; if (add) { if (++n[j] === k * k) for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const t = j + v * Q + u; if (!over[t]++ && member[t]) g.m++; } } else if (n[j]-- === k * k) for (let v = 0; v < k; v++) for (let u = 0; u < k; u++) { const t = j + v * Q + u; if (!--over[t] && member[t]) g.m--; } } };
	const O = new Uint8Array(N); for (let i = 0; i < N; i++) O[i] = open(i) ? 1 : 0;
	/** An open tile becomes wood, or a tile of wood open ground. */
	const flip = c => { const i = at(c), on = !T[i]; euler -= round4(i); for (let b = -Q; b <= Q; b += Q) for (let a = -1; a <= 1; a++) count(i + b + a, -1);
		if (on) { for (const g of wide) { if (g.over[i]) g.m--; } O[i] = 0; for (const g of wide) change(g, i, false, O); for (const g of shut) change(g, i, true, T); T[i] = F[i] = 1; for (const g of shut) if (g.over[i]) g.m++; nT++; nO--; }
		else { for (const g of shut) if (g.over[i]) g.m--; T[i] = 0; for (const g of shut) change(g, i, false, T); F[i] = 0; for (const g of wide) change(g, i, true, O); O[i] = 1; for (const g of wide) if (g.over[i]) g.m++; nT--; nO++; }
		euler += round4(i); for (let b = -Q; b <= Q; b += Q) for (let a = -1; a <= 1; a++) count(i + b + a, 1); };
	const features = () => { const t = 100 / Math.max(1, nT), o = 100 / Math.max(1, nO); return [100 * nT / Math.max(1, nD), 100 - t * shut[0].m, 100 - t * shut[1].m, t * shut[2].m, t * shut[3].m, t * local[0], t * local[1], t * local[2], t * local[3], t * local[4], o * local[5], o * local[6], o * wide[0].m, o * wide[1].m, 1000 * local[7] / Math.max(1, nD), 250 * euler / Math.max(1, nD)]; };
	return { flip, features, isWood: c => T[at(c)] === 1, isOpen: c => O[at(c)] === 1, thin: c => { const i = at(c); return T[i] === 1 && !shut[1].over[i]; } };
}

/** Which mass every tile of wood is in, kept while tiles change: join(c) says whether wood at c would grow two masses of `least` tiles and more together, add(c) and off(c) keep it. What falls apart keeps its number: it may grow together again. */
function massBook({ W, H }, is, least) {
	const of = new Int32Array(W * H).fill(-1), size = []; massesIn({ W, H }, is).forEach((m, k) => { size[k] = m.length; for (const c of m) of[c] = k; });
	const round = c => { const x = c % W, y = (c / W) | 0, s = new Set(); for (let b = Math.max(0, y - 1); b <= Math.min(H - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(W - 1, x + 1); a++) if (of[b * W + a] >= 0) s.add(of[b * W + a]); return [...s]; };
	return { join: c => round(c).filter(k => size[k] >= least).length > 1, off: c => { if (of[c] >= 0) size[of[c]]--; of[c] = -1; }, add: c => { const l = round(c).sort((a, b) => size[b] - size[a]); if (!l.length) { l.push(size.length); size.push(0); } const k = l[0]; of[c] = k; size[k]++;
		for (const j of l.slice(1)) { const q = [c], seen = new Set(q); for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = Math.max(0, y - 1); b <= Math.min(H - 1, y + 1); b++) for (let a = Math.max(0, x - 1); a <= Math.min(W - 1, x + 1); a++) { const u = b * W + a; if (of[u] === j && !seen.has(u)) { seen.add(u); q.push(u); } } } for (const u of seen) if (of[u] === j) { of[u] = k; size[k]++; size[j]--; } } } };
}

function shapeTo({ W, H, land, wood, full, goal, may = () => true, fill, clear, country = null, near = [], rng, tries = 40, apart = 0 }) {
	// apart: no two masses of so many tiles grow together (after partTo)
	const book = apart ? massBook({ W, H }, wood, apart) : null; if (book) { const f0 = fill, c0 = clear; fill = (c, back) => { if (!back && book.join(c)) return false; const ok = f0(c, back); if (ok || back) book.add(c); return ok; }; clear = (c, back) => { const ok = c0(c, back); if (ok || back) book.off(c); return ok; }; }
	const M = woods({ W, H, land, wood, full }), of = new Int16Array(W * H).fill(-1), size = [], first = [], open = []; let all = 0, bare0 = 0, bare = 0;
	for (let c = 0; c < W * H; c++) { if (!land(c)) continue; all++; const o = M.isOpen(c) ? 1 : 0, z = country ? country(c) : -1; bare0 += o; if (!(z >= 0)) continue; of[c] = z; size[z] = (size[z] || 0) + 1; first[z] = (first[z] || 0) + o; } first.forEach((v, z) => { open[z] = v; }); bare = bare0; const lands = Object.keys(size).map(Number), round = near.map(q => { let n = 0, o = 0; for (let c = 0; c < W * H; c++) if (q.weight[c]) { n += q.weight[c]; if (M.isOpen(c)) o += q.weight[c]; } return { ...q, n, o }; }).filter(q => q.n);
	const flip = c => { M.flip(c); const w = M.isWood(c) ? -1 : 1; bare += w; if (of[c] >= 0) open[of[c]] += w; for (const q of round) if (q.weight[c]) q.o += w * q.weight[c]; };
	// and no start's country gains or loses open ground against the others': each may be off by a hundredth and a half of itself
	const cost = () => { const f = M.features(); let s = 0, l = 0; for (let j = 0; j < f.length; j++) if (goal[j] !== null && goal[j] !== undefined) s += ((f[j] - goal[j]) / SCALE[j]) ** 2; for (const z of lands) l += ((open[z] - first[z] - (bare - bare0) * size[z] / all) / (0.015 * size[z])) ** 2; for (const q of round) s += ((100 * q.o / q.n - q.goal) / 4) ** 2; return s + l / Math.max(1, lands.length); };
	const cells = []; for (let c = 0; c < W * H; c++) if (land(c) && may(c)) cells.push(c); const out = { from: M.features(), to: null, cost: [cost(), 0], filled: 0, cleared: 0 }; if (!cells.length) { out.to = out.from; out.cost[1] = out.cost[0]; return out; }
	const inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H, free = new Uint8Array(W * H); for (const c of cells) free[c] = 1; let now = out.cost[0]; const rounds = tries * cells.length;
	for (let n = 0; n < rounds && now > 0.15; n++) {
		const c = cells[(rng() * cells.length) | 0], x = c % W, y = (c / W) | 0, isT = M.isWood(c); if (!isT && !M.isOpen(c)) continue; let beside = false; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (inMap(x + a, y + b) && (isT ? M.isOpen((y + b) * W + x + a) : !M.isOpen((y + b) * W + x + a))) { beside = true; break; } if (!beside) continue;
		const set = [c], u = rng();
		if (!isT && u < 0.45) {   // what a square of two, three or four lacks, at once
			const k = 2 + ((rng() * 3) | 0), x0 = x - ((rng() * k) | 0), y0 = y - ((rng() * k) | 0); let ok = true; for (let v = 0; v < k && ok; v++) for (let w = 0; w < k; w++) { const p = x0 + w, q = y0 + v; if (!inMap(p, q)) continue; const d = q * W + p; if (d === c || !M.isOpen(d)) continue; if (!free[d] || set.length >= 5) { ok = false; break; } set.push(d); } if (!ok) continue;
		} else if (u > 0.6) {   // a tile here for a tile there
			const d = cells[(rng() * cells.length) | 0]; if (d === c || M.isWood(d) === isT || (isT && !M.isOpen(d))) continue; const p = d % W, q = (d / W) | 0; let near = false; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (inMap(p + a, q + b) && (isT ? !M.isOpen((q + b) * W + p + a) : M.isOpen((q + b) * W + p + a))) near = true; if (!near) continue; set.push(d);
		}
		for (const d of set) flip(d); const then = cost(), heat = 0.02 * (1 - n / rounds) ** 2; if (then >= now && !(heat > 0 && rng() < Math.exp((now - then) / heat))) { for (const d of set) flip(d); continue; }
		// what the counts like has to suit the map too, tile by tile; one refused and the whole change is off
		const done = []; let ok = true; for (const d of set) { if (M.isWood(d) ? fill(d) : clear(d)) done.push(d); else { ok = false; break; } }
		if (!ok) { for (const d of done.reverse()) { flip(d); if (M.isWood(d)) fill(d, true); else clear(d, true); } for (const d of set) if (!done.includes(d)) flip(d); continue; }
		for (const d of set) if (M.isWood(d)) out.filled++; else out.cleared++; now = then;
	}
	out.to = M.features(); out.cost[1] = now; out.near = round.map(q => 100 * q.o / q.n); return out;
}

/** The masses a set of tiles falls into, touching at an edge or a corner, within the box x0, y0, w, h: [[tile, ..], ..]. */
function massesIn({ W, H }, is, x0 = 0, y0 = 0, w = W, h = H) {
	const seen = new Uint8Array(W * H), out = []; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const c0 = y * W + x; if (seen[c0] || !is(c0)) continue; const q = [c0]; seen[c0] = 1;
		for (let k = 0; k < q.length; k++) { const u = q[k] % W, v = (q[k] / W) | 0; for (let b = Math.max(y0, v - 1); b <= Math.min(y0 + h - 1, v + 1); b++) for (let a = Math.max(x0, u - 1); a <= Math.min(x0 + w - 1, u + 1); a++) { const c = b * W + a; if (!seen[c] && is(c)) { seen[c] = 1; q.push(c); } } } out.push(q); } return out;
}

/**
 * The woods in several masses instead of one. In a square of 36 by 36 tiles the largest mass has 22 to 96 percent of the scenery, from original to original, 53 at the middle; ours had 68 and 77 on two sets of maps and 1.5 masses of 26 tiles and more to
 * 1,000 tiles where their originals had 4.9 (massown.js, 2026-12-26): the woods inside a country had grown onto the walls between the lands. So the largest mass is cut where it is narrow, straight across from one open tile to another, until the squares
 * come to the original's mean. clear(c) refuses what would join two lands or two grounds that a stack keeps apart, so a cut opens nothing that was not open; fill(c, true) puts a tile back. goal: percent. Returns { from, to, cuts, tiles }.
 */
function partTo({ W, H, land, wood, goal, clear, fill, most = 80, wide = 4 }) {
	const N = W * H, S = 36, T = Uint8Array.from({ length: N }, (_, c) => (wood(c) ? 1 : 0)), squares = [], no = new Set(), out = { from: 0, to: 0, cuts: 0, tiles: 0 };
	const read = q => { const l = massesIn({ W, H }, c => T[c], q.x, q.y, q.w, q.h); let all = 0; q.cells = []; for (const m of l) { all += m.length; if (m.length > q.cells.length) q.cells = m; } q.share = all ? 100 * q.cells.length / all : 0; q.dead = false; };
	for (let y = 0; y === 0 || y + S <= H; y += S / 2) for (let x = 0; x === 0 || x + S <= W; x += S / 2) { const w = Math.min(S, W), h = Math.min(S, H); let d = 0; for (let v = y; v < y + h; v++) for (let u = x; u < x + w; u++) if (land(v * W + u)) d++; if (d >= 0.75 * w * h) { const q = { x, y, w, h }; read(q); squares.push(q); } }
	const mean = () => squares.reduce((n, q) => n + q.share, 0) / Math.max(1, squares.length); out.from = out.to = mean();
	while (squares.length && out.cuts < most && (out.to = mean()) > goal + 1) {
		const q = squares.filter(s => !s.dead).sort((a, b) => b.share - a.share)[0]; if (!q) break; const mass = new Set(q.cells), inside = (x, y) => x >= q.x && y >= q.y && x < q.x + q.w && y < q.y + q.h; let best = null;
		for (const c of q.cells) for (const [dx, dy] of [[1, 0], [0, 1]]) {
			const x = c % W, y = (c / W) | 0; if (!inside(x - dx, y - dy) || T[c - dx - dy * W] || !land(c - dx - dy * W)) continue; const line = [c]; let u = x + dx, v = y + dy; while (inside(u, v) && T[v * W + u] && line.length <= wide) { line.push(v * W + u); u += dx; v += dy; }
			if (line.length > wide || !inside(u, v) || !land(v * W + u) || no.has(`${c} ${line.length} ${dx}`)) continue; const cut = new Set(line), side = []; for (const t of line) { const s = dx ? t - W : t - 1; if (mass.has(s) && !cut.has(s)) side.push(s); } if (!side.length) continue;
			// how much lies on the one side of it, without going round
			const l = [side[0]], seen = new Set(l); for (let k = 0; k < l.length; k++) { const a = l[k] % W, b = (l[k] / W) | 0; for (let j = b - 1; j <= b + 1; j++) for (let i = a - 1; i <= a + 1; i++) { const t = j * W + i; if (inside(i, j) && mass.has(t) && !cut.has(t) && !seen.has(t)) { seen.add(t); l.push(t); } } }
			const less = Math.min(l.length, q.cells.length - line.length - l.length), worth = less - 7 * line.length; if (less >= 20 && (!best || worth > best.worth)) best = { worth, line, key: `${c} ${line.length} ${dx}` }; }
		if (!best) { q.dead = true; continue; }
		const done = []; for (const c of best.line) { if (!clear(c)) break; done.push(c); T[c] = 0; } if (done.length < best.line.length) { for (const c of done.reverse()) { fill(c, true); T[c] = 1; } no.add(best.key); continue; }
		out.cuts++; out.tiles += done.length; for (const s of squares) if (done.some(c => c % W >= s.x && c % W < s.x + s.w && c >= s.y * W && c < (s.y + s.h) * W)) read(s);
	}
	return out;
}

module.exports = { woods, shapeTo, partTo, massesIn, NAMES, SCALE };
