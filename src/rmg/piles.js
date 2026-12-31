/**
 * piles.js - the engine's treasure piles, simulated (VCMI lib/rmg/modificators
 * TreasurePlacer.cpp and ObjectDistributor.cpp).
 *
 * A template zone's treasure comes in piles. For each band {min, max,
 * density}, richest first, the engine asks for floor(tiles * density / 400)
 * of them and builds each with prepareTreasurePile: a desired value drawn in
 * [min, max], then objects drawn by rarity from those worth between a quarter
 * of what is left and all of it, until less than 100 is left, with an even
 * chance to stop each time the pile has reached min. A pile is worth what its
 * objects add up to, which is at most the value drawn and often not far over
 * min, and that sum is what the engine guards (isGuardNeededForTreasure,
 * ObjectManager::addGuard). A pile holds at most one object that cannot be
 * visited from the top (a bank, a dwelling, a shrine), and every object's zone
 * limit is spent as the zone's piles take it.
 */
'use strict';

// config/randomMap.json
const PRISON_VALUES = [2500, 5000, 10000, 20000, 30000];
const SCROLL_VALUES = [500, 2000, 3000, 4000, 5000];
const PANDORA = { gold: 5000, experience: 6000, spells: 2500, school: 15000, spell60: 30000,
	creatures: [5000, 7000, 9000, 12000, 16000, 21000, 27000] };
const SEER_HUT_VALUE = 500;
// config/randomMap.json quests.rewardValue: the experience and gold seer huts, one of each per value
const QUEST_REWARD_VALUES = [5000, 10000, 15000, 20000];

// TreasurePlacer::addCommonObjects leaves these to their own add functions
const OWN_POOL = new Set(['prison', 'creatureGeneratorCommon', 'creatureGeneratorSpecial',
	'spellScroll', 'pandoraBox', 'pandora', 'seerHut']);
// H3 templates come from OBJECTS.TXT, and ObjectTemplate::readTxt makes one
// visitable from the top only for class 2-5 (creature, hero, artifact,
// resource: the chest is class 5, the Pandora's box 4) and 15 named objects
// (isOnVisitableFromTopList); everything else is visited from below
const H3_TOP = new Set(['resource', 'randomResource', 'treasureChest', 'artifact', 'randomArtifact',
	'randomArtifactTreasure', 'randomArtifactMinor', 'randomArtifactMajor', 'randomArtifactRelic',
	'spellScroll', 'pandoraBox', 'flotsam', 'seaChest', 'shipwreckSurvivor', 'buoy', 'oceanBottle',
	'boat', 'whirlpool', 'garrisonHorizontal', 'garrisonVertical', 'scholar', 'campfire',
	'borderGuard', 'borderGate', 'questGuard', 'corpse']);
// core objects whose H3 templates allow only water
const H3_WATER = new Set(['flotsam', 'seaChest', 'shipwreckSurvivor', 'buoy', 'oceanBottle',
	'shipwreck', 'derelictShip', 'sirens', 'mermaid', 'magellansMaps', 'whirlpool']);

const topVisitable = t => !(t.raw && Array.isArray(t.raw.visitableFrom))
	|| String(t.raw.visitableFrom[0] || '').charAt(1) === '+';

/** The kind a template's bannedCategories calls an object by (TreasurePlacer::ObjectPool::getObjectCategory). What pays out resources, artifacts or bonuses is not told apart from the others here: they are 'other'. */
function categoryOf(o) {
	const h = o.handler;
	if (h === 'bank' || o.ownGuards) return 'creatureBank';
	if (/^(dwelling|randomDwelling)$/.test(h)) return 'dwelling';
	if (/^(resource|randomResource)$/.test(h) || /^(treasureChest|campfire|windmill|waterWheel|mysticalGarden|leanTo|wagon)$/.test(o.type)) return 'resource';
	if (h === 'randomArtifact' || /^randomArtifact/.test(o.type)) return 'randomArtifact';
	if (h === 'mine') return 'resourceGenerator';
	return 'other';
}

