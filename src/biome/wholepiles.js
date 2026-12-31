/**
 * wholepiles.js - a template zone's treasure as the engine lays it (S654, S166; the player: "still lots of apparently unintentionally open loot around monsters seemingly placed to protect it"; TreasurePlacer.cpp
 * createTreasures). Band by band, the richest first, every pile the density asks for is drawn, built as one block with its guard (pileblock.js) and put down whole on the farthest tile that takes it; a pile no
 * tile takes is not made. No count of room: the ground decides, but in a treasure zone, where a pile no tile took is drawn again until the share the player asked for is down (S654, the player 2026-10-12: "larger coldshadow
 * templates are looking loot sparse in a lot of the middle biomes"). Spec: ! LLM Files\2026-12-21_S654-spec-whole-piles.md, step 2.
 *
 * content.js fillBiome gives what only it knows: what an object looks like here (partFor), the player's levers, the guard of a worth, and how an object and a stack are written.
 */
'use strict';

const { pileBlock, placeBlock, bandLeast2 } = require('./pileblock');
const { preparePile } = require('../rmg/piles');
const { heroWays } = require('./heroways');

const GAP = 3;   // the least tiles between a pile drawn again and any other object
const TIERS = ['randomArtifactTreasure', 'randomArtifactMinor', 'randomArtifactMajor', 'randomArtifactRelic'];

/**
 * The piles a zone's bands ask for, in the engine's order: [{ band, least2, asked, piles: [{ objects, value }] }]. tiles(band): the ground the density counts on. lever(o): how many of an object the player's sliders
 * ask for in place of one (1 the pile as drawn); one more than its own pile's share becomes a pile of its own.
 */
function drawPiles({ bands, tiles, pool, lever = () => 1, rng }) {
	const out = []; let densities = 0;
	for (const band of [...(bands || [])].sort((a, b) => b.max - a.max)) {
		densities += band.density || 0;
		const asked = Math.floor(tiles(band) * (band.density || 0) / 400), row = { band, least2: bandLeast2(band.min, densities), asked, piles: [] };
		for (let made = 0, empty = 0; made < asked && empty < asked;) {
			const pile = preparePile(pool, band, rng);
			if (!pile.objects.length) { empty++; continue; }
			made++;
			const objects = [];
			for (const o of pile.objects) {
				const k = lever(o); let n = 1;
				if (k !== 1) n = Math.floor(k) + (rng() < k % 1 ? 1 : 0);
				if (n > 0) objects.push(o);
				for (; n > 1; n--) row.piles.push({ objects: [o] });
			}
			if (objects.length) row.piles.push({ objects });
		}
		out.push(row);
	}
	return out;
}

/** The Artifact quality lever: major and relic counts leaned by `lean`, the zone's number of artifacts unchanged. entryOf(type): the pool's object of a tier. */
function leanTiers(rows, lean, entryOf) {
	if (lean === 1) return;
	const at = []; for (const r of rows) for (const p of r.piles) p.objects.forEach((o, i) => { if (TIERS.includes(o.type)) at.push([p, i, TIERS.indexOf(o.type)]); });
	const n = TIERS.map((_, t) => at.filter(a => a[2] === t).length), w = n.map((c, t) => c * (t > 1 ? lean : 1)), sum = w.reduce((a, b) => a + b, 0);
	if (!sum) return;
	const want = []; let carry = 0;
	w.forEach((v, t) => { const e = at.length * v / sum + carry, k = Math.floor(e + 1e-9); carry = e - k; for (let q = k; q > 0; q--) want.push(t); });
	at.sort((a, b) => a[2] - b[2]).forEach(([p, i, t], k) => { const u = want[k]; if (u === undefined || u === t) return; const e = entryOf(TIERS[u]); if (e) p.objects[i] = e; });
}

/**
 * Lays the drawn piles on the ground g (pileblock.js zoneGround). partFor(o): the object as a part { type, subtype, tpl, value, shut, pickup, ... } or null where it has no look on this ground; guardFor(value, parts):
 * the guard of a pile worth that much, or null; dearFrom: the worth over which a guard may not stand beside a road; noGuard(c): a tile no guard may take; partFits(part, x, y): a rule of ours a part keeps to besides; lay(part, x, y, pile), post(guard, x, y, pile): write them; shut(cells): the ways past the guard,
 * which scenery has to cover.
 * shareOf(band): the part of the piles asked for that has to land (0 none), again(band): another pile drawn for the band, or null. The engine lands 6 in 10 of a treasure zone's rich piles.
 * Returns per band { min, max, asked, drawn, placed, guarded, bare (a pile whose block has no tile for its guard) }.
 */
