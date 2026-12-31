/**
 * lootnooks.js - loose treasure lies in twos and threes at the feet of woods, rocks and buildings, as the makers of the original scenarios put it (S730; the lead, 2026-12-27; template-settings.json `lootNooks`).
 *
 * On the scenario Golems Aplenty 83 percent of the pickups have another one beside them and 82 percent four and more walls among the eight tiles round them; they lie as near each other as chance has it. Ours had 44 and 56
 * percent and lay half as far apart again as chance: strewn. Round the castles it was plainest (38 and 49 percent).
 *
 * Only what lies free is moved: resources, chests and campfires outside every stack's ring. A piece stays in its land, on its soil and on the same ground without a fight, a few steps off, so no start has more or less than before.
 * Nothing is laid on a road, in a way in, before a gate, behind a castle, or where the ground would fall apart while the piece lies there.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');
const { pictureTiles, wallTiles } = require('./townwalls');
const { staysJoined } = require('./openfield');

const LOOSE = /^(resource|randomResource|treasureChest|campfire)$/, DEAR = /^(randomArtifactMajor|randomArtifactRelic|artifact|spellScroll|pandoraBox)$/, FAR = 9;

/** With a piece on tile c, how many pieces would hang together there, corners included, and how many of them lie in one straight row: { heap, row }. has(tile): a piece lies there; W, H: the level. Stops counting at 12. */
function heapAt(c, has, W, H) {
	const on = (x, y) => x >= 0 && y >= 0 && x < W && y < H && has(y * W + x), q = [c], seen = new Set(q); for (let h = 0; h < q.length && q.length < 12; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, n = y * W + x; if (on(x, y) && !seen.has(n)) { seen.add(n); q.push(n); } }
	let row = 1; const x = c % W, y = (c / W) | 0; for (const [a, b] of [[1, 0], [0, 1]]) { let n = 1; for (const s of [1, -1]) for (let k = 1; on(x + s * k * a, y + s * k * b); k++) n++; row = Math.max(row, n); }
	return { heap: q.length, row };
}

