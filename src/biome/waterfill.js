/**
 * waterfill.js - boats, shipyards and what lies on the water (queue item
 * 25d, water phase W2).
 *
 * Modelled on the engine's WaterProxy (lib/rmg/modificators/WaterProxy.cpp):
 * a water body under 25 cells gets nothing (line 168); a zone on the shore
 * that holds a town gets a shipyard, any other zone a boat (lines 184-213),
 * and no land object crowds the boarding spot. Templates come from the game's
 * own object table (water_templates.json, tools/extract_h3_templates.js).
 *
 * Two passes. Harbours go in right after the towns (placeHarbours), so every
 * later pass routes around them and their boarding cells stay free. Water
 * treasure and scenery go in last (fillWater), on water only, where a boat
 * launched from a harbour can sail, after the passes that prune objects they
 * judge unreachable over land.
 *
 * waterAccess: 0 no harbours, 1 shipyards at player starts only, 2 shipyards
 * in every town zone (the engine's rule; default), 3 also a boat in every
 * other zone on the shore. waterTreasure multiplies the treasure rates.
 */
'use strict';

const { OCCUPIED, RESERVED, blockingCells, visitableCells, allowedDirs,
	footprintFits, footprintBlock, reserveCell, makeConnectivityGuard } = require('./content');
const WT = require('./water_templates.json').templates;

const BOAT_SUBTYPES = ['boatNecropolis', 'boatCastle', 'boatFortress'];
const SCENERY_TYPE = { 125: 'kelp', 147: 'rock', 161: 'reef' };
const identity = t => {
	if (t.kind === 'boat') return ['boat', BOAT_SUBTYPES[t.subid] || 'boatCastle'];
	if (t.kind === 'waterScenery') return [SCENERY_TYPE[t.id], 'object'];
	if (['shipyard', 'whirlpool', 'oceanBottle', 'sirens'].includes(t.kind)) return [t.kind, 'object'];
	return [t.kind, t.kind];
};
const templatesOf = kind => WT.filter(t => t.kind === kind);

// per 1000 cells of sailable water; waterTreasure scales the treasure and
// waterBuildings the sites a boat visits. The corpus has no water to measure,
// so these follow the engine's water zones in spirit: a scatter of pickups, a
// few one-visit sites, rare banks. Sirens and whirlpools are the engine's own
// water objects (its water zone draws them into its treasure piles); a
// whirlpool throws a ship to another, so they go down in pairs.
// a 1000 cells of sailable water, the engine's own (Coldshadow's Fantasy 144x144 with water, one level and two, seed 1: sea chests 77
// and 79 on 9457 and 9439 water tiles, derelict ships 18 and 14, flotsam 18 and 17, shipwrecks 9 and 12, survivors 8 and 10). Ours had
// a fifth of its sea chests (the player, 2026-10-12, his XL Mediterranean on Coldshadow: "Not enough mod loot + structures on the water"; his
// map 8 loot objects a 1000 water tiles against the engine's 14). VMAPGEN_WATER_RATES=old keeps the earlier rates.
const TREASURE_RATES = process.env.VMAPGEN_WATER_RATES === 'old' ? [
	['flotsam', 2.2], ['seaChest', 1.8], ['shipwreckSurvivor', 0.6],
	['derelictShip', 0.35], ['shipwreck', 0.35],
] : [
	['flotsam', 1.9], ['seaChest', 8.2], ['shipwreckSurvivor', 0.95],
	['derelictShip', 1.7], ['shipwreck', 1.1],
];
const BUILDING_RATES = [
	['buoy', 0.6], ['mermaids', 0.4], ['sirens', 0.3], ['whirlpool', 0.3],
];
const SCENERY_RATE = { kelp: 5, blocking: 4 };
// The mods' own water objects (the player, 2026-10-04: "definitely still missing modded water buildings"): HotA's sea barrel, jetsam, vial and
// altar of mana, observatory, seafaring academy and sea shrine are made for the water and name no other ground. generate.js lists the
// ones the install brings (setModWater, only when the map declares mods); they go down with the buildings, sharing MOD_RATE a 1000
// cells of sailable water by their rmg rarity, scaled by waterBuildings.
// 3.0 from 1.2 (the player, 2026-10-12: "Not enough mod loot + structures on the water"; the engine has no mods to measure against)
const MOD_RATE = process.env.VMAPGEN_WATER_RATES === 'old' ? 1.2 : 3.0;
let MOD_WATER = [];
function setModWater(list) { MOD_WATER = Array.isArray(list) ? list : []; }
// the mods' water creature banks (generate.js): placed after a body's other water objects, on a stream of their own (the player, 2026-11-03, item 19a)
let MOD_WATER_BANKS = [];
function setModWaterBanks(list) { MOD_WATER_BANKS = Array.isArray(list) ? list : []; }
// 0.5 a 1,000 tiles of sea: the player's 180 archipelago (10,544 sea tiles) gets about five; no engine reference (stock VCMI has no water bank)
const MOD_BANK_RATE = 0.5;
// the mods' water decor (HotA's seaweeds, rocks, waterfalls) and one-visit pickups of a generic handler (bluebottle, altar of mana):
// 2 a 1,000 tiles of sea, beside the core kelp's 5 and rocks' 4 (SCENERY_RATE)
let MOD_WATER_EXTRA = [];
// no waterfall stands in the sea (the player, 2026-11-13, S192: "found a random waterfall in the water"; the factory found four on the player's Headquarters seed 376966728);
// VMAPGEN_WATER_FALLS=1 keeps them
function setModWaterExtra(list) { MOD_WATER_EXTRA = Array.isArray(list) ? list.filter(o => process.env.VMAPGEN_WATER_FALLS === '1' || !/waterfall/i.test([o && o.id, o && o.type, o && o.subtype, o && o.name].filter(Boolean).join(' '))) : []; }
const MOD_EXTRA_RATE = 2;
// the mods' water sites: a dwelling (Tides of War's Coral Reef) or a market (HotA's Seafaring Academy) with only water templates, 0.1 a
// 1,000 tiles of sea (about one each on the player's 180 archipelago). No guard: stock VCMI posts none on the water.
let MOD_WATER_SITES = [];
function setModWaterSites(list) { MOD_WATER_SITES = Array.isArray(list) ? list : []; }
const MOD_SITE_RATE = 0.1;
// the mods' water portals (HotA's two-way water monoliths): one pair, only where two separate seas of 400+ tiles both have a harbour
// (the lead, 11-03, option b: the player's maps have one connected sea, so this is nearly never)
let MOD_WATER_PORTALS = [];
function setModWaterPortals(list) { MOD_WATER_PORTALS = Array.isArray(list) ? list : []; }
const MIN_BODY = 25;

