/**
 * freetake.js - what a start takes without a fight: the one count and the one price list (S829, S881; the player, 2026-12-29, on the free loot of a start: "looks like this is where one of our main divergences is. We need to work on that").
 * The generator (startwatch.js), its settings (starttake.json) and every table (tools/freetake.js) count by it, so that ours, VCMI's maps and the originals are laid beside each other in one measure.
 *
 * A start walks from the tile before its castle's gate over dry open ground, eight ways, and stops at every tile beside a stack. It takes a pile, a chest or a campfire it can step on, and a mine or a sawmill whose door it reaches. Artifacts, scrolls and
 * boxes are counted and have no price: they are worth nothing on the first days, and an open one is a fault by a rule of its own (R40). Portals and gates are not walked through.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');

/** In gold: a mine by what it brings in a few days, a pile by what the marketplace asks. A mod's mine or resource gets the last number. */
const MINE = { sawmill: 1500, orePit: 1500, alchemistLab: 3000, sulfurDune: 3000, crystalCavern: 3000, gemPond: 3000, goldMine: 5000 }, RES = { wood: 300, ore: 300, mercury: 1000, sulfur: 1000, crystal: 1000, gems: 1000, gold: 750 };
const CHEST = 1500, CAMPFIRE = 600, RANDOM = 750, OTHER_MINE = 2500, OTHER_RES = 500;
const LOOSE = /^(resource|randomResource|treasureChest|campfire)$/, DEAR = /^(randomArtifact\w*|artifact|spellScroll|pandoraBox)$/, OWN = /^(sawmill|orePit)$/, bare = s => String(s || '').replace(/^.*:/, '');

/** The price of a mine or of a loose piece; the sawmill and the ore pit have one too, but no start's take counts them: every start has its own. */
const valueOf = o => (o.type === 'mine' ? MINE[bare(o.subtype)] || OTHER_MINE : o.type === 'resource' ? RES[bare(o.subtype)] || OTHER_RES : o.type === 'treasureChest' ? CHEST : o.type === 'campfire' ? CAMPFIRE : o.type === 'randomResource' ? RANDOM : 0);
const kindOf = o => (o.type === 'mine' ? (OWN.test(bare(o.subtype)) ? 'own mine' : bare(o.subtype) === 'goldMine' ? 'gold mine' : 'mine') : o.type === 'treasureChest' ? 'chest' : /^(resource|randomResource)$/.test(o.type) ? 'pile' : o.type === 'campfire' ? 'fire' : DEAR.test(o.type) ? 'dear' : null);

/**
 * freeTake({ W, H, objects, gates, dry }) -> [{ value, walk, kinds: { kind: { free, held, value } }, stacks, steps: { 12: { value, walk, pieces }, .. } }, ...], one a gate. steps: what lies within so many steps of the gate, a day's ride being about 15. One level: objects: its objects (type, subtype, x, y, template); gates: [[x, y]] the tiles heroes enter the castles by;
 * dry(c): ground a hero walks on. A mine whose door lies in a stack's ring is held, also where the tile before it is not: the step on the door is the fight (Opus Map Vision, December 29th, 2026). each(gate's number, piece, steps to it): asked for every priced thing taken. held: the pieces within `reach` tiles of the gate that lie behind a stack; stacks: within `near` tiles.
 */
const STEPS = [12, 20, 30];
function freeTake({ W, H, objects, gates, dry, reach = 22, near = 14, each = null }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), wall = new Uint8Array(N), ring = new Uint8Array(N), things = [], stacks = [];
	for (let c = 0; c < N; c++) if (!dry(c)) wall[c] = 1;
	const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y);
		if (/^(monster|randomMonster)/.test(o.type)) { const [x, y] = v[0] || [o.x, o.y]; stacks.push([x, y]); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const c = at(x + a, y + b); if (c >= 0) ring[c] = 1; } continue; }
		const own = [...blockingCells(o.template, o.x, o.y), ...v].map(q => at(...q)).filter(c => c >= 0), pickup = REMOVABLE_TYPES.has(o.type) && !oneSided(o); if (!pickup) for (const c of own) wall[c] = 1;
		const kind = kindOf(o); if (!kind) continue; const body = new Set(own), dirs = allowedDirs(o.template); things.push({ o, kind, pickup, own, door: v.map(q => at(...q)).filter(c => c >= 0), at: v[0] || [o.x, o.y], ways: v.flatMap(([x, y]) => (dirs.length ? dirs : D8).map(([a, b]) => at(x + a, y + b))).filter(c => c >= 0 && !body.has(c)) });
	}
	return gates.map((g, gi) => {
		const seen = new Uint16Array(N), q = [], go = (c, d) => { if (c >= 0 && !seen[c] && !wall[c] && !ring[c]) { seen[c] = d; q.push(c); } }, steps = Object.fromEntries(STEPS.map(k => [k, { value: 0, walk: 0, pieces: 0 }])), far = ([x, y]) => Math.max(Math.abs(x - g[0]), Math.abs(y - g[1]));
		go(at(g[0], g[1] + 1), 1); for (let h = 0; h < q.length; h++) for (const [a, b] of D8) go(at(q[h] % W + a, ((q[h] / W) | 0) + b), seen[q[h]] + 1);
		for (const k of STEPS) steps[k].walk = q.filter(c => seen[c] <= k).length;
		const kinds = {}; let value = 0;
		for (const t of things) { const free = t.pickup ? t.own.some(c => seen[c]) : t.ways.some(c => seen[c]) && t.door.some(c => !ring[c]); if (!free && far(t.at) > reach) continue; const k = kinds[t.kind] || (kinds[t.kind] = { free: 0, held: 0, value: 0 }); if (!free) { k.held++; continue; } k.free++; if (t.kind === 'own mine') continue; k.value += valueOf(t.o); value += valueOf(t.o);
			const way = Math.min(...(t.pickup ? t.own : t.ways).filter(c => seen[c]).map(c => seen[c])); for (const s of STEPS) if (way <= s) { steps[s].value += valueOf(t.o); steps[s].pieces++; } if (each) each(gi, t.o, way); }
		return { value, walk: q.length, kinds, stacks: stacks.filter(s => far(s) <= near).length, steps };
	});
}

module.exports = { freeTake, valueOf, kindOf, LOOSE, DEAR, OWN };
