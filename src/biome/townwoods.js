/**
 * townwoods.js - a town leans on scenery (S727, rule 5 of the study of the originals' scenery; the lead, 2026-12-24).
 *
 * On 94 originals two thirds of the tiles that touch a town are scenery: 70 percent above it, 65 beside it, 35 below, for the players' towns and the others alike. On Classic the players' towns had 5, 0 and 0: planLevel
 * reserves an apron round a town so that its road, its gate and its mines find room, and nothing came back to it. So once everything stands, scenery is laid on what is left of the apron.
 *
 * Scenery alone: nothing moves. Never on the gate's way in and the tiles before it, a road or a tile beside one, a pickup, a stack's ring or another building's way in; and never where the open land round it would no longer
 * join, with a fight or without one.
 */
'use strict';

// share of the ring under scenery, every tenth town of the originals from the least to the most (townring.js, 810 towns)
const SPREAD = [0, 0.22, 0.39, 0.45, 0.57, 0.65, 0.71, 0.76, 0.82, 0.88, 1];
/** The rows farther out go with a tile of the first this often: a stand of trees or a range behind a town, as the originals have it (58 percent of the second row above it), no hedge one tile deep. */
const DEEPER = [0.9, 0.65, 0.35];

/**
 * towns: [{ cells, gate }], tiles: what it blocks and where a hero stands to go in; open(c): nothing blocks the tile for good; hold(c): no scenery may stand there; accepts(cells): the open land still joins without them;
 * lay(c): blocks the tile, false when no piece fits. Returns per town { ring, before, after, want } (tiles; want a share).
 */
function leanTowns({ W, H, towns, open, scenery, hold, accepts, lay, rng }) {
	const out = [], at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1);
	for (const t of towns) {
		if (!t.cells.length) continue;
		const own = new Set(t.cells), xs = t.cells.map(c => c % W), ys = t.cells.map(c => (c / W) | 0), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
		// before the gate three tiles wide and three deep stay open: a hero comes out there, and the picture of a piece below would stand over him
		const court = new Set(); for (const g of t.gate) for (let b = 0; b <= 2; b++) for (let a = -1; a <= 1; a++) { const c = at(g % W + a, ((g / W) | 0) + b); if (c >= 0) court.add(c); }
		const ring = []; for (let y = y0 - 1; y <= y1 + 1; y++) for (let x = x0 - 1; x <= x1 + 1; x++) { const c = at(x, y); if (c >= 0 && !own.has(c) && !t.gate.includes(c) && (x < x0 || x > x1 || y < y0 || y > y1)) ring.push(c); }
		// the draw leans to the wooded towns: a road runs along the wall of ours, eight tiles of the ring at the median (originals one), and may not be covered, so the high draws fall short
		const p = Math.sqrt(rng()) * (SPREAD.length - 1), i = Math.min(SPREAD.length - 2, Math.floor(p)), want = SPREAD[i] + (p - i) * (SPREAD[i + 1] - SPREAD[i]);
		let have = ring.filter(scenery).length; const before = have, may = c => c >= 0 && open(c) && !hold(c) && !court.has(c);
		// from one side round the town, not here and there: the tiles by their angle from a drawn one, the ones below last
		const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, from = Math.PI * (1 + rng()), turn = c => { const d = Math.atan2(((c / W) | 0) - cy, c % W - cx) - from, r = Math.abs(((d + 3 * Math.PI) % (2 * Math.PI)) - Math.PI); return r + (((c / W) | 0) > y1 ? 1.5 : 0) + 0.15 * rng(); };
		const why = { held: 0, ways: 0, piece: 0 }, order = ring.map(c => [turn(c), c]).sort((a, b) => a[0] - b[0]);
		for (const [, c] of order) {
			if (have >= want * ring.length) break; if (scenery(c)) continue; if (!may(c)) { why.held++; continue; } if (!accepts([c])) { why.ways++; continue; } if (!lay(c)) { why.piece++; continue; } have++;
			const x = c % W, y = (c / W) | 0, dx = x < x0 ? -1 : x > x1 ? 1 : 0, dy = y < y0 ? -1 : y > y1 ? 1 : 0;
			for (let k = 0; k < DEEPER.length && rng() < DEEPER[k]; k++) { const n = at(x + dx * (k + 1), y + dy * (k + 1)); if (scenery(n)) continue; if (!may(n) || !accepts([n]) || !lay(n)) break; }
		}
		out.push({ ring: ring.length, before, after: have, want, ...why });
	}
	return out;
}

/** Whether the open tiles round `cells` still reach each other (8 ways) once `cells` are blocked: they all did through them. Stops as soon as the last one is found. */
function staysJoined({ W, H, open, cells }) {
	const gone = new Set(cells), rim = new Set(), round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) fn((y + b) * W + x + a); };
	for (const c of cells) round(c, n => { if (!gone.has(n) && open(n)) rim.add(n); });
	if (rim.size < 2) return true;
	// the walk marks its tiles by a number of its own in one field kept for all calls: on 252x252 this test was most of the time of the woods (S952)
	const N = W * H; if (MET.at.length < N) { MET.at = new Int32Array(N); MET.q = new Int32Array(N); MET.n = 0; } if (MET.n > 2e9) { MET.at.fill(0); MET.n = 0; }
	// the walks begin at every tile of the rim and go on by turns; two that meet are one. All one: joined. One that has nowhere left to go while others are apart: not joined, and only the smaller side was walked
	const seen = MET.at, who = MET.q, n0 = ++MET.n, root = [], lines = [], heads = []; let left = 0; const top = k => { while (root[k] !== k) k = root[k]; return k; };
	for (const c of rim) { seen[c] = n0; who[c] = left; root.push(left); lines.push([c]); heads.push(0); left++; }
	for (;;) for (let k = 0; k < root.length; k++) { if (root[k] !== k) continue; const line = lines[k]; if (heads[k] >= line.length) return false; const c = line[heads[k]++], x = c % W, y = (c / W) | 0; let me = k;
		for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b; if ((!a && !b) || u < 0 || v < 0 || u >= W || v >= H) continue; const n = v * W + u;
			if (seen[n] === n0) { const other = top(who[n]); if (other === me) continue; const [big, small] = lines[me].length - heads[me] >= lines[other].length - heads[other] ? [me, other] : [other, me]; root[small] = big; for (let i = heads[small]; i < lines[small].length; i++) lines[big].push(lines[small][i]); lines[small] = []; me = big; if (--left === 1) return true; continue; }
			if (gone.has(n) || !open(n)) continue; seen[n] = n0; who[n] = me; lines[me].push(n); } }
}
const MET = { at: new Int32Array(0), q: new Int32Array(0), n: 0 };

module.exports = { leanTowns, staysJoined, SPREAD };
