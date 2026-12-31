'use strict';
/**
 * ownguards.js - which mines and which small dwellings have a stack: as many as on the original a planned map follows (S752; S050, the player: "WHY CAN'T WE MAKE THE GUARDS EXACTLY LIKE THEY ARE ON THE MAN-MADE OR VCMI MADE MAPS").
 *
 * On 35 originals 89 of 100 gem, crystal, sulfur, mercury and gold mines have their way in under a stack's eye (51 to 100 from map to map), 14 of 100 sawmills and ore pits (0 to 77), and 43 of 100 dwellings of levels 1 to 3
 * have a stack within three tiles (22 to 82). Ours had 34, 0 and 95 whatever original they followed (eyes.js, 14 maps, 2026-12-25). Dwellings of level 4 and up are no part of this: the player has them guarded (S055).
 *
 * chooseGuarded({ items, share, rng }) -> Set of the items that are to have a stack
 *   items  [{ land, kind, has, must, never }]  things of one sort. land: which player's country it is in, -1 elsewhere: every country gets the same number, so that no start is better off, and where it can the same kinds.
 *          has: a stack stands there already; must: it cannot be taken off; never: there is no room for one
 *   share  0 to 1 of the items, for the countries and for the other lands each
 */
function chooseGuarded({ items, share, rng }) {
	const part = Math.max(0, Math.min(1, share)), out = new Set(), order = new Map(), lands = [...new Set(items.map(i => i.land))].filter(z => z >= 0); for (const i of items) if (!order.has(i.kind)) order.set(i.kind, rng());
	const pick = (l, n) => { for (const i of l.filter(i => i.must)) out.add(i); for (const i of l.filter(i => !i.must && !i.never).map(i => [order.get(i.kind) - (i.has ? 0.15 : 0) + 0.1 * rng(), i]).sort((a, b) => a[0] - b[0]).map(v => v[1])) if (l.filter(k => out.has(k)).length < n) out.add(i); };
	const own = items.filter(i => i.land >= 0), rest = items.filter(i => i.land < 0), each = lands.length ? Math.round(part * own.length / lands.length + 0.8 * (rng() - 0.5)) : 0; for (const z of lands) pick(own.filter(i => i.land === z), each); pick(rest, Math.round(part * rest.length));
	return out;
}

/** The tiles a stack may stand on to watch the way into something at tile `door`: beside it, the one that sees most of `front` (the tiles one enters from) first. ok(c) says whether a stack may stand there. */
function seatsFor({ W, H, door, front, ok, rng }) {
	const x0 = door % W, y0 = (door / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = x0 + a, y = y0 + b, c = y * W + x; if ((!a && !b) || x < 0 || y < 0 || x >= W || y >= H || !ok(c)) continue; l.push([front.filter(f => Math.max(Math.abs(f % W - x), Math.abs(((f / W) | 0) - y)) <= 1).length + 0.5 * rng(), c]); }
	return l.sort((a, b) => b[0] - a[0]).map(v => v[1]);
}

/**
 * The rooms one stack alone shuts off: [{ stack, tiles, loot }], for ground of at most `most` tiles behind a stack's ring, the ring with it, with loot in it. On 35 originals 0.7 to 6 such rooms with two and more pieces to 1,000 tiles of land,
 * 2.5 to 6 pieces in one and a third of all loot in them; ours had 1.7 and 15 percent (together.js, 2026-12-25). stacks: tiles; a piece counts for one room.
 */
function roomsBehind({ W, H, open, stacks, loot, most = 60 }) {
	const out = [], used = new Set(); for (const s of stacks) {
		const sx = s % W, sy = (s / W) | 0, ring = c => Math.abs(c % W - sx) <= 1 && Math.abs(((c / W) | 0) - sy) <= 1, seen = new Set();
		for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x0 = sx + a, y0 = sy + b, c0 = y0 * W + x0; if (Math.max(Math.abs(a), Math.abs(b)) < 2 || x0 < 0 || y0 < 0 || x0 >= W || y0 >= H || !open(c0) || seen.has(c0)) continue;
			const l = [c0]; seen.add(c0); for (let h = 0; h < l.length && l.length <= most; h++) for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const x = l[h] % W + u, y = ((l[h] / W) | 0) + v, c = y * W + x; if (x < 0 || y < 0 || x >= W || y >= H || seen.has(c) || ring(c) || !open(c)) continue; seen.add(c); l.push(c); }
			if (l.length > most) continue; for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) if (sx + u >= 0 && sy + v >= 0 && sx + u < W && sy + v < H && open((sy + v) * W + sx + u)) l.push((sy + v) * W + sx + u);
			const got = l.filter(c => loot(c) && !used.has(c)); if (!got.length) continue; for (const c of got) used.add(c); out.push({ stack: s, tiles: l.length, loot: got.length }); } }
	return out;
}

/** The places where one walks from one land into another over open ground: [{ a, b, cells, stacks }], a < b; cells: the tiles on both sides; stacks: which of the tiles in `stacks` see one of them. */
function waysBetween({ W, H, open, land, stacks }) {
	const N8 = c => { const l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if ((a || b) && x >= 0 && y >= 0 && x < W && y < H) l.push(y * W + x); } return l; }, by = new Map(), out = [];
	for (let c = 0; c < W * H; c++) if (open(c)) for (const u of N8(c)) if (open(u) && land(u) > land(c)) { const k = `${land(c)} ${land(u)}`; if (!by.has(k)) by.set(k, new Set()); by.get(k).add(c); by.get(k).add(u); }
	for (const [k, set] of by) { const [a, b] = k.split(' ').map(Number); for (const c0 of [...set]) { if (!set.has(c0)) continue; const cells = [c0]; set.delete(c0); for (let h = 0; h < cells.length; h++) for (const u of N8(cells[h])) if (set.has(u)) { set.delete(u); cells.push(u); }
		out.push({ a, b, cells, stacks: stacks.filter(s => cells.some(c => Math.max(Math.abs(c % W - s % W), Math.abs(((c / W) | 0) - ((s / W) | 0))) <= 1)) }); } }
	return out;
}

/**
 * The next way a map can spare, or null. A map of 72x72 with five players had 29 ways between its eleven lands and a stack in each, 26 of its 60 with nothing else to watch; on the originals 2 of 40 to 90 stand like that (lonestacks.js, ways.js, 2026-12-25).
 * First goes a second way between two lands, then one between two players' countries (they meet in the land between them and in the middle anyway), then one between two lands without a player. A pair that `needed` names keeps one, a player's country two in all;
 * of those left the one whose lands have the most ways, so that every start keeps about as many. tried: ways that could not be closed.
 */
function spareWay({ ways, home, needed, tried, rng }) {
	const exits = new Map(), pair = new Map(); for (const w of ways) { for (const z of [w.a, w.b]) exits.set(z, (exits.get(z) || 0) + 1); const k = `${w.a} ${w.b}`; pair.set(k, (pair.get(k) || 0) + 1); }
	const l = ways.filter(w => !tried.has(w) && !(home(w.a) && exits.get(w.a) <= 2) && !(home(w.b) && exits.get(w.b) <= 2)).map(w => { const n = pair.get(`${w.a} ${w.b}`), sort = n > 1 ? 0 : needed(w.a, w.b) ? 9 : home(w.a) && home(w.b) ? 1 : 2; return [sort, -(exits.get(w.a) + exits.get(w.b)) + 0.9 * rng(), w]; }).filter(v => v[0] < 9).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
	return l.length ? l[0][2] : null;
}

module.exports = { chooseGuarded, seatsFor, roomsBehind, waysBetween, spareWay };