const bareName = s => String(s).replace(/^.*:/, '');
/** Whether pool entry e is the object a template names: type with or without its mod ('hota.mapobjects:townGate'), and the subtype where one is given. */
const isNamed = (e, type, subtype) => bareName(e.type) === bareName(type) && (!String(type).includes(':') || String(type).startsWith('core:') || String(e.key).startsWith(`${String(type).split(':')[0]}:`))
	&& (subtype === undefined || subtype === null || bareName(e.subtype) === bareName(subtype));

/**
 * A zone's own choice of objects, as VCMI's templates write it (`customObjects`, docs/modders/Random_Map_Template.md; ObjectConfig.cpp, ObjectPool::patchWithZoneConfig): bannedCategories and bannedObjects (a map, or the list of 1.6)
 * leave the pool, commonObjects ({ type, subtype, rmg: { value, rarity, zoneLimit } }) stand in it with their own numbers and no other way. Ours read none of it: every template drew from the whole pool (S829: Golems Aplenty 32 creature
 * banks a map, its scenario one). requiredObjects is not read yet.
 * Returns { banned(category), pool(entries) }.
 */
function ownObjects(custom) {
	const cats = new Set((custom && custom.bannedCategories) || []), all = cats.has('all'), names = [], c = (custom && custom.commonObjects) || [];
	const b = (custom && custom.bannedObjects) || {};
	if (Array.isArray(b)) for (const n of b) { const [, type, sub] = /^((?:[^:]*:)?[^.]+)(?:\.(.+))?$/.exec(String(n)) || []; if (type) names.push([type, sub]); }
	else for (const [type, v] of Object.entries(b)) { if (v === true) names.push([type]); else if (v && typeof v === 'object') for (const [sub, on] of Object.entries(v)) if (on) names.push([type, sub]); }
	const banned = category => all || cats.has(category);
	// kinds with a pool of their own (dwellings by their creature, prisons, boxes, scrolls, seer huts) are banned by the bare name of their type
	const out = type => names.some(([t, sub]) => !sub && bareName(t) === type);
	return { banned, out, pool: entries => {
		if (!custom) return entries;
		const own = c.filter(o => o && o.type && o.rmg).flatMap(o => { const e = entries.filter(q => isNamed(q, o.type, o.subtype)); return (o.subtype === undefined ? e.slice(0, 1) : e).map(q => ({ ...q, value: o.rmg.value || 0, probability: o.rmg.rarity || 0, zoneLimit: o.rmg.zoneLimit || undefined, mapLimit: undefined })); });
		return entries.filter(e => !banned(e.category) && !names.some(([t, s]) => isNamed(e, t, s)) && !c.some(o => o && o.type && isNamed(e, o.type, o.subtype))).concat(own);
	} };
}

/**
 * Every object the engine's common pool can take, from the asset index:
 * non-static, an rmg value, not one of the objects with a pool of their own.
 * Core objects follow their H3 templates; a mod's follow its own. useMods
 * false keeps core only, as a map that declares no mods does.
 * h3rows (h3data.js h3TerrainRows): each OBJECTS.TXT row's terrains, for the
 * ground an object may stand on. The engine takes an object into a zone's pool
 * only if one of its templates can stand on the zone's terrain
 * (TreasurePlacer::addCommonObjects, ObjectTemplate::canBePlacedAt). The core
 * campfire has only H3 rows that name a few terrains each, so every zone on a
 * mod's terrain without campfire art of its own has none, where our piles drew
 * 3.1 times the corpus's campfires.
 * Returns [{ key, type, value, probability, zoneLimit, mapLimit, large, water,
 * terrains }], water 'only' | 'never', terrains null for any land or the
 * lowercase names of those it may stand on.
 */