function waterBodies(water, W, H) {
	const id = new Int32Array(W * H).fill(-1);
	const bodies = [];
	for (let c0 = 0; c0 < W * H; c0++) {
		if (!water[c0] || id[c0] >= 0) continue;
		const k = bodies.length, q = [c0];
		id[c0] = k;
		for (let h = 0; h < q.length; h++) {
			const c = q[h], x = c % W, y = (c / W) | 0;
			for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const d = ny * W + nx;
				if (water[d] && id[d] < 0) { id[d] = k; q.push(d); }
			}
		}
		bodies.push({ cells: q, size: q.length });
	}
	return { id, bodies };
}

const inMask = (tpl, x, y, W, H) => {
	const h = tpl.mask.length;
	for (let r = 0; r < h; r++) {
		const w = tpl.mask[r].length;
		for (let i = 0; i < w; i++) {
			const cx = x - (w - 1 - i), cy = y - (h - 1 - r);
			if (cx < 0 || cy < 0 || cx >= W || cy >= H) return false;
		}
	}
	return true;
};

// the shipyard's launch tiles, in the engine's order (CGShipyard::getOutOffsets)
const LAUNCH = [[-2, 0], [2, 0], [-2, 1], [2, 1], [-1, 1], [1, 1], [0, 1],
	[-2, -1], [2, -1], [-1, -1], [1, -1], [0, -1]];

/**
 * ctx: { W, H, l, water, zone, classes, blocked, rng, p, objects, towns,
 *        playerStarts, objectEntry, reachable }
 * Places shipyards and boats; returns harbours [{ body, cell }] (the water
 * cell a boat stands on or a shipyard launches onto) for fillWater.
 */
