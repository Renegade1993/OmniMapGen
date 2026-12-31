'use strict';
const { writesCreatures } = require('./lendguard');
const { claimed } = require('./goldfront');
/**
 * guardhigh.js - a guard on every high-class pile a hero can take without a fight (the player, 2026-10-04, on much loot out in the
 * open with no guard that covers it; mapsight diff: high loot behind a guard 13 to 17% of
 * ours against the engine's 89 to 91%). A relic, a major artifact, a Pandora's box or a placed artifact with no monster within two
 * tiles and an approach tile open gets one monster on an approach tile: the tile whose sprite shadow misses the pile if there is one,
 * then the one with the fewest open neighbours (the narrowest way in), never a tile that cuts the open ground in two, a road,
 * a reserved or approach tile, or a tile outside the pile's zone. The tier follows the kind (relic 6, major 5, box 5, artifact 5).
 * Plain generator behaviour, no switch (the player, 2026-10-04: "i don't even know or think that we would want a button or switch for that"). Returns { guarded, left, open }, where
 * open counts the piles that were open and unguarded before.
 */
const HIGH = /^(randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact)$/;
const TIER = { randomArtifactRelic: 6, randomArtifactMajor: 5, pandoraBox: 5, artifact: 5 };
// what Treasure guard pull above 1x adds: cheaper piles, each with chance (pull - 1) / 3, a guard of the tier beside it
const EXTRA = /^(randomArtifactMinor|randomArtifactTreasure|treasureChest|spellScroll)$/;
const EXTRA_TIER = { randomArtifactMinor: 4, randomArtifactTreasure: 3, treasureChest: 2, spellScroll: 3 };
const MON = /^(monster|randomMonster)/;
const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

