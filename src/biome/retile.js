/**
 * retile.js - cover a set of blocked cells with obstacle art the way the
 * engine's own RMG does (vendor\vcmi\lib\mapping\ObstacleProxy.cpp,
 * createObstacles + getWeightedObjects).
 *
 * The engine decides WHICH cells are blocked first and only then picks art for
 * them: take a blocked tile, try the biggest obstacles first in every offset
 * that puts one of their blocking cells on that tile, keep the best-scoring
 * placement, and only drop to a smaller size when nothing of this size scores
 * above zero. The result is few large pieces with small ones at the leftovers.
 * Assembling a mass out of whatever fits as it grows gives the opposite mix,
 * which is what the census shows: 2-cell pieces at 4.8x the corpus rate.
 *
 * Scoring is the engine's, term for term:
 *   weight = size + covered - overlap * size
 * where `covered` counts the piece's blocking cells still waiting for art and
 * `overlap` counts cells another retiled piece already covers. A clean fit
 * scores 2*size; one cell of overlap still scores size-1 > 0, which is how the
 * corpus ends up sharing ~8% of its blocking cells between two obstacles
 * (legal: the engine keeps a blocker list per tile, see vmap_overlap.js).
 * A piece may never block a cell outside `allowed` or leave its region, so the
 * blocked set after retiling is exactly the blocked set before it.
 *
 * Tile order: the engine walks an std::unordered_set, i.e. hash order, which is
 * unrelated to geometry. A seeded random permutation stands in for it.
 */
'use strict';

/** Blocking offsets of a mask relative to its anchor (bottom-right), engine geometry. */
function blockedOffsets(mask) {
	const out = [];
	const mh = mask.length;
	for (let i = 0; i < mh; i++) {
		const row = String(mask[i]);
		for (let j = 0; j < row.length; j++)
			if ('BHAT'.includes(row[j]))
				out.push([-(row.length - 1 - j), -(mh - 1 - i)]);
	}
	return out;
}

/**
 * Group templates by blocking size, biggest first. Each entry needs
 * {type, animation, mask}; anything with a visitable cell is refused, since
 * scenery that a hero can visit is not scenery. `dedupe` false keeps repeats:
 * the engine draws sets with replacement and a set drawn twice puts its
 * templates in the size group twice, which doubles their odds.
 */
function sizeGroups(templates, dedupe = true) {
	const bySize = new Map();
	const seen = new Set();
	for (const t of templates) {
		const mask = t.mask.map(String);
		if (mask.some(r => /[AT]/.test(r))) continue;
		const key = t.animation.toLowerCase() + '|' + mask.join('/');
		if (dedupe && seen.has(key)) continue;
		seen.add(key);
		const offs = blockedOffsets(mask);
		if (!offs.length) continue;
		const e = { type: t.type, animation: t.animation, mask, offs };
		// a mod's obstacle can be a subtype of its own (core's are all "object")
		if (t.subtype && t.subtype !== 'object') e.subtype = t.subtype;
		if (!bySize.has(offs.length)) bySize.set(offs.length, []);
		bySize.get(offs.length).push(e);
	}
	return [...bySize.entries()].sort((a, b) => b[0] - a[0]);
}

function shuffle(arr, rng) {
	const a = arr.slice();
	for (let i = a.length - 1; i > 0; i--) {
		const j = (rng() * (i + 1)) | 0;
		const t = a[i]; a[i] = a[j]; a[j] = t;
	}
	return a;
}

/**
 * Cover every cell with allowed[c] === 1 using art from groupsFor(region[c]).
 *
 *   W, H        level size
 *   allowed     Uint8Array(W*H): 1 where a piece may block
 *   region      Int32Array(W*H): a piece's blocking cells must share one id
 *   groupsFor   region id -> sizeGroups(...) result (cache it; called often)
 *   rng         () => [0,1)
 *
 * Returns { placed: [{x, y, type, animation, mask, cells}], uncovered: [c] }.
 * `uncovered` are cells no piece could reach without leaving the allowed set;
 * the caller decides what to do with them (the engine leaves them bare).
 */