function commonPool(objects, useMods = true, h3rows = null) {
	const out = [];
	for (const [key, o] of objects) {
		// a dwelling is no common object, but a template may name one with numbers of its own (ownObjects): kept with none, it is in no draw else
		const named = !o.overrides && /^(randomDwellingLvl|creatureGeneratorCommon|creatureGeneratorSpecial)$/.test(o.type);
		if (!named && (o.overrides || !o.rmg || !(o.rmg.value > 0) || o.handler === 'static')) continue;
		if (!named && OWN_POOL.has(o.type)) continue;
		const core = String(key).startsWith('core:');
		if (!core && !useMods) continue;
		let large, water, tpls = null;
		if (core) {
			large = !H3_TOP.has(o.type);
			water = H3_WATER.has(o.type) ? 'only' : 'never';
			// what its config and the mods add to the game's own rows (a skeleton for the corpse on dirt)
			const own = (o.templates || []).filter(t => t.raw && t.raw.animation && Array.isArray(t.raw.mask) && t.raw.mask.length);
			if (own.length) tpls = own.map(t => ({ animation: t.raw.animation, mask: t.raw.mask, visitableFrom: t.raw.visitableFrom || ['+++', '+-+', '+++'], allowedTerrains: t.allowedTerrains || null }));
		} else {
			const own = (o.templates || []).filter(t => t.raw && t.raw.animation);
			if (!own.length) continue;   // the engine needs a template to place it
			// the mod's own templates, as the engine writes them into a map, for placing a kind ours has no art for
			tpls = own.filter(t => Array.isArray(t.raw.mask) && t.raw.mask.length).map(t => ({ animation: t.raw.animation, mask: t.raw.mask,
				visitableFrom: t.raw.visitableFrom || ['---', '+-+', '+++'], allowedTerrains: t.allowedTerrains || null }));
			large = own.some(t => !topVisitable(t));
			const onWater = t => Array.isArray(t.allowedTerrains) && t.allowedTerrains.length === 1
				&& t.allowedTerrains[0] === 'water';
			water = own.every(onWater) ? 'only' : 'never';
		}
		out.push({ key, type: o.type, subtype: o.subtype, core, handler: o.handler, removable: !!o.removable, category: categoryOf(o), classIndex: o.classIndex, subIndex: o.subIndex,
			value: named ? 0 : o.rmg.value, probability: named ? 0 : o.rmg.rarity || 0, ...(named ? { named } : {}),
			zoneLimit: named ? undefined : o.rmg.zoneLimit, mapLimit: named ? undefined : o.rmg.mapLimit, large, water, terrains: groundsOf(o, h3rows), tpls });
	}
	return out;
}

/**
 * Where an object may stand: null for any land, else the lowercase names of the
 * terrains its templates allow, its config's and mods' (none listed is any
 * land, ObjectTemplate::readJson) and its OBJECTS.TXT rows (a row allowing all
 * eight land terrains is any land). An object with neither is taken as any land.
 */
function groundsOf(o, h3rows) {
	const names = new Set();
	let known = false;
	for (const t of o.templates || []) {
		if (!t.raw || !t.raw.animation) continue;
		known = true;
		if (!t.allowedTerrains) return null;
		for (const n of t.allowedTerrains) names.add(String(n).slice(String(n).lastIndexOf(':') + 1).toLowerCase());
	}
	const rows = h3rows && o.classIndex !== undefined ? h3rows.get(`${o.classIndex}.${o.subIndex}`) : null;
	for (const r of rows || []) {
		known = true;
		if (r.anyLand) return null;
		for (const n of r.terrains) names.add(n);
	}
	return known ? [...names] : null;
}

/**
 * Deals the objects that have a limit a map to its zones, as the engine does before any zone is filled (ObjectDistributor::distributeLimitedObjects; S052, the player: "let's do a full scan for any buildings not placed on my map"): among the
 * zones whose ground has a template for it and whose richest band reaches its value, in a shuffled order, each the limit left over the zones left, rounded up, never above the zone limit. Ours divided by the number of the map's
 * towns, whatever the zones' ground: the Sorceress Castle (4 a map, grass and dirt) stood on 0 of 48 Jebus Cross and Headquarters maps, on 14 of 40 of the engine's.
 * zones: [{ terrain, maxValue }], terrain the lowercase name. Returns one Map per zone, object key -> count.
 */
