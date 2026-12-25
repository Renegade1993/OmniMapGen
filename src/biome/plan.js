/**
 * plan.js - biome-level planner: partition -> classify -> connect -> carve.
 *
 * Produces, per level:
 *   - zone assignment (Int16Array cell->biome)
 *   - per-biome terrain domain (a tile-id mask the WFC must satisfy)
 *   - barrier cells (decorative blocking objects)
 *   - openings: path holes (roaded or not) and portal object pairs
 *   - chokepoint guards (monster placeholders)
 *   - subterranean gates when the level is underground-linked
 *
 * Every tunable lands in BIOME_DEFAULTS; callers pass overrides per the
 * Nostalgia parameter list.
 */
'use strict';

const { BitSet } = require('../wfc/bitset');
const { xorshift } = require('../wfc/solver');
const {
	BIOME_CLASS, BIOME_DEFAULTS,
	partitionBiomes, partitionSeeded, layoutZoneSeeds,
	assignClasses, zoneDistances, physZoneDistances, biomeEdges,
	assignConnections, ensureConnected, rimModeOf, nearestLand, zonesWhole,
	portalGateScale, MAX_START_SHARE, startOfOwner,
} = require('./biomes');
const { settleZonesOnLand } = require('./water');
const { fitCave } = require('./cavefit');
const GOLD = require('./goldfront');
const { placeHarbours, fillWater, sailLinksFor } = require('./waterfill');
const { ZONE_CLASS, MONSTER_BAND, MINE_SUBTYPE, guardToLevel,
	pileLoot } = require('../rmg/template');
const { zoneTownTypes, townTemplate, townMods } = require('./zoneTowns');
const { carveBoundaries, placeChokeGuards } = require('./boundaries');
const { buildRoadNetwork, pruneOrphanRoads, approach: roadApproach } = require('./roadnet');
const { planRoads, joinFailed, pruneTails } = require('./roadplan');
const { phase, setPhaseLevel } = require('../main/phases');
const { linkBook } = require('./portals');
// a monolith end of any kind: two-way, one-way entrance or exit
const isMonolith = type => /^monolith(TwoWay|OneWayEntrance|OneWayExit)$/.test(type);
const { fillBiome, blockingCells, footprintFits, footprintBlock, entranceOpen,
	visitableCells, reserveCell, makeConnectivityGuard, floodFrom, OCCUPIED, protectFronts,
	RESERVED, APPROACH, pictureOnShadow, markShadow, shadowAt, markApproach, allowedDirs, REMOVABLE_TYPES,
	weldsMasses, MONSTER_OPTIONS, monsterOptions, scaledAmount, zoneGuardPool, engineGuard, scaledLinkGuard,
	reachOnReserved } = require("./content");
const { mineTemplate, STARTER_MINES, MINES_PER_PLAYER, STRUCTURES,
	STRUCTURE_SUBTYPE, barrierTemplate, pileTemplate,
	chestTemplate } = require('./economy');
const { wallClusters, singleTemplate, packFor, DECOR_TYPES,
	mergedTemplate } = require('./decor');
const { retileLevel } = require('./retile');
const { fillRimRows } = require('./rimfill');
const DECOR_TYPES_SET = new Set(DECOR_TYPES);
const { OBJECT_TEMPLATES } = require('../stitch/zones');

/**
 * visitableFrom is a 3x3 grid of the directions a hero may arrive from, and
 * ---/+-+/+++ is the front-facing one nearly every real object uses: not from
 * the north row, from anywhere else.
 *
 * An earlier comment claimed the field never restricts movement because
 * visitDir showed up only in ObjectTemplate and the RMG. That was wrong:
 * CMap::checkForVisitableDir (CMap.cpp:346-358) consults it on the
 * destination tile AND the source tile of every step, so a front-facing
 * object cannot be entered or left through its north face. Approach cells
 * everywhere in this file are the visitableFrom-permitted ones.
 */
const VISIT_FRONT = ['---', '+-+', '+++'];
const OBJECT_DEFS = {
	monolithTwoWay: STRUCTURES.monolithTwoWay,
	subterraneanGate: STRUCTURES.subterraneanGate,
	// Both halves are plain AvTCave. This used to be hota/subgates/HAExit01,
	// a mod-scoped path on a map whose header declares no mod requirements, so
	// anyone without HotA installed got a gate with no sprite.
	subterraneanGateUnder: STRUCTURES.subterraneanGateUnder,
	randomHero: { animation: 'avxhero', mask: ['VB', 'VA'], visitableFrom: VISIT_FRONT },
};

/**
 * Biome class -> preferred terrain families (land only), weighted.
 *
 * Reweighted 2026-09-24 (queue item 24) against the corpus's surface mix over
 * core terrains (`.tmp/opus/surfacemix.js`; mod terrains, a third of corpus
 * floor, left out): dirt 22.9%, grass 23.4, snow 20.2, rough 10.8, sand 9.9,
 * swamp 8.3, lava 4.5. The old lists put rough in three classes and gave
 * lava a third of the high-loot draws, and ours ran dirt 15.1, grass 21.9,
 * snow 13.2, rough 16.1, sand 12.5, swamp 9.8, lava 11.4 (lava 15.6% of
 * 144x144 surfaces). The engine draws a zone's terrain from the template's
 * allowed list and gives a town zone its faction's native ground, with no
 * notion of a "hostile" terrain for loot zones. Player starts are pinned to
 * their faction's native terrain after this (castle, rampart and conflux
 * grass; necropolis and dungeon dirt; tower snow; inferno lava; stronghold
 * rough; fortress swamp), so these weights only steer the other zones.
 */
const CLASS_TERRAIN_HINT = {
	[BIOME_CLASS.PLAYER]:    ['grass', 'dirt'],
	// First weights (grass 3 in town and standard, swamp in town, dirt 2 in
	// high loot) landed grass 27.9 / dirt 18.2 / swamp 11.7 on a 12-map
	// probe; nudged once, inside the ~3-point noise of ~150 zone draws.
	[BIOME_CLASS.TOWN]:      [['grass', 2], ['dirt', 3], ['snow', 2], ['rough', 1]],
	[BIOME_CLASS.HIGH_LOOT]: [['snow', 3], ['dirt', 3], ['rough', 2], ['sand', 2], ['lava', 1], ['swamp', 1]],
	[BIOME_CLASS.STANDARD]:  [['grass', 2], ['dirt', 3], ['snow', 3], ['rough', 1], ['sand', 2], ['swamp', 1]],
	// cactus only lives on sa, so sand keeps a real share here
	[BIOME_CLASS.LOW_LOOT]:  [['dirt', 3], ['snow', 2], ['sand', 2], ['rough', 2], ['grass', 1]],
};

/**
 * The same, for a carved level, where the surface hints name nothing that
 * exists.
 *
 * Only three terrains allow the underground layer at all: subterranean, lava
 * and the modded stardust. None of them is grass, dirt, rough, snow, swamp or
 * sand, so every class except HIGH_LOOT matched nothing, fell through to the
 * whole pool and rolled a coin. HIGH_LOOT hints 'lava' and always took it. The
 * result was a cave system 73.9% lava.
 *
 * Real undergrounds are subterranean stone with lava for the hot corners:
 * across the corpus's 32 two-level maps, 80.6% subterranean, 9.0% lava, 8.2%
 * stardust, 2.2% ice. Dropping the two modded terrains, which a core-only map
 * cannot use anyway, that is about 90 to 10.
 */
const CLASS_TERRAIN_HINT_UNDERGROUND = {
	// Entries carry weights: [hint, weight]. The draw used to be even between
	// the listed hints, so lava's share was whatever share of the zones was
	// high-loot - nothing on a small map, a fifth on a 96x96. The corpus's
	// undergrounds run about one tenth lava no matter the size, and the only
	// way to hold that is to weight the draw itself.
	[BIOME_CLASS.TOWN]:      [['subterra', 9], ['lava', 1]],
	[BIOME_CLASS.HIGH_LOOT]: [['subterra', 9], ['lava', 1]],
	[BIOME_CLASS.STANDARD]:  [['subterra', 9], ['lava', 1]],
	[BIOME_CLASS.LOW_LOOT]:  [['subterra', 9], ['lava', 1]],
};

/**
 * Choose one terrain shortId per biome, biased by the biome's class.
 *
 * Two kinds of terrain are excluded before anything else, and both used to get
 * through. Impassable terrain was eligible: rock carries a negative move cost
 * and is meant as the solid filler around underground passages, so a biome
 * assigned rock became a hole in the map that nothing could cross. A generated
 * 36x36 test map came out 35 percent rock this way. Water was eligible too,
 * which strands any hero without a boat. Terrain must also belong to the level
 * it is placed on, since subterranean stone is underground only and most
 * ground types are surface only.
 *
 * The class hint used to be matched on its FIRST LETTER against the two
 * character short code, so 'grass' matched 'rg' (rough) as readily as 'gr',
 * and 'dirt' matched a modded 'sd' stardust terrain. Matching now runs against
 * the terrain's real identifier.
 */
function assignTerrains(classes, terrainShortIds, rng, terrainInfo, underground, terrainPrefs) {
	const layer = underground ? 'underground' : 'surface';
	const usable = terrainShortIds.filter(id => {
		const t = terrainInfo && terrainInfo.get(id);
		if (!t) return false;
		if (!(t.moveCost > 0)) return false;               // rock
		const layers = t.allowedLayers || [];
		if (!layers.length) return false;                  // water and rock
		return layers.includes(layer);
	});
	// never return an empty pool: an unusable map beats no map only in that it
	// is easier to notice, so fall back loudly rather than throwing
	const pool = usable.length ? usable : [...terrainShortIds];
	if (!usable.length)
		console.error(`[gen] no passable ${layer} terrain indexed, falling back to all`);
	const nameOf = id => {
		const t = terrainInfo && terrainInfo.get(id);
		const n = t && t.name ? String(t.name) : String(id);
		return n.slice(n.lastIndexOf(':') + 1).toLowerCase();
	};
	// A template zone takes its terrain the engine's way
	// (TerrainPainter::initTerrainType, ZoneOptions::getTerrainTypes): one drawn
	// evenly from its terrainTypes, or when it lists none from every passable
	// land terrain the map may use less its bannedTerrains, either level's;
	// then a terrain its level does not allow becomes dirt on the surface and
	// subterranean underground. A start zone's town terrain is laid over this
	// afterwards (matchTerrainToTown, planMap). Class hints drew core terrains,
	// grass most of all: the late corpus's template maps run grass at 6.3% of
	// their cells and mod terrains at 18.7%, ours ran 24.7% and 3.7%
	// (.tmp\opus\terrain_mix.js, lens run t26L, 2026-09-26).
	const landAll = terrainShortIds.filter(id => {
		const t = terrainInfo && terrainInfo.get(id);
		return t && t.moveCost > 0 && (t.allowedLayers || []).length;
	});
	const coreNamed = name => {
		let any = null;
		for (const [id, t] of terrainInfo || []) {
			if (t.identifier !== name || !terrainShortIds.includes(id)) continue;
			if (String(t.name).startsWith('core:')) return id;
			any = any || id;
		}
		return any;
	};
	const demote = id => {
		const t = terrainInfo && terrainInfo.get(id);
		if (!t || (t.allowedLayers || []).includes(layer)) return id;
		return coreNamed(underground ? 'subterra' : 'dirt') || id;
	};
	const tplTerrain = z => {
		const names = (z.terrainTypes || []).map(s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase());
		const banned = new Set((z.bannedTerrains || []).map(s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase()));
		let from = names.length ? landAll.filter(id => names.includes(nameOf(id)))
			: landAll.filter(id => !banned.has(nameOf(id)));
		if (!from.length) from = landAll.length ? landAll : pool;
		return demote(from[(rng() * from.length) | 0]);
	};
	return classes.map((cls, i) => {
		const zoneRec = terrainPrefs && terrainPrefs[i];
		// a template zone's own record (planMap passes the zones themselves);
		// VMAPGEN_TPL_TERRAIN=class keeps the class hints for a measurement run
		const isZone = zoneRec && typeof zoneRec === 'object' && !Array.isArray(zoneRec);
		if (isZone && process.env.VMAPGEN_TPL_TERRAIN !== 'class') return tplTerrain(zoneRec);
		// the class hints: a template's terrainTypes list, an explicit name
		// set, wins over them; a name nothing indexed is ignored rather than
		// fatal, since modded terrain lists often name things this install lacks
		const pref = isZone ? zoneRec.terrainTypes : zoneRec;
		const table = underground ? CLASS_TERRAIN_HINT_UNDERGROUND : CLASS_TERRAIN_HINT;
		const entry = table[cls] || table[BIOME_CLASS.STANDARD];
		// Entries of [hint, weight] pairs are drawn weighted; a template's
		// terrainTypes override is a plain name list and stays an even pick.
		const weighted = !pref && typeof entry[0] === 'object';
		const hints = pref && pref.length
			? pref.map(s => String(s).toLowerCase())
			: (weighted ? entry.map(e => e[0]) : entry);
		const match = pool.filter(id => hints.some(h => nameOf(id).includes(h)));
		const from = match.length ? match : pool;
		if (weighted && match.length) {
			let sum = 0;
			const w = from.map(id => {
				const wi = hints.findIndex(h => nameOf(id).includes(h));
				sum += entry[wi][1];
				return entry[wi][1];
			});
			let roll = rng() * sum;
			for (let k = 0; k < from.length; k++) {
				roll -= w[k];
				if (roll <= 0) return from[k];
			}
			return from[from.length - 1];
		}
		return from[(rng() * from.length) | 0];
	});
}

/**
 * Per-cell domain masks: every cell restricted to the tile ids belonging to
 * its biome's terrain. tiles: dictionary [{shortId,...}]; tileIdsByShort:
 * Map<shortId, number[]>.
 */
function buildCellDomains(zone, biomeTerrain, tileIdsByShort, numTiles) {
	const domainByBiome = new Map(); // biome -> BitSet
	const getDomain = b => {
		if (!domainByBiome.has(b)) {
			const d = new BitSet(numTiles);
			for (const tid of tileIdsByShort.get(biomeTerrain[b]) || []) d.set(tid);
			domainByBiome.set(b, d);
		}
		return domainByBiome.get(b);
	};
	// Return one BitSet per cell (shared references - solver only reads them)
	return cell => getDomain(zone[cell]);
}

function objectEntry(type, x, y, l, tpl, subtype = 'object', opts) {
	const template = { animation: tpl.animation, editorAnimation: '', mask: tpl.mask };
	if (tpl.visitableFrom) template.visitableFrom = tpl.visitableFrom;
	const entry = {
		instanceName: `${type}_${x}_${y}_${l}`,
		l, x, y, type, subtype,
		template,
	};
	if (opts) entry.options = opts;
	if (process.env.VMAPGEN_SRC_TRACE && /^randomMonster/.test(type)) { entry.__src = new Error().stack.split('\n').slice(2, 6).map(x => (/at (\S+)/.exec(x) || [])[1]).join('<'); require('./srcTrace').traceMoves(entry); }
	return entry;
}

// The gate and door front rules apply at every size, like the fill's front guard (content.js FRONT_RULE_MIN, its note says why the 72 cutoff went).
// VMAPGEN_GATE_STRAIGHT=0 turns them off everywhere.
const gateStraightOff = (W, H) => process.env.VMAPGEN_GATE_STRAIGHT === '0' || Math.min(W, H) < Number(process.env.VMAPGEN_FRONT_RULE_MIN || 0);
/**
 * Whether one of an entrance's straight fronts (a side its template permits, not a corner) is free on level l. A gate's own tiles flank its
 * entrance, so with its straight front taken a hero and its road reach it at a corner only: pw_013 (108x108, seven players, seed 1013), the
 * gate at (55,80) sited where the mountains phase had put a crater on (55,81), and 24 of the 86 corner-only road steps on the 98 pairwise
 * cases of HEAD 0086185 are at such gates. The three gate sitings ask it on both levels. VMAPGEN_GATE_STRAIGHT=0 off.
 */
function straightFront(tpl, x, y, l, W, H, blocked, pl = null) {
	if (gateStraightOff(W, H)) return true;
	// a front under scenery alone counts: openDoorFronts clears it before the fill (the strict rule found no site for pw_013's gate, and five
	// monolith pairs stood in for it)
	const decor = pl ? decorOnlyAt(pl, l, W, H) : null;
	const dirs = allowedDirs(tpl).filter(([dx, dy]) => !dx !== !dy);
	// the gate's own tiles are still free while its site is weighed; they are its walls
	const own = new Set(blockingCells(tpl, x, y).map(([a2, b2]) => b2 * W + a2));
	return visitableCells(tpl, x, y).some(([vx, vy]) => dirs.some(([dx, dy]) => {
		const nx = vx + dx, ny = vy + dy;
		return nx >= 0 && ny >= 0 && nx < W && ny < H && !own.has(ny * W + nx)
			&& (!(blocked[l * W * H + ny * W + nx] & OCCUPIED) || (decor && decor.get(ny * W + nx) === 1));
	}));
}

/**
 * Whether a template at (x, y) would cover every free straight front of a town, gate or monolith already on level l: the door is then met at a
 * corner only (pw_079: the conflux at (20,102) on the factory's one straight front (19,100)). VMAPGEN_GATE_STRAIGHT=0 off.
 */
function takesLastFront(tpl, x, y, l, W, H, blocked, objects) {
	if (gateStraightOff(W, H) || !objects) return false;
	const mine = new Set(blockingCells(tpl, x, y).map(([a, b]) => b * W + a));
	for (const o of objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolith)/.test(o.type)) continue;
		if (Math.abs(o.x - x) > 8 || Math.abs(o.y - y) > 8) continue;
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
		const dirs = allowedDirs(o.template).filter(([dx, dy]) => !dx !== !dy);
		const free = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of dirs) {
			const nx = vx + dx, ny = vy + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const c = ny * W + nx;
			if (!own.has(c) && !(blocked[l * W * H + c] & OCCUPIED)) free.push(c);
		}
		if (free.length && free.every(c => mine.has(c))) return true;
	}
	return false;
}

/** Per level plan, each tile's blockers: 1 when they are all scenery a road may clear (diagIsDecor), 2 when anything else blocks it. */
const DECOR_ONLY = new WeakMap();
function decorOnlyAt(pl, l, W, H) {
	const e = DECOR_ONLY.get(pl);
	if (e && e.arr === pl.objects && e.len === pl.objects.length) return e.map;
	const map = new Map();
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		const d = diagIsDecor(o) ? 1 : 2;
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y))
			if (fx >= 0 && fy >= 0 && fx < W && fy < H) map.set(fy * W + fx, Math.max(map.get(fy * W + fx) || 0, d));
	}
	DECOR_ONLY.set(pl, { arr: pl.objects, len: pl.objects.length, map });
	return map;
}

/**
 * Is the scenery on tile c part of a zone's wall: does any tile of a piece covering c touch another zone? guardsOnExits never clears such a
 * piece from a link end's exit spot, so the sitings do not count it as open there (1905ca5's grid: pw_030 L0 monolith6 (28,17) and pw_080
 * monolith6 (23,16) stood over a mountain on a zone line, their guards left at the side). VMAPGEN_EXIT_LINE=0 off.
 */
const DECOR_LINE = new WeakMap();
function decorOnZoneLine(pl, l, W, H, zone, c) {
	if (process.env.VMAPGEN_EXIT_LINE === '0' || !zone) return false;
	// one map per object set: cell -> a piece covering it touches another zone. The set is the same while the objects array, its length, the zone array and the sum of the
	// objects' places are (the scan of every object on each call took 109 of 389 s on seed 8307 of start-walk-fair)
	let sig = 0;
	for (const o of pl.objects) sig = (sig + (o.x | 0) * 8191 + (o.y | 0) * 131 + ((o.l || 0) + 1)) % 1000000007;
	let e = DECOR_LINE.get(pl);
	if (!e || e.arr !== pl.objects || e.len !== pl.objects.length || e.zone !== zone || e.l !== l || e.sig !== sig || e.W !== W) {
		const map = new Map();
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
			const cells = blockingCells(o.template, o.x, o.y);
			let touches = false;
			for (const [a, b] of cells) {
				if (touches) break;
				for (let dy = -1; dy <= 1 && !touches; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = a + dx, v = b + dy;
					if (u >= 0 && v >= 0 && u < W && v < H && a >= 0 && b >= 0 && a < W && b < H && zone[v * W + u] >= 0 && zone[v * W + u] !== zone[b * W + a]) { touches = true; break; }
				}
			}
			for (const [a, b] of cells) if (a >= 0 && b >= 0 && a < W && b < H) { const k = b * W + a; if (touches || !map.has(k)) map.set(k, map.get(k) || touches); }
		}
		e = { arr: pl.objects, len: pl.objects.length, zone, l, sig, W, map };
		DECOR_LINE.set(pl, e);
	}
	return e.map.get(c) === true;
}

/**
 * Every town, gate and monolith with no straight front free (a side its template permits, not a corner, not its own tile) gets one: the
 * scenery on such a front is cleared, before the fill, whose guard then keeps it open (content.js protectFronts). Scenery drawn before the
 * gate was sited covered pw_013's one straight front, and its road met the gate at a corner only. A front under anything but scenery stays.
 * VMAPGEN_GATE_STRAIGHT=0 off. Returns the count opened.
 */
function openDoorFronts(pl, l, W, H, blocked) {
	if (gateStraightOff(W, H)) return 0;
	let opened = 0;
	for (const o of pl.objects.slice()) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolith)/.test(o.type)) continue;
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
		const dirs = allowedDirs(o.template).filter(([dx, dy]) => !dx !== !dy);
		const fronts = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of dirs) {
			const nx = vx + dx, ny = vy + dy;
			if (nx >= 0 && ny >= 0 && nx < W && ny < H && !own.has(ny * W + nx)) fronts.push(ny * W + nx);
		}
		if (!fronts.length || fronts.some(c => !(blocked[l * W * H + c] & OCCUPIED))) continue;
		const decor = decorOnlyAt(pl, l, W, H);
		const c = fronts.find(c2 => decor.get(c2) === 1);
		if (c === undefined) continue;
		const cx = c % W, cy = (c / W) | 0;
		const gone = new Set(pl.objects.filter(q => (q.l || 0) === l && q.template && q.template.mask && blockingCells(q.template, q.x, q.y).some(([a, b]) => a === cx && b === cy)));
		clearScenery(pl, l, W, H, blocked, { gone });
		if (!(blocked[l * W * H + c] & OCCUPIED)) opened++;
	}
	return opened;
}

/**
 * Would one more blocked tile at c split a region in two? Every open neighbour of c must still reach the others with c blocked (pass(i):
 * a tile a hero crosses; crossable(): stacks and pickups count as crossed). makeConnectivityGuard keeps the level's largest region joined
 * and lets a pocket of a tile or two go, so a monolith's one-tile seal could shut another object's last way in (1905ca5's grid: pw_079's
 * ore pit (19,20) L1 sealed, its one approach (19,21) cut off by the seal on (18,22) of monolith6, laid by guardEnd and again by
 * evenMonolithPairs). VMAPGEN_SEAL_SPLIT=0 off.
 */
function splitsRegion(c, W, H, pass) {
	if (process.env.VMAPGEN_SEAL_SPLIT === '0') return false;
	const x0 = c % W, y0 = (c / W) | 0, want = new Set();
	for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
		const x = x0 + dx, y = y0 + dy;
		if ((dx || dy) && x >= 0 && y >= 0 && x < W && y < H && pass(y * W + x)) want.add(y * W + x);
	}
	if (want.size < 2) return false;
	const seen = new Uint8Array(W * H), first = want.values().next().value, q = [first];
	seen[c] = 1; seen[first] = 1; want.delete(first);
	while (q.length && want.size) {
		const i = q.pop(), x = i % W, y = (i / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy, j = ny * W + nx;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen[j] || !pass(j)) continue;
			seen[j] = 1; want.delete(j); q.push(j);
		}
	}
	return want.size > 0;
}

/** The tiles of a level a hero crosses though they are blocked: a stack's (a fight) and a pickup's (taken), for splitsRegion. */
function crossable(objects, l, W, H) {
	const out = new Set();
	for (const o of objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(monster|randomMonster|resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/.test(o.type))
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) out.add(fy * W + fx);
	return out;
}

/** Each link end with its guard as the generator posted it, for the map's .zones.json (generate.js). */
function linkEndsDump(plans) {
	const out = [];
	for (const [l, pl] of plans.entries()) for (const e of pl.objects) {
		if ((e.l || 0) !== l || !e.template || !e.template.mask || !(e.type === 'subterraneanGate' || /^monolith/.test(e.type))) continue;
		const tag = `${e.x},${e.y} L${l}`, g = pl.objects.find(o => o._endGuard === tag);
		const gv = g && g.template && g.template.mask ? visitableCells(g.template, g.x, g.y)[0] : g ? [g.x, g.y] : null;
		out.push({ type: e.type, subtype: e.subtype || null, x: e.x, y: e.y, l, visit: visitableCells(e.template, e.x, e.y)[0] || null, posted: !!e._guardPosted, unguarded: e._guardPosted ? null : (e._guardSkip || 'notLinked'), guard: gv });
	}
	return out;
}

/** The guard the generator posted for a link end: tagged with the end's anchor and level, so the export pass moves that stack, and only that
 * one, onto the end's exit spot wherever a later pass left it (K, 2026-10-24: guards stay where the generator prescribes). Not written to the map. */
/** The generator decided to guard the link end anchored at (x, y) on level l (its strength and the settings call for a guard), whether or not
 * a tile then fits: the export lists it in the map's .zones.json linkEnds, so a check tells a guard the generator posted from a link it
 * never guarded (K, 2026-10-24: those stay bare). */
function endGuardPosted(objects, x, y, l, draw = null) {
	const e = objects.find(o => o.x === x && o.y === y && (o.l || 0) === l && (o.type === 'subterraneanGate' || /^monolith/.test(o.type)));
	if (e) Object.defineProperty(e, '_guardPosted', { value: true, enumerable: true, configurable: true, writable: true });
	// the draw itself (its type, options and creature), for the export to put it back on the exit spot if a later pass loses the stack
	if (e && draw) Object.defineProperty(e, '_guardDraw', { value: draw, enumerable: true, configurable: true, writable: true });
}

/**
 * Would a guard stand straight below a link end sited at (x, y) on level l: the end put down on trial (its body and picture), the guard's
 * stand-in tried on the tile below its visit tile, and both taken back. Stock places a guarded object and its guard as one (addGuard, then
 * placeAndConnectObject on the whole), so a site where the guard cannot stand below is not taken while another fits (K's rule, 2026-10-24:
 * 14bca10's grid had 5 of 749 posted guards with no tile, pw_020, pw_036 and pw_037's monoliths, pw_016 and pw_061's gates).
 * VMAPGEN_END_GUARD_FIT=0: true always.
 */
function guardFitsBelow(tpl, x, y, l, W, H, blocked) {
	if (process.env.VMAPGEN_END_GUARD_FIT === '0') return true;
	const mon = OBJECT_TEMPLATES.randomMonster, mv = visitableCells(mon, 0, 0)[0] || [0, 0];
	const { artStackLastId, artStackDrop } = require('./content');
	const base = l * W * H;
	const cells = blockingCells(tpl, x, y).filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H).map(([a, b]) => b * W + a);
	const saved = cells.map(k => blocked[base + k]), before = artStackLastId();
	footprintBlock(tpl, x, y, l, W, H, blocked);
	const v = visitableCells(tpl, x, y)[0], ax = v ? v[0] - mv[0] : -1, ay = v ? v[1] + 1 - mv[1] : -1;
	const fits = ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(mon, ax, ay, l, W, H, blocked, true);
	cells.forEach((k, i) => { blocked[base + k] = saved[i]; });
	if (artStackLastId() !== before) artStackDrop(blocked, artStackLastId());
	return fits;
}

/** The tile straight below a link end's visit tile when a guard's stand-in fits there now, else -1: stock's own guard tile
 * (ObjectManager::addGuard), tried last by the guard placers when none of their own tiles fits (14bca10's grid: 5 of 749 posted guards
 * found no tile, their placers' lists leaving that tile out). VMAPGEN_END_GUARD_BELOW=0 off. */
function guardTileBelow(tpl, x, y, l, W, H, blocked) {
	if (process.env.VMAPGEN_END_GUARD_BELOW === '0') return -1;
	const v = visitableCells(tpl, x, y)[0];
	if (!v || v[1] + 1 >= H) return -1;
	const mon = OBJECT_TEMPLATES.randomMonster, mv = visitableCells(mon, 0, 0)[0] || [0, 0];
	const ax = v[0] - mv[0], ay = v[1] + 1 - mv[1];
	return ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(mon, ax, ay, l, W, H, blocked, true) ? (v[1] + 1) * W + v[0] : -1;
}

/** Why the generator left a link end unguarded, for linkEnds: strength0 (the link's strength draws no guard, as stock's chooseGuard), portalsOff
 * (Guards at portals Off), bottlenecksOff (Guards at bottlenecks Off), smallCut (K, 2026-10-08: a map far below its template's size leaves an
 * end to the stack beside it). Returns false, for guardEnd's returns. */
function endGuardSkip(objects, x, y, l, why) {
	const e = objects.find(o => o.x === x && o.y === y && (o.l || 0) === l && (o.type === 'subterraneanGate' || /^monolith/.test(o.type)));
	if (e && !e._guardSkip) Object.defineProperty(e, '_guardSkip', { value: why, enumerable: true, configurable: true, writable: true });
	return false;
}

function endGuardTag(e, x, y, l) {
	Object.defineProperty(e, '_endGuard', { value: `${x},${y} L${l}`, enumerable: true, configurable: true, writable: true });
}

/** A monolith of a channel (portals.js); a mod's channel declares its mod. */
function monolithEntry(x, y, l, ch) {
	const e = objectEntry('monolithTwoWay', x, y, l, ch.tpl, ch.subtype);
	if (ch.mod) e.mod = ch.mod;
	return e;
}

/**
 * The largest walkable region of a level, as a Uint8Array flag per cell.
 *
 * Eight way flood fill, matching how heroes move. When the level has player
 * starts, the region containing them wins regardless of size, since that is
 * the one the game is played in. Otherwise the biggest region wins, which is
 * the right answer for an underground level reached through gates.
 */
function mainComponent(W, H, levelIndex, blocked, playerStarts) {
	const base = levelIndex * W * H;
	const seen = new Uint8Array(W * H);
	const best = new Uint8Array(W * H);
	let bestSize = 0, bestHasStart = false;
	const startCells = new Set((playerStarts || []).map(s => s.y * W + s.x));

	for (let seed = 0; seed < W * H; seed++) {
		if (seen[seed] || (blocked[base + seed] & OCCUPIED)) continue;
		const region = [];
		const stack = [seed];
		seen[seed] = 1;
		let hasStart = false;
		while (stack.length) {
			const c = stack.pop();
			region.push(c);
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (seen[n] || (blocked[base + n] & OCCUPIED)) continue;
					seen[n] = 1;
					stack.push(n);
				}
		}
		// a start's own cell is blocked by its town, so check the neighborhood
		for (const c of region) {
			const x = c % W, y = (c / W) | 0;
			for (const st of startCells) {
				const sx = st % W, sy = (st / W) | 0;
				if (Math.abs(sx - x) <= 3 && Math.abs(sy - y) <= 3) { hasStart = true; break; }
			}
			if (hasStart) break;
		}
		const better = hasStart && !bestHasStart
			|| (hasStart === bestHasStart && region.length > bestSize);
		if (better) {
			best.fill(0);
			for (const c of region) best[c] = 1;
			bestSize = region.length;
			bestHasStart = hasStart;
		}
	}
	return best;
}

/**
 * Whether a template's levels may each be in several pieces joined through the other level. On Coldshadow's
 * Fantasy the engine's surface is four start pieces and a centre that meet only by subterranean gates, and making
 * each level one piece opened borders the template never has (tools/mapsight zones, 2026-10-01).
 * VMAPGEN_LEVEL_LINKS=0 is the old one-piece behaviour.
 */
function splitLevels(p) {
	return process.env.VMAPGEN_LEVEL_LINKS !== '0' && !!(p && p.zonePlan && (p.zonePlan.connections || [])
		.some(c => c.aRef && c.bRef && c.aRef.l !== c.bRef.l));
}

/**
 * The ground a game is played on when a level is in several pieces (splitLevels): every walkable region that holds
 * the most of some zone's open cells, or a player start. mainComponent's one region would leave every other
 * piece's towns, mines and gates with no room.
 */
function zonePieces(W, H, levelIndex, blocked, zone, playerStarts) {
	const base = levelIndex * W * H;
	const label = new Int32Array(W * H).fill(-1);
	const regions = [];
	for (let seed = 0; seed < W * H; seed++) {
		if (label[seed] >= 0 || (blocked[base + seed] & OCCUPIED)) continue;
		const id = regions.length, cells = [seed];
		label[seed] = id;
		for (let k = 0; k < cells.length; k++) {
			const c = cells[k], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy;
					if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (label[n] >= 0 || (blocked[base + n] & OCCUPIED)) continue;
					label[n] = id;
					cells.push(n);
				}
		}
		regions.push(cells);
	}
	const keep = new Set();
	const most = new Map();   // zone -> [region, count]
	regions.forEach((cells, id) => {
		const per = new Map();
		for (const c of cells) per.set(zone[c], (per.get(zone[c]) || 0) + 1);
		for (const [z, n] of per) if (!most.has(z) || most.get(z)[1] < n) most.set(z, [id, n]);
	});
	for (const [, [id]] of most) keep.add(id);
	for (const s of playerStarts || [])
		for (let dy = -3; dy <= 3; dy++)
			for (let dx = -3; dx <= 3; dx++) {
				const x = s.x + dx, y = s.y + dy;
				if (x >= 0 && y >= 0 && x < W && y < H && label[y * W + x] >= 0) keep.add(label[y * W + x]);
			}
	const out = new Uint8Array(W * H);
	for (const id of keep) for (const c of regions[id]) out[c] = 1;
	return out;
}

/**
 * The union of everything floodable from a set of entry cells. mainComponent
 * picks ONE region, which is wrong once the underground is entered through
 * gates and portal endpoints that each open their own pocket: a chamber that
 * is only reachable by teleport is still reachable. Seeds are the open cells
 * a hero stands on to use the entrance (its approach cells), computed by the
 * caller, so nothing floods a pocket that merely touches an entrance wall.
 */
function reachableUnion(W, H, levelIndex, blocked, seedCells) {
	const out = new Uint8Array(W * H);
	const scratch = new Uint8Array(W * H);
	for (const c of seedCells || []) {
		if (c < 0 || out[c] || (blocked[levelIndex * W * H + c] & OCCUPIED)) continue;
		floodFrom(blocked, levelIndex, W, H, c, scratch);
		for (let k = 0; k < W * H; k++) if (scratch[k]) out[k] = 1;
	}
	return out;
}

/**
 * Grow a reach mask along links (queue 27, water W3). A link is a pair of cell
 * lists: the open ground in front of each end of a two-way monolith pair, or a
 * boat's boarding cells and the shore of the water it sails. Reaching any cell
 * of one side opens every cell of the other, and the walk carries on 8-way
 * from there over whatever `isBlocked` leaves open. A boat link is one-way
 * (third element true): its boarding ground reaches every shore, but standing
 * on a shore gives nobody a boat. Mutates and returns `seen`.
 */
function followLinks(seen, links, W, H, isBlocked) {
	if (!links || !links.length) return seen;
	const used = new Uint8Array(links.length);
	for (let grew = true; grew;) {
		grew = false;
		for (let i = 0; i < links.length; i++) {
			if (used[i]) continue;
			const [a, b, oneWay] = links[i];
			const inA = a.some(c => seen[c]), inB = !oneWay && b.some(c => seen[c]);
			if (!inA && !inB) continue;
			used[i] = 1;
			grew = true;
			const stack = [];
			for (const c of inA ? b : a)
				if (!seen[c] && !isBlocked(c)) { seen[c] = 1; stack.push(c); }
			while (stack.length) {
				const c = stack.pop();
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (!seen[n] && !isBlocked(n)) { seen[n] = 1; stack.push(n); }
					}
			}
		}
	}
	return seen;
}

/** Open cells a hero stands on to use an object placed at (x,y) - only the
 * directions its visitableFrom permits. */
/**
 * Every guarded monolith and gate end has its guard on its exit spot, the tile straight below its visit tile, as the engine places it
 * (ObjectManager::addGuard; K, 2026-10-24: "the guard for the monolith or portal always goes on the exit spot"). From there its ring covers
 * every way in the stock mask allows, so a hero coming out cannot step off past it (sidestep.js: the engine's 2,541 guards all stand there;
 * 7618e60 had 173 of 463, and 9 ends a hero left round the guard). Run at export, after every pass that moves stacks
 * (guardsOffDoorsteps moved pw_002's three portal guards up a tile and aside).
 *   A guard beside the end steps onto the tile below.
 *   An end whose ways in only a farther stack's ring covers (the stack guards something else) gets a copy of that stack on the tile below.
 *   Both ends of a pair alike: a pair guarded at one end only (a monolith channel of two ends; gates paired as CGSubterraneanGate::postInit
 *   pairs them, by level, then y, then x, each taking the nearest gate on a deeper level) gets a copy of that guard on the other end's tile
 *   below (7618e60: 96 gate ends on guarded links had no guard, the link guarded on one level only, pw_000 (124,26)).
 * The tile below is made ready: scenery there is taken off (not a piece on a zone line); a pile moves within two tiles, off every object's
 * way in and the road, the level still joined (K's displacement rule). An end whose tile below is a building, water, rock or the map's edge is
 * reported, not changed. A link no stack guards at either end stays so (K has not asked for guards there). VMAPGEN_GUARD_ON_EXIT=0 off.
 * Returns counts.
 */
function guardsOnExits(plans, W, H, blocked, opts = {}) {
	const r = { ends: 0, guarded: 0, below: 0, moved: 0, copied: 0, paired: 0, cleared: 0, piles: 0, swapped: 0, side: 0, free: 0, left: {} };
	if (process.env.VMAPGEN_GUARD_ON_EXIT === '0') return r;
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;
	const KEEP = /^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster|hero|randomHero|borderGuard|borderGate|keymasterTent)/;
	const STACK = /^(monster|randomMonster)/;
	const isDecor = o => DECOR_TYPES_SET.has(o.type) || (!!o.template && !!o.template.mask && !o.template.visitableFrom
		&& !o.template.mask.some(row => /[AT]/.test(row)) && !KEEP.test(o.type) && !PICK.test(o.type));
	const leave = why => { r.left[why] = (r.left[why] || 0) + 1; };
	const standOf = m => (m.template && m.template.mask && visitableCells(m.template, m.x, m.y)[0]) || [m.x, m.y];
	const near1 = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])) <= 1;
	const ends = [];
	for (const [l, pl] of plans.entries()) for (const e of pl.objects)
		if ((e.l || 0) === l && e.template && e.template.mask && (isMonolith(e.type) || e.type === 'subterraneanGate')) {
			const v = visitableCells(e.template, e.x, e.y)[0];
			if (v) ends.push({ e, l, pl, v, b: [v[0], v[1] + 1] });
		}
	r.ends = ends.length;
	const stacksOf = d => d.pl.objects.filter(m => (m.l || 0) === d.l && STACK.test(m.type) && m.template && m.template.mask);
	const onBelow = d => stacksOf(d).find(m => { const s = standOf(m); return s[0] === d.b[0] && s[1] === d.b[1]; });
	const wayTiles = d => {
		const own = new Set(blockingCells(d.e.template, d.e.x, d.e.y).map(([a, b]) => b * W + a)), out = [];
		for (const [vx, vy] of visitableCells(d.e.template, d.e.x, d.e.y)) for (const [dx, dy] of allowedDirs(d.e.template)) {
			const x = vx + dx, y = vy + dy;
			if (x >= 0 && y >= 0 && x < W && y < H && !own.has(y * W + x)) out.push([x, y]);
		}
		return out;
	};
	// the end's own guard: a stack next to its visit tile on a side the end is visited from
	const besides = d => { const dirs = allowedDirs(d.e.template); return stacksOf(d).filter(m => { const s = standOf(m), dx = s[0] - d.v[0], dy = s[1] - d.v[1]; return Math.max(Math.abs(dx), Math.abs(dy)) === 1 && dirs.some(([a, b]) => a === dx && b === dy); }); };
	// a stack whose ring covers a way in of the end
	const covers = d => { const ws = wayTiles(d); return stacksOf(d).filter(m => { const s = standOf(m); return ws.some(w => near1(w, s)); }); };
	// make the tile below ready for a guard: true, or false with the reason counted
	const ready = (d, g = null) => {
		const { pl, l, v } = d, base = l * W * H, zone = pl.zone, water = pl.p && pl.p.water;
		const [bx, by] = d.b, b = by * W + bx;
		const free = c => !(blocked[base + c] & OCCUPIED) && (!pl.openMask || pl.openMask[c]) && !(water && water[c]);
		const onLine = c => { if (!zone) return false; const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, w = y + dy; if (u >= 0 && w >= 0 && u < W && w < H && zone[w * W + u] >= 0 && zone[w * W + u] !== zone[c]) return true; } return false; };
		const unblock = o => { for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[base + fy * W + fx] &= ~OCCUPIED; };
		if (!allowedDirs(d.e.template).some(([dx, dy]) => !dx && dy === 1)) { leave('no way in below'); return false; }
		if (by >= H) { leave('map edge'); return false; }
		if (water && water[b]) { leave('water'); return false; }
		if (nearDoorstep(pl.objects, l, W, H, blocked).has(b)) { leave('a town\'s doorstep'); return false; }
		const there = pl.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && blockingCells(o.template, o.x, o.y).some(([a, c]) => c * W + a === b));
		const hard = there.find(o => !isDecor(o) && !PICK.test(o.type));
		if (hard) { leave(hard.type); return false; }
		if (!there.length && pl.openMask && !pl.openMask[b]) { leave('rock'); return false; }
		if (there.some(o => isDecor(o) && blockingCells(o.template, o.x, o.y).some(([a, c]) => onLine(c * W + a)))) { leave('scenery on a zone line'); return false; }
		const pile = there.find(o => PICK.test(o.type));
		if (pile) {
			const bc = blockingCells(pile.template, pile.x, pile.y);
			if (bc.length !== 1) { leave('pile'); return false; }
			const doors = new Set();
			for (const o of pl.objects) if ((o.l || 0) === l && o !== d.e && o.template && o.template.mask && !PICK.test(o.type) && !STACK.test(o.type) && o.template.mask.some(row => row.includes('A')))
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) doors.add((vy + dy) * W + vx + dx);
			const cand = [];
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
				const x = bx + dx, y = by + dy, t = y * W + x;
				if ((!dx && !dy) || x < 0 || y < 0 || x >= W || y >= H || !free(t) || doors.has(t) || (pl.roadCells && pl.roadCells.has(t)) || near1([x, y], v)) continue;
				cand.push([Math.max(Math.abs(dx), Math.abs(dy)) * 10 + Math.abs(dx) + Math.abs(dy), t]);
			}
			cand.sort((a2, b2) => a2[0] - b2[0]);
			unblock(pile);
			let to = -1;
			for (const [, t] of cand) { const cg = makeConnectivityGuard(blocked, l, W, H, 2, b); if (cg.accepts([t])) { to = t; break; } }
			// nowhere to go: the pile and the end's own guard change places (the Reviewer on c0285fa: pw_000's gate (121,39) over a major
			// artifact, pw_018 monolith3 (113,28) over a Pandora's box); the guard's tile is a way in of the end, in the ring of the guard below,
			// and the tiles blocked stay the same, so the level stays joined. put() blocks the pile there once the guard has moved.
			// VMAPGEN_PILE_SWAP=0 off.
			if (to < 0 && g && process.env.VMAPGEN_PILE_SWAP !== '0') {
				const s = standOf(g), st = s[1] * W + s[0], gc = blockingCells(g.template, g.x, g.y);
				if (gc.length === 1 && gc[0][1] * W + gc[0][0] === st && !doors.has(st) && !(pl.roadCells && pl.roadCells.has(st))) {
					d.swap = { pile, x: pile.x, y: pile.y };
					pile.x = s[0] + (pile.x - bc[0][0]); pile.y = s[1] + (pile.y - bc[0][1]);
					r.piles++; r.swapped++;
					for (const o of there.filter(isDecor)) { pl.objects.splice(pl.objects.indexOf(o), 1); unblock(o); r.cleared++; }
					return true;
				}
			}
			if (to < 0) { footprintBlock(pile.template, pile.x, pile.y, l, W, H, blocked); leave('pile with nowhere to go'); return false; }
			pile.x = to % W + (pile.x - bc[0][0]); pile.y = ((to / W) | 0) + (pile.y - bc[0][1]);
			footprintBlock(pile.template, pile.x, pile.y, l, W, H, blocked);
			r.piles++;
		}
		for (const o of there.filter(isDecor)) { pl.objects.splice(pl.objects.indexOf(o), 1); unblock(o); r.cleared++; }
		return true;
	};
	// a guard onto the tile below: the end's own guard moved (its art with it), or a copy of a model stack (type, options, creature, art)
	const put = (d, g, copy, at = null) => {
		const { pl, l } = d, base = l * W * H, [bx, by] = at || d.b;
		const tpl = g.template && g.template.mask ? g.template : OBJECT_TEMPLATES.randomMonster;
		const v0 = visitableCells(tpl, 0, 0)[0] || [0, 0], ax = bx - v0[0], ay = by - v0[1];
		if (!copy) for (const [fx, fy] of blockingCells(g.template, g.x, g.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[base + fy * W + fx] &= ~OCCUPIED;
		if (ax < 0 || ay < 0 || ax >= W || ay >= H || !footprintFits(tpl, ax, ay, l, W, H, blocked, true)) {
			if (!copy) footprintBlock(g.template, g.x, g.y, l, W, H, blocked);
			// a swapped pile goes back below
			if (d.swap) { const sw = d.swap; sw.pile.x = sw.x; sw.pile.y = sw.y; footprintBlock(sw.pile.template, sw.x, sw.y, l, W, H, blocked); r.piles--; r.swapped--; d.swap = null; }
			if (!at) leave('guard does not fit');
			return false;
		}
		if (copy) {
			const ge = objectEntry(g.type, ax, ay, l, tpl, g.subtype || 'object', g.options ? { ...g.options } : undefined);
			if (tpl !== OBJECT_TEMPLATES.randomMonster) ge.template = { ...tpl };
			if (g.guardCreature) ge.guardCreature = g.guardCreature;
			pl.objects.push(ge);
		} else { g.x = ax; g.y = ay; }
		footprintBlock(tpl, ax, ay, l, W, H, blocked);
		if (d.swap) { footprintBlock(d.swap.pile.template, d.swap.pile.x, d.swap.pile.y, l, W, H, blocked); d.swap = null; }
		return true;
	};
	const dist = (d, m) => { const s = standOf(m); return Math.abs(s[0] - d.b[0]) + Math.abs(s[1] - d.b[1]); };
	// a stack that stood beside the exit spot before its guard came there steps aside, or goes where that guard now holds all it held (stackspacing.js)
	const giveWay = (d, g) => {
		const { pl, l } = d, base = l * W * H, water = pl.p && pl.p.water, cell = m => { const s = standOf(m); return s[1] * W + s[0]; };
		for (const m of stacksOf(d)) {
			if (m === g || below.has(m) || !near1(standOf(m), standOf(g))) continue;
			const cross = crossable(pl.objects, l, W, H), all = stacksOf(d), from = cell(m), v0 = visitableCells(m.template, 0, 0)[0] || [0, 0], things = [];
			for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && !STACK.test(o.type)) for (const [x, y] of PICK.test(o.type) ? blockingCells(o.template, o.x, o.y) : visitableCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) things.push(y * W + x);
			const lift = on => { for (const [fx, fy] of blockingCells(m.template, m.x, m.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) { if (on) blocked[base + fy * W + fx] &= ~OCCUPIED; else blocked[base + fy * W + fx] |= OCCUPIED; } };
			lift(true);
			const to = require('./stackspacing').stepAside({ W, H, from, things, stands: all.filter(q => q !== m).map(cell),
				walk: c => (!(blocked[base + c] & OCCUPIED) || cross.has(c)) && (!pl.openMask || pl.openMask[c]) && !(water && water[c]),
				fits: c => (!pl.openMask || pl.openMask[c]) && !(water && water[c]) && !(pl.roadCells && pl.roadCells.has(c)) && footprintFits(m.template, c % W - v0[0], ((c / W) | 0) - v0[1], l, W, H, blocked, true) });
			if (to === undefined) { lift(false); r.crowded = (r.crowded || 0) + 1; continue; }
			if (to === null) { pl.objects.splice(pl.objects.indexOf(m), 1); r.gave = (r.gave || 0) + 1; continue; }
			m.x = to % W - v0[0]; m.y = ((to / W) | 0) - v0[1]; lift(false); r.aside = (r.aside || 0) + 1;
		}
	};
	// each end on its own: its own guard, the stack the generator put beside it, moves onto the exit spot. Nothing is copied or added: K,
	// 2026-10-24, "guards need to stay in place where the map generator (and its generation settings) prescribe", and of the two ends of a
	// link, "it should almost never be the same" (stock: each end draws its own creature at the link's strength, chooseGuard per addGuard).
	// A stack already below another end stays there (pw_030 L1 on c9c161d: a couatl beside two ends was moved under one, then on under the next).
	const model = new Map(), below = new Set();
	for (const d of ends) { const o = onBelow(d); if (o) below.add(o); }
	for (const d of ends) {
		const own = onBelow(d);
		if (own) { r.guarded++; r.below++; model.set(d, own); continue; }
		// its own stack, wherever a later pass moved it (the doorstep, declip and displacement passes move stacks; pw_018's gate (54,128) L1 had its
		// guard three tiles off), then the nearest stack beside it. VMAPGEN_EXIT_OWN=0: beside only.
		const tag = `${d.e.x},${d.e.y} L${d.l}`;
		const mine = process.env.VMAPGEN_EXIT_OWN === '0' ? null : d.pl.objects.find(o => o._endGuard === tag && (o.l || 0) === d.l && STACK.test(o.type) && !below.has(o));
		if (mine) {
			r.guarded++;
			const near = near1(standOf(mine), d.v);
			if (ready(d, near ? mine : null) && put(d, mine, false)) { r.moved++; model.set(d, mine); below.add(mine); giveWay(d, mine); }
			continue;
		}
		// only that stack: a stack beside the end that the generator posted for something else (a pile's, a mine's) stays with it (the
		// Reviewer on 44b5cd1). A posted guard a later pass lost (14bca10's grid: 5 of 749, pw_036's monolith (53,46) had its guard below and
		// lost it) is put back from its own draw on the exit spot. VMAPGEN_EXIT_REPOST=0 off.
		if (d.e._guardPosted && d.e._guardDraw && process.env.VMAPGEN_EXIT_REPOST !== '0') {
			r.guarded++;
			const dr = d.e._guardDraw, gm = { type: dr.type, options: dr.options, guardCreature: dr.guardCreature, template: OBJECT_TEMPLATES.randomMonster };
			if (ready(d) && put(d, gm, true)) { r.reposted = (r.reposted || 0) + 1; const ng = onBelow(d); if (ng) { endGuardTag(ng, d.e.x, d.e.y, d.l); model.set(d, ng); below.add(ng); giveWay(d, ng); } }
		}
	}
	// no copy onto a bare end of a pair and no side copy: an end without its own guard stays so, as the generator left it (K, 2026-10-24)
	r.free = ends.filter(d => !model.get(d) && !onBelow(d)).length;
	return r;
}

/**
 * Both ends of a monolith pair alike (the lead's ruling, 2026-10-23, on K's trap: "every monolith end sealed by a guard of the pair's one strength
 * (stock), and where a guard cannot seal an end, open both ends of that pair"). An end is sealed when every tile it is visited from that a hero can
 * stand on lies in a stack's ring. An open end beside a sealed partner has its free ways in closed with one-tile scenery where its level stays
 * joined; where that cannot close it, the sealed end's one-tile scenery on a way in outside every ring goes, and both ends stand open. The ends of
 * a pair are grouped by type and subtype over every level (a pair that crosses levels was never grouped: 34 of the Opus Reviewer's 99 uneven ends
 * on aa1fe0b, pw_033 monolith2 and monolith3, pw_036's HotA colours). Returns { sealed, opened, left }.
 */
function evenMonolithPairs(plans, W, H, blocked, rng) {
	const r = { sealed: 0, opened: 0, left: 0, guarded: 0 };
	const lv = plans.map((pl, l) => {
		// a stack's ring is round the tile it stands on, its visiting tile: at export a concrete creature's art ("VVV","VAV", 754 of 1,224 stacks on
		// four grid maps) stands one tile left of its anchor, and a ring round the anchor read pw_036 monolith2 (61,28) as open
		const mons = pl.objects.filter(o => (o.l || 0) === l && /^(monster|randomMonster)/.test(o.type)).map(o => { const v = o.template && o.template.mask ? visitableCells(o.template, o.x, o.y)[0] : null; return v ? { x: v[0], y: v[1] } : { x: o.x, y: o.y }; });
		// a tile holding a pickup is stood on (a hero takes it and walks in; mapsight and the game count it so)
		const pick = new Set();
		for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/.test(o.type))
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pick.add(fy * W + fx);
		return { pl, l, base: l * W * H, pick, inRing: c => mons.some(m => Math.abs(m.x - c % W) <= 1 && Math.abs(m.y - ((c / W) | 0)) <= 1) };
	});
	const stand = (L, c) => (!(blocked[L.base + c] & OCCUPIED) || L.pick.has(c)) && (!L.pl.openMask || L.pl.openMask[c]) && !(L.pl.p && L.pl.p.water && L.pl.p.water[c]);
	const ways = e => {
		const own = new Set(blockingCells(e.template, e.x, e.y).map(([a, b]) => b * W + a)), out = [];
		for (const [vx, vy] of visitableCells(e.template, e.x, e.y)) for (const [dx, dy] of allowedDirs(e.template)) {
			const x = vx + dx, y = vy + dy;
			if (x >= 0 && y >= 0 && x < W && y < H && !own.has(y * W + x)) out.push(y * W + x);
		}
		return out;
	};
	const L = e => lv[e.l || 0];
	const freeWays = e => ways(e).filter(c => stand(L(e), c) && !L(e).inRing(c));
	const pairs = new Map();
	for (const pl of plans) for (const o of pl.objects) if (o.template && o.template.mask && /^monolithTwoWay/.test(o.type)) { const k = o.type + '|' + o.subtype; if (!pairs.has(k)) pairs.set(k, []); if (!pairs.get(k).includes(o)) pairs.get(k).push(o); }
	for (const es of pairs.values()) {
		if (es.length !== 2) continue;
		const f = es.map(freeWays);
		if (!f[0].length === !f[1].length) continue;
		const open = f[0].length ? 0 : 1, sealed = 1 - open, eo = es[open], Lo = L(eo), pl = Lo.pl, l = Lo.l;
		const cg = makeConnectivityGuard(blocked, l, W, H), put = [];
		const cross = crossable(pl.objects, l, W, H), pass = c => stand(Lo, c) || cross.has(c);
		for (const d of f[open]) {
			const terr = pl.biomeTerrain && pl.biomeTerrain[pl.zone ? pl.zone[d] : 0];
			const sg = terr && singleTemplate(terr, rng);
			if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1 || (pl.roadCells && pl.roadCells.has(d)) || !cg.accepts([d]) || splitsRegion(d, W, H, pass)) continue;
			const be = objectEntry(sg.type, d % W, (d / W) | 0, l, sg.tpl, sg.subtype || 'object');
			pl.objects.push(be);
			footprintBlock(sg.tpl, d % W, (d / W) | 0, l, W, H, blocked);
			cg.refresh();
			put.push(be);
		}
		// sealed only where a way in is left in a ring (ringKeepsWay's rule): a pass that closed every free way of an end whose rings cover no tile
		// a hero stands on would shut it
		const keeps = ways(eo).some(c => Lo.inRing(c) && (stand(Lo, c) || pl.objects.some(m => { if ((m.l || 0) !== l || !/^(monster|randomMonster)/.test(m.type)) return false; const v = (m.template && m.template.mask && visitableCells(m.template, m.x, m.y)[0]) || [m.x, m.y]; return v[1] * W + v[0] === c; })));
		if (keeps && !freeWays(eo).length) { r.sealed++; continue; }
		// it would not close: what was laid comes off; a guard like the sealed end's (its type, options and creature: the pair's one strength) goes
		// where its ring covers every free way in, as the engine guards each end; else the sealed end opens on a way in held by one-tile scenery
		// outside every ring. Off since K, 2026-10-24 (no guard where the generator did not put one, and never the other end's creature);
		// VMAPGEN_PAIR_GUARD=1 runs it.
		for (const be of put) { pl.objects.splice(pl.objects.indexOf(be), 1); blocked[Lo.base + be.y * W + be.x] &= ~OCCUPIED; }
		const es2 = es[sealed], Ls = L(es2), ps = Ls.pl, ls = Ls.l;
		if (process.env.VMAPGEN_PAIR_GUARD === '1') {
			const wsS = ways(es2), fw = freeWays(eo);
			const standAt = m => (m.template && m.template.mask && visitableCells(m.template, m.x, m.y)[0]) || [m.x, m.y];
			const model = ps.objects.find(m => (m.l || 0) === ls && /^(monster|randomMonster)/.test(m.type) && wsS.some(c => { const v = standAt(m); return Math.max(Math.abs(c % W - v[0]), Math.abs(((c / W) | 0) - v[1])) <= 1; }));
			// the guard's art is its model's: at export (after concretizeGuards) a concrete creature's template, whose standing tile lies off its anchor
			// ("VVV","VAV": one left); the anchor is set so the creature stands on the chosen tile (the Opus Reviewer on 4ae0c43: pw_003 wrote a
			// demon with the random-monster picture, AVWmrnd0)
			const gTpl = model && model.template && model.template.mask && !/^randomMonster/.test(model.type) ? model.template : OBJECT_TEMPLATES.randomMonster;
			const v0 = visitableCells(gTpl, 0, 0)[0] || [0, 0];
			const drawnOf = (ax, ay) => { const m = gTpl.mask, out = []; for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) if (m[i][j] !== '0') out.push([ax - (m[i].length - 1 - j), ay - (m.length - 1 - i)]); return out; };
			let spot = -1;
			if (model && fw.length) {
				const x0 = Math.min(...fw.map(c => c % W)) - 1, x1 = Math.max(...fw.map(c => c % W)) + 1, y0 = Math.min(...fw.map(c => (c / W) | 0)) - 1, y1 = Math.max(...fw.map(c => (c / W) | 0)) + 1;
				// the strict fit first, then the plain one: a guard may stand on the end's own way in, as a portal's guard does (pw_080 monolith6
				// (15,35): its one free way (14,35) is the end's approach tile, every other tile round it road, rock or a second monolith).
				// VMAPGEN_PAIR_GUARD_LOOSE=0 keeps the strict fit only.
				// the tiles in the engine's order (stockGuardOrder: the most ways in covered, then straight below the end), and last on the road, where
				// the engine's own guards stand (its path ends at the guard). VMAPGEN_PAIR_GUARD_ROAD=0: never on the road.
				const ord = stockGuardOrder(eo.template, eo.x, eo.y, W, H, fw);
				const box = [];
				for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) box.push(y * W + x);
				box.sort(ord);
				const modes = (process.env.VMAPGEN_PAIR_GUARD_LOOSE === '0' ? [[true, false]] : [[true, false], [false, false]])
					.concat(process.env.VMAPGEN_PAIR_GUARD_ROAD === '0' || process.env.VMAPGEN_PAIR_GUARD_LOOSE === '0' ? [] : [[false, true]]);
				for (const [strict, onRoad] of modes)
				for (const c of box) {
					if (spot >= 0) break;
					const x = c % W, y = (c / W) | 0;
					if (!stand(Lo, c) || (!onRoad && pl.roadCells && pl.roadCells.has(c)) || (pl.zone && pl.zone[c] !== pl.zone[fw[0]])) continue;
					if (!fw.every(f => Math.max(Math.abs(f % W - x), Math.abs(((f / W) | 0) - y)) <= 1)) continue;
					const ax = x - v0[0], ay = y - v0[1];
					if (ax < 0 || ay < 0 || ax >= W || ay >= H || !footprintFits(gTpl, ax, ay, l, W, H, blocked, strict)) continue;
					// no pickup under its picture (every drawn cell of its art; the random-monster stand-in: its tile, left, above, up-left)
					const pic = gTpl === OBJECT_TEMPLATES.randomMonster ? [[x, y], [x - 1, y], [x, y - 1], [x - 1, y - 1]] : drawnOf(ax, ay);
					if (pic.some(([px, py]) => px >= 0 && py >= 0 && px < W && py < H && Lo.pick.has(py * W + px))) continue;
					spot = c; break;
				}
			}
			if (spot >= 0) {
				const gx = spot % W, gy = (spot / W) | 0, ax = gx - v0[0], ay = gy - v0[1];
				const ge = objectEntry(model.type, ax, ay, l, gTpl, model.subtype || 'object', model.options ? { ...model.options } : undefined);
				if (gTpl !== OBJECT_TEMPLATES.randomMonster) ge.template = { ...gTpl };
				if (model.guardCreature) ge.guardCreature = model.guardCreature;
				pl.objects.push(ge);
				footprintBlock(gTpl, ax, ay, l, W, H, blocked);
				lv[l] = { ...lv[l], inRing: (old => c => old(c) || (Math.abs(gx - c % W) <= 1 && Math.abs(gy - ((c / W) | 0)) <= 1))(lv[l].inRing) };
				r.guarded = (r.guarded || 0) + 1;
				continue;
			}
		}
		let opened = false;
		for (const d of ways(es2)) {
			if (Ls.inRing(d) || (ps.openMask && !ps.openMask[d])) continue;
			const on = ps.objects.filter(q => (q.l || 0) === ls && q.template && DECOR_TYPES_SET.has(q.type) && blockingCells(q.template, q.x, q.y).some(([a, b]) => b * W + a === d));
			if (on.length !== 1 || blockingCells(on[0].template, on[0].x, on[0].y).length !== 1) continue;
			ps.objects.splice(ps.objects.indexOf(on[0]), 1);
			blocked[Ls.base + d] &= ~OCCUPIED;
			opened = true;
			break;
		}
		// last: the stacks that shut the sealed end and guard nothing else go, so both ends stand open as the stock rule leaves an end it cannot
		// seal (the lead, 2026-10-23 16:55, on the three pairs 5f2a698 left uneven: pw_039 monolith5, pw_058 monolith3, pw_080 monolith6); put back
		// if the end is still shut without them. Off since K, 2026-10-24 (a guard the generator posted stays: "guards need to stay in place where the map generator (and its generation settings) prescribe"); VMAPGEN_PAIR_OPEN_GUARD=1 runs it.
		if (!opened && process.env.VMAPGEN_PAIR_OPEN_GUARD === '1') {
			const standOf = m => (m.template && m.template.mask && visitableCells(m.template, m.x, m.y)[0]) || [m.x, m.y];
			const wsS = ways(es2);
			const near1 = (v, q) => blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y)).some(([fx, fy]) => Math.max(Math.abs(fx - v[0]), Math.abs(fy - v[1])) <= 1);
			const sealers = ps.objects.filter(m => (m.l || 0) === ls && /^(monster|randomMonster)/.test(m.type) && wsS.some(c => { const v = standOf(m); return Math.max(Math.abs(c % W - v[0]), Math.abs(((c / W) | 0) - v[1])) <= 1; }));
			const lone = sealers.filter(m => { const v = standOf(m); return !ps.objects.some(q => q !== m && q !== es2 && (q.l || 0) === ls && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type) && q.template.mask.some(r2 => r2.includes('A')) && near1(v, q)); });
			if (lone.length && lone.length === sealers.length) {
				const gone = [];
				for (const m of lone) { const i = ps.objects.indexOf(m); ps.objects.splice(i, 1); gone.push([m, i]); for (const [fx, fy] of blockingCells(m.template, m.x, m.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[Ls.base + fy * W + fx] &= ~OCCUPIED; }
				const monsLeft = ps.objects.filter(o => (o.l || 0) === ls && /^(monster|randomMonster)/.test(o.type)).map(standOf);
				const ringed = c => monsLeft.some(v => Math.abs(v[0] - c % W) <= 1 && Math.abs(v[1] - ((c / W) | 0)) <= 1);
				if (wsS.some(c => stand(Ls, c) && !ringed(c))) { lv[ls] = { ...lv[ls], inRing: ringed }; opened = true; r.unguarded = (r.unguarded || 0) + lone.length; }
				else for (const [m, i] of gone.reverse()) { ps.objects.splice(i, 0, m); for (const [fx, fy] of blockingCells(m.template, m.x, m.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[Ls.base + fy * W + fx] |= OCCUPIED; }
			}
		}
		if (opened) r.opened++; else r.left++;
	}
	return r;
}

/**
 * One way on and off every monolith end, and at most one guard, standing on it (K, 2026-10-23: "A guard for each, where applicable, and only in
 * the one space that a hero can move off or on to the monolith from (there should never be two exit grids)"). The seal passes closed only the
 * ways in outside the guard's ring, so the tiles beside the guard stayed open (5f2a698: 643 of 716 ends on the 98 grid maps with two to five exit
 * tiles), and a second stack stood on another way in or beside one (45 ends). Per end: the tile kept is the guard's own tile (the first stack on a
 * way in), else a way in a lone stack beside the end covers (the stack moves onto it), else the road's way in, else the most open one; a second
 * stack on or beside the end that guards nothing else goes; every other way in gets one-tile scenery where the level stays joined. Returns counts.
 */
function oneExitEnds(plans, W, H, blocked, rng, opts = {}) {
	const r = { ends: 0, sealed: 0, removed: 0, moved: 0, left: 0, roadsCut: 0 }, ends = new Map();
	const standOf = m => (m.template && m.template.mask && visitableCells(m.template, m.x, m.y)[0]) || [m.x, m.y];
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;
	plans.forEach((pl, l) => {
		if (opts.level !== undefined && l !== opts.level) return;
		const base = l * W * H, near1 = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))) <= 1;
		const mons = () => pl.objects.filter(o => (o.l || 0) === l && /^(monster|randomMonster)/.test(o.type)).map(m => { const v = standOf(m); return { m, c: v[1] * W + v[0] }; });
		const pick = new Set();
		for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && PICK.test(o.type))
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pick.add(fy * W + fx);
		const free = c => !(blocked[base + c] & OCCUPIED) && (!pl.openMask || pl.openMask[c]) && !(pl.p && pl.p.water && pl.p.water[c]);
		const unblock = m => { for (const [fx, fy] of blockingCells(m.template, m.x, m.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[base + fy * W + fx] &= ~OCCUPIED; };
		// a stack that guards nothing but this end: no other visitable object (a pickup, a mine, a dwelling, another end) within a step of it
		const lone = (s, e) => !pl.objects.some(q => q !== s.m && q !== e && (q.l || 0) === l && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type)
			&& q.template.mask.some(row => row.includes('A')) && blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y)).some(([fx, fy]) => near1(fy * W + fx, s.c)));
		const drop = s => { const i = pl.objects.indexOf(s.m); if (i >= 0) { pl.objects.splice(i, 1); unblock(s.m); r.removed++; } };
		// every visitable object's ways in (not the stacks'), by tile: a tile that is some object's last open way in takes no rock (38a8551 sealed
		// pw_061's obelisk (75,96) and pw_080's spell scroll (22,30), each beside an end, by closing its last way in)
		const waysOf = new Map();
		for (const q of pl.objects) {
			if ((q.l || 0) !== l || !q.template || !q.template.mask || /^(monster|randomMonster)/.test(q.type) || !q.template.mask.some(row => row.includes('A'))) continue;
			const qo = new Set(blockingCells(q.template, q.x, q.y).map(([a, b]) => b * W + a)), qw = [];
			for (const [vx, vy] of visitableCells(q.template, q.x, q.y)) for (const [dx, dy] of allowedDirs(q.template)) {
				const x = vx + dx, y = vy + dy, d = y * W + x;
				if (x >= 0 && y >= 0 && x < W && y < H && !qo.has(d) && !qw.includes(d)) qw.push(d);
			}
			for (const d of qw) { if (!waysOf.has(d)) waysOf.set(d, []); waysOf.get(d).push({ q, qw }); }
		}
		// a stack may step to tile t when everything else it guards (a visitable object within a step of it) is still within a step of t
		const keepsWards = (s, e, t) => !pl.objects.some(q => q !== s.m && q !== e && (q.l || 0) === l && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type)
			&& q.template.mask.some(row => row.includes('A')) && (cs => cs.some(([fx, fy]) => near1(fy * W + fx, s.c)) && !cs.some(([fx, fy]) => near1(fy * W + fx, t)))(blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y))));
		for (const e of pl.objects.slice()) {
			if ((e.l || 0) !== l || !e.template || !e.template.mask || !/^monolithTwoWay/.test(e.type)) continue;
			r.ends++;
			const own = new Set(blockingCells(e.template, e.x, e.y).map(([a, b]) => b * W + a)), ws = [];
			for (const [vx, vy] of visitableCells(e.template, e.x, e.y)) for (const [dx, dy] of allowedDirs(e.template)) {
				const x = vx + dx, y = vy + dy;
				if (x >= 0 && y >= 0 && x < W && y < H && !own.has(y * W + x) && !ws.includes(y * W + x)) ws.push(y * W + x);
			}
			let ms = mons();
			// a stack taken off or moved leaves no open way in of this end out of every ring: each one its ring covers is covered by another stack,
			// or by its ring where it goes (381fa2c, pw_015 hotaMonolithsRed (62,71): a behemoth beside the end went, and the road way in it covered
			// stood open; 14 such pairs on the 98 grid maps)
			const spare = (s, to = -1) => { const now = mons(); return ws.filter(c => c === s.c || near1(c, s.c)).every(c => !(c === s.c || free(c) || pick.has(c) || now.some(t => t.c === c)) || now.some(t => t.c !== s.c && near1(t.c, c)) || (to >= 0 && near1(to, c))); };
			const on = ms.filter(s => ws.includes(s.c));
			const exits = () => ws.filter(c => free(c) || pick.has(c) || ms.some(s => s.c === c));
			let k = -1;
			if (on.length) {
				// the end's guard: the first stack on a way in, or the one that guards something else as well when the others guard only this end
				const keepers = on.filter(s => !lone(s, e));
				const keep = keepers.length === 1 ? keepers[0] : on[0];
				k = keep.c;
				for (const s of on) if (s !== keep && lone(s, e) && spare(s)) drop(s);
			} else {
				const ex = exits();
				const besides = ms.filter(s => ex.some(c => near1(c, s.c)));
				const mover = besides.length === 1 ? besides[0] : null;
				if (mover) {
					// the one stack beside the end steps onto the way in it covered, its art moved with it
					const m = mover.m, v = standOf(m), dx0 = m.x - v[0], dy0 = m.y - v[1];
					for (const c of ex.filter(c => near1(c, mover.c) && free(c) && !pick.has(c) && keepsWards(mover, e, c) && spare(mover, c))) {
						const ax = c % W + dx0, ay = ((c / W) | 0) + dy0;
						unblock(m);
						if (ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(m.template, ax, ay, l, W, H, blocked, true)) {
							m.x = ax; m.y = ay; footprintBlock(m.template, ax, ay, l, W, H, blocked); k = c; r.moved++; break;
						}
						footprintBlock(m.template, m.x, m.y, l, W, H, blocked);
					}
				}
				if (k < 0 && besides.length) k = (ex.find(c => near1(c, besides[0].c)));
				if (k < 0 || k === undefined) {
					const opens = c => { let n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy; if (x >= 0 && y >= 0 && x < W && y < H && !ws.includes(y * W + x) && free(y * W + x)) n++; } return n; };
					const ranked = ex.slice().sort((a, b) => ((pl.roadCells && pl.roadCells.has(b)) ? 1 : 0) - ((pl.roadCells && pl.roadCells.has(a)) ? 1 : 0) || opens(b) - opens(a));
					k = ranked.length ? ranked[0] : -1;
				}
			}
			if (k < 0) continue;
			ms = mons();
			// a second stack beside the kept tile that guards nothing else goes
			for (const s of ms) {
				if (s.c === k || !near1(s.c, k) || ws.includes(s.c) || !ms.some(t => t.c === k)) continue;
				if (!spare(s)) continue;
				if (lone(s, e)) { drop(s); continue; }
				// one that guards something else steps one tile off, out of reach of the kept tile, keeping what it guards in its ring
				const m = s.m, v = standOf(m), dx0 = m.x - v[0], dy0 = m.y - v[1];
				for (let dy = -1, done = false; dy <= 1 && !done; dy++) for (let dx = -1; dx <= 1 && !done; dx++) {
					const tx = s.c % W + dx, ty = ((s.c / W) | 0) + dy, t = ty * W + tx;
					if ((!dx && !dy) || tx < 0 || ty < 0 || tx >= W || ty >= H || near1(t, k) || ws.some(c => near1(c, t)) || !free(t) || pick.has(t) || !keepsWards(s, e, t)) continue;
					const ax = tx + dx0, ay = ty + dy0;
					unblock(m);
					if (ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(m.template, ax, ay, l, W, H, blocked, true)) { m.x = ax; m.y = ay; footprintBlock(m.template, ax, ay, l, W, H, blocked); r.moved++; done = true; }
					else footprintBlock(m.template, m.x, m.y, l, W, H, blocked);
				}
			}
			// the way off the kept tile: a free tile next to it that is not one of the end's ways in, else one way in next to it stays open
			const onwardOf = (t, c) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = t % W + dx, y = ((t / W) | 0) + dy; const d = y * W + x; if ((dx || dy) && x >= 0 && y >= 0 && x < W && y < H && d !== c && !ws.includes(d) && !own.has(d) && free(d)) return true; } return false; };
			// the kept tile leads on only through another way in (a corridor along the end's front): that way in is kept instead, the guard stepping
			// onto it where it keeps what else it guards, and the first one closes
			if (!onwardOf(k, -1)) {
				const g = mons().find(s => s.c === k);
				for (const w of ws.filter(w => w !== k && free(w) && !pick.has(w) && near1(w, k) && onwardOf(w, -1))) {
					if (!g) { k = w; break; }
					if (!keepsWards(g, e, w) || !spare(g, w)) continue;
					const m = g.m, v = standOf(m), ax = w % W + m.x - v[0], ay = ((w / W) | 0) + m.y - v[1];
					unblock(m);
					if (ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(m.template, ax, ay, l, W, H, blocked, true)) { m.x = ax; m.y = ay; footprintBlock(m.template, ax, ay, l, W, H, blocked); k = w; r.moved++; break; }
					footprintBlock(m.template, m.x, m.y, l, W, H, blocked);
				}
			}
			const onward = c => onwardOf(k, c);
			// a road tile on a way in closes only where the road stays whole: what joined through it still joins (four-way), the kept tile is on
			// the road or meets it straight on, and no two road tiles are left meeting at a corner only (the grid's road checks: 6b0a32b's
			// pw_003, pw_004 and pw_010 gained road gaps and corner steps when every such tile went)
			let detour = [];
			const roadCutOk = c => {
				detour = [];
				const R = pl.roadCells, X = c % W, Y = (c / W) | 0, kx = k % W, ky = (k / W) | 0;
				const has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && (y * W + x) !== c && (R.has(y * W + x) || (y * W + x === k && addK) || detour.includes(y * W + x));
				const ortho = [[1, 0], [-1, 0], [0, 1], [0, -1]];
				const addK = !R.has(k) && ortho.some(([dx, dy]) => { const d = (ky + dy) * W + kx + dx; return d !== c && R.has(d) && !own.has(d); });
				if (!R.has(k) && !addK) return false;
				const nb = ortho.map(([dx, dy]) => [X + dx, Y + dy]).filter(([x, y]) => has(x, y));
				if (nb.length > 1) {
					const seen = new Set([nb[0][1] * W + nb[0][0]]), q = [nb[0]];
					for (let i = 0; i < q.length && i < 600; i++) for (const [dx, dy] of ortho) { const x = q[i][0] + dx, y = q[i][1] + dy, d = y * W + x; if (has(x, y) && !seen.has(d)) { seen.add(d); q.push([x, y]); } }
					if (!nb.every(([x, y]) => seen.has(y * W + x))) {
						// a road across the end's front steps round the closed tile on free ground off the end's ways in, within four tiles, straight
						// steps only (65 of 98 refusals on six grid maps were such roads). VMAPGEN_ONE_EXIT_DETOUR=0: the tile stays open.
						if (process.env.VMAPGEN_ONE_EXIT_DETOUR === '0') return false;
						const okT = (x, y) => { const d = y * W + x; return x >= 0 && y >= 0 && x < W && y < H && d !== c && !own.has(d) && (!ws.includes(d) || d === k) && Math.abs(x - X) <= 4 && Math.abs(y - Y) <= 4 && (has(x, y) || (free(d) && !pick.has(d) && !stackAt.has(d))); };
						const src = nb[0][1] * W + nb[0][0], prev = new Map([[src, -1]]), q2 = [src];
						for (let i = 0; i < q2.length; i++) { const ux = q2[i] % W, uy = (q2[i] / W) | 0; for (const [dx, dy] of ortho) { const x = ux + dx, y = uy + dy, d = y * W + x; if (!prev.has(d) && okT(x, y)) { prev.set(d, q2[i]); q2.push(d); } } }
						const add = new Set();
						for (const [x, y] of nb.slice(1)) { let d = y * W + x; if (!prev.has(d)) return false; while (d !== -1) { if (!has(d % W, (d / W) | 0)) add.add(d); d = prev.get(d); } }
						detour = [...add];
					}
				}
				// corner-only steps near the cut and the kept tile, before and after: none may be added
				const was = (x, y) => x >= 0 && y >= 0 && x < W && y < H && R.has(y * W + x);
				const corners = on => { let n = 0; const seen = new Set(); for (const [cx, cy] of [[X, Y], [kx, ky]]) for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
					if (seen.has(y * W + x) || !on(x, y)) continue; seen.add(y * W + x);
					for (const [dx, dy] of [[1, 1], [1, -1]]) if (on(x + dx, y + dy) && !on(x + dx, y) && !on(x, y + dy)) n++;
				} return n; };
				return corners(has) <= corners(was);
			};
			const cg = makeConnectivityGuard(blocked, l, W, H);
			// and the ground the kept tile leads into, which a hero reaches through the monolith: a pocket behind a guard is no part of the level's
			// largest region, and two rocks on a monolith's ways in cut a dwelling off from it (pw_022, 108x108 eight players, (88,20) below)
			let seedK = free(k) ? k : -1;
			for (let dy = -1; dy <= 1 && seedK < 0; dy++) for (let dx = -1; dx <= 1; dx++) { const d = k + dy * W + dx; if ((dx || dy) && Math.abs((d % W) - (k % W)) <= 1 && d >= 0 && d < W * H && !ws.includes(d) && !own.has(d) && free(d)) { seedK = d; break; } }
			const cgK = seedK >= 0 ? makeConnectivityGuard(blocked, l, W, H, 2, seedK) : null;
			// the ground round a closed tile still joins up as a hero walks (eight ways, through pickups and fights), within 15 tiles: the floods
			// above passed pw_022's cut, a 19-tile pocket with a dwelling joined to the rest only by two of the end's ways in
			const stackAt = new Set(mons().map(s2 => s2.c));
			const walk = d => !own.has(d) && (d === k || !ws.includes(d)) && (free(d) || pick.has(d) || stackAt.has(d));
			const localJoin = c => {
				const cx = c % W, cy = (c / W) | 0, nbs = [];
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = cx + dx, y = cy + dy; if ((dx || dy) && x >= 0 && y >= 0 && x < W && y < H && walk(y * W + x)) nbs.push(y * W + x); }
				if (nbs.length < 2) return true;
				const seen = new Set([nbs[0]]), q = [nbs[0]];
				for (let n = 0; n < q.length && n < 4000; n++) {
					const ux = q[n] % W, uy = (q[n] / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const x = ux + dx, y = uy + dy, d = y * W + x;
						if ((!dx && !dy) || x < 0 || y < 0 || x >= W || y >= H || d === c || seen.has(d) || Math.abs(x - cx) > 15 || Math.abs(y - cy) > 15 || !walk(d)) continue;
						seen.add(d); q.push(d);
					}
				}
				return nbs.every(d => seen.has(d));
			};
			const joins = c => {
				if (!localJoin(c)) return false;
				if (cgK && !cgK.accepts([c])) return false;
				if (!cg.accepts([c])) { blocked[base + c] &= ~OCCUPIED; if (cgK) cgK.refresh(); return false; }
				return true;
			};
			const lastWay = c => (waysOf.get(c) || []).some(({ q, qw }) => q !== e && !qw.some(d => d !== c && (free(d) || pick.has(d) || stackAt.has(d))));
			let shut = true;
			for (const c of ws) {
				if (c === k || !free(c) || pick.has(c)) { if (c !== k && (pick.has(c) || mons().some(s => s.c === c))) { shut = false; if (process.env.VMAPGEN_ONE_EXIT_TRACE) console.error(`[gen] level ${l}: monolith (${e.x},${e.y}) way in (${c % W},${(c / W) | 0}) left open: ${pick.has(c) ? 'pickup' : 'stack'}`); } continue; }
				const terr = pl.biomeTerrain && pl.biomeTerrain[pl.zone ? pl.zone[c] : 0];
				let sg = null;
				for (let t = 0; terr && t < 12 && !(sg && sg.tpl.mask && sg.tpl.mask.length === 1 && sg.tpl.mask[0].length === 1); t++) sg = singleTemplate(terr, rng);
				const why = !sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1 ? 'scenery' : (pl.roadCells && pl.roadCells.has(c) && !(opts.roads && roadCutOk(c))) ? 'road' : !onward(c) ? 'onward' : lastWay(c) ? 'visit' : !joins(c) ? 'joined' : '';
				if (why) { shut = false; if (process.env.VMAPGEN_ONE_EXIT_TRACE) console.error(`[gen] level ${l}: monolith (${e.x},${e.y}) way in (${c % W},${(c / W) | 0}) left open: ${why}`); continue; }
				pl.objects.push(objectEntry(sg.type, c % W, (c / W) | 0, l, sg.tpl, sg.subtype || 'object'));
				footprintBlock(sg.tpl, c % W, (c / W) | 0, l, W, H, blocked);
				cg.refresh();
				if (cgK) cgK.refresh();
				r.sealed++;
				// before the road art (opts.roads): the road off a closed way in goes, and reaches the kept tile instead
				if (opts.roads && pl.roadCells && pl.roadCells.delete(c)) { r.roadsCut++; if (!pl.roadCells.has(k)) pl.roadCells.add(k); for (const d of detour) pl.roadCells.add(d); if (detour.length) r.detours = (r.detours || 0) + 1; }
			}
			if (!shut) r.left++;
			const ex = exits(), g = mons().find(s => s.c === k);
			ends.set(e, { l, k, guard: g ? g.m : null, one: ex.length === 1, ringed: mons().some(s => near1(s.c, k)) });
		}
	});
	// both ends of a pair alike (K: "a guard for each, where applicable"): an end left with one way and no stack near it, whose partner's guard
	// stands on its one way, gets a copy of that guard (type, options, creature and art) on its own. Only where every end of the pair is in hand.
	if (opts.pairs) {
		const pairs = new Map();
		for (const [e, v] of ends) { const key = e.type + '|' + e.subtype; if (!pairs.has(key)) pairs.set(key, []); pairs.get(key).push([e, v]); }
		for (const es of pairs.values()) {
			if (es.length !== 2) continue;
			const gi = es.findIndex(([, v]) => v.guard), fi = 1 - gi;
			if (gi < 0 || es[fi][1].guard || es[fi][1].ringed || !es[fi][1].one) continue;
			const model = es[gi][1].guard, [e, v] = es[fi], pl = plans[v.l], l = v.l, base = l * W * H;
			const gTpl = model.template && model.template.mask ? model.template : OBJECT_TEMPLATES.randomMonster;
			const v0 = visitableCells(gTpl, 0, 0)[0] || [0, 0];
			const gx = v.k % W, gy = (v.k / W) | 0, ax = gx - v0[0], ay = gy - v0[1];
			if (ax < 0 || ay < 0 || ax >= W || ay >= H || !footprintFits(gTpl, ax, ay, l, W, H, blocked, true)) { r.pairLeft = (r.pairLeft || 0) + 1; continue; }
			const ge = objectEntry(model.type, ax, ay, l, gTpl, model.subtype || 'object', model.options ? { ...model.options } : undefined);
			if (gTpl !== OBJECT_TEMPLATES.randomMonster) ge.template = { ...gTpl };
			if (model.guardCreature) ge.guardCreature = model.guardCreature;
			pl.objects.push(ge);
			footprintBlock(gTpl, ax, ay, l, W, H, blocked);
			r.paired = (r.paired || 0) + 1;
		}
	}
	return r;
}

/**
 * Pickups displaced from monsters' pictures (K, 2026-10-23: "the fix isn't to layer them differently, the fix is to displace them from one
 * another because they were too close"). A one-tile pickup whose picture has a tenth or more of its pixels under a stack's picture, whichever is
 * drawn first, moves to a tile within two steps where it is clear of every stack's picture, watched by the same stacks (the same rings), off
 * every object's way in and the roads, and the level stays joined. A concrete creature is its own art; a random monster, whose art the game picks,
 * covers its tile, the one left, above and up-left (declip.js SHADOW). Returns { seen, moved, left }.
 */
function displacePickups(plans, W, H, blocked, opts = {}) {
	const r = { seen: 0, moved: 0, left: 0 }, tally = {};
	const { artPix } = require('./content');
	const FULL = Uint32Array.from({ length: 32 }, () => 0xffffffff);
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;
	const pop = v => { v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
	const share = Number(process.env.VMAPGEN_PICKUP_CLEAR || 0.1);
	const pics = require('./pictures'), roots = pics.spriteRoots(), seenArt = new Map();
	const readable = tpl => { const k = String(tpl.animation).toLowerCase(); if (!seenArt.has(k)) { let ok = false; try { ok = !!pics.spriteOf(tpl.animation, roots); } catch (e) { ok = false; } seenArt.set(k, ok); } return seenArt.get(k); };
	plans.forEach((pl, l) => {
		const base = l * W * H, objs = opts.keep ? pl.objects.filter(opts.keep) : pl.objects;
		const mons = objs.filter(o => (o.l || 0) === l && o.template && o.template.mask && /^(monster|randomMonster)/.test(o.type));
		const cov = new Map(), add = (c, rows) => { let u = cov.get(c); if (!u) { u = new Uint32Array(32); cov.set(c, u); } for (let i = 0; i < 32; i++) u[i] |= rows[i]; };
		const stand = mons.map(m => { const v = visitableCells(m.template, m.x, m.y)[0] || [m.x, m.y]; return v[1] * W + v[0]; });
		const build = () => mons.forEach((m, i) => {
			const sx = stand[i] % W, sy = (stand[i] / W) | 0;
			// a random monster, or a creature whose art cannot be read here (a mod the sprite roots do not reach: on K's own folder the HotA
			// creatures), by the shadow rule; its mask alone (artPix's fallback) misses the tiles a tall creature is drawn over
			if (/^randomMonster/.test(m.type) || !readable(m.template)) { for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) if (sx + dx >= 0 && sy + dy >= 0) add((sy + dy) * W + sx + dx, FULL); if (/^randomMonster/.test(m.type)) return; }
			for (const [dx, dy, rows] of artPix(m.template)) { const x = m.x + dx, y = m.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) add(y * W + x, rows); }
		});
		// and the buildings' pictures (every visitable object that is not a stack, a pile or a hero): a pile drawn behind a mine, a bank or a town is
		// as hidden as one under a creature (pk_bld.js: 10,969 of 116,220 piles on 0.3.18's 98 grid maps, 11,771 on 38a8551, whose moves off the
		// stacks put some behind buildings). Art not readable here covers its blocking tiles. VMAPGEN_PICKUP_BUILDINGS=0 off.
		const blds = process.env.VMAPGEN_PICKUP_BUILDINGS === '0' ? [] : objs.filter(o => (o.l || 0) === l && o.template && o.template.mask && !PICK.test(o.type)
			&& !/^(monster|randomMonster|hero|randomHero)/.test(o.type) && o.template.mask.some(row => row.includes('A')));
		const buildB = () => blds.forEach(o => {
			if (!readable(o.template)) { for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) add(y * W + x, FULL); return; }
			for (const [dx, dy, rows] of artPix(o.template)) { const x = o.x + dx, y = o.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) add(y * W + x, rows); }
		});
		build(); buildB();
		const under = (tpl, c) => {
			let own = 0, hid = 0;
			for (const [dx, dy, rows] of artPix(tpl)) {
				const x = c % W + dx, y = ((c / W) | 0) + dy;
				const u = x >= 0 && y >= 0 && x < W && y < H ? cov.get(y * W + x) : null;
				for (let i = 0; i < 32; i++) { own += pop(rows[i]); if (u) hid += pop((rows[i] & u[i]) >>> 0); }
			}
			return own ? hid / own : 0;
		};
		// the tiles the concrete stacks' figures stand on, when that is not the tile a stack blocks (B1, K item 25: the guard's figure on free land): a pile is not put on one, and a
		// stack does not step so that its figure lands on a pile or on ground that is not free. VMAPGEN_GUARD_FIGURE=0 off.
		const aTile = m => { const mk = m.template.mask; for (let i = 0; i < mk.length; i++) { const j = mk[i].indexOf('A'); if (j >= 0) return [m.x - (mk[i].length - 1 - j), m.y - (mk.length - 1 - i)]; } return [m.x, m.y]; };
		const figureOf = (m, ax, ay) => {
			if (process.env.VMAPGEN_GUARD_FIGURE === '0' || /^randomMonster/.test(m.type)) return null;
			let s;
			try { s = pics.spriteOf(m.template.animation, roots) || pics.spriteOfInZip(m.template.animation, roots); } catch (e) { s = null; }
			return s ? pics.feetTile(s, ax, ay) : null;
		};
		const figureTiles = () => {
			const out = new Set();
			for (const m of mons) {
				const f = figureOf(m, m.x, m.y), a = aTile(m);
				if (f && (f[0] !== a[0] || f[1] !== a[1]) && f[0] >= 0 && f[1] >= 0 && f[0] < W && f[1] < H) out.add(f[1] * W + f[0]);
			}
			return out;
		};
		const watchers = c => stand.map((s, i) => (Math.abs(s % W - c % W) <= 1 && Math.abs(((s / W) | 0) - ((c / W) | 0)) <= 1 ? i : -1)).filter(i => i >= 0).join(',');
		// every object's ways in (the tiles it is visited from), kept free
		const door = new Set();
		for (const o of objs) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask || PICK.test(o.type) || /^(monster|randomMonster)/.test(o.type)) continue;
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) door.add((vy + dy) * W + vx + dx);
		}
		const free = c => !(blocked[base + c] & OCCUPIED) && (!pl.openMask || pl.openMask[c]) && !(pl.p && pl.p.water && pl.p.water[c]);
		const near1 = (a, b2) => Math.abs(a % W - b2 % W) <= 1 && Math.abs(((a / W) | 0) - ((b2 / W) | 0)) <= 1;
		const visitables = objs.filter(q => (q.l || 0) === l && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type) && q.template.mask.some(row => /[AV]/.test(row)));
		const tilesOf = q => blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y)).map(([x, y]) => y * W + x);
		const picks = () => objs.filter(q => (q.l || 0) === l && q.template && q.template.mask && PICK.test(q.type));
		const stepStack = (m, i) => {
			const s0 = stand[i], wards = visitables.filter(q => tilesOf(q).some(c => near1(c, s0)));
			const v = visitableCells(m.template, m.x, m.y)[0] || [m.x, m.y], dx0 = m.x - v[0], dy0 = m.y - v[1];
			const pix = (ax, ay) => /^randomMonster/.test(m.type) || !readable(m.template) ? [[0, 0], [-1, 0], [0, -1], [-1, -1]].map(([dx, dy]) => [ax - dx0 + dx, ay - dy0 + dy, FULL]) : artPix(m.template).map(([dx, dy, rows]) => [ax + dx, ay + dy, rows]);
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const t = s0 + dy * W + dx, tx = s0 % W + dx, ty = ((s0 / W) | 0) + dy;
				if ((!dx && !dy) || tx < 0 || ty < 0 || tx >= W || ty >= H || !free(t) || door.has(t)) continue;
				if (!wards.every(q => tilesOf(q).some(c => near1(c, t)))) continue;
				// and every open way in to what it guards that its ring covered stays covered, by it or by another stack (cabce26: a steel golem
				// beside a monolith end stepped up a tile, pw_040 (162,22), and the road way in below it stood open)
				if (!wards.every(q => { const ways = []; for (const [vx, vy] of visitableCells(q.template, q.x, q.y)) for (const [ddx, ddy] of allowedDirs(q.template)) ways.push((vy + ddy) * W + vx + ddx);
					return ways.every(a => !near1(a, s0) || near1(a, t) || !(free(a) || a === s0) || stand.some((s2, j) => j !== i && near1(s2, a))); })) continue;
				const ax = tx + dx0, ay = ty + dy0;
				// its figure there on free ground and on no pile (a figure off the tile it blocks is where a hero is shown to attack it)
				const fg = figureOf(m, ax, ay);
				if (fg && (fg[0] !== tx || fg[1] !== ty)) { const fc = fg[1] * W + fg[0]; if (fg[0] < 0 || fg[1] < 0 || fg[0] >= W || fg[1] >= H || !free(fc) || picks().some(q => q.y * W + q.x === fc)) continue; }
				// its picture there over no pile
				const pm = new Map(); for (const [x, y, rows] of pix(ax, ay)) if (x >= 0 && y >= 0 && x < W && y < H) pm.set(y * W + x, rows);
				if (picks().some(q => { let own = 0, hid = 0; for (const [ddx, ddy, rows] of artPix(q.template)) { const u = pm.get((q.y + ddy) * W + q.x + ddx); for (let k = 0; k < 32; k++) { own += pop(rows[k]); if (u) hid += pop((rows[k] & u[k]) >>> 0); } } return own && hid / own >= share; })) continue;
				for (const [fx, fy] of blockingCells(m.template, m.x, m.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[base + fy * W + fx] &= ~OCCUPIED;
				const cg = makeConnectivityGuard(blocked, l, W, H, 2, s0);
				if (ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(m.template, ax, ay, l, W, H, blocked, true) && cg.accepts(blockingCells(m.template, ax, ay).map(([x, y]) => y * W + x).filter(c => !(blocked[base + c] & OCCUPIED)))) {
					m.x = ax; m.y = ay; footprintBlock(m.template, ax, ay, l, W, H, blocked); stand[i] = t; return true;
				}
				footprintBlock(m.template, m.x, m.y, l, W, H, blocked);
			}
			return false;
		};
		for (const o of objs) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask || !PICK.test(o.type)) continue;
			const bc = blockingCells(o.template, o.x, o.y);
			if (bc.length !== 1 || bc[0][0] !== o.x || bc[0][1] !== o.y) continue;
			const p = o.y * W + o.x;
			if (under(o.template, p) < share) continue;
			r.seen++;
			const w = watchers(p), cand = [], figs = figureTiles();
			// a pickup in no stack's ring that covers the side of a dear thing stays: a hero could stand where it lay and take what is beside it without a fight (S654, S166; 13 of 41 dear piles open to a flyer on 32 maps)
			if (!w && objs.some(q => q !== o && (q.l || 0) === l && q.template && /^(randomArtifactMajor|randomArtifactRelic|artifact|pandoraBox|prison)$/.test(q.type) && Math.max(Math.abs(q.x - o.x), Math.abs(q.y - o.y)) <= 1)) { r.left++; continue; }
			// a dear pile goes nowhere a flyer could take it from that it could not before: a tile beside it a hero stands on outside every
			// stack's ring (the suite's 24 small seeds: dear piles open 101 -> 121 of 731 when the piles moved off ground the earlier passes closed)
			const dear = /^(randomArtifact|artifact|pandoraBox|spellScroll|prison)/.test(o.type);
			const openAt = (c, gone) => { for (let ny = -1; ny <= 1; ny++) for (let nx = -1; nx <= 1; nx++) { const x = c % W + nx, y = ((c / W) | 0) + ny, d = y * W + x; if ((nx || ny) && x >= 0 && y >= 0 && x < W && y < H && (d === gone || free(d)) && !stand.some(s2 => near1(s2, d))) return true; } return false; };
			const wasOpen = dear && openAt(p, -1);
			for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
				const x = o.x + dx, y = o.y + dy, c = y * W + x;
				const why = (!dx && !dy) || x < 0 || y < 0 || x >= W || y >= H ? '' : !free(c) ? 'taken' : figs.has(c) ? 'figure' : door.has(c) ? 'door' : (pl.roadCells && pl.roadCells.has(c)) ? 'road'
					: !w.split(',').filter(Boolean).every(i => watchers(c).split(',').includes(i)) ? 'watch' : under(o.template, c) >= share ? 'picture'
					: dear && !wasOpen && openAt(c, p) ? 'open' : 'ok';
				if (why) tally[why] = (tally[why] || 0) + 1;
				if (why !== 'ok') continue;
				cand.push([Math.max(Math.abs(dx), Math.abs(dy)) * 10 + Math.abs(dx) + Math.abs(dy), c]);
			}
			cand.sort((a, b) => a[0] - b[0]);
			blocked[base + p] &= ~OCCUPIED;
			let to = -1;
			for (const [, c] of cand) {
				// the join test from the pile's own ground (its old tile, freed): a pile in a guarded pocket lies outside the level's largest region
				const cg = makeConnectivityGuard(blocked, l, W, H, 2, p);
				// a hero still reaches it: a free tile beside it in the same ground
				let side = false;
				for (let ny = -1; ny <= 1 && !side; ny++) for (let nx = -1; nx <= 1; nx++) { const x = c % W + nx, y = ((c / W) | 0) + ny; if ((nx || ny) && x >= 0 && y >= 0 && x < W && y < H && cg.reachable[y * W + x] && y * W + x !== c && free(y * W + x)) { side = true; break; } }
				if (!side || !cg.accepts([c])) continue;
				to = c; break;
			}
			if (to < 0) blocked[base + p] |= OCCUPIED;
			// no tile for the pile: the one stack over it steps a tile instead, where everything in its ring stays in it, its picture clears every
			// pile, and it keeps off the ways in (the later placement of the two is the stack's in most passes). VMAPGEN_PICKUP_MOVE_STACK=0 off.
			if (to < 0 && process.env.VMAPGEN_PICKUP_MOVE_STACK !== '0') {
				// never a guard on its end's exit spot (guardsOnExits): the pile stays instead
				const exitSpots = new Set();
				for (const e of objs) if ((e.l || 0) === l && e.template && e.template.mask && (isMonolith(e.type) || e.type === 'subterraneanGate')) { const v = visitableCells(e.template, e.x, e.y)[0]; if (v) exitSpots.add((v[1] + 1) * W + v[0]); }
				const over = mons.filter((m, i) => {
					if (exitSpots.has(stand[i])) return false;
					if (/^randomMonster/.test(m.type)) { const sx = stand[i] % W, sy = (stand[i] / W) | 0; return [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([dx, dy]) => (sy + dy) * W + sx + dx === p); }
					return artPix(m.template).some(([dx, dy]) => (m.y + dy) * W + m.x + dx === p);
				});
				if (over.length === 1 && stepStack(over[0], mons.indexOf(over[0]))) { cov.clear(); build(); buildB(); r.moved++; r.stacks = (r.stacks || 0) + 1; continue; }
			}
			if (to < 0) { r.left++; if (process.env.VMAPGEN_PICKUP_TRACE) console.error(`[gen] level ${l}: ${o.type} (${o.x},${o.y}) stays: ${cand.length} candidate(s) refused by the join or reach test`); continue; }
			o.x = to % W; o.y = (to / W) | 0;
			blocked[base + to] |= OCCUPIED;
			r.moved++;
		}
	});
	if (process.env.VMAPGEN_PICKUP_TRACE) console.error(`[gen] pickup tiles looked at: ${JSON.stringify(tally)}`);
	return r;
}

/**
 * Whether a hero still enters a monolith or gate at (x, y) once every way in outside the guard at (gx, gy)'s ring is closed: one of its ways in
 * lies in the ring and is the guard's own tile (the hero beats it and steps there) or a free tile. The seal passes close the rest only then (the Opus
 * Reviewer on aa1fe0b, pw_033 monolith1 (18,23) on level 1: its guard stood diagonal, its ring covering lava only, and the sealed end could not be
 * entered). VMAPGEN_SEAL_RING_WAY=0 seals as before.
 */
function ringKeepsWay(tpl, x, y, gx, gy, l, W, H, blocked) {
	if (process.env.VMAPGEN_SEAL_RING_WAY === '0') return true;
	const own = new Set(blockingCells(tpl, x, y).map(([a, b]) => b * W + a));
	for (const [vx, vy] of visitableCells(tpl, x, y)) for (const [dx, dy] of allowedDirs(tpl)) {
		const u = vx + dx, v = vy + dy;
		if (u < 0 || v < 0 || u >= W || v >= H || own.has(v * W + u) || Math.max(Math.abs(u - gx), Math.abs(v - gy)) > 1) continue;
		if ((u === gx && v === gy) || !(blocked[l * W * H + v * W + u] & OCCUPIED)) return true;
	}
	return false;
}

/**
 * The order the engine picks a guarded object's guard tile in, for a monolith or gate end: the tile whose ring covers most of the end's ways in,
 * counted over every way its mask allows (open or not yet open: a way the scenery or a reservation shuts now opens later, when roads and the
 * late passes clear it), then the lowest row, then the column nearest the end's (ObjectManager::addGuard: the lowest row of the ways in,
 * nearest the visit tile's column, which for a monolith is the tile straight below it, whose ring covers all five ways in). On 327 maps the
 * engine made, every one of 2,541 monolith guards stands straight below its end and no end can be left past no guard; 0.3.18 had 167 of 434
 * guards there and 116 ends a hero left round the guard (sidestep.js, K: "vcmi does not allow you to side step guards at monoliths. we
 * introduced the issue", 2026-10-24). Returns a comparator of tiles. VMAPGEN_GUARD_STOCK=0: the open ways only, as before.
 */
function stockGuardOrder(tpl, x, y, W, H, open) {
	const own = new Set(blockingCells(tpl, x, y).map(([a, b]) => b * W + a)), ways = [];
	const v = visitableCells(tpl, x, y)[0] || [x, y];
	for (const [vx, vy] of visitableCells(tpl, x, y)) for (const [dx, dy] of allowedDirs(tpl)) {
		const nx = vx + dx, ny = vy + dy;
		if (nx >= 0 && ny >= 0 && nx < W && ny < H && !own.has(ny * W + nx)) ways.push(ny * W + nx);
	}
	const all = process.env.VMAPGEN_GUARD_STOCK === '0' ? open : ways;
	const unc = new Map();
	const u = c => { if (!unc.has(c)) unc.set(c, all.filter(d => Math.abs(d % W - c % W) > 1 || Math.abs(((d / W) | 0) - ((c / W) | 0)) > 1).length); return unc.get(c); };
	const cmp = (a, b) => (u(a) - u(b)) || (process.env.VMAPGEN_GUARD_STOCK === '0' ? 0
		: (((b / W) | 0) - ((a / W) | 0)) || (Math.abs(a % W - v[0]) - Math.abs(b % W - v[0])));
	cmp.uncovered = u;
	return cmp;
}

function approachCells(tpl, x, y, l, W, H, blocked) {
	const out = [];
	for (const [vx, vy] of visitableCells(tpl, x, y))
		for (const [dx, dy] of allowedDirs(tpl)) {
			const nx = vx + dx, ny = vy + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const c = ny * W + nx;
			if (!(blocked[l * W * H + c] & OCCUPIED)) out.push(c);
		}
	return out;
}

/**
 * The engine joins every link of a zone to the zone's free paths
 * (ConnectionsPlacer: each connection's path is connected to
 * zone.freePaths(), which starts at the zone's centre), and no object or guard
 * may stand on them or over them (TreasurePlacer.cpp:1071). Our roads join
 * only the links that carry one, so a zone whose links have none (a treasure
 * zone below, reached by a gate and a monolith) held no way between them, and
 * a treasure guard could take its only corridor: on [HotA] Nostalgia seed 5001
 * one did in zone 7, and purple was cut off from blue's group. Here each
 * zone's gates, monoliths, town gate, doorways and roads are joined by paths
 * held clear (RESERVED), laid around every guard standing so far. Returns the
 * cells newly held.
 */
function holdFreePaths(plan, l, W, H, blocked) {
	const N = W * H, base = l * N, zone = plan.zone;
	const reach = new Set();
	const groups = new Map();
	const addGroup = (z, cells) => {
		const g = cells.filter(c => c >= 0 && c < N && zone[c] === z && !(blocked[base + c] & OCCUPIED));
		if (!g.length) return;
		if (!groups.has(z)) groups.set(z, []);
		groups.get(z).push(new Set(g));
	};
	for (const o of plan.objects) {
		if (!o.template || (o.l || 0) !== l) continue;
		if (/^(monster|randomMonster)/.test(o.type)) {
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						const nx = vx + dx, ny = vy + dy;
						if (nx >= 0 && ny >= 0 && nx < W && ny < H) reach.add(ny * W + nx);
					}
			continue;
		}
		// mines too (the starter mines, placed by now): the engine joins every required object to the free paths, and a
		// start's ore pit sealed behind a guard and scenery had its first ore cost a fight (startkit.js, 2 of 10 seeds,
		// 2026-10-03)
		if (o.type !== 'monolithTwoWay' && o.type !== 'subterraneanGate' && o.type !== 'mine'
				&& !(/town/i.test(o.type) && !/gate/i.test(o.type))) continue;
		const cells = approachCells(o.template, o.x, o.y, l, W, H, blocked);
		if (cells.length) addGroup(zone[cells[0]], cells);
	}
	for (const o of plan.openings || [])
		for (const z of [o.a, o.b]) addGroup(z, o.hole || []);
	const roadsBy = new Map();
	for (const c of plan.roadCells || []) {
		if (!roadsBy.has(zone[c])) roadsBy.set(zone[c], []);
		roadsBy.get(zone[c]).push(c);
	}
	for (const [z, cells] of roadsBy) addGroup(z, cells);
	let held = 0;
	for (const [z, gs] of groups) {
		if (gs.length < 2) continue;
		const joined = new Set(gs[0]);
		const rest = gs.slice(1);
		while (rest.length) {
			// out from what is joined to the nearest cell of a group not yet
			const prev = new Map();
			const q = [...joined];
			for (const c of q) prev.set(c, -1);
			let hit = -1;
			for (let qi = 0; qi < q.length && hit < 0; qi++) {
				const c = q[qi], x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1 && hit < 0; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (prev.has(n) || zone[n] !== z || (blocked[base + n] & OCCUPIED)) continue;
						const target = rest.some(g => g.has(n));
						if (reach.has(n) && !target) continue;
						prev.set(n, c);
						if (target) { hit = n; break; }
						q.push(n);
					}
			}
			// the rest lie past a guard or a wall already: nothing to hold
			if (hit < 0) break;
			for (let c = hit; c >= 0 && !joined.has(c); c = prev.get(c)) {
				if (!(blocked[base + c] & RESERVED)) { blocked[base + c] |= RESERVED; held++; }
				joined.add(c);
			}
			for (let i = rest.length - 1; i >= 0; i--)
				if (rest[i].has(hit)) { for (const c of rest[i]) joined.add(c); rest.splice(i, 1); }
		}
	}
	return held;
}

/**
 * True when an object at (x, y) stands wholly in zone z, the ground before it
 * too. A portal or gate anchored in its zone but facing across the zone line
 * opened into the neighbour: on [HotA] Nostalgia 144x2 a gate of the 7-15
 * link was entered from zone 10's side, and the starts met through it.
 */
function inZone(tpl, x, y, zone, z, W, H) {
	for (const [a, b] of blockingCells(tpl, x, y))
		if (a < 0 || b < 0 || a >= W || b >= H || zone[b * W + a] !== z) return false;
	for (const [vx, vy] of visitableCells(tpl, x, y))
		for (const [dx, dy] of allowedDirs(tpl)) {
			const nx = vx + dx, ny = vy + dy;
			if (nx >= 0 && ny >= 0 && nx < W && ny < H && zone[ny * W + nx] !== z) return false;
		}
	return true;
}

/**
 * Place the mines every player is guaranteed to start with.
 *
 * Wood and ore are what the opening week of construction actually spends, so
 * leaving them to the random fill means one player can start beside a sawmill
 * and another eight biomes away from one. Rings outward from the town and
 * takes the first cell the footprint fits, preferring cells inside the
 * player's own biome so the walk there never has to pass a carved boundary.
 */
// Starter mines, which the seal pass may not take out: kept apart from the
// object itself so nothing extra reaches objects.json
const STARTER_MINES_PLACED = new WeakSet();

function placeStarterMines(start, zone, biomeTerrain, levelIndex, W, H, blocked, rng, p, reachable, connectivity, kinds = STARTER_MINES) {
	const out = [];
	// false from code, 0 from the player lever (--bio.starterMines 0)
	if (!p.starterMines) return out;
	const homeBiome = zone[start.y * W + start.x];
	const terrain = biomeTerrain[homeBiome];
	const base = levelIndex * W * H;
	// Walking steps from the town's gate over ground nothing stands on yet.
	// A mine is judged by the walk to its entrance: the first fit on a
	// random ring up to 14 out put starter mines behind the town or across a
	// wall, 30-38 steps away on foot, where the corpus puts a start's wood
	// and ore 5-11 steps from its gate.
	const walk = new Int32Array(W * H).fill(-1);
	const queue = [];
	for (const c of approachCells(OBJECT_TEMPLATES.randomTown, start.x, start.y, levelIndex, W, H, blocked))
		if (walk[c] < 0) { walk[c] = 0; queue.push(c); }
	for (let i = 0; i < queue.length; i++) {
		const c = queue[i], cx = c % W, cy = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const nx = cx + dx, ny = cy + dy;
				if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const n = ny * W + nx;
				if (walk[n] >= 0 || (blocked[base + n] & OCCUPIED)) continue;
				walk[n] = walk[c] + 1;
				queue.push(n);
			}
	}
	const [gateX, gateY] = visitableCells(OBJECT_TEMPLATES.randomTown, start.x, start.y)[0] || [start.x, start.y];   // start is the town's bottom right corner
	const placedHere = [];
	for (const subtype of kinds) {
		const tpl = mineTemplate(subtype, terrain);
		let placed = null;
		const why = { zone: 0, fits: 0, entrance: 0, unreached: 0, connect: 0, welds: 0, cands: 0 };
		// pass 0 stays inside the player's biome, pass 1 accepts any cell.
		// A cornered start exhausts r=14 while still inside its own apron:
		// 72x72 s31 shipped with NO starter mines for red at all (nearest
		// mine 57 cells off) and nothing logged it. Pass 1 reaches r=24 -
		// a mine that far is still better than none - and failure is loud.
		for (let pass = 0; pass < 2 && !placed; pass++) {
			const cands = [];
			let salt = 0;    // this start's and this mine's own draw among equal spots, out of the spins below, so the level's random numbers stay in step
			for (let r = 3; r <= (pass ? 24 : 14); r++) {
				const ring = [];
				for (let dy = -r; dy <= r; dy++)
					for (let dx = -r; dx <= r; dx++)
						if (Math.max(Math.abs(dx), Math.abs(dy)) === r) ring.push([dx, dy]);
				// ties go round the ring from a random point, otherwise both
				// mines land on the same side of every town
				const spin = (rng() * ring.length) | 0;
				salt = (Math.imul(salt, 0x9e3779b1) + spin + 1) | 0;
				for (let k = 0; k < ring.length; k++) {
					const [dx, dy] = ring[(k + spin) % ring.length];
					const x = start.x + dx, y = start.y + dy;
					if (x < 0 || y < 0 || x >= W || y >= H) continue;
					if (pass === 0 && zone[y * W + x] !== homeBiome) { why.zone++; continue; }
					if (!footprintFits(tpl, x, y, levelIndex, W, H, blocked)) { why.fits++; continue; }
					// A mine wedged between the town and the map edge walls
					// itself in: its own footprint plus the castle plus the
					// border leaves its entrance with nothing beside it. That
					// stranded every starter mine on one seed, four of them,
					// and nothing in the pipeline noticed.
					if (!entranceOpen(tpl, x, y, levelIndex, W, H, blocked, reachable)) { why.entrance++; continue; }
					const own = new Set(blockingCells(tpl, x, y).map(([a, b]) => b * W + a));
					// one way in is one guard or one tree from none: on 72x72
					// p2 s31 red's sawmill was entered only past a neutral
					// town's corner, a guard stood on that cell, trees closed
					// the town's side, and the sweep dropped the mine. Such a
					// spot ranks last rather than never (a cramped start may
					// have nothing else; refusing it left starts without one).
					const ways = approachCells(tpl, x, y, levelIndex, W, H, blocked).filter(c => !own.has(c));
					let steps = Infinity, round = 0;
					for (const c of ways)
						if (walk[c] >= 0 && walk[c] < steps) { steps = walk[c]; round = Math.max(0, walk[c] + 1 - Math.max(Math.abs(c % W - gateX), Math.abs(((c / W) | 0) - gateY))); }
					if (ways.length < 2) steps += 12;
					// the second mine keeps its distance from the first
					if (placedHere.some(m => Math.max(Math.abs(m.x - x), Math.abs(m.y - y)) < 4)) steps += 6;
					cands.push({ x, y, steps, round, above: Math.max(0, gateY - 2 - Math.max(...visitableCells(tpl, x, y).map(([, vy]) => vy))) });
					why.cands++;
				}
			}
			// Nearest is not the target either: the corpus puts a start's
			// wood and ore 7 steps out at the median (p90 9, from the gate to
			// the entrance), and ranking by the shortest walk sat them on the
			// gate. A walk of 6 here reads as 7 from the gate.
			// round: the steps a walk goes round something, over the straight way from the gate. A spot behind the town is near it
			// and 6 steps on foot, and equal walks went to the ring scanned first: 93 of 104 starts had their sawmill behind the
			// town, many on the same tile of it, VCMI (the free ground nearest the gate, ObjectManager.cpp closeObjects) 3 of 320
			// (the Opus Reviewer's review of castles, K, S748, 2026-12-24). A detour costs what it is long, a door three rows or
			// more above the gate what it lies higher (above), and equal spots are drawn.
			const cost = c => Math.abs(c.steps - 6) + c.round + c.above;
			for (const c of cands) { let h = Math.imul(salt ^ (c.y * W + c.x + 1), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); c.draw = (h ^ (h >>> 16)) >>> 0; }
			cands.sort((u, v) => cost(u) - cost(v) || u.draw - v.draw || u.y - v.y || u.x - v.x);
			// The ranking walked ground the mine itself will stand on. Walk
			// again with its own cells blocked: a mine behind the town or
			// against the map edge cuts off the only ground in front of its
			// entrance (72x72 p4 s5: red's ore pit at (2,1), dropped later as
			// unreachable), which the guard's two-cell tolerance lets through.
			// Strict first (no longer than the ranking said, give or take
			// four), then any mine whose entrance is still reachable at all.
			const roadWayOut = own => {
				const seen = new Set(), q3 = [];
				for (const c of approachCells(OBJECT_TEMPLATES.randomTown, start.x, start.y, levelIndex, W, H, blocked)) if (!own.has(c) && !(blocked[base + c] & OCCUPIED) && !seen.has(c)) { seen.add(c); q3.push(c); }
				for (let i = 0; i < q3.length && seen.size < 20; i++) {
					const c = q3[i], cx = c % W, cy = (c / W) | 0;
					for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
						const nx = cx + dx, ny = cy + dy, n = ny * W + nx;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(n) || own.has(n) || (blocked[base + n] & OCCUPIED)) continue;
						seen.add(n); q3.push(n);
					}
				}
				return seen.size >= 20;
			};
			const exactSteps = (x, y, own) => {
				const d = new Int32Array(W * H).fill(-1);
				const q2 = [];
				for (const c of approachCells(OBJECT_TEMPLATES.randomTown, start.x, start.y, levelIndex, W, H, blocked))
					if (!own.has(c) && d[c] < 0) { d[c] = 0; q2.push(c); }
				for (let i = 0; i < q2.length; i++) {
					const c = q2[i], cx = c % W, cy = (c / W) | 0;
					if (d[c] >= 48) continue;
					for (let dy = -1; dy <= 1; dy++)
						for (let dx = -1; dx <= 1; dx++) {
							const nx = cx + dx, ny = cy + dy;
							if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
							const n = ny * W + nx;
							if (d[n] >= 0 || own.has(n) || (blocked[base + n] & OCCUPIED)) continue;
							d[n] = d[c] + 1;
							q2.push(n);
						}
				}
				let best = Infinity;
				for (const c of approachCells(tpl, x, y, levelIndex, W, H, blocked))
					if (!own.has(c) && d[c] >= 0 && d[c] < best) best = d[c];
				return best;
			};
			for (const strict of [true, false]) {
				for (const { x, y, steps } of cands) {
					const walls = blockingCells(tpl, x, y).map(([a, b]) => b * W + a);
					const real = exactSteps(x, y, new Set(walls));
					if (real === Infinity || (strict && real > steps + 4)) { if (!strict) why.unreached++; continue; }
					// the strict pass keeps a way a road can take out of the start: 4-way from the tiles before its gate to 20 free tiles (two starter
					// mines walled a cave start's pocket but for a corner step, and no road left it: 36x36 two players seed 2, MapGen Dev 2026-10-09)
					if (strict && !roadWayOut(new Set(walls))) continue;
					if (connectivity && !connectivity.accepts(walls)) { if (!strict) why.connect++; continue; }
					if (weldsMasses(walls, blocked, levelIndex, W, H, 2)) { if (!strict) why.welds++; continue; }
					placed = objectEntry('mine', x, y, levelIndex, tpl, subtype);
					footprintBlock(tpl, x, y, levelIndex, W, H, blocked);
					markApproach(tpl, x, y, levelIndex, W, H, blocked);
					if (connectivity) connectivity.refresh();
					placedHere.push({ x, y });
					break;
				}
				if (placed) break;
			}
		}
		if (placed) {
			STARTER_MINES_PLACED.add(placed);
			out.push(placed);
		} else {
			console.error(`[gen] level ${levelIndex}: no cell for starter `
				+ `${subtype} within 24 of (${start.x},${start.y}) - `
				+ `player starts without it (cells refused: ${Object.entries(why).map(([k, v]) => `${k} ${v}`).join(', ')})`);
		}
	}
	return out;
}

/**
 * Remove the fewest barrier cells that puts the level back in one piece.
 *
 * `ensureConnected` works on the biome graph, which is the right idea and not
 * quite enough. Once biome boundaries are bent by noise a single biome can
 * come out as two separate blobs, and opening one border between two biome IDs
 * then connects only one of them. A 36x36 map lost a third of its ground that
 * way on two seeds out of fifteen.
 *
 * This works on cells instead, which cannot be fooled by the shape of a
 * region: flood from the player starts, find every open cell that did not come
 * back, and take out a barrier that touches both sides. Runs before any content
 * is placed, so removing a barrier costs nothing but a little scenery.
 */
function openSealedPockets(barriers, W, H, levelIndex, blocked, playerStarts, links = [], water = null) {
	const isBlocked = c => (blocked[levelIndex * W * H + c] & OCCUPIED) || barriers.has(c);
	const flood = seeds => {
		const seen = new Uint8Array(W * H);
		const stack = seeds.filter(c => !isBlocked(c));
		for (const c of stack) seen[c] = 1;
		while (stack.length) {
			const c = stack.pop();
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (seen[n] || isBlocked(n)) continue;
					seen[n] = 1; stack.push(n);
				}
		}
		return seen;
	};

	// Seed from ONE start, not all of them. Seeding from every start floods
	// both sides of a wall that separates two players, so the pass sees one
	// connected map and does nothing: on a 36x36 seed 1 a barrier wall ran the
	// full height of the map with a player on each side and this reported
	// itself satisfied. Everything not reachable from the first start,
	// including the other players, is something to open a way to.
	// Island maps (one-way boat links) check EVERY start: a boat carries a
	// player from its own harbour to every shore, so reaching the others says
	// nothing about whether each start can walk to a harbour of its own.
	const perStart = !!water && links.some(k => k[2]);
	const island = perStart ? landPieces8(water, W, H) : null;
	const firsts = perStart ? (playerStarts || []) : [(playerStarts || [])[0]];
	// and a start's way off is a boat it can walk to: a shipyard sells one,
	// but an AI that cannot buy it is stranded, and the help text promises a
	// boat waiting
	const ways = perStart ? links.filter(k => !k[2] || k[3] === 'boat') : links;
	// a barrier touching both sides: taking it out joins them
	const bridge = (main, out) => {
		for (const b of barriers) {
			const x = b % W, y = (b / W) | 0;
			let touchesMain = false, touchesOut = false;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (main[n]) touchesMain = true;
					if (out[n]) touchesOut = true;
				}
			if (touchesMain && touchesOut) return b;
		}
		return -1;
	};
	let removed = 0;
	for (const first of firsts) {
		let seeds = [];
		if (first)
			for (let dy = -4; dy <= 4; dy++)
				for (let dx = -4; dx <= 4; dx++) {
					const nx = first.x + dx, ny = first.y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					seeds.push(ny * W + nx);
				}
		if (!seeds.length) {
			for (let c = 0; c < W * H; c++) if (!isBlocked(c)) { seeds = [c]; break; }
		}
		if (!seeds.length) return removed;

		// pockets no barrier opens (sealed by objects, or a wall two thick): passed over, so the pockets after them are still tried
		const ignore = new Uint8Array(W * H);
		for (let round = 0; round < 64; round++) {
			// portal pairs (and, on island maps, boats) join what walking cannot
			const main = followLinks(flood(seeds), ways, W, H, isBlocked);
			let outside = -1;
			for (let c = 0; c < W * H; c++)
				if (!isBlocked(c) && !main[c] && !ignore[c]) { outside = c; break; }
			if (outside < 0) break;
			const pocket = flood([outside]);
			let best = bridge(main, pocket);
			if (best < 0 && perStart) {
				// that pocket may be on an island this start cannot reach yet:
				// try every pocket on the islands it stands on
				const touched = new Set();
				for (let c = 0; c < W * H; c++) if (main[c] && island[c] >= 0) touched.add(island[c]);
				const near = new Uint8Array(W * H);
				for (let c = 0; c < W * H; c++)
					if (!isBlocked(c) && !main[c] && touched.has(island[c])) near[c] = 1;
				best = bridge(main, near);
			}
			if (best < 0) {               // sealed by something other than barriers
				for (let c = 0; c < W * H; c++) if (pocket[c]) ignore[c] = 1;
				continue;
			}
			if (process.env.VMAPGEN_DROP_TRACE)
				console.error(`[drop] barrier pass opened (${best % W},${(best / W) | 0}) on level ${levelIndex}, toward (${outside % W},${(outside / W) | 0})`);
			barriers.delete(best);
			removed++;
		}
	}
	return removed;
}

/**
 * The entrance tile of every town, monolith and gate on level l joins the road that reaches it: when a
 * road tile lies beside the entrance (the road planner stops on the ring of open ground round it) the tile
 * itself carries road, and when the nearest road is up to three tiles off, the free tiles between join too.
 * An entrance no road comes near stays as it is. Returns the tiles added.
 */
function gateStubs(plan, towns, l, W, H, blocked) {
	const base = l * W * H, roads = plan.roadCells;
	const ends = [];
	for (const t of towns) for (const g of t.gates || []) ends.push(g);
	for (const o of plan.objects)
		if ((o.l || 0) === l && o.template && /^(subterraneanGate|monolithTwoWay)/.test(o.type))
			for (const g of visitableCells(o.template, o.x, o.y)) ends.push(g);
	let added = 0;
	// the straight sides each entrance is entered from (its object's template; a town's gate, a gate or a monolith), and the monsters' tiles,
	// which a road runs under (a link's guard stands on the road in its doorway: pw_079's gate at (88,73), its guard on the one straight front)
	const sidesOf = new Map(), monsterAt = new Set();
	for (const o of plan.objects) if ((o.l || 0) === l && /^(monster|randomMonster)/.test(o.type)) monsterAt.add(o.y * W + o.x);
	for (const o of plan.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolith)/.test(o.type)) continue;
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a2, b2]) => b2 * W + a2));
		const dirs = allowedDirs(o.template).filter(([dx, dy]) => !dx !== !dy);
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) if (vx >= 0 && vy >= 0 && vx < W && vy < H) sidesOf.set(vy * W + vx, { dirs, own });
	}
	for (const [gx, gy] of ends) {
		if (gx < 0 || gy < 0 || gx >= W || gy >= H) continue;
		const g = gy * W + gx;
		if (roads.has(g)) continue;
		// First a straight way: out through a side the template permits, then straight steps over free ground to the nearest road, at most 6
		// tiles. The eight-way search below took the nearest road tile whatever side of the entrance it lay on, and the entrance met it at a
		// corner (pw_013's gate on level 1 at (55,80): road on (56,79) behind it, its front (55,81) bare). VMAPGEN_STUB_STRAIGHT=0 off.
		const sides = sidesOf.get(g);
		if (sides && process.env.VMAPGEN_STUB_STRAIGHT !== '0') {
			const prev4 = new Map([[g, -1]]), q4 = [[g, 0]];
			let hit4 = -1;
			for (let h = 0; h < q4.length && hit4 < 0; h++) {
				const [c, d] = q4[h];
				if (d >= 6) continue;
				const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of c === g ? sides.dirs : [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (prev4.has(n) || sides.own.has(n)) continue;
					if (roads.has(n)) { prev4.set(n, c); hit4 = n; break; }
					if ((blocked[base + n] & OCCUPIED) && !monsterAt.has(n)) continue;
					prev4.set(n, c);
					q4.push([n, d + 1]);
				}
			}
			if (hit4 >= 0) {
				for (let c = prev4.get(hit4); c >= 0; c = prev4.get(c)) if (!roads.has(c)) { roads.add(c); added++; }
				continue;
			}
		}
		// the nearest road within three tiles over ground that is not an object's footprint
		const prev = new Map([[g, -1]]);
		const q = [[g, 0]];
		let hit = -1;
		for (let h = 0; h < q.length && hit < 0; h++) {
			const [c, d] = q[h];
			if (d >= 3) continue;
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1 && hit < 0; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (prev.has(n)) continue;
					if (roads.has(n)) { prev.set(n, c); hit = n; break; }
					if (blocked[base + n] & OCCUPIED) continue;
					prev.set(n, c);
					q.push([n, d + 1]);
				}
		}
		if (hit < 0) continue;
		for (let c = prev.get(hit); c >= 0; c = prev.get(c)) if (!roads.has(c)) { roads.add(c); added++; }
	}
	return added;
}

/**
 * Roads one tile wide: while any 2x2 block of road remains, one of its tiles goes, if the road tiles round it
 * stay joined without it (so no road is cut and none ends up shorter than its neighbours reach). Returns the
 * tiles dropped.
 */
function thinRoads(roads, W, H) {
	const has = (x, y) => x >= 0 && y >= 0 && x < W && y < H && roads.has(y * W + x);
	const joinedWithout = (x, y) => {
		const nb = [];
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && has(x + dx, y + dy)) nb.push([x + dx, y + dy]);
		if (nb.length < 2) return nb.length === 0 ? false : true;
		// the neighbours, joined to each other through each other (8-way), with this tile left out
		const seen = new Set([nb[0].join()]);
		const q = [nb[0]];
		for (let h = 0; h < q.length; h++)
			for (const n of nb) {
				if (seen.has(n.join())) continue;
				if (Math.max(Math.abs(n[0] - q[h][0]), Math.abs(n[1] - q[h][1])) <= 1) { seen.add(n.join()); q.push(n); }
			}
		return seen.size === nb.length;
	};
	let dropped = 0;
	for (let pass = 0; pass < 8; pass++) {
		let changed = false;
		const cells = [...roads].sort((a, b) => a - b);
		for (const c of cells) {
			const x = c % W, y = (c / W) | 0;
			if (!roads.has(c)) continue;
			let block = false;
			for (const [ox, oy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]])
				if (has(x + ox, y + oy) && has(x + ox + 1, y + oy) && has(x + ox, y + oy + 1) && has(x + ox + 1, y + oy + 1)) block = true;
			if (!block || !joinedWithout(x, y)) continue;
			roads.delete(c);
			dropped++;
			changed = true;
		}
		if (!changed) break;
	}
	return dropped;
}

/** Each dry cell's piece of land, 8-connected as heroes walk (-1 on water). */
function landPieces8(water, W, H) {
	const piece = new Int32Array(W * H).fill(-1);
	let k = 0;
	for (let c0 = 0; c0 < W * H; c0++) {
		if (water[c0] || piece[c0] >= 0) continue;
		const q = [c0];
		piece[c0] = k;
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const d = v * W + u;
					if (!water[d] && piece[d] < 0) { piece[d] = k; q.push(d); }
				}
		}
		k++;
	}
	return piece;
}

/**
 * Every walk between two zones that meets no guard is one the links make free: a doorway left unguarded by design (its opening carries no guard,
 * or Guards at bottlenecks is off). Anywhere else that a tile a hero stands on, outside every guard's ring, touches one of another zone (eight
 * ways), guards are posted, each where its ring takes in the most such crossings, until none is left. The late passes (the fill, the roads, the
 * scenery clearing) moved guards and opened ground, and such joins came and went with every change (the Opus Reviewer's R37: b72p4u underground,
 * player zone 0 into high-loot zone 5 through zone 3; m36p4 zone 4 into zone 5 at (8,19)). Pickups are walked over. VMAPGEN_ZONE_JOINS=0 off.
 * Returns { crossings, posted, left }.
 */
/**
 * How much of an owned town's fight-free ground a stack takes: the largest drop, over the owned towns of the level, in the tiles a hero walks to
 * from the town's door with no fight, when a stack stands at (x, y) (or the stack g moves there). The day-7 floor and its cutter pass free a
 * start that guards shut in; the passes that post or move a guard late keep to this so they do not shut one in again (dac134d's guardsOffDoorsteps,
 * guardZoneJoins). Returns null where the level has no owned town.
 */
function makeCalmLoss(pl, l, W, H, blocked) {
	const N = W * H, base = l * N;
	const owned = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
	if (!owned.length) return null;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|monster|randomMonster)/;
	const water = pl.p && pl.p.water;
	const cover = new Map();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) cover.set(fy * W + fx, o);
	const doors = owned.map(t => approachCells(t.template, t.x, t.y, l, W, H, blocked));
	// a town's ground is its own zone's: a step into the next zone left open makes that zone's tiles look like the start's, and a guard on the step
	// then looks as if it took them, so the calm test refused it and the step stayed open (Headquarters 36x36 seed 13: blue walked into the middle
	// zone with no fight and took 108,500 there against 12,800 at home; DEFECT-MapGenDev-small-map-start-fairness-1104). VMAPGEN_CALM_OWN_ZONE=0 off.
	const zoneOf = pl.zone && process.env.VMAPGEN_CALM_OWN_ZONE !== '0' ? pl.zone : null;
	const ownZone = owned.map(t => { const v = visitableCells(t.template, t.x, t.y).find(([x, y]) => x >= 0 && y >= 0 && x < W && y < H); return zoneOf && v ? zoneOf[v[1] * W + v[0]] : -1; });
	const ground = (g, gx, gy, extra) => {
		const shut = new Uint8Array(N);
		const ringAt = (mx, my) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = mx + dx, v = my + dy; if (u >= 0 && v >= 0 && u < W && v < H) shut[v * W + u] = 1; } };
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template || !/^(monster|randomMonster)/.test(o.type)) continue;
			if (o === g) { if (gx >= 0) ringAt(gx, gy); } else ringAt(o.x, o.y);
		}
		if (extra) ringAt(extra[0], extra[1]);
		const pass = c => !shut[c] && !(water && water[c]) && (!pl.openMask || pl.openMask[c]) && (!(blocked[base + c] & OCCUPIED) || PASS.test((cover.get(c) || {}).type || ''));
		return doors.map((d, k) => {
			const seen = new Uint8Array(N), q = d.filter(pass);
			for (const c of q) seen[c] = 1;
			for (let h = 0; h < q.length && q.length < 6000; h++) {
				const x = q[h] % W, y = (q[h] / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if ((dx || dy) && u >= 0 && v >= 0 && u < W && v < H && !seen[v * W + u] && pass(v * W + u)) { seen[v * W + u] = 1; q.push(v * W + u); } }
			}
			if (ownZone[k] < 0) return q.length;
			let n = 0;
			for (const c of q) if (zoneOf[c] === ownZone[k]) n++;
			return n;
		});
	};
	// g: a stack already on the map that moves to (x, y); null: a new stack posted at (x, y)
	return (g, x, y) => {
		const off = g ? ground(g, -9, -9, null) : ground(null, -9, -9, null);
		const on = g ? ground(g, x, y, null) : ground(null, -9, -9, [x, y]);
		return Math.max(...off.map((n, k) => n - on[k]));
	};
}

function guardZoneJoins(pl, l, W, H, blocked, p, seed, linkGuardsOff, opts = {}) {
	const out = { crossings: 0, posted: 0, left: 0 };
	const zone = pl.zone, N = W * H, base = l * N;
	if (!zone || linkGuardsOff) return out;
	const key = (a, b) => (a < b ? a + '-' + b : b + '-' + a);
	const free = new Set();
	for (const o of pl.openings || []) if (o.kind !== 'portal' && !o.guarded) free.add(key(o.a, o.b));
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam)/;
	const walkOn = new Uint8Array(N), ring = new Uint8Array(N), monAt = new Uint8Array(N);
	for (let c = 0; c < N; c++) walkOn[c] = (blocked[base + c] & OCCUPIED) ? 0 : 1;
	const water = pl.p && pl.p.water;
	if (water) for (let c = 0; c < N; c++) if (water[c]) walkOn[c] = 0;
	const markRing = (x, y) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H) ring[v * W + u] = 1; } };
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		if (/^(monster|randomMonster)/.test(o.type)) { markRing(o.x, o.y); if (o.x >= 0 && o.y >= 0 && o.x < W && o.y < H) monAt[o.y * W + o.x] = 1; }
		else if (PICK.test(o.type)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H && !(water && water[fy * W + fx])) walkOn[fy * W + fx] = 1;
	}
	// a town's doorstep belongs to the town's own zone: a door that lay across a zone line (a start town at (4,18) on 36x36 eight players seed 7001
	// with its doorstep half in the next zone; the conflux (26,5) on 72x72 two levels seed 2) opened the town straight into the other zone, and no
	// guard or blocker may stand on a doorstep, so the step could not be closed (the Opus Reviewer's R41). The walls stay where they are.
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !/^(town|randomTown)$/.test(o.type)) continue;
		const vis = visitableCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
		if (!vis.length) continue;
		const zt = zone[vis[0]];
		for (const c of townDoorCells(pl.objects, l, W, H, blocked, o)) if (zone[c] !== zt && zone[c] >= 0) { zone[c] = zt; out.doorCells = (out.doorCells || 0) + 1; }
	}
	const door = townDoorCells(pl.objects, l, W, H, blocked);
	// and off the ways from a start to its zone's other towns (36x36 eight players a36p8: two towns of a start behind such a guard)
	for (const c of startWayCells(pl, l, W, H, blocked)) door.add(c);
	const roads = pl.roadCells || new Set();
	const crossings = () => {
		const list = [];
		for (let c = 0; c < N; c++) {
			if (!walkOn[c] || ring[c]) continue;
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const n = v * W + u;
				if (!walkOn[n] || ring[n] || zone[n] === zone[c] || zone[n] < 0 || zone[c] < 0 || free.has(key(zone[c], zone[n]))) continue;
				// a diagonal step between two blocked side tiles is still a step (heroes walk eight ways)
				list.push([c, n]);
			}
		}
		return list;
	};
	let todo = crossings();
	out.crossings = todo.length;
	const rng = xorshift(((seed || 1) ^ 0x2b7e15) + l * 7919 >>> 0);
	const near = (g, c) => Math.abs(g % W - c % W) <= 1 && Math.abs(((g / W) | 0) - ((c / W) | 0)) <= 1;
	// Guard spacing (content.js GUARD_GAP, the engine's 0.1% of stacks within 2 of another): a join guard goes where no stack is that near
	// first (the approach-tiles map, Coldshadow's Fantasy 108x108 two players seed 3: 6 of its 9 crowded pairs were a join guard beside a link
	// guard), then beside another stack, and only a step no guard can take closes with scenery, as before. Scenery tried before the crowded
	// guard shut starts in: a closed step is no way at all, a guarded one is a fight (pw_002 36x36: a start reaching 0 of 3 land zones; pw_000,
	// pw_076). VMAPGEN_JOIN_SPACING=0 off.
	const GAP = require('./content').GUARD_GAP;
	const stacks = [];
	for (const o of pl.objects) if ((o.l || 0) === l && /^(monster|randomMonster)/.test(o.type)) stacks.push(o.y * W + o.x);
	const calm = process.env.VMAPGEN_JOIN_CALM === '0' ? null : makeCalmLoss(pl, l, W, H, blocked);
	const crowdAt = g => process.env.VMAPGEN_JOIN_SPACING !== '0' && stacks.some(m => Math.max(Math.abs(m % W - g % W), Math.abs(((m / W) | 0) - ((g / W) | 0))) < GAP);
	const STOCK_JOIN = process.env.VMAPGEN_STOCK_GUARDS !== '0';
	const monMask = OBJECT_TEMPLATES.randomMonster.mask || ['A'], monH = monMask.length, monW = Math.max(...monMask.map(r => r.length));
	const tightJ = g => stacks.some(m => Math.max(Math.abs(m % W - g % W), Math.abs(((m / W) | 0) - ((g / W) | 0))) <= 2);
	// a third round, 'last', for a step that neither a guard the calm test allows nor scenery that keeps the starts' ground can close: a guard
	// as before 825dcaa, the calm test off (a guarded step is a fight; one left open is a free walk between zones: 36x36 four players seed 3,
	// zone 4 into zone 5 at (8,19), test/zone-joins.test.js). VMAPGEN_JOIN_LAST_GUARD=0 leaves such a step open.
	// opts.noLast (the run after the start passes): no 'last' round, so no guard set down with the calm test off once nothing frees a start again
	// (the guard-creatures test's tower map, seed 5: the second run's 'last' guard at (13,15) took 75 tiles of a start's ground)
	for (const allowCrowd of process.env.VMAPGEN_JOIN_LAST_GUARD === '0' || opts.noLast ? [false, true] : [false, true, 'last']) {
		for (let guard = 0, tier = 0; todo.length && guard < 40; guard++) {
			// candidates: free tiles within two of a crossing, not a road, whose ring covers no town's doorstep; with none, a road tile or the edge row
			// (a step on the map's left column with both tiles beside it taken, m36p4 (0,18))
			const cand = new Map();
			for (const [a, b] of todo) for (const c of [a, b]) {
				const x = c % W, y = (c / W) | 0;
				for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
					const u = x + dx, v = y + dy;
					if (tier ? (u < 0 || v < 0 || u >= W || v >= H) : (u < 1 || v < 1 || u >= W - 1 || v >= H - 1)) continue;
					const g = v * W + u;
					if (cand.has(g) || (blocked[base + g] & OCCUPIED) || (!tier && roads.has(g)) || (water && water[g])) continue;
					let onDoor = false;
					for (let ey = -1; ey <= 1 && !onDoor; ey++) for (let ex = -1; ex <= 1; ex++) if (door.has((v + ey) * W + u + ex)) { onDoor = true; break; }
					if (onDoor || (!tier && !footprintFits(OBJECT_TEMPLATES.randomMonster, u, v, l, W, H, blocked, true))) continue;
					// nor where its picture crosses the map's top or left edge: such a stack is set right or down onto the map at the very end (generate.js), off the step it
					// closed and onto ground the calm test below never asked about (S654: posted at (0,24), written at (2,24), start (5,23) walked 2 tiles, 48x48 eight
					// players seed 20). A step only such a tile closes goes to the scenery below
					if (u < monW - 1 || v < monH - 1) continue;
					if (!allowCrowd && crowdAt(g)) continue;
					// the stock rule (the Opus Reviewer, 2026-11-01): one guard per border, every guard 2 clear of the next; a step no such tile
					// closes goes to the scenery below (36x36 eight players two levels seeds 41 and 42: two join guards touching across one zone line)
					if (STOCK_JOIN && tightJ(g)) continue;
					cand.set(g, todo.filter(([p1, p2]) => near(g, p1) || near(g, p2)).length);
				}
			}
			let best = -1, bn = 0;
			for (const [g, n] of cand) if (n > bn) { bn = n; best = g; }
			// no join guard whose ring shuts a start in: pw_017 (144x144 seven players) had pink's start at (70,4) closed to 6 tiles by four join
			// guards, and the floor pass could not free it (the grid on 6b0d142). The best tile whose ring takes no more than its own nine tiles and
			// two of an owned town's fight-free ground; the step it leaves goes to the scenery below. VMAPGEN_JOIN_CALM=0 off.
			if (best >= 0 && calm && allowCrowd !== 'last') {
				const order = [...cand].sort((x1, x2) => x2[1] - x1[1]);
				best = -1;
				for (const [g, n] of order) { if (n <= 0) break; if (calm(null, g % W, (g / W) | 0) <= 11) { best = g; break; } }
			}
			if (best < 0) { if (tier) break; tier = 1; guard--; continue; }
			// the 'last' round's guard skips the calm test: each is logged with what it takes of a start's fight-free ground (the Opus Reviewer on
			// 4dea8bc: the pw_017 kind, a start shut in, would show in the grid's logs)
			if (allowCrowd === 'last') console.error(`[gen] level ${l}: zone join guard with no other way to close its step at (${best % W},${(best / W) | 0}), calm loss ${calm ? calm(null, best % W, (best / W) | 0) : 'n/a'}`);
			const e = objectEntry('randomMonsterLevel3', best % W, (best / W) | 0, l, OBJECT_TEMPLATES.randomMonster, 'object', monsterOptions(3, p, rng));
			pl.objects.push(e);
			reserveCell(blocked, l, W, H, best);
			markApproach(OBJECT_TEMPLATES.randomMonster, best % W, (best / W) | 0, l, W, H, blocked);
			markRing(best % W, (best / W) | 0);
			walkOn[best] = 0;
			monAt[best] = 1;
			out.posted++;
			stacks.push(best);
			todo = todo.filter(([p1, p2]) => !ring[p1] && !ring[p2]);
		}
		// no tile takes a guard (every tile within two of the step taken, or its ring would cover a doorstep or a start's way): one tile of the step is
		// closed with a one-tile piece of scenery, off roads first, never a doorstep or a start's way (the Opus Reviewer's R41: "steps left" on 8 of 17
		// fresh seeds, two of them real walks between zones that 084ac2c did not have)
		// nor the last free tile a mine, a pile, a dwelling or any other visited object is entered from (pw_047, 108x108 two players: the gem pond
		// (18,48) on level 1, visited from below only, had (17,49) left of its three and lost it to a blocker; the Reviewer's grid on rel-0318w).
		// VMAPGEN_JOIN_LAST_WAY=0 off.
		const wayOwners = new Map();
		const openTile = n => !(blocked[base + n] & OCCUPIED) && (!pl.openMask || pl.openMask[n]) && !(water && water[n]);
		if (process.env.VMAPGEN_JOIN_LAST_WAY !== '0')
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !o.template.mask || /^(monster|randomMonster)/.test(o.type)) continue;
				const own = new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x));
				const ways = [];
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
					const x = vx + dx, y = vy + dy;
					if (x < 0 || y < 0 || x >= W || y >= H || own.has(y * W + x)) continue;
					ways.push(y * W + x);
				}
				for (const c of ways) { if (!wayOwners.has(c)) wayOwners.set(c, []); wayOwners.get(c).push(ways); }
			}
		const lastWay = c => (wayOwners.get(c) || []).some(ways => !ways.some(n => n !== c && openTile(n)));
		const doorOrWay = c => door.has(c) || lastWay(c);
		// nor one whose loss shuts anything a hero comes to now (heroways.js, fights and boats counted). The test above takes any free tile beside a door for a way in, one nobody comes to as well: a shipyard kept a
		// closed-in tile and lost its shore (Islands 36x36, two players, 2026-12-25)
		let hero = null;
		const shutsThing = c => (hero || (hero = require('./heroways').heroWays({ W, H, C: require('./content'), objects: pl.objects.filter(o => (o.l || 0) === l), ground: n => !!(walkOn[n] || monAt[n]), water: water ? n => !!water[n] : null }))).loses([c], 8);
		// nor a tile whose loss splits its own zone: the walkable tiles of the zone round it (a stack's tile walks, a fight) still meet inside the
		// zone without it. The starts' ground test below passed a closing that cut pw_061's zone 9 (108x108 two levels) into 166 and 147 tiles
		// that the starts reach round through other zones (mapsight's split zones). VMAPGEN_JOIN_ZONE_WHOLE=0 off.
		const splitsZone = c => {
			if (process.env.VMAPGEN_JOIN_ZONE_WHOLE === '0') return false;
			const z = zone[c], x = c % W, y = (c / W) | 0, nb = [];
			const ok = m => zone[m] === z && (walkOn[m] || monAt[m]);
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if ((dx || dy) && u >= 0 && v >= 0 && u < W && v < H && ok(v * W + u)) nb.push(v * W + u); }
			if (nb.length <= 1) return false;
			const want = new Set(nb.slice(1)), seen = new Uint8Array(N), st = [nb[0]];
			seen[c] = 1; seen[nb[0]] = 1;
			while (st.length && want.size) {
				const i = st.pop(), ix = i % W, iy = (i / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = ix + dx, v = iy + dy; if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue; const m = v * W + u; if (seen[m] || !ok(m)) continue; seen[m] = 1; want.delete(m); st.push(m); }
			}
			return want.size > 0;
		};
		// Before any guard beside another stack, a step closes with scenery where that shuts no start in: every start's ground, guards counted as
		// ways (a guarded way is a fight, a closed one none), stays as large. 7a277c1 put the crowded guards first to keep three starts' ways out
		// (pw_000, pw_002, pw_076), and every other step closed with scenery became a stack beside another: crowded stacks over the pairwise grid
		// 1.07% to 7.5%, pw_070 (144x144 seven players) 2% to 58%. VMAPGEN_JOIN_SCENERY_FIRST=0 is 7a277c1's order.
		const sceneryFirst = !allowCrowd && process.env.VMAPGEN_JOIN_SCENERY_FIRST !== '0';
		// (and the ground reached from the level's gate and monolith ends, as one: on a level with no start the check had nothing to hold and
		// the scenery closed every step, sealing an ore pit and splitting a zone on the pairwise grid's pw_018, 144x144 two levels)
		// a stack's own tile is a way too (a fight): a pocket whose one way in had a stack on it counted as off the starts' ground, and its
		// other ways were closed (pw_016, the rampart (35,82,L1)). VMAPGEN_JOIN_REACH_FIGHT=0 walks round stacks only.
		const fightOn = process.env.VMAPGEN_JOIN_REACH_FIGHT !== '0';
		let startFrom = null;
		const startsReach = () => {
			if (!startFrom) {
				startFrom = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner)
					.map(t => [...townDoorCells(pl.objects, l, W, H, blocked, t)].filter(c => walkOn[c])).filter(a => a.length);
				const ends = [...(pl.entrances || []), ...(pl.arrivals || [])].filter(c => c >= 0 && c < N && walkOn[c]);
				if (ends.length) startFrom.push(ends);
			}
			return startFrom.map(from => {
				const seen = new Uint8Array(N), q = [];
				for (const c of from) if (!seen[c]) { seen[c] = 1; q.push(c); }
				for (let h = 0; h < q.length; h++) {
					const x = q[h] % W, y = (q[h] / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy;
						if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
						const m = v * W + u;
						if (!seen[m] && (walkOn[m] || (fightOn && monAt[m]))) { seen[m] = 1; q.push(m); }
					}
				}
				return q.length;
			});
		};
		let reach0 = null;
		for (let pass = 0; (allowCrowd || sceneryFirst) && todo.length && pass < 3; pass++) {
			for (const [a, b] of todo.slice()) {
				if (ring[a] || ring[b] || !walkOn[a] || !walkOn[b]) continue;
				const pick = [a, b].filter(c => !(blocked[base + c] & OCCUPIED) && !doorOrWay(c) && !(water && water[c]) && !splitsZone(c) && (process.env.VMAPGEN_JOIN_ROAD_CUT === '1' || !roads.has(c)) && !shutsThing(c))   // never a road tile: closing one cut green's road off on K's 108x108 seed 125077493 (S277, the step (5,55)-(6,55): 783 road tiles in one piece before, 68 after); a step with road on both tiles goes to the guard below
					.sort((u, v) => (roads.has(u) ? 1 : 0) - (roads.has(v) ? 1 : 0))[0];
				if (pick === undefined) continue;
				// the second round's scenery keeps the starts' ground too: a step the calm test (825dcaa) left without a guard was closed here with no
				// test, and pw_016 (180x180 two levels) lost the walk from its starts to a rampart (35,82,L1) and 335 tiles round it.
				// VMAPGEN_JOIN_SCENERY_REACH=0 tests the first round only.
				if (sceneryFirst || process.env.VMAPGEN_JOIN_SCENERY_REACH !== '0') {
					// the tile it takes and at most one more (a nook it closes off) may go from a start's ground; more, and the step waits for a guard
					if (!reach0) reach0 = startsReach();
					walkOn[pick] = 0;
					const now = startsReach();
					walkOn[pick] = 1;
					if (now.some((n, k) => n < reach0[k] - 2)) continue;
					reach0 = now;
				}
				let st = singleTemplate(pl.biomeTerrain ? pl.biomeTerrain[zone[pick]] : 'dt', rng);
				if (!st || !st.tpl.mask || st.tpl.mask.length !== 1 || st.tpl.mask[0].length !== 1) st = singleTemplate('dt', rng);
				if (!st || !st.tpl.mask || st.tpl.mask.length !== 1 || st.tpl.mask[0].length !== 1) continue;
				pl.objects.push(objectEntry(st.type, pick % W, (pick / W) | 0, l, st.tpl, st.subtype || 'object'));
				footprintBlock(st.tpl, pick % W, (pick / W) | 0, l, W, H, blocked);
				hero = null;
				if (roads.has(pick)) roads.delete(pick);
				walkOn[pick] = 0;
				out.closed = (out.closed || 0) + 1;
			}
			todo = crossings();
		}
	}
	// a step left with road on a tile of it (the scenery above never takes a road tile): a guard stands on the road tile, a road crossing a zone line
	// being a doorway a guard stands in. No spacing or calm test: the road must stay in one piece, and a step open is a free walk along it (S277)
	if (process.env.VMAPGEN_JOIN_ROAD_GUARD !== '0' && todo.length) {
		for (const [a, b] of todo.slice()) {
			if (ring[a] || ring[b] || !walkOn[a] || !walkOn[b]) continue;
			const okTile = c => !(blocked[base + c] & OCCUPIED) && !(water && water[c]) && !door.has(c)
				&& ![-1, 0, 1].some(ey => [-1, 0, 1].some(ex => door.has(((c / W) | 0) * W + c % W + ey * W + ex)));
			// the 2-tile spacing first (the stock rule, the suite's "no stack beside another": the first build put the guard on the road tile with no spacing test and
			// made stacks beside each other): a free tile within one of the step whose ring covers it, off the road before on it; the road tile itself only when none
			// keeps the spacing. VMAPGEN_JOIN_ROAD_SPACING=0 is the first build.
			let g;
			if (process.env.VMAPGEN_JOIN_ROAD_SPACING !== '0') {
				const cands = [];
				for (const s of [a, b]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = (s % W) + dx, v = ((s / W) | 0) + dy;
					if (u < 1 || v < 1 || u >= W - 1 || v >= H - 1) continue;
					const c = v * W + u;
					if (cands.includes(c) || !okTile(c) || tightJ(c) || !footprintFits(OBJECT_TEMPLATES.randomMonster, u, v, l, W, H, blocked, true)) continue;
					cands.push(c);
				}
				g = cands.find(c => !roads.has(c));
				if (g === undefined) g = cands[0];
			}
			if (g === undefined) g = [a, b].find(c => roads.has(c) && okTile(c));
			if (g === undefined) continue;
			const gx = g % W, gy = (g / W) | 0;
			pl.objects.push(objectEntry('randomMonsterLevel3', gx, gy, l, OBJECT_TEMPLATES.randomMonster, 'object', monsterOptions(3, p, rng)));
			reserveCell(blocked, l, W, H, g);
			markApproach(OBJECT_TEMPLATES.randomMonster, gx, gy, l, W, H, blocked);
			markRing(gx, gy);
			walkOn[g] = 0;
			monAt[g] = 1;
			out.posted++;
			out.onRoad = (out.onRoad || 0) + 1;
			console.error(`[gen] level ${l}: zone join guard on a road tile at (${gx},${gy}), the step's road kept in one piece`);
		}
		todo = crossings();
	}
	out.left = todo.length;
	if (out.left && process.env.VMAPGEN_JOIN_TRACE) console.error(`[joins] level ${l}: left ${todo.slice(0, 6).map(([a, b]) => `(${a % W},${(a / W) | 0})z${zone[a]}-(${b % W},${(b / W) | 0})z${zone[b]}`).join(' ')}`);
	return out;
}

/**
 * A hole dug through a zone border to reach a shut start (openSealedByObjects, last resort) is a link between two zones the biome graph did not
 * make: it always gets a level 3 guard on the middle cell of the breach.
 * Returns the guards placed. K, 2026-10-10, 108x108 four players seed 670084743.
 */
function guardDugBorders(objects, l, W, H, blocked, zone, p, seed) {
	const cells = objects.dugBorders;
	objects.dugBorders = null;
	if (!cells || !cells.length || !zone) return 0;
	const rng = xorshift(((seed || 1) ^ 0x5bd1e995) >>> 0);
	let placed = 0;
	// a town's doorstep: no guard's ring covers it (guardsOffDoorsteps would move the guard off the hole and leave it open: seed 670084743, the hole
	// at (48,81) is the tile beside the doorstep of the necropolis at (46,80), the Opus Reviewer's R20)
	const door = townDoorCells(objects, l, W, H, blocked);
	const ringOnDoor = (x, y) => {
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (door.has((y + dy) * W + x + dx)) return true;
		return false;
	};
	for (const hole of cells) {
		const { mid, way } = typeof hole === 'number' ? { mid: hole, way: [hole] } : hole;
		// a hole dug through a border is a link the biome graph did not make: always guarded (the Opus Reviewer, 2026-10-10: seed 670084743's hole at
		// (48,81) rolled 0.799 against the share 0.7 and stood open)
		// the breach cell, else the dug way's other cells nearest it (each is on the only way through, and the first cell past its open end has the
		// way's last cell in its ring), else a free cell beside the breach; a spot whose ring covers a town's doorstep only when nothing else fits
		const at = Math.max(0, way.indexOf(mid));
		const order = way.map((c, i) => [Math.abs(i - at), c]).sort((a, b) => a[0] - b[0]).map(e => e[1]);
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) order.push(mid + dy * W + dx);
		let spot = -1, fallback = -1;
		for (const c of order) {
			const u = c % W, v = (c / W) | 0;
			if (u < 1 || v < 1 || u >= W - 1 || v >= H - 1) continue;
			if (Math.abs(u - mid % W) > 8 || Math.abs(v - ((mid / W) | 0)) > 8) continue;
			if (!footprintFits(OBJECT_TEMPLATES.randomMonster, u, v, l, W, H, blocked, true)) continue;
			if (!ringOnDoor(u, v)) { spot = c; break; }
			if (fallback < 0) fallback = c;
		}
		if (spot < 0) spot = fallback;
		if (spot < 0) continue;
		const e = objectEntry('randomMonsterLevel3', spot % W, (spot / W) | 0, l, OBJECT_TEMPLATES.randomMonster, 'object', monsterOptions(3, p, rng));
		objects.push(e);
		reserveCell(blocked, l, W, H, spot);
		markApproach(OBJECT_TEMPLATES.randomMonster, spot % W, (spot / W) | 0, l, W, H, blocked);
		placed++;
	}
	if (placed) console.error(`[gen] level ${l}: ${placed} guard(s) on the holes dug through zone borders`);
	return placed;
}

/**
 * The same idea as openSealedPockets, run on the finished structure.
 *
 * Opening the barrier SET is not enough, because a chokepoint guard or a
 * monolith goes in afterwards and can close a doorway the pass just opened. On
 * a 36x36 seed 29 that left a diagonal wall across the whole map with a player
 * on each side, and the barrier pass reported itself satisfied because it had
 * run before the wall was finished.
 *
 * Only the one-cell scenery is eligible. A guard or a portal is there for a
 * reason; a rock is not.
 */
function openSealedByObjects(objects, W, H, levelIndex, blocked, playerStarts, towns, links = [], water = null, seedAll = false, zoneOf = null, digBorders = false, opts = null) {
	const base = levelIndex * W * H;
	// Nothing standing on a zone border is taken out: a pocket opened through a border wall is a passage between zones
	// the template may never link. With wandering borders (biomes.js zone warp) this pass cut 2 to 7 such holes a map
	// on Coldshadow's Fantasy (2026-10-02). VMAPGEN_BORDER_KEEP=0 lets it take them as before.
	const keepBorder = zoneOf && process.env.VMAPGEN_BORDER_KEEP !== '0';
	const onBorder = c => {
		const x = c % W, y = (c / W) | 0, z = zoneOf[c];
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = zoneOf[ny * W + nx];
			if (n >= 0 && z >= 0 && n !== z) return true;
		}
		return false;
	};
	// Every subterranean gate of the level leads to the other level's network and back, so the zones that hold one are
	// joined to each other that way. Counting the level alone, this pass took scenery out of zone borders to join
	// zones the template only joins through the other level (Coldshadow's Fantasy; tools/mapsight zones found the
	// holes). VMAPGEN_LEVEL_LINKS=0 is the old count.
	if (process.env.VMAPGEN_LEVEL_LINKS !== '0') {
		// a monolith alone on this level in its channel has its pair on the other level: a way down like a gate
		const mono = new Map();
		for (const o of objects) if ((o.l || 0) === levelIndex && o.template && o.type === 'monolithTwoWay') mono.set(o.subtype, (mono.get(o.subtype) || 0) + 1);
		const gates = objects.filter(o => (o.l || 0) === levelIndex && o.template
			&& (/^subterraneanGate/.test(o.type) || (o.type === 'monolithTwoWay' && mono.get(o.subtype) === 1)));
		const around = o => { const out = []; for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) out.push(y * W + x); } return out; };
		if (gates.length > 1) { links = links.slice(); for (let k = 1; k < gates.length; k++) links.push([around(gates[0]), around(gates[k])]); }
	}
	// Eligible victims are scenery of any footprint. The one-cell-only
	// version could not open a mouth sealed by a mountain, which is what a
	// pocket wall is made of; a 36x36 seed 13 sealed a start behind one and
	// shipped an islanded player. Smallest footprint wins so the pass takes
	// out a shrub before it takes out a range.
	const isScenery = o => (o.l || 0) === levelIndex && o.template
		&& (DECOR_TYPES_SET.has(o.type)
			|| (Array.isArray(o.template.mask) && o.template.mask.length === 1
				&& o.template.mask[0] === 'B'));
	// When scenery alone cannot open a pocket, the last cells are held by
	// objects the fill has not placed yet: neutral towns, gates, choke
	// objects. A droppable fallback beats an islanded player - on 72x72 s5
	// a neutral town plus its apron held the only door out of green's
	// corner and the scenery pass removed 74 pieces without opening it.
	// Player towns, teleports and quest objects stay protected: losing any
	// of those breaks the map worse than the pocket does.
	// towns too: a neutral town was taken out to open a pocket, and the template zone lost one of its two towns
	// (Coldshadow's Fantasy, 4 of 8 seeds on 2026-10-02, VMAPGEN_DROP_TRACE: "pocket pass removed town")
	// one-way portals too (S189): one end taken out to open a pocket left the other leading nowhere, on 1 of 80 Classic maps
	const PROTECT = new Set(['subterraneanGate', 'monolithTwoWay', 'monolithOneWayEntrance', 'monolithOneWayExit', 'borderGuard',
		'questGuard', 'hero', 'randomHero', 'prison', 'boat', 'pandoraBox',
		'grail', 'keymasterTent', 'borderGate', 'town', 'randomTown']);
	// A start's own sawmill and ore pit stay too: the droppable stage peeled
	// them off the map edge to open pockets a few cells wide, and on 72x72
	// p4 s13 red lost both (nearest wood or ore mine then 36 steps off).
	let goldHere = -1;   // a level's last three gold mines stay too (S616, 2026-12-01: Classic mirrored 108x108 seed 3, this late sweep dropped the floor's level 1 gold mine as the smallest bridge: "level 1: 2 gold mines", mirror-levels.test.js; the floor is asked before and after the early sweep, not after this one)
		const goldCount = () => (goldHere < 0 ? (goldHere = objects.filter(g => (g.l || 0) === levelIndex && g.type === 'mine' && g.subtype === 'goldMine').length) : goldHere);
	// Once the level is filled a mine is given up only for a start, a town or a way (a gate, a monolith): the zone was given that mine, and a pile or
	// a bank behind it is worth less (S717-NOROOM). Set free by digToStarts and by digToDoors for such a door.
	let minesStay = !!(opts && opts.filled);
		const isDroppable = o => (o.l || 0) === levelIndex && o.template && !(o.type === 'mine' && (minesStay || (o.subtype === 'goldMine' && goldCount() <= 3)))
		&& !PROTECT.has(o.type)
		&& !(o.options && o.options.owner)
		&& !STARTER_MINES_PLACED.has(o);
	// A cell held only by objects a hero uses up (a guard he fights, a pile he
	// picks up) is ground he gets through, as the stranded sweep and
	// check_reach count it. Flooded as walls, every guard sealed what it
	// guards: a start behind its link's guard was "dug out" through the
	// scenery beside the guard, and after the fill a treasure nook got a
	// scenery piece removed from its wall, a back door around its guard.
	// One the hero can step into from every side, that is: the stranded sweep clears an object only from a side its visitableFrom
	// permits, and a prison (visitableFrom ---/+-+/+++, never from the row above) in the one gap into a piece of ground, reached
	// only from above, sealed that piece for the sweep while this flood walked through it. Coldshadow 144 two levels seed 6 with
	// each building keeping its look: prisons at (31,31) and (106,40), 28 objects dropped, a mine among them; the ground lay open
	// on the finished map because the sweep had taken the prisons too.
	const throughAnySide = o => REMOVABLE_TYPES.has(o.type) && allowedDirs(o.template || {}).length === 8;
	const wall = c => {
		if (!(blocked[base + c] & OCCUPIED)) return false;
		const own = cellObjs.get(c);
		return !own || !own.length || !own.every(throughAnySide);
	};
	const flood = seeds => {
		const seen = new Uint8Array(W * H);
		const stack = seeds.filter(c => !wall(c));
		for (const c of stack) seen[c] = 1;
		while (stack.length) {
			const c = stack.pop();
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (seen[n] || wall(n)) continue;
					seen[n] = 1; stack.push(n);
				}
		}
		return seen;
	};

	// Seed from the first player's town gate approach cells, the same place
	// the engine and check_reach seed reachability. A blob around the town
	// anchor swallows a sealed gate pocket whole - the pocket cell sits in
	// the seed set, the flood calls it main, and the wall around it is
	// never inspected. 36x36 seed 13 shipped a start reaching exactly one
	// tile that way.
	const gate = town => {
		const out = [];
		const own = new Set(blockingCells(town.template, town.x,
			town.y).map(([a, b]) => b * W + a));
		for (const [vx, vy] of visitableCells(town.template, town.x, town.y))
			for (const [dx, dy] of allowedDirs(town.template)) {
				const nx = vx + dx, ny = vy + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const c = ny * W + nx;
				if (!own.has(c)) out.push(c);
			}
		return out;
	};
	// Island maps (one-way boat links): every player's town, each on its own,
	// for the reason openSealedPockets gives
	const perStart = !!water && links.some(k => k[2]);
	const island = perStart ? landPieces8(water, W, H) : null;
	const ways = perStart ? links.filter(k => !k[2] || k[3] === 'boat') : links;
	let seeds = [];
	const firstTown = objects.find(o => (o.l || 0) === levelIndex
		&& o.options && o.options.owner);
	if (firstTown) seeds = gate(firstTown);
	// seedAll (a level below the surface): every start on it and every way in
	// counts as reached. Its starts may meet only through the surface (a
	// template's start zones below, each linked up to the centre), and seeded
	// from one, the pass dug and peeled at the other's whole zone as a pocket.
	if (seedAll) {
		for (const o of objects)
			if ((o.l || 0) === levelIndex && o.options && o.options.owner && o !== firstTown) seeds.push(...gate(o));
		for (const c of playerStarts || []) if (Number.isInteger(c)) seeds.push(c);
	}
	const first = (playerStarts || [])[0];
	// Underground callers hand over entrance approach cells (plain indexes),
	// not {x,y} starts - first.x on a number is NaN, and NaN seeds silently
	// flooded forever because a typed-array never stores seen[NaN].
	if (!seeds.length && typeof first === 'number')
		seeds = playerStarts.filter(c => Number.isInteger(c) && c >= 0 && c < W * H);
	if (!seeds.length && first && Number.isFinite(first.x))
		for (let dy = -4; dy <= 4; dy++)
			for (let dx = -4; dx <= 4; dx++) {
				const nx = first.x + dx, ny = first.y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				seeds.push(ny * W + nx);
			}
	seeds = seeds.filter(c => Number.isInteger(c) && c >= 0 && c < W * H);
	if (!seeds.length)
		for (let c = 0; c < W * H; c++)
			if (!(blocked[base + c] & OCCUPIED)) { seeds = [c]; break; }
	if (!seeds.length) return 0;

	// Two objects may legally own the same blocking cell - pack and weld
	// pieces overlap by design, matching the corpus's shared mask cells.
	// Freeing a victim's cell while a second object still claims it punches
	// a hole no object stands in: the floods then see through a wall the
	// map file keeps, which is exactly how 72x72 s5 shipped green sealed
	// behind a lake the pass believed it had opened. Count owners so a
	// shared cell stays blocked until its last owner goes.
	const ownerCount = new Map();
	const cellObjs = new Map();
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue;
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
			if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
			const c = fy * W + fx;
			ownerCount.set(c, (ownerCount.get(c) || 0) + 1);
			if (!cellObjs.has(c)) cellObjs.set(c, []);
			cellObjs.get(c).push(o);
		}
	}
	const removeAt = (i, cells) => {
		const gone = objects[i];
		if (process.env.VMAPGEN_DROP_TRACE && (process.env.VMAPGEN_DROP_TRACE === 'all' || !DECOR_TYPES_SET.has(gone.type)))
			console.error(`[drop] pocket pass removed ${gone.type} at (${gone.x},${gone.y})`);
		for (const c of cells) {
			const own = cellObjs.get(c);
			if (own) { const k = own.indexOf(gone); if (k >= 0) own.splice(k, 1); }
			const n = (ownerCount.get(c) || 0) - 1;
			if (n > 0) { ownerCount.set(c, n); continue; }
			ownerCount.delete(c);
			blocked[base + c] &= ~OCCUPIED;
		}
		objects.splice(i, 1);
		if (towns)
			for (let t = towns.length - 1; t >= 0; t--)
				if (towns[t].instanceName === gone.instanceName)
					towns.splice(t, 1);
	};
	const cellsOf = o => blockingCells(o.template, o.x, o.y)
		.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
		.map(([a, b]) => b * W + a);
	// pocket number -> the objects a hero uses from inside it and from nowhere outside: a building with its door on it, a pickup in it
	const pocketUsers = (outOf, main) => {
		const users = new Map();
		for (const o of objects) {
			if ((o.l || 0) !== levelIndex || !o.template || !o.template.mask || isScenery(o) || /^(monster|randomMonster)/.test(o.type)) continue;
			const at = new Set();
			let outside = false;
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
				for (const [dx, dy] of [...allowedDirs(o.template), [0, 0]]) {
					const nx = vx + dx, ny = vy + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					if (main[ny * W + nx]) outside = true;
					if (outOf[ny * W + nx] >= 0) at.add(outOf[ny * W + nx]);
				}
			if (!outside) for (const k of at) (users.get(k) || users.set(k, []).get(k)).push(o);
		}
		return users;
	};

	// A player's town left in a pocket opens first, along the cheapest
	// corridor from the reached ground to its gate: a scenery cell costs 1, a
	// cell other droppable objects hold costs 25, terrain and protected
	// objects never open. The pocket loop below removes at most 128 objects,
	// smallest first, and on a 216x216 map with the decor lever at 2 the
	// one-cell cracks used all 128 while tan's whole start stayed shut (fuzz
	// seed 23 case 12, 2026-09-25: tan reached 196 tiles).
	const gates = objects.filter(o => (o.l || 0) === levelIndex && o.options && o.options.owner)
		.map(gate).filter(g => g.length);
	let allowBorder = false;
	const cellCost = c => {
		if (!wall(c)) return 0;
		if (water && water[c]) return Infinity;
		if (keepBorder && !allowBorder && onBorder(c)) return Infinity;
		const own = cellObjs.get(c);
		if (!own || !own.length) return Infinity;
		let w = 0;
		for (const o of own) {
			if (isScenery(o)) w = Math.max(w, 1);
			else if (isDroppable(o)) w = Math.max(w, 25);
			else return Infinity;
		}
		return keepBorder && allowBorder && onBorder(c) ? w + 20 : w;
	};
	const digToStarts = () => {
		let dug = 0, opened = 0;
		const stay = minesStay;
		minesStay = false;
		const failed = new Set();
		for (let tries = 0; tries < 2 * gates.length + 2; tries++) {
			const main = followLinks(flood(seeds), ways, W, H, wall);
			const shut = gates.findIndex((g, i) => !failed.has(i) && !g.some(c => main[c]));
			if (shut < 0) break;
			if (process.env.VMAPGEN_DROP_TRACE) {
				const c0 = gates[shut][0], piece = flood(gates[shut]);
				const inPiece = objects.filter(o => (o.l || 0) === levelIndex && o.template && /^(subterraneanGate|monolithTwoWay)/.test(o.type)
					&& visitableCells(o.template, o.x, o.y).some(([vx, vy]) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = (vy + dy) * W + vx + dx; if (piece[k]) return true; } return false; }));
				let size = 0; for (let c = 0; c < W * H; c++) size += piece[c];
				console.error(`[drop] start at (${c0 % W},${(c0 / W) | 0}) level ${levelIndex} shut: its piece ${size} cells, ways out ${inPiece.map(o => `${o.type}(${o.x},${o.y})`).join(' ') || 'none'}; ${ways.length} links`);
			}
			const target = new Set(gates[shut]);
			// the way to the shut start: along scenery and droppable objects, never over a zone border; when no such way exists a start walled in by
			// the borders is dug out through them as the last resort (a pile of border wall, 20 a piece), as a start shut away is worse than a
			// hole in a wall (K, 2026-10-10, 108x108 four players seed 670084743 with Biome connections 0.35: red and tan in one walkable piece, blue and
			// green in another, the fill gave the whole blue and green side everything and red's side nothing). VMAPGEN_DIG_BORDER=0 off.
			let dist, from, hit = -1, usedBorder = false;
			for (const throughBorder of [false, true]) {
				if (throughBorder && (!keepBorder || !digBorders || process.env.VMAPGEN_DIG_BORDER === '0')) break;
				allowBorder = throughBorder;
				dist = new Float64Array(W * H).fill(Infinity);
				from = new Int32Array(W * H).fill(-1);
				const heap = [];
				const push = (d, c) => {
					heap.push([d, c]);
					for (let i = heap.length - 1; i > 0;) {
						const p = (i - 1) >> 1;
						if (heap[p][0] <= heap[i][0]) break;
						[heap[p], heap[i]] = [heap[i], heap[p]]; i = p;
					}
				};
				const pop = () => {
					const top = heap[0], last = heap.pop();
					if (heap.length) {
						heap[0] = last;
						for (let i = 0; ;) {
							const a = 2 * i + 1, b = a + 1;
							let m = i;
							if (a < heap.length && heap[a][0] < heap[m][0]) m = a;
							if (b < heap.length && heap[b][0] < heap[m][0]) m = b;
							if (m === i) break;
							[heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
						}
					}
					return top;
				};
				for (let c = 0; c < W * H; c++) if (main[c]) { dist[c] = 0; push(0, c); }
				hit = -1;
				while (heap.length) {
					const [d, c] = pop();
					if (d > dist[c]) continue;
					if (target.has(c)) { hit = c; break; }
					const x = c % W, y = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++)
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const nx = x + dx, ny = y + dy;
							if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
							const n = ny * W + nx;
							const w = cellCost(n);
							if (w === Infinity || d + w >= dist[n]) continue;
							dist[n] = d + w; from[n] = c; push(d + w, n);
						}
				}
				allowBorder = false;
				if (hit >= 0) { usedBorder = throughBorder; if (throughBorder) console.error(`[gen] level ${levelIndex}: a start shut in by zone borders is dug out through them`); break; }
			}
			if (hit < 0) { failed.add(shut); continue; }
			const victims = new Set();
			// the cells of the breach on a zone border: a guard stands in the middle one (placeBreachGuards, below the caller)
			if (usedBorder) {
				const bc = [];
				for (let c = hit; c >= 0 && !main[c]; c = from[c]) if (wall(c) && onBorder(c)) bc.push(c);
				// with the whole dug way and the first cell past it on the open side: the guard's other spots (guardDugBorders)
				const path = [];
				let c = hit;
				for (; c >= 0 && !main[c]; c = from[c]) path.push(c);
				if (c >= 0) path.push(c);
				const dugAt = path.map((q, i) => wall(q) ? i : -1).filter(i => i >= 0);
				const way = dugAt.length ? path.slice(Math.max(0, dugAt[0] - 1), dugAt[dugAt.length - 1] + 2) : [];
				if (bc.length) (objects.dugBorders = objects.dugBorders || []).push({ mid: bc[(bc.length / 2) | 0], way });
			}
			for (let c = hit; c >= 0 && !main[c]; c = from[c])
				if (wall(c))
					for (const o of cellObjs.get(c) || []) victims.add(o);
			for (const o of victims) {
				const i = objects.indexOf(o);
				if (i >= 0) { removeAt(i, cellsOf(o)); dug++; }
			}
			opened++;
		}
		minesStay = stay;
		if (dug)
			console.error(`[gen] level ${levelIndex}: dug ${opened} sealed start(s) out, `
				+ `${dug} object(s) removed`);
		return dug;
	};

	// An object whose door the pocket rounds left shut gets one corridor dug to it, along the cheapest way from the reached ground
	// (cellCost: scenery 1, droppable objects 25, terrain, zone borders and protected objects never), as digToStarts does for a start.
	// The rounds below stop at 128 and peel smallest first, and most pockets they open are gaps inside a scenery cluster that hold
	// nothing; what they left shut was dropped as unreachable after the fill. Coldshadow 144 two levels seed 22, 0.3.33: both level-0
	// passes used all 128 and 67 objects went, 5 mines and 10 banks among them, each mine's one open door tile a pocket of its own
	// (sulfurDune (14,27): 13,28 open, 12,28 and 14,28 scenery). Running the rounds until no pocket was left took 971 and 3,714 pieces
	// and left the level bare. When the rounds end with no pocket left, or only pockets no corridor reaches, this finds nothing to dig.
	// Monsters are left out: a stack in a pocket guards nothing a hero needs. Each object is tried once, so the loop ends.
	const digToDoors = () => {
		let dug = 0, opened = 0;
		const tried = new Set();
		for (;;) {
			const main = followLinks(flood(seeds), ways, W, H, wall);
			let who = null, target = null, whoCells = null;
			for (const o of objects) {
				if ((o.l || 0) !== levelIndex || !o.template || !o.template.mask || tried.has(o) || isScenery(o)
						|| /^(monster|randomMonster)/.test(o.type)) continue;
				const own = new Set(cellsOf(o));
				const appr = [];
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
					for (const [dx, dy] of allowedDirs(o.template)) {
						const nx = vx + dx, ny = vy + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const c = ny * W + nx;
						if (!own.has(c)) appr.push(c);
					}
				if (!appr.length || appr.some(c => main[c])) continue;
				who = o; target = new Set(appr); whoCells = own; break;
			}
			if (!who) break;
			tried.add(who);
			minesStay = !!(opts && opts.filled) && !PROTECT.has(who.type);
			const dist = new Float64Array(W * H).fill(Infinity);
			const from = new Int32Array(W * H).fill(-1);
			const heap = [];
			const push = (d, c) => {
				heap.push([d, c]);
				for (let i = heap.length - 1; i > 0;) {
					const p = (i - 1) >> 1;
					if (heap[p][0] <= heap[i][0]) break;
					[heap[p], heap[i]] = [heap[i], heap[p]]; i = p;
				}
			};
			const pop = () => {
				const top = heap[0], last = heap.pop();
				if (heap.length) {
					heap[0] = last;
					for (let i = 0; ;) {
						const a = 2 * i + 1, b = a + 1;
						let m = i;
						if (a < heap.length && heap[a][0] < heap[m][0]) m = a;
						if (b < heap.length && heap[b][0] < heap[m][0]) m = b;
						if (m === i) break;
						[heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
					}
				}
				return top;
			};
			for (let c = 0; c < W * H; c++) if (main[c]) { dist[c] = 0; push(0, c); }
			let hit = -1;
			while (heap.length) {
				const [d, c] = pop();
				if (d > dist[c]) continue;
				if (target.has(c)) { hit = c; break; }
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (whoCells.has(n)) continue;   // never through the object itself
						const w = cellCost(n);
						if (w === Infinity || d + w >= dist[n]) continue;
						dist[n] = d + w; from[n] = c; push(d + w, n);
					}
			}
			if (hit < 0) continue;
			const victims = new Set();
			for (let c = hit; c >= 0 && !main[c]; c = from[c])
				if (wall(c))
					for (const o of cellObjs.get(c) || []) if (o !== who) victims.add(o);
			for (const o of victims) {
				const i = objects.indexOf(o);
				if (i >= 0) { removeAt(i, cellsOf(o)); dug++; }
			}
			if (process.env.VMAPGEN_DROP_TRACE)
				console.error(`[drop] door dug to ${who.type} at (${who.x},${who.y}) level ${levelIndex}: ${victims.size} object(s) removed`);
			opened++;
		}
		minesStay = !!(opts && opts.filled);
		if (dug)
			console.error(`[gen] level ${levelIndex}: dug ${opened} shut door(s) out, ${dug} object(s) removed`);
		return dug;
	};

	// On the Mediterranean (opts.seaShores) the shores of a sea a boat or shipyard is on are reached, a hero sails there: the far half of the
	// land ring, which only a boat reaches, read as a pocket from each start, and the pass peeled up to 128 scenery pieces a sweep and then
	// deleted what was droppable (the lead, 2026-10-15 15:32: on med_108_s7 12 creature banks, 9 shrines, 4 mines and the 4 start
	// shipyards). Island maps keep their own rule, other islands left alone. VMAPGEN_SEAL_SEA=0 off.
	const shoreSeeds = [];
	if (water && opts && opts.seaShores && process.env.VMAPGEN_SEAL_SEA !== '0') {
		const ships = objects.filter(o => (o.l || 0) === levelIndex && o.template && /^(boat|shipyard)$/.test(o.type));
		const body = new Int32Array(W * H).fill(-1);
		let nb = 0;
		if (ships.length) for (let c0 = 0; c0 < W * H; c0++) {
			if (!water[c0] || body[c0] >= 0) continue;
			const q = [c0]; body[c0] = nb;
			while (q.length) {
				const c = q.pop(), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy, k = v * W + u;
					if (u >= 0 && v >= 0 && u < W && v < H && water[k] && body[k] < 0) { body[k] = nb; q.push(k); }
				}
			}
			nb++;
		}
		const sail = new Set();
		for (const o of ships) for (const [bx, by] of blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y)))
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = bx + dx, v = by + dy;
				if (u >= 0 && v >= 0 && u < W && v < H && body[v * W + u] >= 0) sail.add(body[v * W + u]);
			}
		if (sail.size)
			for (let c = 0; c < W * H; c++) {
				if (water[c]) continue;
				const x = c % W, y = (c / W) | 0;
				let shore = false;
				for (let dy = -1; dy <= 1 && !shore; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u >= 0 && v >= 0 && u < W && v < H && sail.has(body[v * W + u])) { shore = true; break; }
				}
				if (shore) shoreSeeds.push(c);
			}
	}
	const seedSets = perStart
		? objects.filter(o => (o.l || 0) === levelIndex && o.options && o.options.owner)
			.map(gate).filter(s => s.length)
		: [seeds];
	if (shoreSeeds.length) for (const ss of seedSets) ss.push(...shoreSeeds);
	let removed = 0;
	for (const setSeeds of seedSets) {
		seeds = setSeeds;
		removed += digToStarts();
		let stage = 0;
		for (let round = 0; round < 128; round++) {
			const main = followLinks(flood(seeds), ways, W, H, wall);
			// only pockets on land this start can walk to: another island is
			// reached by boat or not at all, and peeling it would gain nothing
			let touched = null;
			if (island) {
				touched = new Set();
				for (let c = 0; c < W * H; c++) if (main[c] && island[c] >= 0) touched.add(island[c]);
			}
			// Every unreachable pocket, not just the first: the first may be a
			// crack sealed by terrain with no scenery to remove, and breaking on
			// it skips the pocket a whole player is sitting in (64x64 s42).
			// label each pocket once so a pocket with no legal victim does not
			// stop the others being tried
			// one labelling walk over the level; a full flood and scan per
			// pocket cost W*H each, hundreds of times a round on a big map
			const outOf = new Int32Array(W * H).fill(-1);
			let pockets = 0;
			const q = [];
			for (let c = 0; c < W * H; c++) {
				if (wall(c) || main[c] || outOf[c] >= 0)
					continue;
				if (touched && !touched.has(island[c])) continue;
				outOf[c] = pockets; q.push(c);
				while (q.length) {
					const k = q.pop(), x = k % W, y = (k / W) | 0;
					for (let dy = -1; dy <= 1; dy++)
						for (let dx = -1; dx <= 1; dx++) {
							if (!dx && !dy) continue;
							const nx = x + dx, ny = y + dy;
							if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
							const n = ny * W + nx;
							if (outOf[n] >= 0 || wall(n)) continue;
							outOf[n] = pockets; q.push(n);
						}
				}
				pockets++;
			}
			if (!pockets) break;
			const eligible = stage === 0 ? isScenery : isDroppable;
			// A building is given up only for ground that has something on it a hero uses. The droppable stage took the smallest building beside any
			// pocket, a few bare tiles behind a mine too, and a start lost its sulfur dune and an ore pit for nothing (Coldshadow 108 two levels
			// seed 2, S717-NOROOM; 2 to 5 starts in a hundred were short of a mine). A pocket's own use: a door or a pickup in it, a guard is none.
			// Before the fill (opts.filled not set) every pocket is bare and is opened as it was, or the fill has no ground there.
			const usedBy = stage === 0 || !opts || !opts.filled ? null : pocketUsers(outOf, main);
			let victim = -1, victimCells = null, victimSize = 1e9;
			let peel = -1, peelCells = null, peelSize = 1e9;
			for (let i = 0; i < objects.length; i++) {
				const o = objects[i];
				// a guard or a pile seals nothing (wall above): taking it opens nothing
				if (!eligible(o) || REMOVABLE_TYPES.has(o.type)) continue;
				const cells = blockingCells(o.template, o.x, o.y)
					.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
					.map(([a, b]) => b * W + a);
				if (!cells.length
						|| !cells.every(c => blocked[base + c] & OCCUPIED))
					continue;
				if (keepBorder && cells.some(onBorder)) continue;
				let touchesMain = false, pocket = -1;
				// a building whose own door alone is in the pocket is no reason to take that building: digToDoors opens the way to it
				const forUse = n => !usedBy || isScenery(o) || (usedBy.get(n) || []).some(u => u !== o);
				for (const c of cells) {
					const cx0 = c % W, cy0 = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						const nx = cx0 + dx, ny = cy0 + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (main[n]) touchesMain = true;
						if (outOf[n] >= 0 && forUse(outOf[n])) pocket = outOf[n];
					}
				}
				if (touchesMain && pocket >= 0 && cells.length < victimSize) {
					victim = i; victimCells = cells; victimSize = cells.length;
				} else if (pocket >= 0 && cells.length < peelSize) {
					// A wall thicker than one object has no single bridge:
					// peel the pocket's inner face, smallest first, until a
					// bridge object is exposed at the thinnest crossing.
					peel = i; peelCells = cells; peelSize = cells.length;
				}
			}
			if (victim < 0) { victim = peel; victimCells = peelCells; }
			if (victim < 0 && stage === 0) { stage = 1; round--; continue; }
			if (victim < 0) break;    // every pocket sealed by protected structure
			removeAt(victim, victimCells);
			removed++;
		}
		removed += digToDoors();
	}
	return removed;
}

/**
 * A carved level's doorway: the cells of its two zones around the cell its
 * guard takes (placeChokeGuards: the hole's middle cell). A doorway's hole
 * runs up to three cells either side of its pivot along a jagged zone line,
 * and carving all of it, with the ground beside, opened a passage wider than
 * the guard's reach: on [HotA] Nostalgia 144x2 the starts met below ground
 * around their link guards. Held to the guard's own eight neighbours, every
 * way through is a fight.
 */
function doorCells(o, zone, W, H) {
	const mid = o.hole[(o.hole.length / 2) | 0];
	const mx = mid % W, my = (mid / W) | 0, out = [];
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) {
			const x = mx + dx, y = my + dy;
			if (x < 0 || y < 0 || x >= W || y >= H) continue;
			const c = y * W + x;
			if (zone[c] === o.a || zone[c] === o.b) out.push(c);
		}
	return out;
}

/**
 * True when opening cell c puts no open ground of another zone beside it
 * (heroes move 8-way), but where both are a doorway's cells.
 */
function zoneLineSafe(open, zone, W, H, c, doorCell = null) {
	const x = c % W, y = (c / W) | 0, z = zone[c];
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = ny * W + nx;
			if (open[n] && zone[n] !== z && !(doorCell && doorCell[n] && doorCell[c])) return false;
		}
	return true;
}

/**
 * Cut a tunnel inside zone z from the cells `from` to the first cell `goal`
 * accepts, `radius` wide, along the cheapest route over a noise field so it
 * wanders. Only cells zoneLineSafe allows open. Returns false when no route
 * exists.
 */
function tunnelInZone(open, zone, W, H, from, z, radius, noise, doorCell, goal) {
	const N = W * H;
	const passable = c => zone[c] === z && (open[c] || zoneLineSafe(open, zone, W, H, c, doorCell));
	const dist = new Float64Array(N).fill(Infinity);
	const prev = new Int32Array(N).fill(-1);
	const heap = [];
	const push = (d, c) => {
		heap.push([d, c]);
		for (let i = heap.length - 1; i > 0;) {
			const q = (i - 1) >> 1;
			if (heap[q][0] <= heap[i][0]) break;
			[heap[q], heap[i]] = [heap[i], heap[q]]; i = q;
		}
	};
	const pop = () => {
		const top = heap[0], last = heap.pop();
		if (heap.length) {
			heap[0] = last;
			for (let i = 0; ;) {
				const a = 2 * i + 1, b = a + 1;
				let m = i;
				if (a < heap.length && heap[a][0] < heap[m][0]) m = a;
				if (b < heap.length && heap[b][0] < heap[m][0]) m = b;
				if (m === i) break;
				[heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
			}
		}
		return top;
	};
	for (const c of from) if (c >= 0 && c < N && zone[c] === z) { dist[c] = 0; push(0, c); }
	let hit = -1;
	while (heap.length) {
		const [d, c] = pop();
		if (d > dist[c]) continue;
		if (goal(c)) { hit = c; break; }
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = ny * W + nx;
			if (!passable(n)) continue;
			const nd = d + noise[n];
			if (nd < dist[n]) { dist[n] = nd; prev[n] = c; push(nd, n); }
		}
	}
	if (hit < 0) return false;
	const r2 = radius * radius, rr = Math.ceil(radius);
	for (let c = hit; c >= 0; c = prev[c]) {
		if (!open[c] && zoneLineSafe(open, zone, W, H, c, doorCell)) open[c] = 1;
		const cx = c % W, cy = (c / W) | 0;
		for (let y = Math.max(0, cy - rr); y <= Math.min(H - 1, cy + rr); y++)
			for (let x = Math.max(0, cx - rr); x <= Math.min(W - 1, cx + rr); x++) {
				const k = y * W + x;
				if ((x - cx) ** 2 + (y - cy) ** 2 > r2 || open[k] || zone[k] !== z) continue;
				if (zoneLineSafe(open, zone, W, H, k, doorCell)) open[k] = 1;
			}
	}
	return true;
}

/**
 * Which cells of an underground level are open ground rather than solid rock.
 *
 * The underground was generated by exactly the same code as the surface, so it
 * came out as a second open landscape with a roof on it. A real Heroes 3
 * underground is mostly solid rock with chambers cut into it and tunnels
 * between them, which is how VCMI's own generator builds one: its RockFiller
 * paints rock over everything outside the carved zones.
 *
 * A chamber per zone at the ground nearest its centre, sized from its area,
 * and for every link that is a path, a tunnel from each side's chamber to the
 * link's doorway (`doors`: carveBoundaries' openings; doorCells). Everywhere
 * else a zone line stays rock: no cell opens beside another
 * zone's open ground (zoneLineSafe). The tunnels used to run chamber to chamber
 * in a line, across whatever zones lay between, and the cave grew over zone
 * lines, so neighbouring zones met at many points and a link's guard, standing
 * in one of them, guarded nothing (Golems Aplenty 72, two levels: three starts
 * walked to each other below ground unopposed). Without `doors` the old carve
 * runs. The biome graph is guaranteed connected by ensureConnected, so the
 * tunnels inherit that.
 *
 * Returns a Uint8Array flag per cell, 1 for open (and `open.tunnelsFailed`,
 * the doorway sides no route reached).
 */
function carveUnderground(W, H, zone, seeds, edges, connections, p, rng, doors = null) {
	// a network of curved tunnels, the default since 2026-10-01 (splinecave.js); VMAPGEN_CAVE=chambers is the old
	// chamber-and-growth carve below
	if (process.env.VMAPGEN_CAVE !== 'chambers')
		return require('./splinecave').carveSplines(W, H, zone, seeds, edges, connections, p, rng, doors, { doorCells, zoneLineSafe });
	const open = new Uint8Array(W * H);
	const area = new Array(seeds.length).fill(0);
	for (const z of zone) area[z]++;

	// `subterraneanNarrow` has sat in BIOME_DEFAULTS since the start read by
	// nothing at all. It means what it says here: how much of the underground
	// is tunnel rather than chamber. 0 gives caverns, 1 gives corridors.
	const narrow = Math.max(0, Math.min(1, p.subterraneanNarrow));
	const doorCell = doors ? new Uint8Array(W * H) : null;
	if (doors)
		for (const o of doors)
			if (o.kind !== 'portal' && o.hole.length) for (const c of doorCells(o, zone, W, H)) doorCell[c] = 1;
	// with doorways, a disc opens only its own zone's cells, and only where no
	// other zone's open ground lies beside them
	const disc = (cx, cy, r, z = -1) => {
		const r2 = r * r;
		for (let y = Math.max(0, cy - r | 0); y <= Math.min(H - 1, cy + r); y++)
			for (let x = Math.max(0, cx - r | 0); x <= Math.min(W - 1, cx + r); x++) {
				const dx = x - cx, dy = y - cy;
				if (dx * dx + dy * dy > r2) continue;
				const c = y * W + x;
				if (doors && (zone[c] !== z || !zoneLineSafe(open, zone, W, H, c, doorCell))) continue;
				open[c] = 1;
			}
	};

	// Chambers sit at each biome's CENTROID, not at its seed. A seed can land
	// anywhere inside its region, including against a neighbour, and three
	// seeds that happen to cluster produce one blob instead of three chambers:
	// the first 36x36 cave came out as a single lobe covering a third of the
	// level with nothing anywhere else. Voronoi regions tile the map, so their
	// centroids are spread by construction. (A zone bent round a neighbour can
	// have its centroid outside it; with doorways the chamber sits on the
	// zone's own cell nearest the centroid.)
	const cx = new Float64Array(seeds.length), cy = new Float64Array(seeds.length);
	for (let c = 0; c < W * H; c++) { cx[zone[c]] += c % W; cy[zone[c]] += (c / W) | 0; }
	const centre = [];
	for (let i = 0; i < seeds.length; i++)
		centre.push(area[i]
			? { x: Math.round(cx[i] / area[i]), y: Math.round(cy[i] / area[i]) }
			: { x: seeds[i].x, y: seeds[i].y });
	const anchor = centre.map(() => -1);
	if (doors) {
		const bestD = centre.map(() => Infinity);
		for (let c = 0; c < W * H; c++) {
			const i = zone[c], d = (c % W - centre[i].x) ** 2 + (((c / W) | 0) - centre[i].y) ** 2;
			if (d < bestD[i]) { bestD[i] = d; anchor[i] = c; }
		}
		// a start's chamber opens round its own cell, where its town stands
		// (the free layout's starts stay on their cell; a template's move to
		// their zone's centre, which is where this puts the chamber anyway)
		seeds.forEach((sd, i) => { if (sd.player && zone[sd.y * W + sd.x] === i) anchor[i] = sd.y * W + sd.x; });
		anchor.forEach((c, i) => { if (c >= 0) centre[i] = { x: c % W, y: (c / W) | 0 }; });
	}

	for (let i = 0; i < seeds.length; i++) {
		// a chamber holding a share of its biome's ground, with a little jitter
		// so they are not all the same circle; a start's holds half its zone, the
		// open share a start has on the surface, or a start below began in a
		// closet beside the surface starts' fields (free layout 72x72 s3: 137
		// tiles against 1,352)
		const want = area[i] * (seeds[i] && seeds[i].player ? 0.5 : (1 - narrow) * 0.5);
		const r = Math.max(2, Math.sqrt(want / Math.PI) * (0.85 + rng() * 0.3));
		disc(centre[i].x, centre[i].y, r, i);
		if (doors && anchor[i] >= 0 && !open[anchor[i]] && zoneLineSafe(open, zone, W, H, anchor[i], doorCell))
			open[anchor[i]] = 1;
	}

	const width = 1 + Math.round((1 - narrow) * 2);
	let tunnelsFailed = 0;
	if (doors) {
		// each path link's doorway, open, and a tunnel from each side of it to
		// that side's chamber; the noise makes the tunnels wander
		const noise = new Float64Array(W * H);
		for (let c = 0; c < W * H; c++) noise[c] = 1 + rng() * 2;
		for (const o of doors) {
			if (o.kind === 'portal' || !o.hole.length) continue;
			const door = doorCells(o, zone, W, H);
			for (const c of door) open[c] = 1;
			for (const z of [o.a, o.b]) {
				const from = door.filter(c => zone[c] === z);
				// to the zone's open ground: its chamber, or a tunnel already
				// run to it
				if (!tunnelInZone(open, zone, W, H, from, z, width / 2 + 0.4, noise, doorCell,
					c => (open[c] && !doorCell[c]) || c === anchor[z]))
					tunnelsFailed++;
			}
		}
	} else {
		// tunnels: a wandering line from seed to seed along every open border
		for (const e of edges) {
			if (connections.get(e.a * 100000 + e.b) === 'blocked') continue;
			const A = centre[e.a], B = centre[e.b];
			let x = A.x, y = A.y;
			for (let step = 0; step < (W + H) * 2; step++) {
				disc(x, y, width / 2 + 0.4);
				if (x === B.x && y === B.y) break;
				// step toward the target, with an occasional sideways wobble so the
				// tunnel is not a ruler-straight line
				if (rng() < 0.2) {
					if (rng() < 0.5) x += (rng() < 0.5 ? 1 : -1);
					else y += (rng() < 0.5 ? 1 : -1);
				} else if (Math.abs(B.x - x) > Math.abs(B.y - y)) {
					x += Math.sign(B.x - x);
				} else if (B.y !== y) {
					y += Math.sign(B.y - y);
				} else {
					x += Math.sign(B.x - x);
				}
				x = Math.max(0, Math.min(W - 1, x));
				y = Math.max(0, Math.min(H - 1, y));
			}
		}
	}

	// Chambers and tunnels alone leave roughly a quarter of the level walkable,
	// against 56.8% across the corpus's 32 two-level maps. That shortfall is
	// what makes our undergrounds read as a warren: on a 96x96 level we put 456
	// blocked cells of terrain feature against about 3900 on a real one, not
	// because the decor pass is weak but because there is no floor to put it on.
	//
	// Grow the cave outward instead of inflating every chamber into a bigger
	// circle. Dilation only ever opens a cell that already touches open ground,
	// so a connected cave stays connected and the gates keep the area they open
	// into. Following the existing outline also keeps the walls ragged, where a
	// larger radius would just give rounder rooms.
	//
	// The skip roll is what keeps an edge from advancing as one smooth front:
	// a cell left closed this round is usually taken the next, so the boundary
	// frays the way a cave wall does.
	const target = Math.max(0, Math.min(1, p.subterraneanOpen));
	const wanted = target * W * H;
	let openCount = 0;
	for (let c = 0; c < W * H; c++) if (open[c]) openCount++;
	// bounded: a cave that cannot reach the target (a tiny level, or a target
	// of 1) stops at the cap rather than looping
	for (let round = 0; round < 24 && openCount < wanted; round++) {
		const edge = [];
		for (let y = 0; y < H; y++)
			for (let x = 0; x < W; x++) {
				const c = y * W + x;
				if (open[c]) continue;
				if ((x > 0 && open[c - 1]) || (x < W - 1 && open[c + 1])
						|| (y > 0 && open[c - W]) || (y < H - 1 && open[c + W]))
					edge.push(c);
			}
		if (!edge.length) break;
		let grew = 0;
		for (const c of edge) {
			if (openCount + grew >= wanted) break;
			if (rng() < 0.25) continue;
			// the cave grows up to a zone line, not over it
			if (doors && !zoneLineSafe(open, zone, W, H, c, doorCell)) continue;
			open[c] = 1; grew++;
		}
		if (!grew) break;
		openCount += grew;
	}
	open.tunnelsFailed = tunnelsFailed;
	return open;
}

/**
 * Plan one level. Returns {
 *   zone, classes, biomeTerrain, barriers(Set), roadCells(Set),
 *   objects:[...], openings, guards
 * }
 */
/**
 * Layout figures for analysis (the water compatibility matrix reads them
 * through VMAPGEN_PLAN_ONLY): the ground each zone ended up with, the
 * template's own size weights and types, and the links the layout could not
 * draw as a shared border.
 */
function layoutStats(zone, seeds, tplZones, tplConns, unfulfilled, forced, W, H, water, openMask, landCells) {
	const zoneLand = new Array(seeds.length).fill(0);
	for (let c = 0; c < W * H; c++)
		if (water ? !water[c] : (!openMask || openMask[c])) zoneLand[zone[c]]++;
	return { zoneLand, landCells, forcedLinks: forced,
		sizes: tplZones ? tplZones.map(z => z.size || 10) : null,
		types: tplZones ? tplZones.map(z => z.type) : null,
		links: tplConns.filter(isLandLink).length, unfulfilled: unfulfilled.length };
}

/**
 * For each zone of level l, the mean seed of the zones it links to on levels
 * already laid out, and of the starts pinned on levels still to come (null for
 * a zone with no such link): where the layout pulls it, so a link between
 * levels has ground both zones share. A start's zone is laid round its own
 * town whatever its partners do, so a zone linked to a start below has to come
 * to it: with half of [HotA] Nostalgia's starts below (template.js
 * assignLevels), 2 of its 14 gate sites found the start's zone under them and
 * 4 links made gate pairs where the corpus has 10 or 11.
 */
function crossLevelAnchors(zonePlan, plans, l, starts = null, W = 0, H = 0) {
	const n = (zonePlan.perLevel[l] || []).length;
	const sum = Array.from({ length: n }, () => ({ x: 0, y: 0, k: 0 }));
	for (const c of zonePlan.connections || []) {
		if (!c.aRef || !c.bRef || c.aRef.l === c.bRef.l) continue;
		const [here, there] = c.aRef.l === l ? [c.aRef, c.bRef] : c.bRef.l === l ? [c.bRef, c.aRef] : [null, null];
		if (!here || here.i >= n) continue;
		const s = there.l < l ? plans[there.l] && plans[there.l].seeds && plans[there.l].seeds[there.i]
			: pinnedStartSeed(zonePlan, there, starts, W, H);
		if (!s) continue;
		sum[here.i].x += s.x; sum[here.i].y += s.y; sum[here.i].k++;
	}
	return sum.map(a => (a.k ? { x: a.x / a.k, y: a.y / a.k, k: a.k } : null));
}

/**
 * Where the zone of a start pinned on its level will have its seed, before
 * that level is laid out: the town's cell moved toward the map's middle by
 * half the zone's radius, as layoutZoneSeeds moves it (startInset 0.5). Null
 * for any zone that is not a start on that level.
 */
function pinnedStartSeed(zonePlan, ref, starts, W, H) {
	const zones = (zonePlan.perLevel || [])[ref.l] || [];
	const z = zones[ref.i];
	if (!z || (z.type !== 'playerStart' && z.type !== 'cpuStart') || !z.owner || !W) return null;
	const st = startOfOwner(starts, z.owner);
	if (!st || (st.l || 0) !== ref.l) return null;
	const mass = zones.reduce((a, q) => a + (q.size || 10) ** 2, 0);
	const radius = Math.max(2, (z.size || 10) * Math.sqrt((W * H) / (mass * Math.PI)));
	const dx = W / 2 - st.x, dy = H / 2 - st.y, d = Math.hypot(dx, dy);
	if (!d) return { x: st.x, y: st.y };
	const step = Math.min(0.5 * radius, d / 2);
	return { x: st.x + dx / d * step, y: st.y + dy / d * step };
}

/**
 * The cheapest way the template itself gives between two zones: over every
 * link that can be walked (not fictive or repulsive; a wide one costs
 * nothing), the path whose strongest guard is the weakest, and that guard.
 * Returns (la, a, lb, b) => strength, Infinity when no path joins them.
 */
function templateBottleneck(zonePlan) {
	const adj = new Map();
	const key = (l, i) => `${l}:${i}`;
	for (const c of zonePlan.connections || []) {
		if (!c.aRef || !c.bRef || c.type === 'fictive' || c.type === 'repulsive') continue;
		const w = c.type === 'wide' ? 0 : Number(c.guard) || 0;
		const a = key(c.aRef.l, c.aRef.i), b = key(c.bRef.l, c.bRef.i);
		if (!adj.has(a)) adj.set(a, []);
		if (!adj.has(b)) adj.set(b, []);
		adj.get(a).push([b, w]); adj.get(b).push([a, w]);
	}
	const memo = new Map();
	const from = src => {
		if (memo.has(src)) return memo.get(src);
		const best = new Map([[src, 0]]);
		const done = new Set();
		for (;;) {
			let u = null, bu = Infinity;
			for (const [k, v] of best) if (!done.has(k) && v < bu) { u = k; bu = v; }
			if (u === null) break;
			done.add(u);
			for (const [v, w] of adj.get(u) || []) {
				const m = Math.max(bu, w);
				if (m < (best.has(v) ? best.get(v) : Infinity)) best.set(v, m);
			}
		}
		memo.set(src, best);
		return best;
	};
	return (la, a, lb, b) => {
		const d = from(key(la, a)).get(key(lb, b));
		return d === undefined ? Infinity : d;
	};
}

/**
 * The template links between level l and a level below it, each with the
 * zones at both ends and its index in the plan's connection list (the key a
 * held gate site is found by on both levels).
 */
function crossLinks(zonePlan, l) {
	const out = [];
	(zonePlan.connections || []).forEach((c, k) => {
		if (!c.aRef || !c.bRef || c.aRef.l === c.bRef.l) return;
		const [lo, hi] = c.aRef.l < c.bRef.l ? [c.aRef, c.bRef] : [c.bRef, c.aRef];
		if (lo.l === l || hi.l === l) out.push({ k, lo, hi });
	});
	return out;
}

/** A subterranean gate's ground held: the footprint OCCUPIED, the cells before it RESERVED. */
/**
 * Whether walling `walls` (cells of level l) leaves two free tiles beside them, side-to-side connected before within a window 8 tiles round
 * the walls, connected afterwards only through a corner (eight ways, not four): a hero and a road then pass on a diagonal, which the game draws
 * as two road ends (pw_079_108p6ut, the gate at (88,73) between rock and a town). A cut that parts them altogether is left to the fill's
 * connectivity guard. VMAPGEN_SITE_FOURWAY=0: never.
 */
function cornersOnly(walls, l, W, H, blocked) {
	if (process.env.VMAPGEN_SITE_FOURWAY === '0' || !walls.length) return false;
	const base = l * W * H, wall = new Set(walls);
	let x0 = W, y0 = H, x1 = -1, y1 = -1;
	for (const c of walls) { const x = c % W, y = (c / W) | 0; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
	const R = 8;
	x0 = Math.max(0, x0 - R); y0 = Math.max(0, y0 - R); x1 = Math.min(W - 1, x1 + R); y1 = Math.min(H - 1, y1 + R);
	const free = (c, after) => !(blocked[base + c] & OCCUPIED) && !(after && wall.has(c));
	const comps = (after, eight) => {
		const lab = new Map();
		let n = 0;
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
			const c0 = y * W + x;
			if (lab.has(c0) || !free(c0, after)) continue;
			lab.set(c0, n); const q = [c0];
			for (let h = 0; h < q.length; h++) {
				const cx = q[h] % W, cy = (q[h] / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					if ((!dx && !dy) || (!eight && dx && dy)) continue;
					const nx = cx + dx, ny = cy + dy;
					if (nx < x0 || ny < y0 || nx > x1 || ny > y1) continue;
					const m = ny * W + nx;
					if (!lab.has(m) && free(m, after)) { lab.set(m, n); q.push(m); }
				}
			}
			n++;
		}
		return lab;
	};
	const ring = [];
	for (const c of walls) {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const m = ny * W + nx;
			if (!wall.has(m) && free(m, true) && !ring.includes(m)) ring.push(m);
		}
	}
	if (ring.length < 2) return false;
	const b4 = comps(false, false), a4 = comps(true, false), a8 = comps(true, true);
	for (let i = 0; i < ring.length; i++) for (let j = i + 1; j < ring.length; j++) {
		const u = ring[i], v = ring[j];
		if (b4.get(u) === b4.get(v) && a4.get(u) !== a4.get(v) && a8.get(u) === a8.get(v)) return true;
	}
	return false;
}

// the art-stack ids of the pictures of held gates, per blocked array: key "l,x,y" (S249)
const HELD_GATE_ART = new WeakMap();
function holdGateGround(tpl, x, y, l, W, H, blocked) {
	for (const [a, b] of blockingCells(tpl, x, y)) blocked[l * W * H + b * W + a] |= OCCUPIED;
	// S249 (K 2026-11-15: "warriors tomb overlayed on a dragon utopia"; Opus Map Vision's line 12: 9 of the 14 buildings under another building's picture on our
	// two-level Headquarters set are under a gate): the held gate's real picture goes in the art-stack registry like a placed building's, so the fill refuses a
	// building drawn under it (the cells below are the mask's only). VMAPGEN_GATE_ART=0 off.
	if (process.env.VMAPGEN_GATE_ART !== '0' && tpl.animation) {
		const { artStackMark, artStackLastId } = require('./content');
		const before = artStackLastId();
		artStackMark(tpl, x, y, l, W, H, blocked);
		if (artStackLastId() !== before) {
			let m = HELD_GATE_ART.get(blocked);
			if (!m) { m = new Map(); HELD_GATE_ART.set(blocked, m); }
			m.set(`${l},${x},${y}`, artStackLastId());
		}
	}
	// its picture too, for the fill to keep off: the gate itself is laid after the fill, and K's 876637007 kept a gold mine and a major
	// under the pictures of gates held this way (2026-10-14)
	const m = tpl.mask || [];
	for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) {
		if (!/[VBA]/.test(m[i][j])) continue;
		const fx = x - (m[i].length - 1 - j), fy = y - (m.length - 1 - i);
		if (fx >= 0 && fy >= 0 && fx < W && fy < H) markShadow(blocked, l * W * H + fy * W + fx);
	}
	for (const [vx, vy] of visitableCells(tpl, x, y))
		for (const [dx, dy] of allowedDirs(tpl)) {
			const nx = vx + dx, ny = vy + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			reserveCell(blocked, l, W, H, ny * W + nx);
		}
}

/** The held ground given back, for the gate pass to place the gate on it. */
function releaseGateGround(tpl, x, y, l, W, H, blocked) {
	const held = HELD_GATE_ART.get(blocked), heldKey = `${l},${x},${y}`;
	if (held && held.has(heldKey)) { require('./content').artStackDrop(blocked, held.get(heldKey)); held.delete(heldKey); }
	for (const [a, b] of blockingCells(tpl, x, y))
		if (a >= 0 && b >= 0 && a < W && b < H) blocked[l * W * H + b * W + a] &= ~(OCCUPIED | RESERVED);
	for (const [vx, vy] of visitableCells(tpl, x, y))
		for (const [dx, dy] of allowedDirs(tpl)) {
			const nx = vx + dx, ny = vy + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			blocked[l * W * H + ny * W + nx] &= ~RESERVED;
		}
}

/** A template link a shared border has to carry: guarded (the default) or wide. */
const isLandLink = c => !c.type || c.type === 'guarded' || c.type === 'wide';

/**
 * A template level's zone layout: several attempts, each partitioned, and the
 * one whose zones realize the most template links is kept (fewest portal
 * fallbacks; then the zone areas nearest the sizes' shares). The engine's zone
 * placer also keeps the best of its attempts (CZonePlacer::placeZones).
 * Attempts take turns among three starts (layoutZoneSeeds): spectral, barycentric
 * and random. The spectral one draws grids and rings the way they are meant to
 * sit; the barycentric one suits three or more held starts, and with two it
 * lays every free zone on the line between them.
 * Each attempt has its own random stream, so the level's own is untouched.
 * VMAPGEN_LAYOUT_TRIES sets the count (default 8); VMAPGEN_LAYOUT_INIT=random
 * makes every start random. preset: a layout already made for this level (one
 * {x, y} per zone), tried first; generate.js passes the free layout its start
 * cells came from. hubs: the cells of a crossroads island the sea left apart
 * (water.js hubCells), whose zone keeps the shore ring round the sea with it.
 * Returns {seeds, zone, missing, links, sizeErr, k, tries}; k is -1 for the preset.
 */
/**
 * Zone areas brought to their shares by moving border tiles. The weight balancing in chooseTemplateLayout cannot move a
 * zone its neighbours and the map edge have boxed in, and does not settle: on XL seed 4 every one of the 8 candidate
 * layouts kept a zone 2 to 6 times its share (zone 17 at 9646 tiles against 1696), and more rounds made it worse
 * (VMAPGEN_LAYOUT_TRACE, 2026-10-03). Each sweep hands a border tile from the zone furthest over its share to a
 * neighbour further under, while the tile is not a zone seed or near a start, the giving zone stays in one piece around
 * it, and no template link's shared border gets shorter than it was. Stops when every zone is within a quarter of its share or a
 * sweep moves nothing. VMAPGEN_ZONE_EVEN=0 off. Returns the tiles moved.
 */
function evenZoneAreas(zone, seeds, W, H, water, share, wantedLinks, playerStarts) {
	const N = W * H, n = seeds.length;
	const land = c => zone[c] >= 0 && !(water && water[c]);
	const area = new Array(n).fill(0);
	let total = 0;
	for (let c = 0; c < N; c++) if (land(c)) { area[zone[c]]++; total++; }
	const target = share.map(f => Math.max(1, f * total));
	const keep = new Uint8Array(N);
	for (const q of seeds) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
		const x = q.x + dx, y = q.y + dy;
		if (x >= 0 && y >= 0 && x < W && y < H) keep[y * W + x] = 1;
	}
	for (const st of playerStarts || []) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
		const x = st.x + dx, y = st.y + dy;
		if (x >= 0 && y >= 0 && x < W && y < H) keep[y * W + x] = 1;
	}
	// shared border per template link, counted over 4-neighbour pairs
	const key = (a, b) => Math.min(a, b) * 100000 + Math.max(a, b);
	const pair = new Map();
	const D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
	const RING = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
	for (let c = 0; c < N; c++) {
		if (!land(c)) continue;
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of [[1, 0], [0, 1]]) {
			const u = x + dx, v = y + dy;
			if (u >= W || v >= H) continue;
			const m = v * W + u;
			if (land(m) && zone[m] !== zone[c]) { const k = key(zone[c], zone[m]); pair.set(k, (pair.get(k) || 0) + 1); }
		}
	}
	// a template link's shared border never gets shorter than it was: shrunk to a pair or two, a medium one-level
	// Coldshadow's link 8-16 still counted as shared but had no room for a doorway, got no portal, and zone 8 came out sealed
	const floor = new Map();
	for (const k of wantedLinks) floor.set(k, pair.get(k) || 0);
	// removing c keeps A in one piece around it: A's tiles in c's ring form one run
	const simple = (c, A) => {
		const x = c % W, y = (c / W) | 0;
		const inA = RING.map(([dx, dy]) => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] === A; });
		let runs = 0;
		for (let i = 0; i < 8; i++) if (inA[i] && !inA[(i + 7) % 8]) runs++;
		if (runs === 0) return false;
		if (runs === 1) return true;
		return false;
	};
	let moved = 0;
	for (let sweep = 0; sweep < 60; sweep++) {
		const r = area.map((a, i) => a / target[i]);
		if (r.every(v => v > 0.8 && v < 1.25)) break;
		let did = 0;
		for (let c = 0; c < N; c++) {
			if (!land(c) || keep[c]) continue;
			const A = zone[c];
			const rA = area[A] / target[A];
			if (rA <= 1) continue;
			const x = c % W, y = (c / W) | 0;
			let B = -1, rB = Infinity;
			for (const [dx, dy] of D4) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!land(m) || zone[m] === A) continue;
				const rr = area[zone[m]] / target[zone[m]];
				if (rr < rB) { rB = rr; B = zone[m]; }
			}
			if (B < 0 || rA - rB < 0.15) continue;
			// the receiving zone takes only a tile it already touches on two sides or more (its hollows), so it grows
			// smoothly; a tile touched on one side grew tentacles the 4-tile border band then cut off, and the sweep dropped
			// what lay beyond (XL two levels, two players, seed 1: 405 + 371 objects, 2026-10-03)
			let b4 = 0;
			for (const [dx, dy] of D4) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] === B) b4++; }
			if (b4 < 2) continue;
			if (!simple(c, A)) continue;
			// the link counts after the move
			const delta = new Map();
			for (const [dx, dy] of D4) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!land(m)) continue;
				const Z = zone[m];
				if (Z !== A) delta.set(key(A, Z), (delta.get(key(A, Z)) || 0) - 1);
				if (Z !== B) delta.set(key(B, Z), (delta.get(key(B, Z)) || 0) + 1);
			}
			let ok = true;
			for (const [k, d] of delta) if (d < 0 && wantedLinks.has(k) && (pair.get(k) || 0) + d < Math.max(1, floor.get(k) || 0)) { ok = false; break; }
			if (!ok) continue;
			for (const [k, d] of delta) pair.set(k, (pair.get(k) || 0) + d);
			zone[c] = B; area[A]--; area[B]++;
			did++;
		}
		moved += did;
		if (!did) break;
	}
	return moved;
}

/**
 * Every zone one piece (in place): a zone keeps its largest piece (a start zone the piece its seed and town stand on), and each
 * other piece goes to the neighbouring zone it shares the most border with. The engine's zones are never split; ours
 * came out split once the balancing rounds nudged the weights (zonearea.js #N: Coldshadow's Fantasy XL seeds 1, 2, 4,
 * a giant map's underground start in two corners, its whole loot packed into the corner its objects reached,
 * 2026-10-03). Water cells (water) are left as they are. VMAPGEN_ZONE_ONE_PIECE=0 off.
 */
function oneZonePiece(zone, seeds, W, H, water = null) {
	const N = W * H, label = new Int32Array(N).fill(-1);
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
	for (let round = 0; round < 4; round++) {
		label.fill(-1);
		const pieces = [];
		for (let c0 = 0; c0 < N; c0++) {
			if (label[c0] >= 0 || zone[c0] < 0 || (water && water[c0])) continue;
			const z = zone[c0], cells = [c0];
			label[c0] = pieces.length;
			for (let i = 0; i < cells.length; i++) {
				const c = cells[i], x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D8) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u;
					if (label[m] < 0 && zone[m] === z && !(water && water[m])) { label[m] = pieces.length; cells.push(m); }
				}
			}
			pieces.push({ z, cells });
		}
		const keep = new Map();
		for (let i = 0; i < pieces.length; i++) {
			const pz = pieces[i].z, sd = seeds[pz];
			// the largest piece, or a start's own: its town stands on its seed (a seed elsewhere is only a layout point)
			const holdsSeed = sd && sd.player && label[sd.y * W + sd.x] === i;
			const k = keep.get(pz);
			if (k === undefined || holdsSeed || (!keep.seedHeld?.has(pz) && pieces[i].cells.length > pieces[k].cells.length)) {
				keep.set(pz, i);
				if (holdsSeed) { keep.seedHeld = keep.seedHeld || new Set(); keep.seedHeld.add(pz); }
			}
		}
		let moved = 0;
		for (let i = 0; i < pieces.length; i++) {
			const { z, cells } = pieces[i];
			if (keep.get(z) === i) continue;
			const border = new Map();
			for (const c of cells) {
				const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D8) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u, o = zone[m];
					if (o >= 0 && o !== z && !(water && water[m])) border.set(o, (border.get(o) || 0) + 1);
				}
			}
			if (!border.size) continue;
			const to = [...border].sort((p1, p2) => p2[1] - p1[1])[0][0];
			for (const c of cells) zone[c] = to;
			moved += cells.length;
		}
		if (!moved) break;
	}
}

/**
 * The seed of a level's layout try k, in 32-bit arithmetic: computed in
 * doubles, seed * 2654435761 passed 2^53 for seeds above about 3.4 million and
 * the level's and the try's terms were rounded away, so both levels of a map
 * drew the same layout stream (seed 620090276). For smaller seeds the value is
 * the one the doubles gave.
 */
function layoutSeed(seed, levelIndex, k, salt) {
	return (Math.imul(seed >>> 0, 2654435761) + Math.imul(levelIndex, 97) + Math.imul(k, 7919) + salt) >>> 0;
}

/**
 * Zones grown to their share instead of cut by distance (VMAPGEN_LAYOUT_GROW=1). A warped weighted Voronoi gives a
 * zone every tile nearer its seed than any other, so a zone with no neighbour near it keeps the leftover whatever its
 * weight: Coldshadow's Fantasy's underground zone 8 came out 4622 and 6988 tiles against the engine's 1840-3520
 * (2026-10-04). After the lane-anchored growth in K's deep research (2026-10-04-GeminiDR-Opus-2): each template link
 * is first drawn as a straight lane between its two seeds, each half claimed by the nearer zone, so linked zones touch;
 * then every zone grows from its seed and its lane tiles over a noisy cost field, cheapest first, and a zone that has
 * reached its share of the land stops claiming until every other zone has stopped too. Returns { zone }.
 */
function laneGrowPartition(W, H, seeds, share, wantedLinks, water, rng) {
	const N = W * H, zone = new Int16Array(N).fill(-1), n = seeds.length;
	let land = 0;
	for (let c = 0; c < N; c++) if (!(water && water[c])) land++;
	const target = share.map(s => s * land), area = new Array(n).fill(0);
	// smooth noise on the step cost (cells of about 7 tiles, bilinear), so borders wander as the warp made them
	const G = 7, gw = Math.ceil(W / G) + 2, gh = Math.ceil(H / G) + 2, grid = new Float64Array(gw * gh);
	for (let i = 0; i < grid.length; i++) grid[i] = rng();
	const noise = c => {
		const x = (c % W) / G, y = ((c / W) | 0) / G, x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
		const g = (a, b) => grid[b * gw + a];
		return g(x0, y0) * (1 - fx) * (1 - fy) + g(x0 + 1, y0) * fx * (1 - fy) + g(x0, y0 + 1) * (1 - fx) * fy + g(x0 + 1, y0 + 1) * fx * fy;
	};
	const step = c => 1 + 1.6 * noise(c);
	const heap = [];
	const push = (d, c, i) => { heap.push([d, c, i]); let k = heap.length - 1; while (k) { const q = (k - 1) >> 1; if (heap[q][0] <= heap[k][0]) break; [heap[q], heap[k]] = [heap[k], heap[q]]; k = q; } };
	const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const a = 2 * k + 1, b = a + 1; let m = k; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
	const sx = i => Math.max(0, Math.min(W - 1, Math.round(seeds[i].x))), sy = i => Math.max(0, Math.min(H - 1, Math.round(seeds[i].y)));
	// the lanes: a straight line between linked seeds, each tile to the nearer seed (VMAPGEN_LAYOUT_GROW_LANES=0 off)
	for (const key of process.env.VMAPGEN_LAYOUT_GROW_LANES === '0' ? [] : wantedLinks) {
		const a = Math.floor(key / 100000), b = key % 100000;
		if (a >= n || b >= n) continue;
		const ax = sx(a), ay = sy(a), bx = sx(b), by = sy(b), len = Math.max(Math.abs(bx - ax), Math.abs(by - ay)) || 1;
		for (let t = 0; t <= len; t++) {
			const x = Math.round(ax + (bx - ax) * t / len), y = Math.round(ay + (by - ay) * t / len), c = y * W + x;
			push(0, c, t * 2 <= len ? a : b);
		}
	}
	for (let i = 0; i < n; i++) push(0, sy(i) * W + sx(i), i);
	// VMAPGEN_LAYOUT_GROW=2: the zones take turns by how full they are, the emptiest claiming its cheapest frontier tile,
	// so a junction pinned at the edge stakes its ground as fast, in proportion, as the start zones beside it
	if (process.env.VMAPGEN_LAYOUT_GROW === '2') {
		const fr = Array.from({ length: n }, () => []);
		const fpush = (h, d, c) => { h.push([d, c]); let k = h.length - 1; while (k) { const q = (k - 1) >> 1; if (h[q][0] <= h[k][0]) break; [h[q], h[k]] = [h[k], h[q]]; k = q; } };
		const fpop = h => { const top = h[0], last = h.pop(); if (h.length) { h[0] = last; let k = 0; for (;;) { const a = 2 * k + 1, b = a + 1; let m = k; if (a < h.length && h[a][0] < h[m][0]) m = a; if (b < h.length && h[b][0] < h[m][0]) m = b; if (m === k) break; [h[m], h[k]] = [h[k], h[m]]; k = m; } } return top; };
		for (const [d, c, i] of heap) fpush(fr[i], d, c);
		// compactness: a zone whose cheapest next tile lies past 1.8 of its natural radius from its seed sits out until the
		// end (seed 4's zones 17 and 18 grew into strips wrapping round the others); what is left goes by nearness after
		const radius = target.map(t => Math.sqrt(Math.max(1, t) / Math.PI)), far = process.env.VMAPGEN_LAYOUT_GROW_COMPACT === '0' ? Infinity : Number(process.env.VMAPGEN_LAYOUT_GROW_FAR || 1.8);
		let open = true;
		for (;;) {
			let best = -1, bf = Infinity;
			for (let i = 0; i < n; i++) {
				while (fr[i].length && zone[fr[i][0][1]] >= 0) fpop(fr[i]);
				if (!fr[i].length) continue;
				if (open) { const c0 = fr[i][0][1]; if (Math.hypot(c0 % W - sx(i), ((c0 / W) | 0) - sy(i)) > far * radius[i]) continue; }
				const f = area[i] / Math.max(1, target[i]);
				if (f < bf) { bf = f; best = i; }
			}
			if (best < 0) { if (open) { open = false; continue; } break; }
			const [d, c] = fpop(fr[best]);
			zone[c] = best;
			if (!(water && water[c])) area[best]++;
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (zone[m] < 0) fpush(fr[best], d + step(m) * (dx && dy ? 1.414 : 1), m);
			}
		}
		for (let c = 0; c < N; c++) if (zone[c] < 0) zone[c] = 0;   // nothing should be left; a stray goes to zone 0 and oneZonePiece repairs
		return { zone };
	}
	const BIG = 1e7;
	while (heap.length) {
		const [d, c, i] = pop();
		if (zone[c] >= 0) continue;
		// a zone at its share gives way: the tile waits until no zone still short of its share reaches it
		if (d < BIG && area[i] >= target[i]) { push(d + BIG, c, i); continue; }
		zone[c] = i;
		if (!(water && water[c])) area[i]++;
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			const u = x + dx, v = y + dy;
			if (u < 0 || v < 0 || u >= W || v >= H) continue;
			const m = v * W + u;
			if (zone[m] >= 0) continue;
			// a zone further from its share advances faster (the report's capacity speed), so a small zone is not boxed in
			const fill = Math.min(1.5, area[i] / Math.max(1, target[i]));
			push(d + step(m) * (dx && dy ? 1.414 : 1) * (0.3 + fill), m, i);
		}
	}
	return { zone };
}

function chooseTemplateLayout({ tplZones, tplConns, W, H, playerStarts, water = null, seed = 1,
	levelIndex = 0, p, tries: triesIn, preset = null, anchors = null, hubs = null, balance = true, chainFirst = false }) {
	// Biome size on a template (K, 2026-10-05: every lever acts on every template; it read the free layout only): the zones are the template's,
	// so the setting moves land between them. 400 cells a biome is the template's own sizes; bigger biomes give the neutral zones more of the land
	// and the starts less, smaller the other way, each non-start zone's size weight scaled by the square root of the ratio, 0.6 to 1.8.
	{
		const q = p && Number.isFinite(Number(p.zoneCells)) ? Number(p.zoneCells) / 400 : 1;
		if (Math.abs(q - 1) > 1e-9) {
			const f = Math.max(0.6, Math.min(1.8, Math.sqrt(q)));
			tplZones = tplZones.map(z => (z.type === 'playerStart' || z.type === 'cpuStart' ? z : { ...z, size: (z.size || 10) * f }));
		}
	}
	// Start biome size on a template (startZoneShare; 2026-10-16, the Template Factory's coverage table: zones of unequal size in 99 of the
	// engine's 181 templates): 0.5 is the template's own start zones; away from it each start zone's size weight scales by share / 0.5, so
	// the starts take more or less of the land and the neutral zones the rest. VMAPGEN_START_SHARE_TPL=0 off.
	{
		const s = p && Number.isFinite(Number(p.startZoneShare)) ? Number(p.startZoneShare) / 0.5 : 1;
		if (Math.abs(s - 1) > 1e-9 && process.env.VMAPGEN_START_SHARE_TPL !== '0')
			tplZones = tplZones.map(z => (z.type === 'playerStart' || z.type === 'cpuStart' ? { ...z, size: (z.size || 10) * s } : z));
	}
	// Biome size variety on a template (zoneSizeVariety): 0 is the template's own sizes; up to 1 each zone that is not a start scales its size
	// weight by exp(1.5 v u), u from -1 to 1, drawn from the seed and the zone's id, so the same zone draws the same at every try and level.
	{
		const v = p && Number.isFinite(Number(p.zoneSizeVariety)) ? Math.min(1, Math.max(0, Number(p.zoneSizeVariety))) : 0;
		if (v > 0 && process.env.VMAPGEN_ZONE_VARIETY !== '0')
			tplZones = tplZones.map(z => {
				if (z.type === 'playerStart' || z.type === 'cpuStart') return z;
				const h = Math.sin((Number(z.id) || 0) * 12.9898 + (Number(seed) || 1) * 0.0137) * 43758.5453, u = 2 * (h - Math.floor(h)) - 1;
				return { ...z, size: (z.size || 10) * Math.exp(1.5 * v * u) };
			});
	}
	const weights = tplZones.map(z => Math.max(1, z.size || 10));
	// each zone's share of its level: the engine's follow the template size to about the 0.8th power (Coldshadow's
	// Fantasy: size-30 zones 11 to 14% of their level, size-15 zones 6 to 9%, 12 engine seeds, 2026-10-02); the square,
	// used to pick among layouts, overshot the big zones. The 0.8 target is the balancing's (below, off by default);
	// picking layouts by it failed the Jebus Cross water tests (the crossroads castle pushed 28 tiles off centre, a start
	// cut off from the crossroads island), so the pick keeps the square. VMAPGEN_ZONE_SHARE_EXP sets the pick's power,
	// VMAPGEN_ZONE_BALANCE_EXP the balancing's.
	const shareOf = e => weights.map(s => s ** e / weights.reduce((a, v) => a + v ** e, 0));
	const want = shareOf(Number(process.env.VMAPGEN_ZONE_SHARE_EXP || 2));
	// p.zoneBalanceExp: the generator's own for island and Mediterranean water (1.2; generate.js), the environment still wins
	const wantBal = shareOf(Number(process.env.VMAPGEN_ZONE_BALANCE_EXP || (p && p.zoneBalanceExp) || 0.8));
	const wantedLinks = new Set(tplConns.filter(isLandLink).map(c => Math.min(c.a, c.b) * 100000 + Math.max(c.a, c.b)));
	const layoutConns = tplConns.filter(c => c.type !== 'repulsive' && c.type !== 'forcePortal');
	const repulse = tplConns.filter(c => c.type === 'repulsive').map(c => [c.a, c.b]);
	const tries = triesIn || Math.max(1, Math.round(Number(process.env.VMAPGEN_LAYOUT_TRIES) || 8));
	// a layout with pinned zones (surfaceCluster, MapGen Dev's islands) is never the preset: the preset ignores pins
	const usePreset = preset && preset.length === tplZones.length && !(anchors && anchors.some(a => a && a.pin));
	let best = null;
	// held dragon islands (generate.js isleAnchors): the land round each pinned junction seed is that junction's alone. A free seed on
	// one took the island and left the junction a tile (K's Mediterranean options, seeds 11, 22, 44 and 55, 2026-10-14)
	let heldIsle = null;
	if (water && p && p.islesHeld && anchors) {
		heldIsle = new Uint8Array(W * H);
		anchors.forEach(a => {
			if (!a || !a.pin || water[a.y * W + a.x] || heldIsle[a.y * W + a.x]) return;
			const q = [a.y * W + a.x];
			heldIsle[q[0]] = 1;
			for (let h = 0; h < q.length; h++) {
				const c = q[h], x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
					const u = x + dx, v = y + dy, n = v * W + u;
					if (u >= 0 && v >= 0 && u < W && v < H && !water[n] && !heldIsle[n]) { heldIsle[n] = 1; q.push(n); }
				}
			}
		});
	}
	const offIsle = (x0, y0) => {
		const seen = new Uint8Array(W * H), q = [y0 * W + x0];
		seen[q[0]] = 1;
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			if (!water[c] && !heldIsle[c]) return { x, y };
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const u = x + dx, v = y + dy, n = v * W + u;
				if (u >= 0 && v >= 0 && u < W && v < H && !seen[n]) { seen[n] = 1; q.push(n); }
			}
		}
		return { x: x0, y: y0 };
	};
	// up to twice the tries while the best layout still loses a start, starves a zone or misses a link: K's 252 eight-player seed
	// 620090276 with the stretch pick laid its underground from new anchors, and none of the eight candidates kept every link (two
	// missing). VMAPGEN_LAYOUT_EXTRA=0 stops at the tries.
	// S634: on a one-level map whose junctions ring the centre (chainFirst: surfaceCluster's anchors) the links a seated start's own way to the
	// middle runs over (its door link and the link from that zone to a junction) are the ones that must share a border: the pick ranks a start
	// zone left starved, then a missing chain link, before the other starved zones and missing links, and draws up to four times the tries while
	// either is left. Always on (the consolidation of 2026-12-03 took the =0 switch out).
	const chainOn = chainFirst && !!anchors;
	const chainKeys = new Set();
	if (chainOn) {
		const adj = tplZones.map(() => []);
		for (const key of wantedLinks) { const a = Math.floor(key / 100000), b = key % 100000; adj[a].push(b); adj[b].push(a); }
		tplZones.forEach((zs, i) => {
			const seated = (zs.type === 'playerStart' || zs.type === 'cpuStart') && zs.owner && startOfOwner(playerStarts, zs.owner);
			if (!seated) return;
			const prev = new Map([[i, -1]]), queue = [i];
			for (let h = 0; h < queue.length; h++) {
				const u = queue[h];
				if (u !== i && anchors[u] && anchors[u].pin) {
					for (let v = u; prev.get(v) !== -1; v = prev.get(v)) chainKeys.add(Math.min(v, prev.get(v)) * 100000 + Math.max(v, prev.get(v)));
					break;
				}
				for (const v of adj[u]) if (!prev.has(v)) { prev.set(v, u); queue.push(v); }
			}
		});
	}
	// S634 round 2 (Opus Map Vision's 20 seeds on dedc970: 5 of 120 starts still locked, seeds 6, 11 and 12, each with a link of the ring itself unrealised):
	// a start that reaches its junction on foot reaches the other junctions and the hub only over the ring's own links, so the pinned zones (junctions and
	// hub) must form one piece through the links that share a border: each piece beyond the first counts as a chain link missing
	const ringLinks = [], ringZones = [];
	if (chainOn && chainKeys.size) {
		anchors.forEach((a, i) => { if (a && a.pin) ringZones.push(i); });
		for (const key of wantedLinks) {
			const a = Math.floor(key / 100000), b = key % 100000;
			if (anchors[a] && anchors[a].pin && anchors[b] && anchors[b].pin) ringLinks.push(key);
		}
	}
	const ringPieces = touching => {
		const root = new Map(ringZones.map(i => [i, i]));
		const find = i => { while (root.get(i) !== i) { root.set(i, root.get(root.get(i))); i = root.get(i); } return i; };
		for (const key of ringLinks) if (touching.has(key)) root.set(find(Math.floor(key / 100000)), find(key % 100000));
		return new Set(ringZones.map(find)).size;
	};
	const extra = process.env.VMAPGEN_LAYOUT_EXTRA === '0' ? tries : (chainOn ? 4 : 2) * tries;
	let ran = 0;
	for (let k = usePreset ? -1 : 0; k < tries || (k < extra && best && (best.lost || best.starved || best.missing || (chainOn && (best.startStarved || best.chainMissing)))); k++) {
		ran = Math.max(ran, k + 1);
		const lrng = xorshift(layoutSeed(seed, levelIndex, k, 13));
		lrng(); lrng();
		// the starts in turn: spectral, barycentric, random, each later round
		// with more jitter and a longer settle
		const round = Math.floor(Math.max(0, k) / 3), kind = ['spectral', 'barycentric', 'random'][Math.max(0, k) % 3];
		const opts = process.env.VMAPGEN_LAYOUT_INIT === 'random' || kind === 'random'
			? { init: 'random', iterations: round ? 150 : 90 }
			: { init: kind, jitter: round ? 2 + 2 * round : 1.5, iterations: round ? 150 : 90 };
		const s = k < 0
			? preset.map((q, i) => ({ x: q.x, y: q.y,
				player: tplZones[i].type === 'playerStart' || tplZones[i].type === 'cpuStart' }))
			: layoutZoneSeeds(tplZones, layoutConns, W, H, playerStarts, lrng, { ...opts, repulse, anchors });
		if (water)
			for (const q of s)
				if (water[q.y * W + q.x]) Object.assign(q, nearestLand(W, H, water, q.x, q.y));
		if (heldIsle) s.forEach((q, i) => { if (!(anchors[i] && anchors[i].pin) && heldIsle[q.y * W + q.x]) Object.assign(q, offIsle(q.x, q.y)); });
		// the surface's borders wander more than the underground's (mapsight shape against Coldshadow's Fantasy:
		// surface 1.7 brings zone ragged and compactness inside the engine's range, below 1.0 does)
		const warpHere = p.zoneWarp ?? (levelIndex ? Number(process.env.VMAPGEN_ZONE_WARP_BELOW || 1)
			// tuned with 11 zones on the level; 21 on one level (a one-level Coldshadow's Fantasy) came out too contorted, and
			// with the square root of 12/zones (1.29 at 21) seed 4 crushed zones 14 and 15 to 0.2 and 0.5% of the map, their towns
			// and mines with no room; 12/zones (0.97) did too; (12/zones)^1.5 (0.73) kept every zone on seeds 1 to 4. Before that
			// (compactness 2.2 against the engine's 1.1 to 1.9) and towns found no room in the thin zones
			: Number(process.env.VMAPGEN_ZONE_WARP_SURFACE || 1.7) * Math.min(1, (12 / Math.max(1, s.length)) ** 1.5));
		// Each zone's share of the level's land brought toward its template share: a few rounds, each weight nudged by
		// how far its zone's area is from its share. Coldshadow's Fantasy came out with zones from 0.59 to 1.67 of the
		// engine's areas, and their contents followed (2026-10-02). On by default since 2026-10-03 (VMAPGEN_ZONE_BALANCE=0 off), to size^0.8 shares: Coldshadow's treasure zones came out 10 to 2125 tiles
		// a seed without it, 816 to 2475 with it (the engine's 943 to 2650). Before, balanced to
		// size-squared shares it grew the start zones to 1.25-1.71 of the engine's; the engine's areas follow size, not its
		// square. Retarget before turning it on.
		// The warp noise is drawn from its own stream, so every round warps the same way.
		const wts = weights.slice();
		let z = null;
		// a layout made only to be compared with another (the water judge, the start arrangements) is not balanced
		// except one the map's water is cut from (p.layoutForWater, generate.js): cut for the unbalanced layout, the water met a different one in
		// the map, its zones moved across the straits (a dragon zone left the one large island, zones under 40% land after the redraw)
		const rounds = balance && !(p && p.layoutOnly && !(p.layoutForWater && process.env.VMAPGEN_WATER_LAYOUT_BALANCED !== '0')) && process.env.VMAPGEN_ZONE_BALANCE !== '0' ? Number(process.env.VMAPGEN_ZONE_BALANCE_ROUNDS || 6) : 1;
		const lrngCopy = xorshift(layoutSeed(seed, levelIndex, k, 13 + 104729));
		const warpSeed = (lrngCopy() * 1e9) | 0;
		for (let round = 0; round < rounds; round++) {
			const rr = xorshift(warpSeed >>> 0);
			if (process.env.VMAPGEN_LAYOUT_GROW === '1' || process.env.VMAPGEN_LAYOUT_GROW === '2') {
				({ zone: z } = laneGrowPartition(W, H, s, wantBal, wantedLinks, water, rr));
				if (process.env.VMAPGEN_ZONE_ONE_PIECE !== '0') oneZonePiece(z, s, W, H, water);
				break;
			}
			({ zone: z } = partitionSeeded(W, H, s, wts, rr, { ...p, zoneWarp: warpHere })); if (process.env.VMAPGEN_ZONE_ONE_PIECE !== '0') oneZonePiece(z, s, W, H, water);
			if (round === rounds - 1) break;
			const ar = new Array(s.length).fill(0);
			let landA = 0;
			for (let c = 0; c < W * H; c++) if (z[c] >= 0 && !(water && water[c])) { ar[z[c]]++; landA++; }
			let worst = 0;
			for (let i = 0; i < s.length; i++) {
				const target = wantBal[i] * landA;
				if (!(ar[i] > 0) || !(target > 0)) continue;
				const r = target / ar[i];
				worst = Math.max(worst, Math.abs(Math.log(r)));
				wts[i] *= Math.max(0.6, Math.min(1.6, Math.pow(r, 0.8)));
			}
			if (worst < 0.08) break;
		}
		if (water) settleZonesOnLand(z, s, W, H, water, hubs);
		if (process.env.VMAPGEN_ZONE_ONE_PIECE !== '0') oneZonePiece(z, s, W, H, water);
		// only where zones are big enough to give tiles away: on a medium one-level Coldshadow (21 zones, about 250 tiles
		// each) the moves left thin strips the 4-tile border band filled, a zone was cut in two, the sweep dropped the
		// portals behind the cut and 362 objects with them, 20 towns among them (K's 72x72 seed 1805021841, "huge step
		// backwards", 2026-10-03). VMAPGEN_ZONE_EVEN_MIN tiles a zone on average (500).
		// OFF by default since 2026-10-03 23:50 (VMAPGEN_ZONE_EVEN=1 on): on XL two levels with two players it grew tentacles
		// that cascaded the same way (seed 1: 405 + 371 objects dropped); oversized zones are the lesser fault.
		const meanZone = (W * H - (water ? water.reduce((m, v) => m + (v ? 1 : 0), 0) : 0)) / Math.max(1, s.length);
		// a zone left with no land (islands laid before the zones: several seeds settle on one island and a zone is crushed
		// to nothing, 2 to 3 zones on every candidate of a one-level islands Coldshadow, seed 7204) gets a seed patch on the
		// nearest land first, so the repair below can grow it (reviveZones)
		if (water && process.env.VMAPGEN_ZONE_REVIVE !== '0') reviveZones(z, s, W, H, water, wantBal);
		if (rounds > 1 && process.env.VMAPGEN_ZONE_EVEN === '1' && meanZone >= Number(process.env.VMAPGEN_ZONE_EVEN_MIN || 500))
			evenZoneAreas(z, s, W, H, water, wantBal, wantedLinks, playerStarts);
		const touching = new Set(biomeEdges(z, W, H, s.length, water)
			.map(e => Math.min(e.a, e.b) * 100000 + Math.max(e.a, e.b)));
		let missing = 0;
		const missingList = [];
		for (const key of wantedLinks) if (!touching.has(key)) { missing++; missingList.push(`${tplZones[Math.floor(key / 100000)].id}-${tplZones[key % 100000].id}`); }
		// a start's town cell has to fall in its own zone (the seed sits
		// inward of the town, layoutZoneSeeds startInset)
		let lost = 0;
		tplZones.forEach((zs, i) => {
			const st = (zs.type === 'playerStart' || zs.type === 'cpuStart') && zs.owner && startOfOwner(playerStarts, zs.owner);
			if (st && z[st.y * W + st.x] !== i) lost++;
		});
		const area = new Array(s.length).fill(0);
		let land = 0;
		for (let c = 0; c < W * H; c++) if (z[c] >= 0 && !(water && water[c])) { area[z[c]]++; land++; }
		// balanced layouts are picked against the balancing's own target (size^0.8); unbalanced ones against the square
		// (the Jebus Cross water tests failed when an unbalanced pick used 0.8)
		const wantPick = rounds > 1 ? wantBal : want;
		const sizeErr = area.reduce((e, a, i) => e + Math.abs(a / (land || 1) - wantPick[i]), 0);
		// a zone under half its share is starved, and ranks before a missing link: on a 36x36 two-player Coldshadow a
		// layout with every link kept gave red's start 118 tiles and blue's 632, and red had no room for its second town,
		// sawmill or ore pit (2026-10-03)
		// (and one over twice its share is bloated; XL seed 4's zone 8 at 6988 tiles grows after the layout, not in it:
		// a 1.6 limit left it as it was and made seed 1 worse)
		const starved = area.reduce((n, a, i) => n + (a < 0.5 * (land || 1) * wantPick[i] || a > 2 * (land || 1) * wantPick[i] ? 1 : 0), 0);
		// a zone with no tiles at all is lost as surely as a start outside its zone: medium one-level seed 5 kept a layout
		// with zone 16 at 0 tiles over one that kept every zone, on a size error of 0.114 against 0.116, and zone 8, whose one
		// link was to zone 16, came out sealed
		// and so is one left a sliver: on islands every candidate starves a zone, and the one with the fewest starved kept
		// zone 9 at 13 of its 443 tiles (144 one-level islands, seeds 4 to 6, MapGen Dev 2026-10-04: K's zone 14 at 17 tiles,
		// the loot-bare middle with no room for its dragon dwelling). Under a tenth of its share counts as lost.
		lost += area.reduce((n, a, i) => n + (a === 0 || a < 0.1 * (land || 1) * wantPick[i] ? 1 : 0), 0);
		// the size error plus STRETCH_WEIGHT for each zone's reach past STRETCH_OK (layoutStretch): K's 252 eight-player seed
		// 620090276 kept a layout at 0.058 error with zones 2, 5, 7 and the centre zone 16 reaching 2.1 to 3.5 radii from their
		// seeds over one at 0.075 with every zone but 7 at 2.1 or less. VMAPGEN_STRETCH_WEIGHT=0 is the size error alone.
		const stretch = layoutStretch(z, s, W, H, area);
		const shapeErr = sizeErr + STRETCH_WEIGHT * stretch.over;
		let chainMissing = 0, startStarved = 0;
		if (chainOn) {
			for (const key of chainKeys) if (!touching.has(key)) chainMissing++;
			if (ringZones.length) chainMissing += ringPieces(touching) - 1;
			tplZones.forEach((zs, i) => {
				if ((zs.type === 'playerStart' || zs.type === 'cpuStart') && zs.owner && startOfOwner(playerStarts, zs.owner)
					&& (area[i] < 0.5 * (land || 1) * wantPick[i] || area[i] > 2 * (land || 1) * wantPick[i])) startStarved++;
			});
		}
		const better = !best || lost < best.lost || (lost === best.lost && (chainOn && startStarved !== best.startStarved ? startStarved < best.startStarved
			: chainOn && chainMissing !== best.chainMissing ? chainMissing < best.chainMissing
			: (starved < best.starved || (starved === best.starved
				&& (missing < best.missing || (missing === best.missing && shapeErr < best.shapeErr - 1e-9))))));
		if (better)
			best = { seeds: s, zone: z, missing, sizeErr, shapeErr, k, lost, starved, chainMissing, startStarved };
		if (process.env.VMAPGEN_LAYOUT_TRACE) console.error(`[layout] L${levelIndex} k${k} lost ${lost} starved ${starved} missing ${missing} [${missingList.join(' ')}]${chainOn ? ` chain ${chainMissing} start-starved ${startStarved}` : ''} err ${sizeErr.toFixed(3)} stretch ${stretch.over.toFixed(2)} | ` + tplZones.map((zs, i) => `${zs.id}:${area[i]}/${Math.round((land || 1) * wantPick[i])}s${stretch.per[i].toFixed(1)}`).join(' '));
		// the preset (the free layout the starts came from) ends the search only if no zone is off its share by over 2x:
		// taken on links alone it left Coldshadow's central zone 21 a quarter of its size on a seed (2026-10-03)
		const worst = area.reduce((w, a, i) => Math.max(w, Math.abs(Math.log(Math.max(1, a) / Math.max(1, (land || 1) * wantPick[i])))), 0);
		if (!missing && !lost && !starved && k < 0 && worst < Math.log(2)) break;
	}
	if (process.env.VMAPGEN_LAYOUT_TRACE && anchors) console.error('[layout] pinned: ' + tplZones.map((zs, i) => anchors[i] && anchors[i].pin ? `${zs.id} anchor ${anchors[i].x},${anchors[i].y} seed ${best.seeds[i].x},${best.seeds[i].y}` : null).filter(Boolean).join(' | '));
	return { ...best, links: wantedLinks.size, tries: Math.max(tries, ran) };
}

/**
 * How far each zone reaches from its seed: the farthest cell of the zone in 8-way steps over the zone, over the radius of a disc
 * of the zone's area (1 is a round zone around its seed). over sums each zone's excess past STRETCH_OK. K, 2026-10-04, on a 252
 * eight-player Coldshadow: "this biome stretches into the middle like a peepee, poor guy's second town is put in the spotlight"
 * (zone 2 from the top edge to the centre, 1.5 to 2.5 against the engine's 1.1 to 1.7 on its 252 maps).
 */
const STRETCH_OK = Number(process.env.VMAPGEN_STRETCH_OK || 1.8);
const STRETCH_WEIGHT = process.env.VMAPGEN_STRETCH_WEIGHT !== undefined ? Number(process.env.VMAPGEN_STRETCH_WEIGHT) : 0.02;
function layoutStretch(z, s, W, H, area) {
	const per = new Array(s.length).fill(0);
	const d = new Int32Array(W * H);
	for (let i = 0; i < s.length; i++) {
		if (!area[i]) continue;
		let c0 = s[i].y * W + s[i].x;
		if (z[c0] !== i) { // a seed off its zone (moved onto land, or cut off): start from the zone's first cell
			c0 = -1;
			for (let c = 0; c < W * H; c++) if (z[c] === i) { c0 = c; break; }
		}
		d.fill(-1);
		const q = [c0];
		d[c0] = 0;
		let far = 0;
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (z[m] !== i || d[m] >= 0) continue;
				d[m] = d[c] + 1;
				if (d[m] > far) far = d[m];
				q.push(m);
			}
		}
		per[i] = far / Math.sqrt(area[i] / Math.PI);
	}
	return { per, over: per.reduce((t, v) => t + Math.max(0, v - STRETCH_OK), 0) };
}

/**
 * Whether a town anchored at (x, y) stands wholly in zone b: every cell it
 * blocks and the ground before its gate inside the zone and off the zone's
 * walls (barriers), two cells clear of the map's edge, on free ground, with
 * its gate open. The engine's own test is the same in substance: the object
 * inside the zone's free area, its way in overlapping it
 * (ObjectManager::findPlaceForObject).
 */
function townFitsZone(zone, b, x, y, W, H, levelIndex, blocked, barriers, band = false) {
	const tpl = OBJECT_TEMPLATES.randomTown;
	// band: the town may stand on the border band's inner cells, never on the zone line itself (a cell beside another zone)
	const onLine = c => {
		const cx = c % W, cy = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = cx + dx, v = cy + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] !== b) return true;
		}
		return false;
	};
	const inZone = c => zone[c] === b && !(barriers && barriers.has(c) && (!band || onLine(c)));
	if (blockingCells(tpl, x, y).some(([a, b2]) => a < 2 || b2 < 2 || a > W - 3 || b2 > H - 3
		|| !inZone(b2 * W + a))) return false;
	for (const [vx, vy] of visitableCells(tpl, x, y))
		for (const [dx, dy] of allowedDirs(tpl)) {
			const nx = vx + dx, ny = vy + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H || !inZone(ny * W + nx)) return false;
		}
	return footprintFits(tpl, x, y, levelIndex, W, H, blocked)
		&& entranceOpen(tpl, x, y, levelIndex, W, H, blocked, null);
}

/** Zone b's cells (off the water) in order of their town gate's distance from the zone's centre of mass. */
function cellsByCentre(zone, b, W, H, water, aim = null) {
	const cells = [];
	let sx = 0, sy = 0;
	for (let c = 0; c < W * H; c++) {
		if (zone[c] !== b || (water && water[c])) continue;
		cells.push(c);
		sx += c % W;
		sy += (c / W) | 0;
	}
	if (!cells.length) return cells;
	let cx = sx / cells.length, cy = sy / cells.length;
	// aim (a start on the even ring, generate.js startRing): the point on the start's own direction from the map's centre, as far out as
	// the zone's centre of mass; at the centre of mass the towns drifted along the ring (i_archipelago_108_s7: 63 to 109 degrees apart
	// against 90, the starts' middle 0.07 of the width off the centre)
	if (aim) {
		const mx = W / 2, my = H / 2, r = Math.hypot(cx - mx, cy - my), a = Math.atan2(aim.y - my, aim.x - mx);
		cx = mx + r * Math.cos(a); cy = my + r * Math.sin(a);
	}
	const [gx, gy] = visitableCells(OBJECT_TEMPLATES.randomTown, 0, 0)[0] || [0, 0];
	const d = c => (c % W + gx - cx) ** 2 + (((c / W) | 0) + gy - cy) ** 2;
	return cells.sort((p, q) => d(p) - d(q) || p - q);
}

/**
 * Where the engine puts a zone's first town (TownPlacer::placeMainTown): its
 * gate on the cell nearest the centre of mass of the zone's ground, the
 * zone's position once the zones are laid (Zone::moveToCenterOfMass).
 * Returns {x, y}, or null when a town fits nowhere in the zone.
 */
/**
 * Steps from each tile to the nearest tile of another zone (8-connected, capped at 8): the far-from-objects rule for
 * gates and monoliths drifted to zone rims, where the rim walls later closed a gate's way in, and a whole zone reached
 * through it was swept away (Coldshadow's Fantasy seed 4 with zone balancing, zone 5, 2026-10-02). The engine never
 * offers border tiles (its possible area stops short of them).
 */
function rimDistance(zone, W, H) {
	const d = new Uint8Array(W * H).fill(8), q = [];
	for (let c = 0; c < W * H; c++) {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1 && d[c]; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H || zone[ny * W + nx] !== zone[c]) { d[c] = 0; q.push(c); break; }
		}
	}
	for (let h = 0; h < q.length; h++) {
		const c = q[h], x = c % W, y = (c / W) | 0;
		if (d[c] >= 7) continue;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const m = ny * W + nx;
			if (d[m] > d[c] + 1) { d[m] = d[c] + 1; q.push(m); }
		}
	}
	return d;
}

/**
 * The start's cell in a zone that holds a second town: the centre spot (`at`) when some fitting spot of the zone lies TOWN_WALK walking tiles from
 * its door, else the fitting cell nearest the centre that leaves one (up to 300 tried); null when none does, and the start keeps the centre.
 */
const START_MOVE = 4;
function startForSpacing(zone, b, W, H, levelIndex, blocked, water, barriers, at, maxMove = Infinity) {
	const base = levelIndex * W * H, N = W * H, tpl = OBJECT_TEMPLATES.randomTown;
	// the walk crosses into other zones as the spot pass's does (townWalk): a way round through the next zone is still a way
	const walkable = c => !(blocked[base + c] & OCCUPIED) && !(water && water[c]);
	const door = (x, y) => { const v = visitableCells(tpl, x, y)[0]; return v ? v[1] * W + v[0] : -1; };
	let zoneOpen = 0;
	for (let c = 0; c < N; c++) if (zone[c] === b && walkable(c) && !(barriers && barriers.has(c))) zoneOpen++;
	const fits = [];
	// the town spots' own edge rule too (the whole picture on the map: anchor 5 rows and columns in)
	const inX = Math.max(5, Math.max(...tpl.mask.map(r => r.length)) - 1), inY = Math.max(5, tpl.mask.length - 1);
	for (const c of cellsByCentre(zone, b, W, H, water))
		if ((c / W | 0) >= inY && c % W >= inX && townFitsZone(zone, b, c % W, (c / W) | 0, W, H, levelIndex, blocked, barriers)) fits.push(c);
	const leavesRoom = c => {
		const x = c % W, y = (c / W) | 0, body = new Set(blockingCells(tpl, x, y).map(([a, b2]) => b2 * W + a));
		const d0 = door(x, y), dist = new Int32Array(N).fill(-1), q = [];
		if (d0 < 0) return false;
		dist[d0] = 0; q.push(d0);
		for (let h = 0; h < q.length; h++) {
			const k = q[h], kx = k % W, ky = (k / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = kx + dx, ny = ky + dy, m = ny * W + nx;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H || dist[m] >= 0 || !walkable(m) || body.has(m)) continue;
				dist[m] = dist[k] + 1; q.push(m);
			}
		}
		// the door has to reach most of the zone's own ground (townNearCentre asks the same of the centre spot): ground the door "does not reach at all" is
		// room for a second town, and a spot on a shore pocket the lake or the borders cut off reaches none of the zone, so every other spot counted as room and the
		// start stayed on 16 tiles (48x48 Coldshadow, seven players, seed 34458, tan (21,12): mapsight start reaches 0 of 9 land zones). VMAPGEN_TOWN_WHOLE=0 skips it.
		if (process.env.VMAPGEN_TOWN_WHOLE !== '0' && zoneOpen > 0) {
			const inZone = m => zone[m] === b && walkable(m) && !(barriers && barriers.has(m)) && !body.has(m);
			const seen = new Uint8Array(N), st = [];
			for (const [vx, vy] of visitableCells(tpl, x, y))
				for (const [dx, dy] of allowedDirs(tpl)) {
					const nx = vx + dx, ny = vy + dy, m = ny * W + nx;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H && inZone(m) && !seen[m]) { seen[m] = 1; st.push(m); }
				}
			let got = body.size;
			while (st.length) {
				const k = st.pop(), kx = k % W, ky = (k / W) | 0;
				got++;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = kx + dx, ny = ky + dy, m = ny * W + nx;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H && !seen[m] && inZone(m)) { seen[m] = 1; st.push(m); }
				}
			}
			if (got < 0.9 * zoneOpen) return false;
		}
		// a partner: a fitting spot whose door is TOWN_WALK steps off, or on ground this town's door does not reach at all, and whose
		// footprint keeps off this town's
		for (const f of fits) {
			const fd = door(f % W, (f / W) | 0);
			if (fd < 0 || (dist[fd] >= 0 && dist[fd] < TOWN_WALK)) continue;
			if (blockingCells(tpl, f % W, (f / W) | 0).some(([a, b2]) => body.has(b2 * W + a))) continue;
			if (dist[fd] < 0 && !q.length) continue;
			return true;
		}
		return false;
	};
	const c0 = at.y * W + at.x;
	if (leavesRoom(c0)) return at;
	let tries = 0;
	for (const c of fits) {
		if (c === c0) continue;
		// the start moves START_MOVE tiles at most: moved 6 off its centre on a 72x72 for four, it left a treasure zone beside it empty (one monster
		// in 190 tiles, the grid's mapsight check, 2026-10-09); farther, the pair keeps the widest gap the zone holds (the lead's option a)
		if (Math.max(Math.abs(c % W - at.x), Math.abs(((c / W) | 0) - at.y)) > maxMove) continue;
		if (leavesRoom(c)) return { x: c % W, y: (c / W) | 0 };
		if (++tries >= 300) break;
	}
	return null;
}

function townNearCentre(zone, b, W, H, levelIndex, blocked, water, barriers, aim = null, keepOff = 0, hubs = null) {
	// A town that plugs a neck of its zone cuts the zone in two: in a carved cave the centre of mass can fall in a
	// tunnel the town fills from wall to wall, and everything past it was later dropped as unreachable (Coldshadow's
	// Fantasy 144 for eight, seed 1001: purple's whole zone but 326 tiles, 2026-10-02). The town goes on the first fit
	// whose gate still reaches nine tenths of the zone's open ground; when none does, on the first fit.
	const base = levelIndex * W * H;
	const open = c => zone[c] === b && !(blocked[base + c] & OCCUPIED) && !(water && water[c]) && !(barriers && barriers.has(c));
	let total = 0;
	for (let c = 0; c < W * H; c++) if (open(c)) total++;
	const tpl = OBJECT_TEMPLATES.randomTown;
	const keepsWhole = (x, y) => {
		const body = new Set(blockingCells(tpl, x, y).map(([a, b2]) => b2 * W + a));
		const seen = new Uint8Array(W * H), st = [];
		for (const [vx, vy] of visitableCells(tpl, x, y))
			for (const [dx, dy] of allowedDirs(tpl)) {
				const nx = vx + dx, ny = vy + dy, c = ny * W + nx;
				if (nx >= 0 && ny >= 0 && nx < W && ny < H && open(c) && !body.has(c) && !seen[c]) { seen[c] = 1; st.push(c); }
			}
		let n = 0;
		while (st.length) {
			const k = st.pop(), kx = k % W, ky = (k / W) | 0;
			n++;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = kx + dx, ny = ky + dy, m = ny * W + nx;
				if (nx >= 0 && ny >= 0 && nx < W && ny < H && !seen[m] && open(m) && !body.has(m)) { seen[m] = 1; st.push(m); }
			}
		}
		return n + body.size >= 0.9 * total;
	};
	// the engine's pick: the first fit nearest the centre of mass that keeps the zone whole
	const centrePick = () => {
		let first = null, tries = 0;
		for (const c of cellsByCentre(zone, b, W, H, water, aim)) {
			const x = c % W, y = (c / W) | 0;
			if (!townFitsZone(zone, b, x, y, W, H, levelIndex, blocked, barriers)) continue;
			if (!first) first = { x, y };
			if (process.env.VMAPGEN_TOWN_WHOLE === '0' || keepsWhole(x, y)) return { x, y };
			if (++tries >= 400) break;
		}
		return first;
	};
	const old = centrePick();
	if (!(keepOff > 0) || !old || !hubs || !hubs.size) return old;
	// keepOff (a start on a template): a zone bent round a neighbour has its centre of mass at the bend, against that neighbour (Jebus Cross
	// 108: green's zone an L round the hub, its town 4 tiles from the hub on three of five seeds, the engine's 13 to 25; the Reviewer's pass
	// 108). Where the engine's pick stands less than half of keepOff from a hub's ground (hubs: planLevel's zones linked to every start), the
	// town goes to the fit nearest the centre of mass that keeps keepOff tiles from every other zone and from the map's edge, or as many as any
	// fit keeps. Elsewhere, and on a template with no hub, the engine's pick stands: moving every start town shifted whole layouts (gold-front
	// and portal-guards failed, and 31 Coldshadow starts moved on 21 of the 46 Coldshadow grid maps, the Reviewer's pass 129), and counting other
	// zones only put small maps' towns on the rim.
	const depthField = (rim, from = z => z !== b) => {
		const dep = new Int32Array(W * H).fill(-1), q = [];
		for (let c = 0; c < W * H; c++) if (zone[c] >= 0 && from(zone[c])) { dep[c] = 0; q.push(c); }
		if (!q.length) return null;
		if (rim) for (let c = 0; c < W * H; c++) { const x = c % W, y = (c / W) | 0; if (dep[c] < 0 && (x === 0 || y === 0 || x === W - 1 || y === H - 1)) { dep[c] = 1; q.push(c); } }
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx, ny = y + dy, m = ny * W + nx;
				if (nx >= 0 && ny >= 0 && nx < W && ny < H && dep[m] < 0) { dep[m] = dep[c] + 1; q.push(m); }
			}
		}
		return dep;
	};
	// the distance to the hub decides whether the town moves, and a move must take it farther from the hub and keep it farther from every
	// zone and the map's edge than the engine's pick (pw_014's and pw_044's moves ended a tile nearer another zone, the Reviewer's pass 129)
	const near = depthField(false, z => hubs.has(z));
	if (!near || near[old.y * W + old.x] < 0 || 2 * near[old.y * W + old.x] >= keepOff) return old;
	const depth = depthField(true);
	// nearest the centre of mass first: a fit that keeps k tiles off is taken over a nearer one that keeps fewer, up to keepOff
	let best = null, bestK = -1, tries = 0;
	for (const c of cellsByCentre(zone, b, W, H, water, aim)) {
		const k = Math.min(keepOff, depth[c] < 0 ? keepOff : depth[c]);
		if (k <= bestK) continue;
		const x = c % W, y = (c / W) | 0;
		if (!townFitsZone(zone, b, x, y, W, H, levelIndex, blocked, barriers)) continue;
		if (process.env.VMAPGEN_TOWN_WHOLE === '0' || keepsWhole(x, y)) { best = { x, y }; bestK = k; if (k >= keepOff) break; }
		else if (++tries >= 400) break;
	}
	const o = old.y * W + old.x;
	return best && bestK > Math.min(keepOff, depth[o]) && near[best.y * W + best.x] > near[o] ? best : old;
}

/**
 * A fixed template's own neutralTowns counts, scaled by the player's Neutral
 * town biomes setting (K, 2026-09-28: Jebus Cross at townRatio 0 still
 * placed its authored 2, the slider silently ignored for every fixed
 * template - the same principle as C1, a setting never goes silently
 * overridden). Scaled against the slider's own default so a template's
 * calibrated count is unchanged at the default and responds either way past it.
 */
function neutralTownScale(p) {
	return p.townRatio / BIOME_DEFAULTS.townRatio;
}

/**
 * Rich zones (richPlacement; 2026-10-16, the Template Factory's coverage table: the richest zone is the best-linked one in 62 of the
 * engine's 181 templates and touches two or more starts in 45): where the richest zones go. 0 Far (the free layout's rule: the farthest from
 * the starts; on a template its own), 1 Centre, 2 Between the starts, 3 Random (the seed picks 0, 1 or 2). Returns the mode in force and,
 * for 1 and 2, a key per zone id in `ids`, lower for a better place for riches (null for 0): the distance of the zone's land centroid from
 * the map's centre, or for Between how unevenly it sits between its two nearest starts plus a third of their distance (a level with
 * fewer than two starts ranks by distance from the centre).
 */
function richKeys(p, zone, W, H, starts, ids, water = null, seed = 1) {
	let mode = Math.round(Number(p.richPlacement) || 0);
	if (mode === 3) mode = (Math.imul((Number(seed) || 1) >>> 0, 2246822519) >>> 13) % 3;
	if (process.env.VMAPGEN_RICH_PLACEMENT === '0' || !(mode === 1 || mode === 2)) return { mode: 0, key: null };
	const sx = new Map(), sy = new Map(), n = new Map();
	for (let c = 0; c < W * H; c++) {
		if (water && water[c]) continue;
		const z = zone[c];
		sx.set(z, (sx.get(z) || 0) + c % W); sy.set(z, (sy.get(z) || 0) + ((c / W) | 0)); n.set(z, (n.get(z) || 0) + 1);
	}
	const key = new Map();
	for (const i of ids) {
		if (!n.get(i)) { key.set(i, Infinity); continue; }
		const cx = sx.get(i) / n.get(i), cy = sy.get(i) / n.get(i);
		const centre = Math.hypot(cx - W / 2, cy - H / 2);
		if (mode === 1 || starts.length < 2) { key.set(i, centre); continue; }
		const d = starts.map(s => Math.hypot(s.x - cx, s.y - cy)).sort((a, b) => a - b);
		key.set(i, (d[1] - d[0]) + (d[0] + d[1]) / 3);
	}
	return { mode, key };
}

function scaledNeutralTowns(z, p) {
	const nt = z.neutralTowns || {};
	const scale = neutralTownScale(p);
	return { castles: Math.round((nt.castles || 0) * scale), towns: Math.round((nt.towns || 0) * scale) };
}

/**
 * The neutral towns a map smaller than the template's own smallest keeps, zone id -> how many of its neutral town
 * wishes stay (castles before towns). The engine never builds such a map; ours kept every town the template names,
 * so a 72x72 one-level Coldshadow's Fantasy held 25 towns, 4.82 per 1000 tiles against the engine's 0.60 at 144 two
 * levels, and a start rode to 6-12 of them by day 2 against the engine's 2-3 (K, 2026-10-04: "i got a SEVERELY
 * advantaged spawn with like 4 castles in 2-day's ride. we need slightly more balance in place"). The neutral towns
 * outside the seated starts scale by the area shortfall itself: the engine's own templates made at 36 to 108 hold
 * 0.69-2.31 towns per 1000 tiles, which this lands in (72 one level about 1.35, 108 one level 0.9, 36 two levels 2.1);
 * the square root (the rich piles' and link guards' rule) left 72 one level at 1.93. The stand-in towns of start zones
 * with no player go first, then the rest one zone at a time, the zone with most left first. A seated start's zone
 * keeps every town, and a zone's loot is untouched. Returns null when nothing changes. VMAPGEN_TOWN_SCALE=0 off.
 */
function keptNeutralTowns(p, playerStarts, W, H) {
	if (process.env.VMAPGEN_TOWN_SCALE === '0' || !p.zonePlan || !p.zonePlan.minTiles) return null;
	const levels = (p.zonePlan.perLevel || [[]]);
	const f = W * H * levels.length / p.zonePlan.minTiles;
	if (f >= 1) return null;
	const zones = levels.flat().filter(z => !(z.owner && startOfOwner(playerStarts, z.owner)))
		.sort((a, b) => Number(a.id) - Number(b.id));
	const scale = neutralTownScale(p);
	const wishes = [];       // [zone id, castle?, stand-in?]
	for (const z of zones) {
		const seated = false;
		const pt = z.playerTowns || {}, nt = scaledNeutralTowns(z, p);
		const n = [];
		if (!seated) {
			for (let k = Math.round((pt.castles || 0) * scale); k > 0; k--) n.push([z.id, true, true]);
			for (let k = Math.round((pt.towns || 0) * scale); k > 0; k--) n.push([z.id, false, true]);
		}
		for (let k = nt.castles || 0; k > 0; k--) n.push([z.id, true, false]);
		for (let k = nt.towns || 0; k > 0; k--) n.push([z.id, false, false]);
		wishes.push(...n);
	}
	let drop = wishes.length - Math.max(0, Math.round(wishes.length * f));
	const keep = new Map(zones.map(z => [z.id, wishes.filter(w => w[0] === z.id).length]));
	// stand-ins first, then one town a zone at a time over the rest, the zone with most left first
	// S037 (K, 2026-11-05: "neutral towns should be what empty starts are"; the lead's order 2026-11-22): a start zone no player takes keeps one town whatever the scale, the first stand-in; the
	// drop falls on the other neutral towns instead, so the map's total stays where the area shortfall puts it. VMAPGEN_SPARE_TOWN=0 gives the earlier drop (stand-ins first).
	const spareTown = process.env.VMAPGEN_SPARE_TOWN !== '0', floorOf = new Map();
	if (spareTown) for (const w of wishes) if (w[2] && !floorOf.has(w[0])) floorOf.set(w[0], 1);
	const spareFirst = new Set(); const spareLeft = new Map(floorOf);
	for (const w of wishes) if (w[2] && spareLeft.get(w[0])) { spareFirst.add(w); spareLeft.set(w[0], 0); }
	for (const w of wishes.filter(w => w[2] && !spareFirst.has(w))) if (drop > 0) { keep.set(w[0], keep.get(w[0]) - 1); drop--; }
	while (drop > 0) {
		const z = [...keep].filter(([id, n]) => n > (floorOf.get(id) || 0)).sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))[0];
		if (!z) break;
		keep.set(z[0], z[1] - 1); drop--;
	}
	return keep;
}

/**
 * The mines a map smaller than the template's own smallest keeps, zone id -> { resource: count }, for zones outside
 * the seated starts (those keep every mine, their starter sawmill and ore pit included). Same rule and same reason as
 * keptNeutralTowns: Coldshadow's Fantasy kept all its mines on a 72x72 map, and with guards ignored one start owned
 * 20-80 more by day 5 (tools/geometry/travelweb.js, 2026-10-04). They scale by the area ratio; one mine at a time goes
 * from the zone with most left, its most plentiful resource first, so a zone keeps its variety. Returns null when
 * nothing changes. VMAPGEN_MINE_SCALE=0 off.
 */
/** VMAPGEN_LEAK_AT="x,y;x,y" (level VMAPGEN_LEAK_L, 0): at each checkpoint, whether those tiles are blocked, barrier,
 * and what stands there; for tracing which pass opens a wall between zones. */
function leakTrace(label, blocked, W, H, l, objects, barriers) {
	const at = process.env.VMAPGEN_LEAK_AT;
	if (!at || l !== Number(process.env.VMAPGEN_LEAK_L || 0)) return;
	const out = at.split(';').map(s => s.split(',').map(Number)).map(([x, y]) => {
		const c = y * W + x;
		const occ = blocked ? ((blocked[l * W * H + c] & OCCUPIED) ? 'occ' : 'free') : '?';
		const objs = (objects || []).filter(o => (o.l || 0) === l && o.template && o.template.mask
			&& blockingCells(o.template, o.x, o.y).some(([fx, fy]) => fx === x && fy === y)).map(o => o.type).join('+');
		return `${x},${y} ${occ}${barriers && barriers.has(c) ? ' barrier' : ''}${objs ? ' ' + objs : ''}`;
	});
	console.error(`[leak] L${l} ${label}: ${out.join(' | ')}`);
}

const MINE_DROP_ORDER = ['wood', 'ore', 'mercury', 'sulfur', 'crystal', 'gems', 'gold'];
/**
 * The ground a doorway guard keeps off around each start's town: the town's
 * blocking cells and two tiles round the ground before its gate. A doorway
 * guard two tiles off ringed the only row below a start's front, and the start
 * had its own town behind a guard (36x36 eight players seed 901, Opus
 * Reviewer 2026-10-09).
 */
function startTownCells(playerStarts, W, H) {
	const townCells = new Set();
	for (const st of playerStarts) {
		for (const [a, b] of blockingCells(OBJECT_TEMPLATES.randomTown, st.x, st.y)) townCells.add(b * W + a);
		for (const [vx, vy] of visitableCells(OBJECT_TEMPLATES.randomTown, st.x, st.y))
			for (const [dx, dy] of allowedDirs(OBJECT_TEMPLATES.randomTown))
				for (let ry = -2; ry <= 2; ry++)
					for (let rx = -2; rx <= 2; rx++) {
						const nx = vx + dx + rx, ny = vy + dy + ry;
						if (nx >= 0 && ny >= 0 && nx < W && ny < H) townCells.add(ny * W + nx);
					}
	}
	return townCells;
}

/**
 * Each doorway guard whose cell is taken moves to the nearest cell of its own
 * doorway that is not. Returns [guard, its old cell] for each guard moved.
 */
function moveDoorGuards(guards, openings, taken, W, levelIndex) {
	const moved = [];
	for (const g of guards) {
		if (!taken(g.cell)) continue;
		const o = openings.find(q => q.hole.includes(g.cell));
		if (!o) continue;
		const at = o.hole.indexOf(g.cell);
		const open = o.hole.map((c, i) => [c, Math.abs(i - at)])
			.filter(([c]) => !taken(c))
			.sort((a, b) => a[1] - b[1]);
		if (process.env.VMAPGEN_GUARDCELL_TRACE)
			console.error(`[guardcell] level ${levelIndex} doorway ${g.edge.join('-')}: (${g.cell % W},${(g.cell / W) | 0}) taken, `
				+ (open.length ? `moved to (${open[0][0] % W},${(open[0][0] / W) | 0})` : `no other cell in its ${o.hole.length}`));
		if (open.length) { moved.push([g, g.cell]); g.cell = open[0][0]; }
	}
	return moved;
}

/**
 * The Mines slider on a template map: its mines per zone (already scaled to the map's size by keptMines) times the slider, 1x being
 * the template's own count, so the slider adjusts around the default for the template and size, as the Neutral town slider does
 * (neutralTownScale). The fraction left over carries to the next resource of the zone, so 0.5x halves a zone's mines and does not
 * round every single mine up. VMAPGEN_MINE_SLIDER=0 leaves the template's count.
 */
function scaledMines(mines, density) {
	const d = Number(density);
	if (!mines || !Number.isFinite(d) || d === 1 || process.env.VMAPGEN_MINE_SLIDER === '0') return mines;
	const out = {};
	let carry = 0;
	for (const [res, n] of Object.entries(mines)) {
		const want = (n || 0) * d + carry;
		const k = Math.max(0, Math.floor(want + 1e-9));
		carry = want - k;
		out[res] = k;
	}
	return out;
}
function keptMines(p, playerStarts, W, H) {
	if (process.env.VMAPGEN_MINE_SCALE === '0' || !p.zonePlan || !p.zonePlan.minTiles) return null;
	const levels = (p.zonePlan.perLevel || [[]]);
	const f = W * H * levels.length / p.zonePlan.minTiles;
	if (f >= 1) return null;
	const zones = levels.flat().filter(z => !(z.owner && startOfOwner(playerStarts, z.owner)))
		.sort((a, b) => Number(a.id) - Number(b.id));
	const keep = new Map(zones.map(z => [z.id, { ...(z.mines || {}) }]));
	const total = [...keep.values()].reduce((a, m) => a + Object.values(m).reduce((b, n) => b + (n || 0), 0), 0);
	let drop = total - Math.round(total * f);
	const left = m => Object.values(m).reduce((b, n) => b + (n || 0), 0);
	while (drop > 0) {
		const z = [...keep].filter(([, m]) => left(m) > 0).sort((a, b) => left(b[1]) - left(a[1]) || Number(a[0]) - Number(b[0]))[0];
		if (!z) break;
		const m = z[1];
		const res = Object.keys(m).filter(r => m[r] > 0)
			.sort((a, b) => m[b] - m[a] || MINE_DROP_ORDER.indexOf(a) - MINE_DROP_ORDER.indexOf(b))[0];
		m[res]--; drop--;
	}
	return keep;
}

function planLevel({ W, H, levelIndex, playerStarts, alignPlayers, towns,
	params, terrainShortIds, tileIdsByShort, numTiles, blocked, underground,
	objectPools, terrainInfo }) {
	setPhaseLevel(levelIndex);
	const p = { ...BIOME_DEFAULTS, ...params };
	const rng = xorshift((params.seed || 1) + levelIndex * 911 + (underground ? 17 : 0));

	// Surface water (water.js), built by the caller before the starts were
	// fixed. It is occupied ground from the first pass on, the way an
	// underground level's rock is, so nothing is ever placed on it; zones
	// partition the land it leaves and meet only on land.
	const water = levelIndex === 0 && !underground && p.waterMask ? p.waterMask : null;
	p.water = water;
	let landCells = W * H;
	if (water) {
		for (let c = 0; c < W * H; c++)
			if (water[c]) { blocked[levelIndex * W * H + c] |= OCCUPIED; landCells--; }
		console.error(`[gen] level ${levelIndex}: ${W * H - landCells} cells of water `
			+ `(${(100 * (W * H - landCells) / (W * H)).toFixed(1)}%)`);
	}

	// Template mode: params.zonePlan carries the RMG template's zones for this
	// level (index == biome index) plus its connection graph. Zone layout,
	// class, terrain and borders all follow the template instead of the
	// free-running ratios.
	const tplZones = p.zonePlan && p.zonePlan.perLevel[levelIndex];
	let zone, seeds, classes, edgeInfo, unfulfilled, zdist = null;
	const tplConns = tplZones ? p.zonePlan.connections
		.filter(c => c.aRef && c.bRef
			&& c.aRef.l === levelIndex && c.bRef.l === levelIndex)
		.map(c => ({ ...c, a: c.aRef.i, b: c.bRef.i })) : [];
	// the links a shared border has to carry (guarded and wide), and those the
	// template always wants as a monolith pair (forcePortal); fictive and
	// repulsive links only steer the layout (template.js buildZonePlan)
	const landConns = tplConns.filter(isLandLink);
	const forcedPortals = tplConns.filter(c => c.type === 'forcePortal');
	phase('sculpt');
	if (tplZones && tplZones.length) {
		// p.layoutSeed: the layout drawn again on an island map whose final layout failed its check (generate.js layoutCheck)
		const cluster = p.layoutAnchors || water || p.zonePlan.perLevel.length !== 1 ? null
			: surfaceCluster(tplZones, tplConns, W, H, levelIndex, new Set((p.zonePlan.zones || []).filter(z => z.forcedLevel === 'underground').map(z => z.id)), playerStarts);
		const best = chooseTemplateLayout({ tplZones, tplConns, W, H, playerStarts, water,
			seed: p.layoutSeed || params.seed || 1, levelIndex, p,
			preset: p.zonePlan.presetSeeds && p.zonePlan.presetSeeds[levelIndex],
			anchors: p.layoutAnchors || cluster, chainFirst: !!cluster,
			// held dragon islands are whole zones of their own; a crossroads island's zone keeps a shore piece too (settleZonesOnLand)
			hubs: water && p.hubCells && p.hubCells.length && !p.islesHeld ? p.hubCells : null });
		({ seeds, zone } = best);
		if (best.tries > 1)
			console.error(`[gen] level ${levelIndex}: ${best.k < 0 ? 'the free layout the starts came from' : `zone layout ${best.k + 1} of ${best.tries}`} kept, `
				+ `${best.missing} of ${best.links} template links without a shared border`);
		classes = tplZones.map(z => {
			// a start zone for a player the map does not have becomes a
			// prize zone with a neutral town rather than a dead start
			if ((z.type === 'playerStart' || z.type === 'cpuStart')
				&& !startOfOwner(playerStarts, z.owner)) return BIOME_CLASS.HIGH_LOOT;
			return ZONE_CLASS[z.type] || BIOME_CLASS.STANDARD;
		});
	} else {
		// Biome count scales with area; Nostalgia-style ~1 biome per 400 cells,
		// clamped so small maps still get structure. zoneCells and zoneCap are
		// the player's biome-size levers (defaults 400 and 300; zoneCap only
		// binds if a player pulls it below what zoneCells implies for this
		// map, or at the extreme of a huge map with a tiny zoneCells).
		// With water the count follows the land: zoneCells is dry ground per zone.
		// The starts first: each takes its share of the land (startZoneShare,
		// biomes.js), and the other zones split the rest at zoneCells each. Each start's cap (MAX_START_SHARE) grows with the Start biome
		// size lever above its default, so the lever still moves a two- or three-player map (2026-10-16).
		const startCells = playerStarts.length
			? Math.min(p.startZoneShare / playerStarts.length, MAX_START_SHARE * Math.max(1, (Number(p.startZoneShare) || 0.5) / 0.5)) * landCells : 0;
		const target = Math.max(playerStarts.length + 2,
			Math.min(p.zoneCap, playerStarts.length + Math.round(
				(landCells - playerStarts.length * startCells) / Math.max(50, p.zoneCells))));
		// On a dry surface level the map draws whether its middle area is the largest (middle.js, S484). VMAPGEN_MIDDLE_DRAW=0 takes the layout as it comes.
		const lay = r => partitionBiomes(W, H, playerStarts, target, r, p, water, startCells);
		if (!water && !underground && process.env.VMAPGEN_MIDDLE_DRAW !== '0') {
			const m = require('./middle').layMiddle({ W, H, seed: params.seed, rng, lay });
			({ zone, seeds } = m);
			console.error(`[gen] level ${levelIndex}: middle area drawn ${m.largest ? 'the largest' : 'smaller than the largest'}, it is ${m.ratio.toFixed(2)} of the largest (layout ${m.tries})`);
		} else ({ zone, seeds } = lay(rng));
		if (water) {
			settleZonesOnLand(zone, seeds, W, H, water);
			// A zone that is not a start and holds under 35% of the middle zone's land (or under 20 land tiles) goes into the neighbour it
			// shares the most border with, its sea and land both: a seed drawn on a scrap of shore kept a few tiles of land and the sea round
			// them (the Template Factory's pairwise grid, 2026-10-16: 180x180 five players at 60% water, a zone of 4% land; 108x108 seven
			// players, 12%). The map gives up a zone, never a setting; the zones after it are renumbered. VMAPGEN_STARVED_ZONE_MERGE=0 off.
			if (process.env.VMAPGEN_STARVED_ZONE_MERGE !== '0') {
				let merged = 0;
				for (let round = 0; round < seeds.length; round++) {
					const landOf = new Array(seeds.length).fill(0);
					for (let c = 0; c < W * H; c++) if (!water[c] && zone[c] >= 0) landOf[zone[c]]++;
					const rest = landOf.filter((_, i) => !seeds[i].player).slice().sort((a, b) => a - b);
					if (rest.length < 2) break;
					const mid = rest[rest.length >> 1];
					let worst = -1;
					for (let i = 0; i < seeds.length; i++)
						if (!seeds[i].player && (landOf[i] < 0.35 * mid || landOf[i] < 20) && (worst < 0 || landOf[i] < landOf[worst])) worst = i;
					if (worst < 0) break;
					const border = new Map();
					for (let c = 0; c < W * H; c++) {
						if (zone[c] !== worst) continue;
						const x = c % W, y = (c / W) | 0;
						for (const d of [x + 1 < W ? c + 1 : -1, x > 0 ? c - 1 : -1, c + W < W * H ? c + W : -1, c - W >= 0 ? c - W : -1])
							if (d >= 0 && zone[d] >= 0 && zone[d] !== worst) border.set(zone[d], (border.get(zone[d]) || 0) + 1);
					}
					let into = -1, best = 0;
					for (const [j, n] of border) if (n > best || (n === best && j < into)) { into = j; best = n; }
					if (into < 0) break;
					for (let c = 0; c < W * H; c++) {
						if (zone[c] === worst) zone[c] = into;
						if (zone[c] > worst) zone[c]--;
					}
					seeds.splice(worst, 1);
					merged++;
				}
				if (merged) console.error(`[gen] level ${levelIndex}: ${merged} zone(s) with too little land joined their neighbours`);
			}
			const land = new Array(seeds.length).fill(0);
			for (let c = 0; c < W * H; c++) if (!water[c]) land[zone[c]]++;
			console.error(`[gen] level ${levelIndex}: ${seeds.length} zones on `
				+ `${landCells} land cells, smallest ${Math.min(...land)}, `
				+ `largest ${Math.max(...land)}`);
		}
		// A free layout's start owns the ground its town stands on: the footprint, the visiting tile and two steps out of its gate go to the
		// start's own zone before the walls are drawn. The domain warp moves where a cell is measured from by up to a third of the zone
		// spacing, so a start's own cell could fall to a neighbour, and the gate check in the capitals phase read the start's zone off that
		// cell (36x36 eight players seed 901: red's (4,4) and orange's gate (2,18) in high-loot zone 9, both towns behind a guard by mapsight;
		// 44 of 359 free maps on disk had a start cell outside its own zone). VMAPGEN_START_GROUND=0 off.
		if (process.env.VMAPGEN_START_GROUND !== '0') {
			const tpl = OBJECT_TEMPLATES.randomTown, dirs = allowedDirs(tpl);
			let taken = 0;
			playerStarts.forEach((s, i) => {
				const cells = require('./content').footprintCells(tpl, s.x, s.y).map(([x, y]) => [x, y]);
				for (const [vx, vy] of visitableCells(tpl, s.x, s.y))
					for (const [dx, dy] of dirs) cells.push([vx + dx, vy + dy], [vx + 2 * dx, vy + 2 * dy]);
				for (const [x, y] of cells) {
					if (x < 0 || y < 0 || x >= W || y >= H) continue;
					const c = y * W + x;
					if ((water && water[c]) || zone[c] === i) continue;
					zone[c] = i;
					taken++;
				}
			});
			// The town's patch can lie apart from the zone's body, and the pass that keeps each zone whole keeps the piece under the start and
			// gives the rest away (pw_017_144p7f, 144 one level, eight starts: pink's (72,4) lay in zone 3 with its own zone five tiles off, and
			// its zone went from 1425 tiles to 19; the Opus Reviewer on f4c26fc). The shortest way from the patch to the zone's largest piece,
			// three tiles wide and up to 16 steps, goes to the start as well. VMAPGEN_START_GROUND_JOIN=0 off.
			if (process.env.VMAPGEN_START_GROUND_JOIN !== '0')
				playerStarts.forEach((s, i) => {
					const N = W * H, comp = new Int32Array(N).fill(-1), sizes = [];
					for (let c0 = 0; c0 < N; c0++) {
						if (zone[c0] !== i || comp[c0] >= 0) continue;
						const id = sizes.length, q = [c0];
						comp[c0] = id;
						for (let h = 0; h < q.length; h++) {
							const x = q[h] % W, y = (q[h] / W) | 0;
							for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
								const u = x + dx, v = y + dy, m = v * W + u;
								if (u >= 0 && v >= 0 && u < W && v < H && zone[m] === i && comp[m] < 0) { comp[m] = id; q.push(m); }
							}
						}
						sizes.push(q.length);
					}
					const home = comp[s.y * W + s.x];
					if (home < 0) return;
					let big = -1;
					sizes.forEach((n, id) => { if (id !== home && (big < 0 || n > sizes[big])) big = id; });
					if (big < 0 || sizes[big] <= sizes[home]) return;
					const prev = new Int32Array(N).fill(-2), steps = new Int32Array(N), q = [];
					for (let c = 0; c < N; c++) if (comp[c] === home) { prev[c] = -1; q.push(c); }
					let hit = -1;
					for (let h = 0; h < q.length; h++) {
						const c = q[h];
						if (comp[c] === big) { hit = c; break; }
						if (steps[c] >= 16) continue;
						const x = c % W, y = (c / W) | 0;
						for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
							const u = x + dx, v = y + dy, m = v * W + u;
							if (u < 0 || v < 0 || u >= W || v >= H || prev[m] !== -2 || (water && water[m])) continue;
							prev[m] = c; steps[m] = steps[c] + 1; q.push(m);
						}
					}
					if (hit < 0) return;
					for (let c = prev[hit]; c >= 0 && comp[c] !== home; c = prev[c]) {
						const x = c % W, y = (c / W) | 0;
						for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
							const u = x + dx, v = y + dy, m = v * W + u;
							if (u < 0 || v < 0 || u >= W || v >= H || zone[m] === i || (water && water[m])) continue;
							zone[m] = i;
							taken++;
						}
					}
				});
			if (taken) {
				if (!water && process.env.VMAPGEN_ZONE_WHOLE !== '0') zonesWhole(zone, W, H, seeds);
				console.error(`[gen] level ${levelIndex}: ${taken} cell(s) under the starts' towns and before their gates given to their own zones`);
			}
		}
		zdist = zoneDistances(seeds, biomeEdges(zone, W, H, seeds.length, water));
		// class assignment orders non-player zones by physical distance from
		// the starts - near is poor, far is rich, like a template's
		// playerStart vs treasure zones. Graph hops said "far" about zones
		// that sat right beside a start, so the 950/cell budget landed in the
		// near band while the true far cells ran standard: the corpus
		// distance-vs-value gradient is measured in cells, not hops.
		const rk = richKeys(p, zone, W, H, playerStarts, seeds.map((_, i) => i), water, params.seed);
		classes = assignClasses(seeds, p, rng,
			physZoneDistances(zone, W, H, playerStarts, water, !!p.waterIslands), rk.key);
		if (rk.key) console.error(`[gen] level ${levelIndex}: Rich zones ${rk.mode === 1 ? 'Centre' : 'Between the starts'}: treasure zones ${classes.map((c, i) => c === BIOME_CLASS.HIGH_LOOT ? i : -1).filter(i => i >= 0).join(', ')}`);
	}
	phase('lands');
	const biomeTerrain = assignTerrains(classes, terrainShortIds, rng,
		terrainInfo, underground,
		tplZones || null);

	// A player start takes its rolled faction's native terrain across the
	// whole home biome - the engine's matchTerrainToTown. A terrain that
	// cannot appear on this layer demotes the way the engine demotes it:
	// dirt on the surface, subterranean underground. Two starts sharing
	// one biome keep the first winner; the second keeps the class draw.
	const nativeClaims = new Map();
	for (const s of playerStarts) {
		if (!s.native) continue;
		let shortId = null;
		for (const [id, t] of terrainInfo || [])
			if (t.identifier === s.native && String(t.name).startsWith('core:'))
				{ shortId = id; break; }
		if (!shortId)
			for (const [id, t] of terrainInfo || [])
				if (t.identifier === s.native) { shortId = id; break; }
		if (!shortId || !terrainShortIds.includes(shortId)) {
			console.error(`[gen] level ${levelIndex}: no terrain named `
				+ `"${s.native}" indexed for ${s.color}'s faction - `
				+ 'keeping the class draw');
			continue;
		}
		const layer = underground ? 'underground' : 'surface';
		const t = terrainInfo.get(shortId);
		if (!(t.allowedLayers || []).includes(layer)) {
			const fb = layer === 'surface' ? 'dirt' : 'subterra';
			for (const [id, t2] of terrainInfo)
				if (t2.identifier === fb) { shortId = id; break; }
		}
		const b = zone[s.y * W + s.x];
		// S654 (Opus Map Vision on Golems Aplenty 72 four players: zone 1 left its terrainTypes dirt or grass on 11 of 20 of ours, never on stock's): a start zone whose template says
		// matchTerrainToTown false keeps the template's own list (the class draw above), not its player's faction terrain (the engine's TerrainPainter honours it). Always on.
		if (tplZones && tplZones[b] && tplZones[b].matchTerrainToTown === false) continue;
		if (nativeClaims.has(b)) {
			console.error(`[gen] level ${levelIndex}: ${s.color}'s start `
				+ `shares biome ${b} with ${nativeClaims.get(b)} - `
				+ 'keeping the class draw');
			continue;
		}
		nativeClaims.set(b, s.color);
		biomeTerrain[b] = shortId;
	}

	// Every other template zone rolls its town type first and is painted that
	// faction's native terrain, as the engine does it (TownPlacer::placeTowns,
	// then TerrainPainter::initTerrainType under matchTerrainToTown, on by
	// default): a zone with towns rolls one of the factions it allows, one
	// without stays neutral one time in four and rolls one otherwise. A neutral
	// zone, or one with matchTerrainToTown off, keeps the even draw above. The
	// roll is also the zone's first town (zoneMeta.townType, content.js).
	const zoneTownType = [];
	const tp = objectPools && objectPools.towns;
	if (tplZones && tp && tp.factions && process.env.VMAPGEN_TPL_TERRAIN !== 'class') {
		const layer = underground ? 'underground' : 'surface';
		const unscope = s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase();
		const terrainNamed = name => {
			let any = null;
			for (const [id, t] of terrainInfo || []) {
				if (unscope(t.identifier) !== name || !terrainShortIds.includes(id)) continue;
				if (String(t.name).startsWith('core:')) return id;
				any = any || id;
			}
			return any;
		};
		tplZones.forEach((z, i) => {
			if (z.owner && startOfOwner(playerStarts, z.owner)) return;   // a start: its player's faction
			const types = zoneTownTypes(z, tp.factions);
			if (!types.length) return;
			const nt = scaledNeutralTowns(z, p);
			const towns = (nt.castles || 0) + (nt.towns || 0);
			const faction = towns || rng() >= 0.25 ? types[(rng() * types.length) | 0] : null;
			zoneTownType[i] = faction;
			if (!faction || !faction.native || z.matchTerrainToTown === false || nativeClaims.has(i)) return;
			let id = terrainNamed(unscope(faction.native));
			if (!id) return;
			if (!((terrainInfo.get(id) || {}).allowedLayers || []).includes(layer))
				id = terrainNamed(underground ? 'subterra' : 'dirt') || id;
			biomeTerrain[i] = id;
		});
	}

	// Per-zone fill overrides for template mode. Town counts come from
	// playerTowns/neutralTowns (the start castle is already emitted at the
	// start cell, so it is discounted); mines and monsters pass through with
	// the engine's names translated in fillBiome; treasure bands become a
	// loot multiplier against the template's own median zone.
	// each zone's town type as the engine's treasure piles see it: the owner's
	// faction in a start zone, the rolled one elsewhere, neutral for a zone that
	// rolled none; and how many zones share it, which prices its dwellings
	// (TreasurePlacer::addDwellings; counted on this level, the level below
	// not being rolled yet)
	const zoneFaction = tplZones ? tplZones.map((z, i) => {
		const ownerStart = z.owner && startOfOwner(playerStarts, z.owner);
		const tp = objectPools && objectPools.towns;
		const f = ownerStart && tp && tp.pinned ? tp.pinned.get(ownerStart.color) : zoneTownType[i];
		return f && f.bare ? f.bare : 'neutral';
	}) : [];
	const townKeep = tplZones ? keptNeutralTowns(p, playerStarts, W, H) : null;
	const mineKeep = tplZones ? keptMines(p, playerStarts, W, H) : null;
	if (mineKeep && levelIndex === 0) {
		const all = [...mineKeep.values()].reduce((a, m) => a + Object.values(m).reduce((b, n) => b + (n || 0), 0), 0);
		console.error(`[gen] template accommodation: a map smaller than the template's smallest keeps ${all} mine(s) outside the seated starts (VMAPGEN_MINE_SCALE=0 keeps them all)`);
	}
	if (townKeep && levelIndex === 0) {
		const all = [...townKeep.values()].reduce((a, b) => a + b, 0);
		console.error(`[gen] template accommodation: a map smaller than the template's smallest keeps ${all} neutral town(s) (VMAPGEN_TOWN_SCALE=0 keeps them all)`);
	}
	// Treasure biomes and Open low-loot biomes on a template (K, 2026-10-05: every lever acts on every template; both read the free layout only):
	// the zones stay, their treasure grows or shrinks. 0.25 is the template's own. A treasure zone's bands (piles and so the guards sized from them)
	// run at 0.5 + 0.5 x ratio / 0.25 of their value (0 half, 0.5 one and a half, 1 two and a half); a junction zone, the template's light-loot
	// ground, at 1 / (0.5 + 0.5 x ratio / 0.25) (0 twice, 1 two fifths). Start zones are not touched.
	const lootLeaned = z => {
		const hi = Number.isFinite(Number(p.highLootRatio)) ? Number(p.highLootRatio) : 0.25;
		const lo = Number.isFinite(Number(p.lowLootRatio)) ? Number(p.lowLootRatio) : 0.25;
		const f = z.type === 'treasure' ? Math.max(0.5, Math.min(2.5, 0.5 + 0.5 * hi / 0.25))
			: z.type === 'junction' ? Math.max(0.4, Math.min(2, 1 / (0.5 + 0.5 * lo / 0.25))) : 1;
		if (Math.abs(f - 1) < 1e-9 || !(z.treasure || []).length) return z;
		return { ...z, treasure: z.treasure.map(b => ({ ...b, min: Math.round(b.min * f), max: Math.round(b.max * f) })) };
	};
	// S557 (K, 2026-11-27, on S037: the start zones no player takes "should become flexible ... can be manipulated to make room for other desired player
	// settings"): the ground each zone has left once the water and the other levers have cut it, so a spare start zone's towns can yield to it below.
	const landOf = tplZones ? new Int32Array(tplZones.length) : null;
	if (landOf) for (let c = 0; c < W * H; c++) if (zone[c] >= 0 && zone[c] < landOf.length && !(water && water[c])) landOf[zone[c]]++;
	const zoneMeta = tplZones && tplZones.map((z0, zi) => {
		const z = lootLeaned(z0);
		const ownerStart = z.owner && startOfOwner(playerStarts, z.owner);
		const townWishes = [];
		const pt = z.playerTowns || {}, nt = scaledNeutralTowns(z, p);
		// in the engine's order (TownPlacer::placeTowns): the owner's castles
		// and towns, then neutral castles, then neutral towns; a castle starts
		// with its fort. A start zone past the player count has no owner: its
		// own playerTowns becomes a neutral town instead of a player's
		// (TownPlacer, "no player - randomize town"), and that substitution
		// had never gone through the slider either - K hit it directly,
		// 2026-09-28, Jebus Cross at 2 players Large: 0% and 25% left the same
		// 2 neutral towns unmoved, one from each spare start, since this reads
		// playerTowns, not neutralTowns, and scaledNeutralTowns only touches
		// the latter. Scaled the same way now, the owned case untouched (a
		// real player's own extra castle has nothing to do with this slider).
		if (ownerStart) {
			for (let k = Math.max(0, (pt.castles || 0) - 1); k > 0; k--)
				townWishes.push({ owner: ownerStart.color, fort: true });
			for (let k = pt.towns || 0; k > 0; k--)
				townWishes.push({ owner: ownerStart.color, fort: false });
		}
		const neutral = [];
		for (let k = nt.castles || 0; k > 0; k--)
			neutral.push({ owner: null, fort: true });
		for (let k = nt.towns || 0; k > 0; k--)
			neutral.push({ owner: null, fort: false });
		const standIn = [];
		if (!ownerStart) {
			const scale = neutralTownScale(p);
			for (let k = Math.round((pt.castles || 0) * scale); k > 0; k--)
				standIn.push({ owner: null, fort: true });
			for (let k = Math.round((pt.towns || 0) * scale); k > 0; k--)
				standIn.push({ owner: null, fort: false });
			// S037: a start zone no player takes holds a neutral town whenever the neutral town scale is above 0, however the rounding falls (VMAPGEN_SPARE_TOWN=0 off)
			if (!standIn.length && scale > 0 && (pt.castles || pt.towns) && process.env.VMAPGEN_SPARE_TOWN !== '0')
				standIn.push({ owner: null, fort: !!pt.castles });
		}
		// a map smaller than the template's smallest keeps fewer (keptNeutralTowns): the stand-ins go first
		const kept = process.env.VMAPGEN_SPARE_TOWN === '0' ? [...neutral, ...standIn] : [...standIn, ...neutral];   // S037: the stand-in stays when a smaller map trims the zone
		if (townKeep && townKeep.has(z.id)) kept.length = Math.min(kept.length, townKeep.get(z.id));
		// S557 (K, 2026-11-27, on S037: "their state in the generator should become flexible ... can be manipulated to make room for other desired player settings"):
		// a start zone no player takes yields its towns to the ground it has left, at the densest a zone of the engine's own templates holds neutral towns, 2.51 to
		// every 1000 tiles (the 90th percentile over the 1,014 neutral-town zones of its 179 templates at each template's smallest map; median 1.03), and never
		// below one: the stand-in stays, the zone's neutral towns go first. On a dry map the zone is far above that and nothing changes; a zone the water or the
		// start share cut to a strip keeps one or two towns, not three on 234 tiles.
		// The surplus towns are still put down (marked `yields`), so every draw the map makes is the one it always made and no other zone moves (the first build cut the list
		// here: the zone's own fill drew less and everything after it was rolled again, 1,607 of 1,822 objects on Jebus 108 water 0.45 seed 2; the fill alone drawn alike
		// still left scenery, pickups and guards re-rolled by the passes after it, 972 of 2,224 on Jebus 108 water 0.3 seed 2). generate.js takes them off at the write.
		if (!ownerStart && /^(playerStart|cpuStart)$/.test(z.type) && kept.length > 1) for (const w of kept.slice(Math.min(kept.length, Math.max(1, Math.round(landOf[zi] * 2.51 / 1000))))) w.yields = true;
		// in the engine's order: a stand-in (the start's own castle) before the zone's neutral towns
		townWishes.push(...kept.filter(w => standIn.includes(w)), ...kept.filter(w => neutral.includes(w)));
		return {
			mines: scaledMines(mineKeep && mineKeep.has(z.id) ? mineKeep.get(z.id) : z.mines, p.mineDensity), towns: townWishes, yielded: [],
			// the player whose start this zone is, whose faction is the zone's
			// town type
			ownerColor: ownerStart ? ownerStart.color : null,
			// any other zone's rolled town type, which its terrain follows
			townType: zoneTownType[zi] || null,
			faction: zoneFaction[zi],
			zoneCount: tplZones.length,
			nativeZones: zoneFaction.filter(f => f === zoneFaction[zi]).length,
			totalZones: (p.zonePlan && p.zonePlan.zones && p.zonePlan.zones.length) || tplZones.length,
			loot: pileLoot(z),
			guardScale: MONSTER_BAND[z.monsters || 'normal'] ?? 1,
			monsterShift: z.monsters === 'weak' ? -1
				: z.monsters === 'strong' ? 1 : 0,
			spec: z,
		};
	});
	// Rich zones on a template (richPlacement, plan.js richKeys): 0 is its own; Centre or Between the starts deal its plain treasure zones'
	// loot (treasure bands, loot scale, monster band) out again, the richest to the best-placed zone. Starts, junctions and zones with a level
	// of their own keep theirs, and so does everything else a zone has (towns, mines, links). VMAPGEN_RICH_PLACEMENT=0 off.
	if (zoneMeta) {
		const plain = tplZones.map((z, i) => (z.type === 'treasure' && !z.forcedLevel && !z.wasUnderground ? i : -1)).filter(i => i >= 0 && zoneMeta[i]);
		const rk = plain.length > 1 ? richKeys(p, zone, W, H, playerStarts, plain, water, params.seed) : { key: null };
		if (rk.key) {
			const worth = i => (zoneMeta[i].spec.treasure || []).reduce((s, t) => s + ((t.min || 0) + (t.max || 0)) / 2 * (t.density || 0), 0);
			const bundles = plain.slice().sort((a, b) => worth(b) - worth(a) || a - b)
				.map(i => ({ loot: zoneMeta[i].loot, guardScale: zoneMeta[i].guardScale, monsterShift: zoneMeta[i].monsterShift, treasure: zoneMeta[i].spec.treasure, monsters: zoneMeta[i].spec.monsters }));
			const slots = plain.slice().sort((a, b) => rk.key.get(a) - rk.key.get(b) || a - b);
			slots.forEach((i, k) => {
				const b = bundles[k];
				zoneMeta[i] = { ...zoneMeta[i], loot: b.loot, guardScale: b.guardScale, monsterShift: b.monsterShift, spec: { ...zoneMeta[i].spec, treasure: b.treasure, monsters: b.monsters } };
			});
			const zid = i => (tplZones[i] && tplZones[i].id) || i;
			console.error(`[gen] level ${levelIndex}: Rich zones ${rk.mode === 1 ? 'Centre' : 'Between the starts'}: the richest loot to zone(s) ${slots.slice(0, 3).map(zid).join(', ')}`);
		}
	}
	// The engine counts a zone for a faction once per TOWN placed in it (TownPlacer registerZone), and its total
	// is the zones that registered, not the template's: a zone with no town (Coldshadow's neutral junctions)
	// counts for nobody, and the dwellings it prices run at 1 x, not at the 3 x the all-zones count gave them,
	// which priced the Azure and Crystal Dragon dwellings out of its piles (harness, 2026-10-01).
	// one-level map: the zones the template forces underground count their rich piles on 1.5 times their cells
	// (content.js templatePiles). VMAPGEN_ONE_LEVEL_RICH sets the factor (1 off).
	if (zoneMeta && p.zonePlan && (p.zonePlan.perLevel || []).length === 1) {
		const f = Number(process.env.VMAPGEN_ONE_LEVEL_RICH || 1.5);
		zoneMeta.forEach((m, i) => { if (tplZones[i] && (tplZones[i].forcedLevel === 'underground' || tplZones[i].wasUnderground)) m.richScale = f; });
	}
	// A map smaller than the template's own smallest (Coldshadow's Fantasy is xl+u; K's medium two-level map, a
	// quarter of it, came out with no dwelling in its dragon zones, 2026-10-03): the engine never makes one, it
	// writes the template's smallest size instead. To keep what the template is for, every zone counts its rich
	// piles (bands from 50000) on its cells times the square root of the shortfall (x2 at a quarter of the area,
	// x1.41 at a half); the rest of its loot shrinks with the map. VMAPGEN_SMALL_MAP_RICH=0 off.
	if (zoneMeta && p.zonePlan && p.zonePlan.minTiles && process.env.VMAPGEN_SMALL_MAP_RICH !== '0') {
		const have = W * H * (p.zonePlan.perLevel || [[]]).length;
		const f = Math.sqrt(p.zonePlan.minTiles / have);
		if (f > 1) zoneMeta.forEach(m => { m.richScale = Math.max(m.richScale || 1, f); });
	}
	// A zone's treasure piles are counted on at most its template share of one level (a level's tiles over the template's zone
	// sizes). The level balance can leave one zone alone on a level: Jebus Cross with the underground puts its four starts on the surface
	// and its one treasure zone below, which got all 5184 tiles of a medium level against 1247 on one level, and four times the piles
	// (K, November 3rd 2026: "the loot on this jebus cross medium with underground is insane (particularly the underground)").
	// Only a zone alone on its level is counted (the lead: zones sharing a level keep their stock loot); one at or under its share is
	// untouched, and so is every one-level map. VMAPGEN_LEVEL_FAIR_LOOT=0 off.
	if (zoneMeta && p.zonePlan && (p.zonePlan.perLevel || []).length > 1 && ((p.zonePlan.perLevel[levelIndex] || []).length === 1) && process.env.VMAPGEN_LEVEL_FAIR_LOOT !== '0') {
		const all = p.zonePlan.zones || tplZones, sum = all.reduce((a, z) => a + (Number(z.size) || 0), 0);
		const tiles = W * H;   // one level: a zone gets the piles it would have on a one-level map (the lead, November 3rd 2026)
		if (sum > 0) zoneMeta.forEach((m, i) => { const s = Number(tplZones[i] && tplZones[i].size) || 0; if (m && s > 0) m.fairCells = Math.round(tiles * s / sum); });
	}
	p.linkGuardScale = linkGuardScale(p, W, H);
	p.tplAreaShare = tplAreaShare(p, W, H);
	if (zoneMeta) {
		const townsOf = m => m.towns.length + (m.ownerColor ? 1 : 0);
		const total = zoneMeta.reduce((a, m) => a + townsOf(m), 0);
		for (const m of zoneMeta) {
			m.totalZones = total || 1;
			m.nativeZones = zoneMeta.reduce((a, o) => a + (o.faction === m.faction ? townsOf(o) : 0), 0);
		}
	}

	if (!(tplZones && tplZones.length) && process.env.VMAPGEN_ENCLOSED_START !== '0') {
		const r = require('./biomes').openEnclosedStarts(zone, W, H, seeds, water);
		if (r.cut) console.error(`[gen] level ${levelIndex}: starts shut in by other starts' zones: ${r.cut}, ${r.moved} let out`
			+ r.moves.map(m => `; start ${m.start} by ${m.cells} cells of start ${m.from}'s zone (${Math.round(100 * m.cells / m.had)} percent of it, ${m.had - m.cells} left)`).join('')
			+ (r.left.length ? `; LEFT SHUT IN: start ${r.left.join(', ')}, seed ${params.seed}` : ''));
	}
	const edges = biomeEdges(zone, W, H, seeds.length, water);
	let connections;
	if (tplZones && tplZones.length) {
		({ connections, edgeInfo, unfulfilled } =
			templateConnections(edges, landConns, rng, p, i => !!(tplZones[i] && /^(playerStart|cpuStart)$/.test(tplZones[i].type))));
		evenStartLinks(tplZones, landConns, connections, edgeInfo, unfulfilled, playerStarts, levelIndex);
		// a doorway needs a dry tile on the zone line: where the whole shared border runs along the water, no door can open onto land on
		// both sides, and the zone behind it was reached by nothing and swept empty (K's water settings, one-level 144, 2 players, seed 11:
		// zone 1's only link was such a door). The link becomes a monolith pair, as one with no shared border does. VMAPGEN_DOOR_DRY=0 off.
		if (water && process.env.VMAPGEN_DOOR_DRY !== '0') {
			const wet1 = c => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && water[v * W + u]) return true; } return false; };
			let n = 0;
			for (const e of edges) {
				const k = e.a * 100000 + e.b, kind = connections.get(k);
				if (kind !== 'openRoad' && kind !== 'openNoRoad') continue;
				if (e.borderCells.some(c => !wet1(c))) continue;
				const c = edgeInfo.get(k);
				if (!c) continue;
				connections.set(k, 'blocked'); edgeInfo.delete(k); unfulfilled.push(c); n++;
			}
			if (n) console.error(`[gen] level ${levelIndex}: ${n} template link(s) whose shared border lies along the water become monolith pairs`);
		}
		// Portal share on a template: its own links are 1x (the default share). Above it a share (r - default) / (1 - default) of its doorway links, a
		// start's never, become monolith pairs with their guard and road kept; below it the template's portals stay (nothing to take out). No random
		// draw at or below the default, so a default map is as it was. VMAPGEN_PORTAL_SHARE=0 leaves the template's links.
		const portalShare = Number(p.interconnectPortal), portalDefault = BIOME_DEFAULTS.interconnectPortal;
		if (process.env.VMAPGEN_PORTAL_SHARE !== '0' && Number.isFinite(portalShare) && portalShare > portalDefault) {
			const startZone = i => !!(tplZones[i] && /^(playerStart|cpuStart)$/.test(tplZones[i].type));
			const prob = (portalShare - portalDefault) / (1 - portalDefault);
			let n = 0;
			for (const e of edges) {
				const k = e.a * 100000 + e.b, kind = connections.get(k);
				if (kind !== 'openRoad' && kind !== 'openNoRoad') continue;
				const c = edgeInfo.get(k);
				if (!c || startZone(e.a) || startZone(e.b) || !(rng() < prob)) continue;
				connections.set(k, 'blocked'); edgeInfo.delete(k); unfulfilled.push(c); n++;
			}
			if (n) console.error(`[gen] level ${levelIndex}: Portal share ${portalShare}: ${n} template doorway link(s) become monolith pairs`);
		}
		// Biome connections on a template (K, 2026-10-15: every lever measurably changes the map in any combination; its help read "Free layout
		// only"). The default (0.6) is the template's own links, with no random draw. Above it a share (r - default) / (1 - default) of the zone
		// pairs that touch with no link gain a passage, guarded as the strongest link either zone has (placeChokeGuards' forcedStrength) and
		// roaded by the passage levers; below it a share (default - r) / default of its doorway links close, each only if it splits nothing the
		// level's own links join. A start's border is never touched, so its ways out stay the template's and no two starts meet directly; a border
		// that runs only along the water gains nothing. Its own stream, so the rest of the map draws as it did. VMAPGEN_TPL_CONNECTIVITY=0 off.
		const conn = Number(p.interconnectivity), connDefault = BIOME_DEFAULTS.interconnectivity;
		if (process.env.VMAPGEN_TPL_CONNECTIVITY !== '0' && Number.isFinite(conn) && conn !== connDefault) {
			const startZone = i => !!(tplZones[i] && /^(playerStart|cpuStart)$/.test(tplZones[i].type));
			const crng = xorshift((((params.seed || 1) ^ 0xc0aa3) + levelIndex * 977) >>> 0);
			const dry = e => !water || e.borderCells.some(c => {
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u >= 0 && v >= 0 && u < W && v < H && water[v * W + u]) return false;
				}
				return true;
			});
			let added = 0, closed = 0;
			if (conn > connDefault) {
				const prob = (conn - connDefault) / (1 - connDefault);
				for (const e of edges) {
					const k = e.a * 100000 + e.b;
					if (connections.get(k) !== 'blocked' || edgeInfo.has(k) || startZone(e.a) || startZone(e.b) || !dry(e)) continue;
					if (!(crng() < prob)) continue;
					connections.set(k, crng() < p.openPathNoRoad / (p.openPathNoRoad + p.openPathRoad) ? 'openNoRoad' : 'openRoad');
					added++;
				}
			} else {
				const prob = (connDefault - conn) / connDefault;
				// pairs joined some other way on this level: links still to be bridged (portal pairs). Zones that meet only through the other
				// level are not counted as joined: both levels close links, each on its own, so a join through the other level could be gone
				// (two levels at 0: 8 links closed, zones no start reached, the first version). A link closes only if it splits nothing this
				// level's own links join.
				const other = [];
				for (const c of unfulfilled || []) other.push([c.a, c.b]);
				for (const c of forcedPortals) other.push([c.a, c.b]);
				const pieces = () => {
					const par = seeds.map((_, i) => i);
					const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
					for (const e of edges) { const kind = connections.get(e.a * 100000 + e.b); if (kind && kind !== 'blocked') par[find(e.a)] = find(e.b); }
					for (const [a, b] of other) par[find(a)] = find(b);
					const used = new Set(), land = new Set();
					for (let c = 0; c < W * H; c++) if (!(water && water[c]) && zone[c] >= 0) used.add(zone[c]);
					for (const i of used) land.add(find(i));
					return land.size;
				};
				const before = pieces();
				for (const e of edges) {
					const k = e.a * 100000 + e.b, kind = connections.get(k);
					if ((kind !== 'openRoad' && kind !== 'openNoRoad') || !edgeInfo.has(k) || startZone(e.a) || startZone(e.b)) continue;
					if (!(crng() < prob)) continue;
					connections.set(k, 'blocked');
					if (pieces() > before) { connections.set(k, kind); continue; }
					edgeInfo.delete(k); closed++;
				}
			}
			if (added || closed) console.error(`[gen] level ${levelIndex}: Biome connections ${conn}: ${added} passage(s) added between zones the template does not link, ${closed} template doorway link(s) closed`);
		}
	} else {
		// Layout family (biomes.js familyConnections): a skeleton of the chosen shape over the cut's borders, on its own draws; Mixed draws
		// each border as before
		// (from Hub on: a link between zones that do not touch comes back in familyPairs, bridged below as a monolith pair, as a template
		// link with no shared border is, and counted as joined by ensureConnected). Random (7) is one of Tree to Chain, drawn from the seed
		// on a stream of its own, the same for every level, so a Random map is the map of the family it names.
		const asked = Math.round(Number(p.layoutFamily) || 0), familyPairs = [];
		const family = asked === 7 ? 1 + Math.floor(xorshift((Math.imul((Number(params.seed) || 1) ^ 0x7a3d1, 0x9e3779b1) >>> 0) || 1)() * 6) : asked;
		connections = family >= 1 && family <= 6
			? require('./biomes').familyConnections(family, edges, seeds.length, p, xorshift((Math.floor(rng() * 4294967296) ^ 0x1a7f) >>> 0),
				{ seeds, W, H, zone, water, pairs: familyPairs })
			: assignConnections(edges, p, rng, seeds.length);
		// Mixed (Classic's and Random's default) gets the starts' way out too (the Reviewer, 2026-11-03: K's seed at layoutFamily 0 went
		// through assignConnections and kept a start with no road out and 4 portal pairs that were no shortcut)
		if (!(family >= 1 && family <= 6) && process.env.VMAPGEN_START_EXIT !== '0')
			require('./biomes').startExits(connections, edges, seeds, familyPairs, { seeds, W, H, zone, water }, i => !!(seeds[i] && seeds[i].player));
		// Portal pairs carry a hero far (K, 2026-11-13, S189 S156 S163 S046): each link drawn as a portal over a shared border becomes a land link and
		// its portal a pair between zones that do not touch, a quarter of the side or more apart. Its own stream. VMAPGEN_FAR_PORTALS=0 off.
		if (process.env.VMAPGEN_FAR_PORTALS !== '0') {
			familyPairs.farFrom = familyPairs.length;
			const fpLog = require('./biomes').farPortals(connections, edges, seeds, familyPairs, { seeds, W, H, zone, water }, i => !!(seeds[i] && seeds[i].player),
				xorshift((((params.seed || 1) ^ 0xfa4b07) + levelIndex * 977) >>> 0), p);
			if (fpLog) console.error(`[gen] level ${levelIndex}: far portals: ${fpLog}`);
		}
		if (family >= 1 && family <= 6) console.error(`[gen] level ${levelIndex}: Layout family ${['Mixed', 'Tree', 'Sparse mesh', 'Hub', 'Pairs', 'Ring', 'Chain'][family]}`
			+ `${asked === 7 ? ' (Random)' : ''}: `
			+ `${[...connections.values()].filter(k => k !== 'blocked').length + familyPairs.length} link(s) over ${edges.length} border(s)`
			+ (familyPairs.length ? `, ${familyPairs.length} of them portal pair(s) between zones that do not touch` : ''));
		if (connections.startExitLog) console.error(`[gen] level ${levelIndex}: starts' way out: ${connections.startExitLog}`);
		edgeInfo = new Map();
		unfulfilled = familyPairs.map(([a, b], i) => ({ a, b, guard: 0, road: false, type: 'family', far: i >= (familyPairs.farFrom === undefined ? Infinity : familyPairs.farFrom) }));
	}
	// Layout family acts on the free layout only; on a template the template's links stand, and the lobby greys the control (knobs.js
	// ignoredOnTemplate). Said here so a setting never does nothing unseen.
	if (tplZones && Math.round(Number(p.layoutFamily) || 0) > 0)
		console.error(`[gen] level ${levelIndex}: Layout family is ignored by this template: its own links stand`);
	// interconnectivity is a per-border coin flip, so it can leave a biome, or
	// a whole group of them, with every border sealed. Open the minimum number
	// of extra borders that puts every biome back in one piece.
	// A template level whose zones meet only through the other level (two
	// starts below, each linked up to the centre) still opens a border here:
	// the passes that keep a level in one piece count one level at a time, and
	// without it they cut the wall open with no guard (Coldshadow's Fantasy
	// 144x2). The border gets the guard of the strongest link either zone has
	// (placeChokeGuards' forcedStrength), so it parts the zones as the
	// template's own links do.
	// A template level is in one piece through its own links and through the other level: two zones that each link
	// to the other level are joined by it, as the engine's are (Coldshadow's Fantasy: most of its zones meet only by
	// subterranean gates). Counting one level alone opened borders the template never has, guarded with the strongest
	// link's guard (tools/mapsight zones: 12.5 such links a map against the engine's 1). VMAPGEN_LEVEL_LINKS=0 is the
	// old count.
	const joined = [];
	// the free layout's links between zones that do not touch (Layout family Hub and Pairs) join their zones as the monolith pairs will
	if (!(tplZones && tplZones.length)) for (const c of unfulfilled || []) joined.push([c.a, c.b]);
	if (tplZones && tplZones.length && process.env.VMAPGEN_LEVEL_LINKS !== '0') {
		for (const c of unfulfilled || []) joined.push([c.a, c.b]);
		for (const c of forcedPortals) joined.push([c.a, c.b]);
		const viaOther = [];
		for (const c of p.zonePlan.connections || []) {
			if (!c.aRef || !c.bRef || c.aRef.l === c.bRef.l) continue;
			if (c.aRef.l === levelIndex) viaOther.push(c.aRef.i);
			else if (c.bRef.l === levelIndex) viaOther.push(c.bRef.i);
		}
		for (let k = 1; k < viaOther.length; k++) joined.push([viaOther[0], viaOther[k], 'level']);
	}
	const forced = ensureConnected(edges, connections, seeds.length, p, rng, joined);
	if (forced)
		console.error(`[gen] level ${levelIndex}: opened ${forced} extra biome `
			+ 'border(s) to keep the map in one piece');
	// The same count over pieces of land: water that cuts a zone in two leaves the zone joined on paper while a hero walks only one
	// piece of it (the Opus Reviewer's R42: a Mediterranean sea drowns the middle zones the template's links ran through, and the
	// ring zones round it met only through walls; K's 180x180 seed 669067840, two starts walked their own zone only). VMAPGEN_RING_LINKS=0 off.
	if (water && tplZones && tplZones.length && !p.waterIslands && process.env.VMAPGEN_RING_LINKS !== '0') {
		const med = (require('./water').shapeOf(p) || {}).id === 'mediterranean';
		const r = ringLinks(edges, connections, joined, zone, water, W, H, playerStarts, p, rng, med);
		if (r.steered || r.opened || r.left)
			console.error(`[gen] level ${levelIndex}: land cut by water: ${r.steered} template doorway(s) held to the piece they join, `
				+ `${r.opened} guarded link(s) opened between neighbouring pieces (the ring), ${r.left} piece(s) of ${r.min}+ tiles left to boats`);
	}
	// A start leaves its zone on foot. Since portal borders seal (queue 27) a
	// start zone whose open borders all drew portals boxed its player into
	// 35-74 walkable cells with monoliths as the only way out (36x36 p8 s2,
	// 72x72 p4 s17: start value spreads x14 and x13.5). Such a zone opens its
	// widest portal border, or its widest sealed one, as a road. Templates
	// keep their own links.
	if (!(tplZones && tplZones.length)) {
		let reopened = 0;
		seeds.forEach((s, i) => {
			if (!s.player) return;
			const mine = edges.filter(e => e.a === i || e.b === i);
			const kindOf = e => connections.get(e.a * 100000 + e.b);
			if (!mine.length || mine.some(e => /^open/.test(kindOf(e)))) return;
			const pick = kind => mine.filter(e => kindOf(e) === kind)
				.sort((x, y) => y.borderCells.length - x.borderCells.length)[0];
			const e = pick('portal') || pick('blocked');
			if (!e) return;
			connections.set(e.a * 100000 + e.b, 'openRoad');
			reopened++;
		});
		if (reopened)
			console.error(`[gen] level ${levelIndex}: gave ${reopened} start zone(s) `
				+ 'a land border (their open borders were all portals)');
	}
	// A portal link takes a monolith channel of its own, and the map has
	// eight (portals.js): a free layout's portal borders past the channels
	// still free open as doorways instead, so no two links share one.
	if (!(tplZones && tplZones.length) && p._links) {
		let left = p._links.left(), opened = 0;
		for (const e of edges) {
			const k = e.a * 100000 + e.b;
			if (connections.get(k) !== 'portal') continue;
			if (left > 0) { left--; continue; }
			connections.set(k, 'openNoRoad');
			opened++;
		}
		if (opened)
			console.error(`[gen] level ${levelIndex}: ${opened} portal border(s) opened as doorways, `
				+ 'the monolith channels all taken');
	}
	if (process.env.VMAPGEN_LINK_DUMP && !(tplZones && tplZones.length)) { global.__linkDump = global.__linkDump || {}; global.__linkDump[levelIndex] = [...edges.map(e => [e.a, e.b, connections.get(e.a * 100000 + e.b)]).filter(x => x[2] && x[2] !== 'blocked'), ...(unfulfilled || []).map(c => [c.a, c.b, 'pair'])]; }
	// layout only (VMAPGEN_PLAN_ONLY, for analysis): zones and links are
	// decided, which is all the water compatibility matrix measures
	const layoutOut = (extra = {}) =>
		({ zone, classes, levelIndex,
			// the layout itself (S035, DMB Dev's preview of the map the settings would make): every cell's zone, the zone table, the links (a land way, with or
			// without a road, or a sealed border) and the portal pairs between zones, the starts' zones; no objects
			layout: { W, H, zone: Array.from(zone), classes: Array.from(classes), ...extra,
				// S273 (DMB Dev's field, agreed 2026-11-17): the terrain each zone has on this level, parallel to classes (index = zone id), the engine's
				// terrain identifier (dirt, grass, subterra, lava, a mod terrain's id), as assignTerrains picked it; null where the install lists none
				terrains: Array.from(biomeTerrain, id => { const t = terrainInfo && terrainInfo.get(id); const n = t && (t.identifier || t.name) ? String(t.identifier || t.name) : null; return n ? n.slice(n.lastIndexOf(':') + 1).toLowerCase() : null; }),
				zones: seeds.map((s, i) => ({ id: i, x: Math.round(s.x), y: Math.round(s.y), player: s.player ? s.player : null,
					templateId: tplZones && tplZones[i] ? tplZones[i].id : null, templateType: tplZones && tplZones[i] ? tplZones[i].type : (classes[i] === BIOME_CLASS.PLAYER ? 'playerStart' : 'treasure') })),
				links: edges.map(e => ({ a: e.a, b: e.b, kind: connections.get(e.a * 100000 + e.b) || 'blocked', cells: e.borderCells.length })).filter(x => x.kind !== 'blocked'),
				pairs: (unfulfilled || []).map(c => ({ a: c.a, b: c.b, type: c.type || 'template', far: c.far === true })) },
			stats: layoutStats(zone, seeds, tplZones,
			tplConns, unfulfilled, forced, W, H, water, null, landCells) });
	// a surface level, or a level with no carve, stops here; an underground level goes on through the carve and the lava balance (S299, K 2026-11-17:
	// "underground still looks wrong ... the preview doesn't look anything like the actual underground areas"), which need only the zones, seeds, links
	// and settings, and returns "floor" (1 carved open, 0 solid rock, as the carve leaves it) and the zones' final terrains
	if (p.layoutOnly && !(underground && p.undergroundRock !== false)) return layoutOut();
	// Underground: cut chambers and tunnels out of solid rock, and mark the
	// rock as occupied so every later pass routes around it without knowing
	// anything about caves.
	let openMask = null, carvedBounds = null;
	if (underground && p.undergroundRock !== false) {
		// the doorways first: the carve runs each path link's tunnel through its
		// own doorway and keeps the rest of every zone line rock
		carvedBounds = carveBoundaries(edges, connections, zone, W, H,
			{ ...p, underground: true }, rng, edgeInfo);
		// a zone's tunnels as wide as its type's floor share asks (splinecave.js caveZoneScale); VMAPGEN_CAVE_TYPE_WIDTH
		// overrides, e.g. "start:1.6,treasure:1.2,junction:0.75" (=off: every zone alike)
		const typeWidth = { start: 1.6, treasure: 1.2, junction: 0.75 };
		const tw = process.env.VMAPGEN_CAVE_TYPE_WIDTH;
		if (tw && tw !== 'off') for (const kv of tw.split(',')) { const [k, v] = kv.split(':'); if (k && Number(v) > 0) typeWidth[k.trim()] = Number(v); }
		const caveZoneScale = tw === 'off' || !(tplZones && tplZones.length) ? null
			: tplZones.map(z => typeWidth[/start/i.test(z.type || '') ? 'start' : z.type] || 1);
		// The Narrow tunnels and Open cave floor sliders reach the tunnel network (they were read by the old chamber carve only, so the
		// default splines ignored them: the underground read 0.265 blocked at both ends of each, 2026-10-05). Narrow scales the
		// tunnel width by 2 ** (its distance below the default 0.6), 1.5x to 0.76x; Open scales the open share, which goes with width over
		// waypoint spacing, by moving the spacing. Both factors are 1 at the defaults, which leave the map as it was.
		const caveP = { ...p, ...(caveZoneScale ? { caveZoneScale } : {}) };
		const narrowD = Number.isFinite(p.subterraneanNarrow) ? BIOME_DEFAULTS.subterraneanNarrow - p.subterraneanNarrow : 0;
		const openK = Number.isFinite(p.subterraneanOpen) ? p.subterraneanOpen / BIOME_DEFAULTS.subterraneanOpen : 1;
		if (narrowD) caveP.caveWidth = (Number(p.caveWidth) || 6) * 2 ** narrowD;
		if (openK !== 1) caveP.caveSpacing = Math.max(5, (Number(p.caveSpacing) || 12) / Math.min(1.4, Math.max(0.6, openK)));
		openMask = carveUnderground(W, H, zone, seeds, edges, connections, caveP, rng, carvedBounds.openings);
		if (openMask.tunnelsFailed)
			console.error(`[gen] level ${levelIndex}: ${openMask.tunnelsFailed} doorway side(s) no tunnel reached`);
		const doorCell = new Uint8Array(W * H);
		for (const o of carvedBounds.openings)
			if (o.kind !== 'portal' && o.hole.length) for (const c of doorCells(o, zone, W, H)) doorCell[c] = 1;
		// under each gate site the level above held (gateSites, above), floor
		// for this half: a small chamber, and a tunnel from it to the chamber
		// of the zone the link names, so the gate does not open into a sealed
		// pocket; only where that zone lies under the site
		if (p.zonePlan && p.gateSitesAbove && p.gateSitesAbove.length) {
			const links = new Map(crossLinks(p.zonePlan, levelIndex).filter(c => c.hi.l === levelIndex).map(c => [c.k, c]));
			// the zone's own cells only, and never beside another zone's open
			// ground (the zone line stays rock, carveUnderground)
			const open = (x, y, r) => {
				for (let yy = Math.max(0, Math.floor(y - r)); yy <= Math.min(H - 1, Math.ceil(y + r)); yy++)
					for (let xx = Math.max(0, Math.floor(x - r)); xx <= Math.min(W - 1, Math.ceil(x + r)); xx++) {
						const k = yy * W + xx;
						if ((xx - x) ** 2 + (yy - y) ** 2 <= r * r && zone[k] === zone[y * W + x]
								&& zoneLineSafe(openMask, zone, W, H, k, doorCell)) openMask[k] = 1;
					}
			};
			const flat = new Float64Array(W * H).fill(1);
			for (const s of p.gateSitesAbove) {
				const c = links.get(s.k);
				if (!c || zone[s.y * W + s.x] !== c.hi.i) continue;
				const carved = openMask.slice();
				open(s.x, s.y, 2.6);
				// and a tunnel from it to the ground the carve opened in that zone
				tunnelInZone(openMask, zone, W, H, [s.y * W + s.x], c.hi.i, 1.1, flat, doorCell,
					k => carved[k] && !doorCell[k]);
			}
		}
		// shape the carve for the terrain art before anything reads it (queue
		// 26): no sprite fits one-cell rock or one-cell notches
		if (p.caveChecker) {
			// a doorway's cells stay open: its guard stands in one of them
			const fit = fitCave(openMask, zone, W, H, p.caveChecker, 12, doorCell);
			console.error(`[gen] level ${levelIndex}: cave shaped for the terrain art, `
				+ `${fit.before} -> ${fit.after} cell(s) no sprite fits `
				+ `(${fit.opened} opened, ${fit.closed} closed)`);
		}
		let rock = 0;
		for (let c = 0; c < W * H; c++)
			if (!openMask[c]) { blocked[levelIndex * W * H + c] |= OCCUPIED; rock++; }
		console.error(`[gen] level ${levelIndex}: ${rock} cells of solid rock, `
			+ `${W * H - rock} carved open`);
	}
	// the lower halves of the held gates, on the floor opened for them
	const gateSitesHere = [];
	if (p.zonePlan && p.gateSitesAbove && p.gateSitesAbove.length) {
		const links = new Map(crossLinks(p.zonePlan, levelIndex).filter(c => c.hi.l === levelIndex).map(c => [c.k, c]));
		const tpl = OBJECT_DEFS.subterraneanGateUnder;
		for (const s of p.gateSitesAbove) {
			const c = links.get(s.k);
			if (process.env.VMAPGEN_GATE_TRACE && c)
				console.error(`[gate] link ${s.k}: below (${s.x},${s.y}) is zone ${zone[s.y * W + s.x]}, `
					+ `the link wants ${c.hi.i} (seed ${seeds[c.hi.i] ? seeds[c.hi.i].x + ',' + seeds[c.hi.i].y : '-'})`);
			if (!c || !inZone(tpl, s.x, s.y, zone, c.hi.i, W, H)) continue;
			if (!footprintFits(tpl, s.x, s.y, levelIndex, W, H, blocked)) continue;
			if (!entranceOpen(tpl, s.x, s.y, levelIndex, W, H, blocked, null)) continue;
			holdGateGround(tpl, s.x, s.y, levelIndex, W, H, blocked);
			gateSitesHere.push({ k: s.k, x: s.x, y: s.y });
		}
		console.error(`[gen] level ${levelIndex}: ground held below ${gateSitesHere.length} of the `
			+ `${p.gateSitesAbove.length} gate site(s) above`);
	}
	// Underground lava is a floor share, not a zone share: the per-class
	// 9:1 draw picks lava for about a tenth of ZONES, but a lava zone on a
	// four-zone level is a quarter of the floor by itself, which is where
	// the 23.3% readings came from (corpus: 9.0%). Now that the carve is
	// known, walk the share into range: demote the biggest lava zones while
	// over ~11% of open cells, promote the smallest free-draw zone while
	// under ~7%, and never touch a zone with an explicit template
	// terrainTypes - that list is a contract, not a draw.
	if (openMask && underground && terrainInfo) {
		const nameHas = (id, frag) => {
			const t = terrainInfo.get(id);
			const n = t && t.name ? String(t.name) : String(id);
			return n.slice(n.lastIndexOf(':') + 1).toLowerCase().includes(frag);
		};
		const prefs = tplZones && tplZones.map(z => z.terrainTypes);
		const pinned = i => prefs && prefs[i] && prefs[i].length;
		// demote target: the subterranean id, else whatever non-lava terrain
		// most zones already drew (guaranteed underground-legal by the pool)
		let subId = terrainShortIds.find(id => nameHas(id, 'subterra'));
		if (!subId) {
			const use = new Map();
			for (let i = 0; i < classes.length; i++)
				if (!nameHas(biomeTerrain[i], 'lava'))
					use.set(biomeTerrain[i], (use.get(biomeTerrain[i]) || 0) + 1);
			for (const [id, n] of use)
				if (!subId || n > use.get(subId)) subId = id;
		}
		const lavaId = terrainShortIds.find(id => nameHas(id, 'lava'));
		const openSize = new Map();
		let open = 0;
		for (let c = 0; c < W * H; c++)
			if (openMask[c]) {
				open++;
				openSize.set(zone[c], (openSize.get(zone[c]) || 0) + 1);
			}
		const lavaZones = new Set();
		for (let i = 0; i < classes.length; i++)
			if (nameHas(biomeTerrain[i], 'lava')) lavaZones.add(i);
		let lavaCells = 0;
		for (const i of lavaZones) lavaCells += openSize.get(i) || 0;
		while (open && lavaCells / open > 0.11 && lavaZones.size) {
			let big = -1, bs = -1;
			for (const i of lavaZones) {
				const s = openSize.get(i) || 0;
				if (s > bs && !pinned(i)) { bs = s; big = i; }
			}
			if (big < 0) break;          // every lava zone left is pinned
			lavaZones.delete(big);
			biomeTerrain[big] = subId;
			lavaCells -= bs;
		}
		while (open && lavaCells / open < 0.07 && lavaId) {
			let small = -1, ss = Infinity;
			for (let i = 0; i < classes.length; i++) {
				if (lavaZones.has(i) || pinned(i)) continue;
				const s = openSize.get(i) || 0;
				if (s && s < ss) { ss = s; small = i; }
			}
			// stop rather than jump past the band: on a three-zone level
			// the smallest zone is a third of the floor
			if (small < 0 || (lavaCells + ss) / open > 0.14) break;
			lavaZones.add(small);
			biomeTerrain[small] = lavaId;
			lavaCells += ss;
		}
		if (lavaZones.size || lavaCells)
			console.error(`[gen] level ${levelIndex}: lava share `
				+ `${(100 * lavaCells / open).toFixed(1)}% of carved floor `
				+ `(${lavaZones.size} zone(s))`);
	}

	if (p.layoutOnly) return layoutOut({ floor: openMask ? Array.from(openMask, v => (v ? 1 : 0)) : null });
	phase('borders');
	const { barriers, openings, rim } = carvedBounds || carveBoundaries(edges, connections, zone,
		W, H, { ...p, underground: !!openMask }, rng, edgeInfo);
	leakTrace('borders carved', blocked, W, H, levelIndex, [], barriers);
	const book = p._links || (p._links = linkBook());
	for (const o of openings)
		if (o.kind !== 'portal') book.join(`${levelIndex}:${o.a}`, `${levelIndex}:${o.b}`);
	// VMAPGEN_OPENINGS_TRACE: every zone border's verdict and the doorways cut
	if (process.env.VMAPGEN_OPENINGS_TRACE) {
		seeds.forEach((s, i) => console.error(`[zones] ${levelIndex}: zone ${i} seed (${s.x},${s.y})${s.player ? ' player' : ''}`));
		for (const e of edges)
			console.error(`[zones] ${levelIndex}: border ${e.a}-${e.b} ${e.borderCells.length} cells: `
				+ `${connections.get(e.a * 100000 + e.b)}`);
		for (const o of openings)
			console.error(`[zones] ${levelIndex}: opening ${o.a}-${o.b} ${o.kind} hole ${o.hole.length} ${o.hole.map(c => `(${c % W},${(c / W) | 0})`).join(" ")}`);
	}
	// A template link whose zones ended up not touching still has to exist, so
	// it is bridged with a monolith pair on cells deep inside each zone.
	if (unfulfilled.length || forcedPortals.length) {
		const cellsByBiome = new Map();
		for (let i = 0; i < zone.length; i++) {
			if (!cellsByBiome.has(zone[i])) cellsByBiome.set(zone[i], []);
			cellsByBiome.get(zone[i]).push(i);
		}
		const nearSeed = (cells, b) => {
			const s = seeds[b];
			let best = cells[0], bd = Infinity;
			for (const c of cells) {
				const d = (c % W - s.x) ** 2 + (((c / W) | 0) - s.y) ** 2;
				if (d < bd) { bd = d; best = c; }
			}
			return best;
		};
		// a forcePortal link is always a monolith pair (ConnectionsPlacer.cpp:132)
		for (const c of [...unfulfilled, ...forcedPortals]) {
			const cellsA = cellsByBiome.get(c.a), cellsB = cellsByBiome.get(c.b);
			if (!cellsA || !cellsA.length || !cellsB || !cellsB.length) continue;
			openings.push({ a: c.a, b: c.b, kind: 'portal', far: c.far === true, hole: [],
				portalA: nearSeed(cellsA, c.a), portalB: nearSeed(cellsB, c.b),
				inner: [], tplGuard: c.guard || 0, road: c.road === true });
			const zid = i => (tplZones && tplZones[i] && tplZones[i].id) || i;
			if (c.type === 'forcePortal')
				console.error(`[gen] level ${levelIndex}: template link ${zid(c.a)}-${zid(c.b)} is a portal pair by the template`);
			else if (c.type === 'family')
				console.error(`[gen] level ${levelIndex}: layout link ${c.a}-${c.b} has no shared border; bridged with a portal pair`);
			else
				console.error(`[gen] level ${levelIndex}: template link ${zid(c.a)}-${zid(c.b)} has no shared `
					+ 'border; bridged with a portal pair');
		}
	}
	// a template level's border the template has no link for: guarded as the
	// strongest link either zone has, across the levels too, and never below
	// the template's own cheapest way between the two (templateBottleneck).
	// With the strongest link alone, two zones whose links were all free got
	// a free border: [HotA] Nostalgia's two groups of four starts, apart by
	// its 12,500 links, met through one below (seed 5002, starts underground).
	const bottleneck = tplZones && tplZones.length && p.zonePlan ? templateBottleneck(p.zonePlan) : null;
	const forcedStrength = bottleneck
		? (a, b) => {
			let g = 0;
			for (const c of p.zonePlan.connections)
				for (const r of [c.aRef, c.bRef])
					if (r && r.l === levelIndex && (r.i === a || r.i === b)) g = Math.max(g, c.guard || 0);
			const t = bottleneck(levelIndex, a, levelIndex, b);
			return Math.max(g, Number.isFinite(t) ? t : 0);
		} : null;
	// each start's way to the middle (startExits): placeChokeGuards guards the links of a start that is short a guard against the others, up to the
	// most any start has (a way of three links with one stack on it against another start's with three was tan's "6 stacks against 3" on K's 108x108
	// seed 125077493, S277). VMAPGEN_START_WAY_GUARD=0 leaves them to the Bottleneck share; =all guards every start's whole way (the first build).
	// OFF by default since 2026-11-17: paired on the Checker's 60 maps it gave 0.7 extra stacks a map and no change in the spread (110 against 110); VMAPGEN_START_WAY_GUARD=1 runs it.
	if (connections && connections.startWays && process.env.VMAPGEN_START_WAY_GUARD === '1') openings.startWays = connections.startWays;
	if (connections && connections.startRoads && process.env.VMAPGEN_START_WAY_GUARD === 'all')
		for (const o of openings) if (o.kind !== 'portal' && connections.startRoads.has(Math.min(o.a, o.b) * 100000 + Math.max(o.a, o.b))) o.startWay = true;
	const guards = placeChokeGuards(openings, classes, rng, p, edgeInfo,
		objectPools && objectPools.guards && zoneMeta
			? z => zoneGuardPool(objectPools.guards, zoneMeta[z] && zoneMeta[z].spec) : null, forcedStrength);
	if (tplZones) console.error(`[gen] level ${levelIndex}: doorway guards ${guards.length} of ${openings.filter(o => o.kind !== 'portal').length} doorway link(s)`);
	// which doorways stay free by design (guardZoneJoins reads it at the end)
	for (const o of openings) if (o.kind !== 'portal') o.guarded = guards.some(g => g.edge && ((g.edge[0] === o.a && g.edge[1] === o.b) || (g.edge[0] === o.b && g.edge[1] === o.a)));
	// A doorway's guard stands on its middle cell; where that cell is taken
	// already (water under a doorway along a shore), or a start's town will
	// stand on it or it would stand over the ground before the town's gate,
	// it moves to the nearest open cell of the same doorway. On water it was
	// lost, and the doorway left open (72x72 for five, seed 1104); over a
	// gate it boxed the start in, home 0 (Golems Aplenty 72 for six, 2130).
	const townCells = startTownCells(playerStarts, W, H);
	const taken = c => (blocked[levelIndex * W * H + c] & OCCUPIED) || townCells.has(c);
	moveDoorGuards(guards, openings, taken, W, levelIndex);
	{
		const m = require('./stackspacing').spaceDoorGuards(guards, openings, c => taken(c) || (openMask && !openMask[c]), zone, W, H);
		if (m.length) console.error(`[gen] level ${levelIndex}: doorway guards beside another moved along their own doorway: ${m.map(q => `(${q.from % W},${(q.from / W) | 0}) to (${q.to % W},${(q.to / W) | 0})`).join(', ')}`);
	}
	// Hold the doorways clear. A path opening is two or three cells wide and
	// the chokepoint guard takes one of them, so a single object dropped on
	// the rest turns a connected map into two sealed halves. Reserved ground
	// stays walkable; it just may not be built on.
	const guardCells = new Set(guards.map(g => g.cell));
	// VMAPGEN_GUARDCELL_TRACE: each doorway guard cell something has taken, the
	// first phase it is seen taken in (a guard with no room is a doorway open)
	const gcSeen = new Set();
	const gcTrace = !process.env.VMAPGEN_GUARDCELL_TRACE ? () => {} : tag => {
		for (const c of guardCells) {
			const f = blocked[levelIndex * W * H + c];
			if ((f & (OCCUPIED | RESERVED)) && !gcSeen.has(c)) {
				gcSeen.add(c);
				console.error(`[guardcell] level ${levelIndex} ${tag}: (${c % W},${(c / W) | 0}) flags ${f}`);
			}
		}
	};
	const heldHere = new Set(), approachHere = new Set();
	for (const o of openings)
		for (const c of o.hole.concat(o.inner || []))
			if (!guardCells.has(c)) {
				if (!(blocked[levelIndex * W * H + c] & RESERVED)) heldHere.add(c);
				reserveCell(blocked, levelIndex, W, H, c);
			}
	// The guard's own cell is held as a doorstep: nothing is built on it and
	// the corridor web counts it as its own, but it is not reserved, which the
	// guard's placement refuses. Left bare, the corridor pass widened its web
	// onto it (every free cell beside a reserved one) and a doorway whose hole
	// ran straight lost its guard: all four of Jebus Cross's 45000 links on
	// 108 s5001, every start walking into the centre unopposed.
	for (const c of guardCells) {
		if (!(blocked[levelIndex * W * H + c] & APPROACH)) approachHere.add(c);
		blocked[levelIndex * W * H + c] |= APPROACH;
	}

	// A template start's town stands at its zone's centre, where the engine
	// puts it: once the zones are laid each one's position moves to the centre
	// of mass of its ground (Zone::moveToCenterOfMass, CZonePlacer.cpp:1017) and
	// the main town goes on the cell nearest it (TownPlacer::placeMainTown). The
	// start cell only seeds the zone. Standing on it, a corner seed put the town
	// in its zone's corner against the map's edge, with the zone's other towns
	// beside it and its roads a fraction of the engine's (Jebus Cross 108: 356
	// road tiles against the corpus's 613). VMAPGEN_START_CENTRE=0 keeps the cell.
	phase('capitals');
	gcTrace('before capitals');
	// a hub: a zone that is no start, linked on land to every start zone of the level (two or more), as Jebus Cross's middle zone. Only a start
	// zone beside a hub has the keep-off below: Coldshadow's Fantasy has none (each of its side zones links one start), and its starts stay
	// where the engine's rule puts them under every setting (the lead, 2026-10-17 13:33, on the Opus Reviewer's pass 129)
	const startZones = tplZones ? tplZones.map((z, b) => ((z.type === 'playerStart' || z.type === 'cpuStart') && z.owner && startOfOwner(playerStarts, z.owner) ? b : -1)).filter(b => b >= 0) : [];
	const hubZones = new Set();
	// and only on the templates named for it: the Jebus family (Jebus Cross, Poor Jebus, HotA's Jebus Cross) by default. Structure alone did
	// not keep Coldshadow's Fantasy out: at 36x36 for five its zone 21 links every seated start (the Opus Reviewer, pass 130, pw_071), and the
	// lead's rule is that Coldshadow's starts never move. VMAPGEN_START_KEEP_OFF_TEMPLATES names the templates (comma separated, matched as
	// parts of the name, case aside; "all" for every template with a hub)
	const keepOffNames = (process.env.VMAPGEN_START_KEEP_OFF_TEMPLATES || 'jebus').toLowerCase().split(',').map(t => t.trim()).filter(Boolean);
	const tplName = String((p.zonePlan && p.zonePlan.templateName) || '').toLowerCase();
	const keepOffHere = keepOffNames.includes('all') || keepOffNames.some(t => tplName.includes(t));
	// no start zone of the template is a hub, seated or not: with fewer players than Coldshadow's eight, an unseated start zone linked to every
	// seated one counted as a hub and moved starts (the Opus Reviewer, pass 130: pw_057, pw_071 and pw_087, 4 of 552 starts)
	if (keepOffHere && startZones.length >= 2) (tplZones || []).forEach((z, h) => {
		if (z.type === 'playerStart' || z.type === 'cpuStart') return;
		if (startZones.every(s0 => landConns.some(c => (c.a === s0 && c.b === h) || (c.b === s0 && c.a === h)))) hubZones.add(h);
	});
	if (hubZones.size) console.error(`[gen] level ${levelIndex}: hub zone(s) for the start keep-off: ${[...hubZones].map(h => `${h} (template zone ${tplZones[h].id}, ${tplZones[h].type})`).join(', ')}; starts ${startZones.join(',')}`);
	if (tplZones && tplZones.length && process.env.VMAPGEN_START_CENTRE !== '0')
		tplZones.forEach((z, b) => {
			const s = (z.type === 'playerStart' || z.type === 'cpuStart') && z.owner && startOfOwner(playerStarts, z.owner);
			if (!s) return;
			// beside a hub, the town keeps 0.65 of its zone's radius (the radius of a disc of the zone's area) from it, the other zones and the
			// map's edge (townNearCentre keepOff; VMAPGEN_START_KEEP_OFF=0 is the old rule, a number sets the factor)
			let zc = 0; for (let c = 0; c < W * H; c++) if (zone[c] === b) zc++;
			const kf = process.env.VMAPGEN_START_KEEP_OFF !== undefined ? Number(process.env.VMAPGEN_START_KEEP_OFF) : 0.65;
			const keepOff = kf > 0 && hubZones.size ? Math.floor(kf * Math.sqrt(zc / Math.PI)) : 0;
			let at = townNearCentre(zone, b, W, H, levelIndex, blocked, water, barriers, p.startRingAim ? s : null, keepOff, hubZones);
			// a start zone that holds a second town: the start leaves room for it TOWN_WALK walking tiles off (K's town spacing)
			const extra = zoneMeta && zoneMeta[b] && zoneMeta[b].towns ? zoneMeta[b].towns.length : 0;
			if (at && extra && process.env.VMAPGEN_TOWN_WALK !== '0') {
				// the cap only on a map far below its template's size (the 72x72 whose treasure zone emptied); on 108, 144 and the islands starts moved 5 to 7
				const pair = startForSpacing(zone, b, W, H, levelIndex, blocked, water, barriers, at, Number.isFinite(p.tplAreaShare) && p.tplAreaShare < 0.3 ? START_MOVE : Infinity);
				if (pair && (pair.x !== at.x || pair.y !== at.y)) {
					console.error(`[gen] level ${levelIndex}: ${s.color || 'a player'}'s town off its zone's centre, (${at.x},${at.y}) -> (${pair.x},${pair.y}), so its second town can stand ${TOWN_WALK} walking tiles off`);
					at = pair;
				}
			}
			if (!at || (at.x === s.x && at.y === s.y)) return;
			console.error(`[gen] level ${levelIndex}: ${s.color || 'a player'}'s town to its zone's centre, `
				+ `(${s.x},${s.y}) -> (${at.x},${at.y})`);
			s.x = at.x;
			s.y = at.y;
		});
	// A free layout's start keeps its cell, but not one whose gate opens into another zone: the carve and the fill follow the
	// zones, so the town's way out lay under the next zone's cave rock and the start was shut (72x72 two levels 8 players seed
	// 896026, MapGen Dev's fuzz). Such a town goes to its zone's centre, as a template start's does. VMAPGEN_START_GATE_ZONE=0 off.
	if (!(tplZones && tplZones.length) && process.env.VMAPGEN_START_GATE_ZONE !== '0') {
		const vis = visitableCells(OBJECT_TEMPLATES.randomTown, 0, 0), dirs = allowedDirs(OBJECT_TEMPLATES.randomTown);
		for (const s of playerStarts) {
			const b = zone[s.y * W + s.x];
			if (b === undefined || b < 0) continue;
			let out = false;
			for (const [vx, vy] of vis) for (const [dx, dy] of dirs) {
				const x = s.x + vx + dx, y = s.y + vy + dy;
				if (x < 0 || y < 0 || x >= W || y >= H || zone[y * W + x] !== b) out = true;
			}
			// and the visiting tile itself: orange's at (2,18) lay in red's zone while its anchor did not, and mapsight read red's start as
			// having a town of its zone behind a guard (36x36 eight players seed 901, Opus Reviewer 2026-10-09)
			for (const [vx, vy] of vis) { const x = s.x + vx, y = s.y + vy; if (x < 0 || y < 0 || x >= W || y >= H || zone[y * W + x] !== b) out = true; }
			if (!out) continue;
			const at = townNearCentre(zone, b, W, H, levelIndex, blocked, water, barriers);
			if (!at || (at.x === s.x && at.y === s.y)) continue;
			console.error(`[gen] level ${levelIndex}: ${s.color || 'a player'}'s town's gate opened into another zone, `
				+ `(${s.x},${s.y}) -> (${at.x},${at.y})`);
			s.x = at.x;
			s.y = at.y;
		}
	}

	// The capitals pass and the gate-zone pass above move starts, so the town ground the doorway guards were moved off is the old
	// one. Measured again on the towns' final cells; a guard moved now leaves its cell to the doorway's hold and takes the hold off its new one.
	{
		const finalCells = startTownCells(playerStarts, W, H);
		const takenNow = c => (blocked[levelIndex * W * H + c] & OCCUPIED) || finalCells.has(c);
		for (const [g, from] of moveDoorGuards(guards, openings, takenNow, W, levelIndex)) {
			const k = levelIndex * W * H;
			guardCells.delete(from);
			if (approachHere.has(from)) blocked[k + from] &= ~APPROACH;
			reserveCell(blocked, levelIndex, W, H, from);
			heldHere.add(from);
			if (heldHere.has(g.cell)) blocked[k + g.cell] &= ~RESERVED;
			if (!(blocked[k + g.cell] & APPROACH)) approachHere.add(g.cell);
			blocked[k + g.cell] |= APPROACH;
			guardCells.add(g.cell);
		}
	}

	// Player starts claim their footprints FIRST so barriers, guards and
	// portals placed later route around them. owner on the randomTown makes
	// CGTownInstance::randomizeFaction resolve to that player's PRE-GAME
	// castle pick (getIthPlayersSettings(owner).castle), so the town follows
	// the faction selected or randomized in the lobby. No randomHero here:
	// header mainTown.generateHero spawns the starting hero itself.
	const objects = [];
	// towns is the caller's cross-level registry: dwellings on any level can
	// link to the nearest town's instanceName (the instanceNames map is
	// map-global, so a level-1 dwelling may legally chain a surface town).
	//
	// The town is the one object placed without a fits check in front of it,
	// because the player start has to win its cell. footprintBlock now refuses
	// an out-of-bounds footprint instead of wrapping onto the previous row, and
	// an anchor that cannot hold the town at all is worth saying out loud
	// rather than generating a map with a broken start.
	for (const s of playerStarts) {
		const entry = objectEntry('randomTown', s.x, s.y, levelIndex,
			OBJECT_TEMPLATES.randomTown, 'object',
			s.color ? { owner: s.color } : undefined);
		objects.push(entry);
		towns.push({ instanceName: entry.instanceName, x: s.x, y: s.y,
			l: levelIndex, gates: visitableCells(OBJECT_TEMPLATES.randomTown, s.x, s.y) });
		if (!footprintBlock(OBJECT_TEMPLATES.randomTown, s.x, s.y, levelIndex, W, H, blocked))
			console.error(`[gen] town for ${s.color || 'player'} at (${s.x},${s.y}) `
				+ 'does not fit on the map; its footprint was not reserved');
		// Hold the ground in front of the gate. A castle's own walls cover
		// every side but one, so a single object dropped on the wrong cell
		// seals the player in. On one underground seed the stranded sweep then
		// deleted the town itself and the map shipped with a player who had no
		// start at all.
		for (const [vx, vy] of visitableCells(OBJECT_TEMPLATES.randomTown, s.x, s.y))
			for (const [dx, dy] of allowedDirs(OBJECT_TEMPLATES.randomTown)) {
				const nx = vx + dx, ny = vy + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H || guardCells.has(ny * W + nx)) continue;
				reserveCell(blocked, levelIndex, W, H, ny * W + nx);
			}
		// The approach cell alone is not enough: the ground past it can be a
		// dead pocket walled by the town on one side and a mass on the rest,
		// and the first object to fill its mouth seals the start. Two cells
		// of apron around each gate cell stays reserved so the throat keeps
		// an exit even when a bank or a mine wants the same corner. 36x36
		// seed 42 islanded a player through a two-cell nook this way.
		for (const [vx, vy] of visitableCells(OBJECT_TEMPLATES.randomTown, s.x, s.y))
			for (const [dx, dy] of allowedDirs(OBJECT_TEMPLATES.randomTown)) {
				const ax = vx + dx, ay = vy + dy;
				for (let py = -2; py <= 2; py++)
					for (let px = -2; px <= 2; px++) {
						const nx = ax + px, ny = ay + py;
						// a doorway's guard may stand in the apron: reserved, the
						// doorway out of the start lost its guard (36x36 for
						// eight, seed 1110; Golems Aplenty 72, seed 2130)
						if (nx < 0 || ny < 0 || nx >= W || ny >= H || guardCells.has(ny * W + nx)) continue;
						reserveCell(blocked, levelIndex, W, H, ny * W + nx);
					}
			}
	}

	// Neutral towns for TOWN-class zones go here with the player towns, not
	// down in fillBiome: by the time a zone's fill pass ran, the ridge and
	// wall passes had already spent ~60% of its cells and a 5x3 town fit
	// nowhere - the census read 0.59 neutral towns/1k against the corpus's
	// 1.16, and the measured remainder was entirely player towns. Placed
	// here the later passes route around it the same way they route around
	// a start.
	// The connectivity guard at fillBiome time does not exist yet, so this
	// pass carries its own: a 5x3 in a narrow corridor plugs it and seals
	// whatever pocket lies past it (72x72 s5 islanded green this way).
	leakTrace('before towns', blocked, W, H, levelIndex, objects, barriers);
	phase('towns');
	gcTrace('before towns');
	const townGuard = makeConnectivityGuard(blocked, levelIndex, W, H, 2);
	const townZones = [];
	for (let b = 0; b < classes.length; b++)
		if (classes[b] === BIOME_CLASS.TOWN) townZones.push(b);
	// Towns per acre (queue item 19). townRatio works on zones and the zone
	// count caps at 12, so 72x72 and 108x108 both came out with about one
	// neutral town: 0.43 towns per 1000 floor cells on 108x108 against the
	// corpus's 1.04, 0.34 on 144x144 against 0.58. The corpus surface runs
	// 1.0 per 1000 cells up to 108x108, 0.58 at 144x144, 0.42 at 180x180.
	// The shortfall goes to non-player zones, one town each, farthest from
	// any start first (a neutral town beside one start is a free second
	// castle for that player alone; the corpus's templates park neutral towns
	// in treasure zones), through the same placement as a TOWN zone. The zone
	// keeps its class, so a loot zone keeps its loot. Template maps carry
	// their own town lists.
	// The underground gets its towns the same way, per acre of carved floor:
	// the corpus's two-level maps carry 7.9 neutral towns underground a map
	// against our 0.9 while this ran on the surface only (fidelity lens,
	// 2026-09-25, 32 two-level maps matched to the corpus).
	if (!tplZones) {
		const A = W * H;
		const perK = A <= 11664 ? 1.0
			: A <= 20736 ? 1.0 + (0.58 - 1.0) * (A - 11664) / (20736 - 11664)
			: A <= 32400 ? 0.58 + (0.42 - 0.58) * (A - 20736) / (32400 - 20736) : 0.42;
		// towns per acre of land: the size class sets the rate, water takes
		// ground away from it, rock takes it away underground
		let acres = landCells;
		if (underground && openMask) {
			acres = 0;
			for (let c = 0; c < W * H; c++) if (openMask[c]) acres++;
		}
		// S351 (2026-11-19, K: a lever that does nothing is a bug): the per-acre rate follows the Neutral town biomes slider against its default, as a fixed template's
		// count does (neutralTownScale), so 0 gives no neutral town, 1x the usual count and more of them more; before, the rate was the floor under every setting
		// and the slider moved the count only above it (S340 measured no change). VMAPGEN_TOWN_SLIDER=0 is the earlier count.
		const townScale = process.env.VMAPGEN_TOWN_SLIDER === '0' ? 1 : neutralTownScale(p);
		const extra = Math.max(0, Math.round(acres / 1000 * perK * townScale)
			- playerStarts.length - townZones.length);
		if (extra) {
			const far = b => playerStarts.reduce((m, s) =>
				Math.min(m, (s.x - seeds[b].x) ** 2 + (s.y - seeds[b].y) ** 2), Infinity);
			const cand = [];
			for (let b = 0; b < classes.length; b++)
				if (classes[b] !== BIOME_CLASS.PLAYER && classes[b] !== BIOME_CLASS.TOWN) cand.push(b);
			cand.sort((a, b) => far(b) - far(a) || a - b);
			townZones.push(...cand.slice(0, extra));
			console.error(`[gen] level ${levelIndex}: ${Math.min(extra, cand.length)} extra `
				+ `neutral town(s) for map area`);
		}
	}
	// the faction of each town biome of a free layout (b -> bare id), for the fill's dwellings
	const freeFaction = new Map();
	// a faction's native terrain as this level paints it: the core terrain by name, dirt (surface) or
	// subterranean (below) when the layer does not take it, null when the map has no such terrain
	const nativeShort = native => {
		if (!native) return null;
		const name = String(native).slice(String(native).lastIndexOf(':') + 1).toLowerCase();
		let id = null;
		for (const [sid, t] of terrainInfo || [])
			if (String(t.identifier).slice(String(t.identifier).lastIndexOf(':') + 1).toLowerCase() === name && terrainShortIds.includes(sid)) {
				if (String(t.name).startsWith('core:')) { id = sid; break; }
				id = id || sid;
			}
		if (!id) return null;
		const layer = underground ? 'underground' : 'surface';
		if (!((terrainInfo.get(id) || {}).allowedLayers || []).includes(layer)) {
			const fb = layer === 'surface' ? 'dirt' : 'subterra';
			for (const [sid, t2] of terrainInfo) if (t2.identifier === fb) { id = sid; break; }
		}
		return id;
	};
	for (const b of townZones) {
		const cells = [];
		for (let i = 0; i < zone.length; i++) if (zone[i] === b) cells.push(i);
		// Try cells nearest the zone seed first so the town reads as the
		// region's centre rather than whatever edge survived.
		const seed = seeds[b];
		cells.sort((p, q) => {
			const d = i => (i % W - seed.x) ** 2 + (((i / W) | 0) - seed.y) ** 2;
			return d(p) - d(q);
		});
		// A free layout's neutral town is a town of a faction rolled here, not the random-town placeholder the
		// engine rolls at load: its biome takes the faction's native terrain and its dwellings are that
		// faction's (K, 2026-09-30: castle dwellings beside Conflux; the engine's matchTerrainToTown does the same).
		const tpF = objectPools && objectPools.towns;
		let facB = null, townTpl = OBJECT_TEMPLATES.randomTown;
		if (tpF && tpF.free && process.env.VMAPGEN_FREE_TOWNS !== '0') {
			const cands = tpF.factions.filter(f => townTemplate(f, false, tpF.useMods));
			if (cands.length) { facB = cands[(rng() * cands.length) | 0]; townTpl = townTemplate(facB, false, tpF.useMods); }
		}
		let done = false;
		// K's town spacing: the door TOWN_WALK walking tiles from every start's and every town's door on the level; a zone with no such spot
		// takes the old rule below, logged
		const doorOf = (tpl, x, y) => { const v = visitableCells(tpl, x, y)[0]; return v ? v[1] * W + v[0] : -1; };
		const walkDoors = [...playerStarts.map(s2 => doorOf(OBJECT_TEMPLATES.randomTown, s2.x, s2.y)),
			...towns.filter(t => (t.l || 0) === levelIndex).map(t => (t.gates && t.gates[0] ? t.gates[0][1] * W + t.gates[0][0] : -1))];
		const walk = process.env.VMAPGEN_TOWN_WALK === '0' ? null : townWalk(W, H, levelIndex, blocked, water, walkDoors);
		for (const pass of walk ? [0, 1] : [1]) {
		if (done) break;
		if (pass === 1 && walk) console.error(`[gen] level ${levelIndex}: zone ${b}'s neutral town has no spot ${TOWN_WALK} walking tiles from every other town`);
		// no spot keeps the rule: the zone's cells farthest from every other town come first, so the pair keeps the widest gap the zone allows
		// (the lead, 2026-10-09: close towns only where nothing else fits, and as far apart as they can be)
		const gapOf = c => { const dd = doorOf(townTpl, c % W, (c / W) | 0); if (dd < 0) return -1; if (walk[dd] < 1e9) return walk[dd]; let m = 1e9; for (const d of walkDoors) if (d >= 0) m = Math.min(m, Math.max(Math.abs(d % W - c % W), Math.abs(((d / W) | 0) - ((c / W) | 0)))); return m; };
		const order = pass === 1 && walk ? cells.slice().sort((p2, q) => gapOf(q) - gapOf(p2)) : cells;
		for (const i of order) {
			const x = i % W, y = (i / W) | 0;
			// No neutral town within 12 cells of a start: on corpus 108x108
			// maps 2 of 103 owned towns have one within 10 (median nearest
			// 22), and ours had 3 of 16, one at 6, which hands that player a
			// second castle on day one.
			if (playerStarts.some(s =>
				Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < 12)) continue;
			if (pass === 0) {
				const dd = doorOf(townTpl, x, y);
				if (dd < 0 || walk[dd] < TOWN_WALK) continue;
				// where the walk reaches nothing (a cave before its carve) the straight distance keeps the rule too
				if (walk[dd] >= 1e9 && walkDoors.some(c => c >= 0 && Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y)) < TOWN_WALK)) continue;
			}
			if (!footprintFits(townTpl, x, y, levelIndex,
					W, H, blocked)) continue;
			if (!entranceOpen(townTpl, x, y, levelIndex,
					W, H, blocked, null)) continue;
			// a straight front of its own, and no other door's last one taken (takesLastFront)
			if (!straightFront(townTpl, x, y, levelIndex, W, H, blocked) || takesLastFront(townTpl, x, y, levelIndex, W, H, blocked, objects)) continue;
			// the door and the tiles before it lie in the town's own zone: the spot is chosen by its anchor (the footprint's bottom right), and a door
			// two tiles to its left opened into a start's zone, which then held two towns (144x144 eight players free seed 3: green's zone 3, the town
			// of zone 27 at (107,5))
			if (process.env.VMAPGEN_TOWN_OWN_DOOR !== '0' && visitableCells(townTpl, x, y).some(([vx, vy]) => zone[vy * W + vx] !== b
					|| allowedDirs(townTpl).some(([dx, dy]) => { const nx = vx + dx, ny = vy + dy; return nx >= 0 && ny >= 0 && nx < W && ny < H && zone[ny * W + nx] !== b; }))) continue;
			const walls = blockingCells(townTpl, x, y)
				.map(([a, b2]) => b2 * W + a);
			if (!townGuard.accepts(walls)) continue;
			const np = playerStarts.length
				? playerStarts.reduce((m, s) =>
						(s.x - x) ** 2 + (s.y - y) ** 2 < (m.x - x) ** 2 + (m.y - y) ** 2 ? s : m)
				: null;
			const entry = facB
				? objectEntry('town', x, y, levelIndex, townTpl, facB.bare, { hasFort: false })
				: objectEntry('randomTown', x, y, levelIndex,
					townTpl, 'object',
					np && np.color ? { alignmentToPlayer: np.color } : undefined);
			if (facB) {
				const mods = townMods(facB, tpF.useMods);
				if (mods.length) entry.mod = mods;
				freeFaction.set(b, facB.bare);
				const nt = nativeShort(facB.native);
				if (nt) biomeTerrain[b] = nt;
			}
			objects.push(entry);
			towns.push({ instanceName: entry.instanceName, x, y,
				l: levelIndex,
				gates: visitableCells(townTpl, x, y) });
			footprintBlock(townTpl, x, y, levelIndex, W, H, blocked);
			townGuard.refresh();
			// Same apron rule as a player start: the cells a hero steps on to
			// open the gate stay reserved, so nothing seals the town in.
			for (const [vx, vy] of visitableCells(townTpl, x, y))
				for (const [dx, dy] of allowedDirs(townTpl)) {
					const nx = vx + dx, ny = vy + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					reserveCell(blocked, levelIndex, W, H, ny * W + nx);
				}
			done = true;
			break;
		}
		}
		if (!done)
			console.error(`[gen] level ${levelIndex}: no cell fits a neutral town `
				+ `in zone ${b} (${classes[b]}, ${cells.length} cells)`);
	}

	// A template zone's own towns are put down in its fill, and by then the
	// ridge and wall passes had spent most of the zone: 8XM8 lost one to
	// three of its nine neutral towns a map for want of room. The engine
	// places a zone's towns before anything else in it (TownPlacer), so their
	// ground is held here: the footprint (as OCCUPIED) and the apron before the
	// gate (RESERVED), so every later pass routes around it. The fill puts the
	// town on the held spot (content.js, zoneMeta.townSpots).
	// Where they go is the engine's rule too: a zone's first town nearest its
	// centre (TownPlacer::placeMainTown; a start zone's first is its player's),
	// and each town after it on the ground farthest from everything the zone
	// holds by then, its towns and the guards in its doorways
	// (ObjectManager::createRequiredObjects, OptimizeType::DISTANCE). All of
	// them used to go nearest the zone's seed, which in a start zone is the
	// start itself: Jebus Cross put a player's two extra towns against their own,
	// where the engine spreads them to the zone's far corners.
	// VMAPGEN_TOWN_SPREAD=0 keeps the seed order.
	if (tplZones && zoneMeta) {
		const townTpl = OBJECT_TEMPLATES.randomTown;
		const spread = process.env.VMAPGEN_TOWN_SPREAD !== '0';
		// K's town spacing: every door this level holds so far (the starts', the towns already put, each spot as it is taken)
		const doorAt = (x, y) => { const v = visitableCells(townTpl, x, y)[0]; return v ? v[1] * W + v[0] : -1; };
		const townDoors = process.env.VMAPGEN_TOWN_WALK === '0' ? null
			: [...playerStarts.map(s2 => doorAt(s2.x, s2.y)), ...towns.filter(t => (t.l || 0) === levelIndex).map(t => doorAt(t.x, t.y))];
		let walkNow = null;
		let walkShort = 0;
		zoneMeta.forEach((meta, b) => {
			const want = meta && meta.towns ? meta.towns.length : 0;
			if (!want) return;
			meta.townSpots = [];
			const cells = [];
			for (let i = 0; i < zone.length; i++) if (zone[i] === b) cells.push(i);
			const sd = seeds[b];
			const bySeed = cells.slice().sort((p2, q) => ((p2 % W - sd.x) ** 2 + (((p2 / W) | 0) - sd.y) ** 2)
				- ((q % W - sd.x) ** 2 + (((q / W) | 0) - sd.y) ** 2));
			// what the zone's later towns keep away from
			const held = [];
			for (const s of playerStarts)
				if (zone[s.y * W + s.x] === b)
					for (const [a, b2] of blockingCells(townTpl, s.x, s.y)) held.push(b2 * W + a);
			for (const o of openings)
				if (o.a === b || o.b === b) held.push(...o.hole);
			const hasStart = playerStarts.some(s => zone[s.y * W + s.x] === b);
			const order = () => {
				if (!spread) return bySeed;
				if (!hasStart && !meta.townSpots.length) return cellsByCentre(zone, b, W, H, water);
				const far = new Map();
				for (const c of cells) {
					const x = c % W, y = (c / W) | 0;
					let m = Infinity;
					for (const h of held) {
						const d = (h % W - x) ** 2 + (((h / W) | 0) - y) ** 2;
						if (d < m) m = d;
					}
					far.set(c, m);
				}
				return cells.slice().sort((p2, q) => far.get(q) - far.get(p2) || p2 - q);
			};
			const why = { near: 0, fit: 0, guard: 0, reach: 0 };
			// a start zone's extra towns keep a land way to the start: their door must be joined to the start's tile by the zone's ground
			// outside the town's own cells (a town on a neck of land with its door on the dead end beyond it, 4p 72x72 wet line seed 4: a town's door on a four-tile shore strip, Opus Map Vision 13:20).
			// VMAPGEN_TOWN_REACH=0 skips the rule
			let landFrom = null, landWay = [];
			const extraWalls = new Set();
			if (hasStart && water && process.env.VMAPGEN_TOWN_REACH !== '0') {
				const st = playerStarts.find(s => zone[s.y * W + s.x] === b);
				// the zone's ground joined to the start's tile without crossing `gone` (the cells a town would cover)
				landFrom = gone => {
					const seen = new Uint8Array(W * H);
					const par = new Int32Array(W * H).fill(-1); seen.par = par;
					const q = [st.y * W + st.x];
					seen[q[0]] = 1;
					for (let h = 0; h < q.length; h++) {
						const c = q[h], cx = c % W, cy = (c / W) | 0;
						for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
							const nx = cx + dx, ny = cy + dy;
							if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
							const m = ny * W + nx;
							if (seen[m] || zone[m] !== b || water[m] || gone.has(m) || extraWalls.has(m)) continue;
							seen[m] = 1; par[m] = c; q.push(m);
						}
					}
					return seen;
				};
			}
			let band = false, walkOff = !townDoors;
			while (meta.townSpots.length < want) {
				let spot = -1;
				if (!walkOff && !walkNow) walkNow = townWalk(W, H, levelIndex, blocked, water, townDoors);
				for (const i of order()) {
					const x = i % W, y = (i / W) | 0;
					if (!walkOff) { const dd = doorAt(x, y); if (dd < 0 || walkNow[dd] < TOWN_WALK || (walkNow[dd] >= 1e9 && townDoors.some(c => c >= 0 && Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y)) < TOWN_WALK))) { why.walk = (why.walk || 0) + 1; continue; } }
					// the same distance rule as the neutral towns above, except in a
					// player's own zone, whose extra towns are that player's
					if (!meta.ownerColor && playerStarts.some(s =>
						Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < 12)) { why.near++; continue; }
					// two cells clear of the map edge: one held against the edge let
					// later walls close a pocket behind it, which the pocket pass then
					// opened by removing the town (2SM4d seed 101). Spread to the
					// zone's edges, a town also keeps inside the zone and off its walls.
					// the town's whole picture on the map (K, 2026-10-08, the top edge): a town is drawn over a 6x6 mask (the core towns'), so its anchor stands
					// 5 rows and columns in at least; held one row higher, the town was refused there later and laid 28 tiles off (K's XL map, (44,4))
					if (y < Math.max(5, townTpl.mask.length - 1) || x < Math.max(5, Math.max(...townTpl.mask.map(r => r.length)) - 1)) { why.fit++; continue; }
					if (spread ? !townFitsZone(zone, b, x, y, W, H, levelIndex, blocked, barriers, band)
						: blockingCells(townTpl, x, y).some(([a, b2]) => a < 2 || b2 < 2 || a > W - 3 || b2 > H - 3)
							|| !footprintFits(townTpl, x, y, levelIndex, W, H, blocked)
							|| !entranceOpen(townTpl, x, y, levelIndex, W, H, blocked, null)) { why.fit++; continue; }
					const walls = blockingCells(townTpl, x, y).map(([a, b2]) => b2 * W + a);
					if (landFrom) {
						landWay = [];
						const land = landFrom(new Set(walls));
						let reach = -1;
						for (const [vx, vy] of visitableCells(townTpl, x, y)) {
							for (const [dx, dy] of allowedDirs(townTpl)) {
								const nx = vx + dx, ny = vy + dy;
								if (reach < 0 && nx >= 0 && ny >= 0 && nx < W && ny < H && land[ny * W + nx]) reach = ny * W + nx;
							}
						}
						if (reach < 0) { why.reach++; continue; }
						landWay = [];
						for (let c = reach, k = 0; c >= 0 && k < 10; c = land.par[c], k++) landWay.push(c);
					}
					if (!townGuard.accepts(walls)) { why.guard++; continue; }
					// the footprint as OCCUPIED, which it will be: every pass keeps off
					// that (the map-edge rim fill covered a merely RESERVED footprint)
					for (const c of walls) blocked[levelIndex * W * H + c] |= OCCUPIED;
					townGuard.refresh();
					for (const [vx, vy] of visitableCells(townTpl, x, y))
						for (const [dx, dy] of allowedDirs(townTpl)) {
							const nx = vx + dx, ny = vy + dy;
							if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
							reserveCell(blocked, levelIndex, W, H, ny * W + nx);
						}
					held.push(...walls);
					for (const c of walls) extraWalls.add(c);
					// the first tiles of that way stay free of objects (reserved ground is walkable): scenery laid later closed the neck
					for (const c of landWay) if (!walls.includes(c)) reserveCell(blocked, levelIndex, W, H, c);
					landWay = [];
					spot = i;
					break;
				}
				// a small zone the border band fills (36x36 two-player Coldshadow: 255 tiles, every cell refused): once more with
				// the band's inner cells open to the town
				if (spot < 0 && spread && !band) { band = true; continue; }
				// no spot keeps K's town spacing in this zone: the old rules, counted
				if (spot < 0 && !walkOff) { if (process.env.VMAPGEN_TOWN_TRACE) console.error(`[town] zone ${meta.spec && meta.spec.id}: no spot ${TOWN_WALK} walking tiles away, refused ${JSON.stringify(why)}, zone ${cells.length} tiles`); walkOff = true; band = false; walkShort++; continue; }
				if (spot < 0) break;
				meta.townSpots.push(spot);
				if (townDoors) { townDoors.push(doorAt(spot % W, (spot / W) | 0)); walkNow = null; }
			}
			if (process.env.VMAPGEN_TOWN_TRACE) console.error(`[town] zone ${meta.spec && meta.spec.id}: land way rule ${landFrom ? 'on' : 'off'}, ${why.reach} spot(s) refused`);
			if (meta.townSpots.length < want)
				console.error(`[gen] level ${levelIndex}: zone ${meta.spec && meta.spec.id} holds ground for `
					+ `${meta.townSpots.length} of its ${want} town(s) (cells refused: near a start ${why.near}, no fit ${why.fit}, would cut the zone ${why.guard}, no land way to the start ${why.reach}; zone ${cells.length} tiles)`);
		});
		if (walkShort) console.error(`[gen] level ${levelIndex}: ${walkShort} town(s) with no spot ${TOWN_WALK} walking tiles from every other town (the old rule placed them)`);
		// Every start gets as many towns as the others: where one start zone found no room for its extra town, the other start
		// zones give theirs up too (K, 2026-10-05, small islands Coldshadow: "one start got two castles and the other didn't").
		// Counted on this level. VMAPGEN_START_TOWNS_EQUAL=0 off.
		if (process.env.VMAPGEN_START_TOWNS_EQUAL !== '0') {
			const startZones = [];
			zoneMeta.forEach((meta, b) => { if (meta && meta.townSpots && meta.towns && meta.towns.length && playerStarts.some(s => zone[s.y * W + s.x] === b)) startZones.push(meta); });
			if (startZones.length > 1) {
				const least = Math.min(...startZones.map(m => m.townSpots.length));
				let given = 0;
				for (const meta of startZones) {
					while (meta.townSpots.length > least) {
						const i = meta.townSpots.pop();
						for (const [a, b2] of blockingCells(townTpl, i % W, (i / W) | 0)) if (a >= 0 && b2 >= 0 && a < W && b2 < H) blocked[levelIndex * W * H + b2 * W + a] &= ~OCCUPIED;
						// and the apron held before its gate
						for (const [vx, vy] of visitableCells(townTpl, i % W, (i / W) | 0)) for (const [dx, dy] of allowedDirs(townTpl)) {
							const nx = vx + dx, ny = vy + dy;
							if (nx >= 0 && ny >= 0 && nx < W && ny < H) blocked[levelIndex * W * H + ny * W + nx] &= ~RESERVED;
						}
						given++;
					}
					meta.towns = meta.towns.slice(0, least);
				}
				if (given) { townGuard.refresh(); console.error(`[gen] level ${levelIndex}: start zones kept equal at ${least} extra town(s) each, ${given} given up`); }
			}
		}
	}

	// The ground of each subterranean gate a template link down to the next
	// level will need. The engine places a zone's connections before any of its
	// objects (ConnectionsPlacer), and a gate pair needs one x,y open in both
	// zones; left to the end, the surface half found its ground spent and the
	// cave half found rock, so [HotA] Nostalgia's 24 links between levels made
	// 0-5 gate pairs and monoliths took the rest (corpus: 21 gates a map). The
	// site is in this end's zone, nearest where the zone at the other end is
	// laid out (crossLevelAnchors puts it on the mean of its partners here),
	// held as a town's ground is; the level below opens its cave under it and
	// holds the other half, and the gate pass tries the pair there first.
	// Where a link's gate or monolith goes, by the engine's rule: on the ground farthest from every object its zone
	// holds by then, its towns and the guards in its doorways (ConnectionsPlacer::selfSideIndirectConnection weighs a
	// gate site by the two levels' nearest-object distances; ObjectManager::createRequiredObjects puts a monolith with
	// OptimizeType::DISTANCE). Ours went nearest the zone's seed or under its partner's, beside the town: gates and
	// monoliths 10 tiles from their zone's town against the engine's 26, and its roads, which run town to link end,
	// a third short (Coldshadow's Fantasy, mapsight gate, 2026-10-02). Distances past VMAPGEN_LINK_FAR_CAP (26) tie,
	// and the old aim breaks the tie, so the level below still lays its zone under the gate. VMAPGEN_LINK_FAR=0 is
	// the old aim alone. Gates keep the old aim unless VMAPGEN_LINK_FAR_GATES=1: the level below lays the partner zone
	// round it, and far sites left 10 of 12 with no ground under them (seed 1, 2026-10-02).
	// A free layout's portal ends too: there each end stood on the first open cell past the zone line at the same border spot, so a pair's
	// two monoliths faced each other three to six tiles apart and their roads ran together (K, 2026-10-18, a large open map: "two portals that
	// lead to one another and are right next to eachother, but also partially share a road"; all six pairs of seed 1244039256 so).
	const linkFar = process.env.VMAPGEN_LINK_FAR !== '0';
	const LINK_CAP = Number(process.env.VMAPGEN_LINK_FAR_CAP || 26);
	const gateSitesSoFar = [];
	const farSources = () => {
		const src = [];
		for (const o of objects) if ((o.l || 0) === levelIndex && /^(town$|randomTown$|subterraneanGate|monolith|randomMonster|monster)/.test(o.type)) src.push([o.x, o.y]);
		for (const c of guardCells) src.push([c % W, (c / W) | 0]);
		for (const m of zoneMeta || []) for (const i of (m && m.townSpots) || []) src.push([i % W, (i / W) | 0]);
		for (const g of gateSitesSoFar) src.push([g.x, g.y]);
		return src;
	};
	const farScore = (src, c) => {
		const x = c % W, y = (c / W) | 0;
		let d = Infinity;
		for (const [a2, b2] of src) { const e = Math.hypot(a2 - x, b2 - y); if (e < d) d = e; }
		return Math.min(d, LINK_CAP);
	};
	gcTrace('before the gate sites');
	const gateSites = [];
	if (tplZones && p.zonePlan && !underground && (p.zonePlan.perLevel || []).length > levelIndex + 1) {
		const links = crossLinks(p.zonePlan, levelIndex).filter(c => c.lo.l === levelIndex);
		const partners = new Map();
		for (const c of links) {
			if (!partners.has(c.hi.i)) partners.set(c.hi.i, []);
			partners.get(c.hi.i).push(c.lo.i);
		}
		const tpl = OBJECT_DEFS.subterraneanGate;
		// The site, its approach and the ring round them stay off the zone's border wall. Aimed at the mean of
		// its partners, two zones gated to the same zone below (Coldshadow's Fantasy 15 and 16 to 20) put their
		// sites on the wall between them; the approach cells held there kept the wall open, an unguarded passage
		// between zones the template never joins (tools/mapsight zones, 2026-10-01). VMAPGEN_GATE_CLEAR_BORDER=0
		// is the old check.
		const clearOfBorder = (t, x, y, z) => {
			if (process.env.VMAPGEN_GATE_CLEAR_BORDER === '0') return true;
			const own = blockingCells(t, x, y).concat(visitableCells(t, x, y));
			for (const [vx, vy] of visitableCells(t, x, y)) for (const [dx, dy] of allowedDirs(t)) own.push([vx + dx, vy + dy]);
			for (const [a, b] of own)
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						const nx = a + dx, ny = b + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) return false;
						const k = ny * W + nx;
						if (zone[k] !== z || barriers.has(k)) return false;
					}
			return true;
		};
		for (const c of links) {
			const ps = partners.get(c.hi.i).map(i => seeds[i]).filter(Boolean);
			if (!ps.length || !seeds[c.lo.i]) continue;
			// a start pinned below lays its zone round its own town, not on the
			// mean of its partners here
			const pin = pinnedStartSeed(p.zonePlan, c.hi, alignPlayers || playerStarts, W, H);
			const ax = pin ? pin.x : ps.reduce((s, q) => s + q.x, 0) / ps.length;
			const ay = pin ? pin.y : ps.reduce((s, q) => s + q.y, 0) / ps.length;
			const cells = [];
			for (let i = 0; i < zone.length; i++) if (zone[i] === c.lo.i && !(water && water[i])) cells.push(i);
			const aim = c2 => (c2 % W - ax) ** 2 + (((c2 / W) | 0) - ay) ** 2;
			if (linkFar && !pin && process.env.VMAPGEN_LINK_FAR_GATES === '1') {
				const src = farSources(), far = new Map(cells.map(c2 => [c2, farScore(src, c2)]));
				cells.sort((a, b) => far.get(b) - far.get(a) || aim(a) - aim(b));
			} else cells.sort((a, b) => aim(a) - aim(b));
			// a site whose body leaves the way past it on a diagonal only (cornersOnly) is kept as a spare, taken when no other fits
			let spare = -1;
			const hold = (x, y) => {
				holdGateGround(tpl, x, y, levelIndex, W, H, blocked);
				townGuard.refresh();
				gateSites.push({ k: c.k, x, y });
				gateSitesSoFar.push({ x, y });
				if (process.env.VMAPGEN_GATE_TRACE)
					console.error(`[gate] link ${c.k}: zone ${c.lo.i} to ${c.hi.i} below${pin ? ' (a start)' : ''}, `
						+ `aimed at (${ax.toFixed(0)},${ay.toFixed(0)}), site (${x},${y})`);
			};
			let held = false;
			for (const i of cells) {
				const x = i % W, y = (i / W) | 0;
				if (blockingCells(tpl, x, y).some(([a, b]) => a < 3 || b < 3 || a > W - 4 || b > H - 4)) continue;
				if (!footprintFits(tpl, x, y, levelIndex, W, H, blocked)) continue;
				if (!inZone(tpl, x, y, zone, c.lo.i, W, H)) continue;
				if (!clearOfBorder(tpl, x, y, c.lo.i)) continue;
				if (!entranceOpen(tpl, x, y, levelIndex, W, H, blocked, null)) continue;
				// the ground held before it never takes a doorway guard's cell:
				// it did on Coldshadow's Fantasy 36 (seed 1124), and the doorway
				// stood open
				if (visitableCells(tpl, x, y).some(([vx, vy]) => allowedDirs(tpl)
					.some(([dx, dy]) => guardCells.has((vy + dy) * W + vx + dx)))) continue;
				const walls = blockingCells(tpl, x, y).map(([a, b]) => b * W + a);
				if (!townGuard.accepts(walls)) continue;
				if (cornersOnly(walls, levelIndex, W, H, blocked)) { if (spare < 0) spare = i; continue; }
				hold(x, y);
				held = true;
				break;
			}
			if (!held && spare >= 0) hold(spare % W, (spare / W) | 0);
		}
		if (links.length)
			console.error(`[gen] level ${levelIndex}: ground held for ${gateSites.length} of ${links.length} gate(s) down`);
	}
	gcTrace('after the gate sites');

	// Boats and shipyards (waterfill.js, water W2) go in with the towns, so
	// every later pass routes around them and their boarding cells stay free.
	// Their own stream, so a dry map draws exactly what it did before.
	leakTrace('before harbours', blocked, W, H, levelIndex, objects, barriers);
	phase('harbours');
	gcTrace('before harbours');
	const harbours = water ? placeHarbours({ W, H, l: levelIndex, water, zone, blocked,
		rng: xorshift(((params.seed || 1) ^ 0x5eaf00d) >>> 0), p, objects, towns,
		playerStarts, objectEntry, islands: !!p.waterIslands, keepClear: guardCells,
		doorCells: openings.filter(o => o.kind !== 'portal').flatMap(o => o.hole.concat(o.inner || [])),
		hubCells: p.hubCells && p.hubCells.length ? p.hubCells : null }) : [];

	// Portal links (queue 27) go in with the towns. A portal border is all
	// wall, so the monolith pair is the only way between its two zones, and
	// every later pass routes around the pair and follows it as a link (the
	// open ground in front of one end reaches the ground in front of the
	// other). They used to be placed near the end, on cells the rim pass had
	// already reserved, so no pair ever went down.
	// guardPortals (off by default): a monster in front of each end, its level
	// chosen the way a doorway guard's is, so a portal costs a fight too.
	const links = [];
	const openBeside = (tpl, x, y) => {
		const own = new Set(blockingCells(tpl, x, y).map(([a, b]) => b * W + a));
		const out = [];
		for (const [vx, vy] of visitableCells(tpl, x, y))
			for (const [dx, dy] of allowedDirs(tpl)) {
				const nx = vx + dx, ny = vy + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const c = ny * W + nx;
				// a zone wall cell is not open ground, though its scenery comes later: a monolith's guard stood on one and its
				// ring kept the wall from being filled, a hole between zones the template never links (K's line, 72x72
				// seed 3, zones 9 and 19, 2026-10-04: mapsight road gap (24,26)). VMAPGEN_PORTAL_OFF_WALL=0 off.
				if (wallOff && barriers.has(c)) continue;
				if (!own.has(c) && !(blocked[levelIndex * W * H + c] & OCCUPIED)) out.push(c);
			}
		return out;
	};
	const wallOff = process.env.VMAPGEN_PORTAL_OFF_WALL !== '0';
	// the planned cell, or the nearest cell of the same zone where a monolith
	// fits with open ground in front of it
	// A portal is a fight to use when its entrance, or every cell a hero can
	// step to it from, lies in a monster's 3x3. Out of reach of the guards
	// already standing on this level where it can be, and four cells or more
	// from any other gate or monolith, so neither one's guard can stand over
	// the other: on [HotA] Nostalgia seed 5002 teal's free monolith went down
	// three cells from the next portal, whose guard then had no cell that did
	// not cover it, and teal was cut off from the three starts it shares
	// ground with.
	const inGuardReach = () => {
		const reach = new Set(), ends = [];
		for (const o of objects) {
			if ((o.l || 0) !== levelIndex || !o.template) continue;
			if (/^(monster|randomMonster)/.test(o.type))
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
					for (let dy = -1; dy <= 1; dy++)
						for (let dx = -1; dx <= 1; dx++) reach.add((vy + dy) * W + vx + dx);
			else if (o.type === 'monolithTwoWay' || o.type === 'subterraneanGate')
				ends.push(...visitableCells(o.template, o.x, o.y));
		}
		reach.ends = ends;
		return reach;
	};
	const guardedAt = (reach, monoTpl, x, y) => {
		const mine = visitableCells(monoTpl, x, y);
		if (mine.some(([vx, vy]) => reach.has(vy * W + vx))) return true;
		if (mine.some(([vx, vy]) => reach.ends.some(([ex, ey]) => Math.max(Math.abs(ex - vx), Math.abs(ey - vy)) < 4)))
			return true;
		const ways = openBeside(monoTpl, x, y);
		return ways.length > 0 && ways.every(c => reach.has(c));
	};
	// Where a link's monolith goes. With linkFar (every map since 2026-10-18, the free layout too: K's large open map had all six pairs
	// facing each other across the zone line) on the zone's ground farthest from its towns, guards and the link ends placed so far, clear of
	// guard reach and 5 tiles from another link end where a cell allows it, else on the farthest cell that fits. That second round is what
	// answers the worry that held the free layout back (on 36x36 for eight the spacing left a start with no ground to top up): no end goes
	// unplaced for the spacing, and the seven start test files pass 19 of 19 (the Reviewer, pass 155). With VMAPGEN_LINK_FAR=0, the old
	// rule: the cell nearest the opening's anchor, clear of guard reach on a template map.
	const portalSpotWith = (cell, z, monoTpl, partner, needBelow) => {
		const cx = cell % W, cy = (cell / W) | 0;
		const reach = inGuardReach();
		if (linkFar) {
			const src = farSources();
			const cells = [];
			for (let i = 0; i < zone.length; i++) if (zone[i] === z && !(water && water[i])) cells.push(i);
			const rim = rimDistance(zone, W, H);
			const far = new Map(cells.map(c2 => [c2, (rim[c2] >= 3 ? 100 : 0) + farScore(src, c2)]));
			const aim = c2 => (c2 % W - cx) ** 2 + (((c2 / W) | 0) - cy) ** 2;
			cells.sort((a, b) => far.get(b) - far.get(a) || aim(a) - aim(b));
			// the second end keeps 10 tiles or more from the first where a site allows it, in a straight line (K, 2026-10-18: pairs facing
			// each other a few tiles apart; 0.3.18 left 10 pairs under 10 tiles on the 98 grid maps). VMAPGEN_PARTNER_FAR=0 off.
			const farOK = (x, y) => !partner || process.env.VMAPGEN_PARTNER_FAR === '0' || (x - partner[0]) ** 2 + (y - partner[1]) ** 2 >= 100;
			for (const clear of [true, false])
				for (const wantFar of partner ? [true, false] : [false])
				for (const c2 of cells) {
					const x = c2 % W, y = (c2 / W) | 0;
					if (wantFar && !farOK(x, y)) continue;
					if (!inZone(monoTpl, x, y, zone, z, W, H)) continue;
					if (!footprintFits(monoTpl, x, y, levelIndex, W, H, blocked)) continue;
					if (!entranceOpen(monoTpl, x, y, levelIndex, W, H, blocked, null)) continue;
					if (needBelow && !belowOk(monoTpl, x, y, z)) continue;
					if (clear && guardedAt(reach, monoTpl, x, y)) continue;
					// never beside another link end (K, 2026-10-02: "monoliths SHOULD NEVER be stacked like that")
					if (clear && (gateSitesSoFar.some(g => Math.max(Math.abs(g.x - x), Math.abs(g.y - y)) <= 5)
						|| objects.some(o => (o.l || 0) === levelIndex && /^(monolith|subterraneanGate)/.test(o.type) && Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= 5))) continue;
					gateSitesSoFar.push({ x, y });
					return [x, y];
				}
		}
		for (const clear of tplZones ? [true, false] : [false])
			for (let r = 0; r <= 6; r++)
				for (let dy = -r; dy <= r; dy++)
					for (let dx = -r; dx <= r; dx++) {
						if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
						const x = cx + dx, y = cy + dy;
						if (x < 0 || y < 0 || x >= W || y >= H || !inZone(monoTpl, x, y, zone, z, W, H)) continue;
						if (!footprintFits(monoTpl, x, y, levelIndex, W, H, blocked)) continue;
						if (!entranceOpen(monoTpl, x, y, levelIndex, W, H, blocked, null)) continue;
						if (needBelow && !belowOk(monoTpl, x, y, z)) continue;
						if (clear && guardedAt(reach, monoTpl, x, y)) continue;
						if (!clear && process.env.VMAPGEN_GATE_TRACE)
							console.error(`[gate] level ${levelIndex}: portal in zone ${z} at (${x},${y}) stands in a guard's reach`);
						return [x, y];
					}
		return null;
	};
	// the tile straight below the end's visit tile, its exit spot where its guard stands (guardsOnExits), is open ground of the zone: on the map,
	// not water, not a zone wall, nothing on it. The engine sites a guarded object only where its guard fits there; ours put ends on the map's
	// bottom row or against rock and water (rel-0320-stock remakes: pw_080 3 on the edge, pw_036 8 against rock). VMAPGEN_END_BELOW=0 off.
	const belowOk = (monoTpl, x, y, z) => {
		if (process.env.VMAPGEN_END_BELOW === '0') return true;
		const v = visitableCells(monoTpl, x, y)[0];
		if (!v || v[1] + 1 >= H - 1) return false;
		const c = (v[1] + 1) * W + v[0];
		return zone[c] === z && !(water && water[c]) && !barriers.has(c) && !doorNow.has(c) && (!(blocked[levelIndex * W * H + c] & OCCUPIED) || (decorOnlyAt(decorHolder, levelIndex, W, H).get(c) === 1 && !decorOnZoneLine(decorHolder, levelIndex, W, H, zone, c)))
			&& guardFitsBelow(monoTpl, x, y, levelIndex, W, H, blocked);
	};
	// the exit spot off every town's doorstep (nearDoorstep), worked out once per siting
	let doorNow = new Set();
	// scenery alone on the tile below counts as open: guardsOnExits takes it off (pw_028's zone 1 had no other site)
	const decorHolder = { objects };
	// a site whose exit spot is free first, then the old rule, so no end goes unplaced
	const portalSpot = (cell, z, monoTpl, partner = null) => { doorNow = nearDoorstep(objects, levelIndex, W, H, blocked); return portalSpotWith(cell, z, monoTpl, partner, true) || portalSpotWith(cell, z, monoTpl, partner, false); };
	// Guards at bottlenecks off (guardBottlenecks 0) leaves every way between
	// biomes open, portals and gates as well as passages
	const linkGuardsOff = Number(p.guardBottlenecks) === 0;
	// Guards at portals: 0 Off, 1 On, 2 Template (the default; a stored 1 from before was the old On)
	const portalMode = (p.guardPortals === undefined || p.guardPortals === null || !Number.isFinite(Number(p.guardPortals))) ? 2 : Math.max(0, Math.min(2, Math.round(Number(p.guardPortals))));
	// a portal's guard cells, those whose reach covers nothing but the portal
	// first (content.js reachOnReserved): a guard over the next portal made a
	// link the template leaves free a fight ([HotA] Nostalgia seed 5002, two
	// monoliths side by side in teal's zone)
	const guardSpots = (monoTpl, mx, my) => {
		// never a doorway guard's cell: a portal's guard took one on [HotA]
		// Nostalgia squeezed to 36x36 (seed 3126) and the doorway stood open
		const beside = openBeside(monoTpl, mx, my).filter(c => !guardCells.has(c));
		if (!tplZones) {
			// without template zones too, the engine's order (a free layout's portal guards took the first way in, the tile left of the monolith:
			// 7618e60 pw_013, 15 of its 26 end guards, and 4 of its ends a hero left round the guard). VMAPGEN_GUARD_STOCK=0: the approach order.
			const out = beside.slice();
			if (process.env.VMAPGEN_GUARD_STOCK !== '0') out.sort(stockGuardOrder(monoTpl, mx, my, W, H, beside));
			out.clear = new Set(out);
			return out;
		}
		const monster = OBJECT_TEMPLATES.randomMonster;
		const mine = new Set(openBeside(monoTpl, mx, my));
		for (const [vx, vy] of visitableCells(monoTpl, mx, my)) mine.add(vy * W + vx);
		// the tile whose ring covers most of the monolith's approach first, so its guard seals it (the engine's every
		// monolith is sealed behind its guard; ours 0.65 before this, mapsight score 2026-10-02); VMAPGEN_GUARD_COVER=0
		// keeps the approach order
		const cells = beside.slice();
		const clear = cells.filter(c => !reachOnReserved(monster, c % W, (c / W) | 0, levelIndex, W, H, blocked, mine));
		let out;
		if (process.env.VMAPGEN_GUARD_COVER !== '0') {
			// the engine's order (stockGuardOrder) first, a tile whose reach is clear of other reserved ground first only among tiles that cover as
			// much: the clear-first rule put pw_002's guard (26,12) beside the monolith and its road reached the far side unguarded
			const ord = stockGuardOrder(monoTpl, mx, my, W, H, openBeside(monoTpl, mx, my));
			const cl = new Set(clear);
			out = cells.slice().sort((a2, b2) => (ord.uncovered(a2) - ord.uncovered(b2)) || ((cl.has(a2) ? 0 : 1) - (cl.has(b2) ? 0 : 1)) || ord(a2, b2));
		} else out = [...clear, ...cells.filter(c => !clear.includes(c))];
		out.clear = new Set(clear);
		return out;
	};
	// a portal guard's level by what lies through it: a high-loot zone 5 to 7, a town's zone 4 to 5, any other 1 to 4
	const portalLevel = toZone => {
		const cls = classes[toZone];
		const base = cls === BIOME_CLASS.HIGH_LOOT ? 5 + ((rng() * 3) | 0)
			: cls === BIOME_CLASS.TOWN ? 4 + ((rng() * 2) | 0) : 1 + ((rng() * 4) | 0);
		return Math.max(1, Math.min(7, base + Math.round(p.monsterStrength || 0)));
	};
	const portalGuard = (monoTpl, mx, my, toZone, pairLevel) => {
		const monster = OBJECT_TEMPLATES.randomMonster;
		const plevel = pairLevel || portalLevel(toZone), popts = monsterOptions(plevel, p, rng);
		endGuardPosted(objects, mx, my, levelIndex, { type: `randomMonsterLevel${plevel}`, options: popts });
		const pspots = guardSpots(monoTpl, mx, my);
		if (!pspots.length) { const b = guardTileBelow(monoTpl, mx, my, levelIndex, W, H, blocked); if (b >= 0) pspots.push(b); }
		for (const c of pspots) {
			const gx = c % W, gy = (c / W) | 0;
			const pe = objectEntry(`randomMonsterLevel${plevel}`, gx, gy, levelIndex, monster, 'object', { ...popts });
			endGuardTag(pe, mx, my, levelIndex);
			objects.push(pe);
			footprintBlock(monster, gx, gy, levelIndex, W, H, blocked);
			markApproach(monster, gx, gy, levelIndex, W, H, blocked);
			// the rest of the monolith's way in closes, as a template link's portal does (linkPortalGuard): the engine seals every monolith
			// behind its guard, and an end left open beside a sealed partner was K's trap (a level 4 way in, a level 7 way out, a player's
			// hero on the far side for sixteen days; the lead's ruling, 2026-10-23: both ends sealed as stock). VMAPGEN_END_SEAL=0 off.
			if (process.env.VMAPGEN_END_SEAL !== '0' && process.env.VMAPGEN_FREE_END_SEAL !== '0') sealEnd(monoTpl, mx, my, gx, gy);
			return true;
		}
		return false;
	};
	// a tile a hero crosses, for splitsRegion: open, or a stack's or a pickup's
	const sealPass = () => { const cr = crossable(objects, levelIndex, W, H), base = levelIndex * W * H; return c => (!(blocked[base + c] & OCCUPIED) || cr.has(c)) && !(water && water[c]); };
	// one-tile scenery on every way into a monolith outside its guard's ring, where the level stays joined
	const sealEnd = (monoTpl, mx, my, gx, gy) => {
		if (!ringKeepsWay(monoTpl, mx, my, gx, gy, levelIndex, W, H, blocked)) return;
		const cg = makeConnectivityGuard(blocked, levelIndex, W, H);
		for (const d of openBeside(monoTpl, mx, my)) {
			if (Math.abs(d % W - gx) <= 1 && Math.abs(((d / W) | 0) - gy) <= 1) continue;
			if (blocked[levelIndex * W * H + d] & (OCCUPIED | RESERVED)) continue;
			const terr = biomeTerrain && biomeTerrain[zone[d]];
			const sg = terr && singleTemplate(terr, rng);
			if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1) continue;
			if (!cg.accepts([d]) || splitsRegion(d, W, H, sealPass())) continue;
			objects.push(objectEntry(sg.type, d % W, (d / W) | 0, levelIndex, sg.tpl, sg.subtype || 'object'));
			footprintBlock(sg.tpl, d % W, (d / W) | 0, levelIndex, W, H, blocked);
			cg.refresh();
		}
	};
	// A template link that became a portal pair keeps its guard: the engine
	// places each monolith as a required object guarded with the link's full
	// strength, chosen from its own zone's creatures (ConnectionsPlacer::
	// placeMonolithConnection), so both ends get one, sized like a doorway
	// guard (engineGuard, zone-link rule).
	const linkPortalGuard = (monoTpl, mx, my, z, strength) => {
		const concrete = !!(objectPools && objectPools.guards && zoneMeta);
		const g = engineGuard(scaledLinkGuard(strength, p), 1 + Math.round(p.monsterStrength || 0), rng, true,
			concrete ? zoneGuardPool(objectPools.guards, zoneMeta[z] && zoneMeta[z].spec) : undefined);
		if (!g) return false;
		endGuardPosted(objects, mx, my, levelIndex, { type: `randomMonsterLevel${g.level}`, options: { character: 'hostile', amount: scaledAmount(g.amount, p) }, guardCreature: concrete ? g.creature : undefined });
		const monster = OBJECT_TEMPLATES.randomMonster;
		const spots = guardSpots(monoTpl, mx, my);
		{ const b = guardTileBelow(monoTpl, mx, my, levelIndex, W, H, blocked); if (b >= 0 && !spots.includes(b)) spots.push(b); }
		for (const c of spots) {
			const gx = c % W, gy = (c / W) | 0;
			if (!footprintFits(monster, gx, gy, levelIndex, W, H, blocked, true)) continue;
			if (!spots.clear.has(c) && process.env.VMAPGEN_GATE_TRACE)
				console.error(`[gate] level ${levelIndex}: the guard of the portal at (${mx},${my}) stands at (${gx},${gy}) over other ground`);
			const e = objectEntry(`randomMonsterLevel${g.level}`, gx, gy, levelIndex, monster, 'object',
				{ character: 'hostile', amount: scaledAmount(g.amount, p) });
			if (concrete) e.guardCreature = g.creature;
			endGuardTag(e, mx, my, levelIndex);
			objects.push(e);
			footprintBlock(monster, gx, gy, levelIndex, W, H, blocked);
			markApproach(monster, gx, gy, levelIndex, W, H, blocked);
			// the rest of the monolith's way in closes, as at a cross-level end (planMap guardEnd; VMAPGEN_END_SEAL=0), where a way in stays in the ring
			if (process.env.VMAPGEN_END_SEAL !== '0' && ringKeepsWay(monoTpl, mx, my, gx, gy, levelIndex, W, H, blocked)) {
				const cg = makeConnectivityGuard(blocked, levelIndex, W, H);
				for (const d of openBeside(monoTpl, mx, my)) {
					if (Math.abs(d % W - gx) <= 1 && Math.abs(((d / W) | 0) - gy) <= 1) continue;
					if (blocked[levelIndex * W * H + d] & (OCCUPIED | RESERVED)) continue;
					const terr = biomeTerrain && biomeTerrain[zone[d]];
					const sg = terr && singleTemplate(terr, rng);
					if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1) continue;
					if (!cg.accepts([d]) || splitsRegion(d, W, H, sealPass())) continue;
					objects.push(objectEntry(sg.type, d % W, (d / W) | 0, levelIndex, sg.tpl, sg.subtype || 'object'));
					footprintBlock(sg.tpl, d % W, (d / W) | 0, levelIndex, W, H, blocked);
					cg.refresh();
				}
			}
			return true;
		}
		return false;
	};
	leakTrace('before monoliths', blocked, W, H, levelIndex, objects, barriers);
	phase('monoliths');
	gcTrace('before monoliths');
	// a channel per link (portals.js); the links whose zones are still apart
	// go first, and once the channels are all taken a link whose zones are
	// joined already is left out
	const pendingPortals = openings.filter(o => o.kind === 'portal');
	const zoneKey = z => `${levelIndex}:${z}`;
	let portalsLeftOut = 0;
	while (pendingPortals.length) {
		let at = pendingPortals.findIndex(o => !book.joined(zoneKey(o.a), zoneKey(o.b)));
		if (at < 0) at = 0;
		const o = pendingPortals.splice(at, 1)[0];
		let ch = book.next();
		if (!ch) {
			if (book.joined(zoneKey(o.a), zoneKey(o.b))) { portalsLeftOut++; continue; }
			ch = book.shared();
		}
		const monoTpl = ch.tpl;
		const A = portalSpot(o.portalA, o.a, monoTpl);
		if (!A) continue;
		footprintBlock(monoTpl, A[0], A[1], levelIndex, W, H, blocked);
		const B = portalSpot(o.portalB, o.b, monoTpl, A);
		if (!B) {
			// both ends or neither: a lone monolith is a door onto nothing
			for (const [fx, fy] of blockingCells(monoTpl, A[0], A[1]))
				blocked[levelIndex * W * H + fy * W + fx] &= ~OCCUPIED;
			console.error(`[gen] level ${levelIndex}: no room for a portal pair `
				+ `between zones ${o.a} and ${o.b}`);
			continue;
		}
		footprintBlock(monoTpl, B[0], B[1], levelIndex, W, H, blocked);
		markApproach(monoTpl, A[0], A[1], levelIndex, W, H, blocked);
		markApproach(monoTpl, B[0], B[1], levelIndex, W, H, blocked);
		book.take(ch);
		book.join(zoneKey(o.a), zoneKey(o.b));
		objects.push(monolithEntry(A[0], A[1], levelIndex, ch));
		objects.push(monolithEntry(B[0], B[1], levelIndex, ch));
		// a template's link says whether its two portals carry a road (template.js resolveRoadOptions, the engine's rule), whatever share the open layout keeps (gateroad.js pickPortalRoads)
		if (p.zonePlan) {
			const link = o.road !== undefined ? o : (p.zonePlan.connections || []).find(c => c.aRef && c.bRef && c.aRef.l === levelIndex && c.bRef.l === levelIndex
				&& Math.min(c.aRef.i, c.bRef.i) === Math.min(o.a, o.b) && Math.max(c.aRef.i, c.bRef.i) === Math.max(o.a, o.b));
			if (link) for (const e of objects.slice(-2)) e._linkRoad = link.road === true;
		}
		// the ways in, taken before the guard and its walls close all but one of them: the road comes to the guard there
		const besideA = openBeside(monoTpl, A[0], A[1]), besideB = openBeside(monoTpl, B[0], B[1]);
		// Guards at portals, three states (K, 2026-10-05): 0 Off, no monster in front of any portal end (portalends.js sweeps up what
		// another rule placed there); 1 On, one in front of every end, the link's own guard where the portal is a link; 2 Template
		// (the default), what the template does: the link's guard on a portal link and nothing on the rest; a free layout reads it as On.
		const portalState = portalMode;
		if (portalState === 0) {
			// no guard here
		} else if (o.tplGuard > 0 && process.env.VMAPGEN_PORTAL_GUARD !== '0') {
			const guardedA = linkPortalGuard(monoTpl, A[0], A[1], o.a, o.tplGuard);
			const guardedB = linkPortalGuard(monoTpl, B[0], B[1], o.b, o.tplGuard);
			// a link guard too weak for engineGuard (Nostalgia's 3000) places none; On still wants a monster in front of the end
			if (Number(p.guardPortals) === 1) {
				if (!guardedA) portalGuard(monoTpl, A[0], A[1], o.b);
				if (!guardedB) portalGuard(monoTpl, B[0], B[1], o.a);
			}
		} else if (portalState === 1 || !tplZones) {
			// one level for both ends, the higher of the two, as the engine guards both monoliths of a link with its one strength
			// (ConnectionsPlacer::placeMonolithConnection). Each end drew its own before, by the zone through it: K's map seed 1479105351 had
			// level 4 on the way into blue's start and level 7 on the way back, and a player's hero waited 16 days on the far side (K, 2026-10-22:
			// "all movement stays as heroes 3 basegame and vcmi intended"). VMAPGEN_PORTAL_PAIR_LEVEL=0 draws each end's own.
			const pairLevel = process.env.VMAPGEN_PORTAL_PAIR_LEVEL !== '0' ? Math.max(portalLevel(o.b), portalLevel(o.a)) : 0;
			portalGuard(monoTpl, A[0], A[1], o.b, pairLevel);
			portalGuard(monoTpl, B[0], B[1], o.a, pairLevel);
		}
		links.push([openBeside(monoTpl, A[0], A[1]), openBeside(monoTpl, B[0], B[1])]);
		// a link with a road has one to each monolith (ConnectionsPlacer::
		// placeMonolithConnection: both are road nodes); roadplan.js lays them
		if (o.road) o.roadNodes = [[o.a, besideA], [o.b, besideB]];
	}
	const portalLinks = openings.filter(o => o.kind === 'portal').length;
	if (portalLinks)
		console.error(`[gen] level ${levelIndex}: ${links.length} of ${portalLinks} portal link(s) placed`
			+ (portalsLeftOut ? `, ${portalsLeftOut} left out (the monolith channels all taken, their zones joined another way)` : ''));

	// Roads first (K, 2026-09-27: "roads be build off splines early on, not to
	// be broken up by things placed around them"), in the engine's order: its
	// RoadPlacer runs once a zone's towns, links and monoliths stand and before
	// any treasure or obstacle. So they go down here, on the engine's model
	// (roadplan.js), before the zone walls become objects and before the
	// ridges, and every later pass builds around the reserved road. Laid after
	// the ridges, a road found its zone cut into pockets a hero crosses
	// diagonally and a four-connected road cannot (Jebus Cross 108 s5001: one
	// zone roadless). The held gate sites of links with a road are nodes too.
	// VMAPGEN_ROADS=late keeps the old order, roads routed after the fill.
	leakTrace('before roads', blocked, W, H, levelIndex, objects, barriers);
	phase('roads');
	gcTrace('before roads');
	const roadCells = new Set();
	const roadFailed = [];
	const roadEdges = [];
	if (process.env.VMAPGEN_ROADS !== 'late') {
		const roadTowns = towns.filter(t => (t.l || 0) === levelIndex && t.gates);
		(zoneMeta || []).forEach(meta => {
			for (const i of (meta && meta.townSpots) || []) {
				const x = i % W, y = (i / W) | 0;
				roadTowns.push({ x, y, l: levelIndex, gates: visitableCells(OBJECT_TEMPLATES.randomTown, x, y) });
			}
		});
		// The free layout links its towns the engine's way too (CRoadRandomizer):
		// the roaded passages the player's levers drew join their zones first;
		// then the other open passages, shuffled, take a road where they join
		// two groups of zones not yet joined, one of them holding a town; and a
		// townless zone left with one road that way loses it. The roads then go
		// down here with the rest, before anything is built. The town net used
		// to be routed after the fill, around whatever stood there (K: "broken
		// up by things placed around them"). Build Road Network Off does not
		// change the plan (K, 2026-11-05: "no visual roads and no road bonuses";
		// the Opus Reviewer, 2026-11-06): only the road type is 'none', so the
		// roads are not written and the map is On's map.
		if (!tplZones) {
			const holding = new Set(roadTowns.map(t => zone[t.y * W + t.x]));
			const doors = openings.filter(o => o.kind === 'openRoad' || o.kind === 'openNoRoad');
			const parent = new Map(), town = new Map();
			for (const o of doors) for (const z of [o.a, o.b])
				if (!parent.has(z)) { parent.set(z, z); town.set(z, holding.has(z)); }
			const find = z => { while (parent.get(z) !== z) { parent.set(z, parent.get(parent.get(z))); z = parent.get(z); } return z; };
			const join = (a, b) => { const ra = find(a), rb = find(b); parent.set(ra, rb); town.set(rb, town.get(ra) || town.get(rb)); };
			for (const o of doors) if (o.kind === 'openRoad' && find(o.a) !== find(o.b)) join(o.a, o.b);
			// its own stream, so the rest of the map draws what it drew before
			const trng = xorshift((((params.seed || 1) ^ 0x70ad5) + levelIndex * 131) >>> 0);
			const rest = doors.filter(o => o.kind === 'openNoRoad');
			for (let i = rest.length - 1; i > 0; i--) {
				const j = (trng() * (i + 1)) | 0;
				[rest[i], rest[j]] = [rest[j], rest[i]];
			}
			const linked = new Set();
			for (const o of rest) {
				const ra = find(o.a), rb = find(o.b);
				if (ra === rb || !(town.get(ra) || town.get(rb))) continue;
				join(o.a, o.b);
				o.kind = 'openRoad';
				linked.add(o);
			}
			// the engine trims every road, the levers' own included: a passage's
			// road into a townless zone it leaves by no other road is a tail
			let trimmed = 0;
			for (let changed = true; changed;) {
				changed = false;
				for (const z of parent.keys()) {
					if (holding.has(z)) continue;
					const roads = doors.filter(o => o.kind === 'openRoad' && (o.a === z || o.b === z));
					if (roads.length !== 1) continue;
					// a town keeps one road out of its zone: on an island whose other zones hold no town the trim cut them all, and the
					// start town stood with no road while every other start had one (K's islands map, 2026-10-08)
					const other = roads[0].a === z ? roads[0].b : roads[0].a;
					if (holding.has(other) && doors.filter(o => o.kind === 'openRoad' && (o.a === other || o.b === other)).length === 1) continue;
					// a start's road to the middle stays (biomes.js startExits)
					if (connections && connections.startRoads && connections.startRoads.has(Math.min(roads[0].a, roads[0].b) * 100000 + Math.max(roads[0].a, roads[0].b))) continue;
					roads[0].kind = 'openNoRoad';
					if (!linked.delete(roads[0])) trimmed++;
					changed = true;
				}
			}
			if (linked.size || trimmed)
				console.error(`[gen] level ${levelIndex}: the towns linked through ${linked.size} more roaded passage(s), `
					+ `${trimmed} passage road(s) leading nowhere dropped`);
			if (process.env.VMAPGEN_ROAD_TRACE)
				for (const z of [...holding].sort((a, b) => a - b))
					console.error(`[roads] level ${levelIndex}: town zone ${z}: doors `
						+ doors.filter(o => o.a === z || o.b === z).map(o => `${o.a}-${o.b}:${o.kind}`).join(' ')
						+ `; portals ${openings.filter(o => o.kind === 'portal' && (o.a === z || o.b === z)).length}`);
		}
		const gateNodes = [];
		for (const [sites, tpl] of [[gateSites, OBJECT_DEFS.subterraneanGate],
			[gateSitesHere, OBJECT_DEFS.subterraneanGateUnder]])
			for (const s of sites) {
				const c = p.zonePlan && p.zonePlan.connections[s.k];
				if (c && c.road === true) gateNodes.push(approachCells(tpl, s.x, s.y, levelIndex, W, H, blocked));
			}
		const r = planRoads({ plan: { zone, openings, roadCells, roadNodes: gateNodes, p, spine: openMask && openMask.spine, openMask }, towns: roadTowns,
			W, H, blocked, l: levelIndex, approach: t => roadApproach(t, W, H, blocked, levelIndex),
			// a wall cell held clear (a doorway's side, a town's apron) never
			// takes a wall object (footprintFits vetoes RESERVED), so a road may
			avoid: c => barriers.has(c) && !(blocked[levelIndex * W * H + c] & RESERVED),
			standOn: guardCells });
		// what could not be reached yet is joined after the fill (planMap)
		roadFailed.push(...r.failedNodes);
		roadEdges.push(...(r.edges || []));
		if (r.cells)
			console.error(`[gen] level ${levelIndex}: roads first, ${r.cells} cells in ${r.zones} zone(s)`
				+ (r.failed ? `, ${r.failed} node(s) left for after the fill` : ''));
	}

	// Island maps (water W3): a boat is the way between islands. A harbour's
	// boarding ground links to every shore of the water it sails, so the
	// passes below count a landing as a way in, the way they count a portal.
	// On the other water layouts the land is one piece and boats add nothing.
	const sailLinks = water ? sailLinksFor(harbours, water, W, H) : [];
	if (p.waterIslands) links.push(...sailLinks);

	// Before any barrier becomes an object, make sure the wall they form does
	// not cut the level. The biome-graph pass above cannot see a biome that
	// noise has split into two blobs; this can, because it counts cells.
	// Zones that hold a subterranean gate reach each other through the other level, so for this check every gate site
	// of the level is joined to every other (the engine's levels are in one piece only through their gates on
	// Coldshadow's Fantasy). Without it the pass cut walls open, unguarded, between zones the template never joins.
	const pocketLinks = links.slice();
	if (process.env.VMAPGEN_LEVEL_LINKS !== '0' && tplZones && tplZones.length) {
		const around = s => { const out = []; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const x = s.x + dx, y = s.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) out.push(y * W + x); } return out; };
		const sites = [...gateSites, ...gateSitesHere];
		for (let k = 1; k < sites.length; k++) pocketLinks.push([around(sites[0]), around(sites[k])]);
	}
	const freed = openSealedPockets(barriers, W, H, levelIndex, blocked, playerStarts, pocketLinks, water);
	if (freed)
		console.error(`[gen] level ${levelIndex}: removed ${freed} barrier(s) that `
			+ 'sealed part of the level off');

	// Objects: barriers next (they own their cells), then guards, portals,
	// per-biome content fill.
	//
	// A barrier is a one-cell decoration matched to the terrain under it. The
	// old pair (a "mountain" drawn as avlmnt and a "trees" drawn as avttree)
	// used two animation names that exist nowhere in the game, so every border
	// on every map we have made is an invisible wall: it blocks correctly, the
	// validators are satisfied, and the player walks into open ground that will
	// not let them past.
	//
	// Where the wall is thick enough, one real terrain feature covers several
	// wall cells instead of an ornament sitting on each. Real maps put 97
	// percent of their scenery in multi-cell clusters and ours was putting a
	// third of it in single cells strung along these borders, which is what
	// made a generated map read as a hedge maze rather than as terrain.
	//
	// A cluster anchored on the wall may lean past it into free ground - that
	// is what makes a border a mountain range instead of a hedge of one-cell
	// ornaments. Requiring every blocking cell to sit ON the wall (the old
	// rule) meant nothing bigger than a shrub ever fitted, because the wall
	// is one cell thick.
	//
	// Spill is bounded by two guards rather than a fixed count:
	//   - a spill cell must be genuinely free ground: not reserved (doorways
	//     and town gates stay clear), not a choke-guard cell, not another
	//     wall's cell, and inside the map
	//   - the wall's own connectivity guard, built over a world where the
	//     whole remaining wall is already down, refuses a spill that would
	//     cut the open region - so the seal sweep never has to delete a
	//     cluster and leave the wall bare where it stood
	// Underground the solid rock is already the wall between zones, and a
	// barrier ornament standing in a carved tunnel mouth is a cork: the tunnel
	// between two zones wanders across intervening zone borders on its way, so
	// every blocked border it crossed plugged it shut. The carve mask alone
	// decides what is passage and what is rock, so carved levels emit no
	// border barriers at all.
	leakTrace('before mountains', blocked, W, H, levelIndex, objects, barriers);
	phase('mountains');
	gcTrace('before mountains');
	const wallLeft = new Set(barriers);
	let wallClustersPlaced = 0;
	// A cluster may lean off the wall, but not onto a player's doorstep:
	// each spill step can sit under the connectivity guard's tolerance, and
	// enough of them stacked beside a town still seals its gate. The town is
	// the one object whose loss turns the map unplayable, so it gets a
	// distance rule rather than a probability.
	const nearStart = k => {
		const kx = k % W, ky = (k / W) | 0;
		for (const s of playerStarts)
			if (Math.max(Math.abs(kx - s.x), Math.abs(ky - s.y)) <= 5) return true;
		return false;
	};
	let wallBlocked = null, wallGuard = null;
	if (!openMask && barriers.size) {
		wallBlocked = blocked.slice();
		for (const c of barriers) wallBlocked[levelIndex * W * H + c] |= OCCUPIED;
		wallGuard = makeConnectivityGuard(wallBlocked, levelIndex, W, H, 2);
	}
	// Two sweeps: a cluster covering several wall cells is how the corpus
	// builds a border, and the first pass leaves strays no piece reached.
	// The second sweep catches them before the single-cell fallback fills
	// the wall with rock one cell at a time.
	for (let sweep = 0; sweep < 2; sweep++)
	for (const c of openMask ? [] : barriers) {
		if (!wallLeft.has(c)) continue;
		const x = c % W, y = (c / W) | 0;
		const terrain = biomeTerrain[zone[c]];
		let done = false;
		for (const d of wallClusters(terrain, rng, 14)) {
			if (d.cells < 2) continue;
			const own = blockingCells(d.tpl, x, y).map(([a, b]) => b * W + a);
			if (own.length < 2) continue;
			const spill = [], covered = [];
			let legal = own.length > 1;
			for (const k of own) {
				if (k < 0 || k >= W * H) { legal = false; break; }
				if (wallLeft.has(k)) covered.push(k);
				else if (!blocked[levelIndex * W * H + k] && !barriers.has(k)
						&& !guardCells.has(k) && !nearStart(k)) spill.push(k);
				else { legal = false; break; }
			}
			// a border feature must hug the border: at least a third of its
			// blocking cells on the wall itself, else it is interior decor
			// wearing a wall's address
			if (!legal || covered.length * 3 < own.length) continue;
			if (!footprintFits(d.tpl, x, y, levelIndex, W, H, blocked)) continue;
			if (wallGuard && !wallGuard.accepts(spill)) continue;
			wallClustersPlaced++;
			objects.push(objectEntry(d.type, x, y, levelIndex, d.tpl, d.subtype));
			footprintBlock(d.tpl, x, y, levelIndex, W, H, blocked);
			for (const k of spill) wallBlocked[levelIndex * W * H + k] |= OCCUPIED;
			if (wallGuard) wallGuard.refresh();
			for (const k of covered) wallLeft.delete(k);
			done = true;
			break;
		}
		if (done) continue;
		// first sweep tries clusters only: the single-cell fallback runs
		// once, on the last pass, for the cells no piece could cover
		if (sweep === 0) continue;
		// Pair leftovers before resorting to singles: two adjacent uncovered
		// wall cells take one two-cell piece, which is how the corpus covers
		// its wall ends - the one-cell fallback is the last resort, not the
		// shape of the wall. (Roomy is measured on 2x2 windows; the cells the
		// wall poisons are poisoned either way, but the census cares how many
		// objects did it.)
		let paired = false;
		for (let dy = -1; dy <= 1 && !paired; dy++)
			for (let dx = -1; dx <= 1 && !paired; dx++) {
				if (!dx && !dy) continue;
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const d = ny * W + nx;
				// the neighbour may be another leftover (paired cover) or a
				// wall cell already covered (the piece welds into it); only
				// genuinely open floor is off limits. Spilling onto open
				// floor was tried and reverted: the spill cells create new
				// unroomy notches the settle pass then fills, which nets
				// MORE one-cell objects, not fewer.
				if (!wallLeft.has(d)
						&& !(wallBlocked[levelIndex * W * H + d] & OCCUPIED))
					continue;
				for (const pc of wallClusters(terrain, rng, 4, 2)) {
					if (pc.cells > 3) continue;
					const raw = blockingCells(pc.tpl, x, y);
					if (raw.some(([a, b]) => a < 0 || b < 0 || a >= W || b >= H))
						continue;
					const pown = raw.map(([a, b]) => b * W + a);
					if (pown.length < 2 || !pown.includes(d)) continue;
					// every cell lands on the wall itself or on ground the
					// wall already blocks - no spilling onto open floor
					if (!pown.every(k => wallLeft.has(k)
						|| (wallBlocked[levelIndex * W * H + k] & OCCUPIED)))
						continue;
					// wallLeft membership is not enough on its own: a border
					// cell inside a town's gate apron is wall AND reserved,
					// and covering it seals the player in (108x108 s7).
					if (!footprintFits(pc.tpl, x, y, levelIndex, W, H, blocked))
						continue;
					objects.push(objectEntry(pc.type, x, y, levelIndex,
						pc.tpl, pc.subtype || 'object'));
					footprintBlock(pc.tpl, x, y, levelIndex, W, H, blocked);
					for (const k of pown) wallLeft.delete(k);
					paired = true;
					break;
				}
			}
		if (paired) continue;
		// The corpus's lone one-cell decor is a mixed bag - logs, mushrooms,
		// cactus, rocks - not only the four-piece barrier set. Drawing a
		// third of the leftovers from the harvested single pool gets those
		// types onto the mass edges where the corpus puts them (measured:
		// log 414/414 edge-adjacent, cactus 718/719, subRocks 2870/2968)
		// and thins the barrier types that read HIGH on the census.
		let b = (rng() < 0.33 ? singleTemplate(terrain, rng) : null)
			|| barrierTemplate(terrain, rng);
		// a harvested single can reach past its cell onto ground held clear
		// (a road, an apron); the wall cell still has to close, so the one-cell
		// barrier takes it. Skipping it left the cell open, a gap in the zone
		// wall (7 of 1280 wall cells on Jebus Cross 108 s5001, roads laid first)
		if (!footprintFits(b.tpl, x, y, levelIndex, W, H, blocked)) {
			b = barrierTemplate(terrain, rng);
			if (!footprintFits(b.tpl, x, y, levelIndex, W, H, blocked)) continue;
		}
		objects.push(objectEntry(b.type, x, y, levelIndex, b.tpl, b.subtype));
		footprintBlock(b.tpl, x, y, levelIndex, W, H, blocked);
		wallLeft.delete(c);
	}
	// VMAPGEN_GATES (queue 4f): "wall covers the rest" is a claim the sweeps
	// above only honour when footprintFits passes. A barrier cell that is
	// RESERVED (town apron, corridor) stays uncovered and stays OPEN - an
	// undocumented second doorway, which is where the 1.68-openings-per-pair
	// tail came from. Waiving APPROACH was tried here and reverted inside
	// the flag's own bounds: it walls the doorstep of an already-placed
	// object and stranded a resource pile on 144x144 s8. Under the flag the
	// leftovers are only counted and the doorway width is narrowed; the
	// cover itself keeps the same veto set as every other wall cell.
	let gatesLeftover = 0;
	if (process.env.VMAPGEN_GATES && !openMask && wallLeft.size)
		gatesLeftover = wallLeft.size;
	if (!openMask && barriers.size)
		console.error(`[gen] level ${levelIndex}: ${barriers.size} border cells, `
			+ `${wallClustersPlaced} multi-cell wall cluster(s) placed`
			+ (gatesLeftover ? `, ${gatesLeftover} uncovered leftover(s)` : ''));

	/*
	 * Corpus-authored interior packs go in HERE, before the ridge scatter
	 * spends the interior. The fill-time pack pass measured "want 63 cells,
	 * placed 0" on every biome of a traced map (2026-09-23): with the walls,
	 * ridges and objects already down, no 20-50 cell authored mass plus its
	 * moat fits anywhere, so the whole corpus-skeleton path was dead and
	 * mountain ran 0.74x corpus on singles alone. Placed early, the packs
	 * claim the open ground the corridor markers then walk around - the
	 * corridor seeds are RESERVED/APPROACH cells and start moats, which a
	 * pack can never cover.
	 *
	 * Budget is a conservative share of free floor; the fill-time pass asks
	 * for share-minus-preBlocked, so whatever lands here is automatically
	 * deducted from the later ask.
	 */
	if (process.env.VMAPGEN_WALL_TRACE) {
		const open = [...barriers].filter(c => !(blocked[levelIndex * W * H + c] & OCCUPIED));
		const flags = {};
		for (const c of open) { const f = blocked[levelIndex * W * H + c]; const k = (f & RESERVED ? 'R' : '') + (f & APPROACH ? 'A' : '') + (roadCells.has(c) ? 'road' : '') || 'none'; flags[k] = (flags[k] || 0) + 1; }
		console.error(`[walls] level ${levelIndex}: ${open.length} of ${barriers.size} barrier cells left open: ${JSON.stringify(flags)}`);
		if (process.env.VMAPGEN_WALL_TRACE === 'cells')
			console.error(`[walls] level ${levelIndex} open cells: ${open.map(c => `${c % W},${(c / W) | 0}`).join(' ')}`);
	}
	leakTrace('before valleys', blocked, W, H, levelIndex, objects, barriers);
	phase('valleys');
	gcTrace('before valleys');
	if (!openMask && p.decorDensity > 0) {
		const packGuard = makeConnectivityGuard(blocked, levelIndex, W, H, 2);
		const foreignAt = (x, y, r) => {
			for (let dy = -r; dy <= r; dy++)
				for (let dx = -r; dx <= r; dx++) {
					if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					if (blocked[levelIndex * W * H + ny * W + nx] & OCCUPIED)
						return true;
				}
			return false;
		};
		const tryPack = (pack, i, mode) => {
			const x = i % W, y = (i / W) | 0;
			const cells = pack.cells.map(([dx, dy]) => [x + dx, y + dy]);
			for (const [bx, by] of cells) {
				if (bx < 0 || by < 0 || bx >= W || by >= H) return null;
				if (blocked[levelIndex * W * H + by * W + bx]) return null;
			}
			let touch = false;
			for (const [bx, by] of cells)
				if (foreignAt(bx, by, 1)) { touch = true; break; }
			if (mode === 'detached' && touch) return null;
			if (mode === 'merge' && !touch) return null;
			const walls = cells.map(([a, b]) => b * W + a);
			if (packGuard && !packGuard.accepts(walls)) return null;
			if (weldsMasses(walls, blocked, levelIndex, W, H, 2)) return null;
			for (const o of pack.objects) {
				const tpl = { animation: o.animation, mask: o.mask };
				if (o.visitableFrom) tpl.visitableFrom = o.visitableFrom;
				// this file's objectEntry takes the subtype sixth (content.js's
				// takes options first): with `undefined` here every mod pack piece
				// went out as "<type>::object", which the engine refuses
				objects.push(objectEntry(o.type, x + o.dx, y + o.dy,
					levelIndex, tpl, o.subtype || 'object'));
				footprintBlock(tpl, x + o.dx, y + o.dy, levelIndex, W, H, blocked);
			}
			if (packGuard) packGuard.refresh();
			return cells;
		};
		const freeBy = new Map();
		for (let i = 0; i < zone.length; i++) {
			if (blocked[levelIndex * W * H + i]) continue;
			if (!freeBy.has(zone[i])) freeBy.set(zone[i], []);
			freeBy.get(zone[i]).push(i);
		}
		// merge packs anchor beside existing blocking and extend the web;
		// islanding every pack with its own moat frayed the open ground
		// (roomy 64% vs corpus 82). 0.35 tried: roomy flat at ~70 while
		// blocked rose to 58, so the fray is the singles leftovers
		// (Opus-reserved item), not the pack mix - stays 0.25.
		const webFrontier = [];
		const growFrontier = cells => {
			for (const [bx, by] of cells)
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = bx + dx, ny = by + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (!blocked[levelIndex * W * H + n])
							webFrontier.push(n);
					}
		};
		let packsPlaced = 0, packsCells = 0;
		for (const [b, free] of freeBy) {
			const wantCells = free.length * 0.10 * p.decorDensity;
			const centres = [];
			let placedCells = 0, failed = 0;
			while (placedCells < wantCells && failed < 15) {
				const wantPk = Math.min(wantCells - placedCells, 90)
					/ (1 + failed * 0.5);
				const prefer = rng() < 0.35 ? 'mountain' : null;
				const pk = packFor(biomeTerrain[b], rng, wantPk, prefer);
				if (!pk) break;
				const merge = webFrontier.length && rng() < 0.25;
				const src = merge ? webFrontier : free;
				let done = null, ax = 0, ay = 0;
				for (let t = 0; t < 60 && !done; t++) {
					const i = src[(rng() * src.length) | 0];
					const x = i % W, y = (i / W) | 0;
					if (!merge && centres.some(c => (c.x - x) * (c.x - x)
							+ (c.y - y) * (c.y - y) < 100)) continue;
					done = tryPack(pk, i, merge ? 'merge' : 'detached');
					if (done) { ax = x; ay = y; }
				}
				if (!done) { failed++; continue; }
				centres.push({ x: ax, y: ay });
				growFrontier(done);
				placedCells += pk.size;
				packsPlaced++;
				packsCells += pk.size;
			}
		}
		if (packsPlaced)
			console.error(`[gen] level ${levelIndex}: ${packsPlaced} interior `
				+ `pack(s) placed early (${packsCells} cells)`);
	}

	leakTrace('before ridges', blocked, W, H, levelIndex, objects, barriers);
	phase('ridges');
	// Interior masses, the way VCMI's own generator grows them: a zone's
	// open ground is a corridor network about nine cells wide (its
	// fractalization keeps passages roughly freeDistance apart), and
	// everything farther than blockDistance from a corridor becomes mass.
	// We reproduce it directly: seed the corridors with the doorway cells
	// the barrier pass reserved plus the player-start moats, walk fresh
	// corridors to whatever open cell is farthest from the network until
	// none remain, then mark every open cell more than six cells out.
	// The marks get covered by the same cluster machinery a border gets.
	// Cells inside the corridors are never markable, so a pocket mouth can
	// never be closed - the corridors ARE the connectivity guarantee.
	const ridgeCells = new Set();
	const ridgeBiome = new Map();   // mark cell -> biome index, for terrain art
	const markDist = new Float64Array(W * H);
	// the ground this pass's own corridors hold: a template's surface gives it back before its loot goes down, which has the engine's ways instead (latescenery.js)
	const corridorWeb = [];
	if (!openMask) {
		const heldBefore = new Uint8Array(W * H);
		for (let i = 0; i < W * H; i++) heldBefore[i] = blocked[levelIndex * W * H + i] & RESERVED ? 1 : 0;
		const cleared = new Set();
		for (let i = 0; i < W * H; i++)
			if (blocked[levelIndex * W * H + i] & (RESERVED | APPROACH))
				cleared.add(i);
		for (const s of playerStarts)
			for (let dy = -5; dy <= 5; dy++)
				for (let dx = -5; dx <= 5; dx++) {
					const nx = s.x + dx, ny = s.y + dy;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H)
						cleared.add(ny * W + nx);
				}
		// distance-to-corridor field, reflowed after each new corridor.
		// In rim mode (the default; VMAPGEN_RIM=0 is the old path) the field
		// stays inside each zone, as the engine's does (Zone::fractalize
		// measures to the zone's OWN free paths): a corridor across a zone
		// line no longer holds this side of the line open.
		const rimMode = rimModeOf(p);
		const dist = markDist;
		const reflow = () => {
			dist.fill(Infinity);
			const q = [];
			for (const c of cleared) { dist[c] = 0; q.push(c); }
			for (let qi = 0; qi < q.length; qi++) {
				const c = q[qi], x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const n = ny * W + nx;
						if (rimMode && zone[n] !== zone[c]) continue;
						const step = dx && dy ? 2 : 1;
						if (dist[c] + step < dist[n]) {
							dist[n] = dist[c] + step;
							q.push(n);
						}
					}
			}
		};
		// Corridor spacing. With the rim band carrying the zone lines, 15
		// lands the interior at the corpus's ~45% blocked (72x72, 3 seeds:
		// 11 gave 36-44% and 52% overall, 15 gave 42-50% and 57%, corpus
		// 45-49% and 60%) and keeps roomy at 74 against the old 67.
		const FREE_D = rimMode ? 15 : 11;
		// Blocking distance varies per biome: dense biomes mark cells only a
		// few cells off their corridors, so their mass is one fat region the
		// corridor still runs through, while open biomes keep the wide bands
		// that make the small and medium masses. The corpus's dominant mass
		// is a dense biome's interior.
		const biomeBlockD = new Map();
		// The engine blocks a tile once it is more than sqrt(81 x 0.45), about
		// 6 cells, from its zone's paths (Zone.cpp:270-310). In this field's
		// 1/2 step metric a Euclidean 6 reads 6 to 8.5, hence 7 under the rim;
		// the old 3-5 made up for the thin border with a denser interior.
		// 8 since the rim lobes (rimfill.js) took over the blocking near zone
		// lines: at 7 the interiors ran 48-51% blocked against the corpus's
		// 45-46% and 72x72 totalled 63% against 60 (item 21, 2026-09-24).
		// VMAPGEN_RIDGE_D overrides it for A/B runs.
		// The Scenery slider (decorDensity) moves it too: the distance is 8 at 1x, nearer a corridor at more (2x: 4) and
		// never at 0, so the lever reaches the mass inside a zone and not only the packs (it read 83, 126, 116 interior pieces
		// at 0x, 1x, 2x on 72x72 Coldshadow).
		const decorK = Number.isFinite(p.decorDensity) ? p.decorDensity : 1;
		const rimBlockD = decorK <= 0 ? Infinity : Math.max(3, (+process.env.VMAPGEN_RIDGE_D || 8) / decorK);
		for (const b of new Set(zone)) {
			if (b < 0) continue;
			const r = rng();
			const d = 3 + (rng() * 3 | 0);
			biomeBlockD.set(b, rimMode ? rimBlockD : d);
		}
		reflow();
		// Fractalize: while some open cell sits far from the corridor web,
		// carve a corridor to it by descending the distance field, so the
		// corridor ends where the web already runs. Corridor cells are marked
		// RESERVED so nothing downstream may stand on them.
		// as many corridors as the level needs: a fixed 60 left every cell past their reach to become mass on a giant map, a
		// band 3-20 tiles deep at 62-66% blocked round each zone against the engine's 25-36% (K, 2026-10-04, 252x252: "borders got
		// scaled up directly with size and are like day's travel thick"). One corridor a 250 tiles, at least 60 (VMAPGEN_RIDGE_ITER sets it).
		const ridgeIter = Number(process.env.VMAPGEN_RIDGE_ITER) || Math.max(60, Math.ceil(W * H / 250));
		for (let iter = 0; iter < ridgeIter; iter++) {
			let pick = -1, found = 0;
			for (let i = 0; i < W * H; i++) {
				if (blocked[levelIndex * W * H + i] || cleared.has(i)) continue;
				if (dist[i] <= FREE_D) continue;
				if (rng() * ++found < 1) pick = i;
			}
			if (pick < 0) break;
			let x = pick % W, y = (pick / W) | 0;
			for (let s = 0; s < 500 && dist[y * W + x] > 0; s++) {
				const c = y * W + x;
				if (!cleared.has(c)) {
					cleared.add(c);
					blocked[levelIndex * W * H + c] |= RESERVED;
					// corridors run a cell or two wide
					if (rng() < 0.5) {
						const nx = x + ((rng() * 3) | 0) - 1,
							ny = y + ((rng() * 3) | 0) - 1;
						if (nx >= 0 && ny >= 0 && nx < W && ny < H
								&& !(blocked[levelIndex * W * H + ny * W + nx])) {
							cleared.add(ny * W + nx);
							blocked[levelIndex * W * H + ny * W + nx] |= RESERVED;
						}
					}
				}
				let bx = 0, by = 0, bd = dist[c];
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1],
						[1, 1], [-1, -1], [1, -1], [-1, 1]]) {
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const d = dist[ny * W + nx];
					if (d < bd || (d === bd && rng() < 0.3)) {
						bd = d; bx = dx; by = dy;
					}
				}
				if (!bx && !by) break;
				x += bx; y += by;
			}
			reflow();
		}
		// Widen every corridor to a real passage: a one-cell skeleton lets
		// masses touch diagonally across it and weld into one web. Two wide
		// keeps masses apart without eating the bands packs need to sit in.
		for (const c of [...cleared]) {
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const n = ny * W + nx;
				if (cleared.has(n)) continue;
				if (blocked[levelIndex * W * H + n] & OCCUPIED) continue;
				cleared.add(n);
				blocked[levelIndex * W * H + n] |= RESERVED;
			}
		}
		reflow();
		for (let i = 0; i < W * H; i++) if (!heldBefore[i] && (blocked[levelIndex * W * H + i] & RESERVED)) corridorWeb.push(i);
		// Mark: every open cell more than its biome's blocking distance from
		// a corridor is mass.
		for (let i = 0; i < W * H; i++) {
			if (cleared.has(i)) continue;
			if (blocked[levelIndex * W * H + i]) continue;
			if (dist[i] > (biomeBlockD.get(zone[i]) || 6)) {
				ridgeCells.add(i);
				ridgeBiome.set(i, zone[i]);
			}
		}
		// Pinch-fill what is left: a cell whose blocked ring is all one
		// connected piece can join the mass without sealing a gap, and
		// iterating it closes the marks up to the corridor walls the way
		// the engine's own pass does.
		// Not in rim mode. It runs before any content, updates as it scans,
		// and even one pass closed the interior back to ~56% blocked with
		// roomy at 65 (0, 1, 2, 4 passes measured, 72x72 x3). The engine's
		// version runs after objects and roads; a post-fill port was tried
		// too (1-3 layers) and cut roomy to 54-59, so neither is used.
		const pinchPasses = rimMode ? 0 : 12;
		for (let pass = 0; pass < pinchPasses; pass++) {
			let any = false;
			for (let i = 0; i < W * H; i++) {
				if (cleared.has(i)) continue;
				const f = blocked[levelIndex * W * H + i];
				if ((f & (OCCUPIED | RESERVED)) || ridgeCells.has(i)) continue;
				const x = i % W, y = (i / W) | 0;
				const ring = [];
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						let n = -1;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) {
							n = -2;   // off-map counts as blocking
						} else {
							const k = ny * W + nx;
							if ((blocked[levelIndex * W * H + k] & OCCUPIED)
									|| ridgeCells.has(k)) n = k;
						}
						ring.push(n);
					}
				const parts = [...new Set(ring.filter(n => n !== -1))];
				if (!parts.length) continue;
				// the blocking ring must be one connected piece: if it were
				// two, filling the cell would seal the corridor between them.
				// Off-map (-2) counts as one connected group - the map frame.
				const seen = new Set([parts[0]]);
				const st = [parts[0]];
				while (st.length) {
					const c = st.pop();
					const cx = c % W, cy = (c / W) | 0;
					for (const n of ring) {
						if (n === -1 || seen.has(n)) continue;
						if (c === -2 && n === -2) { seen.add(n); st.push(n); continue; }
						if (n < 0 || c < 0) continue;
						const nx = n % W, ny = (n / W) | 0;
						if (Math.abs(nx - cx) <= 1 && Math.abs(ny - cy) <= 1) {
							seen.add(n); st.push(n);
						}
					}
				}
				if (seen.size === parts.length) {
					ridgeCells.add(i);
					ridgeBiome.set(i, zone[i]);
					any = true;
				}
			}
			if (!any) break;
		}
	}
	if (ridgeCells.size && process.env.VMAPGEN_MARK_TRACE) {
		const cid = new Map();
		const sizes = [];
		for (const c of ridgeCells) {
			if (cid.has(c)) continue;
			const id = sizes.length; const st = [c]; cid.set(c, id); let sz = 0;
			while (st.length) {
				const k = st.pop(); sz++;
				const x = k % W, y = (k / W) | 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						const nx = x + dx, ny = y + dy;
						const nk = ny * W + nx;
						if (ridgeCells.has(nk) && !cid.has(nk)) {
							cid.set(nk, id); st.push(nk);
						}
					}
			}
			sizes.push(sz);
		}
		sizes.sort((a, b) => b - a);
		console.error(`[marks] l${levelIndex}: ${ridgeCells.size} mark cell(s), `
			+ `${sizes.length} components, largest ${sizes[0]}`
			+ ` (${Math.round(100 * sizes[0] / ridgeCells.size)}%)`);
	}
	// Covered exactly the way a border is: a cluster anchors on marked cells
	// it owns and may lean onto open ground beside them, but never onto a
	// cell that would weld two masses into one or leave the one-cell gap
	// neither mass can be roomy through. The guard sees the live map rather
	// than a world where the whole mark set is already down, because a
	// marked region has no doorways: the only thing keeping it from sealing
	// a pocket shut is the refusal of the piece that would close it.
	// The corpus's dominant mass is the border web grown fat: the zone-edge
	// wall plus every interior mass that could reach it. Some masses join,
	// some keep their moat - which is decided per mark component here.
	// Labels: 0 is the pre-existing web (border walls, earlier objects) and
	// i+1 is mark component i's mass once it has pieces down. A piece may
	// neighbour only its own component's cells, and the web only if its
	// component is allowed to attach - so masses either merge into the web
	// or keep a two-cell gap, never weld to each other, and never leave the
	// one-cell slit neither side can be roomy through.
	const markComp = new Map();     // mark cell -> component id
	const compAttach = [];          // comp id -> may weld onto the web
	const compSize = [];            // comp id -> mark count
	const compWeb = [];             // comp id -> already joined the web
	for (const c of ridgeCells) {
		if (markComp.has(c)) continue;
		const id = compAttach.length, st = [c];
		let n = 0;
		markComp.set(c, id);
		while (st.length) {
			const k = st.pop(); n++;
			const x = k % W, y = (k / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const nk = ny * W + nx;
					if (ridgeCells.has(nk) && !markComp.has(nk)) {
						markComp.set(nk, id); st.push(nk);
					}
				}
		}
		compAttach.push(rng() < 0.6);
		compWeb.push(false);
		compSize.push(n);
	}
	// The biggest mark region always joins the web - a corpus map's dominant
	// mass is never a fluke of coin flips
	{
		let big = -1, bs = 0;
		for (let i = 0; i < compSize.length; i++)
			if (compSize[i] > bs) { bs = compSize[i]; big = i; }
		if (big >= 0) compAttach[big] = true;
	}
	const massComp = new Map();     // placed cell -> label (0 web, n comp)
	// attach-eligible comps may weld to each other as well as to the web:
	// union-find over comps, compWeb[root] once any part reached the web.
	// Pre-union: two attach-eligible comps whose marks come within two
	// cells of each other are one mass waiting to happen - their packs
	// will bridge the gap, so they share a label from the start.
	const parent = compAttach.map((_, i) => i);
	const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
	{
		for (const c of ridgeCells) {
			const x = c % W, y = (c / W) | 0;
			for (let dy = -2; dy <= 2; dy++)
				for (let dx = -2; dx <= 2; dx++) {
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const nk = ny * W + nx;
					if (!ridgeCells.has(nk)) continue;
					const a = find(markComp.get(c)), b = find(markComp.get(nk));
					if (a !== b && compAttach[a] && compAttach[b])
						parent[b] = a;
				}
		}
	}
	// The corpus's dominant mass is sticky: the union with the most foreign
	// neighbours has the biggest absorbing surface, so it is picked as the
	// dominant mass and may weld to whatever it touches, consent or not.
	const unionSize = new Map(), unionNbr = new Map();
	for (const c of ridgeCells) {
		const r = find(markComp.get(c));
		unionSize.set(r, (unionSize.get(r) || 0) + 1);
		const x = c % W, y = (c / W) | 0;
		for (let dy = -2; dy <= 2; dy++)
			for (let dx = -2; dx <= 2; dx++) {
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const nk = ny * W + nx;
				if (!ridgeCells.has(nk)) continue;
				const o = find(markComp.get(nk));
				if (o !== r) {
					if (!unionNbr.has(r)) unionNbr.set(r, new Set());
					unionNbr.get(r).add(o);
				}
			}
	}
	const webNbr = new Map();   // blocked cell -> [comp root, mark count]
	for (const c of ridgeCells) {
		const x = c % W, y = (c / W) | 0;
		const r = find(markComp.get(c));
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const n = ny * W + nx;
				if (!(blocked[levelIndex * W * H + n] & OCCUPIED)) continue;
				if (!webNbr.has(n)) webNbr.set(n, [r, 1]);
				else {
					const e = webNbr.get(n);
					if (e[0] !== r) e[0] = -1; else e[1]++;
				}
			}
	}
	// The frame is the blocked mass touching the map edge: the corpus's
	// dominant range is that frame grown fat, which the attach coin-flip
	// already produces on big maps. The moat opens only for INTERIOR web
	// cells embedded in a comp's marks - obstacles inside its territory,
	// not the frame. Free welding of the frame is what welded 96% of the
	// 108x108 blocking into one mass.
	const frameSet = new Set();
	{
		const st = [];
		for (let x = 0; x < W; x++) {
			if (blocked[levelIndex * W * H + x] & OCCUPIED) st.push(x);
			const b = (H - 1) * W + x;
			if (blocked[levelIndex * W * H + b] & OCCUPIED) st.push(b);
		}
		for (let y = 0; y < H; y++) {
			if (blocked[levelIndex * W * H + y * W] & OCCUPIED) st.push(y * W);
			const r = y * W + W - 1;
			if (blocked[levelIndex * W * H + r] & OCCUPIED) st.push(r);
		}
		while (st.length) {
			const k = st.pop();
			if (frameSet.has(k)) continue;
			frameSet.add(k);
			const x = k % W, y = (k / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const nk = ny * W + nx;
					if ((blocked[levelIndex * W * H + nk] & OCCUPIED)
							&& !frameSet.has(nk)) st.push(nk);
				}
		}
	}
	const webOwner = new Map(), ownedBy = new Map();
	const ownedOn = process.env.VMAPGEN_OWNED !== 'off';
	for (const [n, e] of webNbr)
		if (ownedOn && !frameSet.has(n) && e[0] >= 0 && e[1] >= 3) {
			webOwner.set(n, e[0]);
			ownedBy.set(e[0], (ownedBy.get(e[0]) || 0) + 1);
		}
	// The corpus's dominant mass is the border web grown fat: pick the
	// union positioned to grow into it - the one that owns the most wall
	// cells embedded in its marks. The old pick (most foreign neighbours)
	// chose the most moat-fenced comp, which often placed nothing at all.
	// Fall back to the neighbour score when nothing owns a wall.
	let DOM = -1, domN = -1;
	for (const [r, n] of ownedBy)
		if (n > domN) { domN = n; DOM = r; }
	if (DOM < 0)
		for (const [r, n] of unionSize) {
			const score = (unionNbr.get(r) || new Set()).size * 40 + n;
			if (score > domN) { domN = score; DOM = r; }
		}
	// A/B kill-switch for measurement: VMAPGEN_MOAT=off restores the
	// pre-change consent rules (and the pre-change label behaviour).
	const condMoat = process.env.VMAPGEN_MOAT !== 'off';
	// Every union may weld the wall cells embedded in its own marks, but
	// only until its placed mass reaches ~45% of the mark cells: without a
	// cap, a big map's frame absorbs comp after comp into one 96%
	// super-mass. The cap leaves room for several fat ranges instead. DOM
	// runs the same cap here and a hard growth stop at 55% of marks below -
	// the dominant mass is meant to be the biggest blob, not the only one.
	const unionMass = new Map();
	const compOf = n => {
		if (!massComp.has(n)) return 0;
		const v = massComp.get(n);
		return v > 0 && compWeb[find(v - 1)] ? 0 : find(v - 1) + 1;
	};
	// never a ridge over a road: the roads went down first and a range laid across one broke it (seed 1, spline roads)
	const ridgeLeft = new Set([...ridgeCells].filter(c => !roadCells.has(c)));
	const ridgeGuard = ridgeLeft.size
		? makeConnectivityGuard(blocked, levelIndex, W, H, 2) : null;
	const coverReject = { legal: 0, cover: 0, fits: 0, guard: 0,
		bounds: 0, web: 0, foreign: 0, busyOcc: 0, busyRes: 0,
		busyBar: 0, busyGuard: 0, busyStart: 0, busyDist: 0 };
	let ridgeClustersPlaced = 0;
	// Screen a piece's blocked cells: bounds, free ground, mark coverage, and
	// the mass-consent rule - a piece may merge into only its own comp, the
	// web if its comp is web-eligible, or a foreign comp that is itself
	// attach-eligible. Returns { legal, covered, spill, merge, touchWeb }.
	const checkPiece = (own, mc, spillD) => {
		const ownSet = new Set(own);
		const spill = [], covered = [];
		let legal = true, touchWeb = false, touchOwn = false,
			joinWeb = false;
		const merge = new Set();
		for (const k of own) {
			if (!legal) break;
			if (k < 0 || k >= W * H) { legal = false; coverReject.bounds++; break; }
			if (ridgeLeft.has(k)) {
				covered.push(k);
				const fk = find(markComp.get(k));
				if (fk !== mc - 1) merge.add(fk);
			}
			else if (!blocked[levelIndex * W * H + k] && !barriers.has(k)
					&& !guardCells.has(k) && !nearStart(k)
					&& markDist[k] > spillD) spill.push(k);
			else {
				legal = false;
				const fb = blocked[levelIndex * W * H + k];
				if (fb & OCCUPIED) coverReject.busyOcc++;
				else if (fb) coverReject.busyRes++;
				else if (barriers.has(k)) coverReject.busyBar++;
				else if (guardCells.has(k)) coverReject.busyGuard++;
				else if (nearStart(k)) coverReject.busyStart++;
				else coverReject.busyDist++;
				break;
			}
			const kx = k % W, ky = (k / W) | 0;
			for (let dy = -2; dy <= 2 && legal; dy++)
				for (let dx = -2; dx <= 2 && legal; dx++) {
					if (!dx && !dy) continue;
					const nx = kx + dx, ny = ky + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (ownSet.has(n)
							|| !(blocked[levelIndex * W * H + n] & OCCUPIED))
						continue;
					const lab = compOf(n);
					const adjacent = Math.abs(dx) <= 1 && Math.abs(dy) <= 1;
					if (lab === 0) {
						if (!adjacent) continue;
						// an absorbed comp's own cells read as web; they are
						// still its mass. And a wall bounded by only this
						// comp's marks is the mass the marks describe, so it
						// welds without the attach coin-flip - but welding
						// owned cells keeps the comp's own label, while an
						// attach weld still dissolves it into the web.
						const v = massComp.get(n);
						const ownAbs = condMoat && v > 0
							&& find(v - 1) === find(mc - 1);
						if (compAttach[mc - 1] || ownAbs) {
							touchWeb = true; joinWeb = true;
						} else if (condMoat
								&& webOwner.get(n) === find(mc - 1)
								&& (unionMass.get(find(mc - 1)) || 0)
									< ridgeCells.size * 0.45) {
							// a wall embedded in the comp's own marks is
							// the mass the marks describe; welding it does
							// not join the web, so the moat stays between
							// different components
							touchWeb = true;
						} else { legal = false; coverReject.web++; }
						if (compWeb[mc - 1] || ownAbs) touchOwn = true;
					} else if (lab !== mc && adjacent) {
						merge.add(lab - 1);
					} else if (adjacent) touchOwn = true;
				}
		}
		// a piece that touches or covers a foreign comp welds it in - legal
		// when both masses agreed to attach, or when either side is the
		// dominant mass, which absorbs what it touches. DOM's absorb is
		// capped too: uncapped it chained union after union into a 90%
		// super-mass on 108x108. 40% of the mark cells lands DOM's
		// connected footprint inside the corpus band (44-84% of blocking)
		// across sizes - the welded web cells around it ride for free.
		const domOpen = () =>
			(unionMass.get(DOM) || 0) < ridgeCells.size * 0.40;
		for (const j of merge) {
			const fj = find(j), fm = find(mc - 1);
			if (fm === DOM || fj === DOM) {
				if (!domOpen()) { legal = false; coverReject.foreign++; break; }
				continue;
			}
			if (!(compAttach[mc - 1] && compAttach[j])) {
				legal = false; coverReject.foreign++; break;
			}
		}
		return { legal, covered, spill, merge, touchWeb, touchOwn, joinWeb };
	};
	// commit a screened piece: block its cells, union the comps it joined,
	// label them web if it welded to the wall web by attach consent
	const commitPiece = (own, mc, merge, joinWeb, entry, tpl, x, y) => {
		ridgeClustersPlaced++;
		objects.push(entry);
		footprintBlock(tpl, x, y, levelIndex, W, H, blocked);
		for (const j of merge) {
			const rj = find(j), rm = find(mc - 1);
			if (rj === rm) continue;
			// DOM is the one doing the absorbing: when a foreign union's
			// piece welds into it, the PLACING union merges into DOM, so
			// the dominant mass keeps its root instead of losing its label
			// to whatever touched it first. DOM cells were reading 0 on big
			// maps because the first contact reparented DOM under a comp.
			if (rj === DOM) {
				parent[rm] = rj;
				compWeb[rj] = compWeb[rj] || compWeb[rm];
				unionMass.set(rj,
					(unionMass.get(rj) || 0) + (unionMass.get(rm) || 0));
				continue;
			}
			parent[rj] = rm;
			if (rm !== DOM) compWeb[rm] = compWeb[rm] || compWeb[rj];
			unionMass.set(rm,
				(unionMass.get(rm) || 0) + (unionMass.get(rj) || 0));
		}
		const root = find(mc - 1);
		// the dominant mass keeps its own label even at the wall so foreign
		// pieces can still merge into it instead of hitting the web rule
		if (joinWeb && root !== DOM) compWeb[root] = true;
		massLive.add(root);
		unionMass.set(root, (unionMass.get(root) || 0) + own.length);
		// always store the comp label, never 0: compOf reads a webbed comp
		// as 0 through compWeb, while a stored 0 would come back as NaN and
		// turn the comp's own cells foreign to it the moment it welded.
		for (const k of own)
			massComp.set(k, condMoat ? root + 1 : (compWeb[root] ? 0 : root + 1));
		if (ridgeGuard) ridgeGuard.refresh();
	};
	const massLive = new Set();
	// One cover attempt at a mark: biggest fitting piece that keeps at least
	// `minCover` of its cells on marks, spills no closer than `spillD` to a
	// corridor, and - unless this is the comp's seed - touches the comp's
	// existing cells so the mass stays one blob.
	const tryCover = (c, spillD, minCells, minCover, isSeed = false) => {
		const x = c % W, y = (c / W) | 0;
		const terrain = biomeTerrain[ridgeBiome.get(c)];
		const mc = find(markComp.get(c)) + 1;
		// a full DOM stops growing - its uncovered marks read as moats
		if (mc - 1 === DOM
				&& (unionMass.get(DOM) || 0) >= ridgeCells.size * 0.40)
			return false;
		for (const d of wallClusters(terrain, rng, 16, 6)) {
			if (d.cells < minCells) continue;
			// per-draw mass cap: pieces past ~20 cells grow masses too fast
			// and leave the fringe to one-cell crumbs. DOM is exempt - a big
			// piece welding into the dominant mass is exactly the case where
			// the corpus still spends one.
			if (d.cells > 20 && mc - 1 !== DOM) continue;
			const own = blockingCells(d.tpl, x, y).map(([a, b]) => b * W + a);
			if (own.length < minCells) continue;
			const r = checkPiece(own, mc, spillD);
			if (!r.legal) { coverReject.legal++; continue; }
			if (!isSeed && !r.touchOwn) continue;
			if (r.covered.length * 5 < own.length * minCover) {
				coverReject.cover++; continue;
			}
			if (!footprintFits(d.tpl, x, y, levelIndex, W, H, blocked)) {
				coverReject.fits++; continue;
			}
			if (ridgeGuard && !ridgeGuard.accepts(own)) {
				coverReject.guard++; continue;
			}
			commitPiece(own, mc, r.merge, r.joinWeb,
				objectEntry(d.type, x, y, levelIndex, d.tpl, d.subtype),
				d.tpl, x, y);
			for (const k of r.covered) ridgeLeft.delete(k);
			return true;
		}
		return false;
	};
	// Each mark component is covered by whole packs replayed from the
	// corpus: one pack is one authored mass, so the comp keeps whatever
	// outline a real generator gave it. A pack is refused when any of its
	// cells sits on a corridor or would weld it to a mass it may not join.
	const compMarks = new Map();
	for (const c of ridgeCells) {
		const id = markComp.get(c);
		if (!compMarks.has(id)) compMarks.set(id, []);
		compMarks.get(id).push(c);
	}
	const compOrder = [...compMarks.keys()]
		.sort((a, b) => compMarks.get(b).length - compMarks.get(a).length);
	if (process.env.VMAPGEN_MARK_ASCII) {
		for (let y = 0; y < H; y += 1) {
			let row = '';
			for (let x = 0; x < W; x += 1) {
				const i = y * W + x;
				if (ridgeCells.has(i)) row += '#';
				else if (blocked[levelIndex * W * H + i]) row += '.';
				else row += ' ';
			}
			console.error(row);
		}
	}
	for (const id of compOrder) {
		const marks = compMarks.get(id);
		let mc = find(id) + 1;
		// DOM stops growing at the cap: its own packs count the same as
		// absorbed ones, or a union seeded big keeps placing own cells
		// long after the absorb cap shut (108x108 reached 70% of marks
		// that way). Its leftover marks stay open - they are moats.
		if (mc - 1 === DOM
				&& (unionMass.get(DOM) || 0) >= ridgeCells.size * 0.40)
			continue;
		const terrain = biomeTerrain[ridgeBiome.get(marks[0])];
		// packs anchor on the comp's deepest marks first - cells farthest
		// from corridors are where a fat authored mass can sit
		const deep = [...marks].sort((a, b) => markDist[b] - markDist[a]);
		let coveredHere = 0, failed = 0;
		while (coveredHere < marks.length * 0.8 && failed < 14) {
			// the union this comp belongs to now (a pack's merge can hand it to DOM), and DOM's cap read again after
			// each pack: its own packs merge nothing, so checkPiece's domOpen never sees them
			mc = find(id) + 1;
			if (mc - 1 === DOM && (unionMass.get(DOM) || 0) >= ridgeCells.size * 0.40) break;
			// a pack is a whole authored mass; ask for one no bigger than
			// the region it has to share with the corridor moats. Same ~20
			// cell cap as tryCover, DOM exempt for the weld case.
			const want = Math.min(mc - 1 === DOM ? 60 : 20,
				(marks.length - coveredHere) * 0.7 + 8);
			const p = packFor(terrain, rng, want);
			if (!p) break;
			// the pack's cells offset from its bounding-box corner - centre
			// it on the anchor so thin mark regions can host it
			let cx = 0, cy = 0;
			for (const [dx, dy] of p.cells) { cx += dx; cy += dy; }
			cx = Math.round(cx / p.cells.length);
			cy = Math.round(cy / p.cells.length);
			let done = false;
			for (let t = 0; t < 40 && !done; t++) {
				const c = deep[(rng() * Math.min(deep.length, 12)) | 0];
				if (!ridgeLeft.has(c)) continue;
				const x = c % W - cx, y = (c / W | 0) - cy;
				const own = p.cells.map(([dx, dy]) => (y + dy) * W + x + dx);
				const r = checkPiece(own, mc, 0);
				if (!r.legal) { coverReject.legal++; continue; }
				// every object of the pack must fit its own mask
				let ok = true;
				for (const o of p.objects) {
					const tpl = { animation: o.animation, mask: o.mask };
					if (!footprintFits(tpl, x + o.dx, y + o.dy,
							levelIndex, W, H, blocked)) { ok = false; break; }
				}
				if (!ok) { coverReject.fits++; continue; }
				if (ridgeGuard && !ridgeGuard.accepts(own)) {
					coverReject.guard++; continue;
				}
				for (const o of p.objects) {
					const tpl = { animation: o.animation, mask: o.mask };
					if (o.visitableFrom) tpl.visitableFrom = o.visitableFrom;
					objects.push(objectEntry(o.type, x + o.dx, y + o.dy,
						levelIndex, tpl, o.subtype || 'object'));
					footprintBlock(tpl, x + o.dx, y + o.dy,
						levelIndex, W, H, blocked);
				}
				ridgeClustersPlaced++;
				for (const j of r.merge) {
					const rj = find(j), rm = find(mc - 1);
					if (rj === rm) continue;
					// DOM absorbs the placer's union, not the reverse -
					// keeps the dominant mass's root stable
					if (rj === DOM) {
						parent[rm] = rj;
						compWeb[rj] = compWeb[rj] || compWeb[rm];
						unionMass.set(rj, (unionMass.get(rj) || 0)
							+ (unionMass.get(rm) || 0));
						continue;
					}
					parent[rj] = rm;
					if (rm !== DOM)
						compWeb[rm] = compWeb[rm] || compWeb[rj];
					unionMass.set(rm, (unionMass.get(rm) || 0)
						+ (unionMass.get(rj) || 0));
				}
				if (r.joinWeb && find(mc - 1) !== DOM)
					compWeb[find(mc - 1)] = true;
				massLive.add(find(mc - 1));
				unionMass.set(find(mc - 1),
					(unionMass.get(find(mc - 1)) || 0) + own.length);
				for (const k of own)
					massComp.set(k, condMoat ? find(mc - 1) + 1
						: (compWeb[find(mc - 1)] ? 0 : find(mc - 1) + 1));
				if (ridgeGuard) ridgeGuard.refresh();
				for (const k of r.covered) ridgeLeft.delete(k);
				coveredHere += r.covered.length;
				done = true;
			}
			if (!done) failed++;
		}
	}
	// Packs take the fat cores; the leftover marks are fringe and thin
	// bands where a whole authored mass will not sit. Cover those with the
	// piece pass the same consent rules already drive.
	// rounds of seed + grow: a comp that has no mass yet gets seeded, a live
	// comp grows only at marks that touch it, so every mass stays one blob.
	// A mark the mass never reaches stays open - those are the moats.
	for (let round = 0; round < 8 && ridgeLeft.size; round++) {
		let placed = 0;
		for (const c of ridgeCells)
			if (ridgeLeft.has(c)
					&& tryCover(c, 0, 2, 2,
						!massLive.has(find(markComp.get(c)))))
				placed++;
		for (const c of ridgeCells)
			if (ridgeLeft.has(c)
					&& tryCover(c, 1, 1, 1,
						!massLive.has(find(markComp.get(c)))))
				placed++;
		if (!placed) break;
	}
	// Last pass, one-cell stones on the marks a shaped piece never fit: in
	// the moat between two attach-eligible masses such a stone welds them
	// into one mass, and on an open pocket it is the corpus's lone decor.
	for (const c of ridgeCells) {
		if (!ridgeLeft.has(c)) continue;
		const x = c % W, y = (c / W) | 0;
		const mc = find(markComp.get(c)) + 1;
		if (mc - 1 === DOM
				&& (unionMass.get(DOM) || 0) >= ridgeCells.size * 0.40)
			continue;
		const terrain = biomeTerrain[ridgeBiome.get(c)];
		for (let t = 0; t < 8; t++) {
			const s = singleTemplate(terrain, rng);
			if (!s) break;
			const own = blockingCells(s.tpl, x, y).map(([a, b]) => b * W + a);
			if (!own.length) continue;
			const r = checkPiece(own, mc, 0);
			if (!r.legal) continue;
			// a lone stone earns its place only where it joins or welds a
			// mass - a mark ringed by open ground stays open. And even then
			// only about half land: the corpus spends its leftover marks as
			// open moat, not as a rock every time - ours ran ~100 one-cell
			// decor per 1000 cells against the corpus's ~40.
			if (!r.touchOwn && !r.touchWeb && !r.merge.size) continue;
			if (rng() > 0.07) continue;
			if (!footprintFits(s.tpl, x, y, levelIndex, W, H, blocked))
				continue;
			if (ridgeGuard && !ridgeGuard.accepts(own)) continue;
			commitPiece(own, mc, r.merge, r.joinWeb,
				objectEntry(s.type, x, y, levelIndex, s.tpl, s.subtype),
				s.tpl, x, y);
			for (const k of r.covered) ridgeLeft.delete(k);
			break;
		}
	}
	if (ridgeCells.size) {
		// how much of what is left sits inside a comp's own mass shadow
		// (reachable but never fit) versus moat between masses
		let moat = 0, inside = 0;
		for (const c of ridgeLeft) {
			const x = c % W, y = (c / W) | 0;
			let foreign = false, own = false;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (!(blocked[levelIndex * W * H + n] & OCCUPIED)) continue;
					const lab = compOf(n);
					if (lab === 0 || lab !== find(markComp.get(c)) + 1)
						foreign = true;
					else own = true;
				}
			if (foreign) moat++; else if (own) inside++;
		}
		// union census after cover: how many unions, and DOM's real size
		const unionCells = new Map();
		for (const [cell, lab] of massComp) {
			const r = lab === 0 ? -1 : find(lab - 1);
			unionCells.set(r, (unionCells.get(r) || 0) + 1);
		}
		const domCells = unionCells.get(DOM) || 0;
		// LEAD-DIAG 2026-09-22: split the moat census - is a leftover mark
		// fenced by the WEB (label 0), by a FOREIGN union's mass, or only by
		// marks of a comp that never placed a piece (stillborn)?
		let moatWeb = 0, moatForeign = 0, stillborn = 0, attachL = 0;
		for (const c of ridgeLeft) {
			const x = c % W, y = (c / W) | 0;
			const mcRoot = find(markComp.get(c));
			if (!massLive.has(mcRoot)) stillborn++;
			if (compAttach[mcRoot]) attachL++;
			let w = false, f = false;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (!(blocked[levelIndex * W * H + n] & OCCUPIED)) continue;
					const lab = compOf(n);
					if (lab === 0) w = true;
					else if (lab !== mcRoot + 1) f = true;
				}
			if (w) moatWeb++; if (f) moatForeign++;
		}
		if (process.env.VMAPGEN_MARK_TRACE)
			console.error(`[diag] l${levelIndex} moat split: web ${moatWeb}, `
				+ `foreign ${moatForeign}, stillborn-comp ${stillborn}, `
				+ `attach-eligible ${attachL}, comps ${compAttach.length}, `
				+ `live ${massLive.size}, domRoot ${DOM} domCells ${domCells}`);
		console.error(`[gen] level ${levelIndex}: ${ridgeCells.size} interior `
			+ `ridge cell(s), ${ridgeClustersPlaced} range cluster(s) placed, `
			+ `${ridgeLeft.size} left (moat ${moat}, inside ${inside}), `
			+ `unions ${unionCells.size}, DOM cells ${domCells}, `
			+ `rejects ${JSON.stringify(coverReject)}`);
	}
	if (process.env.VMAPGEN_MARK_TRACE) {
		// how many 8-connected blocked masses exist right after the cover
		const seen = new Uint8Array(W * H), sizes = [];
		for (let i = 0; i < W * H; i++) {
			if (seen[i] || !(blocked[levelIndex * W * H + i] & OCCUPIED)) continue;
			const st = [i]; seen[i] = 1; let n = 0;
			while (st.length) {
				const k = st.pop(); n++;
				const x = k % W, y = (k / W) | 0;
				for (let dy = -1; dy <= 1; dy++)
					for (let dx = -1; dx <= 1; dx++) {
						if (!dx && !dy) continue;
						const nx = x + dx, ny = y + dy;
						if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
						const nk = ny * W + nx;
						if (!seen[nk] && (blocked[levelIndex * W * H + nk] & OCCUPIED)) {
							seen[nk] = 1; st.push(nk);
						}
					}
			}
			sizes.push(n);
		}
		sizes.sort((a, b) => b - a);
		const tot = sizes.reduce((s, v) => s + v, 0);
		console.error(`[cover] l${levelIndex}: ${tot} blocked, ${sizes.length} `
			+ `masses, largest ${sizes[0] || 0} `
			+ `(${Math.round(100 * (sizes[0] || 0) / (tot || 1))}%)`);
	}

	gcTrace('at the guards');
	const guardsLost = [];
	// each zone's share of the doorway guards on its borders, half a guard
	// per side (fillLevel: a free zone's monster budget pays for them)
	const doorGuards = new Map();
	const guarded = new Set();
	for (const g of guards) {
		const x = g.cell % W, y = (g.cell / W) | 0;
		// two doorways that meet on one cell (three zones' corner) share its
		// guard: its 3x3 holds both
		if (guarded.has(g.cell)) {
			for (const z of g.edge) doorGuards.set(z, (doorGuards.get(z) || 0) + 0.5);
			continue;
		}
		if (!footprintFits(OBJECT_TEMPLATES.randomMonster, x, y, levelIndex, W, H,
				blocked, true)) {
			guardsLost.push(`${g.edge.join('-')} at (${x},${y}) flags ${blocked[levelIndex * W * H + g.cell]}`);
			continue;
		}
		const guardEntry = objectEntry(`randomMonsterLevel${g.level}`, x, y, levelIndex,
			OBJECT_TEMPLATES.randomMonster, 'object',
			g.amount ? { character: 'hostile', amount: scaledAmount(g.amount, p) } : monsterOptions(g.level, p, rng));
		// the creature the engine's rule picked, for generate.js to write
		if (g.creature) guardEntry.guardCreature = g.creature;
		// a doorway's guard: on a way one tile wide it is never a creature two hexes wide in battle (guardCreatures.js, S586)
		guardEntry.doorway = true;
		objects.push(guardEntry);
		// Held, not walled: every flood that decides what the fill may reach
		// sees through a guard, as a hero does by fighting it. Walled, a guard
		// in a one-cell passage cut every zone behind it off the fill: on Jebus
		// Cross 108 s5001 three of the four start zones got no mines and no
		// towns. Reserved, nothing is built on its cell. (The passes that know
		// objects, the pocket pass and the stranded sweep, see the monster.)
		reserveCell(blocked, levelIndex, W, H, g.cell);
		markApproach(OBJECT_TEMPLATES.randomMonster, x, y, levelIndex, W, H, blocked);
		for (const z of g.edge) doorGuards.set(z, (doorGuards.get(z) || 0) + 0.5);
		guarded.add(g.cell);
	}
	// a doorway left without its guard is an open way between two zones the
	// template (or the guard setting) meant closed
	if (guardsLost.length)
		console.error(`[gen] level ${levelIndex}: WARNING ${guardsLost.length} doorway guard(s) found no room: `
			+ guardsLost.join(', '));
	for (const o of openings)
		if (o.kind === 'openRoad') for (const c of o.hole) roadCells.add(c);

	// Everything that blocks is now in. Check once more that the level is in
	// one piece, because a chokepoint guard or a monolith can close a doorway
	// the barrier pass opened a moment earlier.
	// pocketLinks: the level's gate sites joined to each other through the other level (see openSealedPockets above)
	const reopened = openSealedByObjects(objects, W, H, levelIndex, blocked,
		playerStarts, towns, pocketLinks, water, levelIndex > 0, zone,
		// this early call knows no portal or gate yet: a start that a portal or a gate will join is no shut start, so the border dig starts here only on a
		// one-level map with Portal share 0 (the free layouts of MapGen Dev's wide matrix dug starts out that portals joined: a stub road, a roadless town)
		!p.zonePlan && Number(p.interconnectPortal) === 0 && (p.levelsTotal || 1) === 1,
		{ seaShores: Math.round(Number(p.waterShape)) === 3 });   // Mediterranean water (water.js WATER_SHAPES 3)
	if (reopened)
		console.error(`[gen] level ${levelIndex}: removed ${reopened} scenery `
			+ 'object(s) that sealed part of the level off');
	guardDugBorders(objects, levelIndex, W, H, blocked, zone, p, params.seed);

	// Structure only, on purpose. The content fill runs later, from
	// fillLevel(), because a subterranean gate has to claim ground on the
	// walkable part of BOTH levels and the fill consumes every walkable cell it
	// is given. Placing the gates after the fill meant that on a 36x36 two
	// level map not one of the 55 anchors where a gate footprint still fitted
	// had open reachable ground beside it, so zero gates were placed and the
	// entire underground was unreachable.
	leakTrace('level done', blocked, W, H, levelIndex, objects, barriers);
	return { zone, seeds, gateSites, gateSitesHere, classes, biomeTerrain, barriers, corridorWeb, roadCells, roadFailed, roadEdges, objects, openings,
		guards, doorGuards, rng, p, levelIndex, playerStarts, alignPlayers, towns,
		objectPools, openMask, zoneMeta, zdist, rim, harbours, links, sailLinks, freeFaction,
		stats: layoutStats(zone, seeds, tplZones, tplConns, unfulfilled, forced, W, H, water, openMask, landCells) };
}

/**
 * A template link's guard on a map smaller than the template's own smallest, as a share of its strength: the square
 * root of the area shortfall (a hero reaches a link in that share of the days), at least LINK_GUARD_FLOOR of it, and
 * never so low that the link loses its guard (scaledLinkGuard). The engine never builds such a map; at full strength
 * K's 36x36 Coldshadow (s203860797) held its start behind 7 Ghost Dragons, 20 Drake Golems, 11 Jotunn Warlords and
 * 81 Black Knights, and in a 59-day engine game neither AI got past one (2026-10-04). VMAPGEN_LINK_GUARD_SCALE=0 off.
 */
/**
 * Walking steps (8-way, over land nothing stands on yet) from the nearest of `doors` to every tile of the level, for K's town spacing
 * (2026-10-08: "two castles within 15 grids walking of eachother from town to town should be the extreme exception rather than the rule").
 * Taken before the walls and the fill, so a later map only walks farther.
 */
// counted door to door; the grid check (grid_extra.js town-spacing) counts from the tiles round each door, plus one, which reads two less
const TOWN_WALK = 17;
function townWalk(W, H, l, blocked, water, doors) {
	const N = W * H, dist = new Int32Array(N).fill(1e9), q = new Int32Array(N);
	let qh = 0, qt = 0;
	for (const c of doors) if (c >= 0 && c < N && dist[c] > 0) { dist[c] = 0; q[qt++] = c; }
	while (qh < qt) {
		const c = q[qh++], x = c % W, y = (c / W) | 0, d = dist[c] + 1;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = x + dx, ny = y + dy;
			if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = ny * W + nx;
			if (dist[n] <= d || (water && water[n]) || (blocked[l * N + n] & OCCUPIED)) continue;
			dist[n] = d; q[qt++] = n;
		}
	}
	return dist;
}

const LINK_GUARD_FLOOR = 0.25;
/** The map's tiles (every level) as a share of the template's own smallest map; 1 with no template */
function tplAreaShare(p, W, H) {
	if (!p || !p.zonePlan || !p.zonePlan.minTiles) return 1;
	return W * H * (p.zonePlan.perLevel || [[]]).length / p.zonePlan.minTiles;
}
function linkGuardScale(p, W, H) {
	if (process.env.VMAPGEN_LINK_GUARD_SCALE === '0' || !p || !p.zonePlan || !p.zonePlan.minTiles) return 1;
	const have = W * H * (p.zonePlan.perLevel || [[]]).length;
	return Math.min(1, Math.max(LINK_GUARD_FLOOR, Math.sqrt(have / p.zonePlan.minTiles)));
}

/**
 * Every start that holds a player gets its links out of the start drawn the same way. A link the layout could not
 * draw as land becomes a monolith pair, so one start's way out was a monolith straight into the template's middle
 * while another's was a walk through a doorway: on K's one-level 72x72 seed 2 red owned 10 towns by day 2 against
 * blue's 3 (tools/geometry/travelweb.js; K, 2026-10-04: "a SEVERELY advantaged spawn with like 4 castles in 2-day's
 * ride"). When the seated starts' links on a level are a mix of the two, the land ones become monolith pairs too
 * (connections blocked, the link handed to the portal bridging). OFF unless VMAPGEN_EVEN_START_LINKS=1: with guards
 * passed only when a hero's army can beat them (travelweb.js --guards army), every map of 36 to 144, one and two levels,
 * already stays inside the engine's own spread through day 10 (0-1 towns, 0-4 mines), and on 72 seed 2 this rule left
 * the spread where it was; the 15 towns came from counting 36000-75000 link guards as free (2026-10-04).
 */
function evenStartLinks(tplZones, conns, connections, edgeInfo, unfulfilled, playerStarts, levelIndex) {
	if (process.env.VMAPGEN_EVEN_START_LINKS !== '1' || !playerStarts || !playerStarts.length) return 0;
	const seated = i => {
		const z = tplZones[i];
		return !!(z && (z.type === 'playerStart' || z.type === 'cpuStart') && z.owner && startOfOwner(playerStarts, z.owner));
	};
	const links = conns.filter(c => seated(c.a) !== seated(c.b));
	const portal = new Set(unfulfilled);
	if (!links.some(c => portal.has(c)) || links.every(c => portal.has(c))) return 0;
	let n = 0;
	for (const c of links) {
		if (portal.has(c)) continue;
		const k = Math.min(c.a, c.b) * 100000 + Math.max(c.a, c.b);
		connections.set(k, 'blocked');
		edgeInfo.delete(k);
		unfulfilled.push(c);
		n++;
	}
	console.error(`[gen] level ${levelIndex}: ${n} start link(s) drawn as monolith pairs like the other starts' (every seated start's way out the same kind)`);
	return n;
}

/**
 * Pieces of land, not zones, decide what the links join (planLevel, water on a template level). A zone's land is split into its
 * 8-connected dry pieces; a piece of `min` tiles or more must be reached. Each template doorway is held to the stretch of its border
 * between the two zones' largest pieces (or the longest stretch between pieces of that size), so it joins what it was meant to; a
 * link through the other level, or a monolith pair unless noPairs, joins the two zones' largest pieces. Then, while a piece is not joined to the first
 * start's, the longest stretch of a walled border (no template link) between a joined piece and an unjoined one opens as a doorway; it has
 * no template link, so placeChokeGuards guards it as the strongest link either zone has (forcedStrength). A piece with no such border
 * (an island) is left to boats and counted.
 */
function ringLinks(edges, connections, joined, zone, water, W, H, starts, p, rng, noPairs = false, min = 20) {
	const N = W * H, piece = new Int32Array(N).fill(-1), size = [], pzone = [];
	for (let s = 0; s < N; s++) {
		if (piece[s] >= 0 || water[s] || zone[s] < 0) continue;
		const id = size.length, q = [s];
		piece[s] = id;
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy, n = v * W + u;
				if ((dx || dy) && u >= 0 && v >= 0 && u < W && v < H && piece[n] < 0 && !water[n] && zone[n] === zone[s]) { piece[n] = id; q.push(n); }
			}
		}
		size.push(q.length); pzone.push(zone[s]);
	}
	const main = new Map();
	size.forEach((n, i) => { const z = pzone[i]; if (!main.has(z) || n > size[main.get(z)]) main.set(z, i); });
	const big = i => i >= 0 && size[i] >= min;
	const parent = size.map((_, i) => i);
	const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
	const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
	// each border's stretches, grouped by the pair of pieces they lie between
	const stretches = e => {
		const by = new Map();
		for (const c of e.borderCells) {
			const x = c % W, y = (c / W) | 0;
			for (const n of [x + 1 < W ? c + 1 : -1, y + 1 < H ? c + W : -1]) {
				if (n < 0 || water[n] || zone[n] === zone[c] || (zone[n] !== e.a && zone[n] !== e.b)) continue;
				const a = piece[c], b = piece[n];
				if (!big(a) || !big(b)) continue;
				const k = Math.min(a, b) * 1e7 + Math.max(a, b);
				if (!by.has(k)) by.set(k, { a, b, cells: [] });
				by.get(k).cells.push(c);
			}
		}
		return [...by.values()];
	};
	const key = e => e.a * 100000 + e.b;
	let steered = 0, opened = 0;
	for (const e of edges) {
		const kind = connections.get(key(e));
		if (kind !== 'openRoad' && kind !== 'openNoRoad') continue;
		const st = stretches(e);
		if (!st.length) continue;
		const mains = st.filter(s => (s.a === main.get(pzone[s.a])) && (s.b === main.get(pzone[s.b])));
		const pick = (mains.length ? mains : st).sort((u, v) => v.cells.length - u.cells.length)[0];
		if (st.length > 1) { e.doorAt = pick.cells; steered++; }
		union(pick.a, pick.b);
	}
	// noPairs (the Mediterranean ring): only a join through the other level counts, as a pair a link became may never be placed (K's 180x180
	// Mediterranean: 9 of its 18 pairs placed, 5 with no room on a drowned zone's shore strip; red's and tan's start links got none); the ring's
	// neighbours get a guarded passage instead (on maps whose pairs all found room, 6 to 8 passages beside them). Otherwise a monolith pair is a join.
	for (const [a, b, via] of joined) if ((via === 'level' || !noPairs) && main.has(a) && main.has(b)) union(main.get(a), main.get(b));
	const s0 = (starts || []).map(s => piece[s.y * W + s.x]).find(big);
	const root = () => find(s0 !== undefined ? s0 : main.get(pzone[size.indexOf(Math.max(...size))]));
	const roadShare = p.openPathRoad / (p.openPathNoRoad + p.openPathRoad || 1);
	// a piece with under half its zone's cells is a drowned zone's shore strip; the zones round the sea are joined to each other first, and a strip
	// is joined on as a dead end, never walked through (the junction zones' strips hold Coldshadow's dragon dwellings: passages through them on
	// K's 180 left 8 of its 11)
	const area = new Map();
	for (let c = 0; c < N; c++) if (zone[c] >= 0) area.set(zone[c], (area.get(zone[c]) || 0) + 1);
	const strip = i => size[i] < 0.5 * area.get(pzone[i]);
	for (let guard = 0; guard < size.length; guard++) {
		let best = null, bestE = null, bestScore = -1;
		for (const e of edges) {
			if (connections.get(key(e)) !== 'blocked') continue;
			for (const s of stretches(e)) {
				const inA = find(s.a) === root();
				if (inA === (find(s.b) === root())) continue;
				const from = inA ? s.a : s.b, to = inA ? s.b : s.a;
				const score = (strip(from) ? 0 : 2) + (strip(to) ? 0 : 1) + Math.min(0.99, s.cells.length / (W + H));
				if (score > bestScore) { best = s; bestE = e; bestScore = score; }
			}
		}
		if (!best) break;
		connections.set(key(bestE), rng() < roadShare ? 'openRoad' : 'openNoRoad');
		bestE.doorAt = best.cells;
		union(best.a, best.b);
		opened++;
	}
	let left = 0;
	size.forEach((n, i) => { if (n >= min && find(i) !== root()) left++; });
	return { steered, opened, left, min };
}

/**
 * Turn the template's connection list into the biome-edge connection map.
 * A template edge that exists geometrically opens with its declared road
 * flag; every geometric edge not in the template is walled, which is what
 * gives template zones their separate-rooms feel. Template edges the Voronoi
 * did not create (zones that ended up not touching) come back separately so
 * the caller can bridge them with a portal pair, the same mechanism the
 * engine's RMG uses for links it cannot draw as land.
 */
function templateConnections(edges, conns, rng, p, isStart = () => false) {
	const wanted = new Map();
	for (const c of conns)
		wanted.set(Math.min(c.a, c.b) * 100000 + Math.max(c.a, c.b), c);
	const connections = new Map();
	const edgeInfo = new Map();
	for (const e of edges) {
		const k = e.a * 100000 + e.b;
		const c = wanted.get(k);
		if (!c) { connections.set(k, 'blocked'); continue; }
		const share = p.openPathRoad / (p.openPathNoRoad + p.openPathRoad || 1);
		let road = c.road === null || c.road === undefined ? rng() < share : c.road;
		// Passages with / without road on a template: the template's own road flags are 1x (the default share). Above the default share a no-road
		// passage gets a road with probability (share - default) / (1 - default); below it a road passage that is no start's loses it with
		// probability 1 - share / default. No random draw at the default. VMAPGEN_ROAD_SHARE=0 leaves the template's flags.
		const r0 = BIOME_DEFAULTS.openPathRoad / (BIOME_DEFAULTS.openPathNoRoad + BIOME_DEFAULTS.openPathRoad);
		if (typeof c.road === 'boolean' && process.env.VMAPGEN_ROAD_SHARE !== '0' && Number.isFinite(share) && share !== r0) {
			if (!road && share > r0 && rng() < (share - r0) / (1 - r0)) road = true;
			else if (road && share < r0 && !isStart(e.a) && !isStart(e.b) && rng() < 1 - share / r0) road = false;
		}
		connections.set(k, road ? 'openRoad' : 'openNoRoad');
		edgeInfo.set(k, c);
		wanted.delete(k);
	}
	return { connections, edgeInfo, unfulfilled: [...wanted.values()] };
}

/**
 * Drop content into a level that already has all its structure.
 *
 * Reachability is worked out here rather than in planLevel because gates land
 * between the two passes: a mine behind a carved barrier is a mine nobody ever
 * takes, and reachability tools found 4 of 18 mines stranded on a 36x36 map
 * before this existed, with no other validator noticing.
 */
function fillLevel(plan, W, H, blocked) {
	const { zone, classes, biomeTerrain, levelIndex, playerStarts, alignPlayers,
		towns, objectPools, rng, p } = plan;
	const objects = plan.objects;
	// a template's surface zones: the loot first, then the scenery, as in the engine (latescenery.js; S654, S166)
	const LATE = require('./latescenery'), late = LATE.appliesTo(plan) ? LATE.liftScenery(plan, levelIndex, W, H, blocked, diagIsDecor, rng) : null;
	if (late) console.error(`[gen] level ${levelIndex}: scenery taken up for the loot: ${late.counts.pieces} piece(s), ${late.counts.tiles} tile(s); shut meanwhile: ${late.counts.line} on the zone lines, ${late.counts.far} too far from a way; ${late.counts.freed} tile(s) of the old corridors given back, ${late.counts.run} way(s) run to ground far from the others or to join them`);
	// Nothing is laid under a monolith's or a gate's picture, on its passable V tiles either: a pile there is drawn under the entrance
	// and reads as shut or missing (K, 2026-10-11, "two-way monolith blocking nearby gem pond"; his seed 321088871 regenerated, a
	// spell scroll, a resource pile and a Pandora's box under the monolith (56,50)), and a building placed after it takes no way in from
	// them (entranceOpen skips a shadowed tile: K's seed 876637007, an ore pit (12,2) with its three open ways under a gate's picture). The tiles
	// stay walkable. VMAPGEN_SHADOW_FREE=0 off.
	if (process.env.VMAPGEN_SHADOW_FREE !== '0')
		for (const e of objects) {
			if ((e.l || 0) !== levelIndex || !e.template || !e.template.mask || !/^(monolith|subterraneanGate)/.test(e.type)) continue;
			const m = e.template.mask;
			for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) {
				if (!/[VBA]/.test(m[i][j])) continue;
				const x = e.x - (m[i].length - 1 - j), y = e.y - (m.length - 1 - i);
				// marked beside the grid (markShadow): no picture may reach these tiles (the fill's pictureOnShadow, clearEntranceShadow late); every other pass sees them as before, and a guard still may
				// stand on the open ones (RESERVED there kept guards off their usual tiles: K's six cases 65 to 73 failing checks)
				if (x >= 0 && y >= 0 && x < W && y < H) markShadow(blocked, levelIndex * W * H + y * W + x);
			}
		}
	// On a level with no player starts, the region that matters is the one the
	// gates open into, not simply the largest one. A cave can have a big
	// chamber the gates never reach, and filling it means content nobody can
	// ever take: a 108x108 two level map shipped six such objects.
	// Player starts describe one region: the component that holds them. Gate
	// and portal entrances each open a pocket of their own, so they union.
	const isOccupied = c => !!(blocked[levelIndex * W * H + c] & OCCUPIED);
	// ...and the ground a portal pair (or a boat) leads on to (queue 27)
	// Below the surface a level's starts may meet only through the surface (a
	// template's start zones there, each linked up to the centre): every
	// start's ground counts, with every way in, or the fill left all but one
	// start zone empty (Jebus Cross 108 on two levels: 14 of 14 mines).
	const nearStarts = () => {
		const cells = [...(plan.entrances || [])];
		for (const s of playerStarts)
			for (let dy = -3; dy <= 3; dy++)
				for (let dx = -3; dx <= 3; dx++) {
					const x = s.x + dx, y = s.y + dy;
					if (x >= 0 && y >= 0 && x < W && y < H) cells.push(y * W + x);
				}
		return cells;
	};
	// Each template zone's own piece is ground to fill on any level, split or not: a zone whose one passage holds its
	// doorway guard was "unreachable" from the starts, the guard being a wall to the flood, and got no towns or mines
	// (one-level Coldshadow's Fantasy seed 3, zone 5, 2026-10-02). VMAPGEN_FILL_ZONE_PIECES=0 keeps the old rule.
	const byPieces = splitLevels(p) || (plan.zoneMeta && plan.zoneMeta.some(m => m && m.spec) && process.env.VMAPGEN_FILL_ZONE_PIECES !== '0');
	const reachable = followLinks(byPieces
		? zonePieces(W, H, levelIndex, blocked, zone, playerStarts)
		: playerStarts.length
		? (levelIndex > 0 ? reachableUnion(W, H, levelIndex, blocked, nearStarts())
			: mainComponent(W, H, levelIndex, blocked, playerStarts))
		: (plan.entrances && plan.entrances.length
			? reachableUnion(W, H, levelIndex, blocked, plan.entrances)
			: mainComponent(W, H, levelIndex, blocked, [])), plan.links, W, H, isOccupied);
	// a piece that holds a town is played on, whatever links it at this point: a neutral town's piece on a two-level free layout, joined by a
	// monolith to a piece the starts did not reach yet, got no loot and left its zones empty (b72p4u zones 4 and 8, the Opus Reviewer's R22, since
	// the early border dig stopped running on two-level maps). VMAPGEN_FILL_TOWN_PIECES=0 off.
	if (process.env.VMAPGEN_FILL_TOWN_PIECES !== '0' && !byPieces) {
		let grew = false;
		for (const o of plan.objects || []) {
			if ((o.l || 0) !== levelIndex || !o.template || !/^(town|randomTown)$/.test(o.type)) continue;
			const st = [];
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const x = vx + dx, y = vy + dy, c = y * W + x;
					if (x >= 0 && y >= 0 && x < W && y < H && !reachable[c] && !isOccupied(c)) { reachable[c] = 1; st.push(c); }
				}
			while (st.length) {
				const c = st.pop(), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy, n = ny * W + nx;
					if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < H && !reachable[n] && !isOccupied(n)) { reachable[n] = 1; st.push(n); grew = true; }
				}
			}
		}
		// and every other piece of 60 tiles or more: a zone whose links ran through the middle of a Mediterranean map was cut off by the sea and got
		// no loot (108x108 Mediterranean seeds 1 and 2, zones 3, 4, 12, 13 empty); the late passes join such pieces to the rest (zone pieces joined
		// again, scenery that sealed part of the level off). VMAPGEN_FILL_BIG_PIECES=0 off.
		if (process.env.VMAPGEN_FILL_BIG_PIECES !== '0') {
			const mark = new Uint8Array(W * H);
			for (let s0 = 0; s0 < W * H; s0++) {
				if (reachable[s0] || mark[s0] || isOccupied(s0)) continue;
				const piece = [s0];
				mark[s0] = 1;
				for (let h = 0; h < piece.length; h++) {
					const c = piece[h], x = c % W, y = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const nx = x + dx, ny = y + dy, n = ny * W + nx;
						if ((dx || dy) && nx >= 0 && ny >= 0 && nx < W && ny < H && !reachable[n] && !mark[n] && !isOccupied(n)) { mark[n] = 1; piece.push(n); }
					}
				}
				if (piece.length >= 60) { for (const c of piece) reachable[c] = 1; grew = true; }
			}
		}
		if (grew) followLinks(reachable, plan.links, W, H, isOccupied);
	}
	// One guard per LEVEL, not per biome: a wall built in one biome can seal
	// off another, so the check has to see the whole level. It is seeded from
	// the region a player actually starts in, or the largest one when the level
	// has no starts, which is the underground. Ground joined only by a portal
	// pair is a piece of its own, and each piece gets a guard of its own.
	const pieceSeeds = [];
	const inPiece = new Uint8Array(W * H);
	for (let i = 0; i < W * H; i++) {
		if (!reachable[i] || inPiece[i] || isOccupied(i)) continue;
		pieceSeeds.push(i);
		const stack = [i];
		inPiece[i] = 1;
		while (stack.length) {
			const c = stack.pop(), x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy;
					if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (!inPiece[n] && reachable[n] && !isOccupied(n)) { inPiece[n] = 1; stack.push(n); }
				}
		}
	}
	const guards = (pieceSeeds.length ? pieceSeeds : [-1])
		.map(s => makeConnectivityGuard(blocked, levelIndex, W, H, 2, s));
	const connectivity = guards.length === 1 ? guards[0] : {
		get size() { return guards.reduce((s, g) => s + g.size, 0); },
		get reachable() {
			const r = new Uint8Array(W * H);
			for (const g of guards) for (let i = 0; i < W * H; i++) if (g.reachable[i]) r[i] = 1;
			return r;
		},
		accepts: cells => guards.every(g => g.accepts(cells)),
		refresh: () => guards.forEach(g => g.refresh()),
	};

	// Starter mines go in now rather than beside the town earlier, because
	// only now is it known which ground a hero can actually stand on.
	// With a template they are the start zone's own wood and ore, placed near
	// the town the way the engine places a start zone's first wood and ore
	// mines, and they count toward what the zone lists: the fidelity lens
	// (vmap_templatefit.js, 2026-09-25) found them stacked on top, 15.6
	// sawmills on Nostalgia against the engine's 8. A template start zone
	// that lists no wood or ore gets none.
	const RES_OF = { sawmill: 'wood', orePit: 'ore' };
	const starterDone = new Map();
	// the mines themselves, for the fill to lay their resources beside (content.js)
	const starterMines = new Map();
	for (const s of playerStarts) {
		const home = zone[s.y * W + s.x];
		const meta = plan.zoneMeta && plan.zoneMeta[home];
		const kinds = meta
			? STARTER_MINES.filter(k => ((meta.mines || {})[RES_OF[k]] || 0) > 0) : STARTER_MINES;
		const got = placeStarterMines(s, zone, biomeTerrain, levelIndex,
			W, H, blocked, rng, p, reachable, connectivity, kinds);
		objects.push(...got);
		const done = starterDone.get(home) || {};
		for (const o of got) done[RES_OF[o.subtype]] = (done[RES_OF[o.subtype]] || 0) + 1;
		starterDone.set(home, done);
		starterMines.set(home, [...(starterMines.get(home) || []), ...got]);
	}

	// Fill each biome's cells with class-appropriate content.
	const byBiome = new Map();
	for (let i = 0; i < zone.length; i++) {
		if (!byBiome.has(zone[i])) byBiome.set(zone[i], []);
		byBiome.get(zone[i]).push(i);
	}
	// TOWN-class biomes first so their towns enter the registry before other
	// biomes' dwellings look for a sameAsTown link target.
	const order = [...byBiome.keys()].sort((a, b) =>
		(classes[a] === BIOME_CLASS.TOWN ? 0 : 1) - (classes[b] === BIOME_CLASS.TOWN ? 0 : 1));
	// every stack already on the level (link, portal and gate guards) enters the fill's guard register, so a pile's guard keeps its distance from
	// them too (cloud Brief I fix 8, 2026-10-09: pile guards crowded the doorway guards, which the register never saw)
	if (objectPools) {
		const GAP = require('./content').GUARD_GAP;
		const GREG = objectPools.__guardReg || (objectPools.__guardReg = {});
		const reg = GREG[levelIndex] || (GREG[levelIndex] = { near: new Uint16Array(W * H), tight: new Uint16Array(W * H), at: new Set() });
		for (const m of objects) {
			if ((m.l || 0) !== levelIndex || !/^(monster|randomMonster)/.test(m.type) || reg.at.has(m.y * W + m.x)) continue;
			reg.at.add(m.y * W + m.x);
			const R = GAP - 1;
			for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const u = m.x + dx, v = m.y + dy; if (u >= 0 && v >= 0 && u < W && v < H) { reg.near[v * W + u]++; if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) reg.tight[v * W + u]++; } }
		}
	}
	// the entrances of one-way pairs the fill puts down; their exits go down after it (content.js placeOneWayExits, S189)
	const oneWayExits = [];
	for (const b of order) {
		// A free layout's start zone holds a share of the map (startZoneShare,
		// biomes.js), several of the old start zones' worth. Its ground nearest
		// the town, one biome's worth (zoneCells), is filled as a start, and the
		// rest as the standard zones it took the place of: filled as a start
		// all through, the start zones' low monster and high pile rates ran the
		// map's monsters down to 0.86 of the corpus and its dwellings up to 1.7.
		const parts = [[classes[b], byBiome.get(b)]];
		const home = !plan.zoneMeta && classes[b] === BIOME_CLASS.PLAYER
			&& playerStarts.find(s => zone[s.y * W + s.x] === b);
		if (home && byBiome.get(b).length > p.zoneCells) {
			const d2 = c => (c % W - home.x) ** 2 + (((c / W) | 0) - home.y) ** 2;
			const near = byBiome.get(b).slice().sort((a, c) => d2(a) - d2(c) || a - c);
			parts.splice(0, 1, [BIOME_CLASS.PLAYER, near.slice(0, p.zoneCells)],
				[BIOME_CLASS.STANDARD, near.slice(p.zoneCells)]);
		}
		// the zone's doorway guards stand on its edge, so its far part pays for them
		// the faction of the town this biome belongs to, when it has one: a start's, or the free layout's own rolled
		// neutral town (towns phase); K's rule: a town biome's dwellings are its town's (content.js)
		const startHere = !plan.zoneMeta && playerStarts.find(s => zone[s.y * W + s.x] === b);
		const biomeFaction = plan.zoneMeta ? null : (startHere && startHere.faction) || (plan.freeFaction && plan.freeFaction.get(b)) || null;
		// K, 2026-10-08: a start's whole biome takes its town's dwellings ("HARD AND FAST RULE FOR PLAYER START TOWNS"; the far part of a split start
		// biome had none of its faction), a neutral town's biome three in four of its town's (content.js dwellOwnShare)
		const ownShare = startHere ? 1 : biomeFaction ? 0.75 : 1;
		parts.forEach(([cls, cells], i) =>
			objects.push(...fillBiome(cls, cells, blocked, W, H,
				levelIndex, rng, { ...p, lateScenery: !!late, lateShut: late && late.shut, lateWays: late && late.ways, levelObjects: objects, roadCells: plan.roadCells, startZone: classes[b] === BIOME_CLASS.PLAYER, dwellOwnShare: ownShare, doorGuards: i === parts.length - 1 && plan.doorGuards ? plan.doorGuards.get(b) || 0 : 0, oneWayExits },
				towns, alignPlayers || playerStarts, objectPools,
				biomeTerrain[b], reachable, connectivity,
				plan.zoneMeta && plan.zoneMeta[b]
					&& { ...plan.zoneMeta[b], minesDone: starterDone.get(b) || {} }, plan.openMask,
				plan.zdist && plan.zdist[b], i === 0 ? starterMines.get(b) || [] : [],
				parts.length === 1 || i === 0 || startHere ? biomeFaction : null)));
	}
	if (oneWayExits.length) {
		// a stream of its own, so the draws after it move only with what stands
		const said = require('./content').placeOneWayExits(oneWayExits, objects, { blocked, W, H, l: levelIndex,
			rng: xorshift((((p.seed || 1) ^ 0x0e0f1) + levelIndex * 977) >>> 0), reachable, connectivity, water: p.water, openMask: plan.openMask,
			isStartCell: c => classes[zone[c]] === BIOME_CLASS.PLAYER });
		console.error(`[gen] level ${levelIndex}: ${said}`);
	}
	if (late) {
		const r = LATE.layScenery(plan, levelIndex, W, H, blocked, late, rng, (type, x, y, tpl, subtype) => objectEntry(type, x, y, levelIndex, tpl, subtype || 'object'));
		console.error(`[gen] level ${levelIndex}: scenery after the loot: ${r.back} piece(s) back, ${r.gone} whose place is taken, ${r.covered} new on the zone lines, ${r.bare.length} line tile(s) with none, ${r.opened} far tile(s) open`);
	}
	// S557 (K, 2026-11-27, on S037): the towns a squeezed spare start zone yields (zoneMeta, `yields`) stay on the plan until the write, where generate.js takes them
	// off with the road run that served them, so nothing drawn after them moves.
	plan.yielded = plan.zoneMeta ? plan.zoneMeta.flatMap(m => (m && m.yielded) || []) : [];
	if (plan.yielded.length) console.error(`[gen] level ${levelIndex}: ${plan.yielded.length} neutral town(s) of spare start zones yield to the ground those zones have left`);
	return plan;
}

/**
 * Plan a whole map (all levels). Underground gets the narrow/wide mix via
 * p.subterraneanNarrow and gates per p.subterraneanGateRatio linking the
 * surface cells to the underground.
 */
/**
 * The start-parity top-up. Runs once on the finished surface plan; the
 * metric is the same one vmap_startparity.js grades a written map with:
 * summed object values whose visitable cells lie within RADIUS BFS steps
 * of the town's entrance, over ground where only permanent blocking
 * counts (removable objects - monsters, piles, chests - walk through, so
 * a posted guard does not shrink a start's measured ring the way a real
 * wall would).
 *
 * The engine's own maps spread x1.1..x8.2 on this metric, so parity is
 * not about flattening to x1.0: the bar is bringing every start to two
 * thirds of the richest, which is the UNFAIR line the tool draws and a
 * starting position a contestant can still play out of.
 */
function balanceStarts(plan, W, H, blocked, playerStarts, rng) {
	const levelIndex = plan.levelIndex || 0;
	const objects = plan.objects;
	const zone = plan.zone;
	const RES_VALUE = { wood: 300, ore: 300, mercury: 1000, sulfur: 1000,
		crystal: 1000, gems: 1000, gold: 750, random: 750 };
	const ART_VALUE = { treasure: 5000, minor: 10000, major: 20000,
		relic: 30000, concrete: 10000, any: 10000 };
	const MINE_VALUE = { sawmill: 2000, orePit: 2000, alchemistLab: 3000,
		sulfurDune: 3000, crystalCavern: 3000, gemPond: 3000, goldMine: 5000 };
	const UTIL = { treasureChest: 1500, campfire: 600, pandoraBox: 8000,
		spellScroll: 3000, prison: 12000, seerHut: 6000, warriorsTomb: 8000,
		dragonUtopia: 25000, pyramid: 15000, crypt: 2500 };
	const RADIUS = 18;
	const objValue = o => {
		const t = o.type, s = String(o.subtype || '');
		if (t === 'resource') return RES_VALUE[s] || 500;
		if (t === 'randomResource') return 750;
		if (t === 'artifact') return ART_VALUE.concrete;
		const m = t.match(/^randomArtifact(Treasure|Minor|Major|Relic)$/);
		if (m) return ART_VALUE[m[1].toLowerCase()];
		if (t === 'randomArtifact') return ART_VALUE.any;
		if (t === 'creatureBank') return 15000;
		if (t === 'mine') return MINE_VALUE[s] || 2500;
		return UTIL[t] || 0;
	};
	// Cells an object can be entered from: mask 'V' or 'A' entries, the
	// same set the parity tool's cellsOf('VA') reads.
	const cellsVA = (tpl, x, y) => {
		const out = [];
		for (let i = 0; i < tpl.mask.length; i++) {
			const line = String(tpl.mask[i]);
			for (let j = 0; j < line.length; j++) {
				if (line[j] !== 'V' && line[j] !== 'A') continue;
				const fx = x - (line.length - 1 - j),
					fy = y - (tpl.mask.length - 1 - i);
				if (fx >= 0 && fy >= 0 && fx < W && fy < H)
					out.push(fy * W + fx);
			}
		}
		return out;
	};
	// Flood-blocked ground the way the tool reads it: only objects that
	// stay on the map count, since a removable one goes away when used.
	const soft = new Uint8Array(W * H);
	for (const o of objects) {
		if ((o.l || 0) !== levelIndex || !o.template || !o.template.mask)
			continue;
		if (REMOVABLE_TYPES.has(o.type)) continue;
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y))
			if (fx >= 0 && fy >= 0 && fx < W && fy < H)
				soft[fy * W + fx] = 1;
	}
	// and water, which the tool reads as blocked too
	if (plan.p && plan.p.water)
		for (let c = 0; c < W * H; c++) if (plan.p.water[c]) soft[c] = 1;
	// The town's own cells start the walk even though its gate is a blocked
	// tile here: the tool reads the gate as open ground, and dropping it left
	// the walk starting from the town's two top corners alone, which on a
	// crowded map sit in a pocket behind the town (36x36 p8 s2: red and
	// orange measured 6,300 and 13,100 from behind their own walls).
	const bfs = seeds => {
		const dist = new Int32Array(W * H).fill(-1);
		const q = seeds.slice();
		for (const c of q) dist[c] = 0;
		for (let qi = 0; qi < q.length; qi++) {
			const c = q[qi], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (soft[n] || dist[n] >= 0) continue;
					dist[n] = dist[c] + 1; q.push(n);
				}
		}
		return dist;
	};
	const entries = [];
	for (const s of playerStarts) {
		const town = objects.find(o => (o.l || 0) === levelIndex
			&& (o.type === 'town' || o.type === 'randomTown')
			&& o.options && o.options.owner === s.color);
		const seeds = town ? cellsVA(town.template, town.x, town.y)
			: [s.y * W + s.x];
		const dist = bfs(seeds.length ? seeds : [s.y * W + s.x]);
		const gateCell = town && visitableCells(town.template, town.x, town.y)
			.map(([gx, gy]) => gy * W + gx)[0];
		let value = 0;
		for (const o of objects) {
			if ((o.l || 0) !== levelIndex) continue;
			const v = objValue(o);
			if (!v) continue;
			for (const c of cellsVA(o.template, o.x, o.y))
				if (dist[c] >= 0 && dist[c] <= RADIUS) { value += v; break; }
		}
		entries.push({ s, dist, value, gateCell });
	}
	// Target off the median, not the best: one start that rolled two banks
	// and a relic should not force seven more to be showered with loot.
	const sorted = entries.map(e => e.value).sort((a, b) => a - b);
	const median = sorted[(sorted.length / 2) | 0];
	const target = median * 0.67;
	for (const e of entries) {
		if (e.value >= target) continue;
		// The guard protects the ground this start walks, seeded beside its
		// own gate. One guard seeded at the first start's anchor (a blocked
		// tile, so it fell back to the largest open region) left every start
		// outside that region unable to take a single pickup: on an island
		// map that is every island but the largest (72x72 p4 s1: red and
		// green drew all their candidate cells and placed nothing).
		// open ground in front of the gate, else any a step from the town
		let seed = -1;
		const byGate = c => e.gateCell !== undefined
			&& Math.max(Math.abs(c % W - e.gateCell % W),
				Math.abs(((c / W) | 0) - ((e.gateCell / W) | 0))) === 1;
		for (const near of [true, false])
			for (let c = 0; c < W * H && seed < 0; c++)
				if (e.dist[c] === 1 && (!near || byGate(c))
						&& !(blocked[levelIndex * W * H + c] & OCCUPIED)) seed = c;
		const connectivity = makeConnectivityGuard(blocked, levelIndex, W, H, 2, seed);
		const home = zone[e.s.y * W + e.s.x];
		// Home-biome cells first, then the rest of the ring: a poor start
		// whose own zone is crowded still deserves its kit, and a pickup
		// anywhere in the ring counts for that player the same way.
		const nearHome = [], rest = [];
		for (let c = 0; c < W * H; c++) {
			if (e.dist[c] < 2 || e.dist[c] > RADIUS) continue;
			if (blocked[levelIndex * W * H + c] & (OCCUPIED | RESERVED))
				continue;
			(zone[c] === home ? nearHome : rest).push(c);
		}
		// the last ground, once the ring is spent (36x36 for eight): the road. Pickups lie on roads, the engine's at
		// 0.025 a road tile, and a road tile under a pickup is still a road
		const onRoad = [];
		if (plan.roadCells) for (const c of plan.roadCells)
			if (e.dist[c] >= 2 && e.dist[c] <= RADIUS && !(blocked[levelIndex * W * H + c] & OCCUPIED)) onRoad.push(c);
		const roadSet = new Set(onRoad);
		// The kit climbs in value as the gap does: chests and piles close a
		// small shortfall, a deficit of artifact size needs an artifact to
		// move at all (a poor 8-player start can be 100k down, which is a
		// hundred resource piles of ground nobody has).
		let placed = 0, arts = 0;
		for (let tries = 0; tries < 128 && e.value < target && placed < 12;
				tries++) {
			const src = nearHome.length ? nearHome : rest.length ? rest : onRoad;
			if (!src.length) break;
			const ci = (rng() * src.length) | 0;
			const c = src[ci];
			// A drawn cell is spent either way: an anchor that vetoes once
			// vetoes every time it is redrawn, and redrawing it was all that
			// happened on a start whose whole ring was already crowded.
			src.splice(ci, 1);
			const x = c % W, y = (c / W) | 0;
			const gap = target - e.value;
			let type, tpl, subtype, v;
			// the last cells the ring has left, or the last piece a start may take,
			// take a piece big enough to close the gap: a crowded start ran out of
			// ground a chest or a pile short (36x36 for eight, red at 97% of its
			// target with no cell left), and one ran out of pieces (purple at 82%,
			// twelve placed, twenty cells left)
			const closing = nearHome.length + rest.length <= 2 || placed === 11
				? [[750, 'randomResource'], [1500, 'treasureChest'], [5000, 'randomArtifactTreasure'], [10000, 'randomArtifactMinor'], [20000, 'randomArtifactMajor']]
					.find(([val]) => val >= gap) : null;
			if (closing) {
				[v, type] = closing;
			} else if (gap >= 15000 && arts < 3) {
				type = 'randomArtifactMajor'; v = 20000;
			} else if (gap >= 8000 && arts < 3) {
				type = 'randomArtifactMinor'; v = 10000;
			} else if (gap >= 4000 && arts < 3) {
				type = 'randomArtifactTreasure'; v = 5000;
			} else if (gap >= 1500) {
				type = 'treasureChest'; v = 1500;
			} else {
				type = 'randomResource'; v = 750;
			}
			if (type.startsWith('randomArtifact')) {
				tpl = OBJECT_TEMPLATES.randomArtifact;
				subtype = 'object';
			} else {
				tpl = type === 'treasureChest' ? chestTemplate()
					: pileTemplate('randomResource');
				subtype = type;
			}
			if (roadSet.has(c) ? blockingCells(tpl, x, y).some(([fx, fy]) => fx < 0 || fy < 0 || fx >= W || fy >= H || (blocked[levelIndex * W * H + fy * W + fx] & OCCUPIED))
				: !footprintFits(tpl, x, y, levelIndex, W, H, blocked, true))
				continue;
			if (pictureOnShadow(tpl, x, y, levelIndex, W, H, blocked)) continue;
			// Not null: balanceStarts runs after sweepStranded, so a pickup
			// dropped into a pocket the fill sealed off is never re-checked.
			// The pocket cell itself stays free ground, which is exactly what
			// a reach-blind entranceOpen counts as open.
			if (!entranceOpen(tpl, x, y, levelIndex, W, H, blocked,
				connectivity.reachable))
				continue;
			const walls = blockingCells(tpl, x, y).map(([a, b]) => b * W + a);
			if (!connectivity.accepts(walls)) continue;
			if (weldsMasses(walls, blocked, levelIndex, W, H, 1)) continue;
			objects.push(objectEntry(type, x, y, levelIndex, tpl, subtype));
			footprintBlock(tpl, x, y, levelIndex, W, H, blocked);
			markApproach(tpl, x, y, levelIndex, W, H, blocked);
			connectivity.refresh();
			placed++;
			if (type.startsWith('randomArtifact')) arts++;
			e.value += v;
		}
		if (process.env.VMAPGEN_PARITY_DEBUG)
			console.error(`[parity] ${e.s.color}: value=${e.value} `
				+ `target=${Math.round(target)} cands=${nearHome.length}+`
				+ `${rest.length} placed=${placed}`);
		if (placed)
			console.error(`[gen] level ${levelIndex}: ${e.s.color}'s start `
				+ `topped up with ${placed} pickup(s)`);
	}
}

function planMap({ W, H, levels, playerStarts, params, terrainShortIds,
	tileIdsByShort, numTiles, objectPools, terrainInfo }) {
	const p = { ...BIOME_DEFAULTS, ...params };
	// the hidden-by-R2b placement test (content.js artStacks): off for a template whose settings say declipArt false, as declipPictures below is
	require('./content').setTallArt(!(params.zonePlan && params.zonePlan.templateSettings && params.zonePlan.templateSettings.declipArt === false));
	p.linkGuardScale = linkGuardScale(p, W, H);
	p.tplAreaShare = tplAreaShare(p, W, H);     // the gate and monolith guards below (guardEnd)
	p.levelsTotal = levels;
	// Mines are budgeted per player AND per acre, whichever asks for more. A
	// small map still has to hand every player a full set, so its density
	// runs above a large map's; but per player alone left 108x108 at 0.35x
	// and 144x144 at 0.74x of the corpus per floor cell (queue item 19). The
	// corpus surface runs 3.6 mines per 1000 cells up to 108x108, 1.9 at
	// 144x144, 1.7 at 180x180 and up. MINE_LANDING covers what the rate loses
	// between budget and map: it is applied per zone to the ground still open
	// at fill time, and a per-player budget of 24 landed 15-20 on 108x108.
	// Converting the budget to a rate here lets the per-biome fill stay a
	// simple density like everything else.
	const A = W * H;
	const mineAcre = A <= 11664 ? 3.6
		: A <= 20736 ? 3.6 + (1.9 - 3.6) * (A - 11664) / (20736 - 11664)
		: A <= 32400 ? 1.9 + (1.7 - 1.9) * (A - 20736) / (32400 - 20736) : 1.7;
	// The share of the budget that survives placement grows with map area:
	// measured 2026-09-24 at a flat 1.4, 108x108 landed 0.85x of the corpus
	// mines-per-floor and 144x144 landed 1.03x (item 19 residual). The
	// factors below are the measured reciprocals at the class centres,
	// interpolated between them; 72x72 and under stay at 1.4 where the
	// per-player floor nearly binds anyway. 180x180 was first set to 1.30
	// on the guess that the trend kept falling; probed, it landed 1.44 per
	// 1000 floor cells against the 1.7 target, so it gets its reciprocal too.
	const MINE_LANDING = A <= 5184 ? 1.4
		: A <= 11664 ? 1.4 + (1.65 - 1.4) * (A - 5184) / (11664 - 5184)
		: A <= 20736 ? 1.65 + (1.36 - 1.65) * (A - 11664) / (20736 - 11664)
		: A <= 32400 ? 1.36 + (1.53 - 1.36) * (A - 20736) / (32400 - 20736)
		: 1.53;
	const mineBudget = Math.max(MINES_PER_PLAYER * Math.max(1, playerStarts.length),
		MINE_LANDING * mineAcre * A / 1000);
	// A rate per level's floor: every level runs at the one-level density.
	// The budget used to be spread over all levels, which halved a two-level
	// map's surface (0.61x the corpus's surface mines, against 0.75x on
	// one-level maps; fidelity lens run T11, 2026-09-25). The cave boost in
	// content.js was calibrated on that halved rate, so it is halved with it
	// and the underground keeps its count.
	p.mineRate = mineBudget / (W * H / 1000);
	const rng = xorshift(params.seed || 1);
	const blocked = new Uint8Array(W * H * levels);
	const plans = [];
	// the map's monolith channels and joined zones (portals.js), the active
	// mods' after the core's
	p._links = linkBook(p.monolithChannels || []);
	// a level's own starts (a template may put some below, template.js assignLevels)
	const startsOn = l => playerStarts.filter(s => (s.l || 0) === l);
	const towns = []; // cross-level sameAsTown registry (instanceNames are global)
	// a layout-only call that reads the surface plan alone (generate.js's water and layout tries) stops after it: the surface is laid out
	// first and reads nothing from the levels after it, so its plan is the same, and a two-level island map's tries cost half (pw_051, 72x72
	// two levels with the dragon zones lifted: 21 One large tries and 5 final-layout tries did not finish in the gate's 600 s, 2026-10-16).
	// VMAPGEN_LAYOUT_ALL_LEVELS=1 lays every level out as before.
	const planLevels = p.layoutOnly && p.layoutSurfaceOnly && process.env.VMAPGEN_LAYOUT_ALL_LEVELS !== '1' ? 1 : levels;
	for (let l = 0; l < planLevels; l++) {
		const starts = startsOn(l);
		// A template zone linked to zones on a level already laid out is laid
		// out over them: the engine's zone placer draws both levels in one
		// plane, so a link between levels pulls its zones onto the same ground
		// and its subterranean gate pair (one x,y, both levels) finds a place.
		// Laid out apart, the zones rarely shared a cell: [HotA] Nostalgia made
		// 1 gate where the corpus has 21 and monoliths took the rest (47
		// against 30); Coldshadow's Fantasy 0 against 13 (lens t37L).
		// A zone linked to a start pinned on a level still to come starts on
		// that start's ground the same way (template.js assignLevels can put
		// starts below); on the surface only when some start is below, so a map
		// with none is laid out as before.
		const anchors = p.zonePlan ? crossLevelAnchors(p.zonePlan, plans, l, playerStarts, W, H) : null;
		const above = l > 0 && plans[l - 1].gateSites && plans[l - 1].gateSites.length ? plans[l - 1].gateSites : null;
		plans.push(planLevel({
			W, H, levelIndex: l, playerStarts: starts,
			alignPlayers: playerStarts, towns,
			params: anchors && (l > 0 || anchors.some(Boolean))
				? { ...p, layoutAnchors: anchors, ...(above ? { gateSitesAbove: above } : {}) } : p,
			terrainShortIds, tileIdsByShort, numTiles, blocked,
			// a mirrored map's second level is an overworld level (template.js mirrorTemplate): no rock, no cave floor, the surface's ground
			underground: l > 0 && !(p.zonePlan ? p.zonePlan.mirrored : (Number(p.mirrorLevels) >= 1 && process.env.VMAPGEN_MIRROR_LEVELS !== '0')), objectPools, terrainInfo,
		}));
	}
	setPhaseLevel(0);
	if (p.layoutOnly) return { plans, blocked };
	// Subterranean gates.
	//
	// These are the only way down, so a two-level map with none is a map whose
	// whole second level is dead weight. The old version took a single random
	// cell per gate and gave up on that gate if the footprint did not fit, and
	// it asked for as few as one gate, derived from the surface opening count.
	// A 36x36 two-level map came out with zero gates and thirty underground
	// objects nothing could ever touch, and no validator noticed, because
	// nothing in the pipeline checked that the levels are connected at all.
	//
	// Now: at least two pairs, placed between the structure pass and the
	// content fill so the walkable ground they need still exists, probed over
	// every anchor in a shuffled order rather than sampled a handful of times,
	// each half required to have open ground beside its entrance on its own
	// level, and a loud complaint if the map ends up with none.
	//
	// Both halves carry the same pairId so the stranded sweep can drop them
	// together. Half a pair is a door that opens onto nothing, because
	// CGSubterraneanGate::postInit gives an unmatched gate a channel of its own.
	if (levels > 1) {
		// one pair per two surface openings at the default ratio: one per four
		// gave two-level maps half the corpus's gates (7-8 against 13-18 a
		// map; fidelity lens, 2026-09-25). Surface opening count scales with
		// zone count same as the portal share does (see portalGateScale in
		// biomes.js), so it gets the same rescale past REF_ZONES or a bigger
		// map's gate count runs away the same way portals did (5.23x corpus,
		// fidelity lens 2026-09-25, before this rescale).
		const gateCount = Math.max(2,
			Math.round(plans[0].openings.filter(o => !o.far).length * p.subterraneanGateRatio / 2
				* portalGateScale(plans[0].classes.length)));
		const surfaceTpl = OBJECT_DEFS.subterraneanGate;
		const underTpl = OBJECT_DEFS.subterraneanGateUnder;
		const order = [];
		for (let i = 0; i < W * H; i++) order.push(i);
		for (let i = order.length - 1; i > 0; i--) {
			const j = (rng() * (i + 1)) | 0;
			[order[i], order[j]] = [order[j], order[i]];
		}
		// A gate is a twelve cell footprint with three blocking cells, and an
		// underground level is now a cave with tunnels a few cells wide, so a
		// gate can plug one. Everything else that places an object checks this;
		// the gates did not, and on a 36x36 cave they cut the level into 239,
		// 40 and 1, with both gates opening into the 40.
		const conn = [0, 1].map(l => makeConnectivityGuard(blocked, l, W, H));
		// Template connections whose zones landed on different levels cannot
		// become a border, so the engine's RMG draws them as a subterranean
		// gate pair (gates pair by shared x,y across levels) or a teleport.
		// Same here: try a shared coordinate inside zone A on the surface and
		// zone B underground; if no cell can hold both halves, a monolith
		// pair on open cells deep inside each zone carries the link instead.
		const crossConns = (p.zonePlan ? p.zonePlan.connections : [])
			.filter(c => c.aRef && c.bRef && c.aRef.l !== c.bRef.l);
		const reachNow = () => [0, 1].map(l => splitLevels(p)
			? zonePieces(W, H, l, blocked, plans[l].zone, startsOn(l))
			: mainComponent(W, H, l, blocked, startsOn(l)));
		// How far a tile is from the skeleton of its level: the towns, the link ends and the doorway guards, capped at
		// 26 tiles. The engine puts a gate pair where the product of the two levels' distances is largest and a
		// monolith where its own is (ConnectionsPlacer::selfSideIndirectConnection, ObjectManager::createRequiredObjects
		// with OptimizeType::DISTANCE); ours took the cell nearest the zone's centre, beside its town: surface
		// monoliths 3 tiles from the town against the engine's 18 to 29, and roads a third short (2026-10-02).
		// VMAPGEN_LINK_FAR=0 keeps the old picks.
		const lateFar = process.env.VMAPGEN_LINK_FAR !== '0';
		const skeleton = l => {
			const src = [];
			for (const o of plans[l].objects)
				if ((o.l || 0) === l && /^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) src.push([o.x, o.y]);
			for (const g of plans[l].guards || []) if (g && g.cell >= 0) src.push([g.cell % W, (g.cell / W) | 0]);
			return src;
		};
		const farFrom = (src, c) => {
			const x = c % W, y = (c / W) | 0;
			let d = 26;
			for (const [a2, b2] of src) { const e = Math.hypot(a2 - x, b2 - y); if (e < d) d = e; }
			return d;
		};
		// Whether a link end's way in opens onto its zone: from the tiles it is entered from, over ground nothing stands
		// on, at least 80 tiles of the zone (or half its open ground, if that is less). A held gate site whose way in the
		// fill had walled round left zone 5 with one link onto a pocket of 2 tiles, and the whole zone was swept away
		// (Coldshadow's Fantasy seed 4 with zone balancing, 2026-10-02). VMAPGEN_LINK_OPENS=0 skips the check.
		const zoneOpen = new Map();
		const opensInto = (l, tpl, x, y, zi) => {
			if (process.env.VMAPGEN_LINK_OPENS === '0') return true;
			const base = l * W * H, zl = plans[l].zone;
			const key = l * 100000 + zi;
			if (!zoneOpen.has(key)) { let n = 0; for (let c = 0; c < W * H; c++) if (zl[c] === zi && !(blocked[base + c] & OCCUPIED)) n++; zoneOpen.set(key, n); }
			const need = Math.min(80, Math.floor(zoneOpen.get(key) / 2));
			const own = new Set(blockingCells(tpl, x, y).map(([a2, b2]) => b2 * W + a2));
			const st = approachCells(tpl, x, y, l, W, H, blocked).filter(c => zl[c] === zi && !own.has(c));
			const seen = new Set(st);
			while (st.length && seen.size < need) {
				const c = st.pop(), cx = c % W, cy = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = cx + dx, ny = cy + dy, m = ny * W + nx;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(m) || own.has(m) || zl[m] !== zi || (blocked[base + m] & OCCUPIED)) continue;
					seen.add(m); st.push(m);
				}
			}
			return seen.size >= need;
		};
		const zoneCell = (l, zi, reach, tpl) => {
			// open reachable cell nearest the zone centroid
			const cells = [];
			let cx = 0, cy = 0, n = 0;
			for (let i = 0; i < W * H; i++)
				if (plans[l].zone[i] === zi) {
					cx += i % W; cy += (i / W) | 0; n++;
					cells.push(i);
				}
			if (!n) return -1;
			cx = cx / n | 0; cy = cy / n | 0;
			const toCentre = c2 => (c2 % W - cx) ** 2 + (((c2 / W) | 0) - cy) ** 2;
			if (lateFar) {
				const rim = rimDistance(plans[l].zone, W, H);
				const src = skeleton(l), far = new Map(cells.map(c2 => [c2, (rim[c2] >= 3 ? 100 : 0) + farFrom(src, c2)]));
				cells.sort((a, b) => far.get(b) - far.get(a) || toCentre(a) - toCentre(b));
			} else cells.sort((a, b) => toCentre(a) - toCentre(b));
			// not within 4 tiles of another gate or monolith while a cell further out fits: nearest the centre
			// alone put a zone's monoliths side by side (0.43 of them against the engine's none, tools/mapsight
			// score 2026-10-01); VMAPGEN_PORTAL_SPACING=0 is the old pick
			const ends = process.env.VMAPGEN_PORTAL_SPACING === '0' ? [] : plans[l].objects
				.filter(o => (o.l || 0) === l && (o.type === 'monolithTwoWay' || o.type === 'subterraneanGate'));
			const crowded = (x, y) => ends.some(o => Math.abs(o.x - x) <= 6 && Math.abs(o.y - y) <= 6);
			// the end's exit spot, the tile straight below its visit tile where its guard stands (guardsOnExits), open ground of the zone first:
			// the cross-level ends were sited on the map's bottom row and over water, rock and towns (rel-0320-stock remakes: pw_030 three,
			// pw_036, pw_056 two, pw_028, pw_080 one each). Then the old order, so no link is lost. VMAPGEN_END_BELOW=0 off.
			const doorZ = nearDoorstep(plans[l].objects, l, W, H, blocked);
			const belowFree = (x, y) => {
				if (process.env.VMAPGEN_END_BELOW === '0') return true;
				const v = visitableCells(tpl, x, y)[0], pl = plans[l];
				if (!v || v[1] + 1 >= H - 1) return false;
				const c = (v[1] + 1) * W + v[0];
				// scenery alone on it counts as open: guardsOnExits takes it off
				return pl.zone[c] === zi && !(pl.p && pl.p.water && pl.p.water[c]) && (!pl.openMask || pl.openMask[c]) && !doorZ.has(c) && (!(blocked[l * W * H + c] & OCCUPIED) || (decorOnlyAt(pl, l, W, H).get(c) === 1 && !decorOnZoneLine(pl, l, W, H, pl.zone, c)))
					&& guardFitsBelow(tpl, x, y, l, W, H, blocked);
			};
			// never a spot that cuts the level: an end's body is no way through, and the third of three ends in a small zone's neck shut
			// tan's underground start on pw_030 in a pocket that touches no teleport (the Reviewer on 1905ca5: "reaches 1 of 11 zones").
			// With no other spot the caller carves the zone a room, or takes the fit whose floor reaches farthest. VMAPGEN_END_JOINED=0 off.
			const cg = process.env.VMAPGEN_END_JOINED !== '0' ? makeConnectivityGuard(blocked, l, W, H) : null;
			let fallback = -1, crowdedBelow = -1, openBelowBad = -1;
			for (const c of cells) {
				const x = c % W, y = (c / W) | 0;
				if (footprintFits(tpl, x, y, l, W, H, blocked)
					&& inZone(tpl, x, y, plans[l].zone, zi, W, H)
					&& entranceOpen(tpl, x, y, l, W, H, blocked, reach)
					&& opensInto(l, tpl, x, y, zi)
					&& (!cg || cg.accepts(blockingCells(tpl, x, y).map(([a, b]) => b * W + a)))) {
					const below = belowFree(x, y);
					if (!crowded(x, y) && below) return c;
					if (below && crowdedBelow < 0) crowdedBelow = c;
					if (!crowded(x, y) && openBelowBad < 0) openBelowBad = c;
					if (fallback < 0) fallback = c;
				}
			}
			return crowdedBelow >= 0 ? crowdedBelow : openBelowBad >= 0 ? openBelowBad : fallback;
		};
		// a link end's exit spot (the tile straight below its visit tile, where guardsOnExits stands its guard) free first in the stand-in and
		// shut-in sitings too: open ground, not water, scenery alone allowed (rel-0320-stock: pw_080's stand-in end on the map's bottom row)
		const exitFree = (l, tpl, c, dz) => {
			if (process.env.VMAPGEN_END_BELOW === '0') return true;
			const v = visitableCells(tpl, c % W, (c / W) | 0)[0], pl = plans[l];
			if (!v || v[1] + 1 >= H - 1) return false;
			const b = (v[1] + 1) * W + v[0];
			return !dz.has(b) && !(pl.p && pl.p.water && pl.p.water[b]) && (!pl.openMask || pl.openMask[b]) && (!(blocked[l * W * H + b] & OCCUPIED) || (decorOnlyAt(pl, l, W, H).get(b) === 1 && !decorOnZoneLine(pl, l, W, H, pl.zone, b)));
		};
		const byExit = (l, tpl, list) => { const dz = nearDoorstep(plans[l].objects, l, W, H, blocked); const ok = list.filter(c => exitFree(l, tpl, c, dz)); return ok.concat(list.filter(c => !exitFree(l, tpl, c, dz))); };
		phase('underworld');
		let crossGates = 0, crossPortals = 0, crossLeftOut = 0;
		const book = p._links;
		const node = r => `${r.l}:${r.i}`;
		// A cross-level link's guard in front of each end, as the engine guards
		// a gate or a monolith with the link's strength (ConnectionsPlacer.cpp:
		// selfSideIndirectConnection addGuard, placeMonolithConnection's
		// required objects). Placed without one, every gate and portal between
		// the levels was a free passage: on Coldshadow's Fantasy 144x2 one
		// start walked through them into 20 of the map's 23 towns unopposed.
		// Held clear like a doorway guard (planLevel), not walled.
		// A guard stands where it covers no other link's gate or monolith when
		// it can: a monster guards the 3x3 round it, and one beside another
		// link's end makes that link a fight too. On [HotA] Nostalgia seed 5001
		// a gate's 81 zombie lords stood by the monolith of a link the template
		// leaves free, and cut purple off from the three starts it shares ground
		// with.
		const otherEnds = (l, x, y) => {
			const out = new Set();
			for (const o of plans[l].objects)
				if ((o.type === 'monolithTwoWay' || o.type === 'subterraneanGate') && o.template
						&& !(o.x === x && o.y === y))
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) out.add(vy * W + vx);
			return out;
		};
		const covers = (ends, monster, gx, gy) => visitableCells(monster, gx, gy).some(([vx, vy]) => {
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const nx = vx + dx, ny = vy + dy;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H && ends.has(ny * W + nx)) return true;
				}
			return false;
		});
		// Guards at portals (0 Off, 1 On, 2 Template, the default) owns the monolith ends; Guards at bottlenecks keeps the gates
		const portalState = (p.guardPortals === undefined || p.guardPortals === null || !Number.isFinite(Number(p.guardPortals))) ? 2 : Math.max(0, Math.min(2, Math.round(Number(p.guardPortals))));
		const linkGuards = ((params.zonePlan && params.zonePlan.connections) || []).map(c => Number(c.guard) || 0).filter(g => g > 0).sort((u, v) => u - v);
		const guardEnd = (l, tpl, x, y, z, strength, portal = false) => {
			if (portal) {
				if (portalState === 0 || process.env.VMAPGEN_PORTAL_GUARD === '0') return endGuardSkip(plans[l].objects, x, y, l, 'portalsOff');
				if (!(strength > 0)) { if (portalState !== 1) return endGuardSkip(plans[l].objects, x, y, l, 'strength0'); strength = linkGuards[linkGuards.length >> 1] || 5000; }
				// On means a monster in front of every end: engineGuard places none under about 4200 at the normal strength (Nostalgia's links carry 3000,
				// and every extra pair's end stood bare at On, 8 of 40 ends on a 144x144 two-level map), so On guards with at least 5000
				if (portalState === 1) strength = Math.max(strength, 5000);
			} else if (!(strength > 0) || process.env.VMAPGEN_PORTAL_GUARD === '0' || Number(p.guardBottlenecks) === 0) return endGuardSkip(plans[l].objects, x, y, l, !(strength > 0) ? 'strength0' : 'bottlenecksOff');
			const meta = plans[l].zoneMeta;
			const concrete = !!(objectPools && objectPools.guards && meta);
			const g = engineGuard(scaledLinkGuard(strength, p), 1 + Math.round(p.monsterStrength || 0), rng, true,
				concrete ? zoneGuardPool(objectPools.guards, meta[z] && meta[z].spec) : undefined);
			if (!g) return endGuardSkip(plans[l].objects, x, y, l, 'strength0');
			const monster = OBJECT_TEMPLATES.randomMonster;
			const ends = otherEnds(l, x, y);
			// the approach tile whose ring covers the most of the approach first: from the middle one a guard
			// seals the gate or monolith, from an end tile the far side stays open (the engine's every gate and
			// monolith is sealed behind its guard; ours 0.28, tools/mapsight score 2026-10-01).
			// VMAPGEN_GUARD_COVER=0 keeps the approach order.
			const cells = approachCells(tpl, x, y, l, W, H, blocked);
			{ const b = guardTileBelow(tpl, x, y, l, W, H, blocked); if (b >= 0 && !cells.includes(b)) cells.push(b); }
			// not over a gold mine's front, which has its own guard (goldfront.js, S110)
			{ const clear = cells.filter(c => !GOLD.claimed(blocked, l * W * H + c)); if (clear.length < cells.length) { console.error(`[gen] level ${l}: the end at (${x},${y}) stands by a gold mine's front: ${clear.length} of its ${cells.length} guard tile(s) left`); cells.splice(0, cells.length, ...clear); } }
			// counted over every way in the mask allows, then the engine's lowest row and nearest column (stockGuardOrder)
			const ord = stockGuardOrder(tpl, x, y, W, H, cells.slice());
			if (process.env.VMAPGEN_GUARD_COVER !== '0') cells.sort(ord);
			// of the tiles that cover as much, one 3 or more from every other stack first (the guard spacing of 2026-10-08; on K's 36x36 the gate and
			// monolith guards stood beside the pile guards laid before them)
			// on a map far below its template's smallest size (under 30% of its tiles; K, 2026-10-08: "fewer guards and fewer piles is fine if absolutely
			// necessary"), an end whose every tile is within 2 of another stack is left to that stack: on a 36x36 the gate and monolith guards were 18 of
			// about 45 stacks and most of the crowding
			let crowdedOnly = false;
			const f = p.zonePlan && p.zonePlan.minTiles ? W * H * plans.length / p.zonePlan.minTiles : 1;
			{
				const mons = plans[l].objects.filter(o => (o.l || 0) === l && /^(monster|randomMonster)/.test(o.type));
				const tight = c => mons.some(m => Math.max(Math.abs(m.x - c % W), Math.abs(m.y - ((c / W) | 0))) <= 2);
				const unc = new Map(cells.map(c => [c, ord.uncovered(c)]));
				// far below the template's size a tile clear of other stacks comes before coverage
				if (f < 0.3) cells.sort((a, b) => ((tight(a) ? 1 : 0) - (tight(b) ? 1 : 0)) || (unc.get(a) - unc.get(b)) || ord(a, b));
				else cells.sort((a, b) => (unc.get(a) - unc.get(b)) || ((tight(a) ? 1 : 0) - (tight(b) ? 1 : 0)) || ord(a, b));
				if (f < 0.3 && cells.length && cells.every(tight)) crowdedOnly = true;
			}
			if (crowdedOnly) endGuardSkip(plans[l].objects, x, y, l, 'smallCut');
			if (crowdedOnly) { const sc = objectPools && (objectPools.__smallCut || (objectPools.__smallCut = { piles: 0, guards: 0, of: 0, f })); if (sc) sc.ends = (sc.ends || 0) + 1; return false; }
			// past every rule that leaves the end to another stack: the generator guards this end (the .zones.json linkEnds 'posted')
			endGuardPosted(plans[l].objects, x, y, l, { type: `randomMonsterLevel${g.level}`, options: { character: 'hostile', amount: scaledAmount(g.amount, p) }, guardCreature: concrete ? g.creature : undefined });
			// the last choice at Guards at portals On: a tile reserved only by a leftover that nothing holds any more (a road, a doorway's cells and a town's
			// forecourt still refuse): all four tiles before an end in a start zone were such, the town having moved off its first spot, and no guard fitted
			// (Nostalgia 144x144 two levels seed 2, the monolith at (140,138)). VMAPGEN_PORTAL_RESERVED_GUARD=0 off.
			const heldNow = c => !!(plans[l].roadCells && plans[l].roadCells.has(c))
					|| (plans[l].openings || []).some(o => (o.hole || []).includes(c) || (o.inner || []).includes(c))
					|| (towns || []).some(tw => (tw.l || 0) === l && (tw.gates || []).some(([tx, ty]) => Math.abs(tx - (c % W)) <= 2 && Math.abs(ty - ((c / W) | 0)) <= 2));
			const roadFit = (gx, gy) => portal && portalState === 1 && process.env.VMAPGEN_PORTAL_RESERVED_GUARD !== '0'
					&& blockingCells(monster, gx, gy).every(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && !(blocked[l * W * H + fy * W + fx] & OCCUPIED) && !heldNow(fy * W + fx));
			for (const clear of [true, false, 'road'])
				for (const c of cells) {
					const gx = c % W, gy = (c / W) | 0;
					if (clear === true && covers(ends, monster, gx, gy)) continue;
					if (clear === 'road' ? !roadFit(gx, gy) : !footprintFits(monster, gx, gy, l, W, H, blocked, true)) continue;
					const e = objectEntry(`randomMonsterLevel${g.level}`, gx, gy, l, monster, 'object',
						{ character: 'hostile', amount: scaledAmount(g.amount, p) });
					if (concrete) e.guardCreature = g.creature;
					endGuardTag(e, x, y, l);
					plans[l].objects.push(e);
					reserveCell(blocked, l, W, H, c);
					markApproach(monster, gx, gy, l, W, H, blocked);
					if (!clear && process.env.VMAPGEN_GATE_TRACE)
						console.error(`[gate] level ${l}: the guard at (${gx},${gy}) also covers another link's end`);
					// The rest of the way in closes: an approach tile the guard's ring does not reach takes a one-tile
					// obstacle, as the engine walls a guarded object's accessible ground but the guard's path. A monolith
					// with ways in on two sides stood open behind its guard (0.17 of ours, the engine's none, 2026-10-02).
					// VMAPGEN_END_SEAL=0 leaves them open.
					if (process.env.VMAPGEN_END_SEAL !== '0' && ringKeepsWay(tpl, x, y, gx, gy, l, W, H, blocked))
						for (const d of cells) {
							if (Math.abs(d % W - gx) <= 1 && Math.abs(((d / W) | 0) - gy) <= 1) continue;
							const why = r => { if (process.env.VMAPGEN_GATE_TRACE) console.error(`[gate] level ${l}: end at (${x},${y}) left open at (${d % W},${(d / W) | 0}): ${r}`); };
							if (blocked[l * W * H + d] & OCCUPIED) { why('occupied'); continue; }
							// reserved is fine when nothing holds it any more: a road laid early and pruned left its tiles
							// reserved; a road tile now, a doorway's cells or a town's forecourt still refuse
							if (blocked[l * W * H + d] & RESERVED) {
								const dx0 = d % W, dy0 = (d / W) | 0;
								const held = (plans[l].roadCells && plans[l].roadCells.has(d))
									|| (plans[l].openings || []).some(o => (o.hole || []).includes(d) || (o.inner || []).includes(d))
									|| (towns || []).some(tw => (tw.l || 0) === l && (tw.gates || []).some(([tx, ty]) => Math.abs(tx - dx0) <= 2 && Math.abs(ty - dy0) <= 2));
								if (held) { why('reserved'); continue; }
							}
							const terr = plans[l].biomeTerrain && plans[l].biomeTerrain[plans[l].zone[d]];
							const sg = terr && singleTemplate(terr, rng);
							if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1) { why('no one-tile art for ' + terr); continue; }
							if (!conn[l].accepts([d])) { why('would cut the level'); continue; }
							if (splitsRegion(d, W, H, (cr => c => !(blocked[l * W * H + c] & OCCUPIED) || cr.has(c))(crossable(plans[l].objects, l, W, H)))) { why('would cut a region off'); continue; }
							plans[l].objects.push(objectEntry(sg.type, d % W, (d / W) | 0, l, sg.tpl, sg.subtype || 'object'));
							footprintBlock(sg.tpl, d % W, (d / W) | 0, l, W, H, blocked);
							conn[l].refresh();
						}
					return true;
				}
			return false;
		};
		// every held surface site is given back first, a pair or not, so none
		// stays a blocked footprint with nothing on it
		const heldPair = new Map();
		for (const s of plans[0].gateSites || []) {
			const down = (plans[1].gateSitesHere || []).find(d => d.k === s.k && d.x === s.x && d.y === s.y);
			releaseGateGround(surfaceTpl, s.x, s.y, 0, W, H, blocked);
			if (down) {
				releaseGateGround(underTpl, s.x, s.y, 1, W, H, blocked);
				heldPair.set(s.k, s.y * W + s.x);
			}
		}
		if (heldPair.size || (plans[0].gateSites || []).length) { conn[0].refresh(); conn[1].refresh(); }
		const needPortal = [];
		// where each link's gate pairs stand, for Gates between levels (an extra pair keeps 10 tiles from the link's first)
		const gateAt = new Map();
		const placeGate = (c, extra) => {
			const lo = c.aRef.l === 0 ? c.aRef : c.bRef;
			const hi = c.aRef.l === 0 ? c.bRef : c.aRef;
			const cand = [];
			for (let i = 0; i < W * H; i++)
				if (plans[0].zone[i] === lo.i && plans[1].zone[i] === hi.i)
					cand.push(i);
			for (let i = cand.length - 1; i > 0; i--) {
				const j = (rng() * (i + 1)) | 0;
				[cand[i], cand[j]] = [cand[j], cand[i]];
			}
			// the pair held for this link goes first; with the engine's weighting, the common tiles farthest from both
			// levels' skeletons go first (above), the held pair among them
			const held = extra ? undefined : heldPair.get(p.zonePlan.connections.indexOf(c));
			if (lateFar) {
				const s0 = skeleton(0), s1 = skeleton(1);
				const r0 = rimDistance(plans[0].zone, W, H), r1 = rimDistance(plans[1].zone, W, H);
				if (held !== undefined && !cand.includes(held)) cand.push(held);
				const w = new Map(cand.map(c2 => [c2, (r0[c2] >= 3 && r1[c2] >= 3 ? 1e4 : 0) + farFrom(s0, c2) * farFrom(s1, c2)]));
				cand.sort((a, b) => w.get(b) - w.get(a));
				// the held site first all the same: roads were drawn to it before the fill (a gate moved elsewhere left its
				// road ending at nothing, seed 1 with the road spline layer)
				if (held !== undefined) { cand.splice(cand.indexOf(held), 1); cand.unshift(held); }
			} else if (held !== undefined) cand.unshift(held);
			// a site whose exit spot (the tile below its visit tile, where guardsOnExits stands its guard) is free on both levels first, as
			// the monolith sitings do (exitFree); the held site keeps its place, its roads are drawn (the Reviewer on 1905ca5: pw_044's gate
			// (29,25) over a town's body). VMAPGEN_END_BELOW=0 off.
			if (process.env.VMAPGEN_END_BELOW !== '0') {
				const dz0 = nearDoorstep(plans[0].objects, 0, W, H, blocked), dz1 = nearDoorstep(plans[1].objects, 1, W, H, blocked);
				const ok = c2 => exitFree(0, surfaceTpl, c2, dz0) && exitFree(1, underTpl, c2, dz1);
				// on a guarded link the guard's own tile too: stock places the gate and its guard as one (addGuard, then placeAndConnectObject on the
				// whole), so a gate whose guard cannot stand below is not put there (pw_018 on c9c161d: five gates' surface guards found no tile and the
				// link stood guarded on one level). The held site keeps first place only where its guards fit. VMAPGEN_GATE_GUARD_FIT=0 off.
				const mon = OBJECT_TEMPLATES.randomMonster, mv = visitableCells(mon, 0, 0)[0] || [0, 0];
				const guardFits = (l, t, c2) => { const v = visitableCells(t, c2 % W, (c2 / W) | 0)[0]; if (!v) return false; const ax = v[0] - mv[0], ay = v[1] + 1 - mv[1]; return ax >= 0 && ay >= 0 && ax < W && ay < H && footprintFits(mon, ax, ay, l, W, H, blocked, true); };
				const fitsBoth = c2 => !(Number(c.guard) > 0) || process.env.VMAPGEN_GATE_GUARD_FIT === '0' || (guardFits(0, surfaceTpl, c2) && guardFits(1, underTpl, c2));
				const first = held !== undefined && cand[0] === held && fitsBoth(held) ? cand.splice(0, 1) : [];
				const good = cand.filter(c2 => ok(c2) && fitsBoth(c2));
				const goodSet = new Set(good), ordered = first.concat(good, cand.filter(c2 => !goodSet.has(c2)));
				cand.length = 0;
				for (const c2 of ordered) cand.push(c2);
			}
			const reach = reachNow();
			let done = false;
			// a site that fails only the four-way rule (cornersOnly) is tried once more, last, when no other was taken
			let spareCell = -1, lastTry = false;
			// gates keep apart on a template too (K, 2026-11-12, S163: "these should almost never be this close"; the factory's gate_pairs.js found Headquarters
			// gate pairs within 20 tiles on 39 of 8 maps against stock's 11 of 6): the sites within 12 percent of the side of a gate or monolith end already
			// standing, on either level, come after the others; the held site keeps first place; nothing is refused, so no link loses its gate. VMAPGEN_GATE_APART=0 off.
			if (process.env.VMAPGEN_GATE_APART !== '0') {
				const gApart = Math.max(8, Math.round((W + H) / 2 * 0.12)), ends = [];
				for (const l of [0, 1]) for (const o of plans[l].objects) if ((o.l || 0) === l && /^(monolith|subterraneanGate)/.test(o.type)) ends.push([o.x, o.y]);
				const near = c2 => { const gx = c2 % W, gy = (c2 / W) | 0; return ends.some(([ex, ey]) => Math.max(Math.abs(ex - gx), Math.abs(ey - gy)) < gApart); };
				const keepFirst = held !== undefined && cand[0] === held ? cand.splice(0, 1) : [];
				const farC = cand.filter(c2 => !near(c2)), closeC = cand.filter(c2 => near(c2));
				cand.length = 0;
				cand.push(...keepFirst, ...farC, ...closeC);
			}
			for (let ci = 0; ci <= cand.length; ci++) {
				if (ci === cand.length) { if (done || spareCell < 0) break; lastTry = true; }
				const cell = lastTry ? spareCell : cand[ci];
				if (cell < 0) continue;
				const x = cell % W, y = (cell / W) | 0;
				if (extra && (gateAt.get(c) || []).some(([gx, gy]) => Math.max(Math.abs(gx - x), Math.abs(gy - y)) < 10)) continue;
				if (!footprintFits(surfaceTpl, x, y, 0, W, H, blocked)) continue;
				if (!footprintFits(underTpl, x, y, 1, W, H, blocked)) continue;
				if (!inZone(surfaceTpl, x, y, plans[0].zone, lo.i, W, H)
					|| !inZone(underTpl, x, y, plans[1].zone, hi.i, W, H)) continue;
				if (!entranceOpen(surfaceTpl, x, y, 0, W, H, blocked, reach[0]) || !straightFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0]) || takesLastFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0].objects)) continue;
				// the underground half is itself the way in, so its pocket
				// does not have to be reachable before the gate exists; on a
				// split level it does stand on its zone's own piece, or a gate
				// in a sealed chamber stranded its whole surface piece
				// (Coldshadow's Fantasy seed 7, zones 8 and 16, 2026-10-01)
				if (!entranceOpen(underTpl, x, y, 1, W, H, blocked, splitLevels(p) ? reach[1] : null) || !straightFront(underTpl, x, y, 1, W, H, blocked, plans[1]) || takesLastFront(underTpl, x, y, 1, W, H, blocked, plans[1].objects)) continue;
				const wallsS = blockingCells(surfaceTpl, x, y).map(([a, b]) => b * W + a);
				const wallsU = blockingCells(underTpl, x, y).map(([a, b]) => b * W + a);
				if (!lastTry && (cornersOnly(wallsS, 0, W, H, blocked) || cornersOnly(wallsU, 1, W, H, blocked))) { if (spareCell < 0) spareCell = cell; continue; }
				if (!conn[0].accepts(wallsS) || !conn[1].accepts(wallsU)) continue;
				if (!opensInto(0, surfaceTpl, x, y, lo.i) || !opensInto(1, underTpl, x, y, hi.i)) continue;
				// stock places a guarded gate and its guard as one (ObjectManager::addGuard on the object, then placeAndConnectObject on the whole):
				// on a guarded link a site is taken only where, with the gate down, its guard fits on the tile straight below on both levels; the
				// gate is tried there and taken back. With no such site the link gets no gate and becomes a monolith pair, as stock's ConnectionsPlacer
				// falls back to placeMonolithConnection (K's rule, 2026-10-24: pw_028's gates (29,27) and (34,10) had their surface guards find no
				// tile, the link guarded below only). VMAPGEN_GATE_GUARD_FIT=0 off.
				// and on the last-resort site too (pw_016's gate (42,25) and pw_061's (87,58) came from it with no guard)
				if (Number(c.guard) > 0 && Number(p.guardBottlenecks) !== 0 && process.env.VMAPGEN_GATE_GUARD_FIT !== '0'
					&& (!guardFitsBelow(surfaceTpl, x, y, 0, W, H, blocked) || !guardFitsBelow(underTpl, x, y, 1, W, H, blocked))) continue;
				const pairId = `gate_${x}_${y}`;
				for (const l of [0, 1]) {
					const tpl = l === 0 ? surfaceTpl : underTpl;
					const entry = objectEntry('subterraneanGate', x, y, l, tpl,
						STRUCTURE_SUBTYPE.subterraneanGate);
					entry.pairId = pairId;
					entry._linkRoad = c.road === true;
					plans[l].objects.push(entry);
					footprintBlock(tpl, x, y, l, W, H, blocked);
					markApproach(tpl, x, y, l, W, H, blocked);
					conn[l].refresh();
					// approach cells, not the anchor: this pocket becomes
					// reachable through the gate, wherever it sits
					(plans[l].entrances = plans[l].entrances || [])
						.push(...approachCells(tpl, x, y, l, W, H, blocked));
					// a link with a road has one to the gate on each level
					// (ConnectionsPlacer.cpp: placeObject(gate, ..., allowRoad))
					if (c.road === true)
						(plans[l].roadNodes = plans[l].roadNodes || []).push(approachCells(tpl, x, y, l, W, H, blocked));
					// the visitable cell itself is where the hero lands;
					// sweepStranded seeds standable ground from it
					(plans[l].arrivals = plans[l].arrivals || [])
						.push(...visitableCells(tpl, x, y)
							.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
							.map(([a, b]) => b * W + a));
				}
				guardEnd(0, surfaceTpl, x, y, lo.i, c.guard);
				guardEnd(1, underTpl, x, y, hi.i, c.guard);
				book.join(node(lo), node(hi));
				crossGates++;
				(gateAt.get(c) || gateAt.set(c, []).get(c)).push([x, y]);
				done = true;
				break;
			}
			return done;
		};
		for (const c of crossConns) if (!placeGate(c, false)) needPortal.push(c);
		// Gates between levels on a template (K, 2026-10-05: every lever acts on every template): 1x is the template's own gates, one pair a
		// link. Above it a share (r - 1) of the links that hold a gate pair gain a second pair in the same two zones, guarded like the link
		// (the engine adds no gate of its own; the gates of the map's own, below, stay out of a template). Below 1x the template keeps its gates:
		// a link it carries is never taken away. 2x is a second pair on every link.
		const gateRatio = Number.isFinite(Number(p.subterraneanGateRatio)) ? Number(p.subterraneanGateRatio) : 1;
		if (gateRatio > 1 && crossConns.length) {
			const gl = crossConns.filter(c => gateAt.has(c));
			for (let i = gl.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [gl[i], gl[j]] = [gl[j], gl[i]]; }
			let want = Math.round(gl.length * Math.min(1, gateRatio - 1)), extras = 0;
			for (const c of gl) { if (want <= 0) break; if (placeGate(c, true)) { want--; extras++; } }
			if (extras) console.error(`[gen] Gates between levels ${gateRatio}x: ${extras} link(s) gained a second gate pair`);
		}
		// The links no gate could carry become monolith pairs, a channel each
		// (portals.js): the ones still joining zones apart first, and once the
		// channels are all taken a link whose zones are joined another way is
		// left out.
		while (needPortal.length) {
			let at = needPortal.findIndex(k => !book.joined(node(k.aRef), node(k.bRef)));
			if (at < 0) at = 0;
			const c = needPortal.splice(at, 1)[0];
			const lo = c.aRef.l === 0 ? c.aRef : c.bRef;
			const hi = c.aRef.l === 0 ? c.bRef : c.aRef;
			let ch = book.next();
			if (!ch) {
				if (book.joined(node(lo), node(hi))) { crossLeftOut++; continue; }
				ch = book.shared();
			}
			const tpl = ch.tpl;
			const reach = reachNow();
			// same asymmetry as the gate: the surface monolith must be on
			// ground a hero can already walk to, the underground one just has
			// to stand on open carved floor, whatever pocket that is
			// a surface zone reached only through this link has no ground a hero walks to yet: any open cell of it then,
			// the monolith being its way in (K's 36x36 two levels, seed 2102980891: the idle start zone 3, 2026-10-04)
			let ca = zoneCell(0, lo.i, reach[0], tpl);
			if (ca < 0 && process.env.VMAPGEN_PORTAL_CARVE !== '0') ca = zoneCell(0, lo.i, null, tpl);
			// and a surface zone with no free cell at all makes room over its scenery (sceneryRoom): K's s2102980891, the
			// idle start zone 3, two towns in a crowded zone
			if (ca < 0 && process.env.VMAPGEN_PORTAL_CARVE !== '0') {
				const spot = sceneryRoom(plans[0], 0, W, H, blocked, tpl, z => z === lo.i, () => 0);
				if (spot) { clearScenery(plans[0], 0, W, H, blocked, spot); ca = spot.y * W + spot.x; }
			}
			let cb = zoneCell(1, hi.i, splitLevels(p) ? reach[1] : null, tpl);
			// an underground zone with no room for the monolith gets a room carved for it, beside its open floor and near
			// its centre: a small two-level Coldshadow's underground zones were almost all rock (zone 17: 6 open tiles),
			// neither a gate nor a monolith fitted, the starts' links down were lost, and the sweep emptied every zone past
			// the starts (K's 36x36 seed 2102980891, 2026-10-04). VMAPGEN_PORTAL_CARVE=0 off.
			if (ca >= 0 && cb < 0 && plans[1].openMask && process.env.VMAPGEN_PORTAL_CARVE !== '0') {
				const open = plans[1].openMask, zone1 = plans[1].zone, base1 = W * H;
				const held = new Set();
				for (const o of plans[1].objects) if ((o.l || 0) === 1 && o.template)
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) held.add(fy * W + fx);
				let sx = 0, sy = 0, n = 0;
				for (let i = 0; i < W * H; i++) if (zone1[i] === hi.i) { sx += i % W; sy += (i / W) | 0; n++; }
				if (n) {
					const cx = sx / n, cy = sy / n;
					let best = -1, bd = Infinity;
					for (let i = 0; i < W * H; i++) {
						if (zone1[i] !== hi.i || !open[i] || held.has(i)) continue;
						const d = (i % W - cx) ** 2 + (((i / W) | 0) - cy) ** 2;
						if (d < bd) { bd = d; best = i; }
					}
					if (best >= 0) {
						const bx = best % W, by = (best / W) | 0;
						for (let dy = -2; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
							const x = bx + dx, y = by + dy;
							if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2) continue;
							const c2 = y * W + x;
							if (zone1[c2] !== hi.i || held.has(c2)) continue;
							open[c2] = 1;
							blocked[base1 + c2] &= ~OCCUPIED;
						}
						cb = zoneCell(1, hi.i, splitLevels(p) ? reach[1] : null, tpl);
						if (cb >= 0) console.error(`[gen] cross-level link zone ${lo.i}<->${hi.i}: a room carved underground at (${bx},${by}) for its monolith`);
					}
				}
			}
			// and, as on the surface, any open cell of the underground zone when none a hero walks to yet fits: the monolith is its way in,
			// and the link was lost otherwise (the pairwise grid's pw_089, Coldshadow 144x144 two levels with split levels: zone 6 to 8,
			// the room carved off the reached floor, the surface zone 7 then reached by no one; it came up when start towns moved)
			if (ca >= 0 && cb < 0 && process.env.VMAPGEN_PORTAL_CARVE !== '0') cb = zoneCell(1, hi.i, null, tpl);
			// and when no end opens onto half the zone's floor (opensInto: every one of 99 fits did not on pw_089, the zone's floor in pockets),
			// the fit whose floor reaches farthest: the seal sweeps open the way to a monolith later, a link left out is never made
			if (ca >= 0 && cb < 0 && process.env.VMAPGEN_PORTAL_CARVE !== '0') {
				const zl = plans[1].zone, base1 = W * H;
				// a fit that keeps the level joined first (zoneCell's rule), then any
				const cg1 = process.env.VMAPGEN_END_JOINED !== '0' ? makeConnectivityGuard(blocked, 1, W, H) : null;
				let best = -1, bestN = 0, bestJoined = false;
				for (let i = 0; i < W * H; i++) {
					if (zl[i] !== hi.i) continue;
					const x = i % W, y = (i / W) | 0;
					if (!footprintFits(tpl, x, y, 1, W, H, blocked) || !inZone(tpl, x, y, zl, hi.i, W, H) || !entranceOpen(tpl, x, y, 1, W, H, blocked, null)) continue;
					const joined = !cg1 || cg1.accepts(blockingCells(tpl, x, y).map(([a2, b2]) => b2 * W + a2));
					if (bestJoined && !joined) continue;
					const own = new Set(blockingCells(tpl, x, y).map(([a2, b2]) => b2 * W + a2));
					const st = approachCells(tpl, x, y, 1, W, H, blocked).filter(c2 => zl[c2] === hi.i && !own.has(c2)), seen = new Set(st);
					while (st.length && seen.size < 400) {
						const c2 = st.pop(), qx = c2 % W, qy = (c2 / W) | 0;
						for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
							const nx = qx + dx, ny = qy + dy, m = ny * W + nx;
							if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(m) || own.has(m) || zl[m] !== hi.i || (blocked[base1 + m] & OCCUPIED)) continue;
							seen.add(m); st.push(m);
						}
					}
					if (seen.size > bestN || (joined && !bestJoined)) { bestN = seen.size; best = i; bestJoined = joined; }
				}
				if (best >= 0) { cb = best; console.error(`[gen] cross-level link zone ${lo.i}<->${hi.i}: no end opens onto half the underground zone's floor; the one reaching ${bestN} tiles taken`); }
			}
			if (ca < 0 || cb < 0) {
				console.error(`[gen] cross-level link zone ${lo.i}<->${hi.i}: `
					+ 'no gate, and the portal side '
					+ `${ca < 0 ? 'surface' : ''}${ca < 0 && cb < 0 ? '+' : ''}`
					+ `${cb < 0 ? 'underground' : ''} found no open cell`);
				continue;
			}
			book.take(ch);
			book.join(node(lo), node(hi));
			const subtype = ch.subtype;
			const ax = ca % W, ay = (ca / W) | 0, bx = cb % W, by = (cb / W) | 0;
			const pairId = `portal_${subtype}`;
			const e0 = monolithEntry(ax, ay, 0, ch);
			const e1 = monolithEntry(bx, by, 1, ch);
			e0.pairId = e1.pairId = pairId;
			e0._linkRoad = e1._linkRoad = c.road === true;
			plans[0].objects.push(e0);
			plans[1].objects.push(e1);
			footprintBlock(tpl, ax, ay, 0, W, H, blocked);
			footprintBlock(tpl, bx, by, 1, W, H, blocked);
			markApproach(tpl, ax, ay, 0, W, H, blocked);
			markApproach(tpl, bx, by, 1, W, H, blocked);
			guardEnd(0, tpl, ax, ay, lo.i, c.guard, true);
			guardEnd(1, tpl, bx, by, hi.i, c.guard, true);
			// the underground end is an entrance in its own right: the hero
			// teleports in, so whatever pocket it sits in is played space
			(plans[1].entrances = plans[1].entrances || [])
				.push(...approachCells(tpl, bx, by, 1, W, H, blocked));
			(plans[1].arrivals = plans[1].arrivals || [])
				.push(...visitableCells(tpl, bx, by)
					.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
					.map(([a, b]) => b * W + a));
			// a link with a road has one to each monolith, as a gate's has
			if (c.road === true) {
				(plans[0].roadNodes = plans[0].roadNodes || []).push(approachCells(tpl, ax, ay, 0, W, H, blocked));
				(plans[1].roadNodes = plans[1].roadNodes || []).push(approachCells(tpl, bx, by, 1, W, H, blocked));
			}
			crossPortals++;
		}
		if (crossConns.length)
			console.error(`[gen] ${crossConns.length} cross-level template `
				+ `link(s): ${crossGates} gate pair(s), ${crossPortals} portal pair(s)`
				+ (crossLeftOut ? `, ${crossLeftOut} left out (the monolith channels all taken, their zones joined another way)` : ''));
		// Gates of the map's own, anywhere both levels fit: the free layout's
		// way between the levels, and a template's when none of its own links
		// could be placed. A template whose links stand gets no more: the
		// engine adds none, and these unguarded ones were free passages
		// between zones the template keeps apart.
		let placed = 0, cursor = 0;
		// Gates keep apart (K, 2026-11-12, S163: "two subterranean gates right next to each other on two layers, with nothing blocking travel
		// from one directly to another on both levels at once ... these should almost never be this close, and when they are, they should be
		// accessible to one another only on one layer"). The free layout's gates stood on the first random cell that fit: 2 tiles apart in one
		// zone on K's 72x72 seed 659887289. A cell is tried three ways in turn: no gate or monolith end within `apart` tiles on either level;
		// then a closer cell only where its zone differs from that end's zone on one level at least (a wall and a doorway part them there)
		// and never within 3 tiles; then any cell, so no pair is lost. VMAPGEN_GATE_APART=0 off.
		const apart = process.env.VMAPGEN_GATE_APART === '0' ? 0 : Math.max(8, Math.round((W + H) / 2 * 0.12));
		const gateEnds = [];
		for (const l of [0, 1]) for (const o of plans[l].objects) if ((o.l || 0) === l && /^(monolith|subterraneanGate)/.test(o.type)) gateEnds.push([o.x, o.y, l, o.type === 'subterraneanGate']);
		const scan = [];
		for (const mode of apart ? [0, 1, 2] : [2]) for (const c of order) scan.push([mode, c]);
		for (let i = 0; i < (crossGates + crossPortals ? 0 : gateCount); i++) {
			// below the surface the largest region unless a start actually lies
			// there (mainComponent's own hasStart preference), matching the
			// surface side now that starts can be underground too (2026-09-27's
			// own undergroundStarts feature) - an empty list here always picked
			// the biggest region with no regard for which one held a start, so a
			// smaller start zone elsewhere could go ungated entirely (2026-09-29,
			// a free-layout underground start left with no way out at all).
			const reach = [0, 1].map(l => mainComponent(W, H, l, blocked, startsOn(l)));
			let done = false;
			for (; cursor < scan.length && !done; cursor++) {
				const [mode, c] = scan[cursor];
				const x = c % W, y = (c / W) | 0;
				if (mode < 2) {
					let tooClose = false;
					for (const [ex, ey, el, isGate] of gateEnds) {
						const d = Math.max(Math.abs(ex - x), Math.abs(ey - y));
						if (d >= apart) continue;
						// a gate stands on both levels, a monolith end on one: mode 1 lets it be near only where the zones differ on a level
						const levels = isGate ? [0, 1] : [el];
						if (mode === 0 || d < 3 || levels.every(l => plans[l].zone[ey * W + ex] === plans[l].zone[c])) { tooClose = true; break; }
					}
					if (tooClose) continue;
				}
				// never inside a start's zone, on either level: these gates carry no
				// guard, and one there was a way out of the start past its guarded
				// doorways, into another start's ground (free layout, 72x72 s4)
				if ([0, 1].some(l => plans[l].classes && plans[l].classes[plans[l].zone[c]] === BIOME_CLASS.PLAYER)) continue;
				// a gate pair must fit and be usable on BOTH levels, else neither
				// half is placed: one lone gate is a channel with no other end
				if (!footprintFits(surfaceTpl, x, y, 0, W, H, blocked)) continue;
				if (!footprintFits(underTpl, x, y, 1, W, H, blocked)) continue;
				if (!entranceOpen(surfaceTpl, x, y, 0, W, H, blocked, reach[0]) || !straightFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0]) || takesLastFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0].objects)) continue;
				if (!entranceOpen(underTpl, x, y, 1, W, H, blocked, reach[1]) || !straightFront(underTpl, x, y, 1, W, H, blocked, plans[1]) || takesLastFront(underTpl, x, y, 1, W, H, blocked, plans[1].objects)) continue;
				const wallsS = blockingCells(surfaceTpl, x, y).map(([a, b]) => b * W + a);
				const wallsU = blockingCells(underTpl, x, y).map(([a, b]) => b * W + a);
				if (cornersOnly(wallsS, 0, W, H, blocked) || cornersOnly(wallsU, 1, W, H, blocked)) continue;
				if (!conn[0].accepts(wallsS)) continue;
				if (!conn[1].accepts(wallsU)) continue;
				const pairId = `gate_${x}_${y}`;
				for (const l of [0, 1]) {
					const tpl = l === 0 ? surfaceTpl : underTpl;
					const entry = objectEntry('subterraneanGate', x, y, l, tpl,
						STRUCTURE_SUBTYPE.subterraneanGate);
					entry.pairId = pairId;
					plans[l].objects.push(entry);
					footprintBlock(tpl, x, y, l, W, H, blocked);
					markApproach(tpl, x, y, l, W, H, blocked);
					conn[l].refresh();
					// the underground's only way in, and therefore what
					// "reachable" has to mean down there
					(plans[l].entrances = plans[l].entrances || [])
						.push(...approachCells(tpl, x, y, l, W, H, blocked));
					(plans[l].arrivals = plans[l].arrivals || [])
						.push(...visitableCells(tpl, x, y)
							.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
							.map(([a, b]) => b * W + a));
				}
				placed++;
				gateEnds.push([x, y, 0, true], [x, y, 1, true]);
				done = true;
			}
			if (!done) break;
		}
		// No gate fit: a gate needs its twelve-cell footprint free at the same
		// x,y on both levels, which a crowded small map with water can refuse
		// everywhere (fuzz seed 41 case 12: 72x72, seven players, 7SB0c,
		// water, the whole underground unreachable). A monolith pair needs
		// neither, so pairs of them carry the traffic instead: the surface
		// end on ground a hero can walk to, the underground end in the
		// cave's largest open region.
		let standIns = 0;
		if (!placed && !crossPortals && !crossGates) {
			// a free exit spot before the 12-tile spacing: then free exit spots 6 tiles apart, before a spot with none (1905ca5's grid:
			// pw_080's fifth stand-in pair, 8 starts on 36x36, had every free-exit site within 12 tiles of another stand-in end, and its
			// surface end went on the map's bottom row). VMAPGEN_STANDIN_EXIT=0: the 12 tiles only.
			const spot = (l, reach, used, tpl) => {
				const list = byExit(l, tpl, order), dz = nearDoorstep(plans[l].objects, l, W, H, blocked);
				const passes = process.env.VMAPGEN_STANDIN_EXIT === '0' || process.env.VMAPGEN_END_BELOW === '0' ? [[false, 12]] : [[true, 12], [true, 6], [false, 12]];
				for (const [needFree, apart] of passes)
				for (const c of list) {
					const x = c % W, y = (c / W) | 0;
					if (needFree && !exitFree(l, tpl, c, dz)) break;
					if (used.some(u => Math.abs(u % W - x) + Math.abs(((u / W) | 0) - y) < apart)) continue;
					if (!footprintFits(tpl, x, y, l, W, H, blocked)) continue;
					if (!entranceOpen(tpl, x, y, l, W, H, blocked, reach)) continue;
					if (!conn[l].accepts(blockingCells(tpl, x, y).map(([a, b]) => b * W + a))) continue;
					return c;
				}
				return -1;
			};
			const usedUp = [], usedDown = [];
			for (let i = 0; i < gateCount; i++) {
				const reach = reachNow();
				// the only way down: a channel of its own, or the least-used one
				const ch = book.next() || book.shared();
				const tpl = ch.tpl;
				const ca = spot(0, reach[0], usedUp, tpl), cb = spot(1, reach[1], usedDown, tpl);
				if (ca < 0 || cb < 0) break;
				usedUp.push(ca); usedDown.push(cb);
				book.take(ch);
				const subtype = ch.subtype;
				const pairId = `portal_${subtype}`;
				const ends = [[ca % W, (ca / W) | 0], [cb % W, (cb / W) | 0]];
				ends.forEach(([x, y], l) => {
					const e = monolithEntry(x, y, l, ch);
					e.pairId = pairId;
					plans[l].objects.push(e);
					footprintBlock(tpl, x, y, l, W, H, blocked);
					markApproach(tpl, x, y, l, W, H, blocked);
					conn[l].refresh();
				});
				// an extra pair (no template link): guarded only under Guards at portals On
				guardEnd(0, tpl, ca % W, (ca / W) | 0, plans[0].zone[ca], 0, true);
				guardEnd(1, tpl, cb % W, (cb / W) | 0, plans[1].zone[cb], 0, true);
				const [bx, by] = ends[1];
				(plans[1].entrances = plans[1].entrances || [])
					.push(...approachCells(tpl, bx, by, 1, W, H, blocked));
				(plans[1].arrivals = plans[1].arrivals || [])
					.push(...visitableCells(tpl, bx, by)
						.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H)
						.map(([a, b]) => b * W + a));
				standIns++;
			}
		}
		// a template's own links, when any stand, are the way down (the random
		// gates above only run without them)
		if (!placed && !crossPortals && !crossGates && standIns)
			console.error(`[gen] no subterranean gate fit both levels; ${standIns} `
				+ 'monolith pair(s) link the surface and the underground instead');
		else if (!placed && !crossPortals && !crossGates)
			console.error('[gen] no subterranean gate could be placed: the '
				+ 'underground level is unreachable and everything on it is wasted');
		else if (!placed && !crossGates)
			console.error('[gen] no gate pair fit both levels without sealing '
				+ `a corridor; the ${crossPortals} portal pair(s) carry the `
				+ 'cross-level traffic');
		else
			console.error(`[gen] ${placed} subterranean gate pair(s) placed`);

			// The loop above reaches one underground region: mainComponent returns a
			// single region, so with two underground starts in two separate
			// components every gate lands in whichever wins the hasStart/size
			// tie-break, and a start whose own ground meets no gate is shut in
			// (free layout 4p 72x72 seed 1, 2026-09-29: "tan home 200, gate none",
			// 213 of 5184 tiles reachable). Find those starts by flooding from the
			// gates' own approach cells alone, then give each one guarded way out.
			// That way out cannot keep the loop's rule of never standing inside a
			// start's zone, since a shut-in start's ground may be nothing but its
			// own zone. It is guarded at both ends, so it is no free passage past
			// the start's doorways, and its far end never lands in another start's
			// zone. (A first version tested the start's own cell, which its town
			// blocks, so it patched every underground start and left unguarded
			// gates standing in start zones; caught the same day.)
			const ugStarts = startsOn(1);
			const beside = (s, reached) => {
				for (let dy = -3; dy <= 3; dy++)
					for (let dx = -3; dx <= 3; dx++) {
						const x = s.x + dx, y = s.y + dy;
						if (x >= 0 && y >= 0 && x < W && y < H && reached[y * W + x]) return true;
					}
				return false;
			};
			const startZone = (l, c) => plans[l].classes && plans[l].classes[plans[l].zone[c]] === BIOME_CLASS.PLAYER;
			// a pile value, so it clears engineGuard's 2000 minimum strength at every monster
			// strength setting (3500 gave none at Normal); startFairness evens it with the
			// other starts' ways out afterwards
			const SHUT_IN_GUARD = 7000;
			// a gate, else a monolith pair, into zone zi below (within: only these tiles of it), guarded at both ends when `guard` is set; true when one stands
			const giveWayIn = (who, zi, guard, reached, within = null) => {
				const reachSurface = splitLevels(p) ? zonePieces(W, H, 0, blocked, plans[0].zone, startsOn(0))
					: mainComponent(W, H, 0, blocked, startsOn(0));
				const zoneCells = [];
				let zx = 0, zy = 0;
				for (let i = 0; i < W * H; i++)
					if (plans[1].zone[i] === zi && (!within || within.has(i))) { zoneCells.push(i); zx += i % W; zy += (i / W) | 0; }
				if (!zoneCells.length) return false;
				zx = zx / zoneCells.length | 0; zy = zy / zoneCells.length | 0;
				zoneCells.sort((a, b) => ((a % W - zx) ** 2 + (((a / W) | 0) - zy) ** 2)
					- ((b % W - zx) ** 2 + (((b / W) | 0) - zy) ** 2));
				const wallsOf = (tpl, x, y) => blockingCells(tpl, x, y).map(([a, b]) => b * W + a);
				// a gate first (the same x,y on both levels): a cell of the start's own
				// zone, nearest its centre, whose surface half is not in a start's zone
				let gate = -1;
				for (const c of zoneCells) {
					const x = c % W, y = (c / W) | 0;
					if (startZone(0, c)) continue;
					if (!footprintFits(underTpl, x, y, 1, W, H, blocked)
						|| !footprintFits(surfaceTpl, x, y, 0, W, H, blocked)) continue;
					if (!inZone(underTpl, x, y, plans[1].zone, zi, W, H)) continue;
					if (!entranceOpen(underTpl, x, y, 1, W, H, blocked, null)
						|| !entranceOpen(surfaceTpl, x, y, 0, W, H, blocked, reachSurface)
						|| !straightFront(underTpl, x, y, 1, W, H, blocked, plans[1]) || !straightFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0])
						|| takesLastFront(underTpl, x, y, 1, W, H, blocked, plans[1].objects) || takesLastFront(surfaceTpl, x, y, 0, W, H, blocked, plans[0].objects)) continue;
					if (!conn[0].accepts(wallsOf(surfaceTpl, x, y)) || !conn[1].accepts(wallsOf(underTpl, x, y))) continue;
					gate = c; break;
				}
				if (gate >= 0) {
					const bx = gate % W, by = (gate / W) | 0;
					const pairId = `gate_${bx}_${by}`;
					for (const l of [0, 1]) {
						const tpl = l === 0 ? surfaceTpl : underTpl;
						const entry = objectEntry('subterraneanGate', bx, by, l, tpl, STRUCTURE_SUBTYPE.subterraneanGate);
						entry.pairId = pairId;
						plans[l].objects.push(entry);
						footprintBlock(tpl, bx, by, l, W, H, blocked);
						markApproach(tpl, bx, by, l, W, H, blocked);
						conn[l].refresh();
						(plans[l].entrances = plans[l].entrances || []).push(...approachCells(tpl, bx, by, l, W, H, blocked));
						(plans[l].arrivals = plans[l].arrivals || []).push(...visitableCells(tpl, bx, by)
							.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H).map(([a, b]) => b * W + a));
					}
					const g1 = guardEnd(1, underTpl, bx, by, zi, guard);
					const g0 = guardEnd(0, surfaceTpl, bx, by, plans[0].zone[gate], guard);
					console.error(`[gen] ${who} met no way in; gave it a gate at (${bx},${by}), `
						+ `guarded ${g1 && g0 ? 'at both ends' : g1 || g0 ? 'at one end' : 'NOWHERE (no guard cell fit)'}`);
					return true;
				}
				// no x,y that suits both levels: a monolith pair needs no match
				const ch = book.next() || book.shared();
				const uCell = zoneCells.find(c => {
					const x = c % W, y = (c / W) | 0;
					return footprintFits(ch.tpl, x, y, 1, W, H, blocked) && inZone(ch.tpl, x, y, plans[1].zone, zi, W, H)
						&& entranceOpen(ch.tpl, x, y, 1, W, H, blocked, null)
						&& conn[1].accepts(wallsOf(ch.tpl, x, y));
				});
				let sCell = -1;
				for (const c of byExit(0, ch.tpl, order)) {
					const x = c % W, y = (c / W) | 0;
					if (startZone(0, c)) continue;
					if (!footprintFits(ch.tpl, x, y, 0, W, H, blocked)) continue;
					if (!entranceOpen(ch.tpl, x, y, 0, W, H, blocked, reachSurface)) continue;
					if (!conn[0].accepts(wallsOf(ch.tpl, x, y))) continue;
					sCell = c; break;
				}
				// no surface end: the far end below, on ground the level's gates and links already reach, in no start's zone and not the start's own
				// (pw_079_108p6ut, Coldshadow 108 with water: five of six starts underground and the one on the surface on an island that is all its
				// start zone, so no surface cell outside a start zone was in its reach and blue and tan shipped shut in). VMAPGEN_SHUTIN_BELOW=0 off
				let sLevel = 0;
				if (sCell < 0 && uCell !== undefined && process.env.VMAPGEN_SHUTIN_BELOW !== '0') {
					const ux = uCell % W, uy = (uCell / W) | 0;
					for (const c of byExit(1, ch.tpl, order)) {
						const x = c % W, y = (c / W) | 0;
						if (!reached[c] || startZone(1, c) || plans[1].zone[c] === zi || Math.max(Math.abs(x - ux), Math.abs(y - uy)) < 4) continue;
						if (!footprintFits(ch.tpl, x, y, 1, W, H, blocked)) continue;
						if (!entranceOpen(ch.tpl, x, y, 1, W, H, blocked, reached)) continue;
						if (!conn[1].accepts(wallsOf(ch.tpl, x, y))) continue;
						sCell = c; sLevel = 1; break;
					}
				}
				if (uCell === undefined || sCell < 0) {
					console.error(`[gen] ${who} met no way in, and no gate or monolith `
						+ 'site could be found there; a later pass has to join it');
					return false;
				}
				book.take(ch);
				const pairId = `portal_${ch.subtype}`;
				const ends = [[sCell % W, (sCell / W) | 0], [uCell % W, (uCell / W) | 0]];
				const endLevels = [sLevel, 1];
				ends.forEach(([x, y], k) => {
					const l = endLevels[k];
					const e = monolithEntry(x, y, l, ch);
					e.pairId = pairId;
					plans[l].objects.push(e);
					footprintBlock(ch.tpl, x, y, l, W, H, blocked);
					markApproach(ch.tpl, x, y, l, W, H, blocked);
					conn[l].refresh();
				});
				const [ubx, uby] = ends[1];
				(plans[1].entrances = plans[1].entrances || []).push(...approachCells(ch.tpl, ubx, uby, 1, W, H, blocked));
				(plans[1].arrivals = plans[1].arrivals || []).push(...visitableCells(ch.tpl, ubx, uby)
					.filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H).map(([a, b]) => b * W + a));
				const g1 = guardEnd(1, ch.tpl, ubx, uby, zi, guard, true);
				const g0 = guardEnd(sLevel, ch.tpl, ends[0][0], ends[0][1], plans[sLevel].zone[sCell], guard, true);
				console.error(`[gen] ${who} met no way in; gave it a monolith pair${sLevel ? ' to reached ground on its own level' : ''}, `
					+ `guarded ${g1 && g0 ? 'at both ends' : g1 || g0 ? 'at one end' : 'NOWHERE (no guard cell fit)'}`);
				return true;
			};
			let patched = 0;
			for (const s of ugStarts) {
				// and on through the level's own portal pairs (a template link with no shared border below)
				const reached = followLinks(reachableUnion(W, H, 1, blocked, plans[1].entrances || []), plans[1].links,
					W, H, c => !!(blocked[W * H + c] & OCCUPIED));
				if (beside(s, reached)) continue;   // its ground already meets a way in
				if (giveWayIn(`${s.color}'s underground start`, plans[1].zone[s.y * W + s.x], SHUT_IN_GUARD, reached)) patched++;
			}
			if (patched)
				console.error(`[gen] ${patched} shut-in underground start(s) given a guarded way out after the gate loop missed them`);
			// Every separate part of the cave that holds a town, or the core of a zone, has a way in too. The gates above all go to the one region mainComponent picks, the start's: with rock between it and the rest five
			// portal pairs came out on the start's side, and the sweep threw away the other half of the cave, 317 objects and two neutral towns (Classic 72x72, two levels, two players, 2026-12-25). Stacks and loot are
			// walked through here, so a part behind a guarded doorway is no separate one.
			const softAt = new Set((plans[1].guards || []).filter(g => g && g.cell >= 0).map(g => g.cell));
			for (const o of plans[1].objects) if ((o.l || 0) === 1 && o.template && o.template.mask && REMOVABLE_TYPES.has(o.type)) for (const [a, b] of visitableCells(o.template, o.x, o.y)) if (a >= 0 && b >= 0 && a < W && b < H) softAt.add(b * W + a);
			const shutBelow = c => !(plans[1].zone[c] >= 0) || (plans[1].openMask && !plans[1].openMask[c]) || (!!(blocked[W * H + c] & OCCUPIED) && !softAt.has(c));
			const CORE = 40;
			for (let round = 0, given = 0; round < 6; round++) {
				const from = [...(plans[1].entrances || [])];
				for (const st of ugStarts) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const x = st.x + dx, y = st.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) from.push(y * W + x); }
				const flood = q0 => { const seen = new Uint8Array(W * H), q = []; for (const c of q0) if (!seen[c] && !shutBelow(c)) { seen[c] = 1; q.push(c); } for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && !seen[v * W + u] && !shutBelow(v * W + u)) { seen[v * W + u] = 1; q.push(v * W + u); } } } return { seen, q }; };
				const reached = followLinks(flood(from).seen, plans[1].links, W, H, shutBelow);
				const done = Uint8Array.from(reached), parts = [], whole = new Map();
				for (let c = 0; c < W * H; c++) if (!shutBelow(c)) { const z = plans[1].zone[c]; whole.set(z, (whole.get(z) || 0) + 1); }
				for (let c = 0; c < W * H; c++) if (!done[c] && !shutBelow(c)) {
					const part = flood([c]).q, byZone = new Map(); for (const t of part) { done[t] = 1; const z = plans[1].zone[t]; if (!startZone(1, t)) byZone.set(z, (byZone.get(z) || 0) + 1); }
					const own = new Set(part), town = plans[1].objects.some(o => (o.l || 0) === 1 && o.template && /^(town|randomTown)$/.test(o.type) && visitableCells(o.template, o.x, o.y).some(([a, b]) => allowedDirs(o.template).some(([dx, dy]) => own.has((b + dy) * W + a + dx))));
					const best = [...byZone].sort((a, b) => b[1] - a[1])[0];
					if (best && (town || [...byZone].some(([z, n]) => n >= CORE && n * 2 > whole.get(z)))) parts.push({ own, zi: best[0], n: part.length, town });
				}
				const part = parts.sort((a, b) => b.n - a.n)[0];
				if (!part || !giveWayIn(`a part of the cave (${part.n} tiles${part.town ? ', with a town' : ''})`, part.zi, 0, reached, part.own)) break;
				if (++given === 6) break;
			}

	}

	// The roads went down in planLevel, before the walls and ridges. The gates
	// and monoliths of links with a road that landed here rather than on a
	// held site join them now, over whatever ground is left (roadplan.js).
	const roadsFirst = process.env.VMAPGEN_ROADS !== 'late';
	if (roadsFirst)
		for (let l = 0; l < levels; l++) {
			if (!(plans[l].roadNodes || []).length) continue;
			const r = planRoads({ plan: { zone: plans[l].zone, openings: [], roadCells: plans[l].roadCells,
				roadNodes: plans[l].roadNodes, p: plans[l].p, openMask: plans[l].openMask }, towns: [],
				W, H, blocked, l, approach: t => roadApproach(t, W, H, blocked, l) });
			(plans[l].roadFailed = plans[l].roadFailed || []).push(...r.failedNodes);
			(plans[l].roadEdges = plans[l].roadEdges || []).push(...(r.edges || []));
			if (r.cells)
				console.error(`[gen] level ${l}: gates and monoliths placed late joined the roads, `
					+ `${r.cells} cells in ${r.zones} zone(s)`
					+ (r.failed ? `, ${r.failed} node(s) no road reached` : ''));
		}
	// the engine's free paths between each zone's links (holdFreePaths), on a
	// template map, where the fill keeps its guards off them
	if (p.zonePlan)
		for (let l = 0; l < levels; l++) {
			const held = holdFreePaths(plans[l], l, W, H, blocked);
			if (held) console.error(`[gen] level ${l}: ${held} cell(s) held clear between each zone's links`);
		}

	// A zone's pieces cut apart by the structural walls (interior ridges, rim rows) are joined before the content goes in, so the fill reaches
	// them: the fill puts content only on ground a hero reaches from the zone's ways in, and a plain walled off then and opened by the join
	// after the fill stayed bare (template maps only: the free layout's fill and its start balance were measured without it; K 10-05 21:45, "0 loot ... or a lot less than their neighbours": zone 21 of seed 7 at his water settings,
	// 264 of 1160 open tiles left out of the fill, a 24x18 plain with no pile on it). The late join stays as it was. VMAPGEN_JOIN_EARLY=0 off.
	if (p.zonePlan && process.env.VMAPGEN_JOIN_EARLY !== '0' && process.env.VMAPGEN_JOIN_WAYS !== '0')
		for (let l = 0; l < levels; l++) {
			const r = joinZoneWaysIn(plans[l], l, W, H, blocked, { early: true });
			if (r.joined) console.error(`[gen] level ${l}: before the fill, pieces of zones joined: ${r.joined} (${r.rock} rock tile(s) carved, ${r.cleared} scenery piece(s) cleared)`);
		}
	// Every road tile nothing stands on is held clear again before the fill: the gate pass gave back the ground it held, road tiles
	// included, and the fill set a Grandmaster's Hall on such a road (0.3.20 grid pw_075, L1 (26,25); Opus Map Vision's scan of 2026-10-31,
	// buildings on roads, ours 10 to stock 0). Keeping them reserved through the gate pass instead cost 22 gate pairs on 18 grid maps (the
	// guard tile below a gate is often its road; the Reviewer, pass 27). VMAPGEN_RESERVE_ROADS=0 skips it.
	if (process.env.VMAPGEN_RESERVE_ROADS !== '0')
		for (let l = 0; l < levels; l++) {
			const R = plans[l].roadCells;
			if (!R) continue;
			let n = 0;
			for (const c of R) if (!(blocked[l * W * H + c] & (OCCUPIED | RESERVED))) { blocked[l * W * H + c] |= RESERVED; n++; }
			if (n && process.env.VMAPGEN_ROAD_TRACE) console.error(`[gen] level ${l}: road tiles held clear again before the fill: ${n}`);
		}
	// Content fill runs last, after the gates have claimed their ground.
	phase('resources');
	// the fill keeps a straight way out of every town, gate and monolith entrance placed so far (content.js protectFronts)
	plans.forEach((plan, i) => { const n = openDoorFronts(plan, i, W, H, blocked); if (n) console.error(`[gen] level ${i}: ${n} town, gate or monolith front(s) cleared of scenery`); });
	plans.forEach((plan, i) => protectFronts(blocked, i, W, H, plan.objects));
	// the objects with a limit a map are dealt to the template's zones of every level before the first is filled (piles.js shareLimits; S052), by a stream of their own
	if (objectPools && objectPools.pileCommon) {
		const of = plans.flatMap(pl => (pl.zoneMeta || []).map((m, z) => ({ m, terrain: pl.biomeTerrain && pl.biomeTerrain[z] }))).filter(q => q.m && q.m.spec);
		const name = id => ((objectPools.terrainNames && objectPools.terrainNames.get(id)) || {}).name || null;
		require('../rmg/piles').shareLimits(objectPools.pileCommon, of.map(q => ({ terrain: name(q.terrain), maxValue: (q.m.spec.treasure || []).reduce((a, b) => Math.max(a, b.max || 0), 0) })), xorshift((((params.seed || 1) ^ 0x4c1d) >>> 0) || 1)).forEach((d, i) => { of[i].m.limits = d; });
	}
	plans.forEach((plan, i) => { if (i > 0) phase('resourcesBelow'); fillLevel(plan, W, H, blocked); });
	if (process.env.VMAPGEN_RING_TRACE) console.error('[ringpass] after fill ' + plans.map(pl => pl.objects.filter(o => o.__ring).length).join('/'));

	// Roads go in after the fill, so they route around what is actually there.
	// A roaded biome opening on its own is two or three cells of road surface
	// leading nowhere; a network between the towns is what a real map has, and
	// cobblestone at 50 movement against 100 for open ground is worth real
	// distance per day to whoever walks it.
	for (let l = 0; l < levels; l++) {
		const here = towns.filter(t => (t.l || 0) === l && t.gates);
		// A one-player map with no neutral town has a single town, and a
		// network of one town is no network: those maps came out with no road
		// at all. Fall back to running the road from the town to the mines,
		// which is where its owner will be walking anyway.
		if (here.length === 1) {
			const mines = plans[l].objects
				.filter(o => o.type === 'mine' && (o.l || 0) === l)
				.map(o => ({ x: o.x, y: o.y, l,
					gates: visitableCells(o.template, o.x, o.y) }))
				.sort((a, b) => {
					const t = here[0];
					return (a.x - t.x) ** 2 + (a.y - t.y) ** 2
						- ((b.x - t.x) ** 2 + (b.y - t.y) ** 2);
				})
				.slice(0, 4);
			here.push(...mines);
		}
		const before = plans[l].roadCells.size;
		// (Build Road Network Off does not reach the plan: the road type is 'none' and the plan is On's)
		// With roads first, a template's roads are the engine's alone: towns
		// joined through the links that carry a road (CRoadRandomizer), and a
		// link without one, or a portal, leaves the towns it parts unjoined by
		// road, as in the engine. Routing them together after the fill is what
		// ran roads round objects and along the map's edge. The free layout's
		// towns were linked first where its passages allow (planLevel); a start
		// whose only passage leads into a dead end, or out by portal, would be
		// left with no road at all, so its town net still runs, riding the roads
		// already laid. A lone town still gets its road to the mines here.
		const templateRoads = roadsFirst && (plans[l].zoneMeta || []).some(m => m && m.spec);
		// a town the fill put somewhere other than its held spot (refused there) has no road yet: it joins its zone's roads
		// like any node missed before the fill (K's castle with no road, 2026-10-02)
		if (roadsFirst && process.env.VMAPGEN_ROAD_SPLINES !== '0')
			for (const o of plans[l].objects) {
				if ((o.l || 0) !== l || !o.template || !/^(town|randomTown)$/.test(o.type)) continue;
				const app = [];
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) app.push(y * W + x); }
				if (!app.length || app.some(c => plans[l].roadCells.has(c))) continue;
				(plans[l].roadFailed = plans[l].roadFailed || []).push({ z: plans[l].zone[app[0]], cells: app });
			}
		// a node missed before the fill is joined only if something was built there (a moved town leaves its held spot empty)
		plans[l].roadDoors = (plans[l].roadFailed || []).filter(f => f.door);
		if (roadsFirst && process.env.VMAPGEN_ROAD_SPLINES !== '0' && plans[l].roadFailed) {
			const built = new Set();
			for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && /^(town$|randomTown$|subterraneanGate|monolith|mine$)/.test(o.type))
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) built.add((vy + dy) * W + vx + dx);
			plans[l].roadFailed = plans[l].roadFailed.filter(f => f.cells.some(c => built.has(c)));
		}
		const added = (roadsFirst ? joinFailed(plans[l].roadFailed, plans[l].roadCells, plans[l].zone, W, H, blocked, l) : 0)
			+ ((templateRoads && towns.filter(t => (t.l || 0) === l && t.gates).length > 1) ? 0
				: buildRoadNetwork(here, plans[l].roadCells, W, H, blocked, l));
		const orphans = pruneOrphanRoads(plans[l].roadCells, W, H);
		const pruneLate = process.env.VMAPGEN_ROAD_PRUNE_LATE !== '0';
		let tails = 0;
		const prune = () => {
		// Pruned after the thinning and the entrance stubs (VMAPGEN_ROAD_PRUNE_LATE=0 is the old order and radius): both
		// can leave a dead end or a gap behind, and a town's destination was every tile within 3 of its gate, so a road
		// running past a town's side to nothing stayed (mapsight check, Coldshadow's Fantasy 2026-10-02: 1 to 11 bad road
		// ends a map, the engine none). A destination is now the ground right at an entrance.
		// Road ends that lead to nothing go (K: "tails going nowhere"), back to
		// the last junction, unless they end at a town, a mine or a passage
		// between levels: an opening's road patch the network passed by, a spur
		// the late network left.
		if (roadsFirst) {
			const dest = new Set();
			const near = (vx, vy, r) => {
				for (let dy = -r; dy <= r; dy++)
					for (let dx = -r; dx <= r; dx++) {
						const x = vx + dx, y = vy + dy;
						if (x >= 0 && y >= 0 && x < W && y < H) dest.add(y * W + x);
					}
			};
			for (const t of here) for (const [gx, gy] of t.gates || []) near(gx, gy, process.env.VMAPGEN_ROAD_PRUNE_LATE === '0' ? 3 : 1);
			for (const o of plans[l].objects)
				if ((o.l || 0) === l && o.template && /^(mine|subterraneanGate|monolith)/.test(o.type))
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) near(vx, vy, 1);
			// with the spline layer a tree's every leaf is a node: a town, a gate, a monolith, a mine, or a doorway's guard
			if (process.env.VMAPGEN_ROAD_SPLINES !== '0') {
				for (const o of plans[l].objects) if ((o.l || 0) === l && /^(randomMonster|monster)/.test(o.type)) near(o.x, o.y, 1);
				for (const op of plans[l].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) near(c % W, (c / W) | 0, 1);
				for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type)) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) near(vx, vy, 1);
			}
			tails = pruneTails(plans[l].roadCells, dest, W, H);
		}
		};
		if (!pruneLate) prune();
		// The road runs onto the entrance itself. K, 2026-09-30: "Roads still aren't touching entry points for
		// the buildings they are supposed to interface with." In the 71 real maps the road is ON the visitable
		// tile of 1076 of 1078 towns and of 72% of monolith ends and 81% of gates (tools/map_metrics.js,
		// roadAtEntrance); ours stopped one tile short on every one, on the open ground the road planner reaches
		// (roadnet.js approach). So wherever a road reached the ground beside an entrance, or within three tiles
		// of it, the entrance tile joins it (gateStubs).
		// Real roads are one tile wide: none of the 71 real maps has a 2x2 block of road, and ours had 5% of road tiles in
		// one, where the tile art draws rungs and loops between them (K: "8-looping road chunk that goes nowhere").
		const thinned = process.env.VMAPGEN_THIN_ROADS === '0' ? 0 : process.env.VMAPGEN_ROAD_SPLINES !== '0' ? require('./roadsplines').thinSafe(plans[l].roadCells, W, H) : thinRoads(plans[l].roadCells, W, H);
		if (process.env.VMAPGEN_ROAD_SPLINES !== '0') {
			const keepR = new Set();
			for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && /^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) keepR.add((vy + dy) * W + vx + dx);
			for (const t of here) for (const [gx, gy] of t.gates || []) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) keepR.add((gy + dy) * W + gx + dx);
			// doorways (where the link's guard stands) are ends too: a loop broken next to one cut its road away (seed 3)
			for (const op of plans[l].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) keepR.add(c);
			for (const o of plans[l].objects) if ((o.l || 0) === l && /^(randomMonster|monster)/.test(o.type)) keepR.add(o.y * W + o.x);
			const lc = require('./roadsplines').breakLoops(plans[l].roadCells, W, H, keepR);
			if (lc) console.error(`[gen] level ${l}: ${lc} road tile(s) of small loops removed`);
		}
		if (thinned) console.error(`[gen] level ${l}: ${thinned} road tile(s) dropped to keep roads one tile wide`);
		const stubs = process.env.VMAPGEN_GATE_STUBS === '0' ? 0 : gateStubs(plans[l], here, l, W, H, blocked);
		if (stubs) console.error(`[gen] level ${l}: ${stubs} road tile(s) joined town gates, monoliths and gates to their entrances`);
		if (pruneLate) { prune(); pruneOrphanRoads(plans[l].roadCells, W, H); }
		// Each zone's road finished as one tree over its real nodes (towns as placed, gates, monoliths, doorway guards):
		// pieces that each reach one are joined by the same curved routing, and a town with no road joins its zone's
		// roads. Part of the spline layer: the plan moved some ends (a town refused its held spot, a gate sited late),
		// and the leaf rule then left the zone in pieces (seed 3: the central zone's gates cut off).
		if (process.env.VMAPGEN_ROAD_SPLINES !== '0') {
			const R = plans[l].roadCells, zl = plans[l].zone, base = l * W * H, D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
			const nodeTiles = new Map();   // zone -> [ [tiles of one node] ]
			const addN = (z, tiles) => { if (z === undefined || z < 0 || !tiles.length) return; if (!nodeTiles.has(z)) nodeTiles.set(z, []); nodeTiles.get(z).push(tiles); };
			for (const o of plans[l].objects) {
				if ((o.l || 0) !== l || !o.template) continue;
				if (/^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) {
					const t = [];
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of [[0, 0], ...D4, [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) t.push(y * W + x); }
					addN(zl[t[0]], t);
				}
			}
			for (const op of plans[l].openings || []) if (op.kind === 'openRoad') for (const z of [op.a, op.b]) addN(z, (op.hole || []).slice());
			// a road may run under a guard (the engine's roads pass through the link and pile guards): a gate in a pocket
			// whose only way out is its guard is still joined
			const guardTile = new Set(plans[l].objects.filter(o => (o.l || 0) === l && /^(randomMonster|monster)/.test(o.type)).map(o => o.y * W + o.x));
			let joinedN = 0; let clearedN = 0;
			for (const [z, nodes] of nodeTiles) {
				const nodeSet = new Set(nodes.flat());
				for (let round = 0; round < 12; round++) {
					// road pieces over the whole level: two roads of this zone already joined through the zone beyond are one
					// piece (judged inside the zone only, joining them again closed a ring, 2026-10-03)
					const piece = new Map(); let np = 0;
					const mine = () => true;
					for (const c0 of R) {
						if (!mine(c0) || piece.has(c0)) continue;
						const st = [c0]; piece.set(c0, np);
						while (st.length) { const c = st.pop(), x = c % W, y = (c / W) | 0; for (const [dx, dy] of D4) { const m = (y + dy) * W + x + dx; if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && R.has(m) && !piece.has(m) && mine(m)) { piece.set(m, np); st.push(m); } } }
						np++;
					}
					// the groups to join: each node is in the piece its tiles touch, or alone; pieces that meet at one node (a
					// town with a road at two sides) are one group, so no ring is drawn round it
					const up = new Map(), find = v => { while (up.has(v) && up.get(v) !== v) v = up.get(v); return v; };
					for (const t of nodes) { const ps = [...new Set(t.filter(c => piece.has(c)).map(c => piece.get(c)))]; for (const v of ps.slice(1)) { const a2 = find(ps[0]), b2 = find(v); if (a2 !== b2) up.set(b2, a2); } }
					for (const [c, v] of piece) piece.set(c, find(v));
					const groups = new Map(); let lone = 0;
					for (const t of nodes) {
						const ps = [...new Set(t.filter(c => piece.has(c)).map(c => piece.get(c)))];
						const k = ps.length ? 'p' + ps[0] : 'n' + (lone++);
						if (!groups.has(k)) groups.set(k, { tiles: new Set(), road: ps.length > 0 });
						const g = groups.get(k);
						if (ps.length) for (const [c, v] of piece) { if (v === ps[0]) g.tiles.add(c); } else t.forEach(c => g.tiles.add(c));
					}
					if (process.env.VMAPGEN_ROAD_TRACE && round === 0) console.error(`[roads] level ${l}: zone ${z} nodes ${nodes.map(t => (t[0] % W) + ',' + ((t[0] / W) | 0) + 'x' + t.length).join(' ')} groups ${groups.size}`);
					if (groups.size < 2) break;
					const list = [...groups.values()].sort((a2, b2) => b2.tiles.size - a2.tiles.size);
					const main = list[0], open = c => zl[c] === z && (!(blocked[base + c] & OCCUPIED) || guardTile.has(c));
					let did = false;
					for (const g of list.slice(1)) {
						let p2 = null;
						for (const st of g.tiles) { if (!open(st) && !R.has(st)) continue; p2 = require('./roadsplines').routeEdge(st, main.tiles, { W, H, open }); if (p2) break; }
						// a node in a pocket the zone's own ground does not reach (a gate opening on the zone beyond): the road the
						// pocket opens on, over any zone's open ground, a short way only
						if (!p2) {
							const openAny = c => !(blocked[base + c] & OCCUPIED) || guardTile.has(c), other = new Set([...R].filter(c => !g.tiles.has(c)));
							for (const st of g.tiles) { if (!openAny(st) && !R.has(st)) continue; const q2 = require('./roadsplines').routeEdge(st, other, { W, H, open: openAny }); if (q2 && q2.length <= 24) { p2 = q2; break; } }
						}
						// a node the fill walled in with scenery (a gate sited after it): the road clears its way through the zone's
						// scenery, which the engine never meets because it lays roads before scenery. Each object on the way goes whole.
						if (!p2 && process.env.VMAPGEN_ROAD_CLEAR !== '0') {
							const sceneryAt = new Map();
							for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && o.template.mask && DECOR_TYPES_SET.has(o.type) && !o.template.mask.some(r2 => /[AT]/.test(r2)))
								for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H && zl[fy * W + fx] === z) sceneryAt.set(fy * W + fx, o);
							// a scenery cell another object also stands on is that object's, and no road crosses it: a scenery piece under a town's
							// left column let this join lay the road through the town's body (0.3.20 grid pw_044, the death valley town at (7,32) L1;
							// Opus Map Vision's scan of 2026-10-31: 10 buildings with a road under them on the grid, stock 0). VMAPGEN_ROAD_CLEAR_OWNED=0 as before.
							if (process.env.VMAPGEN_ROAD_CLEAR_OWNED !== '0')
								for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && o.template.mask && !DECOR_TYPES_SET.has(o.type))
									for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) sceneryAt.delete(fy * W + fx);
							// no piece on a zone line: it goes whole, and its other cells are the wall (VMAPGEN_ROAD_JOIN_WALL=0 off)
							if (process.env.VMAPGEN_ROAD_JOIN_WALL !== '0') {
								const line = c => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && zl[v * W + u] >= 0 && zl[v * W + u] !== zl[c]) return true; } return false; };
								for (const [c, o] of [...sceneryAt]) if (blockingCells(o.template, o.x, o.y).some(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && line(fy * W + fx))) sceneryAt.delete(c);
							}
							const openS = c => open(c) || sceneryAt.has(c), costS = c => (sceneryAt.has(c) ? 8 : 1);
							for (const st of g.tiles) { if (!openS(st) && !R.has(st)) continue; p2 = require('./roadsplines').routeEdge(st, main.tiles, { W, H, open: openS, cost: costS }); if (p2) break; }
							if (p2) {
								const gone = new Set(p2.filter(c => sceneryAt.has(c)).map(c => sceneryAt.get(c)));
								const keepCells = new Set();
								for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && !gone.has(o)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) keepCells.add(fy * W + fx);
								for (const o of gone) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) { const c = fy * W + fx; if (fx >= 0 && fy >= 0 && fx < W && fy < H && !keepCells.has(c)) blocked[base + c] &= ~OCCUPIED; }
								plans[l].objects = plans[l].objects.filter(o => !gone.has(o));
								clearedN += gone.size;
							}
						}
						if (process.env.VMAPGEN_ROAD_TRACE) console.error(`[roads] level ${l}: zone ${z} join group of ${g.tiles.size} (${g.road ? 'road' : 'bare'}) at ${[...g.tiles][0] % W},${([...g.tiles][0] / W) | 0} to the tree of ${main.tiles.size}: ${p2 ? p2.length + ' tile(s)' : 'no way'}`);
						if (!p2 && process.env.VMAPGEN_ROAD_TRACE) { const s0 = [...g.tiles][0], sx = s0 % W, sy = (s0 / W) | 0; for (let y = sy - 4; y <= sy + 4; y++) { let ln = '   '; for (let x = sx - 6; x <= sx + 6; x++) { const c = y * W + x; ln += (x < 0 || y < 0 || x >= W || y >= H) ? ' ' : R.has(c) ? (g.tiles.has(c) ? 'S' : main.tiles.has(c) ? 'T' : '#') : (blocked[base + c] & OCCUPIED) ? 'x' : zl[c] === z ? '.' : String(zl[c] % 10); } console.error(ln); } }
						if (!p2) continue;
						for (const c of p2) if (!R.has(c)) { R.add(c); joinedN++; }
						did = true;
						break;
					}
					if (!did) break;
				}
			}
			if (joinedN) console.error(`[gen] level ${l}: road pieces of a zone joined into its tree, ${joinedN} tile(s)${clearedN ? `, ${clearedN} scenery object(s) cleared from the way` : ''}`);
			// the joins above can close a small loop the loop pass before them never saw: once more, last, up to 40 steps,
			// and any loop inside one zone (a zone's road is a tree; the engine's surface roads hold no loop); the template's
			// own ring of linked zones is longer and crosses zones, and stays, as the engine's does
			{
				// kept: the tiles a node is visited from and the tiles beside them a road reaches it on, guards, doorway holes;
				// a node's whole 3x3 kept a ring round a gate whole (2026-10-03)
				const keepAll = new Set(guardTile);
				for (const o of plans[l].objects) {
					if ((o.l || 0) !== l || !o.template || !/^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) continue;
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { keepAll.add(vy * W + vx); for (const [dx, dy] of (o.template.visitableFrom ? require('./content').allowedDirs(o.template) : [[0, 1]])) { const sx = vx + dx, sy = vy + dy; if (sx >= 0 && sy >= 0 && sx < W && sy < H && R.has(sy * W + sx)) keepAll.add(sy * W + sx); } }   // the road tiles on every side the object is entered from (visitableFrom), not only the one below: a monolith entered from its west kept only the tile below, and the loop pass took its one legal road (Headquarters 108 one level seed 3, (51,55); K, November 2nd 2026: "the road connects to the monolith's front by running underneath it")
				}
				for (const op of plans[l].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) keepAll.add(c);
				const lc = require('./roadsplines').breakLoops(R, W, H, keepAll, Number(process.env.VMAPGEN_LATE_LOOP || 40), c => zl[c]);
				if (lc) console.error(`[gen] level ${l}: small road loops the joins closed broken, ${lc} tile(s)`);
			}
			// what the loop pass leaves leading nowhere goes: every leaf not at a node is cut back, and a road piece that
			// reaches no building is dropped; the dead-end join below then closes what the cut left a tile or two apart
			{
				const keep3 = new Set(guardTile);
				for (const [, nodes] of nodeTiles) for (const t of nodes) t.forEach(c => keep3.add(c));
				// a level with one town ran its road to the nearest mines (the one-town fallback above): their entrances are its
				// road's ends, kept as a node's are, or the cut ate each spur back to the town
				if (towns.filter(t => (t.l || 0) === l && t.gates).length === 1)
					for (const o of plans[l].objects) {
						if ((o.l || 0) !== l || o.type !== 'mine' || !o.template) continue;
						for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
							for (const [dx, dy] of [[0, 0], ...D4, [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) keep3.add(y * W + x); }
					}
				const deg = c => { const x = c % W, y = (c / W) | 0; return D4.filter(([dx, dy]) => x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && R.has((y + dy) * W + x + dx)).length; };
				let leaf = 0;
				for (let changed = true, g = 0; changed && g < 400; g++) { changed = false; for (const c of [...R]) if (!keep3.has(c) && deg(c) <= 1) { R.delete(c); leaf++; changed = true; } }
				pruneOrphanRoads(R, W, H);
				if (leaf) console.error(`[gen] level ${l}: road leaves at no node after the loop pass cut back, ${leaf} tile(s)`);
			}
			// A dead end a few open tiles from another road piece is the same road broken where the plan moved a door (a
			// hole recorded at one spot, the guard and passage built at another): the shortest open path joins them.
			{
				const leafOf = c => { const x = c % W, y = (c / W) | 0; return D4.filter(([dx, dy]) => x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && R.has((y + dy) * W + x + dx)).length <= 1; };
				const pieceOf = () => { const pc = new Map(); let n = 0; for (const c0 of R) { if (pc.has(c0)) continue; const st = [c0]; pc.set(c0, n); while (st.length) { const c = st.pop(), x = c % W, y = (c / W) | 0; for (const [dx, dy] of D4) { const m = (y + dy) * W + x + dx; if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H && R.has(m) && !pc.has(m)) { pc.set(m, n); st.push(m); } } } n++; } return pc; };
				// the short way may cross scenery, which goes whole (as the zone join above clears it; VMAPGEN_ROAD_CLEAR=0 off)
				const sceneryAt = new Map();
				if (process.env.VMAPGEN_ROAD_CLEAR !== '0')
					for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && o.template.mask && DECOR_TYPES_SET.has(o.type) && !o.template.mask.some(r2 => /[AT]/.test(r2)))
						for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) sceneryAt.set(fy * W + fx, o);
				// a pickup's tile too (the engine's roads run under low loot, 0.025 a road tile; the pickup stays), and
				// underground one rock tile of the end's own zone, never beside another zone's floor (cut open; a road
				// round a town's corner meets only diagonally otherwise, as the tree builder found)
				const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll)/;
				const pickupAt = new Set();
				for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && PICKUP.test(o.type))
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pickupAt.add(fy * W + fx);
				const om = plans[l].openMask;
				const rockOk = (c, zoneOf) => { if (!om || om[c] || zl[c] !== zoneOf) return false; const x = c % W, y = (c / W) | 0; if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = (y + dy) * W + x + dx; if (om[n] && zl[n] !== zoneOf) return false; } return true; };
				// never through a zone wall: a step into another zone only where the two are linked by a doorway, and no scenery
				// piece on a zone line goes (two zones' road ends either side of a wall had the wall's mountain cut out, a
				// passage between zones 9 and 19 the template never links: K's line, 72x72 seed 3, 2026-10-04).
				// VMAPGEN_ROAD_JOIN_WALL=0 off.
				const wallSafe = process.env.VMAPGEN_ROAD_JOIN_WALL !== '0';
				const linkedZ = new Set();
				for (const op of plans[l].openings || []) if (op.kind !== 'portal') { linkedZ.add(op.a * 100000 + op.b); linkedZ.add(op.b * 100000 + op.a); }
				const onZoneLine = c => { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && zl[v * W + u] >= 0 && zl[v * W + u] !== zl[c]) return true; } return false; };
				if (wallSafe) for (const [c, o] of [...sceneryAt]) if (blockingCells(o.template, o.x, o.y).some(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && onZoneLine(fy * W + fx))) sceneryAt.delete(c);
				const crossOk = (c, m) => !wallSafe || zl[c] === zl[m] || zl[c] < 0 || zl[m] < 0 || linkedZ.has(zl[c] * 100000 + zl[m]);
				const pass = c => !(blocked[base + c] & OCCUPIED) || guardTile.has(c) || sceneryAt.has(c) || pickupAt.has(c);
				let closed = 0;
				for (let round = 0; round < 40; round++) {
					const pc = pieceOf();
					let did = false;
					for (const c0 of R) {
						if (!leafOf(c0)) continue;
						const prev = new Map([[c0, -1]]), q = [c0];
						let hit = -1;
						for (let qi = 0; qi < q.length && hit < 0; qi++) {
							const c = q[qi];
							let d = 0; for (let k = c; prev.get(k) !== -1; k = prev.get(k)) d++;
							if (d >= 4) continue;
							const x = c % W, y = (c / W) | 0;
							for (const [dx, dy] of D4) {
								const m = (y + dy) * W + x + dx;
								if (x + dx < 0 || y + dy < 0 || x + dx >= W || y + dy >= H || prev.has(m)) continue;
								if (!crossOk(c, m)) continue;
								if (R.has(m)) { if (pc.get(m) !== pc.get(c0)) { prev.set(m, c); hit = m; break; } continue; }
								if (!pass(m) && !rockOk(m, zl[c0])) continue;
								prev.set(m, c); q.push(m);
							}
						}
						if (hit < 0) continue;
						const gone = new Set();
						for (let k = prev.get(hit); k !== c0; k = prev.get(k)) { R.add(k); closed++; if (sceneryAt.has(k)) gone.add(sceneryAt.get(k)); if (om && !om[k]) { om[k] = 1; blocked[base + k] &= ~OCCUPIED; } }
						if (gone.size) {
							const keepCells = new Set();
							for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && !gone.has(o)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) keepCells.add(fy * W + fx);
							for (const o of gone) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) { const c = fy * W + fx; if (fx >= 0 && fy >= 0 && fx < W && fy < H && !keepCells.has(c)) blocked[base + c] &= ~OCCUPIED; for (const [k2, v] of sceneryAt) if (v === o) sceneryAt.delete(k2); }
							plans[l].objects = plans[l].objects.filter(o => !gone.has(o));
						}
						did = true;
						break;
					}
					if (!did) break;
				}
				if (closed) console.error(`[gen] level ${l}: road dead ends joined to the road beside them, ${closed} tile(s)`);
			}
		}
		if (added || orphans || tails)
			console.error(`[gen] level ${l}: ${plans[l].roadCells.size} road cells `
				+ `(${before} before the town net, +${added} from it) `
				+ `linking ${here.length} place(s), ${orphans} orphan tile(s) and ${tails} tail tile(s) dropped`);
	}
	for (let l = 0; l < levels; l++) leakTrace('before edges', blocked, W, H, l, plans[l].objects);
	phase('edges');
	// Item 21: the rows just inside each zone's rim and along the map edge,
	// blocked the way the engine's post-object pass blocks them (rimfill.js).
	// After the fill and the roads so it costs neither anything; before the
	// seal sweeps and the retile so both see the final blocked set. Surface
	// only: a carved level's rock is already its zone wall.
	{
		const n = fillRimRows(plans[0], W, H, 0, blocked, rng, objectEntry,
			o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask
				&& !o.template.mask.some(r => /[AT]/.test(r)));
		if (n) console.error(`[gen] level 0: rim rows filled, ${n} cell(s) blocked`);
	}
	// a template's surface: scenery by depth to stock's own shares, now that loot, roads and the rim stand (latescenery.js; S195, S654)
	for (let l = 0; l < levels; l++) {
		const LATE = require('./latescenery'), pl = plans[l];
		if (!LATE.appliesTo(pl)) continue;
		const roads = pl.roadCells || new Set(), t0 = Date.now(), r = LATE.fillByDepth(pl, l, W, H, blocked, rng, (type, x, y, tpl, subtype) => objectEntry(type, x, y, l, tpl, subtype || 'object'),
			{ profile: LATE.profileFor(p.zonePlan && p.zonePlan.templateName), keep: c => roads.has(c), isDecor: diagIsDecor, scale: Number.isFinite(p.decorDensity) ? Math.max(0, p.decorDensity) : 1 });
		console.error(`[gen] level ${l}: scenery by depth, percent of land before, after and asked: ${r.map(t => `${(100 * t.before / Math.max(1, t.land)).toFixed(0)}, ${(100 * t.after / Math.max(1, t.land)).toFixed(0)}, ${(100 * t.want / Math.max(1, t.land)).toFixed(0)}`).join(' | ')} (${Date.now() - t0} ms)`);
	}
	for (let l = 0; l < levels; l++) leakTrace('before paths', blocked, W, H, l, plans[l].objects);
	phase('paths');
	// The content fill can close a pocket the structure-time pass opened:
	// settle fills and placed objects land after openSealedByObjects ran, so
	// a gate pocket sealed at fill time was never inspected. Sweep seals
	// once more on the finished level before the stranded sweep grades it.
	for (let l = 0; l < levels; l++) {
	if (process.env.VMAPGEN_RING_TRACE) console.error('[ringpass] before openSealedByObjects ' + plans.map(pl => pl.objects.filter(o => o.__ring).length).join('/'));
		const opened = openSealedByObjects(plans[l].objects, W, H, l, blocked,
			l > 0 ? (plans[l].entrances || []) : startsOn(l), null, plans[l].links,
			plans[l].p.water, l > 0, plans[l].zone, !plans[l].p.zonePlan, { filled: true, seaShores: Math.round(Number(plans[l].p.waterShape)) === 3 });
		if (opened)
			console.error(`[gen] level ${l}: removed ${opened} scenery `
				+ 'object(s) that sealed part of the level off');
		guardDugBorders(plans[l].objects, l, W, H, blocked, plans[l].zone, plans[l].p, params.seed);
	}
	// The sweep needs each level's own starts. planLevel already passes none
	// for the underground, but this loop used to hand every level the surface
	// starts, so mainComponent preferred whichever underground pocket sat under
	// the surface towns instead of the largest region, and deleted everything
	// outside it as unreachable.
	for (let l = 0; l < levels; l++) leakTrace("before join and sweep", blocked, W, H, l, plans[l].objects);
	const droppedPairs = new Set();
	// Every start zone holds the same number of towns once the fill is done (K, 2026-10-06 14:57, his 36x36 seed 1750425233: "did you see how many
	// towns each side starts with?", red 2, blue 1). The plan counts the town spots a zone holds and gives the extra ones up (the start-town parity above), but a
	// town the fill then finds no room for ("a zone 2 town found no room") broke it again, now on either side. Here the neutral towns of the richer start
	// zones go until the counts are equal, the last placed first; a player's own town never. VMAPGEN_START_TOWNS_FINAL=0 off.
	if (process.env.VMAPGEN_START_TOWNS_FINAL !== '0') {
		const isTown = o => /^(town|randomTown)$/.test(o.type) && o.template;
		const seats = new Map();
		for (let l = 0; l < levels; l++) {
			const pl = plans[l];
			if (!pl.zone) continue;
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !isTown(o)) continue;
				const z = pl.zone[o.y * W + o.x];
				if (z === undefined || z < 0) continue;
				const k = l + ':' + z;
				(seats.get(k) || seats.set(k, { l, towns: [] }).get(k)).towns.push(o);
			}
		}
		const seated = [...seats.values()].filter(e => e.towns.some(o => o.options && o.options.owner));
		if (seated.length > 1) {
			const least = Math.min(...seated.map(e => e.towns.length));
			let given = 0;
			for (const e of seated) {
				const spare = e.towns.filter(o => !(o.options && o.options.owner));
				while (e.towns.length > least && spare.length) {
					const o = spare.pop(), pl = plans[e.l];
					pl.objects.splice(pl.objects.indexOf(o), 1);
					e.towns.splice(e.towns.indexOf(o), 1);
					for (const [a, b2] of blockingCells(o.template, o.x, o.y)) if (a >= 0 && b2 >= 0 && a < W && b2 < H) blocked[e.l * W * H + b2 * W + a] &= ~OCCUPIED;
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
						const nx = vx + dx, ny = vy + dy;
						if (nx >= 0 && ny >= 0 && nx < W && ny < H) blocked[e.l * W * H + ny * W + nx] &= ~RESERVED;
					}
					given++;
				}
			}
			if (given) console.error(`[gen] start zones kept equal after the fill at ${least} town(s) each, ${given} neutral town(s) given up`);
		}
	}
	// every way into a zone joins the zone's main body before anything is swept (joinZoneWaysIn)
	if (process.env.VMAPGEN_JOIN_WAYS !== '0')
		for (let l = 0; l < levels; l++) {
			const r = joinZoneWaysIn(plans[l], l, W, H, blocked);
			if (r.joined || r.left) console.error(`[gen] level ${l}: ways into zones joined to their zone: ${r.joined} (${r.rock} rock tile(s) carved, ${r.cleared} scenery piece(s) cleared${r.demolished ? `, ${r.demolished} building tile(s) given up` : ''}${r.across ? `, ${r.across} across a line with an unlinked zone` : ''}), ${r.left} left`);
		}
	// A split level (splitLevels) is reached piece by piece through the other level: a gate or cross-level
	// monolith opens once a hero reaches its other end, so the levels are swept together until nothing more opens.
	// Swept one level at a time, every surface piece but the start's was "unreachable": Coldshadow's Fantasy seed 7
	// lost 948 objects and nine towns (2026-10-01).
	let cross = null;
	if (splitLevels(p)) {
		const openPairs = new Set();
		for (let round = 0; round < 12; round++) {
			const before = openPairs.size;
			for (let l = 0; l < levels; l++)
				for (const k of sweepStranded(plans[l], W, H, l, startsOn(l), null, { openPairs, dry: true })) openPairs.add(k);
			if (openPairs.size === before) break;
		}
		cross = { openPairs };
	}
	for (let l = 0; l < levels; l++) {
		sweepStranded(plans[l], W, H, l,
			startsOn(l).length ? startsOn(l) : (plans[l].entrances || []), droppedPairs, cross);
	}

	// Even out what each player's start ring offers. The ring here is the
	// same metric vmap_startparity.js measures a finished map with: object
	// values whose visitable cells lie within 18 BFS steps of the town's
	// entrance, over ground nothing but rock and water blocks - removable
	// objects walk through. An 8-player map can leave one start with a
	// fifth of another's ring value purely by draw luck, which is a match
	// decided before turn one. Where a start lands under two thirds of the
	// best, drop small pickups into its own biome inside the ring until it
	// catches up. Chests for a big gap, piles to close it out; both are
	// removable pickups, so the placement is the same guarded path the
	// content fill uses and can never wall anything in.
	// Each level's starts against each other (a template may put some below):
	// the ring is walked on one level. startFairness.js (generate.js) weighs
	// the starts across the levels.
	for (let l = 0; l < levels && playerStarts.length > 1; l++) {
		if (startsOn(l).length < 2) continue;
		balanceStarts(plans[l], W, H, blocked, startsOn(l), rng);
		// balanceStarts lands after the sweep above and its own drops can seal
		// a pocket another pickup sits in; grade the level once more so nothing
		// it added ships stranded.
		sweepStranded(plans[l], W, H, l, startsOn(l), droppedPairs, cross);
	}
	// every start has its sawmill and ore pit, over interior scenery if nothing else is left (ensureStartMines)
	if (process.env.VMAPGEN_START_MINE_ROOM !== '0')
		for (let l = 0; l < levels; l++) {
			const r = ensureStartMines(plans[l], l, W, H, blocked, plans[l].biomeTerrain);
			if (r.length) console.error(`[gen] level ${l}: starter mines placed late: ${r.join('; ')}`);
		}
	// every start walks to its own zone's nearest sawmill and ore pit past no guard (freeStartMines)
	if (process.env.VMAPGEN_FREE_START_MINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = freeStartMines(plans[l], l, W, H, blocked);
			if (r.cleared || r.unreached) console.error(`[gen] level ${l}: start mines freed: ${r.cleared} scenery object(s) cleared, ${r.unreached} still behind a guard`);
		}
	// every map keeps one of its rich zones' dwellings (ensureSignatureDwelling)
	if (process.env.VMAPGEN_SIGNATURE_DWELLING !== '0' && p.zonePlan && objectPools && (objectPools.__sigDw || (objectPools.__sigCands || []).length)) {
		const r = ensureSignatureDwelling(plans, W, H, blocked, objectPools, p, rng);
		if (r) console.error(`[gen] signature dwelling: ${r}`);
	}
	if (objectPools && objectPools.__gold) {
		const g = objectPools.__gold;
		console.error(`[gen] gold mines: ${g.placed} of ${g.asked} placed with their guard's tile; ${g.refused} spot(s) refused for want of one tile that covers the whole front, ${g.elsewhere} mine(s) found another spot after one`);
		delete objectPools.__gold;
	}
	// the free layout keeps a few gold mines on every map (ensureGoldMines, S340)
	{
		const r = ensureGoldMines(plans, W, H, blocked, p, rng);
		if (r) console.error(`[gen] gold floor: ${r}`);
	}
	// a template's extra dwellings, its own density of one kind (template-settings.json extraDwellings: Golems Aplenty's Golem Factories)
	if (process.env.VMAPGEN_EXTRA_DWELLINGS !== '0' && p.zonePlan && p.zonePlan.templateSettings && (p.zonePlan.templateSettings.extraDwellings || []).length) {
		const r = placeExtraDwellings(plans, W, H, blocked, p, rng);
		if (r) console.error(`[gen] extra dwellings: ${r}`);
	}
	// on a one-level map with water the far junction zones' dragon dwellings move into the middle ones (gatherDragons)
	{
		const g = gatherDragons(plans, W, H, blocked, p, rng);
		if (g) console.error(`[gen] dragon dwellings gathered to the middle: ${g}`);
	}
	// every town, mine and dwelling reachable from its zone's links, roads and towns (unsealZones)
	if (process.env.VMAPGEN_UNSEAL !== '0')
		for (let l = 0; l < levels; l++) {
			const r = unsealZones(plans[l], l, W, H, blocked);
			if (r.opened || r.left || r.removed) console.error(`[gen] level ${l}: sealed objects opened: ${r.opened}, ${r.cleared} scenery piece(s) cleared, ${r.removed} removed, ${r.left} left sealed`);
		}
	// the sealed-objects pass can take a floor gold mine out (Classic mirrored, 108x108 two levels seed 3: level 0 ended with 2 of its 3, S341 test): the floor is asked again after it
	{
		const r = ensureGoldMines(plans, W, H, blocked, p, rng);
		if (r) console.error(`[gen] gold floor after the sealed objects pass: ${r}`);
	}
	// Scenery art, chosen the way the engine chooses it (retile.js): every
	// earlier pass decided WHICH cells are blocked; here the decor on them is
	// replaced by the zone's own obstacle sets, largest piece first. Measured
	// on the 29-map sweep before landing: surface decor 178 -> 140 objects per
	// 1k floor (corpus 95), the 5+ cell classes at corpus rate, and zones that
	// draw mountains from one set and trees from one or two, as 98% / 80% of
	// corpus zones do. Blocked cells are identical before and after.
	// VMAPGEN_RETILE=off keeps the older single-merging pass below instead.
	// VMAPGEN_RIM_TRACE: where do rim-band cells end up open, and why
	if (process.env.VMAPGEN_RIM_TRACE)
		for (let l = 0; l < levels; l++) {
			const rim = plans[l].rim;
			if (!rim) continue;
			const own = new Uint8Array(W * H);
			for (const o of plans[l].objects)
				if ((o.l || 0) === l && o.template && o.template.mask)
					for (const [x, y] of blockingCells(o.template, o.x, o.y))
						if (x >= 0 && y >= 0 && x < W && y < H) own[y * W + x] = 1;
			const t = { band: 0, blocked: 0, passage: 0, reserved: 0, approach: 0, other: 0 };
			for (let c = 0; c < W * H; c++) {
				if (!rim.band[c]) continue;
				t.band++;
				const f = blocked[l * W * H + c];
				if (own[c]) t.blocked++;
				else if (rim.passage[c]) t.passage++;
				else if (f & RESERVED) t.reserved++;
				else if (f & APPROACH) t.approach++;
				else t.other++;
			}
			console.error(`[rim] level ${l}: band ${t.band}, blocked ${t.blocked}, `
				+ `passage ${t.passage}, open-reserved ${t.reserved}, `
				+ `open-approach ${t.approach}, open-other ${t.other}`);
		}
	for (let l = 0; l < levels; l++) leakTrace('before forests', blocked, W, H, l, plans[l].objects);
	phase('forests');
	const retileOn = process.env.VMAPGEN_RETILE !== 'off';
	if (retileOn)
		for (let l = 0; l < levels; l++) {
			if (!plans[l].zone || !plans[l].biomeTerrain) continue;
			const res = retileLevel({ objects: plans[l].objects, zone: plans[l].zone,
				biomeTerrain: plans[l].biomeTerrain, W, H, l, rng,
				isScenery: o => (DECOR_TYPES_SET.has(o.type) || (o.template && require('./decor').isTerrainDecorAnimation(o.template.animation))) && o.template && o.template.mask
					&& o.template.mask.some(r => /[BH]/.test(r))
					&& !o.template.mask.some(r => /[AT]/.test(r)),
				blockingCells, entry: objectEntry });
			plans[l].objects = res.objects;
			if (res.before)
				console.error(`[gen] level ${l}: scenery retiled ${res.before} -> `
					+ `${res.after} object(s), ${res.kept} kept where no set fits`);
		}
	// The item-4 fringe, second reach: a lone one-cell decor object often
	// gains its blocked neighbours only after it is placed (pack members,
	// wall stones, early settle fills), which is why the in-fill merge
	// cannot see them. On the finished level, swap each eligible single
	// for a domino or L piece covering its cell plus neighbours that are
	// already blocked - the blocked set does not change, so nothing here
	// can seal or open anything; only the object size mix moves.
	for (let l = 0; l < levels && !retileOn; l++) {
		let merged = 0;
		const plan = plans[l], base = l * W * H;
		for (const o of plan.objects) {
			if (!DECOR_TYPES_SET.has(o.type)) continue;
			const own = blockingCells(o.template, o.x, o.y);
			if (own.length !== 1) continue;
			const [x, y] = own[0];
			if (x < 0 || y < 0 || x >= W || y >= H) continue;
			const terr = plan.biomeTerrain
				&& plan.biomeTerrain[plan.zone[y * W + x]];
			if (!terr) continue;
			let done = false;
			for (let t = 0; t < 8 && !done; t++) {
				const m = mergedTemplate(terr, rng);
				if (!m) break;
				const mh = m.tpl.mask.length;
				for (const [bj, br, rl] of m.cells) {
					const ax = x + (rl - 1 - bj), ay = y + (mh - 1 - br);
					const cover = blockingCells(m.tpl, ax, ay);
					let ok = cover.length >= 2;
					for (const [cx, cy] of cover) {
						const ci = cy * W + cx;
						const isOwn = cx === x && cy === y;
						if (isOwn) continue;
						if (cx < 0 || cy < 0 || cx >= W || cy >= H
								|| !(blocked[base + ci] & OCCUPIED)
								|| (blocked[base + ci]
									& (RESERVED | APPROACH))) {
							ok = false; break;
						}
					}
					if (!ok) continue;
					o.template = m.tpl; o.x = ax; o.y = ay; o.type = m.type; o.subtype = m.subtype || 'object';
					done = true; merged++;
					break;
				}
			}
		}
		if (merged)
			console.error(`[gen] level ${l}: merged ${merged} lone decor `
				+ 'object(s) into their masses');
	}
	// second pass: a pair whose other half was dropped on the level that ran
	// first has to go too, in both directions
	if (droppedPairs.size)
		for (const plan of plans) {
			const before = plan.objects.length;
			plan.objects = plan.objects.filter(o => !(o.pairId && droppedPairs.has(o.pairId)));
			if (plan.objects.length !== before)
				console.error(`[gen] dropped ${before - plan.objects.length} orphaned `
					+ 'subterranean gate half/halves');
		}
	// the pair a portal belongs to outlives its id: which portals carry a road on their door is picked by pair (gateroad.js pickPortalRoads, S477)
	for (const plan of plans) for (const o of plan.objects) if (/^(subterraneanGate|monolith)/.test(o.type)) o._pair = o.pairId || (o.type === 'monolithTwoWay' ? `mono_sub_${o.subtype}` : /^monolithOneWay/.test(o.type) ? `ow_${o.subtype}` : null);
	{
		const pk = require('./gateroad').pickPortalRoads(plans, params.seed || 1);
		if (pk.pairs) console.error(`[gen] portals: ${pk.wanted} of ${pk.pairs} pairs and singles carry a road on their door (the originals' share), the rest have none`);
	}
	for (const plan of plans) for (const o of plan.objects) delete o.pairId;

	// A dwelling follows its linked town's faction, so a link to a town the
	// sweeps removed leaves the engine resolving against nothing. Re-point
	// those at the nearest surviving town, or drop the link if none is left,
	// which falls back to a fully random faction rather than a broken one.
	const survivingTowns = [];
	for (const plan of plans)
		for (const o of plan.objects)
			if (o.type === 'randomTown' || o.type === 'town') survivingTowns.push(o);
	const names = new Set(survivingTowns.map(o => o.instanceName));
    let relinked = 0, cleared = 0;
	for (const plan of plans)
		for (const o of plan.objects) {
			const link = o.options && o.options.sameAsTown;
			if (!link || names.has(link)) continue;
			if (survivingTowns.length) {
				let best = survivingTowns[0], bd = Infinity;
				for (const t of survivingTowns) {
					const d = (t.x - o.x) ** 2 + (t.y - o.y) ** 2;
					if (d < bd) { bd = d; best = t; }
				}
				o.options.sameAsTown = best.instanceName;
				relinked++;
			} else { delete o.options.sameAsTown; cleared++; }
		}
	if (relinked || cleared)
		console.error(`[gen] re-pointed ${relinked} and cleared ${cleared} dwelling `
			+ 'link(s) whose town did not survive');

	// A map with obelisks buries one grail for the puzzle to point at, the way
	// every one of the corpus maps does. The marker is special-cased by the
	// engine reader (MapFormatJson.cpp:1150) and carries no template or
	// subtype. The cell is open reachable ground recorded during the fill,
	// since a hero has to be able to stand on it to dig.
	if (objectPools.obeliskCount) {
		const open = (objectPools.grailCandidates || [])
			.filter(c => !(blocked[c.l * W * H + c.y * W + c.x] & OCCUPIED));
		if (open.length) {
			const c = open[(rng() * open.length) | 0];
			plans[c.l].objects.push({ instanceName: 'grail', type: 'grail',
				l: c.l, x: c.x, y: c.y, options: { radius: 0 } });
		} else {
			console.error('[gen] obelisks placed but no open cell took the grail');
		}
	}

	// Water treasure and scenery (waterfill.js, water W2), last: on water only,
	// where a harbour's boat can sail, after every pass that prunes objects it
	// judges unreachable over land.
	for (const plan of plans)
		if (plan.harbours && plan.harbours.length) {
			const lv = plan.levelIndex, sea = plan.p.water;
			// from the players' towns, gates and portals: a neutral town is come to, no hero sets out from it
			const waysOver = water => require('./heroways').heroWays({ W, H, C: require('./content'), water, ground: c => plan.zone[c] >= 0 && !sea[c] && (!plan.openMask || !!plan.openMask[c]),
				objects: plan.objects.filter(o => (o.l || 0) === lv).map(o => (/^(town|randomTown)$/.test(o.type) && !(o.options && o.options.owner) ? { ...o, type: 'building' } : o)) });
			const waysFrom = s => require('./heroways').heroWays({ W, H, C: require('./content'), ground: c => plan.zone[c] >= 0 && !sea[c] && (!plan.openMask || !!plan.openMask[c]),
				objects: plan.objects.filter(o => (o.l || 0) === lv).map(o => (/^(town|randomTown|subterraneanGate|monolith\w*)$/.test(o.type) && !(/own$/.test(o.type) && o.options && o.options.owner && Math.max(Math.abs(o.x - s.x), Math.abs(o.y - s.y)) <= 3) ? { ...o, type: 'building' } : o)) });
			const m = require('./waterfill').mendHarbours({ W, H, l: lv, water: sea, harbours: plan.harbours, objects: plan.objects, objectEntry, playerStarts: playerStarts.filter(s => (s.l || 0) === lv), blocked, waysOver, waysFrom });
			if (m.boats || m.dry) console.error(`[gen] level ${lv}: seas whose harbour was taken away or shut in: ${m.boats} given a boat, ${m.dry} with no shore a hero comes to left empty`);
			if (m.freed || m.stuck) console.error(`[gen] level ${lv}: starts with no way off their island: ${m.freed || 0} given a boat, ${m.stuck || 0} with no shore for one`);
			plan.harbours = m.harbours;
			if (plan.harbours.length) fillWater({ W, H, l: plan.levelIndex, water: plan.p.water, harbours: plan.harbours,
				rng: xorshift(((params.seed || 1) ^ 0x7a7e2) >>> 0), p: plan.p,
				objects: plan.objects, objectEntry, zone: plan.zone });
		}

	// underground floor nothing uses becomes rock, as the engine's does (emptyrock.js)
	for (let l = 0; l < levels; l++) {
		const pl = plans[l];
		if (!pl.openMask || !(pl.p && pl.p.caveChecker)) continue;
		const r = require('./emptyrock').emptyToRock(pl, W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells,
			o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2)), pl.p.caveChecker);
		if (r) console.error(`[gen] level ${l}: ${r.turned} empty floor tile(s) turned to rock (${r.restored} kept to hold ways open, ${r.scenery} scenery removed)` + (r.fit ? `, art ${r.fit.before} -> ${r.fit.after}` : ''));
	}
	// small scenery hugging a cave wall becomes part of the wall, as the engine's rock does (caverock.js)
	for (let l = 0; l < levels; l++) {
		const pl = plans[l];
		if (!pl.openMask || !(pl.p && pl.p.caveChecker)) continue;
		const n = require('./caverock').sceneryToRock(pl, W, H, l,
			o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask && !o.template.mask.some(r => /[AT]/.test(r)),
			blockingCells, pl.p.caveChecker);
		if (n) console.error(`[gen] level ${l}: ${n} small scenery piece(s) against the cave wall turned to rock`);
	}
	// no cave floor one tile wide (thinFloorWiden), then no rock one tile wide (thinRockToFloor)
	if (process.env.VMAPGEN_THIN_FLOOR !== '0')
		for (let l = 0; l < levels; l++) {
			const r = thinFloorWiden(plans[l], l, W, H, blocked, rng);
			if (r.widened || r.covered || r.left) console.error(`[gen] level ${l}: cave floor one tile wide: ${r.widened} tile(s) of rock beside it opened, ${r.covered} turned to floor under an obstacle, ${r.left} left`);
		}
	if (process.env.VMAPGEN_THIN_ROCK !== '0')
		for (let l = 0; l < levels; l++) {
			const r = thinRockToFloor(plans[l], l, W, H, rng);
			if (r.turned || r.left) console.error(`[gen] level ${l}: rock one tile wide: ${r.turned} tile(s) turned to floor under an obstacle, ${r.left} left`);
		}
	// A crossroads island left to boats (water.js hubCells) carries a zone's scenery on a few hundred tiles: on the islands test's Jebus
	// Cross (72x72, Mediterranean, seed 8) mountains and hills covered 95 of the island's 225 tiles, and every player reached 101 to 117,
	// against the test's half (the lead, 2026-10-16: the one failing suite test). Scenery comes off it, the biggest piece first, until it
	// covers at most 30% of the island's ground. VMAPGEN_HUB_ISLE_SCENERY=0 skips it; a number sets the share.
	const isleShare = process.env.VMAPGEN_HUB_ISLE_SCENERY !== undefined ? Number(process.env.VMAPGEN_HUB_ISLE_SCENERY) : 0.3;
	if (isleShare > 0 && plans[0] && plans[0].p && plans[0].p.hubCells && plans[0].p.hubCells.length) {
		const pl = plans[0], wet = pl.p.water, isle = new Uint8Array(W * H), q = [];
		for (const c of pl.p.hubCells) if (!(wet && wet[c]) && !isle[c]) { isle[c] = 1; q.push(c); }
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const nx = x + dx, ny = y + dy, m = ny * W + nx;
				if (nx >= 0 && ny >= 0 && nx < W && ny < H && !isle[m] && !(wet && wet[m])) { isle[m] = 1; q.push(m); }
			}
		}
		const ground = q.length;
		const decor = o => (o.l || 0) === 0 && diagIsDecor(o);
		const onIsle = o => blockingCells(o.template, o.x, o.y).filter(([a2, b2]) => a2 >= 0 && b2 >= 0 && a2 < W && b2 < H && isle[b2 * W + a2]).length;
		let covered = 0;
		for (let c = 0; c < W * H; c++) if (isle[c] && (blocked[c] & OCCUPIED)) covered++;
		const pieces = pl.objects.filter(o => decor(o) && onIsle(o) > 0).sort((p2, q2) => onIsle(q2) - onIsle(p2));
		let gone = 0;
		for (const o of pieces) {
			if (covered <= isleShare * ground) break;
			const before = blockingCells(o.template, o.x, o.y).filter(([a2, b2]) => a2 >= 0 && b2 >= 0 && a2 < W && b2 < H && isle[b2 * W + a2] && (blocked[b2 * W + a2] & OCCUPIED)).length;
			clearScenery(pl, 0, W, H, blocked, { gone: new Set([o]) });
			const after = blockingCells(o.template, o.x, o.y).filter(([a2, b2]) => a2 >= 0 && b2 >= 0 && a2 < W && b2 < H && isle[b2 * W + a2] && (blocked[b2 * W + a2] & OCCUPIED)).length;
			covered -= before - after; gone++;
		}
		if (gone) console.error(`[gen] level 0: scenery taken off the crossroads island: ${gone} piece(s), ${covered} of its ${ground} tiles still covered`);
	}
	// the retile, the empty floor turned to rock and the cave wall's scenery came after the last seal sweep: one more, so no
	// part of a level they closed off stays closed (K's 252 line, 2026-10-05: an alchemist's lab and a library shut in)
	for (let l = 0; l < levels; l++) {
		const opened = openSealedByObjects(plans[l].objects, W, H, l, blocked,
			l > 0 ? (plans[l].entrances || []) : startsOn(l), null, plans[l].links,
			plans[l].p.water, l > 0, plans[l].zone, !plans[l].p.zonePlan, { filled: true, seaShores: Math.round(Number(plans[l].p.waterShape)) === 3 });
		if (opened) console.error(`[gen] level ${l}: removed ${opened} scenery object(s) that the late passes sealed part of the level off with`);
		guardDugBorders(plans[l].objects, l, W, H, blocked, plans[l].zone, plans[l].p, params.seed);
	}
	// the gold floor once more: this sweep removes an object it finds sealed in a pocket, and a floor mine laid over interior scenery can be that object
	// (S484, Classic 108 four players mine lever 0 seed 3: the floor added 3, "pocket pass removed mine at (74,13)", the map had 2; the larger zones of 963ffaa
	// made it show). Nothing is drawn from the stream when the floor still stands. VMAPGEN_GOLD_FLOOR=0 turns it off with the first call.
	{
		const r = ensureGoldMines(plans, W, H, blocked, p, rng);
		if (r) console.error(`[gen] gold floor after the late seal sweep: ${r}`);
	}
	// a start zone no player takes keeps its neutral town (S037): the fill's town can find no room in a thin zone on a small map; set where room is, after the sweeps
	{
		const r = ensureSpareTowns(plans, W, H, blocked, p);
		if (r) console.error(`[gen] spare start zones: ${r}`);
	}
	// empty ground shut in by scenery is filled with scenery (fillEmptyPockets)
	for (let l = 0; l < levels; l++) {
		const r = fillEmptyPockets(plans[l], l, W, H, blocked, rng);
		if (r.pockets) console.error(`[gen] level ${l}: ${r.pockets} empty pocket(s) shut in by scenery filled, ${r.tiles} tile(s), ${r.left} left open`);
	}
	// Dear pickups a hero walks to trade places with cheap ones only a fight reaches (lootswap.js)
	if (process.env.VMAPGEN_LOOT_SWAP !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./lootswap').swapLoot(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells);
			if (r.swapped || r.moved) console.error(`[gen] level ${l}: ${r.swapped} open dear pickup(s) traded places with guarded cheap ones (${r.guards} guard pair(s) traded too), ${r.moved || 0} moved into a guarded pocket`);
		}
	// no guard stands where its ring covers a town's doorstep (guardsOffDoorsteps)
	if (process.env.VMAPGEN_DOORSTEP_GUARDS !== '0')
		for (let l = 0; l < levels; l++) {
			const r = guardsOffDoorsteps(plans[l], l, W, H, blocked);
			if (r.moved || r.left || r.removed) console.error(`[gen] level ${l}: guards on a town's doorstep: ${r.moved} moved, ${r.removed || 0} removed, ${r.left} left`);
			const w = ownTownWays(plans[l], l, W, H, blocked);
			if (w.moved || w.left || w.removed) console.error(`[gen] level ${l}: guards on the way from a start to its zone's other towns: ${w.moved} moved, ${w.removed || 0} removed, ${w.left} left`);
		}
	if (process.env.VMAPGEN_RING_TRACE) console.error('[ringpass] before pileseal ' + plans.map(pl => pl.objects.filter(o => o.__ring).length).join('/'));
	// A valuable pile a hero reaches without a fight moves into a dead end of its zone with its guard at the mouth (pileseal.js;
	// the engine lays guarded piles only where they close, no switch)
	for (let l = 0; l < levels; l++) {
		const r = require('./pileseal').sealPiles(plans[l], W, H, l, blocked, {
			OCCUPIED, RESERVED, APPROACH, blockingCells, visitableCells, footprintFits, footprintBlock, markApproach,
			objectEntry, monsterTpl: require('./content').FILL_TYPES.creeps[0].tpl, monsterOptions,
			rng: xorshift(((params.seed || 1) ^ 0x51ea) + l * 977 >>> 0),
			calm: process.env.VMAPGEN_SEAL_CALM === '0' ? null : makeCalmLoss(plans[l], l, W, H, blocked) });
		console.error(`[gen] level ${l}: valuable piles open to a hero: ${r.open}, ${r.moved} moved into a dead end behind a guard, ${r.left} with no dead end ${JSON.stringify(r.why)}`);
	}
	// A guard on every high-class pile a hero takes without a fight (guardhigh.js; the base game's behaviour, no switch)
	for (let l = 0; l < levels; l++) {
		const r = require('./guardhigh').guardHigh(plans[l], W, H, l, blocked, {
			OCCUPIED, RESERVED, APPROACH, blockingCells, visitableCells, allowedDirs, footprintFits, footprintBlock, markApproach,
			objectEntry, monsterTpl: require('./content').FILL_TYPES.creeps[0].tpl, monsterOptions,
			rng: xorshift(((params.seed || 1) ^ 0x6a2d) + l * 977 >>> 0) });
		console.error(`[gen] level ${l}: high loot a hero takes without a fight: ${r.open} pile(s), ${r.guarded} guarded, ${r.left} with no tile for a guard ${JSON.stringify(r.why || {})}`);
		// a pile no guard can stand beside (its only tile would put the ring on a town's doorstep) trades places with a guarded cheap one: the trade
		// before ran on a layout where its pocket was still shut (the Opus Reviewer's R28: a Pandora's box at (44,51) beside the preserve at (45,48),
		// seed 670084743)
		if (r.left && process.env.VMAPGEN_LOOT_SWAP !== '0') {
			const s = require('./lootswap').swapLoot(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells, { anyZone: true });
			if (s.swapped || s.moved) console.error(`[gen] level ${l}: after the guard pass, ${s.swapped} open dear pickup(s) traded places with guarded cheap ones, ${s.moved || 0} moved into a guarded pocket`);
		}
	}
	// No pickup under a monster's sprite (declip.js; VMAPGEN_DECLIP=0 skips it)
	if (process.env.VMAPGEN_DECLIP !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./declip').declipMonsters(plans[l], W, H, l, blocked, blockingCells, require('./content').footprintCells);
			if (r.moved || r.left || r.swapped) console.error(`[gen] level ${l}: ${r.moved} pickup(s) moved out from under a monster's sprite, ${r.swapped || 0} dear one(s) traded places with a cheap one in sight, ${r.left} left`);
		}
	// every dear object with a monster beside it (guardDearLoot)
	if (process.env.VMAPGEN_DEAR_GUARD !== '0' && (params.guardTreasure === undefined || Number(params.guardTreasure) !== 0)
		&& (params.lootGuardWeight === undefined || Number(params.lootGuardWeight) > 0))
		for (let l = 0; l < levels; l++) {
			const r = guardDearLoot(plans[l], l, W, H, blocked, plans[l].p || params, rng);
			if (r.posted || r.left || r.moved) console.error(`[gen] level ${l}: dear loot and dwellings with no monster beside them: ${r.posted} guard(s) posted beside them, ${r.moved || 0} pile(s) moved into a guard's ring, ${r.left} left`);
		}
	// Every tile a dwelling or a dear pile is visited from is taken, in a monster's ring or closed by a terrain blocker, so a flyer meets a guard too
	// (K, 2026-10-06: guard, loot, guard, wall; the gaps closed with blockers, not more guards)
	const approachClosing = l => {
		const r = require('./approachclose').closeApproaches(plans[l], l, W, H, blocked, plans[l].p || params, {
			OCCUPIED, RESERVED, APPROACH, markApproach, blockingCells, visitableCells, allowedDirs, footprintBlock, footprintFits, objectEntry, singleTemplate, startWayCells,
			monsterTpl: OBJECT_TEMPLATES.randomMonster, monsterOptions, scaledAmount: require('./content').scaledAmount, lootGuard: require('./content').lootGuard, zoneGuardPool: require('./content').zoneGuardPool,
			rng: xorshift(((params.seed || 1) ^ 0x3c71) + l * 977 >>> 0) });
		if (r.objects) console.error(`[gen] level ${l}: dwellings and dear piles with an open approach: ${r.objects}; ${r.closed} tile(s) closed with a blocker, ${r.posted} guard(s) posted (${r.first || 0} first), ${r.left} left open ${JSON.stringify(r.why)}; into a ring ${r.intoRing || 0}, ways beside a guard closed ${r.closedBeside || 0} (guards re-sited for banks and mines ${r.resitedBeside || 0}, cheap piles into a ring ${r.cheapIntoRing || 0}), guards re-sited ${r.resited || 0}, spread ${r.spread || 0}; thinned ${r.thinned}, merged ${r.merged} (${r.moved} piles moved), pairs ${r.pairs} ${JSON.stringify(r.why3)}; flyer tiles walled ${r.flyerWalled || 0}, taken by a guard ${r.flyerShut || 0}, left ${r.flyerLeft || 0}`);
		const pg = require('./approachclose').raisePandoraGuards(plans[l], l, W, H, plans[l].p || params, { rng: xorshift(((params.seed || 1) ^ 0x7d19) + l * 977 >>> 0) });
		if (pg.raised) console.error(`[gen] level ${l}: Pandora's boxes with a guard under the engine's strength: ${pg.raised} of ${pg.boxes} raised`);
		// the guards just posted keep off the doorsteps and the ways from a start to its zone's other towns, as the earlier ones were made to
		// always: the dear-loot guards beside a road and the flyer step's guards come after the earlier check too (36x36 eight players seed 901: a start's second town behind a guard)
		{
			const g1 = guardsOffDoorsteps(plans[l], l, W, H, blocked), g2 = ownTownWays(plans[l], l, W, H, blocked);
			if (g1.moved || g1.removed || g2.moved || g2.removed) console.error(`[gen] level ${l}: after the approach closing, guards moved or taken off a doorstep or a start's way: ${g1.moved + g2.moved} moved, ${(g1.removed || 0) + (g2.removed || 0)} removed`);
		}
		// and once more after those last guard moves: a major traded into a pocket whose guard this step then moved off a start's way stood open
		// beside the road (36x36 eight players a36p8, (25,4), the Opus Reviewer's R21)
		if (process.env.VMAPGEN_LOOT_SWAP !== '0') {
			const s = require('./lootswap').swapLoot(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells, { anyZone: true });
			if (s.swapped || s.moved) console.error(`[gen] level ${l}: after the last guard moves, ${s.swapped} open dear pickup(s) traded places with guarded cheap ones, ${s.moved || 0} moved into a guarded pocket`);
		}
		// S432: the trades above put a dear box beside the weak stack of the cheap pile it traded with (a 24,000 box beside a stack worth 0.5 of it): a free-layout box whose nearest stack is worth less than the box
		// takes that stack's place with the guard the engine's rule gives its value. VMAPGEN_PANDORA_ALWAYS=0 off.
		if (process.env.VMAPGEN_PANDORA_ALWAYS !== '0' && !(plans[l].p && plans[l].p.zonePlan)) {
			const r = ensureBoxGuards(plans[l], l, params.seed);
			if (r.upgraded) console.error(`[gen] level ${l}: ${r.upgraded} Pandora's box guard(s) below the box's value made worth it (${r.checked} boxes read)`);
		}
	};
	if (process.env.VMAPGEN_DEAR_GUARD !== '0' && (params.guardTreasure === undefined || Number(params.guardTreasure) !== 0)
		&& (params.lootGuardWeight === undefined || Number(params.lootGuardWeight) > 0))
		for (let l = 0; l < levels; l++) approachClosing(l);
	// Open stretches with no loot in them get a pile of their zone (fillBareWindows)
	for (let l = 0; l < levels; l++) {
		const r = fillBareWindows(plans[l], l, W, H, blocked, plans[l].p || params);
		if (r.added || r.lifted || r.floor) console.error(`[gen] level ${l}: loot-free stretches of ground given a pile: ${r.added}; sparse stretches lifted by ${r.lifted} pile(s)${r.floor ? `; ${r.floor} pile(s) for zones under one object a 100 tiles` : ''}`);
	}
	if (process.env.VMAPGEN_RING_TRACE) console.error('[ringpass] before roadrepair ' + plans.map(pl => pl.objects.filter(o => o.__ring).length).join('/'));
	if (process.env.VMAPGEN_RING_TRACE) for (const pl of plans) { const hv = pl.objects.filter(o => /^(randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact)$/.test(o.type)); console.error('[ringpiles] high ' + hv.length + ', walled where laid ' + hv.filter(o => o.__walled && o.__walled[0] === o.x && o.__walled[1] === o.y).length + ', walled then moved ' + hv.filter(o => o.__walled && (o.__walled[0] !== o.x || o.__walled[1] !== o.y)).length + ', never walled ' + hv.filter(o => !o.__walled).length); }
	if (process.env.VMAPGEN_RING_DUMP) require('fs').writeFileSync(process.env.VMAPGEN_RING_DUMP, JSON.stringify(plans.map((pl, l) => pl.objects.filter(o => /^(randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|spellScroll)$/.test(o.type)).map(o => ({ l, type: o.type, at: [o.x, o.y], walled: o.__walled || null, guardAt: o.__guardAt || null, ring: (o.__ringLog || []).map(([x, y, k]) => [x, y, k, pl.openMask ? pl.openMask[y * W + x] : -1]), guardThere: !!(o.__guardAt && pl.objects.some(m => /^(monster|randomMonster)/.test(m.type) && m.x === o.__guardAt[0] && m.y === o.__guardAt[1])) }))).flat()));
	// The roads' last word, on the final layout: no end at nothing (roadrepair.js)
	if (process.env.VMAPGEN_ROAD_REPAIR !== '0' && process.env.VMAPGEN_ROAD_SPLINES === '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./roadrepair').roadRepair(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells,
				o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask && !o.template.mask.some(r => /[AT]/.test(r)));
			console.error(`[gen] level ${l}: road repair joined ${r.joined} tile(s), cut ${r.cut} dead-end tile(s); ${plans[l].roadCells.size} road tiles`);
		}
	// Every road net joined to the starts' (roadweb.js): the engine's maps have one net with every town on it
	{
		const r = process.env.VMAPGEN_ROAD_SPLINES !== '0' ? { joined: 0 } : require('./roadweb').joinRoadNets(plans, W, H, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells);
		if (r.joined) console.error(`[gen] road web: ${r.joined} road tile(s) joined the road nets to the starts' in ${r.rounds} round(s)`);
	}
	// The road spline layer drew an edge to every held gate site before the gates were placed; a link whose pair landed
	// elsewhere, or became monoliths, leaves that edge leading to nothing. Its own tiles (not shared with another edge)
	// go; the rest of the tree stays. Part of the layer: it only takes back what it drew (VMAPGEN_ROAD_SPLINES=1).
	if (process.env.VMAPGEN_ROAD_SPLINES !== '0' && process.env.VMAPGEN_ROAD_TAKEBACK !== '0')
		for (let l = 0; l < levels; l++) {
			const pl = plans[l], edges = pl.roadEdges || [];
			if (!edges.length || !pl.roadCells) continue;
			const ends = new Set();
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !/^(town$|randomTown$|subterraneanGate|monolith|mine$)/.test(o.type)) continue;
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) ends.add((vy + dy) * W + vx + dx);
			}
			const guardsAt = new Set();
			for (const o of pl.objects) if ((o.l || 0) === l && /^(randomMonster|monster)/.test(o.type))
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) guardsAt.add((o.y + dy) * W + o.x + dx);
			// from the dead end back to the first junction only: an edge drawn first is also the trunk later edges joined
			const R = pl.roadCells, D4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
			const nb = c => { const x = c % W, y = (c / W) | 0; return D4.map(([dx, dy]) => [x + dx, y + dy]).filter(([a, b2]) => a >= 0 && b2 >= 0 && a < W && b2 < H && R.has(b2 * W + a)).map(([a, b2]) => b2 * W + a); };
			let cut = 0;
			for (const e of edges) {
				if (ends.has(e.end) || guardsAt.has(e.end)) continue;
				let c = e.end;
				for (let k = 0; k < 400 && R.has(c) && !ends.has(c) && !guardsAt.has(c); k++) {
					const n = nb(c);
					if (n.length > 1) break;
					R.delete(c); cut++;
					if (!n.length) break;
					c = n[0];
				}
			}
			// what the trim leaves dangling (a junction whose branch went) is cut back too: every leaf is a node; a guard
			// keeps only the tile it stands on (its 3x3 kept a stub beside a pile's guard, 2026-10-03)
			const holeOn = new Set();
			for (const op of pl.openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) holeOn.add(c);
			const guardOn = new Set();
			for (const o of pl.objects) if ((o.l || 0) === l && /^(randomMonster|monster)/.test(o.type)) guardOn.add(o.y * W + o.x);
			// the tiles a town, gate, monolith or mine is entered from (its template's visitableFrom), and the tile itself: a
			// leaf beside a monolith's blocked side is no end (2026-10-03, the checker's gap at a monolith's flank)
			const realEnds = new Set();
			const endOwner = new Map();   // entrance tile -> its object
			const frontOf = new Set();   // a visiting tile and the tile straight in front of it: where a road to it ends
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !/^(town$|randomTown$|subterraneanGate|monolith|mine$)/.test(o.type)) continue;
				const vf = o.template.visitableFrom || ['+++', '+-+', '+++'];
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) {
					realEnds.add(vy * W + vx); endOwner.set(vy * W + vx, o); frontOf.add(vy * W + vx); if (vy + 1 < H) frontOf.add((vy + 1) * W + vx);
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((vf[dy + 1] || '').charAt(dx + 1) === '+' && vx + dx >= 0 && vy + dy >= 0 && vx + dx < W && vy + dy < H) { realEnds.add((vy + dy) * W + vx + dx); endOwner.set((vy + dy) * W + vx + dx, o); }
				}
			}
			for (const op of pl.openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) { const hx = c % W, hy = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) ends.add((hy + dy) * W + hx + dx); }
			for (let changed = true, g = 0; changed && g < 400; g++) {
				changed = false;
				// an entrance leaf whose one neighbour is another entrance of the same object is a spur beside the way in
				const spur = c => { const n = nb(c); return n.length === 1 && !frontOf.has(c) && endOwner.has(c) && endOwner.get(n[0]) === endOwner.get(c); };
				for (const c of [...R]) if (((!realEnds.has(c) && !holeOn.has(c) && !guardOn.has(c)) || spur(c)) && nb(c).length <= 1) { R.delete(c); cut++; changed = true; }
			}
			// a piece left holding no town, gate, monolith or mine (a doorway's own road with nothing on either side
			// reaching it, 2026-10-03) goes whole
			{
				const seen = new Set();
				for (const c0 of [...R]) {
					if (seen.has(c0)) continue;
					const part = [c0]; seen.add(c0);
					for (let i = 0; i < part.length; i++) for (const m of nb(part[i])) if (!seen.has(m)) { seen.add(m); part.push(m); }
					if (!part.some(c => realEnds.has(c))) for (const c of part) { R.delete(c); cut++; }
				}
			}
			if (cut) console.error(`[gen] level ${l}: road spline edges to link ends never built taken back, ${cut} tile(s)`);
		}
	// A gate or monolith joins a road within 150 tiles. (Before 2026-11-06 Build Road Network Off cut this to 60 and dropped the mines' joins and
	// the town net; Off now only writes no road, so the plan is On's.)
	const teleReach = 150;
	// The last road pass: the road on the visiting tile of every gate and monolith (gateroad.js; VMAPGEN_TELEPORT_ROADS=0 skips it)
	if (process.env.VMAPGEN_TELEPORT_ROADS !== '0' && process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells, { reach: teleReach });
			if (r.onto || r.joined || r.none) console.error(`[gen] level ${l}: road onto the visiting tile of gates and monoliths: ${r.onto} the tile only, ${r.joined} by a longer run, ${r.none} not reached${r.prisonMoved ? `, ${r.prisonMoved} prison(s) moved off the run` : ''}`);
		}
	// The engine's mines stand on a road 19 to 35% of the time (tier-1 subset: road_mine_at engine 0.19, ours 0.02; its roads run to the
	// mines of a zone with fewer than two road nodes); a mine here joins the road net within 30 tiles with that chance, over free floor
	// S654: on a template map the engine's own rule stands in place of the chance (RoadPlacer::connectRoads: a zone's road nodes are its towns and its link ends with a road; under two of them its mines become
	// nodes, else no road runs to a mine). The four templates K plays have no such zone: a mine's door has a road on 1 to 4 percent of the engine's mines there, by chance, ours 27 on Golems Aplenty and 16 on
	// Coldshadow's Fantasy, 6 side roads a Golems map against none (2026-12-21). S610's gold mine rule below stays as it is. A free layout has no links to count and keeps the chance.
	const mineRoadZone = l => {
		const zp = plans[l].p && plans[l].p.zonePlan, zone = plans[l].zone;
		if (!zp || !zp.connections || !zone) return null;
		const nodes = new Map(), add = i => nodes.set(i, (nodes.get(i) || 0) + 1);
		for (const c of zp.connections) for (const r of c.road === false || /fictive|repulsive/i.test(c.type || '') ? [] : [c.aRef, c.bRef]) if (r && r.l === l) add(r.i);
		const zoneOf = o => { const at = visitableCells(o.template, o.x, o.y).find(([x, y]) => x >= 0 && y >= 0 && x < W && y < H); return at ? zone[at[1] * W + at[0]] : -1; };
		for (const o of plans[l].objects) if ((o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type)) add(zoneOf(o));
		return o => (nodes.get(zoneOf(o)) || 0) < 2;
	};
	const roadsOff = false;
	if (process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells,
				{ types: /^(mine|abandonedMine)$/, reach: 30, chance: 0.2, only: mineRoadZone(l), overGuards: false, rng: xorshift(((params.seed || 1) ^ 0x31ae5) + l * 7919 >>> 0),
						// S610: a gold mine a road passes within 4 tiles of is joined to it (K: "roads do not properly lead to gold mines"); no switch
						near: { subtype: 'goldMine', within: 4 } });
			if (r.onto || r.joined) console.error(`[gen] level ${l}: mines on the road net: ${r.onto} beside it, ${r.joined} by a longer run`);
		}
	// Two road pieces with an end four steps or fewer from each other over walkable ground are joined (gateroad.js closeRoadGaps;
	// VMAPGEN_ROAD_GAPS=0 skips it)
	if (process.env.VMAPGEN_ROAD_GAPS !== '0' && process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').closeRoadGaps(plans[l], W, H, l, blocked, OCCUPIED, blockingCells);
			if (r.joined) console.error(`[gen] level ${l}: road gaps of four tiles or fewer closed: ${r.joined}`);
		}
	// A road that ends at nothing is taken back to its junction (gateroad.js trimRoadStubs; VMAPGEN_ROAD_TRIM=0 skips it)
	if (process.env.VMAPGEN_ROAD_TRIM !== '0' && process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').trimRoadStubs(plans[l], W, H, l, visitableCells, blockingCells, allowedDirs);
			if (r.cut) console.error(`[gen] level ${l}: road ends at nothing taken back: ${r.cut} tile(s)`);
		}
	// A town with no road at its door joins the road of its own zone (gateroad.js joinBareTowns)
	if (process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const f = require('./gateroad').openTownFronts(plans[l], W, H, l, blocked, { OCCUPIED, visitableCells, blockingCells, clearScenery,
				isDecor: o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2)) });
			if (f.cleared || f.rock || f.water || f.left) console.error(`[gen] level ${l}: the tile in front of a town's entrance: ${f.cleared} scenery piece(s) cleared, ${f.rock} rock tile(s) opened, ${f.water} water tile(s) made land, ${f.left} left`);
			const r = require('./gateroad').joinBareTowns(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, roadsOff, blockingCells, { noCorner: true });
			if (r.joined || r.left) console.error(`[gen] level ${l}: towns with no road at the door: ${r.joined} joined to their zone's road${r.toObject ? ` (${r.toObject} of them to an object in a zone with no road)` : ''}, ${r.left} left`);
			if (r.left) {
				const w = clearWayToRoad(plans[l], l, W, H, blocked);
				// the second call runs after any clearing, and settles for corner-only steps where nothing straight was opened (the Opus Reviewer's R27)
				{
					if (w.cleared || w.rock) console.error(`[gen] level ${l}: scenery cleared on the way from ${w.towns} town(s) to a road: ${w.cleared} piece(s)`);
					const r2 = require('./gateroad').joinBareTowns(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, roadsOff, blockingCells);
					if (r2.joined) console.error(`[gen] level ${l}: towns joined to a road after the clearing: ${r2.joined}, ${r2.left} left`);
				}
			}
		}
	// The road passes after the gates' and monoliths' own (the mines' roads, the gap close, the trim, the towns' join) can leave a road within
	// reach of an end that had none when its pass ran: the gate of 144x144 two levels seed 3 (K's mods) stood 40 steps from a road laid after it.
	// Once more, for the ends still without one. VMAPGEN_TELEPORT_ROADS=0 skips it.
	if (process.env.VMAPGEN_TELEPORT_ROADS !== '0' && process.env.VMAPGEN_ROAD_SPLINES !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells, { reach: teleReach });
			if (r.onto || r.joined) console.error(`[gen] level ${l}: road onto the visiting tile of gates and monoliths, again after the late roads: ${r.onto} the tile only, ${r.joined} by a longer run`);
		}
	// A road passes an object and does not run through it: the road behind a monolith, a gate or a mine goes round its footprint to the tiles it is entered from
	require('./gateroad').pickPortalRoads(plans, params.seed || 1);   // a portal placed after the first pick takes its partner's choice or its own
	for (let l = 0; l < levels; l++) {
		const pp = require('./gateroad').portalPictureRoads(plans[l], W, H, l, blocked, { visitableCells, allowedDirs });
		if (pp.cut || pp.left) console.error(`[gen] level ${l}: road taken off the picture of gates and monoliths: ${pp.tiles} tile(s) at ${pp.cut} portal(s), ${pp.joined} joined round, ${pp.left} left`);
		// the arm that led to a portal with no road now ends at nothing: taken back to its junction
		if (pp.cut && process.env.VMAPGEN_ROAD_TRIM !== '0') require('./gateroad').trimRoadStubs(plans[l], W, H, l, visitableCells, blockingCells, allowedDirs);
		const r = require('./gateroad').roadsPastObjects(plans[l], W, H, l, blocked, { OCCUPIED, visitableCells, blockingCells, allowedDirs });
		if (r.fixed || r.left) console.error(`[gen] level ${l}: roads that ran through an object, taken round it: ${r.fixed}, ${r.left} left`);
	// the arms the bypass left hanging go back to their junction, as every road end is judged (the trim before)
	if (r.fixed && process.env.VMAPGEN_ROAD_TRIM !== '0') require('./gateroad').trimRoadStubs(plans[l], W, H, l, visitableCells, blockingCells, allowedDirs);
	// and no 2x2 block of road (roads are one tile wide)
	const th = require('./gateroad').thinRoadBlocks(plans[l], W, H, l, { visitableCells });
	if (th.thinned) console.error(`[gen] level ${l}: road tiles taken out of 2x2 blocks: ${th.thinned}`);
	// and no step that touches at a corner only (the game draws both tiles as dead ends there: a gap in the road; gateroad.js closeDiagonalSteps)
	if (process.env.VMAPGEN_ROAD_DIAG !== '0') {
		// the front tiles of this level's gold mines: a blocker there is what keeps the mine closed to a walker, and the corner pass does not clear it
		const protect = new Set();
		for (const o of plans[l].objects) {
			if ((o.l || 0) !== l || o.type !== 'mine' || o.subtype !== 'goldMine' || !o.template || !o.template.mask) continue;
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) protect.add(y * W + x); }
		}
		const dg = require('./gateroad').closeDiagonalSteps(plans[l], W, H, l, blocked, OCCUPIED, blockingCells, { clearScenery, visitableCells, isDecor: diagIsDecor, protect });
		if (dg.closed || dg.left) console.error(`[gen] level ${l}: road steps that met at a corner only: ${dg.closed} joined by a tile beside them (${dg.cleared} scenery piece(s) cleared), ${dg.left} left${dg.offVisit ? `, ${dg.offVisit} taken off a building's visiting tile` : ''}`);
	}
	// and no road piece that serves one place only (gateroad.js lonePieces)
	if (process.env.VMAPGEN_ROAD_LONE !== '0') {
		const lp = require('./gateroad').lonePieces(plans[l], W, H, l, visitableCells);
		if (lp.pieces) console.error(`[gen] level ${l}: road pieces that serve one place only, taken up: ${lp.pieces} (${lp.cut} tile(s))`);
		// a gate or monolith whose road was such a piece runs to the net now: the teleport pass took a road tile beside it as joined, even one
		// leading nowhere (the Reviewer's maps2_d144p2u, the monolith (85,49,L1), 7 tiles joined to nothing; mapsight teleport off road)
		if (lp.pieces && process.env.VMAPGEN_TELEPORT_ROADS !== '0') {
			const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells, { reach: teleReach });
			if (r.joined || r.none) console.error(`[gen] level ${l}: gates and monoliths whose road was taken up: ${r.joined} run to the road net, ${r.none} not reached${r.prisonMoved ? `, ${r.prisonMoved} prison(s) moved off the run` : ''}`);
		}
	}
	// The loop pass once more, after every road pass that came after it (K, 2026-10-31: "weird loops abound in the mapgen version i have installed"; a
	// small square ring round a monolith's guard). The late loop pass in the zone join runs before teleportRoads, joinBareTowns, roadsPastObjects
	// and closeDiagonalSteps, and each of those can close a ring (Opus Map Vision's traces: pw_010 closeDiagonalSteps, pw_054 joinBareTowns with a gate
	// stub, pw_062 and K's map roadsPastObjects): 37 small closed loops on 25 of the 0.3.20 grid's 98 maps, none on stock's 98. The same keep set as
	// that pass: the tiles towns, gates and monoliths are visited from and the road tile below each, guards' tiles, doorway holes.
	// VMAPGEN_LAST_LOOPS=0 skips it.
	if (process.env.VMAPGEN_LAST_LOOPS !== '0' && plans[l].roadCells && plans[l].roadCells.size) {
		const R = plans[l].roadCells, zl = plans[l].zone;
		const keepLast = new Set(plans[l].objects.filter(o => (o.l || 0) === l && /^(randomMonster|monster)/.test(o.type)).map(o => o.y * W + o.x));
		for (const o of plans[l].objects) {
			if ((o.l || 0) !== l || !o.template || !/^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) continue;
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { keepLast.add(vy * W + vx); for (const [dx, dy] of (o.template.visitableFrom ? require('./content').allowedDirs(o.template) : [[0, 1]])) { const sx = vx + dx, sy = vy + dy; if (sx >= 0 && sy >= 0 && sx < W && sy < H && R.has(sy * W + sx)) keepLast.add(sy * W + sx); } }   // as keepAll above
		}
		for (const op of plans[l].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) keepLast.add(c);
		const lc = require('./roadsplines').breakLoops(R, W, H, keepLast, Number(process.env.VMAPGEN_LATE_LOOP || 40), zl ? c => zl[c] : null);
		if (lc) console.error(`[gen] level ${l}: small road loops the last road passes closed, broken: ${lc} tile(s)`);
	}
	}
	// A building no hero can step into: every tile it is entered from is covered by scenery, another building or a monolith's own tile
	// (K, 2026-10-11: the two-way monolith blocking the gem pond, 108x108 four players seed 321088871, the pond (46,44) entered only from the
	// monolith's door (45,45), its blocked corner (46,45) and a hills piece (47,45)). Scenery on an entry tile is cleared, before the late
	// zone join and the guard passes, so the opened way is joined and guarded. VMAPGEN_OPEN_SHUT=0 skips it.
	if (process.env.VMAPGEN_OPEN_SHUT !== '0')
		for (let l = 0; l < levels; l++) {
			const r = openShutEntries(plans[l], l, W, H, blocked);
			if (r.opened || r.left) console.error(`[gen] level ${l}: buildings with no way in: ${r.opened} opened (scenery cleared), ${r.left} left`);
		}
	// The zones' pieces once more, now that everything stands: the scenery retile, the banks and the guard moves come after the join before the
	// sweep and can shut a cave chamber's mouth (K's mods, 144x144 two levels, seed 6: zone 18 on level 1, a chamber of 178 tiles with 28 objects
	// behind two scenery pieces and a bank; mapsight split zones). The same join: scenery cleared, rock carved, a building only when nothing
	// cheaper joins. VMAPGEN_JOIN_LATE=0 skips it.
	if (process.env.VMAPGEN_JOIN_LATE !== '0' && process.env.VMAPGEN_JOIN_WAYS !== '0')
		for (let l = 0; l < levels; l++) {
			const r = joinZoneWaysIn(plans[l], l, W, H, blocked);
			if (r.joined || r.left) console.error(`[gen] level ${l}: zone pieces joined again at the end: ${r.joined} (${r.rock} rock tile(s) carved, ${r.cleared} scenery piece(s) cleared${r.demolished ? `, ${r.demolished} building tile(s) given up` : ''}${r.across ? `, ${r.across} across a line with an unlinked zone` : ''}), ${r.left} left`);
		}
	// The dear piles the late passes opened (a road pass cleared the scenery in front of a town and opened a major's pocket beside the road:
	// 36x36 eight players a36p8, (25,4), the Opus Reviewer's R21): a guard where one fits, else a trade with a guarded cheap pickup
	if (process.env.VMAPGEN_FINAL_DEAR !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./guardhigh').guardHigh(plans[l], W, H, l, blocked, {
				OCCUPIED, RESERVED, APPROACH, blockingCells, visitableCells, allowedDirs, footprintFits, footprintBlock, markApproach,
				objectEntry, monsterTpl: require('./content').FILL_TYPES.creeps[0].tpl, monsterOptions,
				rng: xorshift(((params.seed || 1) ^ 0x6a2e) + l * 977 >>> 0) });
			const s = process.env.VMAPGEN_LOOT_SWAP !== '0' ? require('./lootswap').swapLoot(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells, { anyZone: true }) : {};
			if (r.guarded || s.swapped || s.moved) console.error(`[gen] level ${l}: dear piles open after the late passes: ${r.guarded} guarded, ${s.swapped || 0} traded with guarded cheap ones, ${s.moved || 0} moved into a guarded pocket`);
		}
	// last: every walk between two zones that meets no guard is a doorway the links leave free (guardZoneJoins)
	if (process.env.VMAPGEN_ZONE_JOINS !== '0')
		for (let l = 0; l < levels; l++) {
			const pz = plans[l].p || params;
			const r = guardZoneJoins(plans[l], l, W, H, blocked, pz, params.seed, Number(pz.guardBottlenecks) === 0);
			if (r.crossings) console.error(`[gen] level ${l}: zone joins with no fight the links do not make: ${r.crossings} step(s), ${r.posted} guard(s) posted, ${r.closed || 0} closed with scenery, ${r.left} step(s) left`);
		}
	// a start walks to the gate's floor of ground with no fight: the guards whose rings cover a compact piece of its ground move off it (startGroundCells). VMAPGEN_START_WALK=0 skips it.
	// The floor also takes half the best start's ring-free ground, on any level (VMAPGEN_START_PEER, the share; 0 off): the seats of a map
	// within twice each other where the guards can be moved (the start-walk-fairness ticket's limit is 2.2, the engine's largest 2.12).
	const peerShare = process.env.VMAPGEN_START_PEER !== undefined ? Math.max(0, Number(process.env.VMAPGEN_START_PEER) || 0) : 0.5;
	let bestWalk = 0;
	if (process.env.VMAPGEN_START_WALK !== '0' && peerShare > 0)
		for (let l = 0; l < levels; l++) for (const w of startGroundCells(plans[l], l, W, H, blocked, { measure: true }).walks) bestWalk = Math.max(bestWalk, w);
	// A stack that stays where it stood (beside a mine or a dwelling with no tile to go to, or on a zone line) still cuts the start's ground,
	// so the floor is grown again round its ring, up to four rounds (panel N tb144x2 s7407: red's piece of 419 tiles was cut at (19,7) and
	// (20,14), a dwelling's and a pile's stacks with no tile to go to, and red walked 163 tiles by day 7 against blue's 592).
	// Where the ground grown round them still falls short of the floor, they go, as a start's near piles do in the engine (1.2% guarded
	// within 4 tiles on its 108 maps), but a mine's stack and one on a zone line stay; the object stays, unguarded (s7407: a level 1 shrine
	// and a common dwelling inside red's ground). Where that ground is under the fixed floor (the start is boxed in), every one of them goes, a
	// mine's and a zone line's too (pw_017_144p7f: pink's start zone is about four tiles round its town and its one way out lies in the ring of
	// a link's stack at (73,4); pink walked 3 tiles), but never one on the line between two players' start zones: it keeps one start out of
	// the other's zone (the Opus Reviewer on f4c26fc). VMAPGEN_FLOOR_REGROW=0 is one round.
	// The floor on each level (the rounds below), here with the peer floor; the day-7 passes at the end of planMap call it again with a
	// floor per start (peerOf).
	const floorLevels = peerOf => {
		if (process.env.VMAPGEN_START_WALK !== '0')
		for (let l = 0; l < levels; l++) for (let round = 0, keep = new Map(), cut = false; round < 4; round++) {
			const sg = startGroundCells(plans[l], l, W, H, blocked, peerOf ? { peerOf, keep } : { peer: Math.round(peerShare * bestWalk), keep });
			if (!sg.cells.size) break;
			{
				// the day-7 passes (peerOf): a moved stack keeps two tiles from every other (the Opus Reviewer on f81c614, no144x2 s8310: a minotaur
				// king set beside another stack)
				const r = guardsOffDoorsteps(plans[l], l, W, H, blocked, sg.cells, peerOf ? { keep: true, spread: true } : { keep: true });
				// a stack with no tile to go to that guards only small pickups (resources, chests, campfires) goes, the pickups stay free: the engine
				// leaves a start's near piles unguarded (1.2% within 4 tiles on its 108 maps), and in a narrow underground pocket there is no tile
				// clear of the start's ground (r1_16_72p8uf, start (2,4) on level 1: 46 tiles, floor 50; MapGen Dev's c_ug72_p4_s3). A stack beside
				// an artifact, a Pandora's box, a dwelling, a mine or nothing at all (a way's guard) stays, unless its ring lies over the road through the
				// start's ground (below). VMAPGEN_START_WALK_DROP=0 keeps them all.
				let dropped = 0, droppedDear = 0;
				if (process.env.VMAPGEN_START_WALK_DROP !== '0')
					for (const { g, near } of r.stuck || []) {
						// scenery beside it guards nothing; a corpse and a scholar are one-visit rewards of a pile's size (r1_16_72p8uf's (2,9) and (7,2))
						const what = near.filter(o => !DECOR_TYPES_SET.has(o.type));
						// a stack on a zone line holds the link and stays (the Opus Reviewer, pass 79)
						const zg = plans[l].zone, onLink = zg && [-1, 0, 1].some(dy => [-1, 0, 1].some(dx => { const x = g.x + dx, y = g.y + dy; return x >= 0 && y >= 0 && x < W && y < H && zg[y * W + x] >= 0 && zg[y * W + x] !== zg[g.y * W + g.x]; }));
						// and a link end's own guard stays as the generator posted it (K, 2026-10-24; pw_018's gate (83,5) L1 lost its guard here)
						if (onLink || g._endGuard || !plans[l].objects.includes(g)) continue;
						// Where the floor is the start zone's share (sg.scaled: above the fixed floor), a stuck stack beside nothing, dear pickups or a
						// creature bank goes too: on a 144x144 two-level map the level 1 start zones are one-tile cave corridors, every tile beside what a
						// stack guards is beside the way, and the seat walked a fifth of the other's (the start-walk-fairness ticket: no144x2 s8306 a stack
						// guarding nothing at (8,19), red 73 tiles against blue 639; s8307 a high pile's guard at (121,127), blue 190 against 1660; s8302 a
						// bank's guard at (6,29); tb144x2 s7402 with no user mods a spell scroll's at (132,139) and a roamer at (130,128) round a town with
						// no road out). The loot swap below trades the freed dear pickups into guarded pockets; a bank holds its own fight. A mine and a
						// dwelling keep their guards. VMAPGEN_START_WALK_DEAR=0 keeps them all, as before.
						// the day-7 passes (peerOf) take no stack beside a dear pickup or a bank: the loot swap does not always find the freed pickup
						// a guarded pocket (the Opus Reviewer on f81c614, tb144x2 s7404: a royal griffin gone, a spell scroll left unguarded)
						const scaled = sg.scaled && process.env.VMAPGEN_START_WALK_DEAR !== '0', more = scaled && !peerOf;
						if (!what.length) {
							if (scaled) { clearScenery(plans[l], l, W, H, blocked, { gone: new Set([g]) }); droppedDear++; }
							continue;
						}
						if (what.every(o => /^(resource|randomResource|treasureChest|campfire|corpse|scholar)$/.test(o.type))) {
							clearScenery(plans[l], l, W, H, blocked, { gone: new Set([g]) });
							dropped++;
							continue;
						}
						if (more && what.every(o => /^(resource|randomResource|treasureChest|campfire|corpse|scholar|randomArtifact\w*|artifact|pandoraBox|spellScroll|prison|creatureBank)$/.test(o.type))) {
							clearScenery(plans[l], l, W, H, blocked, { gone: new Set([g]) });
							droppedDear++;
						}
					}
				if (droppedDear && process.env.VMAPGEN_LOOT_SWAP !== '0') {
					const s = require('./lootswap').swapLoot(plans[l], W, H, l, blocked, OCCUPIED, REMOVABLE_TYPES, blockingCells, visitableCells, { anyZone: true });
					if (s.swapped || s.moved) console.error(`[gen] level ${l}: dear pickups freed on a start's ground: ${s.swapped} traded places with guarded cheap ones, ${s.moved || 0} moved into a guarded pocket`);
				}
				console.error(`[gen] level ${l}: ${sg.starts} start(s) with too little ground to walk without a fight: ${r.moved} guard(s) moved off it, ${r.left} could not move${dropped ? ` (${dropped} of them, guarding small pickups only, taken away)` : ''}${droppedDear ? ` (${droppedDear} on the start's ground, beside dear pickups, a bank or nothing, taken away)` : ''}`);
				if (process.env.VMAPGEN_FLOOR_REGROW === '0') break;
				let kept = 0;
				const zg = plans[l].zone;
				// the zones under the players' towns on this level
				const homes = new Set(zg ? plans[l].objects.filter(o => (o.l || 0) === l && o.options && o.options.owner && /^(town|randomTown)$/.test(o.type)).map(o => zg[o.y * W + o.x]) : []);
				for (const { g, near } of r.stuck || []) if (plans[l].objects.includes(g) && !keep.has(g)) {
					// a link end's own guard is the link's too (K, 2026-10-24: guards stay where the generator posted them; pw_018's gate (129,14) L1 lost its
					// guard here)
					const link = !!g._endGuard || !!zg && [-1, 0, 1].some(dy => [-1, 0, 1].some(dx => { const x = g.x + dx, y = g.y + dy; return x >= 0 && y >= 0 && x < W && y < H && zg[y * W + x] >= 0 && zg[y * W + x] !== zg[g.y * W + g.x]; }));
					const sides = new Set();
					if (link) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = g.x + dx, y = g.y + dy; if (x >= 0 && y >= 0 && x < W && y < H && zg[y * W + x] >= 0) sides.add(zg[y * W + x]); }
					const players = sides.size > 1 && [...sides].filter(z => homes.has(z)).length > 1;
					keep.set(g, { link, players, mine: (near || []).some(o => /^(mine|abandonedMine)$/.test(o.type)),
						dear: (near || []).some(o => /^(randomArtifact\w*|artifact|pandoraBox|spellScroll|prison|creatureBank|creatureGenerator\w*)$/.test(o.type)) });
					kept++;
				}
				if (kept) continue;
				if (cut || !sg.short) break;
				cut = true;
				let gone = 0;
				for (const [g, k] of keep) if (!k.players && !(peerOf && k.dear) && (sg.boxed || (!k.link && (!k.mine || sg.cut))) && plans[l].objects.includes(g)) { clearScenery(plans[l], l, W, H, blocked, { gone: new Set([g]) }); keep.delete(g); gone++; }
				if (!gone) break;
				console.error(`[gen] level ${l}: ${gone} stack(s) that could not move cut a start off its floor and were taken away`);
			}
		}
	};
	floorLevels(null);
	// a start's own wood and ore behind no stack of level 5 or more (startPrimaryGuards; K, 2026-10-14). VMAPGEN_START_PRIMARY=0 skips it.
	{ const rs = require('./content').roamStats; console.error(`[gen] roaming monsters: ${rs.placed} placed of ${rs.asked} asked (Guarding vs roaming ${Number.isFinite(Number(params.guardShare)) ? Number(params.guardShare) : 1})`); rs.asked = 0; rs.placed = 0; }
	if (process.env.VMAPGEN_START_PRIMARY !== '0')
		for (let l = 0; l < levels; l++) {
			const r = startPrimaryGuards(plans[l], l, W, H, blocked, xorshift(((params.seed || 1) ^ 0x51a7) + l * 613 >>> 0));
			if (r.found || r.capped) console.error(`[gen] level ${l}: a start's own wood and ore behind a stack of level 5 or more: ${r.found} found, ${r.moved} pile(s) moved onto its free ground, ${r.mines} mine(s) moved, ${r.weakened} stack(s) made weak, ${r.left} left; within 14 tiles above the engine's caps ${r.capped}: ${r.capMoved} guard(s) moved off, ${r.capObject} object(s) moved, ${r.capRemoved} mine guard(s) taken away${r.farFreed ? `; ${r.farFreed} pile(s) 9 to 14 tiles out with every stack moved off their way in` : ''}`);
			// a moved mine leaves the road to its old door running on to nothing or to a pile (check89 p2_108L2_s3 (8,23)): the stub goes back
			// to its junction, and a piece left serving one place goes whole, as the road passes before judge every end
			if ((r.mines || r.capObject) && process.env.VMAPGEN_ROAD_TRIM !== '0' && process.env.VMAPGEN_ROAD_SPLINES !== '0') {
				const tr = require('./gateroad').trimRoadStubs(plans[l], W, H, l, visitableCells, blockingCells, allowedDirs);
				const lp = process.env.VMAPGEN_ROAD_LONE !== '0' ? require('./gateroad').lonePieces(plans[l], W, H, l, visitableCells) : { cut: 0 };
				if (tr.cut || lp.cut) console.error(`[gen] level ${l}: road to a moved mine's old door taken back: ${tr.cut + lp.cut} tile(s)`);
			}
		}
	// no pickup drawn into a monolith's or a gate's picture, whatever pass laid or moved it (clearEntranceShadow). VMAPGEN_SHADOW_LATE=0 skips it.
	if (process.env.VMAPGEN_SHADOW_LATE !== '0' && process.env.VMAPGEN_SHADOW_FREE !== '0')
		for (let l = 0; l < levels; l++) {
			const r = clearEntranceShadow(plans[l], l, W, H, blocked);
			if (r.moved || r.dropped || r.left) console.error(`[gen] level ${l}: pickups drawn into an entrance's picture or standing on water: ${r.moved} moved a step or two (${r.pairs || 0} with their guard), ${r.dropped} taken off (${r.guards || 0} guard(s) with them), ${r.left} left`);
		}
	// Guards at portals Off: nothing stands in front of a portal end, whatever placed it (portalends.js); after the last pass that places or moves a stack (guardHigh, the loot swap and startPrimaryGuards run after the first place this sweep stood: the Opus Reviewer, pass 197; clearEntranceShadow moves a guard up to 4 tiles with no portal-front test: pass 208)
	if (Number(params.guardPortals) === 0)
		for (let l = 0; l < levels; l++) {
			const r = require('./portalends').clearPortalEnds(plans[l], W, H, l, blocked, { OCCUPIED, blockingCells, visitableCells, allowedDirs });
			if (r.removed) console.error(`[gen] level ${l}: guards at portals Off: ${r.removed} monster(s) beside a portal end taken away`);
		}
	// the approach closing and the guard moves came after the last seal sweep, and a blocker they laid can shut a building in a pocket of a few
	// tiles with its guard (MapGen Dev's i_archipelago_144_s4, 2026-10-15: a level 3 dwelling and its guard closed in by a pig at (130,35);
	// i_islands_108_s3, an alchemist's lab, mapsight "sealed"): one scenery piece opens each such pocket (openShutBuildings). The whole
	// sweep run again here took 51 of the approach closing's own blockers off a 36x36 map's level 1 and 268 scenery pieces off a
	// Mediterranean 108 map, round ground only a boat reaches. VMAPGEN_LAST_SEAL_SWEEP=0 skips it.
	if (process.env.VMAPGEN_LAST_SEAL_SWEEP !== '0')
		for (let l = 0; l < levels; l++) {
			const r = openShutBuildings(plans[l], l, W, H, blocked);
			if (r.opened || r.left) console.error(`[gen] level ${l}: buildings shut in a pocket by the late passes: ${r.opened} opened (one scenery piece each), ${r.left} left`);
		}
	// The zone joins once more: the start-floor passes after the first run move stacks off a start's ground and take away those that
	// cannot move, and a stack whose ring held a step between zones shut leaves it open (the Opus Reviewer on 3f5590f, panel N no144x2 s8301:
	// a level 2 stack at (98,113) L1 ringed the step (98,112)-(97,112) when the joins ran, the floor pass moved it to (97,114), and blue's
	// fight-free ground took zone 11's 156 tiles with a neutral town and 8 high piles; s7406 the same at (47,15)-(48,15)). The pass keeps its calm
	// test, so it shuts no start in again. It runs before the takes are evened and before the day-7 passes, which both count the closed ground: after the
	// evening it shut ground the takes had been counted on, and the starts were left uneven (S048, 2026-12-21: Classic 72x72 eight players seed 8, the
	// richest start 106,850 at the evening and 22,900 on the map, the others raised toward the first figure). VMAPGEN_ZONE_JOINS_AGAIN=0 off.
	if (process.env.VMAPGEN_ZONE_JOINS !== '0' && process.env.VMAPGEN_ZONE_JOINS_AGAIN !== '0')
		for (let l = 0; l < levels; l++) {
			const pz = plans[l].p || params;
			const r = guardZoneJoins(plans[l], l, W, H, blocked, pz, params.seed, Number(pz.guardBottlenecks) === 0, { noLast: process.env.VMAPGEN_JOIN_SECOND_LAST !== '1' });
			if (r.crossings) console.error(`[gen] level ${l}: zone joins after the start passes: ${r.crossings} step(s), ${r.posted} guard(s) posted, ${r.closed || 0} closed with scenery, ${r.left} step(s) left`);
		}
	// what each start takes with no fight, evened out once every guard stands and the zone joins are shut (evenStartTakes). VMAPGEN_EVEN_TAKES=0 skips it.
	if (process.env.VMAPGEN_EVEN_TAKES !== '0' && playerStarts.length > 1) {
		const r = evenStartTakes(plans, W, H, blocked, xorshift(((params.seed || 1) ^ 0x3e7a) >>> 0));
		if (r) console.error(`[gen] starts' take with no fight: ${r}`);
	}
	// The day-7 passes, on the finished layout. The floor's tiles are ring-free ground at any distance, and the check counts what a hero
	// walks by day 7 (startWalks7): a start whose walk by day 7 is under 1/2.2 of the best start's gets its floor raised by the gap (at most
	// three times its tiles) and the floor runs again, up to three times, aiming that start at 1.8 of the best (a moved stack goes at most
	// three tiles and can still cut the way); a map whose starts are within 2.2 is never touched (panel N tb144x2 s7404: blue 464 against
	// red's 991, no144x2 s8310: 793 against 1751, both with the floor met). Here at the end of planMap, where the count equals the check's:
	// mid-pipeline it read pw_047_108p2uf's red at 65 tiles against the finished 232 and lifted a seat to the best. The passes after the
	// floor that place or move stacks and pickups run again after it. VMAPGEN_START_DAY7=0 skips them.
	// The walk compared is the walk on foot. A start on a level with water whose whole ground on foot (every guard beaten, any distance) is
	// under 1/2.2 of the best start's walk on foot is an island start: no stack moved on its island brings it within the ratio, and its walk is
	// the one that sails (the lead, 2026-10-22: pw_095_72p6uf's two surface starts on their own islands walk 245 and 270 tiles on foot against
	// the cave starts' 2,444; pw_047_108p2uf's orange sails to 1,121 tiles against 158 to 278 on foot, and a floor chasing that sea figure took
	// the walks on foot from a ratio of 1.76 to 2.56). A pass is undone where it takes the ratio of the walks on foot of the starts that are
	// not islands past 2.2 and above where it was, or where no start it lifted walks further by day 7 (the map would change for nothing).
	if (process.env.VMAPGEN_START_WALK !== '0' && process.env.VMAPGEN_START_DAY7 !== '0') {
		const acted = new Set(), island = new Set();
		let changed = false;
		const landRatio = list => { const ls = list.filter(w => !island.has(w.t)).map(w => w.land); return ls.length > 1 ? Math.max(...ls) / Math.max(1, Math.min(...ls)) : 1; };
		for (let pass = 1; pass < 4; pass++) {
			const ws = [];
			for (let l = 0; l < levels; l++) ws.push(...startWalks7(plans[l], l, W, H, blocked, playerStarts.filter(st => (st.l || 0) === l)));
			if (pass === 1) { const bl = Math.max(0, ...ws.map(w => w.land)); for (const w of ws) if (w.water && w.foot * 2.2 < bl) island.add(w.t); }
			for (const w of ws) w.walk = island.has(w.t) ? w.sail : w.land;
			const best = Math.max(0, ...ws.map(w => w.walk));
			const short = ws.filter(w => w.walk * (acted.has(w.t) ? 1.8 : 2.2) < best);
			if (process.env.VMAPGEN_FLOOR_TRACE) console.error(`[floor] day 7, pass ${pass}: ${ws.map(w => `${w.t.options.owner} ${w.walk}${island.has(w.t) ? ' sailing, island' : ''} (on foot ${w.land}, sailing ${w.sail}, ground ${w.foot}, ${w.free} free)`).join(', ')}`);
			if (!short.length) break;
			for (const w of short) acted.add(w.t);
			const peerOf = new Map(short.map(w => [w.t, Math.round(w.free * Math.min(3, 1.1 * best / (1.8 * Math.max(1, w.walk))))]));
			console.error(`[gen] start walk by day 7 short of the best (${best}): ${short.map(w => `${w.t.options.owner} ${w.walk}, floor ${peerOf.get(w.t)}`).join('; ')}`);
			// what each lifted start reaches outside every ring: monoliths, subterranean gates, neutral towns and the other players' start
			// zones, before and after the pass; a pass that opens a way to one undoes itself and the passes stop (no144x2 s8310: red's opened
			// ground led to a gate, and red reached 3,651 tiles and five neutral towns with no fight, against blue's 1,752; the Opus Reviewer's
			// content read. pw_091_108p6f: a pass moved the stack at (41,1) and blue walked into orange's start zone at (38,1) by day 2, where
			// no start may walk into another's zone without a fight: the Opus Reviewer on f4c26fc)
			const doors = (list) => {
				const out = new Map();
				for (const w of list) {
					if (!acted.has(w.t)) continue;
					const l = w.t.l || 0, got = new Set();
					for (const o of plans[l].objects) {
						if ((o.l || 0) !== l || !o.template) continue;
						const door = /^(monolith|subterraneanGate)/.test(o.type) || (/^(town|randomTown)$/.test(o.type) && !(o.options && o.options.owner));
						if (!door) continue;
						let hit = false;
						for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) {
							for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1; dx++) { const u = vx + dx, v = vy + dy; if (u >= 0 && v >= 0 && u < W && v < H && w.region[v * W + u]) { hit = true; break; } }
							if (hit) break;
						}
						if (hit) got.add(o);
					}
					const zg = plans[l].zone;
					if (zg) {
						const other = new Map();
						for (const o of plans[l].objects)
							if ((o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.options.owner !== w.t.options.owner)
								other.set(zg[o.y * W + o.x], o.options.owner);
						for (let c = 0; c < W * H; c++) if (w.region[c] && other.has(zg[c])) got.add(`${other.get(zg[c])}'s start zone`);
					}
					out.set(w.t, got);
				}
				return out;
			};
			const before = doors(ws);
			// every field of every object is kept for an undo, not only its tile: the loot swap trades two guards' creatures along with the
			// piles (type, options, subtype, template), and an undo that put back the tiles alone left a level 7 stack and a level 3 stack in
			// each other's places (no144x2 s8310, (122,89) and (126,100) on level 1; the Opus Reviewer's note on 17b1471)
			const snap = snapObjects(plans), snapBlocked = blocked.slice();
			floorLevels(peerOf);
			const after = [];
			for (let l = 0; l < levels; l++) after.push(...startWalks7(plans[l], l, W, H, blocked, playerStarts.filter(st => (st.l || 0) === l)));
			const now = doors(after);
			let opened = null;
			for (const [t, got] of now) for (const o of got) if (!(before.get(t) || new Set()).has(o)) { opened = [t, o]; break; }
			for (const w of after) w.walk = island.has(w.t) ? w.sail : w.land;
			const lr0 = landRatio(ws), lr1 = landRatio(after), by = new Map(after.map(w => [w.t, w.walk]));
			const why = opened ? `${opened[0].options.owner} would reach ${typeof opened[1] === 'string' ? opened[1] : `${opened[1].type} (${opened[1].x},${opened[1].y})`} with no fight`
				: lr1 > 2.2 && lr1 > lr0 + 0.005 ? `the walks on foot would go from a ratio of ${lr0.toFixed(2)} to ${lr1.toFixed(2)}`
				: !short.some(w => (by.get(w.t) || 0) > w.walk) ? `no start it lifted walks further (${short.map(w => `${w.t.options.owner} ${w.walk} to ${by.get(w.t) || 0}`).join(', ')})` : null;
			if (why) {
				restoreObjects(plans, snap);
				blocked.set(snapBlocked);
				console.error(`[gen] start walk by day 7: the pass undone, ${why}`);
				break;
			}
			changed = true;
		}
		// the passes after the floor run again only where a pass stands (an undone pass leaves the map as it was)
		if (changed)
			for (let l = 0; l < levels; l++) {
				if (process.env.VMAPGEN_SHADOW_LATE !== '0' && process.env.VMAPGEN_SHADOW_FREE !== '0') clearEntranceShadow(plans[l], l, W, H, blocked);
				if (Number(params.guardPortals) === 0)
					require('./portalends').clearPortalEnds(plans[l], W, H, l, blocked, { OCCUPIED, blockingCells, visitableCells, allowedDirs });
				if (process.env.VMAPGEN_LAST_SEAL_SWEEP !== '0') openShutBuildings(plans[l], l, W, H, blocked);
			}
	}
	if (process.env.VMAPGEN_WATCH) { const [wx, wy] = process.env.VMAPGEN_WATCH.split(',').map(Number); for (let l = 0; l < levels; l++) console.error('[watch] end of planMap level ' + l + ': ' + plans[l].objects.filter(o => (o.l || 0) === l && Math.abs(o.x - wx) <= 3 && Math.abs(o.y - wy) <= 3).map(o => o.type + '@' + o.x + ',' + o.y).join(' ')); }
	// no rock one tile wide once more, last: the passes after the first run open rock (a town's front tile, the zone joins), and a rock arm
	// they leave one tile wide is drawn as black squares, no floor edge round it (K's small Coldshadow seed 876637007, level 1: (11,22),
	// (11,23), (12,23) before the stronghold town, left when the town's front tile (12,22) was opened; 084ac2c the same). Floor under an
	// obstacle, as the first run does: nothing a hero walks changes. VMAPGEN_THIN_ROCK_LATE=0 skips it.
	if (process.env.VMAPGEN_THIN_FLOOR !== '0' && process.env.VMAPGEN_THIN_ROCK_LATE !== '0')
		for (let l = 0; l < levels; l++) {
			const r = thinFloorWiden(plans[l], l, W, H, blocked, rng);
			if (r.widened || r.covered || r.left) console.error(`[gen] level ${l}: cave floor one tile wide after the late passes: ${r.widened} tile(s) of rock beside it opened, ${r.covered} turned to floor under an obstacle, ${r.left} left`);
		}
	if (process.env.VMAPGEN_THIN_ROCK !== '0' && process.env.VMAPGEN_THIN_ROCK_LATE !== '0')
		for (let l = 0; l < levels; l++) {
			const r = thinRockToFloor(plans[l], l, W, H, rng);
			if (r.turned || r.left) console.error(`[gen] level ${l}: rock one tile wide after the late passes: ${r.turned} tile(s) turned to floor under an obstacle, ${r.left} left`);
		}
	// the gates and monoliths once more, last: the late passes after the road passes (the shut entries opened, the late zone join, the town
	// fronts, the seal sweeps) clear scenery and carve rock, and a teleport the road could not reach before may be reached now (K's islands
	// map seed 2094259454 on a changed layout: the monolith (60,28) on level 1, mapsight teleport off road). VMAPGEN_TELEPORT_LATE=0 skips it.
	if (process.env.VMAPGEN_TELEPORT_ROADS !== '0' && process.env.VMAPGEN_TELEPORT_LATE !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells, { reach: teleReach });
			if (r.joined || r.none) console.error(`[gen] level ${l}: gates and monoliths after the late passes: ${r.joined} run to the road net, ${r.none} not reached${r.prisonMoved ? `, ${r.prisonMoved} prison(s) moved off the run` : ''}`);
		}
	// and no road over a portal's picture after the late passes either (S477), the way in of a portal that carries a road laid again if the cut took it
	if (process.env.VMAPGEN_TELEPORT_ROADS !== '0') {
		require('./gateroad').pickPortalRoads(plans, params.seed || 1);
		// a pair whose road reached one door only is given up whole (S046: a door with a road has a pair with one)
		const st = require('./gateroad').settlePortalPairs(plans, W, visitableCells);
		if (st.given) console.error(`[gen] portal pairs the road reached at one door only, given up: ${st.given}`);
		for (let l = 0; l < levels; l++) {
			const pp = require('./gateroad').portalPictureRoads(plans[l], W, H, l, blocked, { visitableCells, allowedDirs });
			if (pp.cut || pp.left) console.error(`[gen] level ${l}: road taken off the picture of gates and monoliths, late: ${pp.tiles} tile(s) at ${pp.cut} portal(s), ${pp.joined} joined round, ${pp.left} left`);
			if (pp.cut && process.env.VMAPGEN_ROAD_TRIM !== '0') require('./gateroad').trimRoadStubs(plans[l], W, H, l, visitableCells, blockingCells, allowedDirs);
			if (pp.cut) {
				const r = require('./gateroad').teleportRoads(plans[l], W, H, l, blocked, OCCUPIED, visitableCells, blockingCells, { reach: teleReach });
				if (r.joined || r.none) console.error(`[gen] level ${l}: gates and monoliths after the picture cut: ${r.joined} run to the road net, ${r.none} not reached`);
			}
		}
	}
	// Both ends of a monolith pair alike, last (the lead's ruling, 2026-10-23, on K's trap: "every monolith end sealed by a guard of the pair's
	// one strength (stock), and where a guard cannot seal an end, open both ends of that pair"). portalGuard seals each end as it is laid, but
	// the road and scenery passes after it open ways again: 16 of 62 pairs over K's options at eight seeds kept one end sealed and the other
	// open, which is free in and a fight out. An open end beside a sealed partner has its free ways in closed with one-tile scenery where the
	// level stays joined; where that cannot close it, the sealed end's scenery on a way in outside every ring goes, and both ends stand open.
	// An end is sealed when every tile it is visited from that a hero can stand on lies in a stack's ring. VMAPGEN_PAIR_EVEN=0 off.
	if (process.env.VMAPGEN_PAIR_EVEN !== '0') {
		const r = evenMonolithPairs(plans, W, H, blocked, rng);
		if (r.sealed || r.guarded || r.opened || r.left) console.error(`[gen] monolith pairs with one end sealed: ${r.sealed} sealed at the other end too, ${r.guarded} guarded at the other end, ${r.opened} opened at both, ${r.left} left`);
	}
	// No pickup under a monster's sprite, again: the dear-loot guards, the portal and start-floor guards and the late passes come after the
	// first declipMonsters, which judged only the stacks standing then (K's map seed 1479105351: a relic left of its level-6 guard, drawn as a
	// Hellsteed over it). The pictures pass below cannot see this for a random monster: its stand-in art covers less than the creature the
	// game picks. VMAPGEN_DECLIP=0 skips both.
	if (process.env.VMAPGEN_DECLIP !== '0')
		for (let l = 0; l < levels; l++) {
			const r = require('./declip').declipMonsters(plans[l], W, H, l, blocked, blockingCells, require('./content').footprintCells);
			if (r.moved || r.left) console.error(`[gen] level ${l}: after the late guards, ${r.moved} pickup(s) moved out from under a monster's sprite, ${r.swapped || 0} dear one(s) traded places with a cheap one in sight, ${r.left} left`);
		}
	// No pickup under another object's picture, last: the late passes post guards and place pieces after the placers' own checks (declip.js
	// declipPictures; VMAPGEN_DECLIP_ART=0 skips it). A template whose settings say declipArt false keeps its pickups where they landed
	// (mod/template-settings.json; Coldshadow's Fantasy: the pickups on K's accepted seeds do not move, the lead 2026-10-18).
	const declipArt = !(params.zonePlan && params.zonePlan.templateSettings && params.zonePlan.templateSettings.declipArt === false);
	if (process.env.VMAPGEN_DECLIP_ART !== '0' && declipArt) {
		// the sprites of the install the generator runs in and of its mods, and the draw priority the engine gives the game's own art
		const roots = require('./pictures').spriteRoots();
		const prioMap = require('../parser/h3data').h3PrintPriority(roots);
		// as the export reads it (964c0d0): the game's rows by the bare def name only, so a mod's art written with its folder path and no zIndex
		// of its own is drawn by row here too (the Opus Reviewer, pass 181)
		const prio = a => prioMap.get(String(a || '').replace(/\\/g, '/').toLowerCase()) || 0;
		for (let l = 0; l < levels; l++) {
			const r = require('./declip').declipPictures(plans[l], W, H, l, blocked, blockingCells, require('./content').footprintCells, roots, prio);
			if (r.moved || r.left) console.error(`[gen] level ${l}: ${r.moved} pickup(s) half hidden under another object's picture moved clear, ${r.left} with no clear tile left` + (r.r2b ? `; of them ${r.r2b} newly hidden by the south-first order (R2b), ${r.r2bMoved || 0} moved` : ''));
		}
		const ts = require('./content').tallStat();
		if (ts.loot || ts.building) console.error(`[gen] art over loot (the south-first order): ${ts.loot} pickup or stack tile(s) refused under a building's art, ${ts.building} building tile(s) refused over loot`);
	}
	// No guard a hero cannot reach, last: the sweep above runs before the start mines placed late, the scenery retile, the cave steps and
	// the road passes, and any of them can close the way to a guard after it (K, 2026-10-18 via the lead: "there were still guards there like
	// it was a choke point"; the pairwise grid had 110 such guards on 10 of 98 maps, e.g. pw_009's pikeman (4,2) on level 1, shut in a
	// five-tile pocket beside red's start by the start mines placed late). A guard whose ring no hero reaches guards nothing and goes; the
	// rest stays as placed. VMAPGEN_ORPHAN_GUARDS=0 skips it.
	if (process.env.VMAPGEN_ORPHAN_GUARDS !== '0') {
		// the ways between the levels opened now, not as they stood at the early sweep: a zone reached only through a gate or a cross-level
		// monolith from the other level counted as no hero's, and every guard in it went (Coldshadow 144 seed 1: zones 13 and 5 on the surface,
		// reached through monolith4 from below, lost 60 guards, three tier 4+ dwellings left with none; K 11-02: "Dwelling guards: yes, that's
		// stock vcmi behavior across all maps, and should have never been removed"). VMAPGEN_ORPHAN_CROSS_LATE=0 keeps the early openings.
		let crossLate = cross;
		if (splitLevels(p) && process.env.VMAPGEN_ORPHAN_CROSS_LATE !== '0') {
			const openPairs = new Set();
			for (let round = 0; round < 12; round++) {
				const before = openPairs.size;
				for (let l = 0; l < levels; l++)
					for (const k of sweepStranded(plans[l], W, H, l, startsOn(l), null, { openPairs, dry: true })) openPairs.add(k);
				if (openPairs.size === before) break;
			}
			crossLate = { openPairs };
		}
		for (let l = 0; l < levels; l++)
			sweepStranded(plans[l], W, H, l, startsOn(l).length ? startsOn(l) : (plans[l].entrances || []), null, crossLate,
				// a link end's own guard stays: a hero comes to it out of the end itself, which this reach does not count (K, 2026-10-24: guards stay
				// where the generator posted them; 14bca10's grid: pw_036's monolith (53,46) lost its guard below here)
				// ...but only while it stands beside its end: a tagged stack five tiles off in a rock pocket (36x36 six players two levels seed 19: the guard
				// of monolith (8,33) at (3,28), its exit spot held by a chest with nowhere to go) is no end's guard any more, and goes
				{ only: o => /^(monster|randomMonster)/.test(o.type) && !(o._endGuard && (m => !m || Math.max(Math.abs(o.x - +m[1]), Math.abs(o.y - +m[2])) <= 4)(/^(\d+),(\d+) L/.exec(o._endGuard))), label: 'guard(s) no hero reaches taken off' });
	}
	// Integrity audit: every blocking cell of every written object must carry
	// OCCUPIED in `blocked`. A cell that lost its mark is a hole the floods
	// see through while the file keeps the wall - 72x72 s5 shipped green
	// sealed behind a lake whose mouth cell had been unmarked that way.
	for (let l = 0; l < levels; l++) {
		for (const o of plans[l].objects) {
			if (!o.template || !o.template.mask) continue;
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
				if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
				if (!(blocked[l * W * H + fy * W + fx] & OCCUPIED))
					console.error(`[gen] level ${l}: ${o.instanceName} `
						+ `(${o.type}@${o.x},${o.y}) lost its mark on ${fx},${fy}`);
			}
		}
	}
	// VMAPGEN_FILL_TRACE: what put() refused, by reason and kind, over the whole map
	if (objectPools && objectPools.__smallCut && !objectPools.__smallCutLogged) { const c = objectPools.__smallCut; objectPools.__smallCutLogged = true; console.error(`[gen] a map at ${(c.f * 100).toFixed(0)}% of its template's smallest size keeps fewer piles: ${c.piles} of ${c.of} cut, with ${c.guards} guard(s); ${c.ends || 0} gate or monolith end(s) left to a stack within 2`); }
	if (process.env.VMAPGEN_FILL_TRACE && objectPools && objectPools.__fillStat) console.error(`[fillstat] ${JSON.stringify(objectPools.__fillStat)}`);
	// The ground each start holds without a fight through gates and monolith pairs: a start holding more than 2.2 times the content of another, or two starts
	// meeting only through portals, get the portal ends guarded (portalregions.js; the Opus Reviewer's content read of rel-0318). VMAPGEN_PORTAL_REGIONS=0 off.
	if (process.env.VMAPGEN_PORTAL_REGIONS !== '0') {
		const pr = require('./portalregions').balancePortalRegions({ plans, levels, W, H, blocked, params, rng: xorshift((((params.seed || 1) ^ 0x7b1d) >>> 0) || 1), approachCells, townDoorCells,
			blockingCells, footprintFits, reserveCell, markApproach, objectEntry, engineGuard, scaledLinkGuard, scaledAmount, OBJECT_TEMPLATES, OCCUPIED });
		if (pr.shared || pr.content || pr.skipped) console.error(`[gen] portal regions: ${pr.shared} end(s) guarded where two starts met through portals, ${pr.content} where one held over 2.2 times the other's content; content ratio ${pr.ratio0.toFixed(2)} to ${pr.ratio1.toFixed(2)}${pr.skipped ? `; ${pr.skipped}` : ''}${pr.detail ? ` [${pr.detail.join('; ')}]` : ''}`);
	}
	// and once more, last: the second declip moves stacks, the orphan sweep takes guards away and the portal regions guard one end, all after the
	// pass above (the Opus Reviewer on aa1fe0b: 99 of 348 ends on the 98 grid maps free at one end and sealed at the other; pw_002 monolith2
	// (11,24) sealed by a valkyrie and a nymph while the level's log read 'opened at both'). VMAPGEN_PAIR_EVEN_LAST=0 off.
	if (process.env.VMAPGEN_PAIR_EVEN !== '0' && process.env.VMAPGEN_PAIR_EVEN_LAST !== '0') {
		const r = evenMonolithPairs(plans, W, H, blocked, rng);
		if (r.sealed || r.guarded || r.opened || r.left) console.error(`[gen] monolith pairs with one end sealed, last: ${r.sealed} sealed at the other end too, ${r.guarded} guarded at the other end, ${r.opened} opened at both, ${r.left} left`);
	}
	// K's flyer rule, last (ledger M-41, 2026-11-01): the orphan sweep takes away a guard whose pile no walker reaches (a pile walled into a nook),
	// but a flying hero lands beside that pile and takes it without a fight. Every dear pile with no monster on or beside it gets one here, after
	// every pass that moves or removes stacks; guardHigh guards nook piles too (fix-flyer-open-1101). VMAPGEN_FLYER_LAST=0 off.
	if (process.env.VMAPGEN_FLYER_LAST !== '0' && (params.guardTreasure === undefined || Number(params.guardTreasure) !== 0))
		for (let l = 0; l < levels; l++) {
			// first the sides of whole piles that the passes above opened: one tile of scenery where nobody needs the tile (wholepiles.js; S654, S166)
			if (require('./latescenery').appliesTo(plans[l])) {
				const s = require('./wholepiles').shutAgain(plans[l], W, H, l, blocked, xorshift(((params.seed || 1) ^ 0x51d3) + l * 977 >>> 0), (type, x, y, tpl, subtype) => objectEntry(type, x, y, l, tpl, subtype || 'object'));
				if (s.open || s.moved || s.chain) console.error(`[gen] level ${l}: sides of guarded piles open past the guard: ${s.open}, ${s.shut} shut again with a tile of scenery, ${s.left} left (a road, a way in, or a way a hero walks); ${s.moved} pickup(s) moved off a dear part, ${s.chain} dear part(s) still free behind loot`);
			}
			const r = require('./guardhigh').guardHigh(plans[l], W, H, l, blocked, {
				OCCUPIED, RESERVED, APPROACH, blockingCells, visitableCells, allowedDirs, footprintFits, footprintBlock, markApproach,
				objectEntry, monsterTpl: require('./content').FILL_TYPES.creeps[0].tpl, monsterOptions, flyer: true, calm: () => makeCalmLoss(plans[l], l, W, H, blocked),
				rng: xorshift(((params.seed || 1) ^ 0x6a2f) + l * 977 >>> 0) });
			if (r.open) console.error(`[gen] level ${l}: dear piles open to a flyer, last: ${r.open}, ${r.guarded} guarded, ${r.traded ? `${r.traded} traded places with a guarded cheap pile (a guard there would shut a start in), ` : ''}${r.close ? `${r.close} of the guards two tiles from another stack, ` : ''}${r.left} with no tile ${JSON.stringify(r.why || {})}`);
		}
	return { plans, blocked };
}

/**
 * Drop objects nothing can ever reach.
 *
 * Placement checks each object's entrance as it goes, but the map keeps
 * changing underneath: an object placed with clear ground beside it can be
 * sealed in by whatever lands next to it a moment later. This runs once at the
 * end, when the map has stopped moving, and removes whatever ended up walled
 * off. It leaves a map where every object a hero could want is a hero can
 * actually get to.
 *
 * Decorative barriers are skipped. Mountains and trees carry no visitable cell
 * by design, so judging them by their entrance would delete every one of them
 * and with it the whole biome boundary system.
 */
/**
 * Every cell some object on level l blocks, by what blocks it: scenery (no visitable cell) or another object. The
 * OCCUPIED flag alone missed cells: a late starter mine went in with its only way in under a mountain the flags showed
 * as open ground (72x72 seed 1, 2026-10-03, mapsight check "sealed"), so the late passes read the objects themselves.
 */
function objectCover(pl, l, W, H) {
	const isScen = o => (DECOR_TYPES_SET.has(o.type) || (o.template && require('./decor').isTerrainDecorAnimation(o.template.animation))) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2));
	// scenAt names one piece a cell is under (the last); scenAll names every one: two scenery pieces may share a cell (the engine's own maps have
	// such pairs), and a footprint put over the cell takes out all of them (S249, seed 12 of Coldshadow's 144 two-level: a start's ore pit moved
	// onto a cell under a swamp pond and a lake, only the pond and the trees were cleared and the lake stayed under the mine)
	const scenAt = new Map(), scenAll = new Map(), other = new Set();
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		const sc = isScen(o);
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
			if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
			const c = fy * W + fx;
			if (sc) { scenAt.set(c, o); if (scenAll.has(c)) scenAll.get(c).push(o); else scenAll.set(c, [o]); } else other.add(c);
		}
	}
	for (const c of other) { scenAt.delete(c); scenAll.delete(c); }
	return { scenAt, scenAll, other };
}

/**
 * The cheapest way from a start town's gate through its own zone without entering a guard's ring: open ground costs 0,
 * a tile of scenery 1 (scenery can be cleared), every other object and every guard's ring is a wall. Returns
 * { cost, prev, scenAt } over the level's cells (cost -1 where nothing reaches), or null.
 */
function startWalk(plan, l, W, H, blocked, t) {
	const N = W * H, base = l * N, zone = plan.zone;
	const from = approachCells(t.template, t.x, t.y, l, W, H, blocked);
	if (!zone || !from.length) return null;
	const z = zone[from[0]];
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
	const ring = new Uint8Array(N);
	for (const o of plan.objects) if ((o.l || 0) === l && o.template && /^(monster|randomMonster)/.test(o.type))
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = o.x + dx, y = o.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) ring[y * W + x] = 1; }
	const { scenAt, other } = objectCover(plan, l, W, H);
	const cost = new Int32Array(N).fill(-1), prev = new Int32Array(N).fill(-1);
	const front = [], dq = [];
	let head = 0;
	for (const c of from) if (!ring[c] && !other.has(c)) { cost[c] = scenAt.has(c) ? 1 : 0; (scenAt.has(c) ? dq : front).push(c); }
	while (front.length || head < dq.length) {
		const c = front.length ? front.pop() : dq[head++];
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of D8) {
			const u = x + dx, v = y + dy;
			if (u < 0 || v < 0 || u >= W || v >= H) continue;
			const m = v * W + u;
			if (ring[m] || zone[m] !== z || other.has(m)) continue;
			const w = scenAt.has(m) ? 1 : (blocked[base + m] & OCCUPIED) ? -1 : 0;
			if (w < 0) continue;
			const nc = cost[c] + w;
			if (cost[m] >= 0 && cost[m] <= nc) continue;
			cost[m] = nc; prev[m] = c;
			if (w === 0) front.push(m); else dq.push(m);
		}
	}
	return { cost, prev, scenAt, z };
}

/**
 * Each start walks to its own zone's nearest sawmill, its nearest ore pit and every other town of its zone without
 * crossing a guard's ring. The engine places a start's first wood and ore close to its town and never lets a guard or
 * treasure block the free paths to a required object (TreasurePlacer, zone.freePaths). Ours had a start's ore pit shut
 * in by scenery and a guard's ring on 2 of 10 Coldshadow seeds (tools/geometry/startkit.js, 2026-10-03), and a start
 * zone's second town reached only past a treasure guard whose ring covered the one corridor (K's medium Coldshadow,
 * 2026-10-03, "passability problems on my starting biome"; mapsight check "own town"). Where one cannot be reached,
 * the cheapest way through scenery is cleared, whole objects. VMAPGEN_FREE_START_MINES=0 off.
 * Returns { cleared, unreached }.
 */
function freeStartMines(plan, l, W, H, blocked) {
	const N = W * H, base = l * N, zone = plan.zone;
	const out = { cleared: 0, unreached: 0 };
	if (!zone) return out;
	const towns = plan.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
	for (const t of towns) {
		const first = startWalk(plan, l, W, H, blocked, t);
		if (!first) continue;
		const z = first.z;
		const goals = [];
		for (const kind of ['sawmill', 'orePit']) {
			const mines = plan.objects.filter(o => (o.l || 0) === l && o.type === 'mine' && o.subtype === kind && o.template && zone[o.y * W + o.x] === z);
			if (mines.length) goals.push(mines);
		}
		for (const o of plan.objects) if (o !== t && (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && zone[o.y * W + o.x] === z) goals.push([o]);
		for (const objs of goals) {
			const goal = new Set();
			for (const m of objs) for (const c of approachCells(m.template, m.x, m.y, l, W, H, blocked)) goal.add(c);
			if (!goal.size) continue;
			const w = startWalk(plan, l, W, H, blocked, t);
			let hit = -1;
			for (const c of goal) if (w.cost[c] >= 0 && (hit < 0 || w.cost[c] < w.cost[hit])) hit = c;
			if (hit < 0) { out.unreached++; continue; }
			if (w.cost[hit] === 0) continue;
			const gone = new Set();
			for (let k = hit; k >= 0; k = w.prev[k]) if (w.scenAt.has(k)) gone.add(w.scenAt.get(k));
			out.cleared += clearScenery(plan, l, W, H, blocked, { gone });
		}
	}
	return out;
}

/**
 * Every map keeps at least one of its template's signature dwellings (content.js __sigCands: the neutral dwellings its
 * rich zones, a band from 50000, can draw, worth a quarter of the most valuable or more). That is the template's
 * signature (Coldshadow's neutral dragon dwellings). K, 2026-10-03, on a small one-level Coldshadow: "every map with
 * coldshadow's should have at least 1 such dwelling". On a small map those zones are 35 to 55 tiles and had no free
 * tile left when the dwellings were placed. If none stands anywhere on the map, one of them goes where its footprint
 * covers only open ground and scenery in a rich zone (the fewest scenery tiles; that scenery is removed whole), with a
 * level-6 guard on its way in. Since 2026-10-04 every rich zone gets one (see the body). VMAPGEN_SIGNATURE_DWELLING=0 off. Returns a line for the log, or null.
 */
/**
 * A guard for a dwelling or a dear pile on a template map, at the strength the engine's own maps give what it stands over (content.js
 * lootGuard: Pandora's boxes 21k, majors 11k, relics 65k, dwellings 8k, the neutral dragon dwellings 50k), written as the creature the engine's
 * rule picks from the zone's pool. Null where the map has no concrete guards (the free layout), which keeps its level rule.
 */
function lootGuardEntry(pl, l, W, o, p, rng, spot, tpl) {
	const meta = pl.zoneMeta && pl.zoneMeta[pl.zone && pl.zone[o.y * W + o.x]];
	if (!pl.objectPools || !pl.objectPools.guards || !meta || !meta.spec) return null;
	const C = require('./content');
	const kind = /^creatureGenerator/.test(o.type) ? (/^(frozenCliffs|crystalCavern|magicForest|sulfurousLair)$/i.test(o.subtype || '') ? 'dragonDwelling' : 'dwelling')
		: o.type === 'prison' ? 'prison' + ((o.options && o.options.experience) || 0) : o.type === 'mine' ? o.subtype : o.type;
	const g = C.lootGuard(kind, p, rng, C.zoneGuardPool(pl.objectPools.guards, meta.spec), C.pandoraBoxValue(o));
	if (!g) return null;
	const ge = objectEntry(`randomMonsterLevel${g.level}`, spot % W, (spot / W) | 0, l, tpl, 'object', { character: 'hostile', amount: C.scaledAmount(g.amount, p) });
	ge.guardCreature = g.creature;
	return ge;
}

/**
 * A relic, major artifact, plain artifact or Pandora's box has a monster on or beside its own tile once every other pass has
 * moved what it moves. K, 2026-10-05: "if i get fly or any artifact that lets me fly over mountains, i can just fly over tile
 * blockers and clean these biomes out without fighting". Walls stop a walker; only a guard beside the tile stops a flyer. One
 * with none gets a guard on a free tile beside it (not a road, a reserved tile or another zone), its level by what it guards.
 * Returns { posted, left }.
 */
function guardDearLoot(pl, l, W, H, blocked, p, rng) {
	const out = { posted: 0, left: 0 }, base = l * W * H;
	const DEAR = /^(randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact)$/;
	const MON = /^(monster|randomMonster)/;
	const roads = pl.roadCells || new Set();
	// a start's own zone: no guard on its roads or beside them (a stack there stands across the start's way out; 36x36 eight players seed 901)
	// the ways from each start to the other towns of its zone (startWayCells): no guard whose ring covers one
	const startWay = startWayCells(pl, l, W, H, blocked);
	const byStartRoad = c => { if (!startWay.size) return false; const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && startWay.has(v * W + u)) return true; } return false; };

	const monsterAt = new Set();
	for (const o of pl.objects) if ((o.l || 0) === l && MON.test(o.type)) monsterAt.add(o.y * W + o.x);
	const LEVEL = { randomArtifactRelic: 6, randomArtifactMajor: 5, pandoraBox: 5, artifact: 4, prison: 6 };
	// The guard leaves the pile in sight: a creature is drawn over its own tile, the one to its left, the one above and the one up and left
	// (declip.js SHADOW), so a guard right of, below or down-right of the pile hides it (K, 2026-10-22: "Hellsteed standing on a tome of
	// water", a level-6 guard posted right of a relic at (77,67) on his map seed 1479105351). VMAPGEN_DEAR_SHADE=0 off.
	const DEAR_SHADE = process.env.VMAPGEN_DEAR_SHADE !== '0';
	// A pile moved by this pass keeps a way in: a tile it is visited from that is free and that a hero reaches by fighting. The prison of K's
	// October 18th seed 1930488414 on 7e443c4 went from (77,54) to (77,51), where the cave scenery already stood below it and rock to its
	// right: visited only from its sides and below, it was sealed (the Opus Reviewer, 2026-10-23). VMAPGEN_DEAR_MOVE_VISIT=0 off.
	const visitOk = (tpl, x, y) => process.env.VMAPGEN_DEAR_MOVE_VISIT === '0' || visitableCells(tpl, x, y).some(([vx, vy]) => allowedDirs(tpl).some(([dx, dy]) => {
		const nx = vx + dx, ny = vy + dy, n = ny * W + nx;
		if (nx < 0 || ny < 0 || nx >= W || ny >= H || (blocked[base + n] & OCCUPIED) || (pl.openMask && !pl.openMask[n])) return false;
		return !blockingCells(tpl, x, y).some(([a, b]) => a === nx && b === ny) && fightOk(n);
	}));
	const shadeOver = (gx, gy, px, py) => { const ddx = px - gx, ddy = py - gy; return (ddx === -1 && ddy >= -1 && ddy <= 0) || (ddx === 0 && ddy === -1); };
	const tpl = OBJECT_TEMPLATES.randomMonster;
	// a prison of 90000 experience or more is dear loot too (K, 2026-10-07: "the highest-yielding prisons would be in high loot areas behind
	// significant guards"; its pile's guard could not always stand in its pocket's mouth, 19 to 27% of them unguarded, 2026-10-08)
	// the stock rule: a prison worth more than the zone's minGuardedValue is guarded, a cheaper one is not (content.js prisonGuarded; the Opus
	// Reviewer's ruling of 2026-11-01). VMAPGEN_STOCK_GUARDS=0: only prisons of 90000 experience or more.
	const prisonGuarded = require('./content').prisonGuarded;
	const dear = o => DEAR.test(o.type) || (o.type === 'prison' && (process.env.VMAPGEN_STOCK_GUARDS !== '0' ? prisonGuarded(o, p) : (o.options && o.options.experience >= 90000)));
	// guard spacing (content.js, the guard register): a tile within 2 of another stack is the last choice; when every tile beside a
	// one-tile pile is that close to a stack, the pile moves into that stack's ring instead (the engine's piles share one guard)
	const GAP = require('./content').GUARD_GAP;
	const crowdAt = c => { const x = c % W, y = (c / W) | 0; for (const m of monsterAt) if (m !== c && Math.max(Math.abs(m % W - x), Math.abs(((m / W) | 0) - y)) < GAP) return true; return false; };
	// where a hero reaches by fighting (lootswap.js fightMap): a pile moves to a guard's side only there
	const fightOk = require('./lootswap').fightMap(pl.objects, W, H, l, blocked, OCCUPIED, o => REMOVABLE_TYPES.has(o.type), blockingCells);
	const CC0 = require('./content');
	// the stacks of this level by tile, for the strength test (guardFitter); a stack posted after this is unknown there and fits
	const monByTile = new Map();
	for (const m of pl.objects) if ((m.l || 0) === l && MON.test(m.type)) monByTile.set(m.y * W + m.x, m);
	const intoRing = (o, reach, fitBy = null) => {
		if (!o.template || !o.template.mask || blockingCells(o.template, o.x, o.y).length !== 1) return false;
		let bestT = -1, bestD = Infinity;
		for (const m of pl.objects) {
			if ((m.l || 0) !== l || !MON.test(m.type)) continue;
			if (fitBy && !fitBy(m)) continue;
			if (Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y)) > reach) continue;
			if (pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[o.y * W + o.x]) continue;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				const x = m.x + dx, y = m.y + dy, c = y * W + x;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
				if (blocked[base + c] & (OCCUPIED | RESERVED) || roads.has(c)) continue;
				if (pl.openMask && !pl.openMask[c]) continue;
				if (pl.p && pl.p.water && pl.p.water[c]) continue;
				if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
				if (!footprintFits(o.template, x, y, l, W, H, blocked, true) || !fightOk(c)) continue;
				if (DEAR_SHADE && shadeOver(m.x, m.y, x, y)) continue;
				if (!visitOk(o.template, x, y)) continue;
				const d = Math.max(Math.abs(x - o.x), Math.abs(y - o.y));
				if (d < bestD) { bestD = d; bestT = c; }
			}
		}
		if (bestT < 0) return false;
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) blocked[base + fy * W + fx] &= ~OCCUPIED;
		o.x = bestT % W; o.y = (bestT / W) | 0;
		o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`;
		delete o.__walled; delete o.__guardAt;
		footprintBlock(o.template, o.x, o.y, l, W, H, blocked);
		return true;
	};
	// a tile a pile's guard may stand on: free, no road on or beside it, its zone, open ground
	const guardTile = (c, zc) => {
		const x = c % W, y = (c / W) | 0;
		if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) return false;
		if (blocked[base + c] & (OCCUPIED | RESERVED) || roads.has(c)) return false;
		if (pl.openMask && !pl.openMask[c]) return false;
		if (pl.p && pl.p.water && pl.p.water[c]) return false;
		if (pl.zone && pl.zone[c] !== zc) return false;
		if (GOLD.claimed(blocked, base + c)) return false;
		for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++) if (roads.has((y + ey) * W + x + ex)) return false;
		return true;
	};
	// the last resort for a one-tile pile with no such tile beside it clear of other stacks (beside roads in a town's zone, 72x72 one level
	// seed 1: four Pandora's boxes, 2026-10-08): it moves, within 8 tiles of its zone, to a free tile with one beside it, and returns that tile
	const tightAt = c => { const x = c % W, y = (c / W) | 0; for (const m of monsterAt) if (m !== c && Math.max(Math.abs(m % W - x), Math.abs(((m / W) | 0) - y)) <= 2) return true; return false; };
	const moveToGuardable = o => {
		if (!o.template || !o.template.mask || blockingCells(o.template, o.x, o.y).length !== 1) return -1;
		for (const spaced of [crowdAt, tightAt]) {
		const zc = pl.zone ? pl.zone[o.y * W + o.x] : 0;
		for (let r = 1; r <= 8; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
			if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
			const tx = o.x + dx, ty = o.y + dy, t = ty * W + tx;
			if (!guardTile(t, zc) || !footprintFits(o.template, tx, ty, l, W, H, blocked, true) || !visitOk(o.template, tx, ty)) continue;
			for (let gy = -1; gy <= 1; gy++) for (let gx = -1; gx <= 1; gx++) {
				if (!gx && !gy) continue;
				const g = (ty + gy) * W + tx + gx;
				if (!guardTile(g, zc) || spaced(g) || !fightOk(g)) continue;
				if (DEAR_SHADE && shadeOver(tx + gx, ty + gy, tx, ty)) continue;
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) blocked[base + fy * W + fx] &= ~OCCUPIED;
				o.x = tx; o.y = ty; o.instanceName = `${o.type}_${tx}_${ty}_${l}`;
				delete o.__walled; delete o.__guardAt;
				footprintBlock(o.template, tx, ty, l, W, H, blocked);
				out.relaid = (out.relaid || 0) + 1;
				return g;
			}
		}
		}
		return -1;
	};
	for (const o of pl.objects.slice()) {
		// a whole pile has its one guard at its way in (wholepiles.js): the parts farther in need none beside them, and one posted, or the part moved, breaks the pile (S654, S110: "there should only need to be one guard")
		if ((o.l || 0) !== l || !dear(o) || o.__pileGuard) continue;
		let near = false;
		// the stock rule (K, 2026-10-31: guards exactly as stock, one creature per pile): a stack within 2 of the pile already guards it, its ring
		// over the pile's ways in, and no second guard is posted. VMAPGEN_STOCK_GUARDS=0 counts only a stack beside it, as before.
		const R0 = process.env.VMAPGEN_STOCK_GUARDS !== '0' ? 2 : 1;
		// S253 (the lead 2026-11-16, guards matched to targets by value): a stack that is not worth the pile (a mine's 2,500 beside a 24,000 box, content.js
		// guardFitter) does not guard it; the pile takes a guard of its own value, moves into a fitting stack's ring, or is taken back as the stock rule says
		const fitBy = CC0.guardFitter(pl, o), okM = c => !fitBy || !monByTile.has(c) || fitBy(monByTile.get(c));
		for (let dy = -R0; dy <= R0 && !near; dy++) for (let dx = -R0; dx <= R0; dx++) if (monsterAt.has((o.y + dy) * W + o.x + dx) && okM((o.y + dy) * W + o.x + dx)) { near = true; break; }
		// a stack 2 tiles off guards the pile only when every free tile beside it lies in a stack's ring (one 2 off with a free side left
		// the pile walkable: 36x36 two levels, dear piles open 20.8% against 15.6% before the stock rule; approach-tiles 9 of 204 bare)
		if (near && R0 === 2) {
			let beside = false;
			for (let dy = -1; dy <= 1 && !beside; dy++) for (let dx = -1; dx <= 1; dx++) if (monsterAt.has((o.y + dy) * W + o.x + dx) && okM((o.y + dy) * W + o.x + dx)) { beside = true; break; }
			if (!beside) {
				const ringedC = c => { const x = c % W, y = (c / W) | 0; for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++) if (monsterAt.has((y + ey) * W + x + ex) && okM((y + ey) * W + x + ex)) return true; return false; };
				for (let dy = -1; dy <= 1 && near; dy++) for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const x = o.x + dx, y = o.y + dy, c = y * W + x;
					if (x < 0 || y < 0 || x >= W || y >= H || (blocked[base + c] & OCCUPIED)) continue;
					if (pl.openMask && !pl.openMask[c]) continue;
					if (pl.p && pl.p.water && pl.p.water[c]) continue;
					if (!ringedC(c)) { near = false; break; }
				}
			}
		}
		if (process.env.VMAPGEN_DEAR_TRACE) console.error(`[dear] (${o.x},${o.y}) ${o.type} near ${near}`);
		if (near) continue;
		let spot = -1;
		const spots = [];
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			const x = o.x + dx, y = o.y + dy, c = y * W + x;
			if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
			if (blocked[base + c] & (OCCUPIED | RESERVED) || roads.has(c)) continue;
			if (pl.openMask && !pl.openMask[c]) continue;
			if (pl.p && pl.p.water && pl.p.water[c]) continue;
			if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
			// not beside a road either: the engine never posts a pile's guard there
			let byRoad = false;
			for (let ey = -1; ey <= 1 && !byRoad; ey++) for (let ex = -1; ex <= 1; ex++) if (roads.has((y + ey) * W + x + ex)) { byRoad = true; break; }
			if (byRoad || GOLD.claimed(blocked, base + c)) continue;
			spots.push(c);
		}
		const tight = c => { const x = c % W, y = (c / W) | 0; for (const m of monsterAt) if (m !== c && Math.max(Math.abs(m % W - x), Math.abs(((m / W) | 0) - y)) <= 2) return true; return false; };
		// A shading tile is the last choice, after the pile has looked for a guard's ring or a guardable tile nearby that leaves it in sight
		// (K's relic: every tile beside it within two of the overseer at (75,66) but the one to its right).
		const shades = c => DEAR_SHADE && shadeOver(c % W, (c / W) | 0, o.x, o.y);
		spot = spots.find(c => !crowdAt(c) && !shades(c));
		if (spot === undefined) spot = spots.find(c => !tight(c) && !shades(c));
		if (spot === undefined) {
			if (intoRing(o, 6, fitBy) || (fitBy && intoRing(o, 16, fitBy))) { out.shared = (out.shared || 0) + 1; continue; }
			spot = moveToGuardable(o);
			// the stock rule: a pile whose guard would stand within 2 of another stack is not placed (stock: 0.4% of stacks within 2 of another;
			// 6 of the 9 close pairs on 4 seeds of K's settings were this pass's guard 2 tiles from a fill guard). VMAPGEN_STOCK_GUARDS=0 off.
			if (spot < 0 && process.env.VMAPGEN_STOCK_GUARDS !== '0') {
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) blocked[base + fy * W + fx] &= ~OCCUPIED;
				pl.objects.splice(pl.objects.indexOf(o), 1);
				out.stockTaken = (out.stockTaken || 0) + 1;
				continue;
			}
			if (spot < 0) spot = spots.find(c => !crowdAt(c));
			if (spot === undefined || spot < 0) spot = spots.find(c => !tight(c));
			// never a tile touching another stack (stock: 0 of 15,920 stacks touch); with none, the pile stays as it is
			if (spot === undefined) spot = process.env.VMAPGEN_STOCK_GUARDS !== '0'
				? (spots.find(c => ![...monsterAt].some(m => Math.max(Math.abs(m % W - c % W), Math.abs(((m / W) | 0) - ((c / W) | 0))) <= 1)) ?? -1)
				: (spots.length ? spots[0] : -1);
		}
		// no free tile beside it: a one-tile scenery piece beside it makes room (a relic walled in on every side but by loot,
		// its guard's tile taken by later scenery: 72x72 one level seed 1, DMB Dev's picture pass, 2026-10-05)
		if (spot < 0) {
			for (let dy = -1; dy <= 1 && spot < 0; dy++) for (let dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				const x = o.x + dx, y = o.y + dy, c = y * W + x;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || roads.has(c) || (blocked[base + c] & RESERVED)) continue;
				if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
				if (pl.openMask && !pl.openMask[c]) continue;
				const on = pl.objects.filter(q => (q.l || 0) === l && q.template && blockingCells(q.template, q.x, q.y).some(([a, b2]) => a === x && b2 === y));
				if (on.length !== 1 || !DECOR_TYPES_SET.has(on[0].type) || blockingCells(on[0].template, on[0].x, on[0].y).length !== 1) continue;
				pl.objects.splice(pl.objects.indexOf(on[0]), 1);
				blocked[base + c] &= ~OCCUPIED;
				spot = c; break;
			}
		}
		// still none: a tile beside a road, then the road tile itself beside the pile, as the engine stands a guard on a road when nothing else
		// is beside its pile (Pandora's boxes in a row by a road left open to a flyer: 108 seed 406757263, Opus Reviewer 2026-10-09)
		if (spot < 0) {
			let byRoadSpot = -1, onRoad = -1;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				if (!dx && !dy) continue;
				const x = o.x + dx, y = o.y + dy, c = y * W + x;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || (blocked[base + c] & OCCUPIED)) continue;
				if (pl.openMask && !pl.openMask[c]) continue;
				if (pl.p && pl.p.water && pl.p.water[c]) continue;
				if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
				if (byStartRoad(c) || GOLD.claimed(blocked, base + c)) continue;
				if (roads.has(c)) { if (onRoad < 0) onRoad = c; }
				else if (!(blocked[base + c] & RESERVED) && byRoadSpot < 0) byRoadSpot = c;
			}
			spot = byRoadSpot >= 0 ? byRoadSpot : onRoad;
			if (spot >= 0) out.roadSide = (out.roadSide || 0) + 1;
		}
		// still none (walled in on every side by rock and big pieces): a one-tile pile moves to a free tile in the ring of a monster of its
		// own zone, which guards it for walker and flyer alike (72x72 one level four players seed 1: a relic at (24,19) inside solid rock)
		if (spot < 0 && o.template && o.template.mask) {
			let bestT = -1, bestD = Infinity;
			// S253 (the lead 2026-11-16: guards matched to targets by value): the monster whose ring takes the pile is one that is worth the pile
			// (strength at least GUARD_FIT of the pile's value, content.js guardFit); the nearest of any strength only when none of its zone fits
			// (a 24,000 experience box moved beside a 4,050 stack). Strength unknown (a level stack, no creature written): fits. VMAPGEN_GUARD_BY_VALUE=0 off.
			const CC = require('./content'), fitBy = CC.guardFitter(pl, o);
			const inZone = m => (m.l || 0) === l && MON.test(m.type) && !(pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[o.y * W + o.x]);
			const anyFit = fitBy ? pl.objects.some(m => inZone(m) && fitBy(m)) : false;
			for (const m of pl.objects) {
				if ((m.l || 0) !== l || !MON.test(m.type)) continue;
				if (pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[o.y * W + o.x]) continue;
				if (anyFit && !fitBy(m)) continue;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					if (!dx && !dy) continue;
					const x = m.x + dx, y = m.y + dy, c = y * W + x;
					if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
					if (blocked[base + c] & (OCCUPIED | RESERVED) || roads.has(c)) continue;
					if (pl.openMask && !pl.openMask[c]) continue;
					if (pl.p && pl.p.water && pl.p.water[c]) continue;
					if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
					if (!footprintFits(o.template, x, y, l, W, H, blocked, true) || !visitOk(o.template, x, y)) continue;
					const d = Math.max(Math.abs(x - o.x), Math.abs(y - o.y));
					if (d < bestD) { bestD = d; bestT = c; }
				}
			}
			if (bestT >= 0) {
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) blocked[base + fy * W + fx] &= ~OCCUPIED;
				o.x = bestT % W; o.y = (bestT / W) | 0;
				o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`;
				delete o.__walled; delete o.__guardAt;
				footprintBlock(o.template, o.x, o.y, l, W, H, blocked);
				out.moved = (out.moved || 0) + 1;
				continue;
			}
		}
		if (spot < 0) { out.left++; continue; }
		if (process.env.VMAPGEN_DEAR_TRACE) console.error(`[dear] (${o.x},${o.y}) guard at (${spot % W},${(spot / W) | 0})`);
		const sized = lootGuardEntry(pl, l, W, o, p, rng, spot, tpl);
		if (sized) { pl.objects.push(sized); footprintBlock(tpl, spot % W, (spot / W) | 0, l, W, H, blocked); monsterAt.add(spot); out.posted++; continue; }
		let level = Math.max(1, Math.min(7, (LEVEL[o.type] || 4) + Math.round(Number(p.monsterStrength) || 0)));
		// a template map writes its guards as the creatures its zones allow: the nearest such guard of the same zone lends its
		// creature and level, so this one is written the same way
		let lend = null, ld = Infinity;
		for (const m of pl.objects) {
			if ((m.l || 0) !== l || !MON.test(m.type) || !m.guardCreature || m.doorway) continue;
			if (pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[o.y * W + o.x]) continue;
			const d = Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y));
			if (d < ld) { ld = d; lend = m; }
		}
		if (lend) { const lv = /Level(\d)/.exec(lend.type); if (lv) level = +lv[1]; }
		const ge = objectEntry(`randomMonsterLevel${level}`, spot % W, (spot / W) | 0, l, tpl, 'object', lend && lend.options ? { ...lend.options } : monsterOptions(level, p, rng));
		if (lend) ge.guardCreature = lend.guardCreature;
		pl.objects.push(ge);
		footprintBlock(tpl, spot % W, (spot / W) | 0, l, W, H, blocked);
		monsterAt.add(spot);
		out.posted++;
	}
	// a creature dwelling with no monster on or beside its footprint gets one on a free tile beside its entrance, as a dear pile does
	// (DMB Dev's picture pass: the crystal cavern at (54,26), 72x72 one level four players seed 1, guard 3 tiles off)
	if (Number(p.guardDwellings) !== 0 && (Number.isFinite(p.dwellingGuardWeight) ? Number(p.dwellingGuardWeight) !== 0 : Number(p.lootGuardWeight) !== 0 && Number(p.guardTreasure) !== 0))
		for (const o of pl.objects.slice()) {
			if ((o.l || 0) !== l || !/^creatureGenerator/.test(o.type) || !o.template || !o.template.mask) continue;
			// a dwelling laid in a whole pile: the pile has its one guard at its way in, or none because the engine gives a pile of that value none (wholepiles.js; S110, K 2026-10-31: guards exactly as stock, one creature per pile).
			// 11 to 18 stacks a map on Jebus Cross 108 were second guards from here (2026-12-22)
			if (o.__pile) continue;
			const foot =new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x));
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) foot.add(vy * W + vx);
			const ring = new Set();
			for (const c of foot) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = (c % W) + dx, y = ((c / W) | 0) + dy; if (x >= 0 && y >= 0 && x < W && y < H && !foot.has(y * W + x)) ring.add(y * W + x); }
			if ([...foot, ...ring].some(c => monsterAt.has(c))) continue;
			const vis = visitableCells(o.template, o.x, o.y).map(([x, y]) => [x, y]);
			let spot = -1, sd = Infinity;
			const crowdAtD = c => { const x = c % W, y = (c / W) | 0; for (const m of monsterAt) if (Math.max(Math.abs(m % W - x), Math.abs(((m / W) | 0) - y)) < GAP) return true; return false; };
			for (const c of ring) {
				const x = c % W, y = (c / W) | 0;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || (blocked[base + c] & (OCCUPIED | RESERVED)) || roads.has(c)) continue;
				if (pl.openMask && !pl.openMask[c]) continue;
				if (pl.p && pl.p.water && pl.p.water[c]) continue;
				if (pl.zone && pl.zone[c] !== pl.zone[o.y * W + o.x]) continue;
				let byRoad = false;
				for (let ey = -1; ey <= 1 && !byRoad; ey++) for (let ex = -1; ex <= 1; ex++) if (roads.has((y + ey) * W + x + ex)) { byRoad = true; break; }
				if (byRoad || GOLD.claimed(blocked, base + c)) continue;
				const d = Math.min(...vis.map(([vx, vy]) => Math.max(Math.abs(vx - x), Math.abs(vy - y))), 9) + (crowdAtD(c) ? 10 : 0);
				if (d < sd) { sd = d; spot = c; }
			}
			if (spot < 0) { out.left++; continue; }
			const sized = lootGuardEntry(pl, l, W, o, p, rng, spot, tpl);
			if (sized) { pl.objects.push(sized); footprintBlock(tpl, spot % W, (spot / W) | 0, l, W, H, blocked); monsterAt.add(spot); out.posted++; continue; }
			let level = Math.max(1, Math.min(7, 4 + Math.round(Number(p.monsterStrength) || 0)));
			let lend = null, ld = Infinity;
			for (const m of pl.objects) {
				if ((m.l || 0) !== l || !MON.test(m.type) || !m.guardCreature || m.doorway) continue;
				if (pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[o.y * W + o.x]) continue;
				const d = Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y));
				if (d < ld) { ld = d; lend = m; }
			}
			if (lend) { const lv = /Level(\d)/.exec(lend.type); if (lv) level = +lv[1]; }
			const ge = objectEntry(`randomMonsterLevel${level}`, spot % W, (spot / W) | 0, l, tpl, 'object', lend && lend.options ? { ...lend.options } : monsterOptions(level, p, rng));
			if (lend) ge.guardCreature = lend.guardCreature;
			pl.objects.push(ge);
			footprintBlock(tpl, spot % W, (spot / W) | 0, l, W, H, blocked);
			monsterAt.add(spot);
			out.posted++;
		}
	return out;
}

/**
 * On a one-level map with water the template's forced-underground zones (Coldshadow's four junctions) lay out wherever the islands fall, and one
 * of them can hold most of the dragon dwellings on a far island (K, 2026-10-06, islands 144x144: "on water maps with no underground, we should
 * make sure that the coldshadow dwellings only spawn in the middle ... 3 crystal dragon caverns in the bottom right island"; the zone was 63 tiles
 * from the centre with 7 of the 12 dwellings). A neutral dragon dwelling in such a zone farther from the centre than 30% of the map's side moves,
 * with its guard, into the nearest of those zones that lie within that distance, onto ground that has room for it; none within it, nothing moves.
 * Returns a line for the log, or null.
 */
function gatherDragons(plans, W, H, blocked, p, rng) {
	// with several small dragon islands each keeps its own dwellings (K, 2026-10-15: 4 or more smaller islands containing the dragon dwellings)
	if (process.env.VMAPGEN_GATHER_DRAGONS === '0' || plans.length !== 1 || p.dragonIslesApart) return null;
	const pl = plans[0], l = 0, base = 0, zone = pl.zone, water = pl.p && pl.p.water;
	if (!zone || !water || !p.zonePlan) return null;
	const DRAGON = /^(frozenCliffs|crystalCavern|magicForest|sulfurousLair)$/i;
	const recs = (p.zonePlan.perLevel && p.zonePlan.perLevel[0]) || [];
	const junction = new Set();
	recs.forEach((z, i) => { if (z && (z.wasUnderground || z.forcedLevel === 'underground')) junction.add(i); });
	if (junction.size < 2) return null;
	const cen = new Map();
	for (let c = 0; c < W * H; c++) {
		const z = zone[c];
		if (z < 0 || !junction.has(z) || water[c]) continue;
		const e = cen.get(z) || { n: 0, x: 0, y: 0 };
		e.n++; e.x += c % W; e.y += (c / W) | 0;
		cen.set(z, e);
	}
	const R = 0.28 * Math.min(W, H), cx = W / 2, cy = H / 2;
	const dist = z => { const e = cen.get(z); return e && e.n ? Math.hypot(e.x / e.n - cx, e.y / e.n - cy) : Infinity; };
	const near = [...junction].filter(z => dist(z) <= R).sort((a, b) => dist(a) - dist(b));
	if (!near.length) return null;
	const MON = /^(monster|randomMonster)/;
	const moved = [];
	const load = new Map(near.map(z => [z, 0]));
	for (const o of pl.objects) if (/^creatureGenerator/.test(o.type) && DRAGON.test(o.subtype || '') && load.has(zone[o.y * W + o.x])) load.set(zone[o.y * W + o.x], load.get(zone[o.y * W + o.x]) + 1);
	for (const o of pl.objects.slice()) {
		if ((o.l || 0) !== l || !/^creatureGenerator/.test(o.type) || !DRAGON.test(o.subtype || '') || !o.template) continue;
		const z0 = zone[o.y * W + o.x];
		if (!junction.has(z0) || Math.hypot(o.x - cx, o.y - cy) <= R) continue;
		// the target: the central junction zone holding the fewest dragon dwellings so far
		const targets = [...load.keys()].sort((a, b) => load.get(a) - load.get(b) || dist(a) - dist(b));
		let spot = null, tz = -1;
		for (const z of targets) { spot = sceneryRoom(pl, l, W, H, blocked, o.template, q => q === z, (x, y) => Math.hypot(x - cx, y - cy)); if (spot && Math.hypot(spot.x - cx, spot.y - cy) <= R) { tz = z; break; } spot = null; }
		if (!spot) { moved.push(`${o.subtype} (${o.x},${o.y}): no room`); continue; }
		// its guard: the stacks within a tile of its footprint or entrance go with it, the strongest one only
		const foot = blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y));
		const guards = pl.objects.filter(m => (m.l || 0) === l && MON.test(m.type) && foot.some(([fx, fy]) => Math.max(Math.abs(fx - m.x), Math.abs(fy - m.y)) <= 1));
		const guard = guards.sort((a, b) => ((b.options && b.options.amount) || 0) - ((a.options && a.options.amount) || 0))[0] || null;
		clearScenery(pl, l, W, H, blocked, { gone: new Set([o, ...guards]) });
		const gone = clearScenery(pl, l, W, H, blocked, spot);
		const e = objectEntry(o.type, spot.x, spot.y, l, o.template, o.subtype, o.options ? { ...o.options } : undefined);
		pl.objects.push(e);
		footprintBlock(o.template, spot.x, spot.y, l, W, H, blocked);
		markApproach(o.template, spot.x, spot.y, l, W, H, blocked);
		if (guard) {
			const g = spot.ways[0], gx = g % W, gy = (g / W) | 0;
			const ge = objectEntry(guard.type, gx, gy, l, guard.template, 'object', guard.options ? { ...guard.options } : undefined);
			if (guard.guardCreature) ge.guardCreature = guard.guardCreature;
			pl.objects.push(ge);
			footprintBlock(guard.template, gx, gy, l, W, H, blocked);
		}
		load.set(tz, load.get(tz) + 1);
		moved.push(`${o.subtype} (${o.x},${o.y}) zone ${z0} to (${spot.x},${spot.y}) zone ${tz}, ${gone} scenery piece(s) cleared`);
	}
	return moved.length ? moved.join('; ') : null;
}


/**
 * A town with no road on the tile in front of its entrance and no free way to a road of its zone (14 of 1,097 towns on the 80-map grid; K's XL
 * map: two neutral towns in pockets of scenery) gets the scenery on its shortest way cleared: the way runs over open ground at 1 a tile and over a
 * scenery piece (not one touching a zone line) at 4, inside the town's own zone, to the nearest road tile within 130 steps (loot and monsters at 2 a tile). The pieces go whole.
 * Returns { cleared, towns }; joinBareTowns then lays the road over the way.
 */
function clearWayToRoad(pl, l, W, H, blocked) {
	const out = { cleared: 0, towns: 0 };
	const R = pl.roadCells, zone = pl.zone;
	if (!R || !R.size || !zone) return out;
	const base = l * W * H, water = pl.p && pl.p.water;
	const cover = objectCover(pl, l, W, H);
	// loot and monsters are no wall for the road (a pickup vanishes when taken, a hero fights through a monster): the way crosses them at 2 a tile, and
	// joinBareTowns lays the road over them. VMAPGEN_TOWN_ROAD_SOFT=0 keeps them walls.
	const softCells = new Set();
	const wallOk = process.env.VMAPGEN_TOWN_ROAD_WALL !== '0';
	if (process.env.VMAPGEN_TOWN_ROAD_SOFT !== '0')
		for (const q of pl.objects) if ((q.l || 0) === l && q.template && q.template.mask && (/^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|monster|randomMonster)/.test(q.type)))
			for (const [fx, fy] of blockingCells(q.template, q.x, q.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) softCells.add(fy * W + fx);
	const onLine = c => {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== zone[c]) return true;
		}
		return false;
	};
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !/^(town|randomTown)$/.test(o.type)) continue;
		const vis = visitableCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H - 1).map(([x, y]) => y * W + x);
		if (!vis.length) continue;
		const front = vis.map(c => c + W);
		if (front.some(c => R.has(c)) || vis.some(c => R.has(c))) continue;
		const z = zone[vis[0]];
		// a zone with no road of its own (an island zone alone on its island): the way runs to what joinBareTowns joins there instead,
		// an object a hero visits 8 tiles off or the shore (a neutral island town in scenery, i108 seed 2, 2026-10-09)
		let zoneHasRoad = false;
		for (const c of R) if (zone[c] === z) { zoneHasRoad = true; break; }
		let goals = zoneHasRoad ? null : require('./gateroad').roadlessGoals(pl, W, H, l, blocked, OCCUPIED, visitableCells, o, vis, z);
		if (process.env.VMAPGEN_TOWNROAD_TRACE && goals) console.error(`[clearway] (${o.x},${o.y}) zone ${z}: no road in the zone, ${goals.size} goal tile(s) ${[...goals].slice(0, 6).map(g => (g % W) + "," + ((g / W) | 0)).join(" ")}`);
		// a zone with no road and nothing in it a road would run to: the way crosses into a zone it is linked to over free ground and runs to that
		// zone's road (144x144 four players seed 3, zone 8: a town in a zone of 228 tiles with no road, MapGen Dev's town-road)
		let crossOk = null;
		if (goals && !goals.size) {
			crossOk = new Set();
			for (const op of pl.openings || []) if (op.kind !== 'portal') { if (op.a === z) crossOk.add(op.b); else if (op.b === z) crossOk.add(op.a); }
			if (!crossOk.size) continue;
			goals = null;
		}
		const isGoal = c => (goals ? goals.has(c) : crossOk ? (R.has(c) && zone[c] !== z) : R.has(c));
		const cost = c => {
			if (crossOk && zone[c] !== z && crossOk.has(zone[c]) && !(water && water[c]) && !(blocked[base + c] & OCCUPIED)) return 1;
			if (zone[c] !== z || (water && water[c])) return -1;
			// cave rock of the zone is carved, off its zone lines (a cave start in a corner its floor reached only corner to corner, 36x36 two
			// players seed 2, MapGen Dev 2026-10-09)
			if (pl.openMask && !pl.openMask[c]) return onLine(c) ? -1 : 6;
			if (!(blocked[base + c] & OCCUPIED)) return 1;
			if (softCells.has(c) && !cover.scenAt.get(c)) return 2;
			const so = cover.scenAt.get(c);
			if (!so || cover.other.has(c)) return -1;
			// a piece on or beside a zone line is the wall: it goes only as a last way (9 a tile) and its line tiles are shut again below
			return blockingCells(so.template, so.x, so.y).some(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && onLine(fy * W + fx)) ? (wallOk ? 9 : -1) : 4;
		};
		let dist, prev, pq, hit = -1;
		// a roadless zone's far goals first; none reached, the nearer ones (4 tiles off: a cave start whose zone's other objects stood far beyond rock)
		for (let tier = 0; tier < 2 && hit < 0; tier++) {
		if (tier === 1) { if (!goals) break; goals = require('./gateroad').roadlessGoals(pl, W, H, l, blocked, OCCUPIED, visitableCells, o, vis, z, 4); if (!goals.size) break; }
		dist = new Map(); prev = new Map(); pq = [];
		// the tile in front of the entrance starts the way even when it lies across a zone line (a town in a small zone, its door on the line: 108x108
		// four players seed 3, MapGen Dev's town-road: the front tile was another zone's and no way started)
		for (const c of front) {
			const k = cost(c);
			if (k > 0) { dist.set(c, k); pq.push(c); }
			else if (!(blocked[base + c] & OCCUPIED) && !(water && water[c]) && !(pl.openMask && !pl.openMask[c])) { dist.set(c, 1); pq.push(c); }
		}
		while (pq.length) {
			let bi = 0;
			for (let i = 1; i < pq.length; i++) if (dist.get(pq[i]) < dist.get(pq[bi])) bi = i;
			const c = pq[bi]; pq[bi] = pq[pq.length - 1]; pq.pop();
			if (isGoal(c)) { hit = c; break; }
			if (dist.get(c) > 130) break;
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const u = x + dx, v = y + dy;
				if (u < 1 || v < 1 || u >= W - 1 || v >= H - 1) continue;
				const n = v * W + u, k = R.has(n) ? 1 : cost(n);
				if (k < 0) continue;
				const d = dist.get(c) + k;
				if (!dist.has(n) || d < dist.get(n)) { dist.set(n, d); prev.set(n, c); if (!pq.includes(n)) pq.push(n); }
			}
		}
		}
		if (process.env.VMAPGEN_TOWNROAD_TRACE && hit < 0) {
			console.error(`[clearway] (${o.x},${o.y}): no way within 130`);
			// the way that ignores every object: what stands on it
			const dd = new Map(), pv = new Map(), qq = [];
			for (const c of front) { dd.set(c, 0); qq.push(c); }
			let h2 = -1;
			for (let i = 0; i < qq.length && h2 < 0; i++) {
				const c = qq[i];
				if (isGoal(c)) { h2 = c; break; }
				const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
					const u = x + dx, v = y + dy;
					if (u < 1 || v < 1 || u >= W - 1 || v >= H - 1) continue;
					const n = v * W + u;
					if (dd.has(n) || zone[n] !== z || (water && water[n])) continue;
					dd.set(n, dd.get(c) + 1); pv.set(n, c); qq.push(n);
				}
			}
			const why = [];
			for (let c = h2; c !== undefined && c >= 0; c = pv.get(c)) {
				const so = cover.scenAt.get(c);
				why.push(`${c % W},${(c / W) | 0}:` + (!(blocked[base + c] & OCCUPIED) ? (pl.openMask && !pl.openMask[c] ? 'rock' : 'free') : so ? so.type + (blockingCells(so.template, so.x, so.y).some(([fx, fy]) => onLine(fy * W + fx)) ? '/line' : '') : cover.other.has(c) ? 'OTHER' : softCells.has(c) ? 'soft' : 'NOOBJ'));
			}
			console.error(`[clearway] its straight way (${why.length} tiles): ${why.slice(0, 40).join(' ')}`);
			console.error(`[clearway] costs on it: ${(() => { const r = []; for (let c = h2; c !== undefined && c >= 0; c = pv.get(c)) r.push(cost(c)); return r.join(' '); })()}; front ${front.map(c => (c % W) + ',' + ((c / W) | 0) + ':' + cost(c)).join(' ')}`);
		}
		if (hit < 0) continue;
		if (process.env.VMAPGEN_TOWNROAD_TRACE) { const pth = []; for (let c = hit; c !== undefined; c = prev.get(c)) pth.push((c % W) + ',' + ((c / W) | 0)); console.error(`[clearway] (${o.x},${o.y}) way of ${pth.length} tiles: ${pth.slice(0, 30).join(' ')}`); }
		const gone = new Set();
		for (let c = hit; c !== undefined; c = prev.get(c)) { const so = cover.scenAt.get(c); if (so && (blocked[base + c] & OCCUPIED) && !cover.other.has(c)) gone.add(so); }
		// scenery pieces overlap by design (packs and welds): a cell of the way two pieces hold stays blocked while the second stands, so every
		// scenery piece covering a cell of the way goes (108x108 four players seed 3, (49,59): 'still blocked' after the clearing and the town left bare)
		{
			const wayCells = new Set(); for (let c = hit; c !== undefined; c = prev.get(c)) wayCells.add(c);
			for (const q of pl.objects) {
				if ((q.l || 0) !== l || !q.template || !q.template.mask || gone.has(q)) continue;
				if (!(DECOR_TYPES_SET.has(q.type) || require('./decor').isTerrainDecorAnimation(q.template.animation)) || q.template.mask.some(r2 => /[AT]/.test(r2))) continue;
				if (blockingCells(q.template, q.x, q.y).some(([fx, fy]) => wayCells.has(fy * W + fx))) gone.add(q);
			}
		}
		const onPath = new Set(); for (let c = hit; c !== undefined; c = prev.get(c)) onPath.add(c);
		let carved = 0;
		if (pl.openMask) for (const c of onPath) if (!pl.openMask[c]) { pl.openMask[c] = 1; blocked[base + c] &= ~OCCUPIED; carved++; }
		if (carved) { out.rock = (out.rock || 0) + carved; if (!gone.size) out.towns++; }
		const wallCells = [];
		for (const so of gone) for (const [fx, fy] of blockingCells(so.template, so.x, so.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H && onLine(fy * W + fx) && !onPath.has(fy * W + fx)) wallCells.push(fy * W + fx);
		if (gone.size) {
			out.cleared += clearScenery(pl, l, W, H, blocked, { gone }); out.towns++;
			if (process.env.VMAPGEN_TOWNROAD_TRACE) console.error(`[clearway] after clearing (${o.x},${o.y}): still blocked on the way: ${[...onPath].filter(c => blocked[base + c] & OCCUPIED).map(c => (c % W) + ',' + ((c / W) | 0) + (cover.other.has(c) ? 'O' : softCells.has(c) ? 's' : cover.scenAt.has(c) ? 'S' : '?')).join(' ')}`);
			// the zone-line tiles the cleared pieces held, off the way, get a one-tile obstacle again (as joinZoneWaysIn does)
			if (pl.biomeTerrain) for (const c of wallCells) {
				if (blocked[base + c] & OCCUPIED) continue;
				let r = (c * 2654435761) >>> 0; const rng2 = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
				const sg = singleTemplate(pl.biomeTerrain[zone[c]], rng2);
				if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1) continue;
				pl.objects.push(objectEntry(sg.type, c % W, (c / W) | 0, l, sg.tpl, sg.subtype || 'object'));
				footprintBlock(sg.tpl, c % W, (c / W) | 0, l, W, H, blocked);
			}
		}
	}
	return out;
}


/**
 * The zone floor once more, on the finished ground: a zone of 50 tiles or more holds at least one visited object, pile or stack a 100 of its
 * ground tiles (mapsight's empty-zone rule, every ground tile counted). fillBareWindows' floor runs before the late passes, and the floor they
 * dig afterwards (the late zone join's carve, the export's rock turned to floor under an obstacle) can make a zone of 50 from a sliver the fill
 * left bare: pw_000 (180x180 two levels) zone 119 on level 1 had 13 floor tiles at the fill, 29 after the passes and 52 in the written map, and
 * nothing on them. Resource piles of the zone's own kind (or the level's, or any) go on free tiles a hero walks to from a town, gate or
 * monolith, the tile with the most free ground round it first, never on a road. VMAPGEN_ZONE_FLOOR_LATE=0 off. Returns the piles added.
 */
function zoneFloorLate(plans, l, W, H) {
	const pl = plans[l];
	if (process.env.VMAPGEN_ZONE_FLOOR_LATE === '0' || !pl || !pl.zone) return 0;
	const N = W * H, zone = pl.zone, open = pl.openMask, water = pl.p && pl.p.water, roads = pl.roadCells || new Set();
	const ground = c => zone[c] >= 0 && (!open || open[c]) && !(water && water[c]);
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam|monster|randomMonster)/;
	const wall = new Uint8Array(N), pass = new Uint8Array(N);
	const tiles = new Map(), n = new Map();
	for (let c = 0; c < N; c++) if (ground(c)) tiles.set(zone[c], (tiles.get(zone[c]) || 0) + 1);
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		const cells = blockingCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H);
		const pick = PICK.test(o.type);
		for (const [x, y] of cells) { wall[y * W + x] = 1; if (pick) pass[y * W + x] = 1; }
		const vis = o.template.mask.some(r => r.includes('A'));
		if (!vis && !pick) continue;
		const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y];
		if (v[0] < 0 || v[1] < 0 || v[0] >= W || v[1] >= H) continue;
		const z = zone[v[1] * W + v[0]];
		if (z >= 0) n.set(z, (n.get(z) || 0) + 1);
	}
	// a loot zone (treasure, high or low loot) of 100 tiles or more carries max(3, min(8, land / 40)) loot objects (piles, banks, dwellings, mines),
	// the grid's placed-loot rule (the Opus Reviewer's pass 106): pw_005 (72x72 seven players) zone 8 had 7 of 8 once a dearer bank took the
	// cheap piles' share. VMAPGEN_LOOT_FLOOR=0 off.
	const LOOT = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|seaChest|flotsam|creatureBank|creatureGenerator|mine|abandonedMine)/;
	const all = new Map(), loot = new Map(), want = new Map();
	if (process.env.VMAPGEN_LOOT_FLOOR !== '0') {
		for (let c = 0; c < N; c++) if (zone[c] >= 0) all.set(zone[c], (all.get(zone[c]) || 0) + 1);
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask || !LOOT.test(o.type)) continue;
			const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y];
			if (v[0] < 0 || v[1] < 0 || v[0] >= W || v[1] >= H) continue;
			const z = zone[v[1] * W + v[0]];
			if (z >= 0) loot.set(z, (loot.get(z) || 0) + 1);
		}
		for (const [z, a] of all) {
			// the zone's class as the sidecar writes it: a template zone's type, else the free layout's biome class
			const m = pl.zoneMeta && pl.zoneMeta[z], type = (m && m.spec ? m.spec.type : null) || (pl.classes && pl.classes[z]);
			if (a < 100 || !['treasure', 'highLoot', 'lowLoot'].includes(type)) continue;
			const need = Math.max(3, Math.min(8, Math.ceil((tiles.get(z) || 0) / 40)));
			if ((loot.get(z) || 0) < need) want.set(z, need - (loot.get(z) || 0));
		}
	}
	const short = [...new Set([...[...tiles].filter(([z, t]) => t >= 50 && (n.get(z) || 0) * 100 < t).map(([z]) => z), ...want.keys()])];
	if (!short.length) return 0;
	// nor under a picture: every cell of an object's mask is drawn on, and a stack's picture covers its tile, the one left, the one above and the
	// one up-left (the Opus Reviewer on 21cf9e7: the piles come after both declip passes, so one laid there stays under it, K's Hellsteed over a
	// relic). VMAPGEN_ZONE_FLOOR_DRAWN=0 tests blocking cells only.
	const drawn = new Uint8Array(N);
	if (process.env.VMAPGEN_ZONE_FLOOR_DRAWN !== '0') for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		const m = o.template.mask, h = m.length;
		for (let i = 0; i < h; i++) for (let j = 0; j < m[i].length; j++) { if (m[i][j] === '0') continue; const x = o.x - (m[i].length - 1 - j), y = o.y - (h - 1 - i); if (x >= 0 && y >= 0 && x < W && y < H) drawn[y * W + x] = 1; }
		if (/^(monster|randomMonster)/.test(o.type)) for (const [dx, dy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) { const x = o.x + dx, y = o.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) drawn[y * W + x] = 1; }
	}
	const free = c => ground(c) && !wall[c] && !roads.has(c) && !drawn[c];
	const walk = c => ground(c) && (!wall[c] || pass[c]);
	const seen = new Uint8Array(N), st = [];
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolith)/.test(o.type)) continue;
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
			const u = vx + dx, v = vy + dy;
			if (u < 0 || v < 0 || u >= W || v >= H || seen[v * W + u] || !walk(v * W + u)) continue;
			seen[v * W + u] = 1; st.push(v * W + u);
		}
	}
	while (st.length) {
		const c = st.pop(), x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u < 0 || v < 0 || u >= W || v >= H || seen[v * W + u] || !walk(v * W + u)) continue;
			seen[v * W + u] = 1; st.push(v * W + u);
		}
	}
	const piles = [];
	for (const q of plans) for (const o of q.objects || []) if (o.template && o.template.mask && /^(resource|randomResource)$/.test(o.type)) piles.push(o);
	if (!piles.length) return 0;
	let added = 0;
	for (const z of short) {
		const own = piles.filter(o => (o.l || 0) === l && zone[o.y * W + o.x] === z), lvl = piles.filter(o => (o.l || 0) === l);
		const src = own.length ? own : lvl.length ? lvl : piles;
		while ((n.get(z) || 0) * 100 < tiles.get(z) || (want.get(z) || 0) > 0) {
			let best = -1, br = -1;
			for (let c = 0; c < N; c++) {
				if (zone[c] !== z || !seen[c] || !free(c)) continue;
				const x = c % W, y = (c / W) | 0;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
				let room = 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && free((y + dy) * W + x + dx)) room++;
				if (room >= 2 && room > br) { br = room; best = c; }
			}
			if (best < 0) break;
			const s = src[(added + z) % src.length], x = best % W, y = (best / W) | 0;
			pl.objects.push(objectEntry(s.type, x, y, l, s.template, s.subtype, s.options ? { ...s.options } : undefined));
			wall[best] = 1; pass[best] = 1;
			n.set(z, (n.get(z) || 0) + 1);
			if (want.has(z)) want.set(z, want.get(z) - 1);
			added++;
		}
	}
	return added;
}

/**
 * An 8x8 stretch of open ground with no loot, monster, mine, dwelling or bank in it gets one resource pile from its zone's own
 * (K, 2026-10-05, a brown zone with "mountain clumps and trees but almost no loot": 3.7% of 8x8 windows on 144 one level held none,
 * the engine's maps 0.7%). The pile goes on the free tile nearest the window's middle that has room around it (not a road, a
 * reserved or approach tile, nor one that would plug a passage). Returns { added }.
 */
function fillBareWindows(pl, l, W, H, blocked, p) {
	const out = { added: 0, lifted: 0 }, base = l * W * H, WIN = 8, STEP = 4;
	if (Number(p.resourceDensity) === 0 || !pl.zone) return out;
	const LOOT = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|monster|randomMonster|creatureGenerator|creatureBank|mine|abandonedMine)/;
	const roads = pl.roadCells || new Set(), water = pl.p && pl.p.water;
	const has = new Uint8Array(W * H);
	const piles = new Map();
	for (const o of pl.objects) {
		if ((o.l || 0) !== l) continue;
		if (LOOT.test(o.type) && o.x >= 0 && o.y >= 0 && o.x < W && o.y < H) {
			has[o.y * W + o.x] = 1;
			// the measure counts every tile of a pile, a mine or a dwelling
			if (o.template && o.template.mask) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) has[fy * W + fx] = 1;
		}
		if ((o.type === 'resource' || o.type === 'randomResource') && o.template) {
			const z = pl.zone[o.y * W + o.x];
			if (!piles.has(z)) piles.set(z, []);
			piles.get(z).push(o);
		}
	}
	const anyPile = [].concat(...piles.values());
	const land = c => pl.zone[c] >= 0 && !(water && water[c]) && (!pl.openMask || pl.openMask[c]);
	const free = c => land(c) && !(blocked[base + c] & (OCCUPIED | RESERVED | APPROACH)) && !roads.has(c);
	// the window's loot count and open ground
	const read = (x0, y0) => {
		let open = 0, n = 0;
		for (let y = y0; y < y0 + WIN; y++) for (let x = x0; x < x0 + WIN; x++) {
			const c = y * W + x;
			if (has[c]) n++;
			if (land(c) && !(blocked[base + c] & OCCUPIED)) open++;
		}
		return { open, n };
	};
	// one pile from the zone's own, on the free tile nearest the window's middle that has room around it
	const place = (x0, y0, minRoom = 4) => {
		let best = -1, bd = Infinity;
		for (let y = y0; y < y0 + WIN; y++) for (let x = x0; x < x0 + WIN; x++) {
			const c = y * W + x;
			if (!free(c)) continue;
			let room = 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && free((y + dy) * W + x + dx)) room++;
			if (room < minRoom) continue;
			// the pile need not be at the window's middle: a shift of up to 2 tiles either way (from the window and the count so far) keeps a plain from showing a grid of piles
			const dx0 = ((x0 * 7 + y0 * 13 + (out.added + out.lifted) * 5) % 5) - 2, dy0 = ((x0 * 11 + y0 * 3 + (out.added + out.lifted) * 7) % 5) - 2;
			const d = (x - (x0 + WIN / 2 + dx0)) ** 2 + (y - (y0 + WIN / 2 + dy0)) ** 2;
			if (d < bd) { bd = d; best = c; }
		}
		if (best < 0) return false;
		const src = piles.get(pl.zone[best]) && piles.get(pl.zone[best]).length ? piles.get(pl.zone[best]) : anyPile;
		if (!src || !src.length) return false;
		const s = src[(out.added + out.lifted) % src.length], x = best % W, y = (best / W) | 0;
		pl.objects.push(objectEntry(s.type, x, y, l, s.template, s.subtype, s.options ? { ...s.options } : undefined));
		footprintBlock(s.template, x, y, l, W, H, blocked);
		markApproach(s.template, x, y, l, W, H, blocked);
		has[best] = 1;
		return true;
	};
	for (let y0 = 1; y0 + WIN <= H - 1; y0 += STEP) for (let x0 = 1; x0 + WIN <= W - 1; x0 += STEP) {
		const w = read(x0, y0);
		if (w.n || w.open < 32) continue;
		if (place(x0, y0)) out.added++;
	}
	// a window under a third of the median of its neighbours (K, 2026-10-05: "0 loot, or a lot less than their neighbors") is lifted to
	// about half that median, from the zone's own piles; the windows are the 8x8 tiles of the level, the neighbours the eight around
	const nx = Math.floor((W - 2) / WIN), ny = Math.floor((H - 2) / WIN);
	const grid = [];
	for (let j = 0; j < ny; j++) { grid.push([]); for (let i = 0; i < nx; i++) grid[j].push(read(1 + i * WIN, 1 + j * WIN)); }
	for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
		const w = grid[j][i];
		if (w.open < 32) continue;
		const nb = [];
		for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
			if ((!di && !dj) || j + dj < 0 || i + di < 0 || j + dj >= ny || i + di >= nx) continue;
			const q = grid[j + dj][i + di];
			if (q.open >= 32) nb.push(q.n);
		}
		if (nb.length < 4) continue;
		nb.sort((u, v) => u - v);
		const med = (nb[(nb.length - 1) >> 1] + nb[nb.length >> 1]) / 2;
		if (med < 3 || w.n >= med / 3) continue;
		const want = Math.min(4, Math.ceil(med / 2) - w.n);
		for (let k = 0; k < want; k++) if (place(1 + i * WIN, 1 + j * WIN, 2)) out.lifted++; else break;
	}
	// a window far under the median of its level (K, 2026-10-06, the empty snow plain of a start zone: its neighbours were as bare as it was, so the
	// neighbour rule above passed it, and the zone's own median was that plain; MapGen Dev's biome-density check read 16 windows, 2304 land tiles and 32 objects): windows under 0.3 of
	// the level's median are lifted to 0.6 of it, from their zone's own piles
	const byZone = new Map();
	for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
		const w = read(1 + i * WIN, 1 + j * WIN);
		if (w.open < 32) continue;
		const z = pl.zone[(1 + j * WIN + 4) * W + 1 + i * WIN + 4] >= 0 ? 0 : -1;
		if (z < 0) continue;
		if (!byZone.has(z)) byZone.set(z, []);
		byZone.get(z).push([i, j, w]);
	}
	for (const [, ws] of byZone) {
		if (ws.length < 12) continue;
		const ns = ws.map(([, , w]) => w.n).sort((u, v) => u - v);
		const med = (ns[(ns.length - 1) >> 1] + ns[ns.length >> 1]) / 2;
		if (med < 4) continue;
		for (const [i, j, w] of ws) {
			if (w.n >= 0.3 * med) continue;
			const want = Math.min(5, Math.ceil(0.6 * med) - w.n);
			for (let k = 0; k < want; k++) if (place(1 + i * WIN, 1 + j * WIN, 2)) out.lifted++; else break;
		}
	}
	// A zone of 50 tiles or more holds at least one visited object, pile or guard a 100 of its tiles (mapsight's empty-zone rule): a sliver
	// zone has no 8x8 window with 32 open tiles, so nothing above reaches it (the Opus Reviewer's b72p4u zone 9, 0 of 72; K's road map
	// k108 seed 2090106454 zone 12, 1 of 107). Piles of its own kind, or the level's, go on free tiles a hero walks to from a town, gate or
	// monolith, one at a time, the tile with the most free ground round it first. VMAPGEN_ZONE_FLOOR=0 off.
	if (process.env.VMAPGEN_ZONE_FLOOR !== '0' && anyPile.length) {
		const tiles = new Map(), n = new Map();
		for (let c = 0; c < W * H; c++) { const z = pl.zone[c]; if (z >= 0 && !(water && water[c]) && (!pl.openMask || pl.openMask[c])) tiles.set(z, (tiles.get(z) || 0) + 1); }
		const short = () => [...tiles].filter(([z, t]) => t >= 50 && (n.get(z) || 0) * 100 < t).map(([z]) => z);
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
			const v = visitableCells(o.template, o.x, o.y)[0];
			if (!v) continue;
			const z = pl.zone[v[1] * W + v[0]];
			if (z >= 0) n.set(z, (n.get(z) || 0) + 1);
		}
		if (short().length) {
			// ground a hero walks: open land, or a monster's or a pickup's tile; from the tiles before every town, gate and monolith
			const walkAt = new Uint8Array(W * H);
			for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|randomMonster|monster)/.test(o.type))
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) walkAt[fy * W + fx] = 1;
			const walk = c => land(c) && (!(blocked[base + c] & OCCUPIED) || walkAt[c]);
			const seen = new Uint8Array(W * H), st = [];
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolith)/.test(o.type)) continue;
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
					const c = (vx + dx >= 0 && vy + dy >= 0 && vx + dx < W && vy + dy < H) ? (vy + dy) * W + vx + dx : -1;
					if (c >= 0 && !seen[c] && walk(c)) { seen[c] = 1; st.push(c); }
				}
			}
			while (st.length) {
				const c = st.pop(), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const t = v * W + u;
					if (!seen[t] && walk(t)) { seen[t] = 1; st.push(t); }
				}
			}
			out.floor = 0;
			for (const z of short()) {
				while ((n.get(z) || 0) * 100 < tiles.get(z)) {
					let best = -1, br = -1;
					for (let c = 0; c < W * H; c++) {
						if (pl.zone[c] !== z || !seen[c] || !free(c)) continue;
						const x = c % W, y = (c / W) | 0;
						if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
						let room = 0;
						for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && free((y + dy) * W + x + dx)) room++;
						// a tile with fewer than two free tiles round it would plug a way
						if (room >= 2 && room > br) { br = room; best = c; }
					}
					// none: a zone whose open ground is all path (MapGen Dev's 350 gate on d900c2f: five one-level zones of 50 to 140 tiles,
					// every open tile reserved; r1_45_72p2f zone 3, 27 open of 103, one pile). A cheap pile goes on a path tile a hero walks
					// (not a road, not before a door): it is taken in passing and blocks nothing (the piles here are resource piles). VMAPGEN_ZONE_FLOOR_PATH=0 off.
					if (best < 0 && process.env.VMAPGEN_ZONE_FLOOR_PATH !== '0') {
						const loose = c => land(c) && !(blocked[base + c] & (OCCUPIED | APPROACH)) && !roads.has(c);
						for (let c = 0; c < W * H; c++) {
							if (pl.zone[c] !== z || !seen[c] || !loose(c)) continue;
							const x = c % W, y = (c / W) | 0;
							if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
							let room = 0;
							for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && loose((y + dy) * W + x + dx)) room++;
							if (room >= 1 && room > br) { br = room; best = c; }
						}
					}
					if (best < 0) break;
					const src = piles.get(z) && piles.get(z).length ? piles.get(z) : anyPile;
					const s = src[(out.floor + z) % src.length], x = best % W, y = (best / W) | 0;
					pl.objects.push(objectEntry(s.type, x, y, l, s.template, s.subtype, s.options ? { ...s.options } : undefined));
					footprintBlock(s.template, x, y, l, W, H, blocked);
					markApproach(s.template, x, y, l, W, H, blocked);
					walkAt[best] = 1;
					n.set(z, (n.get(z) || 0) + 1);
					out.floor++;
				}
			}
		}
	}
	return out;
}

/**
 * The guard of a gold mine placed after the fill, on tile g: the strength the engine's own gold mine guards have on a template map (lootGuardEntry);
 * where the map writes no creatures, the nearest guard of the zone lends its creature, level and count.
 */
function postGoldGuard(pl, l, W, H, blocked, mine, g, p, rng) {
	const tpl = OBJECT_TEMPLATES.randomMonster, x = g % W, y = (g / W) | 0;
	let e = lootGuardEntry(pl, l, W, mine, p, rng, g, tpl);
	if (!e) {
		let lend = null, ld = Infinity;
		for (const m of pl.objects) {
			if ((m.l || 0) !== l || !/^(monster|randomMonster)/.test(m.type) || !m.guardCreature || m.doorway) continue;
			if (pl.zone && pl.zone[m.y * W + m.x] !== pl.zone[mine.y * W + mine.x]) continue;
			const d = Math.max(Math.abs(m.x - x), Math.abs(m.y - y));
			if (d < ld) { ld = d; lend = m; }
		}
		const lv = lend && /Level(\d)/.exec(lend.type), level = lv ? +lv[1] : 4;
		e = objectEntry(`randomMonsterLevel${level}`, x, y, l, tpl, 'object', lend && lend.options ? { ...lend.options } : monsterOptions(level, p, rng));
		if (lend) e.guardCreature = lend.guardCreature;
	}
	pl.objects.push(e);
	footprintBlock(tpl, x, y, l, W, H, blocked);
	markApproach(tpl, x, y, l, W, H, blocked);
	return e;
}

/**
 * A few gold mines on every free-layout map (K, 2026-11-19, S340: "No, keep a few gold mines on every Classic map"). The floor is 3 on a map 108 wide
 * or more and 2 under it (the originals' 10th percentile of gold mines is 3 on maps of 108 and up; 19 of the 161 original files have none and 10 have
 * one). The Nostalgia band of Classic's lever defaults has almost no mines outside the starts (VCMI's Mini Nostalgia has none, its Nostalgia about 9 at
 * 144 and 180), so this is the step that keeps gold on the map whatever the mine lever draws. It counts the gold mines the fill made and puts the missing
 * ones in zones that are not a player's, one at a time, in the zone with the fewest, as far from the others as the room allows, over interior scenery
 * as the late passes do (sceneryRoom), each with its own guard (postGoldGuard). Template maps are left alone.
 * VMAPGEN_GOLD_FLOOR=0 turns it off (the proof arm).
 */
function ensureGoldMines(plans, W, H, blocked, p, rng) {
	// a gold mine a pass took out since the fill gives its ground up
	for (let l = 0; l < plans.length; l++) GOLD.sync(blocked, l, plans[l].objects);
	if (process.env.VMAPGEN_GOLD_FLOOR === '0' || p.zonePlan) return null;
	const floor = Math.sqrt(W * H) >= 108 ? 3 : 2;
	const gold = [];
	for (let l = 0; l < plans.length; l++)
		for (const o of plans[l].objects) if ((o.l || 0) === l && o.type === 'mine' && o.subtype === 'goldMine') gold.push({ l, x: o.x, y: o.y });
	// a mirrored map's levels are each a map of their own (S341, K and the lead 2026-11-19: 3 per level): the floor counts level by level
	const mirrored = Number(p.mirrorLevels) >= 1 && plans.length > 1 && process.env.VMAPGEN_MIRROR_LEVELS !== '0';
	const short = l => (mirrored ? floor - gold.filter(g => g.l === l).length : floor - gold.length);
	let need = mirrored ? plans.reduce((s, _, l) => s + Math.max(0, short(l)), 0) : floor - gold.length;
	if (need <= 0) return null;
	const have = new Map(); // "l:zone" -> gold mines in it
	const zoneAt = (l, x, y) => plans[l].zone[y * W + x];
	for (const g of gold) { const k = g.l + ':' + zoneAt(g.l, g.x, g.y); have.set(k, (have.get(k) || 0) + 1); }
	const cands = [];
	for (let l = 0; l < plans.length; l++) {
		const pl = plans[l], seen = new Set();
		if (!pl.zone || !pl.classes) continue;
		for (let c = 0; c < W * H; c++) { const z = pl.zone[c]; if (z >= 0 && !seen.has(z) && pl.classes[z] !== BIOME_CLASS.PLAYER) { seen.add(z); cands.push({ l, z }); } }
	}
	const placed = [];
	let noRoom = 0;
	while (need > 0 && cands.length) {
		// the zone with the fewest gold mines first; ties by the generator's own stream
		const order = cands.map(c => ({ c, n: have.get(c.l + ':' + c.z) || 0, r: rng() })).sort((a, b) => a.n - b.n || a.r - b.r);
		let done = false;
		for (const { c } of order) {
			if (mirrored && short(c.l) <= 0) continue;
			const pl = plans[c.l], tpl = mineTemplate('goldMine', pl.biomeTerrain[c.z]);
			if (!tpl) continue;
			const far = (x, y) => -Math.min(Infinity, ...gold.filter(g => g.l === c.l).map(g => Math.hypot(g.x - x, g.y - y)));
			// only where one guard covers the whole front, and the guard goes down with the mine (goldfront.js, S110)
			const guarded = GOLD.wantsGuard(p, rng), at = c.l * W * H, roads = pl.roadCells || new Set(), stacks = new Set();
			for (const m of pl.objects) if ((m.l || 0) === c.l && /^(monster|randomMonster)/.test(m.type)) stacks.add(m.y * W + m.x);
			const tileAt = (x, y, own) => GOLD.guardTile(blocked, c.l, W, H, tpl, x, y, {
				open: t => !(blocked[at + t] & OCCUPIED) && !own.has(t) && (!pl.openMask || !!pl.openMask[t]) && !(pl.p && pl.p.water && pl.p.water[t]),
				stand: t => !(blocked[at + t] & (OCCUPIED | RESERVED)) && !roads.has(t) && pl.zone[t] === c.z,
				ground: t => (!pl.openMask || !!pl.openMask[t]) && !(pl.p && pl.p.water && pl.p.water[t]),
				stackAt: t => stacks.has(t) });
			const spot = sceneryRoom(pl, c.l, W, H, blocked, tpl, z => z === c.z, far, null, guarded ? (own, x, y) => tileAt(x, y, own) >= 0 : null);
			if (!spot) continue;
			clearScenery(pl, c.l, W, H, blocked, spot);
			const mine = objectEntry('mine', spot.x, spot.y, c.l, tpl, 'goldMine');
			pl.objects.push(mine);
			footprintBlock(tpl, spot.x, spot.y, c.l, W, H, blocked);
			markApproach(tpl, spot.x, spot.y, c.l, W, H, blocked);
			if (guarded) {
				const g = tileAt(spot.x, spot.y, new Set(blockingCells(tpl, spot.x, spot.y).map(([a, b]) => b * W + a)));
				if (g >= 0) postGoldGuard(pl, c.l, W, H, blocked, mine, g, p, rng);
				GOLD.claim(blocked, c.l, W, H, tpl, spot.x, spot.y);
			}
			gold.push({ l: c.l, x: spot.x, y: spot.y });
			have.set(c.l + ':' + c.z, (have.get(c.l + ':' + c.z) || 0) + 1);
			placed.push(`L${c.l} (${spot.x},${spot.y})`);
			done = true;
			break;
		}
		if (!done) { noRoom++; break; }
		need--;
	}
	return `${placed.length} gold mine(s) added to reach ${floor}${noRoom ? ', no room for the rest' : ''}: ${placed.join(' ')}`;
}

/**
 * A start zone no player takes holds a neutral town (S037, K 2026-11-05: "neutral towns should be what empty starts are"). keptNeutralTowns and the stand-in keep the town in
 * the zone's wishes (72d94fa), and the fill puts it down, but on a small map the fill can find no room in a thin zone ("a zone 5 town found no room": 8MM6, 6LM10, 6LM10a, 8MM6a,
 * Doubled 8MM6 and Nostalgia 2 at 72x72 two players, one zone each, the held spot refused for its footprint and 60 blind draws found none). This pass runs after the late seal sweep,
 * when the map has stopped moving: for each spare start zone with a wish and no town in it, a random town is set where sceneryRoom finds room (open ground or interior scenery, no
 * zone line, a way in of its own zone), the farthest spot from every start and town. Nothing happens where the zone has its town. VMAPGEN_SPARE_TOWN=0 skips it with the keep.
 */
function ensureSpareTowns(plans, W, H, blocked, p) {
	if (process.env.VMAPGEN_SPARE_TOWN === '0' || !(neutralTownScale(p) > 0)) return null;
	const tpl = OBJECT_TEMPLATES.randomTown, placed = [], missed = [];
	for (let l = 0; l < plans.length; l++) {
		const pl = plans[l], meta = pl.zoneMeta;
		if (!pl.zone || !meta) continue;
		const isTown = o => (o.l || 0) === l && /^(town|randomTown)$/.test(o.type) && o.template;
		const owned = pl.objects.filter(o => isTown(o) && o.options && o.options.owner);
		const have = new Map();
		for (const o of pl.objects) if (isTown(o)) { const z = pl.zone[o.y * W + o.x]; have.set(z, (have.get(z) || 0) + 1); }
		for (let z = 0; z < meta.length; z++) {
			const m = meta[z];
			if (!m || m.ownerColor || !m.spec || !/^(playerStart|cpuStart)$/.test(m.spec.type) || !(m.towns && m.towns.length) || have.get(z)) continue;
			const far = (x, y) => -Math.min(Infinity, ...pl.objects.filter(o => isTown(o)).map(o => Math.max(Math.abs(o.x - x), Math.abs(o.y - y))));
			const spot = sceneryRoom(pl, l, W, H, blocked, tpl, zz => zz === z, far);
			if (!spot) { missed.push(`L${l} zone ${z}`); continue; }
			clearScenery(pl, l, W, H, blocked, spot);
			let near = null, best = Infinity;
			for (const o of owned) { const d = Math.max(Math.abs(o.x - spot.x), Math.abs(o.y - spot.y)); if (d < best) { best = d; near = o; } }
			pl.objects.push(objectEntry('randomTown', spot.x, spot.y, l, tpl, 'object', near && near.options && near.options.owner ? { alignmentToPlayer: near.options.owner } : undefined));
			footprintBlock(tpl, spot.x, spot.y, l, W, H, blocked);
			markApproach(tpl, spot.x, spot.y, l, W, H, blocked);
			have.set(z, 1);
			placed.push(`L${l} zone ${z} (${spot.x},${spot.y})`);
		}
	}
	return placed.length || missed.length ? `${placed.length} town(s) set in start zones no player takes: ${placed.join(' ')}${missed.length ? `; no room in ${missed.join(', ')}` : ''}` : null;
}

function ensureSignatureDwelling(plans, W, H, blocked, objectPools, p, rng) {
	const cands = objectPools.__sigCands || [], rich = objectPools.__richZones || new Set();
	if (!rich.size || !(cands.length || objectPools.__sigDw)) return null;
	const sub = new Set(cands.map(c => c.subtype));
	const idOf = (l, z) => { const lz = p.zonePlan.perLevel && p.zonePlan.perLevel[l]; return lz && lz[z] ? lz[z].id : undefined; };
	// K, 2026-10-04, islands Coldshadow: "each dragon island should have at least one generation structure": every rich zone with no
	// town (a band from 50000) holds one of the signature dwellings, not only the map. The kinds go round, so a map with four dragon
	// zones shows more than one kind (his map had a single Frozen Cliffs).
	const have = new Set(), kinds = new Map(), present = new Set();
	for (let l = 0; l < plans.length; l++) {
		const zone = plans[l].zone;
		if (zone) for (let c = 0; c < W * H; c++) if (zone[c] >= 0) present.add(idOf(l, zone[c]));
		for (const o of plans[l].objects)
			if ((o.l || 0) === l && /^creatureGenerator/.test(o.type) && sub.has(o.subtype)) {
				kinds.set(o.subtype, (kinds.get(o.subtype) || 0) + 1);
				if (zone) have.add(idOf(l, zone[o.y * W + o.x]));
			}
	}
	// a dragon island is a rich zone with no town of its own (Coldshadow's four junction zones); the rich zone with the castle keeps
	// what its piles drew
	const recOf = id => (p.zonePlan.perLevel || []).flat().find(z => z && z.id === id);
	// K, 2026-10-05: "at least one dwelling per center island on island coldshadows". On an islands layout the rich zone with the
	// castle (Coldshadow's centre, zone 21) is an island of its own in the middle, and it takes one too; a start's zone never does
	const shape = require('./water').shapeOf(p);
	const islands = !!(shape && shape.islands && Number(p.waterCoverage) > 0);
	const wanted = [...rich].filter(id => present.has(id) && !have.has(id) && recOf(id) && !recOf(id).playerTowns && (islands || !recOf(id).neutralTowns));
	const lines = [];
	for (const id of wanted) {
		const pool = cands.length ? cands : [objectPools.__sigDw];
		const fewest = Math.min(...pool.map(c => kinds.get(c.subtype) || 0));
		const tied = pool.filter(c => (kinds.get(c.subtype) || 0) === fewest);
		const d = tied[(rng() * tied.length) | 0];
		if (!d || !d.tpl) continue;
		let best = null;
		for (let l = 0; l < plans.length && !(best && best.cost === 0); l++) {
			const spot = sceneryRoom(plans[l], l, W, H, blocked, d.tpl, z => idOf(l, z) === id, () => 0);
			if (spot && (!best || spot.cost < best.cost)) best = spot;
		}
		if (!best) { lines.push(`zone ${id}: no room`); continue; }
		const { l, x, y, ways } = best, pl = plans[l], base = l * W * H;
		const gone = clearScenery(pl, l, W, H, blocked, best);
		pl.objects.push(objectEntry(d.type, x, y, l, d.tpl, d.subtype));
		footprintBlock(d.tpl, x, y, l, W, H, blocked);
		markApproach(d.tpl, x, y, l, W, H, blocked);
		const g = ways[0], gx = g % W, gy = (g / W) | 0;
		pl.objects.push(objectEntry('randomMonsterLevel6', gx, gy, l, OBJECT_TEMPLATES.randomMonster, 'object', monsterOptions(6, p, rng)));
		blocked[base + g] |= OCCUPIED;
		kinds.set(d.subtype, (kinds.get(d.subtype) || 0) + 1);
		lines.push(`zone ${id}: ${d.subtype || d.type} at (${x},${y}) level ${l}, ${gone} scenery object(s) cleared, guarded`);
	}
	return lines.length ? lines.join('; ') : null;
}

/**
 * A template's extra dwellings (K, 2026-11-13, S199: "GOLEM FACTORIES. ITS SUPPOSED TO BE GOLEM FACTORIES ... THE GOLEM FACTORIES DENSITY WAS WAY
 * HIGHER THAN USUAL ON THAT MAP"). The original Golems Aplenty.h3m holds 14 Golem Factories on its 72x72 map of two levels, 10 on the surface and
 * 4 underground (TemplateFactory\census\Golems_Aplenty.md, read from the file and recounted by the Checker): 1.35 to every 1000 tiles of the map's
 * levels; ours held none. mod/template-settings.json `extraDwellings` ([{ type, subtype, per1000 }]) gives a template its own density of one kind of
 * dwelling, over its neutral zones (no start's) in proportion to their ground, each on the spot with the fewest scenery tiles under it and as far
 * as it can be from the same kind already placed, the scenery under it cleared whole. The Dwelling density lever scales the count. Guards and open
 * approaches are the later passes' (closeApproaches), as for every dwelling. VMAPGEN_EXTRA_DWELLINGS=0 off. Returns a line for the log, or null.
 */
function placeExtraDwellings(plans, W, H, blocked, p, rng) {
	const rules = ((p.zonePlan && p.zonePlan.templateSettings) || {}).extraDwellings || [];
	const pool = require('./economy').DWELLING_POOL;
	const idOf = (l, z) => { const lz = p.zonePlan.perLevel && p.zonePlan.perLevel[l]; return lz && lz[z] ? lz[z].id : undefined; };
	const recs = new Map();
	for (const lz of p.zonePlan.perLevel || []) for (const z of lz || []) if (z) recs.set(z.id, z);
	const lines = [];
	for (const rule of rules) {
		const d = pool.find(x => x.subtype === rule.subtype && (!rule.type || x.type === rule.type));
		if (!d || !d.tpl) { lines.push(`${rule.subtype}: no template for it`); continue; }
		const areas = new Map();
		for (let l = 0; l < plans.length; l++) {
			const zone = plans[l].zone, water = plans[l].p && plans[l].p.water;
			if (!zone) continue;
			for (let c = 0; c < W * H; c++) {
				const z = zone[c];
				if (z < 0 || (water && water[c])) continue;
				const rec = recs.get(idOf(l, z));
				if (!rec || rec.playerTowns || /^(playerStart|cpuStart)$/.test(rec.type || '')) continue;
				areas.set(l + ':' + z, (areas.get(l + ':' + z) || 0) + 1);
			}
		}
		const total = [...areas.values()].reduce((s, v) => s + v, 0);
		const lever = Number.isFinite(Number(p.dwellingDensity)) ? Number(p.dwellingDensity) : 1;
		const want = Math.round(Number(rule.per1000) * W * H * plans.length / 1000 * lever);
		if (!total || !(want > 0)) continue;
		const keys = [...areas.keys()], placedAt = [];
		let placed = 0, noRoom = 0, cleared = 0;
		for (let i = 0; i < want; i++) {
			let best = null;
			for (let tries = 0; tries < 4 && !best; tries++) {
				let r = rng() * total, k = 0;
				while (k < keys.length - 1 && (r -= areas.get(keys[k])) > 0) k++;
				const [l, z] = keys[k].split(':').map(Number);
				const mine = placedAt.filter(q => q.l === l);
				const spot = sceneryRoom(plans[l], l, W, H, blocked, d.tpl, q => q === z,
					(x, y) => -Math.min(Infinity, ...mine.map(q => Math.hypot(q.x - x, q.y - y))));
				if (spot) best = spot;
			}
			if (!best) { noRoom++; continue; }
			const { l, x, y } = best, pl = plans[l];
			cleared += clearScenery(pl, l, W, H, blocked, best);
			pl.objects.push(objectEntry(d.type, x, y, l, d.tpl, d.subtype));
			footprintBlock(d.tpl, x, y, l, W, H, blocked);
			markApproach(d.tpl, x, y, l, W, H, blocked);
			placedAt.push({ l, x, y });
			placed++;
		}
		lines.push(`${d.subtype}: ${placed} of ${want} placed over ${keys.length} neutral zone(s) (${rule.per1000} to 1000 tiles of ${plans.length} level(s)), ${cleared} scenery object(s) cleared${noRoom ? `, ${noRoom} found no room` : ''}`);
	}
	return lines.length ? lines.join('; ') : null;
}

/**
 * Where a template `tpl` can stand in a zone `zoneOk(z)` accepts, on open ground or over interior scenery: the spot
 * with the fewest scenery tiles under it, then the lowest `score(x, y)`. Nothing goes on a zone line (a tile beside
 * another zone), and no scenery piece that touches one is cleared, so every border stays shut; retile.js only dresses
 * cells that a scenery object covers, so a piece is removed whole or not at all. The way in needs two open tiles of
 * the same zone, and `waysOk(ways)` when given. Returns { l, x, y, cost, ways, gone } or null; clearScenery() then takes
 * the pieces out.
 */
function sceneryRoom(pl, l, W, H, blocked, tpl, zoneOk, score, waysOk = null, footOk = null, useShadow = true) {
	const zone = pl.zone, base = l * W * H;
	if (!zone) return null;
	const water = pl.p && pl.p.water;
	const onLine = c => {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== zone[c]) return true;
		}
		return false;
	};
	const cover = objectCover(pl, l, W, H);
	const scenAt = new Map();
	for (const [c, o] of cover.scenAt) {
		const cells = blockingCells(o.template, o.x, o.y).filter(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H).map(([fx, fy]) => fy * W + fx);
		if (!cells.some(onLine)) scenAt.set(c, o);
	}
	const road = pl.roadCells || new Set();
	// the tile straight below a town's, a gate's or a monolith's door stays free: ensureStartMines put a mine's body on a start town's door front
	// (the pairwise grid's pw_014, Coldshadow 36x36: the town's door at (14,16), the mine's wall at (14,17)), and the road then reached
	// the door at a corner, two dead ends in the game (the tiles beside it may go: keeping all three left a cramped start without its sawmill,
	// pw_028). VMAPGEN_ROOM_FRONTS=0 off
	const fronts = new Set();
	if (process.env.VMAPGEN_ROOM_FRONTS !== '0')
		for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(randomTown|town)$|^(subterraneanGate|monolith)/.test(o.type))
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) if (allowedDirs(o.template).some(([dx, dy]) => !dx && dy === 1) && vy + 1 < H) fronts.add((vy + 1) * W + vx);
	// every visitable object's ways in, so no footprint here closes the last open one (38a8551's grid: a start's sawmill placed late by
	// ensureStartMines over every way in of pw_036's bear idol (16,3) and pw_005's renegade tower (8,5); 10 land objects sealed on the 98 maps
	// were such). A tile a pickup or a stack stands on is a way in (taken or fought). VMAPGEN_ROOM_WAYS=0 off.
	const others = [], onTile = new Set();
	if (process.env.VMAPGEN_ROOM_WAYS !== '0') for (const q of pl.objects) {
		if ((q.l || 0) !== l || !q.template || !q.template.mask) continue;
		if (/^(monster|randomMonster|resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison)/.test(q.type))
			for (const [fx, fy] of blockingCells(q.template, q.x, q.y)) onTile.add(fy * W + fx);
		if (/^(monster|randomMonster)/.test(q.type) || !q.template.mask.some(r => r.includes('A'))) continue;
		const qo = new Set(blockingCells(q.template, q.x, q.y).map(([a, b]) => b * W + a)), qw = [];
		for (const [vx, vy] of visitableCells(q.template, q.x, q.y)) for (const [dx, dy] of allowedDirs(q.template)) {
			const x = vx + dx, y = vy + dy;
			if (x >= 0 && y >= 0 && x < W && y < H && !qo.has(y * W + x)) qw.push(y * W + x);
		}
		if (qw.length) others.push(qw);
	}
	// a hero comes to the building once it stands, and to every thing he came to before it stood (heroways.js). Two free tiles before its door say neither: a Golem Factory went into the mouth of a dead end and its own walls
	// shut its door off (Golems Aplenty 72x72, four players, two levels, 2026-12-25). The spots are asked in the order of their cost; when none passes the first one stands, as before.
	const landAt = c => zone[c] >= 0 && !(water && water[c]) && (!pl.openMask || !!pl.openMask[c]), heroOf = (list, free) => require('./heroways').heroWays({ W, H, C: require('./content'), objects: list,
		ground: c => landAt(c) && (onTile.has(c) || free.has(c) || !(blocked[base + c] & OCCUPIED)), water: water ? c => !!water[c] : null });
	const here = pl.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && o.template !== tpl); let now = null;
	const comesTo = s => {
		const own = blockingCells(tpl, s.x, s.y).map(([a, b]) => b * W + a), free = new Set(); for (const o of s.gone) for (const [a, b] of blockingCells(o.template, o.x, o.y)) free.add(b * W + a);
		const then = heroOf([...here.filter(o => !s.gone.has(o)), { type: 'building', x: s.x, y: s.y, l, template: tpl }], free);
		return s.ways.some(c => then.reached(c)) && !now.loses(own, 8);
	};
	const shutsOne = own => others.some(qw => qw.some(d => own.has(d)) && !qw.some(d => !own.has(d) && !(water && water[d]) && (!(blocked[base + d] & OCCUPIED) || onTile.has(d))));
	let best = null; const spots = [];
	const roomArt = process.env.VMAPGEN_ROOM_ART !== '0', artStacks = require('./content').artStacks;
	const roomEdge = process.env.VMAPGEN_ROOM_EDGE !== '0' && tpl.mask && tpl.mask.some(r => r.includes('A')) ? { h: tpl.mask.length, w: Math.max(...tpl.mask.map(r => r.length)) } : null;
	for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
		const z = zone[y * W + x];
		if (z < 0 || !zoneOk(z)) continue;
		// a visited object's whole picture on the map, as footprintFits keeps it (K, 2026-10-08, the top edge): ensureSignatureDwelling put a magic
		// forest (three rows) at (49,1,L1) on pw_007, the edge check in generate.js moved it a row down onto its own way in, and it was shut in a
		// four-tile pocket. VMAPGEN_ROOM_EDGE=0 off.
		if (roomEdge && (y < roomEdge.h - 1 || x < roomEdge.w - 1)) continue;
		let ok = true, cost = 0;
		const gone = new Set();
		for (const [fx, fy] of blockingCells(tpl, x, y)) {
			if (fx < 1 || fy < 1 || fx >= W - 1 || fy >= H - 1) { ok = false; break; }
			const c = fy * W + fx;
			if (zone[c] !== z || road.has(c) || onLine(c) || fronts.has(c)) { ok = false; break; }
			// no cell of the footprint on water: water cells carry a zone's id and no OCCUPIED mark, so a start mine moved here by moveMine stood with a
			// cell in the sea (the gate's pw_011_72p8uf with 0004: a sawmill, 1 of 6 cells on water; the Opus Reviewer, pass 198)
			if (water && water[c]) { ok = false; break; }
			if ((blocked[base + c] & OCCUPIED) || cover.scenAt.has(c) || cover.other.has(c)) {
				const o = scenAt.get(c);
				if (!o) { ok = false; break; }
				for (const q of (process.env.VMAPGEN_ROOM_ALL_SCENERY !== '0' && cover.scenAll && cover.scenAll.get(c)) || [o]) {
					// every piece over the cell goes, and none that touches a zone line may
					if (q !== o && blockingCells(q.template, q.x, q.y).some(([fx2, fy2]) => fx2 >= 0 && fy2 >= 0 && fx2 < W && fy2 < H && onLine(fy2 * W + fx2))) { ok = false; break; }
					if (!gone.has(q)) { gone.add(q); cost += blockingCells(q.template, q.x, q.y).length; }
				}
				if (!ok) break;
			}
		}
		if (!ok) continue;
		// S249 (K 2026-11-15: "warriors tomb overlayed on a dragon utopia"): no building's picture over another building's, as footprintFits keeps it for the
		// fill. The late passes that find a spot here (the signature dwelling, a template's extra dwellings such as Golems Aplenty's Golem Factories, a moved
		// start mine) never asked: 11 buildings on 8 Golems Aplenty maps sat under a Golem Factory's picture. VMAPGEN_ROOM_ART=0 off.
		if (roomArt && artStacks(tpl, x, y, l, W, H, blocked)) continue;
		// no picture over an entrance's, and no way in under one (K's 876637007: the signature dwelling sulfurousLair (13,2) went where
		// every way in lay under the gate (13,5)'s picture, 2026-10-14). VMAPGEN_FILL_SHADOW=0 off, as for the fill.
		const shadowOn = useShadow && process.env.VMAPGEN_FILL_SHADOW === '1';
		if (shadowOn && pictureOnShadow(tpl, x, y, l, W, H, blocked)) continue;
		// the object's own footprint is no way in (a mine entered from its sides counted its own two side tiles)
		const own = new Set(blockingCells(tpl, x, y).map(([fx, fy]) => fy * W + fx));
		const ways = approachCells(tpl, x, y, l, W, H, blocked).filter(c => zone[c] === z && !own.has(c) && !cover.scenAt.has(c) && !cover.other.has(c) && !(shadowOn && shadowAt(blocked, base + c)));
		if (ways.length < 2 || (waysOk && !waysOk(ways)) || (footOk && !footOk(own, x, y)) || shutsOne(own)) continue;
		const sc = score(x, y);
		spots.push({ l, x, y, cost, sc, ways, gone });
	}
	spots.sort((a, b) => a.cost - b.cost || (a.sc < b.sc ? -1 : a.sc > b.sc ? 1 : 0));
	// each question walks the level, so at most the 60 best spots a hero comes to now (or where scenery goes) are asked
	if (spots.length) { now = heroOf(here, new Set()); best = spots.filter(s => s.gone.size || s.ways.some(c => now.reached(c))).slice(0, 60).find(comesTo) || spots[0]; }
	// no room clear of the pictures: the old rule, so a dragon zone still gets its dwelling (876637007's zone 18 found none, 2026-10-14)
	if (!best && useShadow && process.env.VMAPGEN_FILL_SHADOW === '1') return sceneryRoom(pl, l, W, H, blocked, tpl, zoneOk, score, waysOk, footOk, false);
	return best;
}

/** Take out the scenery pieces sceneryRoom() chose, freeing every cell no other object blocks. Returns how many. */
/** openShutEntries: the pass above. A tile a pickup or a monster stands on counts as a way in (taken or beaten); a tile under water or rock
 * does not. Returns { opened, left }. */
function openShutEntries(pl, l, W, H, blocked) {
	const base = l * W * H, out = { opened: 0, left: 0 };
	const GONE = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|randomMonster|monster)/;
	const water = pl.p && pl.p.water, om = pl.openMask;
	const pass = new Set();
	for (const o of pl.objects)
		if ((o.l || 0) === l && o.template && o.template.mask && GONE.test(o.type))
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pass.add(fy * W + fx);
	const isDecor = o => DECOR_TYPES_SET.has(o.type) && o.template && o.template.mask && !o.template.mask.some(r => /[AT]/.test(r));
	// a tile under a monolith's or a gate's picture, its passable V cells too, is no way in a player sees (K, 2026-10-11, "two-way monolith
	// blocking nearby gem pond"; MapGen Dev 2026-10-13 on 71886b1, K's seed 321088871: the pond (70,58), its one open way in (71,59) under
	// the monolith (71,60)). VMAPGEN_OPEN_SHADOW=0 counts such a tile open again.
	const shadow = new Set();
	if (process.env.VMAPGEN_OPEN_SHADOW !== '0')
		for (const e of pl.objects) {
			if ((e.l || 0) !== l || !e.template || !e.template.mask || !/^(monolith|subterraneanGate)/.test(e.type)) continue;
			const m = e.template.mask;
			for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) {
				if (!/[VBA]/.test(m[i][j])) continue;
				const x = e.x - (m[i].length - 1 - j), y = e.y - (m.length - 1 - i);
				if (x >= 0 && y >= 0 && x < W && y < H) shadow.add(y * W + x);
			}
		}
	for (const o of [...pl.objects]) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || GONE.test(o.type) || isDecor(o) || !o.template.mask.some(r => /A/.test(r))) continue;
		const ways = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
			for (const [dx, dy] of allowedDirs(o.template)) {
				const x = vx + dx, y = vy + dy;
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				const c = y * W + x;
				if ((water && water[c]) || (om && !om[c])) continue;
				ways.push(c);
			}
		if (!ways.length || ways.some(c => (!(blocked[base + c] & OCCUPIED) || pass.has(c)) && !shadow.has(c))) continue;
		let done = false;
		for (const c of ways.filter(c => !shadow.has(c))) {
			const cx = c % W, cy = (c / W) | 0;
			const on = pl.objects.filter(q => (q.l || 0) === l && q.template && q.template.mask && blockingCells(q.template, q.x, q.y).some(([fx, fy]) => fx === cx && fy === cy));
			if (!on.length || !on.every(isDecor)) continue;
			clearScenery(pl, l, W, H, blocked, { gone: new Set(on) });
			if (!(blocked[base + c] & OCCUPIED)) { done = true; break; }
		}
		if (done) out.opened++; else out.left++;
	}
	return out;
}

// the scenery closeDiagonalSteps may clear for a road tile: decor with no visiting or trigger cell (plan.js road pass, and generate.js's last one)
// (and HotA's animals, scenery with no visiting cell: a pig at (91,22) kept a road stepping round a doorway guard, the Reviewer's pass 115)
const diagIsDecor = o => (DECOR_TYPES_SET.has(o.type) || (o.template && (require('./decor').isTerrainDecorAnimation(o.template.animation) || /(^|\/)animals\//i.test(String(o.template.animation || ''))))) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2));

function clearScenery(pl, l, W, H, blocked, spot) {
	const gone = spot.gone, base = l * W * H;
	if (!gone.size) return 0;
	if (process.env.VMAPGEN_WATCH) { const [wx, wy] = process.env.VMAPGEN_WATCH.split(',').map(Number); for (const o of gone) if (Math.abs(o.x - wx) <= 1 && Math.abs(o.y - wy) <= 1) console.error(`[watch] clearScenery L${l} takes ${o.type} (${o.x},${o.y}) from ${new Error().stack.split(String.fromCharCode(10)).slice(2, 5).map(q => q.trim()).join(' < ')}`); }
	const keep = new Set();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template && !gone.has(o)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) keep.add(fy * W + fx);
	for (const o of gone) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) { const c = fy * W + fx; if (fx >= 0 && fy >= 0 && fx < W && fy < H && !keep.has(c)) blocked[base + c] &= ~OCCUPIED; }
	pl.objects = pl.objects.filter(o => !gone.has(o));
	return gone.size;
}

/**
 * Every start gets the sawmill and ore pit placeStarterMines() promises. On a map far below its template's size
 * (Coldshadow on 36x36, one level) the walls and scenery had covered nearly every tile of a start's zone by then, and
 * 5 of 8 starter mines over 4 seeds went missing (K, 2026-10-03: "small coldshadow's is scuffed"). A start with no
 * mine of a kind in its own zone that it reaches without a fight gets one over that zone's interior scenery, about 6 tiles from its town, where the
 * engine and the corpus put them. freeStartMines() then opens the walk to it. VMAPGEN_START_MINE_ROOM=0 off.
 */
/** The town's door still leads a road 4-way to 20 free tiles with `own` (a mine's footprint) blocked: two starter mines walled a cave start but
 * for a corner step, and no road left it (36x36 two players seed 2, MapGen Dev 2026-10-09) */
function townWayOut4(l, W, H, blocked, t, own) {
	const base = l * W * H, seen = new Set(), q = [];
	for (const c of approachCells(t.template, t.x, t.y, l, W, H, blocked)) if (!own.has(c) && !(blocked[base + c] & OCCUPIED) && !seen.has(c)) { seen.add(c); q.push(c); }
	for (let i = 0; i < q.length && seen.size < 20; i++) {
		const c = q[i], cx = c % W, cy = (c / W) | 0;
		for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
			const nx = cx + dx, ny = cy + dy, n = ny * W + nx;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H || seen.has(n) || own.has(n) || (blocked[base + n] & OCCUPIED)) continue;
			seen.add(n); q.push(n);
		}
	}
	return seen.size >= 20;
}

/**
 * A pickup whose picture touches a monolith's or a gate's (markShadow, fillLevel) after the passes that lay or move loot late (the guard
 * pocket moves, the trades, the sweeps): MapGen Dev's approach-shadow, K's seed 876637007 kept 7 after the fill refused them, a resource
 * pile (26,7) beside the monolith (25,7) among them. It moves to a tile within two steps that keeps its picture clear, on ground no
 * object, road or kept path holds, and inside the ring of the guard that watched it if one did; a cheap pile with no such tile is taken
 * off, a dear one is left. Returns { moved, dropped, left }.
 */
function clearEntranceShadow(pl, l, W, H, blocked) {
	const out = { moved: 0, dropped: 0, left: 0 }, base = l * W * H, road = pl.roadCells || new Set();
	// a prison too (K, 2026-10-12: "prison is inaccesible in my start biome"; his seed 876637007, the prison (12,4) with 4 of its tiles and
	// 5 of its 6 ways in under the subterranean gate (13,5)'s picture: the step in is legal, but the picture is the gate's)
	const PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison)/;
	const CHEAP = /^(resource|randomResource|treasureChest|campfire)$/;
	const mons = pl.objects.filter(o => (o.l || 0) === l && /^(monster|randomMonster)/.test(o.type));
	// every entrance standing now is marked, the gates laid after the fill too (K's 876637007: a gems pile (19,15) under a gate's
	// picture the fill's marks did not know)
	for (const e of pl.objects) {
		if ((e.l || 0) !== l || !e.template || !e.template.mask || !/^(monolith|subterraneanGate)/.test(e.type)) continue;
		const m = e.template.mask;
		for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) {
			if (!/[VBA]/.test(m[i][j])) continue;
			const x = e.x - (m[i].length - 1 - j), y = e.y - (m.length - 1 - i);
			if (x >= 0 && y >= 0 && x < W && y < H) markShadow(blocked, base + y * W + x);
		}
	}
	// the tiles other objects (not scenery) stand on, and whether a picture at (x, y) would cover one
	const taken = new Set();
	// (a cheap pickup does not count: a moved prison may cover one, which is taken off; evenStartTakes, after this, tops a start up again)
	for (const q of pl.objects) if ((q.l || 0) === l && q.template && q.template.mask && !CHEAP.test(q.type) && !(DECOR_TYPES_SET.has(q.type) && !q.template.mask.some(r2 => /[AT]/.test(r2))))
		for (const [fx, fy] of blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y))) taken.add(fy * W + fx);
	const pictureOver = (tpl, x, y) => { const m = tpl.mask; for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) { if (!/[VBA]/.test(m[i][j])) continue; const fx = x - (m[i].length - 1 - j), fy = y - (m.length - 1 - i); if (taken.has(fy * W + fx)) return true; } return false; };
	for (const o of pl.objects.slice()) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask || !PICK.test(o.type)) continue;
		// on water too: a Pandora's box stood on the sea beside a shipyard (MapGen Dev's water-objects, coast108 seed 1, (89,18))
		const wetHere = l === 0 && pl.p && pl.p.water && blockingCells(o.template, o.x, o.y).some(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && pl.p.water[fy * W + fx]);
		if (!wetHere && !pictureOnShadow(o.template, o.x, o.y, l, W, H, blocked)) continue;
		const guard = mons.find(m => Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y)) <= 1);
		const own = blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a);
		// lift it, then look for a tile
		for (const c of own) blocked[base + c] &= ~OCCUPIED;
		// its own tiles are not another object's; where it ends up they are, for the pickups moved after it (the Opus Reviewer, pass 48)
		const ownAll = () => blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y)).map(([fx, fy]) => fy * W + fx);
		const counted = !CHEAP.test(o.type);
		if (counted) for (const c of ownAll()) taken.delete(c);
		let to = null, guardTo = null;
		// a tile for it: on open ground off the road and the water, its picture on no shadow and over no other object, and a way in under no picture
		const spotOk = (x, y) => {
			if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || road.has(y * W + x) || (l === 0 && pl.p && pl.p.water && pl.p.water[y * W + x])) return false;
			if (!footprintFits(o.template, x, y, l, W, H, blocked, true) || pictureOnShadow(o.template, x, y, l, W, H, blocked)) return false;
			// its picture over no other object (the prison of K's 876637007 first landed with three piles under its picture)
			if (pictureOver(o.template, x, y)) return false;
			// nor under a monster's picture: a creature is drawn over its own tile, the one to its left, the one above and the one up and left
			// (declip.js SHADOW; K's map seed 1479105351, a relic moved from under the monolith (76,65) to (74,65), up and left of its guard)
			if (process.env.VMAPGEN_DEAR_SHADE !== '0' && mons.some(m => { const ddx = x - m.x, ddy = y - m.y; return ddx >= -1 && ddx <= 0 && ddy >= -1 && ddy <= 0; })) return false;
			const own2 = new Set(blockingCells(o.template, x, y).map(([a, b]) => b * W + a));
			return approachCells(o.template, x, y, l, W, H, blocked).some(c => !own2.has(c) && !shadowAt(blocked, base + c));
		};
		// an unguarded prison may go up to ten tiles, inside its own zone (K's 876637007: the prison (12,4) in a walled corner, nothing
		// free within two, and its 3x3 picture over other objects within six)
		const reach = !guard && o.type === 'prison' ? 10 : 2, z0 = pl.zone ? pl.zone[o.y * W + o.x] : -1;
		for (let r = 1; r <= reach && !to; r++)
			for (let dy = -r; dy <= r && !to; dy++) for (let dx = -r; dx <= r && !to; dx++) {
				if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
				const x = o.x + dx, y = o.y + dy;
				if (guard && Math.max(Math.abs(guard.x - x), Math.abs(guard.y - y)) > 1) continue;
				if (r > 2 && pl.zone && pl.zone[y * W + x] !== z0) continue;
				if (spotOk(x, y)) to = [x, y];
			}
		// none in its guard's ring: the two move together, up to four tiles in its zone, the guard onto a tile beside it, when the guard watches nothing
		// else and stands on no zone line (K's 876637007 kept a major artifact under the gate (28,26)'s picture and a relic under (4,22)'s,
		// each guard's ring full; brief item 3, 2026-10-14). VMAPGEN_SHADOW_PAIR=0 leaves them.
		if (!to && guard && pl.objects.includes(guard) && process.env.VMAPGEN_SHADOW_PAIR !== '0') {
			// what else it guards: anything but a cheap pile, a monster or scenery within a tile of it; a monolith or a gate only when the guard
			// stands at its door (the gate (28,26)'s picture reaches the guard (28,24), which guards the pickups, not the gate)
			const near1 = cells => cells.some(([fx, fy]) => Math.max(Math.abs(fx - guard.x), Math.abs(fy - guard.y)) <= 1);
			// a gold mine whose front tile lies in the guard's ring is watched by it too (the gold re-site's open mine (11,43), 108x108 two levels three players seed 4: the guard went with a resource off a gate's picture and left the mine open). VMAPGEN_GOLD_PILE_WAY=0 off.
			const goldFront = q => q.type === 'mine' && q.subtype === 'goldMine' && process.env.VMAPGEN_GOLD_PILE_WAY !== '0' && visitableCells(q.template, q.x, q.y).some(([vx, vy]) => allowedDirs(q.template).some(([ddx, ddy]) => near1([[vx + ddx, vy + ddy]])));
			const others = pl.objects.some(q => q !== o && q !== guard && (q.l || 0) === l && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type)
				&& !CHEAP.test(q.type) && !(DECOR_TYPES_SET.has(q.type) && !q.template.mask.some(r2 => /[AT]/.test(r2)))
				&& (/^(monolith|subterraneanGate)/.test(q.type) ? near1(visitableCells(q.template, q.x, q.y))
					: near1(blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y))))) || pl.objects.some(q => q !== o && (q.l || 0) === l && q.template && q.template.mask && goldFront(q));
			let line = false;
			const zg = pl.zone ? pl.zone[guard.y * W + guard.x] : -1;
			if (pl.zone) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const x = guard.x + dx, y = guard.y + dy;
				if (x >= 0 && y >= 0 && x < W && y < H && pl.zone[y * W + x] !== zg) line = true;
			}
			if (process.env.VMAPGEN_SHADOW_TRACE) console.error(`[shadow] ${o.type} (${o.x},${o.y}) guard (${guard.x},${guard.y}) watches others ${others}, on a zone line ${line}`);
			if (!others && !line) {
				const gOwn = blockingCells(guard.template, guard.x, guard.y).map(([a, b]) => b * W + a);
				for (const c of gOwn) blocked[base + c] &= ~OCCUPIED;
				// the guard's tile is the one whose ring takes the most of the new spot's open ways in; the first spot it takes them all at
				// wins, else the one leaving fewest (the approach closing ran before this pass: the first try left (32,26) open beside a major)
				let best = null;
				for (let r = 1; r <= 4 && !(best && !best.open); r++)
					for (let dy = -r; dy <= r && !(best && !best.open); dy++) for (let dx = -r; dx <= r && !(best && !best.open); dx++) {
						if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
						const x = o.x + dx, y = o.y + dy;
						if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || (pl.zone && pl.zone[y * W + x] !== z0)) continue;
						if (!spotOk(x, y)) continue;
						const own2 = new Set(blockingCells(o.template, x, y).concat(visitableCells(o.template, x, y)).map(([a, b]) => b * W + a));
						const ways = approachCells(o.template, x, y, l, W, H, blocked).filter(c => !own2.has(c) && !(blocked[base + c] & OCCUPIED));
						for (let gy = y - 1; gy <= y + 1; gy++) for (let gx = x - 1; gx <= x + 1; gx++) {
							const g = gy * W + gx;
							if (gx < 1 || gy < 1 || gx >= W - 1 || gy >= H - 1 || own2.has(g) || road.has(g) || taken.has(g) || shadowAt(blocked, base + g)) continue;
							if ((l === 0 && pl.p && pl.p.water && pl.p.water[g]) || (pl.zone && pl.zone[g] !== z0)) continue;
							// a monster is no removable object: its tile may not be another object's way in (the Opus Reviewer, pass 51)
							if (!footprintFits(guard.template, gx, gy, l, W, H, blocked, false)) continue;
							const open = ways.filter(c => c !== g && Math.max(Math.abs(c % W - gx), Math.abs(((c / W) | 0) - gy)) > 1).length;
							if (!best || open < best.open) best = { to: [x, y], g: [gx, gy], open };
						}
					}
				// only where the guard takes every open way in: one left open is the defect this pass exists to end (pass 51)
				if (best && !best.open) { to = best.to; guardTo = best.g; }
				if (!guardTo) for (const c of gOwn) blocked[base + c] |= OCCUPIED;
				if (process.env.VMAPGEN_SHADOW_TRACE) console.error(`[shadow]   pair spot ${to ? to.join(',') + ' guard ' + guardTo.join(',') : 'none'}`);
			}
		}
		if (to) {
			o.x = to[0]; o.y = to[1]; o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`;
			// the cheap pickups its picture now covers go
			const under = new Set(); { const m = o.template.mask; for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) if (/[VBA]/.test(m[i][j])) under.add((o.y - (m.length - 1 - i)) * W + o.x - (m[i].length - 1 - j)); }
			const gone = pl.objects.filter(q => q !== o && (q.l || 0) === l && CHEAP.test(q.type) && q.template && blockingCells(q.template, q.x, q.y).some(([fx, fy]) => under.has(fy * W + fx)));
			if (gone.length) { clearScenery(pl, l, W, H, blocked, { gone: new Set(gone) }); out.cleared = (out.cleared || 0) + gone.length; }
			footprintBlock(o.template, o.x, o.y, l, W, H, blocked);
			if (counted) for (const c of ownAll()) taken.add(c);
			if (guardTo) {
				// its tiles leave and join the taken ones as a pickup's do (pass 51: the pass-48 hole, for the guard)
				const gAll = () => blockingCells(guard.template, guard.x, guard.y).concat(visitableCells(guard.template, guard.x, guard.y)).map(([fx, fy]) => fy * W + fx);
				for (const c of gAll()) taken.delete(c);
				guard.x = guardTo[0]; guard.y = guardTo[1]; guard.instanceName = `${guard.type}_${guard.x}_${guard.y}_${l}`;
				for (const c of gAll()) taken.add(c);
				footprintBlock(guard.template, guard.x, guard.y, l, W, H, blocked);
				out.pairs = (out.pairs || 0) + 1;
			}
			out.moved++;
		} else if (CHEAP.test(o.type) || wetHere) {   // one on water goes whatever it is worth: no hero reaches it from land
			pl.objects.splice(pl.objects.indexOf(o), 1);
			out.dropped++;
			// and its guard, when it now watches nothing: no other object within a tile of it and no zone line in its ring (a doorway's
			// guard stays). A stack beside nothing is a defect a player sees (the lead, 2026-10-13: the guard (88,18) on coast108 seed 1)
			if (guard && pl.objects.includes(guard)) {
				const near = pl.objects.some(q => q !== guard && (q.l || 0) === l && q.template && q.template.mask && !/^(monster|randomMonster)/.test(q.type)
					&& !(DECOR_TYPES_SET.has(q.type) && !q.template.mask.some(r2 => /[AT]/.test(r2)))
					&& blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y)).some(([fx, fy]) => Math.max(Math.abs(fx - guard.x), Math.abs(fy - guard.y)) <= 1));
				const z0 = pl.zone ? pl.zone[guard.y * W + guard.x] : -1;
				let door = false;
				if (pl.zone) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const x = guard.x + dx, y = guard.y + dy;
					if (x >= 0 && y >= 0 && x < W && y < H && pl.zone[y * W + x] >= 0 && pl.zone[y * W + x] !== z0) door = true;
				}
				if (!near && !door) { clearScenery(pl, l, W, H, blocked, { gone: new Set([guard]) }); out.guards = (out.guards || 0) + 1; }
			}
		} else {
			for (const c of own) blocked[base + c] |= OCCUPIED;
			if (counted) for (const c of ownAll()) taken.add(c);
			out.left++;
		}
	}
	return out;
}

/**
 * A test for a footprint `own` beside start town `t`: true when every tile under it is blocked now (scenery the placement clears),
 * so no walk loses a tile, the town's walk with no fight (open ground and pickups, never into a guard's ring) least of all. A late
 * mine laid on open ground took a start's home piece from 26 tiles to 7 (K's small Coldshadow seed 876637007) and cut another's
 * cheap way out (gate 33349 to 86005).
 */
function walkKeeper(pl, l, W, H, blocked, t) {
	const N = W * H, base = l * N;
	const ring = new Uint8Array(N), pass = new Uint8Array(N);
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|prison|seaChest|flotsam)/;
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		if (/^(monster|randomMonster)/.test(o.type)) { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = o.x + dx, y = o.y + dy; if (x >= 0 && y >= 0 && x < W && y < H) ring[y * W + x] = 1; } }
		else if (PASS.test(o.type)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pass[fy * W + fx] = 1;
	}
	const seeds = approachCells(t.template, t.x, t.y, l, W, H, blocked).filter(c => !ring[c]);
	const seen = new Uint8Array(N), q = [];
	for (const c of seeds) { seen[c] = 1; q.push(c); }
	for (let i = 0; i < q.length; i++) {
		const c = q[i], x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
			const n = v * W + u;
			if (seen[n] || ring[n] || ((blocked[base + n] & OCCUPIED) && !pass[n])) continue;
			seen[n] = 1; q.push(n);
		}
	}
	// a footprint on blocked tiles only (scenery it clears) takes no open tile from any walk: a mine on a guard's ring tile, off the
	// start's walk, shut the way past that guard (blue's way out 33349 to 62865); on(c) says whether a tile is on the start's walk
	// and a scenery piece under it lies wholly under it, so clearing it frees no tile outside: a piece reaching past a sawmill's footprint
	// had closed a dwelling's way in, and went with it (K settings 108x108 two players seed 23, the impCrucible (14,2))
	const coverOf = new Map();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask)
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) (coverOf.get(fy * W + fx) || coverOf.set(fy * W + fx, []).get(fy * W + fx)).push(o);
	const keeps = own => [...own].every(c => !seen[c] && (blocked[base + c] & OCCUPIED) && !pass[c]
		&& (coverOf.get(c) || []).every(o => blockingCells(o.template, o.x, o.y).every(([fx, fy]) => own.has(fy * W + fx))));
	keeps.on = c => !!seen[c];
	return keeps;
}

/**
 * A start's own wood and ore behind no stack of level 5 or more (K, 2026-10-14, his 144x144 six-player Coldshadow map seed 2042393645, red:
 * "my wood (being a primary resource) blocked behind high-tier creatures is not how the game should be (least of all in a starting biome)";
 * the sawmill (32,139) in red's own zone, 17 tiles from the town, beside an Ammut and 33 Earth Elementals, both level 5). The engine's maps
 * almost never do it (MapGen Dev's start-resource-guard check: 1 of 706 start-area mines on 108 engine maps guarded above level 1). The
 * whole start zone counts, not a distance: K's sawmill lay past both checks' radii (12 and 14). In each player start's zone, a sawmill, an
 * ore pit, a wood pile or an ore pile that the town's walk inside the zone reaches only by stepping into the ring of a stack of level 5+
 * (his sawmill's stacks stood beside it, one ring across the only walk to its door): a pile moves onto ground the start walks to with no
 * fight; a mine moves onto the zone's scenery the start walks to with no fight; failing that, each such stack on the walk that guards
 * nothing else becomes a weak one, level 2 or lower at no more than CAP (the lead's ruling, 2026-10-14: a same-strength stack of a lower
 * level is the same fight). Returns { found, moved, mines, weakened, left }. VMAPGEN_START_PRIMARY=0 skips it (VMAPGEN_START_PRIMARY_TRACE=1 lists what it finds).
 */
/**
 * S617: whether covering `cells` would shut a pickup (an object of a type `pickRe` names, on level l) in: it reaches 12 free tiles over open
 * ground now and fewer with the cells covered. `isOpen(cell)` is what a hero can step on, fight or collect his way across; `isFree(cell)` is
 * bare ground. A pickup beside none of the cells, or already shut in, is not this call's (the sweeps judge those).
 */
function cutsOffPickup(cells, objects, l, W, H, isOpen, isFree, pickRe, buildings = false) {
	const set = new Set(cells);
	for (const q of objects) {
		if ((q.l || 0) !== l || !q.template) continue;
		// S631 (K, 2026-11-29: "blocked veterans hall"): a building has an entrance, not a tile to stand on: its way in is the tiles before its visiting
		// cells (allowedDirs), and covering the last open one shuts the building in as surely as it shuts a pickup in. `buildings`: every object with a
		// visiting cell that is not a pickup or a stack counts, by those entrance tiles.
		let seeds = [q.y * W + q.x];
		if (!pickRe.test(q.type)) {
			if (!buildings || /^(monster|randomMonster)/.test(q.type)) continue;
			seeds = [];
			for (const [vx, vy] of visitableCells(q.template, q.x, q.y))
				for (const [dx, dy] of allowedDirs(q.template)) {
					const nx = vx + dx, ny = vy + dy;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H) seeds.push(ny * W + nx);
				}
			if (!seeds.length) continue;
		}
		if (!cells.some(c => seeds.some(s => Math.max(Math.abs(c % W - s % W), Math.abs(((c / W) | 0) - ((s / W) | 0))) <= (seeds.length === 1 ? 1 : 0)) || Math.max(Math.abs(c % W - q.x), Math.abs(((c / W) | 0) - q.y)) <= 1)) continue;
		// the open ground a hero reaches from the pickup's tile, through open tiles (a stack's tile, another pickup's tile) and free ones, counted up to
		// ROOM free tiles: a campfire and the chest behind it each count the other as an open tile, so a pair shut in together reads as open if only the
		// tiles beside the pickup are counted
		const ROOM = 12, room = excl => {
			const own = seeds.length === 1 && seeds[0] === q.y * W + q.x;
			const live = own ? seeds : seeds.filter(s => isOpen(s) && !excl.has(s));
			const seen = new Set(live), stack = live.slice();
			let free = own ? 0 : live.filter(isFree).length;
			while (stack.length && free < ROOM) {
				const c = stack.pop(), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy;
					if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
					const n = ny * W + nx;
					if (seen.has(n) || excl.has(n) || !isOpen(n)) continue;
					seen.add(n); stack.push(n);
					if (isFree(n)) free++;
				}
			}
			return Math.min(free, ROOM);
		};
		if (room(new Set()) >= ROOM && room(set) < ROOM) return true;
	}
	return false;
}

function startPrimaryGuards(pl, l, W, H, blocked, rng) {
	const N = W * H, base = l * N, out = { found: 0, moved: 0, mines: 0, weakened: 0, left: 0, capped: 0, capMoved: 0, capObject: 0, capRemoved: 0 };
	const zone = pl.zone, road = pl.roadCells || new Set();
	if (!zone) return out;
	// level 5 or more on the walk to any of a start zone's wood and ore (K's "high-tier"); level 2 or more on the walk to the start's own
	// nearest sawmill and ore pit, which the engine leaves to level 1 or nothing (MapGen Dev, 2026-10-14: 4 of 610 on its maps above level
	// 1, ours 349 of 3,010; VMAPGEN_START_PRIMARY_OWN=0 skips that round)
	const HIGH = 5, OWN = 2, MON = /^(monster|randomMonster)/;
	// what a hero walks over: every pickup, a Pandora's box and a prison too (visited, they vanish; K's sawmill's way in runs over the
	// Pandora's box (30,140) its Earth Elementals guard)
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|seaChest|flotsam|pandoraBox|prison)/;
	const CHEAP = /^(resource|randomResource|treasureChest|campfire)$/;
	const WEAK_HIGH = 2;
	// the most a stack on a start's walk to its own wood and ore keeps: the engine posts no guard at a start zone's sawmill at Normal
	// strength (its value is under the first threshold), and MapGen Dev's start-resource-guard gauge fails one above 6000; 2000 is a fight a
	// day-one hero takes. The Stack size lever scales it. VMAPGEN_START_PRIMARY_CAP sets it.
	const CAP = (Number(process.env.VMAPGEN_START_PRIMARY_CAP) || 2000) * (pl.p && Number.isFinite(pl.p.stackScale) ? pl.p.stackScale : 1);
	const pool = pl.objectPools && pl.objectPools.guards;
	const byId = new Map((pool || []).map(c => [c.id, c]));
	const strengths = require('./guardCreatures').levelStrengths();
	const tierOf = m => {
		const c = m.guardCreature && byId.get(m.guardCreature);
		if (c && c.level) return c.level;
		const t = /^randomMonsterLevel(\d)/.exec(m.type);
		return t ? +t[1] : 0;
	};
	const prim = o => (o.type === 'mine' && /^(sawmill|orePit)$/.test(o.subtype || '')) || (o.type === 'resource' && /^(wood|ore)$/.test(o.subtype || ''));
	const wet = l === 0 && pl.p && pl.p.water ? pl.p.water : null;
	// the stack as a weak one: a creature of level `top` or lower at the cap's strength or its own, whichever is less, from the zone's pool where
	// the map writes concrete guards (the engine's rule for which creature a strength may be), else a placeholder sized by the core
	// creatures' mean value per level (guardCreatures.js levelStrengths)
	const weaken = (m, top) => {
		const lv = tierOf(m), c0 = m.guardCreature && byId.get(m.guardCreature), amt = m.options && m.options.amount;
		const ls = strengths.get(lv);
		const s0 = c0 && amt ? amt * c0.aiValue : amt && ls ? amt * ls.perCreature : ls ? ls.perStack : CAP;
		const s = Math.min(s0, CAP);
		if (c0) {
			const meta = pl.zoneMeta && pl.zoneMeta[zone[m.y * W + m.x]];
			const low = zoneGuardPool(pool, meta && meta.spec).filter(c => c.level >= 1 && c.level <= top && c.aiValue > 0);
			if (!low.length) return false;
			const ok = low.filter(c => Math.floor(c.aiValue * ((c.advMin || 0) + (c.advMax || 0)) / 2) < s && s < c.aiValue * 100);
			const c = ok.length ? ok[(rng() * ok.length) | 0] : low.reduce((a, b) => (b.aiValue > a.aiValue && b.aiValue <= s ? b : a));
			m.type = `randomMonsterLevel${c.level}`;
			m.guardCreature = c.id;
			m.options = { ...(m.options || {}), character: (m.options && m.options.character) || 'hostile', amount: Math.max(1, Math.round(s / c.aiValue)) };
		} else {
			const L = Math.min(Math.max(1, lv), top);
			if (!/^randomMonsterLevel/.test(m.type) || !strengths.get(L)) return false;
			m.type = `randomMonsterLevel${L}`;
			m.options = { ...(m.options || {}), character: (m.options && m.options.character) || 'hostile', amount: Math.max(1, Math.round(s / strengths.get(L).perCreature)) };
		}
		m.instanceName = `${m.type}_${m.x}_${m.y}_${l}`;
		return true;
	};
	const near1 = (g, q) => blockingCells(q.template, q.x, q.y).concat(visitableCells(q.template, q.x, q.y)).some(([fx, fy]) => Math.max(Math.abs(fx - g.x), Math.abs(fy - g.y)) <= 1);
	const plain = q => DECOR_TYPES_SET.has(q.type) && !q.template.mask.some(r2 => /[AT]/.test(r2));
	// a stack on a zone line guards the link; one beside anything but a cheap pile, scenery or a start's wood and ore guards that
	const onLine = g => {
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const x = g.x + dx, y = g.y + dy;
			if (x >= 0 && y >= 0 && x < W && y < H && zone[y * W + x] >= 0 && zone[y * W + x] !== zone[g.y * W + g.x]) return true;
		}
		return false;
	};
	const guardsOther = (g, skip) => pl.objects.some(q => q !== g && !skip.has(q) && (q.l || 0) === l && q.template && q.template.mask && !MON.test(q.type)
		&& !CHEAP.test(q.type) && !plain(q) && near1(g, q));
	// a stack left beside nothing once what it watched has moved goes too (clearEntranceShadow's rule: a stack beside nothing is a defect)
	const dropLonely = g => {
		if (!pl.objects.includes(g) || onLine(g)) return;
		if (pl.objects.some(q => q !== g && (q.l || 0) === l && q.template && q.template.mask && !MON.test(q.type) && !plain(q) && near1(g, q))) return;
		clearScenery(pl, l, W, H, blocked, { gone: new Set([g]) });
	};
	const towns = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
	for (const t of towns) {
		const from = approachCells(t.template, t.x, t.y, l, W, H, blocked);
		if (!from.length) continue;
		const home = zone[from[0]];
		// the town's walk inside its zone over open ground and pickups, and onto a stack's own tile at the cost of the fight (the usual
		// guard stands in the way itself: with its tile a wall K's sawmill counted as not reached at all, the Opus Reviewer, pass 56); each
		// step into a level 5+ stack's ring costs one, a lower stack's ring is walked (that fight is the player's choice). cost: that walk;
		// calm: the walk with no fight at all (no ring, no stack). A pile or mine whose cheapest way in costs more than nothing lies behind
		// those stacks (K's sawmill (32,139): the Earth Elementals (29,140) beside it, their ring across the only walk to its door)
		let ring, highAt, pass, monAt, cost, prev, calm, th = HIGH;
		const walk = () => {
			ring = new Uint8Array(N); highAt = new Map(); pass = new Set(); monAt = new Set();
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template) continue;
				if (MON.test(o.type)) {
					const hi = tierOf(o) >= th;
					monAt.add(o.y * W + o.x);
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const x = o.x + dx, y = o.y + dy;
						if (x < 0 || y < 0 || x >= W || y >= H) continue;
						const c = y * W + x;
						ring[c] |= 1;
						if (hi) { ring[c] |= 2; (highAt.get(c) || highAt.set(c, []).get(c)).push(o); }
					}
				} else if (PASS.test(o.type)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pass.add(fy * W + fx);
			}
			const free = c => zone[c] === home && !(wet && wet[c]) && (!(blocked[base + c] & OCCUPIED) || pass.has(c) || monAt.has(c));
			cost = new Int32Array(N).fill(-1); prev = new Int32Array(N).fill(-1);
			const front = [], dq = [];
			let head = 0;
			for (const c of from) if (free(c) && cost[c] < 0) { cost[c] = ring[c] >> 1; (cost[c] ? dq : front).push(c); }
			while (front.length || head < dq.length) {
				const c = front.length ? front.pop() : dq[head++];
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
					const n = v * W + u;
					if (!free(n)) continue;
					const w = ring[n] >> 1, nc = cost[c] + w;
					if (cost[n] >= 0 && cost[n] <= nc) continue;
					cost[n] = nc; prev[n] = c;
					(w ? dq : front).push(n);
				}
			}
			calm = new Int32Array(N).fill(-1);
			const q = [];
			for (const c of from) if (!ring[c] && calm[c] < 0 && cost[c] >= 0) { calm[c] = 0; q.push(c); }
			for (let i = 0; i < q.length; i++) {
				const c = q[i], x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
					const n = v * W + u;
					if (calm[n] >= 0 || ring[n] || cost[n] < 0) continue;
					calm[n] = calm[c] + 1; q.push(n);
				}
			}
		};
		walk();
		// the start's ground with no fight (calm) keeps its size when an object takes these cells, less the cells themselves: a mine moved onto
		// open ground the walk crossed left the start's corridor joined only through a guard's ring, and the start walked 120 tiles instead of
		// 976 (panel N no144x2 s8302 with the portal ends placed far apart, blue at (2,4) on level 1; the Opus Reviewer, 2026-10-22).
		// VMAPGEN_START_PRIMARY_KEEP_CALM=0 skips it
		// S617 (K, 2026-11-29, on his playtest map seed 149843160: "a player also can't get to these (right of his start)"): the ground a moved mine or pile
		// covers must not be the last open tile beside a pickup. An ore pit moved onto the one free tile beside a campfire shut in the campfire and the treasure
		// pile behind it, and nothing swept them after (the last sweep takes guards only). A tile counts as open for a pickup when it is free of objects or
		// holds a stack or another pickup (a hero fights or collects his way on); a pickup that has an open tile keeps at least one.
		const shutsPickup = cells => cutsOffPickup(cells, pl.objects, l, W, H, c => !(blocked[base + c] & OCCUPIED) || pass.has(c) || monAt.has(c), c => !(blocked[base + c] & OCCUPIED), PASS, true);
		const keepsCalm = cells => {
			if (process.env.VMAPGEN_START_PRIMARY_KEEP_CALM === '0') return true;
			const shut = new Set(cells);
			let before = 0, lost = 0;
			for (let c = 0; c < N; c++) if (calm[c] >= 0) { before++; if (shut.has(c)) lost++; }
			const seen = new Uint8Array(N), q = [];
			for (const c of from) if (calm[c] >= 0 && !shut.has(c) && !seen[c]) { seen[c] = 1; q.push(c); }
			for (let i = 0; i < q.length; i++) {
				const x = q[i] % W, y = (q[i] / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
					const n = v * W + u;
					if (seen[n] || shut.has(n) || calm[n] < 0) continue;
					seen[n] = 1; q.push(n);
				}
			}
			return q.length >= before - lost - 2;
		};
		// its ways in as a hero meets them, a pile's tile walked onto (an ore pit's only way in lay under the ore pile in front of it, seed
		// 14); the stacks of level th or more the cheapest walk to it crosses, or null when it is reached with none (or not at all: not this rule's)
		const behind = o => {
			const ways = [];
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H && cost[y * W + x] >= 0) ways.push(y * W + x); }
			if (!ways.length) return null;
			const best = ways.reduce((a, b) => (cost[b] < cost[a] ? b : a));
			if (!cost[best]) return null;
			const crossed = new Set();
			for (let c = best; c >= 0; c = prev[c]) for (const m of highAt.get(c) || []) crossed.add(m);
			return crossed.size ? [...crossed] : null;
		};
		const cheb = o => Math.max(Math.abs(o.x - t.x), Math.abs(o.y - t.y));
		// a pile moves onto ground the start walks to with no fight at all, as evenStartTakes lays a start's piles; true when it moved
		const movePile = o => {
			const own = blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a);
			for (const c of own) blocked[base + c] &= ~OCCUPIED;
			const seed = from.find(c => !ring[c] && !(blocked[base + c] & OCCUPIED));
			const conn = seed === undefined ? null : makeConnectivityGuard(blocked, l, W, H, 2, seed);
			const fits = (x, y) => {
				const walls = blockingCells(o.template, x, y);
				if (walls.some(([fx, fy]) => fx < 1 || fy < 1 || fx >= W - 1 || fy >= H - 1)) return false;
				const cells = walls.map(([fx, fy]) => fy * W + fx);
				if (shutsPickup(cells)) return false;
				if (cells.some(c => ring[c] || road.has(c) || zone[c] !== home || (wet && wet[c]) || (blocked[base + c] & (OCCUPIED | RESERVED | APPROACH)))) return false;
				if (!footprintFits(o.template, x, y, l, W, H, blocked, true) || pictureOnShadow(o.template, x, y, l, W, H, blocked)) return false;
				const ownAt = new Set(cells);
				if (!approachCells(o.template, x, y, l, W, H, blocked).some(c => !ownAt.has(c) && calm[c] >= 0)) return false;
				if (!entranceOpen(o.template, x, y, l, W, H, blocked, conn.reachable)) return false;
				if (!conn.accepts(cells) || weldsMasses(cells, blocked, l, W, H, 1)) return false;
				return townWayOut4(l, W, H, blocked, t, ownAt);
			};
			// the nearest such ground to where it lay, then to the town, 2 to 24 steps out
			const cand = [];
			if (conn) for (let c = 0; c < N; c++) if (calm[c] >= 2 && calm[c] <= 24) cand.push(c);
			const d0 = c => Math.max(Math.abs(c % W - o.x), Math.abs(((c / W) | 0) - o.y));
			cand.sort((a, b) => d0(a) - d0(b) || calm[a] - calm[b]);
			for (const c of cand) if (fits(c % W, (c / W) | 0)) {
				o.x = c % W; o.y = (c / W) | 0; o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`;
				footprintBlock(o.template, o.x, o.y, l, W, H, blocked);
				markApproach(o.template, o.x, o.y, l, W, H, blocked);
				return true;
			}
			for (const c of own) blocked[base + c] |= OCCUPIED;
			return false;
		};
		// never over another object's way in (APPROACH): a moved ore pit covered a sawmill's three ways in (grid 108 three players two levels seed 1)
		// a mine moves to the zone's own scenery the start walks to with no fight, as ensureStartMines lays a starter mine (over interior
		// scenery wholly under it, the start's walk and its way out kept); with none there (K's seed: none in red's zone), to open ground the
		// start walks to, every way kept open as evenStartTakes keeps them (the connectivity guard, no welded masses, the town's way out)
		const moveMine = o => {
			const keeps = walkKeeper(pl, l, W, H, blocked, t);
			const score = (x, y) => Math.abs(Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) - 6);
			let spot = sceneryRoom(pl, l, W, H, blocked, o.template, z => z === home, score,
				ways => ways.some(c => calm[c] >= 0), own => keeps(own) && [...own].every(c => !(blocked[base + c] & (RESERVED | APPROACH))) && townWayOut4(l, W, H, blocked, t, own) && keepsCalm([...own]) && !shutsPickup([...own]));
			if (!spot) {
				const seed = from.find(c => !ring[c] && !(blocked[base + c] & OCCUPIED));
				const conn = seed === undefined ? null : makeConnectivityGuard(blocked, l, W, H, 2, seed);
				if (conn) spot = sceneryRoom(pl, l, W, H, blocked, o.template, z => z === home, score, ways => ways.some(c => calm[c] >= 0),
					own => [...own].every(c => !(blocked[base + c] & (RESERVED | APPROACH)) && !ring[c]) && conn.accepts([...own]) && !weldsMasses([...own], blocked, l, W, H, 1)
						&& townWayOut4(l, W, H, blocked, t, own) && keepsCalm([...own]) && !shutsPickup([...own]));
			}
			if (!spot) return null;
			clearScenery(pl, l, W, H, blocked, spot);
			clearScenery(pl, l, W, H, blocked, { gone: new Set([o]) });
			const m = objectEntry('mine', spot.x, spot.y, l, o.template, o.subtype);
			if (o.options) m.options = { ...o.options };
			pl.objects.push(m);
			footprintBlock(o.template, spot.x, spot.y, l, W, H, blocked);
			markApproach(o.template, spot.x, spot.y, l, W, H, blocked);
			// the mine at its new spot is a new entry; the caller goes on with it
			return m;
		};
		const ownOf = () => new Set(pl.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && prim(o)
			&& visitableCells(o.template, o.x, o.y).some(([vx, vy]) => zone[vy * W + vx] === home)));
		for (const [lvl, top] of [[HIGH, WEAK_HIGH], [OWN, 1]]) {
			if (lvl === OWN && process.env.VMAPGEN_START_PRIMARY_OWN === '0') continue;
			th = lvl; walk();
			const startOwn = ownOf();
			// the second round: the start's own nearest sawmill and nearest ore pit only
			const nearest = kind => [...startOwn].filter(o => o.type === 'mine' && o.subtype === kind).sort((a, b) => cheb(a) - cheb(b))[0];
			const mine1 = lvl === OWN ? new Set([nearest('sawmill'), nearest('orePit')].filter(Boolean)) : null;
			const targets = [...startOwn].filter(o => (!mine1 || mine1.has(o)) && behind(o));
			out.found += targets.length;
			if (process.env.VMAPGEN_START_PRIMARY_TRACE) for (const o of targets) console.error(`[startprim] ${t.options.owner} (${t.x},${t.y}) level ${lvl}+ ${o.type}:${o.subtype} (${o.x},${o.y}): ${behind(o).map(m => `${m.guardCreature || m.type} L${tierOf(m)} x${(m.options && m.options.amount) || '?'} (${m.x},${m.y})`).join(', ')}`);
			// piles first: one moved off a mine's way in may leave the mine free as well
			targets.sort((a, b) => (a.type === 'resource' ? 0 : 1) - (b.type === 'resource' ? 0 : 1));
			for (const o of targets) {
				const crossed = behind(o);
				if (!crossed) continue;   // a stack weakened or a pile moved for an earlier one cleared its walk too
				// the stacks beside it: one of these left beside nothing once it moves goes too; a stack further along the walk may hold a corridor
				// to something beyond it, and stays
				const beside = crossed.filter(g => near1(g, o));
				if (o.type === 'resource' ? movePile(o) : moveMine(o)) {
					out[o.type === 'resource' ? 'moved' : 'mines']++;
					for (const g of beside) dropLonely(g);
					walk();
					continue;
				}
				// no ground for it: each stack on the walk that guards nothing else becomes a weak one (the lead's ruling, 2026-10-14: a start
				// zone's own wood and ore get a weak guard or move out, never a same-strength stack of a lower level)
				let all = true;
				for (const g of crossed) if (!onLine(g) && !guardsOther(g, startOwn) && weaken(g, top)) out.weakened++; else all = false;
				if (!all) out.left++;
				walk();
			}
		}
		// the third round, the engine's own rates (MapGen Dev's start-resource rule, approved by the lead 2026-10-14): every sawmill, ore pit,
		// wood pile and ore pile within 14 tiles of the town, whatever its zone, and the stacks whose ring covers a tile it is entered from.
		// The cap by kind and distance from the town: a mine none; a pile within 4 none, at 5 to 8 level 1 at most, at 9 to 14 level 4 at
		// most (the engine's 108 maps: start mines guarded 0 to 1%, start piles about one in ten and nearly always level 1). A stack above the
		// cap is moved off the object's ways (guardsOffDoorsteps, keeping what else it guards covered where a tile does); one that cannot
		// move and also guards something else leaves the object to move instead; the rest: a mine's guard goes, a pile's becomes level 1 at
		// no more than CAP. A stack that guards anything else is never taken away. VMAPGEN_START_CAPS=0 skips the round, for measuring.
		if (process.env.VMAPGEN_START_CAPS !== '0') {
			th = HIGH; walk();
			const tv = visitableCells(t.template, t.x, t.y)[0] || [t.x, t.y];
			const dOf = o => { const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return Math.max(Math.abs(v[0] - tv[0]), Math.abs(v[1] - tv[1])); };
			// 9 to 14 tiles: level 2 at most (the lead, 2026-10-15 08:36: the engine's piles there carry level 2 to 4 in 2.2%; with level 4 allowed ours had 20%)
			const capOf = o => (o.type === 'mine' ? 0 : dOf(o) <= 4 ? 0 : dOf(o) <= 8 ? 1 : 2);
			const waysAll = o => {
				const w = [];
				for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) w.push(y * W + x); }
				return w;
			};
			const over = o => { const w = waysAll(o), cap = capOf(o); return pl.objects.filter(m => (m.l || 0) === l && m.template && MON.test(m.type) && tierOf(m) > cap && w.some(c => Math.max(Math.abs(c % W - m.x), Math.abs(((c / W) | 0) - m.y)) <= 1)); };
			const near14 = pl.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && prim(o) && dOf(o) <= 14)
				.sort((a, b) => (a.type === 'resource' ? 0 : 1) - (b.type === 'resource' ? 0 : 1) || dOf(a) - dOf(b));
			const skip = new Set(near14);
			for (let i = 0; i < near14.length; i++) {
				let o = near14[i];
				if (!pl.objects.includes(o)) continue;
				// a pile of the start's own zone 9 to 14 tiles out: any stack on its way in that guards nothing else (no zone line, nothing dear) moves off
				// it where a tile allows, whatever its level (the lead, 2026-10-15 08:47: "the guard must be off the pile's access, not just weaker";
				// the engine's piles there are guarded in 13.5%, ours 36% on the 80-map grid, 267 of the 279 in the start's own zone)
				if (o.type === 'resource' && dOf(o) > 8 && process.env.VMAPGEN_START_FAR_FREE !== '0') {
					const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y];
					const w = waysAll(o), on = () => { const w2 = waysAll(o); return pl.objects.filter(m => (m.l || 0) === l && m.template && MON.test(m.type) && w2.some(c => Math.max(Math.abs(c % W - m.x), Math.abs(((c / W) | 0) - m.y)) <= 1)); };
					const g1 = zone[v[1] * W + v[0]] === home ? on() : [];
					if (g1.length && g1.every(g => !onLine(g) && !guardsOther(g, skip))) {
						const calm0 = [];
						for (let c = 0; c < N; c++) if (calm[c] >= 0) calm0.push(c);
						calm0.sort((u, q) => calm[u] - calm[q]);
						const avoid0 = new Map();
						for (const p of near14) if (p !== o && pl.objects.includes(p)) for (const c of waysAll(p)) avoid0.set(c, Math.min(capOf(p), avoid0.has(c) ? avoid0.get(c) : Infinity));
						guardsOffDoorsteps(pl, l, W, H, blocked, [...w, ...startWayCells(pl, l, W, H, blocked), ...calm0.slice(0, 200)], { keep: true, spread: true, avoid: avoid0, tier: tierOf });
						if (!on().length) { out.farFreed = (out.farFreed || 0) + 1; walk(); continue; }
						walk();
					}
					// where a stack stays (it guards something else, or has no tile), the pile moves instead onto ground the start walks with no
					// fight, as round 3 does nearer in (the lead, 2026-10-15 10:20)
					if (g1.length && on().length && zone[v[1] * W + v[0]] === home && movePile(o) && !on().length) { out.farMoved = (out.farMoved || 0) + 1; walk(); continue; }
				}
				let g0 = over(o);
				if (!g0.length) continue;
				out.capped++;
				if (process.env.VMAPGEN_START_PRIMARY_TRACE) console.error(`[startcap] ${t.options.owner} ${o.type}:${o.subtype} (${o.x},${o.y}) ${dOf(o)} tiles, cap level ${capOf(o)}: ${g0.map(m => `L${tierOf(m)} (${m.x},${m.y})`).join(', ')}`);
				// and never onto the start's own ground: the nearest 200 tiles it walks with no fight stay out of every moved guard's ring (with the
				// spacing alone a guard went into r1_16_72p8uf's start ground, 44 tiles walked without a fight on 39afa34, 29 after)
				// nor across the start's ways to its own zone's other towns (startWayCells; mapsight "own town behind a guard"). Where no tile does, once
				// more with only the gate's floor of that ground kept (crater_case_grid_p2_144_s2: a border stack over a sawmill 8 tiles out had none)
				const calmNear = [];
				for (let c = 0; c < N; c++) if (calm[c] >= 0) calmNear.push(c);
				calmNear.sort((u, v) => calm[u] - calm[v]);
				const townWays = [...startWayCells(pl, l, W, H, blocked)];
				// and no moved guard's ring over the ways of another of these objects above that object's cap
				const avoid = new Map();
				for (const p of near14) if (p !== o && pl.objects.includes(p)) for (const c of waysAll(p)) avoid.set(c, Math.min(capOf(p), avoid.has(c) ? avoid.get(c) : Infinity));
				// a stack that also guards a creature dwelling stays where it is: the pile or mine moves instead, below (K item 10; VMAPGEN_START_CAP_DWELL=0 off)
				const dwellGuard = process.env.VMAPGEN_START_CAP_DWELL !== '0'
					&& g0.some(g => pl.objects.some(q => q !== g && (q.l || 0) === l && q.template && /^(creatureGenerator|randomDwelling)/.test(q.type) && near1(g, q)));
				if (!dwellGuard) for (const keepN of [200, W <= 48 ? 8 : 50]) {
					guardsOffDoorsteps(pl, l, W, H, blocked, [...waysAll(o), ...townWays, ...calmNear.slice(0, keepN)], { keep: true, spread: true, avoid, tier: tierOf });
					if (!over(o).length) break;
				}
				g0 = over(o);
				if (!g0.length) { out.capMoved++; walk(); continue; }
				if (g0.some(g => onLine(g) || guardsOther(g, skip))) {
					walk();
					const moved = o.type === 'resource' ? movePile(o) : moveMine(o);
					if (moved) {
						out.capObject++;
						// a moved mine is a new entry: the checks below measure it at its new spot, and the old one is gone
						if (moved !== true) { skip.add(moved); near14[i] = o = moved; }
						walk();
						// moved beside the same stack (p2_72L1_s1: the ore moved and still lay under the Minotaurs' ring): on to the weak stack
						g0 = over(o);
						if (!g0.length) continue;
					}
				}
				let all = true;
				for (const g of g0) {
					// what keeps a stack strong beside a start's wood and ore: a relic, a major artifact, a Pandora's box, a dwelling, a bank or a mine; a minor
					// artifact, a scroll or a chest does not (p2_72L1_s1: the neighbour zone's Minotaurs over a minor artifact and a scroll beside two ore pits)
					const DEAR = /^(randomArtifactRelic|randomArtifactMajor|artifact$|pandoraBox|creatureGenerator|randomDwelling|creatureBank|mine|abandonedMine|dragonUtopia|pyramid)/;
					if (pl.objects.some(q => q !== g && !skip.has(q) && (q.l || 0) === l && q.template && q.template.mask && DEAR.test(q.type) && near1(g, q))) { all = false; continue; }
					// the stack on the zone's way out, where neither it nor the object found other ground, stays and becomes weak: never a high-level
					// stack on a start's mine or pile (the lead, 2026-10-15 08:36; p2_72L1_s1: two Minotaurs on the way out beside both ore pits)
					// a link end's own guard stays as the generator posted it (K, 2026-10-24; pw_033's monolith (27,32) and pw_080's (8,27) L1 lost theirs here)
					if (g._endGuard) { all = false; continue; }
					if (onLine(g)) { if (weaken(g, Math.max(1, capOf(o)))) out.weakened++; else all = false; continue; }
					if (o.type === 'mine') { clearScenery(pl, l, W, H, blocked, { gone: new Set([g]) }); out.capRemoved++; }
					else if (weaken(g, 1)) out.weakened++;
					else all = false;
				}
				if (!all) out.left++;
				walk();
			}
		}
	}
	return out;
}

/**
 * What each start takes with no fight, evened out across the starts once every guard stands. The take is the walk from a start town's
 * door over open ground and pickups that never steps into a guard's ring, and what it reaches: mines, piles, chests, artifacts,
 * scrolls. balanceStarts measures 18 steps out and walks through guards, so a start whose zone is smaller or whose ground is fenced
 * by guards measured even and played poor (K, 2026-10-12, his small Coldshadow seed 1099575901: "a really nasty start for me.
 * significantly less resources in my biome", red took 3 mines and 6 resource piles with no fight, blue 6 and 13). A start under 85%
 * of the richest take gets the richest start's free mine kinds it lacks where its own zone's template still owes them (over scenery
 * wholly under the mine).
 * Before that the pieces that lie too thick near a town go farther out (thinStarts). Then the starts meet half way (S754C, 2026-12-24: chests and piles added in place of this, up to 120 a run, paved a start in rows). First the richest's free artifacts and scrolls trade places with a cheap piece from
 * behind a stack in its own land, where the stack is fit for them (tradeTakes). Then free chests and piles move from the richest start to the poorest, out of the largest blocks first, so no loot comes or goes,
 * and where the poorest has no room left a chest of the one changes places with a pile of wood or ore of the other. Only what is still
 * short is added, EVEN_MOST pieces a start at most over both runs of this pass. A piece laid here lies beside no other pickup and EVEN_GATE steps or more from the gate, anywhere on the ground the start walks, and within 30
 * steps only while fewer free pieces lie there than evenFull allows. What is uneven after that stays so, and the line says how much.
 * Returns a line for the log, or null.
 */
const EVEN_MOST = 12, EVEN_GATE = 5, EVEN_NEAR = 30;
/**
 * The free pieces within 30 steps of a start's gate, by the map's side at 36, 72, 108 and 144 (larger maps as 144): FULL, where nothing more is laid, half way from the middle to the 90th of 0.3.38's Classic maps (the Checker's
 * carpet.js, 118 starts: middle 13, 31, 49, 57, 90th 33, 43, 61, 71, most 33, 52, 74, 88), and MOST, that 90th, past which the surplus goes farther out (thinStarts).
 */
const EVEN_FULL = [20, 37, 55, 64], EVEN_THIN = [33, 43, 61, 71];
/** And the free pieces within 12 steps that are left where they are (0.3.38's middle): thinned and given away from the gate outward, 4 of 230 starts had fewer than five there, the grass before the town empty. */
const EVEN_CLOSE = [12, 15, 17, 18];
const bySide = (T, side) => { const at = [36, 72, 108, 144]; for (let i = 1; i < 4; i++) if (side <= at[i]) return Math.round(T[i - 1] + (T[i] - T[i - 1]) * Math.max(0, side - at[i - 1]) / 36); return T[3]; };
const evenFull = side => bySide(EVEN_FULL, side);
/** The steps from start e's gate to piece o with no fight (the least over the tiles round it), and whether o may go: past 12 steps always, nearer while more than EVEN_CLOSE lie there. */
const stepsTo = (e, o, W, H) => { let d = 1e9; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = o.x + dx, y = o.y + dy, c = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && e.dist[c] >= 0 && !e.ring[c]) d = Math.min(d, e.dist[c]); } return d; };
const mayGo = (e, W, H) => { const close = e.free.filter(o => stepsTo(e, o, W, H) <= 12).length > bySide(EVEN_CLOSE, Math.min(W, H)); return o => close || stepsTo(e, o, W, H) > 12; };
/** Whether a hero comes into a piece from every side. One he enters from some sides only (a lost wagon) is a wall from the others and stays where it was laid: moved into the one way to an arena it shut that off (Opus Map Vision, 72x72 five players, seed 48218, 2026-12-25). */
const anySide = o => allowedDirs(o.template || {}).length === 8;
const EVEN_ADDED = new WeakMap();   // piece -> the start it was added for, for the second run's count
function evenStartTakes(plans, W, H, blocked, rng) {
	const N = W * H, TOL = 0.85;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|prison|seaChest|flotsam)/;
	const MON = /^(monster|randomMonster)/;
	const MINE_VALUE = { sawmill: 2000, orePit: 2000, alchemistLab: 3000, sulfurDune: 3000, crystalCavern: 3000, gemPond: 3000, goldMine: 5000 };
	const RES_VALUE = { wood: 300, ore: 300, mercury: 1000, sulfur: 1000, crystal: 1000, gems: 1000, gold: 750 };
	const valueOf = o => {
		const t = o.type, s = String(o.subtype || '');
		if (t === 'mine') return MINE_VALUE[s] || 2500;
		if (t === 'resource') return RES_VALUE[s] || 500;
		if (t === 'randomResource') return 750;
		if (t === 'treasureChest') return 1500;
		if (t === 'campfire') return 600;
		if (t === 'spellScroll') return 3000;
		const m = t.match(/^randomArtifact(Treasure|Minor|Major|Relic)?$/);
		if (m) return { Treasure: 5000, Minor: 10000, Major: 20000, Relic: 30000 }[m[1]] || 10000;
		if (t === 'artifact') return 10000;
		return 0;
	};
	const starts = [];
	for (let l = 0; l < plans.length; l++)
		for (const t of plans[l].objects)
			if ((t.l || 0) === l && t.template && /^(town|randomTown)$/.test(t.type) && t.options && t.options.owner) starts.push({ l, t });
	if (starts.length < 2) return null;
	const takeOf = s => {
		const pl = plans[s.l], base = s.l * N;
		const ring = new Uint8Array(N), pass = new Set();
		for (const o of pl.objects) {
			if ((o.l || 0) !== s.l || !o.template) continue;
			// the tile a creature stands on, not its anchor: once the guards have their pictures (guardCreatures.js) most anchors are one tile right of it, and the late
			// run read a Major at a start's door as open (Coldshadow 36x36 seed 5: 34,600 where the map gives 14,600, the other start raised past it)
			if (MON.test(o.type)) { const [mx, my] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = mx + dx, y = my + dy; if (x >= 0 && y >= 0 && x < W && y < H) ring[y * W + x] = 1; } }
			else if (PASS.test(o.type)) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) pass.add(fy * W + fx);
		}
		// never over water: the grid does not always mark it by now, and a chest went down on the sea (coast108 seed 2, (66,71))
		const wet = pl.p && pl.p.water && s.l === 0 ? pl.p.water : null;
		const walk = c => !(wet && wet[c]) && (!(blocked[base + c] & OCCUPIED) || pass.has(c));
		const dist = new Int32Array(N).fill(-1), q = [];
		for (const c of approachCells(s.t.template, s.t.x, s.t.y, s.l, W, H, blocked)) if (!ring[c] && dist[c] < 0) { dist[c] = 0; q.push(c); }
		for (let i = 0; i < q.length; i++) {
			const c = q[i], x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const n = v * W + u;
				if (dist[n] >= 0 || ring[n] || !walk(n)) continue;
				dist[n] = dist[c] + 1; q.push(n);
			}
		}
		let value = 0, piles = 0, near = 0;
		const mines = new Map(), free = [];
		for (const o of pl.objects) {
			if ((o.l || 0) !== s.l || !o.template) continue;
			const v = valueOf(o);
			if (!v) continue;
			const own = PASS.test(o.type) ? blockingCells(o.template, o.x, o.y).map(([fx, fy]) => fy * W + fx) : [];
			// its ways in as a hero meets them: one under a pickup is walked onto (approachCells drops every blocked tile)
			const ways = [];
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) ways.push(y * W + x); }
			if (!ways.concat(own).some(c => c >= 0 && c < N && dist[c] >= 0 && !ring[c])) continue;
			value += v;
			if (o.type === 'mine') mines.set(o.subtype, (mines.get(o.subtype) || 0) + 1);
			else { free.push(o); if (Math.min(...ways.concat(own).map(c => (c >= 0 && c < N && dist[c] >= 0 && !ring[c] ? dist[c] : 1e9))) <= EVEN_NEAR) near++; }
			if (o.type === 'resource' || o.type === 'randomResource') piles++;
		}
		return { ...s, ring, dist, value, mines, piles, free, near };
	};
	let takes = starts.map(takeOf); const first = takes.map(e => e.value), thinned = process.env.VMAPGEN_TAKE_MOVE === '0' ? 0 : thinStarts(plans, W, H, blocked, takes, rng);   // =0: a reading beside the rule
	if (thinned) takes = starts.map(takeOf);
	if (process.env.VMAPGEN_TAKE_TRACE) for (const e of takes) console.error(`[take] ${e.t.options.owner} (${e.t.x},${e.t.y}) L${e.l} ${e.value}, ${e.dist.reduce((n, d) => n + (d >= 0 ? 1 : 0), 0)} tiles: ${e.free.map(o => `${o.type.replace('random', '')}${o.subtype && o.subtype !== 'object' ? ':' + o.subtype : ''}@${o.x},${o.y}`).join(' ')}`);
	const traded = process.env.VMAPGEN_TAKE_TRADE === '0' ? new Map() : tradeTakes(plans, W, H, takes, valueOf, TOL);   // =0: a reading beside the rule
	if (traded.size) takes = starts.map(takeOf);
	const rich = takes.reduce((a, b) => (b.value > a.value ? b : a));
	const target = rich.value * TOL;
	// what the poorest has to come to: TOL of the richest as it stands at that moment, for the richest comes down as pieces leave it
	const low = () => TOL * Math.max(...takes.map(q => q.value));
	const one1 = o => { const b = blockingCells(o.template, o.x, o.y); return b.length === 1 && b[0][0] === o.x && b[0][1] === o.y && anySide(o); };
	const lines = [];
	for (const e of [...takes].sort((a, b) => a.value - b.value)) {
		if (e.value >= low()) continue;
		const pl = plans[e.l], l = e.l, base = l * N, zone = pl.zone, road = pl.roadCells || new Set();
		const before = e.value, home = zone ? zone[approachCells(e.t.template, e.t.x, e.t.y, l, W, H, blocked)[0]] : -1;
		const seed = approachCells(e.t.template, e.t.x, e.t.y, l, W, H, blocked).find(c => !e.ring[c]);
		if (seed === undefined) continue;
		const connectivity = makeConnectivityGuard(blocked, l, W, H, 2, seed);
		// ground the start reaches with no fight, past the gate's own steps, off the roads, out of every ring and every kept path
		const ground = [];
		for (const gate of [EVEN_GATE, 3]) if (ground.length < 15) for (let c = 0; c < N; c++)   // on a walk of a few tiles three steps from the gate will do
			if (e.dist[c] >= gate && (gate === EVEN_GATE || e.dist[c] < EVEN_GATE) && !e.ring[c] && !road.has(c) && !(blocked[base + c] & (OCCUPIED | RESERVED))) ground.push(c);
		const refused = {};
		const no = why => { refused[why] = (refused[why] || 0) + 1; return false; };
		const fitsHere = (tpl, x, y) => {
			const walls = blockingCells(tpl, x, y);
			if (walls.some(([fx, fy]) => fx < 1 || fy < 1 || fx >= W - 1 || fy >= H - 1)) return no('edge');
			const cells = walls.map(([fx, fy]) => fy * W + fx);
			if (cells.some(c => e.ring[c] || road.has(c) || e.dist[c] < 0 || (blocked[base + c] & (OCCUPIED | RESERVED)))) return no('ground');
			const own = new Set(cells);
			if (!approachCells(tpl, x, y, l, W, H, blocked).some(c => !own.has(c) && e.dist[c] >= 0 && !e.ring[c])) return no('approach');
			if (!entranceOpen(tpl, x, y, l, W, H, blocked, connectivity.reachable)) return no('entrance');
			if (!connectivity.accepts(cells)) return no('connectivity');
			if (weldsMasses(cells, blocked, l, W, H, 1)) return no('welds');
			return townWayOut4(l, W, H, blocked, e.t, own) || no('townWay');
		};
		const put = (type, tpl, x, y, subtype, v) => {
			const o = objectEntry(type, x, y, l, tpl, subtype);
			pl.objects.push(o);
			footprintBlock(tpl, x, y, l, W, H, blocked);
			markApproach(tpl, x, y, l, W, H, blocked);
			connectivity.refresh();
			e.value += v;
			return o;
		};
		const added = [];
		// the richest start's free mine kinds first, those its own zone's template still owes (a mine a fill found no room for: K's red zone
		// placed 1 of its 8), nearest its town 4 to 10 steps out
		const spec = zone && pl.zoneMeta && pl.zoneMeta[home] && pl.zoneMeta[home].mines;
		const owed = kind => {
			const res = Object.keys(MINE_SUBTYPE).find(r => MINE_SUBTYPE[r] === kind);
			// spec is null with no zone map, and nothing is owed then
			if (!spec || !res) return 0;
			const have = pl.objects.filter(o => (o.l || 0) === l && o.type === 'mine' && o.subtype === kind && zone[o.y * W + o.x] === home).length;
			return (Number(spec[res]) || 0) - have;
		};
		for (const [kind, n] of rich.mines) {
			for (let k = e.mines.get(kind) || 0; k < n && e.value < target && owed(kind) > 0; k++) {
				const tpl = mineTemplate(kind, pl.biomeTerrain && home >= 0 ? pl.biomeTerrain[home] : undefined);
				// only over the zone's interior scenery (walkKeeper), as ensureStartMines lays a starter mine: a mine on the walk's
				// own ground would take from the take it is meant to add to
				if (!zone) break;
				const keeps = walkKeeper(pl, l, W, H, blocked, e.t);
				const spot = sceneryRoom(pl, l, W, H, blocked, tpl, z => z === home, (x, y) => Math.abs(Math.max(Math.abs(x - e.t.x), Math.abs(y - e.t.y)) - 6),
					ways => ways.some(keeps.on), own => keeps(own) && [...own].every(c => !(blocked[base + c] & RESERVED)) && townWayOut4(l, W, H, blocked, e.t, own));
				if (!spot) break;
				clearScenery(pl, l, W, H, blocked, spot);
				const at = spot.y * W + spot.x;
				put('mine', tpl, at % W, (at / W) | 0, kind, MINE_VALUE[kind] || 2500);
				e.mines.set(kind, (e.mines.get(kind) || 0) + 1);
				added.push(`${kind} (${at % W},${(at / W) | 0})`);
			}
		}
		// then chests, and a pile for every third while the start has fewer than the richest (K's word was resources): of a handful of tiles the one farthest from every pickup, beside scenery if one is
		const owner = e.t.options.owner, lie = new Uint8Array(N); let near = e.near, had = 0, placed = 0;
		for (const o of pl.objects) { if ((o.l || 0) !== l || !o.template || !PASS.test(o.type)) continue; if (EVEN_ADDED.get(o) === owner) had++; for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) lie[y * W + x] = 1; }
		const room = c => { for (let r = 1; r <= 5; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue; const x = c % W + dx, y = ((c / W) | 0) + dy; if (x >= 0 && y >= 0 && x < W && y < H && lie[y * W + x]) return r - 1; } return 5; };
		const lean = c => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = c % W + dx, y = ((c / W) | 0) + dy; if (x >= 0 && y >= 0 && x < W && y < H && (blocked[base + y * W + x] & OCCUPIED) && !lie[y * W + x]) return 0.5; } return 0; };
		const pool = ground.slice();
		const full = evenFull(Math.min(W, H)), kin = o => { let n = 0; for (const q of o.from.free) if (q !== o.p && Math.max(Math.abs(q.x - o.p.x), Math.abs(q.y - o.p.y)) <= 1) n++; return n; };
		let moved = 0;
		for (let tries = 0; e.value < low() && pool.length && tries < 600; tries++) {
			// from the richest start as it stands now: a free chest or pile, the one with most neighbours first, then the dearest
			const from = takes.reduce((a, b) => (b.value > a.value ? b : a)); if (process.env.VMAPGEN_TAKE_MOVE === '0' || from === e) break;   // =0: a reading beside the rule
			const goes = mayGo(from, W, H), give = from.free.filter(p => goes(p) && /^(resource|randomResource|treasureChest|campfire)$/.test(p.type) && p.template.mask.length >= 1 && one1(p) && from.value - e.value > 2 * valueOf(p) && valueOf(p) >= 600)
				.map(p => ({ p, v: valueOf(p), n: kin({ p, from }) })).sort((a, b) => Math.min(b.n, 3) - Math.min(a.n, 3) || b.v - a.v)[0];
			if (!give) break;
			const c = Array.from({ length: Math.min(12, pool.length) }, () => pool[(rng() * pool.length) | 0]).map(q => [q, room(q) + lean(q)]).sort((p, q) => q[1] - p[1])[0][0], x = c % W, y = (c / W) | 0, p = give.p;
			pool.splice(pool.indexOf(c), 1);
			if (room(c) < 1) { no('beside a pickup'); continue; }
			if (e.dist[c] <= EVEN_NEAR && near >= full) { no('full near the town'); continue; }
			if (!footprintFits(p.template, x, y, l, W, H, blocked, true)) { no('footprint'); continue; }
			if (pictureOnShadow(p.template, x, y, l, W, H, blocked)) { no('shadow'); continue; }
			if (!fitsHere(p.template, x, y)) continue;
			blocked[from.l * N + p.y * W + p.x] &= ~OCCUPIED;
			if (from.l !== l) { const list = plans[from.l].objects; list.splice(list.indexOf(p), 1); pl.objects.push(p); }
			p.x = x; p.y = y; p.l = l; p.instanceName = `${p.type}_${x}_${y}_${l}`; for (const k of ['__walled', '__pile', '__pileGuard', '__guardAt']) delete p[k];
			footprintBlock(p.template, x, y, l, W, H, blocked); markApproach(p.template, x, y, l, W, H, blocked); connectivity.refresh();
			from.free.splice(from.free.indexOf(p), 1); from.value -= give.v; e.free.push(p); e.value += give.v;
			moved++; lie[c] = 1; if (e.dist[c] <= EVEN_NEAR) near++;
		}
		if (moved) added.push(`${moved} brought from a richer start`);
		for (let tries = 0; e.value < low() && had + placed < EVEN_MOST && pool.length && tries < 400; tries++) {
			const c = Array.from({ length: Math.min(12, pool.length) }, () => pool[(rng() * pool.length) | 0]).map(q => [q, room(q) + lean(q)]).sort((p, q) => q[1] - p[1])[0][0], x = c % W, y = (c / W) | 0;
			pool.splice(pool.indexOf(c), 1);
			if (room(c) < 1) { no('beside a pickup'); continue; }
			if (e.dist[c] <= EVEN_NEAR && near >= full) { no('full near the town'); continue; }
			// chests and piles only: an artifact laid here has no guard, and an open dear pile at a start fails approach-open and flyer-open (K's six cases after 3614fba: large-p2 and small-ug)
			const [type, v] = low() - e.value < 1500 || (placed % 3 === 2 && e.piles < rich.piles) ? ['randomResource', 750] : ['treasureChest', 1500];
			const tpl = type === 'treasureChest' ? chestTemplate() : pileTemplate('randomResource');
			if (!footprintFits(tpl, x, y, l, W, H, blocked, true)) { no('footprint'); continue; }
			if (pictureOnShadow(tpl, x, y, l, W, H, blocked)) { no('shadow'); continue; }
			if (!fitsHere(tpl, x, y)) continue;
			EVEN_ADDED.set(put(type, tpl, x, y, type, v), owner);
			placed++; lie[c] = 1; if (e.dist[c] <= EVEN_NEAR) near++;
			if (type === 'randomResource') e.piles++;
			added.push(type);
		}
		if (process.env.VMAPGEN_TAKE_TRACE) console.error(`[take] ${e.t.options.owner}: ground ${ground.length} tiles, pool left ${pool.length}, refused ${JSON.stringify(refused)}, footprint/shadow refusals counted in tries; placed ${added.length}`);
		lines.push(`${e.t.options.owner} ${before} to ${e.value} (richest ${rich.t.options.owner} ${rich.value})${added.length ? ': ' + added.join(', ') : ''}`);
	}
	const changed = changeTakes(plans, takes, valueOf, one1, TOL); if (changed) lines.push(`${changed} chest(s) and dear pile(s) of richer starts changed places with cheap ones of poorer`);
	if (thinned) lines.push(`${thinned} free piece(s) near a town laid farther out`);
	if (!lines.length && !traded.size) return null;
	const now = takes.map(e => e.value), ratio = v => (Math.min(...v) / Math.max(1, Math.max(...v))).toFixed(2);
	return [`lowest over highest ${ratio(first)} to ${ratio(now)}`, ...[...traded].map(([k, n]) => `${k} ${n} dear piece(s) put behind a stack`), ...lines].join('; ');
}

/**
 * First in evenStartTakes: where more free pieces lie within 30 steps of a start's gate than EVEN_THIN allows, the surplus chests and piles, those with the most neighbours first and then as they are drawn (mayGo), are laid farther out: on ground the same start
 * walks past those steps, and with none there on open ground of a land that is no start's, which a hero comes to; beside no other pickup, on no road, way in or ground held open, in no stack's ring. Returns the pieces moved.
 */
function thinStarts(plans, W, H, blocked, takes, rng) {
	const N = W * H, most = bySide(EVEN_THIN, Math.min(W, H)), LOOT = /^(resource|randomResource|treasureChest|campfire)$/, PICK = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|prison|pandoraBox)/; let moved = 0;
	for (const e of takes) {
		const l = e.l, pl = plans[l], base = l * N, zone = pl.zone, road = pl.roadCells || new Set(), steps = o => stepsTo(e, o, W, H);
		const near = e.free.filter(o => steps(o) <= EVEN_NEAR); let over = near.length - most; if (over <= 0) continue;
		const lie = new Uint8Array(N), rings = new Uint8Array(N); for (const o of pl.objects) { if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
			if (PICK.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) lie[y * W + x] = 1;
			if (/^(monster|randomMonster)/.test(o.type)) { const [mx, my] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = mx + dx, y = my + dy; if (x >= 0 && y >= 0 && x < W && y < H) rings[y * W + x] = 1; } } }
		const homes = new Set(takes.filter(q => q.l === l && zone).map(q => zone[q.t.y * W + q.t.x])), seed = approachCells(e.t.template, e.t.x, e.t.y, l, W, H, blocked)[0]; if (seed === undefined) continue;
		const guard = makeConnectivityGuard(blocked, l, W, H, 2, seed), wet = pl.p && pl.p.water && l === 0 ? pl.p.water : null;
		const good = c => { const x = c % W, y = (c / W) | 0; if (x < 2 || y < 2 || x >= W - 2 || y >= H - 2 || lie[c] || rings[c] || road.has(c) || (wet && wet[c]) || (pl.openMask && !pl.openMask[c]) || (blocked[base + c] & (OCCUPIED | RESERVED | APPROACH))) return false; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (lie[c + dy * W + dx]) return false; return true; };
		const far = [], out = []; for (let c = 0; c < N; c++) { if (!good(c)) continue; if (e.dist[c] > EVEN_NEAR + 2) far.push(c); else if (e.dist[c] < 0 && zone && !homes.has(zone[c]) && guard.reachable && guard.reachable[c] && takes.every(q => q.l !== l || q.dist[c] < 0 || q.dist[c] > EVEN_NEAR)) out.push(c); }
		const touch = o => near.reduce((n, q) => n + (q !== o && Math.max(Math.abs(q.x - o.x), Math.abs(q.y - o.y)) <= 1 ? 1 : 0), 0), loose = near.filter(o => LOOT.test(o.type) && blockingCells(o.template, o.x, o.y).length === 1 && anySide(o)), draw = new Map(loose.map(o => [o, rng()]));
		for (let tries = 0; over > 0 && loose.length && (far.length || out.length) && tries < 2000; tries++) {
			const from = far.length ? far : out, c = from.splice((rng() * from.length) | 0, 1)[0], x = c % W, y = (c / W) | 0; if (!good(c)) continue;
			const goes = mayGo(e, W, H), p = (loose.filter(goes).map(o => [o, touch(o), draw.get(o)]).sort((a, b) => b[1] - a[1] || a[2] - b[2])[0] || [])[0]; if (!p) break;
			if (!footprintFits(p.template, x, y, l, W, H, blocked, true) || pictureOnShadow(p.template, x, y, l, W, H, blocked) || !guard.accepts([c]) || weldsMasses([c], blocked, l, W, H, 1)) continue;
			const was = p.y * W + p.x; blocked[base + was] &= ~OCCUPIED; lie[was] = 0;
			p.x = x; p.y = y; p.instanceName = `${p.type}_${x}_${y}_${l}`; for (const k of ['__walled', '__pile', '__pileGuard', '__guardAt']) delete p[k];
			footprintBlock(p.template, x, y, l, W, H, blocked); markApproach(p.template, x, y, l, W, H, blocked); guard.refresh(); lie[c] = 1; near.splice(near.indexOf(p), 1); loose.splice(loose.indexOf(p), 1); e.free.splice(e.free.indexOf(p), 1); over--; moved++;
		}
	}
	return moved;
}

/**
 * Last in evenStartTakes: a chest or a dear resource of a richer start and a cheap pile of the poorest change places, one pair at a time, until the poorest has TOL of the richest or no pair helps. As many pieces lie at each
 * start as before, on the same tiles, and three piles of wood and of ore stay with every start. Returns the pairs.
 */
function changeTakes(plans, takes, valueOf, one, TOL) {
	const kinds = /^(resource|randomResource|treasureChest|campfire)$/; let pairs = 0; if (process.env.VMAPGEN_TAKE_MOVE === '0') return 0;
	const left = (e, k) => e.free.filter(o => o.type === 'resource' && o.subtype === k).length, done = new Set();
	for (;;) {
		const top = Math.max(...takes.map(q => q.value)), e = takes.filter(q => !done.has(q)).sort((a, b) => a.value - b.value)[0]; if (!e || e.value >= top * TOL) return pairs;
		const cheap = e.free.filter(o => kinds.test(o.type) && one(o) && !(/^(wood|ore)$/.test(o.subtype) && left(e, o.subtype) <= 3)).sort((a, b) => valueOf(a) - valueOf(b))[0]; let best = null;
		if (cheap) for (const from of takes) for (const p of from.free) { const gain = valueOf(p) - valueOf(cheap); if (from !== e && kinds.test(p.type) && one(p) && gain >= 400 && from.value - e.value >= 2 * gain && (!best || gain > best.gain || (gain === best.gain && from.value > best.from.value))) best = { from, p, gain }; }
		if (!best) { done.add(e); continue; }
		const { from, p: dear, gain } = best, A = plans[e.l].objects, B = plans[from.l].objects;
		if (from.l !== e.l) { A.splice(A.indexOf(cheap), 1, dear); B.splice(B.indexOf(dear), 1, cheap); }
		[cheap.x, cheap.y, cheap.l, dear.x, dear.y, dear.l] = [dear.x, dear.y, from.l, cheap.x, cheap.y, e.l];
		for (const p of [cheap, dear]) { p.instanceName = `${p.type}_${p.x}_${p.y}_${p.l}`; for (const k of ['__walled', '__pile', '__pileGuard', '__guardAt']) delete p[k]; }
		e.free.splice(e.free.indexOf(cheap), 1, dear); from.free.splice(from.free.indexOf(dear), 1, cheap); e.value += gain; from.value -= gain; pairs++;
	}
}

/** The trades of evenStartTakes: a rich start's free artifacts and scrolls against cheap guarded pieces of its land. Returns start -> pieces put behind a stack. */
function tradeTakes(plans, W, H, takes, valueOf, TOL) {
	const out = new Map(), { dearNeed, stackWorth } = require('./content'), levelsOf = require('./guardCreatures').levelStrengths();
	const MON = /^(monster|randomMonster)/, CHEAP = /^(resource|randomResource|treasureChest|campfire)$/, OPEN = /^(resource|randomResource|treasureChest|campfire|randomArtifact(Treasure|Minor|Major|Relic)?|spellScroll)$/;
	const lo = Math.min(...takes.map(e => e.value)), hi = Math.max(...takes.map(e => e.value));
	if (!(lo > 0) || lo >= hi * TOL) return out;
	const top = Math.sqrt(lo * hi) / Math.sqrt(TOL);
	const one = o => { const b = blockingCells(o.template, o.x, o.y); return b.length === 1 && b[0][0] === o.x && b[0][1] === o.y; }, faces = o => JSON.stringify(o.template.visitableFrom || ['+++', '+-+', '+++']);
	const fits = (o, x, y) => y >= o.template.mask.length - 1 && x >= Math.max(...o.template.mask.map(q => q.length)) - 1;
	for (const e of takes) {
		if (e.value <= top) continue;
		const pl = plans[e.l], zone = pl.zone, pool = (pl.objectPools && pl.objectPools.guards) || [], N = W * H; if (!zone) continue;
		const home = zone[e.t.y * W + e.t.x], here = pl.objects.filter(o => (o.l || 0) === e.l && o.template && o.template.mask), stacks = here.filter(o => MON.test(o.type)).map(m => ({ m, at: visitableCells(m.template, m.x, m.y)[0] || [m.x, m.y] }));
		const worth = m => { const n = m.options && m.options.amount, w = stackWorth(m.guardCreature && pool.find(c => c.id === m.guardCreature), n), lv = /^randomMonsterLevel(\d)$/.exec(m.type); return w || (lv && n > 0 ? (levelsOf.get(Number(lv[1])) || { perCreature: 0 }).perCreature * n : 0); };
		const on = new Uint8Array(N); for (const o of here) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) on[y * W + x] = 1;
		// the stack that holds a piece: the nearest one within three tiles, a pile's own
		const by = o => { const d = s => Math.max(Math.abs(s.at[0] - o.x), Math.abs(s.at[1] - o.y)); return stacks.filter(s => d(s) <= 3).sort((p, q) => d(p) - d(q)).slice(0, 1); };
		// behind a stack: no walk without a fight comes to it, and every open side it has lies in a ring
		const shut = o => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = o.x + dx, y = o.y + dy, c = y * W + x; if ((dx || dy) && x >= 0 && y >= 0 && x < W && y < H && !on[c] && !(pl.openMask && !pl.openMask[c]) && !e.ring[c]) return false; } return true; };
		const open = new Set(e.free), held = here.filter(o => CHEAP.test(o.type) && one(o) && zone[o.y * W + o.x] === home && !open.has(o) && shut(o) && by(o).length);
		const loose = e.free.filter(o => valueOf(o) >= 3000 && OPEN.test(o.type) && one(o) && zone[o.y * W + o.x] === home);
		// a dear piece asks for the guard it would be posted, an artifact below a major for half its value
		const need = o => { const d = dearNeed(o, pl.p); return Number.isFinite(d) ? d : valueOf(o) >= 5000 ? valueOf(o) / 2 : 0; };
		while (e.value > top) {
			let best = null;
			for (const a of loose) for (const b of held) {
				const gain = valueOf(a) - valueOf(b);
				if ((best && gain <= best.gain) || faces(a) !== faces(b) || !fits(a, b.x, b.y) || !fits(b, a.x, a.y) || worth(by(b)[0].m) < need(a)) continue;
				best = { a, b, gain };
			}
			if (!best) break;
			const { a, b, gain } = best; [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y];
			for (const p of ['__walled', '__pile', '__pileGuard', '__guardAt']) { const v = a[p]; if (b[p] === undefined) delete a[p]; else a[p] = b[p]; if (v === undefined) delete b[p]; else b[p] = v; }
			for (const p of [a, b]) p.instanceName = `${p.type}_${p.x}_${p.y}_${e.l}`;
			loose.splice(loose.indexOf(a), 1); held.splice(held.indexOf(b), 1);
			e.value -= gain; out.set(e.t.options.owner, (out.get(e.t.options.owner) || 0) + 1);
		}
	}
	return out;
}

function ensureStartMines(pl, l, W, H, blocked, biomeTerrain) {
	const zone = pl.zone, out = [];
	if (!zone) return out;
	const towns = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
	for (const t of towns) {
		const from = approachCells(t.template, t.x, t.y, l, W, H, blocked);
		const z = from.length ? zone[from[0]] : zone[t.y * W + t.x];
		for (const kind of STARTER_MINES) {
			// a mine of the kind counts only if the start's guard-free walk reaches it (through scenery freeStartMines will
			// clear): the zone's own guarded ore pit in a far corner left a two-player 36x36 start's first ore behind a fight
			const walk = startWalk(pl, l, W, H, blocked, t);
			if (pl.objects.some(o => (o.l || 0) === l && o.type === 'mine' && o.subtype === kind && zone[o.y * W + o.x] === z
				&& (!walk || approachCells(o.template, o.x, o.y, l, W, H, blocked).some(c => walk.cost[c] >= 0)))) continue;
			const tpl = mineTemplate(kind, biomeTerrain ? biomeTerrain[z] : undefined);
			const spot = sceneryRoom(pl, l, W, H, blocked, tpl, zz => zz === z, (x, y) => Math.abs(Math.max(Math.abs(x - t.x), Math.abs(y - t.y)) - 6),
				walk ? ways => ways.some(c => walk.cost[c] >= 0) : null, own => townWayOut4(l, W, H, blocked, t, own));
			if (!spot) { out.push(`${t.options.owner} ${kind}: no room`); continue; }
			const cleared = clearScenery(pl, l, W, H, blocked, spot);
			// the new mine replaces one of its kind the start could only fight its way to, so the zone keeps the count its
			// template lists (Mini Nostalgia lists wood 1 and ore 1 a start zone; adding made 17 of its 16)
			const behind = pl.objects.filter(o => (o.l || 0) === l && o.type === 'mine' && o.subtype === kind && zone[o.y * W + o.x] === z);
			if (behind.length) {
				const far = behind.sort((a, b) => Math.max(Math.abs(b.x - t.x), Math.abs(b.y - t.y)) - Math.max(Math.abs(a.x - t.x), Math.abs(a.y - t.y)))[0];
				clearScenery(pl, l, W, H, blocked, { gone: new Set([far]) });
			}
			const m = objectEntry('mine', spot.x, spot.y, l, tpl, kind);
			pl.objects.push(m);
			STARTER_MINES_PLACED.add(m);
			footprintBlock(tpl, spot.x, spot.y, l, W, H, blocked);
			markApproach(tpl, spot.x, spot.y, l, W, H, blocked);
			out.push(`${t.options.owner} ${kind} at (${spot.x},${spot.y}), ${cleared} scenery piece(s) cleared${behind.length ? ', in place of a guarded one' : ''}`);
		}
	}
	return out;
}

/**
 * Every town, mine and dwelling of a zone can be walked to from the zone's ways in: its link doorways, its roads, its
 * monoliths, gates and towns. The engine joins every required object to the zone's free paths (TreasurePlacer,
 * zone.freePaths) and guarantees it; ours left whole pockets shut, e.g. an ore pit, a crystal mine, a bank and loot in
 * a scenery-walled corner of a small Coldshadow's start zone (36x36 seed 3, 2026-10-03, mapsight check "sealed"). A
 * walk crosses open ground, pickups and guards (a hero takes or fights them), never another object; where an object
 * cannot be reached, the cheapest way through interior scenery is cleared, whole pieces, never a piece on a zone line.
 * When scenery alone cannot open it, a small one-visit building (four blocked tiles or fewer: a corpse, a teacher, a
 * shrine) may go too, at four times the cost (36x36 two levels seed 2: a crystal mine shut in by two towns, a corpse,
 * an Ancient Teacher and a crater on the zone line).
 * A mine or dwelling still shut after that is removed. VMAPGEN_UNSEAL=0 off. Returns { opened, cleared, left, removed }.
 */
function unsealZones(pl, l, W, H, blocked) {
	const N = W * H, base = l * N, zone = pl.zone;
	const out = { opened: 0, cleared: 0, left: 0, removed: 0 };
	if (!zone) return out;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
	const onLine = c => {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== zone[c]) return true;
		}
		return false;
	};
	const want = o => o.template && (o.l || 0) === l && (o.type === 'mine' || /^creatureGenerator/.test(o.type) || /^(town|randomTown)$/.test(o.type));
	const anchors = o => o.template && (o.l || 0) === l && (/^(town|randomTown)$/.test(o.type) || /^monolith|^subterraneanGate/.test(o.type));
	for (let round = 0; round < 6; round++) {
		const isScen = o => (DECOR_TYPES_SET.has(o.type) || (o.template && require('./decor').isTerrainDecorAnimation(o.template.animation))) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2));
		const KEEP = /town|mine|creatureGenerator|monolith|subterraneanGate|[Bb]ank|shipyard|garrison|borderGate|keymaster|whirlpool/;
		const small = o => !KEEP.test(o.type) && blockingCells(o.template, o.x, o.y).length <= 4;
		const scenAt = new Map(), wall = new Uint8Array(N), covered = new Set(), smallAt = new Map();
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template) continue;
			const sc = isScen(o), pass = PASS.test(o.type);
			if (pass) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) covered.add(fy * W + fx);
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
				if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
				const c = fy * W + fx;
				if (sc) { if (!wall[c]) scenAt.set(c, o); } else if (!pass) { wall[c] = 1; scenAt.delete(c); if (small(o)) smallAt.set(c, o); else smallAt.set(c, null); }
			}
		}
		// rock and water: blocked with no object on it
		for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !scenAt.has(c) && !covered.has(c)) wall[c] = 1;
		const walk = c => !wall[c] && !scenAt.has(c);
		// the ways in, per zone
		const seeds = [];
		for (const c of pl.roadCells || []) seeds.push(c);
		for (const o of pl.openings || []) for (const c of o.hole || []) seeds.push(c);
		for (const o of pl.objects) if (anchors(o)) for (const c of approachCells(o.template, o.x, o.y, l, W, H, blocked)) seeds.push(c);
		// on a water map a shore is a way in too (a boat lands there): an island's mine is not sealed
		const wm = l === 0 && pl.p && pl.p.waterMask;
		if (wm) for (let c = 0; c < N; c++) {
			if (wm[c]) continue;
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of D8) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && wm[v * W + u]) { seeds.push(c); break; } }
		}
		// flood: open ground 0, pickups and guards 0, scenery 1 (to find the cheapest opening later)
		const reach = new Uint8Array(N), q = [];
		for (const c of seeds) if (c >= 0 && c < N && !reach[c] && walk(c)) { reach[c] = 1; q.push(c); }
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of D8) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (reach[m] || zone[m] !== zone[c] || wall[m] || scenAt.has(m)) continue;
				reach[m] = 1; q.push(m);
			}
		}
		const sealed = pl.objects.filter(o => want(o) && !(() => {
			const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
				const u = vx + dx, v = vy + dy;
				if (u >= 0 && v >= 0 && u < W && v < H && !own.has(v * W + u) && reach[v * W + u]) return true;
			}
			return false;
		})());
		if (!sealed.length) return out;
		let did = 0;
		for (const o of sealed) {
			const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
			const goal = new Set();
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
				const u = vx + dx, v = vy + dy;
				if (u >= 0 && v >= 0 && u < W && v < H && !own.has(v * W + u)) goal.add(v * W + u);
			}
			const z = zone[o.y * W + o.x];
			// 0-1 search from the reached ground of its zone; a scenery tile costs 1, unless its piece touches a zone line
			const cost = new Int32Array(N).fill(-1), prev = new Int32Array(N).fill(-1), front = [], dq = [];
			let head = 0, hit = -1;
			for (let c = 0; c < N; c++) if (reach[c] && zone[c] === z) { cost[c] = 0; front.push(c); }
			const lineCache = new Map();
			const pieceOk = p2 => {
				if (!lineCache.has(p2)) lineCache.set(p2, !blockingCells(p2.template, p2.x, p2.y).some(([a, b]) => a >= 0 && b >= 0 && a < W && b < H && onLine(b * W + a)));
				return lineCache.get(p2);
			};
			while (front.length || head < dq.length) {
				const c = front.length ? front.pop() : dq[head++];
				if (goal.has(c)) { hit = c; break; }
				const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D8) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u;
					if (zone[m] !== z || own.has(m)) continue;
					const bld = wall[m] ? smallAt.get(m) : undefined;
					if (wall[m] && !bld) continue;
					const sc = bld || scenAt.get(m);
					if (sc && !pieceOk(sc)) continue;
					const w = bld ? 4 : sc ? 1 : 0, nc = cost[c] + w;
					if (cost[m] >= 0 && cost[m] <= nc) continue;
					cost[m] = nc; prev[m] = c;
					(w ? dq : front).push(m);
				}
			}
			if (process.env.VMAPGEN_UNSEAL_TRACE) {
				let rz = 0, got = 0;
				for (let c = 0; c < N; c++) { if (reach[c] && zone[c] === z) rz++; if (cost[c] >= 0 && zone[c] === z) got++; }
				const st = c => (wall[c] ? (smallAt.get(c) ? 'b:' + smallAt.get(c).type : 'w:' + ((pl.objects.find(q => q.template && (q.l || 0) === l && blockingCells(q.template, q.x, q.y).some(([a2, b2]) => b2 * W + a2 === c)) || {}).type || 'flag')) : scenAt.has(c) ? 's' : '.');
				for (let yy = Math.max(0, o.y - 6); yy <= Math.min(H - 1, o.y + 7); yy++) {
					let row = '';
					for (let xx = Math.max(0, o.x - 7); xx <= Math.min(W - 1, o.x + 5); xx++) {
						const c = yy * W + xx;
						row += zone[c] !== z ? 'z' : reach[c] ? 'R' : cost[c] >= 0 ? 'c' : wall[c] ? (smallAt.get(c) ? 'b' : 'W') : scenAt.has(c) ? (pieceOk(scenAt.get(c)) ? 's' : 'L') : '.';
					}
					console.error(`[unseal]   ${String(yy).padStart(3)} ${row}`);
				}
				console.error(`[unseal] ${o.type}:${o.subtype || ''} (${o.x},${o.y}) zone ${z}: reached ${rz}, searched ${got}, hit ${hit >= 0}; goal ${[...goal].map(c => `${c % W},${(c / W) | 0}=${st(c)}`).join(' ')}`);
			}
			if (hit < 0) continue;
			const gone = new Set();
			for (let k = hit; k >= 0; k = prev[k]) { const g = wall[k] ? smallAt.get(k) : scenAt.get(k); if (g) gone.add(g); }
			if (!gone.size) continue;
			out.cleared += clearScenery(pl, l, W, H, blocked, { gone });
			out.opened++; did++;
			break;          // the reach changed: measure again
		}
		if (!did) {
			// a mine or dwelling nothing can open (its one way in boxed by towns: 36x36 two levels seed 3) is worth less than
			// none: it goes, and the floor under it opens
			const drop = sealed.filter(o => o.type === 'mine' || /^creatureGenerator/.test(o.type));
			if (drop.length) {
				clearScenery(pl, l, W, H, blocked, { gone: new Set(drop) });
				out.removed = drop.length;
			}
			out.left = sealed.length - drop.length;
			return out;
		}
	}
	return out;
}

/**
 * The doorstep tiles of every town on level l: the free tiles a hero leaves the town onto, and those holding a pickup (the hero takes it and steps
 * there; K's XL underground seed 1594927107: the three doorstep tiles of red's second town (30,95) held a resource and two treasure piles, so no
 * doorstep counted and a bounty hunter's ring stayed over them, the Opus Reviewer's R23). Returns a Set of cells.
 */
/**
 * The tiles a link end's exit guard may not stand on: within one tile of a town's doorstep or its visit tile, where the guard's ring would
 * take the town's way out (the Opus Reviewer on c0285fa: pw_030's monolith5 (25,26) had its guard moved below onto (25,27), over the start
 * (25,28), whose only day-1 step became the fight; guardsOffDoorsteps had moved it off). Returns a Set of cells. VMAPGEN_EXIT_OFF_DOOR=0: none.
 */
function nearDoorstep(objects, l, W, H, blocked) {
	const out = new Set();
	if (process.env.VMAPGEN_EXIT_OFF_DOOR === '0') return out;
	const door = townDoorCells(objects, l, W, H, blocked);
	for (const o of objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(town|randomTown)$/.test(o.type))
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) door.add(vy * W + vx);
	for (const c of door) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
		const x = c % W + dx, y = ((c / W) | 0) + dy;
		if (x >= 0 && y >= 0 && x < W && y < H) out.add(y * W + x);
	}
	return out;
}

function townDoorCells(objects, l, W, H, blocked, only = null) {
	const N = W * H, door = new Set();
	const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison)/;
	const pickupAt = new Set();
	for (const o of objects) if ((o.l || 0) === l && o.template && PICKUP.test(o.type) && o.x >= 0 && o.y >= 0 && o.x < W && o.y < H) pickupAt.add(o.y * W + o.x);
	for (const o of objects) {
		if ((o.l || 0) !== l || !o.template || !/^(town|randomTown)$/.test(o.type) || (only && o !== only)) continue;
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
			for (const [dx, dy] of allowedDirs(o.template)) {
				const nx = vx + dx, ny = vy + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const c = ny * W + nx;
				if (!(blocked[l * N + c] & OCCUPIED) || pickupAt.has(c)) door.add(c);
			}
	}
	return door;
}

/**
 * S432: the stack beside each free-layout Pandora box (within two tiles of it) is worth at least the box: a stack with no count written is read at the middle of its creature's range (a random-level stack at
 * the middle of its level's), and one worth less is given the creature and count lootGuard gives the box's value (never under it). Returns { checked, upgraded }.
 */
function ensureBoxGuards(pl, l, seed) {
	const C = require('./content'), out = { checked: 0, upgraded: 0 };
	const pool = pl.objectPools && pl.objectPools.guards;
	if (!pool || !pool.length) return out;
	let a = ((Number(seed) || 1) * 2654435761 + 0x9e3779b9) >>> 0;
	const rnd = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	const levelMean = lv => { const cs = pool.filter(c => c.level === lv); return cs.length ? cs.reduce((s, c) => s + c.aiValue * (((c.advMin || 0) + (c.advMax || 0)) / 2 || 1), 0) / cs.length : 0; };
	const strength = m => {
		const n = m.options && m.options.amount > 0 ? m.options.amount : 0;
		const c = m.guardCreature && pool.find(q => q.id === m.guardCreature);
		if (c) return c.aiValue * (n || (((c.advMin || 0) + (c.advMax || 0)) / 2 || 1));
		const lv = /^randomMonsterLevel(\d)$/.exec(m.type);
		if (lv) { const cs = pool.filter(q => q.level === +lv[1]); const mean = cs.length ? cs.reduce((s, q) => s + q.aiValue, 0) / cs.length : 0; return n ? mean * n : levelMean(+lv[1]); }
		return 0;
	};
	const stacks = pl.objects.filter(m => (m.l || 0) === l && /^(monster|randomMonster\w*)$/.test(m.type));
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || o.type !== 'pandoraBox') continue;
		const v = C.pandoraBoxValue(o);
		if (!(v > 0)) continue;
		const near = stacks.filter(m => Math.max(Math.abs(m.x - o.x), Math.abs(m.y - o.y)) <= 2);
		if (!near.length) continue;
		out.checked++;
		near.sort((x, y) => strength(y) - strength(x));
		if (strength(near[0]) >= v) continue;
		const g = C.lootGuard('pandoraBox', pl.p, rnd, pool, v);
		if (!g) continue;
		const m = near[0];
		if (/^randomMonsterLevel\d$/.test(m.type) && m.instanceName) m.instanceName = m.instanceName.replace(/^randomMonsterLevel\d/, 'randomMonsterLevel' + g.level);
		m.type = 'randomMonsterLevel' + g.level;
		m.options = { ...(m.options || {}), character: (m.options && m.options.character) || 'hostile', amount: g.amount };
		m.guardCreature = g.creature;
		out.upgraded++;
	}
	return out;
}

/**
 * A building (a dwelling, mine, bank or any visitable object that is not a pickup, a monster or scenery) whose way in leads only into a pocket
 * of under 40 tiles, with no shore, walking through guards and pickups as a hero does, is shut in: the scenery piece beside the pocket whose
 * removal lets the walk from its way in reach 40 tiles goes, the smallest first, never one on a zone line. One piece a building at most, so a
 * pocket the walls are meant to hold (behind its guard) is never opened round the guard: a guard's tile is ground here. Returns { opened, left }.
 */
function openShutBuildings(pl, l, W, H, blocked) {
	const out = { opened: 0, left: 0 }, N = W * H, base = l * N, zone = pl.zone, water = pl.p && pl.p.water, need = 40;
	if (!zone) return out;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster|scholar|corpse)/;
	const wallMap = () => {
		const w = new Uint8Array(N);
		for (let c = 0; c < N; c++) if (blocked[base + c] & OCCUPIED) w[c] = 1;
		for (const o of pl.objects) if ((o.l || 0) === l && o.template && PASS.test(o.type))
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) w[fy * W + fx] = 0;
		return w;
	};
	const walk = (w, from, free) => {
		const seen = new Uint8Array(N), q = [];
		let shore = false;
		for (const c of from) if (!seen[c] && (!w[c] || (free && free.has(c))) && !(water && water[c])) { seen[c] = 1; q.push(c); }
		for (let h = 0; h < q.length && q.length < need && !shore; h++) {
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (water && water[m]) { shore = true; continue; }
				if (!seen[m] && (!w[m] || (free && free.has(m)))) { seen[m] = 1; q.push(m); }
			}
		}
		return { ok: shore || q.length >= need, q };
	};
	const buildings = pl.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask && !DECOR_TYPES_SET.has(o.type) && !PASS.test(o.type)
		&& !/^(boat|grail|borderGuard|borderGate|questGuard|hero|randomHero)$/.test(o.type) && visitableCells(o.template, o.x, o.y).length);
	let w = wallMap();
	for (const o of buildings) {
		if (!pl.objects.includes(o)) continue;
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
		const from = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
			for (const [dx, dy] of allowedDirs(o.template)) { const u = vx + dx, v = vy + dy; if (u >= 0 && v >= 0 && u < W && v < H && !own.has(v * W + u)) from.push(v * W + u); }
		// one visited from the sea, or with a way in on the shore, a boat reaches (derelict ships, jetsam, buoys)
		if (!from.length || (water && (from.some(c => water[c]) || visitableCells(o.template, o.x, o.y).some(([vx, vy]) => water[vy * W + vx])))) continue;
		const now = walk(w, from, null);
		if (now.ok) continue;
		// scenery touching the pocket (or the way-in tiles when the pocket is empty), off every zone line, smallest first
		const rim = new Set(now.q.length ? now.q : from), z0 = zone[from[0]], cand = [];
		for (const p of pl.objects) {
			if ((p.l || 0) !== l || !p.template || !DECOR_TYPES_SET.has(p.type)) continue;
			const cells = blockingCells(p.template, p.x, p.y).filter(([a, b]) => a >= 0 && b >= 0 && a < W && b < H).map(([a, b]) => b * W + a);
			let touch = false, line = false;
			for (const c of cells) {
				if (zone[c] !== z0) line = true;
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					if (rim.has(v * W + u)) touch = true;
					if (zone[v * W + u] >= 0 && zone[v * W + u] !== z0) line = true;
				}
			}
			if (touch && !line) cand.push({ p, cells });
		}
		cand.sort((a, b) => a.cells.length - b.cells.length || a.p.y - b.p.y || a.p.x - b.p.x);
		const hit = cand.find(k => { const free = new Set(k.cells.filter(c => { const objs = pl.objects.filter(q => q !== k.p && (q.l || 0) === l && q.template && blockingCells(q.template, q.x, q.y).some(([a, b]) => b * W + a === c) && !PASS.test(q.type)); return !objs.length; })); return free.size && walk(w, from, free).ok; });
		if (hit) { clearScenery(pl, l, W, H, blocked, { gone: new Set([hit.p]) }); out.opened++; w = wallMap(); } else out.left++;
	}
	return out;
}

/**
 * A start walks to at least the gate's floor of ground without entering a stack's ring (8 tiles on a map up to 48 wide, 50 above; the engine's
 * own starts walk 57 or more on 72x72). For every owned start town whose walk, over open ground and pickups, ring by ring, is under that floor,
 * the cells of a compact piece of its ground (a breadth-first piece from the door, off the entrance tiles of mines and dear piles where it can,
 * the floor in size) are returned: no ring may cover them, so the guards whose rings do are moved by guardsOffDoorsteps (keeping what they guard
 * where a tile does), never removed. MapGen Dev, 2026-10-14: w_mediterranean_108_s7001 (start (100,74), 22 tiles) and r1_16_72p8uf (start (2,4),
 * 30 tiles); the 23 edge starts of the 350 gate. VMAPGEN_START_WALK=0 skips it. Returns { cells: Set, starts }.
 */
/** Every plan's object list and every object's own fields as they stand, for an undo (restoreObjects). */
function snapObjects(plans) {
	return plans.map(pl => ({ objects: pl.objects.slice(), was: pl.objects.map(o => [o, { ...o }]) }));
}

/** The plans' object lists and objects put back as snapObjects found them: a field added since goes, every other takes its old value. */
function restoreObjects(plans, snap) {
	plans.forEach((pl, l) => {
		pl.objects = snap[l].objects;
		for (const [o, was] of snap[l].was) {
			for (const k of Object.keys(o)) if (!(k in was)) delete o[k];
			Object.assign(o, was);
		}
	});
}

/**
 * Each owned start's walk by day 7 with no fight, as the start-walk-fairness check counts it (TemplateFactory start_leak.js, mapsight's
 * cost model): from the town's door, 1500 a day, a road tile 60, any other its zone's terrain (100 to 175), a diagonal 1.41 times, any zone,
 * never onto a wall, a stack or a stack's ring. Also each start's ring-free tiles at any distance (free, the floor's own measure).
 * land is the walk on foot, sail the walk that sails from a shipyard or a boat it reaches (land where it reaches none), foot the ground it
 * reaches on foot with every guard beaten (walls and water stop it), water whether the level has water. walk is land.
 * Returns [{ t, walk, land, sail, foot, water, free, region }].
 */
const WALK7_COST = { dt: 100, gr: 100, sn: 150, sw: 175, sa: 150, rg: 125, sb: 100, lv: 100 };
function startWalks7(pl, l, W, H, blocked, starts = null) {
	const out = [], zone = pl.zone, N = W * H, base = l * N, water = pl.p && pl.p.water;
	if (!zone) return out;
	let wet = false;
	if (water) for (let c = 0; c < N && !wet; c++) if (water[c]) wet = true;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	const wall = new Uint8Array(N), held = new Set(), ring = new Uint8Array(N);
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		const pass = PASS.test(o.type);
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) { if (pass) held.add(fy * W + fx); else wall[fy * W + fx] = 1; }
		if (/^(monster|randomMonster)/.test(o.type))
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = o.x + dx, v = o.y + dy; if (u >= 0 && v >= 0 && u < W && v < H) ring[v * W + u] = 1; }
	}
	// water carries the blocked mark; sailing stops only at objects on it
	const objWall = wall.slice();
	for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !wall[c] && !held.has(c)) wall[c] = 1;
	const open = c => zone[c] >= 0 && !(water && water[c]) && !wall[c] && !ring[c];
	const roads = pl.roadCells || new Set(), terr = pl.biomeTerrain || [];
	const cost = c => roads.has(c) ? 60 : WALK7_COST[terr[zone[c]]] || 125;
	const LIMIT = 7 * 1500;
	// the tiles beside the visiting tile of every shipyard and boat on this level
	const boatTiles = new Set();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template && /^(shipyard|boat)$/.test(o.type))
		for (const [ex, ey] of visitableCells(o.template, o.x, o.y))
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = ex + dx, v = ey + dy; if (u >= 0 && v >= 0 && u < W && v < H) boatTiles.add(v * W + u); }
	// the start towns only (starts: this level's player starts; a town within 3 tiles of one), as the check counts seats
	const owned = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
	const startTowns = !starts ? owned : starts.map(st => {
		let best = null, bd = 4;
		for (const o of owned) { const d = Math.max(Math.abs(o.x - st.x), Math.abs(o.y - st.y)); if (d < bd) { bd = d; best = o; } }
		return best;
	}).filter((o, i, a) => o && a.indexOf(o) === i);
	for (const t of startTowns) {
		const doorCells = [...townDoorCells(pl.objects, l, W, H, blocked, t)], from = doorCells.filter(open);
		const dist = new Float64Array(N).fill(Infinity), heap = [];
		const push = (d, c) => { heap.push([d, c]); let k = heap.length - 1; while (k > 0) { const p = (k - 1) >> 1; if (heap[p][0] <= heap[k][0]) break; [heap[p], heap[k]] = [heap[k], heap[p]]; k = p; } };
		const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let k = 0; for (;;) { const a = 2 * k + 1, b = a + 1; let m = k; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === k) break; [heap[m], heap[k]] = [heap[k], heap[m]]; k = m; } } return top; };
		// a walk that reaches a tile beside a shipyard's or a boat's visiting tile sails: open water joins at 100 a step and the walk runs
		// once more, landing on shore (the check's rule, start_leak.js, MapGen Dev 2026-10-22); only ground tiles count
		const sea = c => !!(water && water[c]) && !objWall[c] && !ring[c];
		let land = 0, sail = 0;
		for (let sailing = false, pass = 0; pass < 2; pass++) {
			dist.fill(Infinity);
			heap.length = 0;
			for (const c of from) { dist[c] = 0; push(0, c); }
			while (heap.length) {
				const [d, c] = pop();
				if (d > dist[c]) continue;
				const x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u, wet = sailing && sea(m);
					if (!open(m) && !wet) continue;
					const nd = d + (wet ? 100 : cost(m)) * (dx && dy ? 1.41 : 1);
					if (nd <= LIMIT && nd < dist[m]) { dist[m] = nd; push(nd, m); }
				}
			}
			// the shores phase comes after planMap and gives a start on an island a shipyard or a boat, so before it a level with water and
			// no boat yet sails from any shore the walk reaches
			const shore = () => { for (let c = 0; c < N; c++) if (dist[c] < Infinity && !(water && water[c])) { const x = c % W, y = (c / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && sea(v * W + u)) return true; } } return false; };
			let n = 0;
			for (let c = 0; c < N; c++) if (dist[c] <= LIMIT && !(water && water[c])) n++;
			sail = n;
			if (!sailing) land = n;
			if (sailing || !(boatTiles.size ? [...boatTiles].some(c => dist[c] < Infinity) : !!water && shore())) break;
			sailing = true;
		}
		const seen = new Uint8Array(N), q = [...from];
		for (const c of from) seen[c] = 1;
		for (let h = 0; h < q.length; h++) {
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!seen[m] && open(m)) { seen[m] = 1; q.push(m); }
			}
		}
		// the ground on foot with every guard beaten: rings and stacks pass, walls and water stop it
		const onFoot = c => zone[c] >= 0 && !(water && water[c]) && !wall[c];
		const fseen = new Uint8Array(N), fq = doorCells.filter(onFoot);
		for (const c of fq) fseen[c] = 1;
		for (let h = 0; h < fq.length; h++) {
			const x = fq[h] % W, y = (fq[h] / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!fseen[m] && onFoot(m)) { fseen[m] = 1; fq.push(m); }
			}
		}
		out.push({ t, walk: land, land, sail, foot: fq.length, water: wet, free: q.length, region: seen });
	}
	return out;
}

function startGroundCells(pl, l, W, H, blocked, opts = null) {
	const out = { cells: new Set(), starts: 0, walks: [], scaled: false }, zone = pl.zone, N = W * H, base = l * N, water = pl.p && pl.p.water;
	if (!zone) return out;
	const limit = W <= 48 ? 8 : 50;
	const isTown = o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type);
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	const owned = pl.objects.filter(o => isTown(o) && o.options && o.options.owner);
	if (!owned.length) return out;
	const wall = new Uint8Array(N), held = new Set(), avoid = new Uint8Array(N), ring = new Uint8Array(N);
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		const pass = PASS.test(o.type);
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) { if (pass) held.add(fy * W + fx); else wall[fy * W + fx] = 1; }
		if (o.template.mask && /^(mine|abandonedMine|randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|creatureGenerator)/.test(o.type))
			for (const c of approachCells(o.template, o.x, o.y, l, W, H, blocked)) avoid[c] = 1;
		if (/^(monster|randomMonster)/.test(o.type))
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = o.x + dx, v = o.y + dy; if (u >= 0 && v >= 0 && u < W && v < H) ring[v * W + u] = 1; }
	}
	for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !wall[c] && !held.has(c)) wall[c] = 1;
	const passable = c => zone[c] >= 0 && !(water && water[c]) && !wall[c];
	// opts.keep: stacks a round before could not move or take away (the late pass); the piece grows round their rings
	const keep = (opts && opts.keep) || null, keepRing = new Uint8Array(N);
	if (keep) for (const g of keep.keys()) if ((g.l || 0) === l && pl.objects.includes(g))
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = g.x + dx, v = g.y + dy; if (u >= 0 && v >= 0 && u < W && v < H) keepRing[v * W + u] = 1; }
	const grow = (from, ok, cap) => {
		const seen = new Set(), q = [];
		for (const c of from) if (ok(c) && !seen.has(c)) { seen.add(c); q.push(c); }
		for (let h = 0; h < q.length && q.length < cap; h++) {
			const x = q[h] % W, y = (q[h] / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (!seen.has(m) && ok(m)) { seen.add(m); q.push(m); if (q.length >= cap) break; }
			}
		}
		return q;
	};
	// The floor grows with the start's zone: a share of its open ground on this level (VMAPGEN_START_FLOOR, default 0.3; 0 is the fixed floor
	// alone). A fixed 50 never moved a guard on a 144x144 two-level map, whose start zones have 1100 to 2900 open tiles: a level 1 corner start
	// walked 74 and 85 tiles against the other seat's 511 and 760 (panel N tb144x2 s7411 and s7402, a guard's ring over the one cave road ten
	// tiles out; the start-walk-fairness ticket). The engine's own two-start maps walk 0.39 of their start zone or more.
	const share = process.env.VMAPGEN_START_FLOOR !== undefined ? Math.max(0, Number(process.env.VMAPGEN_START_FLOOR) || 0) : 0.3;
	for (const t of owned) {
		const from = [...townDoorCells(pl.objects, l, W, H, blocked, t)].filter(passable);
		if (!from.length) continue;
		// opts.measure: each start's ring-free ground only (up to 6000 tiles), for the floor the late pass takes from the best start
		if (opts && opts.measure) { out.walks.push(grow(from, c => passable(c) && !ring[c], 6000).length); continue; }
		let open = 0;
		const peer = opts && opts.peerOf ? opts.peerOf.get(t) || 0 : (opts && opts.peer) || 0;
		if (share > 0 || peer > 0) for (let c = 0; c < N; c++) if (zone[c] === zone[from[0]] && passable(c)) open++;
		// opts.peer: a share of the best start's ring-free ground, on whichever level (the late pass): a level 1 start's cave zone has 1100 to
		// 1500 open tiles where a level 0 start's has 1700 to 2900, so its own share alone left it walking 190 against 1660 (panel N no144x2
		// s8307 on 66413a5)
		// (at most 0.6 of its own open ground, and above the fixed floor the piece stays in its own zone, so the guards it moves are its zone's,
		// never a link's on the zone line beyond)
		// S277 (2026-11-19): 0.8, was 0.6. Under Classic's size bands and feel draw a cave start's zone is small and the cap of 0.6 of its own open ground let the peer floor stop at 910 to 980
		// tiles against a best start's 2,230 (ratio 2.28 to 2.32, over the 2.2 the start-walk-fair test asks; no144x2 s8307, s8314); at 0.8 and at 1.0 s8307 reads 1.73 and s8314 1.68, with the
		// same six seeds all under 2.2 but s8306 (2.32 at 0.6, 0.8 and 1.0: its stacks sit on the zone line, which the cutters leave)
		const peerCap = process.env.VMAPGEN_START_PEER_CAP !== undefined ? Number(process.env.VMAPGEN_START_PEER_CAP) : 0.8;
		const floor = Math.max(limit, Math.round(share * open), Math.min(peer, Math.round(peerCap * open)));
		const z0 = zone[from[0]], own = floor > limit;
		// from the first guard pass on (opts.always, startWayCells) only a start that does not yet walk 200 tiles (or its floor, where that is
		// more) with no ring is held: the hold on every start changed maps with no short start at all (K's seed 2042393645: 374 guards against
		// 0.3.10's 378; the Opus Reviewer, pass 56, and the lead's ruling, 2026-10-14: a start with 200 or more ring-free must be untouched)
		const need = opts && opts.always ? Math.max(floor, 200) : floor;
		const freeWalk = grow(from, c => passable(c) && !ring[c], need).length;
		if (freeWalk >= need) continue;
		// S370 (2026-11-22, no144x2 s8303: red walked 170 tiles against blue's 1,990, ratio 11.71): a seat whose ring-free ground is under a quarter of the
		// best start's (the late pass's peer is half of it; fairness asks 2.2) is cut off, and a mine's stack that cannot move and sits on its only way out
		// may go (below), as a boxed-in start's does: the engine leaves a start's near mines unguarded. VMAPGEN_START_MINE_CUT=0 keeps them.
		if (opts && opts.peer && freeWalk * 2 < opts.peer && process.env.VMAPGEN_START_MINE_CUT !== '0') out.cut = true;
		// The late pass, where the floor is the zone's share: only the guards that cut the start off are cleared, one at a time, each the one
		// whose ring freed opens the most ground beyond the ring itself (20 tiles at least), until the floor is met or none does. The compact
		// piece below took every ring inside several hundred tiles, and the guards it moved crowded other stacks (the pairwise grid's pw_000,
		// 180x180 five players: 51 moved, crowded stacks 1.8% to 7.7%). VMAPGEN_START_CUTTERS=0 takes the piece.
		if (own && !(opts && opts.always) && process.env.VMAPGEN_START_CUTTERS !== '0') {
			const ringOf = new Map();
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !/^(monster|randomMonster)/.test(o.type)) continue;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = o.x + dx, v = o.y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const c = v * W + u;
					if (!ringOf.has(c)) ringOf.set(c, []);
					ringOf.get(c).push(o);
				}
			}
			const freed = new Set();
			const inRing = c => { const gs = ringOf.get(c); return !!gs && gs.some(g => !freed.has(g)); };
			const ok = c => passable(c) && zone[c] === z0 && !inRing(c);
			let ground = grow(from, ok, N), size = ground.length;
			for (let k = 0; k < 60 && size < floor; k++) {
				const cand = new Set();
				for (const c of ground) {
					const x = c % W, y = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy;
						if (u < 0 || v < 0 || u >= W || v >= H) continue;
						const m = v * W + u;
						if (passable(m) && zone[m] === z0 && inRing(m)) for (const g of ringOf.get(m)) if (!freed.has(g) && !(keep && keep.has(g))) cand.add(g);
					}
				}
				let best = null, bestGain = 19, bestGround = null;
				for (const g of cand) {
					// a stack on the zone line holds a link and stays
					let line = false;
					for (let dy = -1; dy <= 1 && !line; dy++) for (let dx = -1; dx <= 1; dx++) { const u = g.x + dx, v = g.y + dy; if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== z0) { line = true; break; } }
					if (line) { if (process.env.VMAPGEN_CUTTER_TRACE) console.error(`[cutter] L${l} start (${t.x},${t.y}) stack ${g.type} (${g.x},${g.y}): on the zone line, stays`); continue; }
					freed.add(g);
					const g2 = grow(from, ok, N);
					freed.delete(g);
					let own9 = 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = g.x + dx, v = g.y + dy; if (u >= 0 && v >= 0 && u < W && v < H && ok(v * W + u) === false && passable(v * W + u)) own9++; }
					const gain = g2.length - size - own9;
					if (process.env.VMAPGEN_CUTTER_TRACE) console.error(`[cutter] L${l} start (${t.x},${t.y}) ground ${size} floor ${floor} stack ${g.type} (${g.x},${g.y}): gain ${gain}`);
					if (gain > bestGain) { bestGain = gain; best = g; bestGround = g2; }
				}
				if (!best) break;
				freed.add(best);
				ground = bestGround; size = ground.length;
			}
			// the day-7 passes (opts.peerOf): a freed stack stands off all the ground it opened, where a move of three tiles down a corridor still
			// cut it (no144x2 s8310)
			if (freed.size && opts && opts.peerOf) for (const c of ground) out.cells.add(c);
			if (freed.size) {
				for (const g of freed) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = g.x + dx, v = g.y + dy; if (u >= 0 && v >= 0 && u < W && v < H && passable(v * W + u)) out.cells.add(v * W + u); }
				// and the ground the start reaches with them gone, which is what chose them: a stack moved only off its own ring was set down a few
				// tiles on along the same road and cut the start off again (panel N no144x2 s8303 with the portal ends placed far apart: the level 5
				// stack freed at (135,126) stood again at (135,123), red walked 97 tiles by day 7 against blue's 1,608; the Opus Reviewer, 2026-10-22).
				// VMAPGEN_CUTTER_GROUND=0 keeps the rings alone
				if (process.env.VMAPGEN_CUTTER_GROUND !== '0') for (const c of ground) out.cells.add(c);
			}
			// the cutters met the floor: done. Short of it (the floor is the zone's share, and the seats' walks are judged against each other), the
			// compact piece below takes the rest as a51178c did (the 144 two-level cases s7402 and s8307 read 2.3 and 2.5 on the cutters alone)
			if (size >= floor || process.env.VMAPGEN_CUTTER_FALLBACK === '0') {
				if (freed.size) { out.starts++; out.scaled = true; }
				continue;
			}
		}
		// the piece of ground that costs the fewest rings: a cell in a ring costs 6, one at the entrance of a mine or dear pile 3, any other 1 (Dijkstra over eight neighbours)
		const dist = new Map(), done = new Set(), blob = [];
		for (const c of from) if (!keepRing[c]) dist.set(c, ring[c] ? 6 : avoid[c] ? 3 : 1);
		while (blob.length < floor) {
			let bc = -1, bd = Infinity;
			for (const [c, d] of dist) if (!done.has(c) && d < bd) { bd = d; bc = c; }
			if (bc < 0) break;
			done.add(bc); blob.push(bc);
			const x = bc % W, y = (bc / W) | 0;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (done.has(m) || !passable(m) || keepRing[m] || (own && zone[m] !== z0)) continue;
				const nd = bd + (ring[m] ? 6 : avoid[m] ? 3 : 1);
				if (!dist.has(m) || nd < dist.get(m)) dist.set(m, nd);
			}
		}
		out.starts++;
		if (floor > limit) out.scaled = true;
		if (blob.length < floor) out.short = true;
		if (blob.length < limit) out.boxed = true;
		if (process.env.VMAPGEN_FLOOR_TRACE) console.error(`[floor] L${l} ${t.options.owner} (${t.x},${t.y}): piece ${blob.length} of floor ${floor}, ${blob.filter(c => ring[c]).length} in rings`);
		for (const c of blob) out.cells.add(c);
	}
	return out;
}

/**
 * No guard's ring (the eight tiles around it, where a hero passing is attacked) covers a town's doorstep, the tiles a
 * hero leaves the town onto. The engine keeps a town's gate clear (TownPlacer places a town before anything else and
 * its entrance joins the free paths); ours had a treasure guard one tile below a start zone's second town, so leaving
 * that town meant a fight (XL seed 1, 2026-10-03, mapsight check "own town"). Such a guard moves to the nearest free
 * tile, within three of where it stood, that still touches something it touched before (the loot it guards) and whose
 * ring touches no town's doorstep. `extra`: more cells no ring may cover (ownTownWays). VMAPGEN_DOORSTEP_GUARDS=0 off.
 * Returns { moved, left }.
 */
function guardsOffDoorsteps(pl, l, W, H, blocked, extra = null, opts = null) {
	const N = W * H, base = l * N, out = { moved: 0, left: 0 };
	const door = new Set(extra || []);
	for (const c of townDoorCells(pl.objects, l, W, H, blocked)) door.add(c);
	if (!door.size) return out;
	const ringHits = (x, y) => {
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && door.has(v * W + u)) return true;
		}
		return false;
	};
	const cover = new Map();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template)
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) cover.set(fy * W + fx, o);
	const guards = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(monster|randomMonster)/.test(o.type) && ringHits(o.x, o.y));
	// A guard moved off a doorstep is not set down where its ring takes a start's fight-free ground (more than its own nine tiles and two):
	// one moved here to (132,139) on blue's road shut blue's start from 912 tiles to 41, and the floor pass could not undo it (tb144x2 seed
	// 7403 on 73afefc, where the cutter's ground joined the doorstep set; the Opus Reviewer, 2026-10-23). VMAPGEN_DOORSTEP_CALM=0 off.
	const calmLoss = process.env.VMAPGEN_DOORSTEP_CALM === '0' ? null : (() => {
		const owned = pl.objects.filter(o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner);
		if (!owned.length) return null;
		const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|monster|randomMonster)/;
		const water = pl.p && pl.p.water;
		const doors = owned.map(t => approachCells(t.template, t.x, t.y, l, W, H, blocked));
		const ground = (g, gx, gy) => {
			const shut = new Uint8Array(N);
			for (const o of pl.objects) {
				if ((o.l || 0) !== l || !o.template || !/^(monster|randomMonster)/.test(o.type)) continue;
				const [mx, my] = o === g ? [gx, gy] : [o.x, o.y];
				if (mx < 0) continue;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = mx + dx, v = my + dy; if (u >= 0 && v >= 0 && u < W && v < H) shut[v * W + u] = 1; }
			}
			const pass = c => !shut[c] && !(water && water[c]) && (!pl.openMask || pl.openMask[c]) && (!(blocked[base + c] & OCCUPIED) || PASS.test((cover.get(c) || {}).type || ''));
			return doors.map(d => {
				const seen = new Uint8Array(N), q = d.filter(pass);
				for (const c of q) seen[c] = 1;
				for (let h = 0; h < q.length && q.length < 6000; h++) {
					const x = q[h] % W, y = (q[h] / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if ((dx || dy) && u >= 0 && v >= 0 && u < W && v < H && !seen[v * W + u] && pass(v * W + u)) { seen[v * W + u] = 1; q.push(v * W + u); } }
				}
				return q.length;
			});
		};
		return (g, x, y) => { const off = ground(g, -9, -9), at = ground(g, x, y); return Math.max(...off.map((n, k) => n - at[k])); };
	})();
	const spread = !!(opts && opts.spread), spacedFirst = process.env.VMAPGEN_DOORSTEP_SPACED !== '0';
	const mons = spread || spacedFirst ? pl.objects.filter(o => (o.l || 0) === l && o.template && /^(monster|randomMonster)/.test(o.type)) : [];
	const avoid = opts && opts.avoid && opts.avoid.size && opts.tier ? opts.avoid : null;
	const avoidHit = (x, y, t) => {
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u < 0 || v < 0 || u >= W || v >= H) continue;
			const top = avoid.get(v * W + u);
			if (top !== undefined && t > top) return true;
		}
		return false;
	};
	// a stack standing on a way in is a way in too (a gold mine whose only free front tile held its guard: moved off, the mine stood open, 72x72 two levels seed 1, (56,48))
	const lootAt = new Set();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|seaChest|flotsam|monster|randomMonster)/.test(o.type))
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) lootAt.add(fy * W + fx);
	const waysWithLoot = o => {
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a)), w = [];
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of allowedDirs(o.template)) {
			const x = vx + dx, y = vy + dy;
			if (x < 0 || y < 0 || x >= W || y >= H) continue;
			const c = y * W + x;
			if (!own.has(c) && (!(blocked[base + c] & OCCUPIED) || lootAt.has(c))) w.push(c);
		}
		return w;
	};
	for (const g of guards) {
		const near = new Set();
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const o = cover.get((g.y + dy) * W + g.x + dx);
			if (o && o !== g && !/^(monster|randomMonster)/.test(o.type)) near.add(o);
		}
		let best = null;
		// the entrance tiles of what it guards that its ring covers now: the tile it moves to covers them too, where one does (a guard moved off a
		// doorstep left a gold mine's door open, 144x144 four players seed 1: MapGen Dev's gold-front, 39 of 766 gold mines on the grid)
		// a way in that holds a pickup counts too: a hero takes it and walks in (the start caps' far-pile round moved a gold mine's guard off the
		// one way it covered, a resource's tile, and the mine stood open: test/gold-front.test.js, 72x72 two levels seed 1, (70,4)). VMAPGEN_KEEP_LOOT_WAY=0 off.
		const keepRing = [];
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template || !o.template.mask || !/^(mine|abandonedMine|randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|creatureGenerator)/.test(o.type)) continue;
			if (Math.max(Math.abs(o.x - g.x), Math.abs(o.y - g.y)) > 6) continue;
			for (const c of (process.env.VMAPGEN_KEEP_LOOT_WAY === '0' ? approachCells(o.template, o.x, o.y, l, W, H, blocked) : waysWithLoot(o)))
				if (Math.max(Math.abs(c % W - g.x), Math.abs(((c / W) | 0) - g.y)) <= 1) keepRing.push(c);
		}
		// a tile still beside what it guarded first and covering its entrances; then beside it; in a corridor with none, any tile clear of the way
		// (the way is the engine's: a town's paths are laid before any guard, and no guard stands on them)
		// A moved stack lands two or more tiles clear of every other stack, the way opts.spread always did (K, 2026-10-31, "still have a lot of
		// monster stacking": on his 180x180 six player map the start floor rounds, which called this without opts.spread, moved seven pile guards off
		// a start's ground onto other stacks, among them an Arch Mage from (11,150) beside a gold mine's guard at (14,149), the stacks in his
		// picture). With opts.keep a stack with no clear tile is stuck, and the caller decides (the floor rounds take away a small pile's guard and
		// keep the rest); a caller without it, which takes away a stack that has no tile, takes a nearer tile first. VMAPGEN_DOORSTEP_SPACED=0 as before.
		for (const spaced of spread || !spacedFirst ? [spread] : opts && opts.keep ? [true] : [true, false]) {
		if (best) break;
		for (const mode of ['ring', 'beside', 'loose']) {
			if (mode === 'ring' && !keepRing.length) continue;
			// with opts.keep, a guard that covers a mine's, a dwelling's or a dear pile's way in and finds no tile still covering it stays where it is: the
			// start caps' far-pile round moved a gold mine's only guard 4 tiles off its way (test/gold-front.test.js, (70,4)). VMAPGEN_KEEP_STAY=0 off.
			if (mode !== 'ring' && keepRing.length && opts && opts.keep && process.env.VMAPGEN_KEEP_STAY !== '0') break;
			const loose = mode === 'loose';
			for (let r = 1; r <= (loose ? 6 : 3) && !best; r++) for (let dy = -r; dy <= r && !best; dy++) for (let dx = -r; dx <= r; dx++) {
				if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
				const x = g.x + dx, y = g.y + dy;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
				const c = y * W + x;
				if (cover.has(c) || (blocked[base + c] & (OCCUPIED | RESERVED)) || pl.zone && pl.zone[c] !== pl.zone[g.y * W + g.x]) continue;
				// never onto a road: the guard moved off a town's way stood on that town's only road (K's XL underground seed 1594927107, (29,98))
				if (pl.roadCells && pl.roadCells.has(c)) continue;
				if (ringHits(x, y)) continue;
				// opts.spread: never within two tiles of another stack (the engine's Coldshadow maps: 0.1% of stacks with another that near; the start caps round
				// crowded 7 of 431 on approach-tiles.test.js's map)
				if (spaced && mons.some(m => m !== g && Math.max(Math.abs(m.x - x), Math.abs(m.y - y)) <= 2)) continue;
				// opts.avoid (cell -> the highest level a ring may cover there, -1 none) with opts.tier: where a moved guard may not land, without moving
				// any more guards (the start caps round moved a sawmill's level 2 guard onto a wood pile 4 tiles from the town, p4_72L1_s2 (65,6))
				if (avoid && avoidHit(x, y, opts.tier(g))) continue;
				if (mode === 'ring' && !keepRing.every(k => Math.max(Math.abs(k % W - x), Math.abs(((k / W) | 0) - y)) <= 1)) continue;
				if (calmLoss && calmLoss(g, x, y) > 11) continue;
				let keeps = loose || !near.size;
				for (let ddy = -1; ddy <= 1 && !keeps; ddy++) for (let ddx = -1; ddx <= 1; ddx++) if (near.has(cover.get((y + ddy) * W + x + ddx))) { keeps = true; break; }
				if (!keeps) continue;
				best = [x, y];
				if (!spaced && spacedFirst && mons.some(m => m !== g && Math.max(Math.abs(m.x - x), Math.abs(m.y - y)) <= 2)) { out.crowded = (out.crowded || 0) + 1; if (process.env.VMAPGEN_SRC_TRACE) console.error(`[doorstep] L${l} ${g.type} (${g.x},${g.y}) to (${x},${y}) crowded, mode ${mode}, keepRing ${keepRing.length}, near ${near.size}`); }
				break;
			}
			if (best) break;
		}
		}
		// nowhere clear of the way within six tiles: the guard goes, as the engine never posts one there
		if (!best && process.env.VMAPGEN_WATCH) { const [wx, wy] = process.env.VMAPGEN_WATCH.split(',').map(Number); if (Math.abs(g.x - wx) <= 4 && Math.abs(g.y - wy) <= 4) console.error(`[watch] guard ${g.type} (${g.x},${g.y}) REMOVED`); }
		if (!best && opts && opts.keep) { out.left++; (out.stuck = out.stuck || []).push({ g, near: [...near] }); continue; }
		if (!best) { pl.objects.splice(pl.objects.indexOf(g), 1); cover.delete(g.y * W + g.x); blocked[base + g.y * W + g.x] &= ~OCCUPIED; out.removed = (out.removed || 0) + 1; continue; }
		if (process.env.VMAPGEN_WATCH) { const [wx, wy] = process.env.VMAPGEN_WATCH.split(',').map(Number); if (Math.abs(g.x - wx) <= 4 && Math.abs(g.y - wy) <= 4) console.error(`[watch] guard ${g.type} (${g.x},${g.y}) moved to ${best} keepRing ${keepRing.map(c => (c % W) + ',' + ((c / W) | 0)).join(' ')}`); }
		const old = g.y * W + g.x;
		cover.delete(old);
		blocked[base + old] &= ~OCCUPIED;
		g.x = best[0]; g.y = best[1];
		if (g.instanceName) g.instanceName = `${g.type}_${g.x}_${g.y}_${l}`;
		cover.set(g.y * W + g.x, g);
		blocked[base + g.y * W + g.x] |= OCCUPIED;
		out.moved++;
	}
	return out;
}

/**
 * The cells of the shortest ways from each start town to the other towns of its own zone (over open ground and pickups, never another object, off
 * the tiles mines and dear piles are entered from where it can): the ways the guards must keep their rings off, so a start walks to its zone's
 * other towns without a fight (mapsight check "own town"). Replaces the rule "no guard on or beside a road in a start's zone" (e2a1525), which left a
 * Pandora's box beside a start's road with no guard at all (the Opus Reviewer, M8: 36x36 eight players, (18,21)). Returns a Set of cells.
 */
function startWayCells(pl, l, W, H, blocked) {
	const out = new Set(), zone = pl.zone, N = W * H, base = l * N;
	if (!zone) return out;
	const isTown = o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type);
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	const owned = pl.objects.filter(o => isTown(o) && o.options && o.options.owner);
	if (!owned.length) return out;
	const wall = new Uint8Array(N), held = new Set(), avoid = new Uint8Array(N);
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template) continue;
		const pass = PASS.test(o.type);
		for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) { if (pass) held.add(fy * W + fx); else wall[fy * W + fx] = 1; }
		if (o.template.mask && /^(mine|abandonedMine|randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|creatureGenerator)/.test(o.type))
			for (const c of approachCells(o.template, o.x, o.y, l, W, H, blocked)) avoid[c] = 1;
	}
	for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !wall[c] && !held.has(c)) wall[c] = 1;
	for (const t of owned) {
		const from = [...townDoorCells(pl.objects, l, W, H, blocked, t)];
		if (!from.length) continue;
		const z = zone[from[0]];
		for (const other of pl.objects.filter(o => isTown(o) && o !== t && zone[o.y * W + o.x] === z)) {
			const goal = townDoorCells(pl.objects, l, W, H, blocked, other);
			if (!goal.size) continue;
			let prev = null, hit = -1;
			for (const keepOff of [true, false]) {
				prev = new Int32Array(N).fill(-2);
				const q = [];
				for (const c of from) if (!wall[c]) { prev[c] = -1; q.push(c); }
				hit = -1;
				for (let h = 0; h < q.length && hit < 0; h++) {
					const c = q[h];
					if (goal.has(c)) { hit = c; break; }
					const x = c % W, y = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy;
						if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
						const m = v * W + u;
						if (prev[m] !== -2 || wall[m] || zone[m] !== z) continue;
						if (keepOff && avoid[m] && !goal.has(m)) continue;
						prev[m] = c; q.push(m);
					}
				}
				if (hit >= 0) break;
			}
			for (let k = hit; k >= 0; k = prev[k]) out.add(k);
		}
	}
	// the ground a start walks on with no fight (the gate's floor): kept ring-free from the first guard pass on (MapGen Dev, 2026-10-14)
	if (process.env.VMAPGEN_START_WALK !== '0') for (const c of startGroundCells(pl, l, W, H, blocked, { always: true }).cells) out.add(c);
	return out;
}

/**
 * A start walks to every other town of its own zone without a fight (mapsight check "own town"). freeStartMines opens
 * such ways through scenery before the fill's last passes; a treasure guard can still stand beside the only corridor
 * (XL seed 1, 2026-10-03: 94 Brutes beside the one underground road between red's two towns), and the loot swap moves
 * guards after it. Here, where the start's guard-free walk does not reach the town, the shortest way that ignores guards
 * is found and the guards whose rings cover it are moved aside (guardsOffDoorsteps). Returns { moved, left }.
 */
function ownTownWays(pl, l, W, H, blocked) {
	const out = { moved: 0, left: 0 }, zone = pl.zone, N = W * H, base = l * N;
	if (!zone) return out;
	const isTown = o => (o.l || 0) === l && o.template && /^(town|randomTown)$/.test(o.type);
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	for (const t of pl.objects.filter(o => isTown(o) && o.options && o.options.owner)) {
		const from = [...townDoorCells(pl.objects, l, W, H, blocked, t)];
		if (!from.length) continue;
		const z = zone[from[0]];
		for (const other of pl.objects.filter(o => isTown(o) && o !== t && zone[o.y * W + o.x] === z)) {
			const goal = townDoorCells(pl.objects, l, W, H, blocked, other);
			const walk = startWalk(pl, l, W, H, blocked, t);
			if (!goal.size || !walk || [...goal].some(c => walk.cost[c] === 0)) continue;
			// the shortest way past guards: open ground and pickups, never another object
			const wall = new Uint8Array(N);
			for (const o of pl.objects) if ((o.l || 0) === l && o.template && !PASS.test(o.type))
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) wall[fy * W + fx] = 1;
			// rock and water: blocked with no object on it (pickups and guards keep their OCCUPIED flag too: those pass)
			const held = new Set();
			for (const o of pl.objects) if ((o.l || 0) === l && o.template && PASS.test(o.type))
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) held.add(fy * W + fx);
			for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !wall[c] && !held.has(c)) wall[c] = 1;
			// the way keeps off the tiles a mine, a dear pile or a dwelling is entered from, where it can: a guard stands there, and moving it
			// left a gold mine's door open (144x144 four players seed 1, MapGen Dev's gold-front); the way that ignores them is the second try
			const avoid = new Uint8Array(N);
			for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(mine|abandonedMine|randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|creatureGenerator)/.test(o.type))
				for (const c of approachCells(o.template, o.x, o.y, l, W, H, blocked)) avoid[c] = 1;
			let prev = null, hit = -1;
			for (const keepOff of [true, false]) {
				prev = new Int32Array(N).fill(-2);
				const q = [];
				for (const c of from) if (!wall[c]) { prev[c] = -1; q.push(c); }
				hit = -1;
				for (let h = 0; h < q.length && hit < 0; h++) {
					const c = q[h];
					if (goal.has(c)) { hit = c; break; }
					const x = c % W, y = (c / W) | 0;
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy;
						if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
						const m = v * W + u;
						if (prev[m] !== -2 || wall[m] || zone[m] !== z) continue;
						if (keepOff && avoid[m] && !goal.has(m)) continue;
						prev[m] = c; q.push(m);
					}
				}
				if (hit >= 0) break;
			}
			if (hit < 0) { out.left++; continue; }
			const path = new Set();
			for (let k = hit; k >= 0; k = prev[k]) path.add(k);
			const r = guardsOffDoorsteps(pl, l, W, H, blocked, path);
			out.moved += r.moved;
			out.left += r.left;
			out.removed = (out.removed || 0) + (r.removed || 0);
		}
	}
	return out;
}

/**
 * No cave floor one tile wide underground, and no floor meeting floor at a corner only: the terrain table has no picture for a floor tile with
 * rock on two opposite sides, nor for two floor tiles touching at a corner with rock on both tiles between, so such tiles drew as flat squares
 * (K, 2026-10-18, his large open maps: "single-with underground branches, which i'm pretty sure are impassible", the diagonal chequerboard
 * strips, "two lava tiles with absolutely no border"; seed 440782210 level 1: 82 such tiles, from the carve's squeezes and spurs and from the
 * zone joins' one-tile tunnels). The rock beside it becomes floor: walkable where every walkable tile round it lies in one piece already, so
 * the passage widens and nothing new joins (a stack in the corridor splits it in two pieces, so no way round a guard opens), and under a
 * one-tile obstacle of its zone otherwise, so nothing about where a hero walks changes. With a template's zones the tile must be the
 * corridor's own zone and touch no other zone's floor. VMAPGEN_THIN_FLOOR=0 off. Returns { widened, covered, left }.
 */
function thinFloorWiden(pl, l, W, H, blocked, rng) {
	const out = { widened: 0, covered: 0, left: 0 };
	const open = pl.openMask;
	if (!open || !pl.zone) return out;
	const N = W * H, base = l * N, byZone = !!pl.zoneMeta;
	const { zoneTemplates, sizeGroups } = require('./retile');
	const singles = new Map();
	const single = z => {
		if (!singles.has(z)) {
			const g = pl.biomeTerrain ? sizeGroups(zoneTemplates(pl.biomeTerrain[z], rng), true).find(([size]) => size === 1) : null;
			singles.set(z, g ? g[1] : []);
		}
		return singles.get(z);
	};
	const walk = c => open[c] && !(blocked[base + c] & OCCUPIED);
	// rock an object stands on: a lake or a crater keeps all its tiles when a part of them is turned to rock (emptyrock.js). Such a tile becomes floor and stays taken: opened as bare rock it lost its mark, and the starts'
	// evening laid a chest into the pocket behind the lake, where no hero comes (72x72 two levels, seed 2054186282, (51,33); found 2026-12-24)
	const stood = new Set();
	for (const o of pl.objects) if ((o.l || 0) === l && o.template && o.template.mask) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) stood.add(fy * W + fx);
	for (let round = 0; round < 6; round++) {
		// walkable pieces, 8-way
		const piece = new Int32Array(N).fill(-1);
		for (let c0 = 0, id = 0; c0 < N; c0++) {
			if (!walk(c0) || piece[c0] >= 0) continue;
			const q = [c0]; piece[c0] = id;
			while (q.length) {
				const c = q.pop(), x = c % W, y = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const nx = x + dx, ny = y + dy, n = ny * W + nx;
					if (nx < 0 || ny < 0 || nx >= W || ny >= H || piece[n] >= 0 || !walk(n)) continue;
					piece[n] = id; q.push(n);
				}
			}
			id++;
		}
		const want = new Map();   // rock tile -> the corridor tile's zone
		const pick = (z, ...cands) => {
			for (const k of cands) {
				const x = k % W, y = (k / W) | 0;
				if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || open[k]) continue;
				if (byZone && pl.zone[k] !== z) continue;
				let other = false;
				if (byZone) for (let dy = -1; dy <= 1 && !other; dy++) for (let dx = -1; dx <= 1; dx++) { const n = k + dy * W + dx; if (open[n] && pl.zone[n] !== z) { other = true; break; } }
				if (other) continue;
				if (!want.has(k)) want.set(k, z);
				return true;
			}
			return false;
		};
		let stuck = 0;
		for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
			const c = y * W + x;
			if (!open[c]) continue;
			const z = pl.zone[c];
			if (!open[c - 1] && !open[c + 1] && !pick(z, c + 1, c - 1)) stuck++;
			if (!open[c - W] && !open[c + W] && !pick(z, c + W, c - W)) stuck++;
			for (const [dx, dy] of [[1, 1], [-1, 1]]) {
				const d = c + dy * W + dx, a = c + dx, b = c + dy * W;
				if (open[d] && !open[a] && !open[b] && !pick(z, a, b)) stuck++;
			}
		}
		out.left = stuck;
		if (!want.size) break;
		for (const [k, z] of want) {
			const x = k % W, y = (k / W) | 0;
			if (stood.has(k)) { open[k] = 1; blocked[base + k] |= OCCUPIED; out.covered++; continue; }
			let one = -1, safe = true;
			for (let dy = -1; dy <= 1 && safe; dy++) for (let dx = -1; dx <= 1; dx++) {
				const n = k + dy * W + dx;
				if (!walk(n)) continue;
				if (one < 0) one = piece[n]; else if (piece[n] !== one) { safe = false; break; }
			}
			if (safe && one >= 0) {
				open[k] = 1; blocked[base + k] &= ~OCCUPIED; piece[k] = one; out.widened++;
				continue;
			}
			const temps = z >= 0 ? single(z) : [];
			const e = temps.length ? temps[(rng() * temps.length) | 0] : null;
			const ax = e ? x - e.offs[0][0] : -1, ay = e ? y - e.offs[0][1] : -1;
			if (!e || ax < 0 || ay < 0 || ax >= W || ay >= H) { out.left++; continue; }
			open[k] = 1; blocked[base + k] |= OCCUPIED;
			pl.objects.push(objectEntry(e.type, ax, ay, l, { animation: e.animation, mask: e.mask }, e.subtype || 'object'));
			out.covered++;
		}
	}
	return out;
}

/**
 * No rock one tile wide underground. The game draws rock's edge art on the floor around it, and rock in no 2x2 block
 * has no art that fits: K saw "two black missing texture looking squares which are in the underground layer and
 * labelled 'Rock'" (2026-10-03). The engine's Coldshadow maps have none (tools/geometry/rockspecks.js); ours had 7 to 14
 * a map, his open random map 29. Such a tile becomes cave floor under a one-tile obstacle from its zone's own sets, so
 * nothing about where a hero walks changes; repeated while new thin tiles appear (at most 4 rounds).
 * VMAPGEN_THIN_ROCK=0 off. Returns { turned, left }.
 */
/**
 * Free ground no object, road or shore touches, shut in by scenery: no hero can use it and most cannot reach it. The engine's
 * obstacle placer fills every tile off its paths, and its Coldshadow maps (K's mods, 144 and 252, 26 maps) have no such pocket
 * of ten tiles or more; ours had 25 in the 80-map grid, up to 205 tiles (K, 2026-10-04, on an area
 * nobody could get into). Each pocket of six tiles or more is filled with its zone's own obstacle sets, the largest that fit first.
 * Returns { pockets, tiles, left }.
 */
function fillEmptyPockets(pl, l, W, H, blocked, rng) {
	const out = { pockets: 0, tiles: 0, left: 0 };
	if (!pl.zone || !pl.biomeTerrain) return out;
	const N = W * H, base = l * N, open = pl.openMask, water = pl.p && pl.p.water, roads = pl.roadCells || new Set();
	const free = c => !(blocked[base + c] & OCCUPIED) && (!open || open[c]) && !(water && water[c]);
	const used = new Uint8Array(N);
	for (const o of pl.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < W && y < H) used[y * W + x] = 1; }
		if (/^(monster|randomMonster)/.test(o.type) || REMOVABLE_TYPES.has(o.type))
			for (const [bx, by] of blockingCells(o.template, o.x, o.y)) if (bx >= 0 && by >= 0 && bx < W && by < H) used[by * W + bx] = 1;
	}
	const { zoneTemplates, sizeGroups } = require('./retile');
	const groups = new Map();
	const groupsOf = z => { if (!groups.has(z)) groups.set(z, sizeGroups(zoneTemplates(pl.biomeTerrain[z], rng), true)); return groups.get(z); };
	const seen = new Uint8Array(N);
	for (let c0 = 0; c0 < N; c0++) {
		if (seen[c0] || !free(c0)) continue;
		const cells = [c0]; seen[c0] = 1;
		let bad = false;
		for (let h = 0; h < cells.length; h++) {
			const c = cells[h], x = c % W, y = (c / W) | 0;
			if (used[c] || roads.has(c)) bad = true;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H) continue;
				const k = v * W + u;
				if (water && water[k]) bad = true;
				if (!seen[k] && free(k)) { seen[k] = 1; cells.push(k); }
			}
		}
		if (bad || cells.length < 6) continue;
		const left = new Set(cells);
		const z = pl.zone[c0];
		const gs = z >= 0 ? groupsOf(z) : [];
		for (const [, temps] of gs) {
			for (const c of [...left]) {
				if (!left.has(c)) continue;
				for (let t = 0; t < 4; t++) {
					const e = temps[(rng() * temps.length) | 0];
					const [odx, ody] = e.offs[0];
					const ax = c % W - odx, ay = ((c / W) | 0) - ody;
					if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
					const fp = e.offs.map(([dx, dy]) => (ay + dy) * W + ax + dx);
					if (!e.offs.every(([dx, dy]) => ax + dx >= 0 && ay + dy >= 0 && ax + dx < W && ay + dy < H) || !fp.every(k => left.has(k))) continue;
					pl.objects.push(objectEntry(e.type, ax, ay, l, { animation: e.animation, mask: e.mask }, e.subtype || 'object'));
					for (const k of fp) { left.delete(k); blocked[base + k] |= OCCUPIED; }
					break;
				}
			}
		}
		out.pockets++;
		out.tiles += cells.length - left.size;
		out.left += left.size;
	}
	return out;
}

function thinRockToFloor(pl, l, W, H, rng) {
	const out = { turned: 0, left: 0 };
	const open = pl.openMask;
	if (!open || !pl.zone || !pl.biomeTerrain) return out;
	const { zoneTemplates, sizeGroups } = require('./retile');
	const singles = new Map();
	const single = z => {
		if (!singles.has(z)) {
			const g = sizeGroups(zoneTemplates(pl.biomeTerrain[z], rng), true).find(([size]) => size === 1);
			singles.set(z, g ? g[1] : []);
		}
		return singles.get(z);
	};
	const rock = (x, y) => x < 0 || y < 0 || x >= W || y >= H || !open[y * W + x];
	for (let round = 0; round < 4; round++) {
		const thin = [];
		for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
			if (!rock(x, y)) continue;
			let inBlock = false;
			for (const [ox, oy] of [[0, 0], [-1, 0], [0, -1], [-1, -1]])
				if (rock(x + ox, y + oy) && rock(x + ox + 1, y + oy) && rock(x + ox, y + oy + 1) && rock(x + ox + 1, y + oy + 1)) { inBlock = true; break; }
			if (!inBlock) thin.push([x, y]);
		}
		// a pile's pocket rock (content.js sealRock), which the cave fit was not let open: where no rock art fits round it,
		// it becomes floor under an obstacle the same way, and the pocket stays closed
		if (open.sealed && pl.p && pl.p.caveChecker) {
			const rk = Uint8Array.from(open, v => (v ? 0 : 1));
			const bad = pl.p.caveChecker.full(rk, W, H);
			const seen = new Set(thin.map(([x, y]) => y * W + x));
			for (let c = 0; c < W * H; c++) {
				if (!bad[c]) continue;
				const x0 = c % W, y0 = (c / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const x = x0 + dx, y = y0 + dy, k = y * W + x;
					if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || open[k] || !open.sealed[k] || seen.has(k)) continue;
					seen.add(k); thin.push([x, y]);
				}
			}
		}
		if (!thin.length) break;
		out.left = 0;
		for (const [x, y] of thin) {
			const c = y * W + x, z = pl.zone[c];
			const temps = z >= 0 ? single(z) : [];
			if (!temps.length) { out.left++; continue; }
			const e = temps[(rng() * temps.length) | 0];
			const [odx, ody] = e.offs[0];
			const ax = x - odx, ay = y - ody;
			if (ax < 0 || ay < 0 || ax >= W || ay >= H) { out.left++; continue; }
			open[c] = 1;
			pl.objects.push(objectEntry(e.type, ax, ay, l, { animation: e.animation, mask: e.mask }, e.subtype || 'object'));
			out.turned++;
		}
	}
	return out;
}

/**
 * A level plan's zone per tile as the template's zone ids (-1 where no zone): the final plan renumbers zones per level,
 * so a layout is checked against the map it became through this (MapGen Dev, 2026-10-03). A finished map carries the
 * same in its sidecar: VMAP.zones.json, levels[l].zone (indexes) with levels[l].templateIds.
 */
function templateZoneArray(plan) {
	const ids = (plan.zoneMeta || []).map(m => (m && m.spec ? m.spec.id : -1));
	return Int32Array.from(plan.zone || [], z => (z >= 0 && ids[z] !== undefined ? ids[z] : -1));
}

/**
 * On a one-level map, the zones a template forces underground keep together as a cluster at the map's centre, and a
 * zone (not a start) linked to two or more of them takes the centre itself. K, 2026-10-03: "coldshadows template should
 * be bent to whatever the user requests"; the lead's reading for this template: the dragon caches underground when
 * there is an underground, a central surface cluster when there is not. The rule is by role (forcedLevel underground,
 * and the hub they share), never by zone number: Coldshadow's junctions 17-20 ring its centre zone 21. Pinned seeds
 * (biomes.js layoutZoneSeeds), area shares kept by the balancing and evenZoneAreas. VMAPGEN_SURFACE_CLUSTER=0 off.
 * Returns an anchor per zone (or null), or null when the template forces nothing underground.
 */
function surfaceCluster(tplZones, tplConns, W, H, levelIndex, forcedIds, playerStarts = null) {
	if (process.env.VMAPGEN_SURFACE_CLUSTER === '0') return null;
	// a one-level plan clears forcedLevel on its zones, so the template's own list says which were forced
	const under = tplZones.map(z => z.forcedLevel === 'underground' || (forcedIds && forcedIds.has(z.id)));
	const k = under.filter(Boolean).length;
	if (k < 2) return null;
	const linked = tplZones.map(() => 0);
	for (const c of tplConns) {
		const a = c.aRef, b = c.bRef;
		if (!a || !b || a.l !== levelIndex || b.l !== levelIndex) continue;
		if (under[a.i] && !under[b.i]) linked[b.i]++;
		if (under[b.i] && !under[a.i]) linked[a.i]++;
	}
	const isStart = z => z.type === 'playerStart' || z.type === 'cpuStart';
	let hub = -1;
	tplZones.forEach((z, i) => { if (!under[i] && !isStart(z) && linked[i] >= 2 && (hub < 0 || linked[i] > linked[hub])) hub = i; });
	// the ring leaves the hub room for its share: twice the radius of a disc of the hub's tiles (the layout's size^0.8
	// shares). At a fixed 0.18 of the map the hub of a one-level 144 got about 340 tiles of its 1000 and grew arms and a
	// tail to the map edge.
	const wt = z => Math.max(1, z.size || 10) ** 0.8, total = tplZones.reduce((m, z) => m + wt(z), 0);
	const hubR = hub >= 0 ? Math.sqrt((wt(tplZones[hub]) / total) * W * H / Math.PI) : 0;
	const cx = W / 2, cy = H / 2, r = Math.min(0.35 * Math.min(W, H), Math.max(0.18 * Math.min(W, H), 2 * hubR));
	const out = tplZones.map(() => null);
	const slots = [];
	for (let t = 0; t < k; t++) { const a = Math.PI / 4 + (t * 2 * Math.PI) / k; slots.push({ x: Math.round(cx + r * Math.cos(a)), y: Math.round(cy + r * Math.sin(a)) }); }
	// S634 (K, 2026-11-29, 200x200 six-player Coldshadow, seed 829015609: "purple has to go all the way through these mid-biomes to my base biome
	// and past it to get to the mid ... locked out of dragon and high-tier biomes by another player's front door"): the ring's slots went to the
	// junctions in zone order, whoever sat where, so a junction served by two starts on the left of the map stood at the bottom right and the
	// one for the right-hand starts at the bottom left. Seven of 22 links had no shared border and each start's way to the middle was a guarded
	// monolith. Each junction now takes the slot nearest the seated starts it serves (the starts of the zones linked to it, two steps over zones
	// that are neither forced underground nor the hub); the zone order stays where that costs no more. Always on.
	const underAt = [];
	tplZones.forEach((z, i) => { if (under[i]) underAt.push(i); });
	let order = underAt.map((_, t) => t);
	if (playerStarts && playerStarts.length && k <= 6) {
		const isStartZ = z => z.type === 'playerStart' || z.type === 'cpuStart';
		const nb = tplZones.map(() => new Set());
		for (const c of tplConns) {
			if (!c.aRef || !c.bRef || c.aRef.l !== levelIndex || c.bRef.l !== levelIndex) continue;
			nb[c.aRef.i].add(c.bRef.i); nb[c.bRef.i].add(c.aRef.i);
		}
		const startsOf = u => {
			const got = [], seen = new Set([u]);
			let frontier = [u];
			for (let depth = 0; depth < 2; depth++) {
				const next = [];
				for (const f of frontier) for (const n of nb[f]) {
					if (seen.has(n) || under[n] || n === hub) continue;
					seen.add(n);
					if (isStartZ(tplZones[n])) { const st = tplZones[n].owner && startOfOwner(playerStarts, tplZones[n].owner); if (st) got.push(st); }
					else next.push(n);
				}
				frontier = next;
			}
			return got;
		};
		const serves = underAt.map(startsOf);
		const cost = (u, t) => serves[u].reduce((s, st) => s + Math.hypot(slots[t].x - st.x, slots[t].y - st.y), 0);
		let bestCost = underAt.reduce((s, _, u) => s + cost(u, u), 0), bestOrder = order.slice();
		const used = new Array(k).fill(false), cur = [];
		const walk = (u, acc) => {
			if (acc >= bestCost - 1e-6) return;
			if (u === k) { bestCost = acc; bestOrder = cur.slice(); return; }
			for (let t = 0; t < k; t++) if (!used[t]) { used[t] = true; cur.push(t); walk(u + 1, acc + cost(u, t)); cur.pop(); used[t] = false; }
		};
		walk(0, 0);
		if (bestOrder.some((t, u) => t !== u)) {
			order = bestOrder;
			console.error(`[gen] level ${levelIndex}: the dragon ring turned to the starts it serves: zones ${underAt.map((i, u) => `${tplZones[i].id} to slot ${order[u] + 1}`).join(', ')}`);
		}
	}
	underAt.forEach((i, u) => { out[i] = { x: slots[order[u]].x, y: slots[order[u]].y, pin: true }; });
	if (hub >= 0) out[hub] = { x: Math.round(cx), y: Math.round(cy), pin: true };
	return out;
}

/**
 * Zones with no land get a patch of it: the land tile nearest the zone's seed whose zone is furthest over its share,
 * and that zone's tiles within 2 of it (the giver keeps the rest). A zone of 0 tiles has no border for evenZoneAreas to
 * grow; with islands laid before the zones, a one-level islands Coldshadow lost 2 or 3 zones on every candidate layout
 * (seeds 7204, 7206; MapGen Dev, 2026-10-03), and their links, towns and content with them. Returns the zones revived.
 */
function reviveZones(zone, seeds, W, H, water, share) {
	const N = W * H, n = seeds.length;
	const land = c => zone[c] >= 0 && !(water && water[c]);
	const area = new Array(n).fill(0);
	let total = 0;
	for (let c = 0; c < N; c++) if (land(c)) { area[zone[c]]++; total++; }
	const seedAt = new Set(seeds.map(q => q.y * W + q.x));
	let revived = 0;
	for (let i = 0; i < n; i++) {
		if (area[i] > 0) continue;
		let best = -1, bs = -Infinity;
		for (let c = 0; c < N; c++) {
			if (!land(c) || seedAt.has(c)) continue;
			const g = zone[c];
			if (area[g] < 30) continue;
			const ratio = area[g] / Math.max(1, share[g] * total);
			const d = Math.hypot(c % W - seeds[i].x, ((c / W) | 0) - seeds[i].y);
			const sc = ratio * 10 - d;
			if (sc > bs) { bs = sc; best = c; }
		}
		if (best < 0) continue;
		const g = zone[best], bx = best % W, by = (best / W) | 0;
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
			const x = bx + dx, y = by + dy;
			if (x < 0 || y < 0 || x >= W || y >= H) continue;
			const c = y * W + x;
			if (zone[c] === g && land(c) && !seedAt.has(c)) { zone[c] = i; area[i]++; area[g]--; }
		}
		seeds[i].x = bx; seeds[i].y = by;
		revived++;
	}
	return revived;
}

/**
 * Every way into a zone (its doorway tiles, the ways in to its gates and monoliths, its town gates) lies in the same
 * piece of the zone as the rest of them. The underground carve once left zone 18's side of the 12-18 doorway a 6-tile
 * pocket behind 4 tiles of cave rock; the sweep found zone 12 unreachable, dropped its gate to zone 4, and emptied both
 * zones (two levels, two players, seed 3, 2026-10-03; medium one level the same family). Here the zone's pieces are found
 * (open ground, pickups and guards walk), the piece holding most ways in is the main one, and each other piece holding a
 * way in is joined to it along the cheapest path inside the zone: cave rock is carved (the open mask opens there) and
 * scenery cleared, whole pieces, at one each; no other object is crossed. VMAPGEN_JOIN_WAYS=0 off.
 * Returns { joined, rock, cleared, left }.
 */
function joinZoneWaysIn(pl, l, W, H, blocked, opts = {}) {
	const N = W * H, base = l * N, zone = pl.zone, open = pl.openMask;
	const out = { joined: 0, rock: 0, cleared: 0, left: 0 };
	if (!zone) return out;
	const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
	const isScen = o => (DECOR_TYPES_SET.has(o.type) || (o.template && require('./decor').isTerrainDecorAnimation(o.template.animation))) && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2));
	const water = l === 0 && pl.p && pl.p.waterMask;
	const D8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
	// a scenery piece on a zone line, but for a doorway's own tiles, is the wall: it goes whole when cleared, and took a
	// wall's flowers out between zones 9 and 19 (K's line, 72x72 seed 3, 2026-10-04). VMAPGEN_JOIN_WALL=0 off.
	const holes = new Set();
	for (const o of pl.openings || []) for (const c of o.hole || []) holes.add(c);
	const onLine = c => {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== zone[c]) return true;
		}
		return false;
	};
	// true when every other zone beside c is one the template links to z by a doorway
	const linked = new Set();
	for (const o of pl.openings || []) if (o.kind !== 'portal') { linked.add(o.a * 100000 + o.b); linked.add(o.b * 100000 + o.a); }
	const onLinkedLineOnly = (c, z) => {
		const x = c % W, y = (c / W) | 0;
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			const u = x + dx, v = y + dy;
			if (u < 0 || v < 0 || u >= W || v >= H) continue;
			const n = zone[v * W + u];
			if (n >= 0 && n !== z && !linked.has(z * 100000 + n)) return false;
		}
		return true;
	};
	// only as the first choice: a join no way round the wall reaches clears it after all, since a zone left unjoined is
	// swept empty (4 players 72x72 seed 2: zones 5 and 13 lost 32 objects with the wall rule strict, 2026-10-04)
	let strict = true;
	const wallPiece = o => strict && process.env.VMAPGEN_JOIN_WALL !== '0' && blockingCells(o.template, o.x, o.y)
		.some(([fx, fy]) => fx >= 0 && fy >= 0 && fx < W && fy < H && !holes.has(fy * W + fx) && onLine(fy * W + fx));
	const build = () => {
		const scenAt = new Map(), wall = new Uint8Array(N), held = new Uint8Array(N);
		for (const o of pl.objects) {
			if ((o.l || 0) !== l || !o.template) continue;
			const sc = isScen(o) && !wallPiece(o), pass = PASS.test(o.type);
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
				if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
				const c = fy * W + fx;
				held[c] = 1;
				if (sc) { if (!wall[c]) scenAt.set(c, o); } else if (!pass) { wall[c] = 1; scenAt.delete(c); }
			}
		}
		const rock = c => !!(open && !open[c]);
		for (let c = 0; c < N; c++) if ((blocked[base + c] & OCCUPIED) && !held[c] && !rock(c)) wall[c] = 1;
		if (water) for (let c = 0; c < N; c++) if (water[c]) wall[c] = 1;
		return { scenAt, wall, rock };
	};
	const waysOf = () => {
		const ways = new Map();
		const add = c => { if (c >= 0 && c < N && zone[c] >= 0) { if (!ways.has(zone[c])) ways.set(zone[c], new Set()); ways.get(zone[c]).add(c); } };
		for (const o of pl.openings || []) for (const c of o.hole || []) {
			add(c);
			// and the tile across the zone line from it: a hole can keep one zone's side only (the 14-19 doorway on two-level
			// seed 6, 2026-10-04: zone 19's side was a 4-tile pocket nothing counted, and zones 14 and 6 behind it emptied)
			if (process.env.VMAPGEN_JOIN_ACROSS === '0') continue;
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of D8.slice(0, 4)) {
				const u = x + dx, v = y + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const m = v * W + u;
				if (zone[m] >= 0 && zone[m] !== zone[c] && (zone[m] === o.a || zone[m] === o.b)) add(m);
			}
		}
		for (const o of pl.objects) if ((o.l || 0) === l && o.template && (/^(town|randomTown)$/.test(o.type) || /^monolith|^subterraneanGate/.test(o.type))) {
			for (const c of approachCells(o.template, o.x, o.y, l, W, H, blocked)) add(c);
		}
		return ways;
	};
	for (let round = 0; round < 40; round++) {
		const { scenAt, wall, rock } = build();
		const walk = c => !wall[c] && !scenAt.has(c) && !rock(c);
		const comp = new Int32Array(N).fill(-1);
		let nComp = 0;
		for (let c = 0; c < N; c++) {
			if (comp[c] >= 0 || zone[c] < 0 || !walk(c)) continue;
			const id = nComp++, q = [c];
			comp[c] = id;
			while (q.length) {
				const k = q.pop(), x = k % W, y = (k / W) | 0;
				for (const [dx, dy] of D8) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u;
					if (comp[m] >= 0 || zone[m] !== zone[c] || !walk(m)) continue;
					comp[m] = id; q.push(m);
				}
			}
		}
		if (process.env.VMAPGEN_JOIN_TRACE && round === 0) for (const o of pl.openings || []) console.error(`[join] L${l} opening ${o.kind} ${o.a}-${o.b} hole ${(o.hole || []).map(c => `${c % W},${(c / W) | 0}:${comp[c]}${walk(c) ? '' : 'X'}`).join(' ')}`);
		if (process.env.VMAPGEN_JOIN_TRACE && round === 0) { const ids = (pl.zoneMeta || []).map(m => (m && m.spec ? m.spec.id : '?')); for (const [z, set] of waysOf()) { const cs = new Map(); for (const c of set) cs.set(comp[c], (cs.get(comp[c]) || 0) + 1); console.error(`[join] L${l} zone ${ids[z] ?? z}: ways ${set.size} in pieces ${JSON.stringify([...cs])}; openings ${(pl.openings || []).length}`); } }
		let did = false;
		// the zone's largest piece counts as a way in too: a zone whose only way in is a doorway opening on a small pocket
		// had its town's gate in the body to join it; with the town gone (keptNeutralTowns) the body was never joined
		// and swept empty (3 players, 72x72 two levels, seed 4, 2026-10-04). VMAPGEN_JOIN_BODY=0 off.
		const ways = waysOf();
		if (process.env.VMAPGEN_JOIN_BODY !== '0') {
			const size = new Map(), at = new Map();
			for (let c = 0; c < N; c++) if (comp[c] >= 0) { size.set(comp[c], (size.get(comp[c]) || 0) + 1); if (!at.has(comp[c])) at.set(comp[c], c); }
			const best = new Map();
			for (const [k, n] of size) { const z = zone[at.get(k)]; if (!best.has(z) || n > size.get(best.get(z))) best.set(z, k); }
			for (const [z, k] of best) if (ways.has(z) && size.get(k) >= 20) ways.get(z).add(at.get(k));
			// and so does every other piece of 40 tiles or more: a long thin zone cut in two kept its far half apart from
			// its ways in (4 players, 72x72 one level, seed 2: zone 7, 87 and 53 tiles; mapsight split zones). Only with the
			// body rule on; VMAPGEN_JOIN_PIECES=0 off.
			if (process.env.VMAPGEN_JOIN_PIECES !== '0')
				for (const [k, n] of size) { const z = zone[at.get(k)]; if (n >= 40 && ways.has(z)) ways.get(z).add(at.get(k)); }
		}
		for (const [z, set] of ways) {
			// a way in that is not walkable itself (a doorway tile under a held flag) counts through the pieces it touches
			// and one that touches no walkable tile of its zone at all (the doorway into zone 19 on two-level seed 6, shut in
			// a 4-tile pocket by a mod decor piece, 2026-10-04: zones 14 and 6 behind it were emptied) is a target itself
			const count = new Map(), lone = [];
			for (const c of set) {
				const pieces = new Set();
				if (comp[c] >= 0) pieces.add(comp[c]);
				else {
					const x = c % W, y = (c / W) | 0;
					for (const [dx, dy] of D8) {
						const u = x + dx, v = y + dy;
						if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] === z && comp[v * W + u] >= 0) pieces.add(comp[v * W + u]);
					}
				}
				for (const k of pieces) count.set(k, (count.get(k) || 0) + 1);
				if (!pieces.size && process.env.VMAPGEN_JOIN_TRACE) console.error(`[join] L${l} zone ${(pl.zoneMeta && pl.zoneMeta[z] && pl.zoneMeta[z].spec) ? pl.zoneMeta[z].spec.id : z} round ${round} way in ${c % W},${(c / W) | 0} alone: wall ${wall[c]} scenery ${scenAt.has(c) ? scenAt.get(c).type : '-'} rock ${rock(c)} blocked ${blocked[base + c]}`);
				if (!pieces.size && !wall[c] && process.env.VMAPGEN_JOIN_LONE !== '0') lone.push(c);
			}
			if (!count.size || (count.size < 2 && !lone.length)) continue;
			const main = [...count].sort((a, b) => b[1] - a[1])[0][0];
			const other = count.size >= 2 ? [...count.keys()].find(k => k !== main) : null;
			const target = other === null ? lone[0] : -1;
			// 0-1 search from the main piece to the other, inside the zone
			const cost = new Int32Array(N).fill(-1), prev = new Int32Array(N).fill(-1), front = [], dq = [];
			let head = 0, hit = -1;
			for (let c = 0; c < N; c++) if (comp[c] === main) { cost[c] = 0; front.push(c); }
			while (front.length || head < dq.length) {
				const c = front.length ? front.pop() : dq[head++];
				if ((other !== null && comp[c] === other) || c === target) { hit = c; break; }
				const x = c % W, y = (c / W) | 0;
				for (const [dx, dy] of D8) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u;
					// the outermost ring is not carved, but a doorway's own tile or a piece that is walkable there is a step: a zone line at the map's edge ends in
					// such a tile (the 14-19 doorway of a 144x144 two-level Coldshadow at x=143), and a join that could not step on it left the zone swept empty
					if ((u < 1 || v < 1 || u >= W - 1 || v >= H - 1) && comp[m] < 0 && !holes.has(m) && m !== target) continue;
					if (zone[m] !== z || wall[m]) continue;
					// the fallback crosses wall pieces, never a zone line (a path along it opened the wall: K's line 72x72 4p seed 6,
					// zones 21 and 11)
					// a line with a zone this one is linked to is no wall to keep (Coldshadow 72x72 two levels 2p seed 482517: the
					// 6-14 doorway's corridor ended against scenery all along that line, and zone 6 was swept empty; MapGen Dev's fuzz)
					if (!strict && m !== target && !holes.has(m) && onLine(m) && !onLinkedLineOnly(m, z)) continue;
					const w = walk(m) ? 0 : 1, nc = cost[c] + w;
					if (cost[m] >= 0 && cost[m] <= nc) continue;
					cost[m] = nc; prev[m] = c;
					(w ? dq : front).push(m);
				}
			}
			// last resort, once the wall rule is off: a neutral town, a mine, a bank or another building that plugs the only land between two pieces
			// of a zone goes (cost 6 a tile, scenery 1), where the zone would otherwise be swept empty with all it holds (one-level 144, 2 players,
			// Mediterranean water: a town on a one-tile land bridge, zones 9 and 16 of seed 3; 87 to 190 objects dropped on four maps of twelve).
			// An owned town, a monolith, a gate and a boat stay. VMAPGEN_JOIN_DEMOLISH=0 off.
			const demAt = new Map();
			if (hit < 0 && !strict && !opts.early && process.env.VMAPGEN_JOIN_DEMOLISH !== '0') {
				for (const o of pl.objects) {
					if ((o.l || 0) !== l || !o.template || !o.template.mask || isScen(o) || PASS.test(o.type)) continue;
					if (/^(monolith|subterraneanGate|whirlpool|shipyard|boat)/.test(o.type) || (/^(town|randomTown)$/.test(o.type) && o.options && o.options.owner)) continue;
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < W && fy < H) demAt.set(fy * W + fx, o);
				}
				// and when that finds no way either, the search may cross a zone line with a zone this one has no doorway to, at 5 a tile: a zone pinched
				// to a neck two or three tiles wide between two such zones had its far lobe, and every zone whose doorway opened there, cut off and
				// swept empty (K's settings 108x108 seed 7004: zone 0's lobe held the doorways of zones 10 and 15, both emptied). A step between zones
				// it opens is guarded or closed by guardZoneJoins. VMAPGEN_JOIN_ACROSS=0 off.
				for (const across of process.env.VMAPGEN_JOIN_ACROSS === '0' ? [false] : [false, true]) {
				if (hit >= 0) break;
				cost.fill(-1); prev.fill(-1);
				const bk = [[]];
				for (let c = 0; c < N; c++) if (comp[c] === main) { cost[c] = 0; bk[0].push(c); }
				for (let d = 0; d < bk.length && hit < 0; d++) {
					const q = bk[d]; if (!q) continue;
					for (let h2 = 0; h2 < q.length && hit < 0; h2++) {
						const c = q[h2]; if (cost[c] !== d) continue;
						if ((other !== null && comp[c] === other) || c === target) { hit = c; break; }
						const x = c % W, y = (c / W) | 0;
						for (const [dx, dy] of D8) {
							const u = x + dx, v = y + dy;
							if (u < 0 || v < 0 || u >= W || v >= H) continue;
							const m = v * W + u;
							if ((u < 1 || v < 1 || u >= W - 1 || v >= H - 1) && comp[m] < 0 && !holes.has(m) && m !== target) continue;
							if (zone[m] !== z) continue;
							const w = !wall[m] ? (walk(m) ? 0 : 1) : demAt.has(m) ? 6 : -1;
							if (w < 0) continue;
							const shut = m !== target && !holes.has(m) && onLine(m) && !onLinkedLineOnly(m, z);
							if (shut && !across) continue;
							const nc = d + w + (shut ? 4 : 0);
							if (cost[m] >= 0 && cost[m] <= nc) continue;
							cost[m] = nc; prev[m] = c; (bk[nc] || (bk[nc] = [])).push(m);
						}
					}
				}
				if (hit >= 0 && across) out.across = (out.across || 0) + 1;
				}
			}
			if (hit < 0) { out.left++; continue; }
			if (process.env.VMAPGEN_JOIN_TRACE) { const path = []; for (let k = hit; k >= 0; k = prev[k]) path.push(`${k % W},${(k / W) | 0}${scenAt.has(k) ? 's' : rock(k) ? 'r' : ''}`); console.error(`[join] L${l} zone ${z} ${target >= 0 ? 'lone way in' : 'piece'} joined by ${path.slice(0, 12).join(' ')}`); }
			const gone = new Set();
			for (let k = hit; k >= 0; k = prev[k]) {
				if (demAt.has(k) && wall[k]) { gone.add(demAt.get(k)); out.demolished = (out.demolished || 0) + 1; if (process.env.VMAPGEN_JOIN_TRACE) console.error(`[join] L${l} zone ${z} gives up ${demAt.get(k).type} at (${demAt.get(k).x},${demAt.get(k).y})`); }
				else if (scenAt.has(k)) gone.add(scenAt.get(k));
				else if (rock(k)) { open[k] = 1; blocked[base + k] &= ~OCCUPIED; out.rock++; }
			}
			if (gone.size) out.cleared += clearScenery(pl, l, W, H, blocked, { gone });
			// a wall piece cleared by the fallback leaves its zone-line tiles shut: each gets a one-tile obstacle again
			if (!strict && gone.size && pl.biomeTerrain && process.env.VMAPGEN_JOIN_RESEAL !== '0') {
				const onPath = new Set(); for (let k = hit; k >= 0; k = prev[k]) onPath.add(k);
				const { singleTemplate } = require('./decor');
				for (const o of gone) for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) {
					if (fx < 0 || fy < 0 || fx >= W || fy >= H) continue;
					const c = fy * W + fx;
					if (onPath.has(c) || holes.has(c) || !onLine(c) || (blocked[base + c] & OCCUPIED)) continue;
					let r = (c * 2654435761) >>> 0; const rng = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
					const sg = singleTemplate(pl.biomeTerrain[zone[c]], rng);
					if (!sg || !sg.tpl.mask || sg.tpl.mask.length !== 1 || sg.tpl.mask[0].length !== 1) continue;
					pl.objects.push(objectEntry(sg.type, fx, fy, l, sg.tpl, sg.subtype || 'object'));
					footprintBlock(sg.tpl, fx, fy, l, W, H, blocked);
					out.resealed = (out.resealed || 0) + 1;
				}
			}
			out.joined++;
			did = true;
			break;
		}
		if (!did) {
			// the early join (before the fill) never takes the fallback that crosses a wall piece on a zone line: that opened a gap between two zones (36x36 two players
			// seed 3 with K's mods: zone 19 swept to 2 of 222 objects)
			if (!strict || !out.left || opts.early) break;
			strict = false;
			out.left = 0;
		}
	}
	return out;
}

function sweepStranded(plan, W, H, levelIndex, playerStarts, droppedPairs, cross = null, opt = {}) {
	const objs = plan.objects.filter(o => (o.l || 0) === levelIndex);

	// A cell is hard-blocked when the carve mask walls it off or a
	// non-removable object claims it. One held only by removable objects -
	// monsters, pickups, guards - is soft: it opens the moment its holder is
	// used, which is how every guard nest on a real map works. The check
	// mirrors check_reach.py: flood, clear every removable object whose
	// permitted approach is reached, reflood, repeat.
	const hard = new Uint8Array(W * H);
	if (plan.openMask)
		for (let c = 0; c < W * H; c++) if (!plan.openMask[c]) hard[c] = 1;
	// water is no ground to walk on: a boat crosses it (sails, below)
	const water = plan.p && plan.p.water;
	if (water)
		for (let c = 0; c < W * H; c++) if (water[c]) hard[c] = 1;
	const owners = new Map();
	for (const o of objs) {
		const tpl = o.template || {};
		if (!tpl.mask) continue;   // the grail marker carries no template
		for (const [bx, by] of blockingCells(tpl, o.x, o.y)) {
			if (bx < 0 || by < 0 || bx >= W || by >= H) continue;
			const c = by * W + bx;
			if (!owners.has(c)) owners.set(c, []);
			owners.get(c).push(o);
		}
	}
	for (const [c, list] of owners)
		if (list.some(o => !REMOVABLE_TYPES.has(o.type))) hard[c] = 1;

	// Per object: its visitable cells and the approach cells its
	// visitableFrom permits. An absent visitableFrom gives no permitted
	// direction at all - readJson leaves visitDir 0x00 and the object is
	// enterable from nothing.
	const meta = new Map();
	for (const o of objs) {
		const tpl = o.template || {};
		const dirs = allowedDirs(tpl);
		const vis = [], appr = [];
		for (const [vx, vy] of tpl.mask ? visitableCells(tpl, o.x, o.y) : []) {
			if (vx < 0 || vy < 0 || vx >= W || vy >= H) continue;
			vis.push(vy * W + vx);
			for (const [dx, dy] of dirs) {
				const nx = vx + dx, ny = vy + dy;
				if (nx >= 0 && ny >= 0 && nx < W && ny < H)
					appr.push(ny * W + nx);
			}
		}
		meta.set(o, { vis, appr });
	}

	const cleared = new Set();
	const walkable = c => !hard[c]
		&& (owners.get(c) || []).every(o => cleared.has(o.instanceName));

	// Standable seeds are visitable cells a hero occupies without walking:
	// the gate of an owned town at game start, a teleport's arrival cell.
	// From a visitable cell the hero may only step off through directions the
	// object's own visitableFrom permits, so those cells carry their allowed
	// exits; approach cells join the walk once they are genuinely open.
	const reach = new Uint8Array(W * H);
	const exitDirs = new Map();   // standable visitable cell -> its dirs
	const pending = [];           // approach cells, activated when walkable
	const stack = [];
	const portals = [];
	// a boat's boarding ground, once reached, lands on every shore of its
	// water (water W3)
	const sails = (plan.sailLinks || []).map(link => ({ link, used: false }));
	const arrivals = new Set(plan.arrivals || []);
	// a portal's pair: its pairId, or for a two-way monolith its subtype (one subtype is one channel): the ids are gone from the objects by the
	// last sweep, and a cross-level monolith's surface end, never an arrival, then opened for nobody (Coldshadow 144 seed 1's monolith4 end
	// (88,71): the zones it alone reaches lost 60 guards and three tier 4+ dwellings their stacks)
	const pairKey = o => o.pairId || (o.type === 'monolithTwoWay' ? `mono_sub_${o.subtype}` : null);
	const stand = (o, m) => {
		for (const c of m.vis)
			if (!reach[c]) { reach[c] = 1; exitDirs.set(c, m.dirsSet); stack.push(c); }
		pending.push(...m.appr);
	};
	for (const o of objs) {
		const m = meta.get(o);
		const isPortal = o.type === 'subterraneanGate' || o.type === 'monolithTwoWay';
		const isStart = (o.type === 'randomTown' || o.type === 'town') && o.options && o.options.owner;
		// on a split level (splitLevels) a gate or a cross-level monolith is a way in only once its other end is
		// reached: cross.openPairs, from the other level's sweep
		const isArrival = isPortal && ((cross && pairKey(o) && cross.openPairs.has(pairKey(o))) || m.vis.some(c => arrivals.has(c)));
		if (isStart || isArrival) {
			m.dirsSet = allowedDirs(o.template || {});
			stand(o, m);
		}
		if (isPortal) portals.push({ o, m, opened: isArrival });
	}
	// No seeds at all would drop every visitable object on the level. That
	// should never happen (level 0 always has the player towns and deeper
	// levels have gate ends), but if it does, fall back to treating every
	// open cell as reached - the pre-fixpoint behaviour - rather than ship a
	// level emptied by a bookkeeping slip.
	if (!stack.length && !pending.length && !cross)
		for (let c = 0; c < W * H; c++) if (walkable(c)) pending.push(c);

	const ALL_DIRS = [];
	for (let dy = -1; dy <= 1; dy++)
		for (let dx = -1; dx <= 1; dx++) if (dx || dy) ALL_DIRS.push([dx, dy]);

	let progress = true;
	while (progress) {
		progress = false;
		for (let i = 0; i < pending.length; i++) {
			const c = pending[i];
			if (!reach[c] && walkable(c)) { reach[c] = 1; stack.push(c); }
		}
		while (stack.length) {
			const c = stack.pop();
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of exitDirs.get(c) || ALL_DIRS) {
				const nx = x + dx, ny = y + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const n = ny * W + nx;
				if (reach[n] || !walkable(n)) continue;
				reach[n] = 1;
				stack.push(n);
			}
		}
		// A portal whose approach is reached becomes a standing place itself,
		// and a monolith opens every same-subtype end on this level: one
		// subtype is one channel. A gate's partner lives on another level and
		// is that level's seed, not this one's.
		for (const p of portals) {
			if (p.opened) continue;
			// walkable matters: a portal's stand() seed marks its own
			// visitable cells reach[] without them being standable ground,
			// and an approach cell that IS a visitable cell of some opened
			// portal is not somewhere a hero can stand. Without this test a
			// sealed monolith certified itself: once its channel opened, its
			// sibling visitable cells counted as their own approach cells.
			if (!p.m.appr.some(c => reach[c] && walkable(c))) continue;
			const ends = p.o.type === 'monolithTwoWay'
				? portals.filter(q => q.o.type === 'monolithTwoWay'
					&& q.o.subtype === p.o.subtype)
				: [p];
			for (const q of ends) {
				if (q.opened) continue;
				q.opened = true;
				q.m.dirsSet = allowedDirs(q.o.template || {});
				stand(q.o, q.m);
			}
			progress = true;
		}
		for (const s of sails) {
			if (s.used || !s.link[0].some(c => reach[c] && walkable(c))) continue;
			s.used = true;
			pending.push(...s.link[1]);
			progress = true;
		}
		// Clearing: a removable object goes away once the hero can stand on an
		// approach cell its own visitableFrom permits.
		const freed = [];
		for (const o of objs) {
			const m = meta.get(o);
			if (!m || cleared.has(o.instanceName) || !REMOVABLE_TYPES.has(o.type))
				continue;
			// a hero standing on a gate or monolith fights the guard beside it from there, on any level: a portal end whose
			// only way off is its guard's tile (the end's other ways are walled) is a way in, and the zone behind it is reached
			// (K 10-05: a zone swept empty because its only link was a guarded portal; 4 of 12 maps with water at 2 players
			// on 144 one level, 190 objects dropped on one)
			if (m.appr.some(c => reach[c] && (walkable(c) || exitDirs.has(c)))) {
				cleared.add(o.instanceName);
				progress = true;
				if (o.template && o.template.mask)
					for (const [bx, by] of blockingCells(o.template, o.x, o.y))
						if (bx >= 0 && by >= 0 && bx < W && by < H) freed.push(by * W + bx);
			}
		}
		// The ground a cleared object stood on is open now, and the walk has to
		// go on from it: the flood above skipped these cells while they were
		// held and nothing looked at them again, so everything past a guard or
		// a pickup read as sealed. A mine whose three ways in held an
		// artifact, a resource and its guard was dropped with all three
		// cleared and reached ground all round (Headquarters seed 1001).
		for (const c of freed) {
			if (reach[c] || !walkable(c)) continue;
			const x = c % W, y = (c / W) | 0;
			let touches = false;
			for (let dy = -1; dy <= 1 && !touches; dy++)
				for (let dx = -1; dx <= 1 && !touches; dx++) {
					if (!dx && !dy) continue;
					const nx = x + dx, ny = y + dy;
					if (nx >= 0 && ny >= 0 && nx < W && ny < H && reach[ny * W + nx]
							&& (!exitDirs.has(ny * W + nx) || ((exitDirs.get(ny * W + nx) || ALL_DIRS)
								.some(([ex, ey]) => ex === -dx && ey === -dy)))) touches = true;
				}
			if (touches) { reach[c] = 1; stack.push(c); }
		}
	}

	// a dry run reports the pairs whose end on this level a hero reaches, for the other level's sweep
	if (cross && cross.dry) {
		const out = new Set();
		for (const o of objs) {
			const m = meta.get(o);
			if (pairKey(o) && m && m.appr.some(c => reach[c] && walkable(c))) out.add(pairKey(o));
		}
		return out;
	}
	const kept = [];
	let dropped = 0;
	const droppedTowns = [];
	const droppedTypes = {};
	for (const o of plan.objects) {
		if ((o.l || 0) !== levelIndex) { kept.push(o); continue; }
		const m = meta.get(o);
		// barriers, scenery and the maskless grail marker have no entrance to
		// keep open; they are kept as placed
		if (!m || !m.vis.length) { kept.push(o); continue; }
		// A player's own town is never deleted. If its gate is sealed the map
		// is broken and needs regenerating, which is worth shouting about;
		// quietly removing the start is the one outcome worse than that.
		const ownedTown = (o.type === 'randomTown' || o.type === 'town') && o.options && o.options.owner;
		const ok = m.appr.some(c => reach[c] && walkable(c));
		// opt.only: the last run takes only what it names (the guards), everything else stays as placed
		if (ok || ownedTown || (opt.only && !opt.only(o))) {
			if (!ok && ownedTown)
				console.error(`[gen] level ${levelIndex}: ${o.options.owner}'s town at `
					+ `(${o.x},${o.y}) has no open ground at its gate; the map is `
					+ 'unplayable for that player and should be regenerated');
			kept.push(o);
		} else {
			dropped++;
			if (o.pairId && droppedPairs) droppedPairs.add(o.pairId);
			if (process.env.VMAPGEN_DROP_TRACE && (o.pairId || /^(subterraneanGate|monolithTwoWay|town|randomTown)$/.test(o.type)))
				console.error(`[drop] level ${levelIndex}: unreachable ${o.type} at (${o.x},${o.y})${o.pairId ? ' pair ' + o.pairId : ''}`
					+ (o.pairId && cross ? `, other end ${cross.openPairs.has(o.pairId) ? 'reached' : 'not reached'}; approach ${meta.get(o).appr.map(c => `${c % W},${(c / W) | 0}${hard[c] ? 'H' : ''}${(owners.get(c) || []).map(q => ':' + q.type).join('')}`).join(' ')}` : ''));
			if (o.type === 'town' || o.type === 'randomTown') droppedTowns.push(`(${o.x},${o.y})`);
			droppedTypes[o.type] = (droppedTypes[o.type] || 0) + 1;
			if (process.env.VMAPGEN_DROP_TRACE && o.type === 'mine')
				console.error(`[drop] unreachable mine at (${o.x},${o.y}), its approach ${meta.get(o).appr.slice(0, 3).map(c => `${c % W},${(c / W) | 0}`).join(' ')}`);
		}
	}
	if (dropped && process.env.VMAPGEN_DROP_TRACE && plan.zone) {
		const ids = (plan.zoneMeta || []).map(m => (m && m.spec ? m.spec.id : '?'));
		const t = {}, r = {};
		for (let c = 0; c < W * H; c++) { const z = plan.zone[c]; if (z < 0 || hard[c]) continue; t[z] = (t[z] || 0) + 1; if (reach[c]) r[z] = (r[z] || 0) + 1; }
		console.error(`[drop] level ${levelIndex}: open tiles reached per zone: ` + Object.keys(t).map(z => `${ids[z] ?? z}:${r[z] || 0}/${t[z]}`).join(' '));
	}
	if (dropped && opt.label)
		console.error(`[gen] level ${levelIndex}: ${dropped} ${opt.label}: ${Object.entries(droppedTypes).map(([k, v]) => k + ' ' + v).join(', ')}`);
	else if (dropped)
		console.error(`[gen] level ${levelIndex}: dropped ${dropped} object(s) `
			+ 'nothing could reach' + (droppedTowns.length ? `, among them the neutral town(s) at ${droppedTowns.join(' ')}` : '')
			+ (process.env.VMAPGEN_DROP_TRACE ? ` [${Object.entries(droppedTypes).map(([k, v]) => `${k} ${v}`).join(', ')}]` : ''));
	plan.objects = kept;
}

module.exports = { sceneryRoom, evenFull, thinStarts, changeTakes, tradeTakes, thinFloorWiden, placeStarterMines, planLevel, fillLevel, planMap, chooseTemplateLayout, surfaceCluster, OBJECT_DEFS, cutsOffPickup,
	CLASS_TERRAIN_HINT, mainComponent, sweepStranded, openSealedPockets,
	openSealedByObjects, carveUnderground, templateBottleneck, crossLevelAnchors, pinnedStartSeed,
	holdFreePaths, templateZoneArray, scaledMines, ensureSignatureDwelling, clearEntranceShadow, fillBareWindows, zoneFloorLate, evenMonolithPairs, guardsOnExits, linkEndsDump, oneExitEnds, displacePickups, evenStartTakes, startPrimaryGuards, guardDearLoot,
	startForSpacing, joinZoneWaysIn, richKeys, clearScenery, diagIsDecor, startTownCells, moveDoorGuards, layoutSeed, cornersOnly, snapObjects, restoreObjects };