function placeHarbours(ctx) {
	const { W, H, l, water, zone, blocked, rng, p, objects, towns, playerStarts, objectEntry } = ctx;
	// an island map without harbours strands every player, so it gets at
	// least the start shipyards whatever the setting says
	const access = Math.max(ctx.islands ? 1 : 0,
		Math.round(Number.isFinite(p.waterAccess) ? p.waterAccess : 2));
	if (!water || access <= 0) return [];
	const base = l * W * H;
	const { id, bodies } = waterBodies(water, W, H);
	const startZones = new Set(playerStarts.map(s => zone[s.y * W + s.x]));
	const townZones = new Set(towns.filter(t => t.l === l).map(t => zone[t.y * W + t.x]));
	// ctx.keepClear: the doorways' guard cells. A harbour's approach or a boat's
	// boarding cell reserved on one left the doorway's guard no room, and two
	// zones open to each other: on water maps of September 27th's sweep, 36x36
	// and 72x72 (lens t65, and this afternoon's code with the same water)
	const keep = ctx.keepClear || new Set();
	const free = c => !(blocked[base + c] & (OCCUPIED | RESERVED)) && !keep.has(c);
	// A shipyard's walls keep 3 tiles from every doorway (its hole, ctx.doorCells, and its guard): the hole and the guard's cell were kept, the
	// ground beside them was not, and a start's harbour, placed as near the start as it fits, stood in the doorway out of the start's zone
	// (Mediterranean 108 seed 9, 0.3.12: green's shipyard at (90-92,22) beside the guard at (93,22), green walking 262 tiles and 2 of 21
	// zones; 21 of 21 before the start harbour). The start harbour only (placed toward a start): applied to every shipyard it moved the
	// towns' shipyards on maps that were fine (Jebus Cross with a Mediterranean, seed 8, the crossroads island test).
	// VMAPGEN_HARBOUR_DOOR_CLEAR=0 is the old rule.
	const doorXY = process.env.VMAPGEN_HARBOUR_DOOR_CLEAR === '0' ? [] : [...new Set([...keep, ...(ctx.doorCells || [])])].map(c => [c % W, (c / W) | 0]);
	const doorClose = cells => cells.some(c => doorXY.some(([gx, gy]) => Math.max(Math.abs(gx - c % W), Math.abs(gy - ((c / W) | 0))) <= 3));
	const near = (c, list, r) => list.some(s => Math.max(Math.abs(s.x - c % W), Math.abs(s.y - ((c / W) | 0))) <= r);
	const shipyards = templatesOf('shipyard'), boats = templatesOf('boat');
	const harbours = [];
	const used = new Set();                          // water cells promised to a harbour
	const boatUsed = [];
	const onShore = new Set();                       // zones with land on a body big enough for a harbour
	const sqDist = (c, t) => (c % W - t.x) ** 2 + (((c / W) | 0) - t.y) ** 2;
	// A crossroads island the sea left apart (ctx.hubCells, water.js): a harbour goes where the
	// players can walk to and never on the island, where it would lead nowhere
	const hubCells = ctx.hubCells || [];
	const landPiece = new Int32Array(hubCells.length ? W * H : 0).fill(-1);
	if (hubCells.length) {
		let k = 0;
		for (let c0 = 0; c0 < W * H; c0++) {
			if (water[c0] || landPiece[c0] >= 0) continue;
			const q = [c0];
			landPiece[c0] = k;
			for (let h = 0; h < q.length; h++) {
				const c = q[h], x = c % W, y = (c / W) | 0;
				for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
					if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u] && landPiece[v * W + u] < 0) { landPiece[v * W + u] = k; q.push(v * W + u); }
			}
			k++;
		}
	}
	const hubPiece = new Set(hubCells.map(c => landPiece[c]));
	const ashore = c => !hubCells.length || !hubPiece.has(landPiece[c]);

	const tryShipyard = (b, z, toward = null) => {
		const tpl = shipyards[0].template;
		// anchors: the three blocked cells sit on this zone's shore land
		const cand = [];
		for (const c of bodies[b].cells) {
			const x = c % W, y = (c / W) | 0;
			for (let dy = -2; dy <= 2; dy++)
				for (let dx = -3; dx <= 3; dx++) {
					const ax = x + dx, ay = y + dy;
					if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
					cand.push(ay * W + ax);
				}
		}
		const seen = new Set();
		const order = cand.filter(c => !seen.has(c) && seen.add(c));
		if (toward) order.sort((p, q) => sqDist(p, toward) - sqDist(q, toward) || p - q);
		else for (let i = order.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [order[i], order[j]] = [order[j], order[i]]; }
		for (const a of order) {
			const ax = a % W, ay = (a / W) | 0;
			if (!inMask(tpl, ax, ay, W, H) || !footprintFits(tpl, ax, ay, l, W, H, blocked)) continue;
			const own = blockingCells(tpl, ax, ay).map(([u, v]) => v * W + u);
			if (own.some(c => water[c] || zone[c] !== z || keep.has(c) || !ashore(c))) continue;
			if (toward && doorClose(own)) continue;
			if (near(a, playerStarts, 4)) continue;
			// a hero walks up to it from the row below
			const [vx, vy] = visitableCells(tpl, ax, ay)[0];
			const approach = allowedDirs(tpl).map(([dx, dy]) => [vx + dx, vy + dy])
				.filter(([u, v]) => u >= 0 && v >= 0 && u < W && v < H)
				.map(([u, v]) => v * W + u).filter(c => !own.includes(c) && !water[c] && free(c));
			if (!approach.length) continue;
			// the tile it launches onto: the engine takes the first free water
			// tile in its offset order, which has to be this body's
			let launch = -1;
			for (const [dx, dy] of LAUNCH) {
				const u = vx + dx, v = vy + dy;
				if (u < 0 || v < 0 || u >= W || v >= H) continue;
				const c = v * W + u;
				if (!water[c]) continue;
				launch = c;
				break;
			}
			if (launch < 0 || id[launch] !== b || used.has(launch)) continue;
			// and a hero can step from land into that boat
			const lx = launch % W, ly = (launch / W) | 0;
			let boarding = -1;
			for (let dy = -1; dy <= 1 && boarding < 0; dy++)
				for (let dx = -1; dx <= 1 && boarding < 0; dx++) {
					const u = lx + dx, v = ly + dy;
					if (u < 0 || v < 0 || u >= W || v >= H || (!dx && !dy)) continue;
					const c = v * W + u;
					if (!water[c] && free(c) && !own.includes(c)) boarding = c;
				}
			if (boarding < 0) continue;
			const [type, subtype] = identity(shipyards[0]);
			objects.push(objectEntry(type, ax, ay, l, tpl, subtype));
			footprintBlock(tpl, ax, ay, l, W, H, blocked);
			for (const c of approach) reserveCell(blocked, l, W, H, c);
			reserveCell(blocked, l, W, H, boarding);
			used.add(launch);
			harbours.push({ body: b, cell: launch, kind: 'shipyard', zone: z,
				boarding: [...approach, boarding] });
			return true;
		}
		return false;
	};

	const tryBoat = (b, z, landOk = d => zone[d] === z, relaxed = false, toward = null) => {
		const tplEntry = boats[(rng() * boats.length) | 0];
		const tpl = tplEntry.template;
		const shore = [];
		for (const c of bodies[b].cells) {
			const x = c % W, y = (c / W) | 0;
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const d = v * W + u;
					if (!water[d] && landOk(d) && free(d) && ashore(d)) shore.push([d, c]);
				}
		}
		if (toward) shore.sort((p, q) => sqDist(p[0], toward) - sqDist(q[0], toward) || p[0] - q[0] || p[1] - q[1]);
		else for (let i = shore.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [shore[i], shore[j]] = [shore[j], shore[i]]; }
		for (const [land, w] of shore) {
			if (used.has(w) || (!relaxed && near(land, playerStarts, 4))) continue;
			if (!relaxed && boatUsed.some(q => Math.max(Math.abs(q % W - w % W), Math.abs(((q / W) | 0) - ((w / W) | 0))) < 6)) continue;
			// the boat's visitable tile is the middle of its bottom row
			const ax = w % W + 1, ay = (w / W) | 0;
			if (!inMask(tpl, ax, ay, W, H)) continue;
			const [vx, vy] = visitableCells(tpl, ax, ay)[0];
			if (vy * W + vx !== w) continue;
			const [type, subtype] = identity(tplEntry);
			objects.push(objectEntry(type, ax, ay, l, tpl, subtype));
			reserveCell(blocked, l, W, H, land);
			used.add(w);
			boatUsed.push(w);
			// a hero boards from any open land beside the boat
			const boarding = [];
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const u = w % W + dx, v = ((w / W) | 0) + dy;
					if ((dx || dy) && u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u]) boarding.push(v * W + u);
				}
			harbours.push({ body: b, cell: w, kind: 'boat', zone: z, boarding });
			return true;
		}
		return false;
	};

	bodies.forEach((body, b) => {
		if (body.size < MIN_BODY) return;
		const shoreZones = new Set();
		for (const c of body.cells) {
			const x = c % W, y = (c / W) | 0;
			for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
				if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u]) shoreZones.add(zone[v * W + u]);
		}
		shoreZones.forEach(z => onShore.add(z));
		for (const z of [...shoreZones].sort((a, c) => a - c)) {
			const start = startZones.has(z), town = start || townZones.has(z);
			const wantYard = town && (start || access >= 2);
			const wantBoat = access >= 3 || (start && access >= 1);
			// on an island map a start also gets a boat waiting on its shore:
			// buying one at a shipyard is not something every AI can do
			if (wantYard && tryShipyard(b, z) && !(ctx.islands && start)) continue;
			if (wantBoat || wantYard) tryBoat(b, z);
		}
	});
	// A start whose own zone has no shore on a sea a harbour fits gets one on the shore of a zone beside it, as near the start as it fits: a
	// shipyard, else a boat (the lead, 2026-10-15 11:50: every start on island or Mediterranean water has a way off, a monolith, a land link or
	// a shipyard or boat in its reach). On the Mediterranean the starts stand in the corners, away from the sea; on MapGen Dev's med_108_s7
	// the land ring is cut in two by zone lines (Coldshadow's links run through the dragon junctions, islands in the sea), and two starts
	// reached 10 of 20 land zones with no shipyard or boat. VMAPGEN_START_HARBOUR=0 off.
	if (process.env.VMAPGEN_START_HARBOUR !== '0' && (ctx.islands || Math.round(Number(p.waterShape)) === 3))   // island water, or Mediterranean (water.js WATER_SHAPES 3)
		for (const st of playerStarts) {
			const sz = zone[st.y * W + st.x];
			if (!(sz >= 0) || onShore.has(sz) || harbours.some(h => h.zone === sz)) continue;
			// the zones beside the start's, by their shore cells nearest the start
			const beside = new Set();
			for (let c = 0; c < W * H; c++) {
				if (zone[c] !== sz) continue;
				const x = c % W, y = (c / W) | 0;
				for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
					if (u >= 0 && v >= 0 && u < W && v < H && zone[v * W + u] >= 0 && zone[v * W + u] !== sz && onShore.has(zone[v * W + u])) beside.add(zone[v * W + u]);
			}
			const opts = [];
			bodies.forEach((body, b) => {
				if (body.size < MIN_BODY) return;
				const best = new Map();
				for (const c of body.cells) {
					const x = c % W, y = (c / W) | 0;
					for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
						if (u < 0 || v < 0 || u >= W || v >= H || water[v * W + u]) continue;
						const z = zone[v * W + u];
						if (!beside.has(z) || !ashore(v * W + u)) continue;
						const d = sqDist(v * W + u, st);
						if (!best.has(z) || d < best.get(z)) best.set(z, d);
					}
				}
				for (const [z, d] of best) opts.push({ b, z, d });
			});
			opts.sort((p, q) => p.d - q.d || p.z - q.z || p.b - q.b);
			opts.some(o => tryShipyard(o.b, o.z, st)) || opts.some(o => tryBoat(o.b, o.z, d => zone[d] === o.z, false, st));
		}
	// Every sea a harbour fits on gets one, so a boat sails it and fillWater stocks it: on the Mediterranean ring no town zone touched
	// the central sea on some seeds, no harbour went down, and the sea stayed empty (the player, 2026-10-12, his XL Mediterranean on Coldshadow:
	// "Not enough mod loot + structures on the water"; MapGen Dev, 71886b1: med108 seed 1 held 1 sea object and med180 seed 1 held 4,
	// against 39 and 102 on 54f27ea). A shipyard on the shore of a zone with a town, else a boat on any shore, in zone order.
	// VMAPGEN_EVERY_SEA_HARBOUR=0 leaves a sea with no harbour as it is.
	if (process.env.VMAPGEN_EVERY_SEA_HARBOUR !== '0')
		bodies.forEach((body, b) => {
			if (body.size < MIN_BODY || harbours.some(h => h.body === b)) return;
			const shoreZones = new Set();
			for (const c of body.cells) {
				const x = c % W, y = (c / W) | 0;
				for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
					if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u] && ashore(v * W + u)) shoreZones.add(zone[v * W + u]);
			}
			const order = [...shoreZones].sort((a, c) => a - c);
			if (order.some(z => (townZones.has(z) || startZones.has(z)) && tryShipyard(b, z))) return;
			order.some(z => tryBoat(b, z));
		});
	// "Every biome" (access 3): a zone that touches no water of its own sails from the nearest shore of
	// a zone beside it. the player, 2026-09-29, Jebus Cross with a Mediterranean sea held inside the crossroads
	// zone: the four player biomes touched no water and got nothing, and the one shipyard on a shore of
	// hundreds of cells read as "no harbours anywhere".
	if (access >= 3) {
		const adj = new Map();
		const landZones = new Set();
		for (let c = 0; c < W * H; c++) {
			if (water[c]) continue;
			const za = zone[c];
			landZones.add(za);
			for (const d of [(c % W) + 1 < W ? c + 1 : -1, c + W < W * H ? c + W : -1]) {
				if (d < 0 || water[d] || zone[d] === za) continue;
				const zb = zone[d];
				if (!adj.has(za)) adj.set(za, new Set());
				if (!adj.has(zb)) adj.set(zb, new Set());
				adj.get(za).add(zb);
				adj.get(zb).add(za);
			}
		}
		// where a zone's harbour is wanted: its starts, else the middle of its land
		const anchorOf = z => {
			let sx = 0, sy = 0, n = 0;
			for (const s of playerStarts) if (zone[s.y * W + s.x] === z) { sx += s.x; sy += s.y; n++; }
			if (!n)
				for (let c = 0; c < W * H; c++)
					if (!water[c] && zone[c] === z) { sx += c % W; sy += (c / W) | 0; n++; }
			return n ? { x: sx / n, y: sy / n } : null;
		};
		for (const z of [...landZones].sort((a, c) => a - c)) {
			if (onShore.has(z)) continue;
			const start = startZones.has(z), town = start || townZones.has(z);
			const wantYard = town && (start || access >= 2);
			const wantBoat = access >= 3 || (start && access >= 1);
			const anchor = anchorOf(z);
			if (!anchor || !(wantYard || wantBoat)) continue;
			// the shore nearest to it among the zones that share a border with it
			let best = null;
			for (const zz of adj.get(z) || []) {
				if (!onShore.has(zz)) continue;
				bodies.forEach((body, b) => {
					if (body.size < MIN_BODY) return;
					for (const c of body.cells) {
						const x = c % W, y = (c / W) | 0;
						for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
							if (u < 0 || v < 0 || u >= W || v >= H) continue;
							const d = v * W + u;
							if (water[d] || zone[d] !== zz || !ashore(d)) continue;
							const dd = (u - anchor.x) ** 2 + (v - anchor.y) ** 2;
							if (!best || dd < best.dd || (dd === best.dd && (zz < best.zz || (zz === best.zz && b < best.b))))
								best = { b, zz, dd };
						}
					}
				});
			}
			if (!best) continue;
			const first = harbours.length;
			const yard = wantYard && tryShipyard(best.b, best.zz, anchor);
			if (!(yard && !(ctx.islands && start)) && (wantBoat || wantYard)) tryBoat(best.b, best.zz, undefined, false, anchor);
			for (let k = first; k < harbours.length; k++) harbours[k].serves = z;
		}
	}
	if (ctx.islands) {
		// Every start's island must have a boat waiting on it: a shipyard
		// alone strands any AI that cannot buy one. A start whose island got
		// none above (its zone missed the shore, or the shore was taken) gets
		// one on any shore of that island; with none, the map cannot be played.
		const island = new Int32Array(W * H).fill(-1);
		let k = 0;
		for (let c0 = 0; c0 < W * H; c0++) {
			if (water[c0] || island[c0] >= 0) continue;
			const q = [c0];
			island[c0] = k;
			for (let h = 0; h < q.length; h++) {
				const c = q[h], x = c % W, y = (c / W) | 0;
				for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
					if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u] && island[v * W + u] < 0) { island[v * W + u] = k; q.push(v * W + u); }
			}
			k++;
		}
		// the islands each body's shore touches: a harbour on a lake inside
		// an island leads nowhere
		const touches = bodies.map(() => new Set());
		for (let c = 0; c < W * H; c++) {
			if (!water[c]) continue;
			const x = c % W, y = (c / W) | 0;
			for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
				if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u]) touches[id[c]].add(island[v * W + u]);
		}
		const outward = b => bodies[b].size >= MIN_BODY && touches[b].size >= 2;
		for (const s of playerStarts) {
			const home = island[s.y * W + s.x];
			if (home < 0 || harbours.some(h => h.kind === 'boat' && outward(h.body)
				&& h.boarding.some(c => island[c] === home))) continue;
			let ok = false;
			for (let b = 0; b < bodies.length && !ok; b++)
				if (outward(b) && touches[b].has(home)) ok = tryBoat(b, zone[s.y * W + s.x], d => island[d] === home, true);
			if (!ok) throw new Error('An island start has no shore a boat can use; lower the amount of water or pick another water layout.');
		}
	}
	if (hubCells.length) {
		// The crossroads island is reached by boat: some harbour on ground the players walk to has
		// to sail water that touches it. With none, one boat goes on any shore of that ground; with
		// no room for that either, the caller bridges the island as it was before (generate.js).
		const touchesHub = new Set();
		for (let c = 0; c < W * H; c++) {
			if (!water[c]) continue;
			const x = c % W, y = (c / W) | 0;
			for (const [u, v] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]])
				if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u] && hubPiece.has(landPiece[v * W + u])) touchesHub.add(id[c]);
		}
		if (!harbours.some(h => touchesHub.has(h.body) && h.boarding.some(ashore))) {
			let ok = false;
			for (const b of [...touchesHub].sort((a, c) => a - c))
				if (bodies[b].size >= MIN_BODY && !ok) ok = tryBoat(b, zone[hubCells[0]], ashore, true);
			if (!ok) throw new Error('The crossroads island has no shore a boat can sail from; the island is bridged instead.');
		}
	}
	const served = harbours.filter(h => h.serves !== undefined).length;
	if (harbours.length)
		console.error(`[gen] level ${l}: water harbours: `
			+ `${harbours.filter(h => h.kind === 'shipyard').length} shipyard(s), `
			+ `${harbours.filter(h => h.kind === 'boat').length} boat(s)`
			+ (served ? `, ${served} of them for zones off the shore` : ''));
	return harbours;
}