function shareLimits(common, zones, rng) {
	const dealt = zones.map(() => new Map());
	for (const e of common) {
		if (e.mapLimit === undefined || e.water === 'only') continue;
		const fit = zones.map((z, i) => i).filter(i => e.value <= (zones[i].maxValue || 0) && (!e.terrains || e.terrains.includes(zones[i].terrain)));
		for (let i = fit.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [fit[i], fit[j]] = [fit[j], fit[i]]; }
		let left = e.mapLimit;
		fit.forEach((z, k) => { const n = Math.min(Math.ceil(left / (fit.length - k)), e.zoneLimit === undefined ? Infinity : e.zoneLimit); if (n > 0) { dealt[z].set(e.key, n); left -= n; } });
	}
	return dealt;
}

/**
 * The pool one zone's piles draw from, each entry with its own count left.
 * common: commonPool's list. opts:
 *   maxValue    the zone's richest band's max (TreasurePlacer drops dearer objects)
 *   water       the zone is a water zone (no dwellings, boxes or scrolls)
 *   dwellings   the zone faction's dwellings [{ value, prob, fromRmg }], priced
 *               as generate.js prices them, before the native-zone modifier
 *   creatures   the zone faction's creatures [{ aiValue, level }] (the creature boxes)
 *   nativeZones, totalZones   zones of the zone's faction, and all zones
 *   mapZones    zones sharing a map-limited object (default totalZones)
 *   prisons     the zone's prison allowance (default 1)
 *   seerHuts    quest artifacts the zone has room for (default 1; 0 without links)
 *   terrain     the zone's terrain, its lowercase name: an object none of whose
 *               templates can stand there is left out (commonPool's terrains)
 *   custom      the zone's `customObjects`, as VCMI's templates write it (ownObjects)
 * rng: for the map-limited objects' share. Sorted by value, as the engine sorts.
 */
