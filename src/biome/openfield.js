/**
 * openfield.js - Classic's Open Country as the originals have it: one field, its woods scattered in it (S728, S676; the player, 2026-12-22, on the first try: "I don't see much of a difference").
 *
 * The originals of the type (Warmongers, Golems Aplenty, Elbow Room, And One for All) are one ground from edge to edge, other grounds lie at the rim in wide lands, and no walls part the lands: woods and ranges stand in clumps
 * all over. Ours were lands of a color each behind walls. So a map of the type has one leading ground (leadground.js), two to four wide lands of another ground (wideLands), no walls where the player left Border
 * solidity alone (generate-cli.js), and what the walls would have blocked stands as clumps in the open ground (scatterClumps).
 */
'use strict';

const { staysJoined } = require('./townwoods');

/**
 * The second grounds of a field (S746; the player, 2026-12-24, on the strip beside And One for All: "THERE'S A COUPLE CASTLES IN MICROBIOMES, AND THE CAUSE OF THAT NEEDS TO BE ASSESSED"; S484: "the middle biomes always being tiny, and for
 * that to be always where the towns are"). Until then every town of another ground got a patch of about 170 tiles round it: 51 percent of our starts stood in a land under 250 tiles, 9 percent of the originals'.
 * Read on the eleven of the 28 originals whose leading ground takes more than half the land (lands28.js): three have no other land of any width, the others two to four, nearly all of them at the map's edge. Each row is one original's:
 * the ground, the share of the land in thousandths, and whether it lies at the edge.
 */
const ROWS = [
	[], [], [],   // Elbow Room, Sands of Blood; Crimson and Clover has four strips of 36 and less
	[['snow', 48, 1], ['swamp', 48, 1], ['rough', 46, 1], ['sand', 46, 1]],   // And One for All
	[['swamp', 154, 1], ['rough', 151, 1]],   // The Battle of Daeyan's Ford
	[['snow', 179, 1], ['snow', 141, 1], ['lava', 62, 1]],   // Undead Unrest
	[['sand', 148, 1], ['swamp', 106, 0]],   // Dragon Orb
	[['grass', 72, 1], ['grass', 65, 1], ['snow', 56, 1]],   // Golems Aplenty
	[['rough', 216, 1], ['swamp', 214, 1]],   // Sangraal's Thief
	[['dirt', 185, 0], ['rough', 138, 1], ['sand', 85, 1]],   // Race for the Town
	[['dirt', 183, 0], ['rough', 131, 1], ['sand', 68, 1]],   // The Great Race
];
/** No land narrower than this many tiles: a town that stands in one stands in a country, not in a spot. */
const LEAST = 300;

/**
 * Lays one original's row. out: ground code per tile, changed in place where it is `lead`; codeOf(name): the code of a ground, null where the map cannot use it; towns: gates, [x, y]: a town stands wholly in a land or wholly out of it.
 * Returns the lands laid, [{ ground, tiles, edge }].
 */
