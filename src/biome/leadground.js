/**
 * leadground.js - one terrain that leads a Classic map of the Open Country type (S676 step 5).
 *
 * the player, S676: "All six, with these names."; S226: "adapt our maps to any and all of them". On the surface of the 28 Open Country originals the largest patch of one
 * terrain takes 14 to 100 percent of the land (10th percentile 20, median 42, 90th 88). Ours stopped at 48 percent with six and eight players, because every area
 * draws its own terrain. So a map draws how much of its land the leading terrain takes, from the originals' own list, and areas that touch the largest one take
 * its terrain until the patch is that large. A map whose patch is large enough by itself stays as it is.
 *
 * A start whose faction is settled keeps its faction's terrain, as the engine does it (matchTerrainToTown; 26 of the originals' 35 start towns of a named faction
 * stand on theirs). A start nobody has picked a faction for has a random town, and its area may join. So with every faction picked the patch stops at the land
 * between the starts, and the map falls short of a high draw rather than taking a player's ground.
 *
 * Classic is a mix (the player, S340: "some should feel exactly like old school heroes, some should feel like VCMI/HOTA nostalgia, but not all"), and Nostalgia "is usually
 * made up of a bunch of similarly sized biomes" (the player, S484): on 16 stock Nostalgia and Mini Nostalgia maps the largest patch takes 11 to 24 percent, and which ground
 * it is differs on nearly every map. So the map's layout feel (classicFeel.js, 0 old school to 1 Nostalgia) is the chance that it draws from that list, and such
 * a map's areas keep their own ground. On the others the ground is drawn as it leads on the originals: grass on 13 of the 28, dirt on 9, the rest once or twice.
 * A ground the map cannot use is never drawn.
 */
'use strict';

const { xorshift } = require('../wfc/solver');

// the largest surface patch of one terrain over the surface's land, on the 28 Open Country originals (bigzone.js), least first
const ORIGINALS = [0.14, 0.17, 0.2, 0.2, 0.23, 0.24, 0.25, 0.25, 0.28, 0.29, 0.29, 0.34, 0.35, 0.36, 0.42, 0.43, 0.43, 0.45, 0.46, 0.54, 0.57, 0.57, 0.58, 0.62, 0.81, 0.88, 1, 1];
// the same on 8 stock Nostalgia and 8 Mini Nostalgia maps, 144x144
const NOSTALGIA = [0.11, 0.11, 0.11, 0.12, 0.12, 0.13, 0.15, 0.15, 0.16, 0.17, 0.17, 0.19, 0.2, 0.23, 0.23, 0.24];
// the ground of that patch on the originals
const GROUNDS = { grass: 13, dirt: 9, snow: 2, rough: 1, lava: 1, swamp: 1, sand: 1 };
const NEAR = 0.03;

/** What a map draws: { want, from, grounds }. grounds: the terrains by name in the order drawn, the first the map can use is the one; null keeps the areas' own. */
function drawGround(seed, feel = 0) {
	const rng = xorshift((Math.imul((Number(seed) || 1) ^ 0x676d5, 0x9e3779b1) >>> 0) || 1);
	for (let k = 0; k < 5; k++) rng();
	const u = rng(), nostalgia = rng() < feel, list = nostalgia ? NOSTALGIA : ORIGINALS, at = u * (list.length - 1), i = Math.floor(at);
	const want = i + 1 < list.length ? list[i] + (at - i) * (list[i + 1] - list[i]) : list[i];
	if (nostalgia) return { want, from: 'Nostalgia', grounds: null };
	const left = Object.entries(GROUNDS), grounds = [];
	while (left.length) {
		let v = rng() * left.reduce((a, g) => a + g[1], 0), k = 0;
		while (k < left.length - 1 && (v -= left[k][1]) >= 0) k++;
		grounds.push(left.splice(k, 1)[0][0]);
	}
	return { want, from: 'the originals', grounds };
}

/**
 * terrain: zone id -> terrain code, changed in place. fixed: zone ids that keep theirs (settled starts). ground: the terrain that is to lead, null for the one the
 * largest area has (a map whose largest patch is large enough is then left as it is). Returns { want, before, after, ground, zones } where before
 * and after are the largest patch's share of the land (zones that touch and carry one terrain), ground the leading terrain and zones the ids that hold it by this
 * pass or were its core.
 */
function leadGround({ zone, W, H, count, terrain, fixed, water = null, want, ground: asked = null }) {
	const area = new Array(count).fill(0), touch = Array.from({ length: count }, () => new Set());
	let land = 0;
	for (let c = 0; c < W * H; c++) {
		const z = zone[c];
		if (z < 0 || (water && water[c])) continue;
		area[z]++; land++;
		const x = c % W;
		for (const n of [x + 1 < W ? c + 1 : -1, c + W < W * H ? c + W : -1]) {
			const y = n < 0 || (water && water[n]) ? -1 : zone[n];
			if (y >= 0 && y !== z) { touch[z].add(y); touch[y].add(z); }
		}
	}
	const patch = from => {
		const seen = new Set([from]), q = [from];
		while (q.length) for (const n of touch[q.pop()]) if (!seen.has(n) && terrain[n] === terrain[from]) { seen.add(n); q.push(n); }
		return seen;
	};
	const size = s => [...s].reduce((a, z) => a + area[z], 0) / Math.max(1, land);
	const largest = () => { let m = 0; for (let z = 0; z < count; z++) if (area[z]) m = Math.max(m, size(patch(z))); return m; };
	const before = largest(), free = [...Array(count).keys()].filter(z => area[z] && !fixed.has(z));
	if ((!asked && before >= want - NEAR) || !free.length) return { want, before, after: before, ground: null, zones: [] };
	const core = free.reduce((a, b) => (area[b] > area[a] ? b : a));
	if (asked) terrain[core] = asked;
	const ground = terrain[core];
	let held = patch(core);
	while (size(held) < want - NEAR) {
		const next = [...new Set([...held].flatMap(z => [...touch[z]]))].filter(z => !held.has(z) && !fixed.has(z));
		if (!next.length) break;
		// the area that brings the patch nearest to what was drawn, with what it joins to
		const miss = z => { const was = terrain[z]; terrain[z] = ground; const s = size(patch(core)); terrain[z] = was; return Math.abs(s - want); };
		const pick = next.map(z => [miss(z), z]).sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
		if (pick[0] >= Math.abs(size(held) - want)) break;
		terrain[pick[1]] = ground;
		held = patch(core);
	}
	return { want, before, after: largest(), ground, zones: [...held].filter(z => !fixed.has(z)) };
}

module.exports = { leadGround, drawGround, ORIGINALS, NOSTALGIA, GROUNDS };