function layPiles(g, rows, { partFor, guardFor, dearFrom, noGuard = () => false, partFits = null, lay, post, shut = null, shareOf = null, again = null, rng }) {
	return rows.map(({ band, least2, asked, piles }) => {
		const t = { min: band.min, max: band.max, asked, drawn: 0, placed: 0, guarded: 0, bare: 0, again: 0 };
		const build = ({ objects }) => {
			const parts = objects.map(partFor).filter(Boolean);
			if (!parts.length) return null;
			const value = parts.reduce((s, q) => s + (q.value || 0), 0), guard = guardFor(value, parts), block = pileBlock(parts, !!guard, rng);
			if (!block) return null;
			t.drawn++; if (guard && !block.guard) t.bare++;
			return { block, guard: block.guard ? guard : null, value };
		};
		const put = ({ block, guard, value }, least = least2) => {
			const at = placeBlock(g, block, { least2: least, dear: value > dearFrom, noGuard, fits: partFits && ((x, y) => block.placed.every(q => partFits(q.part, x + q.x, y + q.y))) });
			if (!at) return;
			t.placed++; const pile = { value, guard, parts: block.placed.length, way: at.way }; if (shut) shut(at.closed);
			for (const q of block.placed) lay(q.part, at.x + q.x, at.y + q.y, pile);
			if (guard) { t.guarded++; post(guard, at.x + block.guard[0], at.y + block.guard[1], pile); }
		};
		// a band's blocks are all built before the first goes down, as the engine does it
		for (const b of piles.map(build)) if (b) put(b);
		// a pile the player's sliders emptied is not asked for again (drawPiles)
		const want = shareOf && again ? Math.round(Math.min(asked, piles.length) * shareOf(band)) : 0;
		// first at the engine's distance from everything; then nearer, in a land that got under half of them: a small one has no tile six tiles from all else (72 wide, a treasure zone of 185 tiles took none of
		// its rich piles). Never nearer than GAP, or its stack stands beside another
		const few = Math.max(4, asked);
		for (let tries = 0; t.placed < (tries < few ? want : Math.ceil(want / 2)) && tries < 3 * few; tries++) {
			const p = again(band), b = p && build(p);
			if (b) { t.again++; put(b, tries < few ? least2 : Math.min(least2, Math.max(GAP * GAP, tries < 2 * few ? least2 / 2 : 0))); }
		}
		return t;
	});
}

/** The most tiles of an empty dead end that may be shut off with a guarded pile's side. */
const NOOK = 8;

/**
 * After every pass that opens ground: a side of a guarded pile that a hero or a flyer could stand on past every stack's ring gets one tile of scenery again, where nobody needs that tile. First the pile's dear parts and
 * dwellings, then its cheap loot: a chest that can be taken for nothing is an open way in to the relic behind it (the lead's dear_chain.js, 2026-12-22: 16 of 1,353 on Headquarters 108, the engine's maps 0 of 471). Cheap loot
 * of any pile that still stands free beside a dear part moves a few tiles off, and its tile is shut (its own open side may be ground a hero walks, which stays); it is never taken away.
 * A side stays open where it is a road, held ground or the last way in to something else, or where shutting it would part ground a hero walks, over loot and through stacks or without a fight: a way opened for a start goes before the pile (the
 * lead, 2026-12-22; S638, S295), and so does the way to anything else. Runs before the last flyer guard (guardhigh.js), so a side that can be shut costs no second guard (S110). Returns { open, shut, left, moved, chain }: chain the dear parts still free behind loot.
 */
