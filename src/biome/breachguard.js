'use strict';
/**
 * breachguard.js - a guard where the last road passes opened a wall between two zones (S048; the lead, 2026-12-21: "No start walks into another start's zone
 * without a fight").
 *
 * A road step that meets at a corner only is joined whatever the layout (the player, 2026-10-22), so the final call of gateroad.js closeDiagonalSteps clears scenery on a
 * zone line too. That runs in the export, after the zone joins were guarded: on Classic 72x72 eight players seed 3 it took the wall between two starts at
 * (32,8), and each walked through the other's zone with no fight and took twice what the other starts did. closeDiagonalSteps writes the tile to plan.roadBreaches
 * where clearing it opens a walk from one zone into another; here, on the finished objects, each such tile where a step between the two zones is still out of every
 * stack's ring gets a stack, a copy of the nearest one of either zone. No stack beside another where that can be had (S110, stackspacing.js): one spot that holds
 * every such step, else two spots with a tile between them, within two tiles; only where neither is there do the stacks stand as they hold the most.
 *
 * objects: the level's objects; zone: its zone grid; closed(c): water or rock; free: the zone pairs a link joins with no guard on purpose ("a-b", a < b);
 * cellsOf(o): { block, visit }. Returns { posted: [new objects], open: tiles still open }.
 */
const MON = /^(monster|randomMonster)/;
const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;

function guardBreaches({ W, H, l, objects, zone, closed, breaches, free = new Set(), cellsOf }) {
	const N = W * H, res = { posted: [], open: 0 };
	const inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const solid = new Uint8Array(N), stand = new Uint8Array(N), ring = new Uint8Array(N), door = new Uint8Array(N), stacks = [];
	const markRing = c => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy; if (inMap(x, y)) ring[y * W + x] = 1; } };
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue;
		const { block, visit } = cellsOf(o), pick = PICK.test(o.type), mon = MON.test(o.type);
		for (const [x, y] of block) if (inMap(x, y)) { stand[y * W + x] = 1; if (!pick) solid[y * W + x] = 1; }
		if (mon) { const v = visit[0] || [o.x, o.y]; if (inMap(v[0], v[1])) { const c = v[1] * W + v[0]; stacks.push({ o, c }); markRing(c); } }
		// no stack's ring over a town's doorstep, as everywhere else
		if (/^(town|randomTown)$/.test(o.type)) for (const [x, y] of visit) for (let dx = -1; dx <= 1; dx++) if (inMap(x + dx, y + 1)) door[(y + 1) * W + x + dx] = 1;
	}
	const walk = c => !solid[c] && !closed(c);
	const round = (c, r) => { const out = []; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy; if (inMap(x, y)) out.push(y * W + x); } return out; };
	// the steps from one zone into another at tile c that no ring covers
	const openSteps = c => {
		const out = [];
		for (const a of round(c, 1)) {
			if (!walk(a) || ring[a]) continue;
			for (const b of round(a, 1)) {
				if (b === a || !walk(b) || ring[b] || zone[b] === zone[a] || zone[a] < 0 || zone[b] < 0) continue;
				if (free.has(Math.min(zone[a], zone[b]) + '-' + Math.max(zone[a], zone[b]))) continue;
				out.push([a, b]);
			}
		}
		return out;
	};
	const near = (a, b, r = 1) => Math.abs(a % W - b % W) <= r && Math.abs(((a / W) | 0) - ((b / W) | 0)) <= r;
	const holds = (g, [a, b]) => near(a, g) || near(b, g);
	/** The spots for tile c's open steps with no stack beside another: one, or two; null where there are none. */
	const apart = (steps, spots) => {
		const alone = spots.filter(g => !stacks.some(s => near(s.c, g)));
		const one = alone.find(g => steps.every(s => holds(g, s)));
		if (one !== undefined) return [one];
		for (const g of alone) { const rest = steps.filter(s => !holds(g, s)), h = alone.find(q => !near(q, g) && rest.every(s => holds(q, s))); if (h !== undefined) return [g, h]; }
		return null;
	};
	for (const c of new Set(breaches)) {
		let plan = null;
		for (let k = 0; k < 2; k++) {
			const steps = openSteps(c);
			if (!steps.length) break;
			const cover = g => steps.filter(s => holds(g, s)).length;
			const spotsIn = r => round(c, r).filter(g => walk(g) && !stand[g] && g % W > 0 && g % W < W - 1 && g >= W && g < N - W && !round(g, 1).some(t => door[t]))
				.map(g => [cover(g), g]).filter(e => e[0] > 0).sort((a, b) => b[0] - a[0] || (b[1] === c) - (a[1] === c));
			const spots = spotsIn(1);
			if (!k) plan = apart(steps, spots.map(e => e[1])) || apart(steps, spotsIn(2).map(e => e[1]));
			if (plan && plan.length) spots.unshift([0, plan.shift()]);
			const zs = new Set(steps.flat().map(t => zone[t])), far = s => Math.max(Math.abs(s.c % W - c % W), Math.abs(((s.c / W) | 0) - ((c / W) | 0)));
			const from = stacks.filter(s => zs.has(zone[s.c])).sort((a, b) => far(a) - far(b))[0] || stacks.slice().sort((a, b) => far(a) - far(b))[0];
			if (!spots.length || !from) break;
			const g = spots[0][1], o = JSON.parse(JSON.stringify(from.o));
			o.x = from.o.x + g % W - from.c % W; o.y = from.o.y + ((g / W) | 0) - ((from.c / W) | 0); o.l = l;
			o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`;
			for (const key of Object.keys(o)) if (key.startsWith('_')) delete o[key];
			res.posted.push(o); stacks.push({ o, c: g }); markRing(g); stand[g] = 1;
		}
		if (openSteps(c).length) res.open++;
	}
	return res;
}

module.exports = { guardBreaches };
