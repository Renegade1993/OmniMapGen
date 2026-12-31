'use strict';
/**
 * gatherwoods.js - the thin strands and single pieces of a planned map's scenery gathered into a few large closed woods with wide lawns between them (S752; the lead on the first planned map: "Theirs: few, big, closed, wide
 * calm lawns between. Ours: thin strands and rows all over the outer corners, hardly a lawn there").
 *
 * gather({ W, H, wood, may, open, keep, stay, calmAt, walk, calm, clear, fill, pull, rounds }) -> { moved, refused }
 *   wood(c)  scenery that may go; may(c) ground this pass works on; open(c) bare ground; keep(c) stays bare; stay(c) scenery that has to stay (it closes a building's door to those who did not beat its stack)
 *   calmAt(c)   open ground one walks without a fight; walk(cells), calm(cells): the ways hold without these tiles
 *   clear(c), fill(c)   take the scenery off tile c, lay some on it (false: none fits); pull(c) 0..1 where the plan wants its woods
 *   wall(c)  ground beside a wall that stays: no wood is laid there and what stands there goes first, so that the woods stand free of the walls
 * A tile of wood leaves the place with the least wood round it for the place with the most, so the amount stays. No tile is cleared that would join two pieces of ground a stack keeps apart.
 */
function gather({ W, H, wood, may, open, keep, stay, calmAt, walk, calm, clear, fill, pull = () => 0, wall = () => false, rounds = 9, R = 3, share = 0.25, small = 8 }) {
	const N = W * H, out = { moved: 0, refused: 0, gone: 0 }, round8 = c => { const x = c % W, y = (c / W) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < W && y + b < H) l.push((y + b) * W + x + a); return l; };
	const up = new Int32Array(N).fill(-1), root = c => { while (up[c] !== c) { up[c] = up[up[c]]; c = up[c]; } return c; };
	const mark = () => { up.fill(-1); for (let c = 0; c < N; c++) if (calmAt(c)) up[c] = c; for (let c = 0; c < N; c++) if (up[c] >= 0) for (const q of round8(c)) if (up[q] >= 0) { const a = root(c), b = root(q); if (a !== b) up[a] = b; } };
	const apart = c => new Set(round8(c).filter(q => up[q] >= 0).map(root)).size > 1, weight = []; for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) { const d = Math.hypot(a, b); if (d <= R + 0.3) weight.push([a, b, 1 / (1 + 0.35 * d * d)]); }
	const total = weight.reduce((n, w) => n + w[2], 0), thick = c => { const x = c % W, y = (c / W) | 0; let n = 0; for (const [a, b, w] of weight) { const u = x + a, v = y + b; if (u < 0 || v < 0 || u >= W || v >= H || !open(v * W + u)) n += w; } return n / total + 0.42 * pull(c); };
	// a strand: open ground on both sides of it, or a corner sticking out; it goes first
	const strand = c => { const x = c % W, y = (c / W) | 0, o = (a, b) => x + a >= 0 && y + b >= 0 && x + a < W && y + b < H && open((y + b) * W + x + a); return (o(1, 0) && o(-1, 0)) || (o(0, 1) && o(0, -1)) || (o(2, 0) && o(-1, 0) && o(0, 2)) || (o(0, 2) && o(0, -1) && o(2, 0)); };
	for (let r = 0; r < rounds; r++) {
		mark(); const from = [], to = []; for (let c = 0; c < N; c++) { if (!may(c)) continue; if (wood(c)) { if (!stay(c)) from.push([thick(c) * (strand(c) ? 0.55 : 1) * (wall(c) ? 0.6 : 1), c]); } else if (open(c) && !keep(c) && !wall(c)) to.push([thick(c), c]); }
		from.sort((a, b) => a[0] - b[0]); to.sort((a, b) => b[0] - a[0]); const most = Math.ceil(from.length * share); let i = 0, n = 0;
		for (const [t, c] of to) {
			if (n >= most || i >= from.length) break; while (i < from.length && (apart(from[i][1]) || !wood(from[i][1]))) { i++; out.refused++; } if (i >= from.length || from[i][0] >= t - 0.02) break;
			if (!open(c) || !walk([c]) || !calm([c]) || !fill(c)) { out.refused++; continue; } up[c] = -1; const f = from[i++][1]; clear(f); if (calmAt(f)) { up[f] = f; for (const q of round8(f)) if (up[q] >= 0) up[root(q)] = root(f); } n++; }
		out.moved += n; if (n < 5) break;
	}
	// what is still a speck goes: a mass of fewer than `small` tiles, wherever none of it holds two grounds apart or closes a door; one that leans on a building stays
	mark(); const seen = new Uint8Array(N); for (let c = 0; c < N; c++) {
		if (seen[c] || !may(c) || !wood(c)) continue; const g = [c]; let touch = 0; seen[c] = 1; for (let h = 0; h < g.length; h++) for (const q of round8(g[h])) if (!seen[q] && !open(q)) { if (wood(q) && may(q)) { seen[q] = 1; g.push(q); } else touch++; }
		if (g.length >= small || touch > 2) continue; for (const q of g) { if (stay(q) || apart(q)) continue; clear(q); out.gone++; if (calmAt(q)) { up[q] = q; for (const w of round8(q)) if (up[w] >= 0) up[root(w)] = root(q); } } }
	return out;
}