function shutAgain(plan, W, H, l, blocked, rng, entry) {
	const { blockingCells, visitableCells, allowedDirs, footprintFits, footprintBlock, makeConnectivityGuard, REMOVABLE_TYPES, OCCUPIED, RESERVED } = require('./content');
	const { singleTemplate } = require('./decor'), { barrierTemplate } = require('./economy');
	const base = l * W * H, D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]], inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, out = { open: 0, shut: 0, left: 0, moved: 0, chain: 0 };
	const RICH = /^(randomArtifactRelic|randomArtifactMajor|artifact|pandoraBox|prison)$/, HOUSE = /^creatureGenerator/, MON = /^(monster|randomMonster)/, here = plan.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask);
	const loot = here.filter(o => !MON.test(o.type) && REMOVABLE_TYPES.has(o.type)), dear = here.filter(o => o.__pileGuard && (RICH.test(o.type) || HOUSE.test(o.type))), rich = dear.filter(o => RICH.test(o.type));
	if (!dear.length) return out;
	const on = new Set(), ring = new Set(), door = new Map(), lootAt = new Map(), water = l === 0 && plan.p && plan.p.water, roads = plan.roadCells || new Set(), calm = blocked.slice();
	const doorsOf = o => visitableCells(o.template, o.x, o.y).flatMap(([vx, vy]) => allowedDirs(o.template).map(([dx, dy]) => [vx + dx, vy + dy])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const enter = o => {
		for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inb(x, y)) { on.add(y * W + x); if (REMOVABLE_TYPES.has(o.type) && !MON.test(o.type)) lootAt.set(y * W + x, o); }
		if (!MON.test(o.type)) for (const c of doorsOf(o)) { if (!door.has(c)) door.set(c, new Set()); door.get(c).add(o); }
	};
	for (const o of here) {
		enter(o);
		if (MON.test(o.type)) for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(vx + dx, vy + dy)) { ring.add((vy + dy) * W + vx + dx); calm[base + (vy + dy) * W + vx + dx] |= OCCUPIED; }
	}
	const land = c => !(plan.openMask && !plan.openMask[c]) && !(water && water[c]) && plan.zone[c] >= 0, ground = c => !on.has(c) && land(c);
	const sides = o => { const own = new Set(visitableCells(o.template, o.x, o.y).map(([x, y]) => y * W + x)); return [...new Set(visitableCells(o.template, o.x, o.y).flatMap(([vx, vy]) => (HOUSE.test(o.type) ? allowedDirs(o.template) : D8).map(([dx, dy]) => [vx + dx, vy + dy])).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x))].filter(c => !own.has(c)); };
	const ringed = o => [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].some(([x, y]) => ring.has(y * W + x));
	const walk = makeConnectivityGuard(blocked, l, W, H, 0), noFight = makeConnectivityGuard(calm, l, W, H, 0);
	// Without a fight (cuts): over loot, on whatever part of the map the tile lies; noFight counts loot as a wall and watches the largest part alone. mine: a pile whose loot is no way (nobody should come over it
	// without a fight). What a hero comes to with fights and all is asked of heroways.js: a way that ran over a chest looked like no way at all, and shutting it walled in what lay behind (the Reviewer, 2026-12-23: 27
	// buildings and 73 pickups on 14 template maps, a gold mine and a crystal cavern among them)
	const softAt = new Map(), all8 = new Set(D8.map(([a, b]) => a + ',' + b)), dirsOf = new Map();
	const soften = o => { if (!REMOVABLE_TYPES.has(o.type)) return; if (!dirsOf.has(o.template)) dirsOf.set(o.template, MON.test(o.type) ? all8 : new Set(allowedDirs(o.template).map(([a, b]) => a + ',' + b))); for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (inb(x, y)) softAt.set(y * W + x, o); };   // a prison's other tile stays a wall
	const hardAt = new Uint8Array(W * H); for (const o of here) { soften(o); if (!REMOVABLE_TYPES.has(o.type)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inb(x, y)) hardAt[y * W + x] = 1; }
	const goes = (c, calmly, mine) => land(c) && !hardAt[c] && (softAt.has(c) ? !(calmly && mine !== undefined && softAt.get(c).__pile === mine) : !(blocked[base + c] & OCCUPIED)) && !(calmly && ring.has(c));
	const by = (from, to) => { const o = softAt.get(to), on = softAt.get(from); if (on && on.type !== 'prison' && dirsOf.get(on.template).size < 8 && !dirsOf.get(on.template).has(((to % W) - (from % W)) + ',' + (((to / W) | 0) - ((from / W) | 0)))) return false; return !o || dirsOf.get(o.template).has(((from % W) - (to % W)) + ',' + (((from / W) | 0) - ((to / W) | 0))); };
	const nexts = (c, calmly, mine) => { const x = c % W, y = (c / W) | 0, r = []; for (const [dx, dy] of D8) if (inb(x + dx, y + dy)) { const n = (y + dy) * W + x + dx; if (goes(n, calmly, mine) && by(c, n)) r.push(n); } return r; };   // a pickup is entered by its own sides, and left by them too where it has fewer than eight: a lost wagon stays (heroways.js, R63)
	// whether tile c, shut, parts what stands round it: the grounds beside it no longer meet, but for a dead end of a few empty tiles that nobody wants
	const cuts = (c, calmly, mine) => {
		const beside = D8.map(([dx, dy]) => [c % W + dx, ((c / W) | 0) + dy]).filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x).filter(n => goes(n, calmly, mine)), of = new Map(); let wanted = 0;
		for (const s of beside) {
			if (of.has(s)) continue;
			const q = [s], seen = new Set([c, s]); let left = beside.filter(n => n !== s && !of.has(n)).length, plain = true; of.set(s, s);
			for (let h = 0; h < q.length; h++) {
				if (left <= 0 && q.length > NOOK) break;
				const t = q[h]; if (softAt.has(t) || roads.has(t) || (blocked[base + t] & RESERVED) || (door.get(t) || new Set()).size) plain = false;
				for (const n of nexts(t, calmly, mine)) if (!seen.has(n)) { seen.add(n); q.push(n); if (beside.includes(n) && !of.has(n)) { of.set(n, s); left--; } }
			}
			if (q.length > NOOK || !plain) wanted++;
		}
		return wanted > 1;
	};
	// what a hero comes to, asked again after every change (heroways.js); a dead end of a few empty tiles that nobody wants may go
	let ways = null;
	const hero = () => ways || (ways = heroWays({ W, H, objects: plan.objects.filter(o => (o.l || 0) === l), C: require('./content'), ground: c => land(c) && (softAt.has(c) || !(blocked[base + c] & OCCUPIED)), water: water ? c => !!water[c] : null, held: c => roads.has(c) || !!(blocked[base + c] & RESERVED) }));
	// a tile a building of another pile or of none is entered from stays open always
	const needed = (c, o) => [...(door.get(c) || [])].some(q => q !== o && !(q.__pile && q.__pile === o.__pile) && !REMOVABLE_TYPES.has(q.type));
	const parted = (c, o) => hero().loses([c], NOOK) || cuts(c, true, o.__pile);
	const shut = (c, o) => {
		const x = c % W, y = (c / W) | 0, terrain = plan.biomeTerrain[plan.zone[c]];
		if (needed(c, o) || roads.has(c) || (blocked[base + c] & RESERVED) || parted(c, o)) return false;
		let d = null; for (let k = 0; k < 6 && !d; k++) { const t = (k < 3 && singleTemplate(terrain, rng)) || barrierTemplate(terrain, rng); const on = t ? blockingCells(t.tpl, x, y) : []; if (on.length === 1 && on[0][0] === x && on[0][1] === y) d = t; }   // some block the tile beside their anchor
		if (!d) return false;
		// the pile's own way-in mark lies on the tile: it is the way being shut
		const was = blocked[base + c]; blocked[base + c] = 0;
		if (!footprintFits(d.tpl, x, y, l, W, H, blocked)) { blocked[base + c] = was; return false; }
		footprintBlock(d.tpl, x, y, l, W, H, blocked); calm[base + c] |= OCCUPIED; on.add(c); plan.objects.push(entry(d.type, x, y, d.tpl, d.subtype)); walk.refresh(); noFight.refresh(); ways = null; return true;
	};
	const close = list => { for (const o of list) for (const c of sides(o)) if (ground(c) && !ring.has(c)) { out.open++; if (shut(c, o)) out.shut++; else out.left++; } };
	close(dear); close(loot.filter(o => o.__pileGuard && !rich.includes(o) && !ringed(o)));
	// what a hero or a flyer takes for nothing: loot with an open side past every ring, then loot whose side is such loot
	const free = () => { const f = new Set(), q = []; for (const o of loot) if (!ringed(o) && sides(o).some(c => ground(c) && !ring.has(c))) { f.add(o); q.push(o); }
		while (q.length) for (const c of sides(q.pop())) { const n = lootAt.get(c); if (n && !f.has(n) && !ringed(n)) { f.add(n); q.push(n); } } return f; };
	// whether pickup q is taken at n with c shut, and is in nobody's way there: one entered from some sides only (a wagon, a prison) is a wall from the others
	const stands = (q, n, c) => { const d = allowedDirs(q.template); return d.some(([dx, dy]) => { const u = n % W + dx, v = ((n / W) | 0) + dy, t = v * W + u; return inb(u, v) && t !== c && hero().reached(t); }) && (d.length >= 8 || !hero().loses([n])); };
	const partAt = new Set(here.filter(o => o.__pileGuard).flatMap(o => sides(o)));
	for (let round = 0; round < 3; round++) {
		const f = free(); let did = 0;
		for (const o of rich) if (f.has(o)) for (const c of sides(o)) {
			const q = lootAt.get(c), cells = q ? blockingCells(q.template, q.x, q.y) : [];
			if (!q || !f.has(q) || RICH.test(q.type) || cells.length !== 1) continue;
			const wasX = q.x, wasY = q.y, zc = plan.zone[c], mark = blocked[base + c], near = hero(); let to = null;
			for (let r = 1; r <= 8 && !to; r++) for (let dy = -r; dy <= r && !to; dy++) for (let dx = -r; dx <= r; dx++) {
				const x = wasX + dx, y = wasY + dy, n = y * W + x;
				if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || !ground(n) || ring.has(n) || !near.reached(n) || plan.zone[n] !== zc || partAt.has(n) || door.has(n) || roads.has(n) || (blocked[base + n] & RESERVED)) continue;
				if (footprintFits(q.template, x, y, l, W, H, blocked, true) && stands(q, n, c) && walk.accepts([n]) && noFight.accepts([n])) { to = [x, y]; break; }
			}
			if (!to) continue;
			const leave = () => { for (const s of door.values()) s.delete(q); for (const [n, p] of [...lootAt]) if (p === q) { lootAt.delete(n); on.delete(n); softAt.delete(n); } };
			leave(); blocked[base + c] &= ~OCCUPIED; calm[base + c] &= ring.has(c) ? 0xff : ~OCCUPIED; walk.refresh(); noFight.refresh(); ways = null;
			[q.x, q.y] = to; enter(q); soften(q);
			if (!shut(c, o)) { leave(); q.x = wasX; q.y = wasY; enter(q); soften(q); ways = null; blocked[base + c] = mark; calm[base + c] |= OCCUPIED; walk.refresh(); noFight.refresh(); continue; }
			q.instanceName = `${q.type}_${q.x}_${q.y}_${l}`; delete q.__walled; delete q.__guardAt; delete q.__pile; delete q.__pileGuard;
			footprintBlock(q.template, q.x, q.y, l, W, H, blocked); calm[base + q.y * W + q.x] |= OCCUPIED; walk.refresh(); noFight.refresh(); out.moved++; did++;
		}
		if (!did) break;
	}
	const f = free(); out.chain = rich.filter(o => f.has(o)).length;
	return out;
}

