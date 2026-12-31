/**
 * terrainArt.js - the art a building has on the ground it stands on.
 *
 * the player, 2026-09-30: a frost well and a lean-to on dirt and lava biomes. The game gives most
 * buildings one template per ground (a frost well for snow, a plain one for grass, a
 * rough one for lava and caves) and some have no template for a ground at all (the
 * lean-to is snow only). The harvest behind economy.templates.json kept one art per type,
 * so a type stood on any ground in whatever art it had kept.
 *
 * objectTerrains.json (tools/harvest_object_terrains.js) holds, for every art the 71 real
 * maps carry, how many times it stood on each core terrain. artFor() answers a placement
 * with the art real maps put on that ground, drawn by how often they did, or null when
 * real maps never put the type there.
 */
'use strict';

const FILE = require('./objectTerrains.json');
// the special buildings' art (S350, tools/harvest_special_art.js: hill forts, signs, cartographers, one-way monoliths) joins the table, new animations only
let SPECIAL_ART = {};
try { SPECIAL_ART = require('./special.art.json').art || {}; } catch (e) { /* the file is optional */ }
const DATA = { ...SPECIAL_ART, ...FILE.art };
const TOTAL = Object.values(FILE.totals || {}).reduce((a, b) => a + b, 0) || 1;

// the two-letter codes of the core terrains (config/terrains.json shortIdentifier)
const CORE = { dt: 'dirt', sa: 'sand', gr: 'grass', sn: 'snow', sw: 'swamp', rg: 'rough', sb: 'subterra', lv: 'lava' };

const byType = new Map();               // "type|subtype" -> arts
for (const [anim, e] of Object.entries(DATA)) {
	const k = `${e.type}|${e.subtype}`;
	if (!byType.has(k)) byType.set(k, []);
	byType.get(k).push({ anim, mask: e.mask, visitableFrom: e.visitableFrom, n: e.n, terrains: e.terrains });
}

// A type seen fewer times than this has no say: too few to tell a rule from a stray.
const MIN_SEEN = 20;
// On one ground at least this many times, or this share of its sightings, to count as allowed there.
const MIN_ON = 2, MIN_SHARE = 0.02;
// the sightings real maps would have given it on that ground, had it stood there as often as anything
const MIN_CHANCE = 3;

/**
 * short: the zone's terrain code ('gr', 'lv', ...); anything that is not a core terrain (a mod's)
 * has no data and keeps the art asked for.
 * Returns the template {animation, mask, visitableFrom} to place, the one given when nothing is
 * known, or null when real maps never stood this type on that ground.
 */
function artFor(type, subtype, tpl, short, rng, keepOwn = true) {
	// a mod's ground answers as the core ground it is nearest (setKin); what the corpus refuses there falls back to the mod-ground rule
	// the kin's draws come from a stream of their own (KIN_RNG) and the old answer is drawn as before, so the shared stream moves exactly as it
	// did and the fix changes art only (the Reviewer, 2026-11-03: the shared draws moved 2,571 of 2,846 objects on the player's seed)
	if (false && !CORE[short] && KIN.has(short)) { const old = modGroundArt(type, tpl, byType.get(`${type}|${subtype || 'object'}`) || byType.get(`${type}|${type}`), rng); if (old === null) return null; const r = artFor(type, subtype, tpl, KIN.get(short).short, KIN_RNG, false); return r === null ? old : r; }
	const terrain = CORE[short];
	const arts = byType.get(`${type}|${subtype || 'object'}`) || byType.get(`${type}|${type}`);
	if (!terrain) return modGroundArt(type, tpl, arts, rng);
	if (!arts) return gameTable(type, tpl, terrain);
	const seen = arts.reduce((a, x) => a + x.n, 0);
	if (seen < MIN_SEEN) return gameTable(type, tpl, terrain);
	const ok = arts.map(a => ({ a, w: allowed(a, terrain) })).filter(x => x.w > 0);
	// a ground the type never stood on counts against it only when real maps gave it the chance: a type
	// seen 40 times has no say about a ground that carries 1 object in 100
	if (!ok.length) return seen * ((FILE.totals || {})[terrain] || 0) / TOTAL >= MIN_CHANCE ? null : tpl;
	// the art asked for is kept when real maps stand it on this ground
	// (on a mod ground, answered as its kin, the art is drawn by how often real maps stood each on the kin: the grass ore pit stands on rough now and then, and kept as asked it was still most of plateau's mines)
	const own = keepOwn && tpl && tpl.animation ? ok.find(x => x.a.anim === String(tpl.animation).toLowerCase()) : null;
	if (own) return tpl;
	let roll = rng() * ok.reduce((s, x) => s + x.w, 0);
	for (const x of ok) { roll -= x.w; if (roll <= 0) return { animation: x.a.anim, mask: x.a.mask, visitableFrom: x.a.visitableFrom }; }
	const x = ok[0];
	return { animation: x.a.anim, mask: x.a.mask, visitableFrom: x.a.visitableFrom };
}