function wideLands({ W, H, out, lead, towns, codeOf, rng, rows = ROWS }) {
	const xy = c => [c % W, (c / W) | 0], four = (c, fn) => { const [x, y] = xy(c); if (x) fn(c - 1); if (x < W - 1) fn(c + 1); if (y) fn(c - W); if (y < H - 1) fn(c + W); }, laid = [];
	const lattice = step => { const w = Math.ceil(W / step) + 2, h = Math.ceil(H / step) + 2, v = Float64Array.from({ length: w * h }, () => rng()); return c => { const [x, y] = xy(c), i = Math.floor(x / step), j = Math.floor(y / step), a = x / step - i, b = y / step - j, at = (p, q) => v[(j + q) * w + i + p]; return (at(0, 0) * (1 - a) + at(1, 0) * a) * (1 - b) + (at(0, 1) * (1 - a) + at(1, 1) * a) * b; }; };
	const field = []; for (let c = 0; c < W * H; c++) if (out[c] === lead) field.push(c); if (field.length < 4 * LEAST) return laid;
	const row = rows[(rng() * rows.length) | 0], others = ['dirt', 'grass', 'rough', 'snow', 'swamp', 'sand', 'lava'].filter(n => codeOf(n) && codeOf(n) !== lead), used = new Set(row.map(r => r[0]));   // a ground that stands in for the field's own is none the row has
	const rim = field.filter(c => { const [x, y] = xy(c); return !x || !y || x === W - 1 || y === H - 1; }), boxes = towns.map(([gx, gy]) => { const b = []; for (let y = gy - 7; y <= gy + 3; y++) for (let x = gx - 5; x <= gx + 5; x++) if (x >= 0 && y >= 0 && x < W && y < H) b.push(y * W + x); return { b }; });   // the larger part decides: by the gate alone a castle stood on a green bulge pushed into the rough (72x72 seed 7026)
	for (const [name, share, edge] of row) {
		let ground = codeOf(name); if (!ground || ground === lead) { const left = others.filter(n => !used.has(n)), pick = (left.length ? left : others)[(rng() * (left.length || others.length)) | 0]; ground = pick && codeOf(pick); if (!ground) continue; used.add(pick); } else used.add(name);
		const want = Math.max(LEAST, Math.round(field.length * share / 1000 * (0.85 + 0.3 * rng()))), near = c => { const [x, y] = xy(c); for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const u = x + a, v = y + b; if (u >= 0 && v >= 0 && u < W && v < H && out[v * W + u] !== lead && laid.some(l => l.has.has(v * W + u))) return true; } return false; };
		// of twelve places the one farthest from the lands laid before
		const pool = (edge && rim.length ? rim : field).filter(c => out[c] === lead && !near(c)); if (!pool.length) continue; let seed = -1, best = -1;
		for (let k = 0; k < 12; k++) { const c = pool[(rng() * pool.length) | 0], [x, y] = xy(c), d = laid.length ? Math.min(...laid.map(l => Math.hypot(l.x - x, l.y - y))) : rng(); if (d > best) { best = d; seed = c; } }
		// it grows along the edge it lies on, half as long again as it is deep, with a rough rim of two sizes
		const [hx, hy] = xy(seed), along = !hy || hy === H - 1 ? 'x' : !hx || hx === W - 1 ? 'y' : '', wide = lattice(9), fine = lattice(4), has = new Set(), open = new Map([[seed, 0]]);
		while (open.size && has.size < want) {
			let c = -1, low = Infinity; for (const [n, v] of open) if (v < low) { low = v; c = n; } open.delete(c); if (c !== seed && near(c)) continue; has.add(c);
			four(c, n => { if (!has.has(n) && !open.has(n) && out[n] === lead) { const [x, y] = xy(n), a = (x - hx) / (along === 'x' ? 1.5 : 1), b = (y - hy) / (along === 'y' ? 1.5 : 1); open.set(n, Math.hypot(a, b) * (0.6 + 0.7 * wide(n) + 0.3 * fine(n))); } });
		}
		for (let k = 0; k < 2; k++) for (const c of [...has]) { let q = 0; four(c, n => { if (has.has(n)) q++; }); if (q < 2) has.delete(c); }
		for (const { b } of boxes) { const inn = b.filter(c => has.has(c)).length >= 0.4 * b.filter(c => out[c] === lead).length && b.some(c => has.has(c)); for (const c of b) if (inn ? out[c] === lead : has.has(c)) inn ? has.add(c) : has.delete(c); }
		// what the towns cut off goes: the largest piece stays, and only if it is wide enough
		let main = []; const seen = new Set(); for (const s0 of has) { if (seen.has(s0)) continue; const q = [s0]; seen.add(s0); for (let h = 0; h < q.length; h++) four(q[h], n => { if (has.has(n) && !seen.has(n)) { seen.add(n); q.push(n); } }); if (q.length > main.length) main = q; }
		if (main.length < LEAST * 0.85) continue; for (const c of main) out[c] = ground; laid.push({ x: hx, y: hy, has: new Set(main), ground, tiles: main.length, edge: !!edge });
	}
	return laid.map(({ ground, tiles, edge }) => ({ ground, tiles, edge }));
}

/**
 * Clumps of scenery in the bare ground: tiles two steps or more from anything that blocks (the originals of the type: 4.9 percent of their open tiles at the median, 13.6 at most on nine of ten).
 * open(c): nothing blocks the tile for good (a pickup's tile is open: it is taken and gone); keep(c): a tile no scenery may take (a road, a way in, a pickup, a stack's ring), which may have scenery beside it, as 96 percent of the
 * originals' loot has; accepts(cells): the ways stay whole; lay(c): blocks the tile, false
 * when no piece fits. want: the share to come down to. Returns { before, after, clumps, large, tiles }.
 */
