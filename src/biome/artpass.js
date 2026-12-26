/**
 * artpass.js - Classic's scenery is laid as hand-made maps lay it (S480, S483), last of all, on exactly the tiles scenery blocks already.
 *
 * K, S480: "the 10-billion micro biomes being all classic does is 1. not what i asked for; 2. not like classic heroes and; 3. not variable at all"; S483: the micro
 * biomes are the scenery styles that change every few tiles. Read on 100 originals (artstyles.json; the plan is 2026-12-22_S480-plan-classic-scenery.md):
 *  - an original lays its trees and mountains over each other until two to three and a half pictures lie on a tile; the engine's cover, and retile.js after it, mark
 *    an overlap down and end at 1.8, a thin hatch;
 *  - its scenery is mostly trees and mountains, in stands of one kind; ours drew one recipe for every zone, with a lake or crater set always in it;
 *  - one original is wooded and the next is bare rock; ours were all alike.
 * So a map draws one place in the list of the originals, least wooded first, and takes that row's shares on every ground it has; by the map's feel (classicFeel.js; K,
 * S340: "some should feel exactly like old school heroes, some should feel like VCMI/HOTA nostalgia, but not all") the rows are stock Nostalgia's. How many pictures
 * lie on a tile is drawn from the originals on every map: the thin look is what K complained of (the lead, 2026-12-22: pack every map).
 *
 * What does not change: which tiles are blocked. No way, guard, reach or start is touched. The same piece near by is marked down (K, 2026-10-03: "a lot of terrain
 * blocker repetition that looks really bad"), the same kind is wanted. Nothing may hide what a player needs to see: see `spoils` below.
 */
'use strict';

const STYLES = require('./artstyles.json');
const { blockedOffsets, bySize } = require('./retile');

const GROWS = /^(mountain|tree|dead)$/, KEYS = STYLES.keys, NEAR = 6, THIN = 307;   // THIN: 30 percent of a tile's 1,024 pixels
// how a tile's place among the mountains is ranked: a step farther from open ground, its stand's luck, the slow wave (S727; set on 20 finished maps against the originals' depths and rims)
const [DEEP, LUCK, SLOW, TWIN, SKIRT] = (process.env.VMAPGEN_ART_RANK || '1,2.2,0.2,0.5,0.4').split(',').map(Number);
// a stand of its own luck, and mountains no more than the map drew (S727, 2026-12-24): laid by the row above the woods came out at 6 tiles a tree tile (28 before S727, the originals 17) and mountains 4 to 11 points over the row drawn.
// On 12 maps, two evenly spaced draws each: woods 22, trees at 58 percent of the mountains' rim (originals 59), 32 percent of the tree tiles in groves of 15 and less (40; before 72). null: as Golems Aplenty was accepted
const WOODS = { gap: 4, luck: 4.5, slow: 0.2, skirt: 0 };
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

/** A template's own scenery (template-settings.json `scenery`): { layers, shares: { ground: [percent in the order of artstyles.json's keys] } }; a ground it does not name takes the first. */
function styleOf(own) {
	const first = Object.values(own.shares)[0];
	return { from: 'the template\'s original', wooded: 0, layers: own.layers, shares: ground => { const row = own.shares[ground] || first, out = {}; KEYS.forEach((k, i) => { out[k] = row[i]; }); out.other = Math.max(0, 100 - row.reduce((a, b) => a + b, 0)); return out; } };
}