// Where the corpus has no say (a type seen fewer than MIN_SEEN times, or never), the game's own table does: an art OBJECTS.TXT lists keeps
// to the grounds its rows name, as the engine's canBePlacedAt does; an art it does not list (a mod's) stays as asked. the player, 2026-10-22: "Oasis
// in dirt, where it shouldnt be" (the oasis AVXosis0 is sand only there; the corpus had six sightings). VMAPGEN_ART_GAME_TABLE=0 off.
let ART_TERRAINS;
// the pickups' rows name dirt only, and the game places them on every ground (the corpus: gold, ore, scrolls, random artifacts everywhere)
const PICKUP_TYPES = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|seaChest|prison|monster|randomMonster|hero|randomHero)/;
function gameTable(type, tpl, terrain) {
	if (process.env.VMAPGEN_ART_GAME_TABLE === '0' || !tpl || !tpl.animation || PICKUP_TYPES.test(String(type || ''))) return tpl;
	if (ART_TERRAINS === undefined) {
		try { ART_TERRAINS = require('../parser/h3data').h3ArtTerrains(require('./pictures').spriteRoots()); } catch (e) { ART_TERRAINS = new Map(); }
	}
	const set = ART_TERRAINS.get(String(tpl.animation).toLowerCase().replace(/\.def$/, ''));
	return !set || set.has(terrain) ? tpl : null;
}

// Ground a mod adds (highlands, deadland, dunes, wasteland, stardust...) has no corpus data, and an art kept as asked stood a snow
// well in a highlands biome (the player, 2026-10-03/04: "still seeing the frozen well in a highlands biome"; the 72x72 map s28307801 had
// AVXwlsn0, snow only, at (65,65)). The game's rule for ground a template does not name is the template's "any land" case: an art
// the original table lets stand on every land ground. The corpus says which arts those are: one that real maps stood on at least
// NEUTRAL_MIN different core grounds. On mod ground a type keeps its art if that one is neutral, takes a neutral art of the type
// otherwise, and is refused when it has none (the landmark is owed to the next biome). What a map cannot be without (mines,
// towns, dwellings, gates, monoliths) keeps the art it was asked for. VMAPGEN_MOD_GROUND_ART=0 keeps every art as asked.
const NEUTRAL_MIN = 4;
const ESSENTIAL = /^(mine|town|randomTown|creatureGenerator|creatureBank|dragonUtopia|subterraneanGate|monolith|obelisk|shipyard|boat|seerHut|questGuard|borderGate|keymasterTent|prison|spellScroll|artifact|randomArtifact|treasureChest|pandoraBox|resource|campfire|sign|garrison|witchHut|scholar|waterWheel|windmill|mysticalGarden|learningStone)/i;
function neutral(a) {
	return Object.values(a.terrains).filter(c => c >= MIN_ON).length >= NEUTRAL_MIN;
}
function modGroundArt(type, tpl, arts, rng) {
	if (process.env.VMAPGEN_MOD_GROUND_ART === '0' || ESSENTIAL.test(String(type || ''))) return tpl;
	// an art out of a mod's own folder (hota/wasteland/..., hota/deadland/...) was drawn for that mod's ground; only the game's own arts are in question
	if (tpl && /[\/]/.test(String(tpl.animation || ''))) return tpl;
	if (!arts) return tpl;
	const seen = arts.reduce((a, x) => a + x.n, 0);
	if (seen < MIN_SEEN) return tpl;
	const ok = arts.filter(neutral);
	if (!ok.length) return null;
	if (tpl && tpl.animation && ok.some(a => a.anim === String(tpl.animation).toLowerCase())) return tpl;
	const total = ok.reduce((s, a) => s + a.n, 0);
	let roll = rng() * total;
	for (const a of ok) { roll -= a.n; if (roll <= 0) return { animation: a.anim, mask: a.mask, visitableFrom: a.visitableFrom }; }
	return { animation: ok[0].anim, mask: ok[0].mask, visitableFrom: ok[0].visitableFrom };
}

