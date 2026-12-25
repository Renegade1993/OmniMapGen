'use strict';
/**
 * questArtifacts.js - the artifact a seer's hut asks for lies on the map (S393, 2026-12-22).
 *
 * The fill drew a name for every hut and nothing put that artifact down: 0 of 98 huts on template maps could be served, the engine's 64 of 64.
 * The engine (QuestArtifactPlacer.cpp placeQuestArtifacts) takes a random artifact one or two zones from the hut and writes the asked one in its
 * place, then bans that artifact from the map's random draws (CMapGenerator::banQuestArt). This pass does the same on the finished objects, after
 * every pass that moves or removes one.
 *
 * Where it differs from the engine, on purpose:
 *  - the engine asks for a treasure class artifact and replaces the random artifact whose value is nearest the hut's reward, a relic too; here the
 *    asked artifact has the class of the one it replaces (treasure first, then minor), so its pile and its guard still fit;
 *  - a hero on foot from some start has to reach it (guards are fought, gates and monoliths taken; no boat, no flying, no border or quest guard);
 *  - with nothing within two zones it looks farther, then in the hut's own zone; the engine then places nothing;
 *  - a named artifact that lies there already is asked for as it is;
 *  - an artifact a hero takes without a fight is asked for only on a map with no guarded one at all (the engine lays the asked one in a guarded pile, 0 of 40 open;
 *    ours were 84 of 175 before 2026-12-24, S110);
 *  - with nothing to ask for at all the hut asks for resources.
 */
const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES } = require('./content');

const CLASSES = ['treasure', 'minor'];
const RARE = ['mercury', 'sulfur', 'crystal', 'gems'];
const N8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const SHUT = /^(borderGuard|borderGate|questGuard)$/;
const full = id => (String(id).includes(':') ? String(id) : `core:${id}`);

/**
 * The artifacts a hut may ask for, class -> ids, by the engine's rule (initQuestArtsRemaining, legalArtifact): a hero can wear it, it is no
 * combined artifact and no part of one, and the map does not ban it.
 * artifacts: the asset index's map (id -> { cls, worn, components, h3Index, mapArt }); traits: H3's own table (number -> { cls, worn });
 * arts: the H3 numbers that have map art; useMods: the map declares its mods.
 */
function questPool(artifacts, traits, arts, { useMods = false, banned = [] } = {}) {
	const part = new Set(), ban = new Set([...banned].map(full)), out = { treasure: [], minor: [] };
	for (const a of artifacts.values()) for (const c of a.components || []) part.add(c);
	for (const [id, a] of artifacts) {
		if (!useMods && !id.startsWith('core:')) continue;
		if (ban.has(id) || part.has(id) || (a.components || []).length) continue;
		const h3 = typeof a.h3Index === 'number' ? traits.get(a.h3Index) : null;
		const cls = a.cls || (h3 && h3.cls), worn = a.worn || !!(h3 && h3.worn);
		if (!worn || !out[cls] || !(a.mapArt || (typeof a.h3Index === 'number' && arts.has(a.h3Index)))) continue;
		out[cls].push(id);
	}
	return out;
}

