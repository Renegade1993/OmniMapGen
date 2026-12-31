/**
 * artpass.js - Classic's scenery is laid as hand-made maps lay it (S480, S483), last of all, on exactly the tiles scenery blocks already.
 *
 * the player, S480: "the 10-billion micro biomes being all classic does is 1. not what i asked for; 2. not like classic heroes and; 3. not variable at all"; S483: the micro
 * biomes are the scenery styles that change every few tiles. Read on 100 originals (artstyles.json; the plan is 2026-12-22_S480-plan-classic-scenery.md):
 *  - an original lays its trees and mountains over each other until two to three and a half pictures lie on a tile; the engine's cover, and retile.js after it, mark
 *    an overlap down and end at 1.8, a thin hatch;
 *  - its scenery is mostly trees and mountains, in stands of one kind; ours drew one recipe for every zone, with a lake or crater set always in it;
 *  - one original is wooded and the next is bare rock; ours were all alike.
 * So a map draws one place in the list of the originals, least wooded first, and takes that row's shares on every ground it has; by the map's feel (classicFeel.js; the player,
 * S340: "some should feel exactly like old school heroes, some should feel like VCMI/HOTA nostalgia, but not all") the rows are stock Nostalgia's. How many pictures
 * lie on a tile is drawn from the originals on every map: the thin look is what the player complained of (the lead, 2026-12-22: pack every map).
 *
 * What does not change: which tiles are blocked. No way, guard, reach or start is touched. The same piece near by is marked down (the player, 2026-10-03: "a lot of terrain
 * blocker repetition that looks really bad"), the same kind is wanted. Nothing may hide what a player needs to see: see `spoils` below.
 */
'use strict';

const STYLES = require('./artstyles.json');
const MAKERS = require('./makers.json');
const { blockedOffsets, bySize } = require('./retile');
const { typeFactors } = require('./mapkinds');

const GROWS = /^(mountain|tree|dead)$/, KEYS = STYLES.keys, NEAR = 6, THIN = 307;   // THIN: 30 percent of a tile's 1,024 pixels
// how a tile's place among the mountains is ranked: a step farther from open ground, its stand's luck, the slow wave (S727; set on 20 finished maps against the originals' depths and rims)
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]], SIDE = { fresh: 1, over: 0.6, like: 0.7, hole: 0.8, need: 0.7, mid: 0.6, large: 1.35, four: 3, five: 1, tree4: 4.8 };   // pieces side by side: a tile of its own, one that is taken, how often the makers lay it, a tile left alone; the part of a large mountain that has to be on free tiles; large mountains' feet to a tile of theirs (pilebench.js)
const LINED = 0.7, TREES = 0.25;   // how much a mountain pays for each like it in its row or column, and which part of the usual a large tree pays for its like near by (artagain.js: 27 and 44 of 100 in line)
const [DEEP, LUCK, SLOW, TWIN, SKIRT] = (process.env.VMAPGEN_ART_RANK || '1,2.2,0.2,0.5,0.4').split(',').map(Number);
// a stand of its own luck, and mountains no more than the map drew (S727, 2026-12-24): laid by the row above the woods came out at 6 tiles a tree tile (28 before S727, the originals 17) and mountains 4 to 11 points over the row drawn.
// On 12 maps, two evenly spaced draws each: woods 22, trees at 58 percent of the mountains' rim (originals 59), 32 percent of the tree tiles in groves of 15 and less (40; before 72). null: as Golems Aplenty was accepted
const WOODS = { gap: 4, luck: 4.5, slow: 0.2, skirt: 0 };
/** A template's own pieces (S730): how much a piece's draw by its use counts beside how well it fits where it lies, and what each like piece within six tiles takes off (R128: no row of one picture). */
const [USE, FIT, LIKE, SIZES, ONES] = (process.env.VMAPGEN_ART_USE || '1,1,1.5,10,0.15').split(',').map(Number);
const PATCH = 9, PILE = 3, WISH = 3, STREW = 8, THICK = 0.6;   // how wide a mood of the ground lasts, how far it moves the pictures over its tiles, the liking for a piece with each of its feet, the chance of a single tree or a small thing, and how much thick woods raise it (arb.sh on eight maps: 0.28 to 0.34, asked 0.38, r 0.65 to 0.86)
/** The kind of a piece by its object type; the same words the lists in artstyles.json were made with. */
const kindOf = t => (/mountain|volcano|glacier/i.test(t) ? 'mountain' : /deadVeg/i.test(t) ? 'dead' : /tree|palm|pine|oak|spruce|fir|birch|swampFoliage|willow/i.test(t) ? 'tree'
	: /lake|crater|canyon|tarPit|delta|lavaFlow|sandPit/i.test(t) ? 'lake' : /hill|dune/i.test(t) ? 'hill' : /rock|outcropping|boulder|stalag|mound/i.test(t) ? 'rock'
		: /shrub|flower|mushroom|moss|vine|cactus|mandrake|plant|log|stump/i.test(t) ? 'plant' : 'other');

/**
 * The kind of a piece by the biome entry its set has (VCMI's config/biomes.json and the mods'), then by its object type (S744, the lead: "VCMI's entry first, the type where it is silent"). The entry knows no bare trees and no
 * hills, which the lists in artstyles.json count apart, so within its word the type decides those; "other", "structure" and "animal" say nothing. Tides of War's one-tile rock pillars are mountains by type, HotA's wide dunes hills.
 */
const kindFor = (entry, type) => { const k = kindOf(type); return entry === 'mountain' ? 'mountain' : entry === 'tree' ? (k === 'dead' ? 'dead' : 'tree') : entry === 'lake' || entry === 'crater' ? 'lake' : entry === 'rock' ? (k === 'hill' ? 'hill' : 'rock') : entry === 'plant' ? 'plant' : k; };

/**
 * Scenery by what a piece is, not by a list of types: it blocks, no hero visits it, and it is nothing the game knows as a thing of its own. HotA's glaciers, spruces and dunes have types no list names; kept where the cover
 * had put them, they were 11 percent of the scenery tiles on 20 Classic maps (S727; found by MapGen Dev, whose lootclear.js has the same rule, S731).
 */
const NOT_SCENERY = /^(monster|randomMonster|town|randomTown|mine|abandonedMine|hero|randomHero|monolith|subterraneanGate|riverDelta|prison|garrison|borderGate|borderGuard|questGuard)/;
const isPlainScenery = o => !!(o.template && o.template.mask) && !NOT_SCENERY.test(o.type) && o.template.mask.some(r => /[BH]/.test(r)) && !o.template.mask.some(r => /[AT]/.test(r)) && !o.template.visitableFrom;