function allowed(art, terrain) {
	const c = art.terrains[terrain] || 0;
	return c >= MIN_ON || c / art.n >= MIN_SHARE ? c : 0;
}

/**
 * suits(type, subtype, short): whether the type has a picture of the base game for that ground, so that it may take another building's place there (R130, S850: a corpse on dirt, a tree of knowledge on snow). A type the tables do not know suits any.
 * The corpse has one picture, for sand and rough ground (Objects.txt; 271 of 305 on 150 originals lie there or underground).
 */
const ONE_PICTURE = { corpse: ['sand', 'rough', 'subterra'] };
function suits(type, subtype, short) {
	const terrain = CORE[short]; if (!terrain) return true; if (ONE_PICTURE[type]) return ONE_PICTURE[type].includes(terrain);
	const arts = byType.get(`${type}|${subtype || 'object'}`) || byType.get(`${type}|${type}`); return !arts || arts.reduce((a, x) => a + x.n, 0) < MIN_SEEN || arts.some(a => !/[/]/.test(a.anim) && allowed(a, terrain));
}

/** True when real maps never stood this art on that ground although it had the chance (the metrics' test). */
function violates(type, subtype, animation, short) {
	const terrain = CORE[short];
	if (!terrain || !animation) return false;
	const arts = byType.get(`${type}|${subtype || 'object'}`) || byType.get(`${type}|${type}`);
	const a = arts && arts.find(x => x.anim === String(animation).toLowerCase());
	if (!a || a.n < MIN_SEEN) return false;
	return allowed(a, terrain) === 0 && a.n * ((FILE.totals || {})[terrain] || 0) / TOTAL >= MIN_CHANCE;
}

// Whether an art stands on enough different core grounds in the corpus to be fit for ground the corpus knows nothing about.
function artNeutral(animation) {
	const a = DATA[String(animation || '').toLowerCase().replace(/\.def$/, '')];
	if (!a) return null;
	return Object.values(a.terrains).filter(c => c >= MIN_ON).length >= NEUTRAL_MIN;
}
const essential = type => ESSENTIAL.test(String(type || ''));

