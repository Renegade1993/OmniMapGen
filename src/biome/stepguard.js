/**
 * stepguard.js - the steps between two lands that one stack alone holds shut (S728; the lead, 2026-12-24: "the pass that moves a guard for a start's own wood and ore must leave no step open that the guard closed").
 *
 * On an open field nothing but the stacks parts the lands. The start caps (plan.js startPrimaryGuards) moved such a stack two tiles off an ore pile, the later run of guardZoneJoins found no tile for another, and the
 * start walked through four lands without a fight (72x72 four players seed 937803800, (23,20) to (25,21)).
 *
 * stepsHeld(pl, l, W, H, blocked, g) -> [[c, n], ...]   the steps a hero could make from one land into another without a fight if stack g were gone, the links without a guard left out (guardZoneJoins judges a step the same way)
 * holdsFrom(steps, x, y, W)          -> whether a stack at (x, y) shuts them all
 * watchedBy(pl, l, g)                -> what lies in the ring of stack g: one list of tiles a thing (a pickup its own, a building the tiles it is entered from that the ring covers now)
 */
'use strict';
const { blockingCells, visitableCells, allowedDirs, OCCUPIED } = require('./content');
const MON = /^(monster|randomMonster)/, PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;

function stepsHeld(pl, l, W, H, blocked, g) {
	const zone = pl.zone, base = l * W * H, water = l === 0 && pl.p && pl.p.water, out = []; if (!zone) return out;
	const x0 = Math.max(0, g.x - 2), x1 = Math.min(W - 1, g.x + 2), y0 = Math.max(0, g.y - 2), y1 = Math.min(H - 1, g.y + 2), key = (a, b) => (a < b ? a + '-' + b : b + '-' + a);
	let line = false; for (let y = y0; y <= y1 && !line; y++) for (let x = x0; x <= x1; x++) if (zone[y * W + x] >= 0 && zone[y * W + x] !== zone[g.y * W + g.x]) line = true;
	if (!line) return out;
	const free = new Set((pl.openings || []).filter(o => o.kind !== 'portal' && !o.guarded).map(o => key(o.a, o.b))), over = new Set(), others = [], starts = [];
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		if (MON.test(o.type)) { if (o !== g) others.push(o); if (Math.abs(o.x - g.x) <= 3 && Math.abs(o.y - g.y) <= 3) over.add(o.y * W + o.x); } else if (PICK.test(o.type) && Math.abs(o.x - g.x) <= 4 && Math.abs(o.y - g.y) <= 4) for (const [x, y] of blockingCells(o.template, o.x, o.y)) over.add(y * W + x);
		if (/^(town|randomTown)$/.test(o.type) && o.options && o.options.owner) { const v = visitableCells(o.template, o.x, o.y)[0]; if (v) starts.push(zone[v[1] * W + v[0]]); }
	}
	// one field: two lands no start walks to stay open to each other (openfield.js homeLands)
	const homes = l === 0 && pl.p && pl.p.openGround && pl.p.openGround.field ? require('./openfield').homeLands({ starts, openings: pl.openings }) : null;
	const near = (o, c) => Math.max(Math.abs(o.x - c % W), Math.abs(o.y - ((c / W) | 0))) <= 1, walk = c => (!(blocked[base + c] & OCCUPIED) || over.has(c)) && !(water && water[c]) && (!pl.openMask || !!pl.openMask[c]) && !others.some(o => near(o, c));
	for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
		const c = y * W + x; if (zone[c] < 0 || !walk(c)) continue;
		for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
			const u = x + dx, v = y + dy, n = v * W + u; if (u >= W || v < 0 || v >= H || zone[n] < 0 || zone[n] === zone[c] || !(near(g, c) || near(g, n)) || !walk(n) || free.has(key(zone[c], zone[n])) || (homes && !homes.has(zone[c]) && !homes.has(zone[n]))) continue;
			out.push([c, n]);
		}
	}
	return out;
}
const holdsFrom = (steps, x, y, W) => steps.every(s => s.some(c => Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y)) <= 1));

function watchedBy(pl, l, g) {
	const out = [], near = ([x, y]) => Math.max(Math.abs(x - g.x), Math.abs(y - g.y)) <= 1;
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || o === g || !o.template || !o.template.mask || MON.test(o.type) || Math.abs(o.x - g.x) > 9 || Math.abs(o.y - g.y) > 9) continue; const v = visitableCells(o.template, o.x, o.y); if (!v.length && !PICK.test(o.type)) continue;
		const ways = (PICK.test(o.type) ? blockingCells(o.template, o.x, o.y) : v.flatMap(([x, y]) => allowedDirs(o.template).map(([dx, dy]) => [x + dx, y + dy]))).filter(near); if (ways.length) out.push(ways);
	}
	return out;
}

module.exports = { stepsHeld, holdsFrom, watchedBy };