function guardHigh(plan, W, H, l, blocked, d) {
	const out = { guarded: 0, left: 0, open: 0 };
	// Guards on treasure Off leaves every pile open; Treasure guard pull scales the rest (below 1x each pile keeps its guard with that
	// chance, above 1x the cheaper piles join). Both were ignored here, so the settings left relics and majors guarded (A72 seed 1:
	// majors 0.41 and relics 0.37 guarded with Guards on treasure Off, 0.43 and 0.18 at pull 0).
	const P = plan.p || {}, treasureOn = !(Number(P.guardTreasure) === 0);
	if (!treasureOn) return out;
	const pull = Number.isFinite(P.lootGuardWeight) ? P.lootGuardWeight : 1;
	const extraChance = pull > 1 ? Math.min(1, (pull - 1) / 3) : 0;
	const { OCCUPIED, RESERVED, APPROACH, blockingCells, visitableCells, allowedDirs, footprintFits, footprintBlock, markApproach,
		objectEntry, monsterTpl, monsterOptions, rng } = d;
	const base = l * W * H, zone = plan.zone, om = plan.openMask, water = plan.p && plan.p.water, road = plan.roadCells;
	const mons = plan.objects.filter(o => (o.l || 0) === l && MON.test(o.type));
	const near = (x, y, r) => mons.some(m => Math.max(Math.abs(m.x - x), Math.abs(m.y - y)) <= r);
	const floor = c => !(water && water[c]) && (!om || om[c]);
	const free = c => floor(c) && !(blocked[base + c] & OCCUPIED);
	const nb = c => { const x = c % W, y = (c / W) | 0, r = []; for (const [dx, dy] of D8) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) r.push(v * W + u); } return r; };
	// closing t leaves the open ground beside it in one piece
	const cuts = t => {
		const around = nb(t).filter(free);
		if (around.length < 2) return false;
		const want = new Set(around.slice(1)), seen = new Set([t, around[0]]), q = [around[0]];
		for (let h = 0; h < q.length && want.size; h++)
			for (const m of nb(q[h])) if (!seen.has(m) && free(m)) { seen.add(m); want.delete(m); q.push(m); }
		return want.size > 0;
	};
	// the zone's open ground: the largest 8-connected piece of free tiles outside every monster's ring (mapsight's regions), so a
	// pile in a pocket another guard seals is not counted as open
	const ring = new Set();
	for (const m of mons) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) ring.add((m.y + dy) * W + m.x + dx);
	const lab = new Int32Array(W * H).fill(-1), size = [];
	for (let c0 = 0; c0 < W * H; c0++) {
		if (lab[c0] >= 0 || !free(c0) || ring.has(c0)) continue;
		const k = size.length, q = [c0];
		lab[c0] = k;
		for (let h = 0; h < q.length; h++) for (const m of nb(q[h])) if (lab[m] < 0 && free(m) && !ring.has(m)) { lab[m] = k; q.push(m); }
		size.push(q.length);
	}
	const mainOf = new Map();
	for (let c = 0; c < W * H; c++) if (lab[c] >= 0 && zone) { const z = zone[c]; if (!mainOf.has(z) || size[lab[c]] > size[mainOf.get(z)]) mainOf.set(z, lab[c]); }
	const isOpen = (p, approach) => approach.some(c => free(c) && lab[c] >= 0 && lab[c] === mainOf.get(zone ? zone[p.y * W + p.x] : 0));
	// The flyer pass (d.flyer, the last guard pass of plan.js): the occupancy grid keeps the marks of objects later passes took away (scenery
	// cleared, guards swept as orphans), and a pile in a nook read as walled in on every side though the map shows bare ground beside it
	// (dd03e56 seed 1: the relic at (35,33), all eight neighbours marked, five of them bare). So that pass judges a tile by the objects
	// that stand on it now.
	let objCells = null;
	if (d.flyer) {
		objCells = new Set();
		for (const o of plan.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
			for (const [a, b] of blockingCells(o.template, o.x, o.y)) objCells.add(b * W + a);
			for (const [a, b] of visitableCells(o.template, o.x, o.y)) objCells.add(b * W + a);
		}
	}
	const freeHere = c => (objCells ? floor(c) && !objCells.has(c) : free(c));
	// a dear artifact no guard may stand beside trades places with a cheap one of its zone that lies behind a stack: on no side open past every ring, entered from the same sides, and the stack no weaker than the least
	// guard the piece would be posted (content.js dearNeed; the Reviewer, 2026-12-24: without that a relic went behind 53 imps). The nearest one; a box's guard is sized for the box, so it stays, as in wholepiles.js tradeOpen.
	// In the last pass a cheap piece of a guarded whole pile will do as well, and the two change piles with their places: on a template nearly every piece belongs to one (wholepiles.js)
	const { dearNeed, stackWorth } = require('./content'), pool = (plan.objectPools && plan.objectPools.guards) || [];
	const watch = () => { const s = new Set(); for (const m of mons) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s.add((m.y + dy) * W + m.x + dx); return s; };
	const vf = o => JSON.stringify(o.template.visitableFrom || ['+++', '+-+', '+++']);
	const oneTile = o => { const b = blockingCells(o.template, o.x, o.y); return b.length === 1 && b[0][0] === o.x && b[0][1] === o.y; };
	// a stack still written as a level is judged by the level, a creature by its worth
	const holds = (m, p) => (m.guardCreature ? stackWorth(pool.find(c => c.id === m.guardCreature), m.options && m.options.amount) >= dearNeed(p, P) : Number((/^randomMonsterLevel(\d)$/.exec(m.type) || [])[1] || 0) >= TIER[p.type]);
	const trade = p => {
		if (!/^(randomArtifactRelic|randomArtifactMajor|artifact)$/.test(p.type) || !oneTile(p)) return false;
		const watched = watch(), far = q => Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y));
		const q = plan.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && /^(resource|randomResource|treasureChest|campfire)$/.test(o.type) && (!o.__walled || (d.flyer && o.__pileGuard))
			&& oneTile(o) && (!zone || zone[o.y * W + o.x] === zone[p.y * W + p.x]) && vf(o) === vf(p) && !nb(o.y * W + o.x).some(c => freeHere(c) && !watched.has(c))
			&& mons.some(m => Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y)) <= 1 && holds(m, p))).sort((a, b) => far(a) - far(b))[0];
		if (!q) return false;
		[p.x, p.y, q.x, q.y] = [q.x, q.y, p.x, p.y];
		for (const k of ['__walled', '__pile', '__pileGuard']) { const v = p[k]; if (q[k] === undefined) delete p[k]; else p[k] = q[k]; if (v === undefined) delete q[k]; else q[k] = v; }
		return true;
	};
	// a pile a hero reaches from the sea alone keeps a free tile to land on: a stack there cannot be fought from a boat, so nobody ever came to the pile (Islands and Archipelago 108x108, 2026-12-25)
	const seaWays = extra => require('./heroways').heroWays({ W, H, C: require('./content'), objects: plan.objects.filter(o => (o.l || 0) === l).concat(extra), ground: floor, water: c => !!water[c] });
	const shutsLanding = (p, c) => {
		if (!water || !nb(c).some(m => water[m])) return false;
		const at = visitableCells(p.template, p.x, p.y).map(([a, b]) => b * W + a), was = seaWays([]), is = seaWays([{ type: 'randomMonster', x: c % W, y: (c / W) | 0, l, template: monsterTpl }]);
		return at.some(was.sails) && !at.some(is.sails);
	};
	const piles = plan.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && (HIGH.test(o.type) || (extraChance > 0 && EXTRA.test(o.type))));
	for (const p of piles) {
		if (near(p.x, p.y, d.flyer ? 1 : 2)) continue;   // the flyer pass: a monster two tiles off still leaves the pile to a flyer
		if (pull < 1 && rng() >= pull) continue;
		if (!HIGH.test(p.type) && rng() >= extraChance) continue;
		const approach = [], edge = [];   // edge: the sides on the map's outermost row and column, where no guard stands but a hero does
		for (const [vx, vy] of visitableCells(p.template, p.x, p.y))
			for (const [dx, dy] of (d.flyer ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] : allowedDirs(p.template))) {   // a flyer lands on any side
				const x = vx + dx, y = vy + dy;
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				const c = y * W + x;
				if (x < 1 || y < 1 || x === W - 1 || y === H - 1) { if (d.flyer) edge.push(c); continue; }
				if (!approach.includes(c)) approach.push(c);
			}
		// the player's flyer rule (2026-10-05, ledger M-41): a flying hero lands on any free tile beside a pile, so a pile walled into a nook with no
		// monster beside it is open to him even when no walker can reach it. Only a pile with no free approach tile at all is closed to a flyer.
		// Before, a pile whose approach was not the zone's main open ground was skipped as "in a pocket another guard closes", and the nooks
		// that walls alone close kept their dear loot unguarded: dd03e56, Coldshadow 144 two levels 4 players, 16 seeds, 4.2% of dear piles
		// open to a flyer a map, 8 of the 12 on seed 1 in start-zone nooks with the nearest monster 5 to 16 tiles off (Opus Map Vision,
		// 2026-11-01). VMAPGEN_FLYER_GUARD=0 is the earlier rule.
		const onMain = !zone || isOpen(p, approach);
		if (!(approach.some(freeHere) || edge.some(freeHere)) || (!onMain && process.env.VMAPGEN_FLYER_GUARD === '0')) continue;
		out.open++;
		const own = new Set(blockingCells(p.template, p.x, p.y).map(([a, b]) => b * W + a));
		const clips = c => { const x = c % W, y = (c / W) | 0; return [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([dx, dy]) => own.has((y + dy) * W + x + dx)); };
		// the pile's own approach tiles carry the APPROACH mark its landing left, so only RESERVED (doors, roads) is refused
		const why = out.why || (out.why = {});
		const bump = k => { why[k] = (why[k] || 0) + 1; return false; };
		const cands = approach.filter(c => (freeHere(c) || bump('taken')) && (!claimed(blocked, base + c) || bump('gold mine front'))
			&& (!(blocked[base + c] & RESERVED) || bump('reserved')) && (!(road && road.has(c)) || bump('road'))
			&& (!zone || zone[c] === zone[p.y * W + p.x] || bump('zone')) && !own.has(c)
			&& (objCells || footprintFits(monsterTpl, c % W, (c / W) | 0, l, W, H, blocked, true) || bump('fit')) && (objCells || !onMain || !cuts(c) || bump('cuts')) && (!shutsLanding(p, c) || bump('only landing')))
			.sort((a, b) => (clips(a) - clips(b)) || (nb(a).filter(free).length - nb(b).filter(free).length));
		// not within 2 of another stack (the guard spacing of 2026-10-08): a pile with only such tiles is left to guardDearLoot and the approach
		// closing, which move it into a guard's ring
		// (the flyer pass runs last, after the starts' floor and the evened takes: a guard that takes more than its own nine tiles and two of a start's ground walked
		// with no fight shuts the start in again with nothing to free it. Classic 72x72 eight players seed 4: the guard of an artifact beside the town left a start
		// 59 tiles of its 289 and 12,600 of the 36,500 it had been given. S048, 2026-12-21)
		const calm = d.calm ? d.calm() : null;
		const spaced = cands.filter(k => !near(k % W, (k / W) | 0, 2));
		let c = calm ? spaced.find(k => calm(null, k % W, (k / W) | 0) <= 11) : spaced[0];
		// no tile for a guard: the piece trades places, in the last pass only where a hero or a flyer stands beside it outside every ring (a free side in a ring is a fight; those are most of what is counted here)
		const seen = c === undefined && d.flyer ? watch() : null, lies = !seen || approach.concat(edge).some(k => freeHere(k) && !seen.has(k));
		if (c === undefined && lies && (spaced.length || d.flyer) && trade(p)) { out.traded = (out.traded || 0) + 1; continue; }
		// one that still lies free gets its guard two tiles from another stack, never beside one: 1 or 2 pieces in 1,000 (nothing after the last pass would look at it)
		if (c === undefined && seen && lies) { c = cands.find(k => !near(k % W, (k / W) | 0, 1) && (!calm || calm(null, k % W, (k / W) | 0) <= 11)); if (c !== undefined) out.close = (out.close || 0) + 1; }
		if (c === undefined && spaced.length) bump('start');
		if (c === undefined) { if (cands.length) bump('crowded'); out.left++; continue; }
		const x = c % W, y = (c / W) | 0;
		const tier = TIER[p.type] || EXTRA_TIER[p.type] || 5;
		const e = objectEntry(`randomMonsterLevel${tier}`, x, y, l, monsterTpl, 'object', monsterOptions(tier, plan.p, rng));
		// a map whose guards are written as creatures (a template's) gets one here too: the nearest such guard lends its creature, level and amount
		// (a placeholder left here failed guard-creatures.test.js, 2026-10-08)
		{
			let best = null, bd = Infinity;
			for (const m of plan.objects) {
				if ((m.l || 0) !== l || !m.guardCreature || !/^randomMonsterLevel/.test(m.type)) continue; if (m.doorway || !writesCreatures(plan, m.y * W + m.x) || (plan.zone && plan.zone[m.y * W + m.x] !== plan.zone[c])) continue;   // only a guard of the zone the new one stands in lends its creature, and not a doorway guard (as pileseal.js)
				const d = Math.max(Math.abs(m.x - (x)), Math.abs(m.y - (y)));
				if (d < bd) { bd = d; best = m; }
			}
			if (best) { e.type = best.type; e.instanceName = `${best.type}_${e.x}_${e.y}_${l}`; e.options = { ...best.options }; e.guardCreature = best.guardCreature; }
		}
		plan.objects.push(e);
		mons.push(e);
		footprintBlock(monsterTpl, x, y, l, W, H, blocked);
		markApproach(monsterTpl, x, y, l, W, H, blocked);
		out.guarded++;
	}
	return out;
}

module.exports = { guardHigh };