/**
 * A free layout (Classic, S110, S654): a dear piece in no stack's ring that a hero takes for nothing, over open ground or over loot nothing guards, although a stack was posted on its way in: a late pass took a wall of its
 * pile (a road's corner step, Classic 108 two players seed 3, the major at (41,81)), and the side it opened is often one a hero needs, so it cannot be shut. The piece trades places with the nearest cheap piece of its area
 * that lies in a ring, is reached through that ring alone, and whose stack is as strong as the least guard the piece would be posted (content.js dearNeed; the lead: a major under 1,800 of gnolls is not guarded). The same tiles stay taken and no loot comes or goes. A Pandora's box and a prison stay: their
 * guards are sized for them. A dear piece no stack is near is guardhigh.js's, which runs next. A stack whose creature the game has still to roll cannot be judged here and takes no trade: the run at the end can. VMAPGEN_OPEN_TRADE=0
 * leaves it out, for a reading beside the rule. Returns { open, traded, left, names }, names: the pieces left open.
 *
 * last: the second run, by generate.js, after the passes that take something off at the end (a building too near its like, scenery over rock, a piece moved in from the edge): each can take the wall of a pile that stood closed
 * in the first run (Classic 144 four players seed 4: the shrine at (48,32) beside the major at (49,32)). No guard pass comes after it, so a piece with no stack near trades there too, on a template map as well, and a Pandora's box trades where
 * the stack is worth at least its reward (content.js pandoraBoxValue, S432), or for creatures and spells the kind's own median guard. The stacks are creatures by then:
 * worth(m) is their strength, 0 when nobody knows it. A cheap piece left under a picture (plan.hiddenPickups, displacePickups) takes no part, nor
 * does a tile the piece's own picture would leave the map from, nor an artifact a seer's hut asks for. VMAPGEN_LAST_TRADE=0 leaves this run out.
 */
