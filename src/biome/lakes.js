'use strict';
/**
 * lakes.js - the lakes of a planned map (S893, the player on December 29th, 2026, of a map that follows When Dragons Clash: "also, pay attention to the other map features (i see almost mirrored lakes on the original)").
 *
 * A plan asks for them with a row of LAKES, by the original it follows. Read on When Dragons Clash (72 by 72 tiles, one level): 101 tiles of water at x 6 to 17, y 48 to 60 and 100 at x 53 to 65, y 29 to 38, one on either side of the bare lane, near to
 * mirrored through the middle of the map, each outside the roads that go along the lane, a drop with a round end and a narrow one, three rocks in the first and two in the second, a river that ends in each.
 * Water is ground like any other here: the mask goes where the sea of a map with water goes (generate.js waterPlan), so every later step knows it already, and the engine's own pictures draw the sand of the shore.
 *
 *   placeLakes(plan, W, H, { zone, own }) -> [{ x, y, land, tiles: [tile, ..] }], or null where they find no room; a pair lies in the two countries at the ends of the order (with lanes: the corners on either side of them)
 */
// tiles: one lake, as a share of the map; along: how far each lies along the lane from the middle of the map, as a share of its side (the original's: the eastern one a fifth further down, the southwestern one a little up)
// rivers: how long each one's river is, in sides of the map (the original's: 14 tiles from the north into the eastern one, 97 from the southwestern one to the southern edge)
const LAKES = { When_Dragons_Clash: { tiles: 100 / 5184, pair: true, along: [0.2, -0.06], rivers: [[0.14, 0.32], [0.65, 1.15]] } };

/** The tiles of one lake of about n tiles round x, y: a drop, its narrow end toward a. */
function drop(W, H, x, y, n, a, wave) {
	// the outline: round, longer toward a, two small waves; scaled until it has n tiles
	const at = R => { const l = []; for (let v = Math.max(0, Math.floor(y - 2 * R)); v <= Math.min(H - 1, y + 2 * R); v++) for (let u = Math.max(0, Math.floor(x - 2 * R)); u <= Math.min(W - 1, x + 2 * R); u++) {
		const t = Math.atan2(v - y, u - x) - a, r = R * (1 + 0.2 * Math.cos(t) + 0.16 * Math.cos(2 * t) + 0.1 * Math.cos(3 * t + 0.4 * Math.sin(wave)) + 0.06 * Math.sin(5 * t + 2 * wave) + 0.04 * Math.sin(8 * t + 3 * wave)); if (Math.hypot(u - x, v - y) <= r) l.push(v * W + u); } return l; };
	let lo = 1, hi = Math.min(W, H) / 3; for (let k = 0; k < 14; k++) { const m = (lo + hi) / 2; if (at(m).length < n) lo = m; else hi = m; }
	// no tooth: water stands in squares of two by two everywhere, as the engine draws no other shore
	const s = new Set(at(hi)), sq = c => [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([p, q]) => [[0, 0], [1, 0], [0, 1], [1, 1]].every(([i, j]) => { const u = c % W + p + i, v = ((c / W) | 0) + q + j; return u >= 0 && v >= 0 && u < W && v < H && s.has(v * W + u); }));
	for (let moved = true; moved;) { moved = false; for (const c of [...s]) if (!sq(c)) { s.delete(c); moved = true; } } return [...s];
}

/** How far every tile of a land is from what is not that land, the map's edge too: Int16Array, 0 outside. */
function depths(W, H, inside) {
	const d = new Int16Array(W * H), q = []; for (let c = 0; c < W * H; c++) { if (!inside(c)) continue; const x = c % W; if (!x || x === W - 1 || c < W || c >= W * (H - 1) || !inside(c - 1) || !inside(c + 1) || !inside(c - W) || !inside(c + W)) { d[c] = 1; q.push(c); } }
	for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, c = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && inside(c) && !d[c]) { d[c] = d[q[h]] + 1; q.push(c); } } } return d;
}