function zonePool(common, opts = {}, rng = Math.random) {
	const maxValue = opts.maxValue || 0;
	const water = !!opts.water;
	const total = opts.totalZones || 1, native = opts.nativeZones || 0;
	const pool = [], own = ownObjects(opts.custom);
	const add = (e, left) => { if (left > 0 && e.value > 0 && e.value <= maxValue) pool.push({ ...e, left }); };
	for (const e of own.pool(common)) {
		if (water ? e.water === 'never' : e.water === 'only') continue;
		if (opts.terrain && e.terrains && !e.terrains.includes(opts.terrain)) continue;
		if (e.mapLimit !== undefined) {
			// what this zone was dealt before any zone was filled (shareLimits)
			if (opts.limits) { add(e, opts.limits.get(e.key) || 0); continue; }
			// without that: ObjectDistributor: ceil(limit / zones) to each zone that can take it, in
			// a shuffled order until the limit runs out; one zone gets it at that rate
			const zones = opts.mapZones || total;
			const per = Math.ceil(e.mapLimit / zones);
			const share = Math.min(1, e.mapLimit / (per * zones));
			if (!(per > 0) || rng() >= share) continue;
			add(e, Math.min(per, e.zoneLimit === undefined ? Infinity : e.zoneLimit));
			continue;
		}
		add(e, e.zoneLimit === undefined ? Infinity : e.zoneLimit);
	}
	if (!water) {
		// addDwellings: value x (1 + native / all + native / 2)
		const mod = 1 + native / total + native / 2;
		for (const d of own.banned('dwelling') ? [] : opts.dwellings || []) {
			if (d.fromRmg && d.value > maxValue) continue;
			add({ key: 'dwelling', type: 'dwelling', value: Math.floor(d.value * mod), probability: d.prob, large: true, dw: d.dw }, Infinity);
		}
		// addPandoraBoxes
		const box = !own.banned('pandorasBox') && !own.out('pandoraBox');
		for (let i = 1; box && i < 5; i++) {
			add({ key: 'pandoraGold', type: 'pandoraBox', value: i * PANDORA.gold, probability: 5, large: false }, Infinity);
			add({ key: 'pandoraExperience', type: 'pandoraBox', value: i * PANDORA.experience, probability: 20, large: false }, Infinity);
		}
		for (const c of box ? opts.creatures || [] : []) {
			const n = creatureCount(c);
			if (n) add({ key: 'pandoraCreatures', type: 'pandoraBox', value: Math.floor(c.aiValue * n * (1 + native / total)), probability: 3, large: false, creature: c.id, amount: n }, Infinity);
		}
		// S253: each entry carries what the box will hold (the spell level, the school, the creature and its amount), so the generator builds the box the pile drew
		for (let i = 1; box && i <= 5; i++)
			add({ key: 'pandoraSpells', type: 'pandoraBox', value: (i + 1) * PANDORA.spells, probability: 2, large: false, spellLevel: i }, Infinity);
		for (let i = 0; box && i < 4; i++)
			add({ key: 'pandoraSchool', type: 'pandoraBox', value: PANDORA.school, probability: 2, large: false, school: ['air', 'earth', 'fire', 'water'][i] }, Infinity);
		if (box) add({ key: 'pandoraSpell60', type: 'pandoraBox', value: PANDORA.spell60, probability: 2, large: false }, Infinity);
		// addSeerHuts (TreasurePlacer.cpp): placed at 500 whatever the reward, and only while the zone has quest artifacts. The engine
		// offers one entry per native creature (a creature reward, probability 3) and two per quest reward value (experience and gold,
		// probability 10), each once a zone and each only when its reward is within the zone's richest band; all of them draw from one
		// stock of quest artifacts (the quota below). One entry at probability 3 placed 0.22 of the engine's seer huts on Coldshadow
		// (0.3.21, the player's mods: 0.040 per 1,000 walkable tiles against 0.179; seed 1's piles drew none).
		const quota = { left: own.banned('seerHut') || own.out('seerHut') ? 0 : opts.seerHuts === undefined ? 1 : opts.seerHuts };
		if (quota.left > 0) {
			const seer = (key, probability) => add({ key, type: 'seerHut', value: SEER_HUT_VALUE, probability, large: true, quota }, 1);
			for (const c of opts.creatures || []) {
				const n = creatureCount(c);
				if (n && Math.floor(2 * c.aiValue * n * (1 + native / total)) <= maxValue) seer('seerHut', 3);
			}
			for (const v of QUEST_REWARD_VALUES)
				if (v <= maxValue) { seer('seerHutExperience', 10); seer('seerHutGold', 10); }
		}
		// addScrolls
		if (!own.banned('spellScroll') && !own.out('spellScroll')) SCROLL_VALUES.forEach(v => add({ key: 'spellScroll', type: 'spellScroll', value: v, probability: 30, large: false }, Infinity));
	}
	// addPrisons: the allowance goes to the dearest first
	let prisonsLeft = own.banned('other') || own.out('prison') ? 0 : opts.prisons === undefined ? 1 : opts.prisons;
	for (let i = PRISON_VALUES.length - 1; i >= 0; i--) {
		if (PRISON_VALUES[i] > maxValue) continue;
		const n = Math.ceil(prisonsLeft / (i + 1));
		prisonsLeft -= n;
		add({ key: 'prison', type: 'prison', value: PRISON_VALUES[i], probability: 30, large: true }, n);
	}
	pool.sort((a, b) => a.value - b.value);
	return pool;
}

// TreasurePlacer::creatureToCount (the rules of the game's own Pandora's boxes)
function creatureCount(c) {
	if (!(c.aiValue > 0)) return 0;
	const tier = Math.min(PANDORA.creatures.length, Math.max(1, c.level || 1)) - 1;
	let n = Math.floor(PANDORA.creatures[tier] / c.aiValue);
	if (n < 1) return 0;
	if (n <= 5) return n;
	if (n <= 12) return Math.ceil(n / 2) * 2;
	if (n <= 50) return Math.round(n / 5) * 5;
	return Math.round(n / 10) * 10;
}