// A mod's ground and the core ground it is nearest (the player, 2026-11-02, item 22: "the map generator is trying to figure out what type of town
// it is and match a generation type to a terrain type it doesn't implicitly know"; the grass ore pit with its green rim stood on plateau,
// a newtown-terrains ground the corpus knows nothing of, because a mine keeps the art it was asked for on mod ground). Read from the
// ground's own terrains.json, no list of mods: a ground that plays a core ground's music is that ground's kin (plateau plays Rough.mp3,
// fiery land Lava.mp3, mead land and terrace Grass.mp3); otherwise the core land ground whose minimap colour is nearest. Water, rock
// and impassable grounds have no kin. VMAPGEN_MOD_GROUND_KIN=0 keeps the old rule (every mod ground answers with the art asked for).
const KIN = new Map();
let KIN_RNG = Math.random;
function setKin(terrains, seed = 1) {
	KIN.clear();
	let h = ((Number(seed) || 1) ^ 0x6b1d3) >>> 0 || 1;
	KIN_RNG = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
	if (process.env.VMAPGEN_MOD_GROUND_KIN === '0' || !terrains) return '';
	const core = new Map();
	for (const [short, t] of terrains) if (CORE[short] && String(t.name || '').startsWith('core:')) core.set(short, t);
	const land = [...core].filter(([short]) => short !== 'sb');
	const said = [];
	for (const [short, t] of terrains) {
		if (CORE[short] || core.has(short) || !(Number(t.moveCost) > 0) || (t.types || []).some(x => /water|rock/i.test(String(x)))) continue;
		const music = new Set((t.music || []).map(m => String(m).toLowerCase().replace(/^.*[\/]/, '')));
		let kin = land.find(([, c]) => (c.music || []).some(m => music.has(String(m).toLowerCase().replace(/^.*[\/]/, ''))));
		let how = 'music';
		if (!kin && Array.isArray(t.minimap)) {
			const pool = (t.allowedLayers || []).some(x => /sub/i.test(String(x))) && !(t.allowedLayers || []).some(x => /surface/i.test(String(x))) ? [...core] : land;
			let bd = Infinity;
			for (const e of pool) { const m = e[1].minimap; if (!Array.isArray(m)) continue; const d = (m[0] - t.minimap[0]) ** 2 + (m[1] - t.minimap[1]) ** 2 + (m[2] - t.minimap[2]) ** 2; if (d < bd) { bd = d; kin = e; } }
			how = 'colour';
		}
		if (!kin) continue;
		KIN.set(short, { short: kin[0], how });
		said.push(`${short}->${CORE[kin[0]]} (${how})`);
	}
	return said.join(', ');
}
const kinOf = short => (KIN.get(short) || {}).short || null;
/**
 * After placement, an object on a mod ground takes its kin's art where that art has the same footprint (mask and visitableFrom), so
 * nothing moves and no other draw changes (the Reviewer, 2026-11-03: drawn during placement, the kin moved 2,491 of 2,846 objects on
 * the player's seed). objects: the map's list; groundAt(o) -> the two-letter ground under its visiting tile; mineArt(subtype, kin) -> the
 * mine template the table gives the kin. painted(o) -> the core ground laid under it after it was placed (a town's patch in an open field, S728: snow pits and
 * sawmills stood white on grass), or null. Returns the number swapped.
 */