function retile({ W, H, allowed, region, groupsFor, rng, refuse = null, onPlace = null }) {
	const N = W * H;
	// 0 = not ours, 1 = waiting for art, 2 = covered
	const state = new Uint8Array(N);
	const order = [];
	for (let c = 0; c < N; c++) if (allowed[c]) { state[c] = 1; order.push(c); }
	const scan = shuffle(order, rng);
	const placed = [], uncovered = [];
	// Variety (the player, 2026-10-03, a giant map: "a lot of terrain blocker repetition that looks really bad...we need to ensure
	// variety and as much random variation as possible along borders"): a piece's score loses half its size for each
	// piece of the same art already anchored within REP_R tiles, so four twins near by score it out and another piece or
	// size takes the spot. Our masses are bigger and more solid than the engine's, so its own scoring alone stamped one
	// best-fitting piece across them (decorrepeat.js on a giant map: 21 of one piece within 6 tiles; the engine's worst 9).
	// VMAPGEN_DECOR_REPEAT sets the penalty per twin as a share of size (0.5; 0 off), VMAPGEN_DECOR_REPEAT_R the reach (6).
	const REP = Number(process.env.VMAPGEN_DECOR_REPEAT ?? 0.5), REP_R = Number(process.env.VMAPGEN_DECOR_REPEAT_R || 6);
	const bucket = new Map(), BK = 8;
	const bkey = (x, y) => ((y / BK) | 0) * 100000 + ((x / BK) | 0);
	const twins = (anim, ax, ay) => {
		if (!REP) return 0;
		let n = 0;
		for (let by = ((ay - REP_R) / BK) | 0; by <= ((ay + REP_R) / BK | 0); by++)
			for (let bx = ((ax - REP_R) / BK) | 0; bx <= ((ax + REP_R) / BK | 0); bx++)
				for (const q of bucket.get(by * 100000 + bx) || [])
					if (q.anim === anim && Math.abs(q.x - ax) <= REP_R && Math.abs(q.y - ay) <= REP_R) n++;
		return n;
	};

	for (const t of scan) {
		if (state[t] !== 1) continue;
		const tx = t % W, ty = (t / W) | 0, reg = region[t];
		const groups = groupsFor(reg) || [];
		let maxWeight = -Infinity;
		let cands = [];
		for (const [size, temps] of groups) {
			for (const e of shuffle(temps, rng)) {
				for (const [odx, ody] of e.offs) {
					// anchor so that this blocking offset lands on t
					const ax = tx - odx, ay = ty - ody;
					if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
					let cb = 0, ov = 0, ok = true;
					for (const [dx, dy] of e.offs) {
						const x = ax + dx, y = ay + dy;
						if (x < 0 || y < 0 || x >= W || y >= H) { ok = false; break; }
						const c = y * W + x;
						if (!allowed[c] || region[c] !== reg) { ok = false; break; }
						if (state[c] === 1) cb++; else ov++;
					}
					if (!ok || (refuse && refuse(e, ax, ay))) continue;
					const weight = size + cb - ov * size - (REP ? REP * size * twins(e.animation, ax, ay) : 0);
					if (weight > maxWeight) {
						maxWeight = weight;
						cands = [[e, ax, ay]];
						if (weight > 0) break;
					} else if (weight === maxWeight) cands.push([e, ax, ay]);
				}
			}
			if (maxWeight > 0) break;
		}
		if (!cands.length) { uncovered.push(t); continue; }
		const [e, ax, ay] = cands[(rng() * cands.length) | 0];
		const cells = [];
		for (const [dx, dy] of e.offs) {
			const c = (ay + dy) * W + (ax + dx);
			state[c] = 2;
			cells.push(c);
		}
		if (REP) { const k = bkey(ax, ay); if (!bucket.has(k)) bucket.set(k, []); bucket.get(k).push({ anim: e.animation, x: ax, y: ay }); }
		placed.push({ x: ax, y: ay, type: e.type, animation: e.animation,
			mask: e.mask, cells, ...(e.subtype ? { subtype: e.subtype } : {}) });
		if (onPlace) onPlace(e, ax, ay);
	}
	return { placed, uncovered };
}

/*
 * The engine's obstacle sets, snapshotted by `! LLM Files\Tools\
 * build_decor_sets.js` from config/biomes.json joined with harvested masks.
 * terrain -> objectType -> [{name, factions, templates}].
 */
let SETS = {};
try { SETS = require('./decor.sets.json').sets || {}; } catch (e) { SETS = {}; }