// TreasurePlacer::getRandomObject: worth a quarter of what is left up to all
// of it, by probability; a large object only while the pile has none
function randomObject(pool, desired, current, allowLarge, rng) {
	const maxVal = desired - current, minVal = Math.floor(0.25 * (desired - current));
	let total = 0;
	const cands = [];
	for (const o of pool) {
		if (o.value > maxVal) break;
		if (o.large && !allowLarge) continue;
		if (o.value >= minVal && o.left > 0 && (!o.quota || o.quota.left > 0) && o.probability > 0) {
			total += o.probability;
			cands.push([total, o]);
		}
	}
	if (!cands.length) return null;
	const r = 1 + Math.floor(rng() * total);
	for (const [t, o] of cands) if (t >= r) return o;
	return cands[cands.length - 1][1];
}

/** One pile, as prepareTreasurePile builds it: { desired, value, objects }. */
function preparePile(pool, band, rng = Math.random) {
	const desired = band.min + Math.floor(rng() * (band.max - band.min + 1));
	const objects = [];
	let value = 0, large = false;
	while (value <= desired - 100) {
		const o = randomObject(pool, desired, value, !large, rng);
		if (!o) break;
		if (o.large) large = true;
		objects.push(o);
		o.left--;
		if (o.quota) o.quota.left--;
		value += o.value;
		if (value >= band.min && rng() < 0.5) break;
	}
	return { desired, value, objects };
}

/**
 * A zone's piles, band by band, richest first, as createTreasures asks for
 * them: floor(cells * density / 400) a band, an empty pile counted against
 * the same number of tries. Returns [{ band, count, piles }].
 */
function zonePiles(pool, bands, cells, rng = Math.random) {
	const out = [];
	for (const band of [...(bands || [])].sort((a, b) => b.max - a.max)) {
		const count = Math.floor(cells * (band.density || 0) / 400);
		const piles = [];
		let emergency = 0;
		while (piles.length < count && emergency < count) {
			const p = preparePile(pool, band, rng);
			if (!p.objects.length) { emergency++; continue; }
			piles.push(p);
		}
		out.push({ band, count, piles });
	}
	return out;
}

/**
 * Every look a seer hut can take (the object's subtypes, core and mods), for the engine's per-hut choice: TreasurePlacer::addSeerHuts
 * gives each seer hut chooseRandomAppearance(rand, SEER_HUT, zone terrain) (lib/rmg/Functions.cpp), a subtype drawn evenly among those
 * with a template for the zone's terrain. Ours gave every seer hut the first utility entry, subtype 0: Coldshadow 144 on 0.3.31, 135 of
 * 135 seer huts on 16 maps were subtype 0, where the engine's 40 on 7 maps took seven looks (core 0, 1 and 2, HotA 1, 2 and 4, the igloo
 * on snow; Opus Map Vision, 2026-11-10, 9b line 1, the player 2026-10-31: "a full scan for any buildings not placed on my map that should have been").
 * Returns [{ key, subtype, core, terrains, tpls }]: terrains as commonPool's (null for any land); tpls the mod's own templates, null for core.
 */
function seerLooks(objects, useMods = true, h3rows = null) {
	const out = [];
	for (const [key, o] of objects) {
		if (!o || o.type !== 'seerHut' || o.overrides) continue;
		const core = String(key).startsWith('core:');
		if (!core && !useMods) continue;
		let tpls = null;
		if (!core) {
			const own = (o.templates || []).filter(t => t.raw && t.raw.animation && Array.isArray(t.raw.mask) && t.raw.mask.length);
			if (!own.length) continue;
			tpls = own.map(t => ({ animation: t.raw.animation, mask: t.raw.mask, visitableFrom: t.raw.visitableFrom || ['---', '+-+', '+++'],
				allowedTerrains: t.allowedTerrains || null }));
			// a look for the sea only (HotA's water seer hut) is not a land zone's
			if (tpls.every(t => Array.isArray(t.allowedTerrains) && t.allowedTerrains.length === 1 && t.allowedTerrains[0] === 'water')) continue;
		}
		out.push({ key, subtype: String(o.subtype), core, terrains: core ? groundsOf(o, h3rows) : null, tpls });
	}
	return out;
}

module.exports = { commonPool, categoryOf, ownObjects, seerLooks, zonePool, shareLimits, preparePile, zonePiles, creatureCount,
	PRISON_VALUES, SCROLL_VALUES, PANDORA, SEER_HUT_VALUE };