/**
 * Treasure and scenery on the water a harbour's boat can reach. Runs last.
 * ctx: { W, H, l, water, harbours, rng, p, objects, objectEntry }
 */
function fillWater(ctx) {
	const modPlaced = [], SAME_GAP = process.env.VMAPGEN_WATER_SAME_GAP !== undefined ? Number(process.env.VMAPGEN_WATER_SAME_GAP) : 8;
	const { W, H, l, water, harbours, rng, p, objects, objectEntry } = ctx;   // ctx.zone: the level's zone grid (the water portal check)
	if (!water || !harbours || !harbours.length) return 0;
	const mult = Number.isFinite(p.waterTreasure) ? p.waterTreasure : 1;
	const bmult = Number.isFinite(p.waterBuildings) ? p.waterBuildings : 1;
	// the water layer: land and everything already on the water is taken
	const wb = new Uint8Array(W * H);
	for (let c = 0; c < W * H; c++) if (!water[c]) wb[c] = OCCUPIED;
	for (const o of objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		for (const [x, y] of blockingCells(o.template, o.x, o.y))
			if (x >= 0 && y >= 0 && x < W && y < H) wb[y * W + x] |= OCCUPIED;
	}
	// keep every harbour's tile and the water around it open for the boat
	for (const h of harbours) {
		const x = h.cell % W, y = (h.cell / W) | 0;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if (u >= 0 && v >= 0 && u < W && v < H) wb[v * W + u] |= RESERVED;
			}
	}
	const { id, bodies } = waterBodies(water, W, H);
	let placed = 0, banksPlaced = 0, extraPlaced = 0, sitesPlaced = 0;
	const whirlpools = [];
	for (const b of [...new Set(harbours.map(h => h.body))].sort((a, c) => a - c)) {
		const seed = harbours.find(h => h.body === b).cell;
		// what a boat can reach, kept in one piece as things are placed
		const guard = makeConnectivityGuard(wb, 0, W, H, 0, seed);
		const cells = bodies[b].cells.slice();
		for (let i = cells.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [cells[i], cells[j]] = [cells[j], cells[i]]; }
		const area = bodies[b].size / 1000;
		const wanted = [];
		for (const [kind, rate] of TREASURE_RATES) {
			const n = area * rate * mult;
			const k = Math.floor(n) + (rng() < n - Math.floor(n) ? 1 : 0);
			for (let i = 0; i < k; i++) wanted.push(kind);
		}
		for (const [kind, rate] of BUILDING_RATES) {
			const n = area * rate * bmult;
			let k = Math.floor(n) + (rng() < n - Math.floor(n) ? 1 : 0);
			// a lone whirlpool leads nowhere: an odd count takes its partner
			if (kind === 'whirlpool') k += k % 2;
			for (let i = 0; i < k; i++) wanted.push(kind);
		}
		if (MOD_WATER.length && process.env.VMAPGEN_MOD_WATER !== '0') {
			const n = area * MOD_RATE * bmult;
			const k = Math.floor(n) + (rng() < n - Math.floor(n) ? 1 : 0);
			for (let i = 0; i < k; i++) wanted.push('modWater');
		}
		const kelp = Math.round(area * SCENERY_RATE.kelp), rocks = Math.round(area * SCENERY_RATE.blocking);
		for (let i = 0; i < kelp; i++) wanted.push('kelp');
		for (let i = 0; i < rocks; i++) wanted.push('blocking');
		let cursor = 0;
		const sceneryOf = kind => templatesOf('waterScenery').filter(t =>
			kind === 'kelp' ? t.id === 125 : t.id !== 125);
		for (const kind of wanted) {
			let modPick = null;
			if (kind === 'modWater') {
				let r = rng() * MOD_WATER.reduce((a, m) => a + m.weight, 0);
				modPick = MOD_WATER.find(m => (r -= m.weight) < 0) || MOD_WATER[0];
			}
			const pool = modPick ? [modPick] : kind === 'kelp' || kind === 'blocking' ? sceneryOf(kind) : templatesOf(kind);
			if (!pool.length) continue;
			const entry = modPick ? { template: modPick.tpl } : pool[(rng() * pool.length) | 0];
			const tpl = entry.template;
			for (let tries = 0; tries < cells.length; tries++) {
				const c = cells[(cursor + tries) % cells.length];
				const x = c % W, y = (c / W) | 0;
				if (!inMask(tpl, x, y, W, H)) continue;
				// every masked cell on this water body (scenery art over land
				// would read as a rock on the beach)
				let onWater = true;
				for (let r = 0; r < tpl.mask.length && onWater; r++)
					for (let i = 0; i < tpl.mask[r].length; i++) {
						const u = x - (tpl.mask[r].length - 1 - i), v = y - (tpl.mask.length - 1 - r);
						if (!water[v * W + u] || id[v * W + u] !== b) { onWater = false; break; }
						// and off the shoreline: the shore pass after this one turns some coastal water to land, and a sea chest stood on
						// the beach (MapGen Dev's water-objects on 3b5987a, coast108 seeds 1 and 2 and cont108 seed 1, once every sea was
						// stocked). Blocking scenery may still touch the coast. VMAPGEN_SEA_OFF_SHORE=0 lets the rest touch it too.
						// kelp too (the player, 2026-11-02, item 26: "kelp patch floating on the shore", its tail over the sand beside a chest): it is water-only
						// decoration and the shore pass turned the water under its edge to beach. VMAPGEN_KELP_OFF_SHORE=0 lets kelp touch the coast again.
						if ((kind !== 'kelp' || process.env.VMAPGEN_KELP_OFF_SHORE !== '0') && kind !== 'blocking' && process.env.VMAPGEN_SEA_OFF_SHORE !== '0')
							for (let dy = -1; dy <= 1 && onWater; dy++) for (let dx = -1; dx <= 1; dx++) {
								const nu = u + dx, nv = v + dy;
								if (nu < 0 || nv < 0 || nu >= W || nv >= H || !water[nv * W + nu]) { onWater = false; break; }
							}
						if (!onWater) break;
					}
				if (!onWater || !footprintFits(tpl, x, y, 0, W, H, wb)) continue;
				const walls = blockingCells(tpl, x, y).map(([u, v]) => v * W + u);
				// kelp blocks nothing, so footprintFits waves it through anywhere:
				// keep its art off cells another object or a harbour uses
				if (!walls.length) {
					let clear = true;
					for (let r = 0; r < tpl.mask.length && clear; r++)
						for (let i = 0; i < tpl.mask[r].length; i++) {
							const u = x - (tpl.mask[r].length - 1 - i), v = y - (tpl.mask.length - 1 - r);
							if (wb[v * W + u] & (OCCUPIED | RESERVED)) { clear = false; break; }
						}
					if (!clear) continue;
				}
				if (walls.length && !guard.accepts(walls)) continue;
				// a visit needs open water beside it that a boat can reach
				const vis = visitableCells(tpl, x, y);
				if (vis.length) {
					let ok = false;
					for (const [vx, vy] of vis)
						for (const [dx, dy] of allowedDirs(tpl)) {
							const u = vx + dx, v = vy + dy;
							if (u < 0 || v < 0 || u >= W || v >= H) continue;
							const n = v * W + u;
							if (!walls.includes(n) && !(wb[n] & OCCUPIED) && guard.reachable[n]) { ok = true; break; }
						}
					if (!ok) continue;
				}
				const [type, subtype] = modPick ? [modPick.type, modPick.subtype] : identity(entry);
					if (modPick && SAME_GAP > 0 && modPlaced.some(q => q.k === `${type}:${subtype}` && Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) < SAME_GAP)) continue;
				objects.push(objectEntry(type, x, y, l, tpl, subtype));
				if (modPick) { objects[objects.length - 1].mod = modPick.mod; modPlaced.push({ k: `${type}:${subtype}`, x, y }); }
				if (type === 'whirlpool') whirlpools.push(objects[objects.length - 1]);
				footprintBlock(tpl, x, y, 0, W, H, wb);
				if (walls.length) guard.refresh();
				else
					for (let r = 0; r < tpl.mask.length; r++)
						for (let i = 0; i < tpl.mask[r].length; i++)
							wb[(y - (tpl.mask.length - 1 - r)) * W + x - (tpl.mask[r].length - 1 - i)] |= RESERVED;
				// pickups keep a cell of open water around them
				if (vis.length)
					for (const [vx, vy] of vis)
						for (let dy = -1; dy <= 1; dy++)
							for (let dx = -1; dx <= 1; dx++) {
								const u = vx + dx, v = vy + dy;
								if (u >= 0 && v >= 0 && u < W && v < H) wb[v * W + u] |= RESERVED;
							}
				placed++;
				cursor = (cursor + tries + 1) % cells.length;
				break;
			}
		}
		// no two of one kind of mod water object within 8 tiles of each other (the player, 2026-11-13, S193: "two of the same kinds of water building next to
		// each other (modded content)"; two Temple of the Sea banks 3 tiles apart on his Headquarters seed 376966728). VMAPGEN_WATER_SAME_GAP=0 off.
		// water banks: own stream, off-shore by a tile, the visit reached by a boat, the sea kept in one piece. VMAPGEN_MOD_WATER_BANKS=0 off.
		for (const G of [{ list: MOD_WATER_BANKS, rate: MOD_BANK_RATE, salt: 0xba4c, on: process.env.VMAPGEN_MOD_WATER_BANKS !== '0' }, { list: MOD_WATER_EXTRA, rate: MOD_EXTRA_RATE, salt: 0x5ea1, on: process.env.VMAPGEN_MOD_WATER_EXTRA !== '0' }, { list: MOD_WATER_SITES, rate: MOD_SITE_RATE, salt: 0x517e, on: process.env.VMAPGEN_MOD_WATER_SITES !== '0' }]) if (G.list.length && G.on) {
			const MOD_LIST = G.list;
			let h = ((Number(ctx.seed || (p && p.seed)) || 1) * 2654435761 + b * 40503 + G.salt) >>> 0 || 1;
			const brng = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
			const n = area * G.rate, k = Math.floor(n) + (brng() < n - Math.floor(n) ? 1 : 0);
			for (let i = 0; i < k; i++) {
				let r = brng() * MOD_LIST.reduce((a2, m) => a2 + m.weight, 0);
				const m = MOD_LIST.find(q => (r -= q.weight) < 0) || MOD_LIST[0], tpl = m.tpl;
				const start = (brng() * cells.length) | 0;
				for (let tries = 0; tries < cells.length; tries++) {
					const c = cells[(start + tries) % cells.length], x = c % W, y = (c / W) | 0;
					if (!inMask(tpl, x, y, W, H)) continue;
					let ok = true;
					for (let rr = 0; rr < tpl.mask.length && ok; rr++) for (let ii = 0; ii < tpl.mask[rr].length && ok; ii++) {
						const u = x - (tpl.mask[rr].length - 1 - ii), v = y - (tpl.mask.length - 1 - rr);
						for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) { const nu = u + dx, nv = v + dy; if (nu < 0 || nv < 0 || nu >= W || nv >= H || !water[nv * W + nu] || id[nv * W + nu] !== b) { ok = false; break; } }
					}
					if (!ok || !footprintFits(tpl, x, y, 0, W, H, wb)) continue;
					const walls = blockingCells(tpl, x, y).map(([u, v]) => v * W + u);
					if (walls.length && !guard.accepts(walls)) continue;
					const vis = visitableCells(tpl, x, y);
					if (vis.length && !vis.some(([vx, vy]) => allowedDirs(tpl).some(([dx, dy]) => { const u = vx + dx, v = vy + dy; if (u < 0 || v < 0 || u >= W || v >= H) return false; const q = v * W + u; return !walls.includes(q) && !(wb[q] & OCCUPIED) && guard.reachable[q]; }))) continue;
					if (SAME_GAP > 0 && modPlaced.some(q => q.k === `${m.type}:${m.subtype}` && Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) < SAME_GAP)) continue;
						objects.push(objectEntry(m.type, x, y, l, tpl, m.subtype));
					objects[objects.length - 1].mod = m.mod;
					footprintBlock(tpl, x, y, 0, W, H, wb);
					if (walls.length) guard.refresh();
					for (const [vx, vy] of vis) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = vx + dx, v = vy + dy; if (u >= 0 && v >= 0 && u < W && v < H) wb[v * W + u] |= RESERVED; }
					modPlaced.push({ k: `${m.type}:${m.subtype}`, x, y });
					placed++; if (G.list === MOD_WATER_BANKS) banksPlaced++; else if (G.list === MOD_WATER_SITES) sitesPlaced++; else extraPlaced++;
					break;
				}
			}
		}
	}
	// a water portal pair between the two largest seas that both have a harbour; own stream. VMAPGEN_MOD_WATER_PORTALS=0 off.
	if (MOD_WATER_PORTALS.length && process.env.VMAPGEN_MOD_WATER_PORTALS !== '0') {
		const seas = [...new Set(harbours.map(q => q.body))].filter(b => bodies[b].size >= 400).sort((a2, c) => bodies[c].size - bodies[a2].size).slice(0, 2);
		// the pair joins no zones that were not linked already (the Reviewer, 11-03: a land monolith pair gets a guard, a water pair cannot):
		// it is placed only when one sea's shore zones are all on the other's, so no zone gains a sea route to a zone it could not sail to
		const shore = b => { const z = new Set(); if (!ctx.zone) return z; for (const c of bodies[b].cells) { const x = c % W, y = (c / W) | 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < W && v < H && !water[v * W + u] && ctx.zone[v * W + u] >= 0) z.add(ctx.zone[v * W + u]); } } return z; };
		const zA = seas.length === 2 ? shore(seas[0]) : new Set(), zB = seas.length === 2 ? shore(seas[1]) : new Set(), both = [...zA].filter(z => zB.has(z));
		// one sea's shore zones all on the other's (the Reviewer: sharing one zone let a boat from zone 2 land in zone 1 with no fight)
		const subset = zA.size && zB.size && ([...zB].every(z => zA.has(z)) || [...zA].every(z => zB.has(z)));
		if (seas.length === 2) console.error(`[gen] level ${l}: water portal check: shore zones of the two largest seas [${[...zA].sort((a2, c) => a2 - c)}] and [${[...zB].sort((a2, c) => a2 - c)}], shared [${both}]${subset ? '' : ': no pair (one shore is not inside the other, so it would join zones not linked already)'}`);
		if (seas.length === 2 && subset) {
			let h = ((Number(ctx.seed || (p && p.seed)) || 1) * 2654435761 + 0x9047) >>> 0 || 1;
			const prng = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
			const m = MOD_WATER_PORTALS[(prng() * MOD_WATER_PORTALS.length) | 0], tpl = m.tpl, spots = [];
			for (const b of seas) {
				const guard = makeConnectivityGuard(wb, 0, W, H, 0, harbours.find(q => q.body === b).cell);
				const cells = bodies[b].cells, start = (prng() * cells.length) | 0;
				for (let tries = 0; tries < cells.length; tries++) {
					const c = cells[(start + tries) % cells.length], x = c % W, y = (c / W) | 0;
					if (!inMask(tpl, x, y, W, H)) continue;
					let ok = true;
					for (let rr = 0; rr < tpl.mask.length && ok; rr++) for (let ii = 0; ii < tpl.mask[rr].length && ok; ii++) { const u = x - (tpl.mask[rr].length - 1 - ii), v = y - (tpl.mask.length - 1 - rr); for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) { const nu = u + dx, nv = v + dy; if (nu < 0 || nv < 0 || nu >= W || nv >= H || !water[nv * W + nu] || id[nv * W + nu] !== b) { ok = false; break; } } }
					if (!ok || !footprintFits(tpl, x, y, 0, W, H, wb)) continue;
					const walls = blockingCells(tpl, x, y).map(([u, v]) => v * W + u);
					if (walls.length && !guard.accepts(walls)) continue;
					const vis = visitableCells(tpl, x, y);
					if (!vis.some(([vx, vy]) => allowedDirs(tpl).some(([dx, dy]) => { const u = vx + dx, v = vy + dy; if (u < 0 || v < 0 || u >= W || v >= H) return false; const q = v * W + u; return !walls.includes(q) && !(wb[q] & OCCUPIED) && guard.reachable[q]; }))) continue;
					spots.push([x, y]); break;
				}
			}
			if (spots.length === 2) {
				for (const [x, y] of spots) { if (SAME_GAP > 0 && modPlaced.some(q => q.k === `${m.type}:${m.subtype}` && Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) < SAME_GAP)) continue;
						objects.push(objectEntry(m.type, x, y, l, tpl, m.subtype)); objects[objects.length - 1].mod = m.mod; footprintBlock(tpl, x, y, 0, W, H, wb); placed++; }
				console.error(`[gen] level ${l}: a water portal pair (${m.subtype}) between the two largest seas, ${bodies[seas[0]].size} and ${bodies[seas[1]].size} tiles`);
			}
		}
	}
	// whirlpools throw a ship to one another, any body of water to any other:
	// one whose partner found no room would lead nowhere, so it goes too
	if (whirlpools.length % 2) {
		objects.splice(objects.indexOf(whirlpools.pop()), 1);
		placed--;
	}
	if (placed) console.error(`[gen] level ${l}: ${placed} object(s) on the water${banksPlaced ? `, ${banksPlaced} of them mods' water banks` : ''}${extraPlaced ? `, ${extraPlaced} mods' water decor and pickups` : ''}${sitesPlaced ? `, ${sitesPlaced} mods' water sites` : ''}`);
	return placed;
}

