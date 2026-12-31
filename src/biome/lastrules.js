/**
 * lastrules.js - the map rules that a late pass can leave broken, mended on the finished objects of one level (the lead, S957: the rule check is no step of a release gate, and three maps of three broke some):
 * R65 nothing a hero visits crosses the top or the left edge; R28 no scenery of the land stands in the water; R55 no prison of 90,000 experience in a start's land or unguarded; R42 a gold mine has one stack;
 * R57 a start walks to its sawmill and ore pit past no stack of level 5 or more.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs } = require('./content');

const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact\w*|artifact|spellScroll|pandoraBox|seaChest|flotsam|shipwreckSurvivor)$/, STACK = /^(monster|randomMonster)/, TOWN = /^(town|randomTown)$/, SEA = /kelp|reef|sea|ocean|water|ship|flotsam|whirlpool|boat|jetsam|buoy|mermaid|siren/i;
const D8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/**
 * objects: the whole map's (changed in place); li: the level; ground(c): dry open floor; road(c); wet(c): sea; zone(c); start(z): a start's land; level(o): a stack's creature level or 0; scenery(o): plain scenery.
 * Returns what was done.
 */
function lastRules({ W, H, objects, li, ground, road, wet, zone, start, level, scenery, lower, guards = true }) {
	const out = { edge: 0, water: 0, prison: 0, gold: 0, start: 0, guard: 0 }, inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H, at = (x, y) => y * W + x, gone = new Set();
	const here = () => objects.filter(o => (o.l || 0) === li && !gone.has(o) && o.template && o.template.mask);
	const taken = skip => { const s = new Set(); for (const o of here()) if (o !== skip) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inMap(x, y)) s.add(at(x, y)); return s; };
	const stackTile = m => visitableCells(m.template, m.x, m.y)[0] || [m.x, m.y];
	// R65: in from the edge by as many tiles as it hangs over, where the ground is free; else a building that only gives goes
	for (const o of here()) {
		const m = o.template.mask, wide = Math.max(...m.map(r => r.length)) - 1, tall = m.length - 1, hasWay = visitableCells(o.template, o.x, o.y).length;
		// (what stands, as the rule reads it: no stack, no pickup, no hero or event)
		if (!hasWay || STACK.test(o.type) || PICKUP.test(o.type) || /^(hero|randomHero|event|boat|heroPlaceholder)$/.test(o.type) || (o.x - wide >= 0 && o.y - tall >= 0)) continue;
		// (the roads are drawn by now: a building with one on its door or beside it stays, one picture over the edge being less than a road to nothing; the Reviewer, finding 20)
		if (visitableCells(o.template, o.x, o.y).some(([a, b]) => [[0, 0], ...D8].some(([c, d]) => inMap(a + c, b + d) && road(at(a + c, b + d))))) continue;
		const x = Math.max(o.x, wide), y = Math.max(o.y, tall), used = taken(o), cells = [...blockingCells(o.template, x, y), ...visitableCells(o.template, x, y)];
		if (cells.every(([a, b]) => inMap(a, b) && ground(at(a, b)) && !road(at(a, b)) && !used.has(at(a, b)) && zone(at(a, b)) === zone(at(Math.max(0, o.x), Math.max(0, o.y))))) { o.x = x; o.y = y; o.instanceName = `${o.type}_${x}_${y}_${li}`; out.edge++; }
		else if (!/^(town|randomTown|mine|abandonedMine|monolith|subterraneanGate|creatureGenerator|randomDwelling|prison)/.test(o.type)) { gone.add(o); out.edge++; }
	}
	// R28: land scenery that stands wholly in the water goes
	for (const o of here()) {
		if (!scenery(o) || SEA.test(`${o.type} ${o.subtype} ${o.template.animation}`)) continue;
		const cells = blockingCells(o.template, o.x, o.y).filter(([x, y]) => inMap(x, y));
		if (cells.length && cells.every(([x, y]) => wet(at(x, y)))) { gone.add(o); out.water++; }
	}
	const stacks = here().filter(o => STACK.test(o.type));
	// R55: the great prison keeps its hero and loses the levels
	for (const o of here()) {
		const xp = o.type === 'prison' && o.options ? Number(o.options.experience) || 0 : 0;
		if (xp < 90000 || xp >= 1e9) continue;
		const v = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y], guarded = stacks.some(m => { const [x, y] = stackTile(m); return Math.max(Math.abs(x - v[0]), Math.abs(y - v[1])) <= 1; });
		if (start(zone(at(v[0], v[1]))) || !guarded) { o.options = { ...o.options, experience: 40000 }; out.prison++; }
	}
	// R42: of two stacks at one gold mine the weaker goes, where the other alone rings every open way in
	const built = new Set(); for (const o of here()) if (!STACK.test(o.type)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inMap(x, y)) built.add(at(x, y));
	for (const o of here()) {
		if (!/mine/i.test(o.type) || !/gold/i.test(String(o.subtype))) continue;
		const ways = visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => inMap(x, y) && ground(at(x, y)) && !built.has(at(x, y)));
		const ring = (m, [x, y]) => { const [p, q] = stackTile(m); return Math.max(Math.abs(p - x), Math.abs(q - y)) <= 1; };
		for (;;) {
			const G = stacks.filter(m => !gone.has(m) && ways.some(w => ring(m, w))).sort((a, b) => level(a) - level(b));
			const spare = G.length > 1 && G.find(m => ways.every(w => !ring(m, w) || G.some(n => n !== m && ring(n, w))));
			if (!spare) break;
			gone.add(spare); out.gold++;
		}
	}
	// R41: a dear piece no stack stands beside, on which a flying hero comes down with no fight, gets one: off the roads and beside no other stack
	const like = stacks.find(o => /^randomMonster/.test(o.type)) || stacks[0];
	if (like && guards) {
		const used = taken(null), near = (x, y, list) => list.some(m => { const [p, q] = stackTile(m); return Math.max(Math.abs(p - x), Math.abs(q - y)) <= 1; }), standing = () => [...stacks.filter(m => !gone.has(m)), ...born];
		const born = [];
		for (const o of here()) {
			// (scrolls left out, as the flyer's own check leaves them)
			if (!/^(randomArtifactMajor|randomArtifactRelic|pandoraBox|artifact)$/.test(o.type) || near(o.x, o.y, standing())) continue;
			// (only one a flyer can come to: a tile beside it that is free and in no stack's ring; a pile walled in on every side is taken by nobody who has not passed a guard)
			if (!D8.some(([a, b]) => inMap(o.x + a, o.y + b) && ground(at(o.x + a, o.y + b)) && !used.has(at(o.x + a, o.y + b)) && !near(o.x + a, o.y + b, standing()))) continue;
			const spot = D8.map(([a, b]) => [o.x + a, o.y + b]).find(([x, y]) => x >= 1 && y >= 1 && x < W - 1 && y < H - 1 && ground(at(x, y)) && !used.has(at(x, y)) && !road(at(x, y)) && !D8.some(([a, b]) => road(at(x + a, y + b))) && !standing().some(m => { const [p, q] = stackTile(m); return Math.max(Math.abs(p - x), Math.abs(q - y)) <= 2; }));
			if (!spot) continue;
			const [tx, ty] = stackTile(like), level5 = o.type === 'randomArtifactRelic' ? 5 : 4, m = { ...like, type: `randomMonsterLevel${level5}`, subtype: 'object', x: spot[0] - (tx - like.x), y: spot[1] - (ty - like.y), l: li, template: { ...like.template }, options: like.options ? { ...like.options } : undefined };
			if (m.options) delete m.options.amount;
			delete m.guardCreature; delete m._joinGuard; m.instanceName = `${m.type}_${m.x}_${m.y}_${li}`;
			born.push(m); objects.push(m); used.add(at(spot[0], spot[1])); out.guard++;
		}
	}
	// R57: from each start's town to the nearest sawmill and ore pit of its land by the way with the fewest strong stacks; those on it come down to level 4
	const strong = new Set(stacks.filter(m => !gone.has(m) && level(m) >= 5));
	if (strong.size) {
		const solid = new Set(); for (const o of here()) if (!STACK.test(o.type) && !PICKUP.test(o.type)) for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inMap(x, y)) solid.add(at(x, y));   // a pile is taken and passed
		const ringAt = new Map(); for (const m of strong) { const [p, q] = stackTile(m); for (const [a, b] of [[0, 0], ...D8]) if (inMap(p + a, q + b)) { const c = at(p + a, q + b); if (!ringAt.has(c)) ringAt.set(c, []); ringAt.get(c).push(m); } }
		for (const t of here().filter(o => TOWN.test(o.type) && o.options && o.options.owner)) {
			const gate = visitableCells(t.template, t.x, t.y)[0]; if (!gate) continue;
			const z = zone(at(gate[0], gate[1])), goals = here().filter(o => o.type === 'mine' && /sawmill|orePit/i.test(String(o.subtype)) && zone(at(...(visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]))) === z);
			for (const goal of goals) {
				const door = visitableCells(goal.template, goal.x, goal.y)[0]; if (!door) continue;
				const end = new Set(allowedDirs(goal.template).map(([a, b]) => [door[0] + a, door[1] + b]).filter(([x, y]) => inMap(x, y)).map(([x, y]) => at(x, y)));
				const s = at(gate[0], gate[1]), cost = new Map([[s, 0]]), prev = new Map(), q = [[s]];
				let hit = -1;
				for (let k = 0; k < q.length && hit < 0; k++) for (let h = 0; q[k] && h < q[k].length; h++) {
					const c = q[k][h]; if (cost.get(c) !== k) continue;
					if (end.has(c)) { hit = c; break; }
					for (const [a, b] of D8) {
						const x = (c % W) + a, y = ((c / W) | 0) + b; if (!inMap(x, y)) continue;
						const u = at(x, y); if (!ground(u) || solid.has(u)) continue;
						const n = k + (ringAt.has(u) && !ringAt.has(c) ? 1 : 0); if (cost.has(u) && cost.get(u) <= n) continue;
						cost.set(u, n); prev.set(u, c); (q[n] = q[n] || []).push(u);
					}
				}
				for (let c = hit; c >= 0; c = prev.has(c) ? prev.get(c) : -1) for (const m of ringAt.get(c) || []) if (strong.delete(m)) { lower(m); out.start++; }
			}
		}
	}
	if (gone.size) { const keep = objects.filter(o => !gone.has(o)); objects.length = 0; for (const o of keep) objects.push(o); }
	return out;
}

module.exports = { lastRules };
