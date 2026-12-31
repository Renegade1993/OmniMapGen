'use strict';
/**
 * groundpatches.js - patches of another ground inside the countries of a planned map (S752). Read on 23 originals of Open Country's kind (freepatches.js, 2026-12-25): besides the grounds their towns stand on they have 0 / 3 / 12
 * pieces of another ground to 72 by 72 tiles, 24 / 79 / 479 tiles large, 43 percent of them at the map's edge, 7 / 17 / 34 steps from a castle, 12 percent of the land; ours had none, a country was one ground from border to border
 * and the commonest ground took 78 percent of the land, theirs 45.
 *
 * Round a player's castle the ground stays one on two maps of three (12 tiles: 64 percent of the originals' castles have one ground there, 32 two).
 *
 * Nobody is slowed more than another: a patch of a ground that costs a hero more (sand, snow, stones, swamp) lies in every player's country, of the same size and at the same place seen from its castle, or in none; grass, earth and
 * lava cost the same and may lie in one alone. A town never stands in one (S746, the player: "THERE'S A COUPLE CASTLES IN MICROBIOMES").
 */
const LIGHT = new Set(['grass', 'dirt', 'lava']);

// one row to each original: [ground, tiles, at the map's edge], the largest first
const ROWS = [
	[], [], [], [], [], [], [['lava', 136, 1], ['lava', 119, 1], ['lava', 110, 1], ['sand', 81, 0]],
	[['sand', 762, 1], ['swamp', 546, 0], ['sand', 137, 1], ['lava', 46, 0], ['lava', 43, 0], ['lava', 38, 0], ['rough', 29, 0], ['sand', 25, 1], ['snow', 24, 0], ['swamp', 24, 1], ['snow', 22, 0]],
	[['rough', 1461, 1], ['sand', 99, 1], ['swamp', 64, 1], ['grass', 45, 0], ['grass', 38, 1], ['rough', 37, 0], ['rough', 37, 0], ['rough', 30, 0], ['rough', 23, 0], ['rough', 20, 0], ['grass', 20, 0], ['grass', 20, 1]],
	[['swamp', 459, 1], ['rough', 434, 0]],
	[['grass', 338, 1], ['snow', 290, 1], ['snow', 207, 0], ['snow', 207, 0], ['grass', 185, 0], ['grass', 127, 1], ['grass', 79, 1], ['grass', 74, 0], ['grass', 71, 0], ['grass', 51, 0], ['grass', 50, 1], ['grass', 43, 0], ['grass', 34, 0], ['grass', 30, 0]],
	[['snow', 741, 1], ['rough', 319, 1]],
	[['lava', 573, 0], ['rough', 381, 1]],
	[['dirt', 863, 1], ['sand', 588, 1], ['swamp', 213, 0], ['swamp', 73, 1]],
	[['swamp', 28, 0]],
	[['rough', 713, 1], ['sand', 440, 1], ['sand', 125, 0]],
	[['sand', 409, 0], ['swamp', 208, 1], ['sand', 143, 1]],
	[['sand', 140, 1], ['sand', 132, 1], ['grass', 87, 1]],
	[['rough', 28, 0], ['rough', 28, 0], ['rough', 26, 0]],
	[['lava', 471, 1], ['swamp', 408, 1], ['dirt', 406, 1], ['rough', 402, 1]],
	[['rough', 678, 1], ['sand', 354, 1], ['sand', 125, 0], ['dirt', 33, 0], ['dirt', 22, 0]],
	[['sand', 479, 1], ['sand', 47, 0], ['grass', 43, 0]],
	[['swamp', 171, 0], ['dirt', 86, 0], ['swamp', 86, 0], ['dirt', 68, 0], ['dirt', 53, 0], ['sand', 44, 0], ['dirt', 42, 1], ['dirt', 41, 0], ['swamp', 40, 0], ['dirt', 26, 0], ['dirt', 24, 0]],
];
// which ground lies beside which, in percent of all borders between two grounds of the 28 originals: what takes the place of a patch that would be the country's own ground
const BESIDE = { dirt: { grass: 27, rough: 11, snow: 8, sand: 5, lava: 5, swamp: 2 }, grass: { dirt: 27, rough: 5, swamp: 2, snow: 4, sand: 2, lava: 1 }, rough: { dirt: 11, grass: 8, swamp: 4, sand: 2, snow: 1, lava: 1 }, snow: { dirt: 8, grass: 4, rough: 1, lava: 1 }, swamp: { grass: 6, rough: 4, lava: 3, dirt: 2 }, sand: { dirt: 5, rough: 2, grass: 2, snow: 1 }, lava: { dirt: 5, swamp: 3, grass: 1, rough: 1 } };