/**
 * Where a plan wants its woods: `n` places in each country, at the same distance and the same angle from its axis in every one, so that the sides are alike. Returns pull(c).
 * With a wild land that crosses the map (plan.frames, mapplan.js) the places go by each country's own heart, and the wild land (wild: its tiles; towns: its castles) has its own, far from each other.
 */
function woodsOf(plan, W, H, rng, n = 3, size = 0.075, wild = [], towns = []) {
	const slant = () => (rng() < 0.5 ? 1 : -1) * (0.55 + 0.45 * rng());
	// the middle's own woods, far from its heart, from its castles and from each other
	const wilds = () => { const at = [], far = [[plan.cx, plan.cy], ...towns.map(t => [t.x, t.y])]; for (let k = Math.round(wild.length / (plan.side * plan.side) * 14); k > 0 && wild.length; k--) { let best = null, v = -1; for (const c of wild) { const d = Math.min(...far.map(([x, y]) => Math.hypot(c % W - x, ((c / W) | 0) - y))) * (0.8 + 0.4 * rng()); if (d > v) { v = d; best = c; } } far.push([best % W, (best / W) | 0]); at.push([best % W, (best / W) | 0, plan.side * size * (0.7 + 0.5 * rng()), slant(), 1.3 + 0.35 * rng()]); } return at; };
	// half of the scenery inside the originals' countries stands free of the wall round them (10 / 47 / 97 percent hangs together with it, ours 79 / 97 / 100): the places lie well inside
	if (plan.frames) {
		const from = rng(), spots = [...Array(n)].map((_, i) => [0.3 + 0.32 * rng(), (i + from + 0.4 * rng()) / n * 2 * Math.PI, plan.side * size * (0.7 + 0.5 * rng()), slant(), 1.3 + 0.35 * rng()]), at = plan.frames.flatMap(f => spots.map(([r, t, s, g, e]) => [f.x + r * f.r * Math.cos(f.a + t), f.y + r * f.r * Math.sin(f.a + t), s * Math.min(1, f.r / (0.24 * plan.side)), g, e]));
		at.push(...wilds()); return pull(at, W); }
	const spots = []; for (let i = 0; i < n; i++) spots.push([plan.side * (0.3 + 0.22 * ((i + rng()) / n)) * 1.05, (i % 2 ? 1 : -1) * (0.38 + 0.3 * rng()), plan.side * size * (0.8 + 0.5 * rng()), slant(), 1.3 + 0.35 * rng()]);
	const at = plan.axis.flatMap(a => spots.map(([r, t, s, g, e]) => [plan.cx + r * Math.cos(a + t), plan.cy + r * Math.sin(a + t), s, g, e])); at.push(...wilds()); return pull(at, W);
}
// a wood is longer than wide and lies slantwise (g its angle, e how long): gathered round a point it filled its box like a block, on snow above all (the lead, 2026-12-25; a wood of 10 tiles and more fills 44 / 53 / 73 percent of its box on the originals)
const pull = (at, W) => c => { let m = 0; for (const [x, y, s, g = 0, e = 1] of at) { const a = c % W - x, b = ((c / W) | 0) - y, d = Math.hypot((a * Math.cos(g) + b * Math.sin(g)) / e, (b * Math.cos(g) - a * Math.sin(g)) * e) / s; if (d < 1.4) m = Math.max(m, Math.min(1, 1.4 - d)); } return m; };

module.exports = { gather, woodsOf };
