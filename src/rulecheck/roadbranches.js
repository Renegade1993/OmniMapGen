'use strict';
/**
 * roadbranches.js - a branch of road that leads nowhere without having an end (S944, S274; the Reviewer, finding 35, December 31st, 2026): it hangs on the rest by one tile, runs into a ring or a curl and touches no door, so whoever
 * looks for ends passes it. Shared by the generator's last look at the roads (biome/roadlast.js) and by the check (sight.js).
 *
 * deadBranches(R, W, served) -> [{ at, tiles }]: R, a Set of the road tiles of one level (y * W + x); served(c), whether a tile stands at a door. The widest dead branch of each place, at being the tile it hangs on.
 */
function deadBranches(R, W, served) {
	const D = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1], near = c => { const x = c % W, r = []; for (const d of D) { const u = c + d; if (R.has(u) && Math.abs(u % W - x) < 2) r.push(u); } return r; };
	const out = [], inOne = new Set(), nb = new Map([...R].map(c => [c, near(c)]));
	// pieces first: a tile can only part the piece it lies in
	const seen = new Set();
	for (const s of R) {
		if (seen.has(s)) continue; const piece = [s]; seen.add(s); for (let h = 0; h < piece.length; h++) for (const u of nb.get(piece[h])) if (!seen.has(u)) { seen.add(u); piece.push(u); }
		for (const v of piece) {
			const ns = nb.get(v); if (ns.length < 2) continue;
			// the neighbors that hold together without v part nothing
			const near1 = new Set([ns[0]]), q0 = [ns[0]]; for (let h = 0; h < q0.length; h++) for (const u of ns) if (!near1.has(u) && nb.get(q0[h]).includes(u)) { near1.add(u); q0.push(u); } if (near1.size === ns.length) continue;
			const parts = [], of = new Set([v]);
			for (const n of ns) { if (of.has(n)) continue; const q = [n]; of.add(n); let door = served(n); for (let h = 0; h < q.length; h++) for (const u of nb.get(q[h])) if (!of.has(u)) { of.add(u); q.push(u); door = door || served(u); } parts.push({ q, door }); }
			if (parts.length < 2 || !(served(v) || parts.some(p => p.door))) continue;
			for (const p of parts) if (!p.door) out.push({ at: v, tiles: p.q });
		}
	}
	return out.sort((a, b) => b.tiles.length - a.tiles.length).filter(b => { if (b.tiles.some(c => inOne.has(c))) return false; for (const c of b.tiles) inOne.add(c); return true; });
}

module.exports = { deadBranches };