/**
 * out: ground code per tile, changed in place; zone(c): the land a tile belongs to; homes: [{ z, at: [x, y] }] the players' countries with their castles' gates; others: [z] lands without a player that are wide enough to have some;
 * center: [x, y] of the plan; towns: gates of all towns; codeOf(name), nameOf(code): null where the map has no such ground. Returns the patches laid, [{ z, ground, tiles }].
 */
function layPatches({ W, H, out, zone, homes, others = [], center, towns, codeOf, nameOf, rng, rows = ROWS, tone, its = null }) {
	// tone: how many grounds a square of the drawn original shows: none of these where it is one ground, few where two, a row with three pieces and more where many (S752, groundown.js)
	if (tone !== undefined) { if (tone < 1.3) return []; if (tone < 2.15) rows = rows.filter(r => r.length <= 2); else if (tone >= 3.3) rows = rows.filter(r => r.length >= 3); }
	const N = W * H, laid = [], xy = c => [c % W, (c / W) | 0], four = (c, fn) => { const [x, y] = xy(c); if (x) fn(c - 1); if (x < W - 1) fn(c + 1); if (y) fn(c - W); if (y < H - 1) fn(c + W); };
	const lattice = step => { const w = Math.ceil(W / step) + 2, h = Math.ceil(H / step) + 2, v = Float64Array.from({ length: w * h }, () => rng()); return c => { const [x, y] = xy(c), i = Math.floor(x / step), j = Math.floor(y / step), a = x / step - i, b = y / step - j, at = (p, q) => v[(j + q) * w + i + p]; return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b; }; };
	// sand lies on 11 of the 30 originals that are as dry as ours and on 12 of the 23 rows: on half of the maps it is left out (seen on 39 squares of 100 of ours, on 18 of theirs; with stones in its place those were seen on 74, theirs 41)
	const sandy = rng() < 0.5, row = rows[Math.min(rows.length - 1, (rng() * rows.length) | 0)].filter(([name]) => name !== 'sand' || sandy); if (!row.length && !its) return laid;
	const tiles = new Map(); let land = 0; for (let c = 0; c < N; c++) { const z = zone(c); if (z < 0 || !nameOf(out[c])) continue; land++; if (!tiles.has(z)) tiles.set(z, []); tiles.get(z).push(c); }
	const was = out.slice(), box = new Uint8Array(N), new1 = new Uint8Array(N); for (const [gx, gy] of towns) for (let y = gy - 7; y <= gy + 4; y++) for (let x = gx - 5; x <= gx + 5; x++) if (x >= 0 && y >= 0 && x < W && y < H) box[y * W + x] = 1;
	const clear = rng() < 0.7 ? 11 : 0; if (clear) for (const h of homes) for (let c = 0; c < N; c++) if (Math.hypot(c % W - h.at[0], ((c / W) | 0) - h.at[1]) <= clear) box[c] = 1;
	const lead = z => { const n = {}; for (const c of tiles.get(z) || []) n[was[c]] = (n[was[c]] || 0) + 1; return Object.entries(n).sort((a, b) => b[1] - a[1]).map(v => v[0])[0]; };
	const beside = (name, only = null) => { const l = Object.entries(BESIDE[name] || BESIDE.grass).filter(([g]) => codeOf(g) && g !== name && (!only || only.has(g))); let u = rng() * l.reduce((a, v) => a + v[1], 0); for (const [g, w] of l) { u -= w; if (u < 0) return g; } return l.length ? l[0][0] : null; };
	// one patch: from its seed the nearest tile by a rough noise of two sizes joins until it has its size; no tile of a town's, none beside another patch
	const grow = (seed, size, code, z) => {
		const own = was[seed], may = c => out[c] === own && was[c] === own && zone(c) === z && !box[c] && !near(c), near = c => { const [x, y] = xy(c); for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const u = x + a, v = y + b; if (u >= 0 && v >= 0 && u < W && v < H && new1[v * W + u]) return true; } return false; };
		if (!may(seed)) return 0; const wide = lattice(8), fine = lattice(3), open = new Map([[seed, 0]]), has = new Set(), [sx, sy] = xy(seed);
		// of two to four lobes, for theirs fill 59 percent of their box and their edge is 1.8 times a circle's; round one point they came out as disks (70 percent, 1.45; patchshape.js)
		const lobes = [[sx, sy, 1]]; for (let k = rng() < 0.3 ? 1 : rng() < 0.6 ? 2 : 3, a = rng() * 2 * Math.PI, r = Math.sqrt(size / Math.PI); k > 0; k--, a += 1.2 + 2 * rng()) { const [px, py] = lobes[lobes.length - 1], d = r * (1.15 + 0.6 * rng()); lobes.push([px + d * Math.cos(a), py + d * Math.sin(a), 0.8 + 0.6 * rng()]); }
		while (open.size && has.size < size) { let c = -1, low = Infinity; for (const [n, v] of open) if (v < low) { low = v; c = n; } open.delete(c); has.add(c); four(c, n => { if (!has.has(n) && !open.has(n) && may(n)) { const [x, y] = xy(n); open.set(n, Math.min(...lobes.map(([u, v, f]) => f * Math.hypot(x - u, y - v))) * (0.2 + 1.9 * wide(n) + 0.9 * fine(n))); } }); }
		for (let k = 0; k < 3; k++) for (const c of [...has]) { let q = 0; four(c, n => { if (has.has(n)) q++; }); if (q < 2) has.delete(c); }   // a ground one tile wide has no edge pictures
		if (has.size < 0.5 * size || has.size < 16) return 0; for (const c of has) { out[c] = code; new1[c] = 1; } return has.size;
	};
	const place = (z, at, spot, size, code) => {
		const [ax, ay] = at, l = (tiles.get(z) || []), turn = Math.atan2(center[1] - ay, center[0] - ax), room = Math.sqrt(size / Math.PI); let far = 1; for (const c of l) far = Math.max(far, Math.hypot(c % W - ax, ((c / W) | 0) - ay));
		const rank = l.filter(c => out[c] === was[c] && !box[c]).map(c => { const x = c % W, y = (c / W) | 0, d = Math.hypot(x - ax, y - ay), rim = !x || !y || x === W - 1 || y === H - 1; if (d < Math.max(clear, 6) + 0.6 * room) return null; let t = Math.abs(Math.atan2(y - ay, x - ax) - turn - spot.angle) % (2 * Math.PI); if (t > Math.PI) t = 2 * Math.PI - t; return [Math.abs(d / far - spot.deep) + 0.5 * t / Math.PI - (spot.edge && rim ? 0.6 : 0), c]; }).filter(Boolean).sort((a, b) => a[0] - b[0]);
		for (let k = 0, i = 0; k < 8 && i < rank.length; k++, i += 1 + ((rank.length / 60) | 0)) { const n = grow(rank[i][1], size, code, z); if (n) { laid.push({ z, ground: code, tiles: n }); return n; } } return 0;
	};
	const n = Math.max(1, homes.length), areas = homes.map(h => (tiles.get(h.z) || []).length), ours = areas.reduce((a, b) => a + b, 0), least = Math.min(...areas), used = new Map(homes.map(h => [h.z, 0])), ownOf = new Map(homes.map(h => [h.z, nameOf(lead(h.z))]));
	// its: the map's own original (ownlands.js). Its lands have the grounds already as near to its shares as whole lands come; the patches bring what is still short, the scarcest first, in pieces as large as that original's of the ground
	if (its) {
		// low: no patch much smaller than the original's own of that ground, 60 tiles where it has one large one. Shared out to every country a swamp of 208 tiles came as four of 40, and maps of originals with one small stretch of ground had fifteen and more
		// (S484, S746, the lead on December 26th, 2026; smallpatches.js). A rest too small for all countries goes to a land without a player in one piece, or stays out
		const low = g => { const l = its.pieces.filter(p => p[0] === g).map(p => p[1]); return Math.max(24, Math.min(60, l.length ? 0.6 * Math.max(...l) : 60)); };
		const need = {}; for (const [g, v] of Object.entries(its.land)) if (codeOf(g)) need[g] = v / 100 * land; for (let c = 0; c < N; c++) if (zone(c) >= 0 && nameOf(out[c]) in need) need[nameOf(out[c])]--;
		const turn = {}, size1 = g => { const l = its.pieces.filter(p => p[0] === g); turn[g] = (turn[g] || 0) + 1; const p = l.length ? l[(turn[g] - 1) % l.length] : [g, 150, rng() < 0.4 ? 1 : 0]; return [Math.max(low(g), p[1] * (0.85 + 0.3 * rng())), p[2]]; }, wild = others.filter(z => (tiles.get(z) || []).length >= 250), usedW = new Map(wild.map(z => [z, 0])), ownW = new Map(wild.map(z => [z, nameOf(lead(z))]));
		for (let k = 0; k < 40; k++) {
			const g = Object.keys(need).sort((a, b) => need[b] - need[a])[0]; if (!g || need[g] < 24) break; if (need[g] < low(g)) { need[g] = -1e9; continue; } const [want, edge] = size1(g), spot = { deep: 0.4 + 0.55 * rng(), angle: rng() * 2 * Math.PI, edge }; let got = 0;
			// a land without a player whose own ground the map has too much of, or the players' countries: a ground that slows a hero in all of them at once, one that costs what theirs cost in a single one
			const w = wild.filter(z => ownW.get(z) !== g && 0.4 * tiles.get(z).length - usedW.get(z) >= low(g)).map(z => [(need[ownW.get(z)] || 0) + 200 * rng(), z]).sort((a, b) => a[0] - b[0]).map(v => v[1])[0], light = homes.filter(h => LIGHT.has(g) && LIGHT.has(ownOf.get(h.z)) && ownOf.get(h.z) !== g && 0.4 * least - used.get(h.z) >= low(g)).sort((a, b) => used.get(a.z) - used.get(b.z))[0], every = homes.length && homes.every(h => ownOf.get(h.z) !== g && 0.4 * least - used.get(h.z) >= low(g)) && need[g] >= low(g) * n;
			const inWild = w !== undefined && (!(light || every) || rng() < tiles.get(w).length / (tiles.get(w).length + ours)); if (inWild) { const s = Math.min(want, need[g] + 30, 0.4 * tiles.get(w).length - usedW.get(w) + 24), t = place(w, center, spot, Math.round(s), codeOf(g)); usedW.set(w, usedW.get(w) + t); got = t; need[ownW.get(w)] = (need[ownW.get(w)] || 0) + t; }
			else if (light && (!every || rng() < 0.7)) { const s = Math.min(want, need[g] + 30, 0.3 * least, 0.4 * least - used.get(light.z) + 24), t = place(light.z, light.at, spot, Math.round(s), codeOf(g)); used.set(light.z, used.get(light.z) + t); got = t; need[ownOf.get(light.z)] = (need[ownOf.get(light.z)] || 0) + t; }
			else if (every) { const s = Math.round(Math.min(want, need[g] / n + 8, 0.3 * least)); for (const h of homes) { const t = place(h.z, h.at, spot, s, codeOf(g)); used.set(h.z, used.get(h.z) + s); got += t; need[ownOf.get(h.z)] = (need[ownOf.get(h.z)] || 0) + t; } }
			need[g] = got ? need[g] - got : -1e9; }
		// what a patch cut off between itself and the border of its land goes to the ground it touches most: strips and corners of 60 tiles and fewer, five to a map of 72x72, one on the originals; never under a town
		for (let round = 0; round < 3; round++) { const seen = new Uint8Array(N); let more = false; for (let c0 = 0; c0 < N; c0++) { if (seen[c0] || !nameOf(out[c0])) continue; const code = out[c0], q = [c0], by = new Map(); let mine = false, town = false; seen[c0] = 1;
			for (let h = 0; h < q.length; h++) { if (new1[q[h]]) mine = true; if (box[q[h]]) town = true; four(q[h], n => { if (out[n] === code) { if (!seen[n]) { seen[n] = 1; q.push(n); } } else if (nameOf(out[n])) by.set(out[n], (by.get(out[n]) || 0) + 1); }); }
			if (q.length > (mine ? 23 : 60) || town || !by.size) continue; const to = [...by].sort((a, b) => b[1] - a[1])[0][0]; for (const c of q) out[c] = to; more = true; } if (!more) break; }
		return laid;
	}
	// the players' countries: as many in all of them together as an original of this size has, the row's sizes and grounds dealt in order, no more than a quarter of the smallest country a patch and four tenths of it in all. A ground that slows a
	// hero lies in every country, of the same size at the same place, or in none; one that costs what grass costs may lie in a single country. With each patch in each country sand was seen on 40 percent of our squares of 36x36, on 25 of theirs
	let left = homes.length ? Math.floor(row.length * land / 5184 * ours / Math.max(1, land) + rng()) : 0; const level = homes.every(h => LIGHT.has(ownOf.get(h.z)));
	for (let j = 0; left > 0 && j < 3 * row.length + 6; j++) {
		const [name, tilesOf, edge] = row[j % row.length], size = Math.round(Math.min(0.25 * least, tilesOf * (0.85 + 0.3 * rng()))), spot = { deep: 0.45 + 0.5 * rng(), angle: rng() * 2 * Math.PI, edge }, room = h => used.get(h.z) + size <= 0.4 * least;
		// every country at once is more than the row has where few are left to lay, so the lot falls that much less often, and a cheap one stands in for it on two of five: the number is the row's on average
		if (level && (LIGHT.has(name) || rng() >= 0.35 * left / n)) {
			if (!LIGHT.has(name) && rng() >= 0.4) { left--; continue; } const l = homes.filter(room); if (!l.length) continue; const h = l[Math.min(l.length - 1, (rng() * l.length) | 0)], own = ownOf.get(h.z), g = LIGHT.has(name) && name !== own && codeOf(name) ? name : beside(own, LIGHT); if (g && place(h.z, h.at, spot, size, codeOf(g))) used.set(h.z, used.get(h.z) + size); left--;
		} else {
			if (!homes.every(room)) { left--; continue; } const first = ownOf.get(homes[0].z), other = beside(first);
			for (const h of homes) { const own = ownOf.get(h.z), g = [name, other, first, beside(own)].find(q => q && q !== own && codeOf(q)); if (g) place(h.z, h.at, spot, size, codeOf(g)); used.set(h.z, used.get(h.z) + size); } left -= n;
		}
	}
	// the others by their own share
	for (const z of others) { const l = tiles.get(z) || []; if (l.length < 500) continue; const own = nameOf(lead(z)), k = Math.round(row.length * l.length / 5184 + rng() - 0.5); let sum = 0; for (let j = 0; j < k; j++) { const [name, size, edge] = row[(rng() * row.length) | 0], s = Math.round(Math.min(0.25 * l.length, size)), g = name !== own && codeOf(name) ? name : beside(own); if (!g || sum + s > 0.4 * l.length) continue; sum += place(z, center, { deep: rng(), angle: rng() * 2 * Math.PI, edge }, s, codeOf(g)); } }
	return laid;
}

