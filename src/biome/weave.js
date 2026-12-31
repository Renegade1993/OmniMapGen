/**
 * weave.js - a template's grounds woven as its original scenario has them (S730, S725; the player, 2026-12-22: "we need to continue working on all the templates presented here").
 *
 * The scenario Golems Aplenty is one dirt land of 3,000 tiles that runs through the whole surface, with 13 patches of grass in it (17 to 371 tiles, the largest round two of the four starting towns, 28 percent of the ground) and three
 * fields of snow in the south (207, 207 and 290 tiles), the Tower town in the middle one. The random-map template of that name gives every zone one ground of its own, and starts 2 to 4 their town's, so a map was five lands
 * with hard borders. No start stands on a spot (S746, the player: "THERE'S A COUPLE CASTLES IN MICROBIOMES"): one of the scenario's four stands on 371 tiles of grass, three on the dirt. Its Tower town stands on 207 tiles of snow, and so does ours.
 * mod/template-settings.json `ground` says for a template: `lead`, the ground every surface zone is laid with; `woven`, a second ground in patches; `fields`, a third round the neutral town, `townLand`, the smallest land a start stands on.
 *
 * Runs on the finished plan, when only the look of the ground is still open: no road, way, guard or object is touched, the scenery is laid anew on the same tiles afterwards (artpass.js), for the ground each tile has.
 */
'use strict';

/**
 * Patches by growth: from a seed tile the nearest tile by a cost of its own (a rough noise) joins until the patch has its size, so that its rim is ragged and no two are alike.
 * W, H; land(c): dry open or blocked ground; rng; lead, woven: { ground, share, sizes: [least, most] } or null, fields: { ground, share, count } or null, as ground codes;
 * towns: the gates of all towns of the surface; townLand: the tiles a land with a start on it has at least (0: not asked), and a start lies wholly in a patch of grass or wholly out of it;
 * fits(c, ground): whether what stands at the tile has a picture for that ground (a tree of knowledge has none for snow: its place stays the leading ground's; R130);
 * starts: tiles of the starting towns; heart: the tile of the neutral town the fields lie round, or -1; far(c): whether a field may lie there. Returns { ground: Array per tile (null off the land), stats }.
 */
