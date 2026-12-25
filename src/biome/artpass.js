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
const { blockedOffsets } = require('./retile');

const KEYS = STYLES.keys, NEAR = 6, THIN = 307;   // THIN: 30 percent of a tile's 1,024 pixels
/** The kind of a piece by its object type; the same words the lists in artstyles.json were made with. */
const kindOf = t => (/mountain|volcano|glacier/i.test(t) ? 'mountain' : /deadVeg/i.test(t) ? 'dead' : /tree|palm|pine|oak|spruce|fir|birch|swampFoliage|willow/i.test(t) ? 'tree'
	: /lake|crater|canyon|tarPit|delta|lavaFlow|sandPit/i.test(t) ? 'lake' : /hill|dune/i.test(t) ? 'hill' : /rock|outcropping|boulder|stalag|mound/i.test(t) ? 'rock'
		: /shrub|flower|mushroom|moss|vine|cactus|mandrake|plant|log|stump/i.test(t) ? 'plant' : 'other');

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
function layArt({ W, H, objects, ground, line, river = null, setsOf, isScenery, blocks, visits, pixels, entry, style, rng, most = 0.27 }) {
	const N = W * H, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const tiles = list => list.filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const each = (c, r, fn) => { const x = c % W, y = (c / W) | 0; for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (inb(x + dx, y + dy)) fn((y + dy) * W + x + dx, dx, dy); };

	// the grounds that have pieces of their own, and each one's pieces by kind and set
	const pools = new Map();
	const poolOf = g => {
		if (pools.has(g)) return pools.get(g);
		const by = {};
		for (const list of Object.values(setsOf(g) || {})) for (const s of list) {
			if (s.factions && s.factions.length) continue;
			const ps = [];
			for (const t of s.templates || []) {
				const mask = t.mask.map(String), offs = blockedOffsets(mask);
				if (!offs.length || mask.some(r => /[AT]/.test(r))) continue;
				const lies = []; mask.forEach((r, i) => [...r].forEach((k, j) => { if (/[VB]/.test(k)) lies.push([-(r.length - 1 - j), -(mask.length - 1 - i)]); }));
				ps.push({ type: t.type, subtype: t.subtype, animation: t.animation, mask, offs, lies, px: null });
			}
			if (ps.length) (by[kindOf(ps[0].type)] = by[kindOf(ps[0].type)] || []).push(ps);
		}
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
		if (anew && ends.has(o)) atEnds.push(o);
		(anew && !ends.has(o) ? old : rest).push(o);
	}
	for (const o of rest) if (o.template) for (const c of tiles(blocks(o))) held[c] = 1;
	for (const o of old) for (const c of tiles(blocks(o))) if (!held[c]) own[c] = 1;
	const todo = []; for (let c = 0; c < N; c++) if (own[c]) todo.push(c);
	const stats = { tiles: todo.length, before: old.length, after: 0, packed: 0, kept: 0, layers: 0, riverEnds: atEnds.length, want: style.layers };
	if (!todo.length) return { objects, stats };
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
		for (const [o, n] of hid) { const s = size.get(o), sum = n + (spent.get(o) || 0); if (s.gate && extra) return true; if (s.small ? sum * 8 > s.all : sum > Math.min(400, s.all / 20)) return true; }
		return false;
	};

	// ---- laying a piece -----------------------------------------------------------------------------------------------------------------------------------------------
	const laid = new Uint8Array(N), lay = new Uint8Array(N), kindAt = new Array(N).fill(null), foot = new Map(), out = [], cellKey = (x, y) => ((y / NEAR) | 0) * 4096 + ((x / NEAR) | 0);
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
	const lays = (sets, c, kind, extra, full) => {   // full: no piece that leaves a third or more of its own tiles looking like open ground
		const tx = c % W, ty = (c / W) | 0, g = ground(c), found = [];
		for (const ps of sets) for (const p of ps) {
			if (full && thinOf(p) * 3 >= p.offs.length) continue;
			for (const [ox, oy] of p.offs) {
				const ax = tx - ox, ay = ty - oy; let fresh = 0, ok = true;
				for (const [dx, dy] of p.offs) { const x = ax + dx, y = ay + dy, n = y * W + x; if (!inb(x, y) || !own[n] || ground(n) !== g) { ok = false; break; } if (!laid[n]) fresh++; }
				if (!ok) continue;
				let thin = 0; if (extra) { for (const [dx, dy] of p.lies) { const x = ax + dx, y = ay + dy; if (inb(x, y) && own[y * W + x] && lay[y * W + x] < style.layers) thin++; } if (thin * 2 < p.lies.length) continue; }
				found.push([(extra ? thin : fresh + 0.35 * p.offs.length) * (0.75 + 0.5 * rng()) - (extra ? 0.8 * p.lies.length : 0.8 + 0.8 * p.offs.length) * twins(p, ax, ay) - (extra ? 0 : 1.6 * thinOf(p)), p, ax, ay]);
			}
		}
		found.sort((a, b) => b[0] - a[0]);
		for (let i = 0; i < Math.min(12, found.length); i++) { const [, p, ax, ay] = found[i]; if (!spoils(p, ax, ay, extra)) { put(p, ax, ay, kind); return true; } }
		return false;
	};

	// ---- stands ------------------------------------------------------------------------------------------------------------------------------------------------------
	// The tiles are cut into stands round seeds five to seven tiles apart. What a stand is follows a slow wave over the map, so that woods lie by woods and mountains
	// by mountains; how much of each kind there is comes from the drawn row, ground by ground.
	const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
	const comp = new Int32Array(N).fill(-1), compSize = []; for (const s of todo) { if (comp[s] >= 0) continue; const id = compSize.length, q = [s]; comp[s] = id; for (let h = 0; h < q.length; h++) each(q[h], 1, n => { if (own[n] && comp[n] < 0 && ground(n) === ground(s)) { comp[n] = id; q.push(n); } }); compSize.push(q.length); }
	const gap = 4 + Math.floor(rng() * 3), seeds = [], stand = new Int32Array(N).fill(-1), queue = [];
	for (const c of shuffle(todo.slice())) { if (stand[c] >= 0) continue; const x = c % W, y = (c / W) | 0; if (seeds.some(s => s.comp === comp[c] && Math.max(Math.abs(s.x - x), Math.abs(s.y - y)) < gap)) continue; stand[c] = seeds.length; seeds.push({ x, y, comp: comp[c], ground: ground(c), n: 0 }); queue.push(c); }
	for (let h = 0; h < queue.length; h++) { const c = queue[h]; seeds[stand[c]].n++; const ns = []; each(c, 1, n => { if (own[n] && stand[n] < 0 && comp[n] === comp[c]) ns.push(n); }); for (const n of shuffle(ns)) { stand[n] = stand[c]; queue.push(n); } }
	const waves = Array.from({ length: 5 }, () => { const a = rng() * Math.PI * 2, len = 22 + rng() * 26; return [Math.cos(a) / len, Math.sin(a) / len, rng()]; }), wave = (x, y) => waves.reduce((s, [a, b, p]) => s + Math.sin(2 * Math.PI * (a * x + b * y + p)), 0);
	// flowers, stumps, shrubs, stones and ponds stand singly, never as a stand of their own; bare trees only on a ground where the originals have woods of them (snow, lava, swamp)
	const bareWoods = g => { const rows = STYLES.originals.grounds[g] || []; return rows.length > 3 && rows.map(r => r[1]).sort((a, b) => a - b)[rows.length >> 1] >= 5; };
	const isLoose = (g, kind) => /plant|rock|other|lake/.test(kind) || (kind === 'dead' && !bareWoods(g));
	const lead = new Map(), leadOf = (g, kind, x, y) => {   // one set of a kind leads over a wide area (48 tiles); in some stands a second one is mixed in, or stands in its place
		const sets = poolOf(g)[kind]; if (isLoose(g, kind) || sets.length < 2 || sets[0].length < 6) return sets; const k = `${g}|${kind}|${(x / 48) | 0}|${(y / 48) | 0}`; if (!lead.has(k)) lead.set(k, (rng() * sets.length) | 0);
		const main = sets[lead.get(k)], second = sets[(rng() * sets.length) | 0], v = rng(); return v < 0.65 ? [main] : v < 0.9 ? [main, second] : [second];
	};
	const loose = [];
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
		// the small shares are strewn, the large ones follow the wave: mountains at one end, bare trees and woods at the other
		const strewn = have.filter(k => k === 'hill'), main = ['mountain', 'dead', 'tree'].filter(k => have.includes(k) && !isLoose(g, k));
		for (const s of shuffle(big.slice())) { const k = strewn.filter(q => left[q] >= s.n * 0.5).sort((a, b) => left[b] - left[a])[0]; if (!k) break; s.kind = k; left[k] -= s.n; }
		const free = big.filter(s => !s.kind), room = free.reduce((a, s) => a + s.n, 0), msum = main.reduce((a, k) => a + Math.max(0, left[k]), 0) || 1; let i = 0, used = 0;
		for (const s of free) { if (!main.length) { s.kind = strewn[0] || Object.keys(pool)[0]; continue; } while (i < main.length - 1 && used >= room * Math.max(0, left[main[i]]) / msum) { used = 0; i++; } s.kind = main[i]; used += s.n; }
	}
	for (const s of seeds) s.sets = leadOf(s.ground, s.kind, s.x, s.y);

	// ---- the cover: every tile that was blocked is blocked by a piece again -------------------------------------------------------------------------------------------
	const wantMost = Math.round(most * land);
	const order = shuffle(todo.slice()), edge = order.filter(c => { let e = false; each(c, 1, n => { if (!own[n]) e = true; }); return e && compSize[comp[c]] >= 5; });
	// ponds first, the largest that fits and well apart, then the small things at the edges
	for (const [g, kinds] of loose) for (const [k, n] of kinds.sort((a, b) => (b[0] === 'lake') - (a[0] === 'lake'))) {
		let had = 0; const gapTo = k === 'lake' ? 7 : 2, from = k === 'lake' ? order.filter(c => compSize[comp[c]] >= 5) : edge;
		const sets = k === 'lake' ? [poolOf(g)[k].flat().filter(p => p.offs.length >= 3)] : poolOf(g)[k]; if (!sets.flat().length) continue;
		for (const c of from) { if (had >= n) break; if (laid[c] || ground(c) !== g) continue; let beside = false; each(c, gapTo, q => { if (kindAt[q] === k) beside = true; }); if (beside) continue; const was = out.length; if (lays(sets, c, k, false, true)) had += k === 'lake' ? blockedOffsets(out[was].template.mask).length : 1; }
	}
	for (const c of order) {
		if (laid[c]) continue; const s = seeds[stand[c]], pool = poolOf(s.ground);
		const second = ['tree', 'plant', 'rock', 'dead', 'hill', 'lake', 'mountain', 'other'].filter(k => k !== s.kind && pool[k]);
		if (![true, false].some(full => lays(s.sets, c, s.kind, false, full) || lays(pool[s.kind], c, s.kind, false, full) || second.some(k => lays(pool[k], c, k, false, full)))) stats.kept++;
	}
	// a tile no piece could take keeps the piece that lay there
	const bare = new Set(todo.filter(c => !laid[c])), stay = bare.size ? old.filter(o => tiles(blocks(o)).some(c => bare.has(c))) : [];
	for (const o of stay) { for (const c of tiles(blocks(o))) laid[c] = 1; mark(o.template, o.x, o.y, o.template.animation); }
	// ---- the packing: more of the stand's own kind over tiles that are blocked, until the map has as many pictures on a tile as it drew ---------------------------------
	const main = todo.filter(c => /tree|dead|mountain/.test(kindAt[c] || '')), mean = () => main.reduce((a, c) => a + lay[c], 0) / Math.max(1, main.length);
	const first = out.length; let now = mean();
	for (let round = 0; round < 6 && now < style.layers; round++) {
		const was = out.length;
		for (const c of shuffle(main.slice())) {
			if (lay[c] >= style.layers + 0.5) continue;
			const s = seeds[stand[c]]; if (kindAt[c] !== s.kind) continue;
			if (out.length + stay.length >= wantMost) break;
			if (lays(s.sets, c, s.kind, true) && out.length % 64 === 0 && (now = mean()) >= style.layers) break;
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
			found.push([Math.min(n, 700) / 700 + (k === seeds[stand[c]].kind ? 0.4 : 0) + 0.3 * rng() - 0.5 * twins(p, ax, ay) - 0.02 * p.offs.length, p, ax, ay, k]);
		} }
		found.sort((a, b) => b[0] - a[0]);
		const hit = found.slice(0, 24).find(([, p, ax, ay]) => !spoils(p, ax, ay, true)) || found.slice(0, 24).find(([, p, ax, ay]) => !spoils(p, ax, ay, false));
		if (hit) { put(hit[1], hit[2], hit[3], hit[4]); stats.closed++; } else stats.bare++;
	}
	stats.packed = out.length - first; stats.after = out.length + stay.length; stats.layers = now; stats.half = half;
	return { objects: [...rest, ...stay, ...out], stats };
}

module.exports = { layArt, riverEndPieces, drawStyle, kindOf };
