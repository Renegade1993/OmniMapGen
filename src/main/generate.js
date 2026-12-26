/**
 * generate.js - end-to-end pipeline: crawl mods -> index assets -> build the
 * tile dictionary -> solve 32x32 chunks in worker_threads -> POMS stitch ->
 * serialize .vmap.
 */
'use strict';

const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');

const { locateVcmiRoots, crawlMods, resolveLoadOrder, loadActivationState } = require('../parser/modCrawler');
const { buildAssetIndex } = require('../parser/assetIndex');
const { modChannels } = require('../biome/portals');
const { buildCompat, xorshift } = require('../wfc/solver');
const { BitSet } = require('../wfc/bitset');
const { computeTaccl } = require('../stitch/taccl');
const { mergeChunks, mergeChunksAsync } = require('../stitch/poms');
const { planMap, chooseTemplateLayout, zoneFloorLate, evenMonolithPairs, guardsOnExits, linkEndsDump, oneExitEnds, displacePickups, evenStartTakes } = require('../biome/plan');
const { registerTerrainDecor, clearTerrainDecor, TERRAINS: DECOR_TERRAINS } = require('../biome/decor');
const { registerModSet, clearModSets, changeCoreSet, coreSetTemplates, setsOrPieces } = require('../biome/retile');
const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided, OCCUPIED, markApproach, footprintBlock, stuckOneWayExits } = require('../biome/content');
const { themePool, applyGuardTheme, concretizeGuards, rollPlaceholders, creatureRegistry, guardPool, themeDwellingPool,
	themeBankPool, levelStrengths } = require('../biome/guardCreatures');
const { evenStarts } = require('./startFairness');
const { DWELLING_POOL, CORE_BANKS, bankRate, chestTemplate, registerTerrainBarriers, clearTerrainBarriers } = require('../biome/economy');
// VMAPGEN_TEMPLATE_THEMES names a JSON file of the same shape to use instead (the suite pairs a template its install has with a theme: DMB's own
// Golem Foundry, the one templateThemes.json names, is in neither test install)
const TEMPLATE_THEMES = process.env.VMAPGEN_TEMPLATE_THEMES ? JSON.parse(fs.readFileSync(process.env.VMAPGEN_TEMPLATE_THEMES, 'utf8')) : require('../biome/templateThemes.json');
const { h3ArtifactTemplates, h3ArtifactTraits, h3MonsterTemplates, h3CreatureTraits, h3TerrainRows, h3ObjectTemplates, h3ArtTerrains } = require('../parser/h3data');
const { ownersOf, unnamed } = require('./modsUsed');
const { phase, resetPhases } = require('./phases');
const { giveArtifactsTheirArt } = require('./artifactArt');
const { placeQuestArtifacts, questPool } = require('../biome/questArtifacts');
const { townFactions, zoneTownTypes, pickStartFaction } = require('../biome/zoneTowns');
const { OBJECT_TEMPLATES } = require('../stitch/zones');
const { serializeVmap, makeHeader, FLIP_CODES } = require('../exporter/vmapWriter');
const { solveRoadTiles, solveRiverTiles } = require('../exporter/roads');
const { buildPatterns, assignTerrainViews, smoothForPatterns } = require('../exporter/terrainView');
const { riversForWheels, riverGround } = require('../biome/rivernet');
const { buildWaterPlan, buildAdoptedPlan, WATER_SHAPES } = require('../biome/water');
const { makeMaskChecker } = require('../exporter/maskcheck');
const { loadTemplate, resolveZones, checkConstraints, buildZonePlan, assignLevels, parseSizeCode, fitZonesToMap, addStartZones, mirrorTemplate, canMirror, templateSettings }
	= require('../rmg/template');
const { orderStarts } = require('../rmg/startOrder');
const { pickSpread, permuteOwners } = require('../rmg/startSpread');

const CHUNK = 32;

/**
 * Sprite indices that draw a terrain as PLAIN GROUND rather than a border.
 *
 * `terView` in a tile code is the frame index handed straight to the renderer
 * (`MapRenderer.cpp:162, imageIndex = mapTile.terView`); nothing recomputes it
 * at load. Which indices mean what comes from the "no transition" entry, id
 * n1, in config/terrainViewPatterns.json, whose 3x3 rule is all-native:
 *
 *     normal 49-56 plain, 57-72 decorated     dirt 21-28, 29-44
 *     sand   0-11  plain, 12-23  decorated    water 20-32   rock 0-7
 *
 * The generator emitted views 0 to 7 for every terrain. For a "normal" terrain,
 * which is grass, snow, swamp, rough, lava and subterranean, 0-3 and 4-7 are
 * sand and dirt border pieces, so **every tile of every map we have generated
 * was drawn as a transition sprite**. That is the real cause of the seam the
 * mirror tool was blamed for, and it is on every tile, not only the midline.
 *
 * Proper edge art needs the whole pattern table matched against each tile's
 * neighbourhood, which is a separate job. Plain ground everywhere is correct
 * for the interior of a biome, which is nearly all of a map, and is a great
 * deal closer than a border piece everywhere.
 *
 * 15% decorated matches `RmgMap::getDecorationsPercentage`.
 */
const TERRAIN_VIEW_RANGES = {
	normal: { plain: [49, 56], decorated: [57, 72] },
	dirt:   { plain: [21, 28], decorated: [29, 44] },
	sand:   { plain: [0, 11],  decorated: [12, 23] },
	water:  { plain: [20, 32] },
	rock:   { plain: [0, 7] },
};
const DECORATION_PERCENT = 15;

/**
 * Tile dictionary: one entry per (terrain, view) pair the generator can emit.
 *
 * Impassable and water terrain is excluded outright. Rock carries a negative
 * move cost and is the solid filler around underground passages, and water has
 * no allowed layers; a biome of either is a hole in the map. assignTerrains
 * already refuses both, but it is not the only way a tile reaches the grid: the
 * solver falls back to an unconstrained solve when biome domains deadlock, and
 * an unconstrained solve draws from the whole dictionary. Keeping them out here
 * closes that path too. `includeImpassable` exists for a caller that genuinely
 * wants to author rock, and nothing sets it today.
 */
function buildDictionary(assetIndex, viewsPerTerrain = 8, opts = {}) {
	const { includeImpassable = false, coreOnly = true } = opts;
	const tiles = []; // {shortId, terrain, moveCost, view, layers}
	for (const [shortId, t] of assetIndex.terrains) {
		if (shortId.length !== 2) continue; // vcmi codes are 2 chars
		const layers = t.allowedLayers || [];
		if (!includeImpassable && (!(t.moveCost > 0) || !layers.length)) continue;
		// A map that declares no mod requirements has to be readable by someone
		// who has none. getTerrainByCode falls back to TerrainId::NONE for a
		// code it does not know, so a modded terrain on an undeclared map is a
		// tile with no terrain at all on anybody else's install. Two-level maps
		// were picking a modded underground terrain (stardust) for whole biomes
		// while the header said mods: null.
		if (coreOnly && !String(t.name || '').startsWith('core:')) continue;

		const range = TERRAIN_VIEW_RANGES[t.viewGroup] || TERRAIN_VIEW_RANGES.normal;
		const plain = [];
		for (let v = range.plain[0]; v <= range.plain[1]; v++) plain.push(v);
		const decorated = [];
		if (range.decorated)
			for (let v = range.decorated[0]; v <= range.decorated[1]; v++) decorated.push(v);
		// Keep the dictionary bounded: the solver builds an N squared
		// compatibility matrix, so every extra view costs real time.
		const wanted = Math.max(1, viewsPerTerrain);
		const nDecor = decorated.length
			? Math.max(1, Math.round(wanted * DECORATION_PERCENT / 100)) : 0;
		const views = [];
		for (let i = 0; i < wanted - nDecor; i++)
			views.push(plain[i % plain.length]);
		for (let i = 0; i < nDecor; i++)
			views.push(decorated[Math.floor(i * decorated.length / nDecor)]);

		for (const view of views)
			tiles.push({ shortId, terrain: t.name, moveCost: t.moveCost, view, layers });
	}
	return tiles;
}

/**
 * The engine's terrain view pattern table, preferring the live install's copy
 * so a VCMI update or a mod that extends it is picked up, with the bundled
 * harvest as the fallback for a machine with no install.
 */
let cachedViewPatterns = null;
function loadTerrainViewPatterns(installDir) {
	if (cachedViewPatterns) return cachedViewPatterns;
	const stripComments = t => t.replace(/^\s*\/\/.*$/gm, '');
	const tryRead = file => {
		try { return JSON.parse(stripComments(fs.readFileSync(file, 'utf8'))); }
		catch { return null; }
	};
	const live = installDir
		? tryRead(path.join(installDir, 'config', 'terrainViewPatterns.json')) : null;
	const config = live
		|| tryRead(path.join(__dirname, '..', 'exporter', 'terrainViewPatterns.json'));
	if (!config) throw new Error('no terrainViewPatterns.json found');
	cachedViewPatterns = buildPatterns(config);
	return cachedViewPatterns;
}

/**
 * Adjacency: any land tile may neighbour any other. VCMI renders the
 * transition art itself, and a biome's own domain already keeps its terrain
 * inside its own cells, so there is nothing left for an adjacency rule to do.
 *
 * There used to be a "hazard" family here: lava and cursed ground could only
 * touch their own kind. It made the constraint set unsatisfiable the moment a
 * lava biome shared a border with anything, which is always. The solver then
 * exhausted its restarts and fell back to solving with no biome domains at all,
 * so the whole terrain plan was thrown away and the level came out as whatever
 * an unconstrained solve happened to settle on. That is how a two-level map
 * ended up with 1278 of 1296 underground tiles drawn as surface dirt.
 */
function buildAdjacency(tiles, assetIndex) {
	const pairs = [];
	for (let a = 0; a < tiles.length; a++)
		for (let b = 0; b < tiles.length; b++)
			for (let d = 0; d < 4; d++) pairs.push([a, d, b]);
	return pairs;
}

function serializeCompat(numTiles, compat) {
	return [0, 1, 2, 3].map(d => compat.map(c => Array.from(c[d].words)));
}

/**
 * Solve all chunks with a worker pool, then stitch.
 * opts.cellDomainFn(cellIdx) -> BitSet|null restricts a cell to a biome's
 * terrain tiles; null = unconstrained.
 */
async function solveChunked(tiles, compat, mapW, mapH, opts) {
	const numTiles = tiles.length;
	const compatBits = serializeCompat(numTiles, compat);
	const weights = tiles.map(t => 1.0 / (t.moveCost || 100)); // cheap tiles denser

	// largest object footprint drives K in W = 2L + K
	let maxFootprint = 1;
	for (const [, obj] of assetIndexObjects(opts.assetIndex)) {
		for (const t of obj.templates) maxFootprint = Math.max(maxFootprint, t.width);
	}
	const { L, stitchWidth } = computeTaccl(numTiles, compat, maxFootprint);

	// When the stitch band would cover the whole map, chunking is pure
	// overhead: the band re-solve costs a full solve anyway. Solve directly.
	if (stitchWidth >= Math.min(mapW, mapH) ||
		(Math.ceil(mapW / CHUNK) === 1 && Math.ceil(mapH / CHUNK) === 1)) {
		const domains = [];
		if (opts.cellDomainFn) {
			for (let i = 0; i < mapW * mapH; i++) {
				const mask = opts.cellDomainFn(i);
				if (mask) domains.push([i, Array.from(mask.words)]);
			}
		}
		const r = await runWholeMap(numTiles, weights, compatBits,
			mapW, mapH, domains.length ? domains : null, opts.seed,
			opts.levelDomainBits);
		if (r.fellBack)
			console.error('[gen] biome terrain domains could not be satisfied; '
				+ 'the level was solved from the layer-legal terrain set instead, '
				+ 'so its terrain does not follow the biome plan');
		return { grid: r.tiles, L, stitchWidth };
	}

	const chunksX = Math.ceil(mapW / CHUNK);
	const chunksY = Math.ceil(mapH / CHUNK);
	const jobs = [];
	for (let cy = 0; cy < chunksY; cy++)
		for (let cx = 0; cx < chunksX; cx++)
			jobs.push({ chunkId: cy * chunksX + cx, ox: cx * CHUNK, oy: cy * CHUNK,
				w: Math.min(CHUNK, mapW - cx * CHUNK), h: Math.min(CHUNK, mapH - cy * CHUNK) });

	// Per-chunk domain restrictions from the biome plan
	const chunkDomains = jobs.map(job => {
		if (!opts.cellDomainFn) return null;
		const list = [];
		for (let y = 0; y < job.h; y++)
			for (let x = 0; x < job.w; x++) {
				const g = (job.oy + y) * mapW + (job.ox + x);
				const mask = opts.cellDomainFn(g);
				if (mask) list.push([y * job.w + x, Array.from(mask.words)]);
			}
		return list.length ? list : null;
	});

	const poolSize = Math.max(1, (opts.threads || require('os').cpus().length - 1));
	const results = new Array(jobs.length);
	const workerPath = path.join(__dirname, '..', 'wfc', 'worker.js');

	// Pool kept alive across both phases: chunks first, then POMS band
	// repair rounds (non-overlapping bands run concurrently per round).
	const workers = [];
	const pending = new Map(); // msg.chunkId -> {resolve, reject}
	const queue = [];          // [{msg, resolve, reject}] waiting for a worker
	const dispatch = () => {
		while (queue.length) {
			const w = workers.find(x => x.idle);
			if (!w) break;
			const { msg, resolve, reject } = queue.shift();
			w.idle = false;
			pending.set(msg.chunkId, { resolve, reject });
			w.postMessage(msg);
		}
	};
	for (let i = 0; i < poolSize; i++) {
		const w = new Worker(workerPath);
		w.idle = true;
		w.on('message', m => {
			const p = pending.get(m.chunkId);
			pending.delete(m.chunkId);
			w.idle = true;
			if (p) p.resolve(m);
			dispatch();
		});
		w.on('error', err => {
			for (const [, p] of pending) p.reject(err);
			pending.clear();
			for (const q of queue.splice(0)) q.reject(err);
		});
		workers.push(w);
	}
	const runJob = msg => {
		const p = new Promise((resolve, reject) => queue.push({ msg, resolve, reject }));
		dispatch();
		return p;
	};
	const terminate = () => Promise.all(workers.map(w => w.terminate()));

	try {
		let next = 0;
		const inFlight = new Set();
		await new Promise((resolve, reject) => {
			const pump = () => {
				while (next < jobs.length) {
					const job = jobs[next++];
					const p = runJob({ ...job, numTiles, weights, compatBits, forced: [],
						domainBits: chunkDomains[job.chunkId],
						levelDomainBits: opts.levelDomainBits,
						seed: opts.seed + job.chunkId * 7919 });
					inFlight.add(p);
					p.then(m => {
						inFlight.delete(p);
						if (m.error) { reject(new Error(`chunk ${m.chunkId}: ${m.error}`)); return; }
						if (m.fellBack)
							console.error(`[gen] chunk ${m.chunkId}: biome terrain domains `
								+ 'could not be satisfied, solved from the layer-legal set instead');
						results[m.chunkId] = { ox: job.ox, oy: job.oy, w: job.w, h: job.h, tiles: Int32Array.from(m.tiles) };
						pump();
					}, reject);
				}
				if (next >= jobs.length && inFlight.size === 0) resolve();
			};
			pump();
		});

		// Phase 2: band repair through the same pool. solveBand sends a rect
		// solve with forced cells; null result keeps the original band.
		//
		// The band carries the SAME biome domains the chunks did. It used to
		// send domainBits: null, and since erosion deliberately leaves a
		// fraction of band cells unforced (pErode, 0.25 by default), every
		// chunk seam re-solved those cells from the whole dictionary. The
		// result was a scatter of unrelated terrain along every seam: about a
		// hundred cells of a 36x36 map drawn as whatever the solver picked,
		// including terrain belonging to the other layer.
		let bandId = 1 << 20;
		const bandDomains = r => {
			if (!opts.cellDomainFn) return null;
			const list = [];
			for (let y = 0; y < r.h; y++)
				for (let x = 0; x < r.w; x++) {
					const mask = opts.cellDomainFn((r.y + y) * mapW + (r.x + x));
					if (mask) list.push([y * r.w + x, Array.from(mask.words)]);
				}
			return list.length ? list : null;
		};
		const solveBand = (r, forced, bandSeed) => runJob({
			chunkId: bandId++, ox: r.x, oy: r.y, w: r.w, h: r.h,
			numTiles, weights, compatBits,
			forced: [...forced], domainBits: bandDomains(r),
			levelDomainBits: opts.levelDomainBits, seed: bandSeed,
		}).then(m => m.error ? null : Int32Array.from(m.tiles));

		const grid = await mergeChunksAsync(results, mapW, mapH, numTiles, weights,
			compat, stitchWidth, opts.pErode ?? 0.25, opts.seed, solveBand);
		return { grid, L, stitchWidth };
	} finally {
		await terminate();
	}
}

/** Single-worker solve for maps small enough that POMS adds nothing. */
function runWholeMap(numTiles, weights, compatBits, mapW, mapH, domainBits, seed,
	levelDomainBits) {
	return new Promise((resolve, reject) => {
		const w = new Worker(path.join(__dirname, '..', 'wfc', 'worker.js'));
		w.on('message', m => {
			w.terminate();
			if (m.error) reject(new Error(`whole-map solve: ${m.error}`));
			else resolve({ tiles: Int32Array.from(m.tiles), fellBack: !!m.fellBack });
		});
		w.on('error', reject);
		w.postMessage({ ox: 0, oy: 0, w: mapW, h: mapH, numTiles, weights,
			compatBits, forced: [], domainBits, levelDomainBits, seed });
	});
}

function* assetIndexObjects(assetIndex) {
	if (!assetIndex) return;
	for (const e of assetIndex.objects) yield e;
}

/**
 * Disk cache for buildAssetIndex: it walks ~2000 config files across every
 * active mod, which dominates generation runtime (~40s). The index depends
 * only on the core config dir + the resolved mod list, so we key on that.
 * The key now also folds in a cheap content signature (file count, total
 * size, newest mtime) for each mod dir / content.zip, so editing a mod
 * invalidates the cache without needing --nocache. A dir listing is
 * ~2000 statSync calls (~50ms) vs ~40s for a rebuild.
 */
function dirSignature(dir) {
	// content.zip mods: the zip's own mtime+size is the signature
	let count = 0, size = 0, newest = 0;
	const walk = d => {
		let ents;
		try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
		for (const e of ents) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) { walk(p); continue; }
			try {
				const s = fs.statSync(p);
				count++; size += s.size;
				if (s.mtimeMs > newest) newest = s.mtimeMs;
			} catch { /* transient file */ }
		}
	};
	if (dir && fs.existsSync(dir)) {
		try {
			const s = fs.statSync(dir);
			if (s.isFile()) { // content.zip mod: the archive itself
				count = 1; size = s.size; newest = s.mtimeMs;
			} else walk(dir);
		} catch { walk(dir); }
	}
	return `${count}:${size}:${Math.round(newest)}`;
}

function cachedAssetIndex(coreConfigDir, orderedMods, noCache) {
	// Building the index outright is cheaper than knowing whether a kept one is
	// still good: the check signs every file of every mod, 2.3 s on this
	// install's 128 mods against 1.2 s to build (6 s against 20 s under the
	// test harness's file guard), and it was most of the wait before a map
	// began (2026-09-27). So it is built on every run, always current, and
	// nothing is written into the player's folders. VMAPGEN_INDEX_CACHE=1
	// brings the kept index back, for measuring.
	if (process.env.VMAPGEN_INDEX_CACHE !== '1') return buildAssetIndex(coreConfigDir, orderedMods);
	const crypto = require('crypto');
	const traceT0 = Date.now();
	// bump INDEX_SCHEMA when the index shape changes so stale entries miss
	const h = crypto.createHash('sha1')
		// v2: object templates carry raw {animation,mask,visitableFrom}
		// v3: factions restricted to real town factions, scope no longer
		//     double-applied to an already-scoped key
		// v4: terrains record their terrainViewPatterns group
		// v5: terrains record their river, and the river types are indexed
		// v6: the config parser handles trailing commas, so the index is built
		//     from all 200 core files rather than the 91 that happened to parse
		// v7: schemas are skipped, so no faction called core:dependencies
		// v8: the zip reader takes the compressed size from the right offset,
		//     so the 20 mods shipping a content.zip are readable at last
		// v9: factions record their nativeTerrain for the start-biome
		//     terrain override
		// v10: a mod's types-only extension of an object type is indexed
		//     (it inherits the handler), and every type is recorded unscoped
		// v11: subtypes and templates inherit their type's "base" the way the
		//     engine does, so a mod dwelling gets core's visitableFrom
		// v12: mod manifests with comments are read (6 more active mods)
		// v13: a mod's configs are only the files its manifest lists
		// v14: creatures indexed by content category (core creatures too)
		// v15: creatures carry faction, index, map template and stack range,
		//     and overrides merge into the creature they name
		// v16: creatures record the mod their map sprite comes from and
		//     whether the engine leaves them out of random rolls
		// v17: spells are indexed (a town's mage guild list), and factions
		//     record their town sprites and underground preference
		// v18: dwellings record every creature they offer
		// v19: banks record the creatures that guard them and that they pay out
		// v20: ... read from "rewards" too, the shape every current bank uses
		// v21: spells, artifacts, skills and heroes record onlyOnWaterMap
		// v22: objects record their rmg value, rarity and limits and their
		//     templates' allowed terrains; later mods' patches merge into the
		//     object they name; submods nested at any depth are read
		// v23: a faction is its records merged in load order (native terrains
		//     split across files or patched by another mod)
		// v24: the obstacle sets (core's biomes.json and the mods'), and every
		//     template records the mod that brought it
		// v25: creatures record their weekly growth
		// v26: artifacts record their H3 number and a mod's own map art
		// v27: core objects record their class and subtype numbers
		// v28: templates record their draw priority (zIndex)
		// v31: artifacts record their class, their slots and their components (S393), and the rivers their delta (S060)
		// v32: a mod's patches of another scope's scenery sets are laid on them (S744)
		.update('v32')
		.update(String(coreConfigDir))
		.update(dirSignature(coreConfigDir));
	// A submod lies inside its parent's folder, whose signature already covers
	// every file of it: signing it again walked most of this install's mods two
	// and three times (109 of its 128 are nested), and the walk is most of the
	// wait before a map starts.
	const norm = d => path.resolve(String(d)).toLowerCase() + path.sep;
	const dirs = (orderedMods || []).map(m => norm(m.__dir));
	const inside = d => dirs.some(o => o !== d && d.startsWith(o));
	for (const m of orderedMods || []) {
		h.update(`${m.__id}@${m.__dir}`);
		if (!inside(norm(m.__dir))) h.update(dirSignature(m.__dir));
	}
	const key = h.digest('hex').slice(0, 16);
	// Where the cache may live, first match wins: VMAPGEN_CACHE_DIR; the VCMI
	// user folder the client passes; the generator's own cache folder. The
	// user folder is where VCMI keeps its own caches. The generator's folder
	// serves runs that name no user folder (the tests), except when the
	// generator is a mod's (a mod.json beside its folder): the client runs a
	// mod's program only while its files hash to the value the mod catalog
	// pins, so the mod's folder is never written, and a run naming no user
	// folder there builds its index without keeping it.
	const generatorRoot = path.join(__dirname, '..', '..');
	const inMod = fs.existsSync(path.join(generatorRoot, '..', 'mod.json'));
	const cacheDirs = [process.env.VMAPGEN_CACHE_DIR,
		process.env.VCMI_USER_DIR && path.join(process.env.VCMI_USER_DIR, 'cache', 'mapgen'),
		!inMod && path.join(generatorRoot, 'cache')].filter(Boolean);
	const cacheName = `assetIndex-${key}.json`;
	const cacheFile = cacheDirs.map(d => path.join(d, cacheName)).find(f => fs.existsSync(f));
	if (process.env.VMAPGEN_INDEX_TRACE) console.error(`[index] key ${key} (${Date.now() - traceT0}ms to sign), cache ${cacheFile || "missing"}`);
	if (!noCache && cacheFile) {
		try {
			const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
			// Every map the index carries has to be rebuilt here. A field
			// added to buildAssetIndex but not to this list works on the run
			// that populates the cache and throws on every run after, which is
			// exactly how the river index arrived: seed 42 generated fine and
			// all nineteen maps of the next sweep died.
			return {
				terrains: new Map(j.terrains),
				rivers: new Map(j.rivers || []),
				riverDelta: new Map(j.riverDelta || []),
				objects: new Map(j.objects),
				creatures: new Map(j.creatures),
				artifacts: new Map(j.artifacts),
				factions: new Map(j.factions),
				spells: new Map(j.spells || []),
				skills: new Map(j.skills || []),
				heroes: new Map(j.heroes || []),
				obstacleSets: j.obstacleSets || [],
			};
		} catch { /* fall through to rebuild */ }
	}
	const index = buildAssetIndex(coreConfigDir, orderedMods);
	const body = JSON.stringify({
		terrains: [...index.terrains],
		rivers: [...index.rivers],
		riverDelta: [...index.riverDelta],
		objects: [...index.objects],
		creatures: [...index.creatures],
		artifacts: [...index.artifacts],
		factions: [...index.factions],
		spells: [...index.spells],
		skills: [...index.skills],
		heroes: [...index.heroes],
		obstacleSets: index.obstacleSets,
	});
	// best-effort: the first folder that takes the write keeps it
	for (const dir of cacheDirs) {
		try {
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, cacheName), body);
			break;
		} catch { /* not writable here; try the next */ }
	}
	return index;
}

/**
 * Observer mode: one player slot sequestered on the underground level.
 *
 * The contest is on the surface between the AI slots. The observer's town and
 * hero sit in a chamber of open floor on level 1 with solid rock in every
 * direction and NO subterranean gate, monolith or whirlpool anywhere on either
 * level, so there is no route between the two levels at all.
 *
 * Why that seals it, read off the engine rather than assumed:
 *   - Rock is impassable ground, and the level loop below writes it over every
 *     cell the openMask leaves closed.
 *   - Changing level needs a teleport object. The pathfinder's layer
 *     transitions (CPathfinder.cpp:335-370) are LAND/SAIL/AIR/WATER within one
 *     level; nothing else crosses z. Flying does cross rock - AIR returns
 *     FLYABLE for any revealed tile (PathfinderUtil.h:86) - but only inside the
 *     level the hero is already on.
 *   - Fog starts fully hidden and is opened only around each team's own objects
 *     (CGameState::initFogOfWar). The AI teams own nothing on level 1 and can
 *     never get there, so the chamber stays dark for them for the whole game.
 *
 * The one mechanism that could cross is Dimension Door: its range check bounds
 * x and y and never looks at z (AdventureSpellEffect.cpp:37), so a same-x,y
 * cast from the surface would land in the chamber. Neither contestant casts it
 * - Nullkiller and Nullkiller2 use TOWN_PORTAL only, and OmniAI casts no
 * adventure spell at all - so the spell is left enabled rather than banning it
 * and changing the rules the contest is measured under.
 *
 * Returns a plan of the shape the level loop reads: zone, biomeTerrain,
 * classes, openMask, roadCells, objects.
 */
function planObserverLevel({ W, H, color, terrainShortId, chamber }) {
	const { x0, y0, x1, y1 } = chamber;
	const openMask = new Uint8Array(W * H);
	for (let y = y0; y <= y1; y++)
		for (let x = x0; x <= x1; x++) openMask[y * W + x] = 1;

	const tpl = OBJECT_TEMPLATES.randomTown;
	const anchor = observerTownAnchor(chamber);
	const town = {
		instanceName: `randomTown_${anchor.x}_${anchor.y}_1`,
		l: 1, x: anchor.x, y: anchor.y,
		type: 'randomTown', subtype: 'object',
		template: { animation: tpl.animation, editorAnimation: '', mask: tpl.mask,
			visitableFrom: tpl.visitableFrom },
		options: { owner: color },
	};

	return {
		zone: new Int32Array(W * H),          // one biome, the whole level
		biomeTerrain: [terrainShortId],
		classes: [0],
		openMask,
		roadCells: new Set(),
		objects: [town],
		levelIndex: 1,
	};
}

/**
 * Where the observer's town sits inside its chamber.
 *
 * The anchor is the BOTTOM-RIGHT of the mask (content.js:288 subtracts from x
 * and y), and the real 6x6 town the engine swaps in at game start reaches five
 * cells further up and left than our three-row placeholder does. So the anchor
 * is kept at least five cells inside the chamber's top and left edges, and one
 * inside its bottom and right, leaving the gate row walkable.
 */
function observerTownAnchor({ x0, y0, x1, y1 }) {
	const cx = ((x0 + x1) / 2) | 0, cy = ((y0 + y1) / 2) | 0;
	return {
		x: Math.min(Math.max(cx, x0 + 5), x1 - 1),
		y: Math.min(Math.max(cy, y0 + 5), y1 - 1),
	};
}

/**
 * The chamber rectangle, in the corner furthest from where the CLI pins the
 * contestants' towns (quadrant corners, [4,4] first). Bottom-left is free on
 * every player count up to four, and keeping the observer away from the
 * contestants' x,y keeps the Dimension Door hole above out of reach even for a
 * caster that wandered into it.
 */
function observerChamber(W, H) {
	const cw = Math.max(14, Math.min(22, Math.floor(W / 3)));
	const ch = Math.max(14, Math.min(22, Math.floor(H / 3)));
	const x0 = 2, y0 = H - 2 - ch;
	return { x0, y0, x1: x0 + cw - 1, y1: y0 + ch - 1 };
}

/**
 * Full pipeline. params: {mapW, mapH, players:[{color,factions,townPos}],
 * outFile, seed, threads, pErode, density, difficulty, underground:bool,
 * factionAgnostic:bool}
 */