/**
 * No strips of ground (the player, 2026-12-26, on thin dark bands of lava ground through a sand land: "this type of phenomena doesn't look stock/vanilla"). They were what lay between two lobes of a patch, or between a patch and the border of its land:
 * ground that nowhere opens into a field of 4x4 tiles. Pieces of such ground of twelve tiles and more that reach over eight: none to a map of 72x72 at the middle of 37 originals, two on 27 maps of ours, the longest of them the one the player saw, 106
 * tiles (groundthin.js). Each goes to the ground it touches most. One along the sea stays (a beach), and so does the ground round a town. out is changed in place. Returns [strips, tiles].
 */
function noStrips({ W, H, out, nameOf, towns = [], field = 4, least = 12, long = 8 }) {
	const N = W * H, box = new Uint8Array(N), done = [0, 0]; for (const [gx, gy] of towns) for (let y = gy - 5; y <= gy + 3; y++) for (let x = gx - 4; x <= gx + 4; x++) if (x >= 0 && y >= 0 && x < W && y < H) box[y * W + x] = 1;
	for (let round = 0; round < 5; round++) {
		const run = new Int32Array(N), wide = new Uint8Array(N), seen = new Uint8Array(N); let more = false;
		for (let c = N - 1; c >= 0; c--) { if (!nameOf(out[c])) continue; const x = c % W, y = (c / W) | 0, s = (a, b) => (x + a < W && y + b < H && out[c + b * W + a] === out[c] ? run[c + b * W + a] : 0); run[c] = 1 + Math.min(s(1, 0), s(0, 1), s(1, 1)); if (run[c] >= field) for (let b = 0; b < field; b++) for (let a = 0; a < field; a++) wide[c + b * W + a] = 1; }
		for (let c0 = 0; c0 < N; c0++) {
			if (wide[c0] || seen[c0] || !nameOf(out[c0])) continue; const code = out[c0], l = [c0], by = new Map(); let x0 = W, x1 = 0, y0 = H, y1 = 0, town = false, sea = 0, sides = 0; seen[c0] = 1;
			for (let h = 0; h < l.length; h++) { const x = l[h] % W, y = (l[h] / W) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); if (box[l[h]]) town = true;
				for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if ((!a && !b) || x + a < 0 || y + b < 0 || x + a >= W || y + b >= H) continue; const u = l[h] + b * W + a; if (out[u] === code) { if (!seen[u] && !wide[u]) { seen[u] = 1; l.push(u); } } else if (!a || !b) { sides++; if (nameOf(out[u])) by.set(out[u], (by.get(out[u]) || 0) + 1); else sea++; } } }
			if (l.length < least || Math.max(x1 - x0, y1 - y0) < long || town || !by.size || sea > 0.3 * sides) continue; const to = [...by].sort((a, b) => b[1] - a[1])[0][0]; for (const c of l) out[c] = to; done[0]++; done[1] += l.length; more = true;
		}
		if (!more) break;
	}
	return done;
}

module.exports = { layPatches, noStrips, ROWS, BESIDE };