function placeLakes(plan, W, H, { zone, own }) {
	const L = LAKES[plan.of]; if (!L || !L.pair || plan.layout !== 'lanes') return null; const n = Math.round(L.tiles * W * H), ends = [own[0], own[own.length - 1]], phi = plan.lanes.phi, wave = plan.wave, spots = [];
	for (const [k, z] of ends.entries()) {
		const inside = c => zone[c] === z, d = depths(W, H, inside), can = []; let whole = 0; for (let c = 0; c < W * H; c++) if (inside(c)) whole++;
		// the narrow end points along the lane, away from the middle of the map for the one and toward it for the other, so that the two are each other's mirror
		const cx = W >> 1, cy = H >> 1, form = drop(W, H, cx, cy, n, phi + (k ? 0 : Math.PI) + 0.5, wave[0]).map(c => [c % W - cx, ((c / W) | 0) - cy]), step = 2 * Math.max(1, Math.round(plan.side / 72)); if (form.length < 0.9 * n) return null;
		for (let y = 6; y < H - 6; y += step) for (let x = 6; x < W - 6; x += step) {
			if (d[y * W + x] < 5 || form.some(([a, b]) => x + a < 0 || y + b < 0 || x + a >= W || y + b >= H)) continue; const tiles = form.map(([a, b]) => (y + b) * W + x + a), wet = new Set(tiles); if (tiles.some(c => d[c] < 3 || c % W < 4 || c % W > W - 5 || c < 4 * W || c >= W * (H - 4))) continue;   // the original's lie six tiles from the edge of the map
			// room for the castle in what is left, and one piece of it round the lake
			const left = depths(W, H, c => inside(c) && !wet.has(c)); let deep = 0, first = -1, open = 0; for (let c = 0; c < W * H; c++) { if (left[c] > deep) { deep = left[c]; first = c; } if (left[c] >= 2) open++; } if (deep < 6) continue;
			const q = [first], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const u of [q[h] - 1, q[h] + 1, q[h] - W, q[h] + W]) if (u >= 0 && u < W * H && left[u] >= 2 && !seen.has(u)) { seen.add(u); q.push(u); } if (q.length < 0.9 * open) continue;
			can.push({ x, y, land: z, tiles, deep });
		}
		if (!can.length) return null; spots.push(can);
	}
	// the pair that lies as far along the lane as the original's, one as far to its side as the other to the other, with the most room left for the castles
	const co = Math.cos(phi), si = Math.sin(phi), U = q => (q.x - plan.cx) * co + (q.y - plan.cy) * si, V = q => (q.y - plan.cy) * co - (q.x - plan.cx) * si;
	let best = null, low = Infinity; for (const a of spots[0]) for (const b of spots[1]) { const v = Math.abs(U(a) - L.along[0] * plan.side) + Math.abs(U(b) - L.along[1] * plan.side) + Math.abs(V(a) + V(b)) - 4 * Math.min(8, a.deep) - 4 * Math.min(8, b.deep); if (v < low) { low = v; best = [a, b]; } } if (best) best = best.map((q, k) => ({ ...q, long: L.rivers[k].map(v => Math.round(v * plan.side)) })); return best;
}

/**
 * The place kept for the river's mouth at every lake (q.mouth): twelve tiles of dry land at a straight piece of shore, off the castles, where a river has the shortest way to the edge of the map. Every step of the map takes them for a building until the
 * river is laid (generate.js): once the roads and the piles lay, one shore in ten had room for the game's delta. { x0, y0, w, h } and the river's last tile, entry.
 */
function keepMouths(plan, W, H, zone) {
	const { findMouths } = require('./riverdelta'); for (const q of plan.lakes || []) {
		const wet = new Set(q.tiles), all = findMouths(W, H, { water: c => wet.has(c), ground: c => zone[c] === q.land && !wet.has(c), kind: () => 'x', rng: () => 0.5, all: true }); let best = null;
		for (const m of all) { const back = [m.from % W - m.entry % W, ((m.from / W) | 0) - ((m.entry / W) | 0)], ex = m.entry % W, ey = (m.entry / W) | 0, a = back[0], b = back[1];
			// the river's last tile, the one before it and the two rows of the delta, three wide
			const xs = a ? [ex + a, ex - 2 * a] : [ex - 1, ex + 1], ys = b ? [ey + b, ey - 2 * b] : [ey - 1, ey + 1], x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.abs(xs[1] - xs[0]) + 1, h = Math.abs(ys[1] - ys[0]) + 1;
			if (x0 < 2 || y0 < 2 || x0 + w > W - 2 || y0 + h > H - 2) continue; let own = true; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (zone[y * W + x] !== q.land || wet.has(y * W + x) || plan.starts.some(([sx, sy]) => x > sx - 6 && x < sx + 2 && y > sy - 7 && y <= sy + 1)) own = false; if (!own) continue; const edge = a ? (a > 0 ? W - 1 - ex : ex) : b > 0 ? H - 1 - ey : ey, castle = Math.min(...plan.starts.map(([x, y]) => Math.hypot(x - 2 - ex, y - 3 - ey))), v = edge + (castle < 9 ? 4 * (9 - castle) : 0) + Math.abs(a ? ey - q.y : ex - q.x); if (!best || v < best.v) best = { v, x0, y0, w, h, entry: m.entry, from: m.from }; }
		q.mouth = best; }
}

/** How many tiles of water each country of a plan will have, by its order (evenLanes counts them as no ground). */
const wetOf = (plan, W, H) => { const L = (plan.levers || {}).noLakes ? null : LAKES[plan.of], n = plan.axis.length; return plan.axis.map((_, k) => (L && plan.layout === 'lanes' && (k === 0 || k === n - 1) ? Math.round(L.tiles * W * H) : 0)); };

module.exports = { LAKES, placeLakes, keepMouths, wetOf, drop };