const pick = (list, u) => list[Math.min(list.length - 1, Math.floor(u * list.length))];
const bits = x => { let v = x >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

/**
 * What a map draws: { from, wooded, layers, shares(ground) }. shares gives { tree, dead, mountain, lake, hill, rock, plant, other } in percent. A ground the list has no
 * row for (a mod's) takes the row at the same place among all grounds of the list.
 */
function drawStyle(rng, feel = 0) {
	const nostalgia = rng() < feel, wooded = rng(), u = rng(), list = nostalgia ? STYLES.nostalgia : STYLES.originals;
	const all = Object.values(list.grounds).flat().sort((a, b) => a[0] + a[1] - b[0] - b[1]);
	const shares = ground => {
		const rows = list.grounds[ground], row = pick(rows && rows.length >= 4 ? rows : all, wooded), out = {};
		KEYS.forEach((k, i) => { out[k] = row[i]; });
		out.other = Math.max(0, 100 - row.reduce((a, b) => a + b, 0));
		return out;
	};
	return { from: nostalgia ? 'Nostalgia' : 'the originals', wooded, layers: pick(STYLES.originals.layers, u), shares };
}

/**
 * As the makers of the originals of Open Country's kind lay it (makers.json, S752): each ground's shares of the kinds and the pictures on a tile are one of their maps', and the pieces are theirs too. VCMI's sets for a ground
 * leave out 36 percent of the pieces the 127 originals have on dirt and 21 on grass (summer oaks on dirt, mandrakes, flowers, shrubs, stones of another ground): a crop of ours had 26 different pictures in 100 pieces, theirs 39.
 */
function makersStyle(rng, own = null) {
	// how many small things the drawn original has (35 / 85 / 152 pieces of one and two tiles to 1,000): flowers, shrubs and stones by that, the rest goes to its woods and ranges or comes from them
	const few = own ? Math.max(0.4, Math.min(1.7, Math.pow(own.small / 85, 0.8))) : 1, part = out => { if (few === 1) return out; const was = (out.plant || 0) + (out.rock || 0), rest = (out.tree || 0) + (out.mountain || 0) + (out.dead || 0); if (rest <= 0) return out; for (const k of ['plant', 'rock']) out[k] = (out[k] || 0) * few; const f = Math.max(0.3, 1 - was * (few - 1) / rest); for (const k of ['tree', 'mountain', 'dead']) out[k] = (out[k] || 0) * f; return out; };
	const wooded = rng(), u = rng(), all = Object.values(MAKERS.shares).flat().sort((a, b) => a[0] + a[1] - b[0] - b[1]);
	// what the scenery is made of is the drawn original's own mix (characters.json mixes; S752, 2026-12-26): Sangraal's Thief shows 43 stones, 33 low hills and 17 plants in a square of 36x36, ours that followed it 7, 4 and 56, for every ground drew a row of any
	// maker's and only the mountains came to the original's number. A ground the original does not have takes the makers' usual row for it, each kind more or less by what the original has of it
	if (own && own.mix) {
		const mean = rows => MAKERS.keys.map((_, i) => rows.reduce((a, r) => a + r[i], 0) / Math.max(1, rows.length)), usual = mean(all), sum = own.mix.all.reduce((a, b) => a + b, 0) || 1;
		return { from: 'its original', wooded, layers: pick(MAKERS.layers, u), feet: Object.fromEntries(MAKERS.keys.map((k, i) => [k, (own.mix.feet || [])[i] || 1])), shares: ground => { const has = own.mix[ground], rows = MAKERS.shares[ground], base = has || mean(rows && rows.length ? rows : all).map((v, i) => v * (100 * own.mix.all[i] / sum + 0.5) / (usual[i] + 0.5)), t = base.reduce((a, b) => a + b, 0) || 1, out = {}; MAKERS.keys.forEach((k, i) => { out[k] = 100 * base[i] / t; }); out.other = 0; return out; } };
	}
	return { from: 'the makers', wooded, layers: pick(MAKERS.layers, u), shares: ground => { const rows = MAKERS.shares[ground], row = pick(rows && rows.length >= 4 ? rows : all, wooded), out = {}; MAKERS.keys.forEach((k, i) => { out[k] = row[i]; }); out.other = Math.max(0, 100 - row.reduce((a, b) => a + b, 0)); return part(out); } };
}

/**
 * One maker's taste. The table counts what 127 makers laid together, and every map of ours used all of it, a little of each; one maker has his favorites: 22 / 35 / 47 different pictures among 100 pieces, ours 34 / 38 / 43, and what
 * is frequent on one map is missing on the next. So a map weighs every family of pictures and every picture by a factor of its own, the same on all its grounds, the wider the fewer pictures the original has whose character it drew
 * (bodies.js drawCharacter).
 */
function taste(own) {
	const bell = (word, wide) => { let h = own.draw >>> 0; for (const ch of word) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; const next = () => { h = (h + 0x6D2B79F5) >>> 0; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; next(); return Math.exp(wide * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())); };
	const wide = Math.max(0.2, Math.min(1.8, (50 - own.pictures) / 16)); return { piece: a => bell('p' + a, 0.7 * wide), family: f => bell('f' + f, 0.5 + 0.4 * wide) };
}

/** The makers' pieces on a ground: { kind: [set, ...] }, a set to each family of pictures (avlsptr0 to 8 are one), its w how often it is used there, a piece's use 0..1 against the most frequent of its kind, its near the ground it is only laid beside (a snow mountain stands on dirt within four tiles of snow, always: 158 of 158 pieces). null: a ground the originals do not have. */
function makersSets(g, own = null) {
	const on = MAKERS.grounds[g]; if (!on) return null; const by = {}, sets = new Map(), top = {}, like = own ? taste(own) : null;
	// a swamp's trees stand in a square of its water: on sand, snow or lava they are green tiles with hard edges (seed 649725916, a whole wood of 46 on sand; 61 pieces on the 127 originals)
	for (const [animation, n0] of Object.entries(on)) { if (/^avlswmp/i.test(animation) && !/^(sw|gr)$/.test(g)) continue; const n = n0 * (like ? like.piece(animation) : 1);
		const [type, subtype, mask] = MAKERS.pictures[animation], k = kindOf(type), key = `${k}|${type.replace('DUPLICATE', '')}|${animation.replace(/\d+/g, '#')}`, offs = blockedOffsets(mask), lies = [];
		mask.forEach((r, i) => [...r].forEach((q, j) => { if (/[VB]/.test(q)) lies.push([-(r.length - 1 - j), -(mask.length - 1 - i)]); })); const near = (MAKERS.near[g] || {})[animation.replace(/\d+/g, '#')] || null;
		if (!sets.has(key)) { const l = []; l.w = 0; l.own = true; sets.set(key, l); (by[k] = by[k] || []).push(l); }
		const l = sets.get(key); l.push({ type, subtype, animation, mask, offs, lies, px: null, n, near }); l.w += n; top[k] = Math.max(top[k] || 0, n);
	}
	// the families of the map's own original on this ground, as often as they stand there (S893: 90 of the 102 mountains on the grass of When Dragons Clash are the brown ones, ours came out pale green by the taste drawn for the map); a kind it has too few of keeps the drawn taste
	const its = own && own.families && own.families[g], real = new Set(); if (its) for (const [k, ls] of Object.entries(by)) { const n = l => its[l[0].animation.toLowerCase().replace(/\d+/g, '#')] || 0, all = ls.reduce((a, l) => a + n(l), 0), w = ls.reduce((a, l) => a + l.w, 0); if (all < 12) continue; real.add(k); /* a family of less than eight in a hundred stands here and there, it leads no wood: it did, a whole autumn wood in the swamp (seed 649725946) */ for (const l of ls) { l.real = true; l.w = w * (n(l) >= 0.08 * all ? n(l) / all : 0.001); } }
	// a ground on which it has hundreds of pieces and next to none of a kind: those tiles get the kind it has most of there (Shadow Valleys has 4 trees on its lava, ours 24 autumn and green ones: burnt trunks stand there now)
	if (its) { const count = k => (by[k] || []).reduce((a, l) => a + (its[l[0].animation.toLowerCase().replace(/\d+/g, '#')] || 0), 0); if (Object.values(its).reduce((a, b) => a + b, 0) >= 50) { const well = ['dead', 'tree', 'mountain'].filter(q => real.has(q)); for (const [k, to] of ['tree', 'dead', 'hill'].filter(k => by[k] && !real.has(k) && count(k) <= 5).map(k => [k, well[0]])) if (to) { by[k] = by[to].slice(); real.add(k); } } }
	if (like) for (const [key, l] of sets) if (!real.has(key.split('|')[0])) l.w *= like.family(key.split('|')[2]);
	// and some types of small scenery are not on this map's ground at all, as on one original (biome/mapkinds.js): dead trees stand on the grass of 63 of their maps in 100, on every one of ours. A kind keeps at least one set
	if (own) for (const k of Object.keys(by)) { if (real.has(k)) continue; const f0 = typeFactors(own, g, by[k].map(l => [l[0].type, l.w])), has = by[k].map((l, i) => [l, f0[i]]), left = has.filter(v => v[1] > 0); if (!left.length) continue; for (const [l, f] of left) l.w *= f; by[k] = left.map(v => v[0]); }
	// a family that is hardly ever laid there (under 2 percent of its kind) stays out: where nothing else fitted it came as often as any
	for (const k of ['mountain', 'tree', 'dead', 'hill']) if (by[k]) { const all = by[k].reduce((a, l) => a + l.w, 0); by[k] = by[k].filter(l => l.w >= 0.02 * all); }
	for (const [k, ls] of Object.entries(by)) { ls.sort((a, b) => b.w - a.w); for (const l of ls) for (const p of l) p.use = Math.max(0.02, p.n / top[k]); }
	return by;
}

/** A template's own scenery (template-settings.json `scenery`): { layers, shares: { ground: [percent in the order of artstyles.json's keys] } }; a ground it does not name takes the first. */
function styleOf(own) {
	const first = Object.values(own.shares)[0];
	return { from: 'the template\'s original', wooded: 0, layers: own.layers, alike: own.alike, shares: ground => { const row = own.shares[ground] || first, out = {}; KEYS.forEach((k, i) => { out[k] = row[i]; }); out.other = Math.max(0, 100 - row.reduce((a, b) => a + b, 0)); return out; } };
}

/**
 * The pieces a river needs at its ends (S679, the player 2026-10-12: "strange creek beginning and ends"): for every river tile with at most one river tile beside it, one mountain or lake with a blocked
 * tile on it or beside it, the smallest where several touch and one already kept before a new one. The rivers are laid from a mountain to a lake (rivernet.js) before this pass; laid anew without
 * regard to them, three to four river ends in ten on Classic stood beside nothing (5e3a90fa, 2026-12-22). river(c): a river on the tile.
 */
function riverEndPieces({ W, H, river, objects, blocks }) {
	const N = W * H, at = new Map(), keep = new Set(), beside = c => { const x = c % W, y = (c / W) | 0; return [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([u, v]) => u >= 0 && v >= 0 && u < W && v < H).map(([u, v]) => v * W + u); };
	for (const o of objects) if (/^(mountain|lake)$/.test(o.type)) for (const [x, y] of blocks(o)) if (x >= 0 && y >= 0 && x < W && y < H) { const c = y * W + x; if (!at.has(c)) at.set(c, []); at.get(c).push(o); }
	for (let c = 0; c < N; c++) {
		if (!river(c) || beside(c).filter(river).length > 1) continue;
		const near = [...new Set([c, ...beside(c)].flatMap(n => at.get(n) || []))];
		if (!near.length || near.some(o => keep.has(o))) continue;
		keep.add(near.sort((a, b) => blocks(a).length - blocks(b).length)[0]);
	}
	return keep;
}

/**
 * Lays the scenery of one level anew. objects: that level's objects, all of them. ground(c): the terrain code of a dry land tile, null for anything else. line(c): a road
 * or a river on the tile. setsOf(ground): retile.js setsFor. isScenery(o): a piece that may be replaced. blocks(o), visits(o): tiles as [x, y]. pixels(template): [dx, dy, rows]
 * (content.js artPix). river(c): a river on the tile; the mountain or lake at a river's end stays (riverEndPieces). entry(type, x, y, template, subtype): a new object. Returns { objects, stats }.
 */
function layArt({ W, H, objects, ground, line, river = null, range = null, setsOf, isScenery, blocks, visits, pixels, entry, style, rng, most = 0.27, deal = WOODS, groups = null, makers = false, yard = null, creek = null, limits = null }) {
	const N = W * H, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, big = makers && makers.bigMountains ? Math.max(0.45, 0.8 + (makers.bigMountains - 34) / 40) : 0.8;   // how much a large piece is liked: mountains of 8 tiles and more are 22 / 34 / 52 percent of the mountains, from map to map
	const vary = makers && makers.treesAlike ? Math.max(0, Math.min(1.6, (98 - makers.treesAlike) / 26)) : 1;   // how often a wood has a second kind of tree in it: of two trees side by side 61 to 100 percent are of one type, a maker's habit (artown.js, S752)
	// a template that has so much of its trees in solid boxes and no larger ranges (biome/woodlimits.js): asked before a piece is laid
	const cellsOf = (p, ax, ay) => p.offs.map(([dx, dy]) => (ay + dy) * W + ax + dx), past = (p, ax, ay) => !!limits && limits.over(p.animation, cellsOf(p, ax, ay));
	const weight = ps => ps.w || ps.length, tiles = list => list.filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const each = (c, r, fn) => { const x = c % W, y = (c / W) | 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (inb(x + dx, y + dy)) fn((y + dy) * W + x + dx, dx, dy); };

	// the grounds that have pieces of their own, and each one's pieces by kind and set
	const pools = new Map(), smallOf = new Map(), rateOf = new Map(), rareOf = new Map();   // rareOf: types with under 6 percent of their kind there; smallOf: how often the makers lay a piece of one or two tiles of each kind on a ground; rateOf: pieces of each type to 1,000 scenery tiles of it (425 in all), by this map's taste
	const poolOf = g => {
		if (pools.has(g)) return pools.get(g);
		const by = {}, hand = makers ? makersSets(g, makers.draw === undefined ? null : makers) : null, base = {};   // hand: the makers' sets in the place of the base game's; a mod's keep the weight they had against those
		if (hand) { const small = {}; for (const [k, l] of Object.entries(hand)) small[k] = l.reduce((a, ps) => a + ps.w * ps.filter(p => p.offs.length < 3).reduce((x, p) => x + p.n, 0) / (ps.reduce((x, p) => x + p.n, 0) || 1), 0); smallOf.set(g, small);
			// a type has its own number, whatever other types this map lacks: a map that drew sand hills on its grass and no low green ones filled the whole share of hills with them, 24 to such a map, theirs 8, and swamp trees led whole woods
			// (foreignpieces.js, 2026-12-25). So a type comes to what the makers lay of it, more where few of them have it and this map does, by this map's taste within limits; a map of many small things has as many more
			const rate = {}, rare = new Set(), raw = MAKERS.grounds[g] || {}, all = Object.values(raw).reduce((a, n) => a + n, 0) || 1, many = Math.max(1, Math.pow((makers.small || 85) / 85, 0.8)), kindOfAll = {}, typeAll = {};
			for (const [animation, n] of Object.entries(raw)) { const type = MAKERS.pictures[animation][0].replace('DUPLICATE', ''), k = kindOf(type); kindOfAll[k] = (kindOfAll[k] || 0) + n; typeAll[type] = (typeAll[type] || 0) + n; } for (const type in typeAll) if (typeAll[type] < 0.06 * kindOfAll[kindOf(type)]) rare.add(type);
			for (const l of Object.values(hand)) { const f1 = makers.draw === undefined ? null : typeFactors(makers, g, l.map(ps => [ps[0].type, ps.reduce((a, p) => a + (raw[p.animation] || 0), 0)])), rows = l.map((ps, i) => { const type = ps[0].type.replace('DUPLICATE', ''), own1 = ps.reduce((a, p) => a + (raw[p.animation] || 0), 0), f = f1 ? f1[i] || 1 : 1; return { ps, type, own1, f, taste: ps.w / Math.max(1e-9, own1 * f) }; }), mean = rows.reduce((a, q) => a + q.ps.w, 0) / Math.max(1e-9, rows.reduce((a, q) => a + q.own1 * q.f, 0));
				for (const { ps, type, own1, f, taste } of rows) { const r = 425 * many * own1 / all * f * Math.max(0.5, Math.min(1.6, taste / mean)), n = ps.reduce((a, p) => a + p.n, 0) || 1; rate[type] = (rate[type] || 0) + r; for (const p of ps) rate[p.animation] = r * p.n / n; } }
			rareOf.set(g, rare); rateOf.set(g, rate); }
		for (const [word, list] of Object.entries(setsOf(g) || {})) for (const s of list) {
			if (s.factions && s.factions.length) continue;
			const ps = [];
			for (const t of s.templates || []) {
				const mask = t.mask.map(String), offs = blockedOffsets(mask);
				if (!offs.length || mask.some(r => /[AT]/.test(r))) continue;
				const lies = []; mask.forEach((r, i) => [...r].forEach((k, j) => { if (/[VB]/.test(k)) lies.push([-(r.length - 1 - j), -(mask.length - 1 - i)]); }));
				ps.push({ type: t.type, subtype: t.subtype, animation: t.animation, mask, offs, lies, px: null, use: t.use, maker: t.maker });   // use, w: a template's own pieces weigh as often as its original has them (templatepieces.js, S730)
			}
			// a set of two kinds (bare and green trees) is one to each
			// a planned map's low hills are hills, though the entry calls their set mountains: the originals' lists count by the type, and on sand a range came out as a field of small hills (S752: hills 55 percent of the scenery on sand, the originals' 33; mountains 30 and 60)
			const kinds = new Map(); for (const p of ps) { const k = groups && kindOf(p.type) === 'hill' ? 'hill' : kindFor(word, p.type); if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(p); }
			for (const [k, l] of kinds) { l.own = !/:/.test(s.name || ''); l.w = s.w; if (hand && l.own) { base[k] = (base[k] || 0) + l.length; if (hand[k]) continue; } (by[k] = by[k] || []).push(l); }
		}
		if (hand) for (const [k, l] of Object.entries(hand)) { const all = l.reduce((a, ps) => a + ps.w, 0); for (const ps of l) ps.w *= (base[k] || 10) / all; by[k] = [...l, ...(by[k] || [])]; }
		// single things of a kind the game has none of on this ground (HotA's pig and hens) stand among its stones, as likely as one of them: as a kind of their own three pieces took the whole share of "other" (S744)
		const stones = (by.rock || []).some(l => l.own) ? 'rock' : (by.plant || []).some(l => l.own) ? 'plant' : null; if (by.other && stones && !by.other.some(l => l.own)) { by[stones].push(...by.other); delete by.other; }
		const out = Object.keys(by).length ? by : null;
		pools.set(g, out);
		return out;
	};

	// what may be laid anew: scenery on dry land of a ground with sets. Everything else stays, and so do its tiles
	const rest = [], old = [], own = new Uint8Array(N), held = new Uint8Array(N);
	const ends = river ? riverEndPieces({ W, H, river, objects: objects.filter(o => o.template && isScenery(o)), blocks }) : new Set(), atEnds = [];
	for (const o of objects) {
		const on = o.template && isScenery(o) ? tiles(blocks(o)) : [];
		const anew = on.length && on.every(c => { const g = ground(c); return g && poolOf(g); });
		if (anew && ends.has(o)) {
			// a piece that stays wears the ground it stands on: laid before the ground was painted anew (an open field's wide lands, a template's woven grounds) it was a snow mountain on sand (S746). The largest piece of its kind
			// whose feet lie on the old one's tiles and that still meets the river; the tiles left over are laid anew. Where none fits it stays as it was: a river that ends at nothing is worse
			const pool = poolOf(ground(on[0])), look = String(o.template.animation).toLowerCase(), has = new Set(on); let best = null;
			if (!Object.values(pool).some(l => l.some(ps => ps.some(p => p.animation.toLowerCase() === look)))) for (const k of [kindOf(o.type), 'mountain', 'lake']) { if (best) break; for (const p of (pool[k] || []).flat()) if (/^(mountain|lake)$/.test(p.type)) for (const c of on) {
				const ax = c % W - p.offs[0][0], ay = ((c / W) | 0) - p.offs[0][1], feet = p.offs.map(([dx, dy]) => (inb(ax + dx, ay + dy) ? (ay + dy) * W + ax + dx : -1)); if ((best && feet.length <= best.feet.length) || !feet.every(n => has.has(n))) continue;
				let wet = false; for (const n of feet) { if (river(n)) wet = true; for (const m of [n % W ? n - 1 : -1, n % W < W - 1 ? n + 1 : -1, n - W, n + W]) if (m >= 0 && m < N && river(m)) wet = true; } if (wet) best = { p, ax, ay, feet }; }
			}
			if (best) { const e = entry(best.p.type, best.ax, best.ay, { animation: best.p.animation, mask: best.p.mask }, best.p.subtype || 'object'); atEnds.push(e); rest.push(e); for (const c of on) if (!best.feet.includes(c)) own[c] = 1; continue; }
			atEnds.push(o);
		}
		(anew && !ends.has(o) ? old : rest).push(o);
	}
	for (const o of rest) if (o.template) for (const c of tiles(blocks(o))) held[c] = 1;
	for (const o of old) for (const c of tiles(blocks(o))) if (!held[c] && !(creek && creek.has(c))) own[c] = 1;   // creek: tiles of a river that are to be seen (riverends.js showRivers)
	const todo = []; for (let c = 0; c < N; c++) if (own[c]) todo.push(c);
	const stats = { tiles: todo.length, before: old.length, after: 0, packed: 0, kept: 0, layers: 0, riverEnds: atEnds.length, want: style.layers };
	if (!todo.length) return { objects: [...rest, ...old], stats };
	let land = 0; for (let c = 0; c < N; c++) if (ground(c)) land++;

	// ---- what no picture may hide -------------------------------------------------------------------------------------------------------------------------------------
	// near[c]: a tile a hero steps from into a thing, or stands on in it. things: the pixels of every pickup, stack and building by tile
	const near = new Uint8Array(N), wall = new Uint8Array(N), things = new Map(), size = new Map(), spent = new Map();
	for (let c = 0; c < N; c++) if (own[c] || held[c]) wall[c] = 1;
	const small = /^(resource|randomResource|treasureChest|randomArtifact\w*|artifact|campfire|spellScroll|pandoraBox|prison|corpse|leanTo|wagon|monster|randomMonster\w*|hero|randomHero)$/;
	for (const o of rest) {
		if (!o.template || !o.template.mask) continue;
		const v = tiles(visits(o)); if (!v.length) continue;
		for (const c of v) { near[c] = 1; if (!small.test(o.type)) each(c, 1, n => { near[n] = 1; }); }
		let all = 0;
		for (const [dx, dy, rows] of pixels(o.template) || []) {
			const x = o.x + dx, y = o.y + dy; if (!inb(x, y)) continue;
			for (let i = 0; i < 32; i++) all += bits(rows[i]);
			const c = y * W + x; if (!things.has(c)) things.set(c, []); things.get(c).push([o, rows]);
		}
		size.set(o, { all, small: small.test(o.type), stack: /^(monster|randomMonster)/.test(o.type), gate: /monolith|gate|portal|whirlpool/i.test(o.type) });
	}
	// over[c]: the pixels of scenery drawn after a hero who stands on tile c (a piece whose foot is on a row further south)
	const seen = new Map();   // seen[c]: the pixels of all scenery on a blocked tile
	const over = new Map(), cover = (c, rows) => { const u = over.get(c); let n = 0; for (let i = 0; i < 32; i++) n += bits(u ? u[i] | rows[i] : rows[i]); return n; };
	let half = 0; const halfMax = 0.012 * (land - todo.length);   // the originals' median: 1.2 percent of the walkable tiles have half of their pixels under scenery
	// a blocked tile of which hardly anything is covered looks like open ground (on the originals 0.4 to 1.9 percent of the blocked tiles are under 30 percent covered): how many of its own a piece leaves so
	const thinOf = p => { if (p.thin === undefined) { const at = new Map(pxOf(p).map(([dx, dy, rows]) => [dx + ',' + dy, rows])); p.thin = p.offs.filter(([dx, dy]) => { const q = at.get(dx + ',' + dy); let n = 0; if (q) for (let i = 0; i < 32; i++) n += bits(q[i]); return n < THIN; }).length; } return p.thin; };
	const pxOf = p => p.px || (p.px = pixels({ animation: p.animation, mask: p.mask }) || []);
	/** Whether piece p with its foot at (ax, ay) hides something. extra: a piece laid for the look alone, which has to keep clear of every road, river and way in. */
	const spoils = (p, ax, ay, extra) => {
		let made = 0; const hid = new Map();
		for (const [dx, dy, rows] of pxOf(p)) {
			const x = ax + dx, y = ay + dy; if (!inb(x, y)) continue; const c = y * W + x;
			if (y < ay && !wall[c]) {
				let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i]);
				if (n > 40 && extra && (near[c] || line(c))) return true;
				const now = cover(c, rows);
				/* a road's end and the tile before a door stay in sight: at an ore pit the road ran under a mountain's top (S850) */ if (now > 820 || (now > (near[c] ? (line(c) ? 160 : 400) : 512) && (extra || near[c]))) return true;
				if (now > 512 && !(over.has(c) && over.get(c).n > 512)) made++;
			}
			// (a broad piece of a template's own beside a stack, on its row, is drawn over it: a golem stood 89 percent behind two pines, R54)
			for (const [o, r] of things.get(c) || []) if (o.y < ay || (o.y === ay && (!size.get(o).small || (p.use && size.get(o).stack)))) { let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i] & r[i]); if (n) hid.set(o, (hid.get(o) || 0) + n); }
		}
		if (made && half + made > halfMax) return true;
		for (const [o, n] of hid) { const s = size.get(o), sum = n + (spent.get(o) || 0); if (s.gate && extra) return true; if (s.small ? sum * 8 > s.all || sum >= 32 : sum > Math.min(400, s.all / 20)) return true; }
		return false;
	};

	// ---- laying a piece -----------------------------------------------------------------------------------------------------------------------------------------------
	const laid = new Uint8Array(N), lay = new Uint8Array(N), kindAt = new Array(N).fill(null), want = new Array(N).fill(null), foot = new Map(), out = [], cellKey = (x, y) => ((y / NEAR) | 0) * 4096 + ((x / NEAR) | 0);
	const twins = (p, ax, ay) => { let n = 0; for (let by = ((ay - NEAR) / NEAR) | 0; by <= ((ay + NEAR) / NEAR | 0); by++) for (let bx = ((ax - NEAR) / NEAR) | 0; bx <= ((ax + NEAR) / NEAR | 0); bx++) for (const q of foot.get(by * 4096 + bx) || []) if (q[0] === p.animation && Math.abs(q[1] - ax) <= NEAR && Math.abs(q[2] - ay) <= NEAR) n++; return n; };
	/** Of the same picture as p, how many stand in one row or column with it, each within its width of the next (the player, 2026-10-03: a row of one same picture). The makers lay the same broad wood again and again near by; only the row shows (S730). */
	const inRow = (p, ax, ay) => { const w = Math.max(...p.mask.map(r => r.length)), h = p.mask.length, has = (x, y) => (foot.get(cellKey(x, y)) || []).some(q => q[0] === p.animation && q[1] === x && q[2] === y); let most = 0; for (const [dx, dy, step] of [[1, 0, w], [0, 1, h]]) { let n = 0; for (const s of [-1, 1]) { let x = ax, y = ay; for (let run = true; run;) { run = false; for (let k = 1; k <= step && !run; k++) if (has(x + s * dx * k, y + s * dy * k)) { x += s * dx * k; y += s * dy * k; n++; run = true; } } } most = Math.max(most, n); } return most; };
	// of a planned map's mountains 57 in 100 stood in one row or column with the same picture, of the originals' 27 (within five tiles; twinpieces.js, 2026-12-25): a range came out as one mountain stamped four times under itself. A large tree
	// has its like in line at 43 of 100 there and at 34 on ours, so trees pay less for it than they did
	const lined = (p, ax, ay) => { let n = 0; for (let by = ((ay - NEAR) / NEAR) | 0; by <= ((ay + NEAR) / NEAR | 0); by++) for (let bx = ((ax - NEAR) / NEAR) | 0; bx <= ((ax + NEAR) / NEAR | 0); bx++) for (const q of foot.get(by * 4096 + bx) || []) if (q[0] === p.animation) { const dx = Math.abs(q[1] - ax), dy = Math.abs(q[2] - ay); if (Math.max(dx, dy) <= 6 && Math.min(dx, dy) <= 1) n++; } return n; };
	const inLine = (p, ax, ay, kind) => (makers && kind === 'mountain' && p.offs.length >= 4 ? LINED * p.offs.length * lined(p, ax, ay) : 0);
	const mark = (template, ax, ay, animation) => {
		const m = template.mask; m.forEach((r, i) => [...String(r)].forEach((k, j) => { if (!/[VB]/.test(k)) return; const x = ax - (r.length - 1 - j), y = ay - (m.length - 1 - i); if (inb(x, y)) lay[y * W + x]++; }));
		for (const [dx, dy, rows] of pixels({ animation, mask: m }) || []) {
			const x = ax + dx, y = ay + dy; if (!inb(x, y)) continue; const c = y * W + x;
			if (own[c]) { let u = seen.get(c); if (!u) seen.set(c, u = new Uint32Array(32)); for (let i = 0; i < 32; i++) u[i] |= rows[i]; }
			if (y < ay && !wall[c]) { let u = over.get(c); if (!u) { u = new Uint32Array(32); u.n = 0; over.set(c, u); } const was = u.n > 512; let n = 0; for (let i = 0; i < 32; i++) { u[i] |= rows[i]; n += bits(u[i]); } u.n = n; if (!was && n > 512) half++; }
			for (const [o, r] of things.get(c) || []) if (o.y < ay || (o.y === ay && !size.get(o).small)) { let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i] & r[i]); if (n) spent.set(o, (spent.get(o) || 0) + n); }
		}
	};
	// small things of one type are at most a fourth more than the makers lay there, wherever they come from: the stumps of the yards count, and with them stumps were 18 to 1,000 scenery tiles on earth, the originals' 7; stones 28 on grass, theirs 17
	const count = new Map(), landOf = new Map(); for (const c of todo) { const g = ground(c); landOf.set(g, (landOf.get(g) || 0) + 1); }
	// (a map that drew twice the plants of the middle original may have twice as many of each: with the middle's number for all, rough land that drew 187 tiles of stones got 63, dirt 100 of 181 of plants; S773)
	const plenty = (g, k) => { const key = `${g}|${k}`; if (!rowOf.has(g)) return 1; if (!plentyOf.has(key)) { const rows = MAKERS.shares[g], i = MAKERS.keys.indexOf(k), row = rowOf.get(g); plentyOf.set(key, !rows || i < 0 || !row ? 1 : Math.max(1, (row[k] || 0) * 100 / Math.max(1, Object.values(row).reduce((a, b) => a + b, 0)) / Math.max(1, rows.reduce((a, r) => a + r[i], 0) / rows.length))); } return plentyOf.get(key); }, plentyOf = new Map();
	const enough = (p, g) => { if (!makers || !rateOf.has(g)) return false; const type = p.type.replace('DUPLICATE', ''), r = rateOf.get(g)[type], many = plenty(g, kindOf(type)); if (p.offs.length > 2 && !/^(plant|hill)$/.test(kindOf(type)) && !rareOf.get(g).has(type)) return false; return r !== undefined && (rareOf.get(g).has(type) || !/^(tree|mountain)$/.test(kindOf(type))) && ((count.get(`${g}|${type}`) || 0) >= 1 + 1.25 * many * r * landOf.get(g) / 1000 || (count.get(`${g}|${p.animation}`) || 0) >= 2 + 1.5 * many * (rateOf.get(g)[p.animation] || 0) * landOf.get(g) / 1000); };   // and one picture half more than its own number: the commonest small one lay 14 times in a screen, theirs 8
	// The makers' larger pieces stand side by side, across the border of two grounds and over the edge of the map (S773, read on 30 dry originals: largepic.js, crossing.js, overedge.js). A large mountain lies on 1.23 feet to a tile there, ours on 1.60: any
	// place that covered the tile in hand would do, so they lay on each other and small ones filled the rest. 34 percent of the large mountains, 23 of the small and 13 of the large trees have feet on two grounds; of those within three tiles of the rim 46, 26
	// and 32 percent have feet outside the map. Ours did neither, and with one ground and the rim for a wall a large mountain fits on a third to two thirds of a range's tiles only
	const CROSS = { big: 0.34, mountain: 0.23, tree: 0.13 }, HANG = { big: 0.5, mountain: 0.3, tree: 0.35 }, crossed = {}, sizeOf = (p, kind) => (p.offs.length < 4 ? null : kind === 'mountain' ? (p.offs.length >= 8 ? 'big' : 'mountain') : kind === 'tree' ? 'tree' : null);
	const mayCross = k => { const v = crossed[k] || [0, 0]; return v[1] < CROSS[k] * (v[0] + 8); };
	// how many tiles beside the piece it would leave with nothing but laid ones round them: only a single tree fits there
	const holes = (p, ax, ay, g) => { const on = new Set(tiles(p.offs.map(([dx, dy]) => [ax + dx, ay + dy]))), met = new Set(), free = (x, y) => { const n = y * W + x; return inb(x, y) && own[n] && !laid[n] && !on.has(n) && ground(n) === g; }; let n = 0;
		for (const c of on) for (const [a, b] of SIDES) { const x = c % W + a, y = ((c / W) | 0) + b, u = y * W + x; if (met.has(u) || !free(x, y)) continue; met.add(u); if (!SIDES.some(([d, e]) => free(x + d, y + e))) n++; } return n; };
	let needs = 0;   // the part of a larger piece's feet that has to lie on tiles without any
	// The small things in the sizes the makers lay them. Whatever fitted at a place was laid, and what fits everywhere is the smallest: shrubs of two and three tiles came to 0.64 and 0.67 of the originals' number, stones of two to 0.75, ponds of four and more to 0.63, hills
	// of one tile to five times theirs, trees of six and seven tiles to 2.5 times and those of four to 0.64 (41 maps beside their own originals, 2026-12-26). So the size that is most behind goes first, and with strict none that is ahead
	const SIZE = n => (n < 4 ? Math.max(0, n - 1) : n < 6 ? 3 : 4), sizeHas = new Map(), sizeShare = new Map(), sizeSets = new Map();
	const sharesOf = (g, k) => { const key = `${g}|${k}`; if (!sizeShare.has(key)) { const s = [0, 0, 0, 0, 0]; for (const ps of poolOf(g)[k] || []) { const all = ps.reduce((a, p) => a + (p.n || 1), 0) || 1; for (const p of ps) s[SIZE(p.offs.length)] += weight(ps) * (p.n || 1) / all; } const t = s.reduce((a, b) => a + b, 0) || 1; sizeShare.set(key, s.map(v => v / t)); } return sizeShare.get(key); };
	const ofSize = (ps, s) => { if (!sizeSets.has(ps)) sizeSets.set(ps, [0, 1, 2, 3, 4].map(q => { const l = ps.filter(p => SIZE(p.offs.length) === q); l.own = ps.own; l.w = ps.w; return l; })); return sizeSets.get(ps)[s]; };
	const laySized = (sets, c, k, strict, ...how) => { const g = ground(c), share = sharesOf(g, k), has = sizeHas.get(`${g}|${k}`) || [0, 0, 0, 0, 0], n = has.reduce((a, b) => a + b, 0) + 1; for (const [behind, s] of share.map((v, q) => [v * n - has[q], q]).filter(v => share[v[1]] > 0).sort((a, b) => b[0] - a[0])) { if (strict && behind < 0) break; const l = sets.map(ps => ofSize(ps, s)).filter(ps => ps.length); if (l.length && lays(l, c, k, ...how)) return true; } return false; };
	const put = (p, ax, ay, kind) => {
		const on = tiles(p.offs.map(([dx, dy]) => [ax + dx, ay + dy]));
		if (makers) { const g = ground(on[0]), key = `${g}|${p.type.replace('DUPLICATE', '')}`; for (const q of [key, `${g}|${p.animation}`]) count.set(q, (count.get(q) || 0) + 1);
			const k = sizeOf(p, kind); if (k) { const v = crossed[k] = crossed[k] || [0, 0]; v[0]++; if (on.some(c => ground(c) !== g)) v[1]++; } }
		out.push(entry(p.type, ax, ay, { animation: p.animation, mask: p.mask }, p.subtype || 'object'));
		for (const c of on) { laid[c] = 1; if (!kindAt[c]) kindAt[c] = kind; }
		{ const key = `${ground(on[0])}|${kind}`; if (!sizeHas.has(key)) sizeHas.set(key, [0, 0, 0, 0, 0]); sizeHas.get(key)[SIZE(p.offs.length)]++; }
		mark(p, ax, ay, p.animation);
		if (limits) limits.add(p.animation, cellsOf(p, ax, ay));
		const k = cellKey(ax, ay); if (!foot.has(k)) foot.set(k, []); foot.get(k).push([p.animation, ax, ay]);
	};
	// a kept piece counts as laid: its picture in the layers, and its place, so the same picture is not laid again beside it
	const stands = (animation, ax, ay) => { const k = cellKey(ax, ay); if (!foot.has(k)) foot.set(k, []); foot.get(k).push([animation, ax, ay]); };
	for (const o of atEnds) { mark(o.template, o.x, o.y, o.template.animation); stands(o.template.animation, o.x, o.y); }
	if (limits) for (const o of rest) if (o.template && isScenery(o)) limits.add(o.template.animation, tiles(blocks(o)));
	/** The best piece of the sets for tile c: all its feet on tiles that are ours and of this ground; new tiles count, the same piece near by counts against. */
	const byGround = new Map(), beside = (h, c) => { if (!byGround.has(h)) { const m = new Uint8Array(N); for (let q = 0; q < N; q++) if (ground(q) === h) each(q, 4, n => { m[n] = 1; }); byGround.set(h, m); } return byGround.get(h)[c]; };
	// among pieces that cover as much one is taken as often as the makers lay it: without this a tile no tree fitted got any piece at all, and cactus, stones, craters and mounds stood on every map at two to four times their number
	const liking = (p, c) => Math.max(-5, 1.1 * (Math.log(p.use * local(p, c)) - Math.log(-Math.log(1 - 0.999 * rng()))));
	const used = (p, c) => (p.use ? rng() ** Math.min(20, 1 / (p.use * local(p, c))) : rng());   // a piece of the makers' as often as they lay it
	// a maker keeps to a few kinds of small things in one part of his map: a square of 36x36 has 17 types of scenery on theirs (11 to 21), 19 on ours (17 to 22), where stumps, mandrakes and cactus lay a little everywhere (middling.py,
	// 2026-12-25). So the map has parts of about fifteen tiles, and each likes three kinds in ten and hardly lays four in ten
	const parts = [], partAt = new Int16Array(N), likes = new Map(); if (makers) { for (let y = 0; y < H; y += 15) for (let x = 0; x < W; x += 15) parts.push([x + 15 * rng(), y + 15 * rng(), (rng() * 0x7fffffff) | 0]); for (let c = 0; c < N; c++) { const x = c % W, y = (c / W) | 0; let best = Infinity; for (let i = 0; i < parts.length; i++) { const d = (parts[i][0] - x) ** 2 + (parts[i][1] - y) ** 2; if (d < best) { best = d; partAt[c] = i; } } } }
	const local = (p, c) => { if (!parts.length || c === undefined || p.offs.length > 2) return 1; const key = `${partAt[c]}|${p.type}`; if (!likes.has(key)) { let h = parts[partAt[c]][2]; for (let i = 0; i < p.type.length; i++) h = Math.imul(h ^ p.type.charCodeAt(i), 0x01000193); h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); const u = ((h ^ (h >>> 13)) >>> 0) / 4294967296; likes.set(key, u < 0.3 ? 2.5 : u < 0.6 ? 1 : 0.15); } return likes.get(key); };
	let wish = null; const wished = (p, c) => (wish ? -WISH * wish[c] * Math.min(6, p.offs.length) : 0);   // here large pieces, there many small ones (below)
	let seamLay = false;   // a piece on the line where two grounds meet may stand on both of them
	const lays = (sets, c, kind, extra, full, look, even) => {   // look: only whether one fits, nothing is laid; even: every piece as likely as the next, whatever its size; even 'use': the one that covers most of its own tiles and is used most
		   // full: no piece that leaves a third or more of its own tiles looking like open ground
		const tx = c % W, ty = (c / W) | 0, g = ground(c), found = []; let beside1 = false; const whole = poolOf(g)[kind];
		// a template's own pieces: first how large the piece is, as often as its original has the size, then which one. Drawn piece by piece the broad ones, of which one in six fits a given tile, came to a fifth of the trees and single
		// trees to three quarters, an orchard; the scenario has half and a third (S730)
		const sizeTurn = new Map(), ownSize = p => (p.offs.length === 1 ? 1 : p.offs.length < 4 ? 2 : p.offs.length === 4 ? 4 : 5); if (!makers && sets.some(ps => ps.some(p => p.use))) { const sum = new Map(); for (const ps of whole) for (const p of ps) if (p.maker) sum.set(ownSize(p), (sum.get(ownSize(p)) || 0) + p.use); if (kind === 'tree' && sum.size > 1) sum.set(1, (sum.get(1) || 0) * ONES); for (const z of new Set(sets.flatMap(ps => ps.map(ownSize)))) { const w = sum.get(z) || 0.05; sizeTurn.set(z, SIZES * (Math.log(w) - Math.log(-Math.log(rng() + 1e-12)))); } }
		for (const ps of sets) for (const p of ps) {
			if (full && thinOf(p) * 3 >= p.offs.length) continue; if (p.near && !beside(p.near, c)) continue; if (even !== 'yard' && enough(p, g)) continue;
			const size1 = makers ? sizeOf(p, kind) : null, cross = seamLay || (size1 && mayCross(size1)), hang = size1 && rng() < HANG[size1];
			const own1 = !!p.use && !makers, turn = own1 ? sizeTurn.get(ownSize(p)) + USE * (Math.log(p.use) - Math.log(-Math.log(rng() + 1e-12))) : 0;   // a template's own piece: drawn as often as it is used, the largest of these is one draw by weight
			for (const [ox, oy] of p.offs) {
				const ax = tx - ox, ay = ty - oy; let fresh = 0, ok = true, off = 0, beyond = 0;
				for (const [dx, dy] of p.offs) { const x = ax + dx, y = ay + dy, n = y * W + x; if (!inb(x, y)) { if (hang && ++beyond * 2 <= p.offs.length) continue; ok = false; break; } if (!own[n] || (ground(n) !== g && !(cross && (++off * 2 < p.offs.length || seamLay)))) { ok = false; break; } if (!laid[n]) fresh++; }
				if (!ok) continue;
				if (p.use && sets !== whole && inRow(p, ax, ay) >= 2) continue;   // two like it stand in a row with it: the other families of the kind are asked (in a strip one tile wide the leading family had one piece that fits, R128)
				// a wood's or a range's piece keeps to the tiles dealt to its kind, so that neither grows over the other's
				let strays = 0; if (GROWS.test(kind) && extra !== 'over') for (const [dx, dy] of p.offs) { if (beyond && !inb(ax + dx, ay + dy)) continue; const n = (ay + dy) * W + ax + dx, k = extra ? kindAt[n] : want[n]; if (k !== kind && GROWS.test(k || '') && !(own1 && laid[n])) strays++; }   // the makers plant their woods over the mountains' feet: a tile that has its mountain loses nothing (S730)
				if (size1 && !extra && even !== true && even !== 'yard') {
					if (fresh < needs * (p.offs.length - beyond)) continue; const over = p.offs.length - beyond - fresh, like = twins(p, ax, ay); beside1 = true;
					found.push([(kind === 'tree' ? 1 : SIDE.fresh) * (fresh - SIDE.over * over) + (kind === 'tree' ? 2 * used(p, c) : SIDE.like * liking(p, c)) - (kind === 'tree' ? TREES * (0.8 + 0.12 * p.offs.length) : 0.8 + (p.offs.length >= 8 ? 0.05 : 0.12) * p.offs.length) * like - inLine(p, ax, ay, kind) - 1.6 * thinOf(p) - 1.2 * strays - 0.25 * off - (p.offs.length === 4 ? (kind === 'tree' ? SIDE.tree4 : SIDE.four) : 0) + (kind === 'mountain' && p.offs.length === 5 ? SIDE.five : 0) + wished(p, c), p, ax, ay]); continue;
				}
				let thin = 0; if (extra) { for (const [dx, dy] of p.lies) { const x = ax + dx, y = ay + dy; if (inb(x, y) && own[y * W + x] && lay[y * W + x] < style.layers + (extra === 'over' ? 2 : 0)) thin++; } if (thin * 2 < p.lies.length) continue; }
				found.push([own1 ? turn - LIKE * inRow(p, ax, ay) + (extra ? thin / 3 : fresh) * FIT * (0.75 + 0.5 * rng()) - (extra ? 0 : 1.6 * thinOf(p)) - 1.2 * strays : even === 'use' ?3 * (extra ? thin / p.lies.length : fresh / p.offs.length) + 2 * used(p, c) - inLine(p, ax, ay, kind) - (kind === 'tree' && p.offs.length >= 4 ? TREES * (0.8 + 0.12 * p.offs.length) : 0.8 + 0.12 * p.offs.length) * twins(p, ax, ay) - (extra ? 0 : 1.6 * thinOf(p)) - 1.2 * strays : even ? used(p, c) - 0.15 * twins(p, ax, ay) : (extra ? thin : fresh + (groups && p.offs.length >= 8 ? big : 0.35) * p.offs.length) * (0.75 + 0.5 * rng()) - (extra ? 0.8 * p.lies.length : 0.8 + (!groups || p.offs.length < 4 ? TWIN : p.offs.length >= 8 ? 0.05 : 0.12) * p.offs.length) * twins(p, ax, ay) - inLine(p, ax, ay, kind) - (extra ? 0 : 1.6 * thinOf(p)) - 1.2 * strays + (p.use && !even ? liking(p, c) : 0) + (even === true || even === 'yard' ? 0 : wished(p, c)), p, ax, ay]);
			}
		}
		found.sort((a, b) => b[0] - a[0]);
		if (beside1) { const top = found.splice(0, 14); for (const f of top) f[0] -= SIDE.hole * holes(f[1], f[2], f[3], g); found.unshift(...top.sort((a, b) => b[0] - a[0])); }
		for (let i = 0; i < Math.min(sizeTurn.size ? 40 : 12, found.length); i++) { const [, p, ax, ay] = found[i]; if (!past(p, ax, ay) && !spoils(p, ax, ay, extra)) { if (!look) put(p, ax, ay, kind); return true; } }
		return false;
	};

	// ---- stands ------------------------------------------------------------------------------------------------------------------------------------------------------
	// The tiles are cut into stands round seeds five to seven tiles apart; how much of each kind there is comes from the drawn row, ground by ground. Mountains take the inside of a clump and
	// trees grow round them (S727, 2026-12-23, the player on the scenery: "THIS IS A GOOD CASE STUDY IN HOW WE DO SCENEREY VS HOW THE BASEGAME DOES IT"). Read on 90 originals: beside open ground 28 percent of
	// the scenery is mountain and 50 trees, three tiles in 62 and 30; a tree stands at 58 percent of the mountains' rim, 68 on grass. Laid by a slow wave alone, woods by woods and mountains by
	// mountains, ours had 34 and 37, 44 and 38, and 31 percent.
	const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
	const comp = new Int32Array(N).fill(-1), compSize = []; for (const s of todo) { if (comp[s] >= 0) continue; const id = compSize.length, q = [s]; comp[s] = id; for (let h = 0; h < q.length; h++) each(q[h], 1, n => { if (own[n] && comp[n] < 0 && ground(n) === ground(s)) { comp[n] = id; q.push(n); } }); compSize.push(q.length); }
	const gap = (deal ? deal.gap : 4) + Math.floor(rng() * 3), seeds = [], stand = new Int32Array(N).fill(-1), queue = [];
	for (const c of shuffle(todo.slice())) { if (stand[c] >= 0) continue; const x = c % W, y = (c / W) | 0; if (seeds.some(s => s.comp === comp[c] && Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < gap)) continue; stand[c] = seeds.length; seeds.push({ x, y, comp: comp[c], ground: ground(c), n: 0 }); queue.push(c); }
	for (let h = 0; h < queue.length; h++) { const c = queue[h]; seeds[stand[c]].n++; const ns = []; each(c, 1, n => { if (own[n] && stand[n] < 0 && comp[n] === comp[c]) ns.push(n); }); for (const n of shuffle(ns)) { stand[n] = stand[c]; queue.push(n); } }
	// a maker's hand is not even: here he piles many small pieces, there a few large ones do. Of windows of 6x6 with as much scenery the pieces differ by 2.4 to 5.3 on the originals, by 1.9 to 3.0 on ours, and with how open the ground is that alone told 89 squares of 100 (binwin.js,
	// laywin.js, pairs2.py, S752, 2026-12-26). So the ground has a mood, a patch of about nine tiles after another, the wider the more uneven the pieces of the map's own original lie: smaller pieces and more of them over each other, or large ones and hardly any on top
	const uneven = makers && makers.uneven ? Math.sqrt(Math.max(0, makers.uneven ** 2 - 0.24 ** 2)) : 0, mood = new Float32Array(N); if (uneven) { const spots = []; for (let y = 0; y < H; y += PATCH) for (let x = 0; x < W; x += PATCH) spots.push([x + PATCH * rng(), y + PATCH * rng(), uneven * Math.sqrt(-2 * Math.log(1 - 0.999 * rng())) * Math.cos(2 * Math.PI * rng())]); for (let c = 0; c < N; c++) { const x = c % W, y = (c / W) | 0; let best = Infinity; for (const [a, b, v] of spots) { const d = (a - x) ** 2 + (b - y) ** 2; if (d < best) { best = d; mood[c] = v; } } }
		// and thick woods are piled, open country has a few larger pieces: single trees come 0.6 to a window with 6 to 11 tiles of scenery and 0.8 to one with 30 and more there, 1.3 and 0.5 on ours
		const dense = new Float32Array(N); let sum = 0, sq = 0; for (const c of todo) { let n = 0, all = 0; each(c, 3, q => { all++; if (own[q]) n++; }); dense[c] = n / all; sum += dense[c]; sq += dense[c] ** 2; } const mid = sum / Math.max(1, todo.length), wide = Math.sqrt(Math.max(1e-6, sq / Math.max(1, todo.length) - mid ** 2)); for (const c of todo) mood[c] += THICK * (dense[c] - mid) / wide; wish = mood; }
	const waves = Array.from({ length: 5 }, () => { const a = rng() * Math.PI * 2, len = 22 + rng() * 26; return [Math.cos(a) / len, Math.sin(a) / len, rng()]; }), wave = (x, y) => waves.reduce((s, [a, b, p]) => s + Math.sin(2 * Math.PI * (a * x + b * y + p)), 0);
	// flowers, stumps, shrubs, stones and ponds stand singly, never as a stand of their own; bare trees only on a ground where the originals have woods of them (snow, lava, swamp)
	const bareWoods = g => { const rows = STYLES.originals.grounds[g] || []; return rows.length > 3 && rows.map(r => r[1]).sort((a, b) => a - b)[rows.length >> 1] >= 5; };
	// hills are a stand of their own only where the originals have many (sand); elsewhere they lie at the edge like stones: 15 percent of the scenery beside open ground is small things, 3 or 4 farther in
	const hilly = g => { const rows = STYLES.originals.grounds[g] || []; return !rows.length || rows.map(r => r[4]).sort((a, b) => a - b)[rows.length >> 1] >= 12; };
	const isLoose = (g, kind) => /plant|rock|other|lake/.test(kind) || (kind === 'dead' && !bareWoods(g)) || (kind === 'hill' && !hilly(g));
	// deep[c]: steps from the nearest tile a hero walks on
	const deep = new Uint8Array(N).fill(3), front = []; for (let c = 0; c < N; c++) if (ground(c) && !wall[c]) { deep[c] = 0; front.push(c); }
	for (let h = 0; h < front.length; h++) if (deep[front[h]] < 2) each(front[h], 1, n => { if (wall[n] && deep[n] === 3) { deep[n] = deep[front[h]] + 1; front.push(n); } });
	const lead = new Map(), leadOf = (g, kind, x, y) => {   // one set of a kind leads over a wide area (48 tiles); in some stands a second one is mixed in, or stands in its place
		// a set of single trees leads nowhere: laid as a wood it is an orchard, tree by tree in rows (the three of "trees" on dirt: 5 percent of the originals' tree pieces, 41 of ours; S727)
		const all = poolOf(g)[kind], full = all.filter(ps => ps.some(p => p.offs.length >= 4)), sets = full.length && !isLoose(g, kind) && (full.some(ps => ps.own) || !all.some(ps => ps.own)) ? full : all, usual = sets1 => { const l = rareOf.has(g) ? sets1.filter(ps => !rareOf.get(g).has(ps[0].type.replace('DUPLICATE', ''))) : sets1; return l.length ? l : sets1; };   // on sand the game's own palms are single trees alone: they keep their chance beside a mod's groves (S744)
		if (sets.some(ps => ps.w)) { if (isLoose(g, kind) || sets.length < 2) return sets; const w = ps => ps.w || ps.length, main = bySize(sets, rng, w), second = bySize(sets, rng, w); return rng() < (style.alike === undefined ? 0.5 : style.alike) ? [main] : [main, second]; }   // as the original mixes them, stand by stand (S730)
		if (isLoose(g, kind) || sets.length < 2 || (!sets[0].w && sets[0].length < 6)) return sets; const k = `${g}|${kind}|${(x / 48) | 0}|${(y / 48) | 0}`; if (!lead.has(k)) lead.set(k, bySize(usual(sets), rng, weight));   // (a type that is rare on this ground never leads)
		// a set leads as often as it has pieces: each piece of a kind is as likely as the next (S744)
		const main = lead.get(k), second = bySize(usual(sets), rng, weight), v = rng(); return v < 1 - 0.35 * vary ? [main] : v < 1 - 0.1 * vary ? [main, second] : [second];
	};
	const loose = [], ranges = [], rowOf = new Map();   // ranges: per ground the tiles dealt to mountains, the deepest first, and how many there may be; rowOf: the shares each ground drew
	// How much of the scenery is mountain is the map's own number, that of the original whose character it drew (S773, the player 2026-12-25: "alot less mountains in ours is about all i see at the moment"). On the originals mountains have their feet on 27 / 41 / 56 / 59
	// percent of the scenery tiles (10th, middle, 75th, 90th map), and a third of those tiles have a tree planted on them as well. The rows of the grounds count such a tile for the tree, so the drawn share was 35 on the middle map and never over 49, and it was
	// laid as drawn (mountshare.js, overlap.js, mdrift.js). The rows still say which ground has more of them: all are shifted alike until the map comes to its number, in place of woods, and where those give out of small things
	const shifted = new Map(); if (makers && makers.mount) {
		const on = new Map(); for (const s of seeds) on.set(s.ground, (on.get(s.ground) || 0) + s.n); const rows = [...on].map(([g, n]) => { const row = style.shares(g), sum = Object.values(row).reduce((a, b) => a + b, 0) || 1; return { g, n, row, sum, m: poolOf(g).mountain ? Math.max(0.03, Math.min(0.97, (row.mountain || 0) / sum)) : 0 }; }), all = rows.reduce((a, r) => a + r.n, 0) || 1, goal = Math.min(0.9, makers.mount / 100 - 0.02 + 0.2 * Math.max(0, makers.mount / 100 - 0.3));   // a little more on a mountainous map: there their pictures reach over 27 percent of the open ground, ours over 23 (mrim.js), and what is seen is the picture
		const by = d => r => (r.m ? 1 / (1 + Math.exp(-(Math.log(r.m / (1 - r.m)) + d))) : 0), sumAt = d => rows.reduce((a, r) => a + r.n * by(d)(r), 0) / all; let lo = -4, hi = 4; for (let i = 0; i < 30; i++) { const d = (lo + hi) / 2; if (sumAt(d) < goal) lo = d; else hi = d; }
		for (const r of rows) { const m = 100 * by((lo + hi) / 2)(r), was = r.row, wood = (was.tree || 0) + (was.dead || 0), small = Object.entries(was).filter(([k]) => !/^(tree|dead|mountain)$/.test(k)).reduce((a, [, v]) => a + v, 0) * 100 / r.sum, keep = Math.min(1, Math.max(0.35, (96 - m) / Math.max(1, small + 0.35 * wood * 100 / r.sum))), left = Math.max(2, 100 - m - small * keep), out = {};
			for (const [k, v] of Object.entries(was)) out[k] = k === 'mountain' ? m : /^(tree|dead)$/.test(k) ? (wood ? left * v / wood : 0) : v * 100 / r.sum * keep; shifted.set(r.g, out); }
	}
	for (const g of new Set(seeds.map(s => s.ground))) {
		const here = seeds.filter(s => s.ground === g), pool = poolOf(g), row = shifted.get(g) || style.shares(g), area = here.reduce((a, s) => a + s.n, 0); rowOf.set(g, row);
		const have = Object.keys(row).filter(k => pool[k] && row[k] > 0), sum = have.reduce((a, k) => a + row[k], 0) || 1, left = {}; for (const k of have) left[k] = area * row[k] / sum;
		if (!have.length) { for (const s of here) s.kind = Object.keys(pool)[0]; continue; }
		// what a row gives to bare trees where they are no wood goes to the woods
		if (left.dead && !bareWoods(g) && pool.tree) { left.tree = (left.tree || 0) + left.dead * 0.8; left.dead *= 0.2; if (!have.includes('tree')) have.push('tree'); }
		// little clumps first: no mountains there, so what grows small takes them
		const little = shuffle(here.filter(s => compSize[s.comp] < 5)), big = here.filter(s => compSize[s.comp] >= 5).sort((a, b) => wave(a.x, a.y) - wave(b.x, b.y));
		// (what stands singly on the originals: trees 58 percent, plants 25, stones 12)
		const single = { tree: 40, dead: 18, plant: 25, rock: 12 }, grows = Object.keys(single).filter(k => pool[k]);
		for (const s of little) { const ks = grows.length ? grows : have; let v = rng() * ks.reduce((a, k) => a + (single[k] || 1), 0), k = ks[0]; for (const q of ks) { v -= single[q] || 1; k = q; if (v < 0) break; } s.kind = k; left[k] = (left[k] || 0) - s.n; }
		loose.push([g, have.filter(k => isLoose(g, k) && left[k] > 0).map(k => [k, left[k] * (style.feet ? style.feet[k] || 1 : 1)])]);   // feet: they lie over each other, a tile has 1.1 to 1.4 of them there
		const strewn = have.filter(k => k === 'hill' && !isLoose(g, k)), main = ['mountain', 'dead', 'tree'].filter(k => have.includes(k) && !isLoose(g, k));
		for (const s of shuffle(big.slice())) { const k = strewn.filter(q => left[q] >= s.n * 0.5).sort((a, b) => left[b] - left[a])[0]; if (!k) break; s.kind = k; left[k] -= s.n; }
		const free = big.filter(s => !s.kind), msum = main.reduce((a, k) => a + Math.max(0, left[k]), 0) || 1;
		if (!main.length) { for (const s of free) s.kind = strewn[0] || Object.keys(pool)[0]; continue; }
		// bare trees and woods share the stands between them; then the mountains take their share of the tiles, the deepest first, with each stand's luck and a slow wave in it
		const woods = main.filter(k => k !== 'mountain'), room = free.reduce((a, s) => a + s.n, 0); let bareLeft = woods.length > 1 ? room * Math.max(0, left.dead) / Math.max(1, Math.max(0, left.dead) + Math.max(0, left.tree)) : 0;
		for (const s of free) { s.luck = rng(); s.kind = woods[woods.length - 1] || 'mountain'; }
		for (const s of free.slice().sort((a, b) => (0.25 * wave(a.x, a.y) + 1.5 * a.luck) - (0.25 * wave(b.x, b.y) + 1.5 * b.luck))) { if (bareLeft < s.n / 2) break; s.kind = 'dead'; bareLeft -= s.n; }
		if (!main.includes('mountain') || !woods.length) continue;
		const cells = todo.filter(c => ground(c) === g && seeds[stand[c]].luck !== undefined), rank = new Map(cells.map(c => { const s = seeds[stand[c]]; return [c, DEEP * Math.min(3, deep[c]) + (deal ? deal.luck : LUCK) * ((s.luck * 7.13) % 1) + (deal ? deal.slow : SLOW) * wave(c % W, (c / W) | 0)]; }));
		cells.sort((a, b) => rank.get(b) - rank.get(a)); let most = Math.round(cells.length * Math.max(0, left.mountain) / msum);
		// the drawn share counts every mountain: the small things' tiles come off woods and ranges alike, and where a tree's top would hide a pile or a way in a mountain stands whatever was dealt (5 to 7 percent of the
		// tiles). Left out, mountains were 4 to 11 points over the row drawn and the woods as much short (S727)
		if (deal) { most = Math.min(most, Math.round(Math.max(0, left.mountain))); const bald = cells.map(c => !lays(pool[seeds[stand[c]].kind], c, seeds[stand[c]].kind, false, false, true)); let after = bald.filter(Boolean).length, k = 0; while (k < cells.length && k + after < most) { if (bald[k]) after--; k++; } most = k; }
		const high = cells.slice(0, most); for (const c of high) want[c] = 'mountain';
		ranges.push({ g, most, high, rest: makers ? cells.slice(most) : [], goal: Math.round(area * row.mountain / 100) });
	}
	for (const c of todo) if (!want[c]) want[c] = seeds[stand[c]].kind;
	// a planned map's ranges are rock, one kind of it on a ground, whatever was dealt; elsewhere on that ground as many mountains give way to woods, stand by stand, so that the map keeps the share it drew and a range is seen as one
	// (S752: ranges of one rock on 20 of the 28 originals; with six in ten of the others gone mountains were 33 percent of the scenery, the originals' 43)
	// (an original with few mountains has walls of wood: where the ranges alone are more than the map drew, one stretch of them is rock and the rest is left to the trees. All of it rock gave a map of an original with 23 percent 34; S773)
	if (range) for (const r of ranges) { const { g, high } = r; let body = todo.filter(c => ground(c) === g && range(c)); if (!body.length) continue; let over = 0;
		if (makers && makers.mount && body.length > r.goal) { const by = new Map(); for (const c of body) { if (!by.has(stand[c])) by.set(stand[c], []); by.get(stand[c]).push(c); } const all = [...by.keys()], from = seeds[all[(rng() * all.length) | 0]], far = s => (seeds[s].x - from.x) ** 2 + (seeds[s].y - from.y) ** 2, kept = []; for (const s of all.sort((a, b) => far(a) - far(b))) { if (kept.length >= r.goal) break; kept.push(...by.get(s)); } body = kept; } for (const c of body) { if (want[c] !== 'mountain') over++; want[c] = 'mountain'; }
		const by = new Map(); for (const c of high) if (!range(c) && seeds[stand[c]].kind !== 'mountain') { if (!by.has(stand[c])) by.set(stand[c], []); by.get(stand[c]).push(c); }
		for (const [s, l] of [...by].sort((a, b) => (seeds[a[0]].luck * 3.7) % 1 - (seeds[b[0]].luck * 3.7) % 1)) { if (over <= 0) break; for (const c of l) want[c] = seeds[s].kind; over -= l.length; }
		high.unshift(...body); r.most = todo.filter(c => ground(c) === g && want[c] === 'mountain').length; }
	// a single tile of the one among the other goes over to it
	for (const c of todo) { const k = want[c]; if (!GROWS.test(k)) continue; const n = {}; let all = 0; each(c, 1, q => { if (want[q] && ground(q) === ground(c)) { n[want[q]] = (n[want[q]] || 0) + 1; all++; } }); if (all && !n[k]) { const m = Object.keys(n).filter(q => GROWS.test(q)).sort((a, b) => n[b] - n[a])[0]; if (m) want[c] = m; } }
	// a stretch of mountains at open ground with no tree beside it gets a small grove of two by two tiles at its foot, on some of them: maps that draw many mountains have few trees left at the edge (rim 45 percent on seven such maps, 51 on the 18 originals as mountainous)
	let groves = 0;
	for (const c of shuffle(todo.slice())) {
		if (want[c] !== 'mountain' || deep[c] !== 1) continue; let tree = false; each(c, 1, n => { if (/tree|dead/.test(want[n] || '')) tree = true; }); if (tree || rng() >= (deal ? deal.skirt : SKIRT)) continue;
		const wood = seeds[stand[c]].kind; if (!/tree|dead/.test(wood)) continue;
		const at = shuffle([[0, 0], [-1, 0], [0, -1], [-1, -1]]).map(([a, b]) => [0, 1, W, W + 1].map(d => c + b * W + a + d)).find(q => c % W && c % W < W - 1 && q.every(n => n >= 0 && n < N && want[n] === 'mountain' && ground(n) === ground(c)));
		if (at) { for (const n of at) want[n] = wood; groves++; }
	}
	stats.groves = groves;
	const rock = new Map(), rockOf = (g, c) => { const pool0 = poolOf(g).mountain || []; if (pool0.some(ps => ps.real)) { /* as the original mixes them, one rock to a square of 16 tiles */ const key = `${g}|${(c % W) >> 4}|${((c / W) | 0) >> 4}`, l = pool0.filter(ps => ps.length >= 4 && ps.w > 0.05 * Math.max(...pool0.map(q => q.w))); if (l.length) { if (!rock.has(key)) rock.set(key, bySize(l, rng, ps => ps.w)); return rock.get(key); } } if (!rock.has(g)) { const all = pool0, own = all.filter(ps => ps.own && ps.length >= 4), sum = own.reduce((a, ps) => a + weight(ps), 0), usual = own.filter(ps => weight(ps) >= 0.15 * sum);   // a whole range only of a rock the makers lay often on this ground: rough rock is rare on sand and stood there as a range
		rock.set(g, bySize(usual.length ? usual : own.length ? own : all, rng, weight)); } return rock.get(g); };
	const mix = makers ? 0.13 * vary : groups ? 0.12 + 0.2 * rng() : 0;   // a planned map's woods are of more than one kind of tree: of two trees beside each other 67 percent are alike on the originals (57 to 93), ours 85 (78 to 97)
	const setsAt = (c, k) => { if (mix && k === 'tree' && rng() < mix) { const all = poolOf(ground(c))[k] || [], full = all.filter(ps => ps.some(p => p.offs.length >= 4)); if (all.length > 1) return [bySize(full.length && rng() < 0.8 ? full : all, rng, weight)]; } if (range && k === 'mountain' && range(c)) return [rockOf(ground(c), c)]; const s = seeds[stand[c]], by = s.by || (s.by = {}); return by[k] || (by[k] = leadOf(s.ground, k, s.x, s.y)); };

	// ---- the cover: every tile that was blocked is blocked by a piece again -------------------------------------------------------------------------------------------
	const wantMost = Math.round(most * land);
	const order = shuffle(todo.slice()), edge = order.filter(c => { let e = false; each(c, 1, n => { if (!own[n]) e = true; }); return e && compSize[comp[c]] >= 5; });
	// scenery's tiles on which no larger tree fits (its feet are two rows of two, a tile apart): 75 to 1,000 tiles of land on ours, 70 on the originals. There the makers lay a shrub, a stone, a low hill and seldom a single tree (14 to 1,000,
	// ours 37 to 52): so those places come first when the small things are laid
	const crumb = new Uint8Array(N); if (makers) for (const c of todo) { const x = c % W, y = (c / W) | 0, g = ground(c), on = (u, v) => inb(u, v) && own[v * W + u] && ground(v * W + u) === g; if (![[[0, 0], [1, 0], [1, -1], [2, -1]], [[0, -1], [1, -1], [1, 0], [2, 0]]].some(s => s.some(([a, b]) => s.every(([i, j]) => on(x - a + i, y - b + j))))) crumb[c] = 1; }
	// small things as the originals lay them (S752; 23 maps, 2026-12-25): 78 percent of the flowers, shrubs and stumps, 57 of the stones and 63 of the ponds have one of their kind within two tiles, ours 22, 9 and 8. groups[kind]: percent of the
	// pieces that stand in groups of 1, 2, 3 to 4, 5 to 8, 9 to 16, 17 and more; a group is mostly of one set
	// the lakes of a planned map: which one comes first, as often as the makers lay it, then a place where it fits, beside another in six cases of ten. With the place first and whatever fitted there, 60 of 100 on grass were ponds of two and
	// three tiles, on the originals 28 (lakes of eight tiles and more: 58 of 100 there, ours 22; deadtrace.js, 2026-12-25)
	const lakes = (g, n) => {
		const list = poolOf(g).lake.flatMap(ps => { const all = ps.reduce((a, p) => a + p.n, 0) || 1; return ps.map(p => [weight(ps) * p.n / all, Object.assign([p], { w: 1, own: ps.own })]); }), spots = order.filter(c => ground(c) === g && !(range && range(c) && deep[c] > 1)); let had = 0;
		while (had < n && list.length) {
			let v = rng() * list.reduce((a, l) => a + l[0], 0), i = 0; while (i < list.length - 1 && (v -= list[i][0]) >= 0) i++; const ps = list[i][1], size = ps[0].offs.length; if (had && had + size > 1.3 * n) { list.splice(i, 1); continue; }
			const by = c => { let d = 9; each(c, 5, q => { if (kindAt[q] === 'lake') d = Math.min(d, Math.max(Math.abs(q % W - c % W), Math.abs(((q / W) | 0) - ((c / W) | 0)))); }); return d; }, mate = had > 0 && rng() < 0.6, from = (rng() * spots.length) | 0, was = out.length; let tries = 0;
			for (let q = 0; q < spots.length && tries < (size > 3 ? 2000 : 260) && out.length === was; q++) { const c = spots[(from + q) % spots.length]; if (laid[c]) continue; const d = by(c); if (mate ? d > 2 : d <= 5) continue; tries++; lays([ps], c, 'lake', false, true, false, 'use'); }
			if (out.length === was) { if (mate) continue; list.splice(i, 1); } else had += size;
		}
	};
	const strew = (g, k, n) => {
		const sizes = [[1, 1], [2, 2], [3, 4], [5, 8], [9, 16], [17, 24]], sets = poolOf(g)[k], w = groups[k].map((v, i) => 2 * v / (sizes[i][0] + sizes[i][1])), sum = w.reduce((a, b) => a + b, 0), from = edge.filter(c => ground(c) === g); let had = 0; if (makers) { const at = new Map(from.map(c => [c, (k === 'lake' ? (crumb[c] ? 1 : 0) : crumb[c] ? 0 : 0.75) + rng()])); from.sort((a, b) => at.get(a) - at.get(b)); }
		const size = () => { let v = rng() * sum, i = 0; while (i < 5 && v >= w[i]) v -= w[i++]; return sizes[i][0] + ((rng() * (sizes[i][1] - sizes[i][0] + 1)) | 0); };
		for (const [apart, strict] of makers ? [[6, true], [3, true], [2, true], [2, false]] : [[6, false], [3, false]]) for (const c0 of from) {
			if (had >= n) return; if (laid[c0]) continue; let beside = false; each(c0, apart, q => { if (kindAt[q] === k) beside = true; }); if (beside) continue;
			const main = makers ? bySize(sets, rng, ps => weight(ps) * (ps.length ? local(ps[0], c0) : 1)) : sets[(rng() * sets.length) | 0], many = size(), front = [c0], met = new Set(front);
			for (let i = 0; i < many && front.length && had < n;) {
				let at = (rng() * front.length) | 0; if (makers && k !== 'lake') for (let q = 0; q < 3 && !crumb[front[at]]; q++) at = (rng() * front.length) | 0; const c = front[at]; front[at] = front[front.length - 1]; front.pop(); if (laid[c]) continue;
				const was = out.length; if (!(makers ? laySized(rng() < 0.75 ? [main] : sets, c, k, strict, false, true, false, k === 'lake' ? 'use' : true) : lays(rng() < 0.75 ? [main] : sets, c, k, false, true, false, true))) continue; i++;   // a lake's share of the scenery in ponds and small craters gave six craters to 1,000 tiles, theirs two to four
				for (const [dx, dy] of blockedOffsets(out[was].template.mask)) { had++; each((out[was].y + dy) * W + out[was].x + dx, rng() < 0.6 ? 1 : 2, q => { if (own[q] && !laid[q] && !met.has(q) && ground(q) === g && !(range && range(q) && deep[q] > 1)) { met.add(q); front.push(q); } }); }
			}
		}
	};
	// a planned map's river ends (S752): one with no mountain and no pond beside it gets a pond in six cases of ten, else a mountain, whichever fits on tiles that are blocked already (the originals: 44 percent at a lake, 27 at a mountain)
	if (groups && river) {
		const at = new Uint8Array(N); for (const o of atEnds) for (const c of tiles(blocks(o))) at[c] = 1; stats.endsLaid = 0; stats.endsBare = 0; stats.endsWood = 0;
		// (a mill is an end by itself: a pond laid beside it made 62 of 100 of our ends ponds and 7 mills, theirs 30 and 16; and one of seven of theirs goes under a wood and is not seen again; rivercount.js, 2026-12-25)
		for (const o of rest) if (/^waterWheel/i.test(o.type) && o.template && o.template.mask) o.template.mask.forEach((r, i) => [...String(r)].forEach((k, j) => { const x = o.x - (String(r).length - 1 - j), y = o.y - (o.template.mask.length - 1 - i); if (k !== '0' && inb(x, y)) at[y * W + x] = 1; }));
		for (let c = 0; c < N; c++) { if (!river(c)) continue; const x = c % W, y = (c / W) | 0; if ([[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([u, v]) => inb(u, v) && river(v * W + u)).length > 1) continue;
			let has = false; const near = []; each(c, 1, q => { if (at[q]) has = true; if (own[q] && !laid[q]) near.push(q); }); if (has) continue; if (near.length >= 4 && rng() < 0.3) { stats.endsWood++; continue; } shuffle(near); const pond = rng() < 0.42;
			const lay1 = k => near.some(q => { const sets = (poolOf(ground(q))[k] || []).map(ps => (k === 'lake' ? ps.filter(p => /lake/i.test(p.type)) : ps)).filter(ps => ps.length); return sets.length && [true, false].some(full => lays(sets, q, k, false, full, false, true)); });
			if (lay1(pond ? 'lake' : 'mountain') || lay1(pond ? 'mountain' : 'lake')) { stats.endsLaid++; for (const [dx, dy] of blockedOffsets(out[out.length - 1].template.mask)) at[(out[out.length - 1].y + dy) * W + out[out.length - 1].x + dx] = 1; } else stats.endsBare++; }
	}
	// the yard of a sawmill and of an ore pit: a stump or a heap of earth on each tile the plan marked (generate.js, S752); of the makers' own for that ground, whatever this map lays elsewhere
	if (yard && makers) { const all = new Map(); stats.yard = 0; for (const [c, type] of yard) { if (!own[c] || laid[c]) continue; const g = ground(c); if (!all.has(g)) all.set(g, Object.values(makersSets(g) || {}).flat()); const sets = all.get(g).map(ps => ps.filter(p => p.type.replace('DUPLICATE', '') === type)).filter(l => l.length); if (sets.length && lays(sets, c, kindOf(type), false, false, false, 'yard')) stats.yard++; } }
	// Where two grounds meet the wall is tall (S824, the lead: "closed by bushes, single stones and small stumps, so they still read as open; the original has a wall of black mountains there"): of that line's tiles 87 percent have a mountain or a tree on the
	// originals and 2 a low thing, ours 76 and 8 (seamtall.js, 31 originals). So it is laid before the small things: large pieces side by side, on both grounds where they fit so, a single tree only where nothing else has room
	const larger = (sets, least = 2) => (sets || []).map(ps => { const l = ps.filter(p => p.offs.length >= least); l.own = ps.own; l.w = ps.w; return l; }).filter(l => l.length), seam0 = out.length; stats.seam = 0; stats.seamLow = 0;
	if (range && makers) {
		const over1 = c => SIDES.map(([a, b]) => { const x = c % W + a, y = ((c / W) | 0) + b; return inb(x, y) ? y * W + x : -1; }).filter(n => n >= 0 && ground(n) && ground(n) !== ground(c)), high1 = new Uint8Array(N), GREAT = /^(mountain|tree|dead)$/; seamLay = true;
		for (const least of [4, 1]) for (const c of order) {
			if (laid[c]) continue; const other = over1(c); if (!other.length || (least === 1 && other.every(n => high1[n]))) continue; const g = ground(c), pool = poolOf(g), first = GREAT.test(want[c]) && want[c] !== 'dead' && !isLoose(g, want[c]) ? want[c] : 'mountain' /* bare trees show the ground through them */, kinds = [first, 'mountain', 'tree', 'dead'].filter((k, i, l) => pool[k] && l.indexOf(k) === i), was = out.length;
			for (const k of kinds) { if (out.length > was) break;
				if (least === 1) { if (k !== 'mountain' || !lays(pool[k], c, k, false, true)) lays(pool[k], c, k, false, false, false, true); continue; }
				for (const [part, full] of [[SIDE.need, true], [SIDE.need / 2, true], [0, true], [0, false]]) { needs = part; const own1 = larger(setsAt(c, k), k === 'mountain' ? 5 : 4); if ((own1.length && lays(own1, c, k, false, full)) || lays(larger(pool[k], 4), c, k, false, full)) break; } needs = 0; }
			if (out.length > was) { const o = out[was]; stats.seam++; if (least === 1) stats.seamLow++; for (const n of tiles(blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy]))) high1[n] = 1; }
		}
		seamLay = false;
	}
	const seam2 = out.length;
	// ponds first, the largest that fits and well apart, then the small things at the edges
	for (const [g, kinds] of loose) for (const [k, n] of kinds.sort((a, b) => (b[0] === 'lake') - (a[0] === 'lake'))) {
		if (groups && groups[k]) { if (poolOf(g)[k].flat().length) (makers && k === 'lake' ? lakes(g, n) : strew(g, k, n)); continue; }
		let had = 0; const gapTo = k === 'lake' ? 7 : 2, from = k === 'lake' ? order.filter(c => compSize[comp[c]] >= 5) : edge;
		const sets = k === 'lake' ? [poolOf(g)[k].flat().filter(p => p.offs.length >= 3)] : poolOf(g)[k]; if (!sets.flat().length) continue;
		for (const c of from) { if (had >= n) break; if (laid[c] || ground(c) !== g) continue; let beside = false; each(c, gapTo, q => { if (kindAt[q] === k) beside = true; }); if (beside) continue; const was = out.length; if (lays(sets, c, k, false, true)) had += blockedOffsets(out[was].template.mask).length; }
	}
	// the mountains before the trees, so that a range has room for its large pieces, and no more of them than the map drew: a large piece takes tiles of the woods with it
	const cut = new Set();
	for (const { g, most: dealt, high, rest: more, goal } of ranges) {
		// what the small things took of the ranges the mountains get back elsewhere, the next deepest places: 3 to 8 points short of the share drawn, and as many trees too many (6 maps, 2026-12-25)
		let most = dealt; if (makers) { let left = high.filter(c => !laid[c] && want[c] === 'mountain').length; most = Math.max(most, goal); for (const c of more) { if (left >= goal) break; if (laid[c] || want[c] !== 'tree') continue; want[c] = 'mountain'; high.push(c); left++; } }
		let had = 0; const feetOf = o => tiles(blockedOffsets(o.template.mask).map(([dx, dy]) => [o.x + dx, o.y + dy])), count = from => { for (let i = from; i < out.length; i++) for (const n of feetOf(out[i])) if (!cut.has(n)) { cut.add(n); had++; } }; let greatHad = 0; for (let i = seam0; i < seam2; i++) if (kindOf(out[i].type) === 'mountain') { const f = feetOf(out[i]); if (!f.length || ground(f[0]) !== g) continue; if (f.length >= 8) greatHad += f.length; for (const n of f) if (!cut.has(n)) { cut.add(n); had++; } }   // what stands where two grounds meet counts
		// the large ones first, as many as the drawn original has: 32 / 52 / 68 percent of the mountains' feet are in pieces of eight feet and more. Mountains lie over each other there, 1.33 feet to a tile, so the count goes by feet. Taken as they came, smaller ones broke up the ground the large ones need (29 to 36 percent, S773)
		if (makers && makers.largeM) { let big = greatHad; const sized = (sets, large) => sets.map(ps => { const l = ps.filter(p => (large ? p.offs.length >= 8 : p.offs.length >= 5 && p.offs.length < 8)); l.own = ps.own; l.w = ps.w; return l; }).filter(l => l.length), least = SIDE.large * makers.largeM / 100 * Math.min(most, high.length), pool = poolOf(g).mountain || [];
			// side by side first: seven tenths of its feet on free tiles, then a third, then wherever one still covers a tile
			for (const [pass, part] of [[true, SIDE.need], [false, SIDE.need], [true, SIDE.need / 2], [false, SIDE.need / 2], [false, 0]]) for (const c of high) { needs = part; if (big >= least || had >= most) break; if (laid[c] || want[c] !== 'mountain') continue; const was = out.length, own1 = sized(setsAt(c, 'mountain'), true); if ((own1.length && lays(own1, c, 'mountain', false, pass)) || lays(sized(pool, true), c, 'mountain', false, pass)) { big += feetOf(out[was]).length; count(was); } }
			needs = 0;
			// then those of five to seven with six tenths of their feet on free tiles; what gaps are left wait for the small things below
			needs = SIDE.mid;
			for (const c of high) { if (laid[c] || want[c] !== 'mountain') continue; if (had >= most) break; const was = out.length, own1 = sized(setsAt(c, 'mountain'), false); if ([true, false].some(full => (own1.length && lays(own1, c, 'mountain', false, full)) || lays(sized(pool, false), c, 'mountain', false, full))) count(was); } needs = 0; }
		for (const c of high) {
			if (laid[c] || want[c] !== 'mountain') continue; if (had >= most) { want[c] = seeds[stand[c]].kind; continue; } if (makers && makers.largeM) continue;
			const was = out.length; [true, false].some(full => lays(setsAt(c, 'mountain'), c, 'mountain', false, full) || lays(poolOf(g).mountain, c, 'mountain', false, full)); count(was);
		}
	}
	// a planned map's woods (S752, read on 17 crops of 36 by 36 tiles of the originals and 23 of ours, 2026-12-25): a crop of theirs has 50 single trees and 91 larger ones, 45 small mountains and 20 large, ours had 83 and 75, 66 and 15. So the
	// larger pieces of the leading set come first, then those of every set, a single tree last and out of all of them; and where no tree fits a hill or a stone lies before a mountain does: a 2 by 2 mountain alone reads as a button
	// how much of a kind the ground still lacks of what its row gives it, 0 to 1
	const hasOf = new Map(); if (makers) for (const c of todo) if (laid[c] && kindAt[c]) { const key = `${ground(c)}|${kindAt[c]}`; hasOf.set(key, (hasOf.get(key) || 0) + 1); }
	const lack = (g, k) => { const row = rowOf.get(g) || {}, goal = (row[k] || 0) / Math.max(1, Object.values(row).reduce((a, b) => a + b, 0)) * (landOf.get(g) || 0); return goal > 0 ? Math.max(0, 1 - (hasOf.get(`${g}|${k}`) || 0) / goal) : 0; };
	const single = makers && makers.mix && makers.mix.small[0] !== null ? makers.mix.small[0] / 100 : null, trees = [0, 0];   // trees: single ones laid, larger ones
	for (let i = seam0; i < seam2; i++) if (kindOf(out[i].type) === 'tree') trees[blockedOffsets(out[i].template.mask).length < 3 ? 0 : 1]++;
	for (const c of order) {
		if (laid[c]) continue; const kind = want[c], pool = poolOf(ground(c));
		// with the makers' pieces: a larger tree of the wood's own set as often as they lay it; where none fits a single one, of that set mostly, or in three cases of ten a stump, a shrub, a stone, as often as the makers lay each there (dead bushes had a fixed share: 9 to 1,000 scenery tiles on grass, theirs 2)
		if (makers && kind === 'tree' && poolOf(ground(c)).tree.some(ps => ps.w)) {
			const lead = larger(setsAt(c, kind), 4), one = k => (pool[k] || []).map(ps => { const l = ps.filter(p => p.offs.length < 3); l.w = ps.w; return l; }).filter(l => l.length);
			// of the trees 18 / 33 / 47 percent are single ones, from original to original: where they are behind that number one is laid though a larger would fit
			if (single !== null && trees[0] < single * (trees[0] + trees[1]) - 2 && rng() < Math.min(0.97, 0.6 * Math.exp(STREW * mood[c])) && lays(one('tree'), c, kind, false, false, false, true)) { trees[0]++; continue; }
			if (lead.length && [true, false].some(full => laySized(lead, c, kind, false, false, full, false, 'use'))) { trees[1]++; continue; }
			const few = ['plant', 'rock', 'dead', 'hill'].map(q => [q, pool[q] ? ((smallOf.get(ground(c)) || {})[q] || 0) * lack(ground(c), q) : 0]).filter(v => v[1] > 0); if (few.length && rng() < Math.min(0.97, Math.exp(STREW / 2 * mood[c]) * (few.some(v => lack(ground(c), v[0]) > 0.25) ? 0.85 : single !== null && trees[0] > single * (trees[0] + trees[1]) ? 0.7 : 0.3))) { const k = bySize(few, rng, v => v[1])[0]; if (k && laySized(one(k), c, k, true, false, false, false, true)) { const key = `${ground(c)}|${k}`; hasOf.set(key, (hasOf.get(key) || 0) + 1); continue; } }
			const at1 = out.length; if ((rng() < 0.8 && lays(setsAt(c, kind), c, kind, false, false, false, true)) || lays(pool[kind], c, kind, false, false, false, true)) { trees[blockedOffsets(out[at1].template.mask).length < 3 ? 0 : 1]++; continue; }
		}
		// a gap in a range that no mountain of five tiles and more fills is a hill, a stone or a plant there, while the ground has fewer of them than its original: mountains of one to four tiles came 24 to 1,000 tiles of land on ours, 12 on theirs, hills 11 and 17, stones 13 and 18 (pilebench.js, 2026-12-26)
		if (makers && kind === 'mountain' && (pool.mountain || []).some(ps => ps.own)) {
			const lead = larger(setsAt(c, kind), 5); needs = SIDE.mid; const fits = lead.length && [true, false].some(full => lays(lead, c, kind, false, full)); needs = 0; if (fits) continue;
			const few = ['hill', 'rock', 'plant', 'dead'].map(q => [q, pool[q] ? lack(ground(c), q) * ((rowOf.get(ground(c)) || {})[q] || 0) : 0]).filter(v => v[1] > 0.2).map(([k, w]) => [rng() ** (1 / w), k]).sort((a, b) => b[0] - a[0]), at = out.length, k = (few.find(([, q]) => laySized(pool[q], c, q, true, false, false, false, 'use')) || [])[1];
			if (k) { const key = `${ground(c)}|${k}`; hasOf.set(key, (hasOf.get(key) || 0) + blockedOffsets(out[at].template.mask).length); continue; }
		}
		if (groups && kind === 'tree') { const lead = larger(setsAt(c, kind)), all = larger(pool[kind]); if ([true, false].some(full => (lead.length && lays(lead, c, kind, false, full)) || (all.length && lays(all, c, kind, false, full))) || lays(pool[kind] || [], c, kind, false, false, false, true)) continue; }
		// (the makers' grounds: a tile its own kind cannot take goes to the others by what the ground has of them, the small things a little ahead. Trees first everywhere gave lava 57 trees to 1,000 scenery tiles, the originals 11; scentypes.js, 2026-12-25)
		const has = makers && kind !== 'tree' ? rowOf.get(ground(c)) : null, second = (has ? Object.keys(pool).map(k => [k === 'lake' ? -1 : rng() ** (1 / ((has[k] || 0) + (/plant|hill/.test(k) ? 3 : k === 'rock' ? 1 : 0.3))), k]).sort((a, b) => b[0] - a[0]).map(v => v[1]) : groups && kind === 'tree' ? [...(rng() < (makers ? 0.8 : 0.6) ? ['hill', 'rock'] : ['rock', 'hill']), 'dead', 'plant', 'mountain', 'lake', 'other'] : hilly(ground(c)) ? ['hill', 'mountain', 'plant', 'rock', 'tree', 'dead', 'lake', 'other'] : ['tree', 'mountain', 'plant', 'rock', 'dead', 'hill', 'lake', 'other']).filter(k => k !== kind && pool[k]);   // on sand low hills lie where a mountain has no room, not palms: trees were 34 percent of its scenery, the originals' 15 (S744)
		if (deal && [true, false].some(full => lays(setsAt(c, kind), c, kind, false, full) || lays(pool[kind], c, kind, false, full))) continue;
		if (![true, false].some(full => lays(setsAt(c, kind), c, kind, false, full) || lays(pool[kind], c, kind, false, full) || second.some(k => lays(pool[k], c, k, false, full)))) stats.kept++;
	}
	// a tile no piece could take keeps the piece that lay there
	const bare = new Set(todo.filter(c => !laid[c])), stay = bare.size ? old.filter(o => tiles(blocks(o)).some(c => bare.has(c))) : [];
	// of a template's own pieces: one that would hide a stack gives its tiles to the small pieces that hide it least (a golem stood three quarters behind a pine that had been kept, R54)
	const hides = (px, ax, ay) => { let most = 0; const hid = new Map(); for (const [dx, dy, rows] of px || []) { const x = ax + dx, y = ay + dy; if (!inb(x, y)) continue; for (const [o, r] of things.get(y * W + x) || []) if (o.y <= ay && size.get(o).stack) { let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i] & r[i]); hid.set(o, (hid.get(o) || 0) + n); } } for (const [o, n] of hid) most = Math.max(most, n / size.get(o).all); return most; };
	for (let i = stay.length - 1; i >= 0; i--) {
		const o = stay[i], on = tiles(blocks(o)), pool = on.length ? poolOf(ground(on[0])) : {}, ones = Object.entries(pool).flatMap(([k, sets]) => sets.flat().filter(p => p.use && p.offs.length === 1).map(p => [k, p])); if (!ones.length) continue;
		const now = hides(pixels(o.template), o.x, o.y); if (now < 0.25) continue;
		const picks = on.filter(c => bare.has(c) && !laid[c]).map(c => ones.map(([k, p]) => { const ax = c % W - p.offs[0][0], ay = ((c / W) | 0) - p.offs[0][1]; return [hides(pxOf(p), ax, ay) + (k === want[c] ? 0 : 0.03) + 0.02 * rng(), p, ax, ay, k]; }).sort((a, b) => a[0] - b[0])[0]);
		if (!picks.length || Math.max(...picks.map(q => q[0])) >= now) continue;
		for (const [, p, ax, ay, k] of picks) put(p, ax, ay, k); stay.splice(i, 1);
	}
	for (const o of stay) {
		const on = tiles(blocks(o)), pool = poolOf(ground(on[0])), look = String(o.template.animation).toLowerCase(), feet = JSON.stringify(blockedOffsets(o.template.mask.map(String)));   // the ground's own art here too
		if (!Object.values(pool).some(l => l.some(ps => ps.some(p => p.animation.toLowerCase() === look)))) { const like = (pool[kindOf(o.type)] || []).flat().filter(p => JSON.stringify(p.offs) === feet), q = like.some(p => p.use) ? like.map(p => [twins(p, o.x, o.y) + 0.9 * rng(), p]).sort((a, b) => a[0] - b[0])[0][1] : like[0]; if (q)   /* of a template's own pieces the one least seen near by: the first of the list stood six in a row (R128) */ { o.type = q.type; o.subtype = q.subtype || 'object'; o.template = { animation: q.animation, mask: q.mask }; } }
		for (const c of on) laid[c] = 1; mark(o.template, o.x, o.y, o.template.animation); if (style.alike !== undefined || Object.values(pool).some(l => l.some(ps => ps.w))) stands(o.template.animation, o.x, o.y); }
	for (const c of todo) if (GROWS.test(kindAt[c] || '')) want[c] = kindAt[c];
	// ---- trees on the feet of the mountains: of the mountain tiles 14 / 32 / 49 percent have a tree's foot as well on the originals, ours 20 at most (S773). At the rim of a range first, where a wood stands beside it ----------------------------------------------------
	if (makers && makers.over) {
		const isTree = o => /^(tree|dead)$/.test(kindOf(o.type)), on = new Uint8Array(N), rock = todo.filter(c => kindAt[c] === 'mountain'); for (const o of [...out, ...stay]) if (isTree(o)) for (const c of tiles(blocks(o))) on[c] = 1; let has = rock.filter(c => on[c]).length; const goal = makers.over / 100 * rock.length;
		const rank = new Map(rock.map(c => { let wood = 0, open = 0; each(c, 2, (q, a, b) => { if (/^(tree|dead)$/.test(kindAt[q] || '')) wood = Math.max(wood, 3 - Math.max(Math.abs(a), Math.abs(b))); if (!own[q]) open = Math.max(open, 3 - Math.max(Math.abs(a), Math.abs(b))); }); return [c, 1.2 * wood + 0.7 * open + 1.5 * rng()]; }));
		const near = c => { const n = new Map(); each(c, 4, q => { if (/^(tree|dead)$/.test(kindAt[q] || '')) n.set(q, 0); }); const l = [...n.keys()].filter(q => ground(q) === ground(c)); return l.length ? l[(rng() * l.length) | 0] : -1; }; stats.over = 0;
		for (const c of rock.sort((a, b) => rank.get(b) - rank.get(a))) { if (has >= goal) break; if (on[c]) continue; const g = ground(c), pool = poolOf(g), q = near(c), kind = q >= 0 ? kindAt[q] : pool.tree ? 'tree' : 'dead'; if (!pool[kind]) continue; const l = larger(q >= 0 ? setsAt(q, kind) : pool[kind], 3), was = out.length;
			if (!lays(l.length ? l : pool[kind], c, kind, 'over', false, false, 'use')) continue; stats.over++; for (const n of tiles(blockedOffsets(out[was].template.mask).map(([dx, dy]) => [out[was].x + dx, out[was].y + dy]))) if (!on[n]) { on[n] = 1; if (kindAt[n] === 'mountain') has++; } }
	}
	// ---- the packing: more of the stand's own kind over tiles that are blocked, until the map has as many pictures on a tile as it drew ---------------------------------
	const packs = (c, kind) => { const l = setsAt(c, kind); if (!makers || !/^(tree|mountain)$/.test(kind)) return l; const b = larger(l, 4); return b.length ? b : l; };   // larger trees over each other: single ones laid over the wood were a third of ours
	const main = todo.filter(c => /tree|dead|mountain/.test(kindAt[c] || '')), mean = () => main.reduce((a, c) => a + lay[c], 0) / Math.max(1, main.length);
	// how high the pieces are piled, by the mood of the ground (above); the pictures over a tile differ by 24 percent of their mean from window to window there, ours by 18
	const thick = Float32Array.from(mood, v => Math.exp(PILE * v)), level = main.reduce((a, c) => a + thick[c], 0) / Math.max(1, main.length) || 1;
	const first = out.length; let now = mean();
	for (let round = 0; round < 6 && now < style.layers; round++) {
		const was = out.length;
		for (const c of shuffle(main.slice())) {
			if (lay[c] >= style.layers * thick[c] / level + 0.5) continue;
			const kind = kindAt[c]; if (kind !== want[c]) continue;
			if (out.length + stay.length >= wantMost || (makers && makers.pieces && out.length + stay.length >= makers.pieces / 1000 * land && lay[c] >= 2)) break;
			if (lays(packs(c, kind), c, kind, true, false, false, makers && kind === 'tree' ? 'use' : false) && out.length % 64 === 0 && (now = mean()) >= style.layers) break;
		}
		now = mean(); if (out.length === was || out.length + stay.length >= wantMost) break;
	}
	// ---- the last look: a blocked tile that still shows its bare ground gets one more piece whose picture covers it, all its feet on blocked tiles ----------------------
	const shown = (c, rows) => { const u = seen.get(c); let n = 0; for (let i = 0; i < 32; i++) n += bits((u ? u[i] : 0) | (rows ? rows[i] : 0)); return n; };
	stats.closed = 0; stats.bare = 0;
	for (const c of order) {
		if (shown(c) >= THIN) continue;
		const tx = c % W, ty = (c / W) | 0, g = ground(c), pool = poolOf(g), found = [];
		for (const [k, sets] of Object.entries(pool)) { if (k === 'lake') continue; for (const ps of sets) for (const p of ps) for (const [dx, dy, rows] of pxOf(p)) {
			if (p.near && !beside(p.near, c)) break; const n = shown(c, rows); if (n < THIN) continue; const ax = tx - dx, ay = ty - dy;
			if (!p.offs.every(([ox, oy]) => { const x = ax + ox, y = ay + oy; return inb(x, y) && own[y * W + x] && ground(y * W + x) === g; })) continue;
			found.push([Math.min(n, 700) / 700 + (k === want[c] ? 0.4 : 0) + (p.use ? 0.25 * liking(p, c) : 0.3 * rng()) - 0.5 * twins(p, ax, ay) - 0.02 * p.offs.length, p, ax, ay, k]);
		} }
		found.sort((a, b) => b[0] - a[0]);
		const fit = found.filter(([, p, ax, ay]) => !past(p, ax, ay)).slice(0, 24);
		const hit = fit.find(([, p, ax, ay]) => !spoils(p, ax, ay, true)) || fit.find(([, p, ax, ay]) => !spoils(p, ax, ay, false));
		if (hit) { put(hit[1], hit[2], hit[3], hit[4]); stats.closed++; } else stats.bare++;
	}
	stats.packed = out.length - first; stats.after = out.length + stay.length; stats.layers = now; stats.half = half;
	return { objects: [...rest, ...stay, ...out], stats };
}

module.exports = { layArt, WOODS, riverEndPieces, drawStyle, makersStyle, makersSets, taste, styleOf, kindOf, kindFor, isPlainScenery };