async function generateMap(params) {
	const t0 = Date.now();
	const stage = name => console.error(`[gen] ${name}: ${Date.now() - t0}ms`);
	// the load screen's lines, one per real stage (phases.js)
	resetPhases();
	phase('lore');

	const roots = locateVcmiRoots();
	if (!roots.installDir)
		throw new Error('no VCMI install named: pass --vcmiroot <folder> or set VCMI_ROOT '
			+ '(the generator never guesses one)');
	// a template that brings a theme (templateThemes.json: DMB's Golem Foundry)
	// gets it when none was asked for
	if (params.template && !params.guardTheme) {
		const own = TEMPLATE_THEMES[loadTemplate(params.template).name];
		if (own && own.theme) {
			// its own shares too (templateThemes.json guardShare, dwellingShare, bankShare): Golems Aplenty's golems stand among the guards
			// and its Golem Factories are placed by its own density (template-settings.json extraDwellings), not drawn from a start's dwellings
			params = { ...params, guardTheme: own.theme,
				...(Number.isFinite(own.guardShare) ? { guardThemeShare: own.guardShare } : {}),
				...(Number.isFinite(own.dwellingShare) ? { dwellingThemeShare: own.dwellingShare } : {}),
				...(Number.isFinite(own.bankShare) ? { bankThemeShare: own.bankShare } : {}) };
			console.error(`[gen] template brings theme ${own.theme}`);
		}
	}
	const mods = crawlMods(roots);
	stage('crawl');
	const active = loadActivationState(roots.userDir);
	const ordered = resolveLoadOrder(mods, active);
	const assetIndex = cachedAssetIndex(
		roots.installDir ? path.join(roots.installDir, 'config') : null,
		ordered, params.noCache);
	stage('assetIndex');
	// a mod's ground takes the art of the core ground it is nearest (K, 2026-11-02, item 22: the grass ore pit on plateau)
	{ const kin = require('../biome/terrainArt').setKin(assetIndex.terrains, params.seed); if (kin) console.error(`[gen] mod grounds take the art of: ${kin}`); }
	// VMAPGEN_TERRAIN_DUMP=FILE: every terrain's code, name and move cost from the loaded mods (tools/geometry/travelweb.js)
	if (process.env.VMAPGEN_TERRAIN_DUMP)
		fs.writeFileSync(process.env.VMAPGEN_TERRAIN_DUMP, JSON.stringify(Object.fromEntries([...assetIndex.terrains]
			.map(([k, t]) => [k, { name: t.name, moveCost: t.moveCost }])), null, 1));

	// One rule for modded content, applied everywhere: a map that declares no
	// mod requirements uses no modded content. Opting in with declareMods
	// writes the requirements into the header and unlocks modded terrain and
	// modded creature banks together.
	const useMods = params.declareMods === true;
	// a mod ground's own mine art (S059; economy.js setModMineArt), only where the map may use mod content
	{ const said = require('../biome/economy').setModMineArt(useMods ? assetIndex : null, params.seed); if (said) console.error(`[gen] mine art from the game data: ${said}`); }
	// One entry per terrain, not one per (terrain, view). The view is decided
	// after the solve from each tile's neighbourhood, so carrying eight views
	// through the WFC multiplied the compatibility matrix by 64 to choose
	// between frames that are now overwritten anyway.
	const tiles = buildDictionary(assetIndex, params.viewsPerTerrain || 1,
		{ coreOnly: !useMods });
	const compatPairs = buildAdjacency(tiles, assetIndex);
	const compat = buildCompat(tiles.length, compatPairs);
	stage('compat');
	phase('charter');

	// tile ids grouped by terrain shortId, for biome domain masks
	const tileIdsByShort = new Map();
	for (let i = 0; i < tiles.length; i++) {
		const s = tiles[i].shortId;
		if (!tileIdsByShort.has(s)) tileIdsByShort.set(s, []);
		tileIdsByShort.get(s).push(i);
	}
	const terrainShortIds = [...tileIdsByShort.keys()];

	// Observer mode takes the LAST player slot and seals it on level 1, so it
	// owns the underground outright: --underground alongside it is ignored
	// rather than silently producing a third level the format has no room for.
	// The observer is named by COLOUR, because that is the key the engine's
	// per-seat AI override is written against: ai.playerAIOverrides is a map of
	// colour to AI library name, so which colours the contestants end up on is
	// the fact the launcher needs, and a positional "last slot" rule would make
	// it move whenever the player count changed.
	const observerIndex = params.observerColor
		? (params.players || []).findIndex(p => p.color === params.observerColor)
		: -1;
	if (params.observerColor && observerIndex < 0)
		throw new Error(`observer colour "${params.observerColor}" is not one of `
			+ `this map's players: ${(params.players || []).map(p => p.color).join(', ')}`);
	if (observerIndex >= 0 && (params.players || []).length < 2)
		throw new Error('observer mode needs at least two players: '
			+ 'the contestants plus the sequestered slot');
	const hasObserver = observerIndex >= 0;
	const levels = [{ name: 'surface', index: 0, width: params.mapW, height: params.mapH }];
	if (params.underground || hasObserver)
		levels.push({ name: 'underground', index: 1, width: params.mapW, height: params.mapH });
	// The template as this map runs it: on a map far below its sizes, fewer and larger zones (template.js
	// fitZonesToMap). Every read of the template's zones and links below goes through this.
	let fitTemplate = null, fitBase = null;
	// S341, the tick "Subterranean Like Overworld" (lever mirrorLevels): on a template map of two levels each level is the template as a one-level
	// map runs it. VMAPGEN_MIRROR_LEVELS=0 ignores the lever.
	const mirrorOn = !!params.template && levels.length === 2 && Number((params.biomes || {}).mirrorLevels) >= 1 && process.env.VMAPGEN_MIRROR_LEVELS !== '0'
		&& canMirror(params.template);
	const loadFitTemplate = () => {
		if (!fitTemplate) {
			const t = loadTemplate(params.template);
			const req = { w: params.mapW, h: params.mapH, levels: levels.length, players: (params.players || []).length,
				zoneCap: Number((params.biomes || {}).zoneCap) };
			if (mirrorOn) {
				// S341: the template as a one-level map runs it, once on each level (template.js mirrorTemplate); the start zones a level needs are
				// the players that level takes: all of them when every start is on one level, half of them (the larger half first) when they mix
				const mode = require('./stockChoices').resolveUndergroundStarts((params.biomes || {}).undergroundStarts,
					{ seed: params.seed || 1, hasTemplate: true, templateForcesStarts: true, levels: 2 }).mode;
				const n = (params.players || []).length, perLevel = mode === 1 ? Math.ceil(n / 2) : n;
				const req1 = { ...req, levels: 1, players: perLevel };
				const more1 = addStartZones(t.raw, req1);
				const r1 = fitZonesToMap(more1.raw, req1);
				const m = mirrorTemplate(r1.raw, { seed: params.seed || 1, undergroundStarts: mode });
				fitBase = { raw: m.raw, req, notes: [...more1.notes, ...r1.notes, ...m.notes] };
				fitTemplate = { name: t.name, raw: m.raw, notes: fitBase.notes, mirrored: true };
				return fitTemplate;
			}
			const more = addStartZones(t.raw, req);
			const r = fitZonesToMap(more.raw, req);
			fitBase = { raw: more.raw, req, notes: more.notes };
			// on two levels a template whose settings say so keeps each zone on the level its original scenario has it on (template-settings.json `zoneLevels`; S730): by the draw the Tower's land of Golems Aplenty
			// went underground with the caves, and the surface was four starts with nothing between them, no road and no factory
			const own = levels.length > 1 && templateSettings(t.name).zoneLevels;
			if (own) for (const [id, level] of Object.entries(own)) if (r.raw.zones && r.raw.zones[id]) r.raw.zones[id] = { ...r.raw.zones[id], forcedLevel: level };
			fitTemplate = { name: t.name, raw: r.raw, notes: [...more.notes, ...r.notes] };
		}
		return fitTemplate;
	};

	// Faction-agnostic player towns: every indexed faction stays legal.
	//
	// Clamp townPos so the randomTown footprint stays on the map. The bounds
	// come from the mask itself now. They were written as 3 and 2 for a 4x3
	// placeholder that has since grown to match the real town, and an anchor at
	// x=3 puts the leftmost blocked column at -1, which JavaScript happily
	// indexes as a cell on the row above. Header mainTown and the town object
	// share these coordinates: placeStartingHero matches posOfMainTown against
	// each town's anchor and converts to the gate itself.
	const townMask = OBJECT_TEMPLATES.randomTown.mask;
	const townW = Math.max(...townMask.map(r => r.length));
	const townH = townMask.length;
	// The same core-only rule as terrain and banks applies to the faction
	// pool: a modded faction id in allowedFactions on a mods:null map is one
	// a player can roll and the engine cannot resolve, which is a townless
	// start rather than a skipped entry.
	const allFactions = [...assetIndex.factions.keys()]
		.filter(f => useMods || f.startsWith('core:'));
	const factionAgnostic = params.factionAgnostic !== false;
	// The engine's own generator pins one concrete faction per player at
	// generation time and writes that single entry into allowedFactions
	// (TownPlacer.cpp:93-128); the player's start biome then takes the
	// faction's nativeTerrain (TerrainPainter.cpp:61-73). Roll the same
	// way here. A caller-fixed faction list stays authoritative for the
	// header; when it names several, one is rolled for the terrain alone.
	// One stream per seat: a single shared xorshift fed seed^0x5fa1 put
	// red on inferno for every seed in the bench set, because the first
	// xorshift output barely diffuses the low seed bits and %9 then
	// buckets them together. Mixing the player index into the seed and
	// discarding the first two weak outputs decorrelates both.
	const factionRoll = i => {
		const r = xorshift((params.seed || 1) ^ (0x5fa1 + i * 0x9E3779B9));
		r(); r();
		return r();
	};
	const nativeOf = f => {
		const fa = assetIndex.factions.get(f);
		return fa && fa.nativeTerrain ? String(fa.nativeTerrain) : null;
	};
	// a faction a caller names ("castle", "core:castle", a mod's "cove"): its id
	// among the factions this map may use, or null
	const resolveFaction = name => {
		const n = String(name).trim().toLowerCase();
		const bare = f => f.slice(f.lastIndexOf(':') + 1).toLowerCase();
		return allFactions.find(f => f.toLowerCase() === n)
			|| allFactions.find(f => bare(f) === n.slice(n.lastIndexOf(':') + 1)) || null;
	};
	const chamber = hasObserver ? observerChamber(params.mapW, params.mapH) : null;
	const observerAnchor = chamber ? observerTownAnchor(chamber) : null;
	// A template's player zone decides its start's faction the engine's way
	// (zoneTowns.js, TownPlacer::placeTowns): a roll from the factions the zone
	// allows, preferring those whose preferUndergroundPlacement matches the
	// start's level. Read before the starts are pinned, because the faction
	// picks the start's biome.
	const factionsForTowns = townFactions(allFactions, assetIndex.factions);
	// a map with water: the layouts its starts and its water are decided on take the template's own sizes (plan.js chooseTemplateLayout, sizeDraw)
	const layoutBiomes = Number((params.biomes || {}).waterCoverage) > 0 ? { ...params.biomes, sizeDraw: 0 } : params.biomes || {};
	// Which start zones the players get (src/rmg/startSpread.js; K, 2026-10-03: players should spawn as far from each other as
	// possible): the template numbers its start zones and the players took the first n, which it often puts side by side. The zones are laid
	// out free and the n farthest apart take the owners 1..n. VMAPGEN_SPREAD_OWNERS=0 keeps the template's numbering.
	if (params.template && !mirrorOn && observerIndex < 0 && (params.players || []).length >= 2 && process.env.VMAPGEN_SPREAD_OWNERS !== '0') {
		try {
			const n = (params.players || []).length, ft = loadFitTemplate();
			const zonesAll = resolveZones(ft.raw);
			const startZones = zonesAll.filter(z => /start/i.test(String(z.type || '')) && z.owner);
			if (startZones.length > n) {
				const plan0 = buildZonePlan(ft.raw, zonesAll, { w: params.mapW, h: params.mapH, levels: levels.length, players: n,
					humans: params.humans, seed: params.seed || 1, starts: new Array(n).fill(null), undergroundStarts: 0 },
				new Set(params.accommodate || []));
				const zones0 = plan0.perLevel[0];
				const conns0 = plan0.connections.filter(c => c.aRef && c.bRef && c.aRef.l === 0 && c.bRef.l === 0)
					.map(c => ({ ...c, a: c.aRef.i, b: c.bRef.i }));
				const free = chooseTemplateLayout({ tplZones: zones0, tplConns: conns0, W: params.mapW, H: params.mapH,
					playerStarts: [], seed: params.seed || 1, p: layoutBiomes, tries: 8 });
				const pos = new Map(), own = new Map();
				for (const z of startZones) {
					const i = zones0.findIndex(q => q.id === z.id);
					if (i >= 0) { pos.set(z.id, free.seeds[i]); own.set(z.id, Number(z.owner)); }
				}
				// S684: the levels the start zones take under the default for this template (assignLevels, owner-blind: a random town's start goes to the level holding fewer zones), so the
					// spread is scored on each level; null when every start is on the surface
					const modeS = require('./stockChoices').resolveUndergroundStarts((params.biomes || {}).undergroundStarts, { seed: params.seed || 1, hasTemplate: true, levels: levels.length,
						templateStartsAnyLevel: require('./stockChoices').templateStartsAnyLevel(ft.name),
						templateForcesStarts: zonesAll.some(z => /start/i.test(String(z.type || '')) && (z.forcedLevel || z.mirrorLevel !== undefined)) }).mode;
					const lvS = levels.length === 2 && modeS ? assignLevels(zonesAll, { levels: 2, seed: params.seed || 1, starts: [], undergroundStarts: modeS }) : null;
					const pick = pickSpread(pos, own, n, lvS);
				if (pick) {
					const was = [...own.keys()].sort((a, b) => own.get(a) - own.get(b)).slice(0, n);
					// the zones the players take are the ones that keep a start's size and extra town: the fit runs again on the template with
					// the new owners (it had run with owners 1..n, so a zone chosen later was fitted as an idle start, lost its neutral town and
					// kept the small size: K's 36x36 two players, 2026-10-06, red 2 towns and blue 1)
					const baseOwn = new Map();
					for (const z of resolveZones(fitBase.raw)) if (/start/i.test(String(z.type || '')) && z.owner) baseOwn.set(z.id, Number(z.owner));
					const refit = fitZonesToMap(permuteOwners(fitBase.raw, baseOwn, pick.set), fitBase.req);
					fitTemplate = { ...ft, raw: refit.raw, notes: [...fitBase.notes, ...refit.notes] };
					console.error(`[gen] start zones: the players take zones ${pick.set.join(', ')} (the template's own order would be ${was.join(', ')}), `
						+ `least distance between two ${(100 * pick.min / Math.hypot(params.mapW, params.mapH)).toFixed(0)}% of the diagonal`);
				}
			}
		} catch (e) { console.error('[gen] start zones: spread not applied (' + e.message + ')'); }
	}
	const tplZonesEarly = params.template ? resolveZones(loadFitTemplate().raw) : null;
	const ownerZone = i => tplZonesEarly && tplZonesEarly.find(z => Number(z.owner) === i + 1
		&& /start/i.test(String(z.type || '')));
	// the lobby's humans take a template's playerStart zones before its cpuStart ones (colorStarts.js), so the colour shuffle never seats a person in a computer's zone
	if (tplZonesEarly && (params.players || []).length) {
		const swapped = require('../rmg/colorStarts').seatHumansOnPlayerStarts(params.players, i => (ownerZone(i) || {}).type, params.teams, observerIndex);
		if (swapped.length) console.error('[gen] humans seated on player starts: ' + swapped.map(([i, j]) => `${params.players[i].color} and ${params.players[j].color} traded starts`).join(', '));
	}
	// Which level each start is on (template.js assignLevels, the engine's
	// rule): a player's picked town native to the surface stays up, one native
	// to the underground alone (Dungeon) goes down, a random town lands on
	// either. The level of a native terrain is read from its allowedLayers.
	// K (2026-09-27): starts underground by default, overridable by the player
	// (the undergroundStarts lever: 0 never, 1 as the game does, 2 always).
	const terrainByName = name => {
		const bare = String(name || '').replace(/^.*:/, '').toLowerCase();
		for (const [, t] of assetIndex.terrains)
			if (String(t.identifier || '').toLowerCase() === bare
				|| String(t.name || '').replace(/^.*:/, '').toLowerCase() === bare) return t;
		return null;
	};
	const startNative = (params.players || []).map((p, i) => {
		if (i === observerIndex || !p.chosenFaction || p.chosenFaction === 'random') return null;
		const f = resolveFaction(p.chosenFaction);
		const t = f ? terrainByName(nativeOf(f)) : null;
		const layers = (t && t.allowedLayers) || [];
		if (!layers.length) return null;
		return layers.includes('underground') && !layers.includes('surface') ? 'underground' : 'surface';
	});
	const undergroundChoice = require('./stockChoices').resolveUndergroundStarts((params.biomes || {}).undergroundStarts, {
		seed: params.seed || 1, hasTemplate: !!tplZonesEarly, levels: levels.length, templateStartsAnyLevel: !!tplZonesEarly && require('./stockChoices').templateStartsAnyLevel(loadFitTemplate().name),
		templateForcesStarts: !!(tplZonesEarly && tplZonesEarly.some(z => /start/i.test(String(z.type || '')) && (z.forcedLevel || z.mirrorLevel !== undefined))) });
	if (undergroundChoice.note) console.error('[gen] ' + undergroundChoice.note);
	const levelReq = { levels: levels.length, seed: params.seed || 1, starts: startNative,
		undergroundStarts: undergroundChoice.mode };
	// Dragon islands set to Several small or One large on a two-level island map (2026-10-16, the Template Factory's pairwise grid pw_001: the lever
	// had nothing to act on, the dragon zones being underground): the template's underground zones come up to the surface islands
	// (template.js buildZonePlan); Auto keeps them below. Island water: the Islands content, or Normal water in the Islands or Archipelago
	// layout. VMAPGEN_DRAGONS_UP=0 off.
	const dragonsUp = process.env.VMAPGEN_DRAGONS_UP !== '0' && levels.length > 1 && !mirrorOn
		&& [1, 2].includes(Math.round(Number((params.biomes || {}).dragonIslandLayout) || 0))
		&& (Math.round(Number((params.biomes || {}).waterContentMode)) === 2
			|| (Math.round(Number((params.biomes || {}).waterContentMode)) === 1 && !!(WATER_SHAPES[Math.round(Number((params.biomes || {}).waterShape))] || {}).islands));
	// without a template the starts are the only zones decided up front: the
	// same rule over them alone, a random town to the level with fewer starts
	const freeStarts = !tplZonesEarly && observerIndex < 0
		? (params.players || []).map((p, i) => ({ id: i + 1, type: 'playerStart', owner: i + 1 })) : null;
	const startLevels = observerIndex >= 0 ? null
		: tplZonesEarly ? assignLevels(tplZonesEarly, levelReq) : assignLevels(freeStarts, levelReq);
	if (startLevels)
		(params.players || []).forEach((p, i) => {
			const z = tplZonesEarly ? ownerZone(i) : freeStarts[i];
			const l = z ? startLevels.get(z.id) : undefined;
			if (l !== undefined && p.townPos && (p.townPos.l || 0) !== l) p.townPos = { ...p.townPos, l };
		});
	if (startLevels && (params.players || []).some(p => p.townPos && p.townPos.l > 0))
		console.error('[gen] starts underground: ' + (params.players || [])
			.filter(p => p.townPos && p.townPos.l > 0).map(p => p.color).join(', '));
	// The template decides where its starts go. The engine lays start zones out
	// with the rest (CZonePlacer) and puts each town inside its zone; we pin
	// starts to fixed cells, so the cells have to suit the template's links.
	// First the CLI's cells, handed to the start zones the way the links
	// arrange them (startOrder.js). Then, for two to four players on the
	// surface, a few other symmetric arrangements (opposite edges, other
	// corners, triangles), each laid out and partitioned dry the way planLevel
	// will; the one whose zones realize the most template links wins, and a tie
	// keeps the CLI's cells. Two diagonal corners, the only 2-player choice
	// before, left one of Blockbuster M's links to a portal on every seed.
	// VMAPGEN_START_ORDER=0 keeps the CLI's cells (for measuring the change).
	const startCell = new Map();
	let presetSeeds0 = null;  // the free layout the start cells came from, if they did
	let ownCentres = null;    // a template's own zone centres (template-settings.json `layout`)
	if (tplZonesEarly && process.env.VMAPGEN_START_ORDER !== '0') {
		const tplRawEarly = loadFitTemplate().raw;
		const cand = (params.players || []).map((p, i) => ({ i, zone: ownerZone(i), pos: p.townPos }))
			.filter(s => s.i !== observerIndex && s.zone && s.pos);
		// level by level: handing all of them out at once, whatever their
		// levels, gave [HotA] Nostalgia one arrangement for every roll, and on
		// seed 5001 it left 3 of 14 links between levels with no gate or portal
		for (const l of new Set(cand.map(s => s.pos.l))) {
			const onLevel = cand.filter(s => s.pos.l === l);
			const order = orderStarts(tplRawEarly, onLevel.map(s => s.zone.id), onLevel.map(s => s.pos));
			onLevel.forEach((s, k) => { if (order[k] !== k) startCell.set(s.i, onLevel[order[k]].pos); });
		}
		const n = (params.players || []).length;
		if (observerIndex < 0 && n >= 2 && n <= 4 && cand.length === n && cand.every(s => s.pos.l === 0)) {
			let plan0 = null;
			try {
				plan0 = buildZonePlan(tplRawEarly, tplZonesEarly, { w: params.mapW, h: params.mapH,
					levels: levels.length, players: n, humans: params.humans, seed: params.seed || 1,
					starts: startNative, undergroundStarts: levelReq.undergroundStarts, dragonsUp }, new Set(params.accommodate || []));
			} catch { plan0 = null; }
			if (plan0) {
				const W = params.mapW, H = params.mapH;
				const at = (x, y) => ({ l: 0, x, y });
				const TL = at(4, 4), TR = at(W - 5, 4), BL = at(4, H - 5), BR = at(W - 5, H - 5);
				const ML = at(4, H >> 1), MR = at(W - 5, H >> 1), MT = at(W >> 1, 4), MB = at(W >> 1, H - 5);
				const shapes = { 2: [[TR, BL], [ML, MR], [MT, MB]],
					3: [[TL, TR, MB], [BL, BR, MT], [TL, BL, MR], [TR, BR, ML]],
					4: [[MT, MB, ML, MR]] }[n] || [];
				const current = cand.map(s => startCell.get(s.i) || s.pos);
				const options = [current];
				for (const cells of shapes) {
					const o = orderStarts(tplRawEarly, cand.map(s => s.zone.id), cells);
					options.push(cand.map((s, k) => cells[o[k]]));
				}
				const zones0 = plan0.perLevel[0];
				const conns0 = plan0.connections.filter(c => c.aRef && c.bRef && c.aRef.l === 0 && c.bRef.l === 0)
					.map(c => ({ ...c, a: c.aRef.i, b: c.bRef.i }));
				// and the engine's own way: every zone free, starts included, the
				// start cells read off where the start zones land. 2SM4d puts its
				// two starts side by side in the middle, which no edge or corner
				// arrangement can give (7 of its 15 links were portals).
				const free = chooseTemplateLayout({ tplZones: zones0, tplConns: conns0, W, H,
					playerStarts: [], seed: params.seed || 1, p: layoutBiomes, tries: 8, balance: false });
				const zoneAt = s => zones0.findIndex(z => z.id === s.zone.id);
				if (cand.every(s => zoneAt(s) >= 0))
					options.push(cand.map(s => at(free.seeds[zoneAt(s)].x, free.seeds[zoneAt(s)].y)));
				const freeOption = options.length - 1;
				let best = null;
				const scored = options.map((cells, oi) => {
					const r = chooseTemplateLayout({ tplZones: zones0, tplConns: conns0, W, H,
						playerStarts: cells, seed: params.seed || 1, p: layoutBiomes, tries: 4,
						preset: oi === freeOption ? free.seeds : null, balance: false });
					// the least distance between two starts, and the mean (K, 2026-10-03: players spawn as far apart as possible)
					let min = Infinity, sum = 0, k = 0;
					for (let a = 0; a < cells.length; a++) for (let b = a + 1; b < cells.length; b++) {
						const d = Math.hypot(cells[a].x - cells[b].x, cells[a].y - cells[b].y); min = Math.min(min, d); sum += d; k++;
					}
					return { cells, missing: r.missing, oi, min: k ? min : 0, mean: k ? sum / k : 0 };
				});
				// the fewest broken links wins, unless an option that breaks at most VMAPGEN_START_SLACK more (default 1) puts the starts
				// farther apart: a broken link is a portal pair, two starts side by side is what K saw on most 2-player maps
				const slack = process.env.VMAPGEN_START_SLACK === undefined ? 1 : Number(process.env.VMAPGEN_START_SLACK);
				const fewest = Math.min(...scored.map(o => o.missing));
				for (const o of scored) {
					if (o.missing > fewest + slack) continue;
					if (!best || (slack === 0 ? o.missing < best.missing
						: (o.min > best.min + 1e-9 || (Math.abs(o.min - best.min) <= 1e-9 && (o.missing < best.missing || (o.missing === best.missing && o.mean > best.mean)))))) best = o;
				}
				if (process.env.VMAPGEN_START_TRACE) console.error('[gen] start options: ' + scored.map(o => `${o.oi}${o.oi === freeOption ? 'f' : ''}: ${o.missing} missing, min ${o.min.toFixed(0)}`).join('; ') + ` -> ${best.oi}`);
				if (best && best.oi > 0) {
					console.error(`[gen] template starts: ${best.oi === freeOption ? 'a free layout\'s start cells'
						: `arrangement ${best.oi + 1} of ${options.length}`} leave ${best.missing} link(s) `
						+ 'without a shared border in a dry layout');
					cand.forEach((s, k) => startCell.set(s.i, best.cells[k]));
					if (best.oi === freeOption) presetSeeds0 = free.seeds;
				}
			}
		}
		// a template whose settings place its zones as its original scenario does (template-settings.json `layout`: a centre per zone, in shares of the map; S730), for the full number of players: with fewer, the starts
		// lie as far apart as before. Left and right change places on half the seeds, and every centre moves a little
		const ownLayout = templateSettings(params.template).layout;
		if (ownLayout && observerIndex < 0 && n === tplZonesEarly.filter(z => /start/i.test(String(z.type || ''))).length && cand.length === n && cand.every(s => s.pos.l === 0 && ownLayout[s.zone.id])) {
			let ls = (Math.imul((Number(params.seed) || 1) ^ 0x1a707, 0x9e3779b1) >>> 0) || 1;
			const rl = () => { ls = (ls + 0x6D2B79F5) >>> 0; let t = ls; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const flip = rl() < 0.5, spot = (v, side, k) => Math.max(4, Math.min(side - 5, Math.round((v + (0.06 + 0.01 * k) * (rl() - 0.5)) * side)));   // farther off the later the draw
			// the centres are drawn again until every link of the template has a border, laid out dry as planLevel will: a link with none becomes a portal pair, and the roads fell in two on 2 of 10 maps
			// (3 of 40 starts with no road out of their land; K, S295)
			let zones0 = null, conns0 = null;
			try {
				const pl0 = buildZonePlan(tplRawEarly, tplZonesEarly, { w: params.mapW, h: params.mapH, levels: levels.length, players: n, humans: params.humans, seed: params.seed || 1,
					starts: startNative, undergroundStarts: levelReq.undergroundStarts, dragonsUp }, new Set(params.accommodate || []));
				zones0 = pl0.perLevel[0]; conns0 = pl0.connections.filter(c => c.aRef && c.bRef && c.aRef.l === 0 && c.bRef.l === 0).map(c => ({ ...c, a: c.aRef.i, b: c.bRef.i }));
			} catch { zones0 = null; }
			let least = Infinity, drawn = 0;
			for (; drawn < 24 && least > 0; drawn++) {
				const at = {}; for (const [id, [x, y]] of Object.entries(ownLayout)) at[id] = { x: spot(flip ? 1 - x : x, params.mapW, drawn), y: spot(y, params.mapH, drawn) };
				const known = zones0 && zones0.every(z => at[z.id]);
				const r = known ? chooseTemplateLayout({ tplZones: zones0, tplConns: conns0, W: params.mapW, H: params.mapH, playerStarts: cand.map(s => ({ l: 0, ...at[s.zone.id] })), seed: params.seed || 1, p: layoutBiomes, tries: 1, preset: zones0.map(z => ({ ...at[z.id] })) }) : { missing: 0, k: -1 };
				// and no start's land under 0.95 of its share of the ground: with the borders alone one start had 320 tiles where the others had 600, and no room for one of its mines
				let small = 0;
				if (known && r.zone) {
					const cells = zones0.map(() => 0); let land = 0; for (const z of r.zone) if (z >= 0) { cells[z]++; land++; }
					const mass = zones0.reduce((a, z) => a + (Number(z.size) || 1), 0);
					zones0.forEach((z, i) => { if (/start/i.test(String(z.type || ''))) small = Math.max(small, 1 - cells[i] / (land * (Number(z.size) || 1) / mass)); });
				}
				// a land lost or starved of ground makes the final layout turn the drawing down for another one, links or not (seed 231401515: 0 missing here, 2 on the map)
				const lost = (r.k === -1 ? r.missing : r.missing + 1) + (r.lost || 0) + (r.starved || 0) + (small > 0.05 ? Math.min(0.99, small) : 0); if (lost < least) { least = lost; ownCentres = at; }
			}
			cand.forEach(s => startCell.set(s.i, { l: 0, ...ownCentres[s.zone.id] })); presetSeeds0 = null;
			console.error(`[gen] zones placed as the template's original has them${flip ? ', left and right changed' : ''}; centres drawn ${drawn} time(s), ${Math.floor(least)} link(s) without a shared border in a dry layout${least % 1 ? `, a start's land ${Math.round(100 * (least % 1))} percent under its share` : ''}`);
		}
		for (const [i, c] of [...startCell])
			if (c.x === params.players[i].townPos.x && c.y === params.players[i].townPos.y) startCell.delete(i);
		if (startCell.size)
			console.error('[gen] template starts rearranged to fit its links: ' + [...startCell]
				.map(([i, c]) => `${params.players[i].color} to (${c.x},${c.y})`).join(', '));
	}
	const players = (params.players || []).map((p, i) => {
		const isObserver = i === observerIndex;
		const pos = isObserver
			? { l: 1, x: observerAnchor.x, y: observerAnchor.y }
			: (startCell.get(i) || p.townPos);
		const given = p.factions && p.factions.length ? p.factions : allFactions;
		let factions = given, pinned = null;
		// The player's own pick (p.chosenFaction, --factions: the lobby's at Begin)
		// is pinned, terrain and all, as the engine pins it; Random ('random') is
		// rolled and pinned the same way. With no pick at all (the map made before
		// the lobby's choices) a faction is still rolled for the start's terrain,
		// but the header offers every faction the zone allows: the start town is
		// a random town, and the game makes it whatever the player then picks. It
		// used to offer the rolled one alone, and the lobby could offer nothing
		// else (K, 2026-09-27: "MY FACTION IS PREDETERMINED").
		const chosen = p.chosenFaction && p.chosenFaction !== 'random' ? resolveFaction(p.chosenFaction) : null;
		const settled = !!p.chosenFaction;
		if (p.chosenFaction && p.chosenFaction !== 'random' && !chosen)
			console.error(`[gen] factions: ${p.color}'s pick "${p.chosenFaction}" is no faction this install has; rolled instead`);
		if (isObserver) factions = allFactions;
		else if (chosen) {
			pinned = chosen;
			factions = [chosen];
		} else if (factionAgnostic && ownerZone(i)) {
			const zoneTypes = zoneTownTypes(ownerZone(i), factionsForTowns);
			const pick = pickStartFaction(zoneTypes, pos.l > 0, factionRoll(i));
			pinned = pick ? pick.id : allFactions[(factionRoll(i) * allFactions.length) | 0];
			factions = settled ? [pinned] : (zoneTypes.length ? zoneTypes.map(f => f.id) : allFactions);
		} else if (factionAgnostic) {
			pinned = allFactions[(factionRoll(i) * allFactions.length) | 0];
			factions = settled ? [pinned] : allFactions;
		} else pinned = given.length === 1 ? given[0]
			: given[(factionRoll(i) * given.length) | 0];
		return {
			...p,
			factions,
			pinnedFaction: pinned,
			// An observer map is not a map anyone plays a side on: the two
			// contestants are AIOnly so a human cannot take one by accident,
			// and the sequestered slot is PlayerOnly so an AI never inherits
			// a seat it could not use.
			// aiOnly without observer is the other half of the same idea: a
			// map with no seat a human can take has no human player, and
			// Client.cpp:239 then turns the spectator interface on by itself,
			// so the whole map is visible with no client flag at all.
			canPlay: isObserver ? 'PlayerOnly'
				: (hasObserver || params.aiOnly) ? 'AIOnly' : p.canPlay,
			townPos: {
				l: pos.l,
				x: Math.min(Math.max(pos.x, townW - 1), params.mapW - 1),
				y: Math.min(Math.max(pos.y, townH - 1), params.mapH - 1),
			},
		};
	});
	// the faction each start's terrain follows, and how many the lobby offers
	console.error('[gen] factions: ' + players
		.map(p => `${p.color}=${p.pinnedFaction || p.factions.join('|')}`
			+ (p.factions.length > 1 ? ` (${p.factions.length} to pick from)` : '')).join('  '));
	// Surface water goes down before anything is planned: it can move a start
	// inland (a Continental sea takes the corners the starts were pinned to),
	// and the zones partition only the land it leaves.
	const surfaceIdx = players.map((p, i) => i)
		.filter(i => i !== observerIndex && players[i].townPos.l === 0);
	// Water and cave rock have to be drawable: each mask is checked against
	// the engine's own view patterns (maskcheck.js). The shore as water beside
	// a normal and a dirt terrain (sand fits anything), the two land groups
	// with the fewest shore sprites; the cave as rock beside subterranean.
	const coreTerrain = ident => {
		for (const [, t] of assetIndex.terrains)
			if (t.identifier === ident && String(t.name || '').startsWith('core:'))
				return { id: t.name, group: t.viewGroup || 'normal',
					transitionRequired: !!t.transitionRequired,
					passable: (t.moveCost || 0) > 0,
					isDirt: ident === 'dirt', isSand: ident === 'sand' };
		return null;
	};
	const viewPatternsEarly = loadTerrainViewPatterns(roots.installDir);
	const shoreCheck = coreTerrain('water') && coreTerrain('grass') && coreTerrain('dirt')
		? makeMaskChecker(viewPatternsEarly, coreTerrain('water'), [coreTerrain('grass'), coreTerrain('dirt')])
		: null;
	const caveChecker = coreTerrain('rock') && coreTerrain('subterra')
		&& process.env.VMAPGEN_CAVEFIT !== 'off'
		? makeMaskChecker(viewPatternsEarly, coreTerrain('rock'), [coreTerrain('subterra')])
		: null;
	// where the starts stood before the water moved any (the template check
	// below lays the dry map out from these, and water it has to make smaller
	// is laid again from them)
	const waterOrigins = new Map(surfaceIdx.map(i =>
		[players[i].color, { x: players[i].townPos.x, y: players[i].townPos.y }]));
	// K's standing architectural rule, 2026-09-28: "Priority: 1. Template 2.
	// water/dungeon 3. other map preferences... the template should always win
	// out over everything in 2." A zone the template connects to every real
	// player start (Jebus Cross's crossroads is the example on the table) is
	// the template's own defining centrepiece, not a generic preference water
	// gets to override: give its natural spot the same forced-dry protection
	// a player's own start already gets, so it fights for the map's centre
	// before water claims it, not whatever scrap of land is left after.
	// Appended after the real starts, never touched by the surfaceIdx-length
	// loops that zip plan.starts back onto players by position below.
	const hubAnchor = (() => {
		if (!tplZonesEarly || players.length < 2) return null;
		const conns = (loadFitTemplate().raw.connections || [])
			.map(c => ({ a: parseInt(c.a, 10), b: parseInt(c.b, 10), type: c.type }))
			.filter(c => c.type !== 'repulsive' && c.type !== 'forcePortal');
		const startIds = new Set();
		for (let i = 0; i < players.length; i++) { const z = ownerZone(i); if (z) startIds.add(z.id); }
		if (startIds.size < 2) return null;
		for (const z of tplZonesEarly) {
			if (startIds.has(z.id)) continue;
			const linked = new Set();
			for (const c of conns) {
				if (c.a === z.id && startIds.has(c.b)) linked.add(c.b);
				if (c.b === z.id && startIds.has(c.a)) linked.add(c.a);
			}
			if (linked.size !== startIds.size) continue;
			let x = 0, y = 0, n = 0;
			for (let i = 0; i < players.length; i++) {
				const oz = ownerZone(i);
				if (oz && startIds.has(oz.id)) { x += players[i].townPos.x; y += players[i].townPos.y; n++; }
			}
			return n ? { x: Math.round(x / n), y: Math.round(y / n) } : null;
		}
		return null;
	})();
	if (hubAnchor)
		console.error(`[gen] template's crossroads zone anchored near (${hubAnchor.x},${hubAnchor.y}), `
			+ 'protected from water');
	// the water plan for these settings, the starts moved inland where it covers them
	const planWater = biomes => {
		const plan = buildWaterPlan(params.mapW, params.mapH, biomes,
			surfaceIdx.map(i => ({ ...players[i].townPos, ...waterOrigins.get(players[i].color) }))
				.concat(hubAnchor ? [{ ...hubAnchor, hub: true }] : []),
			params.seed || 1, shoreCheck);
		surfaceIdx.forEach(i => { players[i].townPos = { ...players[i].townPos, ...waterOrigins.get(players[i].color) }; });
		if (!plan) return null;
		if (plan.unfit) console.error(`[gen] water: ${plan.unfit} shore tile(s) no sprite fits`);
		surfaceIdx.forEach((i, k) => {
			const m = plan.starts[k];
			if (!m.moved) return;
			console.error(`[gen] water: ${players[i].color}'s start moved inland from `
				+ `(${players[i].townPos.x},${players[i].townPos.y}) to (${m.x},${m.y})`);
			players[i].townPos = { ...players[i].townPos, x: m.x, y: m.y };
		});
		console.error(`[gen] water: ${plan.shape}, ${(100 * plan.coverage).toFixed(1)}% of the surface`);
		if (plan.hubCells && plan.hubCells.length)
			console.error("[gen] water: the crossroads island is left to boats, no land bridge to it");
		// the straits between islands are water whatever the amount says
		const asked = Number(biomes.waterCoverage) || 0;
		if (plan.islands && plan.coverage > asked + 0.03)
			console.error(`[gen] water: the ${plan.shape} layout needs about `
				+ `${Math.round(100 * plan.coverage)}% water to part the islands; `
				+ `${Math.round(100 * asked)}% was asked for`);
		return plan;
	};
	phase('seas');
	let waterPlan = planWater(params.biomes || {});
	// The observer is not a start the surface planner knows about: it has its
	// own level and its own town, placed by hand below.
	const makeStarts = () => players
		.map((p, i) => ({ ...p.townPos, color: p.color, owner: i + 1,
			native: nativeOf(p.pinnedFaction),
			// its faction is settled (picked, or rolled as Random at Begin), so its area keeps that faction's terrain (leadground.js)
			settled: !!p.chosenFaction,
			// the faction the start's town will be, bare (a free layout's dwellings follow it)
			faction: p.pinnedFaction ? String(p.pinnedFaction).slice(String(p.pinnedFaction).lastIndexOf(':') + 1).toLowerCase() : null }))
		.filter((_, i) => i !== observerIndex);
	let starts = makeStarts();

	// Biome plan drives both the WFC domains and the object layer.
	// Object pools from the live index: creature banks have no placeholder
	// type in the engine, so concrete mod-aware ids get placed directly
	// (the "dungeon structures" of the town-dependent spec). The seven core
	// banks come from the harvested table in economy.js and are always
	// available; these are the extras a mod contributes, and they only join
	// the pool on a map that declares its mods.
	const banks = [];
	// Dwellings, the same shape as banks: DWELLING_POOL (economy.js) is a
	// static harvest of the seventy-eight core dwellings, always available;
	// these are what a mod contributes, level-resolved against the live
	// creature index (a dwelling's own JSON only names the creature it
	// produces, not the level, and the census reads a stark dwellings
	// shortfall once mod content is in play the same way banks did before
	// today's fix - fidelity lens, 2026-09-25).
	const dwellings = [];
	// A template the generator can place: art to draw and a mask saying which
	// cells it blocks. Some mods leave the mask out (the engine fills it in
	// from elsewhere); once mod banks reached this pool, one of those crashed
	// footprintCells on 70 of the lens's 71 maps (2026-09-25).
	const placeables = o => (o.templates || []).filter(t => t.raw && t.raw.animation
		&& Array.isArray(t.raw.mask) && t.raw.mask.length);
	const placeable = o => placeables(o)[0];
	// A mod bank weighs what the engine's own draw gives it, from its rmg
	// rarity and value (economy.js bankRate), on the same scale as the core
	// banks. A flat 0.42 each used to put every one of this install's 55 at
	// about 2 a map, where real maps hold 15.6 Wolf Raider Pickets and 0.1
	// Demon Towers (bank_tally.js, 2026-09-26). A bank with no rmg entry, or one
	// a mod took out of the generator ("rmg": null), is never drawn.
	// the core banks as this install weighs them: a mod's patch to one (HotA's
	// rmgTweak puts the Imp Cache at 1500) holds on a map that declares its
	// mods; the utopia keeps its measured rate
	// mods' own art for a core bank on their terrains (New Pavilion's dunes
	// crypt and utopia), from the patches that name it, with the mod each
	// template needs declared
	const patchTpls = new Map();
	for (const [id, o] of assetIndex.objects)
		if (o.overrides)
			for (const t of placeables(o))
				if (t.allowedTerrains) {
					if (!patchTpls.has(o.overrides)) patchTpls.set(o.overrides, []);
					patchTpls.get(o.overrides).push({ raw: t.raw, terrains: t.allowedTerrains, mod: id.split(':')[0] });
				}
	const coreBanks = !useMods ? CORE_BANKS : CORE_BANKS.map(b => {
		const key = `core:${b.type}.${b.subtype}`;
		const o = assetIndex.objects.get(key);
		const extra = patchTpls.get(key);
		const tpls = extra ? [...(b.tpls || [{ raw: b.tpl, terrains: b.terrains || null }]), ...extra] : b.tpls;
		return { ...b, ...(tpls ? { tpls } : {}),
			...(o && b.type !== 'dragonUtopia' ? { rmg: o.rmg, weight: bankRate(o.rmg) } : {}) };
	}).filter(b => b.weight > 0);
	// Treasure chests the engine's way: every treasureChest subtype with an rmg
	// entry is a pile object of its own (TreasurePlacer::addCommonObjects),
	// drawn by rarity. Core's chest is always there; a map that declares its
	// mods adds theirs (The Great Expansion's spell stones, two treasure piles
	// and lost wagon in the reference mod set, the corpus's commonest treasure since
	// April), each with the templates its mod gives it and that mod declared,
	// and core's with a mod's art for that mod's terrain. content.js sizes the
	// count by the pool's rarity.
	const chests = [];
	{
		const coreKey = 'core:treasureChest.treasureChest';
		const core = assetIndex.objects.get(coreKey);
		chests.push({ type: 'treasureChest', subtype: 'treasureChest', core: true,
			rmg: useMods && core && core.rmg ? core.rmg : { value: 1500, rarity: 1000 },
			tpls: [{ raw: chestTemplate(), terrains: null },
				...(useMods ? (patchTpls.get(coreKey) || []) : [])] });
		if (useMods)
			for (const [id, o] of assetIndex.objects) {
				if (o.type !== 'treasureChest' || String(id).startsWith('core:') || o.overrides) continue;
				if (!o.rmg || !(o.rmg.value > 0) || !(o.rmg.rarity > 0)) continue;
				const tpls = placeables(o).map(x => ({ raw: x.raw, terrains: x.allowedTerrains || null }));
				if (tpls.length)
					chests.push({ type: 'treasureChest', subtype: o.subtype, rmg: o.rmg, tpls, mod: id.split(':')[0] });
			}
	}
	// The mods' own water objects (waterfill.js setModWater): one-visit sites and pickups whose every template names only water, with
	// an rmg entry, from a map that declares its mods. Banks and quest gates (guards) are left to their own passes.
	{
		const unscope = s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase();
		const list = [];
		if (useMods)
			for (const [id, o] of assetIndex.objects) {
				if (String(id).startsWith('core:') || o.overrides || o.handler !== 'configurable' || /bank|utopia|guard|gate|hut|seer/i.test(String(o.type))) continue;
				if (!o.rmg || !(o.rmg.value > 0) || !(o.rmg.rarity > 0)) continue;
				const t = placeables(o).find(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length
					&& x.allowedTerrains.every(a => unscope(a) === 'water'));
				if (!t) continue;
				list.push({ type: o.type, subtype: o.subtype, mod: id.split(':')[0], weight: o.rmg.rarity,
					tpl: { animation: String(t.raw.animation).replace(/\.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom } });
			}
		// VMAPGEN_WATER_AUDIT=FILE: every object (core and mods) with a template that allows water, and whether the water pass takes it (K 11-03, item 19a)
		if (process.env.VMAPGEN_WATER_AUDIT) {
			const rows = [];
			for (const [id, o] of assetIndex.objects) {
				if (o.overrides) continue;
				const ts = placeables(o); const wet = ts.filter(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.some(t => unscope(t) === 'water'));
				if (!wet.length) continue;
				const only = wet.some(x => x.allowedTerrains.every(t => unscope(t) === 'water'));
				const why = String(id).startsWith('core:') ? 'core' : o.handler !== 'configurable' ? 'handler ' + o.handler : /bank|utopia|guard|gate|hut|seer/i.test(String(o.type)) ? 'bank/guard/hut' : !(o.rmg && o.rmg.value > 0 && o.rmg.rarity > 0) ? 'no rmg value/rarity' : !only ? 'templates allow land too' : 'TAKEN';
				rows.push({ id, type: o.type, subtype: o.subtype, handler: o.handler, rmg: o.rmg || null, waterOnly: only, why, terrains: [...new Set(wet.flatMap(x => x.allowedTerrains.map(unscope)))] });
			}
			const cre = []; for (const [id, c] of assetIndex.creatures || []) if (c && (c.onlyOnWaterMap || /water|sea|ocean|kraken|pirate|sail|siren|nix/i.test(id))) cre.push({ id, level: c.level, faction: c.faction, onlyOnWaterMap: !!c.onlyOnWaterMap });
			fs.writeFileSync(process.env.VMAPGEN_WATER_AUDIT, JSON.stringify({ objects: rows, creatures: cre }, null, 1));
		}
		require('../biome/waterfill').setModWater(list);
		// the mods' water creature banks (HotA's Temple of the Sea, Tides of War's Dread Skipper...): every template only water, an rmg entry
		// (waterfill.js places them after a sea's other objects, on a stream of their own; K 2026-11-03, item 19a)
		const banks = [];
		if (useMods) for (const [id, o] of assetIndex.objects) {
			if (String(id).startsWith('core:') || o.overrides || !/^(creatureBank|dragonUtopia)$/.test(String(o.type))) continue;
			if (!o.rmg || !(o.rmg.value > 0) || !(o.rmg.rarity > 0)) continue;
			const t = placeables(o).find(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length && x.allowedTerrains.every(q => unscope(q) === 'water'));
			if (!t) continue;
			banks.push({ type: o.type, subtype: o.subtype, mod: id.split(':')[0], weight: o.rmg.rarity, tpl: { animation: String(t.raw.animation).replace(/.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom } });
		}
		require('../biome/waterfill').setModWaterBanks(banks);
		// the mods' water decor (static, every template only water) and generic one-visit objects with an rmg entry and only water templates
		const extra = [];
		if (useMods) for (const [id, o] of assetIndex.objects) {
			if (String(id).startsWith('core:') || o.overrides || !(o.handler === 'static' || (o.handler === 'generic' && o.rmg && o.rmg.value > 0 && o.rmg.rarity > 0))) continue;
			const t = placeables(o).find(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length && x.allowedTerrains.every(q => unscope(q) === 'water'));
			if (!t) continue;
			extra.push({ type: o.type, subtype: o.subtype, mod: id.split(':')[0], weight: (o.rmg && o.rmg.rarity) || 100, tpl: { animation: String(t.raw.animation).replace(/.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom } });
		}
		require('../biome/waterfill').setModWaterExtra(extra);
		const sites = [];
		if (useMods) for (const [id, o] of assetIndex.objects) {
			if (String(id).startsWith('core:') || o.overrides || !/^(dwelling|market)$/.test(String(o.handler))) continue;
			const t = placeables(o).find(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length && x.allowedTerrains.every(q => unscope(q) === 'water'));
			if (!t) continue;
			sites.push({ type: o.type, subtype: o.subtype, mod: id.split(':')[0], weight: (o.rmg && o.rmg.rarity) || 100, tpl: { animation: String(t.raw.animation).replace(/.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom } });
		}
		require('../biome/waterfill').setModWaterSites(sites);
		const wportals = [];
		if (useMods) for (const [id, o] of assetIndex.objects) {
			if (String(id).startsWith('core:') || o.overrides || o.type !== 'monolithTwoWay') continue;
			const t = placeables(o).find(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length && x.allowedTerrains.every(q => unscope(q) === 'water'));
			if (t) wportals.push({ type: o.type, subtype: o.subtype, mod: id.split(':')[0], tpl: { animation: String(t.raw.animation).replace(/\.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom } });
		}
		require('../biome/waterfill').setModWaterPortals(wportals);
		if (sites.length) console.error(`[gen] water: ${sites.length} mod water site kind(s): ${sites.map(m => m.subtype).join(', ')}`);
		if (extra.length) console.error(`[gen] water: ${extra.length} mod water decor and pickup kind(s): ${extra.map(m => m.subtype).join(', ')}`);
		if (banks.length) console.error(`[gen] water: ${banks.length} mod water bank(s) to place: ${banks.map(m => m.subtype).join(', ')}`);
		if (list.length) console.error(`[gen] water: ${list.length} mod object(s) made for the water: ${list.map(m => m.type).join(', ')}`);
	}
	// Scenery for the mod terrains, from the obstacles their mods bring
	// (decor.js registerTerrainDecor): every static object's template that
	// names the terrain, taken from the mod entry that brings it, so its mod is
	// known and declared (terrainDecorMods, read when the header is built).
	// Each type draws as often as any other, a big one (mountain, trees) at
	// full weight and a one-cell ornament at a sixth, across its templates;
	// the pieces of four cells or more also stand alone as packs for the early
	// pack pass. Core terrains keep their harvested pools.
	clearTerrainDecor();
	clearTerrainBarriers();
	const terrainDecorMods = new Map();
	if (useMods) {
		const unscopeName = s => String(s).slice(String(s).lastIndexOf(':') + 1).toLowerCase();
		for (const [shortId, t] of assetIndex.terrains) {
			if (DECOR_TERRAINS.includes(shortId) || !(t.moveCost > 0) || !(t.allowedLayers || []).length) continue;
			const name = unscopeName(t.identifier);
			const byType = new Map();
			for (const [id, o] of assetIndex.objects) {
				if (o.handler !== 'static' || String(id).startsWith('core:')) continue;
				const mod = id.split(':')[0];
				for (const tp of o.templates || []) {
					if (!tp.allowedTerrains || !tp.allowedTerrains.some(x => unscopeName(x) === name)) continue;
					if (!tp.raw || !tp.raw.animation || !Array.isArray(tp.raw.mask) || !tp.raw.mask.length) continue;
					// blocking cells in the engine's alphabet (B, H, A, T); the
					// index's footprint counts V, the drawn-only cells, as well
					const cells = blockingCells({ animation: tp.raw.animation, mask: tp.raw.mask }, 0, 0).length;
					if (!cells) continue;
					const animation = String(tp.raw.animation).replace(/\.def$/i, '');
					const e = { type: o.type, subtype: o.subtype, animation, mask: tp.raw.mask, cells, mod };
					if (!byType.has(o.type)) byType.set(o.type, []);
					byType.get(o.type).push(e);
				}
			}
			const clusters = [], single = [];
			for (const list of byType.values()) {
				const mean = list.reduce((a, e) => a + e.cells, 0) / list.length;
				const w = Math.min(1, mean / 6) / list.length;
				for (const e of list) {
					(e.cells > 1 ? clusters : single).push({ ...e, weight: w });
					terrainDecorMods.set(e.animation, e.mod);
				}
			}
			if (!clusters.length && !single.length) continue;
			const packs = clusters.filter(e => e.cells >= 4).map(e => {
				const tpl = { animation: e.animation, mask: e.mask };
				return { size: e.cells, cells: blockingCells(tpl, 0, 0).map(([x, y]) => [x, y]),
					objects: [{ type: e.type, subtype: e.subtype, animation: e.animation, mask: e.mask, dx: 0, dy: 0 }] };
			});
			registerTerrainDecor(shortId, { clusters, single, packs });
			registerTerrainBarriers(shortId, single.map(e => ({ type: e.type, subtype: e.subtype,
				animation: e.animation, mask: e.mask })));
		}
		console.error(`[gen] mod terrain scenery: ${[...new Set(terrainDecorMods.values())].length} mod(s), `
			+ `${terrainDecorMods.size} template(s)`);
	}
	// The mods' own obstacle sets (retile.js registerModSet). A zone's scenery
	// ends up as the art of the sets it draws, as the engine's prepareBiome
	// draws them (the retile pass), and mods add sets for core terrains as well
	// as their own: HotA's palms and dunes on sand, glaciers on snow. Our core
	// terrains had core art only, where the corpus's are 7-47% mods' art; with
	// this install's sets the engine's draw predicts those shares within a few
	// points (sand 44% against 47%, swamp 40 against 39). A set's template names
	// resolve as the engine resolves them (the set's own mod first, then core's,
	// then any other), H3's own through the core sets' snapshot, and every mod
	// piece is declared with its mod.
	clearModSets();
	if (useMods && (assetIndex.obstacleSets || []).length) {
		const lc = s => String(s).toLowerCase().replace(/\.def$/, '');
		const unscoped = s => lc(s).slice(lc(s).lastIndexOf(':') + 1);
		const byName = new Map();
		for (const [, o] of assetIndex.objects) {
			if (o.handler !== 'static') continue;
			for (const tp of o.templates || []) {
				if (!tp.name || !tp.raw || !tp.raw.animation || !Array.isArray(tp.raw.mask) || !tp.raw.mask.length) continue;
				const scope = tp.scope || 'core';
				if (!byName.has(lc(tp.name))) byName.set(lc(tp.name), new Map());
				byName.get(lc(tp.name)).set(scope, { type: o.type, subtype: o.subtype, scope,
					animation: String(tp.raw.animation).replace(/\.def$/i, ''), mask: tp.raw.mask });
			}
		}
		const h3 = coreSetTemplates();
		const shortOf = new Map([...assetIndex.terrains].map(([s, t]) => [unscoped(t.identifier || ''), s]));
		let sets = 0, pieces = 0; const found = [], changed = [];
		const from = new Set();
		for (const set of assetIndex.obstacleSets) {
			if (set.scope === 'core' && !set.patchedBy) continue;   // core's are in the snapshot, but for those a mod changed (S744)
			const templates = [];
			for (const raw of set.templates) {
				const scoped = byName.get(unscoped(raw));
				const t = scoped && (scoped.get(set.scope) || scoped.get('core') || scoped.values().next().value);
				if (t) {
					templates.push(t);
					if (t.scope !== 'core') terrainDecorMods.set(t.animation, t.scope);
				} else if (h3.has(unscoped(raw))) templates.push(h3.get(unscoped(raw)));
			}
			const terrains = set.terrains.map(n => shortOf.get(n)).filter(Boolean);
			if (set.scope === 'core') { changeCoreSet(set.name, { type: set.type, terrains, factions: set.factions, templates }); changed.push(`${set.name} (${set.patchedBy.join(', ')})`); continue; }
			if (!templates.length || !terrains.length) continue;
			found.push({ set, terrains, templates });
		}
		// a set of trees that is flowering bushes to the eye goes among the bushes, where the ground has other woods (pictures.js blossomShare; K, S744: "SET IN THE RIGHT FEATURE CLUSTER/AMONG ITS OWN PEERS")
		const pics = require('../biome/pictures'), picRoots = pics.spriteRoots().length ? pics.spriteRoots() : [roots.userDir, roots.installDir].filter(Boolean), bushes = found.filter(f => f.set.type === 'tree' && pics.blossomShare(f.templates.map(t => t.animation), picRoots) > 0.05);
		for (const f of found) {
			const { set, terrains, templates } = f;
			for (const short of terrains) {
				const woods = ((setsOrPieces(short) || {}).tree || []).length || found.some(o => o !== f && o.set.type === 'tree' && !bushes.includes(o) && o.terrains.includes(short));
				registerModSet(short, bushes.includes(f) && woods ? 'plant' : set.type, { name: `${set.scope}:${set.name}`, factions: set.factions, templates });
			}
			sets++; pieces += templates.length; from.add(set.scope);
		}
		console.error(`[gen] mod obstacle sets: ${sets} from ${from.size} mod(s), ${pieces} template(s)${changed.length ? `; ${changed.length} of the game's own changed: ${changed.join(', ')}` : ''}${bushes.length ? `; among the bushes: ${bushes.map(f => f.set.name).join(', ')}` : ''}`);
	}
	// the ground a zone stands on, by the short id content.js knows it by: the
	// name a template's allowedTerrains uses, and whether an "any land"
	// template may stand there (TerrainType::isLand and isPassable)
	const terrainNames = new Map([...assetIndex.terrains].map(([shortId, t]) => [shortId, {
		name: String(t.identifier || '').toLowerCase(),
		land: !(t.types || []).some(k => /^(WATER|ROCK)$/i.test(k)),
	}]));
	// A creature named in a mod's config resolves the way the engine does it
	// (CIdentifierStorage::getPossibleIdentifiers, ModDescription.cpp:51-63):
	// a scoped name as written; an unscoped one in the mod itself, then in
	// what it depends on, which is its "depends" list plus its parent and top
	// parent for a submod, then core. Not transitive, as in the engine.
	const modById = new Map(ordered.map(m => [m.__id, m]));
	const resolveCreature = (scope, name) => {
		if (!name) return null;
		const n = String(name);
		if (n.includes(':')) return assetIndex.creatures.get(n) || null;
		const mod = modById.get(scope);
		const parts = scope.split('.');
		const scopes = [scope, ...((mod && mod.depends) || []).map(d => String(d).split('@')[0].trim().toLowerCase()),
			parts.slice(0, -1).join('.'), parts[0], 'core'];
		for (const s of scopes) {
			if (!s) continue;
			const c = assetIndex.creatures.get(`${s}:${n}`);
			if (c) return c;
		}
		return null;
	};
	if (useMods)
		for (const [id, o] of assetIndex.objects) {
			// a patch's templates and rmg already joined the object it names
			if (String(id).startsWith('core:') || o.overrides) continue;
			const t = placeable(o);
			if (!t) continue;
			const weight = o.type === 'creatureBank' ? bankRate(o.rmg) : 0;
			// every template goes along with the terrains it allows, for
			// content.js to take the one a zone's ground can carry
			if (weight > 0)
				banks.push({ subtype: o.subtype, aiValue: o.aiValue || 0, weight, rmg: o.rmg,
					tpl: t.raw, tpls: placeables(o).map(x => ({ raw: x.raw, terrains: x.allowedTerrains || null })),
					mod: id.split(':')[0], creatures: o.bankCreatures || [] });
			// a dwelling every template of which stands on water only is the sea's (the water objects above), never a land zone's: a coral
			// reef stood on a dragon island's dirt (MapGen Dev's water gate on 80e0387, w_mediterranean_144_s1, (89,56), 2026-10-14)
			const seaOnly = placeables(o).every(x => Array.isArray(x.allowedTerrains) && x.allowedTerrains.length
				&& x.allowedTerrains.every(a => String(a).slice(String(a).lastIndexOf(':') + 1).toLowerCase() === 'water'));
			if (/^creatureGenerator/.test(o.type) && o.creature && !seaOnly) {
				const scope = id.split(':')[0];
				const cre = resolveCreature(scope, o.creature);
				if (cre && cre.level >= 1)
					dwellings.push({ type: o.type, subtype: o.subtype, level: cre.level,
						weight: 1, tpl: t.raw, mod: scope, creatures: o.creatures || [o.creature], id });
			}
		}
	// Every dwelling as the engine's treasure piles see it (TreasurePlacer::
	// addDwellings): the faction of the creature it produces (a zone takes only
	// its own town type's), and its price and odds: its rmg value and rarity
	// when it has them, else its creature's AI value x weekly growth at odds 40.
	// Core's creatures carry neither figure in their configs; CRTRAITS.TXT does.
	// The faction of every dwelling, by the creature it produces: a town biome gets its own town's dwellings
	// and no others (K, 2026-09-30: "CASTLE UNIT GENERATION RIGHT NEXT TO CONFLUX"). Keyed "type|subtype".
	const dwellingFactions = new Map(), dwellingLevels = new Map();
	{
		const bareF = s => String(s || '').slice(String(s || '').lastIndexOf(':') + 1).toLowerCase();
		const note = (d, scope) => {
			const o = assetIndex.objects.get(d.id || `core:${d.type}.${d.subtype}`);
			const cre = o && o.creature && resolveCreature(scope, o.creature);
			if (cre && cre.faction) dwellingFactions.set(`${d.type}|${d.subtype}`, bareF(cre.faction));
			if (cre && cre.level >= 1) dwellingLevels.set(`${d.type}|${d.subtype}`, cre.level);
		};
		for (const d of DWELLING_POOL) note(d, 'core');
		for (const d of dwellings) note(d, d.mod);
	}
	const h3Traits = h3CreatureTraits([roots.userDir, roots.installDir]);
	const engineDwellings = [];
	{
		const bare = s => String(s || '').slice(String(s || '').lastIndexOf(':') + 1).toLowerCase();
		const priced = (o, cre, entry) => {
			if (!o || !cre) return;
			const h3 = typeof cre.index === 'number' && cre.scope === 'core' ? h3Traits.get(cre.index) : null;
			const ai = cre.aiValue > 0 ? cre.aiValue : h3 && h3.aiValue;
			const growth = cre.growth > 0 ? cre.growth : h3 && h3.growth;
			const rmg = o.rmg && o.rmg.value > 0 ? o.rmg : null;
			const value = rmg ? rmg.value : ai && growth ? ai * growth : 0;
			if (!(value > 0)) return;
			engineDwellings.push({ ...entry, faction: bare(cre.faction) || 'neutral', value,
				prob: rmg ? (rmg.rarity || 0) : 40, fromRmg: !!rmg });
		};
		for (const d of DWELLING_POOL) {
			const o = assetIndex.objects.get(`core:${d.type}.${d.subtype}`);
			priced(o, o && o.creature && resolveCreature('core', o.creature), d);
		}
		for (const d of dwellings) {
			// by the index id: a mod may file its dwellings under core's group
			// ("core:creatureGeneratorCommon"), which an id rebuilt from type misses
			const o = assetIndex.objects.get(d.id);
			priced(o, o && o.creature && resolveCreature(d.mod, o.creature), d);
		}
		// Core's creatures are priced from the game's own CRTRAITS.TXT, which
		// lives in the user folder's game data. Without it the core factions
		// would have no dwellings at all, so the whole map keeps the zone model
		// (content.js) rather than a half-priced table.
		if (!h3Traits.size) {
			engineDwellings.length = 0;
			console.error('[gen] dwellings: CRTRAITS.TXT not found (no user folder named?), '
				+ 'template zones use the zone model');
		}
	}
	// A creature theme (--theme): the dwellings whose creatures belong to the
	// family, core's (the Golem Factory's four golems, the gargoyle parapet)
	// and, on a map that declares its mods, theirs. content.js draws a share
	// of the map's dwellings from these (guardCreatures.js themeDwellingPool).
	const themeDwellings = params.guardTheme
		? themeDwellingPool(params.guardTheme, DWELLING_POOL, dwellings, assetIndex.objects,
			Number.isFinite(params.dwellingThemeShare) ? params.dwellingThemeShare : 0.5)
		: null;
	if (themeDwellings)
		console.error(`[gen] theme ${params.guardTheme}: ${themeDwellings.pool.length} dwelling kind(s) `
			+ `(${themeDwellings.pool.map(d => d.subtype).join(', ') || 'none'}), share ${themeDwellings.share}`);
	// and the creature banks guarded by the family or paying out in it (none in
	// core; HotA's experimental shop and The Great Expansion's sculptor's
	// monument in the reference mod set), a smaller share because there are so few kinds
	const themeBanks = params.guardTheme
		? themeBankPool(params.guardTheme, coreBanks, banks, assetIndex.objects,
			Number.isFinite(params.bankThemeShare) ? params.bankThemeShare : 0.3)
		: null;
	if (themeBanks)
		console.error(`[gen] theme ${params.guardTheme}: ${themeBanks.pool.length} bank kind(s) `
			+ `(${themeBanks.pool.map(b => b.subtype).join(', ') || 'none'}), share ${themeBanks.share}`);
	// RMG template mode: --template names a zone-graph preset from the
	// install's own rmg configs (or a file path). Strict constraints
	// (minSize/maxSize/players/humans/forcedLevel) fail loudly unless an
	// accommodation names them.
	let zonePlan = null;
	// A template runs at whatever size, level count and player count the player
	// asked for (K, 2026-09-27: "IT SHOULD ALWAYS ACCOMMODATE THE PLAYER'S
	// WISHES"): every constraint it names is accommodated and logged, and the
	// map is made. params.strictTemplate (--strict 1) keeps the old refusal for
	// tools that want a template only inside its own ranges, relaxed by
	// params.accommodate alone.
	const templateAcc = new Set(params.strictTemplate ? (params.accommodate || [])
		: ['size', 'players', 'humans', 'underground', ...(params.accommodate || [])]);
	if (params.template) {
		const tpl = loadFitTemplate();
		for (const note of tpl.notes) console.error(`[gen] template accommodation: ${note}`);
		const zones = resolveZones(tpl.raw);
		const req = { w: params.mapW, h: params.mapH, levels: levels.length,
			players: players.length, humans: params.humans, seed: params.seed || 1,
			starts: startNative, undergroundStarts: levelReq.undergroundStarts, dragonsUp };
		const acc = templateAcc;
		const { violations, accommodated } = checkConstraints(tpl.raw, zones, req, acc);
		for (const a of accommodated)
			console.error(`[gen] template accommodation: ${a}`);
		if (violations.length)
			throw new Error(`template "${tpl.name}" cannot run: `
				+ violations.join('; ')
				+ ' (relax with --accommodate size,players,humans,underground)');
		// a template with a ground of its own (template-settings.json `ground`; biome/weave.js, S730) lays every surface zone with its leading ground; the others are woven in at the end
		const ownGround = templateSettings(tpl.name).ground;
		if (ownGround) for (const z of zones) if (levels.length < 2 || !(z.terrainTypes || []).every(t => /subterra/i.test(t)) || !(z.terrainTypes || []).length) { z.terrainTypes = [ownGround.lead]; z.matchTerrainToTown = false; delete z.bannedTerrains; }
		zonePlan = buildZonePlan(tpl.raw, zones, req, acc);
		zonePlan.templateSettings = templateSettings(tpl.name);
		zonePlan.templateName = tpl.name;
		if (presetSeeds0) zonePlan.presetSeeds = { 0: presetSeeds0 };
		if (ownCentres && zonePlan.perLevel[0].every(z => ownCentres[z.id])) zonePlan.presetSeeds = { 0: zonePlan.perLevel[0].map(z => ({ ...ownCentres[z.id] })) };
		console.error(`[gen] template "${tpl.name}": ${zones.length} zones, `
			+ `${zonePlan.connections.length} connections, `
			+ `${zonePlan.perLevel.map(l => l.length).join('/')} per level`);
	}
	const biomeParams = params.biomes || {};
	// Water against a template (queue 25d). A template's zones were sized for
	// a dry map; water takes ground from them, and where it lies decides
	// whose. Lay the zones out dry and wet (layout only, no content) and
	// refuse water that crushes a zone the dry layout did not, or that leaves
	// more of the template's links without a shared border than a few. The
	// verdict is taken on three fixed layout seeds, majority rules, so it
	// belongs to the settings (template, size, players, levels, water) rather
	// than to one roll of the map seed. The refusal names the reason and what
	// does fit, so the player can choose.
	// Water on a template map the engine's way (water.js adoptWater; MapGen Dev, 2026-10-02): lay the zones out dry, then
	// turn the outer part of each surface zone to water (Normal) or make every zone an island (Islands), as VCMI's
	// WaterAdopter does. The water is never refused for the template's links: boats cross it. VMAPGEN_ADOPT_WATER=0 keeps
	// the shape-first water and the refusal below.
	const adoptMode = zonePlan && process.env.VMAPGEN_ADOPT_WATER !== '0'
		? ({ 1: 'normal', 2: 'islands' })[Math.round(Number(biomeParams.waterContentMode))] : null;
	// Islands on a ONE-level map whose template forces zones underground (Coldshadow's Fantasy: the four dragon caches, zones
	// 17 to 20, and their central hub): K, 2026-10-03, "C. make it random variably between a centralized dragon island and
	// smaller ones". Each seed picks. Centralized: those zones, and the zone linked to three or more of them, are laid in a ring
	// round the map's centre (layoutAnchors, the layout's own pull toward a point) and make ONE island (the water treats them as
	// one zone). Otherwise each is an island of its own, as the rule gives. VMAPGEN_ISLAND_CLUSTER=1 or 0 forces a variant.
	let clusterAnchors = null, clusterPlan = null, clusterMask = null, isleAnchors = null;
	// K, 2026-10-15 (the lead's order 09:33): "on island maps where there is room, we should have variation between 4 (or perhaps more on larger maps)
	// smaller islands containing the dragon dwellings, and one large island having them all". On every island layout (Islands content, or the
	// Islands or Archipelago layout whatever the content), the lever Dragon islands (dragonIslandLayout: 0 by seed, 1 several small, 2 one large)
	// picks; by seed, one large only where there is room for it: a map of 108 or more a side. VMAPGEN_ISLAND_CLUSTER=1 or 0 still forces it.
	const isleShape = WATER_SHAPES[Math.round(Number(biomeParams.waterShape))];
	let dragonIslesApart = false, dragonRing = null, startRing = false, ringOf = () => null;   // several small dragon islands: each keeps its own dwellings (plan.js gatherDragons stands aside)
	const isleLayout = adoptMode === 'islands' || !!(adoptMode && isleShape && isleShape.islands);
	if (isleLayout && (zonePlan.perLevel.length === 1 || zonePlan.dragonsUp) && process.env.VMAPGEN_ISLAND_CLUSTER !== '0') {
		const forced = new Set((zonePlan.zones || []).filter(z => z.forcedLevel === 'underground').map(z => z.id));
		const coin = (Math.imul((params.seed || 1) >>> 0, 2654435761) >>> 9) & 1;
		const lever = Math.round(Number(biomeParams.dragonIslandLayout) || 0), room = Math.min(params.mapW, params.mapH) >= 108;
		// several small dragon islands sit in a ring round the map's centre (K, 2026-10-06, "the coldshadow dwellings only spawn in the middle",
		// still binding: the lead, 2026-10-15 10:20): each dragon zone's seed is drawn toward its point on that ring, as the one-large cluster's are
		ringOf = () => {
			if (process.env.VMAPGEN_DRAGON_RING === '0') return null;
			const ring = [...forced].sort((a, b) => a - b), order = zonePlan.perLevel[0].map(z => z.id), out = order.map(() => null);
			const rr = Number(process.env.VMAPGEN_DRAGON_RING_R || 0.2) * Math.min(params.mapW, params.mapH), turn = Math.PI / 4 + coin * Math.PI / ring.length;
			ring.forEach((id, j) => { const a = turn + (j * 2 * Math.PI) / ring.length; out[order.indexOf(id)] = { x: params.mapW / 2 + rr * Math.cos(a), y: params.mapH / 2 + rr * Math.sin(a), k: 25 }; });
			return out;
		};
		// Auto draws one large by seed where there is room; a layout try whose start islands are cramped is refused, and with none kept the dragon
		// zones are islands of their own (VMAPGEN_DRAGON_AUTO_LARGE=0: Auto never draws one large)
		const large = process.env.VMAPGEN_ISLAND_CLUSTER === '1' || lever === 2 || (lever === 0 && room && coin === 1 && process.env.VMAPGEN_DRAGON_AUTO_LARGE !== '0');
		if (forced.size >= 2 && large) {
			const ids = new Set(forced);
			const linkedTo = id => zonePlan.connections.filter(c => (c.a === id && forced.has(c.b)) || (c.b === id && forced.has(c.a))).length;
			for (const z of zonePlan.perLevel[0]) if (!ids.has(z.id) && linkedTo(z.id) >= 3) ids.add(z.id);
			const order = zonePlan.perLevel[0].map(z => z.id);
			clusterPlan = { ids: [...ids], order, ring: [...ids].filter(id => forced.has(id)).sort((a, b) => a - b),
				hub: [...ids].filter(id => !forced.has(id)) };
		} else if (forced.size >= 2) {
			dragonIslesApart = true;
			dragonRing = ringOf();   // the ring round the centre (ringOf, above)
		}
		if (!clusterPlan && forced.size >= 2) console.error(`[gen] islands: the dragon zones are islands of their own (${lever === 1 ? 'the lever' : !room ? 'under 108 a side' : 'by seed'})`);
	}
	if (adoptMode) {
		// on island and Mediterranean water the zones' areas are balanced harder (exponent 1.2 against 0.8): on ten Archipelago 108 seeds the worst
		// start-zone land spread went 9.64 to 2.82 (MapGen Dev, balance_switches.js, 2026-10-15). VMAPGEN_ISLE_BALANCE=0 off.
		// (island layouts only: on the Mediterranean it cut a start off from its land zones, start-reach-water.test.js 108 seed 7001, and failed
		// two of MapGen Dev's ten Mediterranean 108 cases against one)
		if (isleLayout && process.env.VMAPGEN_ISLE_BALANCE !== '0') biomeParams.zoneBalanceExp = 1.2;
		const origin = starts.map(s => waterOrigins.get(s.color) || { x: s.x, y: s.y });
		// on island and Mediterranean water the starts stand evenly on a ring round the map's centre, each keeping its own direction from it in
		// turn (the lead, 2026-10-15 09:58, after K: "interested in balance though... the zones look to be offset from the center a lot": the four
		// starts' middle sat 0.14 of the width off the centre on Archipelago, the start zones' land 1.73 times apart). VMAPGEN_START_RING=0 off.
		// The ring's radius 0.46 of the side: at 0.36 six starts on 144x144 squeezed the zones between them (the Opus Reviewer, pass 86: 4 zones
		// under 40% land on seeds 2042393645 and 46, against 1 and 0), at 0.46 1 and 0, and ten Archipelago 108 seeds kept their balance.
		// (island layouts only: on the Mediterranean, whose starts already stood round its sea (0.01 off the centre), the ring made the start zones'
		// land spread worse, median 1.54 to 2.26 on ten 108 seeds)
		if (isleLayout && origin.length >= 2 && process.env.VMAPGEN_START_RING !== '0') {
			startRing = true;
			const cx = params.mapW / 2, cy = params.mapH / 2, rr = Number(process.env.VMAPGEN_START_RING_R || 0.46) * Math.min(params.mapW, params.mapH);
			const ang = origin.map(q => Math.atan2(q.y - cy, q.x - cx)), byAng = origin.map((q, i) => i).filter(i => !(starts[i].l > 0)).sort((i, j) => ang[i] - ang[j]);
			const a0 = ang[byAng[0]], n = byAng.length;
			byAng.forEach((i, k) => { const a = a0 + (2 * Math.PI * k) / n; origin[i] = { ...origin[i], x: Math.round(cx + rr * Math.cos(a)), y: Math.round(cy + rr * Math.sin(a)) }; });
			// and each player's own start is that point, for the map's layout and its town (the layout drew from it; the town stood where the free
			// water plan had moved it inland)
			for (const i of byAng) { const p = players.find(q => q.color === starts[i].color); if (p) p.townPos = { ...p.townPos, x: origin[i].x, y: origin[i].y }; }
			starts = makeStarts();
			biomeParams.startRingAim = process.env.VMAPGEN_START_RING_AIM !== '0';   // each town on its own ring direction (plan.js cellsByCentre)
			console.error(`[gen] water: the starts on an even ring round the centre, ${Math.round(rr)} tiles out`);
		}
		// layoutForWater (island layouts only): the trial layouts are balanced as the map's own is, so the water is cut for the layout the map gets
		// (on the Mediterranean it failed three tests, start-reach-water 108 and 144 seed 7001 and lever-gaps' sea in the middle)
		const dryLayout = anchors => planMap({
			W: params.mapW, H: params.mapH,
			levels: zonePlan.perLevel.length, playerStarts: starts.map((s, k) => ({ ...s, x: origin[k].x, y: origin[k].y })),
			params: { ...biomeParams, seed: params.seed || 1, zonePlan, waterMask: null, layoutOnly: true, layoutSurfaceOnly: true, layoutForWater: isleLayout, waterIslands: false,
				...(anchors ? { layoutAnchors: anchors } : {}) },
			terrainShortIds, tileIdsByShort, numTiles: tiles.length,
			objectPools: { banks, dwellings, coreBanks, chests, terrainNames }, terrainInfo: assetIndex.terrains,
		}).plans[0];
		const wetLayout = (plan, anchors) => planMap({
			W: params.mapW, H: params.mapH,
			levels: zonePlan.perLevel.length, playerStarts: starts.map((s, k) => ({ ...s, x: plan.starts[k] ? plan.starts[k].x : origin[k].x, y: plan.starts[k] ? plan.starts[k].y : origin[k].y })),
			params: { ...biomeParams, seed: params.seed || 1, zonePlan, waterMask: plan.mask, layoutOnly: true, layoutSurfaceOnly: true, layoutForWater: isleLayout, waterIslands: !!plan.islands,
				...(anchors ? { layoutAnchors: anchors } : {}) },
			terrainShortIds, tileIdsByShort, numTiles: tiles.length,
			objectPools: { banks, dwellings, coreBanks, chests, terrainNames }, terrainInfo: assetIndex.terrains,
		}).plans[0];
		// On island layouts the map's own layout is checked once the water is cut (layoutCheck, below) and, failing, the water and layout are
		// drawn again with the next layout seed, at most 8 tries, the one with fewest problems kept (the lead, 2026-10-15 12:02: the layout was
		// judged on the try and not on the final map; K's seed 2042393645 kept a zone at 37% land). VMAPGEN_LAYOUT_CHECK=0: one try, unchecked.
		const medLayout = !!(adoptMode && isleShape && isleShape.id === 'mediterranean' && process.env.VMAPGEN_LAYOUT_CHECK_MED !== '0');
		const layoutTries = (isleLayout || medLayout) && process.env.VMAPGEN_LAYOUT_CHECK !== '0' ? Number(process.env.VMAPGEN_LAYOUT_CHECK_TRIES || 8) : 1;
		const apart0 = dragonIslesApart, ring0 = dragonRing;
		let keptTry = null;
		// the map's own layout, drawn as planOnce draws it (same water, anchors and starts), and what is wrong with it: (a) a zone of 60 cells or
		// more under 40% land (K, 2026-10-10); (b) the dragon zones of one large not in one piece, or a dragon zone of several small off the
		// middle ring or without land (K, 2026-10-06, "the coldshadow dwellings only spawn in the middle"); (c) a start island under 200 tiles or
		// under half the middle start's, or two starts on one island; (d) a dragon zone's land on a start's island, a tenth of its land or more. A way off the start's island
		// (monolith, land link, or shipyard) is decided with the objects and is the playable gate's line.
		const layoutCheck = () => {
			const Wd = params.mapW, Hd = params.mapH, N = Wd * Hd, m = waterPlan.mask, cx = Wd / 2, cy = Hd / 2, side = Math.min(Wd, Hd);
			const fin = planMap({
				W: Wd, H: Hd, levels: zonePlan.perLevel.length, playerStarts: starts,
				params: { ...biomeParams, seed: params.seed || 1, zonePlan, waterMask: m, layoutOnly: true, layoutSurfaceOnly: true, layoutForWater: true,
					...(clusterAnchors ? { layoutAnchors: clusterAnchors } : isleAnchors ? { layoutAnchors: isleAnchors, islesHeld: true } : {}),
					...(dragonIslesApart ? { dragonIslesApart: true } : {}),
					waterIslands: !!(waterPlan.islands || (waterPlan.hubCells && waterPlan.hubCells.length)),
					hubCells: waterPlan.hubCells || null },
				terrainShortIds, tileIdsByShort, numTiles: tiles.length,
				objectPools: { banks, dwellings, coreBanks, chests, terrainNames }, terrainInfo: assetIndex.terrains,
			}).plans[0], z = fin.zone;
			const comp = new Int32Array(N).fill(-1), sizes = [];
			for (let s0 = 0; s0 < N; s0++) {
				if (m[s0] || comp[s0] >= 0) continue;
				let n = 0; const st = [s0]; comp[s0] = sizes.length;
				while (st.length) { const c = st.pop(); n++; const x = c % Wd, y = (c / Wd) | 0;
					for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy, k = v * Wd + u; if (u >= 0 && v >= 0 && u < Wd && v < Hd && !m[k] && comp[k] < 0) { comp[k] = sizes.length; st.push(k); } } }
				sizes.push(n);
			}
			const zs = zonePlan.perLevel[0], cells = zs.map(() => 0), land = zs.map(() => 0), sx = zs.map(() => 0), sy = zs.map(() => 0), onComp = zs.map(() => new Map());
			for (let c = 0; c < N; c++) {
				const q = z[c];
				if (!(q >= 0) || q >= zs.length) continue;
				cells[q]++;
				if (m[c]) continue;
				land[q]++; sx[q] += c % Wd; sy[q] += (c / Wd) | 0; onComp[q].set(comp[c], (onComp[q].get(comp[c]) || 0) + 1);
			}
			const bad = [];
			// A zone's land share is judged against the land the player left: under 40%, or under half the map's land share when there is more
			// water than that allows (2026-10-16, the Template Factory's pairwise grid: at Amount of water 0.6 a zone's cells, its sea included,
			// average 40% land, and 8 of 10 failing island maps had zones at 27 to 39%; the starved ones were at 4 to 19%). 0.25 water: 37.5%,
			// 0.6: 20%. VMAPGEN_LAND_FLOOR_FIXED=1 is the old fixed 40%.
			let dry = 0; for (let c = 0; c < N; c++) if (!m[c]) dry++;
			const landFloor = process.env.VMAPGEN_LAND_FLOOR_FIXED === '1' ? 0.4 : Math.min(0.4, 0.5 * dry / N);
			// on the Mediterranean only the start zones' land is judged: its dragon junctions are islands in the sea by design (under 40% land), and
			// the starts share the land ring. Each start zone 200 land tiles or more and half the middle one's, the largest at most the spread
			// factor over the smallest (MapGen Dev's w_mediterranean_108_s7001: green's start zone 97 land tiles against 336 to 691, its start
			// walking 30; the ten Mediterranean 108 seeds' start-zone land worst 6.03 times apart). VMAPGEN_LAYOUT_CHECK_MED=0 off.
			if (!isleLayout) {
				const spreadMed = Number(process.env.VMAPGEN_LAYOUT_CHECK_SPREAD || 2);
				const sz = [...new Set(starts.filter(q => !(q.l > 0)).map(q => z[Math.round(q.y) * Wd + Math.round(q.x)]).filter(i => i >= 0 && i < zs.length))];
				const sl = sz.map(i => land[i]).sort((a, b) => a - b), mid = sl[sl.length >> 1];
				for (const i of sz) if (land[i] < 200 || land[i] < 0.5 * mid) bad.push(`start zone ${i} with ${land[i]} land tiles against a middle ${mid}`);
				if (sl.length >= 2 && sl[sl.length - 1] > spreadMed * sl[0]) bad.push(`start zones' land ${sl[0]} to ${sl[sl.length - 1]} tiles`);
				// and the 40% land rule for every zone of the ring (K, 2026-10-10), the dragon junctions apart: a layout drawn again for the starts
				// once kept zone 9 at 2 land tiles, the ring's way through it gone and zone 1 reached by no start on foot (start-reach-water 108 seed 7001)
				zs.forEach((zt, i) => {
					if (!zt || zt.wasUnderground || zt.forcedLevel === 'underground') return;
					if (land[i] < 40) bad.push(`zone ${i} with ${land[i]} land tiles`);
					else if (cells[i] >= 60 && land[i] < landFloor * cells[i]) bad.push(`zone ${i} ${Math.round(100 * land[i] / cells[i])}% land`);
				});
				return bad;
			}
			zs.forEach((t, i) => { if (cells[i] >= 60 && land[i] < landFloor * cells[i]) bad.push(`zone ${i} ${Math.round(100 * land[i] / cells[i])}% land`); });
			const dragons = zs.map((t, i) => (t && (t.wasUnderground || t.forcedLevel === 'underground') ? i : -1)).filter(i => i >= 0);
			if (clusterAnchors && clusterPlan) {
				const grp = clusterPlan.ids.map(id => clusterPlan.order.indexOf(id)), per = new Map();
				let all = 0;
				for (const i of grp) for (const [k, n] of onComp[i]) { per.set(k, (per.get(k) || 0) + n); all += n; }
				const most = Math.max(0, ...per.values());
				if (!all || most < 0.95 * all) bad.push(`the dragon island in ${per.size} pieces (${most} of ${all} land tiles in one)`);
			} else if (clusterPlan && (process.env.VMAPGEN_ISLAND_CLUSTER === '1' || Math.round(Number(biomeParams.dragonIslandLayout) || 0) === 2)) {
				// One large set by the lever and fallen back to several small (Auto may fall back): the dragon group split over 5 islands on
				// MapGen Dev's i_islands_144_s8 and i_archipelago_108_s8 with dragonIslandLayout 2, judged clean as several small
				bad.push('One large fell back to several small');
			} else if (dragonIslesApart && dragonRing) {
				for (const i of dragons) {
					if (!land[i]) { bad.push(`dragon zone ${i} without land`); continue; }
					const r = Math.hypot(sx[i] / land[i] - cx, sy[i] / land[i] - cy) / side;
					if (r > 0.32) bad.push(`dragon zone ${i} off the middle ring (${r.toFixed(2)} of the side out)`);
				}
			}
			const startAt = starts.filter(s => !(s.l > 0)).map(s => comp[Math.round(s.y) * Wd + Math.round(s.x)]), startIsles = [...new Set(startAt)];
			if (startIsles.length < startAt.length && !startIsles.includes(-1)) bad.push(`${startAt.length - startIsles.length + 1} starts on one island`);
			if (startIsles.some(k => k < 0)) bad.push('a start in the sea');
			const isl = startIsles.filter(k => k >= 0), sl = isl.map(k => sizes[k]).sort((a, b) => a - b), mid = sl[sl.length >> 1];
			for (const k of isl) if (sizes[k] < 200 || sizes[k] < 0.5 * mid) bad.push(`a start island of ${sizes[k]} tiles against a middle ${mid}`);
			// (e) the start islands more than twice apart (VMAPGEN_LAYOUT_CHECK_SPREAD): capping a start zone's land did not even them (seeds
			// 2042393645 and 46 went 1.16 and 2.14 to 2.13 and 2.45), an island holds its neighbours' land too
			const spreadMax = Number(process.env.VMAPGEN_LAYOUT_CHECK_SPREAD || 2);
			if (sl.length >= 2 && sl[sl.length - 1] > spreadMax * sl[0]) bad.push(`start islands ${sl[0]} to ${sl[sl.length - 1]} tiles`);
			const startSet = new Set(isl);
			for (const i of dragons) {
				let n = 0;
				for (const [k, v] of onComp[i]) if (startSet.has(k)) n += v;
				if (land[i] && n >= 0.1 * land[i]) bad.push(`dragon zone ${i} with ${n} of its ${land[i]} land tiles on a start's island`);
			}
			return bad;
		};
		for (let lt = 0; lt < layoutTries; lt++) {
			biomeParams.layoutSeed = lt ? (((params.seed || 1) + lt * 7919) >>> 0) || 1 : undefined;
			clusterAnchors = null; clusterMask = null; isleAnchors = null; dragonIslesApart = apart0; dragonRing = ring0;
			let dry = null;
			if (clusterPlan) {
				// The layout is a force drawing, and a spring to a point does not hold five zones in one piece: of four seeds one
				// came out whole. So the anchors are tried in turn (the ring turned and widened a little each time) until the
				// cluster's zones touch one another through each other, at most 12 tries; none, and the zones are islands of their own.
				const { order, ring, hub, ids } = clusterPlan;
				const cx = params.mapW / 2, cy = params.mapH / 2, base = Number(process.env.VMAPGEN_CLUSTER_RING || 0.18) * Math.min(params.mapW, params.mapH);
				const idx = ids.map(id => order.indexOf(id));
				for (let k = 0; k < (lt ? 3 : 8) && !dry; k++) {   // 3 on a layout drawn again
					const d = base * (0.85 + 0.06 * (k % 6)), turn = Math.PI / 4 + k * 0.41;
					const anchors = order.map(() => null);
					ring.forEach((id, j) => { const a = turn + (j * 2 * Math.PI) / ring.length; anchors[order.indexOf(id)] = { x: cx + d * Math.cos(a), y: cy + d * Math.sin(a), k: 25 }; });
					for (const id of hub) anchors[order.indexOf(id)] = { x: cx, y: cy, k: 25 };
					const trial = dryLayout(anchors);
					// a mask from the dry layout, a layout drawn with it, a mask from that, and a layout drawn with THAT one: the last
					// is the map's own (the layout is only deterministic for the same water), and it must leave the cluster's land in
					// one piece. Water moves the layout, so nothing short of drawing it again with the final water says.
					const mask1 = buildAdoptedPlan(params.mapW, params.mapH, trial.zone, adoptMode, origin, params.seed || 1, shoreCheck, [idx], biomeParams.waterShape, biomeParams.waterCoverage, null, biomeParams.islandShape);
					const wet1 = wetLayout(mask1, anchors);
					const mask2 = buildAdoptedPlan(params.mapW, params.mapH, wet1.zone, adoptMode, origin, params.seed || 1, shoreCheck, [idx], biomeParams.waterShape, biomeParams.waterCoverage, null, biomeParams.islandShape);   // the layout's own water (without it One large made one land mass of an Archipelago map)
					const wet2 = wetLayout(mask2, anchors);
					const Wd = params.mapW, Hd = params.mapH, m = mask2.mask, comp = new Int32Array(Wd * Hd).fill(-1), sizes = [];
					for (let s0 = 0; s0 < Wd * Hd; s0++) {
						if (m[s0] || comp[s0] >= 0) continue;
						let n = 0; const st = [s0]; comp[s0] = sizes.length;
						while (st.length) { const c = st.pop(); n++; const x = c % Wd, y = (c / Wd) | 0;
							for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + dx, v = y + dy; if (u >= 0 && v >= 0 && u < Wd && v < Hd && !m[v * Wd + u] && comp[v * Wd + u] < 0) { comp[v * Wd + u] = sizes.length; st.push(v * Wd + u); } } }
						sizes.push(n);
					}
					const inCluster = new Set(idx), per = new Map();
					let landCells = 0;
					for (let c = 0; c < Wd * Hd; c++) if (inCluster.has(wet2.zone[c]) && comp[c] >= 0) { per.set(comp[c], (per.get(comp[c]) || 0) + 1); landCells++; }
					const best = Math.max(0, ...per.values());
					// and no start on that island: a start whose zone joined it walked 45 and 38 tiles before a dragon zone's guards (K's 144 six-player
					// Archipelago options, seeds 2042393645 and 47; the gate's floor is 50)
					const bestComp = [...per].find(([, n]) => n === best), startZ = new Set(zonePlan.perLevel[0].map((z, i) => (z && /Start$/.test(z.type || '') ? i : -1)).filter(i => i >= 0));
					let onIsle = false;
					if (bestComp) for (let c = 0; c < Wd * Hd && !onIsle; c++) if (comp[c] === bestComp[0] && startZ.has(wet2.zone[c])) onIsle = true;
					// and every start's own island holds room: its zone's land 200 tiles or more and half the middle start's or more (the short
					// starts of one large, 45 and 38 tiles, stood on cramped start islands; the lead, 2026-10-15 10:58: a failed try is drawn again; at three quarters
					// of the middle every try of three seeds was refused)
					const sz = [...new Set(origin.map(q => wet2.zone[Math.round(q.y) * Wd + Math.round(q.x)]).filter(z => z >= 0))];
					const sl = sz.map(z => { let n = 0; for (let c = 0; c < Wd * Hd; c++) if (wet2.zone[c] === z && !m[c]) n++; return n; }).sort((a, b) => a - b);
					const roomy = !sl.length || (sl[0] >= 200 && sl[0] >= 0.5 * sl[sl.length >> 1]);
					if (!roomy || onIsle) console.error(`[gen] islands: one large, layout try ${k + 1} refused: ${onIsle ? 'a start zone on the dragon island' : 'a start island of ' + sl[0] + ' land tiles against a middle ' + sl[sl.length >> 1]}`);
					if (landCells > 0 && best >= 0.95 * landCells && !onIsle && roomy) {
						clusterAnchors = anchors; dry = wet2; clusterMask = mask2;
						console.error(`[gen] islands: a centralized island of zones ${ids.join(', ')} (layout try ${k + 1}, ${best} land cells in one piece)`);
					}
				}
				if (!dry) { dragonIslesApart = true; dragonRing = ringOf(); console.error(`[gen] islands: no layout kept the dragon zones together, apart from every start, in ${lt ? 3 : 8} tries; they are islands of their own, on the middle ring`); }
			}
			if (!dry) dry = dryLayout(dragonRing);
			let cutFrom = dry;   // the layout the water below is cut from
			// a one-level map's dragon junctions (the zones the template keeps below ground) are islands in a Mediterranean (water.js adoptWater)
			const isleZones = zonePlan.perLevel.length === 1 || zonePlan.dragonsUp ? new Set((zonePlan.perLevel[0] || []).map((z, i) => (z && (z.wasUnderground || z.forcedLevel === 'underground') ? i : -1)).filter(i => i >= 0)) : null;
			waterPlan = clusterMask || buildAdoptedPlan(params.mapW, params.mapH, dry.zone, adoptMode, origin, params.seed || 1, shoreCheck, null, biomeParams.waterShape, biomeParams.waterCoverage, isleZones && isleZones.size ? isleZones : null, biomeParams.islandShape);
			if (waterPlan && waterPlan.hubCells && waterPlan.hubCells.length) console.error(`[gen] water: the dragon junctions in the sea are islands, ${waterPlan.hubCells.length} tiles`);
			// each junction's seed held on its own island in the map's layout (water.js adoptWater isleAt). Held only in the last layout,
			// the other zones shuffled round the pins and one treasure zone lost all its land (K's 1583610596, 2026-10-14); so the dry
			// layout is drawn again with the pins and the water is cut from that one, as the cluster above does
			const anchorsOf = plan => {
				const a = zonePlan.perLevel[0].map(() => null);
				for (const q of plan.isleAt) a[q.z] = { x: q.x, y: q.y, pin: true };
				return a;
			};
			if (!clusterMask && waterPlan && waterPlan.isleAt && waterPlan.isleAt.length) {
				const held = dryLayout(anchorsOf(waterPlan));
				const again = buildAdoptedPlan(params.mapW, params.mapH, held.zone, adoptMode, origin, params.seed || 1, shoreCheck, null, biomeParams.waterShape, biomeParams.waterCoverage, isleZones, biomeParams.islandShape);
				if (process.env.VMAPGEN_WATER_TRACE) console.error('[water] islands ' + JSON.stringify(waterPlan.isleAt) + ' then ' + JSON.stringify(again.isleAt) + ' land at each ' + again.isleAt.map(q => again.mask[q.y * params.mapW + q.x] ? 'wet' : 'dry').join(',') + ', island tiles ' + again.hubCells.length + ' of ' + waterPlan.hubCells.length);
				// taken only when every island middle is dry (the Opus Reviewer, pass 51: the count alone was checked)
				if (again.isleAt && again.isleAt.length === waterPlan.isleAt.length && again.isleAt.every(q => !again.mask[q.y * params.mapW + q.x])) { waterPlan = again; cutFrom = held; }
				isleAnchors = anchorsOf(waterPlan);
			}
			// on island water every zone is pinned on the middle of the land the water kept for it: the map's own layout is drawn again on the water,
			// and unpinned its zones took in sea the water was not cut for (seed 2042393645 zone 18: 55% land as cut, 37% as drawn) and put a start's
			// town on a point of its island facing the sea (K's 1583610596, Archipelago, a start walking 6 tiles). VMAPGEN_ISLE_PIN_ALL=0: junctions only.
			if (!clusterMask && waterPlan && waterPlan.islands && cutFrom && process.env.VMAPGEN_ISLE_PIN_ALL !== '0') {
				const W0 = params.mapW, a = isleAnchors ? isleAnchors.slice() : zonePlan.perLevel[0].map(() => null), sum = new Map();
				for (let c = 0; c < W0 * params.mapH; c++) {
					const z = cutFrom.zone[c];
					if (z < 0 || waterPlan.mask[c]) continue;
					const e = sum.get(z) || sum.set(z, { x: 0, y: 0, n: 0, cells: [] }).get(z);
					e.x += c % W0; e.y += (c / W0) | 0; e.n++; e.cells.push(c);
				}
				let pinned = 0;
				for (const [z, e] of sum) {
					// a start's zone follows its start, as the layout draws it (pinned too, starts walked 24 and 26 tiles on seeds 22 and 26), except where the
					// starts stand on the even ring: pinned there, MapGen Dev's ten Archipelago 108 seeds went loot spread median 1.78 to 1.48, start-zone land
					// 1.75 to 1.69, every start 148 tiles or more (VMAPGEN_PIN_STARTS=0 or 1 forces it)
					const zt = zonePlan.perLevel[0][z];
					if (z >= a.length || a[z] || (zt && /Start$/.test(zt.type || '') && !(process.env.VMAPGEN_PIN_STARTS === '1' || (startRing && process.env.VMAPGEN_PIN_STARTS !== '0')))) continue;
					const mx = e.x / e.n, my = e.y / e.n;
					let best = e.cells[0], bd = Infinity;
					for (const c of e.cells) { const d = (c % W0 - mx) ** 2 + (((c / W0) | 0) - my) ** 2; if (d < bd) { bd = d; best = c; } }
					a[z] = { x: best % W0, y: (best / W0) | 0, pin: true };
					pinned++;
				}
				if (pinned) { isleAnchors = a; console.error(`[gen] water: ${pinned} zone(s) pinned on the middle of their own island for the map's layout`); }
			}
			if (layoutTries > 1) {
				const bad = layoutCheck();
				console.error(`[gen] ${isleLayout ? 'islands' : 'Mediterranean'}: final layout, try ${lt + 1}${lt ? ` (layout seed ${biomeParams.layoutSeed})` : ''}: ${bad.length ? bad.length + ' problem(s): ' + bad.join('; ') : 'clean'}`);
				if (!keptTry || bad.length < keptTry.bad.length)
					keptTry = { lt, bad, seed: biomeParams.layoutSeed, waterPlan, clusterAnchors, clusterMask, isleAnchors, dragonIslesApart, dragonRing };
				if (!bad.length) break;
			}
		}
		if (keptTry && keptTry.bad.length) {
			({ waterPlan, clusterAnchors, clusterMask, isleAnchors, dragonIslesApart, dragonRing } = keptTry);
			biomeParams.layoutSeed = keptTry.seed;
			console.error(`[gen] ${isleLayout ? 'islands' : 'Mediterranean'}: no final layout clean in ${layoutTries} tries; try ${keptTry.lt + 1} kept, ${keptTry.bad.length} problem(s)`);
		}
		console.error(`[gen] water: ${adoptMode} the engine's way, ${(100 * waterPlan.coverage).toFixed(1)}% of the surface`);
	}
	if (waterPlan && zonePlan && !adoptMode && !process.env.VMAPGEN_WATER_FORCE) {
		const SEEDS = [101, 202, 303];
		const tplRaw = loadFitTemplate().raw;
		const tplName = loadFitTemplate().name;
		const layout = (mask, startList, plan, seed, islands = false) => planMap({
			W: params.mapW, H: params.mapH,
			levels: plan.perLevel.length, playerStarts: startList,
			params: { ...biomeParams, seed, zonePlan: plan, waterMask: mask, layoutOnly: true, layoutSurfaceOnly: true, sizeDraw: 0,
				waterIslands: islands },
			terrainShortIds, tileIdsByShort, numTiles: tiles.length,
			objectPools: { banks, dwellings, coreBanks, chests, terrainNames }, terrainInfo: assetIndex.terrains,
		}).plans[0].stats;
		const figures = st => {
			const tot = st.sizes.reduce((a, v) => a + v * v, 0) || 1;
			const ratios = st.zoneLand.map((n, i) => n / (st.landCells * st.sizes[i] ** 2 / tot));
			return { st, ratios, crushed: ratios.filter(r => r < 0.4).length };
		};
		const withMoved = moved => starts.map((s, k) => ({ ...s, x: moved[k].x, y: moved[k].y }));
		const origin = starts.map(s => waterOrigins.get(s.color) || { x: s.x, y: s.y });
		const dryCache = new Map();
		const dryFor = (plan, seed) => {
			const key = `${plan.perLevel.length}:${seed}`;
			if (!dryCache.has(key)) dryCache.set(key, figures(layout(null, withMoved(origin), plan, seed)));
			return dryCache.get(key);
		};
		const severity = (wet, dry) => 100 * (wet.crushed - dry.crushed) + wet.st.unfulfilled - dry.st.unfulfilled;
		const judge = (biomes, plan) => {
			let fails = 0, worst = null;
			for (const seed of SEEDS) {
				const dry = dryFor(plan, seed);
				const wp = buildWaterPlan(params.mapW, params.mapH, biomes, origin, seed);
				const wet = figures(layout(wp.mask, withMoved(wp.starts), plan, seed, !!wp.islands));
				const ok = wet.crushed <= dry.crushed && wet.st.unfulfilled
					<= dry.st.unfulfilled + Math.max(1, Math.round(0.15 * dry.st.links));
				if (!ok) fails++;
				if (!worst || severity(wet, dry) > severity(worst.wet, worst.dry)) worst = { wet, dry };
			}
			return { ...worst, ok: fails * 2 < SEEDS.length };
		};
		const ZONE_WORDS = { playerStart: 'player start', cpuStart: 'computer start' };
		const verdict = judge(biomeParams, zonePlan);
		if (!verdict.ok) {
			const { wet, dry } = verdict;
			const shapeOf = i => WATER_SHAPES[i].label;
			const pct = v => `${Math.round(100 * v)}%`;
			const chosen = Math.max(0, Math.min(WATER_SHAPES.length - 1, Math.round(Number(biomeParams.waterShape) || 0)));
			const cover = Number(biomeParams.waterCoverage);
			let worst = 0;
			for (let i = 1; i < wet.ratios.length; i++) if (wet.ratios[i] < wet.ratios[worst]) worst = i;
			const why = wet.crushed > dry.crushed
				? `its ${ZONE_WORDS[wet.st.types[worst]] || wet.st.types[worst]} zones would keep only ${pct(wet.ratios[worst])} of their share of the land`
				: `${wet.st.unfulfilled} of its ${wet.st.links} zone links would have no shared border (${dry.st.unfulfilled} dry)`;
			const ok = [];
			// the underground is only a way out when the template's own sizes allow
			// two levels; the Random Map tab drops a template whose sizes do not
			const twoLevels = [tplRaw.minSize, tplRaw.maxSize]
				.some(code => (parseSizeCode(code) || [0, 1])[1] >= 2);
			if (levels.length === 1 && twoLevels) {
				const plan2 = buildZonePlan(tplRaw, resolveZones(tplRaw),
					{ w: params.mapW, h: params.mapH, levels: 2, players: players.length, humans: params.humans, seed: params.seed || 1,
						starts: startNative, undergroundStarts: 0 },
					templateAcc);
				if (plan2.perLevel[1].length && judge(biomeParams, plan2).ok) ok.push('turn the underground on');
			}
			const others = [];
			for (let i = 0; i < WATER_SHAPES.length; i++)
				if (i !== chosen && !WATER_SHAPES[i].islands
						&& judge({ ...biomeParams, waterShape: i }, zonePlan).ok) others.push(shapeOf(i));
			if (others.length) ok.push(`${others.join(' or ')} at ${pct(cover)}`);
			for (let c = Math.round(cover * 20) - 1; c >= 1; c--)
				if (judge({ ...biomeParams, waterCoverage: c / 20 }, zonePlan).ok) {
					ok.push(`${shapeOf(chosen)} up to ${pct(c / 20)}`);
					break;
				}
			if (params.strictTemplate)
				throw new Error(`Water does not fit this template: ${shapeOf(chosen)} water at `
					+ `${pct(cover)} on ${tplName}${levels.length === 1 && twoLevels ? ' without the underground' : ''}: `
					+ `${why}. ${ok.length ? 'What fits: ' + ok.join('; ') + '.' : 'Lower the amount of water.'}`);
			// Never refused (K, 2026-09-27): the map is made with the most water of the
			// chosen layout that fits, found above in 5% steps, or dry when none does,
			// and the starts are laid again from where they stood before the water
			let fit = 0;
			for (let c = Math.round(cover * 20) - 1; c >= 1; c--)
				if (judge({ ...biomeParams, waterCoverage: c / 20 }, zonePlan).ok) { fit = c / 20; break; }
			console.error(`[gen] water accommodation: ${shapeOf(chosen)} water at ${pct(cover)} does not fit `
				+ `${tplName} (${why}); made with ${fit ? pct(fit) : 'none, dry'}`
				+ `${ok.length ? ' (also fits: ' + ok.join('; ') + ')' : ''}`);
			biomeParams.waterCoverage = fit;
			waterPlan = fit ? planWater(biomeParams) : (planWater({ ...biomeParams, waterCoverage: 0 }), null);
			starts = makeStarts();
		} else
			console.error(`[gen] water fits the template (${SEEDS.length} layout seeds): worst `
				+ `${verdict.wet.crushed} crushed zone(s) (${verdict.dry.crushed} dry), `
				+ `${verdict.wet.st.unfulfilled}/${verdict.wet.st.links} links without a border `
				+ `(${verdict.dry.st.unfulfilled} dry)`);
	}
	// Concrete guards: a template zone's guards are picked from the creatures it
	// allows and written as the creatures picked, as the engine writes them
	// (guardCreatures.js). The registry is core alone unless the map declares
	// its mods, as for every other kind of content. The default since
	// 2026-09-26: the template-mode lens put them on the corpus over 71 maps
	// (mod creatures 52.9% of guards against 52.0%, mean level 3.03 against
	// 3.03) and the game loaded every concrete-guard smoke map clean.
	// VMAPGEN_CONCRETE_GUARDS=0 writes placeholders again.
	const concreteGuards = params.concreteGuards !== undefined ? !!params.concreteGuards
		: process.env.VMAPGEN_CONCRETE_GUARDS !== '0';
	// VMAPGEN_GUARD_POOL=core keeps mod creatures out of the guard pool on a
	// map that declares mods, so a lens run can measure that one variable
	const guardMods = useMods && process.env.VMAPGEN_GUARD_POOL !== 'core';
	const registry = creatureRegistry(assetIndex.creatures, guardMods);
	const planOnce = () => planMap({
		W: params.mapW, H: params.mapH,
		levels: hasObserver ? levels.length - 1 : levels.length,
		playerStarts: starts,
		params: { ...biomeParams, seed: params.seed || 1, zonePlan,
			// the active mods' two-way monoliths, channels after the core's, on
			// a template map as the engine hands them out; the free layout keeps
			// the core's eight, which its portal count was measured with (with
			// HotA's twelve more it made 1.4 to 2.0 times the corpus's portals)
			monolithChannels: useMods && zonePlan ? modChannels(assetIndex.objects) : [],
			waterMask: waterPlan ? waterPlan.mask : null, caveChecker,
			...(clusterAnchors ? { layoutAnchors: clusterAnchors } : isleAnchors ? { layoutAnchors: isleAnchors, islesHeld: true } : {}),
			...(dragonIslesApart ? { dragonIslesApart: true } : {}),
			// a crossroads island left to boats is one more island the planner counts boats for
			waterIslands: !!(waterPlan && (waterPlan.islands || (waterPlan.hubCells && waterPlan.hubCells.length))),
			hubCells: waterPlan && waterPlan.hubCells ? waterPlan.hubCells : null,
			layoutOnly: !!process.env.VMAPGEN_PLAN_ONLY },
		terrainShortIds, tileIdsByShort, numTiles: tiles.length,
		// pileCommon: the engine's common treasure pool (src/rmg/piles.js), for
		// template zones' piles with VMAPGEN_TPL_PILE_MODEL=engine
		objectPools: { banks, dwellings, engineDwellings, dwellingFactions, coreBanks, chests, terrainNames,
			// object type -> the radius it shows when visited, from the object data (spacing of sight buildings, content.js)
			sightOf: (() => { const m = new Map(); for (const o of assetIndex.objects.values()) if (o && o.sight && o.type) m.set(String(o.type), Math.max(m.get(String(o.type)) || 0, o.sight)); return m; })(),
			// the humans' lobby picks (--heroes): no prison holds one
			pickedHeroes: new Set((params.pickedHeroes || []).map(h => String(h).toLowerCase())),
			// every seer hut look, for the per-hut choice the engine makes (piles.js seerLooks)
			seerLooks: require('../rmg/piles').seerLooks(assetIndex.objects, useMods, h3TerrainRows([roots.userDir, roots.installDir].filter(Boolean))),
			pileCommon: require('../rmg/piles').commonPool(assetIndex.objects, useMods,
				h3TerrainRows([roots.userDir, roots.installDir].filter(Boolean))), ...(concreteGuards ? { guards: guardPool(registry) } : {}),
			// the game's own template for a core object the engine's piles can draw and ours has no art for
			// (class id, subtype): OBJECTS.TXT, read once a class
			h3Tpl: (() => {
				const byClass = new Map();
				return (cls, sub, terrain = null) => {
					if (!(cls >= 0)) return null;
					const key = `${cls}|${terrain || ''}`;
					if (!byClass.has(key)) byClass.set(key, h3ObjectTemplates([roots.userDir, roots.installDir].filter(Boolean), cls, null, terrain));
					return byClass.get(key).get(sub) || null;
				};
			})(),
			...(themeDwellings ? { themeDwellings } : {}),
			...(themeBanks && themeBanks.pool.length ? { themeBanks } : {}),
			// a template zone's towns: concrete, of the factions it allows
			...({ towns: { factions: factionsForTowns, useMods, free: !zonePlan,
				pinned: new Map(players.filter(p => p.pinnedFaction).map(p =>
					[p.color, factionsForTowns.find(f => f.id === p.pinnedFaction)]).filter(([, f]) => f)) } }) },
		terrainInfo: assetIndex.terrains,
	});
	// Never refused (K, 2026-09-27): an islands layout that leaves a start's
	// island no shore a boat can use gives way to Continental at the same
	// amount, then to a dry map, and says so. It refused before (a random
	// sweep, September 27th: 36x36 for eight and Coldshadow's Fantasy 108 for
	// two, both on two levels with Islands water content).
	let planned = null;
	for (let attempt = 0; !planned; attempt++) {
		try {
			planned = planOnce();
		} catch (err) {
			// A crossroads island left to boats that no boat can sail to is bridged to the land
			// instead, as it was before boats were asked to reach it (waterHubBoats 0), and the
			// map laid again: the water shape the player picked stays
			if (waterPlan && waterPlan.hubCells && waterPlan.hubCells.length
					&& /crossroads island has no shore|island start has no shore/.test(String(err && err.message))) {
				biomeParams.waterHubBoats = 0;
				waterPlan = planWater(biomeParams);
				starts = makeStarts();
				console.error('[gen] water accommodation: no boat could sail to the crossroads island; '
					+ 'it is bridged to the land instead');
				continue;
			}
			if (attempt >= 2 || !waterPlan || !/island start has no shore/.test(String(err && err.message))) throw err;
			const was = (WATER_SHAPES[biomeParams.waterShape] || {}).label || 'Islands';
			if (attempt === 0) {
				biomeParams.waterShape = WATER_SHAPES.findIndex(w => w.id === 'continental');
				waterPlan = planWater(biomeParams);
			} else {
				biomeParams.waterCoverage = 0;
				waterPlan = (planWater({ ...biomeParams, waterCoverage: 0 }), null);
			}
			starts = makeStarts();
			console.error(`[gen] water accommodation: ${was} left a start's island no shore a boat can use; `
				+ `made with ${waterPlan ? 'Continental water' : 'no water'} instead`);
		}
	}
	const { plans, blocked } = planned;
	// A template start's town moves to its zone's centre in the plan, where the
	// engine puts it (plan.js); the header's main town follows it there.
	for (const s of starts) {
		const pl = players.find(q => q.color === s.color);
		if (pl && (pl.townPos.x !== s.x || pl.townPos.y !== s.y)) pl.townPos = { ...pl.townPos, x: s.x, y: s.y };
	}
	if (hasObserver) {
		// Rock is excluded from the tile dictionary on purpose, so the chamber
		// floor is named here the same way the rock filler is named below: by
		// identifier off the live asset index, core scope only, never guessed.
		let subShortId = null;
		for (const [shortId, t] of assetIndex.terrains)
			if (t.identifier === 'subterra' && String(t.name || '').startsWith('core:'))
				subShortId = shortId;
		if (!subShortId)
			throw new Error('observer mode found no core subterranean terrain to floor the chamber with');
		plans.push(planObserverLevel({
			W: params.mapW, H: params.mapH,
			color: players[observerIndex].color,
			terrainShortId: subShortId, chamber,
		}));
		console.error(`[gen] observer: ${players[observerIndex].color} sealed in a `
			+ `${chamber.x1 - chamber.x0 + 1}x${chamber.y1 - chamber.y0 + 1} chamber at `
			+ `(${chamber.x0},${chamber.y0})-(${chamber.x1},${chamber.y1}) on level 1, `
			+ `town at (${observerAnchor.x},${observerAnchor.y})`);
	}
	stage('biomePlan');
	// VMAPGEN_PLAN_ONLY: stop after planning and report the layout figures
	// (planLevel stats) as JSON on stdout; no terrain solve, no map written.
	if (process.env.VMAPGEN_PLAN_ONLY) {
		// --layout FILE writes the JSON to FILE; --layout 1 leaves it on stdout as the one line that starts {"plan"
		const emit = s => (process.env.VMAPGEN_LAYOUT_FILE ? fs.writeFileSync(process.env.VMAPGEN_LAYOUT_FILE, s) : process.stdout.write(s));
		// S299 (DMB Dev's request, agreed 2026-11-17): floorTiles, one flat array of 0 and 1 per level, index y * w + x: 1 the carve left open floor, 0 solid rock
		// (the abyss in the preview); null for the surface. The same carve the full map makes (plan.js, after the zones and links, before any object).
		const floorTiles = plans.map(pl => (pl.layout && pl.layout.floor) || null);
		for (const pl of plans) if (pl.layout) delete pl.layout.floor;
		emit(JSON.stringify({ plan: plans.map(pl => pl.stats || null),
			// the layout of each level (plan.js planLevel, S035) and the template's links between levels
			layout: plans.map(pl => pl.layout || null),
			crossLinks: zonePlan && zonePlan.connections ? zonePlan.connections.filter(c => c.aRef && c.bRef && c.aRef.l !== c.bRef.l).map(c => ({ a: c.aRef, b: c.bRef, guard: c.guard || 0, type: c.type || 'link' })) : [],
			...(floorTiles.some(Boolean) && process.env.VMAPGEN_LAYOUT_FLOOR_TILES !== '0' ? { floorTiles } : {}),
			starts: (starts || []).map(s => ({ x: s.x, y: s.y, color: s.color || s.player || null, level: s.l || 0 })),
			size: { w: params.mapW, h: params.mapH, levels: levels.length },
			// S341: what each level is, for the picture's palette: "surface", "underground" (the carved cave) or "mirror" (a level made like the overworld,
			// Subterranean Like Overworld); a mirror level is drawn with the surface's palette and has no floorTiles
			levelKinds: levels.map((lv, i) => (i === 0 ? 'surface' : (zonePlan ? !!zonePlan.mirrored : (Number(biomeParams.mirrorLevels) >= 1 && process.env.VMAPGEN_MIRROR_LEVELS !== '0')) ? 'mirror' : 'underground')),
			water: waterPlan ? { shape: waterPlan.shape, coverage: waterPlan.coverage,
				moved: waterPlan.starts.filter(s => s.moved).length } : null,
			// S035 (DMB Dev's lobby preview, K's rows 35.1 and 35.3): the water tile by tile, one flat array of 0 and 1 per level, index y * w + x as the
			// dump's "water" is read; water lies on the surface, so the other levels are all 0. Absent when the map has no water or VMAPGEN_LAYOUT_WATER_TILES=0.
			...(waterPlan && waterPlan.mask && process.env.VMAPGEN_LAYOUT_WATER_TILES !== '0'
				? { waterTiles: levels.map((lv, i) => (i === 0 ? Array.from(waterPlan.mask, v => (v ? 1 : 0)) : new Array(params.mapW * params.mapH).fill(0))) } : {}) }) + '\n');
		return { planOnly: true };
	}

	const levelGrids = [];
	let L = 1, stitchWidth = 3;
	phase('weave');
	for (const lv of levels) {
		const plan = plans[lv.index];
		const domainByBiome = new Map();
		const cellDomainFn = g => {
			const b = plan.zone[g];
			if (!domainByBiome.has(b)) {
				const d = new BitSet(tiles.length);
				for (const tid of tileIdsByShort.get(plan.biomeTerrain[b]) || []) d.set(tid);
				if (d.isEmpty()) { domainByBiome.set(b, null); return null; }
				domainByBiome.set(b, d);
			}
			return domainByBiome.get(b);
		};
		// Every tile legal on THIS layer. Used only when the biome domains
		// cannot be satisfied, so the fallback stays on the right layer
		// instead of putting surface dirt underground.
		const layerName = lv.index === 0 ? 'surface' : 'underground';
		const levelDomain = new BitSet(tiles.length);
		for (let i = 0; i < tiles.length; i++)
			if ((tiles[i].layers || []).includes(layerName)) levelDomain.set(i);
		if (levelDomain.isEmpty())
			for (let i = 0; i < tiles.length; i++) levelDomain.set(i);

		const r = await solveChunked(tiles, compat, lv.width, lv.height,
			{ ...params, assetIndex, cellDomainFn,
				levelDomainBits: Array.from(levelDomain.words),
				seed: (params.seed || 1) + lv.index * 31337 });
		levelGrids.push(r.grid);
		L = Math.max(L, r.L);
		stitchWidth = Math.max(stitchWidth, r.stitchWidth);
		stage(`solve:${lv.name}`);
	}

	// Collect all planned objects across levels, and the mods they came from.
	// The header declares exactly the mods whose content landed on the map -
	// every one the machine happened to have enabled was the old behaviour,
	// and it made generated maps unopenable on any other install.
	const objects = [];
	const usedMods = new Set();
	// guard -> the creature the engine's rule picked for it (concrete guards)
	const picked = new Map();
	for (const plan of plans)
		for (const o of plan.objects) {
			if (o.mod) { for (const m of [].concat(o.mod)) usedMods.add(m); delete o.mod; }
			// scenery drawn from a mod's obstacles (a mod terrain's own, or a
			// mod's obstacle sets through the retile pass) needs that mod
			else if (o.template && terrainDecorMods.has(o.template.animation))
				usedMods.add(terrainDecorMods.get(o.template.animation));
			if (o.guardCreature) { picked.set(o, o.guardCreature); delete o.guardCreature; }
			objects.push(o);
		}
	// what the plans held when the list to write was gathered (the sync before writing, below)
	const gathered = new Set(objects);
	// Every piece of scenery goes out as the object its art belongs to. A mod's
	// obstacle is usually a subtype of its own (HotA's spruces::spruces), and a
	// call site that let it default to "object" wrote spruces::object, which the
	// engine cannot resolve, so it refuses the whole map (0.2.1, with mod content
	// on, on any map with a mod terrain's scenery). The same type with another
	// subtype is corrected here from the template's own object, and counted: a
	// non-zero count means a call site still drops it.
	{
		const artOf = new Map();
		for (const [, o] of assetIndex.objects) {
			if (o.handler !== 'static') continue;
			for (const t of o.templates || [])
				if (t.raw && t.raw.animation)
					artOf.set(String(t.raw.animation).replace(/\.def$/i, '').toLowerCase(), o);
		}
		let fixed = 0;
		for (const o of objects) {
			const own = o.template && artOf.get(String(o.template.animation).toLowerCase());
			if (own && own.type === o.type && own.subtype !== o.subtype) { o.subtype = own.subtype; fixed++; }
		}
		if (fixed) console.error(`[gen] WARNING: ${fixed} scenery piece(s) carried another subtype than their art's object; corrected`);
	}

	// A concrete artifact wears its own art, not the random artifact's "ART"
	// token the fill wrote (artifactArt.js; K's Helm of the Alabaster Unicorn)
	if (objects.some(o => o.type === 'artifact')) {
		const { fixed, rolled } = giveArtifactsTheirArt(objects, assetIndex.artifacts,
			h3ArtifactTemplates([roots.userDir, roots.installDir]));
		if (rolled)
			console.error(`[gen] ${rolled} of ${fixed + rolled} artifact(s) have no art of their own; written as random artifacts`);
	}

	if (process.env.VMAPGEN_SRC_TRACE) {
		const ms = objects.filter(o => /^randomMonster/.test(String(o.type)));
		const tag = o => String(o.__src || '?').split('<').slice(0, 2).join('<');
		const t = {}, all = {};
		for (const m of ms) {
			all[tag(m)] = (all[tag(m)] || 0) + 1;
			for (const n of ms) if (n !== m && n.l === m.l && Math.max(Math.abs(n.x - m.x), Math.abs(n.y - m.y)) <= 2) { const k = tag(m) + ' | ' + tag(n); t[k] = (t[k] || 0) + 1; }
		}
		console.error('[srctrace] stacks by source ' + JSON.stringify(all));
		console.error('[srctrace] crowded ordered pairs ' + JSON.stringify(t));
		// VMAPGEN_SRC_DUMP=PATH: every stack's tile and the pass that posted it, for a stack scanner to join on (monster stacking, 2026-10-31)
		if (process.env.VMAPGEN_SRC_DUMP) require('fs').writeFileSync(process.env.VMAPGEN_SRC_DUMP,
			JSON.stringify(ms.map(m => ({ l: m.l || 0, x: m.x, y: m.y, src: String(m.__src || '?'), at0: m.__at0 || null, moves: m.__moves || [] }))));
	}
	if (process.env.VMAPGEN_DWFAC_TRACE) {
		const bareF = s => String(s || '').slice(String(s || '').lastIndexOf(':') + 1).toLowerCase();
		const rows = [];
		for (const pl of plans) {
			if (!pl || !pl.zone) continue;
			const li = pl.levelIndex !== undefined ? pl.levelIndex : plans.indexOf(pl);
			const W = params.mapW;
			const by = new Map();
			for (const o of objects) {
				if ((o.l || 0) !== li) continue;
				const z = pl.zone[o.y * W + o.x];
				if (z === undefined || z < 0) continue;
				if (!by.has(z)) by.set(z, { towns: [], dw: {} });
				const e = by.get(z);
				if (o.type === 'town') e.towns.push(bareF(o.subtype));
				if (o.type === 'randomTown') e.towns.push('start:' + ((o.options && o.options.owner) || '?'));
				if (/^creatureGenerator/.test(o.type)) { const f = dwellingFactions.get(`${o.type}|${o.subtype}`) || '?'; e.dw[f] = (e.dw[f] || 0) + 1; }
			}
			for (const [z, e] of by) {
				if (!e.towns.length) continue;
				const m = (pl.zoneMeta && pl.zoneMeta[z]) || { faction: pl.freeFaction && pl.freeFaction.get(z) };
				rows.push(`L${li} zone ${m.spec ? m.spec.id : z} ${m.ownerColor ? 'start ' + m.ownerColor : 'neutral'} faction ${m.faction} towns ${e.towns.join(',')} dwellings ${JSON.stringify(e.dw)}`);
			}
		}
		for (const r of rows) console.error('[dwfac] ' + r);
	}
	// K, 2026-10-08 (top edge): a visited object is drawn up and to the left of its anchor over its whole mask; the placement test
	// (content.js footprintFits) keeps it on the map, and the passes that move objects afterwards are caught here: one whose picture crosses the
	// top or left edge moves the fewest tiles right or down onto free open land, its blocking tiles clear of every other object.
	{
		const Wm = params.mapW, Hm = params.mapH;
		const occ = new Map();
		const key = (l, x, y) => (l * Hm + y) * Wm + x;
		for (const o of objects) if (o.template && o.template.mask) for (const [x, y] of blockingCells(o.template, o.x, o.y)) occ.set(key(o.l || 0, x, y), o);
		let moved = 0, left = 0, cleared = 0;
		const clearedSet = new Set();
		const edgePass = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster|scholar|corpse)/;
		for (const o of objects) {
			const m = o.template && o.template.mask;
			if (!m || !m.some(r => r.includes('A'))) continue;
			const h = m.length, w = Math.max(...m.map(r => r.length)), l = o.l || 0;
			const ny = Math.max(0, h - 1 - o.y), nx = Math.max(0, w - 1 - o.x);
			if (!nx && !ny) continue;
			const pl = plans[l];
			const landAt = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm && !(pl && pl.openMask && !pl.openMask[y * Wm + x]) && !(l === 0 && waterPlan && waterPlan.mask && waterPlan.mask[y * Wm + x]);
			let done = false;
			// a dear pile keeps its guard where it can: the first ring of tiles that takes it offers several, the one with a monster beside it goes first
			// (the Opus Reviewer, M8: a relic planned at (134,0) went to (134,3), out of its guard's ring, on 144x144 two levels seed 1914)
			const dear = /^(randomArtifact|artifact|pandoraBox|spellScroll)/.test(o.type);
			const monTiles = dear ? objects.filter(q => (q.l || 0) === l && /^(monster|randomMonster)/.test(q.type)) : [];
			const guardedAt = (x, y) => monTiles.some(q => Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) <= 1);
			for (let r = 0; r <= 5 && !done; r++) {
			const order = [];
			for (let dy = ny; dy <= ny + r; dy++) for (let dx = nx; dx <= nx + r; dx++) if (Math.max(dx - nx, dy - ny) === r) order.push([dx, dy]);
			if (dear) order.sort((u, v) => (guardedAt(o.x + v[0], o.y + v[1]) ? 1 : 0) - (guardedAt(o.x + u[0], o.y + u[1]) ? 1 : 0));
			for (const [dx, dy] of order) {
				if (done) break;
				const tx = o.x + dx, ty = o.y + dy;
				const cells = blockingCells(o.template, tx, ty);
				// plain scenery in the way (nothing to visit on it) is cleared for the object; anything visited is not
				// and only inside the object's own zone, off its border walls (a wall cleared would open a way past the zone's guards)
				const bars = pl && pl.barriers ? pl.barriers : null, zOf = c => (pl && pl.zone ? pl.zone[c] : -1), oz = zOf(o.y * Wm + o.x);
				const plain = q => !(q.template && q.template.mask && q.template.mask.some(row => row.includes('A')))
					&& blockingCells(q.template, q.x, q.y).every(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm && zOf(y * Wm + x) === oz && !(bars && bars.has && bars.has(y * Wm + x)));
				if (!cells.every(([x, y]) => landAt(x, y) && (!occ.has(key(l, x, y)) || occ.get(key(l, x, y)) === o || plain(occ.get(key(l, x, y)))))) continue;
				const gone = new Set(cells.map(([x, y]) => occ.get(key(l, x, y))).filter(q => q && q !== o));
				// the spot keeps a way in: from the tiles it is visited from, a walk through pickups and stacks reaches 40 tiles (openShutBuildings'
				// measure) or the shore. A magic forest moved a row down from (49,1,L1) stood on its own way in and was shut in four tiles (pw_007),
				// a refugee town the same at (105,5) (pw_061). VMAPGEN_EDGE_WAY=0 off.
				if (process.env.VMAPGEN_EDGE_WAY !== '0' && !edgePass.test(o.type)) {
					const own = new Set(cells.map(([x, y]) => key(l, x, y)));
					const openAt = (x, y) => { if (!landAt(x, y)) return false; const q = occ.get(key(l, x, y)); return !q || q === o || gone.has(q) || edgePass.test(q.type); };
					const seen = new Set(), queue = [];
					for (const [vx, vy] of visitableCells(o.template, tx, ty)) for (const [dx2, dy2] of allowedDirs(o.template)) {
						const u = vx + dx2, v = vy + dy2;
						if (own.has(key(l, u, v)) || seen.has(key(l, u, v)) || !openAt(u, v)) continue;
						seen.add(key(l, u, v)); queue.push([u, v]);
					}
					let shore = false;
					for (let h2 = 0; h2 < queue.length && queue.length < 40 && !shore; h2++) {
						const [qx, qy] = queue[h2];
						for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++) {
							const u = qx + ex, v = qy + ey;
							if ((!ex && !ey) || u < 0 || v < 0 || u >= Wm || v >= Hm || seen.has(key(l, u, v)) || own.has(key(l, u, v))) continue;
							if (l === 0 && waterPlan && waterPlan.mask && waterPlan.mask[v * Wm + u]) { shore = true; continue; }
							if (!openAt(u, v)) continue;
							seen.add(key(l, u, v)); queue.push([u, v]);
						}
					}
					if (!shore && queue.length < 40) continue;
				}
				for (const q of gone) { for (const [x, y] of blockingCells(q.template, q.x, q.y)) if (occ.get(key(l, x, y)) === q) occ.delete(key(l, x, y)); clearedSet.add(q); cleared++; }
				for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (occ.get(key(l, x, y)) === o) occ.delete(key(l, x, y));
				o.x = tx; o.y = ty; o.instanceName = `${o.type}_${tx}_${ty}_${l}`;
				for (const [x, y] of cells) occ.set(key(l, x, y), o);
				moved++; done = true;
			}
			}
			if (!done) left++;
		}
		if (clearedSet.size) { const keep = objects.filter(q => !clearedSet.has(q)); objects.length = 0; objects.push(...keep); }
		if (moved || left) console.error(`[gen] objects whose picture crossed the top or left edge: ${moved} moved onto the map (${cleared} scenery piece(s) cleared for them), ${left} left`);
	}
	phase('guards');
	// Guards by distance (guardDistance.js): every stack's level moved by its distance from the starts, before any becomes a creature
	{
		const g = Math.min(1, Math.max(0, Number((params.biomes || {}).guardDistance) || 0));
		if (g > 0) {
			const levels = require('../biome/guardCreatures').levelStrengths();
			const r = require('../biome/guardDistance').guardsByDistance(objects, { picked, g,
				starts: plans.flatMap(pl => (pl && pl.playerStarts) || []),
				perCreature: lv => (levels.get(lv) || { perCreature: 1 }).perCreature });
			console.error(`[gen] guards by distance ${g}: ${r.weaker} of ${r.stacks} stack(s) a level weaker near the starts, ${r.stronger} a level stronger far from them`);
		}
	}
	// the rest of the placeholders rolled as the game rolls them (below), on a
	// map that declares its mods: without them the registry is core alone, and
	// a placeholder left for the game draws from every creature it has loaded,
	// mods' included, as the engine's own generator draws its guards
	const rollRest = concreteGuards && guardMods && process.env.VMAPGEN_CONCRETE_FREE !== '0';
	const h3 = (params.guardTheme || picked.size || rollRest)
		? h3MonsterTemplates([roots.userDir, roots.installDir]) : null;
	// S586 (the lead 2026-11-29, the Checker's read: a unicorn, two hexes wide, at (24,98) of Coldshadow's Fantasy 108 four players seed 444): a stack on a zone line is a
	// doorway guard whichever pass posted it (the planner tags the link guards it makes itself; the zone joins and dug borders post theirs later): any stack with a tile
	// of another zone among its eight neighbours counts, as the sweep counts them
	for (const o of objects) {
		if (o.doorway || !/^(monster|randomMonster)/.test(String(o.type))) continue;
		const z = plans[o.l || 0] && plans[o.l || 0].zone; if (!z) continue;
		const zc = z[o.y * params.mapW + o.x];
		for (let dy = -1; dy <= 1 && !o.doorway; dy++) for (let dx = -1; dx <= 1; dx++) {
			const nx = o.x + dx, ny = o.y + dy;
			if (nx < 0 || ny < 0 || nx >= params.mapW || ny >= params.mapH) continue;
			const zn = z[ny * params.mapW + nx];
			if (zn >= 0 && zn !== zc) { o.doorway = true; break; }
		}
	}
	// Where a creature's figure may stand (guardCreatures.js figureTest; K, 2026-11-02, item 25 "SEVERE FAILURE": a golem drawn in the water
	// beside a monolith): on the map, not on water or rock, not on another object's blocked tile. Built once from the objects as they are
	// here; a guard that becomes a creature blocks the same tile as its placeholder did.
	const figure = (() => {
		const Wf = params.mapW, Hf = params.mapH, held = new Map();
		for (const q of objects) {
			if (!q.template || !Array.isArray(q.template.mask)) continue;
			for (const [x, y] of blockingCells(q.template, q.x, q.y)) {
				const k = (q.l || 0) * Wf * Hf + y * Wf + x;
				if (held.has(k)) held.get(k).push(q); else held.set(k, [q]);
			}
		}
		const legal = (x, y, l, self) => {
			if (x < 0 || y < 0 || x >= Wf || y >= Hf) return false;
			const c = y * Wf + x;
			if (l === 0 && waterPlan && waterPlan.mask && waterPlan.mask[c]) return false;
			const om = plans[l] && plans[l].openMask;
			if (om && !om[c]) return false;
			const here = held.get(l * Wf * Hf + c);
			return !here || here.every(q => q === self);
		};
		// S586: the way at a guard's tile is one tile wide when both tiles beside it, in a row or in a column, are blocked (water, rock, a zone wall,
		// another object's blocked tile); the guard's own tile counts as free
		const narrow = o => {
			const l = o.l || 0, bar = plans[l] && plans[l].barriers;
			const shut = (x, y) => !legal(x, y, l, o) || !!(bar && bar.has(y * Wf + x));
			return (shut(o.x - 1, o.y) && shut(o.x + 1, o.y)) || (shut(o.x, o.y - 1) && shut(o.x, o.y + 1));
		};
		return { legal, narrow, roots: require('../biome/pictures').spriteRoots().length ? undefined : [roots.userDir, roots.installDir].filter(Boolean) };
	})();
	// Themed guards (--guardtheme): a share of the guard placeholders become
	// creatures of one family, each standing for the strength it replaced.
	// The theme is the player's explicit choice, so it goes first and the
	// engine's own picks fill whatever it leaves.
	if (params.guardTheme) {
		const pool = themePool(params.guardTheme, { creatures: assetIndex.creatures, useMods, h3 });
		const share = Number.isFinite(params.guardThemeShare) ? params.guardThemeShare : 1;
		const t = applyGuardTheme(objects, { pool, share, W: params.mapW, H: params.mapH,
			rng: xorshift((params.seed || 1) + 5353), figure });
		for (const mod of t.mods) usedMods.add(mod);
		console.error(`[gen] guard theme ${params.guardTheme}: ${t.themed} of `
			+ `${t.placeholders} guards from ${pool.length} creatures `
			+ `(${[...new Set(pool.map(c => c.name))].join(', ') || 'none usable'})`);
	}
	if (picked.size) {
		// a crater swap draws from the creatures the guard's own zone allows (the Opus Reviewer, pass 58: the whole registry ignored a
		// template zone's allowed and banned monsters)
		const all = guardPool(registry), zgp = require('../biome/content').zoneGuardPool;
		const poolAt = o => { const pl = plans[o.l || 0], meta = pl && pl.zone && pl.zoneMeta && pl.zoneMeta[pl.zone[o.y * params.mapW + o.x]]; return meta && meta.spec ? zgp(all, meta.spec) : all; };
		const c = concretizeGuards(objects, picked, { registry, h3, useMods: guardMods,
			W: params.mapW, H: params.mapH, poolAt, figure });
		for (const mod of c.mods) usedMods.add(mod);
		console.error(`[gen] concrete guards: ${c.placed} written as their creature, `
			+ `${c.kept} kept as placeholders (no template the map can use)`
			+ (c.swapped || c.coveredLeft ? `; ${c.swapped} written as another creature of their level, their own picture under a crater drawn after them, ${c.coveredLeft} with no such creature` : '')
			+ (c.figSwapped || c.figLeft ? `; ${c.figSwapped} written as another creature of their level, own faction first, the figure of the first off free land, ${c.figLeft} with no such creature` : '')
			+ (c.wideSwapped || c.wideLeft ? `; ${c.wideSwapped} doorway guard(s) on a one-tile way written as another creature of their level, not two hexes wide, ${c.wideLeft} with no such creature` : '')
			+ (c.figUnread ? `; ${c.figUnread} creature picture(s) not found, not judged` : ''));
	}
	// The free layout's guards, and any placeholder a template zone's rule
	// left, as the creature the game rolls for a placeholder at load
	// (rollPlaceholders): on a map that declares its mods they are concrete,
	// as every corpus map's are, and their mods are declared. Before this the
	// free layout wrote every guard as a placeholder, and the lens could read
	// neither its guards' factions nor their mods (0% against the corpus's 53%
	// mod creatures). VMAPGEN_CONCRETE_FREE=0 leaves them placeholders.
	if (rollRest) {
		const r = rollPlaceholders(objects, picked, { registry, h3, useMods: guardMods,
			W: params.mapW, H: params.mapH, rng: xorshift((params.seed || 1) + 7717), figure });
		for (const mod of r.mods) usedMods.add(mod);
		if (r.placed || r.kept)
			console.error(`[gen] guards rolled as the game rolls a placeholder: ${r.placed}, `
				+ `${r.kept} kept as placeholders (no creature of their level the map can use)`
				+ (r.figRestricted ? `; ${r.figRestricted} rolled among the creatures whose figure stands on free land, ${r.figLeft} with none` : '')
				+ (r.wideRestricted || r.wideLeft ? `; ${r.wideRestricted} doorway guard(s) on a one-tile way rolled among the creatures not two hexes wide, ${r.wideLeft} with none` : '')
				+ (r.figUnread ? `; ${r.figUnread} creature picture(s) not found, not judged` : ''));
	}

	// VMAPGEN_ZONE_DUMP=<file>: each level's zone per cell, its border walls and
	// its roads, for tools that ask where a path crosses from zone to zone
	// (0 is the sidecar's off switch, below, and names no file)
	if (process.env.VMAPGEN_ZONE_DUMP && process.env.VMAPGEN_ZONE_DUMP !== '0')
		fs.writeFileSync(process.env.VMAPGEN_ZONE_DUMP, JSON.stringify(plans.map(pl => pl && {
			zone: Array.from(pl.zone || []), barriers: [...(pl.barriers || [])], roads: [...(pl.roadCells || [])],
			ids: (pl.zoneMeta || []).map(m => m && m.spec ? m.spec.id : null) })));
	// Every start as fair as the settings allow: the cheapest guard between
	// each start and the rest of the map evened out between them
	// (startFairness.js; K, 2026-09-27: "get balance as good as we possibly can
	// while meeting the player's request"). VMAPGEN_FAIR_STARTS=0 leaves them.
	if (process.env.VMAPGEN_FAIR_STARTS !== '0') {
		const W = params.mapW, H = params.mapH;
		const byName = new Map([...registry.values()].map(e => [e.name, e]));
		const levelsOf = levelStrengths();
		const unit = o => {
			if (o.type === 'monster') {
				const e = byName.get(String(o.subtype));
				return e && e.aiValue > 0 ? { each: e.aiValue, stack: e.aiValue * ((e.advMin || 1) + (e.advMax || 1)) / 2 } : null;
			}
			const m = String(o.type).match(/^randomMonsterLevel([1-7])$/);
			const ls = levelsOf.get(m ? +m[1] : 3);
			return ls ? { each: ls.perCreature, stack: ls.perStack } : null;
		};
		const starts = players.filter((p, i) => i !== observerIndex).map(p => {
			const town = objects.find(o => /town/i.test(o.type) && !/gate/i.test(o.type)
				&& o.options && o.options.owner === p.color);
			const from = [];
			if (town && town.template)
				for (const [vx, vy] of visitableCells(town.template, town.x, town.y))
					for (const [dx, dy] of allowedDirs(town.template)) {
						const x = vx + dx, y = vy + dy;
						if (x >= 0 && y >= 0 && x < W && y < H) from.push(y * W + x);
					}
			return { color: p.color, l: town ? town.l || 0 : p.townPos.l || 0, from };
		}).filter(s => s.from.length);
		const water = waterPlan ? waterPlan.mask : null;
		// the ways a portal gives: each monolith channel's ends, and each surface
		// subterranean gate with the nearest one below not yet taken
		const approach = o => {
			const out = [], base = (o.l || 0) * W * H;
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
				for (const [dx, dy] of allowedDirs(o.template)) {
					const x = vx + dx, y = vy + dy;
					if (x >= 0 && y >= 0 && x < W && y < H) out.push(base + y * W + x);
				}
			return out;
		};
		const visit = o => visitableCells(o.template, o.x, o.y)
			.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => (o.l || 0) * W * H + y * W + x);
		const link = (a, b) => ({ a: approach(a), b: approach(b), va: visit(a), vb: visit(b) });
		const links = [];
		const channels = new Map();
		for (const o of objects)
			if (o.type === 'monolithTwoWay' && o.template)
				channels.set(o.subtype, [...(channels.get(o.subtype) || []), o]);
		for (const ends of channels.values())
			for (let i = 0; i < ends.length; i++)
				for (let j = i + 1; j < ends.length; j++) links.push(link(ends[i], ends[j]));
		const below = objects.filter(o => o.type === 'subterraneanGate' && o.template && (o.l || 0) === 1);
		for (const g of objects.filter(o => o.type === 'subterraneanGate' && o.template && !(o.l || 0))) {
			let best = -1, bd = Infinity;
			below.forEach((d, i) => { const dd = (d.x - g.x) ** 2 + (d.y - g.y) ** 2; if (dd < bd) { bd = dd; best = i; } });
			if (best >= 0) links.push(link(g, below.splice(best, 1)[0]));
		}
		const fair = evenStarts({ objects, starts, W, H, levels: plans.length, links, slack: params.template ? undefined : require('./startFairness').FREE_GATE_SLACK,
			zoneAt: (l, c) => (plans[l] && plans[l].zone ? plans[l].zone[c] : -1),
			blockedAt: (l, c) => !!(l === 0 && water && water[c]) || !!(plans[l] && plans[l].openMask && !plans[l].openMask[c]),
			removable: o => REMOVABLE_TYPES.has(o.type),
			strengthOf: o => {
				const u = unit(o);
				if (!u) return 0;
				return o.options && o.options.amount > 0 ? u.each * o.options.amount : u.stack;
			},
			setStrength: (o, v) => {
				const u = unit(o);
				if (!u) return;
				o.options = { ...(o.options || {}), amount: Math.max(1, Math.floor(v / u.each)) };
			} });
		if (starts.length > 1)
			console.error('[gen] start fairness: ' + fair.starts.map(s => `${s.color} home ${s.home}, gate `
				+ (s.gate === null ? 'none' : Math.round(s.gate)) + (s.cut ? ` cut to ${Math.round(s.cut)}` : '')
				+ (s.raised ? ` raised to ${Math.round(s.raised)}` : '')).join('; '));
	}

	// Every town lists the spells its mage guild may offer. The engine reads
	// possibleSpells from the map and from nowhere else (CGTownInstance::
	// serializeJsonOptions; CGameState.cpp:901-942 fills the guild from it), so a
	// town that lists none opens with an empty mage guild, which every town on
	// our maps did until 2026-09-26. The engine's own generator lists every
	// spell allowed by default (TownPlacer.cpp:112-113): not special and not a
	// creature ability (CSpellHandler::getDefaultAllowed), core's and, on a map
	// that declares its mods, theirs. The game still drops what the map or the
	// faction does not allow when it fills the guild.
	const townSpells = [...(assetIndex.spells || [])]
		.filter(([id, s]) => (useMods || id.startsWith('core:')) && !s.special && s.type !== 'ability')
		.map(([id]) => id);
	let spelledTowns = 0;
	for (const o of objects)
		if (o.type === 'town' || o.type === 'randomTown') {
			o.options = { ...(o.options || {}), possibleSpells: townSpells };
			spelledTowns++;
		}
	if (spelledTowns)
		console.error(`[gen] town spells: ${townSpells.length} possible in each of ${spelledTowns} towns`);

	// instanceName is the map's global object key, and a repeat is fatal:
	// CMap::addNewObject throws "Object instance name duplicated" (CMap.cpp:569)
	// and the map never loads. objectEntry builds the name from type and
	// anchor, which is not unique - two deadVegetation templates with
	// different masks may legally share an anchor, because their blocking
	// cells do not overlap and vmap_overlap is right to pass them. 36x36 seed
	// 4242 produces exactly that pair, and the only reason the sweep never saw
	// it is that the seed is not in the sweep.
	//
	// Only the later collider is renamed, so every name an options.sameAsTown
	// link already points at keeps pointing at the same object.
	const usedNames = new Set();
	let renamedObjects = 0;
	for (const o of objects) {
		if (!usedNames.has(o.instanceName)) { usedNames.add(o.instanceName); continue; }
		let n = 2, candidate;
		do { candidate = `${o.instanceName}_${n++}`; } while (usedNames.has(candidate));
		o.instanceName = candidate;
		usedNames.add(candidate);
		renamedObjects++;
	}
	if (renamedObjects)
		console.error(`[gen] ${renamedObjects} duplicate instance name(s) made unique`);

	// Tile codes: "<shortId><view><flip>" + optional road "<road><dir><flip>".
	//
	// Both indices come from the engine's own pattern tables rather than being
	// guessed. The terrain view decides whether a tile draws as plain ground or
	// as the correct edge against its neighbours, and writing a fixed low index
	// the way this used to drew every tile of every map as a border fragment.
	// The road segment index is the same idea for roads.
	//
	// Cobblestone road: measured over 30 corpus maps the road on a real surface
	// is almost always cobblestone (pc), and it costs 50 movement a tile
	// against 100 for open ground, where dirt road (pd) costs 75.
	// 'none': every road type switched off (stock's three toggles), so the
	// road cells stay open ground with no road drawn, as the engine leaves them
	const roadCode = params.roadShortId === 'none' ? null : (params.roadShortId || 'pc');
	const viewPatterns = loadTerrainViewPatterns(roots.installDir);
	const terrainProps = new Map();
	for (const [shortId, t] of assetIndex.terrains)
		terrainProps.set(shortId, {
			id: t.name,
			group: t.viewGroup || 'normal',
			transitionRequired: !!t.transitionRequired,
			passable: (t.moveCost || 0) > 0,
			isDirt: t.identifier === 'dirt',
			isSand: t.identifier === 'sand',
			// the watercourse this ground carries, as a 2-char code
			riverCode: assetIndex.rivers.get(t.river) || null,
		});
	const FALLBACK_TERRAIN = { id: '?', group: 'normal', transitionRequired: false,
		passable: true, isDirt: false, isSand: false };
	// the impassable filler an underground level is carved out of
	let rockShortId = null, waterShortId = null;
	for (const [shortId, t] of assetIndex.terrains) {
		if (t.identifier === 'rock' && String(t.name || '').startsWith('core:'))
			rockShortId = shortId;
		if (t.identifier === 'water' && String(t.name || '').startsWith('core:'))
			waterShortId = shortId;
	}
	if (waterPlan && !waterShortId)
		throw new Error('water was asked for but the install has no core water terrain');

	phase('shores');
	// What the last scenery pass (below, "No scenery over rock or sea") will take off an object: 'sea' for a waterfall with a cell on water or a piece across a shoreline, 'rock' for a piece with a
	// cell on rock underground, else null. One rule for both: the gate and monolith roads laid before it (the export's, above) treat such a piece as already gone, so a way it opens carries a road.
	const sceneryEndFate = (o, li) => {
		if (process.env.VMAPGEN_SCENERY_ON_GROUND === '0' || (o.l || 0) !== li || !o.template || !o.template.mask) return null;
		const pl = plans[li], Wl = levels[li].width, Hl = levels[li].height, wet = pl.p && (pl.p.waterMask || pl.p.water), om = pl.openMask;
		if (!wet && !om) return null;
		if (wet && /waterfall/i.test(`${o.type} ${o.subtype || ''}`)) {
			const fc = blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y), [[o.x, o.y]]).filter(([fx, fy]) => fx >= 0 && fy >= 0 && fx < Wl && fy < Hl);
			return fc.some(([fx, fy]) => wet[fy * Wl + fx]) ? 'sea' : null;
		}
		if (o.template.visitableFrom || o.template.mask.some(r => /[AT]/.test(r))) return null;
		if (/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster|reef|kelp)/.test(o.type)) return null;
		const cells = blockingCells(o.template, o.x, o.y).filter(([fx, fy]) => fx >= 0 && fy >= 0 && fx < Wl && fy < Hl);
		if (om && cells.some(([fx, fy]) => !om[fy * Wl + fx])) return 'rock';
		if (wet && cells.some(([fx, fy]) => wet[fy * Wl + fx]) && cells.some(([fx, fy]) => !wet[fy * Wl + fx])) return 'sea';
		return null;
	};
	const tilesByLevel = {};
	let surfaceRiver = new Map();   // the surface's river tiles as written, for the scenery pass (S679)
	let undrawnRoad = new Map();   // the plan's road where none is drawn: the scenery keeps clear of it all the same, so Build Road Network Off moves nothing (S064)
	let deltaArt = null;   // the river deltas' pictures, read when a level has a sea
	const takenOff = [];   // buildings and scenery taken off by the last passes: a line between two lands that one of them closed is closed again below (linefill.js)
	// the export's road repairs take scenery off through this one: a road laid there may be taken up again by a later pass (off a portal's picture, a stub, a loop), and what the piece closed stayed open (144x144 three players,
	// p3_144L1_s3: (108,26) to (108,25), the start's land into the next; the Reviewer's trace, 2026-12-25)
	const clearNoted = require('../biome/linefill').noting(takenOff, require('../biome/plan').clearScenery);
	// every start town on the one road network and a road out of its zone (startroads.js), on one level; clearScenery takes pieces off the plan it is given
	const startRoadsOn = (li, pl, clearScenery) => {
		const Wl = levels[li].width, Hl = levels[li].height, bl = new Uint8Array((li + 1) * Wl * Hl);
		for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type))
			for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] = 1;
		const plm = require('../biome/plan');
		const anyDecor = o => plm.diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
		// where a portal comes out (S295, S638): true when one of its other ends (the gate on the other level, a two-way monolith of its kind, a one-way entrance's exit) stands outside every start's zone
		const comesOut = o => {
			const tile = q => { const [x, y] = visitableCells(q.template, q.x, q.y)[0] || [q.x, q.y]; return Math.min(Hl - 1, Math.max(0, y)) * Wl + Math.min(Wl - 1, Math.max(0, x)); };
			const homesOf = plans.map((pn, ln) => new Set((pn.objects || []).filter(q => (q.l || 0) === ln && /^(town|randomTown)$/.test(q.type) && q.options && q.options.owner && q.template).map(q => (pn.zone ? pn.zone[tile(q)] : -1))));
			return plans.some((pn, ln) => pn.zone && (pn.objects || []).some(q => {
				if (q === o || (q.l || 0) !== ln || !q.template) return false;
				const far = o.type === 'subterraneanGate' ? q.type === o.type && ln !== li && Math.abs(q.x - o.x) <= 2 && Math.abs(q.y - o.y) <= 2
					: q.type === (o.type === 'monolithOneWayEntrance' ? 'monolithOneWayExit' : 'monolithTwoWay') && q.subtype === o.subtype;
				return far && !homesOf[ln].has(pn.zone[tile(q)]);
			}));
		};
		return require('../biome/startroads').joinStartRoads(pl, Wl, Hl, li, { comesOut, blockingCells, visitableCells, isDecor: anyDecor, clearScenery, blocked: bl, zone: pl.zone, linked: new Set((pl.openings || []).filter(op => op.kind !== 'portal').flatMap(op => [op.a * 100000 + op.b, op.b * 100000 + op.a])) });
	};
	// a start whose way out is a gate or monolith gets a road to it when its level is written (S295), and a portal with a road has a partner with one (S046): which portals that will be is looked up now, on a copy
	// of the roads, so that the road at the other end is laid when that level is written, before or after this one
	if (process.env.VMAPGEN_START_ROAD !== '0') plans.forEach((pl, li) => {
		if (li >= levels.length || !pl.roadCells || !pl.zone) return;
		for (const o of startRoadsOn(li, { ...pl, roadCells: new Set(pl.roadCells), objects: pl.objects.slice() }, () => 0).portals || [])
			o._roadStays = true;
	});
	for (let li = 0; li < levels.length; li++) {
		const lv = levels[li];
		const grid = levelGrids[li];
		const roadCells = plans[li].roadCells;
		const openMask = plans[li].openMask;
		const roadRng = xorshift((params.seed || 1) + 4242 + li);
		// a road that steps corner to corner gets one of the two tiles between: road art joins only across a tile's sides,
		// so the step showed as a break (ours 7-24 a Coldshadow 144 map, the engine's 0-1, 2026-10-04). The tile goes on
		// ground nothing stands on, open floor underground, never on water. VMAPGEN_ROAD_CORNERS=0 off.
		if (roadCells && roadCells.size && process.env.VMAPGEN_ROAD_CORNERS !== '0') {
			const Wl = lv.width, Hl = lv.height, held = new Set();
			for (const o of plans[li].objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type))
				for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) held.add(fy * Wl + fx);
			const wet = plans[li].p && plans[li].p.waterMask;
			const free = c => !held.has(c) && !(openMask && !openMask[c]) && !(li === 0 && wet && wet[c]);
			let filled = 0;
			for (const c of [...roadCells]) {
				const x = c % Wl, y = (c / Wl) | 0;
				if (y + 1 >= Hl) continue;
				for (const dx of [-1, 1]) {
					const d = (y + 1) * Wl + x + dx, a = y * Wl + x + dx, b = (y + 1) * Wl + x;
					if (x + dx < 0 || x + dx >= Wl || !roadCells.has(d) || roadCells.has(a) || roadCells.has(b)) continue;
					const pick = free(a) ? a : free(b) ? b : -1;
					if (pick >= 0) { roadCells.add(pick); filled++; }
				}
			}
			if (filled) console.error(`[gen] level ${li}: ${filled} corner-to-corner road step(s) joined across a side`);
		}
		// roads are one tile wide: the corner joins above can complete a 2x2 block with tiles the late passes laid
			if (roadCells && roadCells.size) {
				const th = require('../biome/gateroad').thinRoadBlocks(plans[li], lv.width, lv.height, li, { visitableCells });
				if (th.thinned) console.error(`[gen] level ${li}: road tiles taken out of 2x2 blocks at the end: ${th.thinned}`);
				// the thinning keeps the road in one piece by its eight neighbours, so it can leave two tiles meeting at a corner only (the game draws both as
				// dead ends); each gets a tile beside it again, over ground nothing stands on (the Opus Reviewer, R17: 5 corner steps left on seed 670084743)
				if (process.env.VMAPGEN_ROAD_DIAG !== '0') {
					const Wl = lv.width, Hl = lv.height, bl = new Uint8Array((li + 1) * Wl * Hl);
					for (const o of plans[li].objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type))
						for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] = 1;
					// scenery beside a step may go for the road here as in the road pass (plan.js): the pairwise grid's pw_004, Coldshadow 108, an oak group
					// beside the step (25,93)-(26,94) on a shore; VMAPGEN_ROAD_DIAG_LAST_SCENERY=0 leaves it
					const pl = require('../biome/plan');
					// One call, the last: scenery is any object with no visiting side and no anchor or trigger cell that is not a town, a mine, a gate, a monolith or a stack (a mod's
					// glacier, dunes and the like), cleared wherever it stands, on a zone line and with an anchor too, for the road tile of a step that touches at a corner only
					// (K, 2026-10-22 via the lead: a diagonal-only road step is a defect whatever the layout). Never a building: where two buildings touch at a corner the step stays and is
					// counted. VMAPGEN_ROAD_DIAG_FINAL_CLEAR=0 is the earlier call (decor without an anchor, off a zone line).
					const finalClear = process.env.VMAPGEN_ROAD_DIAG_FINAL_CLEAR !== '0';
					const anyDecor = o => pl.diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
					const clearedBy = {};
					const clearLogged = (pl2, l2, W2, H2, b2, spot) => { for (const o of spot.gone) clearedBy[o.type] = (clearedBy[o.type] || 0) + 1; return clearNoted(pl2, l2, W2, H2, b2, spot); };
					const dOpts = { allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, ...(process.env.VMAPGEN_ROAD_DIAG_LAST_SCENERY !== '0' ? { clearScenery: clearLogged, isDecor: finalClear ? anyDecor : pl.diagIsDecor, ...(finalClear ? { finalClear: true } : {}) } : {}) };
					const dg = require('../biome/gateroad').closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
					if (Object.keys(clearedBy).length) console.error(`[gen] level ${li}: scenery cleared for the road at corner steps, by type: ${Object.entries(clearedBy).map(([k, v]) => `${k} ${v}`).join(', ')}`);
					if (dg.closed || dg.endsOff || dg.armsCut || dg.doorsOff || dg.rimIn || dg.rimOff) console.error(`[gen] level ${li}: road steps that met at a corner only after the last thinning: ${dg.closed} joined by a tile beside them${dg.blocks ? ` (${dg.blocks} of them making a patch two tiles wide)` : ''}${dg.cleared ? ` (${dg.cleared} scenery piece(s) cleared)` : ''}${dg.carved ? ` (${dg.carved} rock tile(s) dug out)` : ''}${dg.rimIn || dg.rimOff ? ` (road off the map's outermost row: ${dg.rimIn || 0} tile(s) a tile in, ${dg.rimOff || 0} rim tile(s) taken off)` : ''}${dg.filled ? ` (${dg.filled} shore tile(s) made land)` : ''}${dg.linked ? ` (${dg.linked} linked round${dg.decorRound ? `, ${dg.decorRound} of them over scenery` : ''})` : ''}${dg.doorsOff ? ` (${dg.doorsOff} gate or monolith door(s) left to the road before them)` : ''}${dg.endsOff ? `, ${dg.endsOff} road end(s) taken off an object's own tile` : ''}${dg.armsCut ? `, ${dg.armsCut} short arm(s) past an unjoinable step taken up` : ''}, ${dg.left} left`);
					// then the one-tile stubs the joins leave beside a road (gateroad.js roadNubs), and an arm that no longer leads anywhere (trimRoadStubs),
					// and the corners once more (K, 2026-10-16, his seed 2042393645: "roads still ending randomly")
					const gr = require('../biome/gateroad');
					let nubs = 0, trimmed = 0, sideDoors = 0;
					for (let round = 0; round < 2; round++) {
						const nb = gr.roadNubs(plans[li], Wl, Hl, li, visitableCells, allowedDirs);
						// and a one-tile end on a destination's side door beside a road that passes its other door (gateroad.js sideDoorStubs)
						const sd = gr.sideDoorStubs(plans[li], Wl, Hl, li, visitableCells, allowedDirs);
						sideDoors += sd.cut; nb.cut += sd.cut;
						const tr = (nb.cut || dg.armsCut || dg.doorsOff) && process.env.VMAPGEN_ROAD_TRIM !== '0' ? gr.trimRoadStubs(plans[li], Wl, Hl, li, visitableCells, blockingCells, allowedDirs) : { cut: 0 };
						nubs += nb.cut; trimmed += tr.cut;
						if (!nb.cut && !tr.cut) break;
						gr.closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
					}
					if (nubs || trimmed) console.error(`[gen] level ${li}: one-tile road stubs taken up at the end: ${nubs}, arm tiles trimmed after them: ${trimmed}${sideDoors ? ` (${sideDoors} of the stubs on a side door)` : ''}`);
					// and the gap close once more, last: a road end four steps from another piece can be left by the late passes (the pairwise grid's
					// pw_028, Coldshadow 36x36 eight players: purple's door road (30,20) and the doorway road ending at its guard (26,19); the plan's gap
					// close ran before either end was there). A join that meets at a corner is joined once more. VMAPGEN_ROAD_GAPS_LAST=0 skips it
					if (process.env.VMAPGEN_ROAD_GAPS !== '0' && process.env.VMAPGEN_ROAD_GAPS_LAST !== '0') {
						const g = gr.closeRoadGaps(plans[li], Wl, Hl, li, bl, 1, blockingCells);
						if (g.joined) {
							gr.closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
							console.error(`[gen] level ${li}: road gaps of four tiles or fewer closed at the end: ${g.joined}`);
						}
					}
					// a link's doorway no road crossed (roadplan.js joinDoorRoads): joined last, on the ground that stands now (K's game 2026-11-08, Green had no road to the middle)
					if (process.env.VMAPGEN_ROAD_DOOR_JOIN !== '0' && plans[li].roadDoors && plans[li].roadDoors.length) {
						const wetD = plans[li].p && plans[li].p.waterMask;
						const nd = require('../biome/roadplan').joinDoorRoads(plans[li].roadDoors, roadCells, plans[li].zone, Wl, Hl, bl, li, c => !(openMask && !openMask[c]) && !(li === 0 && wetD && wetD[c]));
						// always logged (the Reviewer, 2026-11-11): how many link doorways had no road across them, how many the pass joined, and each one left
						if (nd.doors) console.error(`[gen] level ${li}: link doorways with no road across them: ${nd.doors}, joined ${nd.joined} (${nd.added} tile(s)), left ${nd.left} (${nd.noRoadZone} in a zone with no road, ${nd.left - nd.noRoadZone} with no way)${nd.left ? ': ' + nd.leftAt.join('; ') : ''}`);
						if (nd.added) require('../biome/gateroad').closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
					}
				}
			}
			// The loop pass, last (K, 2026-10-31: "weird loops abound in the mapgen version i have installed"): the corner joins and the gap close above
			// can finish a ring the plan's loop passes never saw (his 180x180 seed 1157895410, the ring round the guard of the monolith (174,148): two
			// tiles laid here closed it). The plan's keep set: the tiles towns, gates and monoliths are visited from and the road below each, guards' tiles;
			// a straight tile is cut first. VMAPGEN_LAST_LOOPS=0 skips it.
			if (roadCells && roadCells.size && process.env.VMAPGEN_LAST_LOOPS !== '0') {
				const Wl = lv.width, Hl = lv.height, zl = plans[li].zone;
				const keepEnd = new Set((plans[li].objects || []).filter(o => (o.l || 0) === li && /^(randomMonster|monster)/.test(o.type)).map(o => { const [mx, my] = require('../biome/content').stackTile(o); return my * Wl + mx; }));
				for (const o of plans[li].objects || []) {
					if ((o.l || 0) !== li || !o.template || !o.template.mask || !/^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) continue;
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { keepEnd.add(vy * Wl + vx); for (const [dx, dy] of (o.template.visitableFrom ? require('../biome/content').allowedDirs(o.template) : [[0, 1]])) { const sx = vx + dx, sy = vy + dy; if (sx >= 0 && sy >= 0 && sx < Wl && sy < Hl && roadCells.has(sy * Wl + sx)) keepEnd.add(sy * Wl + sx); } }   // every side the object is entered from (plan.js keepAll)
				}
				for (const op of plans[li].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) keepEnd.add(c);
				const lc = require('../biome/roadsplines').breakLoops(roadCells, Wl, Hl, keepEnd, Number(process.env.VMAPGEN_LATE_LOOP || 40), zl ? c => zl[c] : null, true);
				if (lc) console.error(`[gen] level ${li}: small road loops the last road joins closed, broken at the end: ${lc} tile(s)`);
			}
			// A town's entrance takes the road that runs a tile beside it, last of the road passes: the plan's entrance join (gateStubs) runs in
			// the road phase, and a later pass can lay the town's road on the tile in front of its entrance only (k0930's 72x72 free layout seed
			// 2 with portal ends placed far apart: the town (19,52), road on (17,53), none on its entrance (17,52)). The real maps have road on the
			// entrance of 1,076 of 1,078 towns. Gates and monoliths the same, as gateStubs joins them: pw_013's gate (56,80) had road on (56,79)
			// and (55,80) and none on its entrance, a corner-only step between them (the Reviewer, pass 160). The road has to lie on one of the
			// entrance's four sides: joined to road a corner off, the entrance itself made the corner-only step (pw_015's monoliths (103,66),
			// (66,100), (83,171), Coldshadow 180x180, grid pg-c152). Nor is it made where the entrance would meet another road tile at a corner only:
			// pw_023's gate (164,60), joined from the road below it, met the road tile (165,59) across the gate's own blocked tiles (arch-c157).
			// VMAPGEN_TOWN_ENTRY_LAST=0 skips it.
			if (roadCells && process.env.VMAPGEN_TOWN_ENTRY_LAST !== '0') {
				const Wl = lv.width, Hl = lv.height;
				let joined = 0;
				for (const o of plans[li].objects || []) {
					if ((o.l || 0) !== li || !o.template || !o.template.mask || !/^(town|randomTown|subterraneanGate|monolithTwoWay)$/.test(o.type)) continue;
					// a portal that carries no road keeps none (S477, gateroad.js pickPortalRoads)
					if (o._roadWanted === false) continue;
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) {
						if (vx < 0 || vy < 0 || vx >= Wl || vy >= Hl || roadCells.has(vy * Wl + vx)) continue;
						let near = false;
						for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
							const x = vx + dx, y = vy + dy;
							if (x >= 0 && y >= 0 && x < Wl && y < Hl && roadCells.has(y * Wl + x)) { near = true; break; }
						}
						const has = (x, y) => x >= 0 && y >= 0 && x < Wl && y < Hl && roadCells.has(y * Wl + x);
						const corner = [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dy]) => has(vx + dx, vy + dy) && !has(vx + dx, vy) && !has(vx, vy + dy));
						if (near && !corner) { roadCells.add(vy * Wl + vx); joined++; }
					}
				}
				if (joined) console.error(`[gen] level ${li}: ${joined} entrance(s) of towns, gates and monoliths joined to the road beside them at the end`);
			}
			// one way on and off each monolith end, its one guard on it (plan.js oneExitEnds; K, 2026-10-23), here while a road tile on a way in can
			// still go: the road reaches the kept tile. The export runs it again after the pair pass. Off since K's order of 2026-10-24 (the stock way:
			// the guard straight below covers every way in, plan.js stockGuardOrder; no rocks); VMAPGEN_ONE_EXIT=1 runs it.
			if (process.env.VMAPGEN_ONE_EXIT === '1') {
				const Wm = lv.width, Hm = lv.height, blk = new Uint8Array(plans.length * Wm * Hm), b = li * Wm * Hm, pl = plans[li];
				for (let c = 0; c < Wm * Hm; c++) if ((pl.openMask && !pl.openMask[c]) || (pl.p && pl.p.water && pl.p.water[c])) blk[b + c] = OCCUPIED;
				for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask)
					for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) blk[b + y * Wm + x] |= OCCUPIED;
				const q = oneExitEnds(plans, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x1e40 ^ li) >>> 0), { level: li, roads: true });
				if (q.ends) console.error(`[gen] level ${li}: monolith ends ${q.ends}, ways in closed ${q.sealed} (road tiles ${q.roadsCut}, ${q.detours || 0} with the road stepped round), second stacks taken off ${q.removed}, stacks moved onto the way in ${q.moved}, ends left with a second way ${q.left}`);
			}
			// Scenery with a blocking tile on a road goes (minimal playable spec S4, K: roads never under an object; Diamond seeds 3 and 6:
			// underground rocks and dungeon homes on a road tile, the engine's family none). The road was laid there, so taking the piece
			// off opens nothing the road did not. Template maps only, never Coldshadow (VMAPGEN_ROAD_DIAG_ELBOW_SKIP). VMAPGEN_ROAD_SCENERY_DROP=0 off.
			const zpS4 = plans[0] && plans[0].p && plans[0].p.zonePlan;
			if (roadCells && roadCells.size && zpS4 && process.env.VMAPGEN_ROAD_SCENERY_DROP !== '0'
				&& !(process.env.VMAPGEN_ROAD_DIAG_ELBOW_SKIP || 'coldshadow').toLowerCase().split(',').some(t => t.trim() && String(zpS4.templateName || '').toLowerCase().includes(t.trim()))) {
				const Wl = lv.width, Hl = lv.height, gone = [];
				plans[li].objects = (plans[li].objects || []).filter(o => {
					if ((o.l || 0) !== li || !o.template || !o.template.mask || REMOVABLE_TYPES.has(o.type) || visitableCells(o.template, o.x, o.y).length) return true;
					const hit = blockingCells(o.template, o.x, o.y).some(([x, y]) => x >= 0 && y >= 0 && x < Wl && y < Hl && roadCells.has(y * Wl + x));
					if (hit) gone.push(`${o.type}(${o.x},${o.y})`);
					return !hit;
				});
				if (gone.length) console.error(`[gen] level ${li}: ${gone.length} scenery piece(s) standing on a road taken off: ${gone.slice(0, 6).join(' ')}`);
			}
			// last of the road passes: no road reaches a gate or monolith across a side its template forbids once a legal side has road (gateroad.js)
			if (roadCells && roadCells.size) {
				const Wf = lv.width, Hf = lv.height, plf = plans[li], solid = new Uint8Array(Wf * Hf);
				for (const o of plf.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type))
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wf && fy < Hf) solid[fy * Wf + fx] = 1;
				const freeF = c => !solid[c] && !(plf.openMask && !plf.openMask[c]) && !(plf.p && plf.p.water && plf.p.water[c]);
				const fs2 = require('../biome/gateroad').forbiddenSideRoads(plf, Wf, Hf, li, visitableCells, allowedDirs, freeF);
				// a cut can leave the old run's last tiles as a stub ending at nothing a road serves (Nostalgia 180x180 seed 1: (165,114) beside a chest,
				// after the monolith (166,116) was joined again from its side): trimmed as the earlier passes trim. VMAPGEN_FORBID_CUT_TRIM=0 off.
				if (fs2.cut && process.env.VMAPGEN_FORBID_CUT_TRIM !== '0') { const t2 = require('../biome/gateroad').trimRoadStubs(plf, Wf, Hf, li, visitableCells, blockingCells, allowedDirs); if (t2.cut) console.error(`[gen] level ${li}: road stubs the forbidden-side cut left trimmed: ${t2.cut}`); }
				if (fs2.cut || fs2.kept) console.error(`[gen] level ${li}: roads onto a gate or monolith across a forbidden side cut back: ${fs2.cut} (${fs2.tiles} tile(s), ${fs2.rerouted} joined again from a side it is entered from, ${fs2.roadless} with no other way in left without a road), left: ${fs2.kept}`);
			}
			// The loop pass once more after the forbidden-side cut: it joins a monolith or gate again from a side it is entered from and can close a ring
			// the loop pass above had broken (K, 2026-11-16, S274, his 108x108 seed 561548685: the road round the monolith (9,60) and the stack in front of
			// it, left side, the tiles (8,62) to (12,62) and the right side, a closed rectangle of 13 tiles). Same keep set, same limit.
			// VMAPGEN_LOOPS_AFTER_SIDES=0 skips it.
			if (roadCells && roadCells.size && process.env.VMAPGEN_LAST_LOOPS !== '0' && process.env.VMAPGEN_LOOPS_AFTER_SIDES !== '0') {
				const Wl = lv.width, Hl = lv.height, zl = plans[li].zone;
				const keepEnd = new Set((plans[li].objects || []).filter(o => (o.l || 0) === li && /^(randomMonster|monster)/.test(o.type)).map(o => { const [mx, my] = require('../biome/content').stackTile(o); return my * Wl + mx; }));
				for (const o of plans[li].objects || []) {
					if ((o.l || 0) !== li || !o.template || !o.template.mask || !/^(town$|randomTown$|subterraneanGate|monolith)/.test(o.type)) continue;
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { keepEnd.add(vy * Wl + vx); for (const [dx, dy] of (o.template.visitableFrom ? require('../biome/content').allowedDirs(o.template) : [[0, 1]])) { const sx = vx + dx, sy = vy + dy; if (sx >= 0 && sy >= 0 && sx < Wl && sy < Hl && roadCells.has(sy * Wl + sx)) keepEnd.add(sy * Wl + sx); } }
				}
				for (const op of plans[li].openings || []) if (op.kind === 'openRoad') for (const c of op.hole || []) keepEnd.add(c);
				const lc2 = require('../biome/roadsplines').breakLoops(roadCells, Wl, Hl, keepEnd, Number(process.env.VMAPGEN_LATE_LOOP || 40), zl ? c => zl[c] : null, true);
				if (lc2) console.error(`[gen] level ${li}: small road loops closed by the forbidden-side join broken again: ${lc2} tile(s)`);
			}
			// a road that ends beside a door goes on to it (roaddoors.js; K, 2026-11-16, S281: a road stops a tile or two short of a house beside the stack
			// that guards it). VMAPGEN_ROAD_DOORS=0 skips it.
			if (roadCells && roadCells.size && process.env.VMAPGEN_ROAD_DOORS !== '0') {
				const rd = require('../biome/roaddoors').joinRoadEndsToDoors(plans[li], lv.width, lv.height, li, { blockingCells, visitableCells, allowedDirs });
				if (rd.ends || rd.corner) console.error(`[gen] level ${li}: road ends beside a door: ${rd.ends}, taken on to it: ${rd.joined} (${rd.tiles} tile(s)), left ${rd.left}; ${rd.corner || 0} more at a door that has a corner way in only`);
				if (rd.joined) { const th2 = require('../biome/gateroad').thinRoadBlocks(plans[li], lv.width, lv.height, li, { visitableCells }); if (th2.thinned) console.error(`[gen] level ${li}: road tiles taken out of 2x2 blocks after the door joins: ${th2.thinned}`); }
			}
			// every start town on the one road network (K, 2026-11-16, S277: green's town on an 11-tile piece of its own, the other three
			// starts on one of 698 tiles): the check and the repair, last of the road passes. A start with a walk to the network and no road
			// to it after the repair is an error, the map is not written. VMAPGEN_START_ROAD=0 skips the pass, VMAPGEN_START_ROAD_FAIL=0 only logs.
			if (roadCells && process.env.VMAPGEN_START_ROAD !== '0') {
				const sr = startRoadsOn(li, plans[li], clearNoted);
				if ((sr.guarded || []).length) console.error(`[gen] level ${li}: starts left without a road because the only way for one opens a way past a guard: ${[...new Set(sr.guarded)].join(',')}`);
				if ((sr.roadOut || []).length || (sr.noRoadOut || []).length) console.error(`[gen] level ${li}: starts whose own road led nowhere given one to the nearest way out: ${sr.roadOut.join(',') || 'none'}; no way for one: ${sr.noRoadOut.join(',') || 'none'}`);
				if ((sr.roadOutFallback || []).length) console.error(`[gen] level ${li}: seed ${params.seed || 1}: no road out to neutral ground for ${sr.roadOutFallback.join(',')}, only into another start's zone or a portal that comes out in one`);
				if (sr.starts > 1) console.error(`[gen] level ${li}: start towns on the road network: ${sr.starts} start(s), ${sr.pieces} road piece(s) at the end, network ${sr.network} tile(s) before the repair; joined ${sr.joined} (${sr.tiles} tile(s), ${sr.cleared} scenery piece(s) cleared), no walk to the network ${sr.noWalk.length ? sr.noWalk.join(',') : 'none'}, left ${sr.left.length ? sr.left.join(',') : 'none'}, path out by a portal ${sr.portal && sr.portal.length ? sr.portal.join(',') : 'none'}, ${sr.strict || 0} joined without crossing a zone line the template does not link`);
				// the roads of the template's land links: every linked pair of zones with road on both sides ends on one piece (S650 bug, seeds 6 and 19 of two-level Coldshadow 200)
				{
					const pl = plans[li], Wl = lv.width, Hl = lv.height, plm = require('../biome/plan'), bl = new Uint8Array((li + 1) * Wl * Hl);
					for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type))
						for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] = 1;
					const anyDecor = o => plm.diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
					const lr = require('../biome/startroads').joinLinkRoads(pl, Wl, Hl, li, { blockingCells, visitableCells, isDecor: anyDecor, clearScenery: clearNoted, blocked: bl, zone: pl.zone, links: require('../biome/startroads').linkPairs(pl.openings, pl.p) });
					if (lr.joined || lr.left) console.error(`[gen] level ${li}: link roads: ${lr.joined} of ${lr.pairs} linked pair(s) joined by road (${lr.tiles} tile(s), ${lr.cleared} scenery piece(s) cleared), ${lr.left} not joined${lr.leftWhy ? ' (' + lr.leftWhy.join('; ') + ')' : ''}`);
				}
				// logged, not an error, unless asked for: a map with one start short of a road is better than no map (the player is never locked out; 36x36 eight players
				// two levels refused one seed on 2026-11-17). VMAPGEN_START_ROAD_FAIL=1 makes it an error, as the first build did (the suite's own tests set it).
				if (sr.left.length && process.env.VMAPGEN_START_ROAD_FAIL === '1')
					throw new Error(`the start town of ${sr.left.join(', ')} has a walk to the other starts but no road to them (level ${li}); the map is not written`);
			}
			// the gates and monoliths once more, after the export's road passes above: they take scenery and pickups off the ground after planMap's last teleport-road run (plan.js), and the
			// scenery pass at the end takes off the pieces over rock; a pocket either opens leaves a monolith with a free way to a road and none laid (test/teleport-road-late.test.js, 72x72
			// four players two levels seed 12: monolithTwoWay (68,37) on level 1; on 0b4c9bd 2 of seeds 1 to 48 had one, on 3355da1 none). The blocked grid is the objects as they stand, less
			// the pieces the last scenery pass will take off. VMAPGEN_TELEPORT_EXPORT=0 skips it.
			if (roadCells && process.env.VMAPGEN_TELEPORT_ROADS !== '0' && process.env.VMAPGEN_TELEPORT_LATE !== '0' && process.env.VMAPGEN_TELEPORT_EXPORT !== '0') {
				const Wl = lv.width, Hl = lv.height, pl = plans[li], bl = new Uint8Array((li + 1) * Wl * Hl);
				for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !sceneryEndFate(o, li))
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] |= OCCUPIED;
				require('../biome/gateroad').pickPortalRoads(plans, params.seed || 1);
				const tr = require('../biome/gateroad').teleportRoads(pl, Wl, Hl, li, bl, OCCUPIED, visitableCells, blockingCells, { reach: 150 });
				if (tr.joined || tr.none) console.error(`[gen] level ${li}: gates and monoliths after the export's road passes: ${tr.joined} run to the road net, ${tr.none} not reached`);
				if (tr.joined) { const th3 = require('../biome/gateroad').thinRoadBlocks(pl, Wl, Hl, li, { visitableCells }); if (th3.thinned) console.error(`[gen] level ${li}: road tiles taken out of 2x2 blocks after the late gate roads: ${th3.thinned}`); }
				// and no road over a portal's picture, or on the door of one that carries none, whatever the last passes laid (S477)
				const gr = require('../biome/gateroad');
				const pp = gr.portalPictureRoads(pl, Wl, Hl, li, bl, { visitableCells, allowedDirs: require('../biome/content').allowedDirs });
				if (pp.cut || pp.left) console.error(`[gen] level ${li}: road taken off the picture of gates and monoliths at the end: ${pp.tiles} tile(s) at ${pp.cut} portal(s), ${pp.joined} joined round, ${pp.left} left`);
				if (pp.cut && process.env.VMAPGEN_ROAD_TRIM !== '0') gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, require('../biome/content').allowedDirs);
				if (pp.cut) { const tr2 = gr.teleportRoads(pl, Wl, Hl, li, bl, OCCUPIED, visitableCells, blockingCells, { reach: 150 }); if (tr2.joined || tr2.none) console.error(`[gen] level ${li}: gates and monoliths after the end's picture cut: ${tr2.joined} run to the road net, ${tr2.none} not reached`); }
			}
			// S557: the road run that served a town a squeezed spare start zone yields goes with it (the town itself comes off at the write, below), so no road ends at an empty spot
			if (roadCells && roadCells.size && plans[li].yielded && plans[li].yielded.length) {
				const Wl = lv.width, Hl = lv.height, gone = new Set(plans[li].yielded), dest = new Set();
				const near = (vx, vy) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = vx + dx, y = vy + dy; if (x >= 0 && y >= 0 && x < Wl && y < Hl) dest.add(y * Wl + x); } };
				for (const o of plans[li].objects || []) {
					if (gone.has(o) || (o.l || 0) !== li || !o.template) continue;
					if (/^(randomMonster|monster)/.test(o.type)) near(...require('../biome/content').stackTile(o));
					else for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) near(vx, vy);
				}
				let cut = 0;
				for (const o of gone) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) cut += require('../biome/roadplan').pruneSpurFrom(roadCells, vy * Wl + vx, dest, Wl, Hl);
				if (cut) console.error(`[gen] level ${li}: ${cut} road tile(s) that served the towns taken off went with them`);
			}
			// the roads that lead out of a zone meet inside it (zoneroads.js; S277): a hero passes a corner between two pieces of scenery, a road does not
			if (roadCells && roadCells.size && plans[li].zone) {
				const Wl = lv.width, Hl = lv.height, plz = require('../biome/plan');
				const anyDecor = o => plz.diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
				const zr = require('../biome/zoneroads').joinZoneNetworks(plans, Wl, Hl, li, { blockingCells, visitableCells, allowedDirs, isDecor: anyDecor, clearScenery: clearNoted, blocked: new Uint8Array((li + 1) * Wl * Hl), off: require('../biome/gateroad').portalPictures(plans[li], Wl, Hl, li) });
				if (zr.joined || zr.left.length) console.error(`[gen] level ${li}: seed ${params.seed || 1}: a zone's own road networks joined: ${zr.joined} (${zr.tiles} tile(s), ${zr.cleared} scenery piece(s) taken)${zr.at.length ? ': ' + zr.at.join('; ') : ''}${zr.left.length ? '; left: ' + zr.left.join('; ') : ''}`);
			}
			// a join laid after the zones' roads can make a straight run longer than 18 tiles again (roadruns.js; S428)
			if (roadCells && roadCells.size && plans[li].zone && plans[li].p && plans[li].p.zonePlan) {
				const under = require('../biome/gateroad').portalPictures(plans[li], lv.width, lv.height, li), rr = require('../biome/roadruns').stepLateRuns(plans[li], lv.width, lv.height, li, { blockingCells, visitableCells, refuse: c => under.has(c) });   // no step under a portal's picture (S754P)
				if (rr.stepped || rr.left) console.error(`[gen] level ${li}: road runs of more than 18 tiles after the last joins: ${rr.stepped} given a step, ${rr.left} with no ground for one`);
			}
			// last of the road passes: a town off the map's road net, on a template (S277, K 2026-11-16: "path out routing completely failed"; the engine: every town hangs on one net, CRoadRandomizer.cpp). A link the template
			// gives a road and no road crosses gets one through its doorway, until every town is on the net or no such link is left. S477 took the roads of the portals whose link has none, and the holes they had hidden showed:
			// 8XM12, six of eight starts off the net. A map whose towns hang together is not touched.
			if (roadCells && roadCells.size && zonePlan && process.env.VMAPGEN_LINK_ROADS !== '0') {
				const { joinTownNets } = require('../biome/startroads'), plm = require('../biome/plan'), Wl = lv.width, Hl = lv.height;
				const isDecor = o => plm.diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
				const jn = joinTownNets(plans, li, Wl, Hl, { blockingCells, visitableCells, isDecor, clearScenery: clearNoted, REMOVABLE_TYPES, connections: zonePlan.connections });
				if (jn.before > 1) console.error(`[gen] level ${li}: towns on ${jn.before} road nets, ${jn.after} after ${jn.joined} link road(s) laid through their doorway (${jn.tiles} tile(s), ${jn.cleared} scenery piece(s) cleared)${jn.leftWhy.length ? '; not joined: ' + jn.leftWhy.join('; ') : ''}`);
				if (jn.joined) { const gr = require('../biome/gateroad'); gr.thinRoadBlocks(plans[li], Wl, Hl, li, { visitableCells }); const under = gr.portalPictures(plans[li], Wl, Hl, li); require('../biome/roadruns').stepLateRuns(plans[li], Wl, Hl, li, { blockingCells, visitableCells, refuse: c => under.has(c) }); }
			}
			// last: a road the joins laid along a town's wall goes round it at a distance (townwalls.js, S727), on every template too (S174, S748)
			if (roadCells && roadCells.size && plans[li].zone) {
				const Wl = lv.width, Hl = lv.height, pl = plans[li], wetHere = li === 0 && pl.p && pl.p.water, on = new Uint8Array(Wl * Hl), gates = [], doors = [], { footprintCells } = require('../biome/content');
				const inb = ([x, y]) => x >= 0 && y >= 0 && x < Wl && y < Hl, cellOf = ([x, y]) => y * Wl + x;
				for (const o of pl.objects) {
					if ((o.l || 0) !== li || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y), portal = /^(subterraneanGate|monolith)/.test(o.type);
					// no new road on a portal's picture, nor at the door of one that carries none (S053, S477)
					for (const p of [...blockingCells(o.template, o.x, o.y), ...v, ...(portal ? footprintCells(o.template, o.x, o.y) : [])]) if (inb(p)) on[cellOf(p)] = 1;
					const sides = v.flatMap(([x, y]) => allowedDirs(o.template).map(([dx, dy]) => [x + dx, y + dy])).filter(inb).map(cellOf);
					if (/^(town|randomTown)$/.test(o.type)) { if (v.length) gates.push(v[0]); } else if (portal && o._roadWanted === false) for (const c of sides) on[c] = 1; else if (v.length && !REMOVABLE_TYPES.has(o.type)) doors.push([...v.filter(inb).map(cellOf), ...sides]);
				}
				const free = c => !on[c] && !(pl.openMask && !pl.openMask[c]) && !(wetHere && wetHere[c]), r = require('../biome/townwalls').offWalls({ roads: roadCells, W: Wl, H: Hl, gates, doors, zone: pl.zone, open: free, shore: require('../biome/roadplan').shoreTerm(wetHere, Wl, Hl, [8, 3, 1.5]) });
				if (r.moved) { const gr = require('../biome/gateroad'); gr.thinRoadBlocks(pl, Wl, Hl, li, { visitableCells }); if (process.env.VMAPGEN_ROAD_TRIM !== '0') gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, allowedDirs); }
				if (r.moved || r.left) console.error(`[gen] level ${li}: roads at a town's wall: ${r.moved} tile(s) at ${r.towns} town(s) laid round it, ${r.left} piece(s) with no better way`);
				// and no straight run past 18 tiles, as on a template (roadruns.js; S428, S430): a road laid between two lands ran 32 tiles straight
				const tw = require('../biome/townwalls'), walls = tw.wallCost(gates, Wl, Hl), plm = require('../biome/plan'), dry = c => !(pl.openMask && !pl.openMask[c]) && !(wetHere && wetHere[c]);
				// on an open field a step may take the place of scenery; what else the piece stood on is closed again with the clumps (gaps, below)
				const field = li === 0 && params.biomes && params.biomes.openGround && params.biomes.openGround.field, woods = new Map(); if (field) for (const o of pl.objects) if ((o.l || 0) === li && o.template && o.template.mask) for (const p of blockingCells(o.template, o.x, o.y)) if (inb(p)) { const c = cellOf(p); woods.set(c, plm.diagIsDecor(o) && woods.get(c) !== null ? [...(woods.get(c) || []), o] : null); }
				const inland = c => { const x = c % Wl, y = (c / Wl) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (inb([x + a, y + b]) && pl.zone[c + b * Wl + a] !== pl.zone[c]) return false; return true; }, clear = c => !!woods.get(c) && dry(c) && inland(c);
				const rr = require('../biome/roadruns').stepLateRuns(pl, Wl, Hl, li, { blockingCells, visitableCells, refuse: c => walls[c] >= tw.WALL || !(free(c) || (field && clear(c))), clear: field ? clear : null });
				if (rr.cleared.length) { const gone = new Set(rr.cleared.flatMap(c => woods.get(c))); pl.freed = [...(pl.freed || []), ...[...gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; clearNoted(pl, li, Wl, Hl, new Uint8Array((li + 1) * Wl * Hl), { gone }); }
				if (rr.stepped || rr.left) console.error(`[gen] level ${li}: road runs of more than 18 tiles at the end: ${rr.stepped} given a step, ${rr.left} with no ground for one`);
				// the ways round a wall and the steps leave tiles that meet at a corner only, a gap in the picture and a defect whatever the layout (K, 2026-10-22): joined once more, 7 on nine maps before (cornerroads.js, S746)
				if (process.env.VMAPGEN_ROAD_DIAG !== '0') {
					const bl = new Uint8Array((li + 1) * Wl * Hl), base = li * Wl * Hl; for (const o of pl.objects) if ((o.l || 0) === li && o.template && o.template.mask && !REMOVABLE_TYPES.has(o.type)) for (const p of blockingCells(o.template, o.x, o.y)) if (inb(p)) bl[base + cellOf(p)] = 1;
					const dg = require('../biome/gateroad').closeDiagonalSteps(pl, Wl, Hl, li, bl, 1, blockingCells, { off: require('../biome/gateroad').portalPictures(pl, Wl, Hl, li), allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, isDecor: plm.diagIsDecor,
						clearScenery: (...a) => { pl.freed = [...(pl.freed || []), ...[...a[5].gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; return clearNoted(...a); } });
					if (dg.closed || dg.left) console.error(`[gen] level ${li}: road steps that met at a corner only, after the ways round the walls: ${dg.closed} joined, ${dg.left} left`);
				}
			}
			const roadArt = solveRoadTiles(roadCells, lv.width, lv.height, roadRng);

		// the terrain grid as short codes, which smoothing may adjust
		const shorts = [];
		for (let i = 0; i < lv.width * lv.height; i++) {
			const t = tiles[grid[i]] || tiles[0];
			shorts.push(t ? t.shortId : '??');
		}
		// Solid rock around the carved chambers of an underground level. The
		// planner already marked those cells occupied so nothing was placed on
		// them; this is the ground they stand on. Rock is excluded from the
		// tile dictionary on purpose, so it is written in directly here rather
		// than being something the solver could pick by accident.
		if (openMask && rockShortId) {
			let n = 0;
			for (let i = 0; i < lv.width * lv.height; i++)
				if (!openMask[i]) { shorts[i] = rockShortId; n++; }
			console.error(`[gen] level ${li}: ${n} tiles of solid rock`);
		}
		// Surface water, painted the same way: the planner kept it occupied,
		// and the view patterns draw the shore on the water tiles.
		const water = li === 0 && waterPlan ? waterPlan.mask : null;
		if (water)
			for (let i = 0; i < lv.width * lv.height; i++)
				if (water[i]) shorts[i] = waterShortId;
		// a template's woven grounds (biome/weave.js; S730), on the finished plan: nothing stands or runs elsewhere for it
		const weave = li === 0 && zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.ground;
		if (weave && plans[0].zone) {
			const codeOf = name => { for (const [id, t] of assetIndex.terrains) if (t.identifier === name && String(t.name).startsWith('core:')) return id; return null; };
			const pl = plans[0], Wl = lv.width, tileOf = t => t.y * Wl + t.x, homes = players.filter(p => p.townPos && (p.townPos.l || 0) === 0).map(p => tileOf(p.townPos)), own = new Set(homes.map(c => pl.zone[c]));
			const heart = (pl.objects || []).filter(o => /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]).map(([x, y]) => y * Wl + x).filter(c => !own.has(pl.zone[c]))[0];
			let ws = (Math.imul((Number(params.seed) || 1) ^ 0x730a7, 0x9e3779b1) >>> 0) || 1;
			const rng = () => { ws = (ws + 0x6D2B79F5) >>> 0; let t = ws; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const lead = codeOf(weave.lead), part = q => (q && codeOf(q.ground) ? { ...q, ground: codeOf(q.ground) } : null);
			const r = require('../biome/weave').weaveGrounds({ W: Wl, H: lv.height, rng, lead, woven: part(weave.woven), fields: part(weave.fields), starts: homes, heart: heart === undefined ? -1 : heart, land: c => shorts[c] === lead, townLand: weave.townLand || 0,
				towns: (pl.objects || []).filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]).map(([x, y]) => y * Wl + x),
				far: c => !own.has(pl.zone[c]) && !(weave.fields && weave.fields.south && heart !== undefined && ((c / Wl) | 0) < ((heart / Wl) | 0) - 6) });
			for (let c = 0; c < shorts.length; c++) if (r.ground[c]) shorts[c] = r.ground[c];
			console.error(`[gen] grounds woven as the template's original has them: ${weave.lead} leads, ${r.stats.woven.length} patch(es) of ${weave.woven ? weave.woven.ground : 'none'} (${r.stats.woven.join(' ')}), ${r.stats.fields.length} field(s) of ${weave.fields ? weave.fields.ground : 'none'} (${r.stats.fields.join(' ')}) on ${r.stats.land} tiles`);
		}
		let patched = null;   // tiles whose ground changed after the objects were placed
		// an open field has two to four wide lands of another ground, or none, as the originals of the type; no town has one of its own (openfield.js wideLands, S746)
		if (li === 0 && !zonePlan && params.biomes && params.biomes.openGround && params.biomes.openGround.field) {
			const n = new Map(); for (const s of shorts) if (s !== waterShortId) n.set(s, (n.get(s) || 0) + 1);
			const lead = [...n].sort((a, b) => b[1] - a[1])[0][0], Wl = lv.width; let ps = (Math.imul((Number(params.seed) || 1) ^ 0x728f1, 0x9e3779b1) >>> 0) || 1;
			const rng = () => { ps = (ps + 0x6D2B79F5) >>> 0; let t = ps; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const codeOf = name => { let hit = null; for (const [id, t] of assetIndex.terrains) if (t.identifier === name && (!hit || String(t.name).startsWith('core:'))) hit = id; return hit; };
			const gates = (plans[0].objects || []).filter(o => (o.l || 0) === 0 && o.template && /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]);
			const was = shorts.slice(); patched = c => shorts[c] !== was[c];
			const laid = require('../biome/openfield').wideLands({ W: Wl, H: lv.height, out: shorts, lead, towns: gates, codeOf, rng }), nameOf = c => (assetIndex.terrains.get(c) || {}).identifier;
			console.error(`[gen] Open Country: one field of ${nameOf(lead)}, ${laid.length} wide land(s) of another ground${laid.length ? ': ' + laid.map(q => `${nameOf(q.ground)} ${q.tiles}${q.edge ? ' at the edge' : ''}`).join(', ') : ''}`);
		}
		const terrainOf = code => terrainProps.get(code) || FALLBACK_TERRAIN;
		// a river keeps one color over woven grounds (`ground.river`): by the ground alone it ran brown on dirt and blue on grass, tile by tile; ice and lava keep their own
		const oneRiver = weave && weave.river && assetIndex.rivers.get(weave.river), riverOf = code => { const own = terrainOf(code).riverCode; return oneRiver && own && !/^r[il]$/.test(own) ? oneRiver : own; };
		// the rock an underground level is carved out of is structure, not art:
		// the planner verified the cave against it and smoothing must not move
		// it. Water is structure too: the zones were partitioned around it.
		const frozen = openMask || water
			? (c => (openMask && !openMask[c]) || !!(water && water[c])) : null;
		// the transition terrains this layer allows, for smoothing's last pass
		const layer = li === 0 ? 'surface' : 'underground';
		const extras = [...terrainProps.keys()].filter(k => {
			const t = assetIndex.terrains.get(k);
			return (terrainProps.get(k).isDirt || terrainProps.get(k).isSand)
				&& String(t.name || '').startsWith('core:')
				&& (t.allowedLayers || []).includes(layer);
		});
		const moved = smoothForPatterns(lv.width, lv.height, shorts, terrainOf,
			viewPatterns, 6, frozen, extras);
		const terrainAt = (x, y) => terrainOf(shorts[y * lv.width + x]);
		const viewRng = xorshift((params.seed || 1) + 8484 + li);
		let art = assignTerrainViews(lv.width, lv.height, terrainAt,
			viewPatterns, viewRng);
		// Underground rock that still has no pattern after the smoothing, which may not change rock (it could seal a cave): floor meets it at
		// a corner only, or rock pokes into floor in a shape the table cannot draw, and it drew as a black square (K, 2026-10-18: "STILL HAVE
		// MORE MISSING ROCK TILES"; seed 440782210 level 1 (57,81), (40,89) after the cave passes). It becomes its floor neighbours' ground
		// under a one-tile obstacle of its zone, so nothing about where a hero walks changes, and the views are taken again. At most 3 rounds.
		// VMAPGEN_ROCK_CORNER=0 off.
		if (openMask && rockShortId && art.unmatched && process.env.VMAPGEN_ROCK_CORNER !== '0') {
			const pl = plans[li], Wl = lv.width, Hl = lv.height;
			const { zoneTemplates, sizeGroups } = require('../biome/retile');
			const singles = new Map();
			const single = z => {
				if (!singles.has(z)) {
					const g = pl.biomeTerrain ? sizeGroups(zoneTemplates(pl.biomeTerrain[z], xorshift((params.seed || 1) + 4242 + z)), true).find(([size]) => size === 1) : null;
					singles.set(z, g ? g[1] : []);
				}
				return singles.get(z);
			};
			const pickRng = xorshift((params.seed || 1) + 9191 + li);
			let turned = 0;
			for (let round = 0; round < 3 && art.unmatched; round++) {
				let n = 0;
				for (let c = 0; c < Wl * Hl; c++) {
					if (!art.unmatchedCells[c] || shorts[c] !== rockShortId) continue;
					const x = c % Wl, y = (c / Wl) | 0, z = pl.zone ? pl.zone[c] : -1;
					const tally = new Map();
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy;
						if ((!dx && !dy) || u < 0 || v < 0 || u >= Wl || v >= Hl || shorts[v * Wl + u] === rockShortId) continue;
						tally.set(shorts[v * Wl + u], (tally.get(shorts[v * Wl + u]) || 0) + 1);
					}
					const ground = [...tally].sort((p, q) => q[1] - p[1])[0];
					const temps = z >= 0 ? single(z) : [];
					if (!ground || !temps.length) continue;
					const e = temps[(pickRng() * temps.length) | 0];
					const ax = x - e.offs[0][0], ay = y - e.offs[0][1];
					if (ax < 0 || ay < 0 || ax >= Wl || ay >= Hl) continue;
					shorts[c] = ground[0]; openMask[c] = 1;
					pl.objects.push({ instanceName: `${e.type}_${ax}_${ay}_${li}`, l: li, x: ax, y: ay, type: e.type, subtype: e.subtype || 'object',
						template: { animation: e.animation, editorAnimation: '', mask: e.mask } });
					n++;
				}
				// floor that has no pattern because of the rock beside it (a lava arm one tile from the wall, K's "two lava tiles with
				// absolutely no border", seed 1930488414 level 1 (98,24), (98,25)): each rock tile round it tried as floor, the one that leaves
				// fewest tiles with no pattern near it kept if strictly better, under an obstacle as above
				const local = (x0, y0) => {
					const cx0 = Math.max(0, x0 - 5), cy0 = Math.max(0, y0 - 5), cx1 = Math.min(Wl - 1, x0 + 5), cy1 = Math.min(Hl - 1, y0 + 5);
					const cw = cx1 - cx0 + 1;
					const r = assignTerrainViews(cw, cy1 - cy0 + 1, (u, v) => terrainOf(shorts[(cy0 + v) * Wl + cx0 + u]), viewPatterns, () => 0);
					let k = 0;
					for (let v = Math.max(0, y0 - 2); v <= Math.min(Hl - 1, y0 + 2); v++) for (let u = Math.max(0, x0 - 2); u <= Math.min(Wl - 1, x0 + 2); u++)
						if (r.unmatchedCells[(v - cy0) * cw + u - cx0]) k++;
					return k;
				};
				for (let c = 0; c < Wl * Hl; c++) {
					if (!art.unmatchedCells[c] || shorts[c] === rockShortId) continue;
					const x = c % Wl, y = (c / Wl) | 0;
					let best = -1, bestN = local(x, y);
					for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
						const u = x + dx, v = y + dy, k = v * Wl + u;
						if ((!dx && !dy) || u < 1 || v < 1 || u >= Wl - 1 || v >= Hl - 1 || shorts[k] !== rockShortId) continue;
						shorts[k] = shorts[c];
						const m = local(x, y);
						shorts[k] = rockShortId;
						if (m < bestN) { bestN = m; best = k; }
					}
					if (best < 0) continue;
					const z = pl.zone ? pl.zone[best] : -1, temps = z >= 0 ? single(z) : [];
					if (!temps.length) continue;
					const e = temps[(pickRng() * temps.length) | 0];
					const bx = best % Wl, by = (best / Wl) | 0, ax = bx - e.offs[0][0], ay = by - e.offs[0][1];
					if (ax < 0 || ay < 0 || ax >= Wl || ay >= Hl) continue;
					shorts[best] = shorts[c]; openMask[best] = 1;
					pl.objects.push({ instanceName: `${e.type}_${ax}_${ay}_${li}`, l: li, x: ax, y: ay, type: e.type, subtype: e.subtype || 'object',
						template: { animation: e.animation, editorAnimation: '', mask: e.mask } });
					n++;
				}
				if (!n) break;
				turned += n;
				art = assignTerrainViews(lv.width, lv.height, terrainAt, viewPatterns, viewRng);
			}
			if (turned) console.error(`[gen] level ${li}: ${turned} rock tile(s) no pattern fits turned to floor under an obstacle`);
		}
		if (moved || art.unmatched)
			console.error(`[gen] level ${li}: ${moved} tile(s) of terrain smoothed `
				+ `so an edge pattern fits, ${art.unmatched} still unmatched`);
		// VMAPGEN_VIEW_TRACE: the unmatched tiles' neighbourhoods, grouped. Each
		// row is the centre's view group, then the 3x3 around it: o the same
		// terrain, # off the map, else the first letter of the other group.
		if (process.env.VMAPGEN_VIEW_TRACE && art.unmatched) {
			const hist = new Map();
			for (let c = 0; c < lv.width * lv.height; c++) {
				if (!art.unmatchedCells[c]) continue;
				const x = c % lv.width, y = (c / lv.width) | 0;
				let key = terrainOf(shorts[c]).group + ' ';
				for (let dy = -1; dy <= 1; dy++) {
					for (let dx = -1; dx <= 1; dx++) {
						const nx = x + dx, ny = y + dy;
						key += (nx < 0 || ny < 0 || nx >= lv.width || ny >= lv.height) ? '#'
							: shorts[ny * lv.width + nx] === shorts[c] ? 'o'
								: terrainOf(shorts[ny * lv.width + nx]).group[0];
					}
					key += dy < 1 ? '/' : '';
				}
				hist.set(key, (hist.get(key) || 0) + 1);
			}
			console.error([...hist].sort((a, b) => b[1] - a[1]).slice(0, 40)
				.map(([k, n]) => `[view] ${n} ${k}`).join('\n'));
		}
		const shortAt = (x, y) => shorts[y * lv.width + x];
		// every terrain that made it onto the grid is content the map uses;
		// the scope prefix on its indexed name is the mod to declare
		if (useMods)
			for (const code of shorts) {
				const id = terrainOf(code).id;
				const colon = String(id).indexOf(':');
				if (colon > 0) {
					const scope = id.slice(0, colon);
					if (scope !== 'core') usedMods.add(scope);
				}
			}

		// mod grounds take their kin's art, after placement, where the footprint is the same (terrainArt.kinSwap; K 2026-11-02, item 22)
		if (process.env.VMAPGEN_MOD_GROUND_KIN !== '0') {
			const here = objects.filter(o => (o.l || 0) === li);
			const groundAt = o => { const v = o.template && o.template.mask ? visitableCells(o.template, o.x, o.y)[0] : null; const [x, y] = v || [o.x, o.y]; return x >= 0 && y >= 0 && x < lv.width && y < lv.height ? shortAt(x, y) : null; };
			const freeTile = (x, y) => { if (x < 0 || y < 0 || x >= lv.width || y >= lv.height) return false; const c = y * lv.width + x; return terrainOf(shortAt(x, y)).passable && !(water && water[c]) && !(openMask && !openMask[c]) && !roadCells.has(c); };
			const n = require('../biome/terrainArt').kinSwap(here, groundAt, (sub, k) => { try { return require('../biome/economy').mineTemplate(sub, k); } catch (e) { return null; } }, freeTile,
				patched && (o => { const [x, y] = (o.template && o.template.mask ? visitableCells(o.template, o.x, o.y)[0] : null) || [o.x, o.y]; return x >= 0 && y >= 0 && x < lv.width && y < lv.height && patched(y * lv.width + x); }));
			if (n) console.error(`[gen] level ${li}: ${n} object(s) given the art of the ground they stand on (a mod's ground's kin, or a patch laid later)`);
		}
		phase('rivers');
		// Rivers. They neither block nor cost movement, so unlike roads they can
		// run under anything, and the type comes from the ground each tile
		// stands on, which is why a real river changes colour as it crosses a
		// biome edge.
		// where a river may run, start and end: the finished roads, the objects, the guards' rings, the mountains and the lakes (rivernet.js riverGround)
		const riverRoad = new Uint8Array(lv.width * lv.height);
		for (const c of roadArt.keys()) riverRoad[c] = 1;
		const riverW = lv.width, riverH = lv.height, riverSeed = () => xorshift((params.seed || 1) + 1717 + li);
		// a water wheel no river can reach without running beside a road becomes the garden of its own pool (wheelswap.js; the lead 2026-12-21, K's S058 and S449)
		const swapWheel = o => {
			const swapRng = xorshift((params.seed || 1) + 9091 + o.y * riverW + o.x);
			const add = require('../biome/wheelswap').gardenFor(o, { objects, W: riverW, H: riverH,
				ground: c => !(openMask && !openMask[c]) && !(li === 0 && water && water[c]),
				art: (tpl, type) => require('../biome/terrainArt').artFor(type, type, tpl, shortAt(Math.max(0, o.x), o.y), swapRng),
				scenery: c => {
					const x = c % riverW, y = (c / riverW) | 0, s = require('../biome/decor').singleTemplate(shortAt(x, y), swapRng);
					return s && s.tpl.mask && s.tpl.mask.length === 1 && s.tpl.mask[0].length === 1
						? { instanceName: `${s.type}_${x}_${y}_${li}`, l: li, x, y, type: s.type, subtype: s.subtype || 'object', template: { animation: s.tpl.animation, editorAnimation: '', mask: s.tpl.mask, ...(s.tpl.visitableFrom ? { visitableFrom: s.tpl.visitableFrom } : {}) } } : null;
				} });
			objects.push(...add);
			if (plans[li] && plans[li].objects && plans[li].objects !== objects) plans[li].objects.push(...add);
		};
		// a mountain or a lake that hangs over cave rock or a shoreline is taken off at the end (sceneryEndFate), so no river starts or ends at one: 35 of 243 cave river ends on 20 Coldshadow 200 maps stopped at bare rock or open floor where
		// the piece had been, the engine's 0 of 172 (S679, the Checker's read of 0a189b2, 2026-12-22)
		const riverRng = riverSeed();
		// a river ends at the sea only where its delta fits (S060, K 2026-11-02: "streams incorrectly interfacing with the beach"; riverdelta.js), drawn from the player's own game and mods
		const sea = li === 0 && water ? water : null;
		if (sea && !deltaArt) {
			deltaArt = require('../parser/h3data').h3ObjectTemplates([roots.userDir, roots.installDir].filter(Boolean), 143, true, null, true);
			for (const o of assetIndex.objects.values()) if (o && o.type === 'riverDelta') for (const t of o.templates || []) if (t.raw && t.raw.animation && Array.isArray(t.raw.mask)) {
				const key = String(t.raw.animation).toLowerCase().replace(/\.def$/, ''); if (!deltaArt.has(key)) deltaArt.set(key, { animation: t.raw.animation, mask: t.raw.mask, visitableFrom: t.raw.visitableFrom }); }
		}
		const riverMouths = on => {
			const wheelAt = new Set((on.nodes || []).flat());
			return require('../biome/riverdelta').findMouths(riverW, riverH, { water: c => !!sea[c] && !on.forbid[c], ground: c => !sea[c] && !on.forbid[c] && !on.under[c] && !riverRoad[c] && !wheelAt.has(c) && !(openMask && !openMask[c]),
				kind: c => assetIndex.riverDelta.get(riverOf(shortAt(c % riverW, (c / riverW) | 0))) || null, has: n => deltaArt.has(n), rng: xorshift((params.seed || 1) + 6007) });
		};
		const laidRivers = params.rivers === false ? { cells: new Set(), swapped: [] }
			: riversForWheels(riverW, riverH, riverSeed, params.riverShare !== undefined ? params.riverShare : 0.018, () => { const on = riverGround(objects.filter(o => !sceneryEndFate(o, li)), li, riverW, riverH, riverRoad); return sea ? { ...on, mouths: riverMouths(on) } : on; },
				{ water: li === 0 ? water : null, open: openMask || null, road: riverRoad, drawnLength: !zonePlan }, swapWheel);
		if (sea) {
			const took = laidRivers.cells.mouths || [];
			for (const m of took) { const t = deltaArt.get(m.art); objects.push({ instanceName: `riverDelta_${m.x}_${m.y}_${li}`, l: li, x: m.x, y: m.y, type: 'riverDelta', subtype: 'object', template: { animation: t.animation, editorAnimation: '', mask: t.mask, ...(t.visitableFrom ? { visitableFrom: t.visitableFrom } : {}) } }); }
			console.error(`[gen] level ${li}: rivers that reach the sea ${took.length}, each at a delta, of ${laidRivers.places === undefined ? '?' : laidRivers.places} place(s) one fits`);
		}
		let riverCells = laidRivers.cells;
		if (laidRivers.swapped.length) console.error(`[gen] level ${li}: ${laidRivers.swapped.length} water wheel(s) no river can reach off the roads made a garden or a windmill: ${laidRivers.swapped.join(' ')}`);
		// a river through solid rock is not a river. Underground, keep the
		// water inside the carved chambers and tunnels.
		if (openMask)
			riverCells = new Set([...riverCells].filter(c => openMask[c]));
		// a river runs into the water and stops there
		if (water)
			riverCells = new Set([...riverCells].filter(c => !water[c]));
		const riverArt = solveRiverTiles(riverCells, lv.width, lv.height, riverRng);
		if (li === 0) { surfaceRiver = riverArt; if (!roadCode) undrawnRoad = roadArt; }
		if (riverCells.size)
			console.error(`[gen] level ${li}: ${riverCells.size} river tiles `
				+ `(${(riverCells.size / (lv.width * lv.height) * 100).toFixed(1)}%)`);

		const rows = [];
		for (let y = 0; y < lv.height; y++) {
			const row = [];
			for (let x = 0; x < lv.width; x++) {
				const cell = y * lv.width + x;
				let code = `${shortAt(x, y)}${art.views[cell]}${FLIP_CODES[art.flips[cell]]}`;
				const r = roadArt.get(cell);
				if (r && roadCode) code += `${roadCode}${r.dir}${FLIP_CODES[r.flip]}`;
				const w = riverArt.get(cell);
				const wCode = w && riverOf(shortAt(x, y));
				if (wCode) code += `${wCode}${w.dir}${FLIP_CODES[w.flip]}`;
				row.push(code);
			}
			rows.push(row);
		}
		tilesByLevel[lv.name] = rows;
	}

	// The faction allow-list is content too: a modded faction a player can
	// roll at game start needs its mod present on load, so declare its scope.
	if (useMods)
		for (const f of allFactions) {
			const scope = String(f).split(':')[0];
			if (scope && scope !== 'core') usedMods.add(scope);
		}
	// the mod of a mine art taken from its template is declared too, or the game cannot draw it (S059)
	if (useMods) for (const o of objects) if (o && o.type === 'mine' && o.template) { const m = require('../biome/economy').mineArtMod(o.template.animation); if (m) usedMods.add(m); }
	const declaredMods = useMods
		? ordered.filter(m => usedMods.has(m.__id)) : [];
	if (useMods)
		console.error(`[gen] declaring ${declaredMods.length} mod(s) the map `
			+ `actually uses: ${declaredMods.map(m => m.__id).join(', ') || 'none'}`);

	// The allow-lists the engine's own generator writes (CMapGenerator.cpp:
	// 483-499): everything allowed by default, less what CMap::banWaterContent
	// takes off a map without water (spells, artifacts, secondary skills and
	// heroes marked onlyOnWaterMap), less the template's banned lists, plus its
	// enabled ones. Ours named no lists until 2026-09-26, so the loader allowed
	// all of it: on a map with no sea a mage guild could offer Summon Boat,
	// Scuttle Boat or Water Walk, which no land map in the corpus does. The
	// engine decides water by the map's water setting, ours by the tiles, with
	// the rule the engine applies to H3M maps (CMap::calculateWaterContent: at
	// least 1% of all tiles). Written as {noneOf, allOf}: the loader starts from
	// its own default list, takes the first off and adds the second
	// (JsonDeserializer::serializeLIC). A map without mods names only core's.
	let waterTiles = 0, allTiles = 0;
	for (const rows of Object.values(tilesByLevel))
		for (const row of rows)
			for (const code of row) {
				allTiles++;
				const t = assetIndex.terrains.get(code.slice(0, 2));
				if (t && (t.types || []).includes('WATER')) waterTiles++;
			}
	const waterMap = waterTiles >= Math.floor(allTiles / 100);
	const listTpl = params.template ? loadFitTemplate().raw : null;
	const allowLists = {}, bannedCounts = [];
	const bareId = id => String(id).replace(/^core:/, '');
	for (const [field, kind, tplKey] of [['allowedSpells', 'spells', 'Spells'],
		['allowedArtifacts', 'artifacts', 'Artifacts'], ['allowedAbilities', 'skills', 'Skills'],
		['allowedHeroes', 'heroes', 'Heroes']]) {
		const enabled = (listTpl && listTpl[`enabled${tplKey}`]) || [];
		const on = new Set(enabled.map(bareId));
		const none = waterMap ? [] : [...(assetIndex[kind] || [])]
			.filter(([id, v]) => v.waterOnly && (useMods || id.startsWith('core:'))).map(([id]) => id);
		none.push(...((listTpl && listTpl[`banned${tplKey}`]) || []));
		const noneOf = [...new Set(none)].filter(id => !on.has(bareId(id)));
		if (noneOf.length || enabled.length)
			allowLists[field] = { ...(noneOf.length ? { noneOf } : {}), ...(enabled.length ? { allOf: [...enabled] } : {}) };
		bannedCounts.push(`${kind} ${noneOf.length}`);
	}
	console.error(`[gen] allow-lists: ${waterMap ? 'a water map' : 'no water'} (${waterTiles} of ${allTiles} tiles), `
		+ `banned ${bannedCounts.join(', ')}`);

	// The export's own road passes (the corner steps, the rim step, the gap close) take scenery off through clearScenery, which leaves
	// plans[li].objects a new array, so the list gathered above still held the pieces taken off and they were written with the road under
	// them (road under a blocker: 7 of 78 grid maps with roads on d191f28, 11 with the rim step; pw_044 (1,24) under a dead vegetation
	// whose tiles the rim step had cleared). The list written follows the plans: a gathered piece the plans no longer hold goes, and an
	// object the export's passes added is written. A piece taken off the list on purpose before (the top and left edge pass) was gathered and
	// stays off. VMAPGEN_EXPORT_SYNC=0 off.
	// both ends of every monolith pair alike once more (plan.js evenMonolithPairs): the export's road passes above clear scenery and reopened ends
	// that planMap's last pass left even (the Opus Reviewer on aa1fe0b, pw_036: monolith4 (38,34) two free ways in the written map, none at the
	// end of planMap). It runs on a blocked grid made from the objects as they stand, rock and water. VMAPGEN_PAIR_EVEN_EXPORT=0 off.
	if (process.env.VMAPGEN_PAIR_EVEN !== '0' && process.env.VMAPGEN_PAIR_EVEN_EXPORT !== '0') {
		const Wm = params.mapW, Hm = params.mapH, blk = new Uint8Array(plans.length * Wm * Hm);
		plans.forEach((pl, li) => {
			const b = li * Wm * Hm;
			for (let c = 0; c < Wm * Hm; c++) if ((pl.openMask && !pl.openMask[c]) || (pl.p && pl.p.water && pl.p.water[c])) blk[b + c] = OCCUPIED;
			for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask)
				for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) blk[b + y * Wm + x] |= OCCUPIED;
		});
		// every guarded monolith and gate end's guard on its exit spot, the tile straight below (plan.js guardsOnExits; K, 2026-10-24), before the
		// pair pass copies a guard to a free end and once more after it
		const onExit = (tag, side = false) => {
			const q = guardsOnExits(plans, Wm, Hm, blk, { side });
			if (q.ends) console.error(`[gen] guards on the exit spot ${tag}: ends ${q.ends}, guarded ${q.guarded}, already below ${q.below}, moved below ${q.moved}, copied below ${q.copied}, pair ends given their partner's guard ${q.paired} (scenery taken off ${q.cleared}, piles moved ${q.piles}, of them swapped with the guard ${q.swapped}), posted guards lost and put back ${q.reposted || 0}, free ${q.free}, left ${JSON.stringify(q.left)}${q.aside || q.gave || q.crowded ? `, stacks beside one ${q.aside || 0} stepped aside, ${q.gave || 0} no longer needed, ${q.crowded || 0} left` : ''}`);
		};
		onExit('before the pair pass');
		const r = evenMonolithPairs(plans, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x9a1e) >>> 0));
		if (r.sealed || r.guarded || r.opened || r.left) console.error(`[gen] monolith pairs with one end sealed, after the export's passes: ${r.sealed} sealed at the other end too, ${r.guarded} guarded at the other end, ${r.opened} opened at both, ${r.left} left`);
		onExit('after the pair pass', true);
		params.linkEnds = linkEndsDump(plans);
		// one way on and off each end, its one guard on it (plan.js oneExitEnds; K, 2026-10-23). Off since 2026-10-24; VMAPGEN_ONE_EXIT=1 runs it.
		if (process.env.VMAPGEN_ONE_EXIT === '1') {
			const q = oneExitEnds(plans, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x1e41) >>> 0), { pairs: true });
			if (q.ends) console.error(`[gen] monolith ends: ${q.ends}, ways in closed ${q.sealed}, second stacks taken off ${q.removed}, stacks moved onto the way in ${q.moved}, ends left with a second way ${q.left}, free ends given their partner's guard ${q.paired || 0} (${q.pairLeft || 0} could not)`);
			// both ends alike once more: an end whose road way in could not close beside a partner closed all round (cabce26, pw_042 hotaMonolithsPink)
			const r2 = evenMonolithPairs(plans, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x9a1f) >>> 0));
			if (r2.sealed || r2.guarded || r2.opened || r2.left) console.error(`[gen] monolith pairs with one end sealed, after the one-exit pass: ${r2.sealed} sealed at the other end too, ${r2.guarded || 0} guarded at the other end, ${r2.opened} opened at both, ${r2.left} left`);
		}
	}
	// the zone floor on the finished ground (plan.js zoneFloorLate): a zone the late passes and the rock turned to floor above made 50 tiles
	// or more holds a pile a 100 of them; the sync below writes them
	for (let li = 0; li < plans.length; li++) {
		const k = zoneFloorLate(plans, li, params.mapW, params.mapH);
		if (k) console.error(`[gen] level ${li}: ${k} pile(s) on zones the late passes left under the empty-zone or placed-loot floor`);
	}
	// Where a piece or a building the last passes took off, or scenery a road's step took the place of, had closed a line between two lands, a piece of one tile stands in its place (linefill.js). A building near another of its kind
	// had closed it on 144x144 for three, seed of p3_144L1_s3: the start (108,35) stepped into the next land past where it stood (2026-12-25)
	const closeLines = () => {
		if (!takenOff.length && !plans.some(p => (p.freed || []).length)) return; const here = require('../biome/linefill').standing(objects, plans, gathered);
		for (let li = 0; li < levels.length; li++) {
			const pl = plans[li] || {}, Wl = levels[li].width, Hl = levels[li].height, rows = tilesByLevel[levels[li].name], wet = pl.p && (pl.p.waterMask || pl.p.water), om = pl.openMask; if (!pl.zone || !rows) continue;
			const cellsOf = o => blockingCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < Wl && y < Hl).map(([x, y]) => y * Wl + x), hard = new Uint8Array(Wl * Hl), tiles = new Set();
			for (const o of here) if ((o.l || 0) === li && o.template && o.template.mask && (!REMOVABLE_TYPES.has(o.type) || oneSided(o))) { for (const c of cellsOf(o)) hard[c] = 1; }
			// not on a road, nor where something has come to stand since
			const on = new Uint8Array(Wl * Hl); for (const o of here) if ((o.l || 0) === li && o.template && o.template.mask) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (x >= 0 && y >= 0 && x < Wl && y < Hl) on[y * Wl + x] = 1;
			const add = c => { if (!on[c] && !(pl.roadCells && pl.roadCells.has(c))) tiles.add(c); };
			for (const o of takenOff) if ((o.l || 0) === li && o.template && o.template.mask) { for (const c of cellsOf(o)) add(c); for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wl && y < Hl) add(y * Wl + x); }
			for (const [x, y] of pl.freed || []) if (x >= 0 && y >= 0 && x < Wl && y < Hl) add(y * Wl + x);
			const floor = c => (!om || !!om[c]) && !(li === 0 && wet && wet[c]), list = require('../biome/linefill').reopened({ W: Wl, H: Hl, tiles, walks: c => floor(c) && !hard[c], zone: pl.zone }); if (!list.length) continue;
			// a step stays open where closing it would keep a hero from something he comes to
			const ways = require('../biome/heroways').heroWays({ W: Wl, H: Hl, C: require('../biome/content'), objects: here.filter(o => (o.l || 0) === li), ground: floor, water: li === 0 && wet ? c => !!wet[c] : null }), shut = [];
			const { singleTemplate } = require('../biome/decor'), rng = require('../wfc/solver').xorshift(((Number(params.seed) || 1) ^ (0x6c696e + li)) >>> 0 || 1); let laid = 0;
			for (const c of list) for (let k = 0; k < 24 && !(k === 0 && ways.loses([...shut, c], 12)); k++) {
				const code = rows[(c / Wl) | 0][c % Wl].slice(0, 2), t = singleTemplate(k < 16 ? code : li ? 'sb' : 'gr', rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) continue;
				const x = c % Wl - at[0][0], y = ((c / Wl) | 0) - at[0][1], o = { instanceName: `${t.type}_${x}_${y}_${li}l`, l: li, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } };
				if (x < 0 || y < 0 || x >= Wl || y >= Hl || sceneryEndFate(o, li)) continue; objects.push(o); if (pl.objects) pl.objects.push(o); shut.push(c); laid++; break;
			}
			console.error(`[gen] level ${li}: lines between two lands that something taken off at the end had closed: ${list.length} tile(s), ${laid} closed again with a piece of one tile`);
		}
	};
	// first the lines whose road is gone again are closed, then a stack is posted where the road stayed: no line gets both
	closeLines();
	// a guard where the last road passes took the wall between two zones (biome/breachguard.js, S048). VMAPGEN_BREACH_GUARD=0 leaves it open
	// Before the takes are evened: posted after it, one shut a third of a start's walk, and the start came out at 0.63 of the richest (Classic 144x144 three players, S754C, 2026-12-24)
	if (process.env.VMAPGEN_BREACH_GUARD !== '0')
		plans.forEach((pl, li) => {
			if (!pl.roadBreaches || !pl.roadBreaches.length || !pl.zone || Number((pl.p || {}).guardBottlenecks) === 0) return;
			const free = new Set((pl.openings || []).filter(o => o.kind !== 'portal' && !o.guarded).map(o => Math.min(o.a, o.b) + '-' + Math.max(o.a, o.b)));
			const r = require('../biome/breachguard').guardBreaches({ W: params.mapW, H: params.mapH, l: li, objects: require('../biome/linefill').standing(objects, plans, gathered).filter(o => (o.l || 0) === li),   // without what the road passes cleared, with what the late passes put in the plans alone
				zone: pl.zone,
				closed: c => !!((pl.p && pl.p.water && pl.p.water[c]) || (pl.openMask && !pl.openMask[c])), breaches: pl.roadBreaches, free,
				cellsOf: o => ({ block: blockingCells(o.template, o.x, o.y), visit: visitableCells(o.template, o.x, o.y) }) });
			for (const o of r.posted) { objects.push(o); if (pl.objects) pl.objects.push(o); }
			if (r.posted.length || r.open) console.error(`[gen] level ${li}: walls between zones the last road steps took: ${pl.roadBreaches.length}, ${r.posted.length} guard(s) posted`
				+ `${r.posted.length ? ' ' + r.posted.map(o => `(${o.x},${o.y})`).join(' ') : ''}, ${r.open} left open`);
		});
	// What each start takes with no fight, evened once more on the finished objects (S048, K's even-starts spec of 2026-10-12): planMap's
	// pass runs before the export's start-town road repair and the declip pass, and the repair clears scenery along its road (seed 5 of
	// Coldshadow's 36x36 two players: 12 pieces, each start's walk 33 tiles longer, one start then reaches a 30,000 Relic that a stack
	// stands diagonal to), so a start the pass had evened came out at 0.43. The same rule as planMap's, on a grid made from the objects as
	// they stand; what it adds reaches the written list through the sync below. VMAPGEN_EVEN_TAKES=0 skips it, VMAPGEN_EVEN_TAKES_LATE=0 only this run.
	if (process.env.VMAPGEN_EVEN_TAKES !== '0' && process.env.VMAPGEN_EVEN_TAKES_LATE !== '0' && plans.length && plans.some(pl => (pl.objects || []).some(o => o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner))) {
		// each level's objects as they will be written: the export's list, with what only it has, and what the late passes put in the plans, without the pieces the
		// export took off (they stay in the plans)
		const listed = new Set(objects);
		const Wm = params.mapW, Hm = params.mapH, blk = new Uint8Array(plans.length * Wm * Hm);
		const views = plans.map((pl, li) => ({ ...pl, objects: [...objects.filter(o => (o.l || 0) === li), ...(pl.objects || []).filter(o => (o.l || 0) === li && !listed.has(o) && !gathered.has(o))] }));
		const before = views.map(v => new Set(v.objects));
		views.forEach((v, li) => {
			const b = li * Wm * Hm;
			for (let c = 0; c < Wm * Hm; c++) if ((v.openMask && !v.openMask[c]) || (v.p && v.p.water && v.p.water[c])) blk[b + c] = OCCUPIED;
			for (const o of v.objects) if (o.template && o.template.mask) {
				footprintBlock(o.template, o.x, o.y, li, Wm, Hm, blk);
				markApproach(o.template, o.x, o.y, li, Wm, Hm, blk);
			}
		});
		const r = evenStartTakes(views, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x3e7b) >>> 0));
		// what it added and what it cleared, back into the plans (the sync below writes them) and, for a piece only the export's list had, off that list
		// a piece that went to another level (a chest from a start in the cave to one above) stays on the list: taken off here, the sync below read it as one the export had dropped, and it was lost (S754C, 2026-12-24)
		const still = new Set(views.flatMap(v => v.objects));
		plans.forEach((pl, li) => {
			const now = new Set(views[li].objects), gone = new Set([...before[li]].filter(o => !now.has(o)));
			if (gone.size) {
				pl.objects = pl.objects.filter(o => !gone.has(o));
				const left = objects.filter(o => !gone.has(o) || still.has(o)); objects.length = 0; objects.push(...left);
			}
			for (const o of views[li].objects) if (!before[li].has(o)) pl.objects.push(o);
		});
		if (r)console.error(`[gen] starts' take with no fight, after the export's passes: ${r}`);
	}
	// pickups moved out from under the stacks' pictures, last, on the objects as they stand (plan.js displacePickups; K, 2026-10-23: displace,
	// never layer). VMAPGEN_PICKUP_DISPLACE=0 off.
	if (process.env.VMAPGEN_PICKUP_DISPLACE !== '0') {
		// only what is written: a piece the export took off the list on purpose (the top and left edge pass) stays in the plans
		const listed = new Set(objects), keep = o => listed.has(o) || !gathered.has(o);
		const Wm = params.mapW, Hm = params.mapH, blk = new Uint8Array(plans.length * Wm * Hm);
		plans.forEach((pl, li) => {
			const b = li * Wm * Hm;
			for (let c = 0; c < Wm * Hm; c++) if ((pl.openMask && !pl.openMask[c]) || (pl.p && pl.p.water && pl.p.water[c])) blk[b + c] = OCCUPIED;
			for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && keep(o))
				for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) blk[b + y * Wm + x] |= OCCUPIED;
		});
		const q = displacePickups(plans, Wm, Hm, blk, { keep });
		plans.forEach((pl, li) => {
			const water = pl.p && pl.p.water; if (!water || li !== 0) return;
			const r = require('../biome/shores').openLandings({ W: Wm, H: Hm, C: require('../biome/content'), objects: (pl.objects || []).filter(o => (o.l || 0) === li && keep(o)), water: c => !!water[c],
				ground: c => pl.zone[c] >= 0 && !water[c] && (!pl.openMask || !!pl.openMask[c]), held: c => !!(pl.roadCells && pl.roadCells.has(c)) });
			if (r.moved || r.left) console.error(`[gen] pickups on the only tile a boat can land on: ${r.moved} moved inland, ${r.left} left`);
		});
		if (q.seen) console.error(`[gen] pickups under a stack's picture: ${q.seen}, moved clear ${q.moved} (${q.stacks || 0} by the stack stepping), left ${q.left}`);
	}
	if (process.env.VMAPGEN_EXPORT_SYNC !== '0') {
		const now = new Set(plans.flatMap(p => p.objects || []));
		const kept = objects.filter(o => !gathered.has(o) || now.has(o));
		const have = new Set(kept);
		const added = [...now].filter(o => !have.has(o) && !gathered.has(o));
		const gone = objects.length - kept.length;
		objects.length = 0; objects.push(...kept, ...added);
		if (gone || added.length) console.error(`[gen] objects the export's passes took off or added, written as they stand: ${gone} off, ${added.length} added`);
	}
	// Guards at portals Off: nothing stands in front of a portal end, whatever placed it, also after the late passes that move a pile with its guard (portalends.js; the old red of
	// test/portal-guards.test.js on Coldshadow 72x72 seed 2). VMAPGEN_PORTAL_LATE=0 skips it.
	if (Number((params.biomes || {}).guardPortals) === 0 && process.env.VMAPGEN_PORTAL_LATE !== '0') {
		const drop = require('../biome/portalends').monstersInPortalZone(objects, params.mapW, params.mapH, { blockingCells, visitableCells, allowedDirs });
		if (drop.size) {
			const keep = objects.filter(o => !drop.has(o)); objects.length = 0; objects.push(...keep);
			for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => !drop.has(o)); pl.objects.length = 0; pl.objects.push(...k2); }
			console.error(`[gen] guards at portals Off: ${drop.size} monster(s) beside a portal end taken away after the late passes`);
		}
	}
	// The same building twice in sight of itself (K, 2026-11-02, items 8 and 12), after placement so nothing else moves (the lead, 11-03: done
	// at placement it moved about 2,500 objects): a building that shows tiles when visited (the object data's revealTiles radius: the
	// observatory's 20, a mod's own) or a bonus building (economy.js BONUS_POOL: Tree of Knowledge, schools, shrines...) that stands nearer
	// than its gap (its sight radius, at least VMAPGEN_SAME_TYPE_GAP, 10) to an earlier one of its type on the level is taken off. The
	// engine's 98 maps: 0 of 875 observatory pairs and 0 of 20 Tree of Knowledge pairs within 5 tiles. VMAPGEN_SAME_TYPE_GAP=0 off.
	const gaps = [...((plans[0] && plans[0].freed) || [])];   // the tiles they stood on, for an open field (below), and those of scenery a road's step took the place of (above)
	{
		const GAP = process.env.VMAPGEN_SAME_TYPE_GAP !== undefined ? Number(process.env.VMAPGEN_SAME_TYPE_GAP) : 10;
		if (GAP > 0) {
			const sight = new Map(); for (const o of assetIndex.objects.values()) if (o && o.sight && o.type) { const sk = String(o.type) + '|' + String(o.subtype || o.type); sight.set(sk, Math.max(sight.get(sk) || 0, o.sight)); }
			// buildings only: never a pickup, a one-time loot site or a bank (the Reviewer, 11-03)
			const NEVER = /^(corpse|wagon|warriorTomb|leanTo|campfire|treasureChest|resource|randomResource|artifact|randomArtifact|spellScroll|pandoraBox|seaChest|flotsam|shipwreck|derelictShip|creatureBank|dragonUtopia|crypt|prison)/;
			const bonus = new Set(require('../biome/economy').BONUS_POOL.map(b => b.type).filter(t => !NEVER.test(t)));
			const kept = new Map(), off = new Set(), offBy = {};
			for (const o of objects) {
				const t = String(o.type || ''), st = t + '|' + String(o.subtype || t), sub = sight.get(st) || (o.subtype === 'object' ? sight.get(t + '|' + t) : 0) || 0;
				if ((!sub && !bonus.has(t)) || NEVER.test(t)) continue;
				const gap = Math.max(GAP, sub), k = st + '|' + (o.l || 0);
				const had = kept.get(k) || [];
				if (had.some(p => Math.max(Math.abs(p.x - o.x), Math.abs(p.y - o.y)) < gap)) { off.add(o); offBy[t] = (offBy[t] || 0) + 1; continue; }
				had.push(o); kept.set(k, had);
			}
			if (off.size) {
				for (const o of off) takenOff.push(o);
				for (const o of off) if ((o.l || 0) === 0 && o.template && o.template.mask) gaps.push(...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y));
				const keep = objects.filter(o => !off.has(o)); objects.length = 0; objects.push(...keep);
				for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => !off.has(o)); pl.objects.length = 0; pl.objects.push(...k2); }
				console.error(`[gen] the same building within its gap of another taken off: ${off.size} (${Object.entries(offBy).map(([t, n]) => t + ' ' + n).join(', ')})`);
			}
		}
	}
	// A harbour boat takes the boat its nearest town's faction builds (factions/*.json "boat": a Cove town's boatCove), after
	// placement and only where the footprint is the same, so nothing moves (K 2026-11-03, item 19a). VMAPGEN_FACTION_BOATS=0 off.
	if (process.env.VMAPGEN_FACTION_BOATS !== '0') {
		const boatTpl = new Map();
		for (const [id, o] of assetIndex.objects) if (o.type === 'boat' && !o.overrides) { const t = placeables(o)[0]; if (t) boatTpl.set(String(o.subtype), { animation: String(t.raw.animation).replace(/.def$/i, ''), mask: t.raw.mask, visitableFrom: t.raw.visitableFrom, mod: id.split(':')[0] }); }
		const factionBoat = new Map(); for (const [id, f] of assetIndex.factions) if (f.boat) { factionBoat.set(id, f.boat); factionBoat.set(id.slice(id.lastIndexOf(':') + 1), f.boat); }
		const towns = objects.filter(o => /^(town|randomTown)$/.test(String(o.type)));
		let swapped = 0;
		for (const o of objects) {
			if (o.type !== 'boat' || !o.template) continue;
			let best = null, bd = Infinity;   // the nearest town: a boat stands in a townless zone (a town zone gets a shipyard), so it takes its nearest town's
			for (const t of towns) if ((t.l || 0) === (o.l || 0)) { const d = Math.max(Math.abs(t.x - o.x), Math.abs(t.y - o.y)); if (d < bd) { bd = d; best = t; } }
			// a player's town is written as a random town: its faction is the player's pinned one (an unpinned player's is rolled at game start)
			const pinned = best && (players || []).find(p => p.pinnedFaction && p.townPos && p.townPos.x === best.x && p.townPos.y === best.y && (p.townPos.l || 0) === (best.l || 0));
			const fac = best && (pinned ? pinned.pinnedFaction : (best.options && (best.options.faction || best.options.type)) || (best.subtype !== 'object' ? best.subtype : null));
			const want = fac && factionBoat.get(String(fac));
			const tpl = want && want !== o.subtype && boatTpl.get(want);
			if (!tpl || JSON.stringify(tpl.mask) !== JSON.stringify(o.template.mask)) continue;
			o.subtype = want; o.template = { ...o.template, animation: tpl.animation, visitableFrom: tpl.visitableFrom || o.template.visitableFrom };
			if (tpl.mod && tpl.mod !== 'core') o.mod = tpl.mod;
			swapped++;
		}
		if (swapped) console.error(`[gen] boats given their town's faction boat: ${swapped}`);
	}
	// every start walks to the middle without entering another start's zone, on the finished map (biome/startwalk.js; the Reviewer 11-03)
	if (process.env.VMAPGEN_LINK_DUMP) fs.writeFileSync(process.env.VMAPGEN_LINK_DUMP, JSON.stringify({ links: global.__linkDump || {}, retried: global.__wallRetriedCells || [] }));
	if (process.env.VMAPGEN_START_REACH !== '0' && plans[0] && !(plans[0].p && plans[0].p.zonePlan) && plans[0].zone) {
		const Wm = params.mapW, Hm = params.mapH, pl0 = plans[0];
		const here = objects.filter(o => (o.l || 0) === 0);
		const closed = c => !!((pl0.p && pl0.p.water && pl0.p.water[c]) || (pl0.openMask && !pl0.openMask[c]));
		// the generator's own player list: water moves a start inland there, and params.players keeps the old spot (the walk then found no town on Coastal and Lakes maps)
		const st = (players || []).map(p => p.townPos).filter(t => t && (t.l || 0) === 0);
		const r = require('../biome/startwalk').startWalk(Wm, Hm, here, pl0.zone, closed, st, o => ({ block: blockingCells(o.template, o.x, o.y), visit: visitableCells(o.template, o.x, o.y) }));
		if (r.removed) { const keep = objects.filter(o => !o.__startWalkDrop); objects.length = 0; objects.push(...keep); for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => !o.__startWalkDrop); pl.objects.length = 0; pl.objects.push(...k2); } }
		for (const o of r.posted || []) { objects.push(o); if (plans[0].objects) plans[0].objects.push(o); }
		if (r.fixed || r.left) console.error(`[gen] starts' walk to the middle (zone ${r.middle}): ${r.bySea || 0} by sea, ${r.fixed} given a way (${r.removed} scenery object(s) taken off, ${(r.posted || []).length} guard(s) posted where it enters another zone), ${r.left} with none`);
	}
	// Obelisks and Grail (K, 2026-11-03: "default to template's preference 'Template' but should be toggleable and changeable for any map"),
	// after placement so the rest of the map is the map Template gives: 0 Template, nothing changes; 2 Off, every obelisk taken off and the
	// map's grail object written with options.grailRadius -1, which DMB's engine (branch dmb-grail-off-1103) reads as no Grail; 1 On, a level
	// with no obelisk gets them at the engine's rate (its 98 maps: every template carries them, about one per 1,500 tiles), one per open
	// spot at least 12 tiles from the last, outside the starts' zones.
	{
		const mode = Math.round(Number(biomeParams.obelisks) || 0);
		if (mode === 2) {
			const n = objects.filter(o => o.type === 'obelisk').length;
			const keep = objects.filter(o => o.type !== 'obelisk'); objects.length = 0; objects.push(...keep);
			for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => o.type !== 'obelisk'); pl.objects.length = 0; pl.objects.push(...k2); }
			const gt = require('../parser/h3data').h3ObjectTemplates([roots.userDir, roots.installDir].filter(Boolean), 36).get(0) || { animation: 'AVZgrail', mask: ['VA'], visitableFrom: ['+++', '+-+', '+++'] };
			const gx = params.mapW - 1, gy = params.mapH - 1;
			// the map's own grail object (the generator writes one, options.radius 0) says no Grail; one is written when there is none
			const had = objects.filter(o => o.type === 'grail');
			for (const o of had) o.options = { ...(o.options || {}), radius: -1, grailRadius: -1 };
			if (!had.length) objects.push({ instanceName: `grail_${gx}_${gy}_0`, l: 0, x: gx, y: gy, type: 'grail', subtype: 'object', options: { radius: -1, grailRadius: -1 },
				template: { animation: gt.animation, editorAnimation: '', mask: gt.mask, visitableFrom: gt.visitableFrom } });
			console.error(`[gen] Obelisks and Grail Off: ${n} obelisk(s) taken off, the map says it has no Grail`);
		} else if (mode === 1) {
			for (let li = 0; li < plans.length; li++) {
				if (objects.some(o => o.type === 'obelisk' && (o.l || 0) === li)) continue;
				const Wm = params.mapW, Hm = params.mapH, pl = plans[li], N = Wm * Hm, taken = new Uint8Array(N);
				for (const o of objects) if ((o.l || 0) === li && o.template && o.template.mask) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (x >= 0 && y >= 0 && x < Wm && y < Hm) taken[y * Wm + x] = 1;
				const shut = c => taken[c] || (pl.p && pl.p.water && pl.p.water[c]) || (pl.openMask && !pl.openMask[c]);
				const startZ = new Set((params.players || []).map(p => p.townPos).filter(t => t && (t.l || 0) === li).map(t => pl.zone ? pl.zone[t.y * Wm + t.x] : -1));
				// an obelisk shuts no way, takes nothing's last way in and stands on no road, and a hero comes to it (heroways.js)
				const land = c => !(pl.p && pl.p.water && pl.p.water[c]) && !(pl.openMask && !pl.openMask[c]), roadAt = pl.roadCells || new Set(), content = require('../biome/content');
				const waysNow = () => require('../biome/heroways').heroWays({ W: Wm, H: Hm, objects: objects.filter(o => (o.l || 0) === li), ground: land, water: pl.p && pl.p.water && li === 0 ? c => !!pl.p.water[c] : null, C: content });
				let hero = waysNow();
				const want = Math.max(1, Math.round(N / 1500)), put = [];
				let h = ((params.seed || 1) ^ 0x0be115) >>> 0 || 1; const rnd = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
				for (let tries = 0; tries < want * 400 && put.length < want; tries++) {
					const x = 2 + ((rnd() * (Wm - 4)) | 0), y = 2 + ((rnd() * (Hm - 4)) | 0);
					if (pl.zone && startZ.has(pl.zone[y * Wm + x])) continue;
					if (put.some(p => Math.max(Math.abs(p[0] - x), Math.abs(p[1] - y)) < 12)) continue;
					const tpl = require('../biome/economy').obeliskTemplate(null);
					const cells = [...blockingCells(tpl, x, y), ...visitableCells(tpl, x, y)];
					if (cells.some(([u, v]) => u < 0 || v < 0 || u >= Wm || v >= Hm || shut(v * Wm + u))) continue;
					const [vx, vy] = visitableCells(tpl, x, y)[0] || [x, y];
					if (![[0, 1], [1, 1], [-1, 1]].some(([dx, dy]) => { const u = vx + dx, v = vy + dy; return u >= 0 && v >= 0 && u < Wm && v < Hm && !shut(v * Wm + u); })) continue;
					const body = [...new Set(cells.map(([u, v]) => v * Wm + u))];
					if (body.some(c => roadAt.has(c)) || hero.loses(body) || !content.allowedDirs(tpl).some(([dx, dy]) => { const u = vx + dx, v = vy + dy, c = v * Wm + u; return u >= 0 && v >= 0 && u < Wm && v < Hm && !body.includes(c) && hero.reached(c); })) continue;
					for (const [u, v] of cells) taken[v * Wm + u] = 1;
					objects.push({ instanceName: `obelisk_${x}_${y}_${li}`, l: li, x, y, type: 'obelisk', subtype: 'object', template: { animation: tpl.animation, editorAnimation: '', mask: tpl.mask, visitableFrom: tpl.visitableFrom } });
					put.push([x, y]); hero = waysNow();
				}
				if (put.length) console.error(`[gen] Obelisks and Grail On: level ${li} had none, ${put.length} placed`);
			}
		}
	}
	// Every object is written with the draw priority the engine gives its art. The engine writes zIndex 100 on a lake, a crater, a fissure, a
	// lava flow, a canyon or a frozen lake (OBJECTS.TXT column 8, or a mod template's own zIndex), and VCMI draws such an object under every
	// object without one (CMap::compareObjectBlitOrder). Written without it, the same art was drawn by row like a building, so a lake or a
	// crater one row below a pickup was drawn over it (the overlap scanner on K's maps, 2026-10-18; the engine's Coldshadow seed 1 carries it on
	// 447 objects, ours on none). The game's own rows go by the bare def name; a mod's art, written with its folder path, takes only its own
	// template's zIndex, as the engine writes a mod template without one at 0 (119 such templates in K's mods; the Opus Reviewer, pass 172).
	// VMAPGEN_ZINDEX=0 off.
	const drawPriorities = () => {
		if (process.env.VMAPGEN_ZINDEX === '0') return;
		const { h3PrintPriority } = require('../parser/h3data');
		const prio = h3PrintPriority([roots.userDir, roots.installDir].filter(Boolean));
		const animKey = a => String(a || '').replace(/\\/g, '/').toLowerCase();
		for (const [, obj] of assetIndex.objects) for (const t of obj.templates || [])
			if (t.raw && t.raw.zIndex && t.raw.animation) prio.set(animKey(t.raw.animation), t.raw.zIndex);
		let set = 0;
		for (const o of objects) {
			if (!o.template || !o.template.animation || o.template.zIndex) continue;
			const a = animKey(o.template.animation);
			const z = prio.get(a);
			if (z) { o.template.zIndex = z; set++; }
		}
		if (set) console.error(`[gen] objects written to be drawn under their neighbours, as the engine draws that art: ${set}`);
	};
	drawPriorities();
	// No scenery over rock or sea (K, 2026-11-12 and 13, S165: "subterranean lava decoration blockers are overlapping the edge of the terrain in some
	// places"; S192: "found a random waterfall in the water"). Measured on his Headquarters seed 376966728 by the factory's decor_cells.js
	// (TemplateFactory\census\measure-decor_cells-K376966728.md): 65 scenery cells on underground rock and 58 on water, against 0 and 0 on the engine's
	// six Headquarters maps. The last word on the ground is known only here, after the cave shaping and the shore passes, so a scenery piece (no
	// visiting side, no town, mine, gate, monolith or stack, no reef or kelp, which stand in the sea) that has a cell on rock underground, or cells
	// both on water and on land on the surface, is taken off. VMAPGEN_SCENERY_ON_GROUND=0 off.
	if (process.env.VMAPGEN_SCENERY_ON_GROUND !== '0') {
		let rockOff = 0, seaOff = 0;
		const gone = new Set();
		// the rule is sceneryEndFate above (a waterfall with any cell, or its anchor, on water goes whole: K's "random waterfall in the water")
		for (let li = 0; li < levels.length; li++)
			for (const o of objects) { const fate = sceneryEndFate(o, li); if (fate) { gone.add(o); if (fate === 'sea') seaOff++; else rockOff++; } }
		if (gone.size) {
			for (let i = objects.length - 1; i >= 0; i--) if (gone.has(objects[i])) objects.splice(i, 1);
			for (const pl of plans) if (pl.objects) for (let i = pl.objects.length - 1; i >= 0; i--) if (gone.has(pl.objects[i])) pl.objects.splice(i, 1);
			for (const o of gone) takenOff.push(o);
			console.error(`[gen] scenery over rock or sea taken off at the end: ${rockOff} over underground rock, ${seaOff} across a shoreline`);
		}
	}
	closeLines();   // and behind what the passes since have taken off
	// the open dear pieces' trade once more on every layout (a template's since 2026-12-24: 20 of 5,200 dear pieces of 77 maps could be taken over loot no stack guards, their open side a road or a way a hero needs), after the last passes that take something off or move a piece (the edge, the same building near its like, scenery over rock), each of which can take a pile's wall, and before
	// the huts choose an artifact (wholepiles.js tradeOpen, last; S110, S654)
	{
		const byName = new Map([...registry.values()].map(c => [String(c.name).toLowerCase(), c])), { stackWorth } = require('../biome/content');
		// a stack kept as a level (a map with no mods declared) is worth the creature picked for it, or its count of that level's middle creature
		const levelsOf = require('../biome/guardCreatures').levelStrengths(), count = m => m.options && m.options.amount, byId = id => id && [...registry.values()].find(c => c.id === id);
		const worth = m => stackWorth(byName.get(String(m.subtype).toLowerCase()) || byId(picked.get(m)), count(m))
			|| (count(m) > 0 && (levelsOf.get(Number((/^randomMonsterLevel(\d)$/.exec(m.type) || [])[1])) || {}).perCreature * count(m)) || 0, huts = objects.filter(o => o.type === 'seerHut');
		plans.forEach((pl, li) => {
			if (!pl.zone) return;
			const t = require('../biome/wholepiles').tradeOpen({ ...pl, huts, objects: objects.filter(o => (o.l || 0) === li) }, params.mapW, params.mapH, li, { last: true, worth });
			if (t.open) console.error(`[gen] level ${li}: dear pieces open at the end: ${t.open}, ${t.traded} traded places with a cheap piece under a guard strong enough, ${t.left} left open${t.names.length ? ': ' + t.names.join(', ') : ''}`);
		});
	}
	// keymaster pockets (S340): the free layout's closed areas shut by border guards, a tent elsewhere; after every pass that judges reach, so none opens one
	{
		const pockets = Math.round(Number((params.biomes || {}).keymasterPockets) || 0);
		if (pockets >= 1 && !params.template) {
			let ks = (((params.seed || 1) * 2654435761) ^ 0x6b65796d) >>> 0;
			const rk = () => { ks = (ks + 0x6D2B79F5) >>> 0; let t = ks; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const r = require('../biome/keymaster').addKeymasterPockets({ objects, plans, W: params.mapW, H: params.mapH, starts, rng: rk, count: pockets });
			if (r) console.error(`[gen] keymaster pockets: ${r}`);
		}
	}
	// what the scenery passes below keep free: of every stretch of shore one tile a boat lands on (shores.js lastLandings; openLandings above cleared it). Asked anew by each pass, the ones before it moved things
	const landings = () => {
		const Wm = params.mapW, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water; if (!wet) return new Set();
		return require('../biome/shores').lastLandings({ W: Wm, H: params.mapH, C: require('../biome/content'), objects: objects.filter(o => (o.l || 0) === 0), water: c => !!wet[c], ground: c => !wet[c] && !/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) });
	};
	// a town leans on scenery as the originals' towns do (S727, rule 5; townwoods.js): what is left of the apron kept clear round it, once everything stands. Classic's surface; scenery alone. A map with no scenery asked for keeps its aprons
	if (!zonePlan && Number((params.biomes || {}).decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name]) {
		const Wm = params.mapW, Hm = params.mapH, N = Wm * Hm, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, { singleTemplate } = require('../biome/decor'), T = require('../biome/townwoods');
		let ts = (Math.imul((Number(params.seed) || 1) ^ 0x727a5, 0x9e3779b1) >>> 0) || 1; const rng = () => { ts = (ts + 0x6D2B79F5) >>> 0; let t = ts; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const code = c => rows[(c / Wm) | 0][c % Wm], taken = new Uint8Array(N), ring = new Uint8Array(N), hold = new Uint8Array(N), scen = new Uint8Array(N), put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
		const round = (g, x, y) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(g, x + a, y + b); };
		for (let c = 0; c < N; c++) { if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = 1; if (/^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) round(hold, c % Wm, (c / Wm) | 0); }
		const towns = [], { isPlainScenery } = require('../biome/artpass');
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
			const cells = blockingCells(o.template, o.x, o.y), gate = visitableCells(o.template, o.x, o.y), stack = /^(monster|randomMonster)/.test(o.type), soft = stack || (REMOVABLE_TYPES.has(o.type) && !oneSided(o));
			for (const [x, y] of cells) put(soft ? hold : taken, x, y); if (isPlainScenery(o)) for (const [x, y] of cells) put(scen, x, y);
			for (const [x, y] of gate) { put(soft ? hold : taken, x, y); put(hold, x, y); if (stack) { round(hold, x, y); round(ring, x, y); } else if (!soft) for (const [a, b] of allowedDirs(o.template)) put(hold, x + a, y + b); }
			if (/^(town|randomTown)$/.test(o.type)) towns.push({ cells: cells.filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x), gate: gate.map(([x, y]) => y * Wm + x) });
		}
		for (const c of landings()) hold[c] = 1;
		const joined = open => cells => T.staysJoined({ W: Wm, H: Hm, open, cells }), walk = joined(c => !taken[c]), noFight = joined(c => !taken[c] && !ring[c]);
		const r = T.leanTowns({ W: Wm, H: Hm, towns, rng, open: c => !taken[c], scenery: c => !!scen[c], hold: c => !!hold[c], accepts: cells => walk(cells) && noFight(cells),
			lay: c => { const t = singleTemplate(code(c).slice(0, 2), rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return false;
				// a one-tile piece may block the tile beside its foot: the foot goes where the tile asked for is the one it blocks
				const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; if (x < 0 || y < 0 || x >= Wm || y >= Hm) return false; taken[c] = 1; scen[c] = 1; objects.push({ instanceName: `${t.type}_${x}_${y}_0`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; } });
		const sum = k => r.reduce((a, t) => a + t[k], 0); if (r.length) console.error(`[gen] towns against scenery: ${r.length} town(s), ${(100 * sum('before') / sum('ring')).toFixed(0)} to ${(100 * sum('after') / sum('ring')).toFixed(0)} percent of the tiles round them (drawn ${(100 * r.reduce((a, t) => a + t.want, 0) / r.length).toFixed(0)}; refused: ${sum('held')} held, ${sum('ways')} would cut a way, ${sum('piece')} no piece)`);
	}
	// on an open field a dwelling of level 4 or more is not entered past its stack (biome/dwellfront.js, S055); before the woods, which keep off the stacks' rings
	if (!zonePlan && params.biomes && params.biomes.openGround && params.biomes.openGround.field && Number(params.biomes.guardDwellings) !== 0 && levels[0] && tilesByLevel[levels[0].name] && plans[0] && plans[0].zone) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0], wet = pl.p && pl.p.water, code = c => rows[(c / Wm) | 0][c % Wm], isRoad = c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c);
		const { coverFronts } = require('../biome/dwellfront'), { stepsHeld, holdsFrom, watchedBy } = require('../biome/stepguard'), { staysJoined } = require('../biome/openfield'), { singleTemplate } = require('../biome/decor'), { xorshift } = require('../wfc/solver');
		const isStack = o => /^(monster|randomMonster)/.test(o.type), inb = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm, rng = xorshift(((Number(params.seed) || 1) ^ 0x55d4) >>> 0 || 1);
		const taken = new Uint8Array(Wm * Hm), loot = new Uint8Array(Wm * Hm), gate = new Uint8Array(Wm * Hm), stacks = [], dwellings = [], doors = []; for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = OCCUPIED;
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y);
			if (isStack(o)) { const [x, y] = v[0] || [o.x, o.y]; stacks.push({ o, x, y, dx: x - o.x, dy: y - o.y }); continue; }
			const own = blockingCells(o.template, o.x, o.y), g = REMOVABLE_TYPES.has(o.type) && !oneSided(o) ? loot : taken; for (const [x, y] of [...own, ...v]) if (inb(x, y)) g[y * Wm + x] = OCCUPIED;
			if (!v.length) continue; const front = v.flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * Wm + x), d = { front }; doors.push(d);
			if (/^(town|randomTown|monolith|subterraneanGate)/.test(o.type)) for (const c of front) gate[c] = 1;
			if (/^creatureGenerator/.test(o.type)) { d.level = dwellingLevels.get(`${o.type}|${o.subtype}`) || 0; if (d.level >= 4) dwellings.push(d); }
		}
		const shore = landings(), shim = { zone: pl.zone, p: pl.p, openings: pl.openings, openMask: pl.openMask, objects }, near = (c, x, y) => Math.max(Math.abs(c % Wm - x), Math.abs(((c / Wm) | 0) - y)) <= 1, ringOf = (x, y) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => [x + a, y + b])).filter(([u, v]) => inb(u, v)).map(([u, v]) => v * Wm + u);
		const walk = cells => staysJoined({ W: Wm, H: Hm, open: c => !taken[c], cells }), calm = but => c => !taken[c] && !stacks.some(q => q !== but && near(c, q.x, q.y)), name = o => `${o.type}_${o.x}_${o.y}_f`, open = c => !taken[c] && !loot[c];
		// the ground walked without a fight hangs together without these tiles, but for an empty corner of at most NOOK tiles, which is reached past the stack from now on
		const NOOK = 12, quiet = cells => {
			const free = calm(null), gone = new Set(cells); if (staysJoined({ W: Wm, H: Hm, open: free, cells })) return true;
			const rim = new Set(cells.flatMap(c => ringOf(c % Wm, (c / Wm) | 0)).filter(n => !gone.has(n) && free(n))), door = c => gate[c] || loot[c] || isRoad(c) || doors.some(d => d.front.includes(c)); let large = 0;
			while (rim.size) { const s0 = rim.values().next().value, seen = new Set([s0]), q = [s0]; let bad = false; for (let h = 0; h < q.length && q.length <= NOOK; h++) { if (door(q[h])) bad = true; for (const n of ringOf(q[h] % Wm, (q[h] / Wm) | 0)) if (!seen.has(n) && !gone.has(n) && free(n)) { seen.add(n); q.push(n); } }
				if (q.length > NOOK) { if (++large > 1) return false; const first = q.slice(); for (let h = 0; h < first.length && rim.size; h++) for (const n of ringOf(first[h] % Wm, (first[h] / Wm) | 0)) if (!gone.has(n) && free(n) && !seen.has(n)) { seen.add(n); first.push(n); } } else if (bad) return false;
				for (const n of [...rim]) if (seen.has(n)) rim.delete(n); }
			return true; };
		const kept = { road: 0, door: 0, way: 0, walk: 0 }, r = coverFronts({ W: Wm, H: Hm, dwellings, stacks, open, place: g => { g.o.x = g.x - g.dx; g.o.y = g.y - g.dy; g.o.instanceName = name(g.o); },
			// not on a road nor into its way, not at a town's gate, not where a boat has its one landing place, and no pickup under its picture (the tiles left of it and above)
			spot: (c, g) => { const x = c % Wm, y = (c / Wm) | 0; return x > 0 && y > 0 && !isRoad(c) && !shore.has(c) && !loot[c - 1] && !loot[c - Wm] && !loot[c - Wm - 1] && !ringOf(x, y).some(n => gate[n] || (isRoad(n) && !(g && near(n, g.x, g.y)))); },
			watched: g => watchedBy(shim, 0, g.o).map(t => t.map(([x, y]) => y * Wm + x)), holds: g => { const s = stepsHeld(shim, 0, Wm, Hm, taken, g.o); return (x, y) => holdsFrom(s, x, y, Wm); },
			joined: (g, x, y) => { const free = calm(g); return staysJoined({ W: Wm, H: Hm, open: free, cells: ringOf(x, y).filter(free) }); },
			// no road, no gate, and every building keeps a way in
			closes: cells => { const no = cells.some(c => isRoad(c) || gate[c]) ? 'road' : cells.some(c => shore.has(c)) ? 'way' : cells.some(c => doors.some(d => d.front.includes(c) && !d.front.some(q => open(q) && !cells.includes(q)))) ? 'door' : !walk(cells) ? 'way' : !quiet(cells) ? 'walk' : ''; if (no) kept[no]++; return !no; },
			close: c => { const t = singleTemplate(code(c).slice(0, 2), rng) || singleTemplate('gr', rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return false; const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; if (!inb(x, y)) return false;
				taken[c] = OCCUPIED; objects.push({ instanceName: `${t.type}_${x}_${y}_f`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; },
			post: (x, y, like) => { const o = { ...like.o, x: x - like.dx, y: y - like.dy }; delete o._joinGuard; if (o.options) o.options = { ...o.options }; o.instanceName = name(o); objects.push(o); return { o, x, y, dx: like.dx, dy: like.dy }; } });
		if (r.fronts) console.error(`[gen] Open Country: ${dwellings.length} dwelling(s) of level 4 and up, ${r.fronts} entered past the stack: ${r.closed} tile(s) closed with scenery (refused: ${kept.road} on a road or at a gate, ${kept.door} the last way in of a building, ${kept.way} the only way, ${kept.walk} the only way without a fight), ${r.moved} stack(s) moved, ${r.posted} set, ${r.left} front(s) left`);
	}
	// an open field's woods stand in clumps all over it (biome/openfield.js, S728): with no walls between the lands a fifth of its open ground was bare, on the originals of the type a twentieth
	if (!zonePlan && params.biomes && params.biomes.openGround && params.biomes.openGround.field && Number(params.biomes.decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name]) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, C = require('../biome/content'), { singleTemplate } = require('../biome/decor');
		let fs0 = (Math.imul((Number(params.seed) || 1) ^ 0x728c5, 0x9e3779b1) >>> 0) || 1; const rng = () => { fs0 = (fs0 + 0x6D2B79F5) >>> 0; let t = fs0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const blk = new Uint8Array(Wm * Hm), hold = new Uint8Array(Wm * Hm), taken = new Uint8Array(Wm * Hm), ring = new Uint8Array(Wm * Hm), calm = new Uint8Array(Wm * Hm), code = c => rows[(c / Wm) | 0][c % Wm], put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
		for (let c = 0; c < Wm * Hm; c++) { if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = 1; if (/^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) hold[c] = 1; }
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
			// a pickup and a stack leave their tile open once taken or beaten; without a fight a stack's ring is a wall
			const soft = (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || /^(monster|randomMonster)/.test(o.type), stack = /^(monster|randomMonster)/.test(o.type);
			for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(soft ? hold : taken, x, y);
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { put(soft ? hold : taken, vx, vy); put(hold, vx, vy); if (stack) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { put(hold, vx + a, vy + b); put(ring, vx + a, vy + b); } else if (!soft) for (const [a, b] of allowedDirs(o.template)) put(hold, vx + a, vy + b); }
		}
		const shore = landings(); for (const c of shore) hold[c] = 1;
		for (let c = 0; c < blk.length; c++) { if (taken[c]) blk[c] = OCCUPIED; if (taken[c] || ring[c]) calm[c] = OCCUPIED; }
		// the ways stay whole, with a fight and without one: the open tiles round a clump reach each other without it
		const joined = g => cells => require('../biome/openfield').staysJoined({ W: Wm, H: Hm, open: c => !g[c], cells }), walk = joined(blk), noFight = joined(calm);
		const piece = c => { const t = singleTemplate(code(c).slice(0, 2), rng) || singleTemplate('gr', rng); const at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return null;
			// a one-tile piece may block the tile beside its foot: the foot goes where the tile asked for is the one it blocks
			const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; return x >= 0 && y >= 0 && x < Wm && y < Hm ? { t, x, y } : null; };
		const lay = (c, look) => { const q = piece(c); if (!q) return false; if (look) return true; const { t, x, y } = q; taken[c] = 1; blk[c] = calm[c] = OCCUPIED; objects.push({ instanceName: `${t.type}_${x}_${y}_0`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; };
		// a building taken off for standing near another of its kind leaves its tiles open, and on a field it may have been what closed the line round a start's land (72x72, seeds 1327941889 and 1521678043: one start took two and a
		// half times what the others could): scenery stands there in its place
		{
			const on = new Set(); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) on.add(y * Wm + x);
			let n = 0; for (const [x, y] of gaps) { const c = y * Wm + x; if (x < 0 || y < 0 || x >= Wm || y >= Hm || taken[c] || on.has(c) || shore.has(c) || /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) continue; if (lay(c)) n++; }
			if (n) console.error(`[gen] Open Country: ${n} tile(s) of buildings taken off closed again with scenery`);
		}
		// stacks toward the originals of the type, 13.3 per 1,000 tiles: a clump closes the step where a guard between two lands stood, as far as the ways allow
		{
			const firm = new Uint8Array(Wm * Hm), prize = new Uint8Array(Wm * Hm), rings = new Uint8Array(Wm * Hm), isStack = o => /^(monster|randomMonster)/.test(o.type); let stacks = 0, land = 0; for (let c = 0; c < Wm * Hm; c++) { if (/^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c) || shore.has(c)) firm[c] = 1; if (!/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c])) land++; }
			for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { if (isStack(o)) { stacks++; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (vx + a >= 0 && vy + b >= 0 && vx + a < Wm && vy + b < Hm) rings[(vy + b) * Wm + vx + a]++; } else { put(firm, vx, vy); put(prize, vx, vy); if (!REMOVABLE_TYPES.has(o.type) || oneSided(o)) for (const [a, b] of allowedDirs(o.template)) { put(firm, vx + a, vy + b); put(prize, vx + a, vy + b); } } } }
			// the lands as a hero walks them with no fight: open tiles outside every ring that reach each other
			const lands = new Int32Array(Wm * Hm).fill(-1); let ln = 0; for (let s = 0; s < Wm * Hm; s++) { if (lands[s] >= 0 || calm[s]) continue; const q = [s]; lands[s] = ln; for (let h = 0; h < q.length; h++) { const x = q[h] % Wm, y = (q[h] / Wm) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * Wm + u; if (u >= 0 && v >= 0 && u < Wm && v < Hm && lands[n] < 0 && !calm[n]) { lands[n] = ln; q.push(n); } } } ln++; }
			const tile = o => { const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return v[1] * Wm + v[0]; }, joins = new Map(objects.filter(o => o._joinGuard && (o.l || 0) === 0 && o.template && o.template.mask).map(o => [tile(o), o]));
			const gone = require('../biome/openfield').guardsToWoods({ W: Wm, H: Hm, rng, guards: [...joins.keys()], most: Math.max(0, stacks - Math.round(0.0133 * land)), open: c => !taken[c], mine: c => !firm[c] && rings[c] === 1, other: c => rings[c] > 1, prize: c => !!prize[c],
				land: c => lands[c], join: (q, l) => { for (const c of q) lands[c] = l; }, accepts: walk, lay });
			for (const c of gone) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = c % Wm + a, v = ((c / Wm) | 0) + b, n = v * Wm + u; if (u >= 0 && v >= 0 && u < Wm && v < Hm) { rings[n]--; if (!rings[n] && !taken[n]) calm[n] = 0; } }
			const out = new Set(gone.map(c => joins.get(c))); if (out.size) { const keep = objects.filter(o => !out.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
			for (const c of gone) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = c % Wm + a, v = ((c / Wm) | 0) + b; if (u >= 0 && v >= 0 && u < Wm && v < Hm) hold[v * Wm + u] = firm[v * Wm + u] || rings[v * Wm + u] ? 1 : 0; }
			console.error(`[gen] Open Country: ${stacks} stacks, ${(1000 * stacks / land).toFixed(1)} per 1,000 tiles; ${out.size} of the ${joins.size} at the lines round the starts' lands gave way to scenery, ${(1000 * (stacks - out.size) / land).toFixed(1)} left (kept: ${gone.why.prize} beside a pile or a door, ${gone.why.opens} on an open way, ${gone.why.ways} the only way, ${gone.why.piece} no piece fits)`);
		}
		const r = require('../biome/openfield').scatterClumps({ W: Wm, H: Hm, rng, open: c => !taken[c], keep: c => !!hold[c], accepts: cells => walk(cells) && noFight(cells), want: require('../biome/openfield').drawBare(rng),
			lay });
		console.error(`[gen] Open Country: ${r.clumps} clump(s) of scenery (${r.large} large), ${r.tiles} tiles, stand in the open field; bare ground ${(100 * r.before).toFixed(0)} to ${(100 * r.after).toFixed(0)} percent of the open tiles`);
	}
	// Classic's scenery laid as hand-made maps lay it, on exactly the tiles it blocks already (S480, biome/artpass.js), after every pass that places or moves something, so nothing else on the
	// map changes. The surface only. VMAPGEN_ART_PASS=0 keeps the art as the cover left it.
	// And on a template whose settings name its original's scenery (`scenery`: each ground's shares of the kinds, and how many pictures lie on a tile; S730), with the base game's own pieces, as that map has them.
	const ownArt = zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.scenery;
	if ((!params.template || ownArt) && process.env.VMAPGEN_ART_PASS !== '0' && levels[0] && tilesByLevel[levels[0].name]) {
		const { layArt, drawStyle, styleOf, isPlainScenery } = require('../biome/artpass'), { artPix } = require('../biome/content');
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, t0 = Date.now();
		// one stream of its own, mixed well: neighbouring seeds draw apart
		let as = (Math.imul((Number(params.seed) || 1) ^ 0x480a7, 0x9e3779b1) >>> 0) || 1;
		const rng = () => { as = (as + 0x6D2B79F5) >>> 0; let t = as; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const code = c => rows[(c / Wm) | 0][c % Wm], dry = new Map(), isDry = s => { if (!dry.has(s)) { const t = assetIndex.terrains.get(s); dry.set(s, !/^(wt|wa|rc)/.test(s) && !(t && t.type && [].concat(t.type).some(q => /WATER|ROCK/i.test(q)))); } return dry.get(s); };
		const style = ownArt ? styleOf(ownArt) : drawStyle(rng, Number(params.artFeel) || 0);
		const r = layArt({ W: Wm, H: Hm, objects: objects.filter(o => (o.l || 0) === 0), style, rng, setsOf: setsOrPieces, pixels: artPix,
			ground: c => { const s = code(c).slice(0, 2); return isDry(s) && !(wet && wet[c]) ? s : null; },
			line: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), river: c => surfaceRiver.has(c),
			isScenery: isPlainScenery,
			// one field (S728): wider stands, mountains of 38 tiles at the median (22 with Classic's own; the originals of the type 42), woods of 20 (14); read on 12 maps over even draws
			...(ownArt ? { deal: null } : params.biomes && params.biomes.openGround && params.biomes.openGround.field ? { deal: { gap: 9, luck: 3, slow: 0.6, skirt: 0 } } : {}),
			blocks: o => blockingCells(o.template, o.x, o.y), visits: o => visitableCells(o.template, o.x, o.y),
			entry: (type, x, y, tpl, subtype) => ({ instanceName: `${type}_${x}_${y}_0`, l: 0, x, y, type, subtype, template: { animation: tpl.animation, editorAnimation: '', mask: tpl.mask } }) });
		const below = objects.filter(o => (o.l || 0) !== 0); objects.length = 0; objects.push(...r.objects, ...below);
		// two pieces may share a foot tile, and a name used twice stops the game from loading the map
		const names = new Set(); for (const o of objects) { let name = o.instanceName, k = 1; while (names.has(name)) name = `${o.instanceName}_${k++}`; names.add(name); o.instanceName = name; }
		// a mod whose scenery only this pass has laid is declared too
		if (useMods) for (const o of r.objects) { const m = o.template && terrainDecorMods.get(o.template.animation); if (m && !usedMods.has(m)) { usedMods.add(m); const mod = ordered.find(q => q.__id === m); if (mod) declaredMods.push(mod); } }
		drawPriorities();
		console.error(`[gen] scenery laid as ${style.from} lay it, ${(100 * style.wooded).toFixed(0)} in 100 from bare to wooded, pictures on a tree or mountain tile ${r.stats.layers.toFixed(2)} (drawn ${style.layers}): ${r.stats.before} -> ${r.stats.after} piece(s) on ${r.stats.tiles} tiles, ${r.stats.packed} of them over others, ${r.stats.kept} tile(s) with their old piece, ${r.stats.riverEnds} mountain(s) and lake(s) left at river ends, ${Date.now() - t0} ms`);
	}
	// the artifact a seer's hut asks for lies on the map (questArtifacts.js, S393), after every pass that moves, removes or shuts in an object; its own
	// random draws, so nothing else on the map changes. The asked artifacts leave the map's random draws, as the engine's do (banQuestArt)
	if (objects.some(o => o.type === 'seerHut')) {
		let qs = (((params.seed || 1) * 2246822519) ^ 0x71756573) >>> 0;
		const rq = () => { qs = (qs + 0x6D2B79F5) >>> 0; let t = qs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const data = [roots.userDir, roots.installDir], arts = h3ArtifactTemplates(data), lists = allowLists.allowedArtifacts || {};
		const pool = questPool(assetIndex.artifacts, h3ArtifactTraits(data), arts, { useMods, banned: lists.noneOf || [] });
		const q = placeQuestArtifacts({ objects, W: params.mapW, H: params.mapH, NL: plans.length, zones: plans.map(pl => pl.zone), rng: rq, pool,
			solid: (l, c) => !!((plans[l].openMask && !plans[l].openMask[c]) || (plans[l].p && plans[l].p.water && plans[l].p.water[c])) });
		giveArtifactsTheirArt(objects, assetIndex.artifacts, arts);
		const always = new Set((lists.allOf || []).map(bareId)), ban = q.asked.filter(id => !always.has(bareId(id)));
		if (ban.length) allowLists.allowedArtifacts = { ...lists, noneOf: [...new Set([...(lists.noneOf || []), ...ban])] };
		if (q.huts) console.error(`[gen] seer's huts: ${q.huts}, asked artifact put on the map ${q.replaced}, lying there already ${q.there}, asking for resources ${q.resources} (${pool.treasure.length} treasure and ${pool.minor.length} minor artifacts to ask for)`);
	}
	// every mod whose content lies on the map is named in its file, whatever pass put it there (modsUsed.js; S393)
	if (useMods) {
		const named = new Set(declaredMods.map(m => m.__id)), had = named.size, own = ownersOf(assetIndex, h3ArtTerrains([roots.userDir, roots.installDir]));
		for (const r of unnamed(own, named, objects)) if (!r.mods.some(m => named.has(m))) { const mod = ordered.find(m => r.mods.includes(m.__id)); if (mod) named.add(mod.__id); }
		if (named.size > had) {
			console.error(`[gen] mods named late, from the objects on the map: ${[...named].slice(had).join(', ')}`);
			declaredMods.length = 0; declaredMods.push(...ordered.filter(m => named.has(m.__id)));
		}
	}
	phase('ink');
	const header = makeHeader({
		width: params.mapW, height: params.mapH,
		players, levels,
		modIds: declaredMods,
		declareMods: params.declareMods === true,
		difficulty: params.difficulty || 'NORMAL',
		name: params.name || 'OmniGen',
		allFactions,
		teams: params.teams || null,
		allowed: allowLists,
	});

	// the planner's own marks on link ends and their guards (plan.js endGuardTag, endGuardPosted, endGuardSkip) stay out of the map file
	for (const o of objects) for (const k of ['_endGuard', '_guardPosted', '_guardDraw', '_guardSkip', '_linkRoad', '_joinGuard']) if (o && k in o) delete o[k];
	// The duplicate-name check above runs before the rock-corner pass, zoneFloorLate's new piles and the export's syncs, and every one
	// of them names objects by anchor: Coldshadow 144 two levels seed 1 (cold_h8's option line) wrote two rock_69_87_1 (a rock-corner
	// obstacle on an anchor another rock already had) and the engine refused the map ("Object instance name duplicated"; 0.3.23 and
	// 0.3.24). So the same rule runs once more on the objects as written: the later of two equal names gets _2, _3.
	{
		const seen = new Set();
		let late = 0;
		for (const o of objects) {
			if (!seen.has(o.instanceName)) { seen.add(o.instanceName); continue; }
			let n = 2, candidate;
			do { candidate = `${o.instanceName}_${n++}`; } while (seen.has(candidate));
			o.instanceName = candidate;
			seen.add(candidate);
			late++;
		}
		if (late) console.error(`[gen] ${late} duplicate instance name(s) made unique before the write`);
	}
	{	// counted on the map as written, after every pass that digs or drops (S189)
		const rowsOf = levels.map(lv => tilesByLevel[lv.name]);
		const r = stuckOneWayExits(objects, params.mapW, params.mapH, levels.length, (l, c) => /^(wt|rc)/.test(rowsOf[l][(c / params.mapW) | 0][c % params.mapW]));
		if (r.exits) console.error(`[gen] one-way exits on ground no start walks to (no boats counted): ${r.stuck.length} of ${r.exits}`
			+ (r.stuck.length ? `: ${r.stuck.map(o => `${o.x},${o.y} level ${o.l || 0}`).join('; ')}` : ''));
	}
	// S557 (K, 2026-11-27, on S037): the neutral towns a squeezed spare start zone yields come off last, after every draw the map makes, so only that zone differs
	{
		const gone = new Set(plans.flatMap(pl => pl.yielded || []));
		if (gone.size) { const names = new Set([...gone].map(o => o.instanceName)); for (let i = objects.length - 1; i >= 0; i--) if (gone.has(objects[i]) || names.has(objects[i].instanceName)) objects.splice(i, 1); }
	}
	const vmapBuf = serializeVmap({ header, tilesByLevel, objects });
	fs.mkdirSync(path.dirname(path.resolve(params.outFile)), { recursive: true });
	fs.writeFileSync(params.outFile, vmapBuf);
	// Optional zone sidecar for analysis tools: the zone partition and class
	// assignment never reach the .vmap, so value-vs-zone-distance metrics
	// (vmap_zonevalue.js) cannot compute them after the fact. Written only
	// when asked; the map file itself is unchanged.
	// written beside every map (VMAPGEN_ZONE_DUMP=0 turns it off), so tools/mapsight can compare a map from K's own game
	// zone by zone too
	if (process.env.VMAPGEN_ZONE_DUMP !== '0') {
		fs.writeFileSync(params.outFile + '.zones.json', JSON.stringify({
			// the command line this map was made with (the paths are K's own, the seed and every setting are in it) and the choices left to chance
			options: params.cliOptions || null, rolled: params.rolled || null,
			// the template, the base set and the levers that differ from it (generate-cli.js), for people and for the mapsight card
			settings: params.settingsLine || null,
			// every monolith and gate end: its visit tile, whether the generator posted a guard for it (its link's strength and the settings call
			// for one), and where that guard stands; an end with posted false is a link the generator left unguarded (K, 2026-10-24: it stays bare)
			linkEnds: params.linkEnds || null,
			levels: plans.map(pl => ({
				zone: Array.from(pl.zone),
				classes: Array.from(pl.classes),
				starts: (pl.playerStarts || []).map(s => ({ x: s.x, y: s.y })),
				// the template zone each local zone index stands for (tools/mapsight compares zone by zone with the
				// engine's map through these; null in the free layout)
				// the free layout writes the same fields (S211, the factory's measures tell a start zone from another by them): the zone's own
				// index, playerStart for a start's zone and treasure for the rest, and templateOwners, the player standing in each start zone
				templateIds: pl.zoneMeta && pl.zoneMeta.length ? pl.zoneMeta.map(m => (m && m.spec ? m.spec.id : null)) : Array.from(pl.classes, (c, i) => i),
				templateTypes: pl.zoneMeta && pl.zoneMeta.length ? pl.zoneMeta.map(m => (m && m.spec ? m.spec.type : null))
					: Array.from(pl.classes, c => (c === require('../biome/biomes').BIOME_CLASS.PLAYER ? 'playerStart' : 'treasure')),
				...(pl.zoneMeta && pl.zoneMeta.length ? {} : { templateOwners: Array.from(pl.classes, (c, i) => { const s = (pl.playerStarts || []).find(q => pl.zone[Math.round(q.y) * params.mapW + Math.round(q.x)] === i); return s ? (s.player ?? s.color ?? s.owner ?? null) : null; }) }),
			})),
		}));
	}
	return { outFile: params.outFile, L, stitchWidth, mods: ordered.length,
		tiles: tiles.length, objects: objects.length, levels: levels.length,
		biomes: plans.map(pl => pl.classes.length) };
}

module.exports = { generateMap, buildDictionary, buildAdjacency, solveChunked };