/**
 * Island maps (water W3): one link per harbour, from its boarding ground to
 * every land cell beside the water it sails (a landing). The links feed
 * followLinks and sweepStranded, which then treat a boat the way they treat
 * a portal pair. Each link is [boarding, shore, true (one way), kind].
 */
function sailLinksFor(harbours, water, W, H) {
	if (!harbours || !harbours.length) return [];
	const { id } = waterBodies(water, W, H);
	const shoreOf = new Map();
	for (let c = 0; c < W * H; c++) {
		if (water[c]) continue;
		const x = c % W, y = (c / W) | 0, seen = new Set();
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const u = x + dx, v = y + dy;
				if ((!dx && !dy) || u < 0 || v < 0 || u >= W || v >= H || !water[v * W + u]) continue;
				const b = id[v * W + u];
				if (seen.has(b)) continue;
				seen.add(b);
				if (!shoreOf.has(b)) shoreOf.set(b, []);
				shoreOf.get(b).push(c);
			}
	}
	return harbours.map(h => [h.boarding, shoreOf.get(h.body) || [], true, h.kind]);
}

/**
 * The harbours as they stand when the sea is stocked: later passes take shipyards away or shut them in, and a lake whose only one was gone still got its chests and wrecks (Jebus Cross 108x108, Lakes, three players, 2026-12-25).
 * A harbour counts when its boat or shipyard is there and a hero comes to it (waysOver(water): heroways.js with only these seas sailed; waysFrom(start): on foot from one start alone). A sea left with none gets a boat on the free shore tile nearest a start, and with no such tile stays empty.
 * ctx: { W, H, l, water, harbours, objects, objectEntry, playerStarts, blocked, waysOver, held }; returns { harbours, boats, dry }.
 */
