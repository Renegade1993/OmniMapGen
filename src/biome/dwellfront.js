'use strict';
/**
 * dwellfront.js - on an open field a dwelling of level 4 or more cannot be entered past its stack (S055, the player: "t4 and above usually require guard fights to access and flag", and of taking those guards off: "yes, that's
 * stock vcmi behavior across all maps, and should have never been removed"; the lead, 2026-12-24, for Open Country too).
 *
 * Every such dwelling had its stack, but the tiles past the stack's ring stayed open: approachclose.js closes them with scenery on ground no way is held on, and on a field most of it is held. 19 of 70 fronts could be
 * entered with no fight (108x108, seeds 20 to 29). Now that everything stands, the ways themselves can be asked: a tile of the front past the ring gets a piece of scenery where the ground stays joined without it; else
 * the stack moves to where it covers what is left; else a stack like it is set there.
 *
 * coverFronts({ W, H, dwellings, stacks, open, spot, watched, holds, joined, place, closes, close, post }) -> { fronts, closed, moved, posted, left }
 *   dwellings  [{ front: [c], level }]   the tiles a hero enters it from
 *   stacks     [{ x, y, .. }]        a moved one gets its new x, y, a new one is added
 *   open(c)    nothing blocks the tile for good and nothing lies on it
 *   spot(c, g) stack g may stand there (g none: a new one)
 *   watched(g, d) what lies in the ring of g now, d the front being covered: one list of tiles a thing, each of which has to stay in a ring
 *   holds(g)   -> (x, y) => whether the steps between lands g alone holds shut stay shut from there
 *   joined(g, x, y) whether the ground walked without a fight still hangs together with g there
 *   place(g)   g has moved to its new x, y
 *   closes(cells)   scenery may take all these tiles; close(c) lays it, false where no piece fits
 *   post(x, y, like) sets a new stack like `like` and returns it; null: never a new one
 *
 * The dear pieces of loot go through it too, those with a stack beside them (S166, S050: "all approaches blocked by loot, blockers or a guard's one-tile ring"): their front is every tile round them.
 */
const REACH = 3;   // how far from its front a dwelling's own stack may stand

function coverFronts({ W, H, dwellings, stacks, open, spot, watched, holds, joined, place, closes, close, post }) {
	const out = { fronts: 0, closed: 0, moved: 0, posted: 0, left: 0 }, far = (c, x, y) => Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y));
	const ringed = (c, but) => stacks.some(g => g !== but && far(c, g.x, g.y) <= 1);
	// the strength a new one has: the dwelling's own stack's, else that of the stack of the dwelling nearest in level
	const own = d => stacks.find(g => d.front.some(c => far(c, g.x, g.y) <= 1)), guardOf = d => own(d) || dwellings.filter(q => q !== d && own(q)).sort((a, b) => Math.abs(a.level - d.level) - Math.abs(b.level - d.level)).map(own)[0];
	for (const d of dwellings) {
		const need = d.front.filter(open); let bare = need.filter(c => !ringed(c)); if (!bare.length) continue; out.fronts++;
		const shut = cells => { let n = 0; for (const c of cells) if (close(c)) n++; out.closed += n; return n === cells.length; };
		if (bare.length < need.length && closes(bare) && shut(bare)) continue;
		// where a stack may go: the tiles that cover some of the front, the most first; what it leaves is closed
		const near = stacks.map(g => [Math.min(...need.map(c => far(c, g.x, g.y))), g]).filter(([k]) => k <= REACH).sort((a, b) => a[0] - b[0]).map(([, g]) => g); let done = false;
		const seats = new Set(); for (const c of need) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if (x >= 0 && y >= 0 && x < W && y < H && open(y * W + x)) seats.add(y * W + x); }
		for (const g of post ? [...near, null] : near) {
			if (done) break;
			const like = g || guardOf(d) || near[0]; if (!like) break;
			const keep = g ? watched(g, d) : [], step = g ? holds(g) : () => true, rest = (x, y) => need.filter(c => c !== y * W + x && far(c, x, y) > 1 && !ringed(c, g));
			const cand = [...seats].map(c => [c % W, (c / W) | 0]).filter(([x, y]) => !(g && x === g.x && y === g.y) && spot(y * W + x, g) && !stacks.some(q => q !== g && Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) <= 1)).map(([x, y]) => [rest(x, y), g ? Math.max(Math.abs(x - g.x), Math.abs(y - g.y)) : 0, x, y]);
			for (const [over, , x, y] of cand.sort((a, b) => a[0].length - b[0].length || a[1] - b[1])) {
				if (!keep.every(t => t.every(c => far(c, x, y) <= 1 || ringed(c, g))) || !step(x, y) || !joined(g, x, y) || (over.length && !closes(over))) continue;
				if (g) { g.x = x; g.y = y; place(g); out.moved++; } else { stacks.push(post(x, y, like)); out.posted++; }
				shut(over); done = true; break;
			}
		}
		if (d.front.some(c => open(c) && !ringed(c))) out.left++;
	}
	return out;
}

module.exports = { coverFronts };