/** ground(c): the terrain code of a dry tile, null else; road(c); zone(c); beside, leaning: the shares of the pickups to come to. Moves the objects in place; returns { moved, beside: [was, is], leaning: [was, is] }. */
function gatherLoot({ W, H, objects, ground, road, river = () => false, zone, beside, leaning, limits = [], patch = null, most = null, rng }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), wall = new Uint8Array(N), hold = new Uint8Array(N), ring = new Uint8Array(N), lootAt = new Map();
	const put = (g, x, y) => { const c = at(x, y); if (c >= 0) g[c] = 1; }, eight = c => { const x = c % W, y = (c / W) | 0, r = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (a || b) { const n = at(x + a, y + b); if (n >= 0) r.push(n); } return r; };
	const free = [], gates = [], mine = [], stacks = [], thing = new Uint8Array(N);
	for (let c = 0; c < N; c++) { if (!ground(c)) wall[c] = 1; if (road(c) || river(c)) hold[c] = 1; }
	for (const o of objects) {
		if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
		const v = visitableCells(o.template, o.x, o.y), stack = /^(monster|randomMonster)/.test(o.type), pickup = !stack && REMOVABLE_TYPES.has(o.type) && !oneSided(o);
		if (stack) { const [x, y] = v[0] || [o.x, o.y]; if (at(x, y) >= 0) stacks.push(at(x, y)); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(ring, x + a, y + b); continue; }
		if (pickup) { for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...v]) { const c = at(x, y); if (c >= 0) lootAt.set(c, o); } if (LOOSE.test(o.type) && v.length === 1) free.push(o); continue; }
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(wall, x, y);
		for (const [x, y] of v) { put(wall, x, y); put(thing, x, y); for (const [a, b] of allowedDirs(o.template)) put(hold, x + a, y + b); }
		if (/^(town|randomTown)$/.test(o.type) && v.length) { gates.push(v[0]); mine.push(!!(o.options && o.options.owner)); }
	}
	for (const g of gates) { for (const c of [...pictureTiles(g, W, H), ...wallTiles(g, W, H)]) hold[c] = 1; for (let y = g[1] + 1; y <= g[1] + 3; y++) for (let x = g[0] - 1; x <= g[0] + 1; x++) put(hold, x, y); }
	// the ground a hero walks without a fight, piece by piece; a pickup's tile is part of it
	const part = new Int32Array(N).fill(-1); let parts = 0; for (let s = 0; s < N; s++) { if (part[s] >= 0 || wall[s] || ring[s]) continue; const q = [s]; part[s] = parts; for (let h = 0; h < q.length; h++) for (const n of eight(q[h])) if (part[n] < 0 && !wall[n] && !ring[n]) { part[n] = parts; q.push(n); } parts++; }
	const tileOf = o => { const [x, y] = visitableCells(o.template, o.x, o.y)[0]; return at(x, y); }, walls = c => 8 - eight(c).filter(n => !wall[n]).length, mates = (c, but) => eight(c).filter(n => lootAt.has(n) && lootAt.get(n) !== but).length;
	const all = () => [...new Set(lootAt.values())].map(o => [o, at(...(visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]))]).filter(([, c]) => c >= 0), shareOf = f => { const l = all(); return l.filter(f).length / Math.max(1, l.length); }, pairs = () => shareOf(([o, c]) => mates(c, o) > 0), leans = () => shareOf(([, c]) => walls(c) >= 4);
	// a piece stays where it shuts the last way into a dear one (R40), and where a stack would have nothing left to guard within two tiles (R46)
	const tilesBy = (c, d) => { const x = c % W, y = (c / W) | 0, r = []; for (let b = -d; b <= d; b++) for (let a = -d; a <= d; a++) { const n = at(x + a, y + b); if (n >= 0) r.push(n); } return r; };
	const needed = (o, c) => eight(c).some(n => { const d = lootAt.get(n); return d && d !== o && DEAR.test(d.type) && !eight(n).some(m => !wall[m] && !ring[m] && !lootAt.has(m)); }) || stacks.some(s => tilesBy(s, 2).includes(c) && !tilesBy(s, 2).some(n => thing[n] || (lootAt.has(n) && lootAt.get(n) !== o)));
	const out = { moved: 0, parted: 0, heaps: 0, out: 0, thinned: 0, thick: 0, beside: [pairs(), 0], leaning: [leans(), 0] }, loose = free.filter(o => { const c = tileOf(o); return c >= 0 && !ring[c] && part[c] >= 0; });
	for (let i = loose.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [loose[i], loose[j]] = [loose[j], loose[i]]; }
	// limits: [[tiles from a castle's gate, pieces], ...], the nearest first: no piece is laid where that many lie already
	const home = gates.filter((g, i) => mine[i]), offG = (c, [x, y]) => Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y)), within = (g, d) => new Set([...lootAt].filter(([c]) => offG(c, g) <= d).map(([, o]) => o)).size;
	// patch: { tiles: [w, h], most, within }: no more than so many pieces lie in any window of that size, laid either way, whose every tile is that near a start's gate (the scenario's fullest has 13 of 9 by 12; the surplus sent out from
	// the castles came to lie on one heap eleven tiles off, 17 of them)
	const PIECE = /^(resource|randomResource|treasureChest|campfire|randomArtifact\w*|artifact|spellScroll|pandoraBox)$/, lies = new Uint8Array(N), sum = new Int32Array((W + 1) * (H + 1));
	const count = () => { for (let y = 0; y < H; y++) for (let x = 0, r = 0; x < W; x++) { r += lies[y * W + x]; sum[(y + 1) * (W + 1) + x + 1] = sum[y * (W + 1) + x + 1] + r; } }, inside = (x, y, w, h) => sum[(y + h) * (W + 1) + x + w] - sum[y * (W + 1) + x + w] - sum[(y + h) * (W + 1) + x] + sum[y * (W + 1) + x];
	if (patch) { for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && PIECE.test(o.type)) { const v = visitableCells(o.template, o.x, o.y)[0], c = v ? at(...v) : -1; if (c >= 0) lies[c]++; } count(); }
	const windows = patch ? [patch.tiles, [patch.tiles[1], patch.tiles[0]]] : [], shift = (from, to) => { if (!patch) return; lies[from]--; lies[to]++; count(); };
	/** Each window near gate g, or only those with tile c in them: fn(x, y, w, h). */
	const each = (g, c, fn) => { const cx = c === null ? 0 : c % W, cy = c === null ? 0 : (c / W) | 0; for (const [w, h] of windows) for (let y = Math.max(0, g[1] - patch.within, c === null ? 0 : cy - h + 1); y <= Math.min(H - h, g[1] + patch.within - h + 1, c === null ? H : cy); y++) for (let x = Math.max(0, g[0] - patch.within, c === null ? 0 : cx - w + 1); x <= Math.min(W - w, g[0] + patch.within - w + 1, c === null ? W : cx); x++) fn(x, y, w, h); };
	const full = (from, c) => { if (!patch) return false; let over = false; const fx = from % W, fy = (from / W) | 0; for (const g of home) if (!over) each(g, c, (x, y, w, h) => { if (inside(x, y, w, h) - (fx >= x && fx < x + w && fy >= y && fy < y + h ? 1 : 0) + 1 > patch.most) over = true; }); return over; };
	const room = (from, c) => limits.every(([d, most]) => home.every(g => offG(c, g) > d || offG(from, g) <= d || within(g, d) < most));
	// most: { heap, row }: no more loose pieces than so many hang together, nor lie in one straight row (on the scenario 5 and 4; ours had heaps of seven and rows of five, S829)
	const loot2 = but => c => { const o = lootAt.get(c); return !!o && o !== but && LOOSE.test(o.type); }, crowded = (o, c) => { if (!most) return false; const h = heapAt(c, loot2(o), W, H); return h.heap > most.heap || h.row > most.row; };
	const open = c => !wall[c], stays = (o, from, c) => room(from, c) && !crowded(o, c) && c !== from && !wall[c] && !hold[c] && !ring[c] && !lootAt.has(c) && zone(c) === zone(from) && part[c] === part[from] && ground(c) === ground(from) && staysJoined({ W, H, open: n => open(n) && n !== c, cells: [c] }) && !full(from, c);
	// a piece alone goes to the best nook in reach: beside another piece first, then as many walls round it as may be, then near; one that has company and leans already stays
	// what the rivers, laid after the treasure, run under goes first and in any case (R23)
	const wet = o => river(tileOf(o)); loose.sort((a, b) => wet(b) - wet(a));
	// what lies too thick round a start castle goes farther out: from the nearest ring outward, to the best nook beyond the last limit, in the same land and on the same ground without a fight, so the start has as much as before (S829)
	const last = limits.length ? limits[limits.length - 1][0] : 0;
	const homes = new Set(home.map(g => zone(at(g[0], g[1])))), large = new Int32Array(parts); for (let c = 0; c < N; c++) if (part[c] >= 0) large[part[c]]++;
	/** The best nook for piece o where ok(c) holds, in its land and on its ground without a fight, or null; thin: only where no patch gets too thick; away: in a land that is no start's instead, past the castles' surroundings. */
	const nookFor = (o, from, g, ok, { thin = false, away = false } = {}) => {
		const X = from % W, Y = (from / W) | 0, R = away ? 32 : 22; let best = null, top = -Infinity;
		for (let y = Y - R; y <= Y + R; y++) for (let x = X - R; x <= X + R; x++) {
			const c = at(x, y); if (c < 0 || wall[c] || hold[c] || lootAt.has(c) || (away ? homes.has(zone(c)) || part[c] < 0 || large[part[c]] < 60 || home.some(q => part[at(q[0], q[1] + 1)] === part[c] || offG(c, q) <= (patch ? patch.within : last)) : part[c] !== part[from] || zone(c) !== zone(from)) || (o.type === 'campfire' && ground(c) !== ground(from)) || !ok(c)) continue; const e = offG(c, g); if (walls(c) < 2) continue;
			const w = [0, 2.2, 1.2][Math.min(2, mates(c, o))] + Math.min(5, walls(c)) * 0.7 - (e <= last ? 2.5 : 0) - 0.08 * Math.max(0, e - last - 3) + 0.4 * rng(); if (w > top && ring[c] === 0 && room(from, c) && !crowded(o, c) && !(thin && full(from, c)) && staysJoined({ W, H, open: n => !wall[n] && n !== c, cells: [c] })) { top = w; best = c; }
		}
		return best;
	};
	const lay = (o, from, c) => { lootAt.delete(from); o.x += c % W - from % W; o.y += ((c / W) | 0) - ((from / W) | 0); o.instanceName = `${o.type}_${o.x}_${o.y}_0`; lootAt.set(c, o); shift(from, c); };
	for (const g of home) for (const [d, most] of limits) {
		const goal = Math.max(0, most - ((rng() * 2) | 0)); let list = loose.filter(o => offG(tileOf(o), g) <= d).sort((a, b) => (offG(tileOf(a), g) - offG(tileOf(b), g)) + 1.5 * (rng() - 0.5));
		for (const o of list) {
			if (within(g, d) <= goal) break; const from = tileOf(o); if (!wet(o) && needed(o, from)) continue;
			const best = nookFor(o, from, g, c => offG(c, g) > d); if (best === null) continue; lay(o, from, best); out.out++;
		}
	}
	// and what lies too thick in one patch beside a castle, wherever it came from: a loose piece of the fullest window goes to a nook elsewhere, until none is over
	const stuck = new Set(); if (patch) for (let guard = 0; guard < 80; guard++) {
		let worst = null; for (const g of home) each(g, null, (x, y, w, h) => { const n = inside(x, y, w, h); if (n > patch.most && (!worst || n > worst.n)) worst = { n, g, x, y, w, h }; }); if (!worst) break;
		const { g, x, y, w, h } = worst, into = c => c % W >= x && c % W < x + w && ((c / W) | 0) >= y && ((c / W) | 0) < y + h; let done = false;
		for (const o of loose) { const from = tileOf(o); if (stuck.has(o) || !into(from) || needed(o, from)) continue; let best = nookFor(o, from, g, c => !into(c), { thin: true });
			// a start with little ground has no such nook of its own: then the piece goes to a land that is no start's, and the takes are evened after it (startwatch.js)
			if (best === null) best = nookFor(o, from, g, () => true, { thin: true, away: true }); if (best === null) { stuck.add(o); continue; } lay(o, from, best); out.thinned++; done = true; break; }
		if (!done) { out.thick = worst.n; break; }
	}
	for (const o of loose) {
		if (!wet(o) && pairs() >= beside && leans() >= leaning) break;
		const from = tileOf(o), alone = !mates(from, o), bare = walls(from) < 4; if (!wet(o) && ((!alone && (!bare || leans() >= leaning)) || needed(o, from))) continue;
		const X = from % W, Y = (from / W) | 0, worth = (c, d) => [0, 3.3, 1.6][Math.min(2, mates(c, o))] + Math.min(5, walls(c)) * 0.7 - 0.12 * d, now = worth(from, 0); let best = null, top = wet(o) ? -Infinity : now + 0.8;
		for (let y = Y - FAR; y <= Y + FAR; y++) for (let x = X - FAR; x <= X + FAR; x++) { const c = at(x, y); if (c < 0 || wall[c] || hold[c] || lootAt.has(c)) continue; const w = worth(c, Math.hypot(x - X, y - Y)) + 0.3 * rng(); if (w > top && (walls(c) >= 3 || wet(o)) && stays(o, from, c)) { top = w; best = c; } }
		if (best === null) continue;
		lay(o, from, best); out.moved++;
	}
	// a heap or a row still too large, whatever laid it, gives pieces to other nooks
	if (most) for (const o of loose) {
		const from = tileOf(o); if (!crowded(o, from) || needed(o, from)) continue; const g = home.slice().sort((a, b) => offG(from, a) - offG(from, b))[0] || [from % W, (from / W) | 0];
		const best = nookFor(o, from, g, c => offG(c, g) >= Math.min(last + 1, offG(from, g)), { thin: true }); if (best === null) { out.heaps++; continue; } lay(o, from, best); out.parted++;
	}
	out.beside[1] = pairs(); out.leaning[1] = leans(); return out;
}

module.exports = { gatherLoot, heapAt };