function mendHarbours(ctx) {
	const { W, H, l, water, harbours, objects, objectEntry, playerStarts, blocked, waysOver, held = () => false } = ctx, base = l * W * H, { id, bodies } = waterBodies(water, W, H), out = { harbours: [], boats: 0, dry: 0 };
	const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, here = objects.filter(o => (o.l || 0) === l && o.template && o.template.mask), taken = new Set();
	for (const o of here) for (const [x, y] of blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y))) if (inb(x, y)) taken.add(y * W + x);
	const beside = c => { const r = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && inb(c % W + dx, ((c / W) | 0) + dy)) r.push(((c / W | 0) + dy) * W + c % W + dx); return r; };
	const boatTpl = templatesOf('boat')[0], near = c => Math.min(Infinity, ...playerStarts.map(s => (s.x - c % W) ** 2 + (s.y - ((c / W) | 0)) ** 2));
	const want = new Set(harbours.map(h => h.body)), sailed = new Set(); let ways = null;
	const comes = c => !water[c] && (ways.reached(c) || ways.sails(c));
	const standing = () => {
		const live = [];
		for (const o of here) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) {
			if (o.type === 'boat' && inb(vx, vy) && water[vy * W + vx] && beside(vy * W + vx).some(comes)) live.push({ body: id[vy * W + vx], cell: vy * W + vx });
			if (o.type === 'shipyard' && allowedDirs(o.template).some(([dx, dy]) => inb(vx + dx, vy + dy) && comes((vy + dy) * W + vx + dx))) {
				const t = LAUNCH.map(([dx, dy]) => [vx + dx, vy + dy]).find(([x, y]) => inb(x, y) && water[y * W + x]);
				if (t) live.push({ body: id[t[1] * W + t[0]], cell: t[1] * W + t[0] });
			}
		}
		return live;
	};
	// a sea counts once its harbour is come to on foot or over the seas counted before it: a shipyard only its own sea leads to launches no boat (Headquarters 108x108, Lakes)
	for (;;) {
		ways = waysOver(c => !!water[c] && sailed.has(id[c]));
		const live = standing().filter(h => !sailed.has(h.body));
		if (live.length) {
			for (const b of new Set(live.map(h => h.body))) {
				sailed.add(b); if (!want.has(b)) continue;
				const stand = live.filter(h => h.body === b), old = harbours.filter(h => h.body === b && stand.some(s => s.cell === h.cell));
				out.harbours.push(...(old.length ? old : [{ ...harbours.find(h => h.body === b), cell: stand[0].cell }]));
			}
			continue;
		}
		let best = null;
		for (const b of want) if (!sailed.has(b)) for (const w of bodies[b].cells) {
			if (taken.has(w)) continue;
			const ax = w % W + 1, ay = (w / W) | 0; if (!inMask(boatTpl.template, ax, ay, W, H)) continue;
			for (const d of beside(w)) if (comes(d) && !taken.has(d) && !(blocked[base + d] & OCCUPIED) && !held(d)) { const n = near(d); if (!best || n < best.n) best = { n, w, ax, ay, b }; }
		}
		if (!best) break;
		const [type, subtype] = identity(boatTpl), e = objectEntry(type, best.ax, best.ay, l, boatTpl.template, subtype); objects.push(e); here.push(e); taken.add(best.w); out.boats++;
		out.harbours.push({ ...harbours.find(h => h.body === best.b), cell: best.w, kind: 'boat' }); sailed.add(best.b);
	}
	out.dry = [...want].filter(b => !sailed.has(b)).length;
	// and no start is left on its island: one that walks to no other start, no gate, no portal, no boat and no shipyard gets a boat on its own shore (Islands 36x36, two players, seed 5: its boat lay behind scenery)
	if (ctx.waysFrom) for (const s of playerStarts) {
		const foot = ctx.waysFrom(s), door = o => visitableCells(o.template, o.x, o.y).some(([vx, vy]) => (o.type === 'boat' ? beside(vy * W + vx) : allowedDirs(o.template).filter(([dx, dy]) => inb(vx + dx, vy + dy)).map(([dx, dy]) => (vy + dy) * W + vx + dx)).some(c => !water[c] && foot.reached(c)));
		if (here.some(o => (/^(boat|shipyard|subterraneanGate|monolith\w*)$/.test(o.type) || (/^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && Math.max(Math.abs(o.x - s.x), Math.abs(o.y - s.y)) > 3)) && door(o))) continue;
		let best = null;
		bodies.forEach((body, b) => {
			if (body.size < MIN_BODY) return;
			for (const w of body.cells) {
				if (taken.has(w)) continue;
				const ax = w % W + 1, ay = (w / W) | 0; if (!inMask(boatTpl.template, ax, ay, W, H)) continue;
				for (const d of beside(w)) if (!water[d] && foot.reached(d) && !taken.has(d) && !(blocked[base + d] & OCCUPIED) && !held(d)) { const n = body.size < 60 ? 1e9 : (s.x - d % W) ** 2 + (s.y - ((d / W) | 0)) ** 2; if (!best || n < best.n) best = { n, w, ax, ay }; }
			}
		});
		if (!best) { out.stuck = (out.stuck || 0) + 1; continue; }
		const [type, subtype] = identity(boatTpl), e = objectEntry(type, best.ax, best.ay, l, boatTpl.template, subtype); objects.push(e); here.push(e); taken.add(best.w); out.freed = (out.freed || 0) + 1;
	}
	return out;
}

module.exports = { mendHarbours, setModWaterBanks, setModWaterExtra, setModWaterSites, setModWaterPortals, placeHarbours, fillWater, waterBodies, sailLinksFor, setModWater, MIN_BODY };
