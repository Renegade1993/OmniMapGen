'use strict';

/**
 * S752: a start's way to its own sawmill or ore pit, where taking one stack off is not enough (72x72, seed 60007: the sawmill lay in the start's own country behind three trees on one side and a stack
 * before a treasure on the other). The cheapest way from the ground the start walks without a fight to one of the mine's doors: a step on open ground costs 1, a tile of scenery 3, a tile under a stack's
 * eye 7. It never leaves the country, never goes through what may not go and never under a stack that has to stay.
 *
 * wayTo({ W, H, from, to, inside(c), open(c), scenery(c), eyes(c) }): from and to are tiles; eyes(c) gives the stacks that watch a tile, or null where one of them has to stay.
 * Returns { way, cut, stacks, cost } (the tiles that were not free, those of them under scenery, the stacks to take off) or null.
 */
function wayTo({ W, H, from, to, inside, open, scenery, eyes }) {
	const N = W * H, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), goal = new Set([...to].filter(c => c >= 0 && c < N)), layers = [[]];
	const put = (c, d, p) => { if (d >= dist[c]) return; dist[c] = d; prev[c] = p; (layers[d] || (layers[d] = [])).push(c); };
	for (const c of from) put(c, 0, -1);
	let hit = -1;
	for (let d = 0; d < layers.length && hit < 0; d++) {
		for (const c of layers[d] || []) {
			if (dist[c] !== d) continue;
			if (goal.has(c)) { hit = c; break; }
			const x = c % W, y = (c / W) | 0;
			for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
				const u = x + a, v = y + b, t = v * W + u; if ((!a && !b) || u < 0 || v < 0 || u >= W || v >= H || !inside(t)) continue;
				const free = open(t); if (!free && !scenery(t)) continue;
				const e = eyes(t); if (e === null) continue;
				put(t, d + 1 + (free ? 0 : 2) + (e.length ? 6 : 0), c);
			}
		}
	}
	if (hit < 0) return null;
	const way = [], cut = [], stacks = new Set();
	for (let c = hit; c >= 0; c = prev[c]) { const e = eyes(c) || []; if (!open(c)) cut.push(c); if (!open(c) || e.length) way.push(c); for (const s of e) stacks.add(s); }
	return { way: way.reverse(), cut: cut.reverse(), stacks, cost: dist[hit] };
}

module.exports = { wayTo };