/**
 * The pieces a river needs at its ends (S679, K 2026-10-12: "strange creek beginning and ends"): for every river tile with at most one river tile beside it, one mountain or lake with a blocked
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
function layArt({ W, H, objects, ground, line, river = null, setsOf, isScenery, blocks, visits, pixels, entry, style, rng, most = 0.27, deal = WOODS }) {
	const N = W * H, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const tiles = list => list.filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const each = (c, r, fn) => { const x = c % W, y = (c / W) | 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (inb(x + dx, y + dy)) fn((y + dy) * W + x + dx, dx, dy); };

	// the grounds that have pieces of their own, and each one's pieces by kind and set
	const pools = new Map();
	const poolOf = g => {
		if (pools.has(g)) return pools.get(g);
		const by = {};
		for (const [word, list] of Object.entries(setsOf(g) || {})) for (const s of list) {
			if (s.factions && s.factions.length) continue;
			const ps = [];
			for (const t of s.templates || []) {
				const mask = t.mask.map(String), offs = blockedOffsets(mask);
				if (!offs.length || mask.some(r => /[AT]/.test(r))) continue;
				const lies = []; mask.forEach((r, i) => [...r].forEach((k, j) => { if (/[VB]/.test(k)) lies.push([-(r.length - 1 - j), -(mask.length - 1 - i)]); }));
				ps.push({ type: t.type, subtype: t.subtype, animation: t.animation, mask, offs, lies, px: null });
			}
			// a set of two kinds (bare and green trees) is one to each
			const kinds = new Map(); for (const p of ps) { const k = kindFor(word, p.type); if (!kinds.has(k)) kinds.set(k, []); kinds.get(k).push(p); }
			for (const [k, l] of kinds) { l.own = !/:/.test(s.name || ''); (by[k] = by[k] || []).push(l); }
		}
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
	for (const o of old) for (const c of tiles(blocks(o))) if (!held[c]) own[c] = 1;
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
		size.set(o, { all, small: small.test(o.type), gate: /monolith|gate|portal|whirlpool/i.test(o.type) });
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
				if (now > 820 || (now > 512 && (extra || near[c]))) return true;
				if (now > 512 && !(over.has(c) && over.get(c).n > 512)) made++;
			}
			for (const [o, r] of things.get(c) || []) if (o.y < ay || (o.y === ay && !size.get(o).small)) { let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i] & r[i]); if (n) hid.set(o, (hid.get(o) || 0) + n); }
		}
		if (made && half + made > halfMax) return true;
		for (const [o, n] of hid) { const s = size.get(o), sum = n + (spent.get(o) || 0); if (s.gate && extra) return true; if (s.small ? sum * 8 > s.all || sum >= 32 : sum > Math.min(400, s.all / 20)) return true; }
		return false;
	};

	// ---- laying a piece -----------------------------------------------------------------------------------------------------------------------------------------------
	const laid = new Uint8Array(N), lay = new Uint8Array(N), kindAt = new Array(N).fill(null), want = new Array(N).fill(null), foot = new Map(), out = [], cellKey = (x, y) => ((y / NEAR) | 0) * 4096 + ((x / NEAR) | 0);
	const twins = (p, ax, ay) => { let n = 0; for (let by = ((ay - NEAR) / NEAR) | 0; by <= ((ay + NEAR) / NEAR | 0); by++) for (let bx = ((ax - NEAR) / NEAR) | 0; bx <= ((ax + NEAR) / NEAR | 0); bx++) for (const q of foot.get(by * 4096 + bx) || []) if (q[0] === p.animation && Math.abs(q[1] - ax) <= NEAR && Math.abs(q[2] - ay) <= NEAR) n++; return n; };
	const mark = (template, ax, ay, animation) => {
		const m = template.mask; m.forEach((r, i) => [...String(r)].forEach((k, j) => { if (!/[VB]/.test(k)) return; const x = ax - (r.length - 1 - j), y = ay - (m.length - 1 - i); if (inb(x, y)) lay[y * W + x]++; }));
		for (const [dx, dy, rows] of pixels({ animation, mask: m }) || []) {
			const x = ax + dx, y = ay + dy; if (!inb(x, y)) continue; const c = y * W + x;
			if (own[c]) { let u = seen.get(c); if (!u) seen.set(c, u = new Uint32Array(32)); for (let i = 0; i < 32; i++) u[i] |= rows[i]; }
			if (y < ay && !wall[c]) { let u = over.get(c); if (!u) { u = new Uint32Array(32); u.n = 0; over.set(c, u); } const was = u.n > 512; let n = 0; for (let i = 0; i < 32; i++) { u[i] |= rows[i]; n += bits(u[i]); } u.n = n; if (!was && n > 512) half++; }
			for (const [o, r] of things.get(c) || []) if (o.y < ay || (o.y === ay && !size.get(o).small)) { let n = 0; for (let i = 0; i < 32; i++) n += bits(rows[i] & r[i]); if (n) spent.set(o, (spent.get(o) || 0) + n); }
		}
	};
	const put = (p, ax, ay, kind) => {
		out.push(entry(p.type, ax, ay, { animation: p.animation, mask: p.mask }, p.subtype || 'object'));
		for (const [dx, dy] of p.offs) { const c = (ay + dy) * W + ax + dx; laid[c] = 1; if (!kindAt[c]) kindAt[c] = kind; }
		mark(p, ax, ay, p.animation);
		const k = cellKey(ax, ay); if (!foot.has(k)) foot.set(k, []); foot.get(k).push([p.animation, ax, ay]);
	};
	// a kept piece counts as laid: its picture in the layers, and its place, so the same picture is not laid again beside it
	const stands = (animation, ax, ay) => { const k = cellKey(ax, ay); if (!foot.has(k)) foot.set(k, []); foot.get(k).push([animation, ax, ay]); };
	for (const o of atEnds) { mark(o.template, o.x, o.y, o.template.animation); stands(o.template.animation, o.x, o.y); }
	/** The best piece of the sets for tile c: all its feet on tiles that are ours and of this ground; new tiles count, the same piece near by counts against. */
	const lays = (sets, c, kind, extra, full, look) => {   // look: only whether one fits, nothing is laid
		   // full: no piece that leaves a third or more of its own tiles looking like open ground
		const tx = c % W, ty = (c / W) | 0, g = ground(c), found = [];
		for (const ps of sets) for (const p of ps) {
			if (full && thinOf(p) * 3 >= p.offs.length) continue;
			for (const [ox, oy] of p.offs) {
				const ax = tx - ox, ay = ty - oy; let fresh = 0, ok = true;
				for (const [dx, dy] of p.offs) { const x = ax + dx, y = ay + dy, n = y * W + x; if (!inb(x, y) || !own[n] || ground(n) !== g) { ok = false; break; } if (!laid[n]) fresh++; }
				if (!ok) continue;
				// a wood's or a range's piece keeps to the tiles dealt to its kind, so that neither grows over the other's
				let strays = 0; if (GROWS.test(kind)) for (const [dx, dy] of p.offs) { const n = (ay + dy) * W + ax + dx, k = extra ? kindAt[n] : want[n]; if (k !== kind && GROWS.test(k || '')) strays++; }
				let thin = 0; if (extra) { for (const [dx, dy] of p.lies) { const x = ax + dx, y = ay + dy; if (inb(x, y) && own[y * W + x] && lay[y * W + x] < style.layers) thin++; } if (thin * 2 < p.lies.length) continue; }
				found.push([(extra ? thin : fresh + 0.35 * p.offs.length) * (0.75 + 0.5 * rng()) - (extra ? 0.8 * p.lies.length : 0.8 + TWIN * p.offs.length) * twins(p, ax, ay) - (extra ? 0 : 1.6 * thinOf(p)) - 1.2 * strays, p, ax, ay]);
			}
		}
		found.sort((a, b) => b[0] - a[0]);
		for (let i = 0; i < Math.min(12, found.length); i++) { const [, p, ax, ay] = found[i]; if (!spoils(p, ax, ay, extra)) { if (!look) put(p, ax, ay, kind); return true; } }
		return false;
	};

	// ---- stands ------------------------------------------------------------------------------------------------------------------------------------------------------
	// The tiles are cut into stands round seeds five to seven tiles apart; how much of each kind there is comes from the drawn row, ground by ground. Mountains take the inside of a clump and
	// trees grow round them (S727, 2026-12-23, K on the scenery: "THIS IS A GOOD CASE STUDY IN HOW WE DO SCENEREY VS HOW THE BASEGAME DOES IT"). Read on 90 originals: beside open ground 28 percent of
	// the scenery is mountain and 50 trees, three tiles in 62 and 30; a tree stands at 58 percent of the mountains' rim, 68 on grass. Laid by a slow wave alone, woods by woods and mountains by
	// mountains, ours had 34 and 37, 44 and 38, and 31 percent.
	const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
	const comp = new Int32Array(N).fill(-1), compSize = []; for (const s of todo) { if (comp[s] >= 0) continue; const id = compSize.length, q = [s]; comp[s] = id; for (let h = 0; h < q.length; h++) each(q[h], 1, n => { if (own[n] && comp[n] < 0 && ground(n) === ground(s)) { comp[n] = id; q.push(n); } }); compSize.push(q.length); }
	const gap = (deal ? deal.gap : 4) + Math.floor(rng() * 3), seeds = [], stand = new Int32Array(N).fill(-1), queue = [];
	for (const c of shuffle(todo.slice())) { if (stand[c] >= 0) continue; const x = c % W, y = (c / W) | 0; if (seeds.some(s => s.comp === comp[c] && Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < gap)) continue; stand[c] = seeds.length; seeds.push({ x, y, comp: comp[c], ground: ground(c), n: 0 }); queue.push(c); }
	for (let h = 0; h < queue.length; h++) { const c = queue[h]; seeds[stand[c]].n++; const ns = []; each(c, 1, n => { if (own[n] && stand[n] < 0 && comp[n] === comp[c]) ns.push(n); }); for (const n of shuffle(ns)) { stand[n] = stand[c]; queue.push(n); } }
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
		const all = poolOf(g)[kind], full = all.filter(ps => ps.some(p => p.offs.length >= 4)), sets = full.length && !isLoose(g, kind) && (full.some(ps => ps.own) || !all.some(ps => ps.own)) ? full : all;   // on sand the game's own palms are single trees alone: they keep their chance beside a mod's groves (S744)
		if (isLoose(g, kind) || sets.length < 2 || sets[0].length < 6) return sets; const k = `${g}|${kind}|${(x / 48) | 0}|${(y / 48) | 0}`; if (!lead.has(k)) lead.set(k, bySize(sets, rng, ps => ps.length));   // a set leads as often as it has pieces: each piece of a kind is as likely as the next (S744)
		const main = lead.get(k), second = bySize(sets, rng, ps => ps.length), v = rng(); return v < 0.65 ? [main] : v < 0.9 ? [main, second] : [second];
	};
	const loose = [], ranges = [];   // ranges: per ground the tiles dealt to mountains, the deepest first, and how many there may be
	for (const g of new Set(seeds.map(s => s.ground))) {
		const here = seeds.filter(s => s.ground === g), pool = poolOf(g), row = style.shares(g), area = here.reduce((a, s) => a + s.n, 0);
		const have = Object.keys(row).filter(k => pool[k] && row[k] > 0), sum = have.reduce((a, k) => a + row[k], 0) || 1, left = {}; for (const k of have) left[k] = area * row[k] / sum;
		if (!have.length) { for (const s of here) s.kind = Object.keys(pool)[0]; continue; }
		// what a row gives to bare trees where they are no wood goes to the woods
		if (left.dead && !bareWoods(g) && pool.tree) { left.tree = (left.tree || 0) + left.dead * 0.8; left.dead *= 0.2; if (!have.includes('tree')) have.push('tree'); }
		// little clumps first: no mountains there, so what grows small takes them
		const little = shuffle(here.filter(s => compSize[s.comp] < 5)), big = here.filter(s => compSize[s.comp] >= 5).sort((a, b) => wave(a.x, a.y) - wave(b.x, b.y));
		// (what stands singly on the originals: trees 58 percent, plants 25, stones 12)
		const single = { tree: 40, dead: 18, plant: 25, rock: 12 }, grows = Object.keys(single).filter(k => pool[k]);
		for (const s of little) { const ks = grows.length ? grows : have; let v = rng() * ks.reduce((a, k) => a + (single[k] || 1), 0), k = ks[0]; for (const q of ks) { v -= single[q] || 1; k = q; if (v < 0) break; } s.kind = k; left[k] = (left[k] || 0) - s.n; }
		loose.push([g, have.filter(k => isLoose(g, k) && left[k] > 0).map(k => [k, left[k]])]);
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
		ranges.push({ g, most, high });
	}
	for (const c of todo) if (!want[c]) want[c] = seeds[stand[c]].kind;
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
	const setsAt = (c, k) => { const s = seeds[stand[c]], by = s.by || (s.by = {}); return by[k] || (by[k] = leadOf(s.ground, k, s.x, s.y)); };

	// ---- the cover: every tile that was blocked is blocked by a piece again -------------------------------------------------------------------------------------------
	const wantMost = Math.round(most * land);
	const order = shuffle(todo.slice()), edge = order.filter(c => { let e = false; each(c, 1, n => { if (!own[n]) e = true; }); return e && compSize[comp[c]] >= 5; });
	// ponds first, the largest that fits and well apart, then the small things at the edges
	for (const [g, kinds] of loose) for (const [k, n] of kinds.sort((a, b) => (b[0] === 'lake') - (a[0] === 'lake'))) {
		let had = 0; const gapTo = k === 'lake' ? 7 : 2, from = k === 'lake' ? order.filter(c => compSize[comp[c]] >= 5) : edge;
		const sets = k === 'lake' ? [poolOf(g)[k].flat().filter(p => p.offs.length >= 3)] : poolOf(g)[k]; if (!sets.flat().length) continue;
		for (const c of from) { if (had >= n) break; if (laid[c] || ground(c) !== g) continue; let beside = false; each(c, gapTo, q => { if (kindAt[q] === k) beside = true; }); if (beside) continue; const was = out.length; if (lays(sets, c, k, false, true)) had += blockedOffsets(out[was].template.mask).length; }
	}
	// the mountains before the trees, so that a range has room for its large pieces, and no more of them than the map drew: a large piece takes tiles of the woods with it
	const cut = new Set();
	for (const { g, most, high } of ranges) {
		let had = 0; const count = from => { for (let i = from; i < out.length; i++) for (const [dx, dy] of blockedOffsets(out[i].template.mask)) { const n = (out[i].y + dy) * W + out[i].x + dx; if (!cut.has(n)) { cut.add(n); had++; } } };
		for (const c of high) {
			if (laid[c] || want[c] !== 'mountain') continue; if (had >= most) { want[c] = seeds[stand[c]].kind; continue; }
			const was = out.length; [true, false].some(full => lays(setsAt(c, 'mountain'), c, 'mountain', false, full) || lays(poolOf(g).mountain, c, 'mountain', false, full)); count(was);
		}
	}
	for (const c of order) {
		if (laid[c]) continue; const kind = want[c], pool = poolOf(ground(c));
		const second = (hilly(ground(c)) ? ['hill', 'mountain', 'plant', 'rock', 'tree', 'dead', 'lake', 'other'] : ['tree', 'mountain', 'plant', 'rock', 'dead', 'hill', 'lake', 'other']).filter(k => k !== kind && pool[k]);   // on sand low hills lie where a mountain has no room, not palms: trees were 34 percent of its scenery, the originals' 15 (S744)
		if (deal && [true, false].some(full => lays(setsAt(c, kind), c, kind, false, full) || lays(pool[kind], c, kind, false, full))) continue;
		if (![true, false].some(full => lays(setsAt(c, kind), c, kind, false, full) || lays(pool[kind], c, kind, false, full) || second.some(k => lays(pool[k], c, k, false, full)))) stats.kept++;
	}
	// a tile no piece could take keeps the piece that lay there
	const bare = new Set(todo.filter(c => !laid[c])), stay = bare.size ? old.filter(o => tiles(blocks(o)).some(c => bare.has(c))) : [];
	for (const o of stay) {
		const on = tiles(blocks(o)), pool = poolOf(ground(on[0])), look = String(o.template.animation).toLowerCase(), feet = JSON.stringify(blockedOffsets(o.template.mask.map(String)));   // the ground's own art here too
		if (!Object.values(pool).some(l => l.some(ps => ps.some(p => p.animation.toLowerCase() === look)))) { const q = (pool[kindOf(o.type)] || []).flat().find(p => JSON.stringify(p.offs) === feet); if (q) { o.type = q.type; o.subtype = q.subtype || 'object'; o.template = { animation: q.animation, mask: q.mask }; } }
		for (const c of on) laid[c] = 1; mark(o.template, o.x, o.y, o.template.animation); }
	for (const c of todo) if (GROWS.test(kindAt[c] || '')) want[c] = kindAt[c];
	// ---- the packing: more of the stand's own kind over tiles that are blocked, until the map has as many pictures on a tile as it drew ---------------------------------
	const main = todo.filter(c => /tree|dead|mountain/.test(kindAt[c] || '')), mean = () => main.reduce((a, c) => a + lay[c], 0) / Math.max(1, main.length);
	const first = out.length; let now = mean();
	for (let round = 0; round < 6 && now < style.layers; round++) {
		const was = out.length;
		for (const c of shuffle(main.slice())) {
			if (lay[c] >= style.layers + 0.5) continue;
			const kind = kindAt[c]; if (kind !== want[c]) continue;
			if (out.length + stay.length >= wantMost) break;
			if (lays(setsAt(c, kind), c, kind, true) && out.length % 64 === 0 && (now = mean()) >= style.layers) break;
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
			const n = shown(c, rows); if (n < THIN) continue; const ax = tx - dx, ay = ty - dy;
			if (!p.offs.every(([ox, oy]) => { const x = ax + ox, y = ay + oy; return inb(x, y) && own[y * W + x] && ground(y * W + x) === g; })) continue;
			found.push([Math.min(n, 700) / 700 + (k === want[c] ? 0.4 : 0) + 0.3 * rng() - 0.5 * twins(p, ax, ay) - 0.02 * p.offs.length, p, ax, ay, k]);
		} }
		found.sort((a, b) => b[0] - a[0]);
		const hit = found.slice(0, 24).find(([, p, ax, ay]) => !spoils(p, ax, ay, true)) || found.slice(0, 24).find(([, p, ax, ay]) => !spoils(p, ax, ay, false));
		if (hit) { put(hit[1], hit[2], hit[3], hit[4]); stats.closed++; } else stats.bare++;
	}
	stats.packed = out.length - first; stats.after = out.length + stay.length; stats.layers = now; stats.half = half;
	return { objects: [...rest, ...stay, ...out], stats };
}

module.exports = { layArt, WOODS, riverEndPieces, drawStyle, styleOf, kindOf, kindFor, isPlainScenery };