/** The land a hero walks: which piece of it every tile belongs to, joined through gates and monoliths. solid(l, c) is rock or water. */
function walkPieces(objects, W, H, NL, solid) {
	const WH = W * H, N = WH * NL, held = new Uint8Array(N), piece = new Int32Array(N).fill(-1);
	for (let l = 0; l < NL; l++) for (let c = 0; c < WH; c++) if (solid(l, c)) held[l * WH + c] = 1;
	const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	for (const o of objects) {
		if (!o.template || !o.template.mask || (REMOVABLE_TYPES.has(o.type) && !SHUT.test(o.type))) continue;
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inside(x, y)) held[(o.l || 0) * WH + y * W + x] = 1;
	}
	let n = 0;
	for (let i = 0; i < N; i++) {
		if (held[i] || piece[i] >= 0) continue;
		const q = [i]; piece[i] = n;
		while (q.length) {
			const at = q.pop(), l = Math.floor(at / WH), x = (at % WH) % W, y = ((at % WH) / W) | 0;
			for (const [dx, dy] of N8) {
				if (!inside(x + dx, y + dy)) continue;
				const m = l * WH + (y + dy) * W + x + dx;
				if (!held[m] && piece[m] < 0) { piece[m] = n; q.push(m); }
			}
		}
		n++;
	}
	const up = Array.from({ length: n }, (_, k) => k), root = k => { while (up[k] !== k) { up[k] = up[up[k]]; k = up[k]; } return k; };
	/** the pieces an object is used from: its own tile when it is picked up, else the ground a hero comes to it by */
	const around = o => {
		const l = o.l || 0, out = new Set();
		for (const [x, y] of visitableCells(o.template, o.x, o.y)) {
			if (!inside(x, y)) continue;
			const own = piece[l * WH + y * W + x];
			if (own >= 0) { out.add(root(own)); continue; }
			for (const [dx, dy] of allowedDirs(o.template)) if (inside(x + dx, y + dy)) { const p = piece[l * WH + (y + dy) * W + x + dx]; if (p >= 0) out.add(root(p)); }
		}
		return out;
	};
	const hops = [], join = (a, b) => {
		const A = [...around(a)], B = [...around(b)];
		if (!A.length || !B.length) return;
		hops.push([a, b]);
		for (const p of [...A, ...B]) up[root(p)] = root(A[0]);
	};
	const channel = new Map(), gates = [];
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue;
		if (o.type === 'monolithTwoWay') { if (!channel.has(o.subtype)) channel.set(o.subtype, []); channel.get(o.subtype).push(o); }
		if (o.type === 'subterraneanGate') gates.push(o);
	}
	for (const ends of channel.values()) for (let k = 1; k < ends.length; k++) join(ends[0], ends[k]);
	// gates: each takes the nearest one free on a deeper level (CGSubterraneanGate::postInit)
	gates.sort((a, b) => ((a.l || 0) - (b.l || 0)) || (a.y - b.y) || (a.x - b.x));
	const paired = new Set();
	for (const g of gates) {
		if (paired.has(g)) continue;
		let best = null, far = Infinity;
		for (const h of gates) {
			if (paired.has(h) || (h.l || 0) <= (g.l || 0)) continue;
			const d = (h.x - g.x) ** 2 + (h.y - g.y) ** 2;
			if (d < far) { far = d; best = h; }
		}
		paired.add(g);
		if (best) { paired.add(best); join(g, best); }
	}
	return { around, hops, held };
}

/** Zones a hero walks between: `level:zone` -> the zones a step or a gate away. */
function zoneSteps(zones, held, hops, W, H) {
	const WH = W * H, next = new Map(), key = (l, c) => `${l}:${zones[l][c]}`;
	const link = (a, b) => { if (a === b) return; for (const [p, q] of [[a, b], [b, a]]) { if (!next.has(p)) next.set(p, new Set()); next.get(p).add(q); } };
	zones.forEach((zone, l) => {
		if (!zone) return;
		for (let c = 0; c < WH; c++) {
			if (held[l * WH + c] || zone[c] < 0) continue;
			for (const [d, ok] of [[1, c % W < W - 1], [W, c + W < WH], [W + 1, c % W < W - 1 && c + W < WH], [W - 1, c % W > 0 && c + W < WH]])
				if (ok && !held[l * WH + c + d] && zone[c + d] >= 0 && zone[c + d] !== zone[c]) link(key(l, c), key(l, c + d));
		}
	});
	const at = o => ((o.l || 0) < zones.length && zones[o.l || 0] ? key(o.l || 0, o.y * W + o.x) : null);
	for (const [a, b] of hops) if (at(a) && at(b)) link(at(a), at(b));
	return {
		at,
		from(z) {
			const seen = new Map([[z, 0]]), q = [z];
			for (let i = 0; i < q.length; i++) for (const m of next.get(q[i]) || []) if (!seen.has(m)) { seen.set(m, seen.get(q[i]) + 1); q.push(m); }
			return seen;
		},
	};
}

/** Whether a hero comes to a pickup from a side no stack watches (a side closed by other loot is open: he takes the loot and stands there). */
function takenFree(objects, W, H, held) {
	const WH = W * H, inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H, ring = new Set();
	for (const o of objects) if (/^(monster|randomMonster)/.test(o.type) && o.template && o.template.mask)
		for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const [dx, dy] of [[0, 0], ...N8]) if (inside(x + dx, y + dy)) ring.add((o.l || 0) * WH + (y + dy) * W + x + dx);
	return o => visitableCells(o.template, o.x, o.y).some(([x, y]) => {
		const l = (o.l || 0) * WH;
		return inside(x, y) && !ring.has(l + y * W + x) && allowedDirs(o.template).some(([dx, dy]) => inside(x + dx, y + dy) && !held[l + (y + dy) * W + x + dx] && !ring.has(l + (y + dy) * W + x + dx));
	});
}

