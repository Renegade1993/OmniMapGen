'use strict';
/**
 * portalends.js - Guards at portals Off means no monster in front of any portal end (the player, 2026-10-05: "with that setting off i got
 * guards in front of portals"; 59 of 60 monolith ends on a k1005c map had a monster within a tile, nearly all of them the template
 * link's own guard carried through Guards at bottlenecks). Run after every pass that places a monster: a monster whose tile or whose
 * ring touches a monolith's visiting tile or the tiles round it goes, whatever placed it (link guard, pile guard, dear-loot guard,
 * the engine's own rule); a pile whose guard stood there is left unguarded. Returns { removed }.
 */
const MON = /^(monster|randomMonster)/;

function clearPortalEnds(plan, W, H, l, blocked, d) {
	const { OCCUPIED, blockingCells, visitableCells, allowedDirs } = d;
	const out = { removed: 0 };
	const zone = new Set();
	for (const o of plan.objects) {
		if ((o.l || 0) !== l || !o.template || !/^monolith/.test(o.type)) continue;
		// the visiting tile and the tiles it is entered from, and the ring round those (the reach mapsight reads as "in front of")
		const ends = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { ends.push([vx, vy]); for (const [dx, dy] of allowedDirs(o.template)) ends.push([vx + dx, vy + dy]); }
		for (const [ex, ey] of ends)
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = ex + dx, y = ey + dy;
				if (x >= 0 && y >= 0 && x < W && y < H) zone.add(y * W + x);
			}
	}
	if (!zone.size) return out;
	const keep = [];
	for (const o of plan.objects) {
		if ((o.l || 0) === l && MON.test(o.type) && o.template && o.template.mask) {
			// the tiles it blocks go free with it; its own tile is in the test either way, and is freed alone only when it blocks nothing
			const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
			const anchor = o.y * W + o.x;
			if (zone.has(anchor) || [...own].some(c => zone.has(c))) {
				for (const c of own.size ? own : [anchor]) blocked[l * W * H + c] &= ~OCCUPIED;
				out.removed++;
				continue;
			}
		}
		keep.push(o);
	}
	plan.objects.length = 0;
	plan.objects.push(...keep);
	return out;
}

/**
 * The monsters of a finished object list that stand in front of a portal end (the same ring as clearPortalEnds), for the passes that run after planMap: displacePickups
 * moves a pile with its guard, and one such stack came to stand beside a monolith with Guards at portals Off (Coldshadow 72x72 four players seed 2, the portal-guards test,
 * red on v0.3.36 too; plans[0].objects had no stack there at the end of planMap). Returns the Set of monsters to take off; the caller removes them from every list.
 */
function monstersInPortalZone(objects, W, H, d) {
	const { blockingCells, visitableCells, allowedDirs } = d;
	const zone = new Map();
	for (const o of objects) {
		if (!o.template || !/^monolith/.test(o.type)) continue;
		const l = o.l || 0, z = zone.get(l) || new Set();
		zone.set(l, z);
		const ends = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { ends.push([vx, vy]); for (const [dx, dy] of allowedDirs(o.template)) ends.push([vx + dx, vy + dy]); }
		for (const [ex, ey] of ends)
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = ex + dx, y = ey + dy;
				if (x >= 0 && y >= 0 && x < W && y < H) z.add(y * W + x);
			}
	}
	const drop = new Set();
	for (const o of objects) {
		const z = zone.get(o.l || 0);
		if (!z || !MON.test(o.type) || !o.template || !o.template.mask) continue;
		if (z.has(o.y * W + o.x) || blockingCells(o.template, o.x, o.y).some(([a, b]) => z.has(b * W + a))) drop.add(o);
	}
	return drop;
}

/**
 * Off, once more: the stacks that shut a pocket round a portal end (S754, 2026-12-26). None stands in front of the end, but the end lies in a pocket of POCKET tiles or fewer whose one mouth is in the ring of a stack that
 * guards something else, so a hero who comes out has to fight (Coldshadow 72x72 four players, seeds 1 to 8: 7 of 36 ends, pockets of 17 to 27 tiles). Of the stacks one of which opens the pocket on wide ground the least goes:
 * one that has nothing dear in its ring before one that has, then the smaller. A stack on the line of two lands stays (Guards at bottlenecks is a setting of its own), and so does the pocket no single stack opens.
 * d.ground(l, c): whether a hero can stand on the tile's ground at all; d.zone(l, c): its land. Returns the Set of stacks to take off.
 */
const POCKET = 30, DEAR = /^(randomArtifactMajor|randomArtifactRelic|artifact|pandoraBox|prison|mine|creatureGenerator|creatureBank)/;
function pocketStacks(objects, W, H, d) {
	const { blockingCells, visitableCells, allowedDirs, ground, zone } = d, drop = new Set(), inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const round = c => { const L = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(c % W + dx, ((c / W) | 0) + dy)) L.push(c + dy * W + dx); return L; };
	for (const l of new Set(objects.filter(o => o.template && /^monolith/.test(o.type)).map(o => o.l || 0))) {
		const here = objects.filter(o => (o.l || 0) === l && o.template && o.template.mask), on = new Uint8Array(W * H), rings = new Map();
		for (const o of here) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inb(x, y)) on[y * W + x] = 1;
		const stacks = here.filter(o => MON.test(o.type)).map(m => { const v = visitableCells(m.template, m.x, m.y)[0] || [m.x, m.y], c = v[1] * W + v[0]; return { m, c, ring: round(c) }; });
		for (const s of stacks) for (const c of s.ring) { if (!rings.has(c)) rings.set(c, new Set()); rings.get(c).add(s); }
		// the ground a hero walks from these tiles outside every ring, with s and those taken off out of the way; no farther than the pocket's size
		const flood = (from, s) => {
			const held = c => { const r = rings.get(c); return r && [...r].some(q => q !== s && !drop.has(q.m)); }, own = new Set(s ? blockingCells(s.m.template, s.m.x, s.m.y).map(([x, y]) => y * W + x) : []);
			const free = c => (!on[c] || own.has(c)) && ground(l, c) && !held(c), seen = new Set(from.filter(free)), q = [...seen];
			for (let i = 0; i < q.length && q.length <= POCKET; i++) for (const n of round(q[i])) if (!seen.has(n) && free(n)) { seen.add(n); q.push(n); }
			return q;
		};
		for (const e of here) {
			if (!/^monolith/.test(e.type)) continue;
			const from = []; for (const [vx, vy] of visitableCells(e.template, e.x, e.y)) for (const [dx, dy] of allowedDirs(e.template)) if (inb(vx + dx, vy + dy)) from.push((vy + dy) * W + vx + dx);
			const pocket = flood(from, null); if (!pocket.length || pocket.length > POCKET) continue;
			const beside = new Set(); for (const c of pocket) for (const n of round(c)) for (const s of rings.get(n) || []) if (!drop.has(s.m)) beside.add(s);
			const dear = s => here.some(o => DEAR.test(o.type) && [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].some(([x, y]) => s.ring.includes(y * W + x))) ? 1 : 0, size = s => Number((/Level(\d)$/.exec(s.m.type) || [])[1] || 0) * 1000 + ((s.m.options || {}).amount || 0);
			const one = [...beside].filter(s => s.ring.every(c => zone(l, c) === zone(l, s.c) || !ground(l, c)) && flood(from, s).length > POCKET).sort((a, b) => dear(a) - dear(b) || size(a) - size(b) || a.c - b.c)[0];
			if (one) drop.add(one.m);
		}
	}
	return drop;
}

module.exports = { clearPortalEnds, monstersInPortalZone, pocketStacks };