/*
 * The mods' own obstacle sets, added for each map from the asset index
 * (generate.js): a mod declares them in its "biomes" files exactly as core
 * does in config/biomes.json, for core terrains (HotA's palms and dunes on
 * sand, glaciers on snow) and for its own. The engine keeps one list per
 * object type, core's sets first and then each mod's in load order, and a
 * zone draws from them all alike. Same shape as SETS; cleared before each map
 * so one install's sets never reach a map made for another in this process.
 */
let MOD_SETS = {};
function registerModSet(terrain, objectType, set) {
	const byType = MOD_SETS[terrain] || (MOD_SETS[terrain] = {});
	(byType[objectType] || (byType[objectType] = [])).push(set);
}
/** The game's own sets a mod's patch changed, by name (S744): in place of the snapshot's set of that name. terrains: short codes; none, and the set is gone. */
let CHANGED = new Map();
function changeCoreSet(name, { type, terrains, factions, templates }) { CHANGED.set(name, { type, terrains: new Set(terrains), set: { name, factions, templates } }); }
function coreSets(terrain) {
	const own = SETS[terrain]; if (!CHANGED.size) return own;
	const out = {}; for (const [t, l] of Object.entries(own || {})) { const left = l.filter(s => !CHANGED.has(s.name)); if (left.length) out[t] = left; }
	for (const c of CHANGED.values()) if (c.terrains.has(terrain) && c.set.templates.length) (out[c.type] = out[c.type] || []).push(c.set);
	return Object.keys(out).length ? out : own && {};
}
function clearModSets() { MOD_SETS = {}; CHANGED = new Map(); }
/** H3's own obstacle templates by def name (lowercase), from the core sets' snapshot: what a mod's set may name. */
function coreSetTemplates() {
	const out = new Map();
	for (const byType of Object.values(SETS))
		for (const list of Object.values(byType))
			for (const s of list)
				for (const t of s.templates || [])
					if (!out.has(t.animation.toLowerCase())) out.set(t.animation.toLowerCase(), t);
	return out;
}
function setsFor(terrain) {
	const core = coreSets(terrain), mods = MOD_SETS[terrain];
	if (!mods) return core;
	const out = {};
	for (const t of new Set([...Object.keys(core || {}), ...Object.keys(mods)]))
		out[t] = [...((core && core[t]) || []), ...(mods[t] || [])];
	return out;
}

/** The sets of a ground, or, where a mod's ground names none, its loose pieces (decor.js terrainDecorTemplates, as zoneTemplates takes them) with one set to a type. */
function setsOrPieces(terrain) {
	const S = setsFor(terrain);
	if (S && Object.values(S).some(l => l.length)) return S;
	const out = {};
	for (const t of require('./decor').terrainDecorTemplates(terrain)) (out[t.type] = out[t.type] || [{ templates: [] }])[0].templates.push(t);
	return Object.keys(out).length ? out : null;
}

const nextInt = (lo, hi, rng) => lo + ((rng() * (hi - lo + 1)) | 0);   // inclusive, as vstd::RNG
const nextItem = (arr, rng) => arr[(rng() * arr.length) | 0];
/** One of some sets, each as likely as it has pieces: so every piece is as likely as the next, whoever brought it (the player, S744: "INCLUDED AT THE SAME PROBABILITY OF APPEARANCE"). size(set): how many it has. */
const bySize = (sets, rng, size = s => (s.templates || []).length || 1) => { let v = rng() * sets.reduce((a, s) => a + size(s), 0); for (const s of sets) if ((v -= size(s)) < 0) return s; return sets[sets.length - 1]; };

/**
 * One zone's obstacle templates, drawn the way ObstacleProxy::prepareBiome
 * draws them: one mountain set, one or two tree sets, one lake-or-crater set,
 * one or two rock sets, one to (3 - rock sets) plant sets, then three to five
 * small sets from structures and animals topped up with "other". Tree, rock and
 * plant sets are drawn with replacement, as nextItem does. Fewer than three
 * sets falls back to every obstacle for the terrain ("old method").
 *
 * Faction-gated sets are left out: the engine offers them only to zones whose
 * town faction matches, core has one (swampTreesOnGrass, fortress), and our
 * zones carry no faction outside the player starts.
 */