/**
 * Give every hut something to ask for that a hero can bring. objects is changed in place: the hut's quest, and the random artifact that becomes
 * the asked one (type, subtype and picture token; artifactArt.js draws it). zones: per level, the zone of every tile.
 * Returns { huts, replaced, there, resources, asked: [ids] }; asked are to be banned from the map's random draws.
 */
function placeQuestArtifacts({ objects, W, H, NL, zones, solid, pool, rng }) {
	const huts = objects.filter(o => o.type === 'seerHut' && o.options && o.options.quest && ((o.options.quest.limiter || {}).artifacts || []).length);
	const out = { huts: huts.length, replaced: 0, there: 0, resources: 0, asked: [] };
	if (!huts.length) return out;
	const walk = walkPieces(objects, W, H, NL, solid), steps = zoneSteps(zones, walk.held, walk.hops, W, H);
	const home = new Set();
	for (const o of objects) if (/^(randomTown|town)$/.test(o.type) && o.options && o.options.owner) for (const p of walk.around(o)) home.add(p);
	const classOf = new Map(CLASSES.flatMap(k => pool[k].map(id => [id, k])));
	const lying = [], isFree = takenFree(objects, W, H, walk.held);
	for (const o of objects) {
		const cls = o.type === 'randomArtifactTreasure' ? 'treasure' : o.type === 'randomArtifactMinor' ? 'minor' : o.type === 'artifact' ? classOf.get(full(o.subtype)) : null;
		if (!cls || !o.template || !o.template.mask) continue;
		const pieces = walk.around(o);
		if ([...pieces].some(p => home.has(p))) lying.push({ o, cls, pieces, free: isFree(o) });
	}
	const guarded = lying.some(c => !c.free);
	const spare = {}, taken = new Set(), used = new Set();
	for (const k of CLASSES) spare[k] = pool[k].filter(id => !objects.some(o => o.type === 'artifact' && full(o.subtype) === id));
	const draw = a => a.splice((rng() * a.length) | 0, 1)[0];
	for (const hut of huts) {
		const lim = hut.options.quest.limiter, mine = walk.around(hut), z = steps.at(hut), far = z ? steps.from(z) : new Map();
		// the lower the better: the hut's own land before other land, treasure before minor, one or two zones off, then farther, then the hut's own zone
		const rank = c => {
			const d = far.get(steps.at(c.o));
			return ([...c.pieces].some(p => mine.has(p)) ? 0 : 6) + (c.cls === 'treasure' ? 0 : 3) + (d === 0 ? 2 : d === 1 || d === 2 ? 0 : 1);
		};
		const can = lying.filter(c => !taken.has(c.o) && !(c.free && guarded) && (c.o.type === 'artifact' ? !used.has(full(c.o.subtype)) : spare[c.cls].length > 0));
		const best = Math.min(...can.map(rank)), pick = can.length ? draw(can.filter(c => rank(c) === best)) : null;
		if (!pick) {
			const g = hut.options.rewardable && hut.options.rewardable.info && hut.options.rewardable.info[0] && hut.options.rewardable.info[0].reward;
			const worth = g ? Math.max((g.resources && g.resources.gold) || 0, (g.heroExperience || 0) / 2) : 0;
			lim.artifacts = [];
			lim.resources = { [RARE[(rng() * RARE.length) | 0]]: Math.max(5, Math.min(20, Math.round(worth / 500))) };
			out.resources++;
			continue;
		}
		taken.add(pick.o);
		const id = pick.o.type === 'artifact' ? full(pick.o.subtype) : draw(spare[pick.cls]);
		if (pick.o.type === 'artifact') out.there++;
		else {
			pick.o.type = 'artifact';
			pick.o.subtype = id.replace(/^core:/, '');
			pick.o.instanceName = `artifact_${pick.o.x}_${pick.o.y}_${pick.o.l || 0}`;
			pick.o.template = { ...pick.o.template, animation: 'AVArand' };
			out.replaced++;
		}
		used.add(id);
		lim.artifacts = [id];
		out.asked.push(id);
	}
	return out;
}

module.exports = { placeQuestArtifacts, questPool, walkPieces, zoneSteps };