function scatterClumps({ W, H, open, keep, accepts, lay, want = 0.05, rng }) {
	const N = W * H, free = new Uint8Array(N), tight = new Uint8Array(N); let all = 0; for (let c = 0; c < N; c++) if (open(c)) { free[c] = 1; all++; }
	const round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) fn((y + b) * W + x + a); };
	for (let c = 0; c < N; c++) if (keep(c)) tight[c] = 1;
	const bare = c => { if (!free[c]) return false; let r = true; round(c, n => { if (!free[n]) r = false; }); return r; };
	const list = () => { const l = []; for (let c = 0; c < N; c++) if (bare(c)) l.push(c); return l; };
	let now = list(); const out = { before: now.length / Math.max(1, all), after: 0, clumps: 0, large: 0, tiles: 0 }, dead = new Uint8Array(N);
	// two rounds: woods and ranges of 14 to 45 tiles in the widest bare places, then small ones of 4 to 13 where the ground is still too bare. Fewer and larger, with meadows between: small lumps spread evenly read as litter (the lead, S728)
	for (const [least, most, tries] of [[14, 45, 160], [4, 13, 500]]) {
		dead.fill(0);
		for (let t = 0; t < tries * Math.max(1, N / 5184) && now.length > want * all; t++) {
			const pool = now.filter(c => !dead[c] && !tight[c]); if (!pool.length) break;
			// of six places the one with the most bare ground round it
			let seed = -1, best = -1; const here = new Set(now); for (let k = 0; k < 6; k++) { const c = pool[(rng() * pool.length) | 0]; let n = 0; const x = c % W, y = (c / W) | 0; for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H && here.has((y + b) * W + x + a)) n++; if (n > best) { best = n; seed = c; } }
			// it grows round its seed, longer one way than the other, with a rough rim
			const size = least + Math.floor((most - least + 1) * rng() * rng()), has = [seed], in_ = new Set(has), turn = Math.PI * rng(), long = 1 + rng(), far = new Map();
			const more = c => round(c, n => { if (!free[n] || tight[n] || in_.has(n)) return; in_.add(n); const a = n % W - seed % W, b = ((n / W) | 0) - ((seed / W) | 0); far.set(n, Math.hypot((a * Math.cos(turn) + b * Math.sin(turn)) / long, b * Math.cos(turn) - a * Math.sin(turn)) + 1.6 * rng()); });
			more(seed); while (far.size && has.length < size) { let c = -1, low = Infinity; for (const [n, v] of far) if (v < low) { low = v; c = n; } far.delete(c); has.push(c); more(c); }
			// where the ways need a part of the room, a smaller one may still stand there
			let ok = has; while (ok.length >= least && !accepts(ok)) ok = ok.slice(0, Math.floor(ok.length * 0.7));
			if (ok.length < least) { dead[seed] = 1; continue; }
			let n = 0; for (const c of ok) if (lay(c)) { free[c] = 0; n++; } if (!n) { dead[seed] = 1; continue; }
			out.clumps++; out.tiles += n; if (least > 4) out.large++; all -= n; now = now.filter(bare);
		}
	}
	out.after = now.length / Math.max(1, all); return out;
}

/** How much bare ground a map of the type keeps, one draw a map over the originals' own range (S226: every map of theirs, never their mean): share of the open tiles on 23 of them, up to the 90th in a hundred. */
const BARE = [0.003, 0.005, 0.006, 0.022, 0.025, 0.032, 0.039, 0.054, 0.059, 0.067, 0.07, 0.076, 0.077, 0.079, 0.099, 0.102, 0.105, 0.11, 0.121];
const drawBare = rng => { const p = rng() * (BARE.length - 1), i = Math.floor(p); return BARE[i] + (p - i) * ((BARE[i + 1] || BARE[i]) - BARE[i]); };

/**
 * Guards at the line round a start's land that a clump of scenery can stand in for: with the walls gone one stood every few steps there, 9 stacks per 1,000 tiles against 1.7 with walls, 16.4 on the map (the originals of the
 * type 13.3). What may be laid of a guard's ring is laid (mine(c): nothing but this guard keeps the tile), if the open land round it still joins by another way. The rest of the ring opens when the guard goes: it must hold
 * nothing worth taking (prize(c): a pickup, a way in) and join no two lands that no walk without a fight joined before (land(c): which one the tile is of, -1 for none; other(c): another stack's ring covers it still).
 * guards: their tiles; most: how many may go. Returns the tiles of those that went, `why` the others stayed.
 */
function guardsToWoods({ W, H, guards, most, open, mine, other = () => false, prize = () => false, land = () => -1, join = () => {}, accepts, lay, rng }) {
	const list = guards.slice(), gone = []; gone.why = { prize: 0, opens: 0, ways: 0, piece: 0 }; for (let i = list.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [list[i], list[j]] = [list[j], list[i]]; }
	const round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) fn((y + b) * W + x + a); };
	for (const g of list) {
		if (gone.length >= most) break; const cells = [], rest = []; round(g, c => { if (!open(c)) return; if (mine(c)) cells.push(c); else if (!other(c)) rest.push(c); });
		if (rest.some(prize)) { gone.why.prize++; continue; }
		// the tiles that open, group by group
		const left = new Set(rest), groups = []; let bad = false;
		while (left.size && !bad) { const q = [left.values().next().value], to = new Set(); left.delete(q[0]); for (let h = 0; h < q.length; h++) round(q[h], n => { if (left.delete(n)) q.push(n); const l = land(n); if (l >= 0) to.add(l); }); if (to.size > 1) bad = true; else groups.push([q, to]); }
		if (bad) { gone.why.opens++; continue; }
		if (cells.length && !accepts(cells)) { gone.why.ways++; continue; }
		if (!cells.every(c => lay(c, true))) { gone.why.piece++; continue; }
		for (const c of cells) lay(c); for (const [q, to] of groups) if (to.size) join(q, to.values().next().value); gone.push(g);
	}
	return gone;
}

/** The lands a start walks to with no fight at a link: its own and, link by link, every one behind an opening with no guard (a gate or monolith too). null when no start is known: then nothing may stay open. */
function homeLands({ starts, openings }) {
	const has = new Set(starts.filter(z => z >= 0)), free = (openings || []).filter(o => !o.guarded); if (!has.size) return null;
	for (let more = true; more;) { more = false; for (const o of free) if (has.has(o.a) !== has.has(o.b)) { has.add(o.a); has.add(o.b); more = true; } }
	return has;
}

module.exports = { wideLands, scatterClumps, staysJoined, drawBare, homeLands, guardsToWoods };