function weaveGrounds({ W, H, land, rng, lead, woven = null, fields = null, starts = [], heart = -1, far = () => true, towns = [], townLand = 0, fits = () => true }) {
	const N = W * H, out = new Array(N).fill(null), all = []; for (let c = 0; c < N; c++) if (land(c)) { out[c] = lead; all.push(c); }
	const stats = { land: all.length, woven: [], fields: [] }; if (!all.length) return { ground: out, stats };
	const xy = c => [c % W, (c / W) | 0], apart = (a, b) => { const [x, y] = xy(a), [u, v] = xy(b); return Math.hypot(x - u, y - v); };
	const four = (c, fn) => { const [x, y] = xy(c); if (x) fn(c - 1); if (x < W - 1) fn(c + 1); if (y) fn(c - W); if (y < H - 1) fn(c + W); };
	const near = (c, r, fn) => { const [x, y] = xy(c); for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H) fn((y + dy) * W + x + dx); };
	// a noise of two sizes, a value a lattice point, read between them: the rim bends over eight tiles and frays over three
	const lattice = step => { const w = Math.ceil(W / step) + 2, h = Math.ceil(H / step) + 2, v = Float64Array.from({ length: w * h }, () => rng()); return c => { const [x, y] = xy(c), i = Math.floor(x / step), j = Math.floor(y / step), a = x / step - i, b = y / step - j, at = (p, q) => v[(j + q) * w + i + p]; return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b; }; };
	// a town and the ground its picture stands on, with a tile round it
	const boxOf = s => { const [gx, gy] = xy(s), b = []; for (let y = gy - 7; y <= gy + 3; y++) for (let x = gx - 5; x <= gx + 5; x++) if (x >= 0 && y >= 0 && x < W && y < H && out[y * W + x] !== null) b.push(y * W + x); return b; };
	if (townLand) starts = starts.map(s => towns.find(t => apart(t, s) <= 4) ?? s);   // the seat's place may be the town's anchor, the box is laid by its gate
	const boxes = townLand ? [...new Set(starts)].map(s => [s, new Set(boxOf(s))]) : [], town = new Set(boxes.flatMap(([, b]) => [...b]));
	const joined = s => { const code = out[s], q = [s], seen = new Set(q); for (let h = 0; h < q.length; h++) four(q[h], n => { if (!seen.has(n) && out[n] === code) { seen.add(n); q.push(n); } }); return q; };
	const grow = (seed, size, code, may) => {
		const wide = lattice(8), fine = lattice(3), open = new Map([[seed, 0]]), mine = [], has = new Set();
		while (open.size && mine.length < size) {
			let best = -1, low = Infinity; for (const [c, v] of open) if (v < low) { low = v; best = c; }
			open.delete(best); has.add(best); mine.push(best);
			four(best, n => { if (!has.has(n) && !open.has(n) && may(n)) open.set(n, apart(seed, n) * (0.25 + 1.9 * wide(n) + 0.5 * fine(n))); });
		}
		// a tile with three sides in the patch joins it, one that hangs on by a single side leaves: a ground one tile wide has no edge pictures
		for (let k = 0; k < 2; k++) { for (const c of mine) four(c, n => { if (has.has(n) || !may(n)) return; let s = 0; four(n, q => { if (has.has(q)) s++; }); if (s >= 3) { has.add(n); mine.push(n); } }); for (const c of mine) if (has.has(c)) { let s = 0; four(c, q => { if (has.has(q)) s++; }); if (s < 2) has.delete(c); } }
		const kept = [...new Set(mine)].filter(c => has.has(c)); for (const c of kept) out[c] = code; return kept.length;
	};
	// two patches keep two tiles of the leading ground between them
	const clear = (c, r) => { let ok = out[c] === lead; near(c, r, n => { if (out[n] !== null && out[n] !== lead) ok = false; }); return ok; };
	const step = (from, r) => { let best = -1, d = Infinity; near(from, r, n => { if (out[n] === lead && apart(from, n) < d) { d = apart(from, n); best = n; } }); return best; };

	if (fields && heart >= 0 && fields.count > 0) {
		const each = fields.share * all.length / fields.count, seeds = [heart], gap = 1.9 * Math.sqrt(each);
		// the others as near the first as they fit, away from the starts
		const spots = all.filter(c => far(c) && fits(c, fields.ground) && starts.every(s => apart(s, c) > 0.8 * Math.sqrt(each)));
		while (seeds.length < fields.count) { const fit = spots.filter(c => seeds.every(s => apart(s, c) >= gap)); if (!fit.length) break; const rank = new Map(fit.map(c => [c, apart(heart, c) * (0.85 + 0.3 * rng())])); seeds.push(fit.reduce((a, b) => (rank.get(b) < rank.get(a) ? b : a))); }
		// a field shut in by buildings that have no picture for its ground comes out as a scrap: it is taken back and laid from another place, four times at most (seed 809101: a third field of no tile at all)
		for (const s0 of seeds) {
			let best = 0, kept = null; const size = Math.round(each * (0.85 + 0.3 * rng())), was = out.slice();
			for (let k = 0, s = s0; k < 5 && s >= 0; k++) {
				const from = out[s] === lead && fits(s, fields.ground) ? s : step(s, 6); let got = 0; if (from >= 0) got = grow(from, size, fields.ground, c => out[c] === lead && far(c) && fits(c, fields.ground) && clear(c, 1));
				if (got > best) { best = got; kept = out.slice(); } for (let c = 0; c < N; c++) out[c] = was[c]; if (best >= 0.7 * size || s0 === heart) break;
				const fit = spots.filter(c => clear(c, 3) && seeds.every(q => q === s0 || apart(q, c) >= 0.75 * gap)); s = fit.length ? fit[(rng() * fit.length) | 0] : -1;
			}
			if (kept) { for (let c = 0; c < N; c++) out[c] = kept[c]; stats.fields.push(best); }
		}
	}
	if (woven) {
		const [least, most] = woven.sizes, goal = woven.share * all.length; let had = 0;
		const turn = rng(); let k = 0; const size = big => Math.round(big ? most * (0.55 + 0.45 * rng()) : least * Math.pow(most / least, (turn + 0.618 * k++) % 1));   // small, middling and large ones by turns, so that no map draws large ones alone
		const lay = (from, n) => { if (from < 0) return; const got = grow(from, Math.min(n, Math.round(goal - had)), woven.ground, c => out[c] === lead && clear(c, 1) && !town.has(c) && fits(c, woven.ground)); had += got; if (got) stats.woven.push(got); };
		// a start's patch: a country with the whole town in it, or none
		const country = s => {
			const box = (boxes.find(([t]) => t === s) || [s, new Set(boxOf(s))])[1], theirs = c => town.has(c) && !box.has(c); if ([...box].some(c => out[c] !== lead)) return; const was = out.slice();
			grow(s, Math.round(townLand * (1.1 + 0.25 * rng())), woven.ground, c => out[c] === lead && clear(c, 1) && !theirs(c) && fits(c, woven.ground)); for (const c of box) out[c] = woven.ground;
			const got = joined(s).length; if (got < townLand) { for (let c = 0; c < N; c++) out[c] = was[c]; return; } had += got; stats.woven.push(got);
		};
		// one start of four in a patch, as there (its gate on 371 tiles of grass, the other three on the dirt); where no smallest land is asked, every other one
		const order = starts.map(s => [rng(), s]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
		for (const s of order.slice(0, Math.ceil(order.length / (townLand ? 4 : 2)))) { if (townLand) { if (had + townLand < goal) country(s); continue; } const at = step(s, 7); if (had < goal && at >= 0 && clear(at, 2)) lay(at, size(true)); }
		for (let tries = 0; tries < 400 && goal - had >= least; tries++) { const c = all[(rng() * all.length) | 0]; if (!town.has(c) && clear(c, 3)) lay(c, size(false)); }
	}
	return { ground: out, stats };
}

module.exports = { weaveGrounds };