function zoneTemplates(terrain, rng) {
	const S = setsFor(terrain);
	if (!S) return require('./decor').terrainDecorTemplates(terrain);
	const open = list => (list || []).filter(s => !s.factions || !s.factions.length);
	const chosen = [];
	const mountains = open(S.mountain);
	if (mountains.length) chosen.push(bySize(mountains, rng));
	const trees = open(S.tree);
	for (let i = 0, n = Math.min(trees.length, nextInt(1, 2, rng)); i < n; i++)
		chosen.push(bySize(trees, rng));
	const large = [...open(S.lake), ...open(S.crater)];
	if (large.length) chosen.push(bySize(large, rng));
	const rocks = open(S.rock);
	const rockCount = Math.min(rocks.length, nextInt(1, 2, rng));
	for (let i = 0; i < rockCount; i++) chosen.push(bySize(rocks, rng));
	const plants = open(S.plant);
	for (let i = 0, n = Math.min(plants.length, nextInt(1, Math.max(3 - rockCount, 2), rng)); i < n; i++)
		chosen.push(bySize(plants, rng));
	const maxSmall = Math.min(5, Math.max(3, 9 - chosen.length));
	let small = nextInt(3, maxSmall, rng);
	const smallSets = shuffle([...open(S.structure), ...open(S.animal)], rng);
	const other = shuffle(open(S.other), rng);
	while (small > 0) {
		if (smallSets.length) { chosen.push(smallSets.pop()); small--; }
		else if (!other.length) break;
		if (small > 0 && other.length) { chosen.push(other.pop()); small--; }
	}
	if (chosen.length < 3)
		return Object.values(S).flat().flatMap(s => s.templates);
	return chosen.flatMap(s => s.templates);
}

/**
 * Re-cover one level's scenery with engine-style obstacle art.
 *
 *   objects        the plan's object list (other levels pass through untouched)
 *   zone, biomeTerrain  cell -> zone id, zone id -> terrain short code
 *   isScenery(o)   which objects are art the retile may replace
 *   blockingCells(tpl, x, y) -> [[x, y], ...]
 *   entry(type, x, y, l, tpl) -> a new object
 *
 * water: the level's water mask, whose tiles are never covered. Cells a functional object also blocks stay with that object. A cell no set
 * can cover without leaving its zone keeps the original piece that covered it,
 * so the blocked set after is exactly the blocked set before.
 */
