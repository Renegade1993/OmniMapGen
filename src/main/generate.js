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
const { swapper, narrowWays, themePool, applyGuardTheme, concretizeGuards, rollPlaceholders, creatureRegistry, guardPool, themeDwellingPool,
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

	// largest object footprint drives the player in W = 2L + K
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
		// v34: objects record whether they have guards of their own (S829)
		.update('v35')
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
				namePayloads: j.namePayloads || null,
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
		namePayloads: index.namePayloads,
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
	console.error(`[gen] mods read: ${mods.size}`);   // S956: a tester's mods linked as junctions were skipped without a word
	const active = loadActivationState(roots.userDir);
	const ordered = resolveLoadOrder(mods, active);
	const assetIndex = cachedAssetIndex(
		roots.installDir ? path.join(roots.installDir, 'config') : null,
		ordered, params.noCache);
	stage('assetIndex');
	// a mod's ground takes the art of the core ground it is nearest (the player, 2026-11-02, item 22: the grass ore pit on plateau)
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
	// Which start zones the players get (src/rmg/startSpread.js; the player, 2026-10-03: players should spawn as far from each other as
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
					// kept the small size: the player's 36x36 two players, 2026-10-06, red 2 towns and blue 1)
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
	// the player (2026-09-27): starts underground by default, overridable by the player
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
	const undergroundChoice = require('./stockChoices').resolveUndergroundStarts((params.biomes || {}).mapPlan ? 0 : (params.biomes || {}).undergroundStarts, {   // a planned map has a country on the surface for every player (S951)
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
					// the least distance between two starts, and the mean (the player, 2026-10-03: players spawn as far apart as possible)
					let min = Infinity, sum = 0, k = 0;
					for (let a = 0; a < cells.length; a++) for (let b = a + 1; b < cells.length; b++) {
						const d = Math.hypot(cells[a].x - cells[b].x, cells[a].y - cells[b].y); min = Math.min(min, d); sum += d; k++;
					}
					return { cells, missing: r.missing, oi, min: k ? min : 0, mean: k ? sum / k : 0 };
				});
				// the fewest broken links wins, unless an option that breaks at most VMAPGEN_START_SLACK more (default 1) puts the starts
				// farther apart: a broken link is a portal pair, two starts side by side is what the player saw on most 2-player maps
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
			// (3 of 40 starts with no road out of their land; the player, S295)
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
		// else (the player, 2026-09-27: "MY FACTION IS PREDETERMINED").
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
	// the player's standing architectural rule, 2026-09-28: "Priority: 1. Template 2.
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
	const plan0 = (params.biomes || {}).mapPlan, zone0 = plan0 && Number(params.biomes.waterCoverage) > 0 ? require('../biome/mapplan').layPlan(plan0, params.mapW, params.mapH, null).zone : null, countryOf = zone0 ? k => Uint8Array.from(zone0, z => (z === k ? 1 : 0)) : null;   // a planned map's start stays in its own country (S951)
	const planWater = biomes => {
		// "Dragon islands" moved on a map without a template asks for islands without a start to put the dwellings on: four for Several small, one for One large (S811)
		const isles = params.template ? 0 : { 1: 4, 2: 1 }[Math.round(Number(biomes.dragonIslandLayout) || 0)] || 0;
		const plan = buildWaterPlan(params.mapW, params.mapH, isles ? { ...biomes, neutralIslesLeast: isles } : biomes,
			surfaceIdx.map((i, k) => ({ ...players[i].townPos, ...waterOrigins.get(players[i].color), ...(countryOf ? { within: countryOf(k) } : {}) }))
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
	// a planned map: round every castle whose town is settled its own ground (biome/homeground.js, S954); one the surface has not is dirt, as the engine has it. After the seas: the ground is dealt round the water that is there
	if (params.biomes && params.biomes.mapPlan) {
		const kin1 = require('../biome/terrainArt'), idOf = t => [...assetIndex.terrains].find(v => v[1] === t)[0], groundOf = f => { const own = nativeOf(f), bare = own && own.slice(own.lastIndexOf(':') + 1); if (!bare) return null; const all = [...assetIndex.terrains.values()].filter(t => String(t.identifier).slice(String(t.identifier).lastIndexOf(':') + 1) === bare), t = all.find(q => String(q.name).startsWith('core:')) || all[0]; if (!t) return null; if (!(t.allowedLayers || []).includes('surface')) return { ground: 'dirt' }; const id = idOf(t); return kin1.CORE[id] ? { ground: t.identifier } : { ground: kin1.CORE[kin1.kinOf(id)] || null, paint: id }; };
		const plan = params.biomes.mapPlan, r = require('../biome/homeground').homeGrounds(plan, params.mapW, params.mapH, players.filter((_, i) => i !== observerIndex).map((p, i) => ({ x: plan.starts[i] ? plan.starts[i][0] : p.townPos.x, y: plan.starts[i] ? plan.starts[i][1] : p.townPos.y, ...(p.chosenFaction ? groundOf(p.pinnedFaction) : null) })), waterPlan ? waterPlan.mask : undefined);
		if (r) console.error(`[gen] the plan's countries on the grounds of their towns: ${r.map((v, i) => (v ? `start ${i + 1} ${v[0]} ${v[1]} tiles` : `start ${i + 1} the plan's`)).join(', ')}; ${plan.say}`);
	}
	// the lakes of a planned map (biome/lakes.js, S893) are its water: the plan laid its starts round them, no boat or shipyard comes on them
	const planLakes = !waterPlan && params.biomes && params.biomes.mapPlan && params.biomes.mapPlan.lakes;
	if (planLakes) {
		const mask = new Uint8Array(params.mapW * params.mapH); for (const q of planLakes) for (const c of q.tiles) mask[c] = 1;
		waterPlan = { shape: 'lakes', coverage: mask.reduce((a, v) => a + v, 0) / mask.length, mask, starts: [], islands: false, hubCells: null }; params.biomes.waterAccess = 0;
		console.error(`[gen] the plan's lakes: ${planLakes.map(q => `${q.tiles.length} tiles at ${q.x},${q.y}`).join(', ')}`);
	}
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
		// VMAPGEN_WATER_AUDIT=FILE: every object (core and mods) with a template that allows water, and whether the water pass takes it (the player 11-03, item 19a)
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
		// (waterfill.js places them after a sea's other objects, on a stream of their own; the player 2026-11-03, item 19a)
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
		// a set of trees that is flowering bushes to the eye goes among the bushes, where the ground has other woods (pictures.js blossomShare; the player, S744: "SET IN THE RIGHT FEATURE CLUSTER/AMONG ITS OWN PEERS")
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
	// and no others (the player, 2026-09-30: "CASTLE UNIT GENERATION RIGHT NEXT TO CONFLUX"). Keyed "type|subtype".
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
		// every other dwelling the install knows too (a mod's, placed by a pass of its own): without its level a high one had no guard kept on its front (S055, S956)
		for (const [id, o] of assetIndex.objects) {
			const m = /^([^:]+):(creatureGenerator\w*)\.(.+)$/.exec(String(id));
			if (m && !dwellingLevels.has(`${m[2]}|${m[3]}`)) note({ id, type: m[2], subtype: m[3] }, m[1]);
		}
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
	// asked for (the player, 2026-09-27: "IT SHOULD ALWAYS ACCOMMODATE THE PLAYER'S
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
		zonePlan.templateSettings = require('../rmg/template').settingsFor(tpl.name, params.mapW, params.mapH);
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
	// 17 to 20, and their central hub): the player, 2026-10-03, "C. make it random variably between a centralized dragon island and
	// smaller ones". Each seed picks. Centralized: those zones, and the zone linked to three or more of them, are laid in a ring
	// round the map's centre (layoutAnchors, the layout's own pull toward a point) and make ONE island (the water treats them as
	// one zone). Otherwise each is an island of its own, as the rule gives. VMAPGEN_ISLAND_CLUSTER=1 or 0 forces a variant.
	let clusterAnchors = null, clusterPlan = null, clusterMask = null, isleAnchors = null;
	// the player, 2026-10-15 (the lead's order 09:33): "on island maps where there is room, we should have variation between 4 (or perhaps more on larger maps)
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
		// several small dragon islands sit in a ring round the map's centre (the player, 2026-10-06, "the coldshadow dwellings only spawn in the middle",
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
		// turn (the lead, 2026-10-15 09:58, after the player: "interested in balance though... the zones look to be offset from the center a lot": the four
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
		// judged on the try and not on the final map; the player's seed 2042393645 kept a zone at 37% land). VMAPGEN_LAYOUT_CHECK=0: one try, unchecked.
		const medLayout = !!(adoptMode && isleShape && isleShape.id === 'mediterranean' && process.env.VMAPGEN_LAYOUT_CHECK_MED !== '0');
		const layoutTries = (isleLayout || medLayout) && process.env.VMAPGEN_LAYOUT_CHECK !== '0' ? Number(process.env.VMAPGEN_LAYOUT_CHECK_TRIES || 8) : 1;
		const apart0 = dragonIslesApart, ring0 = dragonRing;
		let keptTry = null;
		// the map's own layout, drawn as planOnce draws it (same water, anchors and starts), and what is wrong with it: (a) a zone of 60 cells or
		// more under 40% land (the player, 2026-10-10); (b) the dragon zones of one large not in one piece, or a dragon zone of several small off the
		// middle ring or without land (the player, 2026-10-06, "the coldshadow dwellings only spawn in the middle"); (c) a start island under 200 tiles or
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
				// and the 40% land rule for every zone of the ring (the player, 2026-10-10), the dragon junctions apart: a layout drawn again for the starts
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
					// and no start on that island: a start whose zone joined it walked 45 and 38 tiles before a dragon zone's guards (the player's 144 six-player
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
			// the other zones shuffled round the pins and one treasure zone lost all its land (the player's 1583610596, 2026-10-14); so the dry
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
			// town on a point of its island facing the sea (the player's 1583610596, Archipelago, a start walking 6 tiles). VMAPGEN_ISLE_PIN_ALL=0: junctions only.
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
			// Never refused (the player, 2026-09-27): the map is made with the most water of the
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
			// layoutPreview: the lobby's preview shows the map that will be made, so its zones are balanced as the map's are (start-order, December 29th, 2026)
			layoutOnly: !!process.env.VMAPGEN_PLAN_ONLY, layoutPreview: !!process.env.VMAPGEN_PLAN_ONLY },
		terrainShortIds, tileIdsByShort, numTiles: tiles.length,
		// pileCommon: the engine's common treasure pool (src/rmg/piles.js), for
		// template zones' piles with VMAPGEN_TPL_PILE_MODEL=engine
		objectPools: { banks, dwellings, engineDwellings, dwellingFactions, coreBanks, chests, terrainNames, classicFeel: params.buildFeel, classicPosts: !!params.ownPosts,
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
	// Never refused (the player, 2026-09-27): an islands layout that leaves a start's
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
			// S035 (DMB Dev's lobby preview, the player's rows 35.1 and 35.3): the water tile by tile, one flat array of 0 and 1 per level, index y * w + x as the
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
	// token the fill wrote (artifactArt.js; the player's Helm of the Alabaster Unicorn)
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
	// the player, 2026-10-08 (top edge): a visited object is drawn up and to the left of its anchor over its whole mask; the placement test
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
	// Where a creature's figure may stand (guardCreatures.js figureTest; the player, 2026-11-02, item 25 "SEVERE FAILURE": a golem drawn in the water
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
	// (startFairness.js; the player, 2026-09-27: "get balance as good as we possibly can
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
	// what a road may be laid over: what a hero picks up, but never a prison (the player, 2026-10-31: "have a prison on the road ... unacceptable"; S781, rulecheck R17: four on 84 Classic maps, by the late road passes, which took it for a chest)
	const underRoad = type => REMOVABLE_TYPES.has(type) && type !== 'prison';
	// and what goes for the tile that joins a corner step, after the last thinning and after the ways round the walls alike: any scenery, a mod's too, on a line between two lands too (the player, 2026-10-22: a step at a corner only is a defect whatever the
	// layout; S781, rulecheck R3: the last pass still kept the scenery on a line, two of 84 Classic maps); the line is closed again behind it (clearNoted)
	const stepScenery = o => require('../biome/plan').diagIsDecor(o) || !!(o.template && o.template.mask && !o.template.visitableFrom && !o.template.mask.some(r2 => /[AT]/.test(r2)) && !/^(randomTown|town|mine|abandonedMine|subterraneanGate|monolith|monster|randomMonster)/.test(o.type));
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
	// a player's town is written as a stand-in three rows high and drawn as a castle of six: rivers and treasure keep from behind the castle as it is drawn, on every template and level (S829)
	// a river keeps off a start castle's front, three tiles to each side of the gate and four before it, and on a template whose settings say so (`ground.riverOff`) off all the ground that near the gate: on the scenario Golems Aplenty at most six
	// of 190 river tiles lie within six of a castle, ours ran round one under its gate like a moat (26 of 120, S829, the Opus Reviewer)
	const riverOff = li => {
		const far = Number((((zonePlan && zonePlan.templateSettings) || {}).ground || {}).riverOff) || 0, W = params.mapW, H = params.mapH, out = [];
		for (const o of objects) if ((o.l || 0) === li && o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner) { const v = visitableCells(o.template, o.x, o.y)[0]; if (!v) continue;
			for (let y = Math.max(0, v[1] - far); y <= Math.min(H - 1, v[1] + Math.max(4, far)); y++) for (let x = Math.max(0, v[0] - Math.max(3, far)); x <= Math.min(W - 1, v[0] + Math.max(3, far)); x++) if (Math.max(Math.abs(x - v[0]), Math.abs(y - v[1])) <= far || (y > v[1] && y - v[1] <= 4 && Math.abs(x - v[0]) <= 3)) out.push(y * W + x); }
		return out;
	};
	const castleClear = li => { const { pictureTiles } = require('../biome/townwalls'); return objects.filter(o => (o.l || 0) === li && o.template && /^(town|randomTown)$/.test(o.type)).flatMap(o => { const v = visitableCells(o.template, o.x, o.y)[0]; return v ? pictureTiles(v, params.mapW, params.mapH) : []; }); };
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
		for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type))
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
			o._roadStays = o._startWay = true;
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
			for (const o of plans[li].objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type))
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
					for (const o of plans[li].objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type))
						for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] = 1;
					// scenery beside a step may go for the road here as in the road pass (plan.js): the pairwise grid's pw_004, Coldshadow 108, an oak group
					// beside the step (25,93)-(26,94) on a shore; VMAPGEN_ROAD_DIAG_LAST_SCENERY=0 leaves it
					const pl = require('../biome/plan');
					// One call, the last: scenery is any object with no visiting side and no anchor or trigger cell that is not a town, a mine, a gate, a monolith or a stack (a mod's
					// glacier, dunes and the like), cleared wherever it stands, on a zone line and with an anchor too, for the road tile of a step that touches at a corner only
					// (the player, 2026-10-22 via the lead: a diagonal-only road step is a defect whatever the layout). Never a building: where two buildings touch at a corner the step stays and is
					// counted. VMAPGEN_ROAD_DIAG_FINAL_CLEAR=0 is the earlier call (decor without an anchor, off a zone line).
					const finalClear = process.env.VMAPGEN_ROAD_DIAG_FINAL_CLEAR !== '0';
					const clearedBy = {};
					const clearLogged = (pl2, l2, W2, H2, b2, spot) => { for (const o of spot.gone) clearedBy[o.type] = (clearedBy[o.type] || 0) + 1; return clearNoted(pl2, l2, W2, H2, b2, spot); };
					const dOpts = { allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, ...(process.env.VMAPGEN_ROAD_DIAG_LAST_SCENERY !== '0' ? { clearScenery: clearLogged, isDecor: finalClear ? stepScenery : pl.diagIsDecor, ...(finalClear ? { finalClear: true } : {}) } : {}) };
					const dg = require('../biome/gateroad').closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
					if (Object.keys(clearedBy).length) console.error(`[gen] level ${li}: scenery cleared for the road at corner steps, by type: ${Object.entries(clearedBy).map(([k, v]) => `${k} ${v}`).join(', ')}`);
					if (dg.closed || dg.endsOff || dg.armsCut || dg.doorsOff || dg.rimIn || dg.rimOff) console.error(`[gen] level ${li}: road steps that met at a corner only after the last thinning: ${dg.closed} joined by a tile beside them${dg.blocks ? ` (${dg.blocks} of them making a patch two tiles wide)` : ''}${dg.cleared ? ` (${dg.cleared} scenery piece(s) cleared)` : ''}${dg.carved ? ` (${dg.carved} rock tile(s) dug out)` : ''}${dg.rimIn || dg.rimOff ? ` (road off the map's outermost row: ${dg.rimIn || 0} tile(s) a tile in, ${dg.rimOff || 0} rim tile(s) taken off)` : ''}${dg.filled ? ` (${dg.filled} shore tile(s) made land)` : ''}${dg.linked ? ` (${dg.linked} linked round${dg.decorRound ? `, ${dg.decorRound} of them over scenery` : ''})` : ''}${dg.doorsOff ? ` (${dg.doorsOff} gate or monolith door(s) left to the road before them)` : ''}${dg.endsOff ? `, ${dg.endsOff} road end(s) taken off an object's own tile` : ''}${dg.armsCut ? `, ${dg.armsCut} short arm(s) past an unjoinable step taken up` : ''}, ${dg.left} left`);
					// then the one-tile stubs the joins leave beside a road (gateroad.js roadNubs), and an arm that no longer leads anywhere (trimRoadStubs),
					// and the corners once more (the player, 2026-10-16, his seed 2042393645: "roads still ending randomly")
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
					// a link's doorway no road crossed (roadplan.js joinDoorRoads): joined last, on the ground that stands now (the player's game 2026-11-08, Green had no road to the middle)
					if (process.env.VMAPGEN_ROAD_DOOR_JOIN !== '0' && plans[li].roadDoors && plans[li].roadDoors.length) {
						const wetD = plans[li].p && plans[li].p.waterMask;
						const nd = require('../biome/roadplan').joinDoorRoads(plans[li].roadDoors, roadCells, plans[li].zone, Wl, Hl, bl, li, c => !(openMask && !openMask[c]) && !(li === 0 && wetD && wetD[c]));
						// always logged (the Reviewer, 2026-11-11): how many link doorways had no road across them, how many the pass joined, and each one left
						if (nd.doors) console.error(`[gen] level ${li}: link doorways with no road across them: ${nd.doors}, joined ${nd.joined} (${nd.added} tile(s)), left ${nd.left} (${nd.noRoadZone} in a zone with no road, ${nd.left - nd.noRoadZone} with no way)${nd.left ? ': ' + nd.leftAt.join('; ') : ''}`);
						if (nd.added) require('../biome/gateroad').closeDiagonalSteps(plans[li], Wl, Hl, li, bl, 1, blockingCells, dOpts);
					}
				}
			}
			// The loop pass, last (the player, 2026-10-31: "weird loops abound in the mapgen version i have installed"): the corner joins and the gap close above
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
			// one way on and off each monolith end, its one guard on it (plan.js oneExitEnds; the player, 2026-10-23), here while a road tile on a way in can
			// still go: the road reaches the kept tile. The export runs it again after the pair pass. Off since the player's order of 2026-10-24 (the stock way:
			// the guard straight below covers every way in, plan.js stockGuardOrder; no rocks); VMAPGEN_ONE_EXIT=1 runs it.
			if (process.env.VMAPGEN_ONE_EXIT === '1') {
				const Wm = lv.width, Hm = lv.height, blk = new Uint8Array(plans.length * Wm * Hm), b = li * Wm * Hm, pl = plans[li];
				for (let c = 0; c < Wm * Hm; c++) if ((pl.openMask && !pl.openMask[c]) || (pl.p && pl.p.water && pl.p.water[c])) blk[b + c] = OCCUPIED;
				for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask)
					for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) blk[b + y * Wm + x] |= OCCUPIED;
				const q = oneExitEnds(plans, Wm, Hm, blk, xorshift(((params.seed || 1) ^ 0x1e40 ^ li) >>> 0), { level: li, roads: true });
				if (q.ends) console.error(`[gen] level ${li}: monolith ends ${q.ends}, ways in closed ${q.sealed} (road tiles ${q.roadsCut}, ${q.detours || 0} with the road stepped round), second stacks taken off ${q.removed}, stacks moved onto the way in ${q.moved}, ends left with a second way ${q.left}`);
			}
			// Scenery with a blocking tile on a road goes (minimal playable spec S4, the player: roads never under an object; Diamond seeds 3 and 6:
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
				for (const o of plf.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type))
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wf && fy < Hf) solid[fy * Wf + fx] = 1;
				const freeF = c => !solid[c] && !(plf.openMask && !plf.openMask[c]) && !(plf.p && plf.p.water && plf.p.water[c]);
				const fs2 = require('../biome/gateroad').forbiddenSideRoads(plf, Wf, Hf, li, visitableCells, allowedDirs, freeF);
				// a cut can leave the old run's last tiles as a stub ending at nothing a road serves (Nostalgia 180x180 seed 1: (165,114) beside a chest,
				// after the monolith (166,116) was joined again from its side): trimmed as the earlier passes trim. VMAPGEN_FORBID_CUT_TRIM=0 off.
				if (fs2.cut && process.env.VMAPGEN_FORBID_CUT_TRIM !== '0') { const t2 = require('../biome/gateroad').trimRoadStubs(plf, Wf, Hf, li, visitableCells, blockingCells, allowedDirs); if (t2.cut) console.error(`[gen] level ${li}: road stubs the forbidden-side cut left trimmed: ${t2.cut}`); }
				if (fs2.cut || fs2.kept) console.error(`[gen] level ${li}: roads onto a gate or monolith across a forbidden side cut back: ${fs2.cut} (${fs2.tiles} tile(s), ${fs2.rerouted} joined again from a side it is entered from, ${fs2.roadless} with no other way in left without a road), left: ${fs2.kept}`);
			}
			// The loop pass once more after the forbidden-side cut: it joins a monolith or gate again from a side it is entered from and can close a ring
			// the loop pass above had broken (the player, 2026-11-16, S274, his 108x108 seed 561548685: the road round the monolith (9,60) and the stack in front of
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
			// a road that ends beside a door goes on to it (roaddoors.js; the player, 2026-11-16, S281: a road stops a tile or two short of a house beside the stack
			// that guards it). VMAPGEN_ROAD_DOORS=0 skips it.
			if (roadCells && roadCells.size && process.env.VMAPGEN_ROAD_DOORS !== '0') {
				const rd = require('../biome/roaddoors').joinRoadEndsToDoors(plans[li], lv.width, lv.height, li, { blockingCells, visitableCells, allowedDirs });
				if (rd.ends || rd.corner) console.error(`[gen] level ${li}: road ends beside a door: ${rd.ends}, taken on to it: ${rd.joined} (${rd.tiles} tile(s)), left ${rd.left}; ${rd.corner || 0} more at a door that has a corner way in only`);
				if (rd.joined) { const th2 = require('../biome/gateroad').thinRoadBlocks(plans[li], lv.width, lv.height, li, { visitableCells }); if (th2.thinned) console.error(`[gen] level ${li}: road tiles taken out of 2x2 blocks after the door joins: ${th2.thinned}`); }
			}
			// every start town on the one road network (the player, 2026-11-16, S277: green's town on an 11-tile piece of its own, the other three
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
					for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type))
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
				for (let c = 0; c < Wl * Hl; c++) if ((pl.openMask && !pl.openMask[c]) || (li === 0 && pl.p && pl.p.water && pl.p.water[c])) bl[li * Wl * Hl + c] = OCCUPIED;   // rock and water too: the searches below ask this grid alone (S190)
				for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !sceneryEndFate(o, li))
					for (const [fx, fy] of blockingCells(o.template, o.x, o.y)) if (fx >= 0 && fy >= 0 && fx < Wl && fy < Hl) bl[li * Wl * Hl + fy * Wl + fx] |= OCCUPIED;
				require('../biome/gateroad').pickPortalRoads(plans, params.seed || 1);
				const tr = require('../biome/gateroad').teleportRoads(pl, Wl, Hl, li, bl, OCCUPIED, visitableCells, blockingCells, { reach: 150 });
				if (tr.joined || tr.none) console.error(`[gen] level ${li}: gates and monoliths after the export's road passes: ${tr.joined} run to the road net, ${tr.none} not reached`);
				if (tr.joined) { const th3 = require('../biome/gateroad').thinRoadBlocks(pl, Wl, Hl, li, { visitableCells }); if (th3.thinned) console.error(`[gen] level ${li}: road tiles taken out of 2x2 blocks after the late gate roads: ${th3.thinned}`); }
				// and no road over a portal's picture, or on the door of one that carries none, whatever the last passes laid (S477)
				const gr = require('../biome/gateroad');
				const pp = gr.portalPictureRoads(pl, Wl, Hl, li, bl, { visitableCells, allowedDirs: require('../biome/content').allowedDirs, isDecor: stepScenery, clearScenery: clearNoted });
				if (pp.cut || pp.left) console.error(`[gen] level ${li}: road taken off the picture of gates and monoliths at the end: ${pp.tiles} tile(s) at ${pp.cut} portal(s), ${pp.joined} joined round${pp.cleared ? `, ${pp.cleared} piece(s) of scenery beside a picture cleared for it` : ''}, ${pp.left} left`);
				if (pp.cut && process.env.VMAPGEN_ROAD_TRIM !== '0') gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, require('../biome/content').allowedDirs);
				if (pp.cut) { const tr2 = gr.teleportRoads(pl, Wl, Hl, li, bl, OCCUPIED, visitableCells, blockingCells, { reach: 150 }); if (tr2.joined || tr2.none) console.error(`[gen] level ${li}: gates and monoliths after the end's picture cut: ${tr2.joined} run to the road net, ${tr2.none} not reached`); }
				// a pair of this level one door of which no road reaches (its land has none) gets no road at all (S046): the other's arm goes. A start's way out keeps its road (S295)
				const st = gr.settlePortalPairs([{ objects: (pl.objects || []).filter(o => !o._startWay), roadCells }], Wl, visitableCells);
				if (st.given) {
					for (const o of pl.objects) if (o._roadWanted === false) delete o._roadStays;
					gr.portalPictureRoads(pl, Wl, Hl, li, bl, { visitableCells, allowedDirs: require('../biome/content').allowedDirs, isDecor: stepScenery, clearScenery: clearNoted });
					if (process.env.VMAPGEN_ROAD_TRIM !== '0') gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, require('../biome/content').allowedDirs);
					console.error(`[gen] level ${li}: portal pairs no road reaches at one door, given up at the end: ${st.given}`);
				}
				// a start's way out keeps its road (S295): where the other door's land has none, a road of its own is laid there, from the door to the nearest mine, town or portal door (S046, S944;
				// Headquarters 108x108: a door behind its stack with no road within reach)
				for (const [x, y, u, v] of require('../biome/roadlast').doorRoads(pl, Wl, Hl, li, { visitableCells, allowedDirs, blocked: bl })) console.error(`[gen] level ${li}: a road laid at a portal door in a land with none (${x},${y}), to (${u},${v})`);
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
			// last of the road passes: a town off the map's road net, on a template (S277, the player 2026-11-16: "path out routing completely failed"; the engine: every town hangs on one net, CRoadRandomizer.cpp). A link the template
			// gives a road and no road crosses gets one through its doorway, until every town is on the net or no such link is left. S477 took the roads of the portals whose link has none, and the holes they had hidden showed:
			// 8XM12, six of eight starts off the net. A map whose towns hang together is not touched.
			if (roadCells && roadCells.size && zonePlan) {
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
					if (/^(town|randomTown)$/.test(o.type)) { if (v.length) gates.push(v[0]); } else if (portal && o._roadWanted === false) for (const c of sides) on[c] = 1; else if (v.length && !REMOVABLE_TYPES.has(o.type)) doors.push(portal ? v.filter(inb).map(cellOf) : [...v.filter(inb).map(cellOf), ...sides]);   /* a portal's road ends ON its visiting tile: a road beside it did not count, and the pass took the one on it (S046, 108x108 two players) */
				}
				const free = c => !on[c] && !(pl.openMask && !pl.openMask[c]) && !(wetHere && wetHere[c]);
				// a template that sets the least a road tile costs has short ways out of its castles' lands (roadshort.js, S730)
				const sw = zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.roadLeast ? require('../biome/roadshort').shortWays({ roads: roadCells, W: Wl, H: Hl, gates, doors, zone: pl.zone, open: free }) : { moved: [] };
				if (sw.moved.length) console.error(`[gen] level ${li}: roads out of ${sw.moved.length} castle's land by a shorter way: ${sw.moved.map(([a, b]) => `${a} to ${b}`).join(', ')} tiles`);
				const r = require('../biome/townwalls').offWalls({ roads: roadCells, W: Wl, H: Hl, gates: gates.filter(q => !sw.moved.some(m => m[2] === cellOf(q))), doors, zone: pl.zone, open: free, shore: require('../biome/roadplan').shoreTerm(wetHere, Wl, Hl, [8, 3, 1.5]), front: !!zonePlan });
				if (r.moved || sw.moved.length) { const gr = require('../biome/gateroad'); gr.thinRoadBlocks(pl, Wl, Hl, li, { visitableCells }); if (process.env.VMAPGEN_ROAD_TRIM !== '0') gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, allowedDirs); }
				if (r.moved || r.left) console.error(`[gen] level ${li}: roads at a town's wall: ${r.moved} tile(s) at ${r.towns} town(s) laid round it, ${r.left} piece(s) with no better way`);
				// and no straight run past 18 tiles, as on a template (roadruns.js; S428, S430): a road laid between two lands ran 32 tiles straight
				const tw = require('../biome/townwalls'), walls = tw.wallCost(gates, Wl, Hl, !!zonePlan), plm = require('../biome/plan'), dry = c => !(pl.openMask && !pl.openMask[c]) && !(wetHere && wetHere[c]);
				// on an open field a step may take the place of scenery; what else the piece stood on is closed again with the clumps (gaps, below)
				const field = li === 0 && params.biomes && params.biomes.openGround && params.biomes.openGround.field, woods = new Map(); if (field) for (const o of pl.objects) if ((o.l || 0) === li && o.template && o.template.mask) for (const p of blockingCells(o.template, o.x, o.y)) if (inb(p)) { const c = cellOf(p); woods.set(c, plm.diagIsDecor(o) && woods.get(c) !== null ? [...(woods.get(c) || []), o] : null); }
				const inland = c => { const x = c % Wl, y = (c / Wl) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (inb([x + a, y + b]) && pl.zone[c + b * Wl + a] !== pl.zone[c]) return false; return true; }, clear = c => !!woods.get(c) && dry(c) && inland(c);
				const rr = require('../biome/roadruns').stepLateRuns(pl, Wl, Hl, li, { blockingCells, visitableCells, refuse: c => walls[c] >= tw.WALL || !(free(c) || (field && clear(c))), clear: field ? clear : null });
				if (rr.cleared.length) { const gone = new Set(rr.cleared.flatMap(c => woods.get(c))); pl.freed = [...(pl.freed || []), ...[...gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; clearNoted(pl, li, Wl, Hl, new Uint8Array((li + 1) * Wl * Hl), { gone }); }
				if (rr.stepped || rr.left) console.error(`[gen] level ${li}: road runs of more than 18 tiles at the end: ${rr.stepped} given a step, ${rr.left} with no ground for one`);
				// the ways round a wall and the steps leave tiles that meet at a corner only, a gap in the picture and a defect whatever the layout (the player, 2026-10-22): joined once more, 7 on nine maps before (cornerroads.js, S746)
				if (process.env.VMAPGEN_ROAD_DIAG !== '0') {
					const bl = new Uint8Array((li + 1) * Wl * Hl), base = li * Wl * Hl; for (const o of pl.objects) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type)) for (const p of blockingCells(o.template, o.x, o.y)) if (inb(p)) bl[base + cellOf(p)] = 1;
					const corners = () => require('../biome/gateroad').closeDiagonalSteps(pl, Wl, Hl, li, bl, 1, blockingCells, { off: require('../biome/gateroad').portalPictures(pl, Wl, Hl, li), allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, isDecor: stepScenery, finalClear: true,
						clearScenery: (...a) => { pl.freed = [...(pl.freed || []), ...[...a[5].gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; return clearNoted(...a); } });
					const dg = corners(); if (dg.closed || dg.left) console.error(`[gen] level ${li}: road steps that met at a corner only, after the ways round the walls: ${dg.closed} joined, ${dg.left} left`);
					// and the ends these last passes leave are set right as after the joins before them, for nothing comes after this but the drawing (S781, rulecheck R1: four of 84 Classic maps had an end a tile or two short of a door):
					// an end goes on to its door, a one-tile stub beside a road and an arm to nowhere go, and the corners that makes are joined
					const gr = require('../biome/gateroad'); let on = 0, off = 0;
					for (let round = 0; round < 3; round++) {
						const rd = require('../biome/roaddoors').joinRoadEndsToDoors(pl, Wl, Hl, li, { blockingCells, visitableCells, allowedDirs }); if (rd.joined) gr.thinRoadBlocks(pl, Wl, Hl, li, { visitableCells });
						const cut = gr.roadNubs(pl, Wl, Hl, li, visitableCells, allowedDirs).cut + gr.sideDoorStubs(pl, Wl, Hl, li, visitableCells, allowedDirs).cut + gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, allowedDirs).cut;
						on += rd.joined || 0; off += cut; if (!rd.joined && !cut) break; corners();
					}
					if (on || off) console.error(`[gen] level ${li}: road ends after the last road pass: ${on} taken on to a door, ${off} tile(s) that led nowhere taken up`);
					// and a small ring one of them closed is opened again (R8: a mine whose door got its road from both sides, S730). A template with short roads; its doors, gates and doorways keep their road
					if (zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.roadLeast) {
						const keep = new Set([...gates.flatMap(([x, y]) => [cellOf([x, y]), cellOf([x, y + 1])]), ...doors.flat(), ...(pl.openings || []).filter(o => o.kind === 'openRoad').flatMap(o => o.hole || [])]), lc = require('../biome/roadsplines').breakLoops(roadCells, Wl, Hl, keep, 40, null, true);
						// what the cut leaves of an arm beside a door goes too (R1, seed 864534: an end a tile short of an ore pit)
						if (lc) { corners(); gr.roadNubs(pl, Wl, Hl, li, visitableCells, allowedDirs); gr.sideDoorStubs(pl, Wl, Hl, li, visitableCells, allowedDirs); gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, allowedDirs); console.error(`[gen] level ${li}: small rings the last road passes closed opened again: ${lc} tile(s)`); }
					}
				}
			}
			// a template's roads round their bends as the originals' and VCMI's do (S829, the lead December 30th; biome/roadswing.js, Open Country's since S752): a corner between two long legs is cut in a slant and a long
			// stretch steps aside. Only the road moves, over open ground that nobody watches: a door and what lies before it, a passage's tiles and a stack's nine stay as they are
			if (zonePlan && roadCells && roadCells.size && process.env.VMAPGEN_ROAD_SWING !== '0') {
				const Wl = lv.width, Hl = lv.height, pl = plans[li], wet = li === 0 && pl.p && pl.p.water, held = new Uint8Array(Wl * Hl), stay = new Uint8Array(Wl * Hl);
				const hold = (x, y) => { if (x >= 0 && y >= 0 && x < Wl && y < Hl) stay[y * Wl + x] = 1; };
				for (const o of pl.objects || []) {
					if ((o.l || 0) !== li || !o.template || !o.template.mask) continue;
					const v = visitableCells(o.template, o.x, o.y);
					if (/^(monster|randomMonster)/.test(o.type)) { const [x, y] = v[0] || [o.x, o.y]; for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) hold(x + a, y + b); continue; }
					if (!underRoad(o.type)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...v]) if (x >= 0 && y >= 0 && x < Wl && y < Hl) held[y * Wl + x] = 1;
					// a building's way in and the tile before it keep their road (two before a town's gate); a loose pile is no door. Held 3 by 3 round each, piles too, 553 of 715 road tiles stood still on a Jebus Cross 108
					if (!REMOVABLE_TYPES.has(o.type)) for (const [x, y] of v) { hold(x, y); hold(x, y + 1); if (/^(town|randomTown)$/.test(o.type)) hold(x, y + 2); }
				}
				for (const o of pl.openings || []) for (const c of o.hole || []) stay[c] = 1;
				// and no bend goes under a portal's or a gate's picture, which reaches past what blocks (R5; Headquarters' road over a portal, S956)
				for (const c of require('../biome/gateroad').portalPictures(pl, Wl, Hl, li)) held[c] = 1;
				const way = c => !held[c] && !stay[c] && !(pl.openMask && !pl.openMask[c]) && !(wet && wet[c]);
				const r = require('../biome/roadswing').swing({ W: Wl, H: Hl, cells: roadCells, fixed: c => !!stay[c], rng: xorshift((((params.seed || 1) ^ 0x829f1) + li) >>> 0), open: way });
				if (r.corners || r.bends) {
					roadCells.clear(); for (const c of r.cells) roadCells.add(c);
					console.error(`[gen] level ${li}: roads swing: ${r.corners} corner(s) cut in a slant, ${r.bends} long stretch(es) bent; right angles between long legs ${r.before} to ${r.after}`);
				}
				// and where the template's settings ask for more small corners (`roadCorners`, to 100 road tiles), its straight arms step aside (biome/roadbumps.js)
				const want = Number(zonePlan.templateSettings && zonePlan.templateSettings.roadCorners) || 0;
				let stepped = 0;
				if (want) {
					const b = require('../biome/roadbumps').bumps({ W: Wl, H: Hl, cells: roadCells, fixed: c => !!stay[c], open: way, want, rng: xorshift((((params.seed || 1) ^ 0x829b3) + li) >>> 0) });
					stepped = b.bumps;
					if (b.bumps) { roadCells.clear(); for (const c of b.cells) roadCells.add(c); console.error(`[gen] level ${li}: road arms stepped aside: ${b.bumps}, corners to 100 road tiles ${b.before.toFixed(0)} to ${b.after.toFixed(0)} (asked ${want})`); }
				}
				// a bend moves the leg behind it, and two short runs with a step between them came out as one of 19 to 31 tiles (S428, R10; Jebus Cross and Headquarters): the step once more, on the same free ground
				if (r.corners || r.bends || stepped) { const rr = require('../biome/roadruns').stepLateRuns(pl, Wl, Hl, li, { blockingCells, visitableCells, refuse: c => !way(c) }); if (rr.stepped || rr.left) console.error(`[gen] level ${li}: road runs of more than 18 tiles after the bends: ${rr.stepped} given a step, ${rr.left} with no ground for one`); }
				// the roads have moved since their ends and corner steps were last mended: both once more, for nothing comes after this but the drawing (OmniAI Dev, seed 864534: a one-tile stub beside a step, and two
				// tiles that met at a corner only before a mine's door)
				if (r.corners || r.bends || stepped) {
					const gr = require('../biome/gateroad'), bl = new Uint8Array((li + 1) * Wl * Hl);
					for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wl && y < Hl) bl[(li * Hl + y) * Wl + x] = 1;
					const corners = () => gr.closeDiagonalSteps(pl, Wl, Hl, li, bl, 1, blockingCells, { off: gr.portalPictures(pl, Wl, Hl, li), allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, isDecor: stepScenery, finalClear: true,
						clearScenery: (...a) => { pl.freed = [...(pl.freed || []), ...[...a[5].gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; return clearNoted(...a); } });
					const joined = corners().closed;
					const cut = gr.roadNubs(pl, Wl, Hl, li, visitableCells, allowedDirs).cut + gr.sideDoorStubs(pl, Wl, Hl, li, visitableCells, allowedDirs).cut + gr.trimRoadStubs(pl, Wl, Hl, li, visitableCells, blockingCells, allowedDirs).cut;
					if (cut) corners();
					if (joined || cut) console.error(`[gen] level ${li}: after the roads' bends: ${joined} corner step(s) joined, ${cut} tile(s) that led nowhere taken up`);
				}
			}
			// the last word on them, the same for every template and the free layout (biome/roadlast.js; S944, S956): no road under a portal's picture, every end at a door or gone. A pair whose one door lost its road by it gives up the other's (S046)
			if (roadCells && roadCells.size) {
				const Wl = lv.width, Hl = lv.height, pl = plans[li], bl = new Uint8Array((li + 1) * Wl * Hl), gr = require('../biome/gateroad'), was = roadCells.size;
				for (let c = 0; c < Wl * Hl; c++) if ((pl.openMask && !pl.openMask[c]) || (li === 0 && pl.p && pl.p.water && pl.p.water[c])) bl[li * Wl * Hl + c] = OCCUPIED;
				for (const o of pl.objects || []) if ((o.l || 0) === li && o.template && o.template.mask && !underRoad(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wl && y < Hl) bl[(li * Hl + y) * Wl + x] = OCCUPIED;
				// a town a squeezed spare start zone yields comes off at the write (S557): no road leads to it any more, and it holds no ground here
				const off9 = new Set(pl.yielded || []), yields9 = (pl.objects || []).filter(o => off9.has(o)); if (yields9.length) pl.objects = pl.objects.filter(o => !off9.has(o));
				const clearNow = (...a) => { pl.freed = [...(pl.freed || []), ...[...a[5].gone].flatMap(o => blockingCells(o.template, o.x, o.y))]; return clearNoted(...a); };
				const d9 = { visitableCells, blockingCells, allowedDirs, isDecor: stepScenery, blocked: bl, clearScenery: clearNow, corners: () => gr.closeDiagonalSteps(pl, Wl, Hl, li, bl, OCCUPIED, blockingCells, { off: gr.portalPictures(pl, Wl, Hl, li), allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, isDecor: stepScenery, finalClear: true, clearScenery: clearNow }).closed || 0 };
				// scenery the passes since the plan laid on the two rows before a town's gate goes (S953), as openTownFronts takes it in the plan; the shore stays as it is
				const f9 = gr.openTownFronts(pl, Wl, Hl, li, bl, { OCCUPIED, visitableCells, blockingCells, clearScenery: clearNow, isDecor: stepScenery, keepWater: true });
				if (f9.cleared || f9.rock || f9.left) console.error(`[gen] level ${li}: the ground before the towns' gates at the end: ${f9.cleared} scenery piece(s) taken off, ${f9.rock} rock tile(s) opened, ${f9.left} left`);
				const { settleRoads: settle, doorRoads } = require('../biome/roadlast'), r9 = settle(pl, Wl, Hl, li, d9), own9 = doorRoads(pl, Wl, Hl, li, d9);
				// a door that lost its road that way gets one of its own to the nearest road or door before its pair is given up: the other door's road led a town out of its land (Coldshadow 72x72, 71 tiles)
				if (own9.length) { const again = settle(pl, Wl, Hl, li, d9); for (const k of ['off', 'step', 'back', 'parted']) r9[k] += again[k]; }
				// and where no road can be laid to it, the pair has none at all, a start's way out too: "every portal to a road should go to a portal with a road" (S046), and a way out through a portal is one without a road (S294)
				const given = gr.settlePortalPairs([{ objects: (pl.objects || []).filter(o => (o.l || 0) === li), roadCells }], Wl, visitableCells).given;
				if (given) { for (const o of pl.objects) if (o._roadWanted === false) delete o._roadStays; const again = settle(pl, Wl, Hl, li, d9); for (const k of ['off', 'step', 'back', 'parted']) r9[k] += again[k]; }
				if (yields9.length) pl.objects = [...pl.objects, ...yields9];
				if (r9.off || r9.step || r9.back || own9.length || given) console.error(`[gen] level ${li}: the last word on the roads: ${r9.off} tile(s) off a portal's picture (${r9.parted} with no way round), ${r9.step} end(s) taken the last step to a door, ${r9.back} tile(s) that led nowhere taken up, ${own9.length} portal door(s) given a road of their own, ${given} pair(s) given up; ${was} road tiles, now ${roadCells.size}`);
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
		let patched = null;   // tiles whose ground changed after the objects were placed
		// a template's woven grounds (biome/weave.js; S730), on the finished plan: nothing stands or runs elsewhere for it
		const weave = li === 0 && zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.ground;
		if (weave && plans[0].zone) {
			const codeOf = name => { for (const [id, t] of assetIndex.terrains) if (t.identifier === name && String(t.name).startsWith('core:')) return id; return null; };
			const pl = plans[0], Wl = lv.width, tileOf = t => t.y * Wl + t.x, homes = players.filter(p => p.townPos && (p.townPos.l || 0) === 0).map(p => tileOf(p.townPos)), own = new Set(homes.map(c => pl.zone[c]));
			const heart = (pl.objects || []).filter(o => /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]).map(([x, y]) => y * Wl + x).filter(c => !own.has(pl.zone[c]))[0];
			let ws = (Math.imul((Number(params.seed) || 1) ^ 0x730a7, 0x9e3779b1) >>> 0) || 1;
			const rng = () => { ws = (ws + 0x6D2B79F5) >>> 0; let t = ws; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const lead = codeOf(weave.lead), part = q => (q && codeOf(q.ground) ? { ...q, ground: codeOf(q.ground) } : null);
			// a picture for that ground that blocks and is entered as the one that stands there: another one cannot take its place (terrainArt.js kinSwap)
			const unfit = new Map(), { artFor } = require('../biome/terrainArt'), solid = m => m.map(r => String(r).replace(/[^BHAT]/g, ' ')).join('|').replace(/^[ |]+/, ''), wears = (o, g) => { const r = artFor(o.type, o.subtype, o.template, g, () => 0.5); return r !== null && (r === o.template || !r.mask || (solid(r.mask) === solid(o.template.mask) && JSON.stringify(r.visitableFrom || null) === JSON.stringify(o.template.visitableFrom || null))); };
			for (const g of [part(weave.woven), part(weave.fields)]) if (g) {
				const no = new Set(); unfit.set(g.ground, no);
				for (const o of pl.objects || []) {
					if ((o.l || 0) !== 0 || !o.template || !o.template.mask || /^(monster|randomMonster|town|randomTown|hero)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && o.type !== 'campfire') || !visitableCells(o.template, o.x, o.y).length || (o.type === 'campfire' ? g.ground !== 'sn' : wears(o, g.ground))) continue;   // the campfire's fire lies on no snow in the game's own table (R130)
					for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wl && y + b < lv.height) no.add((y + b) * Wl + x + a);
				}
			}
			const r = require('../biome/weave').weaveGrounds({ W: Wl, H: lv.height, rng, lead, fits: (c, g) => !(unfit.has(g) && unfit.get(g).has(c)), woven: part(weave.woven), fields: part(weave.fields), starts: homes, heart: heart === undefined ? -1 : heart, land: c => shorts[c] === lead, townLand: weave.townLand || 0,
				towns: (pl.objects || []).filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]).map(([x, y]) => y * Wl + x),
				far: c => !own.has(pl.zone[c]) && !(weave.fields && weave.fields.south && heart !== undefined && ((c / Wl) | 0) < ((heart / Wl) | 0) - 6) });
			// what stands on woven ground wears that ground's picture: a mine or an obelisk for dirt stood on the grass 17 times a map (S059, S671)
			const was = shorts.slice(); patched = c => shorts[c] !== was[c];
			// (a player's own land keeps the ground of his town, S954)
			for (let c = 0; c < shorts.length; c++) if (r.ground[c] && !own.has(pl.zone[c])) shorts[c] = r.ground[c];
			console.error(`[gen] grounds woven as the template's original has them: ${weave.lead} leads, ${r.stats.woven.length} patch(es) of ${weave.woven ? weave.woven.ground : 'none'} (${r.stats.woven.join(' ')}), ${r.stats.fields.length} field(s) of ${weave.fields ? weave.fields.ground : 'none'} (${r.stats.fields.join(' ')}) on ${r.stats.land} tiles`);
		}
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
		// a planned map's countries have patches of another ground, alike in all of them (biome/groundpatches.js, S752)
		if (li === 0 && !zonePlan && params.biomes && params.biomes.mapPlan && plans[0] && plans[0].mapLay && plans[0].zone) {
			const lay = plans[0].mapLay, plan = params.biomes.mapPlan, Zp = plans[0].zone, Wl = lv.width; let gs = (Math.imul((Number(params.seed) || 1) ^ 0x752a3, 0x9e3779b1) >>> 0) || 1;
			const rng = () => { gs = (gs + 0x6D2B79F5) >>> 0; let t = gs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const codeOf = name => { let hit = null; for (const [id, t] of assetIndex.terrains) if (t.identifier === name && (!hit || String(t.name).startsWith('core:'))) hit = id; return hit; }, nameOf = c => (c === waterShortId || c === rockShortId ? null : (assetIndex.terrains.get(c) || {}).identifier || null);
			const gates = (plans[0].objects || []).filter(o => (o.l || 0) === 0 && o.template && /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]), homes = lay.roles.map((q, z) => (q === 'home' ? z : -1)).filter(z => z >= 0).map(z => { const g = gates.filter(([x, y]) => Zp[y * Wl + x] === z).sort((a, b) => Math.hypot(a[0] - lay.seeds[z].x, a[1] - lay.seeds[z].y) - Math.hypot(b[0] - lay.seeds[z].x, b[1] - lay.seeds[z].y))[0]; return { z, at: g || [lay.seeds[z].x, lay.seeds[z].y] }; });
			const was = shorts.slice(), wide1 = plan.ground1; if (wide1) { const N1 = Wl * lv.height, code1 = wide1.grounds.map(codeOf), at1 = wide1.at.slice(), id1 = new Int32Array(N1).fill(-1), dry1 = c => nameOf(shorts[c]) !== null;
				// no town in a patch of its own (S746): a small piece with a gate in it takes the ground round it
				const l1 = []; for (let s = 0; s < N1; s++) { if (id1[s] >= 0) continue; const q = [s]; id1[s] = l1.length; for (let h = 0; h < q.length; h++) { const c = q[h], x = c % Wl; for (const u of [x ? c - 1 : -1, x < Wl - 1 ? c + 1 : -1, c - Wl, c + Wl]) if (u >= 0 && u < N1 && id1[u] < 0 && at1[u] === at1[s]) { id1[u] = id1[s]; q.push(u); } } l1.push(q); }
				// (not a player's castle that was given the ground of its town: with eight players that land is under the measure, and it took its neighbour's ground, S954)
				for (const [gx, gy] of gates) { if (plan.townGrounds && homes.some(h => h.at[0] === gx && h.at[1] === gy)) continue; const q = l1[id1[gy * Wl + gx]]; if (!q || q.length >= 0.04 * N1) continue; const by = new Map(); for (const c of q) for (const u of [c % Wl ? c - 1 : -1, c % Wl < Wl - 1 ? c + 1 : -1, c - Wl, c + Wl]) if (u >= 0 && u < N1 && at1[u] !== at1[c]) by.set(at1[u], (by.get(at1[u]) || 0) + 1); if (by.size) { const to = [...by].sort((a, b) => b[1] - a[1])[0][0]; for (const c of q) at1[c] = to; } }
				for (let c = 0; c < N1; c++) if (dry1(c) && code1[at1[c]] !== null) shorts[c] = code1[at1[c]]; console.error(`[gen] the plan's grounds as wide lands, those of ${require('../biome/bodies').drawCharacter(plan.seed).of}: ${wide1.have.map(p => `${p[0]} ${p[1].toFixed(0)} (edge ${p[2].toFixed(0)})`).join(', ')}`); }
			const laid = wide1 ? [] : require('../biome/groundpatches').layPatches({ W: Wl, H: lv.height, out: shorts, zone: c => Zp[c], homes, others: lay.roles.map((q, z) => z).filter(z => lay.roles[z] !== 'home'), center: [plan.cx, plan.cy], towns: gates, codeOf, nameOf, rng, its: require('../biome/ownlands').rowFor(plan.seed, Math.min(Wl, lv.height)) }); const strips = require('../biome/groundpatches').noStrips({ W: Wl, H: lv.height, out: shorts, nameOf, towns: gates }); patched = c => shorts[c] !== was[c];
			console.error(`[gen] patches of another ground in the plan's lands: ${laid.length}${laid.length ? ': ' + laid.map(q => `${nameOf(q.ground)} ${q.tiles} in land ${q.z}`).join(', ') : ''}${strips[0] ? `; ${strips[0]} strip(s) of ground, ${strips[1]} tile(s), given to the ground beside them` : ''}`);
		}
		const terrainOf = code => terrainProps.get(code) || FALLBACK_TERRAIN;
		// a river keeps one color over woven grounds (`ground.river`): by the ground alone it ran brown on dirt and blue on grass, tile by tile; ice and lava keep their own
		const oneRiver = weave && weave.river ? assetIndex.rivers.get(weave.river) : params.biomes && params.biomes.mapPlan ? assetIndex.rivers.get('waterRiver') : null, riverOf = code => { const own = terrainOf(code).riverCode; return oneRiver && own && !/^r[il]$/.test(own) ? oneRiver : own; };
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
		// a corner only, or rock pokes into floor in a shape the table cannot draw, and it drew as a black square (the player, 2026-10-18: "STILL HAVE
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
				// floor that has no pattern because of the rock beside it (a lava arm one tile from the wall, the player's "two lava tiles with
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

		// mod grounds take their kin's art, after placement, where the footprint is the same (terrainArt.kinSwap; the player 2026-11-02, item 22)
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
		// a water wheel no river can reach without running beside a road becomes the garden of its own pool (wheelswap.js; the lead 2026-12-21, the player's S058 and S449)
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
		// a river ends at the sea only where its delta fits (S060, the player 2026-11-02: "streams incorrectly interfacing with the beach"; riverdelta.js), drawn from the player's own game and mods
		const sea = li === 0 && water && !planLakes ? water : null;   // the lakes of a plan get rivers of their own, later
		if ((sea || (li === 0 && planLakes)) && !deltaArt) {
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
			: riversForWheels(riverW, riverH, riverSeed, params.riverShare !== undefined ? params.riverShare : 0.018, () => { const on = riverGround(objects.filter(o => !sceneryEndFate(o, li)), li, riverW, riverH, riverRoad); for (const c of [...castleClear(li), ...riverOff(li)]) on.forbid[c] = 1; return sea ? { ...on, mouths: riverMouths(on) } : on; },
				{ water: li === 0 ? water : null, open: openMask || null, road: riverRoad, drawnLength: !zonePlan, long: !!(li === 0 && params.biomes && params.biomes.mapPlan) }, swapWheel);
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
		if (li === 0) { surfaceRiver = riverArt; if (!roadCode && !(params.biomes && params.biomes.mapPlan && params.biomes.mapPlan.roads !== 'net')) undrawnRoad = roadArt; }   // a planned map without the net keeps no lanes for it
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
		// a campfire has no picture for snow: whatever pass moves loot after the grounds are woven asks here first (R130: the last trade of the open dear pieces laid one in a snow field)
		if (plans[li]) plans[li].noFire = c => shorts[c] === 'sn';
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
		// every guarded monolith and gate end's guard on its exit spot, the tile straight below (plan.js guardsOnExits; the player, 2026-10-24), before the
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
		// one way on and off each end, its one guard on it (plan.js oneExitEnds; the player, 2026-10-23). Off since 2026-10-24; VMAPGEN_ONE_EXIT=1 runs it.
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
	// a guard where the last road passes took the wall between two zones (biome/breachguard.js, S048)
	// Before the takes are evened: posted after it, one shut a third of a start's walk, and the start came out at 0.63 of the richest (Classic 144x144 three players, S754C, 2026-12-24)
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
	// a template's loose treasure is of the kinds its original scenario writes (biome/templateloot.js, S829), before the takes are evened
	{
		const own = (zonePlan && zonePlan.templateSettings) || {}, plain = own.startRing && own.startRing.plain;
		if (own.piles || plain) {
			let ls = (Math.imul((Number(params.seed) || 1) ^ 0x829b7, 0x9e3779b1) >>> 0) || 1; const rng = () => { ls = (ls + 0x6D2B79F5) >>> 0; let t = ls; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
			const gates = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean);
			const r = require('../biome/templateloot').templateLoot({ objects, piles: own.piles || null, plain: plain || 0, gates, random: require('../biome/economy').pileTemplate('randomResource'), chest: chestTemplate(), gold: require('../biome/economy').pileTemplate('gold'), rng });
			console.error(`[gen] loose treasure as the template's original writes it: ${r.random} pile(s) by name written as random ones, ${r.kept} at the map's edge as gold, ${r.chests} box(es) and scroll(s) near a start castle written as chests`);
		}
	}
	// What each start takes with no fight, evened once more on the finished objects (S048, the player's even-starts spec of 2026-10-12): planMap's
	// pass runs before the export's start-town road repair and the declip pass, and the repair clears scenery along its road (seed 5 of
	// Coldshadow's 36x36 two players: 12 pieces, each start's walk 33 tiles longer, one start then reaches a 30,000 Relic that a stack
	// stands diagonal to), so a start the pass had evened came out at 0.43. The same rule as planMap's, on a grid made from the objects as
	// they stand; what it adds reaches the written list through the sync below. VMAPGEN_EVEN_TAKES=0 skips it.
	if (process.env.VMAPGEN_EVEN_TAKES !== '0' && plans.length && plans.some(pl => (pl.objects || []).some(o => o.template && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner))) {
		// each level's objects as they will be written: the export's list, with what only it has, and what the late passes put in the plans, without the pieces the
		// export took off (they stay in the plans) and without the scenery the road passes cleared (it stays on the list until the sync below; S754T, 2026-12-25)
		const Wm = params.mapW, Hm = params.mapH, blk = new Uint8Array(plans.length * Wm * Hm);
		const stands = require('../biome/linefill').standing(objects, plans, gathered), views = plans.map((pl, li) => ({ ...pl, objects: stands.filter(o => (o.l || 0) === li) }));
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
	// pickups moved out from under the stacks' pictures, last, on the objects as they stand (plan.js displacePickups; the player, 2026-10-23: displace,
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
		const shut = require('../biome/portalends').pocketStacks(objects.filter(o => !drop.has(o)), params.mapW, params.mapH, { blockingCells, visitableCells, allowedDirs, zone: (l, c) => plans[l].zone[c],
			ground: (l, c) => plans[l].zone[c] >= 0 && !(plans[l].openMask && !plans[l].openMask[c]) && !(l === 0 && plans[l].p && plans[l].p.water && plans[l].p.water[c]) });
		if (shut.size) console.error(`[gen] guards at portals Off: ${shut.size} stack(s) that shut a pocket round a portal end taken away`);
		for (const m of shut) drop.add(m);
		if (drop.size) {
			const keep = objects.filter(o => !drop.has(o)); objects.length = 0; objects.push(...keep);
			for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => !drop.has(o)); pl.objects.length = 0; pl.objects.push(...k2); }
			console.error(`[gen] guards at portals Off: ${drop.size} monster(s) at a portal end taken away after the late passes`);
		}
	}
	// The same building twice in sight of itself (the player, 2026-11-02, items 8 and 12), after placement so nothing else moves (the lead, 11-03: done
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
	// a hut of the magi shows what the eyes see: where only one of the two found its place on the map it goes (S052, biome/special.js)
	{ const of = t => objects.filter(o => o.type === t), eyes = of('eyeOfTheMagi'), huts = of('hutOfTheMagi'), lone = new Set(eyes.length && huts.length ? [] : [...eyes, ...huts]);
		if (lone.size) { for (const o of lone) if ((o.l || 0) === 0) gaps.push(...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)); const keep = objects.filter(o => !lone.has(o)); objects.length = 0; objects.push(...keep); for (const pl of plans) if (pl.objects) { const k2 = pl.objects.filter(o => !lone.has(o)); pl.objects.length = 0; pl.objects.push(...k2); }
			console.error(`[gen] ${eyes.length ? 'eyes' : 'huts'} of the magi without ${eyes.length ? 'a hut' : 'an eye'} taken off: ${lone.size}`); } }
	// A harbour boat takes the boat its nearest town's faction builds (factions/*.json "boat": a Cove town's boatCove), after
	// placement and only where the footprint is the same, so nothing moves (the player 2026-11-03, item 19a). VMAPGEN_FACTION_BOATS=0 off.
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
	// Obelisks and Grail (the player, 2026-11-03: "default to template's preference 'Template' but should be toggleable and changeable for any map"),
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
				const bodies = new Set(objects.filter(o => (o.l || 0) === li && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length).flatMap(o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]).map(([x, y]) => y * Wm + x));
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
					if (cells.some(([u, v]) => [-1, 0, 1].some(b => [-1, 0, 1].some(a => bodies.has((v + b) * Wm + u + a))))) continue;   // one tile between two buildings (R124)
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
	// crater one row below a pickup was drawn over it (the overlap scanner on the player's maps, 2026-10-18; the engine's Coldshadow seed 1 carries it on
	// 447 objects, ours on none). The game's own rows go by the bare def name; a mod's art, written with its folder path, takes only its own
	// template's zIndex, as the engine writes a mod template without one at 0 (119 such templates in the player's mods; the Opus Reviewer, pass 172).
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
	// No scenery over rock or sea (the player, 2026-11-12 and 13, S165: "subterranean lava decoration blockers are overlapping the edge of the terrain in some
	// places"; S192: "found a random waterfall in the water"). Measured on his Headquarters seed 376966728 by the factory's decor_cells.js
	// (TemplateFactory\census\measure-decor_cells-K376966728.md): 65 scenery cells on underground rock and 58 on water, against 0 and 0 on the engine's
	// six Headquarters maps. The last word on the ground is known only here, after the cave shaping and the shore passes, so a scenery piece (no
	// visiting side, no town, mine, gate, monolith or stack, no reef or kelp, which stand in the sea) that has a cell on rock underground, or cells
	// both on water and on land on the surface, is taken off. VMAPGEN_SCENERY_ON_GROUND=0 off.
	if (process.env.VMAPGEN_SCENERY_ON_GROUND !== '0') {
		let rockOff = 0, seaOff = 0;
		const gone = new Set();
		// the rule is sceneryEndFate above (a waterfall with any cell, or its anchor, on water goes whole: the player's "random waterfall in the water")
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
		if (pockets >= 1 && !params.template && !(params.biomes && params.biomes.mapPlan)) {   // a planned map gets them after its own steps, which cut ways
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
	// the roads swing: a corner between two long legs is cut in a slant, a long stretch bends (biome/roadswing.js, S752, S730). Only the road moves, over open ground; a door, a gate and the two tiles before it, a bridge and a stack's
	// ring keep theirs. With Build Road Network Off the same tiles move unseen (Off is the plan of On, the player 2026-11-05)
	// Done a second time (again) when the woods of a planned map are final: laid round what stood before, a road kept its bends when the wood was gone (turns back with nothing in the way to 100 tiles: the originals 0, ours 0.3 and up to 2.1)
	// where no road is laid while there is another way (S780, 649725916: the road to an idol left a water wheel through its closed back): behind a building's picture, and straight beside its door on a side it cannot be entered from
	const backsOf = () => { const W1 = params.mapW, H1 = params.mapH, pics = require('../biome/pictures'), rts = pics.spriteRoots(), l = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length), out = pics.roadHidden({ objects: l.map(o => ({ x: o.x, y: o.y, animation: o.template.animation })), W: W1, H: H1, roots: rts.length ? rts : [roots.userDir, roots.installDir].filter(Boolean) });
		// nor behind a castle's towers or on a portal's picture, though the road shows between them (S174, S477)
		const CASTLES = ['AVCcasx0', 'AVCramx0', 'AVCtowx0', 'AVCinfx0', 'AVCnecx0', 'AVCdunx0', 'AVCstrx0', 'AVCftrx0', 'AVChforx'] /* a random town has no picture of its own (AVTOWN); in the game a castle stands there */, tw = l.filter(o => /^(town|randomTown|monolith|subterraneanGate)/.test(o.type)), t1 = tw.length ? pics.roadHidden({ objects: tw.map(o => ({ x: o.x, y: o.y, animation: o.template.animation })), W: W1, H: H1, roots: rts.length ? rts : [roots.userDir, roots.installDir].filter(Boolean), share: 0.12 }) : null; if (t1) for (let c = 0; c < W1 * H1; c++) if (t1[c]) out[c] = 1;
		out.towns = l.filter(o => /^(town|randomTown)$/.test(o.type)).map(o => { const v = visitableCells(o.template, o.x, o.y)[0], keep = new Set(v ? [v[1] * W1 + v[0], (v[1] + 1) * W1 + v[0], (v[1] + 1) * W1 + v[0] - 1, (v[1] + 1) * W1 + v[0] + 1] : []), b = pics.roadHidden({ objects: CASTLES.map(a => ({ x: o.x, y: o.y, animation: a })), W: W1, H: H1, roots: rts.length ? rts : [roots.userDir, roots.installDir].filter(Boolean), share: 0.06 }), s = new Set(); for (let y = Math.max(0, o.y - 7); y <= Math.min(H1 - 1, o.y + 1); y++) for (let x = Math.max(0, o.x - 7); x <= Math.min(W1 - 1, o.x + 1); x++) { const c = y * W1 + x; if (b[c] && !keep.has(c)) { s.add(c); out[c] = 1; } } return s; });
		const gates1 = l.filter(o => /^(monolith|subterraneanGate)/.test(o.type)); out.gates = gates1.length ? pics.roadHidden({ objects: gates1.map(o => ({ x: o.x, y: o.y, animation: o.template.animation })), W: W1, H: H1, roots: rts.length ? rts : [roots.userDir, roots.installDir].filter(Boolean), share: 0.12 }) : null;
		for (const o of l) { const ok = new Set(allowedDirs(o.template).map(String)); for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + d[0], v = y + d[1]; if (!ok.has(String(d)) && u >= 0 && v >= 0 && u < W1 && v < H1) out[v * W1 + u] = 1; } } return out; };
	const swingRoads = !!(!zonePlan && params.biomes && params.biomes.mapPlan), swingAll = again => {
		if (!swingRoads || !levels[0] || !tilesByLevel[levels[0].name] || !plans[0]) return;
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0], wet = pl.p && pl.p.water, code = c => String(rows[(c / Wm) | 0][c % Wm]), parts = c => /^(..\d+[_|+-])(p[a-z]\d+[_|+-])?(.*)$/.exec(code(c)), unseen = undrawnRoad.size > 0, /* in the order of the map, as a drawn road is read: in the order they were laid the draws below fell on other tiles, and Off was another map than On */ cells = new Set([...undrawnRoad.keys()].sort((a, b) => a - b)), kinds = new Map();
		for (let c = 0; c < Wm * Hm; c++) { const q = parts(c); if (q && q[2]) { cells.add(c); kinds.set(c, q[2].slice(0, 2)); } }
		if (cells.size >= 12) {
			const shut = new Uint8Array(Wm * Hm), stay = new Uint8Array(Wm * Hm), put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
			for (let c = 0; c < Wm * Hm; c++) { const q = parts(c); if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) shut[c] = 1; if ((q && q[3]) || surfaceRiver.has(c)) { shut[c] = 1; stay[c] = 1; } const x = c % Wm, y = (c / Wm) | 0; if (!x || !y || x === Wm - 1 || y === Hm - 1) { shut[c] = 1; if (![!y || y === Hm - 1 ? [c - 1, c + 1] : [], !x || x === Wm - 1 ? [c - Wm, c + Wm] : []].flat().some(u => cells.has(u))) stay[c] = 1; } }
			for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y); for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...v]) put(shut, x, y);
				if (/^(monster|randomMonster)/.test(o.type)) { for (const [x, y] of v) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { put(shut, x + a, y + b); put(stay, x + a, y + b); } continue; } if (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) continue;
				for (const [x, y] of v) { put(stay, x, y); for (const [a, b] of allowedDirs(o.template)) { put(stay, x + a, y + b); if (/^(town|randomTown)$/.test(o.type)) for (const [i, j] of [[0, 1], [0, 2], [1, 1], [-1, 1]]) put(stay, x + a + i, y + b + j); } } }
			// scenery that may make way: plain, off the lines between two lands; and the pieces of ground one walks without a fight, by number
			const { isPlainScenery } = require('../biome/artpass'), wood = new Uint8Array(Wm * Hm), firm = new Uint8Array(Wm * Hm), over = new Map(), Zs = pl.zone; for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const p = isPlainScenery(o); for (const [x, y] of p ? blockingCells(o.template, o.x, o.y) : [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) { put(p ? wood : firm, x, y); if (p && x >= 0 && y >= 0 && x < Wm && y < Hm) { const c = y * Wm + x; if (!over.has(c)) over.set(c, []); over.get(c).push(o); } } }
			for (let c = 0; c < Wm * Hm; c++) if (wood[c]) { if (again || firm[c] || /^(wt|wa|rc)/.test(code(c)) || (parts(c) || [])[3]) { wood[c] = 0; continue; } const x = c % Wm, y = (c / Wm) | 0; for (let b = -2; b <= 2 && wood[c]; b++) for (let a = -2; a <= 2; a++) if (x + a < 0 || y + b < 0 || x + a >= Wm || y + b >= Hm || (Zs && Zs[(y + b) * Wm + x + a] !== Zs[c])) { wood[c] = 0; break; } }
			const ring1 = new Uint8Array(Wm * Hm), ground = new Int32Array(Wm * Hm).fill(-1); for (const o of objects) if ((o.l || 0) === 0 && o.template && /^(monster|randomMonster)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(ring1, x + a, y + b);
			// the scenery that shuts a land behind border guards never makes way for a road: the last roads had opened such a land beside its guard (seed 649725946, S882)
			if (objects.some(o => (o.l || 0) === 0 && o.type === 'borderGuard')) { const wall9 = new Uint8Array(Wm * Hm); for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) wall9[c] = 1;
				for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && (o.type === 'borderGuard' || !REMOVABLE_TYPES.has(o.type) || oneSided(o))) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) put(wall9, x, y);
				const nine = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => (c % Wm + a < 0 || c % Wm + a >= Wm || c + b * Wm < 0 || c + b * Wm >= Wm * Hm ? -1 : c + b * Wm + a))).filter(u => u >= 0), open9 = new Set(); for (const q of plans[0].playerStarts || []) { const t = objects.find(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4); if (t) for (const v of visitableCells(t.template, t.x, t.y)) for (const u of nine(v[1] * Wm + v[0])) if (!wall9[u]) open9.add(u); }
				if (open9.size) { const q = [...open9]; for (let h = 0; h < q.length; h++) for (const u of nine(q[h])) if (!wall9[u] && !open9.has(u)) { open9.add(u); q.push(u); } const stays = new Set(); for (let c = 0; c < Wm * Hm; c++) if (!wall9[c] && !open9.has(c)) for (const u of nine(c)) for (const o of over.get(u) || []) stays.add(o);
					for (const [c, l] of [...over]) if (l.some(o => stays.has(o))) { over.delete(c); wood[c] = 0; firm[c] = 1; } } }
			{ const no = c => over.has(c) || firm[c] || ring1[c] || /^(wt|wa|rc)/.test(code(c)) || (wet && wet[c]); let k = 0; for (let c0 = 0; c0 < Wm * Hm; c0++) { if (ground[c0] >= 0 || no(c0)) continue; const q = [c0]; ground[c0] = k; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && ground[u] < 0 && !no(u)) { ground[u] = k; q.push(u); } } k++; } }
			// no more roads to mines and other doors than the original of the map has, and of two arms side by side one (roadarms.js, S824)
			const lessArms = (road, open, soft, trail = null) => { const A = require('../biome/roadarms'), its = require('../biome/bodies').drawCharacter(params.seed), N1 = Wm * Hm, piece1 = new Int32Array(N1).fill(-1), gate1 = new Uint8Array(N1), door1 = new Uint8Array(N1), towns1 = []; let k = 0, land1 = 0;
				for (let s = 0; s < N1; s++) { if (/^(wt|wa|rc)/.test(code(s)) || (wet && wet[s])) continue; land1++; if (piece1[s] >= 0) continue; const g = code(s).slice(0, 2), q = [s]; piece1[s] = k; for (let h = 0; h < q.length; h++) for (const u of [q[h] % Wm ? q[h] - 1 : -1, q[h] % Wm < Wm - 1 ? q[h] + 1 : -1, q[h] - Wm, q[h] + Wm]) if (u >= 0 && u < N1 && piece1[u] < 0 && code(u).slice(0, 2) === g && !(wet && wet[u])) { piece1[u] = k; q.push(u); } k++; }
				for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || /^(monster|randomMonster)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o))) continue; const town = /^(town|randomTown)$/.test(o.type); for (const [x, y] of visitableCells(o.template, o.x, o.y)) { const l = [[0, 1], [0, 0], [-1, 1], [1, 1], [-1, 0], [1, 0], [0, -1]].filter(([a, b]) => x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm).map(([a, b]) => (y + b) * Wm + x + a); if (town) towns1.push(l); for (const c of town ? l : l.slice(0, 2)) (town ? gate1 : door1)[c] = 1; } }
				const base = { W: Wm, H: Hm, gate: c => !!gate1[c], door: c => !!door1[c], piece: c => piece1[c], towns: towns1, passes: (its.passes || [0])[0], rng: xorshift(((params.seed || 1) ^ (again ? 0x61a3 : 0x41a3)) >>> 0) }, goal = Math.round(its.arms[0] * land1 / 1000), a = A.spareArms({ ...base, cells: road, goal, least: (q => (q && q.roads === 'own' ? Math.round((q.roadGoal || 0) * land1 / 1000) : 0))((params.biomes || {}).mapPlan) }), b = A.oneOfTwo({ ...base, cells: a.cells, open: c => c % Wm > 0 && c % Wm < Wm - 1 && c >= Wm && c < N1 - Wm && open(c), soft, goal: Math.max(3, its.arms[2]) });
				if (trail) for (const [c, u] of b.from) if (!trail.has(c)) trail.set(c, u); if (a.off || b.joined) console.error(`[gen] the plan's roads to doors that are no castle's: ${a.was}, ${a.now} left (its original's number gives ${goal}), ${a.off} tile(s) taken up; road with another arm beside it ${b.was.toFixed(0)} percent, now ${b.now.toFixed(0)} (its original ${its.arms[2]}), ${b.joined} arm(s) led over to the other`); return b; };
			// a planned net has as many rings as its map drew, and few maps draw more than one
			// the road runs along every lane of a plan with lanes (S883)
			const lanes9 = params.biomes.mapPlan.lanes; let old9 = []; if (!again && lanes9 && Zs) { const l = require('../biome/mapplan').laneRoads(params.biomes.mapPlan, Wm, Hm, Zs, c => !firm[c] && !/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c]), c => (ring1[c] ? 3 : 0) + (cells.has(c) ? -0.4 : 0)); const kind0 = [...kinds.values()][0], old = new Set(cells), all = new Set([...cells, ...l]);
				// the net is the lanes' road and one road from each castle to it: with the older net left in, the rings opened after this took the lanes' own road up again (649725917)
				if (l.size) { const net = new Set(l), side4 = c => [c % Wm ? c - 1 : -1, c % Wm < Wm - 1 ? c + 1 : -1, c - Wm, c + Wm].filter(u => u >= 0 && all.has(u)); let lost = 0; for (const o of objects) { if ((o.l || 0) !== 0 || !/^(town|randomTown)$/.test(o.type) || !o.template) continue; const v = visitableCells(o.template, o.x, o.y)[0]; if (!v) continue; const s = [[0, 0], [0, 1], [-1, 1], [1, 1]].map(([a, b]) => (v[1] + b) * Wm + v[0] + a).find(c => all.has(c)); if (s === undefined) { lost++; continue; }
						const by = new Map([[s, -1]]), q = [s]; let hit = net.has(s) ? s : -1; for (let h = 0; h < q.length && hit < 0; h++) for (const u of side4(q[h])) if (!by.has(u)) { by.set(u, q[h]); if (net.has(u)) { hit = u; break; } q.push(u); } if (hit < 0) { lost++; continue; } for (let c = hit; c >= 0; c = by.get(c)) net.add(c); }
					old9 = [...old].filter(c => !net.has(c)); for (const c of old9) cells.delete(c); for (const c of net) if (!cells.has(c)) { cells.add(c); if (!kinds.has(c)) kinds.set(c, kind0); } { const door9 = new Uint8Array(Wm * Hm); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { put(door9, x, y); for (const [a, b] of allowedDirs(o.template)) put(door9, x + a, y + b); }
						const b9 = require('../biome/roadarms').noBoxes({ W: Wm, H: Hm, cells, door: c => !!door9[c] }); if (b9.off) { for (const c of [...cells]) if (!b9.cells.has(c)) { cells.delete(c); old9.push(c); } console.error(`[gen] small boxes of road at the lanes' ends: ${b9.boxes} opened, ${b9.off} tile(s)`); } }
					console.error(`[gen] the road along the lanes: ${l.size} tile(s), with the castles' roads ${net.size}, ${[...old].filter(c => !net.has(c)).length} of the older net taken up${lost ? `, ${lost} castle(s) NOT JOINED` : ''}`); } }
			const had = new Set([...cells, ...old9]) /* what is road on the map now, also what the lanes took the place of: it is wiped at the end */, keepR = lanes9 ? Math.max(2 * (lanes9.k - 1), params.biomes.mapPlan.rings || 0) : params.biomes.mapPlan.rings; if (!again && keepR !== undefined) { const doors = new Uint8Array(Wm * Hm); for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || /^(monster|randomMonster)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o))) continue; for (const [x, y] of visitableCells(o.template, o.x, o.y)) { put(doors, x, y); for (const [a, b] of allowedDirs(o.template)) put(doors, x + a, y + b); } }
				const r0 = require('../biome/roadswing').openRings({ W: Wm, H: Hm, cells, door: c => !!doors[c], stack: c => !!ring1[c], keep: keepR, rng: xorshift(((params.seed || 1) ^ 0x21f5b) >>> 0) }); for (const c of had) if (!r0.cells.has(c)) cells.delete(c); if (r0.from) console.error(`[gen] the plan's road net: ${r0.from} ring(s), ${r0.to} left (drawn ${keepR}), ${r0.off} tile(s) taken up`);
				const a0 = lessArms(cells, c => !shut[c], c => !!wood[c]); for (const c of [...cells]) if (!a0.cells.has(c)) cells.delete(c); for (const c of a0.cells) if (!cells.has(c)) { cells.add(c); let u = a0.from.get(c); while (u !== undefined && !kinds.has(u)) u = a0.from.get(u); kinds.set(c, u === undefined ? [...kinds.values()][0] : kinds.get(u)); } }
			const rng = xorshift(((params.seed || 1) ^ (again ? 0x2714d : 0x5714d)) >>> 0), RS = require('../biome/roadswing'), back = backsOf(), ground4 = { W: Wm, H: Hm, open: c => !shut[c] && !back[c], fixed: c => !!stay[c], soft: c => !!wood[c] && !stay[c] && !back[c], region: c => ground[c], rng }, seamT = (() => { const g = c => (/^(wt|wa|rc)/.test(code(c)) ? null : code(c).slice(0, 2)), out = new Uint8Array(Wm * Hm); for (let c = 0; c < Wm * Hm; c++) for (const u of [c % Wm < Wm - 1 ? c + 1 : -1, c + Wm < Wm * Hm ? c + Wm : -1]) if (u >= 0 && g(c) && g(u) && g(c) !== g(u)) out[c] = out[u] = 1; return out; })() /* a road crosses the line between two grounds and does not run along it: scenery stands there (S824) */, l1 = RS.relay({ ...ground4, dear: c => (seamT[c] ? 5 : 0), cells, ...(again ? { steep: 1.3 } : {}) }), ground5 = { ...ground4, open: c => ground4.open(c) && !seamT[c], soft: c => ground4.soft(c) && !seamT[c] }, r1 = RS.swing({ ...ground5, cells: l1.cells }), own4 = require('../biome/bodies').drawCharacter(params.seed), f1 = RS.formTo({ ...ground5, cells: r1.cells, goal: [own4.roadStraight, own4.roadSlant, own4.roadCorners] }), r = { ...r1, cells: f1.cells, from: new Map([...l1.from, ...r1.from, ...f1.from]), laid: l1.laid, kept: l1.kept }, was0 = RS.swing({ W: Wm, H: Hm, cells, open: () => false, fixed: () => true, rng: () => 0.5 }).before, kindOf1 = c => { for (let i = 0; i < 40 && c !== undefined; i++) { if (kinds.has(c)) return kinds.get(c); c = r.from.get(c); } return [...kinds.values()][0]; };
			// nobody walks through a building: a road ends at its own tile or passes beside it (S796), once the last pass that moves road is through. Mines, towns, gates and guards keep theirs, as on the originals
			const small = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster|town|randomTown|mine|abandonedMine|border|quest|garrison|randomGarrison)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))).flatMap(o => { const dirs = allowedDirs(o.template).filter(([a, d]) => !a !== !d).sort((p, q) => q[1] - p[1]); return blockingCells(o.template, o.x, o.y).filter(v => v[2] === 'A' && v[0] >= 0 && v[1] >= 0 && v[0] < Wm && v[1] < Hm).map(([x, y]) => ({ at: y * Wm + x, ...(/^(monolith|subterraneanGate)/.test(o.type) ? { portal: `${o.type}|${o.subtype}`, pic: new Set([-3, -2, -1, 0].flatMap(b => [-3, -2, -1, 0, 1, 2].map(a => [x + a, y + b])).filter(([u, v]) => u >= 0 && v >= 0 && u < Wm && v < Hm && (u !== x || v !== y) && ((back.gates && back.gates[v * Wm + u]) || (r => r !== undefined && /[VB]/.test(r))((o.template.mask[o.template.mask.length - 1 - (o.y - v)] || '')[(o.template.mask[0] || '').length - 1 - (o.x - u)]))).map(([u, v]) => v * Wm + u)) } : {}), sides: dirs.map(([a, d]) => [x + a, y + d]).filter(([u, v]) => u >= 0 && v >= 0 && u < Wm && v < Hm).map(([u, v]) => v * Wm + u) })); }), rngD = xorshift(((params.seed || 1) ^ 0x796d) >>> 0), led = [0, 0, 0]; const bareGates = () => { for (const d of small) if (d.portal) { const l = small.filter(q => q !== d && q.portal === d.portal); d.bare = /TwoWay|gate/i.test(d.portal) && l.length === 1 && !r.cells.has(l[0].at); } }; bareGates();
			const river1 = c => surfaceRiver.has(c) || !!(parts(c) || [])[3], dry1 = c => !firm[c] && !/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c]);
			/* over a river's tile only where there is no other way: the river step moves the river off it */ const endRoads = () => { const e = RS.endAtDoors({ W: Wm, H: Hm, cells: r.cells, doors: small, region: c => ground[c], soft: c => over.has(c) && dry1(c) && !river1(c), open: c => dry1(c) && !over.has(c), dear: c => (back[c] ? 6 : 0) + (ring1[c] ? 1 : 0) + (river1(c) ? 12 : 0), fixed: river1, stay: c => !!stay[c], rng: rngD }); r.cells = e.cells; for (const [c, u] of e.from) if (!r.from.has(c)) r.from.set(c, u); led[0] += e.led; led[1] += e.off; led[2] = e.left; return e.led; };
			// from one piece of ground to the next through one passage, or as many as the original of the map has (S850)
			const doors9 = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template && o.template.mask).map(o => { const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return [[0, 1], [0, 0], [-1, 1], [1, 1], [-1, 0], [1, 0], [0, -1], [-1, -1], [1, -1]].map(([a, b]) => [v[0] + a, v[1] + b]).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x); }), nets9 = RS.netsOf({ W: Wm, H: Hm, cells: old9.length ? cells : had, towns: doors9 });
			let passed = null, castled = [0, 0], free9 = null, soft9 = null; const onePass = () => { const its = own4.passes || [12, 1], pieceAt = new Int32Array(Wm * Hm).fill(-1); let k = 0; for (let s = 0; s < Wm * Hm; s++) { if (pieceAt[s] >= 0 || /^(wt|wa|rc)/.test(code(s)) || (wet && wet[s])) continue; const g = code(s).slice(0, 2), q = [s]; pieceAt[s] = k; for (let h = 0; h < q.length; h++) for (const u of [q[h] % Wm ? q[h] - 1 : -1, q[h] % Wm < Wm - 1 ? q[h] + 1 : -1, q[h] - Wm, q[h] + Wm]) if (u >= 0 && u < Wm * Hm && pieceAt[u] < 0 && code(u).slice(0, 2) === g && !(wet && wet[u])) { pieceAt[u] = k; q.push(u); } k++; }
				const ends = new Set(), houses = []; for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) { const at = []; for (const [x, y] of visitableCells(o.template, o.x, o.y)) { at.push(y * Wm + x); for (const [a, b] of allowedDirs(o.template)) if (!a !== !b && x + a >= 0 && x + a < Wm && y + b >= 0 && y + b < Hm) at.push((y + b) * Wm + x + a); } for (const c of at) ends.add(c); houses.push({ at, keep: /^(town|randomTown)$/.test(o.type) }); }
				// what a step asks about a tile does not change while it works: the answer is kept for the length of one call (140 seconds of a 252x252 map went into these questions, S952)
				const once9 = f => { const m = new Int8Array(Wm * Hm); return c => { const v = m[c]; if (v) return v > 0; const y = !!f(c); m[c] = y ? 1 : -1; return y; }; };
				const round9 = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => { const x = c % Wm + a, y = ((c / Wm) | 0) + b; return x >= 0 && y >= 0 && x < Wm && y < Hm ? y * Wm + x : -1; })), free1 = c => dry1(c) && !river1(c) && !back[c] && c % Wm > 0 && c % Wm < Wm - 1 && c >= Wm && c < Wm * (Hm - 1);
				free9 = c => free1(c) && !over.has(c); soft9 = c => free1(c) && over.has(c) && new Set(round9(c).map(u => (u < 0 ? -1 : ground[u])).filter(g => g >= 0)).size <= 1;
				const p = RS.onePassage({ W: Wm, H: Hm, cells: lessArms(r.cells, c => dry1(c) && !river1(c) && !back[c] && !over.has(c) && !ring1[c], soft9, r.from).cells, towns: doors9, piece: c => pieceAt[c], /* the outer lanes join the middle one at both ends, and castles come to it (S883) */ cap: Math.max(1, its[1]) + (lanes9 ? lanes9.k : 0), goal: Math.ceil(1.25 * its[0]) + (lanes9 ? 2 * lanes9.k : 0), houses, door: c => ends.has(c), open: once9(c => free1(c) && !over.has(c) && !ring1[c]), soft: once9(c => free1(c) && over.has(c) && round9(c).every(u => u < 0 || pieceAt[u] === pieceAt[c]) && new Set(round9(c).map(u => (u < 0 ? -1 : ground[u])).filter(g => g >= 0)).size <= 1), rng: rngD });
				// off the foot of any other building too: the landmark of the middle was set on a tile of the road (R4, seed 649725915 at 35,38)
				const bodies9 = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster|town|randomTown)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))).map(o => { const v = visitableCells(o.template, o.x, o.y); if (!v.length) return null; const own = new Set(v.map(([x, y]) => y * Wm + x)), l = blockingCells(o.template, o.x, o.y).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x).filter(c => !own.has(c)); return l.some(c => p.cells.has(c)) ? new Set(l) : null; }).filter(Boolean);
				const q9 = RS.clearOf({ W: Wm, H: Hm, cells: p.cells, pics: [...(back.towns || []), ...bodies9], piece: c => pieceAt[c], door: c => ends.has(c), open: once9(c => free1(c) && !over.has(c) && !ring1[c]), soft: once9(c => free1(c) && over.has(c) && new Set(round9(c).map(u => (u < 0 ? -1 : ground[u])).filter(g => g >= 0)).size <= 1), rng: rngD }); for (const [c, u] of q9.from) if (!p.from.has(c)) p.from.set(c, u); p.cells = q9.cells; castled = [q9.moved + q9.gone, q9.left];
				r.cells = p.cells; for (const [c, u] of p.from) if (!r.from.has(c)) r.from.set(c, u); passed = passed ? { ...p, was: passed.was, joined: passed.joined + p.joined, parted: passed.parted + p.parted } : p; }; if (again) onePass();
			const light = c => !planRange || !planRange[c]; /* the woods make way for a road, the ranges and the walls between two grounds do not (which piece stands on a tile is drawn anew after this: artpass.js) */
			const inW1 = (x, y) => (x >= 0 && y >= 0 && x < Wm && y < Hm ? y * Wm + x : -1); let idle = 0; if (again) { const doorAt = new Uint8Array(Wm * Hm), things = []; for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || /^(monster|randomMonster)/.test(o.type)) continue; const v = visitableCells(o.template, o.x, o.y); if (!v.length) continue; things.push([...blockingCells(o.template, o.x, o.y), ...v].filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x)); if (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) continue; for (const [x, y] of v) { put(doorAt, x, y); for (const [a, b] of allowedDirs(o.template)) if (!a !== !b) put(doorAt, x + a, y + b); } }
				const e = RS.openIdle({ W: Wm, H: Hm, cells: r.cells, door: c => !!doorAt[c], things, towns: objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template).map(o => blockingCells(o.template, o.x, o.y).map(([x, y]) => inW1(x, y)).filter(c => c >= 0)), fixed: river1 }); r.cells = e.cells; idle = e.opened; } endRoads();
			// a single tile left beside the road, with no door, stack, bridge or map edge at its end, is taken up (seed 640810032: before a castle, whose first tiles keep their road)
			let stubs = 0; if (again) { const by = new Uint8Array(Wm * Hm), four = c => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => c + b * Wm + a).filter(u => r.cells.has(u)); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o) && !/^(monster|randomMonster)/.test(o.type))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(by, x + a, y + b);
				for (const c of [...r.cells]) { const x = c % Wm, y = (c / Wm) | 0, l = four(c); if (l.length !== 1 || by[c] || !x || !y || x === Wm - 1 || y === Hm - 1 || surfaceRiver.has(c) || surfaceRiver.has(2 * c - l[0]) || four(l[0]).length < 3) continue; r.cells.delete(c); stubs++; } }
			// no road joins over a corner alone (M54, rule R3), and none ends aslant of a door (S281, R1): one open tile beside closes the step, best where it makes no square of four
			let squared = 0; if (again) { const inW = (x, y) => (x >= 0 && y >= 0 && x < Wm && y < Hm ? y * Wm + x : -1), okT = c => c >= 0 && !r.cells.has(c) && !firm[c] && !over.has(c) && !/^(wt|wa|rc)/.test(code(c)) && !(parts(c) || [])[3] && !surfaceRiver.has(c), square = c => [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([a, b]) => [[0, 0], [1, 0], [0, 1], [1, 1]].every(([i, j]) => { const u = inW(c % Wm + a + i, ((c / Wm) | 0) + b + j); return u === c || r.cells.has(u); }));
				for (const c of [...r.cells].sort((a, b) => a - b)) for (const d of [1, -1]) { const x = c % Wm, y = (c / Wm) | 0, p1 = inW(x + d, y), p2 = inW(x, y + 1); if (!r.cells.has(inW(x + d, y + 1)) || r.cells.has(p1) || r.cells.has(p2)) continue; const t = [p1, p2].filter(okT).sort((a, b) => square(a) - square(b) || back[a] - back[b])[0]; if (t !== undefined) { r.cells.add(t); squared++; } }
				for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || !/^(town|randomTown|mine|abandonedMine|monolith|subterraneanGate)/.test(o.type)) continue; const dirs = allowedDirs(o.template).map(String); for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { if ([[0, 0], [0, 1], [1, 0], [-1, 0], [0, -1]].some(([a, b]) => r.cells.has(inW(vx + a, vy + b)))) continue;
					for (const [a, b] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { if (!r.cells.has(inW(vx + a, vy + b))) continue; const t = [[0, b], [a, 0]].filter(d => dirs.includes(String(d))).map(([i, j]) => inW(vx + i, vy + j)).find(okT); if (t !== undefined) { r.cells.add(t); squared++; break; } } } }
				// and none runs a tile past the door it serves (R1: before a mine the last tile lay aslant of the door, the one before it right below)
				const doorsAt = new Set(), nigh = (c, k) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (Math.abs(a) + Math.abs(b) <= k && doorsAt.has(inW(c % Wm + a, ((c / Wm) | 0) + b))) return true; return false; }; for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) doorsAt.add(inW(x, y));
				for (const c of [...r.cells]) { const x = c % Wm, y = (c / Wm) | 0, l = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => inW(x + a, y + b)).filter(u => r.cells.has(u)); if (l.length === 1 && x && y && x < Wm - 1 && y < Hm - 1 && !nigh(c, 1) && nigh(c, 2) && nigh(l[0], 1) && !surfaceRiver.has(c)) { r.cells.delete(c); squared++; } }
			// every other end lies at a door too: one a tile short of it goes on to it (a stack had taken the tile when the road was laid), any other goes back to the door or the fork it had passed, up to six tiles (one ran two tiles past a sawmill, to a pile of wood)
			const fronts = new Set(doorsAt), side = c => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => inW(c % Wm + a, ((c / Wm) | 0) + b)).filter(u => u >= 0), on4 = c => side(c).filter(u => r.cells.has(u)), inHouse = new Set(small.map(d => d.at)) /* one road to a door (S796) */; for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { const l = allowedDirs(o.template).map(([a, b]) => [inW(x + a, y + b), a && b]), even = l.filter(([u, k]) => !k && (okT(u) || r.cells.has(u)));
				// straight beside the door, a corner only where nothing else is open (of 93 short spurs of the originals none ends aslant of its door)
				for (const [u] of even.length ? even : l) fronts.add(u); }
			// until none is left: where both arms of a fork went back, its stem is an end; and an end in a river is no bridge (649725916 at 20,91: the river moved away from the roads later)
			for (let was2 = -1; was2 !== squared || (endRoads() && led[0] < 400);) { was2 = squared; for (const e of [...r.cells]) { const x = e % Wm, y = (e / Wm) | 0; if (!r.cells.has(e) || on4(e).length !== 1 || !x || !y || x === Wm - 1 || y === Hm - 1 || fronts.has(e)) continue; const t = side(e).find(u => fronts.has(u) && okT(u) && !side(u).some(q => inHouse.has(q) && r.cells.has(q) && on4(q).length) && ![[1, 1], [-1, 1], [1, -1], [-1, -1]].some(([a, b]) => { const x1 = u % Wm + a, y1 = ((u / Wm) | 0) + b; return r.cells.has(inW(x1, y1)) && !r.cells.has(inW(x1, y1 - b)) && !r.cells.has(inW(x1 - a, y1)); })); if (t !== undefined) { r.cells.add(t); squared++; continue; }
				const arm = [e]; let from = e, c = on4(e)[0]; while (arm.length < 7 && !fronts.has(c) && !surfaceRiver.has(c)) { const n = on4(c).filter(u => u !== from); if (n.length !== 1) break; arm.push(c); from = c; c = n[0]; } if (arm.length < 7) { for (const u of arm) r.cells.delete(u); squared += arm.length; } } }
			// an end that is still at nothing, on an arm longer than those six tiles, joins the road that lies within five steps of it (R2: the first net left a gap of two tiles, seed 649725946 at 17,55), or the whole arm goes back to its fork or the last door on it (R1)
			const oneGround = c => new Set([-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => ground[c + b * Wm + a])).filter(g => g >= 0)).size <= 1, yields1 = c => c >= 0 && !r.cells.has(c) && !back[c] && (okT(c) || (over.has(c) && dry1(c) && !river1(c) && oneGround(c)));
			for (const e of [...r.cells]) { const x = e % Wm, y = (e / Wm) | 0; if (!r.cells.has(e) || on4(e).length !== 1 || !x || !y || x === Wm - 1 || y === Hm - 1 || fronts.has(e)) continue; const arm = [e]; let from = e, c = on4(e)[0]; while (arm.length < 60 && !fronts.has(c)) { const n = on4(c).filter(u => u !== from); if (n.length !== 1) break; arm.push(c); from = c; c = n[0]; }
				const own = new Set([...arm, c]), prev = new Map([[e, -1]]), q = [[e, 0]]; let hit = -1; for (let h = 0; h < q.length && hit < 0; h++) { const [w, n] = q[h]; for (const u of side(w)) { if (r.cells.has(u) && !own.has(u) && !inHouse.has(u)) { hit = w; break; } if (n >= 5 || prev.has(u) || !yields1(u)) continue; prev.set(u, w); q.push([u, n + 1]); } }
				if (hit >= 0) { for (let w = hit; w >= 0 && w !== e; w = prev.get(w)) { r.cells.add(w); squared++; } } else { for (const u of arm) r.cells.delete(u); squared += arm.length; } }
			// (a net parted by it may leave one end of a pair of portals with its road and the other without)
			onePass(); bareGates(); if (small.some(d => d.portal)) { const e = RS.endAtDoors({ W: Wm, H: Hm, cells: r.cells, doors: small.filter(d => d.portal && d.bare), region: c => ground[c], open: () => false, rng: rngD }); r.cells = e.cells; } endRoads();
			// two tiles that still meet over a corner alone are joined where a tree can make way (R3)
			for (const c of [...r.cells]) for (const d of [1, -1]) { const x = c % Wm, y = (c / Wm) | 0, p1 = inW(x + d, y), p2 = inW(x, y + 1); if (!r.cells.has(inW(x + d, y + 1)) || r.cells.has(p1) || r.cells.has(p2)) continue; const t = [p1, p2].filter(yields1)[0], o1 = inW(x + d, y + 1), own1 = [c, o1].find(q => doorsAt.has(q) && on4(q).length === 1); if (t !== undefined) { r.cells.add(t); squared++; } else if (own1 !== undefined) { r.cells.delete(own1); squared++; /* a mine's own tile: the road before its door is enough */ } }
			// as much road as the original's net has, through the parts of the lands it had left out (S824, the lead: "The original's road rings the whole map. Roads to towns and passages of every land, still none to mines")
			if (params.biomes.mapPlan.roads === 'net') { const A = require('../biome/roadarms'), ground9 = new Int32Array(Wm * Hm).fill(-1); let k9 = 0, land9 = 0; for (let s = 0; s < Wm * Hm; s++) { if (/^(wt|wa|rc)/.test(code(s)) || (wet && wet[s])) continue; land9++; if (ground9[s] >= 0) continue; const g = code(s).slice(0, 2), q = [s]; ground9[s] = k9; for (let h = 0; h < q.length; h++) for (const u of side(q[h])) if (ground9[u] < 0 && code(u).slice(0, 2) === g && !(wet && wet[u])) { ground9[u] = k9; q.push(u); } k9++; }
				// every passage gets a stack, and one within five tiles of a sawmill or an ore pit shuts it for the start that lives by it (seed 649725946 at 31,19)
				const plain9 = objects.filter(o => (o.l || 0) === 0 && o.type === 'mine' && o.template && /awmill|re ?[Pp]it/.test(o.subtype)).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean), shy9 = c => plain9.some(([x, y]) => Math.max(Math.abs(c % Wm - x), Math.abs(((c / Wm) | 0) - y)) <= 5);
				/* a road runs under a border guard as on the originals: the land behind it had lost its second way (649725946 at 54,4) */ const gate9 = new Set(objects.filter(o => (o.l || 0) === 0 && o.type === 'borderGuard' && o.template).map(o => inW(...visitableCells(o.template, o.x, o.y)[0])));
				const e = A.fullestRoads({ W: Wm, H: Hm, cells: r.cells, shy: shy9, open: c => (okT(c) && !back[c]) || (gate9.has(c) && !r.cells.has(c)), soft: c => over.has(c) && dry1(c) && !river1(c) && !back[c], piece: c => ground9[c], want: own4.roads * land9 / 1000, passes: Math.max(1, Math.round(4 / 3 * (own4.passes || [12])[0]) + (lanes9 ? 2 * lanes9.k : 0)) /* a third above the original's at most (the lead's bar) */, dear: c => (ring1[c] ? 4 : 0) + (fronts.has(c) ? 3 : 0) + (light(c) || !over.has(c) ? 0 : 5), rng: rngD }, { rngs: k => xorshift(((params.seed || 1) ^ (0x7a0d + 7919 * k)) >>> 0) });
				if (e.laid) { r.cells = e.cells; squared += e.tiles; for (const [c, u] of e.from) if (!r.from.has(c)) r.from.set(c, u); console.error(`[gen] through roads into the parts of the lands without one: ${e.laid}, ${e.tiles} tile(s); the farthest open tile from a road ${e.far.join(', now ')}; ${r.cells.size} tiles of road (its original's number gives ${(own4.roads * land9 / 1000).toFixed(0)}); draw ${e.draw + 1}, ${e.lone} land(s) with one passage`); } }
			// a road that passes a gold mine within four steps runs to its door (R13, S610)
			const stackAt = new Set(objects.filter(o => (o.l || 0) === 0 && o.template && /^(monster|randomMonster)/.test(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).map(([x, y]) => inW(x, y))));   // the mine's own guard stands before its door: the road runs under it
			for (const o of objects) { const town9 = /^(town|randomTown)$/.test(o.type); if ((o.l || 0) !== 0 || !(town9 || require('../biome/goldfront').isGold(o)) || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y)[0]; if (!v || r.cells.has(inW(...v))) continue; const f = allowedDirs(o.template).filter(([a, b]) => !a !== !b).sort((p, q) => q[1] - p[1]).map(([a, b]) => inW(v[0] + a, v[1] + b)).filter(c => c >= 0); if (f.some(c => r.cells.has(c))) continue; /* over open ground first, then through a tree or two that part nothing: four steps over corners are up to eight along the sides */ const opens = u => u >= 0 && (r.cells.has(u) || okT(u)), parts0 = c => { const l = [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => (a || b ? inW(c % Wm + a, ((c / Wm) | 0) + b) : -1))).filter(opens), q = l.slice(0, 1), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of l) if (!met.has(u) && Math.max(Math.abs(u % Wm - q[h] % Wm), Math.abs(((u / Wm) | 0) - ((q[h] / Wm) | 0))) <= 1) { met.add(u); q.push(u); } return met.size < l.length; }; let prev = null, hit = -1; for (const may1 of [okT, c => okT(c) || (over.has(c) && !r.cells.has(c) && dry1(c) && !river1(c) && !parts0(c)) /* where two grounds meet as well */]) { if (hit >= 0) break; prev = new Map(); const q = []; for (const c of f) if (okT(c) || (stackAt.has(c) && !back[c] && !over.has(c) && !r.cells.has(c) && !/^(wt|wa|rc)/.test(code(c)) && !river1(c))) { prev.set(c, [-1, 1]); q.push(c); } for (let h = 0; h < q.length && hit < 0; h++) { const [, n] = prev.get(q[h]); for (const u of side(q[h])) { if (r.cells.has(u) && !inHouse.has(u) && code(u).slice(0, 2) === code(q[h]).slice(0, 2) && f.some(d => Math.max(Math.abs(d % Wm - u % Wm), Math.abs(((d / Wm) | 0) - ((u / Wm) | 0))) <= (town9 ? 3 : 4))) { hit = q[h]; break; } if (n >= (town9 ? 5 : 8) || prev.has(u) || !may1(u) || back[u] || code(u).slice(0, 2) !== code(q[h]).slice(0, 2)) continue; prev.set(u, [q[h], n + 1]); q.push(u); } } }
				if (hit < 0) continue; let c = hit, last = hit; for (; c >= 0; c = prev.get(c)[0]) { r.cells.add(c); squared++; last = c; } if (side(last).includes(inW(...v))) r.cells.add(inW(...v)); }
			{ const e = RS.stepLong({ W: Wm, H: Hm, cells: r.cells, open: c => !back[c] && !ring1[c] && (okT(c) || (over.has(c) && dry1(c) && !river1(c) && !r.cells.has(c) && new Set([-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => ground[c + b * Wm + a])).filter(g => g >= 0)).size <= 1)), fixed: c => !!stay[c] }); if (e.stepped) { r.cells = e.cells; for (const [c, u] of e.from) if (!r.from.has(c)) r.from.set(c, u); squared += e.stepped; } } }
			// no way out and back round nothing
			if (again && free9) { const gates9 = new Set(doors9.map(l => l.find(c => r.cells.has(c))).filter(c => c !== undefined)); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !/^(monster|randomMonster|town|randomTown)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { gates9.add(y * Wm + x); gates9.add((y + 1) * Wm + x); } const e = require('../biome/roadarms').shortcuts({ W: Wm, H: Hm, cells: r.cells, open: c => free9(c) && !ring1[c], soft: c => soft9(c) && light(c) && !ring1[c], keep: c => gates9.has(c) || river1(c), /* before a castle; the road elsewhere on 649725946 is as the player has seen it */ at: (l => c => l.some(t => Math.max(Math.abs(t % Wm - c % Wm), Math.abs(((t / Wm) | 0) - ((c / Wm) | 0))) <= 2))(doors9.map(l => l[0]).filter(c => c !== undefined)) }); if (e.cut) { r.cells = e.cells; for (const [c, u] of e.from) if (!r.from.has(c)) r.from.set(c, u); squared += e.off; console.error(`[gen] ${e.cut} way(s) out and back round nothing taken straight, ${e.off} tile(s) less`); }
				// and no box or ladder of road that several of the last roads made side by side (649725946: rungs at 64 to 67, 6 to 11 beside the town; R8)
				const b9 = require('../biome/roadarms').noBoxes({ W: Wm, H: Hm, cells: r.cells, door: c => gates9.has(c), most: 36 }); if (b9.off) { r.cells = b9.cells; squared += b9.off; console.error(`[gen] small boxes of road among the last roads: ${b9.boxes} opened, ${b9.off} tile(s) less`); } }
			// the bends once more, for the arms led anew since the first time (S824: "the original's road goes diagonally, step by step, where ours turns at right angles"); trees and bushes make way, no mountain and no lake
			if (again && free9) { const at9 = new Set(small.map(d => d.at)), f2 = RS.formTo({ W: Wm, H: Hm, cells: r.cells, open: c => free9(c) && !seamT[c] && !ring1[c], soft: c => soft9(c) && !seamT[c] && !ring1[c] && light(c), region: c => ground[c], fixed: c => !!stay[c] || river1(c) || at9.has(c), rng: rngD, goal: [own4.roadStraight, own4.roadSlant, own4.roadCorners] });
				if ([...f2.cells].some(c => !r.cells.has(c))) { r.cells = f2.cells; for (const [c, u] of f2.from) if (!r.from.has(c)) r.from.set(c, u); squared++; f1.now = f2.now; }
				const l9 = RS.stepLong({ W: Wm, H: Hm, cells: r.cells, open: c => (free9(c) || (soft9(c) && light(c))) && !ring1[c] && !seamT[c], fixed: c => !!stay[c] || river1(c) || at9.has(c) }); if (l9.stepped) { r.cells = l9.cells; for (const [c, u] of l9.from) if (!r.from.has(c)) r.from.set(c, u); squared += l9.stepped; } /* and none dead straight for more than 18 tiles after it (R10) */ }
			// an end before a small building goes on to its own tile: stopped one short it reads as a road to nowhere (the lead, 2026-12-27; on the originals 310 of 489 roads at a door lie on the door's tile)
			if (again) for (const d of small) { if (r.cells.has(d.at) || d.bare) continue; const by4 = [1, -1, Wm, -Wm].map(k => d.at + k).filter(u => r.cells.has(u)); if (by4.length !== 1 || !d.sides.includes(by4[0]) || [1, -1, Wm, -Wm].filter(k => r.cells.has(by4[0] + k)).length !== 1) continue; const x = d.at % Wm; if ([[1, 1], [-1, 1], [1, -1], [-1, -1]].some(([a, b]) => { const u = d.at + b * Wm + a; return x + a >= 0 && x + a < Wm && r.cells.has(u) && !r.cells.has(d.at + a) && !r.cells.has(d.at + b * Wm); })) continue; r.cells.add(d.at); squared++; }
			// a door's tile between two arms that hang together beside it anyway gives its road up: the road passes the building and does not run through it (R136, S796)
			if (again) for (const d of small) { if (!r.cells.has(d.at)) continue; const side = c => [c % Wm ? c - 1 : -1, c % Wm < Wm - 1 ? c + 1 : -1, c - Wm, c + Wm], arms = side(d.at).filter(u => r.cells.has(u)); if (arms.length < 2) continue; const q = [arms[0]], met = new Map([[arms[0], 0], [d.at, 0]]); for (let h = 0; h < q.length; h++) if (met.get(q[h]) < 8) for (const u of side(q[h])) if (r.cells.has(u) && !met.has(u)) { met.set(u, met.get(q[h]) + 1); q.push(u); } if (arms.every(u => met.has(u))) { r.cells.delete(d.at); squared++; } }
			// the castles and towns that stood on one net before the steps stand on one after them, or the map says so as an error (S850: the lead, "let net(s) parted be an error, never a log line")
			if (again && free9) { const j9 = RS.rejoin({ W: Wm, H: Hm, cells: r.cells, towns: doors9, was: nets9, open: free9, soft: soft9, rng: rngD }); if (j9.joined) { r.cells = j9.cells; for (const [c, u] of j9.from) if (!r.from.has(c)) r.from.set(c, u); squared += j9.joined; console.error(`[gen] ${j9.joined} castle(s) or town(s) led back to the net they had`); } if (j9.left) console.error(`[gen] ERROR: the road net is parted, ${j9.left} castle(s) or town(s) lost the net they stood on`); }
			if (r.corners || r.bends || r.laid || r.calmed || r.spare || stubs || squared || led[0] || idle || had.size > cells.size) { const art = solveRoadTiles(r.cells, Wm, Hm, rng), was = had; for (const c of new Set([...was, ...r.cells])) { const w = art.get(c); if (unseen) { if (w) undrawnRoad.set(c, w); else undrawnRoad.delete(c); continue; } const q = parts(c); rows[(c / Wm) | 0][c % Wm] = q[1] + (w ? `${kindOf1(c)}${w.dir}${FLIP_CODES[w.flip]}` : '') + q[3]; }
				// what stood on the new road goes, and the rest of its tiles get a piece each again
				let through = 0; { const off = new Set(); for (const c of r.cells) for (const o of over.get(c) || []) off.add(o); if (off.size) { const { singleTemplate } = require('../biome/decor'), left = new Set(); for (const o of off) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) { const c = y * Wm + x; if (r.cells.has(c)) through++; else if (!(over.get(c) || []).some(q => !off.has(q))) left.add(c); }
					const keepO = objects.filter(o => !off.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); for (const c of left) for (let t = 0; t < 4; t++) { const t1 = singleTemplate(code(c).slice(0, 2), rng), at = t1 ? blockingCells(t1.tpl, 0, 0) : []; if (at.length !== 1) continue; const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; if (x < 0 || y < 0 || x >= Wm || y >= Hm) continue; objects.push({ instanceName: `${t1.type}_${x}_${y}_s`, l: 0, x, y, type: t1.type, subtype: t1.subtype, template: { animation: t1.tpl.animation, editorAnimation: '', mask: t1.tpl.mask } }); break; } } }
				if (pl.roadCells) pl.roadCells = new Set(r.cells); if (passed) console.error(`[gen] roads from one ground to the next: ${passed.was} passage(s), ${passed.now} left (its original has ${(own4.passes || [])[0]}, ${(own4.passes || [])[1]} between two at most), ${passed.joined} road(s) led to another passage, ${passed.parted} road(s) between buildings alone parted; ${castled[0]} road(s) led off a castle's picture at the end, ${castled[1]} stay`); console.error(`[gen] the roads swing${again ? ' once more, over the finished ground' : ''}: ${r.laid} stretch(es) laid anew, ${r.kept} kept, ${r.corners} corner(s) cut, ${r.bends} long stretch(es) bent, ${r.calmed} wave(s) taken out; in straight runs, on a slant, right angles to 100 tiles: ${f1.was.map(v => v.toFixed(0)).join(' ')}, now ${f1.now.map(v => v.toFixed(0)).join(' ')} (its original's ${own4.roadStraight} ${own4.roadSlant} ${own4.roadCorners}); right angles between two legs of four and more ${was0} at first; ${was.size} tiles, now ${r.cells.size}, ${through} tile(s) of scenery made way${stubs ? `, ${stubs} stub(s) taken up` : ''}${squared ? `, ${squared} corner(s) and door(s) closed with a tile` : ''}${led[0] || led[2] ? `, ${led[0]} road(s) led round a building they ran through (${led[1]} pass beside its door), ${led[2]} with no way round` : ''}${idle ? `, ${idle} ring(s) round nothing opened` : ''}`); } }
	};
	swingAll(false);
	// a town leans on scenery as the originals' towns do (S727, rule 5; townwoods.js): what is left of the apron kept clear round it, once everything stands. Classic's surface; scenery alone. A map with no scenery asked for keeps its aprons
	// And on a template whose settings ask for it (`lean`; Golems Aplenty, S730: 71 percent of the tiles above its castles are scenery, ours 34)
	const ownSet = (zonePlan && zonePlan.templateSettings) || {};
	// the shortest walk from each player's castle out of its land stays free of the trees the passes below set (S730: it had grown from 22 steps to 35 on the map with seed 1709038892)
	const waysOut = () => {
		const keep = new Set(), Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water; if (!ownSet.lean || !pl.zone) return keep;
		const shut = new Uint8Array(Wm * Hm), gates = []; for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) || (wet && wet[c])) shut[c] = 1;
		for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const soft = /^(monster|randomMonster)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o)), v = visitableCells(o.template, o.x, o.y); if (!soft) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...v]) if (x >= 0 && y >= 0 && x < Wm && y < Hm) shut[y * Wm + x] = 1; if (/^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && v.length) gates.push(v[0]); }
		for (const [gx, gy] of gates) {
			const z = pl.zone[gy * Wm + gx], from = (gy + 1) * Wm + gx, prev = new Map([[from, -1]]), q = [from]; let end = -1;
			for (let h = 0; h < q.length && end < 0; h++) { const x = q[h] % Wm, y = (q[h] / Wm) | 0; if (pl.zone[q[h]] !== z) { end = q[h]; break; } for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const u = x + a, w = y + b, n = w * Wm + u; if (u >= 0 && w >= 0 && u < Wm && w < Hm && !prev.has(n) && !shut[n]) { prev.set(n, q[h]); q.push(n); } } }
			for (let c = end; c >= 0; c = prev.get(c)) keep.add(c);
		}
		return keep;
	}, wayOut = waysOut();
	if ((!zonePlan || ownSet.lean) && Number((params.biomes || {}).decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name]) {
		const Wm = params.mapW, Hm = params.mapH, N = Wm * Hm, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, { singleTemplate } = require('../biome/decor'), T = require('../biome/townwoods');
		let ts = (Math.imul((Number(params.seed) || 1) ^ 0x727a5, 0x9e3779b1) >>> 0) || 1; const rng = () => { ts = (ts + 0x6D2B79F5) >>> 0; let t = ts; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const code = c => rows[(c / Wm) | 0][c % Wm], taken = new Uint8Array(N), ring = new Uint8Array(N), hold = new Uint8Array(N), scen = new Uint8Array(N), put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
		const round = (g, x, y) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(g, x + a, y + b); };
		for (let c = 0; c < N; c++) { if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = 1; if (/^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) round(hold, c % Wm, (c / Wm) | 0); }
		const towns = [], { isPlainScenery } = require('../biome/artpass');
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
			const cells = blockingCells(o.template, o.x, o.y), gate = visitableCells(o.template, o.x, o.y), stack = /^(monster|randomMonster)/.test(o.type), soft = stack || (REMOVABLE_TYPES.has(o.type) && !oneSided(o) && o.type !== 'boat');   // a boat's shore stays open (below)
			for (const [x, y] of cells) put(soft ? hold : taken, x, y); if (isPlainScenery(o)) for (const [x, y] of cells) put(scen, x, y);
			for (const [x, y] of gate) { put(soft ? hold : taken, x, y); put(hold, x, y); if (stack) { round(hold, x, y); round(ring, x, y); } else if (!soft) for (const [a, b] of allowedDirs(o.template)) put(hold, x + a, y + b); }
			if (/^(town|randomTown)$/.test(o.type)) towns.push({ cells: cells.filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x), gate: gate.map(([x, y]) => y * Wm + x) });
		}
		for (const c of [...landings(), ...wayOut]) hold[c] = 1;
		const joined = open => cells => T.staysJoined({ W: Wm, H: Hm, open, cells }), walk = joined(c => !taken[c]), noFight = joined(c => !taken[c] && !ring[c]);
		const r = T.leanTowns({ W: Wm, H: Hm, towns, rng, open: c => !taken[c], scenery: c => !!scen[c], hold: c => !!hold[c], accepts: cells => walk(cells) && noFight(cells),
			lay: c => { const t = singleTemplate(code(c).slice(0, 2), rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return false;
				// a one-tile piece may block the tile beside its foot: the foot goes where the tile asked for is the one it blocks
				const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; if (x < 0 || y < 0 || x >= Wm || y >= Hm) return false; taken[c] = 1; scen[c] = 1; objects.push({ instanceName: `${t.type}_${x}_${y}_0`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; } });
		const sum = k => r.reduce((a, t) => a + t[k], 0); if (r.length) console.error(`[gen] towns against scenery: ${r.length} town(s), ${(100 * sum('before') / sum('ring')).toFixed(0)} to ${(100 * sum('after') / sum('ring')).toFixed(0)} percent of the tiles round them (drawn ${(100 * r.reduce((a, t) => a + t.want, 0) / r.length).toFixed(0)}; refused: ${sum('held')} held, ${sum('ways')} would cut a way, ${sum('piece')} no piece)`);
	}
	// on an open field a dwelling of level 4 or more is not entered past its stack (biome/dwellfront.js, S055); before the woods, which keep off the stacks' rings, and on a planned map once more at the end: its woods are shaped
	// tile by tile after this and its stacks counted, and 29 in 100 fronts stood open again (test/dwelling-front-guard.test.js, 2026-12-26)
	// The second time the dear pieces too (S166, S050, R40: "all approaches blocked by loot, blockers or a guard's one-tile ring"): 11 of 114 on planned maps could be taken from behind, the stack right beside them. Only those with a stack
	// beside them, by scenery or by that stack a tile on, never by a new one: which piece has a guard at all is settled earlier (guardhigh.js)
	const DEAR = /^(randomArtifactRelic|randomArtifactMajor|pandoraBox|artifact|spellScroll)$/;
	// and on every level of a template's map (S811: Coldshadow's high dwellings stand on both); Classic's open field is the surface's alone
	const highFronts = (again, li = 0, last = false) => { const dw = !!params.biomes && Number(params.biomes.guardDwellings) !== 0, dear = again && !!params.biomes && (params.biomes.guardTreasure === undefined || Number(params.biomes.guardTreasure) !== 0); /* and once on a template whose settings ask for it (`dwellFront`): 6 of 11 Golem Factories were entered past their stack (S055, S730) */ if ((last || (zonePlan ? ownSet.dwellFront && !again : params.biomes && ((params.biomes.openGround && params.biomes.openGround.field) || params.biomes.mapPlan))) && (dw || dear) && levels[li] && tilesByLevel[levels[li].name] && plans[li] && plans[li].zone) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[li].name], pl = plans[li], wet = pl.p && pl.p.water, code = c => rows[(c / Wm) | 0][c % Wm], isRoad = c => /^..\d+[_|+-]./.test(code(c)) || (li === 0 && undrawnRoad.has(c));
		const { coverFronts } = require('../biome/dwellfront'), { stepsHeld, holdsFrom, watchedBy } = require('../biome/stepguard'), { staysJoined } = require('../biome/openfield'), { singleTemplate } = require('../biome/decor'), { xorshift } = require('../wfc/solver');
		const isStack = o => /^(monster|randomMonster)/.test(o.type), inb = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm, rng = xorshift(((Number(params.seed) || 1) ^ (again ? 0x3a77 : 0x55d4)) >>> 0 || 1);
		const taken = new Uint8Array(Wm * Hm), loot = new Uint8Array(Wm * Hm), gate = new Uint8Array(Wm * Hm), stacks = [], dwellings = [], pieces = [], cheap = [], doors = []; for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = OCCUPIED;
		for (const o of objects) {
			if ((o.l || 0) !== li || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y);
			if (isStack(o)) { const [x, y] = v[0] || [o.x, o.y]; stacks.push({ o, x, y, dx: x - o.x, dy: y - o.y }); continue; }
			const own = blockingCells(o.template, o.x, o.y), g = REMOVABLE_TYPES.has(o.type) && !oneSided(o) ? loot : taken; for (const [x, y] of [...own, ...v]) if (inb(x, y)) g[y * Wm + x] = OCCUPIED;
			if (!v.length) continue; const front = v.flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * Wm + x), d = { front, o, at: v[0][1] * Wm + v[0][0] }; doors.push(d);
			if (/^(town|randomTown|monolith|subterraneanGate)/.test(o.type)) for (const c of front) gate[c] = 1;
			// and the second row before a town's gate stays open too (S953): no scenery and no stack of this pass on it
			if (/^(town|randomTown)$/.test(o.type)) for (const [x, y] of v) for (let a = -1; a <= 1; a++) if (inb(x + a, y + 2)) gate[(y + 2) * Wm + x + a] = 1;
			if (/^creatureGenerator/.test(o.type)) { d.level = Math.max(dwellingLevels.get(`${o.type}|${o.subtype}`) || 0, zonePlan && (ownSet.extraDwellings || []).some(q => q.subtype === o.subtype) ? 4 : 0);   // a Golem Factory is listed by its first creature, a stone golem
				if (dw && d.level >= 4) dwellings.push(d); }
			if (dear && DEAR.test(o.type)) pieces.push(d); else if (dear && own.length === 1 && /^(resource|randomResource|treasureChest|campfire)$/.test(o.type)) cheap.push(d);
		}
		const shore = li === 0 ? landings() : new Set(), shim = { zone: pl.zone, p: pl.p, openings: pl.openings, openMask: pl.openMask, objects }, near = (c, x, y) => Math.max(Math.abs(c % Wm - x), Math.abs(((c / Wm) | 0) - y)) <= 1, ringOf = (x, y) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => [x + a, y + b])).filter(([u, v]) => inb(u, v)).map(([u, v]) => v * Wm + u);
		const walk = cells => staysJoined({ W: Wm, H: Hm, open: c => !taken[c], cells }), calm = but => c => !taken[c] && !stacks.some(q => q !== but && near(c, q.x, q.y)), name = o => `${o.type}_${o.x}_${o.y}_${li}`, open = c => !taken[c] && !loot[c];
		// the ground walked without a fight hangs together without these tiles, but for an empty corner of at most NOOK tiles, which is reached past the stack from now on
		const NOOK = 12, quiet = cells => {
			const free = calm(null), gone = new Set(cells); if (staysJoined({ W: Wm, H: Hm, open: free, cells })) return true;
			const rim = new Set(cells.flatMap(c => ringOf(c % Wm, (c / Wm) | 0)).filter(n => !gone.has(n) && free(n))), door = c => gate[c] || loot[c] || isRoad(c) || doors.some(d => d.front.includes(c)); let large = 0;
			while (rim.size) { const s0 = rim.values().next().value, seen = new Set([s0]), q = [s0]; let bad = false; for (let h = 0; h < q.length && q.length <= NOOK; h++) { if (door(q[h])) bad = true; for (const n of ringOf(q[h] % Wm, (q[h] / Wm) | 0)) if (!seen.has(n) && !gone.has(n) && free(n)) { seen.add(n); q.push(n); } }
				if (q.length > NOOK) { if (++large > 1) return false; const first = q.slice(); for (let h = 0; h < first.length && rim.size; h++) for (const n of ringOf(first[h] % Wm, (first[h] / Wm) | 0)) if (!gone.has(n) && free(n) && !seen.has(n)) { seen.add(n); first.push(n); } } else if (bad) return false;
				for (const n of [...rim]) if (seen.has(n)) rim.delete(n); }
			return true; };
		const kept = { road: 0, door: 0, way: 0, walk: 0 }, how = { W: Wm, H: Hm, stacks, open, place: g => { g.o.x = g.x - g.dx; g.o.y = g.y - g.dy; g.o.instanceName = name(g.o); },
			// not on a road nor into its way, not at a town's gate, and no pickup under its picture (the tiles left of it and above)
			spot: (c, g) => { const x = c % Wm, y = (c / Wm) | 0; return x > 0 && y > 0 && !isRoad(c) && !shore.has(c) && !loot[c - 1] && !loot[c - Wm] && !loot[c - Wm - 1] && !ringOf(x, y).some(n => gate[n] || (isRoad(n) && !(g && near(n, g.x, g.y)))); },
			watched: g => watchedBy(shim, li, g.o).map(t => t.map(([x, y]) => y * Wm + x)), holds: g => { const s = stepsHeld(shim, li, Wm, Hm, taken, g.o);return (x, y) => holdsFrom(s, x, y, Wm); },
			joined: (g, x, y) => { const free = calm(g); return staysJoined({ W: Wm, H: Hm, open: free, cells: ringOf(x, y).filter(free) }); },
			// no road, no gate, and every building keeps a way in
			closes: cells => { const no = cells.some(c => isRoad(c) || gate[c]) ? 'road' : cells.some(c => shore.has(c)) ? 'way' : cells.some(c => doors.some(d => d.front.includes(c) && !d.front.some(q => open(q) && !cells.includes(q)))) ? 'door' : !walk(cells) ? 'way' : !quiet(cells) ? 'walk' : ''; if (no) kept[no]++; return !no; },
			close: c => { const t = singleTemplate(code(c).slice(0, 2), rng) || singleTemplate('gr', rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return false; const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1]; if (!inb(x, y)) return false;
				taken[c] = OCCUPIED; objects.push({ instanceName: `${t.type}_${x}_${y}_${li}`, l: li, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; },
			post: (x, y, like) => { const o = { ...like.o, x: x - like.dx, y: y - like.dy }; delete o._joinGuard; if (o.options) o.options = { ...o.options }; o.instanceName = name(o); objects.push(o); return { o, x, y, dx: like.dx, dy: like.dy }; } }, r = coverFronts({ ...how, dwellings });
		// a stack that moves for one piece keeps what it holds shut of the others
		const behind = pieces.filter(d => stacks.some(q => d.front.some(c => near(c, q.x, q.y)))), refused = () => Object.values(kept).reduce((a, b) => a + b, 0), no0 = refused(), b = behind.length ? coverFronts({ ...how, dwellings: behind, post: null, watched: (g, d) => how.watched(g).concat(behind.filter(q => q !== d).map(q => q.front.filter(c => open(c) && near(c, g.x, g.y))).filter(t => t.length)) }) : { fronts: 0 };
		// One in a narrow way stays open: its stack holds one side of it, the other is the only way through (10 of those 11). It trades places with the nearest cheap piece of its land that lies shut on every side behind a stack, and the two
		// stacks trade strength, so each piece keeps the guard it was worth: none that holds a way between two lands, a dwelling or another dear piece, but where the other stack is strong enough as it is both stay
		let traded = 0; if (b.left) { const held = c => stacks.some(q => near(c, q.x, q.y)), by = d => stacks.find(q => near(d.at, q.x, q.y)) || stacks.find(q => d.front.some(c => near(c, q.x, q.y))), from = d => JSON.stringify(d.o.template.visitableFrom || 0), far = (a, z) => Math.max(Math.abs(a % Wm - z % Wm), Math.abs(((a / Wm) | 0) - ((z / Wm) | 0)));
			const LEVELS = [0, 90, 190, 340, 620, 1000, 2100, 5000], worth = g => LEVELS[Number((/Level(\d)/.exec(g.o.type) || [])[1] || 0)] * (Number((g.o.options || {}).amount) || 12), strong = (h, g) => worth(h) >= 0.75 * worth(g), bound = (g, but) => stepsHeld(shim, li, Wm, Hm, taken, g.o).length > 0 || dwellings.concat(pieces).some(d => d !== but && d.front.some(c => near(c, g.x, g.y))), shutIn = d => { const f = d.front.filter(open); return f.length > 0 && f.every(held); };
			for (const d of behind.filter(d => d.front.some(c => open(c) && !held(c)) && blockingCells(d.o.template, d.o.x, d.o.y).length === 1)) {
				const g = by(d), q = cheap.filter(q => pl.zone[q.at] === pl.zone[d.at] && from(q) === from(d) && shutIn(q)).sort((a, z) => far(a.at, d.at) - far(z.at, d.at)).find(q => by(q) === g || strong(by(q), g) || (!bound(g, d) && !bound(by(q)))); if (!q) continue; const h = by(q);
				if (h !== g && !strong(h, g)) for (const k of ['type', 'subtype', 'options', 'guardCreature', 'template']) { const a = g.o[k], z = h.o[k]; if (z === undefined) delete g.o[k]; else g.o[k] = z; if (a === undefined) delete h.o[k]; else h.o[k] = a; }
				[d.o.x, d.o.y, q.o.x, q.o.y] = [q.o.x, q.o.y, d.o.x, d.o.y]; [d.front, d.at, q.front, q.at] = [q.front, q.at, d.front, d.at]; for (const o of [d.o, q.o, g.o, h.o]) o.instanceName = name(o); traded++; } }
		if (b.fronts) console.error(`[gen] dear pieces with a stack beside them: ${behind.length}, ${b.fronts} open from behind: ${b.closed} tile(s) closed with scenery (${refused() - no0} refused), ${b.moved} stack(s) moved, ${traded} traded places with a cheap one behind a stack, ${b.left - traded} left`);
		if (r.fronts) console.error(`[gen] ${zonePlan || last ? `dwelling fronts, level ${li}` : 'Open Country'}: ${dwellings.length} dwelling(s) of level 4 and up, ${r.fronts} entered past the stack: ${r.closed} tile(s) closed with scenery (refused: ${kept.road} on a road or at a gate, ${kept.door} the last way in of a building, ${kept.way} the only way, ${kept.walk} the only way without a fight), ${r.moved} stack(s) moved, ${r.posted} set, ${r.left} front(s) left${again ? ', once more at the end' : ''}`);
	} };
	for (let li = 0; li < (zonePlan ? levels.length : 1); li++) highFronts(false, li);
	// stacks that guard nothing go, on neutral land and never at a way between two lands (biome/idlestacks.js, R46, S730)
	// on every template since S811 (a template's settings keep them with `idleStacks: true`), and on each level
	if (zonePlan && ownSet.idleStacks !== true && Number((params.biomes || {}).guardTreasure) !== 0) {
		const asked = Number((params.biomes || {}).guardShare), more = Number((params.biomes || {}).guardDensity);
		if (!(asked < 1) && !(more > 1)) for (let li = 0; li < levels.length; li++) {   // a player who asks for roaming monsters, or for more of them, keeps them
			const pl = plans[li], rows = tilesByLevel[levels[li].name]; if (!pl || !pl.zone || !rows) continue;
			const Wm = params.mapW, wet = pl.p && pl.p.water, starts = new Set((pl.zoneMeta || []).map((m, z) => (m && (m.ownerColor || (m.spec && /^(playerStart|cpuStart)$/.test(m.spec.type))) ? z : -1)).filter(z => z >= 0));
			const here = objects.filter(o => (o.l || 0) === li), dry = c => !/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) && !(wet && wet[c]);
			// a way's own stack stays while its ring shuts the way; one whose way scenery has closed since stands there for nothing like any other (seed 872453: three tiles inside a land, nothing near it)
			const { staysJoined } = require('../biome/openfield'), body = new Uint8Array(Wm * params.mapH);
			for (const o of here) if (o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type) && !REMOVABLE_TYPES.has(o.type)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (x >= 0 && y >= 0 && x < Wm && y < params.mapH) body[y * Wm + x] = 1;
			const shutsWay = c => { const r = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < params.mapH) r.push(y * Wm + x); } const mine = new Set(r); return !staysJoined({ W: Wm, H: params.mapH, open: n => dry(n) && !body[n] && !mine.has(n), cells: r }); };
			const gates = here.filter(o => /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => { const v = visitableCells(o.template, o.x, o.y)[0]; return v ? allowedDirs(o.template).map(([a, b]) => [v[0] + a, v[1] + b]) : []; });
			// VCMI's own maps of Headquarters, Jebus Cross, Coldshadow's Fantasy and Golems Aplenty leave 6 to 8 of 100 stacks closing nothing, so as many stay: those nearest a road, a mine or a resource pile
			const near = []; for (let c = 0; c < Wm * params.mapH; c++) if (/^..\d+[_|+-]./.test(rows[(c / Wm) | 0][c % Wm]) || (li === 0 && undrawnRoad.has(c))) near.push([c % Wm, (c / Wm) | 0]);
			for (const o of here) if (/^(mine|abandonedMine|resource|randomResource)$/.test(o.type) && o.template) for (const v of visitableCells(o.template, o.x, o.y)) near.push(v);
			const gone = new Set(require('../biome/idlestacks').idleStacks({ W: Wm, H: params.mapH, objects: here, zone: c => pl.zone[c], ground: dry, starts: gates, keep: 0.07, near,
				may: (o, c) => !o._joinGuard && !starts.has(pl.zone[c]) && (!o.doorway || !shutsWay(c)) }));
			if (gone.size) { const keep = objects.filter(o => !gone.has(o)); objects.length = 0; objects.push(...keep); console.error(`[gen] level ${li}: stacks that guard nothing: ${gone.size} taken off`); }
		}
	}
	// loose treasure in twos and threes at the feet of woods and buildings (biome/lootnooks.js, S730), before the groves, which come up round it
	if (zonePlan && ownSet.lootNooks && levels[0] && tilesByLevel[levels[0].name] && plans[0] && plans[0].zone) {
		const Wm = params.mapW, rows = tilesByLevel[levels[0].name], wet = plans[0].p && plans[0].p.water, code = c => rows[(c / Wm) | 0][c % Wm];
		let ns = (Math.imul((Number(params.seed) || 1) ^ 0x730c9, 0x9e3779b1) >>> 0) || 1; const rng = () => { ns = (ns + 0x6D2B79F5) >>> 0; let t = ns; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const r = require('../biome/lootnooks').gatherLoot({ W: Wm, H: params.mapH, objects, rng, zone: c => plans[0].zone[c], beside: ownSet.lootNooks.beside, leaning: ownSet.lootNooks.leaning, limits: (ownSet.startRing && ownSet.startRing.loot) || [], patch: (ownSet.startRing && ownSet.startRing.patch) || null, most: ownSet.lootNooks.most || null,
			ground: c => { const s = code(c).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; }, road: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), river: c => surfaceRiver.has(c) });
		const pc = v => (100 * v).toFixed(0); console.error(`[gen] loose treasure in nooks: ${r.out} piece(s) farther out from the start castles, ${r.thinned} out of patches too thick near them${r.thick ? ` (one of ${r.thick} left)` : ''}, ${r.moved} moved a few steps; beside another piece ${pc(r.beside[0])} to ${pc(r.beside[1])} percent, walls on four sides and more ${pc(r.leaning[0])} to ${pc(r.leaning[1])} percent${r.parted || r.heaps ? `; ${r.parted} taken from heaps and rows too large, ${r.heaps} left there` : ''}`);
	}
	// where the player sets loot or monsters, his value rules, and no template's own number for what a start finds without a fight (S358, S881)
	const ownTake = !(params.leversSet || []).some(k => /^(artifact|pickup|resource|mine|starterMines|dwelling|richPlacement|highLoot|lowLoot|monster|stackScale|guard|choke|lootGuard)/.test(k));
	// a start's loose treasure as near its castle as on the template's own maps (biome/nearloot.js, S881)
	if (zonePlan && ownTake && ownSet.freeTake && ownSet.freeTake.steps) for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name], Wm = params.mapW, wet = li === 0 && plans[0] && plans[0].p && plans[0].p.water; if (!rows || !plans[li]) continue; const code = c => rows[(c / Wm) | 0][c % Wm], kinds = c => require('../rulecheck/sight').tileLayers(code(c)), RIVER = /^(rw|ri|rm|rl|ra|lr|ww|ut|pw|sr)$/;
		const gates = objects.filter(o => (o.l || 0) === li && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean); if (!gates.length) continue;
		const behind = new Set(castleClear(li)), r = require('../biome/nearloot').nearLoot({ W: Wm, H: params.mapH, objects: objects.filter(o => (o.l || 0) === li), gates, aims: ownSet.freeTake.steps, shut: c => behind.has(c), rng: xorshift(((params.seed || 1) ^ 0x88100 ^ (li * 7919)) >>> 0),
			ground: c => { const s = code(c).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; }, road: c => kinds(c).some(k => !RIVER.test(k)) || (li === 0 && undrawnRoad.has(c)), river: c => kinds(c).some(k => RIVER.test(k)) });
		const last = Object.keys(ownSet.freeTake.steps).pop(); console.error(`[gen] level ${li}: loose treasure nearer its castle: ${r.moved} piece(s) moved; within ${last} steps ${r.starts.map(s => `${s[last][0]} to ${s[last][1]} of ${s[last][2]}`).join(', ')}`);
	}
	// the ring round a start castle is watched as on the template's original (biome/startwatch.js, S829)
	const watchRing = again => {
		if (!(zonePlan && ownSet.startRing && ownSet.startRing.stacks && Number((params.biomes || {}).guardTreasure) !== 0 && levels[0] && tilesByLevel[levels[0].name] && plans[0] && plans[0].zone)) return;
		const Wm = params.mapW, rows = tilesByLevel[levels[0].name], wet = plans[0].p && plans[0].p.water, code = c => rows[(c / Wm) | 0][c % Wm], isStack = o => /^(monster|randomMonster)/.test(o.type);
		let gs = (Math.imul((Number(params.seed) || 1) ^ (again ? 0x829a5 : 0x829a1), 0x9e3779b1) >>> 0) || 1; const rng = () => { gs = (gs + 0x6D2B79F5) >>> 0; let t = gs; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const gates = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean);
		const r = require('../biome/startwatch').watchStarts({ W: Wm, H: params.mapH, objects, gates, rng, zone: c => plans[0].zone[c], want: { ...ownSet.startRing.stacks, ...(ownTake ? {} : { free: null }), most: (ownSet.lootNooks && ownSet.lootNooks.most) || null },
			ground: c => { const s = code(c).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; }, road: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c),
			worth: o => { const c = isStack(o) && registry.get(o.guardCreature || o.subtype); return c ? c.aiValue * ((o.options && o.options.amount) || 1) : 0; },
			post: (like, x, y) => { const v = visitableCells(like.template, like.x, like.y)[0] || [like.x, like.y], o = { ...like, x: x - (v[0] - like.x), y: y - (v[1] - like.y) }; delete o._joinGuard; delete o.doorway; if (o.options) o.options = { ...o.options }; o.instanceName = `${o.type}_${o.x}_${o.y}_0`; objects.push(o); return o; },
			move: (o, dx, dy) => { o.x += dx; o.y += dy; o.instanceName = `${o.type}_${o.x}_${o.y}_0`; },
			veiled: (behind => c => behind.has(c))(new Set(castleClear(0))),
			trade: (a, b) => { const [p, q] = [a, b].map(o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]), dx = q[0] - p[0], dy = q[1] - p[1]; a.x += dx; a.y += dy; b.x -= dx; b.y -= dy; for (const o of [a, b]) o.instanceName = `${o.type}_${o.x}_${o.y}_0`; },
			lay: c => { const { singleTemplate } = require('../biome/decor'), t = singleTemplate(code(c).slice(0, 2), rng) || singleTemplate('gr', rng), f = t ? blockingCells(t.tpl, 0, 0) : []; if (f.length !== 1) return false; const x = c % Wm - f[0][0], y = ((c / Wm) | 0) - f[0][1]; if (x < 0 || y < 0 || x >= Wm || y >= params.mapH) return false;
				objects.push({ instanceName: `${t.type}_${x}_${y}_0`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true; } });
		console.error(`[gen] the ring round the start castles${again ? ', again with the groves on the lawns' : ''}: ${r.posted} stack(s) set, ${r.closed} tile(s) closed with scenery${r.traded ? `, ${r.traded} free chest(s) changed places with a pile behind a stack` : ''}${r.handed ? `, ${r.handed} loose piece(s) of richer starts handed on to other lands` : ''}; within ${ownSet.startRing.stacks.within} tiles ${r.starts.map(s => `${s[0]} to ${s[1]}`).join(', ')}; free take ${r.starts.map(s => `${s[2]} to ${s[3]}`).join(', ')}`);
	};
	watchRing(false);
	// a template's original has its groves on the lawns too (biome/templatelawns.js, S730); fewer where the Scenery slider asks for less
	if (zonePlan && ownSet.scenery && ownSet.scenery.bare !== undefined && Number((params.biomes || {}).decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name]) {
		const Wm = params.mapW, rows = tilesByLevel[levels[0].name], wet = plans[0] && plans[0].p && plans[0].p.water, code = c => rows[(c / Wm) | 0][c % Wm], much = Number((params.biomes || {}).decorDensity);
		let ls = (Math.imul((Number(params.seed) || 1) ^ 0x730b1, 0x9e3779b1) >>> 0) || 1; const rng = () => { ls = (ls + 0x6D2B79F5) >>> 0; let t = ls; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const r = require('../biome/templatelawns').dressLawns({ W: Wm, H: params.mapH, objects, rng, shore: new Set([...landings(), ...wayOut]), isScenery: require('../biome/artpass').isPlainScenery, backs: ownSet.lean ? objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template && o.template.mask).map(o => blockingCells(o.template, o.x, o.y)) : [], bare: ownSet.scenery.bare + (much < 1 ? 0.2 * (1 - much) : 0), feet: (ownSet.scenery.feet || 1) * (much < 1 ? 0.7 + 0.3 * much : 1), groves: ownSet.scenery.groves || [],
			ground: c => { const s = code(c).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; }, road: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c) });
		console.error(`[gen] lawns of the template: ${r.backs} tile(s) behind the castles, ${r.widened} to make room for broad pieces, groves ${r.groves.join(' + ')} (largest sizes first), ${r.tiles} tiles in all; scenery ${(100 * r.feet[0]).toFixed(0)} to ${(100 * r.feet[1]).toFixed(0)} percent of the land, bare ground ${(100 * r.bare[0]).toFixed(0)} to ${(100 * r.bare[1]).toFixed(0)} percent of the open tiles`);
	}
	// the groves narrow the ways, so a stack shuts more than it did before them: a start that still takes too much gets its places there (S829: 19,000 on two seeds of five)
	watchRing(true);
	// a template with an original of its own gets that original's woods (S829; biome/templatewoods.js): switched by its settings' `woods`, so the next such template gets it for nothing
	if (zonePlan && ownSet.woods && ownSet.woods.goal && Number((params.biomes || {}).decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name] && plans[0] && plans[0].zone) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], wet = plans[0].p && plans[0].p.water, code = c => rows[(c / Wm) | 0][c % Wm];
		const { singleTemplate } = require('../biome/decor'), { xorshift } = require('../wfc/solver'), rng = xorshift(((Number(params.seed) || 1) ^ 0x829d5) >>> 0);
		const t0 = Date.now(), r = require('../biome/templatewoods').shapeTemplateWoods({ W: Wm, H: Hm, objects, goal: ownSet.woods.goal, rng,
			ground: c => { const s = code(c).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; }, road: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), zone: c => plans[0].zone[c],
			isScenery: require('../biome/artpass').isPlainScenery, cells: o => blockingCells(o.template, o.x, o.y),
			ways: o => { const v = visitableCells(o.template, o.x, o.y); return { at: v, from: v.flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])) }; },
			single: c => { const t = singleTemplate(code(c).slice(0, 2), rng) || singleTemplate('gr', rng), at = t ? blockingCells(t.tpl, 0, 0) : []; if (at.length !== 1) return null; const x = c % Wm - at[0][0], y = ((c / Wm) | 0) - at[0][1];
				return x < 0 || y < 0 || x >= Wm || y >= Hm ? null : { instanceName: `${t.type}_${x}_${y}_w`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }; } });
		const { NAMES } = require('../biome/woodshape'), p = v => v.map(n => n.toFixed(0)).join(' ');
		console.error(`[gen] woods as on the template's original: ${r.pieces} piece(s) laid again, ${r.filled} tile(s) put on, ${r.cleared} taken off${r.bare ? `, ${r.bare} LEFT BARE` : ''}, off by ${r.cost[0].toFixed(1)} now ${r.cost[1].toFixed(1)}; ${NAMES.join(' ')}: ${p(r.from)}, now ${p(r.to)}, asked ${p(ownSet.woods.goal)}, ${Date.now() - t0} ms`);
	}
	// an open field's woods stand in clumps all over it (biome/openfield.js, S728): with no walls between the lands a fifth of its open ground was bare, on the originals of the type a twentieth
	let guardPasses = null; const mapPlan = !zonePlan && params.biomes && params.biomes.mapPlan && plans[0] && plans[0].mapLay ? params.biomes.mapPlan : null, planRange = mapPlan ? require('../biome/mapplan').rangeBand(mapPlan, plans[0].mapLay.roles, plans[0].zone, params.mapW, params.mapH, plans[0].mapLay.own) : null;
	if (!zonePlan && params.biomes && (mapPlan || (params.biomes.openGround && params.biomes.openGround.field)) && Number(params.biomes.decorDensity) !== 0 && levels[0] && tilesByLevel[levels[0].name]) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, C = require('../biome/content'), { singleTemplate } = require('../biome/decor');
		let fs0 = (Math.imul((Number(params.seed) || 1) ^ 0x728c5, 0x9e3779b1) >>> 0) || 1; const rng = () => { fs0 = (fs0 + 0x6D2B79F5) >>> 0; let t = fs0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const blk = new Uint8Array(Wm * Hm), hold = new Uint8Array(Wm * Hm), taken = new Uint8Array(Wm * Hm), ring = new Uint8Array(Wm * Hm), calm = new Uint8Array(Wm * Hm), code = c => rows[(c / Wm) | 0][c % Wm], put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
		for (let c = 0; c < Wm * Hm; c++) { if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) taken[c] = 1; if (/^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) hold[c] = 1; }
		// what stands on the water is no part of the land: the steps below drew reefs anew as grass hills (R28) and let a sea building and a land building of the same foot change places, so camps stood in the sea and buoys on
		// land (S951, S956). All of it waits outside until they are done; where a boat lands is read before
		const shore = landings();
		const atSea = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].some(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm && /^(wt|wa)/.test(code(y * Wm + x)))), sea1 = new Set(atSea);
		if (atSea.length) { for (const o of atSea) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) put(taken, x, y); const dry1 = objects.filter(o => !sea1.has(o)); objects.length = 0; for (const o of dry1) objects.push(o); }
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
			// a pickup and a stack leave their tile open once taken or beaten; without a fight a stack's ring is a wall
			// a boat goes away as they do, but it is boarded from the shore: a clump had taken all four of its shore tiles, and a start on an island came to nobody (Islands 36x36, seed 11: all-reached.test.js)
			const soft = (REMOVABLE_TYPES.has(o.type) && !oneSided(o) && o.type !== 'boat') || /^(monster|randomMonster)/.test(o.type), stack = /^(monster|randomMonster)/.test(o.type);
			for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(soft ? hold : taken, x, y);
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) { put(soft ? hold : taken, vx, vy); put(hold, vx, vy); if (stack) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { put(hold, vx + a, vy + b); put(ring, vx + a, vy + b); } else if (!soft) for (const [a, b] of allowedDirs(o.template)) put(hold, vx + a, vy + b); }
		}
		for (const c of shore) hold[c] = 1;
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
		// no late pass may split a land in itself, though its halves meet round another country (seed 7002: one neighbor of a side land came into a third of it)
		const whole = cells => walk(cells) && [...new Set(cells.map(c => pl.zone[c]))].every(z => require('../biome/openfield').staysJoined({ W: Wm, H: Hm, open: c => !blk[c] && pl.zone[c] === z, cells: cells.filter(c => pl.zone[c] === z) }));
		// the same for the ground walked without a fight: a land must hang together in itself, or a start is cut off from half its country once the way round through a neighbor is shut (seed 48219: one start walked 126 tiles, the
		// other 452). And no stack or tree of the plan's steps takes the last free way to a mine that has one
		let mineDoors = null; const peace = (cells, but) => { if (!noFight(cells) || ![...new Set(cells.map(c => pl.zone[c]))].every(z => require('../biome/openfield').staysJoined({ W: Wm, H: Hm, open: c => !calm[c] && pl.zone[c] === z, cells: cells.filter(c => pl.zone[c] === z) }))) return false;
			if (!mineDoors) mineDoors = objects.filter(o => (o.l || 0) === 0 && o.template && /^(mine|abandonedMine)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x));
			const set = new Set(cells); return mineDoors.every(d => !d.some(c => set.has(c)) || (but && d.every(c => but.has(c))) || !d.some(c => !calm[c]) || d.some(c => !calm[c] && !set.has(c))); };
		// a planned map: fewer kinds of building, each more often; its middle and its niches of treasure, each with a stack before it (biome/niches.js, S752)
		let seam1 = null; const seamsIn = () => { let n = 0; for (let c = 0; c < Wm * Hm; c++) if (seam1[c] && !planRange[c]) { planRange[c] = 1; n++; } return n; };
		if (mapPlan) {
			const { towardShares, capKinds, layNiches, carveRooms, repeatKinds, cutDoors, closeRims, gatesToMiddle, keepApart } = require('../biome/niches'), roles = pl.mapLay.roles, Z = pl.zone, isStack = o => /^(monster|randomMonster)/.test(o.type), here = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask), tileOf = o => { const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return v[1] * Wm + v[0]; };
			const DEAR = /^(randomArtifact|artifact|spellScroll|pandoraBox|prison)/, FIXED = /^(mine|abandonedMine|waterWheel|town|randomTown|monolith|subterraneanGate|seerHut|obelisk|hero|randomHero|border|quest|keymaster|garrison|creatureGenerator|randomDwelling|prison|grail|event|sign|oceanBottle|shipyard|lighthouse|tavern)/, seenAt = new Set(here.map(o => o.instanceName));
			// what is taken, counted again from the objects: a piece taken off frees its tiles, though a second piece may cover one of them still (108x108, seed 7105: a start's way into a side land led through such a tile)
			const recount = () => { const t = new Uint8Array(Wm * Hm); for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) t[c] = 1; for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || gone.has(o) || isStack(o) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o))) continue; for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) put(t, x, y); }
				let shut = 0, bared = 0; for (let c = 0; c < Wm * Hm; c++) { if (t[c] === taken[c]) continue; if (t[c]) shut++; else bared++; taken[c] = t[c]; blk[c] = t[c] ? OCCUPIED : 0; calm[c] = t[c] || ring[c] ? OCCUPIED : 0; } if (shut || bared) console.error(`[gen] the plan's ground counted again: ${shut} tile(s) held for open are not, ${bared} held for taken are open`); refill(); };
			const gone = new Set(); let refill = () => {};
			// one tile of every piece of open ground that is not joined to the largest
			const pockets = () => { const seen = new Int32Array(Wm * Hm).fill(-1), l = []; for (let c0 = 0; c0 < Wm * Hm; c0++) if (!taken[c0] && seen[c0] < 0) { const q = [c0]; seen[c0] = l.length; for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !taken[u] && seen[u] < 0) { seen[u] = l.length; q.push(u); } } l.push([c0, q.length]); } l.sort((a, b) => b[1] - a[1]); return l.slice(1).map(v => v[0]); }, stage = [];
			// how far every start walks in its own country without a fight
			const gateOf = (pl.playerStarts || []).map((q, i) => { const t = objects.find(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4 && Z[tileOf(o)] === i); return t ? allowedDirs(t.template).map(([a, b]) => tileOf(t) + b * Wm + a) : []; });
			const strolls = () => gateOf.map((f, i) => { const q = f.filter(c => !calm[c]), seen = new Set(q); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && Z[u] === i && !calm[u] && !seen.has(u)) { seen.add(u); q.push(u); } } return seen.size; }), strolled = [];
			const told = what => { const n = pockets().length; stage.push(`${what} ${n}`); strolled.push(`${what} ${strolls().join('/')}`); }; told('before');
			// one original's numbers together, which this map follows: how much scenery and how solid, how much loot and how it lies, how many pictures (biome/bodies.js)
			const own1 = require('../biome/bodies').drawCharacter(params.seed), inGroups = Math.max(0, Math.min(1.8, (100 - own1.alone) / 45));
			// how the woods stand, every count of it at once as on the original the map follows (biome/woodshape.js): once before the ways, the stacks and the treasure take their ground, once when they have. The scenery is laid again in single tiles, the art pass makes pieces of them.
			// The player's Scenery slider moves how much there is, and Border solidity too: 0.5 is Band, 1 Solid and 0.07 of the land more, 0 as much less (S442, S358; it changed next to nothing while the amount followed the original alone)
			const dens = Math.pow((Number(params.biomes.decorDensity) || 0.62) / (mapPlan.bare ? 0.35 : 0.62), 0.3), solid0 = Number((mapPlan.levers || {}).borderSolidity), woodShare = own1.shape[0] / 100 * dens + (Number.isFinite(solid0) ? 0.14 * (Math.max(0, Math.min(1, solid0)) - 0.5) : 0);
			const shapeWoods = (share, what, loots1 = null) => {
				const N = Wm * Hm, wood = new Uint8Array(N), firm = new Uint8Array(N), stay = new Uint8Array(N), rangeWas = new Uint8Array(N), root = new Int32Array(N).fill(-1), off = new Set(), { isPlainScenery } = require('../biome/artpass'), inMap = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm;
				const round = (c, r, f) => { for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if ((a || b) && inMap(x, y)) f(y * Wm + x); } }; recount(); const all = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o));
				for (const o of all) { const at = blockingCells(o.template, o.x, o.y), plain = at.length && isPlainScenery(o); if (plain) off.add(o); if (plain || (!isStack(o) && !visitableCells(o.template, o.x, o.y).length)) for (const [x, y] of at) put(plain ? wood : firm, x, y); }
				for (const o of all) if (!off.has(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inMap(x, y) && wood[y * Wm + x]) { wood[y * Wm + x] = 0; firm[y * Wm + x] = 1; }
				// a building whose every way in lies under a stack keeps the scenery at its door, a dear piece under a stack's eye the scenery beside it
				for (const o of all) { if (off.has(o) || isStack(o)) continue; const c = tileOf(o); if (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) { if (DEAR.test(o.type) && ring[c]) round(c, 1, u => { if (!ring[u]) stay[u] = 1; }); continue; }
					for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) if (!allowedDirs(o.template).some(([a, b]) => inMap(vx + a, vy + b) && !calm[(vy + b) * Wm + vx + a])) round(vy * Wm + vx, 1, u => { stay[u] = 1; }); }
				// the ground walked without a fight, piece by piece: no two of them are joined by what goes
				for (let c0 = 0, k = 0; c0 < N; c0++) { if (root[c0] >= 0 || calm[c0]) continue; const q = [c0]; root[c0] = k; for (let h = 0; h < q.length; h++) round(q[h], 1, u => { if (root[u] < 0 && !calm[u]) { root[u] = k; q.push(u); } }); k++; }
				// and how much of the ground within two tiles of the castles, the gates and the mines stays open: 42, 31 and 38 percent on the originals, 60, 60 and 43 on ours (together.js)
				const near = [[/^(town|randomTown)$/, own1.townOpen], [/^(monolith|subterraneanGate)/, own1.gateOpen], [/^(mine|abandonedMine)$/, own1.mineOpen]].map(([is, goal]) => { const weight = new Uint8Array(N); for (const o of all) if (is.test(o.type)) { const feet = new Set([...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].filter(([x, y]) => inMap(x, y)).map(([x, y]) => y * Wm + x)), box = new Set(); for (const c of feet) round(c, 2, u => { if (!feet.has(u)) box.add(u); }); for (const u of box) weight[u]++; } return { weight, goal }; });
				// and of the eight tiles beside a piece of loot: 36 / 41 / 48 percent open on the originals of 14 maps, 42 / 50 / 59 on the maps, r 0.20 (lootopen.js, 2026-12-26). Once the treasure lies
				if (loots1) { const weight = new Uint8Array(N); for (const o of all) if (REMOVABLE_TYPES.has(o.type) && !isStack(o)) round(tileOf(o), 1, u => { weight[u]++; }); near.push({ weight, goal: own1.lootOpen }); }
				const { shapeTo, partTo } = require('../biome/woodshape'), asked = { W: Wm, H: Hm, rng, tries: 20, near, goal: own1.shape.map((v, j) => (j ? v : 100 * Math.max(0.2, Math.min(0.8, share)))), country: c => (roles[Z[c]] === 'home' ? Z[c] : -1), land: c => !/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c]), wood: c => !!wood[c] || !!firm[c], full: c => !!taken[c],
					may: c => !stay[c] && !firm[c] && (!!wood[c] || (!taken[c] && !hold[c] && !(loots1 && loots1[c]))),
					fill: (c, back) => { if (!back && (!whole([c]) || !peace([c]) || !piece(c))) return false; wood[c] = taken[c] = 1; blk[c] = calm[c] = OCCUPIED; if (back) planRange[c] = rangeWas[c]; return true; },
					// a wall between two lands stays, the plan's ranges two tiles thick
					clear: (c, back) => { let k = -1, ok = true; if (!back) { round(c, planRange[c] ? 2 : 1, u => { if (taken[u]) return; if (Z[u] !== Z[c]) ok = false; else if (!calm[u]) { if (k >= 0 && root[u] !== k) ok = false; k = root[u]; } }); if (!ok || k < 0) return false; } wood[c] = 0; taken[c] = 0; blk[c] = 0; calm[c] = ring[c] ? OCCUPIED : 0; if (!back) { if (!calm[c]) root[c] = k; rangeWas[c] = planRange[c]; planRange[c] = 0; } return true; } };
				// and in how many masses: the woods inside a country had grown onto the walls round it. Once at the end, and what the cuts moved in the counts is mended without joining them again
				const r = shapeTo(asked), cut = loots1 ? partTo({ ...asked, goal: own1.oneMass, clear: c => asked.may(c) && asked.clear(c) }) : null; if (cut && cut.cuts) { const r2 = shapeTo({ ...asked, tries: 10, apart: 20 }); r.to = r2.to; r.near = r2.near; r.cost[1] = r2.cost[1]; r.filled += r2.filled; r.cleared += r2.cleared + cut.tiles; }
				const rest = objects.filter(o => !off.has(o)); objects.length = 0; for (const o of rest) objects.push(o); let left = 0; for (let c = 0; c < N; c++) if (wood[c] && !lay(c) && !lay(c) && !lay(c) && !lay(c)) left++; recount();
				const { NAMES } = require('../biome/woodshape'), p = v => v.map(n => n.toFixed(0)).join(' '); console.error(`[gen] the plan's woods as on its original, ${what}: off by ${r.cost[0].toFixed(1)}, now ${r.cost[1].toFixed(1)}; ${r.filled} tile(s) put on, ${r.cleared} taken off${left ? `, ${left} LEFT BARE` : ''}; ${NAMES.join(' ')}: ${p(r.from)}, now ${p(r.to)}, asked ${p(own1.shape)}; open round castles, gates, mines and loot ${p(r.near)} (${own1.townOpen} ${own1.gateOpen} ${own1.mineOpen} ${own1.lootOpen})${cut ? `; the largest mass ${cut.from.toFixed(0)} percent of a square, ${cut.to.toFixed(0)} after ${cut.cuts} cut(s) of ${cut.tiles} tile(s), asked ${own1.oneMass}` : ''}`);
			};
			// the walls stand where two grounds meet (S824), beside those between the players' lands
			if (mapPlan.ground1) { const at0 = c => { const k = String(code(c)).slice(0, 2); return /^(wt|wa|rc)$/.test(k) || (wet && wet[c]) ? null : k; }; seam1 = require('../biome/mapplan').seamBand({ W: Wm, H: Hm, ground: at0, seam: require('../biome/bodies').drawCharacter(params.seed).seam, rng: xorshift(((params.seed || 1) ^ 0x5ea3) >>> 0), keep: c => !!hold[c], shut: c => !!taken[c] }); console.error(`[gen] the seams between two grounds: ${seamsIn()} tiles of wall beside the walls of the lands`); }
			// the ranges first: what follows is laid between them
			{ const r = require('../biome/mapplan').closeRanges({ W: Wm, H: Hm, band: planRange, open: c => !taken[c], keep: c => !!hold[c], accepts: cells => whole(cells) && peace(cells), lay }); console.error(`[gen] the plan's ranges laid: ${r.band} tiles, ${r.before} open before, ${r.after} after`); told('ranges'); }
			// its woods first. On the largest maps strands and single pieces are gathered into a few large ones, at the same places in every country (biome/gatherwoods.js); on the others that left woods of 6 to 25 tiles at 1.2 and 0.7 to
			// 1,000 tiles where the originals have 2.6 and 2.6, and lawns wider than theirs (S752, 2026-12-25)
			if (Math.min(Wm, Hm) >= 140) {
				const { gather, woodsOf } = require('../biome/gatherwoods'), { isPlainScenery } = require('../biome/artpass'), inMap = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm, fixed = new Uint8Array(Wm * Hm), wood = new Uint8Array(Wm * Hm), stay = new Uint8Array(Wm * Hm);
				// the ranges and the walls round the side lands and the middle stay as the plan has them; what stands inside a walled middle is gathered like the rest (72x72, seed 60010: small plants at even distances all over the sand)
				for (let c = 0; c < Wm * Hm; c++) { if (planRange[c] || /^(wt|wa|rc)/.test(code(c))) fixed[c] = 1; /* no wood is gathered on the water (R28) */ const x = c % Wm, y = (c / Wm) | 0; if (mapPlan.big && roles[Z[c]] === 'middle') continue;   // the wall of a wild land stands on the countries' side: its own woods may leave the seam, or it is walled twice
					for (let b = -2; b <= 2 && !fixed[c]; b++) for (let a = -2; a <= 2; a++) if (inMap(x + a, y + b) && Z[(y + b) * Wm + x + a] !== Z[c]) { fixed[c] = 1; break; } }
				const off = new Set(); for (const o of objects) { if ((o.l || 0) !== 0 || !isPlainScenery(o)) continue; const at = blockingCells(o.template, o.x, o.y).filter(([x, y]) => inMap(x, y)).map(([x, y]) => y * Wm + x); if (!at.length || at.some(c => fixed[c] || wood[c])) continue; off.add(o); for (const c of at) wood[c] = 1; }
				const others = new Set(); for (const o of objects) if (!off.has(o) && (o.l || 0) === 0 && o.template && o.template.mask) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inMap(x, y)) others.add(y * Wm + x); for (const c of others) wood[c] = 0;
				// a building whose every way in lies under a stack keeps the scenery at its door
				for (const o of here) { if (isStack(o) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o))) continue; for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) if (!allowedDirs(o.template).some(([a, b]) => inMap(vx + a, vy + b) && !calm[(vy + b) * Wm + vx + a])) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (inMap(vx + a, vy + b)) stay[(vy + b) * Wm + vx + a] = 1; }
				// and so does a dear piece under a stack's eye: taken from a tile outside the ring it costs no fight (72x72, seed 48215: a Major lay open to one start once the trees beside it had moved)
				for (const o of here) { if (isStack(o) || !DEAR.test(o.type)) continue; const c = tileOf(o); if (!ring[c]) continue; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (inMap(x, y) && !ring[y * Wm + x]) stay[y * Wm + x] = 1; } }
				// on two maps of three the woods inside a country stand free of the wall round it (in the originals 10 / 47 / 97 percent of that scenery hangs together with the wall, ours 79 / 97 / 100)
				const beside = new Uint8Array(Wm * Hm); if (mapPlan.seat && mapPlan.seat.lone) for (let c = 0; c < Wm * Hm; c++) if (fixed[c] && taken[c]) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (inMap(x, y) && !fixed[y * Wm + x]) beside[y * Wm + x] = 1; }
				const before = wood.reduce((n, v) => n + v, 0), r = gather({ W: Wm, H: Hm, R: 5, rounds: 16, small: 20, wood: c => !!wood[c], may: c => !fixed[c], open: c => !taken[c], keep: c => !!hold[c], stay: c => !!stay[c], calmAt: c => !calm[c], walk: whole, calm: peace, wall: c => !!beside[c], pull: woodsOf(mapPlan, Wm, Hm, rng, undefined, undefined, [...Z.keys()].filter(c => roles[Z[c]] === 'middle' && !fixed[c]), pl.mapLay.towns),
					clear: c => { wood[c] = 0; taken[c] = 0; blk[c] = 0; calm[c] = ring[c] ? OCCUPIED : 0; }, fill: c => { if (!lay(c, true)) return false; wood[c] = 1; taken[c] = 1; blk[c] = calm[c] = OCCUPIED; return true; } });
				const rest = objects.filter(o => !off.has(o)); objects.length = 0; for (const o of rest) objects.push(o); let bare = 0; for (let c = 0; c < Wm * Hm; c++) if (wood[c] && !lay(c) && !lay(c) && !lay(c) && !lay(c)) { bare++; taken[c] = 0; blk[c] = 0; calm[c] = ring[c] ? OCCUPIED : 0; }
				console.error(`[gen] the plan's woods: ${before} tile(s) of scenery that may move, ${r.moved} moved, ${r.gone} single ones gone, ${r.refused} refused${bare ? `, ${bare} LEFT BARE` : ''}`);
			}
			// the woods first, with room for the treasure rooms that are dug into them
			shapeWoods(woodShare + 0.01 + 0.0006 * (own1.rooms || 0) * ((own1.roomSize || 0) + 2), 'before the ways'); told('shaped');
			// the special buildings keep their kind (S350, the player's slider): each comes once or twice, so the step that makes fewer kinds of building, each more often, had turned the university and the sanctuary into something frequent
			const SPECIAL = new Set(Object.keys(require('../biome/special').RATES).map(k => k.replace(/Snow$/, '')));
			const list = here.filter(o => !FIXED.test(o.type) && !SPECIAL.has(o.type.replace('DUPLICATE', '')) && !isStack(o) && !REMOVABLE_TYPES.has(o.type) && visitableCells(o.template, o.x, o.y).length).map(o => ({ o, key: `${o.type}|${o.subtype}`, bank: /^(creatureBank|dragonUtopia|crypt)$/.test(o.type), land: Z[tileOf(o)] })), kindsBefore = new Set(list.map(b => b.key)).size;
			// one building may stand for another where its feet fall on the other's, its door is at the same tile and is entered from every side the other's was; the tiles it does not need get scenery
			const feet = o => { const v = visitableCells(o.template, 0, 0); return v.length === 1 ? { v: v[0], at: [...blockingCells(o.template, 0, 0), v[0]].map(([x, y]) => `${x - v[0][0]},${y - v[0][1]}`), dirs: allowedDirs(o.template).map(String), rows: o.template.mask.length } : null; }, foot = new Map(list.map(b => [b, feet(b.o)]));
			const fits = (b, d) => { const f = foot.get(b), g = foot.get(d); return !!f && !!g && b.bank === d.bank && require('../biome/terrainArt').suits(d.o.type, d.o.subtype, code(tileOf(b.o)).slice(0, 2)) && d.o.type !== 'dragonUtopia' && d.o.type !== 'waterWheel' && g.rows <= f.rows + 1 && /* its picture stays on the map (R65: a windmill in the place of a lower building by the upper edge) */ b.o.y + f.v[1] - g.v[1] >= g.rows - 1 && b.o.x + f.v[0] - g.v[0] >= String(d.o.template.mask[0]).length - 1 && g.at.every(t => f.at.includes(t)) && f.dirs.every(t => g.dirs.includes(t)); };
			told('woods'); const bare = [], like = (b, d) => { const { l, instanceName } = b.o, f = foot.get(b), g = foot.get(d), x = b.o.x + f.v[0] - g.v[0], y = b.o.y + f.v[1] - g.v[1]; for (const t of f.at) if (!g.at.includes(t)) { const [i, j] = t.split(',').map(Number); bare.push((b.o.y + f.v[1] + j) * Wm + b.o.x + f.v[0] + i); } foot.set(b, g); for (const k of ['type', 'subtype', 'template', 'options', 'mod']) { if (d.o[k] === undefined) delete b.o[k]; else b.o[k] = typeof d.o[k] === 'object' ? JSON.parse(JSON.stringify(d.o[k])) : d.o[k]; } b.o.x = x; b.o.y = y; b.o.l = l; b.o.instanceName = `${instanceName}_k`; }, swap = repeatKinds(list, rng, fits, like, 2.2), capped = capKinds(list, rng, fits, like, Math.max(7, Math.round(Wm * Hm / 740)));
			// the kinds toward the originals' numbers: hardly a tavern or a freelancer's guild, more wells, witch huts and windmills
			const named = [...list.filter(b => !b.bank), ...here.filter(o => o.type === 'tavern' && visitableCells(o.template, o.x, o.y).length).map(o => ({ o, key: `${o.type}|${o.subtype}`, bank: false, land: Z[tileOf(o)] }))]; for (const b of named) { if (!foot.has(b)) foot.set(b, feet(b.o)); b.type = b.o.type; }
			const shared = towardShares(named, rng, fits, like, Wm * Hm, mapPlan.kinds);
			// the game's own guarded places toward the originals' numbers: another kind takes the door's place, its other feet stand on open ground the ways can spare or on scenery
			const { bankShares, BANK_SHARE } = require('../biome/niches'), { CORE_BANKS } = require('../biome/economy'), kindOfB = o => (o.type === 'crypt' ? 'crypt' : o.type === 'creatureBank' ? String(o.subtype).replace(/^core:/, '') : null), CRYPT = { type: 'crypt', subtype: 'crypt', tpl: { animation: 'AVXgyne0', mask: ['VVV', 'BAB'], visitableFrom: ['---', '+-+', '+++'] } };
			const guarded = list.filter(b => BANK_SHARE[kindOfB(b.o)]).map(b => ({ b, kind: kindOfB(b.o), land: b.land })), moved1 = bankShares(guarded, rng, (g, kind) => {
				const d = kind === 'crypt' ? CRYPT : CORE_BANKS.find(q => q.subtype === kind || q.subtype === `core:${kind}`), o = g.b.o; if (!d) return false; const [vx, vy] = visitableCells(o.template, o.x, o.y)[0], tpl = { ...o.template, animation: d.tpl.animation, mask: d.tpl.mask, visitableFrom: d.tpl.visitableFrom }, [ax, ay] = visitableCells(tpl, 0, 0)[0], x = vx - ax, y = vy - ay;
				if (d.terrains && !d.terrains.includes((assetIndex.terrains.get(code(vy * Wm + vx).slice(0, 2)) || {}).identifier)) return false; const was = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * Wm + a)), feet1 = blockingCells(tpl, x, y); if (feet1.some(([a, b]) => a < 0 || b < 0 || a >= Wm || b >= Hm) || y - tpl.mask.length + 1 < 0 || x - tpl.mask[0].length + 1 < 0) return false;
				const fresh = feet1.map(([a, b]) => b * Wm + a).filter(c => !was.has(c) && c !== vy * Wm + vx), bareF = fresh.filter(c => !taken[c]); if (fresh.some(c => /^(wt|wa|rc)/.test(code(c)) || /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c) || (taken[c] && !objects.some(p => (p.l || 0) === 0 && p.template && require('../biome/artpass').isPlainScenery(p) && blockingCells(p.template, p.x, p.y).some(([a, b]) => b * Wm + a === c))))) return false;
				if (bareF.some(c => here.some(p => p !== o && !gone.has(p) && tileOf(p) === c) || ring[c]) || (bareF.length && !(whole(bareF) && peace(bareF)))) return false; if (![[0, 1], [-1, 1], [1, 1]].some(([a, b]) => { const c = (vy + b) * Wm + vx + a; return vx + a >= 0 && vx + a < Wm && vy + b < Hm && !taken[c] && !fresh.includes(c); })) return false;
				for (const c of bareF) { taken[c] = 1; blk[c] = calm[c] = OCCUPIED; } for (const c of was) if (!feet1.some(([a, b]) => b * Wm + a === c)) bare.push(c); o.type = d.type || 'creatureBank'; o.subtype = d.subtype; o.template = tpl; o.x = x; o.y = y; o.instanceName = `${o.type}_${x}_${y}_g`; g.b.key = `${o.type}|${o.subtype}`; foot.set(g.b, feet(o)); return true; });
			if (moved1) console.error(`[gen] the plan's guarded places toward the originals' numbers: ${moved1} of ${guarded.length} changed, now ${Object.keys(BANK_SHARE).map(k => `${k} ${guarded.filter(g => g.kind === k).length}`).join(', ')}`);
			// the middle holds its landmark and no crowd: buildings and stacks stood there 1.56 times as thick as over the whole land (8 maps of 15), on the originals 0.56 to 1.25 times. Stacks that watch nothing and plain buildings go, a
			// building with the stack that watches it alone
			let thinned = 0; { const inMid = c => Math.hypot(c % Wm - Wm / 2, ((c / Wm) | 0) - Hm / 2) <= Wm / 6, dry = c => !/^(wt|wa|rc)/.test(code(c)), stands = here.filter(o => isStack(o) || (!REMOVABLE_TYPES.has(o.type) && visitableCells(o.template, o.x, o.y).length)).map(tileOf); let a = 0, b = 0; for (let c = 0; c < Wm * Hm; c++) if (dry(c)) { b++; if (inMid(c)) a++; }
				const far = (p, q) => Math.max(Math.abs(p % Wm - q % Wm), Math.abs(((p / Wm) | 0) - ((q / Wm) | 0))), goal = 0.85 + 0.35 * rng(); let over = stands.filter(inMid).length - goal * a * stands.length / Math.max(1, b);
				const shuffled = l => l.map(q => [rng(), q]).sort((p, q) => p[0] - q[0]).map(v => v[1]), drop = o => { gone.add(o); here.splice(here.indexOf(o), 1); over--; thinned++; }, deepIn = c => [-3, 0, 3].every(y => [-3, 0, 3].every(x => { const u = c % Wm + x, v = ((c / Wm) | 0) + y; return u >= 0 && v >= 0 && u < Wm && v < Hm && Z[v * Wm + u] === Z[c]; }));
				// what a stack watches: things to take beside it, a building within two tiles
				const watches = (s, but) => { const c = tileOf(s); return here.some(o => o !== s && o !== but && !isStack(o) && o.template && visitableCells(o.template, o.x, o.y).length && far(tileOf(o), c) <= (REMOVABLE_TYPES.has(o.type) ? 1 : 2)); };
				for (const s of shuffled(here.filter(o => isStack(o) && inMid(tileOf(o)) && deepIn(tileOf(o))))) { if (over < 1) break; if (!watches(s)) drop(s); }
				for (const q of shuffled(list.filter(q => !q.bank && inMid(tileOf(q.o))))) { if (over < 1) break; const by = here.filter(o => isStack(o) && far(tileOf(o), tileOf(q.o)) <= 2); if (by.some(s => !deepIn(tileOf(s)))) continue; const idle = by.filter(s => !watches(s, q.o)); if (by.length > idle.length && by.length > 1) continue; drop(q.o); list.splice(list.indexOf(q), 1); for (const s of idle) drop(s); }
				if (thinned) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); recount(); } }
			// a dragon utopia is what a plan puts in its middle and nowhere else (22 of the 28 originals have none, none has more than two; seed 48216 had three): the others become a guarded place the map has fewest of
			let dragons = 0; for (const b of list.filter(q => q.o.type === 'dragonUtopia')) { const d = list.filter(q => q.bank && fits(b, q)).map(q => [list.filter(r => r.key === q.key).length + rng(), q]).sort((p, q) => p[0] - q[0])[0]; if (d) { like(b, d[1]); b.key = d[1].key; dragons++; } }
			// the like stand apart as on the map's own original: two of a land with the same feet and door change places (niches.js partKinds). The special ones too: they keep their kind and their number; a mill keeps its river
			const parted = (() => { const { partKinds } = require('../biome/niches'), l = here.filter(o => !gone.has(o) && !isStack(o) && !REMOVABLE_TYPES.has(o.type) && !FIXED.test(o.type) && o.type !== 'waterWheel' && o.type !== 'dragonUtopia' && visitableCells(o.template, o.x, o.y).length === 1).map(o => { const f = feet(o); return { o, f, c: tileOf(o), key: `${o.type}|${o.subtype}`, pool: `${Z[tileOf(o)]}|${/^(creatureBank|crypt)$/.test(o.type)}|${f.at.slice().sort().join(' ')}|${f.dirs.slice().sort().join(' ')}` }; });
				return partKinds({ list: l, W: Wm, goal: require('../biome/bodies').drawCharacter(params.seed).apart, rng, may: (i, j) => Math.abs(l[i].f.rows - l[j].f.rows) <= 1 && [[i, j], [j, i]].every(([p, q]) => ((l[q].c / Wm) | 0) - l[p].f.v[1] >= l[p].f.rows - 1 && l[q].c % Wm - l[p].f.v[0] >= String(l[p].o.template.mask[0]).length - 1) /* the picture stays on the map at the other's door (R65) */ && [[i, j], [j, i]].every(([p, q]) => require('../biome/terrainArt').suits(l[p].o.type, l[p].o.subtype, code(l[q].c).slice(0, 2))), swap: (i, j) => { const [p, q] = [l[i], l[j]], at = [p, q].map(b => [b.o.x + b.f.v[0], b.o.y + b.f.v[1]]), take = o => Object.fromEntries(['type', 'subtype', 'template', 'options', 'mod'].map(k => [k, o[k]])), [a, b] = [take(p.o), take(q.o)];
					for (const [o, d, f, v] of [[p.o, b, q.f, at[0]], [q.o, a, p.f, at[1]]]) { for (const k in d) { if (d[k] === undefined) delete o[k]; else o[k] = d[k]; } o.x = v[0] - f.v[0]; o.y = v[1] - f.v[1]; o.instanceName = `${o.type}_${o.x}_${o.y}_v`; } [p.f, q.f] = [q.f, p.f]; for (const e of [p, q]) for (const e2 of list) if (e2.o === e.o) { e2.key = `${e.o.type}|${e.o.subtype}`; foot.set(e2, e.f); } } }); })();
			for (const c of bare) { taken[c] = 0; blk[c] = 0; lay(c); }
			console.error(`[gen] the plan's buildings: ${list.length} that may change, ${kindsBefore} kinds to ${new Set(list.map(b => b.key)).size}, ${swap.length} of them made like others, ${capped.length} of the commonest made rarer ones, ${shared.length} brought toward the originals' numbers, ${parted.swaps} pair(s) changed places: with one of their kind within 12 and 18 tiles ${parted.from.map(v => v.toFixed(0)).join(' and ')} percent, now ${parted.to.map(v => v.toFixed(0)).join(' and ')}${thinned ? `, ${thinned} taken out of the crowded middle` : ''}${dragons ? `, ${dragons} dragon utopia(s) made another guarded place` : ''}, ${here.filter(o => !gone.has(o) && /^(tradingPost|university|sanctuary|hillFort|cartographer)/.test(o.type)).length} special one(s) left as they are`);
			// the worth of a piece as a start's take counts it (plan.js evenStartTakes), and the strength a stack before it has in the engine at the usual setting
			const WORTH = o => (/ArtifactRelic/.test(o.type) ? 20000 : /ArtifactMajor/.test(o.type) ? 10000 : /ArtifactMinor/.test(o.type) ? 5000 : /[aA]rtifact/.test(o.type) ? 4000 : o.type === 'treasureChest' ? 1500 : o.type === 'spellScroll' ? 3000 : o.type === 'campfire' ? 2000 : 750), force = v => Math.max(1500, Math.max(0, v - 2000) + Math.max(0, v - 7500));
			// how strong one of a stack's creatures is, and the stack. Without mods the stacks are placeholders of a level: rated 0 until 2026-12-25, no stack could be copied and every gate, niche and door of the plan stayed without
			// one (13 maps without mods: 6 of 47 starts walked into another start's land)
			const levels1 = require('../biome/guardCreatures').levelStrengths(), known = o => { const c = registry.get(o.guardCreature || o.subtype) || registry.get(String(o.subtype).replace(/^core:/, '')); return c && c.aiValue > 0 ? c : null; }, rank = o => { const m = /^randomMonsterLevel([1-7])$/.exec(o.type); return m ? levels1.get(Number(m[1])) : null; };
			const one1 = o => { const c = known(o), l = c ? null : rank(o); return c ? c.aiValue : l ? l.perCreature : 0; }, might = o => { const a = Number(o.options && o.options.amount) || 0, l = known(o) ? null : rank(o); return a > 0 ? one1(o) * a : l ? l.perStack : 0; }, able = here.filter(o => isStack(o) && might(o) > 0), loots = here.filter(o => REMOVABLE_TYPES.has(o.type) && !isStack(o) && !oneSided(o) && blockingCells(o.template, o.x, o.y).length <= 1 && visitableCells(o.template, o.x, o.y).length === 1 && /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll)/.test(o.type));
			const sites = here.filter(o => /^(town|randomTown)$/.test(o.type)), homes = sites.filter(o => o.options && o.options.owner).map(tileOf), lootAt = new Uint8Array(Wm * Hm); let posted = 0; for (const o of loots) lootAt[tileOf(o)] = 1; const farT = (a, b) => Math.max(Math.abs(a % Wm - b % Wm), Math.abs(((a / Wm) | 0) - ((b / Wm) | 0)));
			// what a start finds at its door stays there; a piece a stack watches stays under it
			const pieces = loots.filter(o => { const c = tileOf(o); return !ring[c] && homes.every(h => farT(h, c) > 9); }).map(o => ({ o, c: tileOf(o), zone: Z[tileOf(o)], worth: WORTH(o) }));
			// the ground before a gold mine is its own guard's alone (S110, goldfront.js): no stack of the plan's stands where its eye reaches it; the mine's own may (but)
			const goldOf = new Map(); for (const o of here) if (require('../biome/goldfront').isGold(o)) for (const f of require('../biome/goldfront').frontOf(o.template, o.x, o.y, Wm, Hm, true)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = f % Wm + a, y = ((f / Wm) | 0) + b, u = y * Wm + x; if (x < 0 || y < 0 || x >= Wm || y >= Hm) continue; if (!goldOf.has(u)) goldOf.set(u, new Set()); goldOf.get(u).add(o); }
			const bar = (c, but = null) => goldOf.has(c) && [...goldOf.get(c)].some(o => o !== but && !gone.has(o));
			/* one of all the stacks about as strong, not the nearest alone: a single guard of water elementals was copied 37 times (seed 649725916, 2026-12-27); where the map has stacks left to chance those are copied */ const chance = able.filter(o => /^randomMonster/.test(o.type)), copies = chance.length >= 6 ? chance : able, post = (g, want) => { const off = o => Math.abs(Math.log(might(o) / want)), by = copies.slice().sort((a, b) => off(a) - off(b)), near1 = by.filter(o => off(o) <= off(by[0]) + 0.12), like = near1[(rng() * near1.length) | 0]; if (!like) return; posted++; const v = visitableCells(like.template, 0, 0)[0] || [0, 0], x = g % Wm - v[0], y = ((g / Wm) | 0) - v[1], o = { ...like, x, y, options: JSON.parse(JSON.stringify(like.options || {})) }; delete o._joinGuard;
					const one = one1(like); if (one > 0) o.options.amount = Math.max(1, Math.round(want / one)); o.instanceName = `${o.type}_${x}_${y}_n`; objects.push(o); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { put(hold, g % Wm + a, ((g / Wm) | 0) + b); put(ring, g % Wm + a, ((g / Wm) | 0) + b); const u = g % Wm + a, w = ((g / Wm) | 0) + b; if (u >= 0 && w >= 0 && u < Wm && w < Hm) calm[w * Wm + u] = OCCUPIED; } };
			// the bays' rims get doors: a way three wide with a stack in it, of the middling strength of the map's own
			const alone = new Map(); refill = () => { alone.clear(); for (const o of objects) if (!gone.has(o) && (o.l || 0) === 0 && o.template && o.template.mask && !visitableCells(o.template, o.x, o.y).length) for (const [x, y] of blockingCells(o.template, o.x, o.y)) { const c = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm) { if (!alone.has(c)) alone.set(c, []); alone.get(c).push(o); } } }; refill();
			const usual = able.map(might).sort((a, b) => a - b)[able.length >> 1] || 5000; let ways = 0; recount(); told('kinds');
			// round a castle lie two to four chests and about a dozen loose pieces within 15 steps, as on the originals (0 / 2 / 4 and 0 / 9 / 15 at the 10th, middle and 90th percent; ours had 6 and 17, the chests on an even
			// grid: the lead, 2026-12-25). What is over goes into the lands without a player, into their niches where there is room
			const chestOf = o => /^treasureChest$/.test(o.type), sent = []; { const lands = roles.map((q, z) => (q === 'home' ? -1 : z)).filter(z => z >= 0), size = new Map(lands.map(z => [z, 0])); for (let c = 0; c < Wm * Hm; c++) if (size.has(Z[c])) size.set(Z[c], size.get(Z[c]) + 1); const given = new Map(lands.map(z => [z, 0])), send = (o, z) => { const to = lands.slice().sort((a, b) => given.get(a) / size.get(a) - given.get(b) / size.get(b))[0]; given.set(to, given.get(to) + 1); let p = pieces.find(v => v.o === o); if (!p) { p = { o, c: tileOf(o), zone: z, worth: WORTH(o) }; pieces.push(p); } p.zone = to; p.sent = true; sent.push(p); };
				gateOf.forEach((f, z) => { if (!f.length || !lands.length) return; const leans = c => [-1, 0, 1].reduce((n, b) => n + [-1, 0, 1].reduce((m, a) => m + (taken[c + b * Wm + a] ? 1 : 0), 0), 0), mine = loots.filter(o => !gone.has(o) && Z[tileOf(o)] === z && !ring[tileOf(o)] && farT(tileOf(o), f[0]) <= 15).map(o => [leans(tileOf(o)) + 2 * rng(), o]).sort((a, b) => b[0] - a[0]).map(v => v[1]), chests = mine.filter(chestOf), over = new Set(chests.slice(2 + Math.floor(3 * mapPlan.seat.turn))), rest = mine.filter(o => !over.has(o)); for (const o of rest.filter(o => !chestOf(o)).slice(Math.max(0, 10 + Math.floor(4 * mapPlan.seat.how) - rest.filter(chestOf).length))) over.add(o);
					for (const o of over) send(o, z); });
				// and no start is left with much more to take than the poorest (as evenStartTakes counts it): the surplus goes the same way, or that pass would strew chests at the poorer ones' gates (108x108, seed 48216: twelve at one)
				const MINE = { sawmill: 2000, orePit: 2000, goldMine: 5000 }, RES = { wood: 300, ore: 300, gold: 750, mercury: 1000, sulfur: 1000, crystal: 1000, gems: 1000 }, worth = o => (o.type === 'mine' ? MINE[o.subtype] || 3000 : o.type === 'resource' ? RES[o.subtype] || 500 : o.type === 'randomResource' ? 750 : o.type === 'treasureChest' ? 1500 : o.type === 'campfire' ? 600 : o.type === 'spellScroll' ? 3000 : /Minor/.test(o.type) ? 10000 : /Major/.test(o.type) ? 20000 : /Relic/.test(o.type) ? 30000 : /Treasure/.test(o.type) ? 5000 : /rtifact/.test(o.type) ? 10000 : 0), mines = here.filter(o => o.type === 'mine');
				const take = z => { const q = gateOf[z].filter(c => !calm[c]), seen = new Set(q); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !calm[u] && !seen.has(u)) { seen.add(u); q.push(u); } } const free = loots.filter(o => !gone.has(o) && !sent.some(p => p.o === o) && seen.has(tileOf(o))); return { z, free, v: free.reduce((n, o) => n + worth(o), 0) + mines.filter(o => visitableCells(o.template, o.x, o.y).some(([x, y]) => allowedDirs(o.template).some(([a, b]) => seen.has((y + b) * Wm + x + a)))).reduce((n, o) => n + worth(o), 0) }; };
				if (lands.length && gateOf.length > 1 && gateOf.every(f => f.length)) { const all = gateOf.map((_, z) => take(z)), from = all.map(t => t.v), cheap = o => /^(treasureChest|resource|randomResource|campfire)$/.test(o.type); for (let t = 0; t < 200; t++) { const low = Math.min(...all.map(q => q.v)), top = all.reduce((a, b) => (b.v > a.v ? b : a)); if (top.v <= 1.18 * low) break; const o = top.free.filter(q => cheap(q) && worth(q) <= 1.3 * (top.v - low)).map(q => [worth(q) + 600 * rng(), q]).sort((a, b) => b[0] - a[0]).map(v => v[1])[0]; if (!o) break; send(o, top.z); top.free.splice(top.free.indexOf(o), 1); top.v -= worth(o); }
					console.error(`[gen] the starts' takes before the niches: ${from.join('/')}, now ${all.map(q => q.v).join('/')}`); } }
			// the ends of a wild land are rooms of their own: a wall across it, the way it needs left open, a strong stack in the way
			const roomAt = mapPlan.big ? require('../biome/mapplan').roomWalls(mapPlan, Z, Wm, Hm) : new Uint8Array(Wm * Hm);
			if (mapPlan.big) { const room = roomAt, band = Uint8Array.from(room, v => (v ? 1 : 0)); if (band.some(Boolean)) { const r = require('../biome/mapplan').closeRanges({ W: Wm, H: Hm, band, open: c => !taken[c], keep: c => !!hold[c] && !lootAt[c], accepts: whole, lay: c => !lootAt[c] && lay(c) }), seen = new Set(), got = [];
				for (let c0 = 0; c0 < Wm * Hm; c0++) { if (!room[c0] || taken[c0] || seen.has(c0)) continue; const q = [c0]; seen.add(c0); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && room[u] === room[c0] && !taken[u] && !seen.has(u)) { seen.add(u); q.push(u); } }
					if (q.some(c => ring[c])) { got.push(`${room[c0]} watched`); continue; } const g = q.filter(c => !lootAt[c]).map(c => { let n = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x < 0 || y < 0 || x >= Wm || y >= Hm || taken[y * Wm + x]) n++; } return [n + rng(), c]; }).sort((a, b) => b[0] - a[0])[0]; if (!g) continue; post(g[1], 1.6 * usual); for (const c of q) hold[c] = 1; got.push(`${room[c0]} of ${q.length}`); }
				console.error(`[gen] the plan's rooms in its wild land: ${r.band} tiles of wall, ${r.after} open, ways with a stack: ${got.join(', ') || 'none'}`); recount(); told('rooms'); } }
			// a land behind one country: three ways; a land two countries share: two ways to each, every one with a stack, or two starts would meet without a fight
			const cut = (set, way) => { const left = []; for (const o of set) { gone.add(o); for (const [x, y] of blockingCells(o.template, o.x, o.y)) { const c = y * Wm + x; if (x < 0 || y < 0 || x >= Wm || y >= Hm) continue; taken[c] = 0; blk[c] = 0; if (!ring[c]) calm[c] = 0; if (!way.has(c)) left.push(c); } } for (const c of left) lay(c); for (const c of way) hold[c] = 1; }, cutBy = [];
			// a country hangs together in itself: a part of it that is reached through another land only gets a way through the scenery between (72x72, seed 48217: a sawmill in one's own country, and the way to it through the middle)
			{ let ways = 0, parts = 0; roles.forEach((q, z) => { if (q !== 'home' && !pl.mapLay.free.includes(z)) return; const seen = new Set(), l = []; for (let c0 = 0; c0 < Wm * Hm; c0++) { if (Z[c0] !== z || taken[c0] || seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = g[h] % Wm + a, y = ((g[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && Z[u] === z && !taken[u] && !seen.has(u)) { seen.add(u); g.push(u); } } l.push(g); }
				const small = l.sort((a, b) => b.length - a.length).slice(1).filter(g => g.length >= 6); if (!small.length) return; parts += small.length; const zone = Int32Array.from(Z, v => (v === z ? 0 : 1)), g = gatesToMiddle({ W: Wm, H: Hm, zone, lands: small.map(p => ({ door: p[0] })), mid: 0, open: c => !taken[c], scenery: c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); return l.length ? l : null; }, cut, post: () => {}, hold: c => { if (taken[c]) hold[c] = 1; } }); ways += g.cut.length; });
				if (parts) { console.error(`[gen] the plan's countries in parts: ${parts} part(s) reached through another land only, ${ways} joined through the scenery between`); recount(); told('joined'); } }
			// every start walks to a sawmill and an ore pit of its own country without a fight: the stack that stands between goes, where it holds no border (72x72, seed 48218: a sawmill five tiles from the castle under a stack's eye)
			const roomTiles = [];   // the ground of the treasure rooms dug below: behind a stack as good as under its eye, and what lies there stays there
			const eyes = () => { ring.fill(0); for (const o of objects) if ((o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(ring, tileOf(o) % Wm + a, ((tileOf(o) / Wm) | 0) + b); for (const c of roomTiles) ring[c] = 1; for (let c = 0; c < Wm * Hm; c++) calm[c] = taken[c] || ring[c] ? OCCUPIED : 0; };   // the ground without a fight follows: it kept the rings of stacks that had gone (seed 48218: a sawmill with nothing before it read as shut)
			const ownMines = last => { const said = []; eyes(); gateOf.forEach((f, z) => { if (!f.length) return; const walkOf = () => { const q = f.filter(c => !calm[c]), seen = new Set(q); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !calm[u] && !seen.has(u)) { seen.add(u); q.push(u); } } return seen; }, doors = o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => (y + b) * Wm + x + a));
				for (const kind of ['sawmill', 'orePit']) { const own = here.filter(o => o.type === 'mine' && o.subtype === kind && Z[tileOf(o)] === z).sort((a, b) => farT(tileOf(a), f[0]) - farT(tileOf(b), f[0])), /* the tile before the door and the door itself: a door in a stack's ring is a fight (seed 649725946, the ore pit at 65,42 beside a crystal mine's guard) */ free = () => { const seen = walkOf(); return own.some(o => doors(o).some(c => seen.has(c)) && visitableCells(o.template, o.x, o.y).some(([x, y]) => !ring[y * Wm + x])); }; if (!own.length) continue;
					// walked without a fight, but round a wood: 33 steps to an ore pit behind it (test/starts.test.js, 72x72, seed 5). No start walks more than 24 where a way through a few trees is shorter; no stack goes for that
					if (free()) { const d = new Map(f.filter(c => !calm[c]).map(c => [c, 1])), q = [...d.keys()], to = new Set(own.flatMap(doors)); let steps = Infinity; for (let h = 0; h < q.length && steps === Infinity; h++) { if (to.has(q[h])) { steps = d.get(q[h]); break; } for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !calm[u] && !d.has(u)) { d.set(u, d.get(q[h]) + 1); q.push(u); } } }
						if (steps > 24) { const trees = c => (alone.get(c) || []).filter(o => !gone.has(o)), w = require('../biome/mineway').wayTo({ W: Wm, H: Hm, from: f.filter(c => !calm[c]), to: own.flatMap(doors), inside: c => Z[c] === z && !planRange[c], open: c => !taken[c], scenery: c => trees(c).length > 0, eyes: c => (ring[c] ? null : []) });
							if (w && w.cut.length && w.cost <= 24 && w.cost < steps - 4) { cut(new Set(w.cut.flatMap(trees)), new Set(w.cut)); recount(); for (const c of w.way) hold[c] = 1; said.push(`${kind} of ${z}: ${steps} steps round a wood, a way through ${w.cut.length} tile(s) of it`); } }
						continue; } let done = false;
					for (const m of own.slice(0, 2)) { const atBorder = s => [-2, 0, 2].some(b => [-2, 0, 2].some(a => { const x = tileOf(s) % Wm + a, y = ((tileOf(s) / Wm) | 0) + b; return x >= 0 && y >= 0 && x < Wm && y < Hm && Z[y * Wm + x] !== z; })), near = objects.filter(s => (s.l || 0) === 0 && isStack(s) && s.template && !gone.has(s) && farT(tileOf(s), tileOf(m)) <= 5 && !(last && loots.some(o => !gone.has(o) && WORTH(o) >= 5000 && farT(tileOf(o), tileOf(s)) <= 1))).sort((a, b) => 9 * atBorder(a) + farT(tileOf(a), tileOf(m)) - 9 * atBorder(b) - farT(tileOf(b), tileOf(m))).slice(0, 4), off = []; for (const s of near) { gone.add(s); off.push(s); eyes(); recount(); if (free()) { done = true; break; } } if (done) { let moved = 0;
						// the stack of another mine beside it steps to a tile where it still watches that mine's door
						for (const s of off) { const x0 = s.x, y0 = s.y, c0 = tileOf(s), kept = here.filter(o => o.type === 'mine' && !/^(sawmill|orePit)$/.test(o.subtype) && !gone.has(o) && farT(tileOf(o), c0) <= 1); if (!kept.length) continue; const spots = [...Array(Wm * Hm).keys()].filter(c => farT(c, c0) <= 3 && c !== c0 && Z[c] === Z[c0] && !taken[c] && !lootAt[c] && !/^..\d+[_|+-]./.test(code(c)) && !undrawnRoad.has(c) && kept.every(o => farT(tileOf(o), c) <= 1)).sort((a, b) => farT(a, c0) - farT(b, c0) || a - b);
							for (const c of spots) { s.x = x0 + c % Wm - c0 % Wm; s.y = y0 + ((c / Wm) | 0) - ((c0 / Wm) | 0); gone.delete(s); eyes(); recount(); if (free()) { s.instanceName = `${s.type}_${s.x}_${s.y}_m`; moved++; break; } gone.add(s); s.x = x0; s.y = y0; } } eyes(); recount();
						said.push(`${kind} of ${z}: ${off.length - moved} stack(s) taken off${moved ? `, ${moved} moved beside its own mine` : ''}`); break; } for (const s of off) gone.delete(s); eyes(); recount(); }
					// no stack alone is in the way: the cheapest way through scenery and past stacks, inside the country and off its walls (biome/mineway.js; seed 60007)
					if (!done) { const at = new Map(), stay = new Set(), N8 = c => { const l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm) l.push(y * Wm + x); } return l; }; for (const s of objects) if ((s.l || 0) === 0 && isStack(s) && s.template && !gone.has(s)) { if (last && loots.some(o => !gone.has(o) && WORTH(o) >= 5000 && farT(tileOf(o), tileOf(s)) <= 1)) stay.add(s); for (const u of N8(tileOf(s))) at.set(u, [...(at.get(u) || []), s]); }
						const trees = c => (alone.get(c) || []).filter(o => !gone.has(o)), w = require('../biome/mineway').wayTo({ W: Wm, H: Hm, from: walkOf(), to: own.flatMap(doors), inside: c => Z[c] === z && !planRange[c], open: c => !taken[c], scenery: c => trees(c).length > 0 && N8(c).every(u => Z[u] === z || taken[u]), eyes: c => { const l = at.get(c) || []; return l.some(s => stay.has(s)) ? null : l; } });
						if (w) { for (const s of w.stacks) gone.add(s); eyes(); recount(); cut(new Set(w.cut.flatMap(trees)), new Set(w.cut)); recount(); for (const c of w.way) hold[c] = 1; if (free()) { done = true; said.push(`${kind} of ${z}: a way through ${w.cut.length} tile(s) of scenery and past ${w.stacks.size} stack(s)`); } } }
					if (!done) said.push(`${kind} of ${z} STILL SHUT`); } }); if (said.length) { console.error(`[gen] the plan's starts and their own wood and ore: ${said.join(', ')}`); if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } } }; ownMines(false);
			// the side lands set aside for a keymaster's pocket (keymaster.js, below): one way from each neighbor and no stack in it, the border guards stand there
			const pocketsAsked = Math.round(Number((params.biomes || {}).keymasterPockets) || 0), portalLands = new Set(objects.filter(o => (o.l || 0) === 0 && /^monolith/.test(o.type)).map(o => Z[tileOf(o)])), pocketLands = new Set(pocketsAsked >= 1 ? roles.map((r, z) => (r === 'bay' && !((pl.mapLay.owners || [])[z]) && !portalLands.has(z) ? z : -1)).filter(z => z >= 0).map(z => [rng(), z]).sort((a, b) => a[0] - b[0]).slice(0, pocketsAsked).map(v => v[1]) : []);
			roles.forEach((role, z) => { if (role !== 'bay') return; const n = new Map(), shared = !(pl.mapLay.owners || [])[z]; for (let c = 0; c < Wm * Hm; c++) if (Z[c] === z) for (const q of [c + 1, c - 1, c + Wm, c - Wm]) if (q >= 0 && q < Wm * Hm && roles[Z[q]] === 'home') n.set(Z[q], (n.get(Z[q]) || 0) + 1);
				for (const to of [...n].filter(v => v[1] >= 8 && (!(pl.mapLay.owners || [])[z] || pl.mapLay.owners[z].includes(v[0]))).sort((a, b) => b[1] - a[1]).map(v => v[0]).slice(0, shared ? 2 : 1)) { const ways = [], r = cutDoors({ W: Wm, H: Hm, zone: Z, z, to, n: pocketLands.has(z) ? 1 : shared ? 2 : 3, open: c => !taken[c], scenery: c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); return l.length ? l : null; }, keep: c => !!ring[c] || !!lootAt[c], rng, cut, post: g => ways.push(g) }); cutBy.push({ z, to, ways, no: r.no, shared }); } });
			// into a land of its own Bottleneck guard share says how many ways have no stack, where the player moved it
			const chokes = (mapPlan.levers || {}).chokeGuardRatio, openWays = n => (chokes === undefined ? 0 : Math.round((1 - Number(chokes)) * n));   // without the slider none: a way into another land has its guard, whoever owns the land (S048, the lead 2026-12-25; one of three was open where every country had such a land: 4 starts on 139 maps walked in)
			const alone1 = cutBy.filter(q => !q.shared), bare1 = openWays(3) > 0 && alone1.length === mapPlan.n && alone1.every(q => q.ways.length >= 2); for (const q of cutBy) { ways += q.ways.length; q.ways.slice(pocketLands.has(q.z) ? 9 : bare1 && !q.shared ? openWays(q.ways.length) : 0).forEach(g => post(g, usual)); }
			console.error(`[gen] the plan's ways into its side lands: ${cutBy.map(q => `${q.z} from ${q.to}: ${q.ways.length}`).join(', ')}; ${bare1 ? 'one of each without a stack' : 'a stack in every one'}`);
				// a wild land that crosses the map or lies round the countries: more gates to it than the one its seam came with, each with a stack
				if (mapPlan.big) { const M = roles.indexOf('middle'), got = []; roles.forEach((role, z) => { if (role !== 'home' && !pl.mapLay.free.includes(z)) return; const at = []; cutDoors({ W: Wm, H: Hm, zone: Z, z: M, to: z, n: mapPlan.gates, apart: Math.round(0.15 * Wm), open: c => !taken[c], scenery: c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); return l.length ? l : null; }, keep: c => !!ring[c] || !!lootAt[c], rng, cut, prefer: gateOf[z] && gateOf[z].length ? c => -0.35 * farT(c, gateOf[z][0]) : null, post: g => at.push(g) }); at.forEach(g => post(g, usual)); got.push(`${z}: ${at.length}`); }); console.error(`[gen] the plan's gates to its wild land, more than the first: ${got.join(', ')}`); }
			let markDoor = -1; const wayOf = new Uint8Array(Wm * Hm);   // the countries' ways
			// the middle holds what everybody faces: a dragon utopia as near its center as the ground lets it stand (Sands of Blood has a walled temple there); scenery makes way, no building and no way does
			{
				// a pyramid for a temple; a castle in the middle came with the lands
				const pyr = mapPlan.center === 'temple' ? h3ObjectTemplates([roots.userDir, roots.installDir].filter(Boolean), 63, null, 'sand').get(0) || null : null, U = pyr ? { type: 'pyramid', subtype: 'pyramid', tpl: pyr } : require('../biome/economy').CORE_BANKS.find(b => b.type === 'dragonUtopia'), M = roles.indexOf('middle'), { x: cx, y: cy } = pl.mapLay.seeds[M], yields = new Map(), of = c => [...(alone.get(c) || []), ...(yields.get(c) || [])].filter(o => !gone.has(o)), can = [], guardAt = new Set(objects.filter(o => (o.l || 0) === 0 && isStack(o)).map(tileOf));
				for (const { o } of list) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) { const c = y * Wm + x; if (!yields.has(c)) yields.set(c, []); yields.get(c).push(o); }
				// a building that stands lower on the screen and whose picture lies over the landmark's hides it (a tavern before the pyramid, five players, seed 7103)
				const tall = here.filter(o => !isStack(o) && !REMOVABLE_TYPES.has(o.type) && visitableCells(o.template, o.x, o.y).length && !gone.has(o)).map(o => ({ x: o.x, y: o.y, w: o.template.mask[0].length, h: o.template.mask.length })), uw = U.tpl.mask[0].length, uh = U.tpl.mask.length;
				const hides = (x, y) => tall.filter(o => o.y > y && o.y - o.h < y && o.x > x - uw && o.x - o.w < x).length;
				// nor may it take the last way into another building (72x72, seed 7007: a school)
				const fronts = here.filter(o => !isStack(o) && !gone.has(o) && (!REMOVABLE_TYPES.has(o.type) || oneSided(o)) && visitableCells(o.template, o.x, o.y).length).map(o => ({ o, at: visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => (y + b) * Wm + x + a)).filter(c => c >= 0 && c < Wm * Hm && !taken[c]) }));
				// and one tile lies between it and the next building (R124)
				const bodyAt = here.filter(o => !isStack(o) && !gone.has(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length).map(o => ({ o, at: [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)] })), crowd = (all, goes) => bodyAt.filter(q => !goes.has(q.o) && q.at.some(([a, b]) => all.some(c => Math.max(Math.abs(c % Wm - a), Math.abs(((c / Wm) | 0) - b)) <= 1))).length;
				for (let dy = -5; dy <= 6; dy++) for (let dx = -4; dx <= 7; dx++) {
					const x = cx + dx, y = cy + dy, feet = blockingCells(U.tpl, x, y), door = visitableCells(U.tpl, x, y)[0]; if (!door || [...feet, door].some(([a, b]) => a < 1 || b < 1 || a >= Wm - 1 || b >= Hm - 2)) continue;
					const all = [...new Set([...feet, door].map(([a, b]) => b * Wm + a))], front = [-1, 0, 1].map(i => (door[1] + 1) * Wm + door[0] + i); if (all.some(c => Z[c] !== M || guardAt.has(c) || (taken[c] && !of(c).length)) || front.some(c => guardAt.has(c) || (taken[c] && !of(c).length))) continue;
					const goes = new Set(all.flatMap(of)); if (fronts.some(f => !goes.has(f.o) && f.at.length && f.at.every(c => all.includes(c)))) continue;
					const off = Math.abs(feet.reduce((n, p) => n + p[0], 0) / feet.length - cx) + Math.abs(feet.reduce((n, p) => n + p[1], 0) / feet.length - cy); can.push({ v: off + 0.2 * all.filter(c => taken[c]).length + 1.5 * new Set(all.flatMap(c => yields.get(c) || [])).size + 0.5 * all.filter(c => lootAt[c]).length + 3 * hides(x, y) + 4 * crowd(all, goes) + 6 * all.filter(c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c)).length /* on no road (R4) */, x, y, all, front }); }
				const spot = mapPlan.center === 'castle' ? null : can.sort((a, b) => a.v - b.v).reduce((got, p) => got || (whole(p.all.filter(c => !taken[c])) && peace(p.all.filter(c => !taken[c])) ? p : null), null) || (mapPlan.center === 'castle' ? null : can.find(p => walk(p.all.filter(c => !taken[c]))) || null);   // the second try may part ground a stack parts anyway: the ways and the starts are looked after at the end
				if (spot) {
					const set = new Set([...spot.all, ...spot.front].flatMap(of)), left = []; for (const o of set) { gone.add(o); for (const [x, y] of blockingCells(o.template, o.x, o.y)) { const c = y * Wm + x; if (x < 0 || y < 0 || x >= Wm || y >= Hm) continue; taken[c] = 0; blk[c] = 0; if (!ring[c]) calm[c] = 0; if (!spot.all.includes(c) && !spot.front.includes(c)) left.push(c); } }
					for (const o of set) if (visitableCells(o.template, o.x, o.y).length) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { const c = y * Wm + x; taken[c] = 0; blk[c] = 0; if (!ring[c]) calm[c] = 0; }
					for (const c of left) lay(c); for (const c of spot.all) { taken[c] = 1; blk[c] = calm[c] = OCCUPIED; } for (const c of spot.front) hold[c] = 1; // nothing is laid under its picture
					U.tpl.mask.forEach((r, j) => { for (let i = 0; i < r.length; i++) put(hold, spot.x - r.length + 1 + i, spot.y - U.tpl.mask.length + 1 + j); });
					objects.push({ instanceName: `${U.type}_${spot.x}_${spot.y}_n`, l: 0, x: spot.x, y: spot.y, type: U.type, subtype: U.subtype, template: { animation: U.tpl.animation, editorAnimation: '', mask: U.tpl.mask, visitableFrom: U.tpl.visitableFrom } });
				}
				// what lay there goes to the nearest free tile of the middle
				if (spot) for (const p of loots) { const c = tileOf(p); if (!spot.all.includes(c)) continue; let to = -1; for (let q = 0; q < Wm * Hm; q++) if (Z[q] === M && !taken[q] && !hold[q] && !lootAt[q] && (to < 0 || farT(q, c) < farT(to, c))) to = q;
					lootAt[c] = 0; if (to < 0) { gone.add(p); continue; } p.x += to % Wm - c % Wm; p.y += ((to / Wm) | 0) - ((c / Wm) | 0); p.instanceName = `${p.type}_${p.x}_${p.y}_n`; lootAt[to] = 1; hold[to] = 1; const q = pieces.find(v => v.o === p); if (q) q.c = to; }
				if (spot) markDoor = spot.front[1];
				if (spot) { const g = spot.front[1]; if (!taken[g] && !lootAt[g]) post(g, 30000); }   // the strong stack of the middle stands at its door
				console.error(`[gen] the plan's middle: ${mapPlan.center === 'castle' ? 'a castle' : spot ? `a ${U.type} at ${spot.x},${spot.y}` : `NO ROOM for its ${U.type} (${can.length} places looked at)`}`);
			}
			recount(); told('doors and landmark');
			// every country has a way into the middle, and into every side land that touches it
			const homesAt = z => { const n = new Map(); for (let c = 0; c < Wm * Hm; c++) if (Z[c] === z) for (const q of [c % Wm ? c - 1 : -1, c % Wm < Wm - 1 ? c + 1 : -1, c - Wm, c + Wm]) if (q >= 0 && q < Wm * Hm && roles[Z[q]] === 'home') n.set(Z[q], (n.get(Z[q]) || 0) + 1); return [...n].filter(v => v[1] >= 3 && (!(pl.mapLay.owners || [])[z] || pl.mapLay.owners[z].includes(v[0]))).map(v => v[0]); };
			for (const [goal, lands] of [[roles.indexOf('middle'), [...(markDoor >= 0 ? [{ door: markDoor }] : []), ...roles.map((r, z) => (r === 'home' || pl.mapLay.free.includes(z) ? z : -1)).filter(z => z >= 0)]], ...roles.map((r, z) => (r === 'bay' ? [z, homesAt(z)] : null)).filter(Boolean)]) {
				recount(); const g = gatesToMiddle({ W: Wm, H: Hm, zone: Z, lands, mid: goal, open: c => !taken[c], scenery: c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); return l.length ? l : null; }, cut, post: c => post(c, usual), hold: c => { hold[c] = 1; wayOf[c] = 1; } });
				if (g.cut.length || g.none.length) console.error(`[gen] the plan's gates to ${roles[goal] === 'middle' ? 'the middle' : `side land ${goal}`}: ${g.cut.map(([z, n, at]) => `${typeof z === 'object' ? 'its landmark' : `land ${z}`} through ${n} tile(s) at ${at}`).join(', ') || 'all there'}${g.none.length ? `; NONE for ${g.none.map(z => (typeof z === 'object' ? 'its landmark' : `land ${z}`)).join(', ')}` : ''}`); }
			if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); }
			recount();
			// the middle gets the dearest pieces of all countries: it is what everybody looks at
			const mid = markDoor >= 0 || mapPlan.center === 'castle' ? -1 : roles.indexOf('middle'); if (mid >= 0) pieces.slice().sort((a, b) => b.worth - a.worth).slice(0, 5).forEach(p => { p.zone = mid; });
			const heart = pl.mapLay.seeds[roles.indexOf('middle')].y * Wm + pl.mapLay.seeds[roles.indexOf('middle')].x, per0 = roles.map((r, z) => pieces.filter(p => p.zone === z).length), least = Math.min(...per0.filter((_, z) => roles[z] === 'home')),
				// every country gives as many of its loose pieces into niches as the poorest can: by its own share one start lost twice what the other did (seed 48219, two players)
				per = per0.map((n, z) => (roles[z] === 'home' ? least : n)), sound = g => c => walk(c) && g(c);
			const near8 = c => { let n = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x < 0 || y < 0 || x >= Wm || y >= Hm || taken[y * Wm + x]) n++; } return n; };
			// each castle's own road, to its sawmill and its ore pit (ownroads.js); laid before the niches, so that everything after keeps off it
			// and both kinds of roads come to the amount the map's own original has (mapplan.js waysOf; S752, the lead 2026-12-25): a castle's road goes on to the next doors of its land, a net gets branches
			if (mapPlan.roads === 'own' || (mapPlan.roads === 'net' && mapPlan.roadGoal)) {
				const inMap1 = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm, wayIn = o => { const [vx, vy] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y], l = allowedDirs(o.template).map(([a, b]) => [vx + a, vy + b, a, b]).filter(([x, y]) => inMap1(x, y) && !taken[y * Wm + x]).sort((p, q) => !!(p[2] && p[3]) - !!(q[2] && q[3]) || lootAt[p[1] * Wm + p[0]] - lootAt[q[1] * Wm + q[0]] || Math.abs(p[2]) - Math.abs(q[2]) || q[3] - p[3])[0]; return l ? { door: vy * Wm + vx, front: l[1] * Wm + l[0] } : null; };
				const isTown = o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && !gone.has(o), first1 = (pl.playerStarts || []).map((q, i) => [objects.find(o => isTown(o) && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4 && Z[tileOf(o)] === i), i]);
				// a castle to take has its road too, on 19 of 27 of the originals with such roads (ownends.js, 2026-12-25): one to a land, where that land has a sawmill or an ore pit
				const roaded = new Set(first1.map(v => v[1])), castles = [...first1, ...objects.filter(o => isTown(o) && !first1.some(v => v[0] === o)).map(o => [o, Z[tileOf(o)]]).filter(([, i]) => i >= 0 && !roaded.has(i) && roaded.add(i))].map(([t, i]) => { const w = t && wayIn(t); if (!w) return null; const goals = ['sawmill', 'orePit'].map(k => here.filter(o => !gone.has(o) && o.type === 'mine' && o.subtype === k && Z[tileOf(o)] === i).map(wayIn).filter(Boolean)).filter(l => l.length); return { gate: w.door, front: w.front, goals, land: i }; }).filter(Boolean);
				let ground1 = 0; for (let c = 0; c < Wm * Hm; c++) if (!/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c])) ground1++; const want1 = mapPlan.roadGoal ? mapPlan.roadGoal / 1000 * ground1 : 0, partsR = c => /^(..\d+[_|+-])(p[a-z]\d+[_|+-])?(.*)$/.exec(code(c));
				// the further doors: every mine, and every second of the other buildings (a road at 24 of 100 mines there and at 9 of 100 others)
				/* never a prison: the road is laid onto the door's own tile, and no road lies under one (S053, R17) */ const doors1 = want1 ? here.filter(o => !gone.has(o) && (o.l || 0) === 0 && o.type !== 'prison' && !isStack(o) && !isTown(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length && (o.type === 'mine' || rng() < 0.5)).map(o => ({ ...wayIn(o), land: Z[tileOf(o)], first: o.type === 'mine' })).filter(g => g.front !== undefined) : [], keen1 = want1 ? [...doors1.filter(g => g.first), ...objects.filter(isTown).map(t => ({ ...wayIn(t), land: Z[tileOf(t)] })).filter(g => g.front !== undefined), ...doors1.filter(g => !g.first).filter(() => rng() < 0.2)] : [];   /* of 100 ends of the originals' roads 32 lie at a castle, 50 at a mine and 9 at another door; ours had 43 there (roadshape.js, S779) */
				if (want1 && mapPlan.roads === 'own') { const S = castles.filter(k => first1.some(v => v[1] === k.land)).length, most1 = want1 / castles.length >= 20 ? castles.length : Math.max(S, Math.min(castles.length, Math.floor(want1 / 20))); castles.length = Math.min(castles.length, most1);   // too few tiles for every castle: the starts have theirs, all alike
					for (const k of castles) { k.share = want1 / castles.length; k.more = keen1.filter(g => g.land === k.land && g.door !== k.gate); } }
				// a road may go through trees, but through no wall: not beside another land, not where a building, a mine or a castle has a tile
				const inner = c => { for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm && Z[y * Wm + x] !== Z[c]) return false; } return true; }, solid = new Set(objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && !isStack(o) && visitableCells(o.template, o.x, o.y).length).flatMap(o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].map(([x, y]) => y * Wm + x))), firmAt = c => !solid.has(c), housed = new Set(objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && !isStack(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))).flatMap(o => visitableCells(o.template, o.x, o.y)).map(([x, y]) => y * Wm + x));   // housed: a building's own tile, where a road ends
				const jail = new Set(objects.filter(o => (o.l || 0) === 0 && o.type === 'prison' && o.template && !gone.has(o)).flatMap(o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]).map(([x, y]) => y * Wm + x)), takes = c => !jail.has(c) && !housed.has(c) /* no road goes on through a building (S780) */ && (!taken[c] || (inner(c) && (alone.get(c) || []).some(o => !gone.has(o)) && firmAt(c))),   /* no road under a prison (S053, R17) */ back1 = backsOf(), dearR = c => (back1[c] ? 8 : 0) + ([c % Wm ? c - 1 : c, c % Wm < Wm - 1 ? c + 1 : c, c - Wm, c + Wm].some(u => u >= 0 && u < Wm * Hm && String(code(u)).slice(0, 2) !== String(code(c)).slice(0, 2)) ? 3 : 0) + (taken[c] ? 4 : 0) + (lootAt[c] ? 6 : 0) + (ring[c] ? 5 : 0) + (near8(c) > 3 ? 1.2 : 0), net1 = mapPlan.roads === 'net', letters = ['pd', 'pg', 'pc'], had1 = new Set(); if (net1) for (let c = 0; c < Wm * Hm; c++) if ((partsR(c) || [])[2]) had1.add(c);
				const OR = require('../biome/ownroads'), r = net1 ? { roads: [], none: 0, why: [], ...(a => { const b = OR.branches({ ...a, cells: a.cells, goals: keen1 }); if (b.cells.size >= 0.85 * want1) return b; const b2 = OR.branches({ ...a, cells: b.cells, goals: doors1, want: 0.85 * want1, ends: b.ends }); for (const [c, u] of b2.from) if (!b.from.has(c)) b.from.set(c, b.from.get(u) === undefined ? u : b.from.get(u)); return { cells: b2.cells, from: b.from, laid: b.laid + b2.laid }; })({ W: Wm, H: Hm, cells: had1, open: takes, land: c => Z[c], dear: dearR, shut: c => housed.has(c), rng, want: want1, most: 40, ends: Math.max(0, Math.round(require('../biome/bodies').drawCharacter(params.seed).arms[0] * ground1 / 1000) - require('../biome/roadarms').endsOf({ W: Wm, H: Hm, cells: had1, gate: (g => c => g.has(c))(new Set(objects.filter(isTown).flatMap(t => { const v = wayIn(t); return v && v.front !== undefined ? [v.front, v.door, v.front + 1, v.front - 1] : []; }))) })) }) } : OR.ownRoads({ W: Wm, H: Hm, castles, open: (c, k) => Z[c] === k.land && takes(c), dear: dearR, rng });
				// every start has a road at its gate, and no road stops short of a town's (R14, the lead 2026-12-27; the player: "pavillion town that doesn't have a road"): such a town gets a short one, to the nearest road or door of its land. Of the other towns as many stay without as on the map's own original, those farthest from a road
				const gated = [0, 0]; { const rngT = xorshift(((params.seed || 1) ^ 0x6a7e) >>> 0), doorsT = here.filter(o => !gone.has(o) && (o.l || 0) === 0 && o.type !== 'prison' && !isStack(o) && !isTown(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length).map(o => ({ ...wayIn(o), land: Z[tileOf(o)] })).filter(g => g.front !== undefined);
					const all1 = objects.filter(isTown).map(t => ({ t, w: wayIn(t) })).filter(v => v.w), near1 = v => Math.min(99, ...[...r.cells].map(c => farT(c, v.w.door))), own1 = require('../biome/bodies').drawCharacter(params.seed).bareTowns, may = own1 === null || own1 === undefined ? all1.length : Math.floor(own1 * all1.length); let lone1 = all1.filter(v => !r.cells.has(v.w.front)).length;
					for (const { t, w } of all1.map(v => [first1.some(q => q[0] === v.t) ? -1 : near1(v), v]).sort((p, q) => p[0] - q[0]).map(v => v[1])) { if (r.cells.has(w.front)) continue; if (lone1 <= may && !first1.some(v => v[0] === t) && near1({ w }) > 3) continue; lone1--; const land = Z[tileOf(t)], goal = [...doorsT.filter(g => g.land === land), ...[...r.cells].filter(c => Z[c] === land && !housed.has(c)).map(c => ({ door: c, front: c }))];
						const q = OR.ownRoads({ W: Wm, H: Hm, castles: [{ gate: w.door, front: w.front, goals: goal.length ? [goal] : [], land }], open: c => (Z[c] === land && takes(c)) || (r.cells.has(c) && !housed.has(c)), dear: dearR, rng: rngT, most: 30 }), way = q.cells.size ? [...q.cells] : [w.door, w.front]; gated[q.cells.size ? 0 : 1]++; for (const c of way) { if (r.cells.has(c)) continue; r.cells.add(c); if (net1 && had1.size) r.from.set(c, [...had1][0]); } } }
				{ const through = [...r.cells].filter(c => !had1.has(c) && taken[c] && firmAt(c)); if (through.length) { cut(new Set(through.flatMap(c => (alone.get(c) || []).filter(o => !gone.has(o)))), new Set(through)); if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } recount(); } }
				for (const c of r.cells) hold[c] = 1; pl.roadCells = new Set(r.cells); if (mapPlan.roadsOff) for (const c of r.cells) undrawnRoad.set(c, 1);
				else {
					const kindR = new Map(); if (net1) for (const c of r.cells) kindR.set(c, (partsR(had1.has(c) ? c : r.from.get(c)) || [])[2]);
					for (const [c, v] of solveRoadTiles(r.cells, Wm, Hm, rng)) { const q = partsR(c); if (q) rows[(c / Wm) | 0][c % Wm] = `${q[1]}${String(kindR.get(c) || letters[mapPlan.seat.roadType]).slice(0, 2)}${v.dir}${FLIP_CODES[v.flip]}${q[3]}`; } }
				console.error(net1 ? `[gen] the plan's road net: ${had1.size} tiles, ${r.laid} branch(es) to doors beside it, ${r.cells.size} now (the original's number gives ${want1.toFixed(0)})` : `[gen] the plan's own roads: ${r.roads.length} castle(s) of ${castles.length}, ${r.roads.join('/')} tiles${want1 ? ` (the original's number gives ${want1.toFixed(0)})` : ''}, ${r.on} further door(s), ${r.none} mine(s) without one${r.why.length ? ` (${r.why.join(', ')})` : ''}${mapPlan.roadsOff ? ', none drawn: roads are off' : ''}`);
				if (gated[0] || gated[1]) console.error(`[gen] towns no road reached: ${gated[0]} given one to the nearest door or road, ${gated[1]} with the tiles before the gate alone`);
			}
			// who has a stack: the mines and the dwellings of levels 1 to 3, as many as on the original the map follows (biome/ownguards.js, S050). Every country alike; its nearest sawmill and ore pit stay free; the player's own sliders stand
			let nicheNeed = null, stackGoal = Infinity; { const lv = mapPlan.levers || {}, dens = lv.guardDensity === undefined ? 1 : Math.max(0, Math.min(1, Number(lv.guardDensity))), { chooseGuarded, seatsFor, roomsBehind, waysBetween, spareWay } = require('../biome/ownguards'), isRoadTile = c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), inM = (x, y) => x >= 0 && y >= 0 && x < Wm && y < Hm, at9 = (c, r = 1) => { const l = []; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (inM(c % Wm + a, ((c / Wm) | 0) + b)) l.push(c + b * Wm + a); return l; };
				const frontsOf = o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => inM(x, y)).map(([x, y]) => y * Wm + x), feetOf = o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].filter(([x, y]) => inM(x, y)).map(([x, y]) => y * Wm + x);
				const standing = () => objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)).map(o => ({ o, c: tileOf(o) })), nearOf = (o, l) => { const f = feetOf(o); return l.filter(s => f.some(c => farT(c, s.c) <= 3)); }, levelOf = o => dwellingLevels.get(`${o.type}|${o.subtype}`) || (/^randomDwelling/.test(o.type) ? 1 : 9);
				// of a player's country: whose it is, and which of its kind from the castle
				const grouped = (l, key) => { const n = new Map(); return l.map(o => { const z = Z[tileOf(o)], g = roles[z] === 'home' && gateOf[z] && gateOf[z].length ? gateOf[z][0] : -1; return { o, z, d: g >= 0 ? farT(tileOf(o), g) : -1 }; }).sort((a, b) => a.d - b.d).map(v => { if (v.d < 0) return { ...v, rank: -1, land: -1, kind: key(v.o) }; const k = `${v.z} ${key(v.o)}`, r = n.get(k) || 0; n.set(k, r + 1); return { ...v, rank: r, land: v.z, kind: `${key(v.o)} ${r}` }; }); };
				const said = [], pct = (l, f) => (l.length ? Math.round(100 * l.filter(f).length / l.length) : 0); eyes();
				// a dwelling's stack goes where it watches nothing else of worth, no way and no border of two lands
				if (lv.guardDwellings === undefined && own1.dwellEyes !== undefined) {
					const all = standing(), small = grouped(here.filter(o => !gone.has(o) && /^(creatureGenerator|randomDwelling)/.test(o.type) && levelOf(o) <= 3), o => `dwelling ${levelOf(o)}`), smalls = new Set(small.map(v => v.o)), needs = new Uint8Array(Wm * Hm);
					for (const o of here) { if (gone.has(o) || isStack(o) || smalls.has(o)) continue; const loose = REMOVABLE_TYPES.has(o.type) && !oneSided(o); if (loose ? /^(pandoraBox|prison)$/.test(o.type) || (WORTH(o) >= 2500 && o.type !== 'treasureChest') : /^(mine|abandonedMine|creatureBank|crypt|dragonUtopia|pyramid|creatureGenerator|randomDwelling|monolith|subterraneanGate|border|quest|keymaster|garrison|prison)/.test(o.type)) for (const c of [tileOf(o), ...(loose ? [] : frontsOf(o))]) needs[c] = 1; }
					const lets = s => at9(s.c, 2).every(c => Z[c] === Z[s.c] && !wayOf[c] && !roomAt[c]) && at9(s.c).every(c => !needs[c]); for (const v of small) { const l = nearOf(v.o, all); v.has = l.length > 0; v.must = v.has && !l.every(lets); }
					const before = pct(small, v => v.has), keep = chooseGuarded({ items: small, share: dens * own1.dwellEyes / 100, rng }); for (const v of keep) for (const c of [tileOf(v.o), ...frontsOf(v.o)]) needs[c] = 1;
					for (const v of small) if (v.has && !keep.has(v)) { const l = nearOf(v.o, all).filter(s => !gone.has(s.o)); if (l.every(lets)) for (const s of l) gone.add(s.o); } eyes(); recount(); const left = standing(); said.push(`${small.length} dwelling(s) of levels 1 to 3: ${before} to ${pct(small, v => nearOf(v.o, left).length > 0)} percent (its original's ${own1.dwellEyes})`); }
				// a mine's stack stands beside its way in, on no road and three tiles from another where that can be had
				if (!(lv.guardMines !== undefined && Number(lv.guardMines) === 0) && own1.mineEyes !== undefined && able.length) {
					const why1 = [0, 0], force1 = { home: 0.5, middle: 1.2 }, seat = v => { const door = tileOf(v.o), front = frontsOf(v.o), own = new Set(front), l = standing(); for (const [apart, road] of [[2, false], [1, false], [1, true]]) { const c = seatsFor({ W: Wm, H: Hm, door, front, rng, ok: u => !taken[u] && !lootAt[u] && !wayOf[u] && !roomAt[u] && !bar(u, v.o) && Z[u] === v.z && (road || !isRoadTile(u)) && !l.some(s => farT(s.c, u) <= apart) }).find(u => peace(at9(u).filter(q => !calm[q]), own)); if (c !== undefined) return c; } why1[at9(tileOf(v.o)).some(u => !taken[u] && !lootAt[u] && Z[u] === v.z) ? 1 : 0]++; return -1; };
					for (const [name, l, share, weight] of [['gem and gold mines', grouped(here.filter(o => !gone.has(o) && o.type === 'mine' && !/^(sawmill|orePit)$/.test(o.subtype)), o => o.subtype), own1.mineEyes, 1], ['sawmills and ore pits', grouped(here.filter(o => !gone.has(o) && o.type === 'mine' && /^(sawmill|orePit)$/.test(o.subtype)), o => o.subtype), own1.oreEyes, 0.5]]) {
						if (!l.length) continue; for (const v of l) { v.has = !!ring[tileOf(v.o)]; v.must = v.has; v.never = !v.has && ((weight < 1 && v.rank === 0) || seat(v) < 0); } const before = pct(l, v => v.has); let none = 0;
						for (const v of chooseGuarded({ items: l, share: dens * share / 100, rng })) { if (v.has) continue; const c = seat(v); if (c < 0) { none++; continue; } post(c, Math.max(1000, weight * (force1[roles[v.z]] || 0.8) * usual)); }
						said.push(`${l.length} ${name}: ${before} to ${pct(l, v => ring[tileOf(v.o)])} percent (${share})${none ? `, ${none} without room for it` : ''}${why1[0] + why1[1] ? `, no place at ${why1.join(' and ')} (no free tile, would cut the ground)` : ''}`); why1.fill(0); } }
				// more stacks than the original has: ways between the lands go, scenery in their place, and their stacks with them
				// and as many treasure rooms as it has, below: every one brings a stack
				eyes(); recount(); let ground2 = 0; for (let c = 0; c < Wm * Hm; c++) if (!/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c])) ground2++; stackGoal = dens * own1.stacks / 1000 * ground2;
				if (own1.rooms !== undefined && dens > 0) nicheNeed = Math.max(0, Math.round(dens * own1.rooms / 1000 * ground2) - roomsBehind({ W: Wm, H: Hm, open: c => !taken[c], stacks: standing().map(s => s.c), loot: c => !!lootAt[c] }).filter(r => r.loot >= 2).length);
				if (['interconnectivity', 'openPathRoad', 'openPathNoRoad', 'borderSolidity', 'chokeGuardRatio', 'guardBottlenecks'].every(k => lv[k] === undefined)) {
					const goal2 = stackGoal - (nicheNeed || 0), tried = new Set(), homeZ = z => roles[z] === 'home', firm2 = new Uint8Array(Wm * Hm), needs2 = new Uint8Array(Wm * Hm);
					for (const o of here) { if (gone.has(o) || isStack(o)) continue; const loose = REMOVABLE_TYPES.has(o.type) && !oneSided(o); if (loose) firm2[tileOf(o)] = 1; else for (const c of frontsOf(o)) firm2[c] = 1; if (loose ? WORTH(o) >= 2500 || /^(pandoraBox|prison)$/.test(o.type) : /^(mine|abandonedMine|creatureBank|crypt|dragonUtopia|pyramid|creatureGenerator|randomDwelling|monolith|subterraneanGate|border|quest|keymaster|garrison|prison)/.test(o.type)) for (const c of [tileOf(o), ...(loose ? [] : frontsOf(o))]) needs2[c] = 1; }
					const waysNow = () => waysBetween({ W: Wm, H: Hm, open: c => !taken[c], land: c => Z[c], stacks: standing().map(s => s.c) }), key2 = w => w.cells.slice().sort((a, b) => a - b).join(), triedK = new Set(), first2 = waysNow(), needed = (a, b) => homeZ(a) !== homeZ(b); let had2 = standing().length, closed2 = 0;
					for (let t = 0; t < 80; t++) { const ways2 = waysNow(), n = standing().length + ways2.filter(w => !w.stacks.length).length; if (n <= goal2) break; for (const w of ways2) if (triedK.has(key2(w))) tried.add(w); const w = spareWay({ ways: ways2, home: homeZ, needed, tried, rng }); if (!w) break; triedK.add(key2(w));
						for (const z of rng() < 0.5 ? [w.a, w.b] : [w.b, w.a]) { const side = w.cells.filter(c => Z[c] === z); if (side.some(c => firm2[c] || roomAt[c] || isRoadTile(c)) || !whole(side) || !side.every(c => lay(c, true))) continue; let ok2 = true; for (const c of side) if (!lay(c)) ok2 = false; if (!ok2) break;
							const others = ways2.filter(v => v !== w); for (const s of standing()) if (w.stacks.includes(s.c) && !others.some(v => v.stacks.includes(s.c)) && at9(s.c).every(c => !needs2[c])) gone.add(s.o); closed2++; eyes(); recount(); break; } }
					if (closed2) said.push(`${closed2} of ${first2.length} ways between lands closed, ${had2} stacks to ${standing().length} (its original's number gives ${goal2.toFixed(0)})`); }
				if (nicheNeed !== null) said.push(`${nicheNeed} treasure room(s) to come (its original's number gives ${(own1.rooms / 1000 * ground2).toFixed(0)}, ${own1.roomSize} pieces in one)`); if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } recount(); if (said.length) console.error(`[gen] the plan's stacks as on its original: ${said.join('; ')}`); }
			const sortOf = o => (/^(randomArtifact|artifact|spellScroll)/.test(o.type) ? 'artifact' : /^(resource|randomResource)$/.test(o.type) ? 'resource' : o.type);
			const moveP = (p, c) => { const f = tileOf(p.o), x = p.o.x - f % Wm + c % Wm, y = p.o.y - ((f / Wm) | 0) + ((c / Wm) | 0); lootAt[f] = 0; lootAt[c] = 1; hold[c] = 1; p.c = c; p.o.x = x; p.o.y = y; p.o.instanceName = `${p.o.type}_${x}_${y}_n`; };   // from where it lies now: a piece may be moved twice
			// its treasure rooms: as many in every player's country, the others where the most loose pieces are; dug into the thick of the woods, and what finds no place there goes into a niche at their edge
			const stackTiles = () => objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)).map(tileOf), inOrder = roles.map((_, z) => z).sort((a, b) => (roles[b] === 'middle') - (roles[a] === 'middle')), roomSizes = roles.map(() => []), postAt = (g, worth, z) => post(g, z === mid ? Math.max(30000, force(worth)) : force(worth)); let dugRooms = null;
			if (nicheNeed) { const size1 = () => Math.min(9, 2 + Math.floor(-Math.log(1 - 0.999 * rng()) * Math.max(0.3, own1.roomSize - 1.6))), all1 = Math.max(1, per.reduce((a, b) => a + b, 0)), homes1 = inOrder.filter(z => roles[z] === 'home'), each1 = homes1.length ? Math.round(nicheNeed * homes1.reduce((a, z) => a + per[z], 0) / all1 / homes1.length + 0.6 * (rng() - 0.5)) : 0, shape1 = Array.from({ length: each1 }, size1);
				for (const z of homes1) roomSizes[z] = shape1.slice(); const rest1 = inOrder.filter(z => roles[z] !== 'home'); for (let k = nicheNeed - each1 * homes1.length; k > 0 && rest1.length; k--) { const z = rest1.reduce((a, b) => (per[b] / (roomSizes[b].length + 1) > per[a] / (roomSizes[a].length + 1) ? b : a)); roomSizes[z].push(size1()); }
				const solid2 = new Set(objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && !isStack(o) && visitableCells(o.template, o.x, o.y).length).flatMap(o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].map(([x, y]) => y * Wm + x)));
				dugRooms = carveRooms({ W: Wm, H: Hm, zone: Z, zones: inOrder, wood: c => !!taken[c] && !solid2.has(c) && !roomAt[c] && (alone.get(c) || []).some(o => !gone.has(o)), open: c => !taken[c], near: c => !calm[c] && !hold[c] && !lootAt[c], stacks: stackTiles(), towns: sites.map(tileOf), groups: z => roomSizes[z], loot: pieces, kind: p => sortOf(p.o), calm: peace,
					cut: cells => { cut(new Set(cells.flatMap(c => (alone.get(c) || []).filter(o => !gone.has(o)))), new Set(cells)); refill(); }, move: moveP, post: postAt, rng, bar });
				if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } roomTiles.push(...dugRooms.at); eyes(); recount(); for (const [z, k] of dugRooms.by) roomSizes[z].splice(0, k); }
			const r = layNiches({ W: Wm, H: Hm, zone: Z, zones: inOrder, open: c => !taken[c] && !lootAt[c], keep: c => !!hold[c] && !lootAt[c], loot: pieces, stacks: stackTiles(), towns: sites.map(tileOf), rng,
				groups: z => (z === mid ? [5, ...roomSizes[z]] : nicheNeed === null ? [...Array(Math.max(0, Math.round(per[z] * 0.6 * Math.min(1.2, inGroups) / 4.5)))].map(() => 3 + ((rng() * 4) | 0)) : roomSizes[z]), walk: whole, calm: peace, first: (z, g) => (z === mid ? farT(g, heart) * 1.5 : 0), close: lay,
				move: moveP, kind: p => sortOf(p.o), bar,
				post: postAt });
			// what of the starts' surplus found no niche lies down at the scenery of its new land, under a stack's eye first
			// in groups of two to four, five tiles from other loot, and no more of it than the richest part of an original has: strewn singly it lay in rows all over a belt (72x72, seed 60004)
			{ let put = 0, stay = 0, over = 0; const most = 1.6 * (mapPlan.amounts.chests + mapPlan.amounts.piles + mapPlan.amounts.artifacts) / 1000, size = roles.map(() => 0), lies = roles.map(() => 0), group = new Map(); for (let c = 0; c < Wm * Hm; c++) { size[Z[c]]++; if (lootAt[c]) lies[Z[c]]++; }
				const free1 = (c, z) => Z[c] === z && !taken[c] && !lootAt[c] && !wayOf[c] && !(hold[c] && !ring[c]) && !roomAt[c], bare = (c, r) => { for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[y * Wm + x]) return false; } return true; };
				const next = sent.filter(p => !p.moved), inGroup = new Map(); while (next.length) {
					// a group of mixed things: the first left of a kind its group does not have yet
					let i = 0; { const z0 = next[0].zone, g0 = group.get(z0); if (g0 && g0.at.length < g0.n) { const has = inGroup.get(g0) || new Set(), j = next.findIndex(p => p.zone === z0 && !has.has(sortOf(p.o))); if (j > 0) i = j; } } const p = next.splice(i, 1)[0], z = p.zone; if (lies[z] > most * size[z] && /^(treasureChest|resource|randomResource|campfire)$/.test(p.o.type)) { gone.add(p.o); lootAt[tileOf(p.o)] = 0; over++; continue; }
					const g = group.get(z); let to = -1; if (g && g.at.length < g.n) { to = [...new Set(g.at.flatMap(t => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => t + b * Wm + a)).filter(u => u >= 0 && u < Wm * Hm && farT(u, t) === 1)))].filter(c => free1(c, z)).map(c => [near8(c) + (ring[c] ? 2 : 0) + rng(), c]).sort((a, b) => b[0] - a[0]).map(v => v[1])[0]; if (to === undefined) to = -1; }
					if (to < 0) for (const r of [5, 3, 1, 0]) { let v = -1; for (let c = 0; c < Wm * Hm; c++) { if (!free1(c, z) || near8(c) < 2 || !bare(c, r)) continue; const w = (ring[c] ? 3 : 0) + Math.min(near8(c), 4) * 0.5 + 2 * rng(); if (w > v) { v = w; to = c; } } if (to >= 0) { group.set(z, { at: [], n: 2 + ((rng() * 3) | 0) }); break; } }
					if (to < 0) { stay++; continue; } moveP(p, to); p.moved = true; put++; lies[z]++; if (group.get(z)) { const g1 = group.get(z); g1.at.push(to); if (!inGroup.has(g1)) inGroup.set(g1, new Set()); inGroup.get(g1).add(sortOf(p.o)); } }
				// what stays in the countries lies in twos and threes, not evenly strewn (the nearest neighbor of a piece round a castle: 0.47 / 1.05 / 1.52 of what chance gives, ours 0.97 / 1.17 / 1.46): some go to the side of their nearest one
				let paired = 0; { const free = loots.filter(o => !gone.has(o) && roles[Z[tileOf(o)]] === 'home' && !ring[tileOf(o)] && /^(treasureChest|resource|randomResource|campfire)$/.test(o.type) && !oneSided(o)), done = new Set(); for (const o of free) { if (done.has(o) || rng() > Math.min(0.9, 0.55 * inGroups)) continue; const c = tileOf(o), q = free.filter(w => w !== o && Z[tileOf(w)] === Z[c]).map(w => [farT(tileOf(w), c), w]).sort((a, b) => a[0] - b[0])[0]; if (!q || q[0] < 2 || q[0] > 9) continue; const t = tileOf(q[1]), to = [[1, 0], [-1, 0], [0, 1], [1, 1], [-1, 1], [0, -1], [1, -1], [-1, -1]].map(([a, b]) => t + b * Wm + a).filter(u => u >= 0 && u < Wm * Hm && farT(u, t) === 1 && Z[u] === Z[c] && !taken[u] && !lootAt[u] && !hold[u] && !ring[u] && loots.filter(w => w !== o && !gone.has(w) && farT(tileOf(w), u) <= 1 && sortOf(w) === sortOf(o)).length < 2).map(u => [near8(u) + rng(), u]).sort((a, b) => b[0] - a[0])[0]; if (!to) continue; const p = pieces.find(v => v.o === o) || { o, c, zone: Z[c], worth: WORTH(o) }; moveP(p, to[1]); done.add(o); done.add(q[1]); paired++; } }
				console.error(`[gen] the starts' loose pieces past the originals' numbers: ${sent.length} sent into the lands without a player, ${sent.length - put - stay} into niches${stay ? `, ${stay} NOT PLACED` : ''}${over ? `, ${over} taken off` : ''}; ${paired} laid beside another`); }
			// as much loot as the drawn original has (12 / 35 / 54 pieces to 1,000 tiles from map to map, ours 22 / 31 / 41): loose resources and chests go or come, as many and the same in every player's country. The ones that go lie far
			// from any building, the ones that come lie near one (four steps and more from any door: 21 percent of theirs, 34 of ours)
			{ const LO = /^(resource|randomResource|treasureChest|campfire|randomArtifact.*|artifact|spellScroll|pandoraBox)$/, plainL = o => /^(resource|randomResource|treasureChest)$/.test(o.type) && !oneSided(o), size = roles.map(() => 0); for (let c = 0; c < Wm * Hm; c++) if (!/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c])) size[Z[c]]++;
				const area = size.reduce((a, b) => a + b, 0), has = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)), homesOf = roles.map((r, z) => (r === 'home' ? z : -1)).filter(z => z >= 0), diff = own1.loot * area / 1000 - has.length, homeArea = homesOf.reduce((a, z) => a + size[z], 0);
				const doorSteps = new Uint8Array(Wm * Hm).fill(99), q0 = []; for (const o of here) if (!gone.has(o) && !isStack(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) { doorSteps[y * Wm + x] = 0; q0.push(y * Wm + x); } for (let h = 0; h < q0.length; h++) { const x = q0[h] % Wm, y = (q0[h] / Wm) | 0; if (doorSteps[q0[h]] >= 9) continue; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = x + a, v = y + b, n = v * Wm + u; if (u >= 0 && v >= 0 && u < Wm && v < Hm && doorSteps[n] === 99) { doorSteps[n] = doorSteps[q0[h]] + 1; q0.push(n); } } }
				// how a tile lies among what blocks round it: in a gap (open ground on two sides that do not touch), in a pocket (a dead end), at an edge or out on a lawn. Loot of the originals lies in pockets (35 to 37 percent of it, ours 24), not in the gaps one walks through (32 to 37, ours 46)
				const R8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]], liesAt = c => { const x = c % Wm, y = (c / Wm) | 0, l = R8.map(([a, b]) => x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && !taken[(y + b) * Wm + x + a]), k = l.filter(Boolean).length; let runs = 0; for (let i = 0; i < 8; i++) if (l[i] && !l[(i + 7) % 8]) runs++; return k === 8 ? 'lawn' : runs >= 2 ? 'gap' : k <= 3 ? 'pocket' : k <= 5 ? 'edge' : 'lawn'; }, LIE = { pocket: -3, edge: -1, lawn: 0.5, gap: 3 };
				// ground one can walk to: a tile shut in on every side is a dead end too, and nothing is laid into it
				const wide = new Uint8Array(Wm * Hm); { const seen = new Uint8Array(Wm * Hm); for (let c0 = 0; c0 < Wm * Hm; c0++) { if (taken[c0] || seen[c0]) continue; const g = [c0]; seen[c0] = 1; for (let h = 0; h < g.length; h++) for (const [a, b] of R8) { const x = g[h] % Wm + a, y = ((g[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !taken[u] && !seen[u]) { seen[u] = 1; g.push(u); } } if (g.length >= 60) for (const u of g) wide[u] = 1; } }
				// no more at a mine's door than the originals have there: about one thing at a sawmill and an ore pit, one at every second of the other mines (mineheaps.js); with all doors alike 2 to 3.5 lay at ours
				const mineAt = new Int16Array(Wm * Hm).fill(-1), mineHas = [], mineCap = []; here.filter(o => o.type === 'mine' && !gone.has(o)).forEach((o, i) => { const d = tileOf(o), u = rng(), w = /^(sawmill|orePit)$/.test(o.subtype); mineHas[i] = 0; mineCap[i] = u < (w ? 0.35 : 0.5) ? 0 : u < (w ? 0.6 : 0.75) ? 1 : u < (w ? 0.9 : 0.95) ? 2 : 3; for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const x = d % Wm + a, y = ((d / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm) mineAt[y * Wm + x] = i; } });
				const atMine = (c, n) => { if (mineAt[c] >= 0) mineHas[mineAt[c]] += n; }, fullMine = c => mineAt[c] >= 0 && mineHas[mineAt[c]] >= mineCap[mineAt[c]]; for (const o of has) atMine(tileOf(o), 1);
				const by = roles.map((_, z) => has.filter(o => Z[tileOf(o)] === z && plainL(o) && !ring[tileOf(o)])); let off = 0, on = 0, short = 0;
				if (diff < -2) { const each = Math.min(...homesOf.map(z => Math.floor(0.85 * by[z].length)), Math.round(-diff * homeArea / Math.max(1, area) / Math.max(1, homesOf.length))); roles.forEach((r, z) => { const n = r === 'home' ? each : Math.min(Math.floor(0.85 * by[z].length), Math.round(-diff * size[z] / Math.max(1, area))); for (const o of by[z].map(o => [Math.min(9, doorSteps[tileOf(o)]) + 4 * rng(), o]).sort((a, b) => b[0] - a[0]).slice(0, n).map(v => v[1])) { gone.add(o); lootAt[tileOf(o)] = 0; off++; } }); }
				if (diff > 2) { const kindsL = has.filter(o => plainL(o)), each = Math.round(diff * homeArea / Math.max(1, area) / Math.max(1, homesOf.length)), deck = Array.from({ length: 400 }, () => kindsL[(rng() * kindsL.length) | 0]);
					if (kindsL.length) roles.forEach((r, z) => { const n = r === 'home' ? each : Math.round(diff * size[z] / Math.max(1, area)), last = []; const spots = []; for (let c = 0; c < Wm * Hm; c++) if (Z[c] === z && wide[c] && !lootAt[c] && !wayOf[c] && !(hold[c] && !ring[c]) && !roomAt[c] && !ring[c] && doorSteps[c] > 1) spots.push([Math.abs(Math.min(8, doorSteps[c]) - 2.5) + LIE[liesAt(c)] + 2.5 * rng(), c]); spots.sort((a, b) => a[0] - b[0]);
						const beside = c => { let k = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[y * Wm + x]) k++; } return k; }; let j = 0;
						for (const [, c] of spots) { if (j >= n) break; if (lootAt[c] || fullMine(c)) continue; const k = beside(c); if (k > 2 || (k ? rng() > 0.7 * inGroups : last.length && rng() < 0.25 * inGroups)) continue; const like1 = deck[j % deck.length], f = tileOf(like1), x = like1.x - f % Wm + c % Wm, y = like1.y - ((f / Wm) | 0) + ((c / Wm) | 0), o = { ...like1, x, y, instanceName: `${like1.type}_${x}_${y}_p`, ...(like1.options ? { options: JSON.parse(JSON.stringify(like1.options)) } : {}) }; objects.push(o); loots.push(o); pieces.push({ o, c, zone: z, worth: WORTH(o) }); lootAt[c] = 1; hold[c] = 1; atMine(c, 1); last.push(c); j++; on++; } if (j < n) short += n - j; }); }
				// on an original whose loot lies alone (up to 84 percent of it) a piece that touches another goes to a place of its own in the same land, near a building; what a stack watches stays
				let apart1 = 0; { const all1 = () => objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)), touching = c => { let k = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if ((a || b) && x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[y * Wm + x]) k++; } return k; };
					const l = all1(); let lone = l.filter(o => !touching(tileOf(o))).length; const goalL = 0.92 * own1.alone / 100 * l.length, spotsOf = new Map(); if (lone < goalL) for (const [, o] of l.filter(o => plainL(o) && !ring[tileOf(o)] && touching(tileOf(o))).map(o => [rng() - touching(tileOf(o)), o]).sort((a, b) => a[0] - b[0])) { if (lone >= goalL) break; const c = tileOf(o), z = Z[c], had = touching(c); if (!had) continue;
						if (!spotsOf.has(z)) { const s1 = []; for (let u = 0; u < Wm * Hm; u++) if (Z[u] === z && wide[u] && !lootAt[u] && !wayOf[u] && !(hold[u] && !ring[u]) && !roomAt[u] && !ring[u] && doorSteps[u] > 1) s1.push([Math.abs(Math.min(8, doorSteps[u]) - 2.5) + LIE[liesAt(u)] + 3 * rng(), u]); spotsOf.set(z, s1.sort((a, b) => a[0] - b[0]).map(v => v[1])); }
						const to = spotsOf.get(z).find(u => !lootAt[u] && !fullMine(u) && !touching(u)); if (to === undefined) continue; atMine(c, -1); atMine(to, 1); const mates = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if ((a || b) && x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[y * Wm + x]) mates.push(y * Wm + x); }
						moveP(pieces.find(v => v.o === o) || { o, c, zone: z, worth: WORTH(o) }, to); apart1++; lone += 1 + mates.filter(u => !touching(u)).length; } }
				// out of the gaps one walks through into the dead ends of the same land, near a building first, until as much lies in pockets as on one of the originals
				let tucked = 0; { const l = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)), goalP = (0.26 + 0.18 * rng()) * l.length, dead = new Map(), mate = c => R8.some(([a, b]) => { const x = c % Wm + a, y = ((c / Wm) | 0) + b; return x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[y * Wm + x]; }); let inP = l.filter(o => liesAt(tileOf(o)) === 'pocket').length;
					for (const [, o] of l.filter(o => plainL(o) && !ring[tileOf(o)] && liesAt(tileOf(o)) === 'gap').map(o => [rng(), o]).sort((a, b) => a[0] - b[0])) { if (inP >= goalP) break; const c = tileOf(o), z = Z[c];
						if (!dead.has(z)) { const s2 = []; for (let u = 0; u < Wm * Hm; u++) if (Z[u] === z && wide[u] && !lootAt[u] && !wayOf[u] && !(hold[u] && !ring[u]) && !roomAt[u] && !ring[u] && liesAt(u) === 'pocket') s2.push([Math.min(8, doorSteps[u]) + 4 * rng(), u]); dead.set(z, s2.sort((a, b) => a[0] - b[0]).map(v => v[1])); }
						const to = dead.get(z).find(u => !lootAt[u] && !fullMine(u) && (!mate(u) || rng() < 0.4 * inGroups)); if (to === undefined) continue; atMine(c, -1); atMine(to, 1); moveP(pieces.find(v => v.o === o) || { o, c, zone: z, worth: WORTH(o) }, to); tucked++; inP++; } }
				// in heaps of three and more lies as much of it as on the original drawn (niches.js gatherLoot), each piece in its own land and under a stack's eye or not as before
				let heaps = [0, 0]; { const list = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)).map(o => { const c = tileOf(o); return { o, c, pool: plainL(o) && !(mineAt[c] >= 0) ? `${Z[c]}|${ring[c] ? 1 : 0}` : null }; });
					heaps = require('../biome/niches').gatherLoot({ list, W: Wm, H: Hm, goal: own1.heaps, rng, fit: c => 0.35 * LIE[liesAt(c)], open: (c, pool) => `${Z[c]}|${ring[c] ? 1 : 0}` === pool && wide[c] && !taken[c] && !lootAt[c] && !wayOf[c] && !(hold[c] && !ring[c]) && !roomAt[c] && !fullMine(c) && doorSteps[c] > 1,
						move: (i, to) => { const o = list[i].o, c = tileOf(o); atMine(c, -1); atMine(to, 1); moveP(pieces.find(v => v.o === o) || { o, c, zone: Z[c], worth: WORTH(o) }, to); } }); }
				// gathered or strewn as unevenly as on the original (niches.js evenLoot), each piece in its own land and under a stack's eye or not as before
				let spread1 = [0, 0]; { const list = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)).map(o => { const c = tileOf(o); return { o, c, pool: plainL(o) && !(mineAt[c] >= 0) ? `${Z[c]}|${ring[c] ? 1 : 0}` : null }; });
					spread1 = require('../biome/niches').evenLoot({ list, W: Wm, H: Hm, ground: c => !taken[c], goal: own1.lootUneven, rng, open: (c, pool) => `${Z[c]}|${ring[c] ? 1 : 0}` === pool && wide[c] && !taken[c] && !lootAt[c] && !wayOf[c] && !(hold[c] && !ring[c]) && !roomAt[c] && !fullMine(c) && doorSteps[c] > 1,
						move: (i, to) => { const o = list[i].o, c = tileOf(o); atMine(c, -1); atMine(to, 1); moveP(pieces.find(v => v.o === o) || { o, c, zone: Z[c], worth: WORTH(o) }, to); } }); }
				// what a heap is: random as often as the original's maker had them, and at a mine its own kind no more often than there (niches.js nameLoot)
				let named1 = [0, 0, 0]; { const OWN = { sawmill: 'wood', orePit: 'ore', alchemistLab: 'mercury', sulfurDune: 'sulfur', crystalCavern: 'crystal', gemPond: 'gems', goldMine: 'gold' }, mines2 = here.filter(o => o.type === 'mine' && !gone.has(o) && OWN[o.subtype]).map((o, id) => ({ id, at: tileOf(o), own: OWN[o.subtype], dear: !/^(sawmill|orePit)$/.test(o.subtype) }));
					const list = objects.filter(o => (o.l || 0) === 0 && /^(resource|randomResource)$/.test(o.type) && !oneSided(o) && !gone.has(o)).map(o => { const c = tileOf(o), m = mines2.filter(q => farT(q.at, c) <= 3).sort((a, b) => farT(a.at, c) - farT(b.at, c))[0]; return { o, kind: o.type === 'randomResource' ? 'random' : o.subtype, land: Z[c], mine: m ? { id: m.id, own: m.own, dear: m.dear, d: farT(m.at, c) } : null }; });
					const deck = list.filter(p => p.kind !== 'random').map(p => p.kind), now = require('../biome/niches').nameLoot({ list, share: own1.randomPiles, deck: deck.length ? deck : Object.values(OWN), rng }), { pileTemplate } = require('../biome/economy'); named1 = [list.length, list.filter(p => p.kind === 'random').length, now.filter(k => k === 'random').length];
					list.forEach((p, i) => { if (now[i] === p.kind || (now[i] === 'random' && (p.o.x < 1 || p.o.y < 1))) return;   /* a random heap's picture is two tiles wide and high: not over the map's edge */ const t = pileTemplate(now[i] === 'random' ? 'randomResource' : now[i]); p.o.type = now[i] === 'random' ? 'randomResource' : 'resource'; p.o.subtype = now[i] === 'random' ? 'randomResource' : now[i]; p.o.template = { ...p.o.template, animation: t.animation, mask: t.mask, visitableFrom: t.visitableFrom }; delete p.o.options; p.o.instanceName = `${p.o.type}_${p.o.x}_${p.o.y}_r`; }); }
				// a stack in a way between two lands watches something there: the nearest loose pieces of the land without a player lie down beside it (2 of 40 to 90 stacks of an original have nothing within two tiles, ours 26 of 60; lonestacks.js, 2026-12-25)
				let given1 = 0; { const things = new Set(); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && !isStack(o)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) things.add(y * Wm + x); const near5 = (c, r) => { const l = []; for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm) l.push(y * Wm + x); } return l; };
					for (const s of objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)).map(tileOf)) { if (near5(s, 2).some(c => things.has(c))) continue; const z = near5(s, 2).map(c => Z[c]).find(q => roles[q] !== 'home'); if (z === undefined) continue;
						const spots = near5(s, 2).filter(c => Z[c] === z && !taken[c] && !lootAt[c] && !roomAt[c] && !/^..\d+[_|+-]./.test(code(c)) && !undrawnRoad.has(c)).map(c => [(farT(c, s) === 1 ? 0 : 1) + (wayOf[c] ? 1 : 0) - 0.3 * near8(c) + rng(), c]).sort((a, b) => a[0] - b[0]).map(v => v[1]);
						const from = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o) && plainL(o) && Z[tileOf(o)] === z && !ring[tileOf(o)] && mineAt[tileOf(o)] < 0 && farT(tileOf(o), s) <= 14 && farT(tileOf(o), s) > 2).sort((a, b) => farT(tileOf(a), s) - farT(tileOf(b), s)).slice(0, rng() < 0.5 ? 1 : 2);
						for (const o of from) { const to = spots.shift(); if (to === undefined) break; const c = tileOf(o); things.delete(c); things.add(to); moveP(pieces.find(v => v.o === o) || { o, c, zone: z, worth: WORTH(o) }, to); given1++; } } }
				// the same thing lies beside itself as often as on the original whose character the map drew (niches.js pairLoot); a mine's own heaps at its door stay there
				let alike = [0, 0]; { const OWN = { sawmill: 'wood', orePit: 'ore', alchemistLab: 'mercury', sulfurDune: 'sulfur', crystalCavern: 'crystal', gemPond: 'gems', goldMine: 'gold' }, mines1 = here.filter(o => o.type === 'mine' && !gone.has(o) && OWN[o.subtype]).map(o => [tileOf(o), OWN[o.subtype]]), all2 = [...new Set(objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)).map(o => (o.type === 'resource' ? `resource ${o.subtype}` : o.type)))];   // no more heaps of its own kind come to a mine

					const list = objects.filter(o => (o.l || 0) === 0 && LO.test(o.type) && !gone.has(o)).map(o => { const c = tileOf(o); const at = mines1.filter(([d]) => farT(d, c) <= 3).map(([, k]) => `resource ${k}`); return { o, c, kind: o.type === 'resource' ? `resource ${o.subtype}` : o.type, wants: at.length ? all2.filter(k => !/^resource /.test(k)) : null, pool: plainL(o) && !(o.type === 'resource' && mines1.some(([d, k]) => k === o.subtype && farT(d, c) <= 3)) ? `${Z[c]}|${ring[c] ? 1 : 0}` : null }; }), r = require('../biome/niches').pairLoot({ list, W: Wm, goal: own1.alike, rng }); alike = r.alike;
					for (const [p, c] of r.order.map((k, i) => [list[k], list[i].c]).filter(([p, c]) => p.c !== c)) { p.o.x += c % Wm - p.c % Wm; p.o.y += ((c / Wm) | 0) - ((p.c / Wm) | 0); p.o.instanceName = `${p.o.type}_${p.o.x}_${p.o.y}_a`; const q = pieces.find(v => v.o === p.o); if (q) q.c = c; } }
				if (off) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } console.error(`[gen] the plan's loot: ${has.length} piece(s), ${(1000 * has.length / Math.max(1, area)).toFixed(0)} to 1,000 tiles (drawn ${own1.loot.toFixed(0)}, ${own1.alone.toFixed(0)} percent alone): ${off} off, ${on} on, ${apart1} set apart, ${tucked} out of a gap into a pocket, in heaps of three and more ${heaps.map(v => v.toFixed(0)).join(' to ')} percent (drawn ${own1.heaps}), unevenness ${spread1.map(v => v.toFixed(2)).join(' to ')} (drawn ${own1.lootUneven}), random heaps ${named1[1]} to ${named1[2]} of ${named1[0]} (drawn ${own1.randomPiles} percent), things that touch alike ${alike.map(v => v.toFixed(0)).join(' to ')} percent (drawn ${own1.alike})${given1 ? `, ${given1} laid beside a stack in a way` : ''}${short ? `, ${short} with no place` : ''}`); }
			recount(); told('niches');
			// a dear piece no stack watches: it changes places with the cheapest watched piece of its land whose stack is strong enough, or gets a stack of its own (the lead: "the riches of the middle are the prize, not a gift").
			// In the middle and in a side land one may walk into every artifact, in the countries those of the second class and up
			let lone = 0, swapped = 0, bareDear = 0; { const guards = objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template).map(o => ({ c: tileOf(o), m: might(o) })), eye = c => Math.max(0, ...guards.filter(g => farT(g.c, c) <= 1).map(g => g.m)), role = c => roles[Z[c]], used = new Set();
				const put1 = (o, c, to) => { o.x += to % Wm - c % Wm; o.y += ((to / Wm) | 0) - ((c / Wm) | 0); o.instanceName = `${o.type}_${o.x}_${o.y}_n`; };
				for (const o of loots.filter(q => !gone.has(q)).sort((a, b) => WORTH(b) - WORTH(a))) { const c = tileOf(o), w = WORTH(o); if (ring[c] || w < (role(c) === 'middle' || (bare1 && role(c) === 'bay') ? 3000 : 5000) || o.type === 'treasureChest') continue;
					const cheap = loots.filter(q => !gone.has(q) && !used.has(q) && WORTH(q) < 2500 && ring[tileOf(q)] && Z[tileOf(q)] === Z[c] && eye(tileOf(q)) >= 0.5 * force(w)).sort((a, b) => WORTH(a) - WORTH(b) || farT(tileOf(a), c) - farT(tileOf(b), c))[0];
					if (cheap) { const t = tileOf(cheap); put1(o, c, t); put1(cheap, t, c); used.add(o); swapped++; continue; }
					const g = [[0, 1], [1, 0], [-1, 0], [1, 1], [-1, 1], [0, -1], [1, -1], [-1, -1]].map(([a, b]) => c + b * Wm + a).filter(q => q >= 0 && q < Wm * Hm && Math.abs(q % Wm - c % Wm) <= 1 && !taken[q] && !lootAt[q] && !hold[q] && !bar(q)).find(q => peace([-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => q + b * Wm + a)).filter(u => u >= 0 && u < Wm * Hm && !calm[u])));
					if (g !== undefined) { post(g, force(w)); guards.push({ c: g, m: force(w) }); lone++; continue; }
					// no room for one: it goes under the eye of the strongest stack of its land that has a free tile beside it
					const near = guards.filter(v => Z[v.c] === Z[c]).sort((a, b) => b.m - a.m).flatMap(v => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => v.c + b * Wm + a)).filter(q => q >= 0 && q < Wm * Hm && farT(q, v.c) === 1 && Z[q] === Z[c] && !taken[q] && !lootAt[q] && ring[q])); if (near.length) { put1(o, c, near[0]); lootAt[c] = 0; lootAt[near[0]] = 1; used.add(o); swapped++; } else bareDear++; } }
			if (lone || swapped || bareDear) console.error(`[gen] the plan's dear pieces no stack watched: ${swapped} put under a stack's eye, ${lone} given a stack, ${bareDear} still without`);
			// a group of three and more with no stack within two steps gets one, but at a start's door (five and six players: 30 and 39 percent had one, the originals 48 and more)
			let watchedNow = 0, unwatched = 0; { const eyes = objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)).map(tileOf), seen = new Set(); for (let c0 = 0; c0 < Wm * Hm; c0++) { if (!lootAt[c0] || seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = g[h] % Wm + a, y = ((g[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && lootAt[u] && !seen.has(u)) { seen.add(u); g.push(u); } }
				if (g.length < 3 || g.some(c => homes.some(h => farT(h, c) <= 5)) || eyes.some(e => g.some(c => farT(e, c) <= 2))) continue; if (eyes.length >= stackGoal) { unwatched++; continue; }   // no more stacks than the original has
				const worth = loots.filter(o => !gone.has(o) && g.includes(tileOf(o))).reduce((n, o) => n + WORTH(o), 0), at = [...new Set(g.flatMap(c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => c + b * Wm + a)).filter(u => u >= 0 && u < Wm * Hm && farT(u, c) === 1 && !taken[u] && !lootAt[u] && !bar(u))))].map(u => [g.filter(c => farT(c, u) <= 1).length + 0.5 * rng(), u]).sort((a, b) => b[0] - a[0]).map(v => v[1])
					.find(u => peace([-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => u + b * Wm + a)).filter(q => q >= 0 && q < Wm * Hm && farT(q, u) <= 1 && !calm[q]))); if (at === undefined) { unwatched++; continue; } post(at, force(worth)); eyes.push(at); watchedNow++; } }
			if (watchedNow || unwatched) console.error(`[gen] the plan's treasure groups without a stack: ${watchedNow} given one, ${unwatched} left without`);
			// what a stack's ring keeps bare only for its picture may be closed too, but no way, no road, no door and not the last two tiles beside a stack
			const frontOf = new Uint8Array(Wm * Hm), stackAt = new Uint8Array(Wm * Hm); for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || gone.has(o)) continue; if (isStack(o)) { put(stackAt, tileOf(o) % Wm, (tileOf(o) / Wm) | 0); continue; } if (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) continue; for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const [a, b] of allowedDirs(o.template)) put(frontOf, x + a, y + b); }
			const slack = c => !!ring[c] && !wayOf[c] && !frontOf[c] && !stackAt[c] && !/^..\d+[_|+-]./.test(code(c)) && !undrawnRoad.has(c) && [-1, 0, 1].every(b => [-1, 0, 1].every(a => { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x < 0 || y < 0 || x >= Wm || y >= Hm || !stackAt[y * Wm + x]) return true; let n = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const u = x + i, w = y + j; if ((i || j) && u >= 0 && w >= 0 && u < Wm && w < Hm && !taken[w * Wm + u]) n++; } return n > 3; }));
			const rims = closeRims({ W: Wm, H: Hm, loot: c => !!lootAt[c], open: c => !taken[c] && !lootAt[c], keep: c => !!hold[c] && !slack(c), watched: c => !!ring[c] && !slack(c), walk: whole, calm: peace, close: lay, mouth: 2 });
			told('rims'); recount();
			// the ground the starts have
			{ const { isPlainScenery } = require('../biome/artpass'), plain = new Uint8Array(Wm * Hm), firm = new Uint8Array(Wm * Hm), door = new Uint8Array(Wm * Hm), near1 = (c, f) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm && f(y * Wm + x)) return true; } return false; };
				const root = new Int32Array(Wm * Hm), find = c => { while (root[c] !== c) { root[c] = root[root[c]]; c = root[c]; } return c; }, around = c => { const l = []; near1(c, u => { if (u !== c) l.push(u); return false; }); return l; };
				const begin = () => { recount(); plain.fill(0); firm.fill(0); door.fill(0); for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask || gone.has(o)) continue; const p = isPlainScenery(o); for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(p ? plain : firm, x, y); if (!p) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { put(firm, x, y); put(door, x, y); } } for (let c = 0; c < plain.length; c++) if (firm[c]) plain[c] = 0;
					for (let c = 0; c < root.length; c++) root[c] = c; for (let c = 0; c < root.length; c++) if (!calm[c]) for (const u of around(c)) if (!calm[u]) root[find(u)] = find(c); };
				// the open ground of the starts (own country, the middle, their side lands): out of the poorest one's country goes wood, into the richest one's it comes, till the poorest has nine tenths (the lead's bar is 0.8)
				const put1w = c => { if (hold[c] || taken[c] || lootAt[c] || !whole([c]) || !peace([c]) || !lay(c)) return false; plain[c] = 1; return true; }, off1 = c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); if (!l.length || firm[c] || l.some(o => !isPlainScenery(o)) || near1(c, u => lootAt[u] || door[u])) return false; const meet = new Set(around(c).filter(u => !calm[u]).map(find)); if (meet.size > 1) return false;
					const rest = l.flatMap(o => blockingCells(o.template, o.x, o.y).map(([x, y]) => y * Wm + x)); cut(new Set(l), new Set([c])); for (const u of rest) if (u !== c && u >= 0 && u < plain.length && !taken[u]) lay(u) || lay(u); plain[c] = 0; if (!calm[c]) for (const u of around(c)) if (!calm[u]) root[find(u)] = find(c); return true; };
				{ const lands = roles.map((q, z) => (q === 'home' ? z : -1)).filter(z => z >= 0), sides = roles.map((q, z) => (q === 'bay' ? homesAt(z) : [])), M = roles.indexOf('middle'), near = c => Z[c] !== undefined && !planRange[c] && !near1(c, u => Z[u] !== Z[c]), woodBy = c => around(c).filter(u => plain[u]).length;
					let first = 0, now = 0, off = 0, on = 0; const tried = new Set(); for (let t = 0; t < 40; t++) { begin(); const o = roles.map(() => 0); for (let c = 0; c < Wm * Hm; c++) if (!taken[c]) o[Z[c]]++; const g = lands.map(z => [o[z] + o[M] + sides.reduce((n, l, b) => n + (l.includes(z) ? o[b] : 0), 0), z]).sort((a, b) => a[0] - b[0]); now = g[0][0] / g[g.length - 1][0]; if (!t) first = now; if (now >= 0.9) break;
						// single tiles at the rim of the masses, so that no mass is torn and no lawn is strewn
						const low = g[0][1], high = g[g.length - 1][1], c1 = [], c2 = []; for (let c = 0; c < Wm * Hm; c++) { if (tried.has(c) || !near(c)) continue; if (Z[c] === low && plain[c]) { const n = woodBy(c); if (n <= 5) c1.push([n + 2 * rng(), c]); } else if (Z[c] === high && !taken[c]) { const n = woodBy(c); if (n >= 3) c2.push([n + 2 * rng(), c]); } }
						c1.sort((a, b) => a[0] - b[0]); c2.sort((a, b) => b[0] - a[0]); let done = 0; for (const [, c] of c1.slice(0, 14)) { tried.add(c); if (off1(c)) { off++; done++; } } for (const [, c] of c2.slice(0, 14)) { tried.add(c); if (put1w(c)) { on++; done++; } } if (!done && !c1.length && !c2.length) break; }
					if (off || on) console.error(`[gen] the plan's grounds: the poorest start had ${first.toFixed(2)} of the richest's open ground, now ${now.toFixed(2)} (${off} tile(s) of wood off, ${on} on)`); }
				if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } }
			// how the woods stand, last of what changes them: what was cut, dug and shut since left them thin (28 percent of their tiles in no full 3x3, 17 on the originals; thickall.js, 2026-12-26)
			shapeWoods(woodShare, 'at the end', lootAt);
			recount(); told('rims');
			// the yards (S752, yards.js on 100 originals, 2026-12-25): tree stumps stand seven times as thick round a sawmill as elsewhere, at 56 mills of 100, 1.8 to a mill, one to three steps from its door and mostly before it; a third of the ore pits
			// have a heap of earth or two behind them. Ours had neither. The tiles are marked here, the art pass lays the piece (artpass.js yard); some makers hardly do it
			// (as many as the map's own original has: 0 to 6 stumps to a mill, 0 to 2 heaps to a pit; the usual deal below has 2.1 and 0.5; artown.js, 2026-12-26)
			{ const yard = mapPlan.yardAt = new Map(), habit = [own1.stumps === undefined ? 1 : own1.stumps / 2.75, own1.mounds === undefined ? 1 : own1.mounds / 0.65], front = new Uint8Array(Wm * Hm); for (const o of here) if (!gone.has(o) && !isStack(o)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const [a, b] of allowedDirs(o.template)) put(front, x + a, y + b);
				const free = c => !taken[c] && !lootAt[c] && !hold[c] && !ring[c] && !wayOf[c] && !front[c] && !/^..\d+[_|+-]p/.test(code(c)) && !undrawnRoad.has(c), shutBy = l => whole(l) && peace(l) && l.every(c => lay(c)); let stumps = 0, heaps = 0;
				// or it takes the place of a tree at the edge of a wood: beside a mill most of the ground is wooded
				const wood7 = new Uint8Array(Wm * Hm), rim = c => wood7[c] === 1 && [1, -1, Wm, -Wm].some(d => c + d >= 0 && c + d < Wm * Hm && !taken[c + d]), { isPlainScenery } = require('../biome/artpass'); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && isPlainScenery(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(wood7, x, y);
				const takes7 = l => { const bare = l.filter(c => !rim(c)); return bare.every(free) && (!bare.length || shutBy(bare)); };
				for (const o of here) { if (gone.has(o) || o.type !== 'mine' || !/^(sawmill|orePit)$/.test(o.subtype)) continue; const d = tileOf(o), mill = o.subtype === 'sawmill', u = rng(); let n = mill ? (u < 0.36 ? 0 : u < 0.62 ? 1 + ((2 * rng()) | 0) : u < 0.92 ? 3 + ((3 * rng()) | 0) : 6 + ((3 * rng()) | 0)) : u < 0.62 ? 0 : u < 0.9 ? 1 : 2; n = Math.min(9, Math.floor(n * habit[mill ? 0 : 1] + rng())); if (!n || !habit[mill ? 0 : 1]) continue;
					const l = []; for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) { const x = d % Wm + a, y = ((d / Wm) | 0) + b, s = Math.max(Math.abs(a), Math.abs(b)); if (!s || x < 1 || y < 1 || x >= Wm - 1 || y >= Hm - 1 || Z[y * Wm + x] !== Z[d] || (!free(y * Wm + x) && !rim(y * Wm + x))) continue; const w = [0, 1.5, 2.6, 1.2, 0.5][s] * (free(y * Wm + x) ? 1 : 0.6) * (mill ? (b > 0 ? 1.7 : 1) : s > 2 ? 0.3 : b <= 0 ? 1.6 : 0.5); l.push([Math.log(rng() + 1e-9) / w, y * Wm + x]); }
					for (const [, c] of l.sort((p, q) => q[0] - p[0])) { if (n <= 0) break; if (yard.has(c)) continue; if (mill) { if (!takes7([c])) continue; yard.set(c, 'stump'); stumps++; n--; } else { if (yard.has(c - 1) || Z[c - 1] !== Z[c] || !takes7([c, c - 1])) continue; yard.set(c, 'mound'); heaps++; n--; } } }
				if (stumps || heaps) console.error(`[gen] the plan's yards: ${stumps} stump(s) at the sawmills, ${heaps} heap(s) of earth at the ore pits`); recount(); }
			// single trees, bushes and stones on open ground, the widest empty places first: 2.1 of them to 1,000 tiles on the originals (0.4 to 3.9), ours 0.2; and no open tile there is three steps from everything
			{ const free = c => !taken[c] && !lootAt[c] && !hold[c] && !ring[c] && !wayOf[c] && !/^..\d+[_|+-]p/.test(code(c)) && !undrawnRoad.has(c), dist = new Uint8Array(Wm * Hm).fill(9), q = []; for (let c = 0; c < Wm * Hm; c++) if (taken[c] || lootAt[c] || ring[c]) { dist[c] = 0; q.push(c); }
				const around8 = c => { const l = [], x = c % Wm, y = (c / Wm) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm) l.push((y + b) * Wm + x + a); return l; }; for (let h = 0; h < q.length; h++) for (const u of around8(q[h])) if (dist[u] > dist[q[h]] + 1) { dist[u] = dist[q[h]] + 1; q.push(u); }
				// as many as the map's own original has, those that stand there already counted (0.2 to 5.8 to 1,000 tiles, a maker's habit; artown.js, 2026-12-26)
				const wood6 = new Uint8Array(Wm * Hm), plain6 = c => wood6[c] === 1, { isPlainScenery } = require('../biome/artpass'); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && isPlainScenery(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(wood6, x, y);
				let land6 = 0, there = 0; for (let c = 0; c < Wm * Hm; c++) { if (/^(wt|wa|rc)/.test(code(c)) || (wet && wet[c])) continue; land6++; if (plain6(c) && !around8(c).some(plain6)) there++; }
				let left = Math.round((own1.lone === undefined ? 0.6 + 3 * rng() : own1.lone) * land6 / 1000) - (own1.lone === undefined ? 0 : there), set = 0; for (const [, c] of [...dist.keys()].filter(c => dist[c] >= 2 && free(c)).map(c => [Math.min(dist[c], 4) + 1.2 * rng(), c]).sort((a, b) => b[0] - a[0])) { if (left <= 0 && dist[c] < 3) break; if (taken[c] || around8(c).some(u => taken[u] || lootAt[u])) continue; if (around8(c).flatMap(around8).filter(u => taken[u]).length > 4 || !whole([c]) || !peace([c]) || !lay(c)) continue; set++; left--; if (left < -Wm * Hm / 700) break; }
				if (set) console.error(`[gen] the plan's single trees and stones: ${set}`); recount(); told('singles'); }
			// ground no hero comes to (108x108, seed 7105: two buildings and four pickups): a way is cut into it
			// a building whose every way in is shut gets one back (an ore pit, seed 7107: treasure had lain before its door, and once it was moved trees took the tile)
			{ let opened = 0, shut = 0; for (const o of here) { if (gone.has(o) || !objects.includes(o) || isStack(o) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || !visitableCells(o.template, o.x, o.y).length) continue;
				const at = visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x); if (!at.length || at.some(c => !taken[c])) continue;
				const f = at.find(c => (alone.get(c) || []).some(q => !gone.has(q))); if (f === undefined) { shut++; continue; } cut(new Set(alone.get(f).filter(q => !gone.has(q))), new Set([f])); opened++; }
				if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } if (opened || shut) console.error(`[gen] the plan's doors: ${opened} building(s) opened again${shut ? `, ${shut} STILL SHUT` : ''}`); }
			// a dear piece under a stack's eye is entered past that stack alone: what is open beside it outside the ring is closed where the ways allow
			{ recount(); let shut = 0, left = 0; // the ways into every building, so that none loses its last one (seed 1327941889: a mystical garden beside a guarded artifact)
				const doorsOf = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && !gone.has(o) && !isStack(o) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o))).map(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x)).filter(l => l.length), lastWay = require('../biome/niches').lastWays(doorsOf, c => !taken[c]);
				for (const o of objects.filter(o => (o.l || 0) === 0 && o.template && !isStack(o) && DEAR.test(o.type) && !gone.has(o))) { const c = tileOf(o); if (!ring[c]) continue; const ways = allowedDirs(o.template).map(([a, b]) => [c % Wm + a, ((c / Wm) | 0) + b]).filter(([x, y]) => x >= 0 && y >= 0 && x < Wm && y < Hm).map(([x, y]) => y * Wm + x).filter(u => !taken[u]); if (!ways.some(u => ring[u])) { left += ways.length ? 1 : 0; continue; }   // a prison is entered from below and beside: the way past the stack has to be one of its own (seeds 48215 and 48218)
				for (const u of ways) { if (ring[u] || lootAt[u]) continue; if (!wayOf[u] && !lastWay(u) && !(pl.roadCells && mapPlan.roads === 'own' && pl.roadCells.has(u)) && !/^..\d+[_|+-]p/.test(code(u)) && whole([u]) && peace([u]) && lay(u)) shut++; else left++; } }
				if (shut || left) console.error(`[gen] the plan's dear pieces beside a stack: ${shut} tile(s) beside them closed, ${left} left open`); }
			// the ranges once more, where a way was cut and moved on; before the pockets are looked for, or what it shuts stays shut (108x108, seed 48213: a pile of gems)
			{ recount(); if (seam1) { seam1.more(); seamsIn(); } const r = require('../biome/mapplan').closeRanges({ W: Wm, H: Hm, band: planRange, open: c => !taken[c], keep: c => !!hold[c], accepts: cells => whole(cells) && peace(cells), lay }); console.error(`[gen] the plan's ranges: ${r.band} tiles, ${r.before} open before, ${r.after} after`); }
			{ recount(); const lone = pockets(); if (lone.length) { const g = gatesToMiddle({ W: Wm, H: Hm, zone: new Int32Array(Wm * Hm), lands: lone.map(c => ({ door: c })), mid: 0, open: c => !taken[c], scenery: c => { const l = (alone.get(c) || []).filter(o => !gone.has(o)); return l.length ? l : null; }, cut, post: () => {}, hold: c => { if (taken[c]) hold[c] = 1; } });
				if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } console.error(`[gen] the plan's pockets: ${lone.length} at the end, a way cut into ${g.cut.length}${g.none.length ? `, NONE into ${g.none.length}` : ''}`); } }
			told('mended'); console.error(`[gen] the plan's pockets by stage: ${stage.join(', ')}`); console.error(`[gen] the starts' walks without a fight by stage: ${strolled.join(', ')}`);
			ownMines(true);   // and once more: what was dug out since, or shut by a stack of the plan's own
			if (pocketLands.size) { let ks = (((params.seed || 1) * 2654435761) ^ 0x6b65796d) >>> 0; const rk = () => { ks = (ks + 0x6D2B79F5) >>> 0; let t = ks; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; recount(); for (const c of [...gone]) if (objects.includes(c)) objects.splice(objects.indexOf(c), 1);
				// one way for each neighbor and no more: the rest of the border is shut with scenery, so that a few border guards are enough
				{ const { doorsOf } = require('../biome/keymaster'), band = new Uint8Array(Wm * Hm); for (const z of pocketLands) for (const c of doorsOf({ W: Wm, H: Hm, zone: Z, z, to: new Set(roles.map((r, k) => (r === 'home' ? k : -1))), open: c => !taken[c], at: cutBy.filter(q => q.z === z).flatMap(q => q.ways) }).close) band[c] = 1;
					const r = require('../biome/mapplan').closeRanges({ W: Wm, H: Hm, band, open: c => !taken[c] && !lootAt[c], keep: () => false, accepts: cells => whole(cells) && peace(cells), lay });
					// what is still open parts a scrap of a few tiles with nothing in it: the scrap goes with it (seed 649725946: six border guards round one land, the originals have one or two to a color)
					let scraps = 0; for (let c0 = 0; c0 < Wm * Hm; c0++) { if (!band[c0] || taken[c0] || lootAt[c0] || hold[c0]) continue; const n8 = c => { const x = c % Wm, y = (c / Wm) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm) l.push((y + b) * Wm + x + a); return l; }, part = new Map(), sides = [];
						for (const s of n8(c0)) { if (taken[s] || part.has(s)) continue; const q = [s]; part.set(s, sides.length); let clear = true; for (let h = 0; h < q.length && q.length <= 12; h++) for (const u of n8(q[h])) if (u !== c0 && !taken[u] && !part.has(u)) { part.set(u, sides.length); q.push(u); } if (q.length <= 12) clear = q.every(c => !lootAt[c] && !hold[c] && !ring[c]); sides.push({ q, small: q.length <= 12, clear }); }
						const small = sides.filter(v => v.small); if (sides.length < 2 || !small.length || sides.length - small.length > 1 || small.some(v => !v.clear)) continue; scraps++; for (const c of [c0, ...small.flatMap(v => v.q)]) if (!taken[c]) lay(c); recount(); }
					console.error(`[gen] the borders of the lands for a keymaster: ${r.before} tile(s) open beside their ways, ${r.after} after, ${scraps} shut with a scrap of ground behind`); }
				const shut = new Set(), trees = c => (alone.get(c) || []).filter(o => !gone.has(o)), k = require('../biome/keymaster').addKeymasterPockets({ objects, plans, W: Wm, H: Hm, starts, rng: rk, count: pocketsAsked, only: pocketLands, most: 24, used: shut,
					clear: { can: c => trees(c).length > 0, shut: c => { recount(); return !taken[c] && !!lay(c); }, cut: cells => { const l = new Set(cells.flatMap(trees)); cut(l, new Set(cells)); for (const o of l) { const i = objects.indexOf(o); if (i >= 0) objects.splice(i, 1); } recount(); } } }); if (k) console.error(`[gen] keymaster pockets: ${k}`);
				for (const o of objects) if ((o.l || 0) === 0 && o.template && !isStack(o) && REMOVABLE_TYPES.has(o.type) && !gone.has(o)) lootAt[tileOf(o)] = 1; recount(); eyes();
				// a land set aside that did not become an area after all gets the stacks its ways went without
				for (const q of cutBy) if (pocketLands.has(q.z) && !shut.has(q.z)) for (const c of q.ways) if (!taken[c] && !lootAt[c] && !ring[c]) post(c, usual); eyes(); }
			{ recount(); const starts = (pl.playerStarts || []).map((q, i) => { const t = here.find(o => /^(town|randomTown)$/.test(o.type) && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4 && Z[tileOf(o)] === i); if (!t) return null; const c = tileOf(t), f = allowedDirs(t.template).map(([a, b]) => c + b * Wm + a).find(u => u >= 0 && u < Wm * Hm && !calm[u]); return f === undefined ? null : [f, i]; }).filter(Boolean);
				const own = new Map(roles.map((r, z) => [z, r === 'bay' && pl.mapLay.owners[z] ? pl.mapLay.owners[z][0] : -1])), a = keepApart({ W: Wm, H: Hm, zone: Z, from: starts, calm: c => !calm[c], mine: (land, z) => z === land || (bare1 && own.get(z) === land), shut: c => !hold[c] && whole([c]) && lay(c), post: c => { if (taken[c] || lootAt[c]) return false; post(c, usual); return !!ring[c]; } });
				if (starts.length < (pl.playerStarts || []).length || a.shut || a.posted || a.left) console.error(`[gen] the plan's starts kept apart: ${starts.length} of ${(pl.playerStarts || []).length} walked, ${a.shut} tile(s) shut, ${a.posted} stack(s) posted${a.left ? `, ${a.left} STILL OPEN at ${a.steps.map(([c, z]) => `${c % Wm},${(c / Wm) | 0} from land ${z}`).join(' ')}` : ''}`); }
			// piles, chests, artifacts and stacks to the numbers of the map's own original (S824, the player on another template: "ours looks rich"; Shadow Valleys has 36 piles, 10 artifacts and 88 stacks, ours had 66, 1 and 62): what lies behind a stack becomes an artifact, the piles past the number
			// go, from the lands that have most of them, and stacks come to loot, mines and dwellings that have none. No start loses its way without a fight to its sawmill and its ore pit
			{ recount(); lootAt.fill(0); for (const o of objects) if ((o.l || 0) === 0 && o.template && REMOVABLE_TYPES.has(o.type) && !isStack(o) && !oneSided(o)) lootAt[tileOf(o)] = 1; eyes(); const rk = xorshift(((params.seed || 1) ^ 0x71c5) >>> 0); for (let k = 0; k < 6; k++) rk();
				let land9 = 0; const size9 = roles.map(() => 0); for (let c = 0; c < Wm * Hm; c++) if (!/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c])) { land9++; if (Z[c] >= 0) size9[Z[c]]++; } const goal9 = k => own1[k] * land9 / 1000, live = re => objects.filter(o => (o.l || 0) === 0 && o.template && !gone.has(o) && re.test(o.type) && !(oneSided(o) && !/^prison/.test(o.type))), ART = /^(randomArtifact|artifact|spellScroll|pandoraBox)/, PILE = /^(resource|randomResource|campfire)$/, CHEST = /^treasureChest$/, STACK = /^(monster|randomMonster)/;
				const n8 = c => { const x = c % Wm, y = (c / Wm) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm) l.push((y + b) * Wm + x + a); return l; }, far = (a, b) => Math.max(Math.abs(a % Wm - b % Wm), Math.abs(((a / Wm) | 0) - ((b / Wm) | 0))), count = () => [ART, PILE, CHEST, STACK].map(k => live(k).length), was = count(), mix = l => l.map(v => [rk(), v]).sort((a, b) => a[0] - b[0]).map(v => v[1]);
				let seen9 = '', at9 = new Map(); const watch = c => { const key = `${objects.length} ${gone.size}`; if (key !== seen9) { seen9 = key; at9 = new Map(); for (const o of objects) if ((o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)) { const t = tileOf(o); if (!at9.has(t)) at9.set(t, []); at9.get(t).push(o); } } return [c, ...n8(c)].flatMap(u => at9.get(u) || []); }, turn = (o, type) => { /* the chest it is made after is taken before it is one itself: it read its own 'object', and the engine refused the map (Unknown entity 'treasureChest::object') */ const chest9 = type === 'treasureChest' ? live(CHEST).find(q => q !== o && q.subtype !== 'object') : null, t = type === 'treasureChest' ? (chest9 || {}).template : OBJECT_TEMPLATES.randomArtifact; if (!t) return false; o.type = type; o.subtype = chest9 ? chest9.subtype : 'object'; delete o.options; o.template = JSON.parse(JSON.stringify({ animation: t.animation, editorAnimation: t.editorAnimation || '', mask: t.mask, ...(t.visitableFrom ? { visitableFrom: t.visitableFrom } : {}) })); o.instanceName = `${type}_${o.x}_${o.y}_k`; return true; };
				// one after the other from each land, so that the players' lands stay alike
				const byLand = l => { const m = new Map(); for (const o of mix(l)) { const z = Z[tileOf(o)]; if (!m.has(z)) m.set(z, []); m.get(z).push(o); } const out = []; for (let k = 0; [...m.values()].some(v => v.length > k); k++) for (const z of mix([...m.keys()])) if (m.get(z)[k]) out.push(m.get(z)[k]); return out; };
				let art = 0; { let need = Math.round(goal9('artifacts')) - was[0]; if (need > 0) for (const o of byLand(live(/^(resource|randomResource|treasureChest)$/).filter(o => ring[tileOf(o)]))) { if (art >= need) break; const c = tileOf(o); if (CHEST.test(o.type) ? live(CHEST).length <= goal9('chests') : live(PILE).length <= 0.9 * goal9('piles')) continue; const open1 = n8(c).filter(u => !taken[u] && !ring[u]); if (open1.some(u => lootAt[u] || hold[u] || !lay(u, true))) continue; if (open1.some(u => !(whole([u]) && peace([u])))) continue; const strong = Math.max(0, ...watch(c).map(might)); for (const u of open1) lay(u); if (turn(o, strong >= 2500 && rk() < 0.45 ? 'randomArtifactMinor' : 'randomArtifactTreasure')) art++; } }
				let chest = 0; { const need = Math.round(goal9('chests')) - live(CHEST).length; if (need > 0 && live(CHEST).length) for (const o of byLand(live(/^(resource|randomResource)$/))) { if (chest >= need || live(PILE).length <= goal9('piles')) break; if (turn(o, 'treasureChest')) chest++; } }
				let off9 = 0; { const doors9 = new Set(objects.filter(o => (o.l || 0) === 0 && o.template && !gone.has(o) && !isStack(o) && !REMOVABLE_TYPES.has(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).map(([x, y]) => y * Wm + x))); for (let n = live(PILE).length - Math.round(1.05 * goal9('piles')); n > 0; n--) { const l = live(/^(resource|randomResource)$/), per9 = new Map(); for (const o of l) per9.set(Z[tileOf(o)], (per9.get(Z[tileOf(o)]) || 0) + 1);
					const list = l.filter(o => watch(tileOf(o)).every(m => n8(tileOf(m)).some(u => u !== tileOf(o) && (lootAt[u] || doors9.has(u))))).map(o => { const c = tileOf(o), z = Z[c]; return [1000 * per9.get(z) / Math.max(1, size9[z]) + 1.2 * n8(c).filter(u => lootAt[u]).length + (ring[c] ? 0 : 1) + 3 * rk(), o]; }).sort((a, b) => b[0] - a[0]); if (!list.length) break; const o = list[0][1]; gone.add(o); lootAt[tileOf(o)] = 0; off9++; } }
				let come = 0, said9 = ''; const mines9 = objects.filter(o => (o.l || 0) === 0 && o.type === 'mine' && o.template && !gone.has(o)); { const towns = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template).map(tileOf), homes9 = (pl.playerStarts || []).map(q => towns.find(c => far(c, q.y * Wm + q.x) <= 4)).filter(c => c !== undefined), plain = objects.filter(o => (o.l || 0) === 0 && o.type === 'mine' && o.template && /awmill|re ?[Pp]it/.test(o.subtype)).map(o => Object.assign(visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => (y + b) * Wm + x + a)), { door: tileOf(o) }));
					const field = () => homes9.map(t => { const q = [t + Wm, t + Wm + 1, t + Wm - 1].filter(c => c < Wm * Hm && !calm[c]), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of n8(q[h])) if (!met.has(u) && !calm[u]) { met.add(u); q.push(u); } return [q.length, plain.map(l => (!ring[l.door] && l.some(c => met.has(c)) ? 1 : 0)).join(''), met]; }), /* what a piece counts in the evening of the starts (plan.js evenStartTakes) */ value9 = o => (o.type === 'mine' ? (/awmill|re ?[Pp]it/.test(o.subtype) ? 2000 : /gold/i.test(o.subtype) ? 5000 : 3000) : o.type === 'resource' ? (/wood|ore/.test(o.subtype) ? 300 : 1000) : o.type === 'campfire' ? 600 : /^randomArtifact/.test(o.type) ? 5000 : WORTH(o)), takes = f => f.map(v => [...live(/^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll)/), ...mines9].reduce((a, o) => { const c = tileOf(o); return a + (!ring[c] && n8(c).some(u => v[2].has(u)) ? value9(o) : 0); }, 0));
					const things = objects.filter(o => (o.l || 0) === 0 && o.template && !gone.has(o) && !isStack(o) && (REMOVABLE_TYPES.has(o.type) && !oneSided(o) ? true : /^(mine|creatureGenerator|randomDwelling|creatureBank|crypt|shipwreck)/.test(o.type) && !/awmill|re ?[Pp]it/.test(o.subtype))).filter(o => { const c = tileOf(o); return !ring[c] && towns.every(t => far(t, c) > 6); }).sort((a, b) => WORTH(b) - WORTH(a)), room = Math.round(goal9('stacks')) - live(STACK).length - 2 * homes9.length;
					/* first where a start may take more than the poorest one, so that the evening after this has nothing to bring */ let at0 = field(); const left9 = byLand(things); while (left9.length && come < room) { const t9 = takes(at0), low = Math.min(...t9), rich = t9.indexOf(Math.max(...t9)), hand = o => at0.findIndex(v => n8(tileOf(o)).some(u => v[2].has(u))); let k = t9[rich] > 1.06 * low ? left9.findIndex(o => !ring[tileOf(o)] && hand(o) === rich && t9[rich] - value9(o) >= 0.9 * low && (REMOVABLE_TYPES.has(o.type) || o.type === 'mine')) : -1; if (k < 0) k = left9.findIndex(o => { const h = hand(o); return h < 0 || !(REMOVABLE_TYPES.has(o.type) || o.type === 'mine') || t9[h] - value9(o) >= 0.97 * low; }); if (k < 0) break; const o = left9.splice(k, 1)[0], c = tileOf(o); if (ring[c]) continue; const l = [...n8(c), ...n8(c + Wm < Wm * Hm ? c + Wm : c)].filter(u => !taken[u] && !lootAt[u] && far(u, c) <= 1 && towns.every(t => far(t, u) > 6) && !n8(u).some(w => n8(w).some(v => ring[v] && watch(w).length))).map(u => [n8(u).filter(w => taken[w]).length + rk(), u]).sort((a, b) => b[0] - a[0]); if (!l.length) continue; const n = objects.length; post(l[0][1], usual); if (objects.length === n) continue; const now = field(); if (now.some((v, i) => v[1] !== at0[i][1] || v[0] < Math.min(150, at0[i][0]))) { objects.length = n; posted--; eyes(); continue; } at0 = now; come++; } said9 = takes(at0).join('/'); }
				if (gone.size) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); } refill(); console.error(`[gen] things toward the original's numbers, artifacts, piles, chests, stacks: ${was.join(' ')}, now ${count().join(' ')} (its original's ${['artifacts', 'piles', 'chests', 'stacks'].map(k => goal9(k).toFixed(0)).join(' ')}): ${art} piece(s) behind a stack made an artifact, ${chest} a chest, ${off9} pile(s) taken off, ${come} stack(s) more; what each start takes without a fight ${said9}`); }
			// which sawmills and ore pits each start walks to without a fight
			const plains9 = () => { const towns = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template).map(tileOf), far = (a, b) => Math.max(Math.abs(a % Wm - b % Wm), Math.abs(((a / Wm) | 0) - ((b / Wm) | 0))), plain = objects.filter(o => (o.l || 0) === 0 && o.type === 'mine' && o.template && /awmill|re ?[Pp]it/.test(o.subtype) && !ring[tileOf(o)] /* its own door outside every stack's ring too */).map(o => [/awmill/.test(o.subtype) ? 0 : 1, visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => (y + b) * Wm + x + a))]);
				return (pl.playerStarts || []).map(q => towns.find(c => far(c, q.y * Wm + q.x) <= 4)).filter(c => c !== undefined).map(t => { const q = [t + Wm, t + Wm + 1, t + Wm - 1].filter(c => c < Wm * Hm && !calm[c]), met = new Set(q); for (let h = 0; h < q.length; h++) { const x = q[h] % Wm, y = (q[h] / Wm) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = (y + b) * Wm + x + a; if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && !met.has(u) && !calm[u]) { met.add(u); q.push(u); } } } return [0, 1].map(k => (plain.some(([n, l]) => n === k && l.some(c => met.has(c))) ? 1 : 0)); }); };
			// once the roads are laid for good (S824, the Reviewer 2026-12-29: two starts walked to each other without a fight, for the last road went through the wall between them): a stack at as many of the road's passages from ground to ground as its original has there,
			// no start in another's land, and none that comes to another start or to a town without a fight
			guardPasses = () => { recount(); lootAt.fill(0); for (const o of objects) if ((o.l || 0) === 0 && o.template && REMOVABLE_TYPES.has(o.type) && !isStack(o) && !oneSided(o)) lootAt[tileOf(o)] = 1; eyes();
				const roadC = c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c), dry = c => !/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c]), far = (a, b) => Math.max(Math.abs(a % Wm - b % Wm), Math.abs(((a / Wm) | 0) - ((b / Wm) | 0))), stacks = () => objects.filter(o => (o.l || 0) === 0 && isStack(o) && o.template && !gone.has(o)).map(tileOf), towns = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template).map(tileOf);
				const spot = c => !taken[c] && !lootAt[c] && towns.every(t => far(t, c) > 3), keep9 = plains9(), put9 = (c, must = false) => { const n = objects.length; post(c, usual); if (objects.length === n) return false; if (!must && plains9().some((v, i) => v.some((k, j) => k < keep9[i][j]))) { objects.length = n; posted--; eyes(); return false; } return true; }, walls9 = c => { let n = 0; for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) { const x = c % Wm + e, y = ((c / Wm) | 0) + b; if (x < 0 || y < 0 || x >= Wm || y >= Hm || taken[y * Wm + x]) n++; } return n; }, narrow = l => l.filter(spot).map(c => [walls9(c) + rk9(), c]).sort((a, b) => b[0] - a[0]).map(v => v[1])[0], rk9 = xorshift(((params.seed || 1) ^ 0x9a55) >>> 0); for (let k = 0; k < 6; k++) rk9();
				for (let c = 0; c < Wm * Hm; c++) if (roadC(c)) hold[c] = 1;
				const pas = []; for (let c = 0; c < Wm * Hm; c++) for (const u of [c % Wm < Wm - 1 ? c + 1 : -1, c + Wm < Wm * Hm ? c + Wm : -1]) if (u >= 0 && roadC(c) && roadC(u) && dry(c) && dry(u) && code(c).slice(0, 2) !== code(u).slice(0, 2)) { const p = pas.find(q => q.some(d => far(d, c) <= 2)); if (p) p.push(c, u); else pas.push([c, u]); }
				const share = require('../biome/bodies').drawCharacter(params.seed).watch, near = p => Math.min(99, ...stacks().flatMap(s => p.map(c => far(s, c)))), open9 = pas.filter(p => near(p) > 2).sort(() => rk9() - 0.5), had = pas.length - pas.filter(p => near(p) > 1).length; let atWay = 0;
				// those a start comes to without a fight are held first and all of them, whatever share its original has (the Reviewer, 2026-12-30: lava and snow lay open at 42,63 and that start walked 383 tiles, the others 200); where a mine stands at the passage itself, on the road a few tiles on
				const calm9 = () => { const met = new Set(); for (const q of (pl.playerStarts || [])) { const t = towns.find(c => far(c, q.y * Wm + q.x) <= 4); if (t === undefined) continue; const w = [t + Wm, t + Wm + 1, t + Wm - 1].filter(c => c < Wm * Hm && !calm[c]); for (const c of w) met.add(c); for (let h = 0; h < w.length; h++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) { const x = w[h] % Wm + e, y = ((w[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && !calm[u] && !met.has(u)) { met.add(u); w.push(u); } } } return met; };
				let walked9 = 0; for (const p of open9.slice()) { const m = calm9(), sides = new Set(p.filter(c => m.has(c)).map(c => code(c).slice(0, 2))); if (sides.size < 2) continue; const own9 = Z[p[0]], on = [...new Set(p.flatMap(c => { const l = []; for (let b = -5; b <= 5; b++) for (let e = -5; e <= 5; e++) { const x = c % Wm + e, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < Hm) l.push(y * Wm + x); } return l; }))].filter(c => roadC(c) && spot(c) && towns.every(t => far(t, c) > 6));
					const list = [...p.filter(spot), ...on.sort((a, b) => Math.min(...p.map(c => far(a, c))) - Math.min(...p.map(c => far(b, c))))].slice(0, 24); for (const c of list) { const n = objects.length; if (!put9(c)) continue; const now = calm9(), s2 = new Set(p.filter(c => now.has(c)).map(c => code(c).slice(0, 2))); if (s2.size < 2 || now.size < 0.85 * m.size) { atWay++; walked9++; open9.splice(open9.indexOf(p), 1); break; } objects.length = n; posted--; eyes(); } }
				if (walked9) console.error(`[gen] the plan's passages a start walked through without a fight: ${walked9} given a stack`);
				for (const p of open9) { if (share === null || had + atWay >= share * pas.length / 100) break; const c = narrow(p); if (c !== undefined && put9(c)) atWay++; }
				const from = (pl.playerStarts || []).map((q, i) => { const t = towns.find(c => far(c, q.y * Wm + q.x) <= 4 && Z[c] === i); return t === undefined ? null : [t, i]; }).filter(Boolean), front = t => [t + Wm, t + Wm + 1, t + Wm - 1].filter(c => c < Wm * Hm && !calm[c]);
				const own = new Map(roles.map((r, z) => [z, r === 'bay' && pl.mapLay.owners[z] ? pl.mapLay.owners[z][0] : -1])), a = keepApart({ W: Wm, H: Hm, zone: Z, from: from.map(([t, i]) => [front(t)[0], i]).filter(v => v[0] !== undefined), calm: c => !calm[c], mine: (land, z) => z === land || (bare1 && own.get(z) === land), shut: c => !hold[c] && whole([c]) && lay(c), post: c => !!(spot(c) && put9(c) && ring[c]) });
				// whoever still comes to another start or a town: a stack at the narrowest tile of the way, outside both castles' sight
				const meets = () => { for (const [t] of from) { const q = front(t), prev = new Map(q.map(c => [c, -1])); for (let h = 0; h < q.length; h++) { const x = q[h] % Wm, y = (q[h] / Wm) | 0; for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) { const u = (y + b) * Wm + x + e; if (x + e < 0 || y + b < 0 || x + e >= Wm || y + b >= Hm || prev.has(u) || calm[u]) continue; prev.set(u, q[h]); q.push(u); } } for (const g of towns) { const e = g === t ? undefined : front(g).find(c => prev.has(c)); if (e === undefined) continue; const way = []; for (let c = e; c >= 0; c = prev.get(c)) way.push(c); return { t, g, way }; } } return null; };
				let split = 0, left = null; const tried = new Set(), sorry = new Set(), lost9 = () => plains9().reduce((a, v, i) => a + v.filter((k, j) => k < keep9[i][j]).length, 0), apart9 = () => { left = null; tried.clear(); let must9 = false; for (let n = 0; n < 200; n++) { const m = meets(); if (!m) break; const c = narrow(m.way.filter(c => !tried.has(c) && !sorry.has(c) && far(c, m.t) > 5 && far(c, m.g) > 3)); /* where every tile of the way would cost a start its sawmill or its ore pit, one of them has to: every one is asked first (seed 649725946: sixteen tries were used up near the castle, and the sawmill at 29,15 went) */ if (c === undefined) { if (must9) { left = m; break; } must9 = true; tried.clear(); continue; } tried.add(c); if (put9(c, must9)) { split++; if (must9) sorry.add(c); must9 = false; } } }; apart9();
				// a start that lost its sawmill or ore pit to one of them gets it back (a stack goes, or a way is cut through its own wood), and whoever then comes to another start meets a stack at another place (seed 649725946: the ore pit at 31,23 stayed behind a stack)
				for (let k = 0; k < 6 && lost9(); k++) { ownMines(true); eyes(); apart9(); } if (sorry.size) console.error(`[gen] the plan's starts kept apart at the cost of a sawmill or an ore pit: ${sorry.size} place(s) tried, ${lost9()} still behind a stack`);
				if (!left) left = meets(); refill(); console.error(`[gen] the plan's passages, the roads laid: ${pas.length}, ${had} with a stack beside, ${atWay} given one (its original's share ${share === null ? 'not read' : share + ' percent'}); starts kept apart once more: ${a.shut} tile(s) shut, ${a.posted} stack(s) posted, ${split} more where a start still came to another or to a town`); if (left) console.error(`[gen] ERROR: the start at ${left.t % Wm},${(left.t / Wm) | 0} walks to the town at ${left.g % Wm},${(left.g / Wm) | 0} without a fight`); };
			console.error(`[gen] the plan's niches: ${dugRooms ? `${dugRooms.rooms} room(s) of ${nicheNeed} dug into the woods, ${dugRooms.pieces} piece(s) in them, ${dugRooms.tiles} tile(s); ` : ''}${r.groups} group(s) of treasure, ${r.pieces} piece(s) of ${pieces.length}, ${posted} with a stack before it, ${r.closed} and ${rims} tile(s) closed with scenery, ${ways} more way(s) into the bays; the middle ${mid < 0 ? 'has its landmark' : r.sites.some(c => Z[c] === mid) ? 'has its own' : 'HAS NONE'}`);
		}
		// a planned map's niches, stacks and swaps move loot after the starts' takes were evened (seed 48218: 0.89 before them, one start with a third of the others' worth near its gate after them): once more, on the
		// objects as they stand. The late trade of open dear pieces (wholepiles.js tradeOpen, last) has run by now too. What the pass may add is counted over all its runs (plan.js EVEN_MOST)
		if (mapPlan && process.env.VMAPGEN_EVEN_TAKES !== '0') {
			const blk3 = new Uint8Array(plans.length * Wm * Hm), views = plans.map((q, li) => ({ ...q, objects: objects.filter(o => (o.l || 0) === li) })), was = new Set(objects);
			views.forEach((v, li) => { const b = li * Wm * Hm; for (let c = 0; c < Wm * Hm; c++) if ((v.openMask && !v.openMask[c]) || (v.p && v.p.water && v.p.water[c])) blk3[b + c] = OCCUPIED; for (const o of v.objects) if (o.template && o.template.mask) { footprintBlock(o.template, o.x, o.y, li, Wm, Hm, blk3); markApproach(o.template, o.x, o.y, li, Wm, Hm, blk3); } });
			const r = evenStartTakes(views, Wm, Hm, blk3, xorshift(((params.seed || 1) ^ 0x5c1d) >>> 0), true), now = new Set(views.flatMap(v => v.objects)), kept = objects.filter(o => now.has(o) || !was.has(o)), fresh = [...now].filter(o => !was.has(o)); objects.length = 0; for (const o of [...kept, ...fresh]) objects.push(o);
			if (r) console.error(`[gen] starts' take with no fight, after the plan's steps: ${r}`);
		}
		// stacks toward the originals of the type, 13.3 per 1,000 tiles: a clump closes the step where a guard between two lands stood, as far as the ways allow
		if (!mapPlan) {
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
		if (!mapPlan) {
		const r = require('../biome/openfield').scatterClumps({ W: Wm, H: Hm, rng, open: c => !taken[c], keep: c => !!hold[c], accepts: cells => walk(cells) && noFight(cells), want: require('../biome/openfield').drawBare(rng),
			lay });
		console.error(`[gen] Open Country: ${r.clumps} clump(s) of scenery (${r.large} large), ${r.tiles} tiles, stand in the open field; bare ground ${(100 * r.before).toFixed(0)} to ${(100 * r.after).toFixed(0)} percent of the open tiles`);
		}
		for (const o of atSea) objects.push(o);
	}
	if (mapPlan) { swingAll(true); if (guardPasses) guardPasses(); highFronts(true); }
	// every other map too, on each level, once everything stands: the free layout ran no such pass and let a hero walk into a high dwelling past its stack, or take a dear piece from behind it (S055, S166, S956)
	else for (let li = 0; li < levels.length; li++) highFronts(true, li, true);
	// two kinds of road where the map's own original has them, and the ground decides which: so it is on 27 of the 34 originals with two kinds, on 17 of them for every road tile (roadground.js, 2026-12-25; found in self test 9: the road was earth on grass and gravel on
	// stones). The countries of the players have one kind, whatever their grounds: nobody rides faster than another. A map with a road slider moved keeps the player's kind
	if (mapPlan && mapPlan.roadGoal && mapPlan.roadKinds > 1 && !undrawnRoad.size) {
		const rows = tilesByLevel[levels[0].name], Wm = params.mapW, pl = plans[0], Z = pl.zone, roles = pl.mapLay.roles, on = new Map(), RIDE = { gr: [14, 4, 6], dt: [16, 1, 1], sn: [5, 6, 8], lv: [1, 8, 3], rg: [7, 1, 6], sw: [4, 5, 5], sa: [5, 2, 1] }, letters = ['pd', 'pg', 'pc'];
		const rk = xorshift(((params.seed || 1) ^ 0x2d0ad) >>> 0); for (let k = 0; k < 6; k++) rk(); const draw = (g, not = -1) => { const w = (RIDE[g] || [3, 2, 2]).map((v, k) => (k === not ? 0 : v)); let u = rk() * w.reduce((s, v) => s + v, 0); for (let k = 0; k < 3; k++) { u -= w[k]; if (u < 0) return k; } return 0; };
		const homesG = new Set(), seen = new Map(); rows.forEach((r, y) => r.forEach((s, x) => { const q = /^(..)\d+[_|+-]p[a-z]/.exec(String(s)); if (!q) return; seen.set(q[1], (seen.get(q[1]) || 0) + 1); const z = Z[y * Wm + x]; if (roles[z] === 'home' && (pl.playerStarts || []).some((p, i) => i === z)) homesG.add(q[1]); }));
		const first = [...seen].filter(([g]) => homesG.has(g)).sort((a, b) => b[1] - a[1]).map(v => v[0])[0], base = first ? draw(first) : -1; for (const [g] of seen) on.set(g, homesG.has(g) ? base : draw(g)); if (new Set(on.values()).size < 2) { const g = [...seen].filter(([q]) => !homesG.has(q)).sort((a, b) => b[1] - a[1]).map(v => v[0])[0]; if (g) on.set(g, draw(g, on.get(g))); }
		if (new Set(on.values()).size > 1) { rows.forEach((r, y) => r.forEach((s, x) => { const q = /^(..)(\d+[_|+-])p[a-z](.*)$/.exec(String(s)); if (q && on.has(q[1])) r[x] = `${q[1]}${q[2]}${letters[on.get(q[1])]}${q[3]}`; })); console.error(`[gen] the plan's roads by the ground: ${[...on].map(([g, k]) => `${g} ${['earth', 'gravel', 'stones'][k]}`).join(', ')}`); }
	}
	// a planned map's rivers: its woods were gathered after they were laid, and its roads laid anew. An end on bare ground goes back to the scenery, a piece with nothing to end at goes (biome/riverends.js); then they keep off the roads (S345, S449), wind, and
	// lie in straight runs as long as the map's own original has them (biome/rivershape.js). The pass below puts a pond or a mountain at every end, and when the scenery is drawn every end is run on under a picture (riverEndsLate)
	const planRivers = !!(params.biomes && params.biomes.mapPlan && levels[0] && tilesByLevel[levels[0].name]), riverSide = () => {
		const { isPlainScenery } = require('../biome/artpass'), Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], wood = new Uint8Array(Wm * Hm), firm = new Uint8Array(Wm * Hm), wheel = new Set(), pools = [], yard = new Set(), eye9 = new Set(), code = c => String(rows[(c / Wm) | 0][c % Wm]), put = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
		for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const p = isPlainScenery(o), v = visitableCells(o.template, o.x, o.y); for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(p ? wood : firm, x, y); for (const [x, y] of v) { put(firm, x, y); if (!REMOVABLE_TYPES.has(o.type)) for (const [a, b] of allowedDirs(o.template)) put(firm, x + a, y + b); }
			if (/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of v) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = (y + b) * Wm + x + a; if ((a || b) && x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && !firm[c]) eye9.add(c); }
			// a mill: the tiles round it keep their river, for it begins beside the building where a stack or a road stood at the pool; its pool is the bottom row of its mask
			if (o.type === 'waterWheel') { const at = (x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) return y * Wm + x; return -1; }, last = String(o.template.mask[o.template.mask.length - 1]); for (let a = -3; a <= 1; a++) for (let b = -2; b <= 1; b++) wheel.add(at(o.x + a, o.y + b)); wheel.delete(-1);
				pools.push([...new Set([...v.map(([x, y]) => at(x, y)), ...[...last].map((k, j) => (/[AB]/.test(k) ? at(o.x - (last.length - 1 - j), o.y) : -1)).reverse()])].filter(c => c >= 0)); for (const [x, y] of v) for (const [a, b] of allowedDirs(o.template)) yard.add(at(x + a, y + b)); } }
		for (const c of [...eye9]) if (firm[c]) eye9.delete(c); else firm[c] = 1;   // tiles that only a stack looks at
		const wetAt = c => /^(wt|wa|rc)/.test(code(c)), roadAt = process.env.VMAPGEN_RIVER_ROAD === '0' ? () => false : c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c), leaves = (c, d) => { const x = c % Wm + [1, 0, -1, 0][d], y = ((c / Wm) | 0) + [0, 1, 0, -1][d]; return x < 0 || y < 0 || x >= Wm || y >= Hm || (wetAt(y * Wm + x) && !planLakes); }, shoreAt = c => [-1, 0, 1].some(b => [-1, 0, 1].some(a => { const x = c % Wm + a, y = ((c / Wm) | 0) + b; return x >= 0 && y >= 0 && x < Wm && y < Hm && wetAt(y * Wm + x); }));
		const parts = c => /^(..\d+[_|+-])(p[a-z]\d+[_|+-])?(..)?/.exec(code(c));
		// one kind of water from end to end (S824): ice on snow, lava on lava, water on the rest, and no river from one of them to the next (of 140 rivers of the originals 2 change their kind)
		const kindAt = c => { const g = code(c).slice(0, 2); return g === 'sn' ? 1 : g === 'lv' ? 2 : 0; }, turn = c => { const x = c % Wm, y = (c / Wm) | 0, k = kindAt(c); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && !wetAt(c + b * Wm + a) && kindAt(c + b * Wm + a) !== k) return true; return false; };
		return { kindAt, turn, W: Wm, H: Hm, wood, firm, wheel, pools, pool: new Set(pools.flat()), wetAt, roadAt, leaves, free: c => (!firm[c] || yard.has(c)) && !wetAt(c) && !roadAt(c) && !turn(c) && !(planLakes && shoreAt(c)), shoreAt, eye: c => eye9.has(c) && !wetAt(c) && !roadAt(c) && !turn(c) && !shoreAt(c),
			// ice on snow, lava on lava: a tile keeps its kind of water, a new one has that of its ground
			write: (was, now, rng, always = null) => { const kinds = new Map(), byGround = new Map(); for (const c of was) { const q = parts(c); if (q && q[3]) { kinds.set(c, q[3]); byGround.set(code(c).slice(0, 2), q[3]); } } if (!kinds.size && !always) return false; const art = solveRiverTiles(now, Wm, Hm, rng);
				for (const c of new Set([...was, ...now])) { const q = parts(c), w = art.get(c); rows[(c / Wm) | 0][c % Wm] = q[1] + (q[2] || '') + (w ? `${kinds.get(c) || byGround.get(code(c).slice(0, 2)) || ['rw', 'ri', 'rl'][kindAt(c)]}${w.dir}${FLIP_CODES[w.flip]}` : ''); } surfaceRiver = art; return true; } }; };
	// a river into every lake of the plan, with its delta, and the rocks in the water (biome/lakeriver.js, S893): laid while the shore is still free (once the last roads and piles lay, one place in ten was left) and kept by the later steps but for its first tiles, which may look for another picture to begin under. No other river touches a lake
	const lakeEnd = new Set(); if (planRivers && planLakes) {
		for (const l of new Set([objects, plans[0].objects])) if (l) for (let i = l.length - 1; i >= 0; i--) if (/^lakeMouth_/.test(l[i].instanceName || '')) l.splice(i, 1);
		const LR = require('../biome/lakeriver'), g = riverSide(), { W: Wm, H: Hm } = g, rng = xorshift(((params.seed || 1) ^ 0x1a4e5) >>> 0), here = () => objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask), { isPlainScenery } = require('../biome/artpass'), code = c => String(tilesByLevel[levels[0].name][(c / Wm) | 0][c % Wm]);
		const source = new Uint8Array(Wm * Hm); for (const o of here()) if (/mountain|cliff|glacier|volcan/i.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm) source[(y + b) * Wm + x + a] = 1;
		const solid9 = new Set(here().flatMap(o => (isPlainScenery(o) ? [] : [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y), ...(REMOVABLE_TYPES.has(o.type) ? [] : visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])))])).map(([x, y]) => y * Wm + x));
		const kept = new Set(planLakes.flatMap(q => (q.mouth ? [q.mouth.entry] : []))), ground = c => !g.wetAt(c) && (!g.firm[c] || g.eye(c) || (g.shoreAt(c) && !solid9.has(c))) && !g.roadAt(c), stems = c => { const t = assetIndex.terrains.get(code(c).slice(0, 2)); return assetIndex.riverDelta.get(t && t.riverCode ? t.riverCode : 'rw') || assetIndex.riverDelta.get('rw') || null; };
		const mouths = require('../biome/riverdelta').findMouths(Wm, Hm, { water: g.wetAt, ground, kind: stems, has: n => !!deltaArt && deltaArt.has(n), rng, all: true });
		const laid = LR.lakeRivers({ W: Wm, H: Hm, lakes: planLakes, mouths: mouths.filter(m => kept.has(m.entry)).concat(mouths.filter(m => !kept.has(m.entry))), road: g.roadAt, may: c => g.free(c) || g.eye(c) /* a river runs under a stack's eyes as anywhere */, wood: c => !!g.wood[c], source: c => !!source[c], rng }), kind0 = 'rw', add = new Map();
		for (const r of laid) {
			const t = deltaArt.get(r.mouth.art), under = new Set([...r.mouth.shut, r.mouth.entry]); for (const o of here()) if (isPlainScenery(o) && blockingCells(o.template, o.x, o.y).some(([x, y]) => under.has(y * Wm + x))) for (const l of new Set([objects, plans[0].objects])) { const i = l ? l.indexOf(o) : -1; if (i >= 0) l.splice(i, 1); }
			objects.push({ instanceName: `riverDelta_${r.mouth.x}_${r.mouth.y}_0`, l: 0, x: r.mouth.x, y: r.mouth.y, type: 'riverDelta', subtype: 'object', template: { animation: t.animation, editorAnimation: '', mask: t.mask, ...(t.visitableFrom ? { visitableFrom: t.visitableFrom } : {}) } });
			for (const c of r.cells) add.set(c, 1); for (const c of r.cells.slice(0, -3)) lakeEnd.add(c);
		}
		// the other rivers go but for a mill's: the original has one long river and no loose ends in its meadows (the Reviewer, 2026-12-30: "eight river pieces of 7 to 22 tiles, several from meadow to meadow")
		const had = new Set(surfaceRiver.keys()), mill = new Set([...had].filter(c => g.wheel.has(c) || g.pool.has(c))); { const q = [...mill]; for (let h = 0; h < q.length; h++) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < Hm && had.has(u) && !mill.has(u)) { mill.add(u); q.push(u); } } }
		if (laid.length) g.write(had, new Set([...mill].filter(c => !add.has(c) && ![1, -1, Wm, -Wm].some(d => add.has(c + d))).concat([...add.keys()])), rng, kind0);
		const rocks = LR.lakeRocks({ W: Wm, H: Hm, lakes: planLakes, rng }); rocks.forEach((c, k) => objects.push({ instanceName: `rock_${c % Wm}_${(c / Wm) | 0}_0`, l: 0, x: c % Wm, y: (c / Wm) | 0, type: 'rock', subtype: 'object', template: { animation: `AVLrk${2 + k % 3}w0`, editorAnimation: '', mask: k % 3 ? ['B'] : ['V', 'B'] } }));
		console.error(`[gen] the plan's lakes: ${laid.length} of ${planLakes.length} with a river (${laid.map(r => `${r.cells.length} tiles to ${r.mouth.x},${r.mouth.y}`).join('; ')}), ${mouths.length} place(s) for a mouth, by lake ${planLakes.map(q => mouths.filter(m => q.tiles.some(c => Math.max(Math.abs(c % Wm - m.entry % Wm), Math.abs(((c / Wm) | 0) - ((m.entry / Wm) | 0))) <= 3)).length + (q.mouth && mouths.some(m => m.entry === q.mouth.entry) ? ' with the kept one' : q.mouth ? ` (kept ${q.mouth.x0},${q.mouth.y0}: ${here().filter(o => !isPlainScenery(o) && blockingCells(o.template, o.x, o.y).some(([x, y]) => x >= q.mouth.x0 && y >= q.mouth.y0 && x < q.mouth.x0 + q.mouth.w && y < q.mouth.y0 + q.mouth.h)).map(o => o.type).join(' ') || 'road or eyes'})` : '')).join(', ')}, ${rocks.length} rocks`);
	}
	if (planRivers && surfaceRiver.size) {
		const { trimEnds, windRivers } = require('../biome/riverends'), RS = require('../biome/rivershape'), g = riverSide(), { W: Wm, H: Hm, wood } = g, grid = { W: Wm, H: Hm }, t0 = Date.now(), was = new Set(surfaceRiver.keys());
		const holds = c => { const x = c % Wm, y = (c / Wm) | 0; if (!x || !y || x === Wm - 1 || y === Hm - 1) return true; let near = 0, all = 0; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && wood[(y + b) * Wm + x + a]) { all++; if (Math.abs(a) <= 1 && Math.abs(b) <= 1) near++; } return near >= 2 && all >= 4; };
		const rng = xorshift(((params.seed || 1) ^ 0x72697665) >>> 0), cut = trimEnds({ ...grid, river: planLakes ? new Set([...was].filter(c => !g.shoreAt(c))) : was, holds, keeps: c => g.wheel.has(c) || lakeEnd.has(c) }), long0 = cut.size, turned = RS.oneKind({ ...grid, river: cut, kind: g.kindAt, turn: g.turn, keep: c => g.wheel.has(c) || g.pool.has(c) || lakeEnd.has(c) }); for (const c of turned) cut.delete(c); const at = RS.clearOfRoads({ ...grid, river: cut, road: g.roadAt, free: c => !g.firm[c] && !g.wetAt(c), fixed: c => g.pool.has(c) || lakeEnd.has(c), rng });
		// under trees too: a third of the originals' river tiles lie under scenery
		const free = c => at.near(c) < 2 && g.free(c), fixed = c => g.wheel.has(c) || lakeEnd.has(c) || at.still.has(c), more = RS.moreRivers({ ...grid, river: at.river, want: lakeEnd.size ? 0 : long0, free, near: at.near, wood: c => !!wood[c], rng }), wound = windRivers({ ...grid, river: more.river, free, fixed, rng }), r = RS.shapeRuns({ ...grid, river: wound, free, fixed, goal: require('../biome/bodies').drawCharacter(params.seed).runs, rng, shy: c => [0, 0.5, 1, 0][at.near(c)] });
		if (g.write(was, r.river, rng)) console.error(`[gen] the plan's rivers: ${was.size} tile(s), ${was.size - long0} of them led nowhere${turned.length ? `, ${turned.length} where a river turned from one kind of water to another` : ''}; at the roads ${at.off} taken off, ${at.joined} joined another way, ${at.open} left apart, ${at.crossings} crossing(s), ${more.laid} new one(s) away from them; straight runs off its original's by ${r.cost.map(v => v.toFixed(0)).join(', now ')}; side by side ${r.pairs.join(', now ')}; ${r.river.size} tile(s) now, ${Date.now() - t0} ms`);
	}
	/** Every end of a river under a picture, every mill with its river: once the scenery is drawn, for only the pictures themselves can say what is seen (rivershape.js). */
	const riverEndsLate = pixels => {
		if (!planRivers || (!surfaceRiver.size && !objects.some(o => o.type === 'waterWheel' && !(o.l || 0)))) return; const RS = require('../biome/rivershape'), g = riverSide(), grid = { W: g.W, H: g.H }, t0 = Date.now(), was = new Set(surfaceRiver.keys()), rng = xorshift(((params.seed || 1) ^ 0x656e6473) >>> 0);
		const at = RS.clearOfRoads({ ...grid, river: was, road: g.roadAt, free: c => !g.firm[c] && !g.wetAt(c), ...(planLakes ? { fixed: c => lakeEnd.has(c) } : {}), rng }), cover = RS.coverOf({ ...grid, objects: objects.filter(o => (o.l || 0) === 0 && !/^(monster|randomMonster|hero|randomHero|event|grail)/.test(o.type)), pixels }), free = c => at.near(c) < 2 && g.free(c);
		// where a river may end (rule R21, roster\MAP-RULES.md): at a mountain, a lake or a pond (low hills and swamp plants read as none, the Reviewer, 2026-12-27), on a tile of its mask or beside one; a mill, the sea and the map's edge are looked after apart. Under a wood is no end by that list, though a fifth of the originals' lie there
		const source = new Uint8Array(g.W * g.H); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask && /mountain|cliff|glacier|volcan|lake|pond|waterfall|delta/i.test(o.type) && !visitableCells(o.template, o.x, o.y).length) o.template.mask.forEach((r, j) => [...String(r)].forEach((k, i) => { if (k === '0' || k === ' ') return; const x = o.x - (String(r).length - 1 - i), y = o.y - (o.template.mask.length - 1 - j); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < g.W && y + b < g.H) source[(y + b) * g.W + x + a] = 1; }));
		const bar = c => at.near(c) >= 2 || !source[c];
		const f = RS.feedWheels({ ...grid, river: at.river, pools: g.pools, under: (c, d) => (bar(c) ? 0 : cover.under(c, d)), free: g.free, near: at.near, rng }), ends = { ...grid, under: cover.under, done: c => g.pool.has(c) || lakeEnd.has(c), out: g.leaves, bar, shy: at.near, rng }; let h = RS.hideEnds({ ...ends, river: f.river, free, drop: 40 });
		// the bits of one to three tiles between two pictures, down to its original's number; the new ends go back to where a river may end, never on over the ground just cleared
		const goal = require('../biome/bodies').drawCharacter(params.seed).stubs, off = { from: 0, to: 0, tiles: h.river.size }, own = new Set([...g.pool, ...lakeEnd]); { let rim = [...g.pool].filter(c => h.river.has(c)); for (let k = 0; k < 8; k++) rim = rim.flatMap(c => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => c + b * g.W + a)).filter(u => h.river.has(u) && !own.has(u) && own.add(u)); }
		for (let k = 0; k < 2; k++) { const s = RS.noStubs({ ...grid, river: h.river, seen: c => cover.under(c, -1) < 0.7, keep: c => g.wheel.has(c) || own.has(c), goal, rng, fits: river => { const b = RS.hideEnds({ ...ends, river, free: () => false }); if (b.left > h.left) return null; h = { ...b, on: h.on, back: h.back + b.back, gone: h.gone + b.gone }; return b.river; } });
			if (!k) off.from = s.stubs[0]; off.to = s.stubs[1]; h.river = s.river; if (!s.off) break; } off.tiles -= h.river.size;
		if (off.from) console.error(`[gen] short bits of river between two pictures: ${off.from}, now ${off.to} (its original has ${goal} to 100 seen tiles), ${off.tiles} tile(s) less`);
		if (g.write(was, h.river, rng)) console.error(`[gen] the plan's rivers at their ends: ${h.on} tile(s) put on under a picture, ${h.back} taken back to one, ${h.gone} gone, ${h.left} end(s) STILL IN THE OPEN; mills given a river ${f.fed}, without ${f.dry}; ${was.size} tile(s), now ${h.river.size}, ${Date.now() - t0} ms`);
	};
	// a planned map's mines, buildings and pickups in the picture of the ground they stand on, once nothing moves any more (terrainArt.js wearGround; R68, R130). Where the ground's own picture has other tiles, scenery makes room for it or closes the tiles it leaves
	if (planRivers) {
		const { isPlainScenery } = require('../biome/artpass'), { singleTemplate } = require('../biome/decor'), Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], rng = xorshift(((params.seed || 1) ^ 0x7ea4) >>> 0), code = c => String(rows[(c / Wm) | 0][c % Wm]), at = ([x, y]) => (x >= 0 && y >= 0 && x < Wm && y < Hm ? y * Wm + x : -1);
		// (what stands on the water stays out here too: a jetsam on the line between sea and shore was stepped aside onto the land, S956)
		const wetTile = ([x, y]) => /^(wt|wa)/.test(String((tilesByLevel[levels[0].name][y] || [])[x])), here = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask && ![...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].some(wetTile)), wood = new Map(), firm = new Map(), front = new Set(), add = (m, c, o) => { if (!m.has(c)) m.set(c, new Set()); m.get(c).add(o); }, feet = (t, x, y) => blockingCells(t, x, y).map(at), seen = (t, x, y) => t.mask.flatMap((r, j) => [...String(r)].map((k, i) => (k === '0' || k === ' ' ? -1 : at([x - (String(r).length - 1 - i), y - (t.mask.length - 1 - j)])))).filter(c => c >= 0);
		for (const o of here) { const p = isPlainScenery(o); for (const c of feet(o.template, o.x, o.y)) add(p ? wood : firm, c, o); if (p) continue; const v = visitableCells(o.template, o.x, o.y); for (const c of v.map(at)) add(firm, c, o); if (/^(monster|randomMonster)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o))) continue; /* a doorstep is a building's: a pile's neighbors are no doorsteps */ for (const [x, y] of v) for (const [a, b] of allowedDirs(o.template)) front.add(at([x + a, y + b])); }
		// a pile of loot laid where a river ran before, or behind a castle's picture, steps a tile or two aside, under the same stacks' eyes (R23, R83)
		let dried = 0, veil1 = null; { const { artPix } = require('../biome/content'), { pop } = require('../biome/pictures'), veil = veil1 = new Set(); for (const o of here) if (/^(town|randomTown)$/.test(o.type)) for (const [dx, dy, rows1] of artPix(o.template)) { let n = 0; for (const v of rows1) n += pop(v); if (n >= 230) veil.add(at([o.x + dx, o.y + dy])); }
		const eyes = new Map(); for (const o of here) if (/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) add(eyes, at([x + a, y + b]), o); const own = c => [...(eyes.get(c) || [])].map(o => `${o.x},${o.y}`).sort().join(' '), free = c => c >= 0 && !firm.has(c) && !wood.has(c) && !front.has(c) && !surfaceRiver.has(c) && !/^(wt|wa|rc)/.test(code(c)) && !/^..\d+[_|+-]./.test(code(c)) && !undrawnRoad.has(c);
			for (const o of here) { if (!REMOVABLE_TYPES.has(o.type) || oneSided(o) || /^(monster|randomMonster|hero|randomHero)/.test(o.type)) continue; const f = blockingCells(o.template, o.x, o.y); if (f.length !== 1 || (!surfaceRiver.has(at(f[0])) && !veil.has(at(f[0])))) continue; const c = at(f[0]), to = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], ...(veil.has(c) ? [[2, 0], [-2, 0], [2, 1], [-2, 1], [2, -1], [-2, -1], [0, -2], [1, -2], [-1, -2], [3, 0], [-3, 0]] : [])].map(([a, b]) => [a, b, at([f[0][0] + a, f[0][1] + b])]).find(v => free(v[2]) && !veil.has(v[2]) && (/^(resource|randomResource|treasureChest|campfire)$/.test(o.type) && veil.has(c) /* a cheap pile need not stay under them */ || own(c).split(' ').every(q => !q || own(v[2]).split(' ').includes(q)))); if (!to) continue; const s = firm.get(c); if (s) { s.delete(o); if (!s.size) firm.delete(c); } o.x += to[0]; o.y += to[1]; o.instanceName = `${o.type}_${o.x}_${o.y}_d`; add(firm, to[2], o); dried++; }
			// and a stack behind a castle's picture steps out where it still watches all it watched; one of the plan's own ways stays
			const doors1 = new Set(here.filter(o => !/^(monster|randomMonster)/.test(o.type)).flatMap(o => (REMOVABLE_TYPES.has(o.type) && !oneSided(o) ? feet(o.template, o.x, o.y) : visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b])))))), ring9 = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b])));
			for (const o of here) { if (!/^(monster|randomMonster)/.test(o.type) || /_n$/.test(o.instanceName || '')) continue; const v = visitableCells(o.template, o.x, o.y)[0], c = v ? at(v) : -1; if (c < 0 || !veil.has(c)) continue; const sees = ring9(c).filter(u => doors1.has(u)); if (!sees.length) continue; const round8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]].map(([a, b]) => [a, b, at([v[0] + a, v[1] + b])]), watches = w => !veil.has(w[2]) && sees.every(u => u === w[2] || ring9(w[2]).includes(u)) && ring9(w[2]).every(u => u === c || !firm.has(u) || ![...firm.get(u)].some(q => q !== o && /^(monster|randomMonster)/.test(q.type))); let to = round8.find(w => free(w[2]) && watches(w));
				// no such tile: it changes places with a cheap pile it watches, which goes to a free tile under its eyes
				if (!to) for (const w of round8) { const l = w[2] >= 0 && !wood.has(w[2]) && firm.has(w[2]) ? [...firm.get(w[2])] : [], pile = l.length === 1 && /^(resource|randomResource|treasureChest|campfire)$/.test(l[0].type) ? l[0] : null; if (!pile || !watches(w)) continue; const f = feet(pile.template, pile.x, pile.y), near2 = [w[2]], met2 = new Set(near2); let u; if (f.length === 1) for (let h = 0; h < near2.length && near2.length < 200 && u === undefined; h++) for (const q of ring9(near2[h])) { if (q < 0 || met2.has(q) || wood.has(q) || (firm.has(q) && [...firm.get(q)].some(z => !/^(monster|randomMonster|resource|randomResource|treasureChest|campfire)/.test(z.type)))) continue; met2.add(q); near2.push(q); if (q !== c && free(q) && !veil.has(q)) { u = q; break; } } if (u === undefined) continue; pile.x += u % Wm - w[2] % Wm; pile.y += ((u / Wm) | 0) - ((w[2] / Wm) | 0); pile.instanceName = `${pile.type}_${pile.x}_${pile.y}_d`; firm.delete(w[2]); add(firm, u, pile); dried++; to = w; break; }
				if (!to) continue; const s = firm.get(c); if (s) { s.delete(o); if (!s.size) firm.delete(c); } o.x += to[0]; o.y += to[1]; o.instanceName = `${o.type}_${o.x}_${o.y}_d`; add(firm, to[2], o); dried++; } }
		const gone = new Set(), born = [], shut = c => c < 0 || wood.has(c) || firm.has(c) || /^(wt|wa|rc)/.test(code(c)), /* a pile and a stack are no walls: a way leads on past them (seed 649725909: a tile of wood shut a mine in behind a pile) */ goes1 = o => /^(monster|randomMonster)/.test(o.type) || (REMOVABLE_TYPES.has(o.type) && !oneSided(o)), walled = c => c < 0 || wood.has(c) || (firm.has(c) && [...firm.get(c)].some(o => !goes1(o))) || /^(wt|wa|rc)/.test(code(c)), close = c => { for (let t = 0; t < 6; t++) { const q = singleTemplate(code(c).slice(0, 2), rng), f = q ? blockingCells(q.tpl, 0, 0) : []; if (f.length !== 1) continue; const x = c % Wm - f[0][0], y = ((c / Wm) | 0) - f[0][1], o = { instanceName: `${q.type}_${x}_${y}_g`, l: 0, x, y, type: q.type, subtype: q.subtype, template: { animation: q.tpl.animation, editorAnimation: '', mask: q.tpl.mask } }; if (x < 0 || y < 0 || x >= Wm || y >= Hm) continue; born.push(o); add(wood, c, o); return; } };
		// the sawmill and the ore pit a start walks to without a fight stay so whatever is closed or guarded from here on (S824: one was shut in by the scenery of a border, one by a guard sent to a dwelling, seeds 649725946 and 649725915). S: tiles about to be closed, E: tiles about to come under a stack's eye
		const plainsOf = (S = null, E = null) => { const r8 = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b]))), eyes = new Set(E || []); for (const o of [...here, ...objects.filter(q => /_g$/.test(q.instanceName || ''))]) if (!gone.has(o) && /^(monster|randomMonster)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const u of r8(at([x, y]))) eyes.add(u);
			const mills = here.filter(o => o.type === 'mine' && /awmill|re ?[Pp]it/.test(o.subtype) && visitableCells(o.template, o.x, o.y).some(v => !eyes.has(at(v)))).map(o => [/awmill/.test(o.subtype) ? 0 : 1, visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b])))]);
			return (plans[0].playerStarts || []).map(p => { const t = here.find(o => /^(town|randomTown)$/.test(o.type) && Math.max(Math.abs(o.x - p.x), Math.abs(o.y - p.y)) <= 4); if (!t) return ''; const v = visitableCells(t.template, t.x, t.y)[0], ok = c => c >= 0 && !walled(c) && !eyes.has(c) && !(S && S.has(c)), q = [0, 1, -1].map(a => at([v[0] + a, v[1] + 1])).filter(ok), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of r8(q[h])) if (!met.has(u) && ok(u)) { met.add(u); q.push(u); } return [0, 1].map(n => (mills.some(([w, l]) => w === n && l.some(c => met.has(c))) ? 1 : 0)).join(''); }); }, keepsPlains = (S, E = null) => { const a = plainsOf(), b = plainsOf(S, E); return a.every((v, n) => ![...v].some((x, m) => x > b[n][m])); };
		let no = '', eyesAll = null; const reshape = (o, t, dx = 0, dy = 0, leave = null) => {
			const [vx, vy] = visitableCells(o.template, o.x, o.y)[0], [ux, uy] = visitableCells(t, o.x, o.y)[0] || []; if (ux === undefined) return false; const x = o.x + vx - ux + dx, y = o.y + vy - uy + dy, was = feet(o.template, o.x, o.y), now = feet(t, x, y), more = now.filter(c => !was.includes(c)), less = was.filter(c => !now.includes(c)), pic = seen(t, x, y), old = new Set(seen(o.template, o.x, o.y));
			if (x >= Wm || y >= Hm || (Math.min(x - t.mask[0].length, y - t.mask.length) < -1 && (t.mask[0].length > o.template.mask[0].length || t.mask.length > o.template.mask.length || x < o.x || y < o.y)) || now.includes(-1)) { no = 'edge'; return false; } if (more.some(c => (firm.has(c) && [...firm.get(c)].some(q => q !== o)) || front.has(c) || /^(wt|wa|rc)/.test(code(c)) || /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c)) || pic.some(c => !old.has(c) && firm.has(c) && [...firm.get(c)].some(q => q !== o))) { no = `${more.filter(c => firm.has(c) && [...firm.get(c)].some(q => q !== o)).length} thing(s), ${more.filter(c => front.has(c)).length} front(s), ${more.filter(c => /^..\d+[_|+-]./.test(code(c))).length} road or river, picture over ${pic.filter(c => !old.has(c) && firm.has(c) && [...firm.get(c)].some(q => q !== o)).length}`; return false; }
			// open ground that the picture takes must part nothing: the open tiles round it still meet beside it
			const take = new Set(more), bare = more.filter(c => !shut(c)); if (bare.length) { const rim = new Set(more.flatMap(c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b])))).filter(c => c >= 0 && !take.has(c) && !walled(c))), /* they may meet by a way round of up to 30 steps that no stack watches (a mine of dirt's kind stayed on sand because the way beside it is two tiles longer) */ eyes = eyesAll || (eyesAll = new Set(here.filter(q => /^(monster|randomMonster)/.test(q.type)).flatMap(q => visitableCells(q.template, q.x, q.y).flatMap(([x, y]) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([x + a, y + b]))))))), q = [...rim].slice(0, 1), met = new Map(q.map(c => [c, 0])); for (let h = 0; h < q.length && met.get(q[h]) < 30; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([q[h] % Wm + a, ((q[h] / Wm) | 0) + b]); if (u < 0 || met.has(u) || take.has(u) || walled(u) || (eyes.has(u) && !rim.has(u))) continue; met.set(u, met.get(q[h]) + 1); q.push(u); } if ([...rim].some(c => !met.has(c))) { no = 'parts the ground'; return false; } }
			for (const c of more) for (const w of [...(wood.get(c) || [])]) { gone.add(w); for (const u of feet(w.template, w.x, w.y)) { const s = wood.get(u); if (!s) continue; s.delete(w); if (!s.size) { wood.delete(u); if (u >= 0 && !take.has(u) && !firm.has(u)) close(u); } } }
			for (const c of was) { const s = firm.get(c); if (s) { s.delete(o); if (!s.size) firm.delete(c); } } o.x = x; o.y = y; for (const c of now) add(firm, c, o); for (const c of less) if (c >= 0 && !firm.has(c) && !wood.has(c) && !(leave && leave.has(c))) close(c); return true; };
		const calm9 = c => { const x = c % Wm, y = (c / Wm) | 0, l = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (a || b) { const u = at([x + a, y + b]); if (u >= 0 && !walled(u)) l.push(u); } if (l.length < 2) return false; const q = [l[0]], met = new Set([l[0], c]); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([q[h] % Wm + a, ((q[h] / Wm) | 0) + b]); if (u < 0 || met.has(u) || walled(u) || Math.max(Math.abs(u % Wm - x), Math.abs(((u / Wm) | 0) - y)) > 3) continue; met.add(u); q.push(u); } return l.every(u => met.has(u)); };
		/** Whether two pieces of ground walked without a fight are joined where the eyes of the stacks G were, once G is gone and the tiles S are shut. */
		const nine9 = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b]))), spotsOf = o => visitableCells(o.template, o.x, o.y).map(at), opensCalm = (G, S) => {
			const eye2 = new Set(here.filter(o => !gone.has(o) && !G.includes(o) && /^(monster|randomMonster)/.test(o.type)).flatMap(o => spotsOf(o).flatMap(nine9))), was9 = new Set(G.flatMap(o => spotsOf(o).flatMap(nine9))), quiet = c => c >= 0 && !walled(c) && !eye2.has(c) && !was9.has(c), lab = new Map(); let k9 = 0;
			for (const s of [...was9].filter(c => c >= 0).flatMap(nine9)) { if (!quiet(s) || lab.has(s)) continue; const w2 = [s]; lab.set(s, k9); for (let h = 0; h < w2.length; h++) for (const u of nine9(w2[h])) if (quiet(u) && !lab.has(u)) { lab.set(u, k9); w2.push(u); } k9++; }
			const free9 = new Set([...was9].filter(c => c >= 0 && !walled(c) && !eye2.has(c) && !S.has(c))), done9 = new Set(); for (const s of free9) { if (done9.has(s)) continue; const w2 = [s], ids = new Set(); done9.add(s); for (let h = 0; h < w2.length; h++) for (const u of nine9(w2[h])) { if (lab.has(u)) ids.add(lab.get(u)); else if (free9.has(u) && !done9.has(u)) { done9.add(u); w2.push(u); } } if (ids.size > 1) return true; } return false; };
		// no grove stands as a box (the lead, 2026-12-27: "Woods cut like a square block"; boxes of 3 by 3 and more whose sides are bare: 10 on the 28 originals, 28 on 16 of ours, woodedge.js): it loses two corners across from each other and grows a tile at a
		// side, where no way opens or shuts by it. The pictures are laid afterwards
		let boxes = 0; { const isW = (x, y) => { const c = at([x, y]); return c >= 0 && wood.has(c) && !firm.has(c); }, never = 0;
			const keep = c => c < 0 || front.has(c) || surfaceRiver.has(c) || undrawnRoad.has(c) || /^..\d+[_|+-]./.test(code(c)) || (planRange && planRange[c]), watched = new Set(here.filter(o => /^(monster|randomMonster)/.test(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([x + a, y + b]))))));
			for (let y = 0; y < Hm; y++) for (let x = 0; x < Wm; x++) { if (!isW(x, y) || isW(x - 1, y) || isW(x, y - 1)) continue; let w = 0; while (isW(x + w, y)) w++; if (w < 3 || w > 9) continue; let h = 0; for (;;) { let ok = true; for (let i = 0; i < w && ok; i++) ok = isW(x + i, y + h); if (!ok) break; h++; } if (h < 3 || h > 9) continue; let bare = 0; for (let i = 0; i < w; i++) bare += !isW(x + i, y - 1) + !isW(x + i, y + h); for (let j = 0; j < h; j++) bare += !isW(x - 1, y + j) + !isW(x + w, y + j); if (bare < 1.2 * (w + h)) continue;
				const flip = rng() < 0.5, cut2 = (flip ? [[0, 0], [w - 1, h - 1]] : [[w - 1, 0], [0, h - 1]]).map(([a, b]) => at([x + a, y + b])).filter(c => !keep(c) && !watched.has(c) && calm9(c)); let done = false;
				for (const c of cut2) { for (const o of [...(wood.get(c) || [])]) { gone.add(o); for (const u of feet(o.template, o.x, o.y)) { const l = wood.get(u); if (!l) continue; l.delete(o); if (!l.size) { wood.delete(u); if (u >= 0 && u !== c && !firm.has(u)) close(u); } } } done = true; }
				const side1 = [...Array(w - 2)].flatMap((_, i) => [[i + 1, -1], [i + 1, h]]).concat([...Array(h - 2)].flatMap((_, j) => [[-1, j + 1], [w, j + 1]])).map(([a, b]) => [rng(), at([x + a, y + b])]).sort((a, b) => a[0] - b[0]).map(v => v[1]).find(c => c >= 0 && !shut(c) && !keep(c) && !watched.has(c) && calm9(c) && [-1, 0, 1].every(b => [-1, 0, 1].every(a => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u < 0 || !firm.has(u); }))); if (side1 !== undefined) { close(side1); done = true; } if (done) boxes++; } if (boxes) console.error(`[gen] ${boxes} grove(s) that stood as a box made uneven`); }
		// what is still open where two grounds meet is closed beside the passages, the longest gaps first, until the map's original is reached (S824): never a road, a river, a doorstep or a tile beside a pile, and no way shuts by it
		{ const its = require('../biome/bodies').drawCharacter(params.seed).seam || [92, 4], gr = c => (/^(wt|wa|rc)/.test(code(c)) ? null : code(c).slice(0, 2)), shutS = c => wood.has(c) || (firm.has(c) && [...firm.get(c)].some(o => !goes1(o))), steps1 = (() => { const m = new Map(); for (const o of here) { if (isPlainScenery(o) || goes1(o)) continue; const l = visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b]))).filter(c => c >= 0); for (const c of l) { if (!m.has(c)) m.set(c, []); m.get(c).push(l); } } return m; })(), /* a doorstep may be closed where its building keeps two others that are open, one of them the tile a hero comes from */ lets = c => !steps1.has(c) || steps1.get(c).every(l => l.filter(u => u !== c && !walled(u)).length >= 2), /* a pile may have scenery beside it while three other tiles round it are open; a stack keeps its ground */ beside1 = (o, u, c) => !/^(monster|randomMonster)/.test(o.type) && [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => (a || b ? at([u % Wm + a, ((u / Wm) | 0) + b]) : c))).filter(v => v !== c && !shut(v)).length >= 3, may = c => !shut(c) && lets(c) && !surfaceRiver.has(c) && !undrawnRoad.has(c) && !/^..\d+[_|+-]./.test(code(c)) && calm9(c) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u < 0 || !firm.has(u) || [...firm.get(u)].every(o => !goes1(o) || beside1(o, u, c)); });
			let line1 = 0, laid = 0; const openPairs = () => { const l = []; line1 = 0; for (let c = 0; c < Wm * Hm; c++) for (const u of [c % Wm < Wm - 1 ? c + 1 : -1, c + Wm < Wm * Hm ? c + Wm : -1]) if (u >= 0 && gr(c) && gr(u) && gr(c) !== gr(u)) { line1++; if (!shutS(c) && !shutS(u)) l.push([c, u]); } return l; };
			// loot does not lie on the line: a pile there keeps the wall open (12 of 40 open pairs on seed 649725908). It steps up to three tiles into a land, under the same stacks' eyes
			const seenBy = c => here.filter(o => /^(monster|randomMonster)/.test(o.type) && visitableCells(o.template, o.x, o.y).some(([x, y]) => Math.max(Math.abs(x - c % Wm), Math.abs(y - ((c / Wm) | 0))) <= 1)), byLine = c => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u >= 0 && gr(u) && gr(u) !== gr(c); });
			/* a cheap pile that lies beside a dear one may be its wall, it stays */ const dearAt = new Set(here.filter(o => /^(randomArtifact|artifact|spellScroll|pandoraBox|prison)/.test(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).map(at))), nine = nine9, /* and it stays in sight: behind a building's picture it is hidden (R62) */ hid1 = (() => { const pics = require('../biome/pictures'), rts = pics.spriteRoots(); return pics.roadHidden({ objects: here.filter(o => !isPlainScenery(o) && !goes1(o)).map(o => ({ x: o.x, y: o.y, animation: o.template.animation })), W: Wm, H: Hm, roots: rts.length ? rts : [roots.userDir, roots.installDir].filter(Boolean), share: 0.15 }); })();
			let offLine = 0; for (const o of here) { if (!/^(resource|randomResource|treasureChest|campfire)$/.test(o.type)) continue; const f = feet(o.template, o.x, o.y), v = visitableCells(o.template, o.x, o.y); if (f.length !== 1 || v.length !== 1 || at(v[0]) !== f[0] || !gr(f[0]) || nine(f[0]).some(u => dearAt.has(u)) || ![f[0], ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => at([v[0][0] + a, v[0][1] + b]))].some(c => c >= 0 && gr(c) && byLine(c) && !(c !== f[0] && shut(c)))) continue;
				const eyes0 = seenBy(f[0]), near2 = [f[0]], met = new Set(near2), dist = new Map([[f[0], 0]]); let to = -1; for (let h = 0; h < near2.length && to < 0; h++) { const d = dist.get(near2[h]); if (d >= 3) break; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) { const u = at([near2[h] % Wm + a, ((near2[h] / Wm) | 0) + b]); if (u < 0 || met.has(u) || shut(u) || gr(u) !== gr(f[0])) continue; met.add(u); dist.set(u, d + 1); near2.push(u); if (byLine(u) || veil1.has(u) || hid1[u] || nine(u).some(q => dearAt.has(q)) || surfaceRiver.has(u) || undrawnRoad.has(u) || /^..\d+[_|+-]./.test(code(u)) || front.has(u) || (eyes0.length && !eyes0.every(s => seenBy(u).includes(s)))) continue; to = u; break; } }
				if (to < 0) continue; const s = firm.get(f[0]); if (s) { s.delete(o); if (!s.size) firm.delete(f[0]); } o.x += to % Wm - f[0] % Wm; o.y += ((to / Wm) | 0) - ((f[0] / Wm) | 0); o.instanceName = `${o.type}_${o.x}_${o.y}_d`; add(firm, to, o); offLine++; }
			for (let round = 0; round < 6; round++) { const l = openPairs(); if (!l.length) break; const tiles = new Set(l.flat()), gapOf = new Map(); let gaps = []; for (const s of tiles) { if (gapOf.has(s)) continue; const q = [s]; gapOf.set(s, gaps.length); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([q[h] % Wm + a, ((q[h] / Wm) | 0) + b]); if (u >= 0 && tiles.has(u) && !gapOf.has(u)) { gapOf.set(u, gaps.length); q.push(u); } } gaps.push(q); }
				const order = gaps.sort((a, b) => b.length - a.length); let n = 0; let open1 = l.length; for (const q of order) { const small = q.length / 2 <= its[1]; if (small && 100 * (1 - open1 / line1) >= its[0]) break; for (const c of q) { if (small && 100 * (1 - open1 / line1) >= its[0]) break; if (!may(c) || !keepsPlains(new Set([c]))) continue; close(c); if (wood.has(c)) { n++; laid++; open1 -= l.filter(p => p.includes(c) && !shutS(p[0] === c ? p[1] : p[0])).length; } } } if (!n) break; }
			// of two ways over one line close together the one without a road is spare: it is closed where a hero comes round to its other side within 45 steps and past no stack
			{ const round8of = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b]))), eye1 = new Set(here.filter(o => /^(monster|randomMonster)/.test(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([x + a, y + b])))))), can1 = c => !shut(c) && lets(c) && !surfaceRiver.has(c) && !undrawnRoad.has(c) && !/^..\d+[_|+-]./.test(code(c)) && !eye1.has(c) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u < 0 || !firm.has(u) || [...firm.get(u)].every(o => !goes1(o) || beside1(o, u, c)); }), ringOf = X => { const S = new Set(X), l = new Set(); for (const c of X) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); if (u >= 0 && !S.has(u) && !walled(u)) l.add(u); } return [...l]; },
				joins = (X, far, all = X) => { const S = new Set(all), rim1 = ringOf(X).filter(u => !S.has(u)); if (rim1.length < 2) return false; const met = new Map([[rim1[0], 0]]), w = [rim1[0]]; for (let h = 0; h < w.length; h++) { const d = met.get(w[h]); if (d >= far) break; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([w[h] % Wm + a, ((w[h] / Wm) | 0) + b]); if (u < 0 || met.has(u) || S.has(u) || walled(u) || (eye1.has(u) && !rim1.includes(u))) continue; met.set(u, d + 1); w.push(u); } } return rim1.every(u => met.has(u)); };
				for (let turn = 0; turn < 60; turn++) { const l = openPairs(); if (!l.length || 100 * (1 - l.length / line1) >= its[0]) break; const tiles = new Set(l.flat()), seen = new Set(), gaps = []; for (const s of tiles) { if (seen.has(s)) continue; const q = [s]; seen.add(s); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([q[h] % Wm + a, ((q[h] / Wm) | 0) + b]); if (u >= 0 && tiles.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } } gaps.push(q); }
					let done = false; for (const q of gaps.sort((a, b) => b.length - a.length)) { const by = new Map(); for (const c of q) { if (!by.has(gr(c))) by.set(gr(c), []); by.get(gr(c)).push(c); } for (const X of [...by.values()].sort((a, b) => a.length - b.length)) { if (X.length > 8 || !X.every(can1)) continue; if (!joins(X, 45) || !keepsPlains(new Set(X))) continue; for (const c of X) close(c); laid += X.length; done = true; break; } if (done) break; } if (!done) break; }
				// a guarded gap without a road is spare too where a hero still comes round to its other side by any way, another stack's included: its stack goes with it, where it watches nothing else
				let spare2 = 0; { const things1 = new Set(here.filter(o => !/^(monster|randomMonster)/.test(o.type) && !isPlainScenery(o)).flatMap(o => (goes1(o) ? feet(o.template, o.x, o.y) : visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => [[x, y], ...allowedDirs(o.template).map(([a, b]) => [x + a, y + b])]).map(at)))), noGo = new Set();
					// an open gap without a guard is spare as well where the way round leads past a stack, as long as every start still walks to all the sawmills, pits and towns it walked to without a fight (S850: 649725946 at 24,62)
					const gates9 = (plans[0].playerStarts || []).map(q => { const t = here.find(o => /^(town|randomTown)$/.test(o.type) && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4); return t ? visitableCells(t.template, t.x, t.y).flatMap(([x, y]) => allowedDirs(t.template).map(([a, b]) => at([x + a, y + b]))).filter(c => c >= 0) : []; }), goals9 = here.filter(o => /^(mine|town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b]))).filter(c => c >= 0));
					const walks9 = S => { const e9 = new Set(here.filter(o => !gone.has(o) && /^(monster|randomMonster)/.test(o.type)).flatMap(o => spotsOf(o).flatMap(nine9))); return gates9.map(g => { const q = g.filter(c => !walled(c) && !S.has(c)), met = new Set(q); for (let h = 0; h < q.length; h++) { if (e9.has(q[h])) continue; for (const u of nine9(q[h])) if (u >= 0 && !met.has(u) && !walled(u) && !S.has(u)) { met.add(u); q.push(u); } } return goals9.map(l => l.some(c => met.has(c)) ? 1 : 0).join(''); }).join('|'); };
					const kinds9 = here.filter(o => /^(mine|town|randomTown)$/.test(o.type)).map(o => /awmill/.test(o.subtype) ? 1 : /re ?[Pp]it/.test(o.subtype) ? 2 : 0), plain9s = S => walks9(S).split('|').map(l => [1, 2].map(k => [...l].some((v, i) => v === '1' && kinds9[i] === k) ? 1 : 0).join('')).join('|');
					// whether every start comes, stacks on the way or not and without setting foot in another start's land, to the middle, and to a town besides its own; a town its road leads to is come to by the road
					const towns9 = here.filter(o => /^(town|randomTown)$/.test(o.type)).map(o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b]))).filter(c => c >= 0)), net9 = (() => { const way9 = c => c >= 0 && (undrawnRoad.has(c) || /^..\d+[_|+-]p/.test(code(c))), m = new Map(); for (let s = 0; s < Wm * Hm; s++) { if (m.has(s) || !way9(s)) continue; const q = [s]; m.set(s, s); for (let h = 0; h < q.length; h++) for (const u of nine9(q[h])) if (way9(u) && !m.has(u)) { m.set(u, s); q.push(u); } } return m; })(), alone9 = S => { const Z9 = plans[0].zone, R9 = (plans[0].mapLay || { roles: [] }).roles; return gates9.map(g => { const own = new Set(g.map(c => Z9[c])), q = g.filter(c => !walled(c) && !S.has(c)), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of nine9(q[h])) if (u >= 0 && !met.has(u) && !walled(u) && !S.has(u) && (R9[Z9[u]] !== 'home' || own.has(Z9[u]))) { met.add(u); q.push(u); } return [...new Set(q.filter(c => R9[Z9[c]] === 'middle').map(c => Z9[c]))].sort((a, b) => a - b).join(',') + ':' + (towns9.filter(l => l.some(c => met.has(c) || (net9.has(c) && g.some(d => net9.get(d) === net9.get(c))))).length > 1 ? 1 : 0); }).join('|'); };
					for (let turn = 0; turn < 80; turn++) { const l = openPairs(); if (!l.length) break; const enough = 100 * (1 - l.length / line1) >= its[0]; /* then only what has neither road nor guard */ const tiles = new Set(l.flat()), seen = new Set(), gaps = []; for (const s of tiles) { if (seen.has(s)) continue; const q = [s]; seen.add(s); for (let h = 0; h < q.length; h++) for (const u of round8of(q[h])) if (u >= 0 && tiles.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } gaps.push(q); }
						let done = false; for (const q of gaps.sort((a, b) => b.length - a.length)) { const key = Math.min(...q); if (noGo.has(key) || q.length > 12 || q.some(c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c))) continue; noGo.add(key); const G = here.filter(o => !gone.has(o) && /^(monster|randomMonster)/.test(o.type) && q.some(c => visitableCells(o.template, o.x, o.y).some(([x, y]) => Math.max(Math.abs(x - c % Wm), Math.abs(y - ((c / Wm) | 0))) <= 1))); if (enough && G.length) continue; const stand = new Set(G.flatMap(o => visitableCells(o.template, o.x, o.y).map(at))), /* a stack that watches something beside the gap keeps its place and three open tiles round it, the gap closes beside it (the lead, 2026-12-29: "a gap with a stack in it that the original doesn't have gets closed by scenery"; six of the eight on seed 649725946) */ stays9 = [...stand].some(c => round8of(c).some(u => things1.has(u))), goes9 = stays9 ? [] : G, roomy9 = X => !stays9 || ([...stand].every(c => round8of(c).filter(u => u >= 0 && u !== c && !X.includes(u) && !walled(u)).length >= 3) && X.every(c => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u < 0 || !firm.has(u) || [...firm.get(u)].every(o => !goes1(o) || /^(monster|randomMonster)/.test(o.type) || beside1(o, u, c)); })));
							const by = new Map(); for (const c of q) { if (!by.has(gr(c))) by.set(gr(c), []); by.get(gr(c)).push(c); } for (const X of [...by.values()].sort((a, b) => a.length - b.length)) { if (!X.every(c => !wood.has(c) && (!firm.has(c) || [...firm.get(c)].every(o => goes9.includes(o))) && lets(c) && !front.has(c) && !surfaceRiver.has(c) && !/^..\d+[_|+-]./.test(code(c))) || !roomy9(X)) continue; const S = new Set(X), rim1 = [...new Set(X.flatMap(round8of))].filter(u => u >= 0 && !S.has(u) && !walled(u)); if (rim1.length < 2) continue; /* the way round goes through no start's land but those that meet here: a start had come to the middle through another's alone (R84, seed 649725908) */ const Z9 = plans[0].zone, home9 = (plans[0].mapLay || { roles: [] }).roles, here9 = new Set(rim1.map(u => Z9[u])), mayGo = u => home9[Z9[u]] !== 'home' || here9.has(Z9[u]); const round9 = may9 => { const w = [rim1[0]], met = new Set(w); for (let h = 0; h < w.length; h++) for (const u of round8of(w[h])) if (u >= 0 && !met.has(u) && !S.has(u) && !walled(u) && may9(u)) { met.add(u); w.push(u); } return rim1.every(u => met.has(u)); }; /* or through any land, where every start keeps its own way to the middle and to a town (649725946 at 24,62) */ if (!round9(mayGo) && (goes9.length || !round9(() => true) || alone9(S) !== alone9(new Set()))) continue;
								// and no two pieces of ground walked without a fight are joined where its eye was: a start would stand in another's land
								if (goes9.length ? opensCalm(goes9, S) : walks9(S) !== walks9(new Set())) {
									// an open way past a stack on the road beside it closes all the same (S824: "it has to close, and the start gets its way out by the road and its guard"), as long as every start keeps a sawmill and an ore pit it comes to without a fight
									if (goes9.length || plain9s(S) !== plain9s(new Set())) continue; }
								for (const o of goes9) { gone.add(o); for (const c of visitableCells(o.template, o.x, o.y).map(at)) { const s = firm.get(c); if (s) { s.delete(o); if (!s.size) firm.delete(c); } } } for (const c of X) if (!shut(c)) close(c); laid += X.length; spare2++; done = true; break; } if (done) break; } if (!done) break; } }
				// dear loot with a stack beside it keeps no side the stack does not watch: the steps above had left one tile open past its ring (16 places on 16 maps, R40)
				{ const eyes3 = new Set(here.filter(o => !gone.has(o) && /^(monster|randomMonster)/.test(o.type)).flatMap(o => spotsOf(o).flatMap(nine9))); let sides = 0;
					for (const o of here) { if (gone.has(o) || !/^(randomArtifact|artifact|spellScroll|pandoraBox)/.test(o.type)) continue; const around = [...new Set(spotsOf(o).flatMap(nine9))].filter(c => c >= 0 && !shut(c)); if (!around.some(c => eyes3.has(c))) continue;
						for (const c of around) { if (eyes3.has(c) || shut(c) || !lets(c) || surfaceRiver.has(c) || undrawnRoad.has(c) || /^..\d+[_|+-]./.test(code(c)) || !calm9(c) || nine9(c).some(u => u >= 0 && firm.has(u) && [...firm.get(u)].some(p => p !== o && goes1(p) && !beside1(p, u, c)))) continue; close(c); if (wood.has(c)) sides++; } }
					if (sides) console.error(`[gen] ${sides} open side(s) of guarded loot closed at the end`); }
				if (offLine || spare2) console.error(`[gen] ${offLine} pile(s) stepped off the line between two grounds, ${spare2} spare gap(s) in it closed where another way leads round`);
				// and that wall is broad enough for a mountain or a large tree: a strand one tile wide has room for bushes and stones only, and the line still looked open. The feet of the smallest of them, with up to three tiles beside the strand
				const FEET = [[[-2, -1], [-1, -1], [0, -1], [-1, 0], [0, 0]], [[-2, -1], [-1, -1], [0, -1], [-2, 0], [-1, 0]], [[-2, -1], [-1, -1], [-1, 0], [0, 0]], [[-1, -1], [0, -1], [-2, 0], [-1, 0]]], on1 = c => c >= 0 && wood.has(c) && !firm.has(c), stands1 = c => FEET.flatMap(f => f.map(([a, b]) => f.map(([i, j]) => at([c % Wm + i - a, ((c / Wm) | 0) + j - b])))), /* (a wall may stand beside a stack that keeps three open tiles round it; of 103 strands without room for a mountain 55 failed at a stack's eye alone) */ stackAt9 = new Set(here.filter(o => !gone.has(o) && /^(monster|randomMonster)/.test(o.type)).flatMap(o => visitableCells(o.template, o.x, o.y).map(at))), room9 = X => { const S9 = new Set(X), near9 = new Set(X.flatMap(round8of).filter(u => stackAt9.has(u))); return [...near9].every(s => round8of(s).filter(u => u >= 0 && u !== s && !S9.has(u) && !walled(u)).length >= 3); }, can3 = c => !shut(c) && lets(c) && !surfaceRiver.has(c) && !undrawnRoad.has(c) && !/^..\d+[_|+-]./.test(code(c)) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { const u = at([c % Wm + a, ((c / Wm) | 0) + b]); return u < 0 || !firm.has(u) || [...firm.get(u)].every(o => !goes1(o) || /^(monster|randomMonster)/.test(o.type) || beside1(o, u, c)); }), clear2 = X => room9(X) && X.every(c => can3(c) && (!steps1.has(c) || steps1.get(c).every(l => l.filter(u => !X.includes(u) && !walled(u)).length >= 2)));
				// tiles on both sides of a wall part nothing that was not parted by it: each side is asked by itself (35 of the 50 strands without room on seed 649725914 failed at that alone), and a nook with one way in may fill
				const sides2 = X => { const left9 = new Set(X), l = []; for (const s of X) { if (!left9.has(s)) continue; left9.delete(s); const q = [s]; for (let h = 0; h < q.length; h++) for (const u of round8of(q[h])) if (left9.has(u)) { left9.delete(u); q.push(u); } l.push(q); } return l; }, partsNone = X => sides2(X).every(P => ringOf(P).filter(u => !X.includes(u)).length < 2 || joins(P, 30, X));
				// a passage of a road that runs slantwise along the line stands open three tiles and more in a row (649725946 at 66,60): what is no road beside it is closed
				{ const l = openPairs(), way9 = c => undrawnRoad.has(c) || /^..\d+[_|+-]p/.test(code(c)), deg = new Map(); for (const [c, u] of l) if (way9(c) !== way9(u)) { const q = way9(c) ? u : c; deg.set(q, (deg.get(q) || 0) + 1); } let slim = 0;
					for (const [c] of [...deg].sort((a, b) => b[1] - a[1] || a[0] - b[0])) { const near9 = openPairs().filter(p => p.some(q => Math.max(Math.abs(q % Wm - c % Wm), Math.abs(((q / Wm) | 0) - ((c / Wm) | 0))) <= 1)); /* a stack at the road needs the road's own two tiles open and no third */ const byRoad9 = round8of(c).every(s => s < 0 || !stackAt9.has(s) || (round8of(s).some(way9) && round8of(s).filter(u => u >= 0 && u !== s && u !== c && !walled(u)).length >= 2)); if (near9.length < 3 || !byRoad9 || !can3(c) || (steps1.has(c) && !steps1.get(c).every(l => l.filter(u => u !== c && !walled(u)).length >= 2)) || !calm9(c) || !keepsPlains(new Set([c]))) continue; close(c); if (wood.has(c)) slim++; }
					if (slim) console.error(`[gen] ${slim} tile(s) beside a road closed where its passage ran along the line`); }
				let broad = 0, wide = 0, left = 0; for (let c = 0; c < Wm * Hm; c++) for (const u of [c % Wm < Wm - 1 ? c + 1 : -1, c + Wm < Wm * Hm ? c + Wm : -1]) { if (u < 0 || !gr(c) || !gr(u) || gr(c) === gr(u)) continue; const own2 = [c, u].filter(on1), byHouse = !own2.length && (shutS(c) || shutS(u)); /* closed by a building alone (an ore pit on the line) it still reads as open: a mountain stands beside it where there is room */ if (byHouse) own2.push(...[c, u].filter(q => !shut(q))); if (!own2.length) continue; const ways = own2.flatMap(stands1).filter(f => !f.includes(-1)); if (ways.some(f => f.every(on1))) continue;
					const hit = ways.map(f => f.filter(q => !on1(q))).filter(X => X.length <= (byHouse ? 5 : 3)).map(X => [X.length + rng(), X]).sort((a, b) => a[0] - b[0]).find(([, X]) => clear2(X) && partsNone(X)); if (!hit) { left++; continue; } for (const q of hit[1]) { close(q); if (planRange) planRange[q] = 1; } broad++; wide += hit[1].length; }
				if (broad || left) console.error(`[gen] the walls where two grounds meet made broad enough for a mountain at ${broad} place(s), ${wide} tile(s), no room at ${left}`); }
			const l = openPairs(); console.error(`[gen] where two grounds meet: ${line1} tiles of border, ${(100 * (1 - l.length / Math.max(1, line1))).toFixed(0)} percent closed (its original ${its[0]}), ${laid} tile(s) of scenery laid at the end`); }
		// two buildings that stand wall to wall (R124, S608): the lesser steps up to three tiles aside, with its door on the same ground, under the same stacks' eyes and at a road where it had one
		let aside = 0, stepAside = null; { const big = /^(town|randomTown|mine|abandonedMine|monolith|subterraneanGate|creatureGenerator|randomDwelling|waterWheel|border|quest|garrison|keymaster|prison|dragonUtopia)/, isB = o => !/^(monster|randomMonster|hero|randomHero|event|grail)/.test(o.type) && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && visitableCells(o.template, o.x, o.y).length > 0, all = here.filter(isB), body = (o, a = 0, b = 0, t = o.template) => [...blockingCells(t, o.x + a, o.y + b), ...visitableCells(t, o.x + a, o.y + b)], close1 = (p, q) => p.some(([x, y]) => q.some(([u, v]) => Math.max(Math.abs(x - u), Math.abs(y - v)) <= 1)), eyes = new Map(); for (const o of here) if (/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) add(eyes, at([x + a, y + b]), o);
			const roadAt = c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c), doorOf = (o, a, b, t = o.template) => visitableCells(t, o.x + a, o.y + b).flatMap(([x, y]) => allowedDirs(t).map(([i, j]) => at([x + i, y + j]))).filter(c => c >= 0 && !(firm.has(c) && [...firm.get(c)].some(q => q !== o)) && !wood.has(c) && !/^(wt|wa|rc)/.test(code(c)));
			/* the fronts of all buildings but one */ const refront = but => { front.clear(); for (const o of all) if (o !== but) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const [i, j] of allowedDirs(o.template)) front.add(at([x + i, y + j])); };
			// building p in the picture t steps up to `far` tiles aside, its door on the same ground, under the same stacks' eyes and at a road where it had one
			const round8of = c => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => at([c % Wm + a, ((c / Wm) | 0) + b]))); stepAside = (p, t, far) => {
				const was = doorOf(p, 0, 0), ground = new Set(was), l = [...was]; for (let h = 0; h < l.length && l.length < 400; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = at([l[h] % Wm + a, ((l[h] / Wm) | 0) + b]); if (u >= 0 && !ground.has(u) && !shut(u)) { ground.add(u); l.push(u); } }
				const roomy1 = (o, from, now) => { const own = new Set(now.map(at)), q = from.filter(c => !own.has(c)), met = new Set(q); for (let h = 0; h < q.length && q.length < 60; h++) for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) { const n = at([q[h] % Wm + u, ((q[h] / Wm) | 0) + v]); if (n < 0 || met.has(n) || own.has(n) || wood.has(n) || /^(wt|wa|rc)/.test(code(n)) || (firm.has(n) && [...firm.get(n)].some(w => isB(w) || w === o))) continue; met.add(n); q.push(n); } return q.length >= 60; };   // and from its new door a hero comes away
				const saw = new Set(was.flatMap(c => [...(eyes.get(c) || [])])), road = was.some(roadAt), kept = was.length > 0 && was.every(c => eyes.has(c)), [vx, vy] = visitableCells(p.template, 0, 0)[0], [ux, uy] = visitableCells(t, 0, 0)[0] || [vx, vy], beside0 = new Set(t === p.template ? [] : all.filter(o => o !== p && Math.abs(o.x - p.x) < 14 && Math.abs(o.y - p.y) < 14 && close1(body(p), body(o)))), steps = []; for (let b = -far; b <= far; b++) for (let a = -far; a <= far; a++) if (a || b || t !== p.template) steps.push([Math.abs(a) + Math.abs(b), a, b]);
				for (const [, i0, j0] of steps.sort((u, v) => u[0] - v[0])) { const a = i0 + vx - ux, b = j0 + vy - uy, now = body(p, a, b, t); if (t !== p.template && code(at([p.x + vx, p.y + vy])).slice(0, 2) !== code(at([p.x + vx + i0, p.y + vy + j0])).slice(0, 2)) continue; if (all.some(o => o !== p && !beside0.has(o) && Math.abs(o.x - p.x) < 14 && Math.abs(o.y - p.y) < 14 && close1(now, body(o)))) continue; const own2 = new Set(now.map(at)), d = doorOf(p, a, b, t).filter(c => !own2.has(c)), old0 = new Set(body(p).map(at)), up = visitableCells(t, p.x + a, p.y + b).flatMap(([x, y]) => allowedDirs(t).map(([i, j]) => [i, j, at([x + i, y + j])])); const open2 = new Set(up.map(v => v[2]).filter(u => old0.has(u) && !own2.has(u))), seal = []; if (kept) { if (up.some(v => !eyes.has(v[2]) && firm.has(v[2]) && [...firm.get(v[2])].every(o => o !== p && goes1(o)))) continue; /* a pile beside the door out of the guard's sight is a way in */ for (const c of [...open2]) if (!eyes.has(c)) open2.delete(c); for (const c of d) if (!eyes.has(c) && !old0.has(c)) seal.push(c); if (seal.some(c => roadAt(c) || surfaceRiver.has(c) || !calm9(c)) || !up.some(v => !v[0] !== !v[1] && eyes.has(v[2]) && (d.includes(v[2]) || open2.has(v[2])))) continue; } /* a mine with no way past its guard keeps it so: what the guard does not see before the new door is closed (R43) */ if ([...open2].some(c => [-1, 0, 1].some(j => [-1, 0, 1].some(i => { const u = at([c % Wm + i, ((c / Wm) | 0) + j]); return u >= 0 && !own2.has(u) && !old0.has(u) && !walled(u) && !ground.has(u) && !(firm.has(u) && [...firm.get(u)].every(goes1)); }))) /* of its own old tiles those before its new door stay open, where they lead to the same ground alone; the others are closed behind it */ || !up.some(v => !v[0] !== !v[1] && ((ground.has(v[2]) && d.includes(v[2])) || (open2.has(v[2]) && round8of(v[2]).some(u => ground.has(u) && !own2.has(u))))) /* or on one of its own old tiles that opens onto that ground: a university whose door a castle's towers had shut to one corner */ || ![...d, ...open2].some(c => ground.has(c) || open2.has(c)) || !roomy1(p, d, now) || (road && !d.some(roadAt)) || ![...saw].every(m => d.some(c => (eyes.get(c) || new Set()).has(m)))) continue; refront(p); if (seal.every(c => !front.has(c)) && reshape(p, t, i0, j0, open2)) { for (const c of seal) if (!shut(c)) close(c); if (i0 || j0) p.instanceName = `${p.type}_${p.x}_${p.y}_a`; p.template = t === p.template ? t : { ...p.template, mask: t.mask, animation: t.animation, ...(t.visitableFrom ? { visitableFrom: t.visitableFrom } : {}) }; refront(null); return true; } refront(null); }
				return false; };
			for (const p of all) for (const q of all) { if (p === q || Math.abs(p.x - q.x) > 9 || Math.abs(p.y - q.y) > 9 || !close1(body(p), body(q)) || (big.test(p.type) && !(/^(mine|waterWheel)$/.test(p.type) && /^(town|randomTown)$/.test(q.type))) /* a mine or a mill steps away from a town, a town from nothing; the mill gets its river anew (riverEndsLate) */ || (!big.test(q.type) && feet(p.template, p.x, p.y).length > feet(q.template, q.x, q.y).length)) continue; if (stepAside(p, p.template, 3)) aside++; } }
		const whyNot = new Map(), r = require('../biome/terrainArt').wearGround({ objects: here.filter(o => !isPlainScenery(o)), groundAt: o => { const c = at(visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]); return c < 0 ? null : code(c).slice(0, 2); }, mineArt: (k, g) => { try { return require('../biome/economy').mineTemplate(k, g, false, true); } catch (e) { return null; } }, rng, reshape: (o, t) => reshape(o, t) || (whyNot.set(o, no), /^(mine|abandonedMine)$/.test(o.type) && stepAside(o, t, 3)),
			enters: (o, t) => { const [vx, vy] = visitableCells(o.template, o.x, o.y)[0] || [], own = new Set(feet(o.template, o.x, o.y)), open = u => u >= 0 && !own.has(u) && !walled(u), round9 = a => allowedDirs(a).some(([i, j]) => open(at([vx + i, vy + j]))); return vx === undefined || round9(t) || !round9(o.template); } });
		// what has a guard is not entered past it, and a dwelling of level 4 and more has one (S055, R69, R40, R43): an idle stack near by comes to its door, one that watches nothing and holds no two grounds apart; and the tiles of the door it does not see are closed where no way shuts by it
		let sealed = 0, sent = 0; { const added = [], isM = o => /^(monster|randomMonster)/.test(o.type), alive = () => here.filter(o => !gone.has(o) && isM(o) && !/^(monster|randomMonster).*_n$/.test(o.instanceName || '')), all = () => [...here, ...added].filter(o => !gone.has(o) && isM(o)), eyes3 = () => new Set(all().flatMap(o => spotsOf(o).flatMap(nine9))), doors3 = o => (goes1(o) ? spotsOf(o).flatMap(nine9) : visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at([x + a, y + b])))).filter(c => c >= 0), far3 = (a, b) => Math.max(Math.abs(a % Wm - b % Wm), Math.abs(((a / Wm) | 0) - ((b / Wm) | 0)));
			const strong = o => /^creatureGenerator/.test(o.type) && ((dwellingLevels.get(`${o.type}|${o.subtype}`) || 0) >= 4 || /^creatureGenerator4/.test(o.type)) /* the golem factory and the conflux, whose levels are several */, dear = o => /^(randomArtifact\w*|artifact|pandoraBox|spellScroll)$/.test(o.type) || (o.type === 'mine' && /gold/i.test(o.subtype)), houses3 = here.filter(o => !gone.has(o) && !isPlainScenery(o) && !goes1(o)).map(o => doors3(o)).filter(l => l.length), by3 = new Map(); for (const l of houses3) for (const c of l) { if (!by3.has(c)) by3.set(c, []); by3.get(c).push(l); }
			const things3 = new Map(); for (const o of here) if (!gone.has(o) && !isM(o) && !isPlainScenery(o)) for (const c of goes1(o) ? spotsOf(o) : [...spotsOf(o), ...doors3(o)]) { if (!things3.has(c)) things3.set(c, new Set()); things3.get(c).add(o); } const serves = (s, but) => nine9(spotsOf(s)[0]).some(u => things3.has(u) && [...things3.get(u)].some(o => o !== but)); let eye3 = eyes3();
			for (const o of here) { if (gone.has(o) || !(strong(o) || dear(o))) continue; const own3 = new Set([...feet(o.template, o.x, o.y), ...spotsOf(o)]), F = [...new Set(doors3(o))].filter(c => !own3.has(c) && !walled(c)); if (!F.length) continue;
				const [vx, vy] = visitableCells(o.template, o.x, o.y)[0], below = at([vx, vy + 1]); /* (a stack behind the building sees its sides and not its door) */ if (!F.some(c => eye3.has(c)) || (strong(o) && F.includes(below) && !eye3.has(below))) { if (!strong(o)) continue; const t = [[0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0]].map(([a, b]) => at([vx + a, vy + b])).find(c => c >= 0 && F.includes(c) && !firm.has(c) && !surfaceRiver.has(c)); if (t === undefined || !keepsPlains(null, nine9(t))) continue; if (alive().some(s => serves(s, o) && spotsOf(s).some(c => far3(c, t) <= 1))) continue;
					const idle = alive().map(s => [far3(spotsOf(s)[0], t), s]).filter(([d, s]) => d <= 16 && !serves(s, o)).sort((p, q) => p[0] - q[0]).find(([, s]) => !opensCalm([s], new Set())), beside9 = all().filter(s => spotsOf(s).some(c => far3(c, t) <= 1)); if (beside9.some(s => !idle || s !== idle[1])) continue; /* two stacks do not stand side by side (R44) */ if (!idle) { /* every stack near by has its own post: one more, of the dwelling's level as the map has them */ const lv = Math.min(7, dwellingLevels.get(`${o.type}|${o.subtype}`) || 4), like = [0, 1, -1, 2, -2, 3, -3].map(d => here.find(q => !gone.has(q) && q.type === `randomMonsterLevel${lv + d}`)).find(Boolean); if (!like) continue; const [ux, uy] = visitableCells(like.template, 0, 0)[0] || [0, 0], n = { ...like, x: t % Wm - ux, y: ((t / Wm) | 0) - uy, options: JSON.parse(JSON.stringify(like.options || {})) }; delete n._joinGuard; delete n.guardCreature; n.instanceName = `${n.type}_${n.x}_${n.y}_g`; objects.push(n); added.push(n); add(firm, t, n); eye3 = new Set([...eye3, ...nine9(t)]); sent++; } else { const s = idle[1], c0 = spotsOf(s)[0]; for (const c of spotsOf(s)) { const l = firm.get(c); if (l) { l.delete(s); if (!l.size) firm.delete(c); } } s.x += t % Wm - c0 % Wm; s.y += ((t / Wm) | 0) - ((c0 / Wm) | 0); s.instanceName = `${s.type}_${s.x}_${s.y}_g`; add(firm, t, s); sent++; eye3 = eyes3(); } }
				for (const c of F) { if (eye3.has(c) || shut(c) || surfaceRiver.has(c) || undrawnRoad.has(c) || /^..\d+[_|+-]./.test(code(c)) || !calm9(c) || !(by3.get(c) || []).every(l => l.filter(u => u !== c && !walled(u)).length >= (own3.size && l.some(u => eye3.has(u)) ? 1 : 2))) continue; close(c); if (wood.has(c)) sealed++; } } }
		// no prison of 90,000 experience in a start's own land (R55): it changes its prisoner with a lesser one elsewhere, or takes a lesser one
		{ const Z9 = plans[0].zone, roles9 = (plans[0].mapLay || { roles: [] }).roles, exp = o => (o.options && o.options.experience) || 0, prisons = here.filter(o => !gone.has(o) && o.type === 'prison'), atHome = o => roles9[Z9[spotsOf(o)[0]]] === 'home' && Z9[spotsOf(o)[0]] < (plans[0].playerStarts || []).length; for (const o of prisons) { if (exp(o) < 90000 || !atHome(o)) continue; const q = prisons.find(p => p !== o && !atHome(p) && exp(p) < 90000); if (q) [o.options, q.options] = [q.options, o.options]; else o.options = { ...o.options, experience: 15000 }; } }
		// what stands on ground it has no picture for is another thing with the same feet (R130, S850: a corpse on dirt, a tree of knowledge on snow), of the kinds the map has
		let changed = 0; { const { suits, wearGround } = require('../biome/terrainArt'), g9 = o => { const c = spotsOf(o)[0]; return c >= 0 ? code(c).slice(0, 2) : null; }, sole = o => o.template.mask.map(String).map(r => r.replace(/V/g, '0')).join('|').replace(/^(0+[|])+/, ''), RARE = /^(town|randomTown|mine|abandonedMine|monolith|subterraneanGate|seerHut|quest|border|keymaster|obelisk|prison|creature|randomDwelling|dragonUtopia|crypt|waterWheel|windmill|garrison|hero|randomHero|grail|event)/, plain9 = o => !gone.has(o) && !isPlainScenery(o) && !/^(monster|randomMonster)/.test(o.type) && !goes1(o) && !RARE.test(o.type) && spotsOf(o).length === 1;
			for (const o of here) { if (!plain9(o) || suits(o.type, o.subtype, g9(o))) continue; const dirs = allowedDirs(o.template).map(String), can = here.filter(q => q !== o && plain9(q) && q.type !== o.type && suits(q.type, q.subtype, g9(o)) && sole(q) === sole(o) && q.template.mask.length <= o.template.mask.length && String(q.template.mask[0]).length <= String(o.template.mask[0]).length && dirs.every(d => allowedDirs(q.template).map(String).includes(d))); if (!can.length) continue;
				const q = can[(rng() * can.length) | 0]; for (const k of ['type', 'subtype', 'template', 'options', 'mod']) { if (q[k] === undefined) delete o[k]; else o[k] = typeof q[k] === 'object' ? JSON.parse(JSON.stringify(q[k])) : q[k]; } o.instanceName = `${o.type}_${o.x}_${o.y}_w`; wearGround({ objects: [o], groundAt: g9, mineArt: () => null, rng }); changed++; } }
		if (changed) console.error(`[gen] ${changed} building(s) without a picture for their ground made another kind`);
		if (sent || sealed) console.error(`[gen] guards: ${sent} stack(s) at a dwelling that had none before its door, ${sealed} tile(s) beside a guard's sight closed`);
		if (aside) console.error(`[gen] ${aside} building(s) stepped aside from the wall of another`);
		if (gone.size || born.length) { const keepO = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keepO) objects.push(o); for (const o of born) if (!gone.has(o)) objects.push(o); }
		if (dried) console.error(`[gen] ${dried} pile(s) of loot and stack(s) stepped out of a river or from behind a castle`);
		if (r.put || r.left.length) console.error(`[gen] the plan's pictures by the ground: ${r.put} mine(s), building(s) and pickup(s) in the picture of the ground they stand on, ${r.left.length} with none that fits${r.left.length ? ` (${r.left.filter(o => whyNot.has(o)).slice(0, 6).map(o => `${o.type} ${o.x},${o.y}: ${whyNot.get(o)}`).join('; ')})` : ''}; ${gone.size} piece(s) of scenery made room, ${born.length} close(s) what was left`);
	}
	// Classic's scenery laid as hand-made maps lay it, on exactly the tiles it blocks already (S480, biome/artpass.js), after every pass that places or moves something, so nothing else on the
	// map changes. The surface only.
	// And on a template whose settings name its original's scenery (`scenery`: each ground's shares of the kinds, and how many pictures lie on a tile; S730), with the base game's own pieces, as that map has them.
	const ownArt = zonePlan && zonePlan.templateSettings && zonePlan.templateSettings.scenery;
	if ((!params.template || ownArt) && levels[0] && tilesByLevel[levels[0].name]) {
		const { layArt, drawStyle, makersStyle, styleOf, isPlainScenery, kindOf, kindFor } = require('../biome/artpass'), { artPix } = require('../biome/content'), { templateSets, hasPieces } = require('../biome/templatepieces');
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0] || {}, wet = pl.p && pl.p.water, t0 = Date.now();
		// one stream of its own, mixed well: neighbouring seeds draw apart
		let as = (Math.imul((Number(params.seed) || 1) ^ 0x480a7, 0x9e3779b1) >>> 0) || 1;
		const rng = () => { as = (as + 0x6D2B79F5) >>> 0; let t = as; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		const code = c => rows[(c / Wm) | 0][c % Wm], dry = new Map(), isDry = s => { if (!dry.has(s)) { const t = assetIndex.terrains.get(s); dry.set(s, !/^(wt|wa|rc)/.test(s) && !(t && t.type && [].concat(t.type).some(q => /WATER|ROCK/i.test(q)))); } return dry.get(s); };
		const character = mapPlan ? require('../biome/bodies').drawCharacter(params.seed) : null, style = ownArt ? styleOf(ownArt) : mapPlan ? makersStyle(rng, character) : drawStyle(rng, Number(params.artFeel) || 0);   // a planned map is laid as the originals are: by Nostalgia's rows with their ponds taken out trees were 63 percent of its scenery and plants 1, the originals' 47 and 8 (S752)
		// a planned map's rivers are seen as the originals' are, not in short pieces between the woods
		let bare = null; if (mapPlan && surfaceRiver.size) { const wood = new Uint8Array(Wm * Hm), firm = new Uint8Array(Wm * Hm), Z = pl.zone, set = (g, x, y) => { if (x >= 0 && y >= 0 && x < Wm && y < Hm) g[y * Wm + x] = 1; };
			for (const o of objects) { if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; if (/^(monster|randomMonster)/.test(o.type)) { const [vx, vy] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) set(firm, vx + a, vy + b); } else if (!REMOVABLE_TYPES.has(o.type) || /^(borderGuard|borderGate|questGuard)$/.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) set(isPlainScenery(o) ? wood : firm, x, y); }
			const river = new Set(surfaceRiver.keys()), rim = c => { const x = c % Wm, y = (c / Wm) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && Z[(y + b) * Wm + x + a] !== Z[c]) return true; return false; }, under = c => !!wood[c] && !firm[c], hid = [...river].filter(under).length;
			bare = require('../biome/riverends').showRivers({ W: Wm, H: Hm, river, under, calm: c => !wood[c] && !firm[c] && isDry(code(c).slice(0, 2)) && !(wet && wet[c]), keep: c => !!(planRange && planRange[c]) || rim(c), goal: planLakes ? 0.2 : 0.18 + 0.3 * rng(), most: planLakes ? 14 : 4 /* the one long river of a lake is seen, not in bits between the woods; what is bared joins no two pieces of ground */, rng });
			console.error(`[gen] the plan's rivers under scenery: ${hid} of ${river.size} tile(s), ${bare.size} bared`); }
		// how little of its woods the template's original has in solid boxes and how small its ranges are (`woods.hedge`, counted on 72 by 72; `woods.lump`; biome/woodlimits.js)
		const goal = ownArt && ownSet.woods, limits = goal && goal.hedge !== undefined ? require('../biome/woodlimits').woodLimits({ W: Wm, H: Hm, hedge: goal.hedge * Wm * Hm / 5184, lump: goal.lump }) : null;
		const r = layArt({ W: Wm, H: Hm, objects: objects.filter(o => (o.l || 0) === 0), creek: bare, style, rng, setsOf: ownArt && hasPieces(params.template) ? templateSets(params.template, setsOrPieces, { kindOf, kindFor }) : setsOrPieces, pixels: artPix, limits,
			ground: c => { const s = code(c).slice(0, 2); return isDry(s) && !(wet && wet[c]) ? s : null; },
			line: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), river: c => surfaceRiver.has(c), range: planRange ? c => !!planRange[c] : null, yard: (mapPlan && mapPlan.yardAt) || null, groups: mapPlan ? { plant: [22, 12, 16, 13, 9, 28], rock: [43, 21, 17, 12, 5, 2], lake: [37, 17, 19, 8, 9, 10], hill: [26, 16, 20, 18, 10, 10] } : null, makers: character || false,
			isScenery: isPlainScenery,
			// one field (S728): wider stands, mountains of 38 tiles at the median (22 with Classic's own; the originals of the type 42), woods of 20 (14); read on 12 maps over even draws
			...(ownArt ? { deal: null } : params.biomes && params.biomes.openGround && params.biomes.openGround.field ? { deal: { gap: 9, luck: 3, slow: 0.6, skirt: 0 } } : {}),
			blocks: o => blockingCells(o.template, o.x, o.y), visits: o => visitableCells(o.template, o.x, o.y),
			entry: (type, x, y, tpl, subtype) => ({ instanceName: `${type}_${x}_${y}_0`, l: 0, x, y, type, subtype, template: { animation: tpl.animation, editorAnimation: '', mask: tpl.mask } }) });
		const below = objects.filter(o => (o.l || 0) !== 0); objects.length = 0; objects.push(...r.objects, ...below);
		// two pieces may share a foot tile, and a name used twice stops the game from loading the map
		const names = new Set(); for (const o of objects) { let name = o.instanceName, k = 1; while (names.has(name)) name = `${o.instanceName}_${k++}`; names.add(name); o.instanceName = name; }
		riverEndsLate(artPix);
		// a mod whose scenery only this pass has laid is declared too
		if (useMods) for (const o of r.objects) { const m = o.template && terrainDecorMods.get(o.template.animation); if (m && !usedMods.has(m)) { usedMods.add(m); const mod = ordered.find(q => q.__id === m); if (mod) declaredMods.push(mod); } }
		// holes in the ground, flat pictures that block nothing (S752): on 69 of 100 originals, 0 / 1 / 3 / 6 / 10 to a map, each ground with its own. Never on the grail's tile or beside it: what has a hole cannot be dug up
		if (mapPlan) {
			const HOLE = { gr: 'avlholg0', dt: 'avlhold0', rg: 'avlholr0', sn: 'avlhlsn0', sa: 'avlhlds0', sw: 'avlhols0', lv: 'avlholl0' }, few = [0, 0, 0, 1, 1, 2, 3, 3, 4, 6, 8, 10], busy = new Uint8Array(Wm * Hm), free = []; let land = 0, laid = 0;
			const mark = (x, y, r) => { for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm) busy[(y + b) * Wm + x + a] = 1; };
			for (const o of objects) { if ((o.l || 0) !== 0) continue; if (o.type === 'grail') mark(o.x, o.y, 1); if (o.template && o.template.mask) o.template.mask.forEach((r, i) => [...String(r)].forEach((k, j) => { if (k !== '0') mark(o.x - (r.length - 1 - j), o.y - (o.template.mask.length - 1 - i), 0); })); }
			for (let c = 0; c < Wm * Hm; c++) { const s = code(c); if (!isDry(s.slice(0, 2)) || (wet && wet[c])) continue; land++; if (!busy[c] && HOLE[s.slice(0, 2)] && !/^..\d+[_|+-]./.test(s) && !undrawnRoad.has(c)) free.push(c); }
			for (let n = Math.round(few[(rng() * few.length) | 0] * land / 5184); n > 0 && free.length; n--) { const c = free.splice((rng() * free.length) | 0, 1)[0], x = c % Wm, y = (c / Wm) | 0; objects.push({ instanceName: `hole_${x}_${y}_h`, l: 0, x, y, type: 'hole', subtype: 'object', template: { animation: HOLE[code(c).slice(0, 2)], editorAnimation: '', mask: ['V'] } }); laid++; }
			if (laid) console.error(`[gen] holes in the ground: ${laid}`);
		}
		drawPriorities();
		console.error(`[gen] scenery laid as${style.from} lay it, ${(100 * style.wooded).toFixed(0)} in 100 from bare to wooded, pictures on a tree or mountain tile ${r.stats.layers.toFixed(2)} (drawn ${style.layers}): ${r.stats.before} -> ${r.stats.after} piece(s) on ${r.stats.tiles} tiles, ${r.stats.packed} of them over others, ${r.stats.kept} tile(s) with their old piece,${r.stats.seam ? ` ${r.stats.seam} laid first where two grounds meet, ${r.stats.seamLow} of them small,` : ''} ${r.stats.riverEnds} mountain(s) and lake(s) left at river ends,${r.stats.endsLaid === undefined ? '' : ` ${r.stats.endsLaid} laid there, ${r.stats.endsBare} end(s) without,`} ${Date.now() - t0} ms`);
	}
	{ const said = require('../biome/content').artMissing(); if (said) console.error(`[gen] ${said}`); }
	// a planned map's stacks as strong and as well placed as on its original (biome/stacksown.js, S881, S824): nothing but stacks changes here, and what the player's own monster sliders ask comes on top (S358)
	if (mapPlan && Number((params.biomes || {}).guardTreasure) !== 0 && Number((params.biomes || {}).guardDensity) !== 0) {
		const Wm = params.mapW, Hm = params.mapH, rows = tilesByLevel[levels[0].name], pl = plans[0], wet = pl.p && pl.p.water, code = c => String(rows[(c / Wm) | 0][c % Wm]), dry = c => !/^(wt|wa|rc)/.test(code(c)) && !(wet && wet[c]), asked = (params.biomes || {}).ownSliders || {}, its = require('../biome/bodies').drawCharacter(params.seed), rng = xorshift(((params.seed || 1) ^ 0x57ac) >>> 0); for (let k = 0; k < 6; k++) rng();
		const G = require('../biome/guardCreatures'), all = G.guardPool(registry), zgp = require('../biome/content').zoneGuardPool, S = G.swapper(objects, { registry, h3, useMods: guardMods, W: Wm, H: Hm, figure, poolAt: o => { const meta = pl.zone && pl.zoneMeta && pl.zoneMeta[pl.zone[o.y * Wm + o.x]]; return meta && meta.spec ? zgp(all, meta.spec) : all; } }), LV = G.levelStrengths(), scale = Number.isFinite(asked.stackScale) ? asked.stackScale : 1;
		let land = 0; for (let c = 0; c < Wm * Hm; c++) if (dry(c)) land++; const gates = (pl.playerStarts || []).map(q => objects.find(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.template && Math.max(Math.abs(o.x - q.x), Math.abs(o.y - q.y)) <= 4)).filter(Boolean).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean), stay = ['guardDensity', 'guardShare', 'guardTreasure'].some(k => Number.isFinite(asked[k]));
		const n = objects.filter(o => (o.l || 0) === 0 && /^(monster|randomMonster)/.test(o.type)).length, setLevel = (o, l) => { if (o.type === 'monster') { const r = S.toLevel(o, l, scale, rng); if (r) for (const m of r.mods) usedMods.add(m); return; } const s = LV.get(l); o.type = `randomMonsterLevel${l}`; delete o.guardCreature; o.options = { ...(o.options || {}), amount: Math.max(1, Math.round(s.perStack / s.perCreature * scale * (0.85 + 0.3 * rng()))) }; };
		const part = new Int32Array(Wm * Hm).fill(-1); { let k = 0; for (let s = 0; s < Wm * Hm; s++) { if (part[s] >= 0 || !dry(s)) continue; const g = code(s).slice(0, 2), q = [s]; part[s] = k; for (let h = 0; h < q.length; h++) for (const u of [q[h] % Wm ? q[h] - 1 : -1, q[h] % Wm < Wm - 1 ? q[h] + 1 : -1, q[h] - Wm, q[h] + Wm]) if (u >= 0 && u < Wm * Hm && part[u] < 0 && dry(u) && code(u).slice(0, 2) === g) { part[u] = k; q.push(u); } k++; } }
		const r = require('../biome/stacksown').ownStacks({ W: Wm, H: Hm, objects, gates, dry, piece: c => part[c], road: c => /^..\d+[_|+-]p/.test(code(c)) || undrawnRoad.has(c), levels: its.levels, gate: its.gate, free: its.free, most: Math.max(n, Math.round(1.05 * its.stacks * land / 1000)), shift: Number.isFinite(asked.monsterStrength) ? Math.round(asked.monsterStrength) : 0, places: !stay, setLevel, rng, veiled: (v => c => v.has(c))(new Set(castleClear(0))), levelOf: o => { const e = S.recOf(o); return e ? e.level : 0; } });
		console.error(`[gen] the plan's stacks as strong as on its original: by level 1 to 7 ${r.had.join(' ')}, now ${r.now.join(' ')}; at the ways out of the starts' lands ${r.gates.slice().sort().join('')}; ${r.moved} moved before what lay free in a start's land, ${r.added} more; a start takes without a fight ${r.takes.map(v => v.join(' to ')).join(', ')} (its original's ${its.free})`);
		// and where its original lets a start take more than ours does, loose pieces come into the starts' free ground (S883); with a loot or guard slider moved the player's word stands
		if (!stay) { const u = require('../biome/stacksown').moreFree({ W: Wm, H: Hm, objects, gates, dry, road: c => /^..\d+[_|+-]./.test(code(c)) || undrawnRoad.has(c), free: its.free, rng, move: (o, a, b) => { o.x += a; o.y += b; o.instanceName = `${o.type}_${o.x}_${o.y}_u`; } });
			if (u.moved) console.error(`[gen] loose pieces brought into the starts' free ground: ${u.moved}; a start takes ${u.takes.map(v => v.join(' to ')).join(', ')} (aim ${u.aim.toFixed(0)}, its original's ${its.free})`); }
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
	let creatureSwap = null, creatureRec = null, lastSolid = null, creatureLower = null, narrowAgain = null, seeLoot = null;
	// no creature two hexes wide in a way one tile wide, wherever the way is (S586): asked here, after the last pass that lays, moves or takes off anything
	if (rollRest || picked.size) {
		const block = new Uint8Array(levels.length * params.mapW * params.mapH), GOES = /^(monster|randomMonster|resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|seaChest|flotsam|prison)/;
		for (const o of objects) if (o.template && !GOES.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < params.mapW && y < params.mapH) block[((o.l || 0) * params.mapH + y) * params.mapW + x] = 1;
		const shut = new Map(), solid = s => { if (!shut.has(s)) { const t = assetIndex.terrains.get(s); shut.set(s, /^(wt|wa|rc)/.test(s) || !!(t && t.type && [].concat(t.type).some(q => /WATER|ROCK/i.test(q)))); } return shut.get(s); };
		const all = guardPool(registry), zgp = require('../biome/content').zoneGuardPool, poolAt = o => { const pl = plans[o.l || 0], meta = pl && pl.zone && pl.zoneMeta && pl.zoneMeta[pl.zone[o.y * params.mapW + o.x]]; return meta && meta.spec ? zgp(all, meta.spec) : all; };
		const S = swapper(objects, { registry, h3, useMods: guardMods, W: params.mapW, H: params.mapH, figure, poolAt }), n = narrowWays(objects, { W: params.mapW, H: params.mapH, swapper: S, stand: o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y],
			walk: (l, x, y) => !block[(l * params.mapH + y) * params.mapW + x] && !solid(String(tilesByLevel[levels[l].name][y][x]).slice(0, 2)) });
		if (n.swapped || n.left) console.error(`[gen] wide creatures in ways one tile wide: ${n.swapped} written as another creature of their level and strength, ${n.left} with no such creature`);
		creatureSwap = S.swap; creatureRec = S.recOf; lastSolid = solid;
		creatureLower = o => { const lr = xorshift(((Number(params.seed) || 1) ^ 0x10e7) >>> 0); return S.toLevel(o, 4, 1, lr); };
		// and once more when everything stands: a planned map's last passes move scenery and stacks after this one
		narrowAgain = () => { block.fill(0); for (const o of objects) if (o.template && !GOES.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < params.mapW && y < params.mapH) block[((o.l || 0) * params.mapH + y) * params.mapW + x] = 1;
			return narrowWays(objects, { W: params.mapW, H: params.mapH, swapper: S, stand: o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y], walk: (l, x, y) => !block[(l * params.mapH + y) * params.mapW + x] && !solid(String(tilesByLevel[levels[l].name][y][x]).slice(0, 2)) }); };
	}
	// what lies on the map is seen: no pickup a third or more under a creature, scenery or a building, whatever pass put either there (showloot.js; S731, S616). A template that keeps its pickups where they landed (declipArt false) keeps them
	{
		const sprites = require('../biome/pictures'), Wl = params.mapW, codeAt = (l, c) => String(tilesByLevel[levels[l].name][(c / Wl) | 0][c % Wl]), wetOrRock = lastSolid || (s => /^(wt|wa|rc)/.test(s));
		if (sprites.spriteRoots().length) (seeLoot = () => {
			const { tileLayers } = require('../rulecheck/sight'), r = require('../biome/showloot').showLoot(objects, { W: Wl, H: params.mapH, NL: levels.length, C: { blockingCells, visitableCells, allowedDirs: require('../biome/content').allowedDirs }, pics: sprites, roots: sprites.spriteRoots(),
				ground: (l, c) => !wetOrRock(codeAt(l, c).slice(0, 2)), road: (l, c) => (l === 0 && undrawnRoad.has(c)) || tileLayers(codeAt(l, c)).length > 0,   // a road, also one that is laid and not drawn (Build Road Network Off), or a river: neither is a place to put a pickup down
				river: (l, c) => tileLayers(codeAt(l, c)).some(k => /^(rw|ri|rm|rl|ra|lr|ww|ut|pw|sr)$/.test(k)),
				 code: (l, c) => codeAt(l, c).slice(0, 2), zone: (l, c) => (plans[l] && plans[l].zone ? plans[l].zone[c] : 0), swap: creatureSwap, widen: true, townCover: (x, y) => require('../biome/declip').townCover(sprites, x, y, sprites.spriteRoots()), show: !(params.zonePlan && params.zonePlan.templateSettings && params.zonePlan.templateSettings.declipArt === false), worth: o => { const c = creatureRec && creatureRec(o); return c ? c.aiValue * ((o.options && o.options.amount) || c.advMin || 1) : 0; },
				need: Number(params.biomes && params.biomes.guardTreasure) === 0 ? null : (o, l) => require('../biome/content').dearNeed(o, plans[l] && plans[l].p) });
			if (r.narrow) console.error(`[gen] guarded ways one tile wide: ${r.narrow}, ${r.widened} given a second tile beside their stack`);
			if (r.bare) console.error(`[gen] dear piece(s) with no stack beside them at the end: ${r.bare}, ${r.watched} changed places with a cheap one a stack strong enough watches`);
			if (r.seen) console.error(`[gen] pickups a third or more hidden: ${r.seen}; ${r.creature} stack(s) written as another creature, ${r.moved} pickup(s) moved, ${r.scenery} piece(s) of scenery laid anew, ${r.traded} dear one(s) put in a cheap one's place, ${r.gone} cheap one(s) taken off, ${r.left} left${r.names.length ? ': ' + r.names.join(', ') : ''}`);
		})();
	}
	// the pass above takes hidden pieces away and moves others: the starts of a template that evens them are looked at once more, and the poorest gets chests in place of random piles until it has its share (biome/startwatch.js, S829)
	if (zonePlan && ownSet.startRing && ownSet.startRing.stacks && levels[0] && tilesByLevel[levels[0].name] && plans[0]) {
		const Wm = params.mapW, rows = tilesByLevel[levels[0].name], wet = plans[0].p && plans[0].p.water, gates = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean), chest = chestTemplate();
		// a box or a scroll that a trade has brought near a castle since is a chest there too
		if (ownSet.startRing.plain) require('../biome/templateloot').templateLoot({ objects, plain: ownSet.startRing.plain, gates, random: require('../biome/economy').pileTemplate('randomResource'), chest, rng: () => 0.5 });
		const r = require('../biome/startwatch').watchStarts({ W: Wm, H: params.mapH, objects, gates, rng: () => 0.5, zone: () => 1, worth: () => 0, want: { ...ownSet.startRing.stacks, stacks: 0 }, road: () => false, post: () => null, lay: () => false,
			ground: c => { const s = String(rows[(c / Wm) | 0][c % Wm]).slice(0, 2); return /^(wt|wa|rc)/.test(s) || (wet && wet[c]) ? null : s; },
			lessen: o => { o.type = o.subtype = 'randomResource'; o.template = { ...require('../biome/economy').pileTemplate('randomResource') }; delete o.options; delete o.mod; o.instanceName = `randomResource_${o.x}_${o.y}_0`; },
			become: o => { o.type = o.subtype = 'treasureChest'; o.template = { ...chest }; delete o.options; o.instanceName = `treasureChest_${o.x}_${o.y}_0`; } });
		console.error(`[gen] starts' free take at the end: ${r.starts.map(s => (s[2] === s[3] ? s[3] : `${s[2]} to ${s[3]}`)).join(', ')}; ${r.turned} random pile(s) of the poorest written as chests${r.lessened ? `, ${r.lessened} chest(s) of starts above the most as random piles` : ''}`);
	}
	// "Guards on dwellings" off on a template (S665, "it has to adapt no matter what"): its dwellings stay where its file puts them and the stacks that held only their doors go (biome/idlestacks.js unguard)
	if (zonePlan && Number((params.biomes || {}).guardDwellings) === 0) for (let li = 0; li < levels.length; li++) {
		const pl = plans[li], rows = tilesByLevel[levels[li].name]; if (!pl || !pl.zone || !rows) continue;
		const Wm = params.mapW, wet = pl.p && pl.p.water, dry = c => !/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) && !(wet && wet[c]);
		const here = objects.filter(o => (o.l || 0) === li);
		const gates = here.filter(o => /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => { const v = visitableCells(o.template, o.x, o.y)[0]; return v ? allowedDirs(o.template).map(([a, b]) => [v[0] + a, v[1] + b]) : []; });
		const gone = new Set(require('../biome/idlestacks').idleStacks({ W: Wm, H: params.mapH, objects: here, zone: c => pl.zone[c], ground: dry, starts: gates, unguard: /^(creatureGenerator|randomDwelling)/, may: o => !o._joinGuard }));
		if (gone.size) { const keep = objects.filter(o => !gone.has(o)); objects.length = 0; objects.push(...keep); console.error(`[gen] level ${li}: Guards on dwellings off: ${gone.size} stack(s) taken off dwelling doors`); }
	}
	// the last word on pictures (S671, R130; biome/terrainArt.js groundArt): a mod's ground takes the mod's own picture for it, and a pickup moved onto another ground takes one made for it
	const groundPictures = only => {
		const made = new Map(), bare = s => String(s).split(':').pop().toLowerCase(), groundName = g => bare((assetIndex.terrains.get(g) || {}).name || '');
		for (const e of useMods ? assetIndex.objects.values() : []) for (const t of (e && e.templates) || []) {
			if (!t.allowedTerrains || !t.raw || !t.raw.animation || !t.raw.mask) continue;
			const key = `${e.type}|${e.subtype}`; if (!made.has(key)) made.set(key, []);
			made.get(key).push({ animation: t.raw.animation, mask: t.raw.mask, visitableFrom: t.raw.visitableFrom, grounds: t.allowedTerrains.map(bare) });
		}
		let st = (Math.imul((Number(params.seed) || 1) ^ 0x671a7, 0x9e3779b1) >>> 0) || 1; const rng = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
		if (only) return (o, g) => (made.get(`${o.type}|${o.subtype}`) || []).filter(t => t.grounds.includes(groundName(g)));
		for (let li = 0; li < levels.length; li++) {
			const rows = tilesByLevel[levels[li].name]; if (!rows) continue;
			const groundAt = o => { const v = visitableCells(o.template, o.x, o.y)[0], [x, y] = v || [o.x, o.y]; return x >= 0 && y >= 0 && x < params.mapW && y < params.mapH ? String(rows[y][x]).slice(0, 2) : null; };
			const n = require('../biome/terrainArt').groundArt(objects.filter(o => (o.l || 0) === li), groundAt, (o, g) => (made.get(`${o.type}|${o.subtype}`) || []).filter(t => t.grounds.includes(groundName(g))), rng);
			if (n) console.error(`[gen] level ${li}: ${n} object(s) given a picture made for the ground they ended on`);
		}
	};
	groundPictures();

	// a stack in a start's land with nothing on its nine tiles guards nothing: what it guarded went in a later pass (S811, the lead 2026-12-30). After the last of them; no start comes to one thing more for it
	// (biome/idlestacks.js bare). A template that sets stacks round its start castles on purpose (startRing) keeps them, as does a player who asks for roaming monsters or for more of them
	// A planned map (S893, the lead 2026-12-30: "the player sees a stack that stands for nothing"): every stack that shuts nothing, on any land, down to as many stacks as its original has
	const plan46 = !zonePlan && params.biomes && params.biomes.mapPlan && plans[0] && plans[0].mapLay ? params.biomes.mapPlan : null;
	// The free layout too (S956: a stack in the open with nothing near it on 40 in 100 of its maps, none on 0.3.41's): a start's land bare of anything, neutral land nothing within two tiles
	if ((zonePlan ? ownSet.idleStacks !== true && !(ownSet.startRing && ownSet.startRing.stacks) : !(Number((params.biomes || {}).guardDensity) === 0)) &&Number((params.biomes || {}).guardTreasure) !== 0 && !(Number((params.biomes || {}).guardShare) < 1) && !(zonePlan ? Number((params.biomes || {}).guardDensity) > 1 : plan46 && (plan46.levers || {}).guardDensity !== undefined))
		for (let li = 0; li < levels.length; li++) {
			const pl = plans[li], rows = tilesByLevel[levels[li].name]; if (!pl || !pl.zone || !rows) continue;
			const Wm = params.mapW, wet = pl.p && pl.p.water, homes = new Set((pl.zoneMeta || []).map((m, z) => (m && (m.ownerColor || (m.spec && /^(playerStart|cpuStart)$/.test(m.spec.type))) ? z : -1)).filter(z => z >= 0));
			const here = objects.filter(o => (o.l || 0) === li), dry = c => !/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) && !(wet && wet[c]);
			const gates = here.filter(o => /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => { const v = visitableCells(o.template, o.x, o.y)[0]; return v ? allowedDirs(o.template).map(([a, b]) => [v[0] + a, v[1] + b]) : []; });
			// and on neutral land one with nothing at all within two tiles (R46's hard places; VCMI's maps have none): the neutral pass came before the last passes and keeps 7 in 100 near a road or a mine
			const thing = new Uint8Array(Wm * params.mapH); for (const o of here) if (o.template && o.template.mask && !/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < params.mapH) thing[y * Wm + x] = 1;
			const lone = c => { for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x >= 0 && y >= 0 && x < Wm && y < params.mapH && thing[y * Wm + x]) return false; } return true; };
			// on a planned map none goes that stands beside a dwelling's door, a prison, a mine, a bank or an artifact, held shut or not: without it a hero has one stack less before the unicorn glade (649725917, 2026-12-30)
			const by46 = new Set(); if (plan46) for (const o of here) if (o.template && o.template.mask && /^(creatureGenerator|randomDwelling|creatureBank|crypt|dragonUtopia|pyramid|prison|mine|abandonedMine|randomArtifact|artifact|pandoraBox|spellScroll|monolith|subterraneanGate)/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) by46.add((y + b) * Wm + x + a);
			// one on the line between two grounds holds a passage of the plan
			const wall46 = new Set(); if (plan46) for (const o of here) if (o.template && o.template.mask && !(REMOVABLE_TYPES.has(o.type) && !oneSided(o)) && !/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) wall46.add(y * Wm + x);
			const line46 = c => { const g = c1 => (dry(c1) && !wall46.has(c1) ? String(rows[(c1 / Wm) | 0][c1 % Wm]).slice(0, 2) : null); for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = c % Wm + a, y = ((c / Wm) | 0) + b; if (x < 0 || y < 0 || x >= Wm - 1 || y >= params.mapH - 1) continue; const k = g(y * Wm + x); if (k !== null) for (const u of [y * Wm + x + 1, (y + 1) * Wm + x]) { const q = g(u); if (q !== null && q !== k) return true; } } return false; };
			const gone = new Set(require('../biome/idlestacks').idleStacks({ W: Wm, H: params.mapH, objects: here, zone: c => pl.zone[c], ground: dry, starts: gates, bare: true, may: (o, c) => (plan46 ? !line46(c) && !by46.has(c) : homes.has(pl.zone[c]) || lone(c)) && !o._joinGuard }));
			// from the grounds that have more stacks than the original has on them first (the snow of Shadow Valleys has 12 to 1,000 tiles, ours had 26: the Reviewer, 2026-12-30), then the loneliest, until the map has as many as its original and no ground many more
			if (plan46) { const its = require('../biome/bodies').drawCharacter(params.seed), gOf = o => { const [x, y] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return String(rows[y][x]).slice(0, 2); }, size = {}, count = {}; let land = 0; for (let c = 0; c < Wm * params.mapH; c++) if (dry(c)) { land++; const g = String(rows[(c / Wm) | 0][c % Wm]).slice(0, 2); size[g] = (size[g] || 0) + 1; }
				const all46 = here.filter(o => /^(monster|randomMonster)/.test(o.type)); for (const o of all46) count[gOf(o)] = (count[gOf(o)] || 0) + 1; let room = all46.length - Math.round(its.stacks * land / 1000); const over = g => (count[g] || 0) - 1.15 * (its.stackAt[g] === undefined ? its.stacks : its.stackAt[g]) * (size[g] || 0) / 1000, can = new Set(gone), off = [];
				while (can.size) { const o = [...can].sort((a, b) => over(gOf(b)) - over(gOf(a)) || lone(b.y * Wm + b.x) - lone(a.y * Wm + a.x))[0]; if (over(gOf(o)) <= 1 && room <= 0) break; can.delete(o); off.push(o); count[gOf(o)]--; room--; } gone.clear(); for (const o of off) gone.add(o); }
			if (gone.size) { const keep = objects.filter(o => !gone.has(o)); objects.length = 0; objects.push(...keep); console.error(`[gen] level ${li}: stacks with nothing left to guard: ${gone.size} taken off, at ${[...gone].map(o => { const [x, y] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; return `${x},${y}`; }).join(' ')}`); }
		}
	// no land of a planned map is in two pieces (biome/landswhole.js; mapsight's "split zones", S944, S956)
	if (plan46) { const rows = tilesByLevel[levels[0].name], pl = plans[0], Wm = params.mapW, wet = pl.p && pl.p.water, plain = require('../biome/artpass').isPlainScenery;
		const r = require('../biome/landswhole').landsWhole({ W: Wm, H: params.mapH, objects: objects.filter(o => (o.l || 0) === 0), zone: c => (/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) || (wet && wet[c]) ? -1 : pl.zone[c]), wall: c => /^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) || !!(wet && wet[c]),
			isScenery: plain, isSoft: o => (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || /^(monster|randomMonster)/.test(o.type), blockingCells, visitableCells });
		if (r.gone.size) { const keep = objects.filter(o => !r.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
		if (r.joined.length || r.left) console.error(`[gen] lands of the plan that lay in pieces: ${r.joined.map(([z, n]) => `land ${z} (${n} tiles)`).join(', ')} joined, ${r.gone.size} piece(s) of scenery taken away, ${r.left} left`);
		// and every start comes to the middle past no other start's land (R84)
		const isStack9 = o => /^(monster|randomMonster)/.test(o.type), zone9 = c => (/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) || (wet && wet[c]) ? -1 : pl.zone[c]), towns9 = objects.filter(o => (o.l || 0) === 0 && /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template), middle9 = pl.mapLay.roles.indexOf('middle');
		const starts9 = towns9.map(t => { const v = visitableCells(t.template, t.x, t.y)[0]; return { gate: allowedDirs(t.template).map(([a, b]) => (v[1] + b) * Wm + v[0] + a), land: pl.zone[v[1] * Wm + v[0]] }; });
		const w9 = middle9 < 0 ? null : require('../biome/landswhole').startWays({ W: Wm, H: params.mapH, objects: objects.filter(o => (o.l || 0) === 0), zone: zone9, wall: c => zone9(c) < 0, isScenery: plain, isSoft: o => REMOVABLE_TYPES.has(o.type) && !oneSided(o), isStack: isStack9, kinOf: o => (/^monolith/.test(o.type) ? String(o.subtype) : null), blockingCells, visitableCells, starts: starts9, middle: middle9 });
		if (w9 && w9.gone.size) {
			const keep = objects.filter(o => !w9.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o);
			for (const { tile, like } of w9.posts) { const v = visitableCells(like.template, 0, 0)[0] || [0, 0], x = tile % Wm - v[0], y = ((tile / Wm) | 0) - v[1]; objects.push({ ...like, template: { ...like.template }, ...(like.options ? { options: { ...like.options } } : {}), x, y, instanceName: `${like.type}_${x}_${y}_w` }); }
		}
		// and no stack watches a castle's gate (36x36 with eight players, seed 889: one stood two tiles before it): it steps to the nearest free tile three and more away
		{ const full = new Set(); for (const o of objects) if ((o.l || 0) === 0 && o.template && o.template.mask) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) full.add(y * Wm + x); let n = 0;
			for (const t of towns9) { const [gx, gy] = visitableCells(t.template, t.x, t.y)[0]; for (const o of objects) { if ((o.l || 0) !== 0 || !isStack9(o) || !o.template) continue; const [vx, vy] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; if (Math.max(Math.abs(vx - gx), Math.abs(vy - gy)) > 2) continue;
				let best = null; for (let b = -8; b <= 8; b++) for (let a = -8; a <= 8; a++) { const x = vx + a, y = vy + b; if (x < 1 || y < 1 || x >= Wm - 1 || y >= params.mapH - 1 || towns9.some(q => { const [qx, qy] = visitableCells(q.template, q.x, q.y)[0]; return Math.max(Math.abs(x - qx), Math.abs(y - qy)) <= 2; })) continue; const c = y * Wm + x; if (zone9(c) < 0 || full.has(c)) continue; const d = Math.max(Math.abs(a), Math.abs(b)) + 0.1 * (Math.abs(a) + Math.abs(b)); if (!best || d < best[0]) best = [d, a, b, c]; }
				if (best) { o.x += best[1]; o.y += best[2]; full.add(best[3]); o.instanceName = `${o.type}_${o.x}_${o.y}_g`; n++; } } }
			if (n) console.error(`[gen] stacks that watched a castle's gate stepped off: ${n}`); }
		{ const worth9 = new Set(); for (const o of objects) if ((o.l || 0) === 0 && o.template && !isStack9(o) && !plain(o) && !/^(resource|randomResource|treasureChest|campfire)$/.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) { worth9.add(y * Wm + x); if (!REMOVABLE_TYPES.has(o.type) || oneSided(o)) for (const [a, b] of allowedDirs(o.template)) worth9.add((y + b) * Wm + x + a); }
			const s9 = require('../biome/landswhole').startRoom({ W: Wm, H: params.mapH, objects: objects.filter(o => (o.l || 0) === 0), zone: zone9, wall: c => zone9(c) < 0, isSoft: o => REMOVABLE_TYPES.has(o.type) && !oneSided(o), isStack: isStack9, dear: c => worth9.has(c), blockingCells, visitableCells, starts: starts9, least: Wm > 48 ? 51 : 9 });
			if (s9.gone.size) { const keep = objects.filter(o => !s9.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
			if (s9.moved || s9.left || s9.gone.size) console.error(`[gen] starts with too little room before the first fight: ${s9.moved} given it by a stack that stepped outward, ${s9.gone.size} by one that watched nothing dear, ${s9.left} left`); }
		if (w9 && (w9.opened.length || w9.left.length)) console.error(`[gen] starts with no way to the middle but through another's land: ${w9.opened.length} opened (${w9.gone.size} piece(s) of scenery taken away, ${w9.posts.length} stack(s) on the way), ${w9.left.length} left`); }
	// a free layout's starts find about as much without a fight, counted on the finished objects; pieces are written as others where they lie, nothing moves (biome/evenlast.js; S906, S681). VMAPGEN_EVEN_LAST=0 skips it
	if (!zonePlan && process.env.VMAPGEN_EVEN_TAKES !== '0' && process.env.VMAPGEN_EVEN_LAST !== '0') {
		const { pileTemplate } = require('../biome/economy'), Wm = params.mapW, wetOrRock = lastSolid || (s => /^(wt|wa|rc)/.test(s)), tpls = { chest: ['treasureChest', 'treasureChest', chestTemplate()], pile: ['randomResource', 'randomResource', pileTemplate('randomResource')], gold: ['resource', 'gold', pileTemplate('gold')], wood: ['resource', 'wood', pileTemplate('wood')], ore: ['resource', 'ore', pileTemplate('ore')] };
		const r = require('../biome/evenlast').evenLast({ W: Wm, H: params.mapH,
			levels: levels.map((lv, li) => {
				const rows = tilesByLevel[lv.name], pl = plans[li] || {}, wet = pl.p && pl.p.water, here = rows ? objects.filter(o => (o.l || 0) === li) : [];
				return { objects: here, gates: here.filter(o => /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).map(o => visitableCells(o.template, o.x, o.y)[0]).filter(Boolean), dry: c => !wetOrRock(String(rows[(c / Wm) | 0][c % Wm]).slice(0, 2)) && !(wet && wet[c]) };
			}),
			// a random pile's picture is two tiles wide: at the map's edge gold, worth the same, lies in its place
			write: (o, kind, edge) => { const [type, subtype, tpl] = tpls[kind === 'pile' && edge ? 'gold' : kind]; o.type = type; o.subtype = subtype; o.template = { ...tpl }; delete o.options; o.instanceName = `${type}_${o.x}_${o.y}_0`; } });
		if (r) console.error(`[gen] starts' free take on the finished map, poorest over richest: in all ${r.before[0].toFixed(2)} to ${r.after[0].toFixed(2)}, within 30 steps ${r.before[1].toFixed(2)} to ${r.after[1].toFixed(2)}; ${r.up} pile(s) written as chests, ${r.down} chest(s) and pile(s) as cheaper ones; ${r.starts.map(s => `${s[0]} to ${s[1]}`).join(', ')}`);
	}
	// a planned map draws its roads after the shared passes that take up what leads nowhere: those run once more on its finished roads and objects (biome/planroadends.js; S944, S956)
	if (plan46 && !plan46.roadsOff) { const ends46 = () => { for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name]; if (!rows) continue;
		const r = require('../biome/planroadends').planRoadEnds({ W: params.mapW, H: params.mapH, l: li, rows, objects, water: plans[li] && plans[li].p && plans[li].p.water, solve: solveRoadTiles, flips: FLIP_CODES, rng: xorshift(((params.seed || 1) ^ 0x95644 ^ (li * 7919)) >>> 0), blockingCells, visitableCells, allowedDirs,
			isScenery: require('../biome/artpass').isPlainScenery, isSoft: o => (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || /^(monster|randomMonster)/.test(o.type), zone: plans[li] && plans[li].zone });
		if (r && r.gone.size) { const keep = objects.filter(o => !r.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
		if (r) console.error(`[gen] level ${li}: the ends of the plan's roads on the finished map: ${r.on} taken on to a door, ${r.off} tile(s) that led nowhere taken up, ${r.round} portal(s) gone round, ${r.towns} town(s) given a road${r.bare ? ` and ${r.bare} the tiles before the gate alone` : ''}, ${r.gone.size} piece(s) of scenery off, ${r.tiles[0]} road tiles, now ${r.tiles[1]}`);
	} };
		ends46();
		// both doors of a pair have a road or neither has (S046), on one level or two: a road the pass above took to one door, or away from one, is settled for the pair and the ends are set right once more
		const PORTAL = /^(monolith|subterraneanGate)/, sets = levels.map(lv => { const rows = tilesByLevel[lv.name], R = new Set(); if (rows) rows.forEach((r, y) => r.forEach((v, x) => { if (/^..\d+[_|+-]p/.test(v)) R.add(y * params.mapW + x); })); return R; });
		for (const o of objects) if (PORTAL.test(o.type) && o.template) { o._roadWanted = visitableCells(o.template, o.x, o.y).some(([x, y]) => sets[o.l || 0].has(y * params.mapW + x)); delete o._roadStays; }
		const st = require('../biome/gateroad').settlePortalPairs(levels.map((lv, li) => ({ objects: objects.filter(o => (o.l || 0) === li), roadCells: sets[li] })), params.mapW, visitableCells);
		if (st.given) { console.error(`[gen] portal pairs of the plan with a road at one door, given up: ${st.given}`); ends46(); }
	}
	// and it is dressed in that ground's own things (homeground.js dressAs; the Opus Reviewer's finding 21)
	const dressLand = (li, to, cells) => {
		const T = require('../biome/terrainArt'), RT = require('../biome/retile'), { singleTemplate } = require('../biome/decor'), rng = xorshift(((params.seed || 1) ^ 0x21d5e ^ (li * 7919) ^ (cells[0] || 0)) >>> 0), ownArt = groundPictures(true), S = RT.setsOrPieces(to), pieces = S ? Object.entries(S).flatMap(([type, l]) => l.flatMap(q => (q.templates || []).map(t => ({ type, ...t })))) : [], low = a => String(a || '').toLowerCase().replace(/\.def$/, '');
		const soft = o => (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || /^(monster|randomMonster)/.test(o.type), kin = T.kinOf(to);
		const artOf = o => { const now = low(o.template.animation); if (/^(town|randomTown|prison|boat)/.test(o.type)) return []; if (/^(mine|abandonedMine)$/.test(o.type)) { const l = new Map(); for (let k = 0; k < 8; k++) try { const t = require('../biome/economy').mineTemplate(o.subtype, to, true); if (t) l.set(low(t.animation), t); } catch (e) { break; } if (l.has(now)) return []; return [...l.values()].filter(t => /[/]/.test(t.animation) || T.artNeutral(o.template.animation) === false); }
			const own = ownArt(o, to).filter(t => t.mask); if (own.some(t => low(t.animation) === now)) return []; if (own.length) return own; if (T.artNeutral(o.template.animation) !== false) return []; return (T.artsOf(o.type, o.subtype) || []).filter(q => T.artNeutral(q.anim)).map(q => ({ animation: q.anim, mask: q.mask, visitableFrom: q.visitableFrom })); };
		const r = require('../biome/homeground').dressAs({ W: params.mapW, H: params.mapH, objects: objects.filter(o => (o.l || 0) === li), cells, pieces, zonePieces: pieces.length ? RT.zoneTemplates(to, rng) : [], single: () => { const t = singleTemplate(to, rng) || singleTemplate(kin, rng); return t ? { type: t.type, subtype: t.subtype, animation: t.tpl.animation, mask: t.tpl.mask } : null; }, artOf, isScenery: require('../biome/artpass').isPlainScenery, isPickup: soft, blockingCells, visitableCells, allowedDirs, rng });
		if (r.gone.size || r.laid.length) { const keep = objects.filter(o => !r.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); for (const o of r.laid) objects.push({ ...o, l: li }); }
		console.error(`[gen] level ${li}: a land of ${(assetIndex.terrains.get(to) || {}).identifier} dressed in its own things: ${pieces.length} kind(s) of piece for it, ${r.gone.size} piece(s) of scenery on ${r.tiles} tiles made ${r.laid.length}, ${r.worn} building(s) in its picture, ${r.kept} tile(s) with a single piece`);
	};
	// a player's land whose town is at home on a mod's ground is painted as that ground now that everything stands on it (biome/homeground.js, S954)
	if (plan46 && plan46.paint) {
		const rows = tilesByLevel[levels[0].name], W9 = params.mapW, H9 = params.mapH, kin9 = require('../biome/terrainArt').kinOf, terrainOf = c => terrainProps.get(c) || FALLBACK_TERRAIN, solid = c => /^(wt|wa|rc)/.test(rows[(c / W9) | 0][c % W9]);
		const extras = [...terrainProps.keys()].filter(k => { const t = assetIndex.terrains.get(k), q = terrainProps.get(k); return (q.isDirt || q.isSand) && String(t.name || '').startsWith('core:') && (t.allowedLayers || []).includes('surface'); });
		const n = require('../biome/homeground').repaint({ W: W9, H: H9, rows, paint: plan46.paint, from: kin9, flips: FLIP_CODES, smooth: ids => smoothForPatterns(W9, H9, ids, terrainOf, viewPatterns, 6, solid, extras),
			views: ids => assignTerrainViews(W9, H9, (x, y) => terrainOf(ids[y * W9 + x]), viewPatterns, xorshift((params.seed || 1) + 9545)) });
		console.error(`[gen] lands painted as their town's own mod ground: ${n} tile(s) of ${plan46.paint.map(v => v[0]).join(', ')}`); for (const to of new Set(plan46.paint.map(v => v[0]))) dressLand(0, to, plan46.paint.filter(v => v[0] === to).flatMap(v => v[1]).filter(c => String(rows[(c / W9) | 0][c % W9]).startsWith(to)));
	}
	// the free layout and the templates the same way: a land claimed for a town at home on a mod's ground was laid out as its kin (plan.js, S954)
	for (const [li, lv] of levels.entries()) {
		const pl = plans[li], rows = tilesByLevel[lv.name];
		if (!pl || !pl.modPaint || !pl.modPaint.length || !pl.zone || !rows || (li === 0 && plan46 && plan46.paint)) continue;
		const W9 = params.mapW, H9 = params.mapH, kin9 = require('../biome/terrainArt').kinOf, terrainOf = c => terrainProps.get(c) || FALLBACK_TERRAIN, solid = c => /^(wt|wa|rc)/.test(rows[(c / W9) | 0][c % W9]);
		const extras = [...terrainProps.keys()].filter(k => { const t = assetIndex.terrains.get(k), q = terrainProps.get(k); return (q.isDirt || q.isSand) && String(t.name || '').startsWith('core:') && (t.allowedLayers || []).includes('surface'); });
		const paint = pl.modPaint.map(([to, b]) => [to, Array.from({ length: W9 * H9 }, (_, c) => c).filter(c => pl.zone[c] === b)]);
		const n = require('../biome/homeground').repaint({ W: W9, H: H9, rows, paint, from: kin9, flips: FLIP_CODES, smooth: ids => smoothForPatterns(W9, H9, ids, terrainOf, viewPatterns, 6, solid, extras),
			views: ids => assignTerrainViews(W9, H9, (x, y) => terrainOf(ids[y * W9 + x]), viewPatterns, xorshift((params.seed || 1) + 9545 + li)) });
		console.error(`[gen] level ${li}: lands painted as their town's own mod ground: ${n} tile(s) of ${pl.modPaint.map(v => v[0]).join(', ')}`); for (const to of new Set(paint.map(v => v[0]))) dressLand(li, to, paint.filter(v => v[0] === to).flatMap(v => v[1]).filter(c => String(rows[(c / W9) | 0][c % W9]).startsWith(to)));
	}
	// a planned map's scenery in pictures of the ground it stands on (homeground.js rightGround, S954)
	if (plan46) { const rows = tilesByLevel[levels[0].name], RT = require('../biome/retile'), CORE9 = require('../biome/terrainArt').CORE, said9 = require('../parser/h3data').h3GroundsOf([roots.userDir, roots.installDir].filter(Boolean)), W9 = params.mapW, r = require('../biome/homeground').rightGround({ fits: (a, g) => !!CORE9[g] && !!said9.get(a) && said9.get(a).has(CORE9[g]), W: W9, H: params.mapH, objects: objects.filter(o => (o.l || 0) === 0), groundOf: c => String(rows[(c / W9) | 0][c % W9]).slice(0, 2),
		piecesOf: g => { if (/^(wt|wa|rc)$/.test(g)) return []; const S = RT.setsOrPieces(g); return S ? Object.entries(S).flatMap(([type, l]) => l.flatMap(q => (q.templates || []).map(t => ({ type, ...t })))) : []; },
		isScenery: require('../biome/artpass').isPlainScenery, isPickup: o => (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) || /^(monster|randomMonster)/.test(o.type), blockingCells, visitableCells, rng: xorshift(((params.seed || 1) ^ 0x954e) >>> 0) });
		console.error(`[gen] scenery in the pictures of the ground it stands on: ${r.worn} piece(s) changed, ${r.left} with no piece of the same feet`); }
	// every mod whose content lies on the map is named in its file, whatever pass put it there (modsUsed.js; S393)
	if (useMods) {
		const named = new Set(declaredMods.map(m => m.__id)), had = named.size, own = ownersOf(assetIndex, h3ArtTerrains([roots.userDir, roots.installDir]));
		for (const r of unnamed(own, named, objects)) if (!r.mods.some(m => named.has(m))) { const mod = ordered.find(m => r.mods.includes(m.__id)); if (mod) named.add(mod.__id); }
		if (named.size > had) {
			console.error(`[gen] mods named late, from the objects on the map: ${[...named].slice(had).join(', ')}`);
			declaredMods.length = 0; declaredMods.push(...ordered.filter(m => named.has(m.__id)));
		}
	}
	// every end of a river under the picture of a mountain or a lake, once every picture lies where it stays (biome/riverhide.js, S780, S829); a planned map has its own pass for it
	if (!(params.biomes && params.biomes.mapPlan) && require('../biome/pictures').spriteRoots().length) for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name]; if (!rows) continue; const Wm = params.mapW, behind = new Set([...castleClear(li), ...riverOff(li)]), t0 = Date.now();
		const r = require('../biome/riverhide').hideRiverEnds({ W: Wm, H: params.mapH, rows, objects: objects.filter(o => (o.l || 0) === li), road: c => li === 0 && undrawnRoad.has(c), shut: c => behind.has(c), pixels: require('../biome/content').artPix, solve: solveRiverTiles, flips: FLIP_CODES, rng: xorshift(((params.seed || 1) ^ 0x52d17 ^ (li * 7919)) >>> 0) });
		if (r) console.error(`[gen] level ${li}: river ends under a mountain or a lake ${r.hidden[0]} of ${r.ends}, now ${r.hidden[1]}, ${r.open} in the open; ${r.on} tile(s) put on, ${r.back} taken back, ${r.gone} gone, ${r.tiles[0]} tiles, now ${r.tiles[1]}, ${Date.now() - t0} ms`);
	}
	// the two rows before every town's gate, once more on the finished objects (S953): woods, dunes and barrels laid since the roads were drawn stood on them. Scenery only; water and rock are painted and stay (biome/gateroad.js openTownFronts)
	for (const [li, lv] of levels.entries()) {
		const pl = plans[li], rows = tilesByLevel[lv.name], Wm = lv.width, Hm = lv.height; if (!pl || !pl.zone || !rows) continue;
		const grid = new Uint8Array((li + 1) * Wm * Hm), base = li * Wm * Hm, here = objects.filter(o => (o.l || 0) === li);
		for (let c = 0; c < Wm * Hm; c++) if (/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm])) grid[base + c] = OCCUPIED;
		for (const o of here) if (o.template && o.template.mask && !underRoad(o.type) && !/^(monster|randomMonster)/.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < Wm && y < Hm) grid[base + y * Wm + x] = OCCUPIED;
		const gone = new Set(), f = require('../biome/gateroad').openTownFronts({ objects: here, zone: pl.zone.slice(), p: {} }, Wm, Hm, li, grid, { OCCUPIED, visitableCells, blockingCells, isDecor: require('../biome/artpass').isPlainScenery,
			clearScenery: (p, l, w, h, b, spot) => { for (const o of spot.gone) gone.add(o); p.objects = p.objects.filter(o => !spot.gone.has(o)); for (const o of spot.gone) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < w && y < h && !p.objects.some(q => q.template && q.template.mask && Math.abs(q.x - x) < 10 && Math.abs(q.y - y) < 10 && blockingCells(q.template, q.x, q.y).some(([a, c]) => a === x && c === y))) b[l * w * h + y * w + x] &= ~OCCUPIED; return spot.gone.size; } });
		if (gone.size) { const keep = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
		if (gone.size || f.left) console.error(`[gen] level ${li}: the ground before the towns' gates on the finished map: ${gone.size} scenery piece(s) taken off, ${f.left} tile(s) left shut`);
	}
	// the map rules a late pass can leave broken, mended on the finished objects (biome/lastrules.js; R28, R42, R50, R55, R57, R65, the lead S957)
	{
		const { lastRules } = require('../biome/lastrules'), plainArt = require('../biome/artpass').isPlainScenery, done = { edge: 0, water: 0, prison: 0, gold: 0, start: 0, guard: 0 };
		const guardsOn = ['guardDensity', 'guardTreasure', 'lootGuardWeight'].every(k => Number((params.biomes || {})[k]) !== 0);
		const levelOfName = new Map(); for (const [id, c] of assetIndex.creatures) if (c && c.level) levelOfName.set(String(id).replace(/^.*:/, '').toLowerCase(), c);
		for (const [li, lv] of levels.entries()) {
			const pl = plans[li], rows = tilesByLevel[lv.name]; if (!pl || !pl.zone || !rows) continue;
			const Wm = lv.width, wet = pl.p && pl.p.water, code = c => String(rows[(c / Wm) | 0][c % Wm]), sea = c => /^(wt|wa)/.test(code(c)) || !!(li === 0 && wet && wet[c]);
			const r = lastRules({ W: Wm, H: lv.height, objects, li, ground: c => !/^rc/.test(code(c)) && !sea(c), road: c => /^..\d+[_|+-]p/.test(code(c)) || (li === 0 && undrawnRoad.has(c)), wet: sea, zone: c => pl.zone[c],
				start: z => { const m = pl.zoneMeta && pl.zoneMeta[z]; return !!(m && (m.ownerColor || (m.spec && /^(playerStart|cpuStart)$/.test(m.spec.type)))); }, scenery: plainArt, guards: guardsOn,
				level: o => { const q = /^randomMonsterLevel(\d)/.exec(o.type); if (q) return Number(q[1]); const c = (creatureRec && creatureRec(o)) || levelOfName.get(String(o.subtype).replace(/^.*:/, '').toLowerCase()); return c ? c.level : 0; },
				lower: o => { if (o.type === 'monster' && creatureLower) { creatureLower(o); return; } o.type = 'randomMonsterLevel4'; o.subtype = 'object'; o.instanceName = `randomMonsterLevel4_${o.x}_${o.y}_${li}`; if (o.options) { o.options = { ...o.options }; delete o.options.amount; } } });
			for (const k of Object.keys(done)) done[k] += r[k];
		}
		const n = narrowAgain ? narrowAgain() : null;
		if (Object.values(done).some(Boolean) || (n && n.swapped)) console.error(`[gen] rules mended on the finished map: ${done.edge} over the edge, ${done.water} scenery in the water, ${done.prison} great prison(s), ${done.gold} second stack(s) at a gold mine, ${done.start} stack(s) before a start's mine weakened, ${done.guard} dear piece(s) given a stack, ${n ? n.swapped : 0} wide creature(s) in a narrow way`);
		if (seeLoot) seeLoot();   // and what lies on the map is seen, whatever a pass after the first asking put beside it
		// and no start is shut in by a fight, whichever pass stood the stack there (biome/startfree.js, S956)
		const { freeStarts } = require('../biome/startfree'), free = { gone: 0, moved: 0, kept: 0, weakened: 0, open: 0, shut: 0 }, notes = [];
		for (const [li, lv] of levels.entries()) {
			const pl = plans[li], rows = tilesByLevel[lv.name]; if (!pl || !pl.zone || !rows) continue;
			const Wm = lv.width, wet = pl.p && pl.p.water, code = c => String(rows[(c / Wm) | 0][c % Wm]);
			const r = freeStarts({ W: Wm, H: lv.height, objects, li, ground: c => !/^(rc|wt|wa)/.test(code(c)) && !(li === 0 && wet && wet[c]), zone: c => pl.zone[c],
				level: o => { const q = /^randomMonsterLevel(\d)/.exec(o.type); if (q) return Number(q[1]); const c = (creatureRec && creatureRec(o)) || levelOfName.get(String(o.subtype).replace(/^.*:/, '').toLowerCase()); return c ? c.level : 0; },
				road: c => /^..\d+[_|+-]p/.test(code(c)) || (li === 0 && undrawnRoad.has(c)),
				lower: o => { if (o.type === 'monster' && creatureLower) { creatureLower(o); return; } o.type = 'randomMonsterLevel4'; o.subtype = 'object'; o.instanceName = `randomMonsterLevel4_${o.x}_${o.y}_${li}`; if (o.options) { o.options = { ...o.options }; delete o.options.amount; } },
				tier: o => dwellingLevels.get(`${o.type}|${o.subtype}`) || 4, apart: li === 0 && !!plan46 });
			for (const k of Object.keys(free)) free[k] += r[k];
			notes.push(...(r.notes || []));
		}
		if (Object.values(free).some(Boolean)) console.error(`[gen] starts let out: ${free.gone} stack(s) that shut a start in taken off, ${free.moved} moved aside, ${free.kept} only guard(s) of a dear thing left in the way (${free.weakened} weakened), ${free.open} portal(s), mine(s) or low dwelling(s) left unguarded, ${free.shut} start(s) still shut${notes.length ? `; ${notes.join('; ')}` : ''}`);
	}
	// the same number and class of artifacts at every start (S1011): asked here, after the last pass that moves, drops or adds a pile
	if (process.env.VMAPGEN_EVEN_STARTS !== '0') {
		const a = require('../biome/plan').evenStartArtifacts(objects, plans.map(pl => pl && pl.zone), params.mapW, (l, x, y) => /^(wt|wa|rc)|^..\d+[_|+-]p/.test(String(((tilesByLevel[levels[l].name] || [])[y] || [])[x])));
		if (a) console.error(`[gen] the starts' artifacts evened: ${a}`);
	}
	// the roads of the finished map asked once more, both levels together, after the last pass that moves or takes a building (biome/roadlast.js finishRoads; S944, S046, S477). Nothing touches a road after this
	{
		const { finishRoads } = require('../biome/roadlast'), ROAD9 = /^(..\d+[_|+-])(p[a-z])(\d+)([_|+-])(.*)$/, BARE9 = /^(..\d+[_|+-])(.*)$/, plain9 = require('../biome/artpass').isPlainScenery, off9 = new Set(plans.flatMap(pl => pl.yielded || [])), offAt = new Set([...off9].map(o => o.instanceName));
		const set9 = levels.map((lv, li) => { const rows = tilesByLevel[lv.name], pl = plans[li] || {}, Wm = lv.width, wet = li === 0 && pl.p && pl.p.water, kind = new Map(); if (rows) rows.forEach((r, y) => r.forEach((v, x) => { const m = ROAD9.exec(v); if (m) kind.set(y * Wm + x, m[2]); }));
			return { l: li, W: Wm, H: lv.height, rows, kind, R: new Set(kind.keys()), zone: pl.zone, objects: objects.filter(o => (o.l || 0) === li && !off9.has(o) && !offAt.has(o.instanceName)), river: c => { const t = rows[(c / Wm) | 0][c % Wm], m = ROAD9.exec(t), b = m || BARE9.exec(t); return !!(b && b[m ? 5 : 2]); }, dry: c => !/^(wt|wa|rc)/.test(rows[(c / Wm) | 0][c % Wm]) && !(wet && wet[c]) }; });
		if (set9.some(v => v.R.size)) {
			const had = new Set(set9.flatMap(v => v.objects)), r = finishRoads(set9.filter(v => v.rows && v.zone), { visitableCells, blockingCells, allowedDirs, isDecor: plain9 });
			const stay = new Set(set9.flatMap(v => v.objects)); if (stay.size < had.size) { const keep = objects.filter(o => !had.has(o) || stay.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
			for (const v of set9) {
				if (!v.rows || (v.R.size === v.kind.size && [...v.R].every(c => v.kind.has(c)))) continue; const Wm = v.W, at = c => v.rows[(c / Wm) | 0][c % Wm], near = c => { const q = [c], seen = new Set(q); for (let h = 0; h < q.length; h++) { if (v.kind.has(q[h])) return v.kind.get(q[h]); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % Wm + a, y = ((q[h] / Wm) | 0) + b, u = y * Wm + x; if (x >= 0 && y >= 0 && x < Wm && y < v.H && v.R.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } } } return [...v.kind.values()][0] || 'pd'; };
				const kinds = new Map([...v.R].map(c => [c, near(c)])); for (const c of v.kind.keys()) if (!v.R.has(c)) { const m = ROAD9.exec(at(c)); v.rows[(c / Wm) | 0][c % Wm] = m[1] + m[5]; }
				for (const [c, t] of solveRoadTiles(v.R, Wm, v.H, xorshift(((params.seed || 1) ^ 0x94461 ^ (v.l * 7919)) >>> 0))) { const m = ROAD9.exec(at(c)), b = m || BARE9.exec(at(c)); if (b) v.rows[(c / Wm) | 0][c % Wm] = `${b[1]}${kinds.get(c)}${t.dir}${FLIP_CODES[t.flip]}${m ? m[5] : b[2]}`; }
			}
			if (r.wet || r.rings || r.blocks || r.under || r.corners || r.on || r.back || r.joined || r.nets || r.doors || r.given || r.towns || r.left.length) console.error(`[gen] the finished map's roads: ${r.wet} tile(s) off rock and water, ${r.rings} branch(es) that ended in a ring taken up, ${r.blocks} small ring(s) of four tiles opened, ${r.under} tile(s) off a portal's picture, ${r.corners} corner step(s) mended, ${r.on} end(s) taken on to a door, ${r.back} tile(s) that led nowhere taken up, ${r.joined} break(s) joined, ${r.nets} road(s) between towns led together again, ${r.doors} portal door(s) given a road, ${r.given} pair(s) given up, ${r.towns} town(s) led on to a road, ${r.gone} piece(s) of scenery off; road tiles ${set9.map(v => `${v.kind.size} to ${v.R.size}`).join(', ')}${r.left.length ? '; LEFT ' + r.left.join(', ') : ''}`);
		}
	}
	// nothing a hero comes for stays shut behind the trees of a planned map (biome/landswhole.js openShut; R63, S951)
	if (plan46) for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name], pl = plans[li]; if (!rows || !pl || !pl.zone) continue;
		const Wm = params.mapW, Hm = params.mapH, wet = li === 0 && pl.p && pl.p.water, sea = c => /^(wt|wa)/.test(rows[(c / Wm) | 0][c % Wm]) || !!(wet && wet[c]), wall = c => sea(c) || /^rc/.test(rows[(c / Wm) | 0][c % Wm]);
		const r = require('../biome/landswhole').openShut({ W: Wm, H: Hm, objects: objects.filter(o => (o.l || 0) === li), zone: c => (wall(c) ? -1 : pl.zone[c]), wall, coast: c => { const x = c % Wm, y = (c / Wm) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (x + a >= 0 && y + b >= 0 && x + a < Wm && y + b < Hm && sea(c + b * Wm + a)) return true; return false; },
			isScenery: require('../biome/artpass').isPlainScenery, isSoft: o => REMOVABLE_TYPES.has(o.type) && !oneSided(o), isStack: o => /^(monster|randomMonster)/.test(o.type), blockingCells, visitableCells, allowedDirs });
		if (r.gone.size) { const keep = objects.filter(o => !r.gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
		if (r.opened || r.left.length) console.error(`[gen] level ${li}: things shut in by scenery at the end: ${r.opened} opened, ${r.gone.size} piece(s) taken away, ${r.left.length} left${r.left.length ? ': ' + r.left.slice(0, 6).map(v => v.join(' ')).join('; ') : ''}`);
	}
	// the river ends once more, on every map and after every pass that takes, moves or re-dresses scenery: an end the rule calls open is run on under a picture or cut back (biome/riverhide.js, last; R21, S679). A map with none stays as it is
	if (require('../biome/pictures').spriteRoots().length) for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name]; if (!rows) continue; const behind = new Set([...castleClear(li), ...riverOff(li)]);
		const r = require('../biome/riverhide').hideRiverEnds({ last: true, W: params.mapW, H: params.mapH, rows, objects: objects.filter(o => (o.l || 0) === li), road: c => li === 0 && undrawnRoad.has(c), shut: c => behind.has(c), pixels: require('../biome/content').artPix, solve: solveRiverTiles, flips: FLIP_CODES, rng: xorshift(((params.seed || 1) ^ 0x6c617374 ^ (li * 7919)) >>> 0) });
		if (r) console.error(`[gen] level ${li}: river ends left open by a later pass: ${r.on} tile(s) put on under a picture, ${r.back + r.cut} taken back, ${r.gone} gone; ${r.tiles[0]} river tiles, now ${r.tiles[1]}`);
	}
	// nothing to pick up lies in a river (R23, S1011): the evening of the starts gives ground back that a river was already drawn through
	if (process.env.VMAPGEN_EVEN_STARTS !== '0') for (const [li, lv] of levels.entries()) {
		const rows = tilesByLevel[lv.name]; if (!rows) continue;
		const river = (x, y) => { const t = String((rows[y] || [])[x] || ''), m = /^(..\d+[_|+-])(p[a-z])(\d+)([_|+-])(.*)$/.exec(t), b = m || /^(..\d+[_|+-])(.*)$/.exec(t); return !!(b && b[m ? 5 : 2]); };
		const cellsOf = o => blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y));
		for (const o of objects.filter(q => (q.l || 0) === li && q.template && /^(resource|randomResource|treasureChest|campfire|randomArtifact\w*|artifact|spellScroll|pandoraBox)$/.test(q.type) && cellsOf(q).some(([x, y]) => river(x, y)))) {
			// a cheap pile goes; anything dearer steps to the nearest free dry tile
			if (/^(resource|randomResource|treasureChest|campfire)$/.test(o.type)) { objects.splice(objects.indexOf(o), 1); continue; }
			const taken = new Set(objects.filter(q => q !== o && (q.l || 0) === li && q.template).flatMap(q => cellsOf(q).map(([x, y]) => x + ',' + y))), ox = o.x, oy = o.y;
			const free = (x, y) => x > 0 && y > 0 && x < params.mapW - 1 && y < params.mapH - 1 && !taken.has(x + ',' + y) && !river(x, y) && !/^(wt|wa|rc)|^..\d+[_|+-]p/.test(String(rows[y][x]));
			const to = [1, 2, 3, 4, 5].flatMap(r => Array.from({ length: (2 * r + 1) ** 2 }, (_, i) => [ox - r + (i % (2 * r + 1)), oy - r + ((i / (2 * r + 1)) | 0)])).find(([x, y]) => free(x, y));
			if (to) { o.x = to[0]; o.y = to[1]; o.instanceName = `${o.type}_${o.x}_${o.y}_${li}`; }
		}
	}
	phase('ink');
	// Scenario Information of the running game names the map (S948, S950): template (and that Random picked it), size, players, levels, water and the map's number
	const byRandom = require('./stockChoices').isRandomTemplate(params.cliOptions && params.cliOptions.template);
	const description = ['Generated by OmniMapGen', `Template: ${params.scenario ? 'Classic Scenarios' : params.template || 'Classic'}${byRandom ? ' (picked by Random)' : ''}${params.scenario ? `, ${params.scenario}` : ''}`,
		`${params.mapW}x${params.mapH}, ${players.length} players, ${levels.length > 1 ? 'two levels' : 'one level'}, ${waterMap ? 'with water' : 'no water'}`, `Map number: ${params.seed}`].join('\n');
	const header = makeHeader({
		description,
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
	for (const o of objects) for (const k of ['_endGuard', '_guardPosted', '_guardDraw', '_guardSkip', '_linkRoad', '_joinGuard', '_net']) if (o && k in o) delete o[k];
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
	// S557 (the player, 2026-11-27, on S037): the neutral towns a squeezed spare start zone yields come off last, after every draw the map makes, so only that zone differs
	{
		const gone = new Set(plans.flatMap(pl => pl.yielded || []));
		if (gone.size) { const names = new Set([...gone].map(o => o.instanceName)); for (let i = objects.length - 1; i >= 0; i--) if (gone.has(objects[i]) || names.has(objects[i].instanceName)) objects.splice(i, 1); }
	}
	// S811: no name two things carry is written, whatever the mods: the engine refuses the map for one (The Great Expansion gives five chests the alias "object"); such a name is swapped for the core's own (parser/objectNames.js)
	const names = require('../parser/objectNames'), askName = names.namesOf(assetIndex.namePayloads), renamed = names.writeFullNames(objects, askName);
	for (const [was, n] of Object.entries(renamed)) console.error(`[gen] ${n} object(s) written under their full name: ${was} is carried by more than one thing`);
	const vmapBuf = serializeVmap({ header, tilesByLevel, objects });
	fs.mkdirSync(path.dirname(path.resolve(params.outFile)), { recursive: true });
	fs.writeFileSync(params.outFile, vmapBuf);
	// Optional zone sidecar for analysis tools: the zone partition and class
	// assignment never reach the .vmap, so value-vs-zone-distance metrics
	// (vmap_zonevalue.js) cannot compute them after the fact. Written only
	// when asked; the map file itself is unchanged.
	// written beside every map (VMAPGEN_ZONE_DUMP=0 turns it off), so tools/mapsight can compare a map from the player's own game
	// zone by zone too
	const sideFile = params.outFile + '.zones.json', side = process.env.VMAPGEN_ZONE_DUMP === '0' ? null : {
			// the command line this map was made with (the paths are the player's own, the seed and every setting are in it) and the choices left to chance
			options: params.cliOptions || null, rolled: params.rolled || null,
			// the template, the base set and the levers that differ from it (generate-cli.js), for people and for the mapsight card
			settings: params.settingsLine || null,
			// every monolith and gate end: its visit tile, whether the generator posted a guard for it (its link's strength and the settings call
			// for one), and where that guard stands; an end with posted false is a link the generator left unguarded (the player, 2026-10-24: it stays bare)
			linkEnds: params.linkEnds || null,
			// a planned map: its sentence and what each land of the surface is, home, middle or bay (biome/mapplan.js)
			plan: plans[0] && plans[0].mapLay ? { of: require('../biome/bodies').drawCharacter(params.seed).of /* the original it follows: the checker holds the map against that one's own share (S781) */, say: params.biomes.mapPlan.say, layout: params.biomes.mapPlan.layout, center: params.biomes.mapPlan.center, roles: plans[0].mapLay.roles, owners: plans[0].mapLay.owners, free: plans[0].mapLay.free } : null,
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
				...(pl.biomeNote ? { biomeNote: pl.biomeNote } : {}),
			})),
		};
	if (side) fs.writeFileSync(sideFile, JSON.stringify(side));
	// the map rules on the map as it is written, after the last pass (src/rulecheck; S781): each broken rule is a line here and all of it goes into the sidecar. The map stays as it is, and a check that fails stops nothing
	let shut = [];   // a start with no way of its own to the middle (R84), a thing no hero can come to (R63), and two more on maps whose plan can be tried again
	try {
		const bare = id => String(id).replace(/^.*:/, ''), made = new Map(), known = new Map([...assetIndex.creatures].map(([id, c]) => [bare(id), c])), of = o => known.get(bare(made.get(o.type + '|' + o.subtype))) || null; for (const o of assetIndex.objects.values()) if (o && /^creatureGenerator/.test(o.type)) made.set(o.type + '|' + o.subtype, o.creature || (o.creatures || [])[0]);
		const RC = require('../rulecheck'), res = RC.checkMap(params.outFile, { roots: require('../biome/pictures').spriteRoots(), levelOf: o => (of(o) || {}).level || null, creature: id => known.get(bare(id)) || null, dwelling: of, names: askName });
		for (const line of RC.linesOf(res)) console.error(`[rule] ${line}`);
		shut = res.places.filter(p => p.r === 'R84' || p.r === 'R63');
		// and where the plan is tried again from the next original (up to 108x108 with two levels, generate-cli.js): a start that walks into another player's castle without a fight (R140, the player, S781), and a castle whose road has nowhere to
		// go, for its land had no room for a mine (R1; 36x36 with four players and water, S972)
		if (params.mapW * params.mapH * levels.length <= 2 * 108 * 108) {
			const gates9 = new Set(objects.filter(o => /^(town|randomTown)$/.test(o.type) && o.options && o.options.owner && o.template).flatMap(o => visitableCells(o.template, o.x, o.y).map(([x, y]) => `${o.l || 0} ${x} ${y}`)));
			shut.push(...res.places.filter(p => (p.r === 'R140' && /'s town/.test(p.what) && !/as asked/.test(p.what)) || (p.r === 'R1' && gates9.has(`${p.l} ${p.x} ${p.y}`))));
		}
		console.error(`[gen] map rules: ${Object.values(res.rules).filter(v => v.broken).length} of ${Object.keys(res.rules).length} broken${res.unjudged.length ? `, ${res.unjudged.length} not judged` : ''}, ${res.ms} ms`);
		if (side) fs.writeFileSync(sideFile, JSON.stringify({ ...side, rules: { template: res.template, rules: res.rules, places: res.places, unjudged: res.unjudged } }));
		// the tests' own list of what their maps break (test/_vcmi.js names the file; tools/rulecheck/rulecheck.js --log reads it), for a test's map is gone when the test ends
		if (process.env.VMAPGEN_RULES_LOG) fs.appendFileSync(process.env.VMAPGEN_RULES_LOG, JSON.stringify({ test: process.env.VMAPGEN_RULES_TEST || null, map: params.outFile, template: res.template, options: params.cliOptions || null, unjudged: res.unjudged, rules: Object.fromEntries(Object.entries(res.rules).filter(([, v]) => v.places).map(([r, v]) => [r, { places: v.places, broken: v.broken }])), places: res.places.filter((p, i, a) => a.findIndex(q => q.r === p.r) === i) }) + '\n');
	} catch (e) { console.error(`[gen] map rules: not checked (${e.message})`); }
	// S638 (the lead, December 30th, 2026; the player: "we abandoned the game ... the only path through to the rest of the map was through another player's area"): such a planned map is no map, its plan
	// failed, and generate-cli.js makes it again (the next original of the pool, then Classic without a plan)
	if (shut.length && params.biomes && params.biomes.mapPlan) throw new Error(`the planned map shuts something off or leaves it open: ${shut.slice(0, 3).map(p => `${p.r} ${p.what} at ${p.x},${p.y}`).join('; ')}`);
	return { outFile: params.outFile, L, stitchWidth, mods: ordered.length,
		tiles: tiles.length, objects: objects.length, levels: levels.length,
		biomes: plans.map(pl => pl.classes.length) };
}

module.exports = { generateMap, buildDictionary, buildAdjacency, solveChunked };
