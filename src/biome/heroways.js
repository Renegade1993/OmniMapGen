/**
 * heroways.js - what a hero comes to on one level of a finished map, for a late pass that puts something down (an added obelisk, generate.js; the open side of a guarded pile, wholepiles.js shutAgain).
 *
 * He walks from the towns, gates and monoliths of the level (on a level with none of them, from its largest ground): over loot, which he takes, and through stacks, which he fights. A building is entered and never
 * walked on from. A pickup entered from some sides only (a lost wagon) stays where it is when it has been visited, and the engine asks its sides for the step onto it and for the step off (CMap::canMoveBetween); a prison alone is free ground once it is opened, for the freed hero stands there. Held for free ground once taken (2026-12-23 to 31), wagons shut four of 100 maps' pockets and no pass saw it (R63, S956). A thing is
 * reached when he comes to a tile it is entered from; an open tile beside its door that nobody comes to is no way in (C2). Where the level has water the same is asked with a boat at every shore, so the only landing
 * place of a shore stays (C3). He lands on a free tile only, never on a stack or a pickup (the engine's LayerTransitionRule: a tile with anything to visit on it is no landing place).
 *
 *   heroWays({ W, H, objects, ground, water, C, held }) -> { goes(c), reached(c), loses(cells, nook) }
 *     objects    this level's objects; ground(c): land a hero can stand on; water(c): sea, where the level has any; C: content.js; held(c): a tile that may not be cut off at all (a road, reserved ground)
 *     reached    whether he comes to tile c on foot
 *     sails      the same with a boat at every shore, where the level has water
 *     loses      whether with these tiles shut he no longer comes to something he comes to now, to a tile with a stack or loot on it, or to more than `nook` empty tiles (default none)
 */
'use strict';
const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const HUB = /^(town|randomTown|subterraneanGate|monolith\w*)$/;   // the whole name: a "townGate" is a building a hero has to come to (the Checker, 2026-12-24: two of them shut in, the walk began inside)

function heroWays({ W, H, objects, ground, water = null, C, held = () => false }) {
	const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES } = C, N = W * H, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const hard = new Uint8Array(N), soft = new Map(), stays = new Map(), things = [], doorAt = new Set(), hubs = [], steps = [], dirsOf = new Map();
	const dirs = tpl => { if (!dirsOf.has(tpl)) dirsOf.set(tpl, allowedDirs(tpl)); return dirsOf.get(tpl); };
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue;
		const taken = REMOVABLE_TYPES.has(o.type), stack = /^(monster|randomMonster)/.test(o.type), own = visitableCells(o.template, o.x, o.y).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inb(x, y) && !(taken && own.includes(y * W + x))) hard[y * W + x] = 1;
		if (taken) { const d = stack ? null : new Set(dirs(o.template).map(String)); for (const c of own) { soft.set(c, d); if (d && d.size < 8 && o.type !== 'prison') stays.set(c, d); } } else for (const c of own) hard[c] = 1;
		if (!own.length || stack) continue;
		const doors = own.flatMap(c => dirs(o.template).map(([dx, dy]) => [c % W + dx, ((c / W) | 0) + dy])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x)
			.filter(c => !water || !water(c) || ground(c) || own.some(water));   // a thing ashore is not entered from a boat: he lands first
		things.push(doors); for (const c of doors) doorAt.add(c);
		if (HUB.test(o.type)) for (const c of own) for (const [dx, dy] of dirs(o.template)) { const u = c % W + dx, v = ((c / W) | 0) + dy; if (inb(u, v)) steps.push([c, v * W + u]); }   // out of the gate, onto a pickup by the side it is entered from
	}
	const land = new Uint8Array(N), sea = water ? new Uint8Array(N) : null; let wet = false;
	for (let c = 0; c < N; c++) { if (!hard[c] && ground(c)) land[c] = 1; else if (sea && !hard[c] && water(c)) { sea[c] = 1; wet = true; } }
	const goes = c => land[c] === 1;
	/** The step from a to b, the side a pickup on b is entered from kept. */
	const may = (a, b) => { const d = soft.get(b); if (d !== undefined && sea && sea[a] && land[b]) return false; const off = stays.get(a); if (off && !off.has((b % W - a % W) + ',' + (((b / W) | 0) - ((a / W) | 0)))) return false; return !d || d.has((a % W - b % W) + ',' + (((a / W) | 0) - ((b / W) | 0))); };
	for (const [a, b] of steps) if (may(a, b)) hubs.push(b);
	const walk = (from, shut, boat) => {
		const seen = new Uint8Array(N), q = [], on = c => (land[c] || (boat && sea[c])) && !(shut && shut.has(c));
		for (const c of from) if (on(c) && !seen[c]) { seen[c] = 1; q.push(c); }
		for (let h = 0; h < q.length; h++) { const a = q[h], x = a % W, y = (a / W) | 0; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy, b = v * W + u; if (inb(u, v) && !seen[b] && on(b) && may(a, b)) { seen[b] = 1; q.push(b); } } }
		return seen;
	};
	let start = null; const base = new Map();
	const starts = () => {
		if (start) return start;
		if (hubs.some(goes)) return (start = hubs);
		const of = new Uint8Array(N); let best = [];
		for (let s = 0; s < N; s++) if (land[s] && !of[s]) { const r = walk([s], null, false), l = []; for (let c = 0; c < N; c++) if (r[c] && !of[c]) { of[c] = 1; l.push(c); } if (l.length > best.length) best = l; }
		return (start = best.slice(0, 1));   // one tile: with all of them a part cut off would be a start of its own
	};
	const now = boat => { if (!base.has(boat)) base.set(boat, walk(starts(), null, boat)); return base.get(boat); };
	const loses = (cells, nook = 0) => {
		const shut = new Set(cells);
		// a tile in the open: the ground round it hangs together without it, and nothing is entered from it
		if (cells.length === 1 && !doorAt.has(cells[0])) {
			const c = cells[0], x = c % W, y = (c / W) | 0, beside = D8.map(([dx, dy]) => [x + dx, y + dy]).filter(([u, v]) => inb(u, v) && (land[v * W + u] || (wet && sea[v * W + u])));
			if (beside.every(([u, v]) => !soft.has(v * W + u))) { const left = beside.slice(1), q = beside.slice(0, 1); for (let h = 0; h < q.length; h++) for (let i = left.length - 1; i >= 0; i--) if (Math.max(Math.abs(left[i][0] - q[h][0]), Math.abs(left[i][1] - q[h][1])) <= 1) q.push(left.splice(i, 1)[0]); if (!left.length) return false; }
		}
		for (const boat of wet ? [false, true] : [false]) {
			const was = now(boat), is = walk(starts(), shut, boat);
			for (const doors of things) if (doors.some(c => was[c]) && !doors.some(c => is[c])) return true;
			let gone = 0; for (let c = 0; c < N; c++) if (was[c] && !is[c] && !shut.has(c) && land[c] && (++gone > nook || held(c) || soft.has(c))) return true;
		}
		return false;
	};
	return { goes, reached: c => now(false)[c] === 1, sails: c => now(wet)[c] === 1, loses };
}

module.exports = { heroWays };