function retileLevel({ objects, zone, biomeTerrain, W, H, l, rng, isScenery,
	blockingCells, entry, water = null }) {
	const N = W * H;
	const keep = new Uint8Array(N), allowed = new Uint8Array(N);
	const scenery = [], rest = [];
	for (const o of objects)
		((o.l || 0) === l && isScenery(o) ? scenery : rest).push(o);
	const mark = (o, arr) => {
		for (const [x, y] of blockingCells(o.template, o.x, o.y))
			if (x >= 0 && y >= 0 && x < W && y < H) arr[y * W + x] = 1;
	};
	for (const o of rest) if ((o.l || 0) === l) mark(o, keep);
	for (const o of scenery) mark(o, allowed);
	// a piece that hung a tile over the shore: the water stays bare, no one-tile land piece is laid on it (S192)
	for (let c = 0; c < N; c++) if (keep[c] || (water && water[c])) allowed[c] = 0;

	const region = Int32Array.from(zone);
	// A zone draws its obstacle sets once per DECOR_SET_AREA tiles (VMAPGEN_DECOR_SET_AREA, 2500): the engine draws once
	// whatever the zone's size, which is variety enough for its zones at the template's own sizes (about 1500 to 2800
	// tiles at XL) and far too little for a giant map's (5000 to 8000), where a handful of pieces covered every mass
	// (the player, 2026-10-03). At XL a zone still draws once, as the engine's do.
	const AREA = Number(process.env.VMAPGEN_DECOR_SET_AREA || 2500);
	const areaOf = new Map();
	for (let c = 0; c < N; c++) areaOf.set(zone[c], (areaOf.get(zone[c]) || 0) + 1);
	const cache = new Map();
	const groupsFor = z => {
		if (!cache.has(z)) {
			const rounds = Math.max(1, Math.round((areaOf.get(z) || 0) / AREA));
			const temps = [];
			for (let i = 0; i < rounds; i++) temps.push(...zoneTemplates(biomeTerrain[z], rng));
			cache.set(z, sizeGroups(temps, false));
		}
		return cache.get(z);
	};
	// No piece drawn over a building's body: a piece whose picture would cover a quarter or more of the opaque pixels on the own tiles of a
	// building drawn before it (a bottom row above the piece's) is refused, as footprintFits refuses a building (content.js artStacks): on the player's
	// map seed 1479105351, 8 of the buildings a quarter or more under another picture were under a mountain, a tree or a palm after the
	// building rule (the Opus Reviewer, 2026-10-23). VMAPGEN_ART_STACK=0 off.
	let refuse = null;
	// every opaque pixel of every building's picture by tile, for the whole-picture rule in refuse below (isBuilding: visitable art that is not a pickup, a stack or a town)
	let fullPix = null;
	const fullPx = new Map();
	const fullCum = new Map();   // the pixels of each building's picture the pieces placed so far already cover (onPlace)
	if (process.env.VMAPGEN_ART_STACK !== '0' && process.env.VMAPGEN_ART_FULL !== '0') {
		const { isBuilding, artPix } = require('./content');
		fullPix = new Map();
		const pcount = x => { let v = x >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
		for (const o of rest) {
			if ((o.l || 0) !== l || !isBuilding(o.template)) continue;
			let px = 0;
			for (const [dx, dy, rows] of artPix(o.template)) {
				const x = o.x + dx, y = o.y + dy;
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				for (let i = 0; i < 32; i++) px += pcount(rows[i]);
				const c = y * W + x;
				if (!fullPix.has(c)) fullPix.set(c, []);
				fullPix.get(c).push({ o, rows });
			}
			fullPx.set(o, px);
		}
	}
	if (process.env.VMAPGEN_ART_STACK !== '0') {
		const { isBuilding, artPix } = require('./content');
		const bodyPix = new Map(), bodyPx = new Map();
		for (const o of rest) {
			if ((o.l || 0) !== l || !isBuilding(o.template)) continue;
			const body = new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x));
			let px = 0;
			for (const [dx, dy, rows] of artPix(o.template)) {
				const x = o.x + dx, y = o.y + dy, c = y * W + x;
				if (x < 0 || y < 0 || x >= W || y >= H || !body.has(c)) continue;
				for (let i = 0; i < 32; i++) { let v = rows[i] >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); px += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
				if (!bodyPix.has(c)) bodyPix.set(c, []);
				bodyPix.get(c).push({ o, rows });
			}
			bodyPx.set(o, px);
		}
		refuse = (e, ax, ay) => {
			const over = new Map();
			for (const [dx, dy, rows] of artPix({ animation: e.animation, mask: e.mask })) {
				const x = ax + dx, y = ay + dy;
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				for (const b of bodyPix.get(y * W + x) || []) {
					if (b.o.y >= ay) continue;
					let n = 0;
					for (let i = 0; i < 32; i++) { let v = (rows[i] & b.rows[i]) >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); n += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
					over.set(b.o, (over.get(b.o) || 0) + n);
				}
			}
			for (const [o, n] of over) if (n >= (bodyPx.get(o) || Infinity) / 4) return true;
			// and the building's whole picture, not its body tiles alone: a tall picture reaches up over tiles that are not its body, and a piece south of it
			// covers that part (the player, 2026-11-17, S298, Coldshadow seed 6: the Alchemist's Lab sharing six of nine picture cells with two dead trees and a crater;
			// about ten buildings a 144x144 two-level map under scenery by half a tile or more). A piece drawn after the building that covers a tenth of its
			// opaque pixels is refused, the pass takes another tile or a smaller piece. VMAPGEN_ART_FULL=0 is the body rule only.
			if (fullPix) {
				const cov = new Map();
				for (const [dx, dy, rows] of artPix({ animation: e.animation, mask: e.mask })) {
					const x = ax + dx, y = ay + dy;
					if (x < 0 || y < 0 || x >= W || y >= H) continue;
					for (const b of fullPix.get(y * W + x) || []) {
						// a piece on the building's own row can be drawn after it too (the stock order is the blocked-tile rule, then the row, then the file order, and the
						// scenery is written after the buildings): 60 of 123 buildings under scenery on 8 Coldshadow maps had the covering piece on their row
						if (b.o.y > ay) continue;
						let n = 0;
						for (let i = 0; i < 32; i++) { let v = (rows[i] & b.rows[i]) >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); n += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
						cov.set(b.o, (cov.get(b.o) || 0) + n);
					}
				}
				// one piece covering a tenth of the picture, or the pieces together past a budget of 400 pixels (under half a tile, the overlap scanner's own floor is 512) or a
				// twentieth of it: Coldshadow's big buildings (a Dragon Utopia, 12,000 pixels) sat under three or four pieces of 8 percent each
				for (const [o, n] of cov) if (n >= (fullPx.get(o) || Infinity) / 10 || n + (fullCum.get(o) || 0) > Math.min(400, (fullPx.get(o) || Infinity) / 20)) return true;
			}
			return false;
		};
	}
	// No piece drawn over a pickup (the Opus Reviewer, 2026-11-10, left-widen row a: "a decor or object picture may not cover a quarter or more of a pickup's picture; the pass picks another
	// tile or a smaller piece"): the pickups' opaque pixels by tile, and a piece anchored south of a pickup (the south-first order, pictures.js drawnBeforeR2b) that would cover a quarter
	// or more of one is refused, as the building rule above. On cold108 seed 32 58 of 111 walled piles were hidden a quarter or more, 25 by mountains and 15 by oak trees; declipPictures
	// skips a walled pile by design, so the cause is here. VMAPGEN_DECOR_OVER_LOOT=0 off.
	if (process.env.VMAPGEN_DECOR_OVER_LOOT !== '0' && process.env.VMAPGEN_TALL_ART !== '0') {
		const { artPix } = require('./content');
		const LOOT = /^(resource|randomResource|treasureChest|randomArtifact\w*|artifact|campfire|seaChest|flotsam|spellScroll|pandoraBox|prison)$/;
		const pc = x => { let v = x >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
		const pop = rows => { let n = 0; for (let i = 0; i < 32; i++) n += pc(rows[i]); return n; };
		const lootPix = new Map(), lootPx = new Map();
		for (const o of rest) {
			if ((o.l || 0) !== l || !LOOT.test(o.type) || !o.template || !o.template.animation) continue;
			let px = 0;
			for (const [dx, dy, rows] of artPix(o.template)) {
				const x = o.x + dx, y = o.y + dy;
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				px += pop(rows);
				const c = y * W + x;
				if (!lootPix.has(c)) lootPix.set(c, []);
				lootPix.get(c).push({ o, rows });
			}
			lootPx.set(o, px);
		}
		if (lootPix.size) {
			const before = refuse;
			let refused = 0, calls = 0, maxr = 0;
			refuse = (e, ax, ay) => {
				if (before && before(e, ax, ay)) return true;
				const over = new Map();
				for (const [dx, dy, rows] of artPix({ animation: e.animation, mask: e.mask })) {
					const x = ax + dx, y = ay + dy;
					if (x < 0 || y < 0 || x >= W || y >= H) continue;
					for (const b of lootPix.get(y * W + x) || []) {
						if (b.o.y >= ay) continue;
						let n = 0;
						for (let i = 0; i < 32; i++) n += pc(rows[i] & b.rows[i]);
						if (n) over.set(b.o, (over.get(b.o) || 0) + n);
					}
				}
				calls++; for (const [o, n] of over) { const r = n / (lootPx.get(o) || Infinity); if (r > maxr) maxr = r; }
				for (const [o, n] of over) if (n >= (lootPx.get(o) || Infinity) / 4) { refused++; return true; }
				return false;
			};
			if (process.env.VMAPGEN_DECOR_TRACE) process.on('exit', () => console.error(`[decor] level ${l}: pieces refused over a pickup ${refused}, calls ${calls}, loot ${lootPix.size} tiles, max share ${maxr.toFixed(2)}`));
		}
	}
	// every piece placed adds its overlap to the buildings it lies over, for the budget in refuse
	const onPlace = fullPix ? (e, ax, ay) => {
		const { artPix } = require('./content');
		for (const [dx, dy, rows] of artPix({ animation: e.animation, mask: e.mask })) {
			const x = ax + dx, y = ay + dy;
			if (x < 0 || y < 0 || x >= W || y >= H) continue;
			for (const b of fullPix.get(y * W + x) || []) {
				if (b.o.y > ay) continue;
				let n = 0;
				for (let i = 0; i < 32; i++) { let v = (rows[i] & b.rows[i]) >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); n += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; }
				if (n) fullCum.set(b.o, (fullCum.get(b.o) || 0) + n);
			}
		}
	} : null;
	// a before and after of one scenery rule must differ in the scenery alone: VMAPGEN_RETILE_OWN_RNG=1 gives the retile its own random stream (one draw from the shared one,
	// whatever the pieces drawn), so a rule that refuses more pieces draws more or fewer numbers without moving the passes after it (S298, the player: "they are different map generations"). A proof switch, off by default.
	let rr = rng;
	if (process.env.VMAPGEN_RETILE_OWN_RNG === '1') {
		let s = (rng() * 4294967296) >>> 0;
		rr = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
	}
	const r = retile({ W, H, allowed, region, groupsFor, rng: rr, refuse, onPlace });

	const unc = new Set(r.uncovered);
	const kept = unc.size ? scenery.filter(o => blockingCells(o.template, o.x, o.y)
		.some(([x, y]) => x >= 0 && y >= 0 && x < W && y < H && unc.has(y * W + x))) : [];
	const placed = r.placed.map(p =>
		entry(p.type, p.x, p.y, l, { animation: p.animation, mask: p.mask }, p.subtype || 'object'));
	if (process.env.VMAPGEN_DECOR_TRACE) {
		// which pass each piece came from: the retile's own, kept where no set fits, or never scenery to it
		const tally = (list, f) => { const m = new Map(); for (const o of list) { const k = String((o.template && o.template.animation) || o.animation || '?').split('/').pop(); m.set(k, (m.get(k) || 0) + 1); } return [...m].sort((x, y) => y[1] - x[1]).slice(0, 6).map(([k, v]) => `${k}:${v}`).join(' '); };
		const restScen = rest.filter(o => (o.l || 0) === l && o.template && o.template.mask && !o.template.mask.some(r2 => /[AT]/.test(r2)));
		console.error(`[decor] level ${l}: retiled ${tally(r.placed)} | kept ${tally(kept)} | untouched non-visitable ${tally(restScen)}`);
		if (process.env.VMAPGEN_DECOR_TRACE === 'kept') for (const o of kept) console.error(`[decor-kept] L${l} (${o.x},${o.y}) ${o.type} ${String((o.template && o.template.animation) || '').split('/').pop()}`);
		// where single-tile pieces come from: the blocked clusters handed in (8-way) by size, against the pieces placed by size
		const seen = new Uint8Array(N), comp = { 1: 0, 2: 0, '3-4': 0, '5-8': 0, '9+': 0 }, pcs = { 1: 0, 2: 0, '3-4': 0, '5-8': 0, '9+': 0 };
		const bin = n => n === 1 ? 1 : n === 2 ? 2 : n <= 4 ? '3-4' : n <= 8 ? '5-8' : '9+';
		for (let c = 0; c < N; c++) {
			if (!allowed[c] || seen[c]) continue;
			let n = 0; const q = [c]; seen[c] = 1;
			while (q.length) {
				const k = q.pop(); n++;
				const x = k % W, y = (k / W) | 0;
				for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
					const u = x + dx, v = y + dy;
					if (u < 0 || v < 0 || u >= W || v >= H) continue;
					const m = v * W + u;
					if (allowed[m] && !seen[m]) { seen[m] = 1; q.push(m); }
				}
			}
			comp[bin(n)]++;
		}
		for (const p of r.placed) pcs[bin(blockedOffsets(p.mask).length)]++;
		console.error(`[decor] level ${l}: blocked clusters handed in ${JSON.stringify(comp)} | pieces placed ${JSON.stringify(pcs)}`);
	}
	return { objects: [...rest, ...kept, ...placed], before: scenery.length,
		after: kept.length + placed.length, kept: kept.length };
}

module.exports = { retile, retileLevel, zoneTemplates, sizeGroups, blockedOffsets,
	registerModSet, changeCoreSet, clearModSets, coreSetTemplates, setsFor, setsOrPieces, bySize };