function tradeOpen(plan, W, H, l, { last = false, worth = null } = {}) {
	const out = { open: 0, traded: 0, left: 0, names: [] };
	if (process.env.VMAPGEN_OPEN_TRADE === '0' || (last && process.env.VMAPGEN_LAST_TRADE === '0')) return out;
	const { blockingCells, visitableCells, dearNeed, stackWorth, pandoraBoxValue, LOOT_GUARD_STRENGTH, REMOVABLE_TYPES } = require('./content'), pool = (plan.objectPools && plan.objectPools.guards) || [], bare = id => String(id).replace(/^core:/, '');
	const asked = new Set(!last ? [] : plan.objects.concat(plan.huts || []).filter(o => o.type === 'seerHut').flatMap(o => (((o.options || {}).quest || {}).limiter || {}).artifacts || []).map(bare)), hidden = (last && plan.hiddenPickups) || new Set();
	const fits = (o, x, y) => !last || (y >= o.template.mask.length - 1 && x >= Math.max(...o.template.mask.map(r => r.length)) - 1 && !(o.type === 'campfire' && plan.noFire && plan.noFire(y * W + x)));
	const RICH = /^(randomArtifactRelic|randomArtifactMajor|artifact|pandoraBox|prison)$/, SWAPS = /^(randomArtifactRelic|randomArtifactMajor|artifact)$/, CHEAP = /^(resource|randomResource|treasureChest|campfire)$/, MON = /^(monster|randomMonster)/;
	const here = plan.objects.filter(o => (o.l || 0) === l && o.template && o.template.mask), stacks = here.filter(o => MON.test(o.type)), loot = here.filter(o => !MON.test(o.type) && REMOVABLE_TYPES.has(o.type));
	const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, visits = o => visitableCells(o.template, o.x, o.y), tiles = o => [...blockingCells(o.template, o.x, o.y), ...visits(o)].filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const round = list => { const s = new Set(); for (const [vx, vy] of list) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(vx + dx, vy + dy)) s.add((vy + dy) * W + vx + dx); return s; };
	const on = new Set(), lootAt = new Map(), ring = new Set(), water = l === 0 && plan.p && plan.p.water;
	for (const o of here) for (const c of tiles(o)) on.add(c);
	for (const o of loot) for (const c of tiles(o)) lootAt.set(c, o);
	for (const m of stacks) for (const c of round(visits(m))) ring.add(c);
	const ground = c => !on.has(c) && !(plan.openMask && !plan.openMask[c]) && !(water && water[c]) && plan.zone[c] >= 0;
	const sides = o => { const s = round(visits(o)); for (const c of tiles(o)) s.delete(c); return [...s]; }, ringed = o => tiles(o).some(c => ring.has(c));
	// the ground outside every ring in one piece of more than NOOK tiles: what is open past a stack, where a nook behind it is not (the readers of finished maps draw the same line, sight.js openAccess)
	const NOOK = 30, wide = new Set();
	if (last) for (let seen = new Set(), s = 0; s < W * H; s++) {
		if (seen.has(s) || ring.has(s) || !ground(s)) continue;
		const part = [s]; seen.add(s);
		for (let i = 0; i < part.length; i++) { const x = part[i] % W, y = (part[i] / W) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const n = (y + dy) * W + x + dx; if (inb(x + dx, y + dy) && !seen.has(n) && !ring.has(n) && ground(n)) { seen.add(n); part.push(n); } } }
		if (part.length > NOOK) for (const c of part) wide.add(c);
	}
	// what a hero takes for nothing: loot with an open side past every ring, then loot whose side is such loot. In the last run a piece inside a ring too, where wide ground lies beside it: a pickup is taken from the tile
	// beside it and the game asks no guard there (CGameHandler::moveHero, a blocking visit), so a ring over the piece alone guards nothing (S166; Coldshadow 200, 42 of 989 strong artifacts). A hero who steps onto a
	// taken piece's tile inside a ring does meet the stack, so the way on over loot leads over unringed loot alone.
	const free = () => {
		const f = new Set(loot.filter(o => (ringed(o) ? sides(o).some(c => wide.has(c)) : sides(o).some(c => ground(c) && !ring.has(c))))), q = [...f].filter(o => !ringed(o));
		while (q.length) for (const c of sides(q.pop())) { const n = lootAt.get(c); if (n && !f.has(n) && (last || !ringed(n))) { f.add(n); if (!ringed(n)) q.push(n); } }
		return f;
	};
	// whether a stack's ring is on the way in to the loot that hangs together with o
	const posted = o => { const s = new Set([o]), q = [o]; while (q.length) for (const c of sides(q.pop())) { const n = lootAt.get(c); if ((ring.has(c) && ground(c)) || (n && ringed(n))) return true; if (n && !s.has(n)) { s.add(n); q.push(n); } } return false; };
	const one = o => { const b = blockingCells(o.template, o.x, o.y); return b.length === 1 && b[0][0] === o.x && b[0][1] === o.y; }, faces = o => JSON.stringify(o.template.visitableFrom || null);
	const closed = o => { const s = sides(o).filter(ground); return s.length > 0 && s.every(c => ring.has(c)); };
	// a template's treasure and junction lands of one kind lend each other the place where the piece's own land has none; a start's keep to themselves
	const kin = z => { const t = plan.zoneMeta && plan.zoneMeta[z] && plan.zoneMeta[z].spec && plan.zoneMeta[z].spec.type; return t && !/Start$/.test(t) ? t : null; };
	let taken = free();   // asked again after a trade alone
	for (const o of loot.filter(p => RICH.test(p.type) && (p.type !== 'prison' || Number((p.options || {}).experience) >= 90000))) {   // a small prison is no dear piece
		if (!taken.has(o) || !(last || posted(o)) || (o.type === 'artifact' && asked.has(bare(o.subtype)))) continue;
		out.open++;
		const boxed = last && o.type === 'pandoraBox' ? pandoraBoxValue(o) || LOOT_GUARD_STRENGTH.pandoraBox : 0, need = Math.max(dearNeed(o, plan.p), boxed), sure = last ? worth || (() => 0) : m => stackWorth(m.guardCreature && pool.find(c => c.id === m.guardCreature), m.options && m.options.amount), fit = m => sure(m) >= need, far = p => Math.hypot(p.x - o.x, p.y - o.y);
		const home = plan.zone[o.y * W + o.x], partner = near => loot.filter(p => CHEAP.test(p.type) && one(p) && near(plan.zone[p.y * W + p.x]) && faces(p) === faces(o) && ringed(p) && closed(p)
			&& !(last && taken.has(p)) && !hidden.has(p) && fits(o, p.x, p.y) && fits(p, o.x, o.y)
			&& stacks.some(m => round(visits(m)).has(p.y * W + p.x) && fit(m))).sort((a, b) => far(a) - far(b))[0];
		const q = !(SWAPS.test(o.type) || boxed > 0) || !one(o) ? null : partner(z => z === home) || (last && kin(home) ? partner(z => z !== home && kin(z) === kin(home)) : null);
		if (!q) { out.left++; out.names.push(`${o.type} (${o.x},${o.y})`); continue; }
		[o.x, o.y, q.x, q.y] = [q.x, q.y, o.x, o.y];
		for (const p of [o, q]) { lootAt.set(p.y * W + p.x, p); p.instanceName = `${p.type}_${p.x}_${p.y}_${l}`; delete p.__walled; delete p.__guardAt; }
		out.traded++; taken = free();
	}
	return out;
}

module.exports = { drawPiles, leanTiers, layPiles, shutAgain, tradeOpen, TIERS };
