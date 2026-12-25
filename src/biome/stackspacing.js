/**
 * stackspacing.js - no stack stands beside another (S110, S042; stock: 0 of 15,920 stacks on its 98 maps; test/stock-guard-spacing-36.test.js). Two passes made such pairs on tight maps, and
 * each asks here for a tile where the guard still does all it did:
 *  - two doorways whose middle tiles touch (three areas' corner): one guard goes to another tile of its own doorway (spaceDoorGuards, called by planLevel);
 *  - a portal's guard put on the tile straight below its portal steps up beside a stack that was there first: that stack steps aside, or goes where the portal's guard now holds
 *    everything it held (stepAside, called by guardsOnExits).
 */
'use strict';

const cheb = (a, b, W) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));

/**
 * guards: [{ cell, edge: [zone, zone] }], changed in place; openings: [{ a, b, hole, inner }]; taken(c): the tile cannot hold a guard. A guard with another within one tile moves to the nearest tile
 * of its own doorway (hole and the tiles before it) that is two or more from every guard and from which it still reaches every step from the one zone into the other that it reached before.
 * Returns [{ from, to }].
 */
function spaceDoorGuards(guards, openings, taken, zone, W, H) {
	const moved = [];
	for (const g of guards) {
		const others = guards.filter(q => q !== g && q.cell !== g.cell).map(q => q.cell);
		if (!others.some(c => cheb(c, g.cell, W) <= 1)) continue;
		const o = openings.find(q => q.kind !== 'portal' && q.hole.includes(g.cell)); if (!o) continue;
		const own = [...new Set([...o.hole, ...(o.inner || [])])], [za, zb] = g.edge, steps = [];
		for (const u of own) if (zone[u] === za) for (const v of own) if (zone[v] === zb && cheb(u, v, W) <= 1) steps.push([u, v]);
		const holds = c => steps.filter(([u, v]) => cheb(u, c, W) <= 1 || cheb(v, c, W) <= 1);
		const now = holds(g.cell); if (!now.length) continue;
		const to = own.filter(c => c !== g.cell && !taken(c) && !others.some(q => cheb(q, c, W) <= 1)).filter(c => { const h = new Set(holds(c)); return now.every(s => h.has(s)); })
			.sort((p, q) => cheb(p, g.cell, W) - cheb(q, g.cell, W) || p - q)[0];
		if (to === undefined) continue;
		moved.push({ from: g.cell, to }); g.cell = to;
	}
	return moved;
}

/**
 * walk(c): a hero can stand on c (a stack's and a pickup's own tile too). stands: the tiles of every stack of the level but `from`; from: the stack that has to give way; things: the entrance tiles of
 * every building and pickup; fits(c): the stack fits on c. Returns the nearest tile within two steps, two or more from every other stack, or null where the stack is needed nowhere (it can go), or
 * undefined where neither holds. "Does all it did" means: no two parts of the level that a hero without a fight finds apart are joined, and nothing that no hero reached without a fight can be reached now.
 */
function stepAside({ W, H, walk, stands, from, things, fits }) {
	const N = W * H, ringOf = list => { const g = new Uint8Array(N); for (const s of list) round(s, c => { g[c] = 1; }); return g; };
	const round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) fn(v * W + u); } };
	const parts = ring => { const p = new Int32Array(N).fill(-1); let k = 0; for (let s = 0; s < N; s++) { if (p[s] >= 0 || ring[s] || !walk(s)) continue; const q = [s]; p[s] = k; for (let h = 0; h < q.length; h++) round(q[h], c => { if (p[c] < 0 && !ring[c] && walk(c)) { p[c] = k; q.push(c); } }); k++; } return p; };
	const reached = (p, live = null) => things.map(t => { let r = false; round(t, c => { if (p[c] >= 0 && (!live || live.has(p[c]))) r = true; }); return r; });
	const before = parts(ringOf([...stands, from])), had = reached(before);
	const same = list => {
		const after = parts(ringOf(list)), of = new Map();
		for (let c = 0; c < N; c++) if (before[c] >= 0 && after[c] >= 0) { if (!of.has(after[c])) of.set(after[c], before[c]); else if (of.get(after[c]) !== before[c]) return false; }
		// a tile no guard covers any more counts only where a hero stood before, or where such ground joins it: between two rings it is a tile nobody comes to
		return !reached(after, of).some((r, i) => r && !had[i]);
	};
	const near = []; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const x = from % W + dx, y = ((from / W) | 0) + dy; if ((dx || dy) && x >= 0 && y >= 0 && x < W && y < H) near.push([Math.max(Math.abs(dx), Math.abs(dy)) * 10 + Math.abs(dx) + Math.abs(dy), y * W + x]); }
	for (const [, c] of near.sort((a, b) => a[0] - b[0])) if (!stands.some(s => cheb(s, c, W) <= 1) && fits(c) && same([...stands, c])) return c;
	return same(stands) ? null : undefined;
}

module.exports = { spaceDoorGuards, stepAside };