function kinSwap(objects, groundAt, mineArt, freeTile = null, painted = null) {
	let n = 0;
	if (!KIN.size && !painted) return 0;
	// the cells that block or are visited, counted from the bottom-right corner as the game anchors a picture; drawn-only cells ('V') may differ,
	// since they move nothing (the rough gold mine and crystal cavern are one drawn row taller than the grass ones; the player item 22). VMAPGEN_KIN_FULL_MASK=1
	// asks for the whole mask as before.
	const solid = m => { const out = []; const h = m.length; for (let r = 0; r < h; r++) { const line = String(m[r]); const w = line.length; for (let c = 0; c < w; c++) if ('BHAT'.includes(line[c])) out.push(`${w - 1 - c},${h - 1 - r},${line[c]}`); } return out.sort().join(';'); };
	const same = (a, b) => (process.env.VMAPGEN_KIN_FULL_MASK === '1' ? JSON.stringify(a.mask) === JSON.stringify(b.mask) : solid(a.mask) === solid(b.mask))
		&& JSON.stringify(a.visitableFrom || null) === JSON.stringify(b.visitableFrom || null);
	// every object's picture cells by level, so a taller art never draws over another object (the Opus Reviewer's condition on item 22)
	const cellsOf = (m, x, y) => { const out = []; const h = m.length; for (let r = 0; r < h; r++) { const line = String(m[r]); for (let c = 0; c < line.length; c++) if (line[c] !== ' ' && line[c] !== '0') out.push(`${x - (line.length - 1 - c)},${y - (h - 1 - r)}`); } return out; };
	// an object a hero uses has a visited cell ('A' or 'T'): a building, a guard, a pickup; scenery (rocks, flowers, lakes) has none and is drawn
	// over freely, as in stock maps
	const used = q => q.template.mask.some(r => /[AT]/.test(String(r)));
	// every cell any used object's picture covers, with the objects there (several may share a cell: flowers drawn over a treasure pile)
	const usedAt = new Map();
	for (const q of objects) if (q && q.template && q.template.mask && used(q)) for (const k of cellsOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!usedAt.has(key)) usedAt.set(key, []); usedAt.get(key).push(q); }
	const coveredBy = (o, mask) => { const mine = new Set(cellsOf(o.template.mask, o.x, o.y)), out = new Set(); for (const k of cellsOf(mask, o.x, o.y)) if (!mine.has(k)) for (const q of usedAt.get(`${o.l || 0}:${k}`) || []) if (q !== o) out.add(q); return [...out]; };
	// a pickup under the taller picture's extra row moves to the nearest free tile within 2 (passable ground, no water, no road, under no other
	// object's picture, outside the new picture), so the right art can stand (the Opus Reviewer on 8302192); a building or a guard stays and so does
	// the old art. VMAPGEN_KIN_MOVE_PICKUP=0 keeps every covered object where it is.
	const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|seaChest|flotsam)/;
	const anyAt = new Map();
	for (const q of objects) if (q && q.template && q.template.mask) for (const k of cellsOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!anyAt.has(key)) anyAt.set(key, []); anyAt.get(key).push(q); }
	// the cells that block or are visited, of every object: a moved pickup lands on none of them (drawn-only scenery may overlap it, as in stock)
	const solidOf = (m, x, y) => { const out = []; const h = m.length; for (let r = 0; r < h; r++) { const line = String(m[r]); for (let c = 0; c < line.length; c++) if ('BHAT'.includes(line[c])) out.push(`${x - (line.length - 1 - c)},${y - (h - 1 - r)}`); } return out; };
	const solidAt = new Map();
	for (const q of objects) if (q && q.template && q.template.mask) for (const k of solidOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!solidAt.has(key)) solidAt.set(key, []); solidAt.get(key).push(q); }
	const unmark = (map, q) => { for (const k of cellsOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`, a = map.get(key); if (a) map.set(key, a.filter(z => z !== q)); } };
	const mark = (map, q) => { for (const k of cellsOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!map.has(key)) map.set(key, []); map.get(key).push(q); } };
	const movePickup = (q, keepOut) => {
		if (!freeTile || process.env.VMAPGEN_KIN_MOVE_PICKUP === '0') return false;
		// a pickup a stack guards keeps that stack within a tile of it (no free loot made by the move)
		const MON = /^(monster|randomMonster)/, near = (m, x, y) => { const [mx, my] = require('./content').stackTile(m); return Math.max(Math.abs(mx - x), Math.abs(my - y)) <= 1; };
		const guards = objects.filter(m => m && (m.l || 0) === (q.l || 0) && MON.test(String(m.type)) && near(m, q.x, q.y));
		for (let r = 1; r <= Number(process.env.VMAPGEN_KIN_MOVE_R || 3); r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
			if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
			const nx = q.x + dx, ny = q.y + dy, cells = cellsOf(q.template.mask, nx, ny);
			const ok = cells.every(k => { const [x, y] = k.split(',').map(Number); return !keepOut.has(k) && freeTile(x, y, q.l || 0) && !(solidAt.get(`${q.l || 0}:${k}`) || []).some(z => z !== q) && !(usedAt.get(`${q.l || 0}:${k}`) || []).some(z => z !== q); });
			if (!ok || !guards.every(m => near(m, nx, ny))) continue;
			unmark(anyAt, q); unmark(usedAt, q); for (const k of solidOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`, z = solidAt.get(key); if (z) solidAt.set(key, z.filter(w => w !== q)); }
			q.x = nx; q.y = ny;
			mark(anyAt, q); mark(usedAt, q); for (const k of solidOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!solidAt.has(key)) solidAt.set(key, []); solidAt.get(key).push(q); }
			return true;
		}
		return false;
	};
	for (const o of objects) {
		if (!o || !o.template || !o.template.animation || /[/]/.test(String(o.template.animation))) continue;
		const g = groundAt(o), k = g && !CORE[g] ? kinOf(g) : g && painted && painted(o) && CORE[g] ? g : null;
		if (!k) continue;
		let cand = null;
		if (o.type === 'mine') {
			// an art the game's data names for this mine on this ground stays (S059; economy.js setModMineArt)
			if (require('./economy').mineFitsGround(o.subtype, g, o.template.animation)) continue;
			cand = mineArt(o.subtype, k);
		}
		else { const r = artFor(o.type, o.subtype, o.template, k, KIN_RNG, false); if (r && r !== o.template) cand = r; }
		if (!cand || !cand.animation || String(cand.animation).toLowerCase() === String(o.template.animation).toLowerCase()) continue;
		if (!same(cand, o.template)) continue;
		// S249 (Opus Map Vision 2026-11-16: a sawmill (91,17) drawn over a sulfur dune on seed 20, 979 px, a windmill over a garden, a ruined tower over an ore pit; 11 buildings still under
		// another's picture on 32 Coldshadow maps): the placement checked the art it had (AVMsawg0), and the kin's art (AVMsawr0) has other pixels with the same blocked cells. A building
		// keeps its art when the kin's covers 512 px or more of another building's and more than the old art did. VMAPGEN_KIN_ART=0 off.
		if (process.env.VMAPGEN_KIN_ART !== '0' && o.template.mask) {
			const C = require('./content');
			if (C.isBuilding(o.template)) {
				const near = objects.filter(q => q && q !== o && (q.l || 0) === (o.l || 0) && q.template && q.template.mask && Math.abs(q.x - o.x) <= 8 && Math.abs(q.y - o.y) <= 8 && C.isBuilding(q.template));
				if (near.some(q => { const nw = C.artOverlapPx(cand, o.x, o.y, q.template, q.x, q.y); return nw >= 512 && nw > C.artOverlapPx(o.template, o.x, o.y, q.template, q.x, q.y); })) { kinSwap.kept = (kinSwap.kept || 0) + 1; continue; }
			}
		}
		if (cand.mask && o.template.mask) {
			const under = coveredBy(o, cand.mask);
			if (under.length) {
				if (!under.every(q => PICKUP.test(String(q.type)))) continue;
				const keepOut = new Set(cellsOf(cand.mask, o.x, o.y));
				let all = true;
				// where one cannot move, the ones already moved go back, and the old art stays
				const back = [];
				for (const q of under) { const at = [q.x, q.y]; if (movePickup(q, keepOut)) back.push([q, at]); else { all = false; break; } }
				if (!all || coveredBy(o, cand.mask).length) { for (const [q, [x, y]] of back.reverse()) { unmark(anyAt, q); unmark(usedAt, q); for (const k of solidOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`, z = solidAt.get(key); if (z) solidAt.set(key, z.filter(w => w !== q)); } q.x = x; q.y = y; mark(anyAt, q); mark(usedAt, q); for (const k of solidOf(q.template.mask, q.x, q.y)) { const key = `${q.l || 0}:${k}`; if (!solidAt.has(key)) solidAt.set(key, []); solidAt.get(key).push(q); } } continue; }
				kinSwap.moved = (kinSwap.moved || 0) + under.length;
			}
		}
		o.template = { ...o.template, animation: cand.animation };
		n++;
	}
	return n;
}

/**
 * The last word on pictures, after every pass that moves or lays something (S671, rulecheck R130): an object on a mod's ground takes that mod's own picture for it where there is one (a deadland wagon, a
 * highlands faerie ring: the corpus knows nothing of those grounds, so only the game's pictures were ever tried), and a pickup a later pass moved onto another of the game's grounds takes one made for it
 * (a snow campfire on sand). The blocked and visited cells stay the same, and the new picture covers nothing the old one left free. objects: the level's; groundAt(o) -> the two-letter ground under its way
 * in; own(o, g) -> the mods' templates of o's kind made for that ground, or []. Returns how many changed.
 */
function groundArt(objects, groundAt, own, rng) {
	const solid = m => { const out = []; for (let r = 0; r < m.length; r++) { const line = String(m[r]); for (let c = 0; c < line.length; c++) if ('BHAT'.includes(line[c])) out.push(`${line.length - 1 - c},${m.length - 1 - r},${line[c]}`); } return out.sort().join(';'); };
	const cellsOf = (m, x, y) => { const out = []; for (let r = 0; r < m.length; r++) { const line = String(m[r]); for (let c = 0; c < line.length; c++) if (line[c] !== ' ' && line[c] !== '0') out.push(`${x - (line.length - 1 - c)},${y - (m.length - 1 - r)}`); } return out; };
	const used = q => q.template.mask.some(r => /[AT]/.test(String(r))), usedAt = new Map();
	for (const q of objects) if (q && q.template && q.template.mask && used(q)) for (const k of cellsOf(q.template.mask, q.x, q.y)) { if (!usedAt.has(k)) usedAt.set(k, []); usedAt.get(k).push(q); }
	const name = a => String(a || '').toLowerCase().replace(/\.def$/, '');
	// every side it is entered from stays one (the middle cell of visitableFrom is the thing's own tile and says nothing)
	const { allowedDirs } = require('./content'), keeps = (was, will) => { const now = new Set(allowedDirs(will).map(String)); return allowedDirs(was).every(d => (!d[0] && !d[1]) || now.has(String(d))); };
	let n = 0;
	for (const o of objects) {
		if (!o || !o.template || !o.template.mask || !o.template.animation || !used(o) || /^(mine|abandonedMine|town|randomTown|monster|randomMonster|hero|randomHero|prison|boat)/.test(o.type)) continue;
		const g = groundAt(o);
		if (!g) continue;
		let cand = null;
		const mods = own(o, g);
		if (mods.length) {
			if (mods.some(t => name(t.animation) === name(o.template.animation))) continue;
			const fit = mods.filter(t => t.mask && solid(t.mask) === solid(o.template.mask) && keeps(o.template, t));
			if (fit.length) cand = fit[(rng() * fit.length) | 0];
		} else if (CORE[g] && /^(resource|randomResource|treasureChest|campfire)$/.test(o.type)) {
			const r = artFor(o.type, o.subtype, o.template, g, rng, true);
			if (r && r !== o.template && solid(r.mask) === solid(o.template.mask)) cand = r;
		}
		if (!cand || !cand.animation || name(cand.animation) === name(o.template.animation)) continue;
		const mine = new Set(cellsOf(o.template.mask, o.x, o.y));
		if (cellsOf(cand.mask, o.x, o.y).some(k => !mine.has(k) && (usedAt.get(k) || []).some(q => q !== o))) continue;
		// S249, as in kinSwap: other pixels with the same cells can draw over a neighbor; a building keeps its picture when the new one covers 512 px or more of another's and more than the old did
		const C = require('./content');
		if (C.isBuilding(o.template) && objects.some(q => { if (!q || q === o || !q.template || !q.template.mask || Math.abs(q.x - o.x) > 8 || Math.abs(q.y - o.y) > 8 || !C.isBuilding(q.template)) return false; const px = C.artOverlapPx(cand, o.x, o.y, q.template, q.x, q.y); return px >= 512 && px > C.artOverlapPx(o.template, o.x, o.y, q.template, q.x, q.y); })) continue;
		o.template ={ ...o.template, animation: cand.animation, mask: cand.mask, ...(cand.visitableFrom ? { visitableFrom: cand.visitableFrom } : {}) };
		n++;
	}
	return n;
}

/** The arts of one type and subtype, the one real maps stand most often first: [{ anim, mask, visitableFrom, n, terrains }] or null (special.js). */
function artsOf(type, subtype) {
	const a = byType.get(`${type}|${subtype || 'object'}`);
	return a ? [...a].sort((x, y) => y.n - x.n) : null;
}

/**
 * Every building, mine and pickup of a finished map in the picture of the ground it stands on (rules R68, R130; the player: "incorrect resource generation in my biome ... needs a systemic fix", "still seeing the frozen well in a highlands biome"):
 * a planned map lays its patches and moves its loot after the pictures were drawn (S779, 2026-12-27: 60 on 16 maps). The first art of the type's own ground whose blocked and visited tiles are the same goes on; one with others where
 * reshape(object, art) says it fits and makes the room. Core grounds only; a mod's art only where the map carries that mod already.
 * wearGround({ objects, groundAt(o), mineArt(subtype, ground), rng, reshape, enters(o, art): whether a hero can still come to it in that picture }) -> { put, left: [object] }
 */
function wearGround({ objects, groundAt, mineArt, rng, reshape = () => false, enters = () => true }) {
	const solid = m => { const out = []; m.forEach((l, r) => [...String(l)].forEach((ch, c, a) => { if ('BHAT'.includes(ch)) out.push(`${a.length - 1 - c},${m.length - 1 - r},${ch}`); })); return out.sort().join(';'); }, low = a => String(a || '').toLowerCase().replace(/\.def$/, '');
	const mods = new Set(objects.map(o => /^([^/]+)[/]/.exec(low(o.template && o.template.animation))).filter(Boolean).map(q => q[1])), have = a => { const q = /^([^/]+)[/]/.exec(low(a)); return !q || mods.has(q[1]); }; let put = 0; const left = [];
	for (const o of objects) {
		if (!o.template || !o.template.animation || !o.template.mask) continue; const g = groundAt(o), on = CORE[g]; if (!on) continue; const now = low(o.template.animation); let can = [];
		if (o.type === 'mine') { if (require('./economy').mineFitsGround(o.subtype, g, o.template.animation)) continue; const t = mineArt(o.subtype, g); if (!t || low(t.animation) === now) continue; can = [t]; }
		else { const arts = byType.get(`${o.type}|${o.subtype || 'object'}`) || byType.get(`${o.type}|${o.type}`), own = arts && arts.find(a => low(a.anim) === now); if (!own || allowed(own, on)) continue; const l = arts.map(a => ({ a, w: allowed(a, on) })).filter(v => v.w && have(v.a.anim)); if (!l.length) { if (Object.keys(own.terrains).length < 3) left.push(o); continue; }
			can = l.map(v => [v.w * (0.5 + rng()), v.a]).sort((a, b) => b[0] - a[0]).map(v => ({ animation: v[1].anim, mask: v[1].mask, visitableFrom: v[1].visitableFrom })); }
		const was = solid(o.template.mask), dirs = JSON.stringify(o.template.visitableFrom || null), /* a picture with the same feet may be entered from fewer sides: an idol on the lowest row, open from above alone, got the one entered from below (seed 649725907, 2026-12-28) */ open = can.filter(a => enters(o, a)), t = open.find(a => solid(a.mask) === was) || open.find(a => reshape(o, a)); if (!t) { left.push(o); continue; }
		o.template = { ...o.template, animation: t.animation, mask: t.mask, ...(t.visitableFrom && JSON.stringify(t.visitableFrom) !== dirs ? { visitableFrom: t.visitableFrom } : {}) }; put++;
	}
	return { put, left };
}

module.exports = { artFor, violates, CORE, artNeutral, essential, setKin, kinOf, kinSwap, groundArt, artsOf, wearGround, suits };
