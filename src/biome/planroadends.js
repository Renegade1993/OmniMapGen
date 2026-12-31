/**
 * planroadends.js - the ends of a planned map's roads, set right on the finished map (S944, S956; the player, December 30th, 2026: a road that "illegally terminates").
 *
 * A planned map draws its roads again in the export (generate.js, "the plan's own roads", "the plan's road net"), after the shared passes that take up what leads nowhere, and later passes move and
 * take off things those roads led to: 5 of 20 maps of 0.3.43 had two-tile scraps and long arms that end at a tomb, a learning stone or a shrine, all of them planned. So the shared passes run once more
 * on the roads as they are written: an end near a door goes on to it (roaddoors.js), a stub beside a road, a side door's stub and an arm to nowhere go, a piece that serves nothing goes whole (gateroad.js).
 *
 * No road lies on a portal's picture either (gateroad.js portalPictureRoads): it goes round it, and small scenery in its way there is taken off (gone).
 *
 * And every town has a road at its gate and three open tiles before it, two rows deep (S953; the player, December 30th, 2026, of a neutral town with rocks before its gate and wood round it: "super hella wrong"): the originals' own
 * share of towns without a road (bareTowns) and the plans with no road at all left them so. The road goes to the nearest road, or to the door of the nearest mine or town, through small scenery of the town's own land where it must.
 *
 * rows: the level's tile codes, changed in place. Returns { on, off, round, tiles, gone } or null when the map has no roads.
 */
'use strict';

const TOWN = /^(town|randomTown)$/, DOOR = /^(town|randomTown|mine|abandonedMine)$/, SERVES = /^(town|randomTown|mine|abandonedMine|monolith.*|subterraneanGate)$/;
const ROAD = /^(..\d+[_|+-])(p[a-z])(\d+)([_|+-])(.*)$/, BARE = /^(..\d+[_|+-])(.*)$/;

function planRoadEnds({ W, H, l = 0, rows, objects, water = null, solve, flips, rng, blockingCells, visitableCells, allowedDirs, isScenery, isSoft, zone = null }) {
	const gr = require('./gateroad'), rd = require('./roaddoors'), kind = new Map();
	const at = c => rows[(c / W) | 0][c % W];
	for (let c = 0; c < W * H; c++) { const m = ROAD.exec(at(c)); if (m) kind.set(c, m[2]); }
	if (!kind.size && !objects.some(o => (o.l || 0) === l && TOWN.test(o.type))) return null;
	const was = kind.size, mask = new Uint8Array(W * H);
	for (let c = 0; c < W * H; c++) mask[c] = /^(wt|wa|rc)/.test(at(c)) || (water && water[c]) ? 0 : 1;
	const plan = { roadCells: new Set(kind.keys()), objects: objects.filter(o => (o.l || 0) === l), openMask: mask }, R = plan.roadCells;
	const { OCCUPIED } = require('./content'), gone = new Set(), blocked = new Uint8Array((l + 1) * W * H), mark = () => { for (let c = 0; c < W * H; c++) blocked[l * W * H + c] = mask[c] ? 0 : OCCUPIED; for (const o of plan.objects) if (o.template && o.template.mask && !isSoft(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (x >= 0 && y >= 0 && x < W && y < H) blocked[(l * H + y) * W + x] = OCCUPIED; };
	const off1 = { visitableCells, allowedDirs, isDecor: isScenery, clearScenery: (p, l1, w, h, b, d) => { for (const o of d.gone) gone.add(o); p.objects = p.objects.filter(o => !d.gone.has(o)); mark(); } }; mark();
	let on = 0, off = 0, round1 = 0, towns = 0, bare = 0, steps = 0;
	const inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H, cellsOf = l1 => l1.filter(([x, y]) => inMap(x, y)).map(([x, y]) => y * W + x), take = set => { if (!set.size) return; for (const o of set) gone.add(o); plan.objects = plan.objects.filter(o => !set.has(o)); mark(); };
	// an end one corner off a door goes on to the tile before it (S944, the Opus Reviewer's 15b, December 31st: five on 40 maps, and mapsight passes them)
	const toDoor = () => { let n = 0; for (const o of plan.objects.slice()) { if (!SERVES.test(o.type) || !o.template || !o.template.mask) continue; const dirs = allowedDirs(o.template); for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) {
		if ([[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b1]) => inMap(vx + a, vy + b1) && R.has((vy + b1) * W + vx + a))) continue;
		for (const [a, b1] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) { const x = vx + a, y = vy + b1; if (!inMap(x, y) || !R.has(y * W + x)) continue; let near2 = 0; for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) if ((p || q) && inMap(x + p, y + q) && R.has((y + q) * W + x + p)) near2++; if (near2 > 2) continue;
			const step = [[0, b1], [a, 0]].filter(([p, q]) => dirs.some(([i, j]) => i === p && j === q)).map(([p, q]) => (vy + q) * W + vx + p).find(c => mask[c] && plan.objects.every(q => q === o || !q.template || !q.template.mask || isSoft(q) || isScenery(q) && cellsOf(blockingCells(q.template, q.x, q.y)).length <= 6 || !cellsOf([...blockingCells(q.template, q.x, q.y), ...visitableCells(q.template, q.x, q.y)]).includes(c)) && !cellsOf(blockingCells(o.template, o.x, o.y)).includes(c));
			if (step === undefined) continue; take(new Set(plan.objects.filter(q => q.template && q.template.mask && isScenery(q) && cellsOf(blockingCells(q.template, q.x, q.y)).includes(step)))); R.add(step); n++; break; } } } return n; };
	const settle = () => {
		for (let round = 0; round < 6; round++) {
			const joined = rd.joinRoadEndsToDoors(plan, W, H, l, { blockingCells, visitableCells, allowedDirs }).joined + toDoor();
			if (joined) gr.thinRoadBlocks(plan, W, H, l, { visitableCells });
			const cut = gr.roadNubs(plan, W, H, l, visitableCells, allowedDirs).cut + gr.sideDoorStubs(plan, W, H, l, visitableCells, allowedDirs).cut + gr.trimRoadStubs(plan, W, H, l, visitableCells, blockingCells, allowedDirs).cut;
			const last = require('./roadlast').strictEnds(plan, W, H, l, { ...off1, blockingCells, blocked }); steps += last.step + last.back;   // every end on a door's own tile or beside it on a side, or gone (S944)
			const pic = gr.portalPictureRoads(plan, W, H, l, blocked, { ...off1, giveUp: true }); if (pic.cut) gr.thinRoadBlocks(plan, W, H, l, { visitableCells });
			// two tiles of road that meet at a corner only are drawn as two ends (grid_extra road-corners)
			const corner = gr.closeDiagonalSteps(plan, W, H, l, blocked, OCCUPIED, blockingCells, { off: gr.portalPictures(plan, W, H, l), allowBlock: true, rimIn: true, visitOf: visitableCells, dirsOf: allowedDirs, isDecor: isScenery, finalClear: true, clearScenery: off1.clearScenery }).closed || 0; steps += corner;
			on += joined; off += cut; round1 += pic.cut;
			if (!joined && !cut && !pic.cut && !pic.armTiles && !corner && !last.step && !last.back) break;
		}
	};
	// a mine the road passes keeps the tile before its door open: with a tree there the road ended a corner off the door
	take(new Set(plan.objects.filter(o => DOOR.test(o.type) && !TOWN.test(o.type) && o.template && o.template.mask).flatMap(o => visitableCells(o.template, o.x, o.y).filter(([x, y]) => inMap(x, y + 1) && [-1, 0, 1].some(a => [0, 1, 2].some(q => inMap(x + a, y + q) && R.has((y + q) * W + x + a)))).flatMap(([x, y]) => plan.objects.filter(q => q.template && q.template.mask && isScenery(q) && (b => b.length <= 6 && b.includes((y + 1) * W + x))(cellsOf(blockingCells(q.template, q.x, q.y))))))));
	// what leads nowhere goes first, or a town's road is led to it and goes with it
	settle();
	// the tiles under the pictures of the portals carry no road (gateroad.js portalPictureRoads)
	const { footprintCells } = require('./content'), PORTAL = /^(monolith|subterraneanGate)/, pics = new Set(plan.objects.filter(o => PORTAL.test(o.type) && o.template && o.template.mask).flatMap(o => { const v = new Set(cellsOf(visitableCells(o.template, o.x, o.y))); return cellsOf(footprintCells(o.template, o.x, o.y)).filter(c => !v.has(c)); }));
	for (const t of plan.objects.filter(o => TOWN.test(o.type) && o.template && o.template.mask)) {
		const v = visitableCells(t.template, t.x, t.y)[0]; if (!v || !inMap(v[0], v[1] + 1)) continue;
		const front = new Set(cellsOf([-1, 0, 1].flatMap(a => [[v[0] + a, v[1] + 1], [v[0] + a, v[1] + 2]]))), own = zone ? zone[v[1] * W + v[0]] : 0;
		take(new Set(plan.objects.filter(o => o.template && o.template.mask && isScenery(o) && cellsOf(blockingCells(o.template, o.x, o.y)).some(c => front.has(c)))));
		const door = v[1] * W + v[0], gate = door + W, mine = !!(t.options && t.options.owner), has = R.has(door) || [gate - 1, gate, gate + 1].some(c => R.has(c)); if (!mask[gate] || blocked[l * W * H + gate]) continue;
		// what may be crossed: open ground, and small scenery of the town's own land
		// bush: a small piece of any land on the tile that joins a corner step; a hero goes over that corner already, so nothing is opened when it goes (72x72, seed 7113: the one way out of the middle land)
		const bush = new Map(), wood = new Map(), hard = new Set(pics), goal = new Set([...R].filter(c => !pics.has(c))); for (const o of plan.objects) { if (!o.template || !o.template.mask || isSoft(o)) continue; const b = cellsOf(blockingCells(o.template, o.x, o.y)); if (isScenery(o) && b.length <= 4) for (const c of b) { if (!bush.has(c)) bush.set(c, []); if (bush.get(c)) bush.get(c).push(o); } else for (const c of [...b, ...cellsOf(visitableCells(o.template, o.x, o.y))]) bush.set(c, null); if (isScenery(o) && b.length <= 12 && b.every(c => !zone || zone[c] === own)) for (const c of b) { if (!wood.has(c)) wood.set(c, []); wood.get(c).push(o); } else for (const c of [...b, ...cellsOf(visitableCells(o.template, o.x, o.y))]) hard.add(c); }
		for (const o of plan.objects) if (o !== t && DOOR.test(o.type) && o.template && o.template.mask) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (inMap(x, y + 1) && !pics.has((y + 1) * W + x)) goal.add((y + 1) * W + x);
		const rest = plan.objects.filter(o => o !== t && o.template && o.template.mask && !isSoft(o) && !isScenery(o) && !DOOR.test(o.type) && !PORTAL.test(o.type) && !/^(prison|boat|shipyard|hero|event)/.test(o.type) && allowedDirs(o.template).some(([a, b]) => !a && b === 1)).flatMap(o => cellsOf(visitableCells(o.template, o.x, o.y)).filter(c => c + W < W * H && mask[c] && mask[c + W] && !pics.has(c + W) && (!zone || zone[c] === own)).map(c => [c + W, c]));
		const joins = u => mask[u] && !pics.has(u) && (!hard.has(u) || !!bush.get(u));
		// the road of the gate as it lies: a player's own is eight tiles long at the least (S944: grid_extra start-road), and goes on to the next door until it is
		const piece = () => { const q = [door, gate, gate - 1, gate + 1].filter(c => R.has(c)), seen = new Set(q); for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, u = y * W + x; if (inMap(x, y) && R.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } } return seen; };
		for (let more = 0; more < 4; more++) {
		const on1 = piece(); if (on1.size >= (mine ? 10 : 4) /* two tiles at a neutral town's gate are no road, S972 */) break; const start = on1.size ? [...on1] : [gate];
		let from = new Map(), end = -1; const near1 = c => [c, c - W].some(u => on1.has(u));
		// no mine, town or road in reach: the nearest other building of the land (36x36 with four players, seed 9005: two tiles of road at a castle with an obelisk five steps off, S972)
		for (const goals of [goal, null]) { const goal = goals || new Set(rest.map(([c]) => c)); if (end >= 0 || !goal.size) break; const cost = new Map(start.map(c => [c, 0])), heap = [start.slice()]; from = new Map();
		for (let d = 0; d < heap.length && end < 0 && d < 520; d++) for (const c of heap[d] || []) { if (cost.get(c) !== d) continue; if (c !== gate && goal.has(c) && !near1(c)) { end = c; break; } const x = c % W, y = (c / W) | 0;
			// from corner to corner only where a third tile can join the two (below): the last look takes a bare corner off, and the whole road went with it (S972)
			for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) { if (!inMap(x + a, y + b)) continue; const u = (y + b) * W + x + a; if (!mask[u] || hard.has(u) || (a && b && [c + a, c + b * W].every(v => !joins(v)))) continue; const w = d + (a && b ? 5 : 2) + 8 * (wood.get(u) || []).length; if (cost.has(u) && cost.get(u) <= w) continue; cost.set(u, w); from.set(u, c); (heap[w] = heap[w] || []).push(u); } } }
		if (end < 0 && on1.size) break;
		const way = [door, gate], off2 = new Set(); for (let c = end; c >= 0 && c !== gate; c = from.has(c) ? from.get(c) : -1) { way.push(c); for (const o of wood.get(c) || []) off2.add(o); const p = from.has(c) ? from.get(c) : -1; if (p >= 0 && p % W !== c % W && ((p / W) | 0) !== ((c / W) | 0)) { const l1 = [((p / W) | 0) * W + c % W, ((c / W) | 0) * W + p % W].filter(joins).sort((u, v) => (hard.has(u) ? 9 : 0) - (hard.has(v) ? 9 : 0) + (wood.get(u) || []).length - (wood.get(v) || []).length); if (l1.length) { way.push(l1[0]); for (const o of wood.get(l1[0]) || (hard.has(l1[0]) && bush.get(l1[0])) || []) off2.add(o); } } } take(off2);
		// the road ends on the door it leads to
		if (end >= 0 && !goal.has(end)) way.push(rest.find(([c]) => c === end)[1]); else if (end >= 0 && !kind.has(end)) for (const o of plan.objects) if (o !== t && DOOR.test(o.type) && o.template && o.template.mask) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if ((y + 1) * W + x === end) way.push(y * W + x);
		for (const c of way) R.add(c); if (!more) { if (end >= 0) towns++ /* a stub led on counts too: with nothing counted the whole function gave the old roads back */; else if (!has) bare++; } if (end < 0) break;
		}
	}
	settle();
	// one that found no way round such a picture was put back: it goes now, and what it leaves loose with it
	for (let turn = 0; turn < 4; turn++) { const under = [...R].filter(c => pics.has(c)); for (const c of under) R.delete(c); round1 += under.length ? 1 : 0;
		// two tiles that meet at a corner only, with no room for the third (rock on both sides in a cave): the one with less road round it goes
		let apart = 0; for (const c of [...R]) { if (!R.has(c)) continue; const x = c % W, y = (c / W) | 0; for (const a of [-1, 1]) { if (!inMap(x + a, y + 1) || !R.has(c + W + a) || R.has(c + W) || R.has(c + a)) continue; const d = c + W + a, n = u => { let k = 0; for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) if ((p || q) && inMap(u % W + p, ((u / W) | 0) + q) && R.has(u + q * W + p)) k++; return k; };
			const third = [c + W, c + a].find(u => mask[u] && !pics.has(u) && plan.objects.every(o => !o.template || !o.template.mask || isSoft(o) || !cellsOf([...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]).includes(u))); if (third !== undefined) R.add(third); else R.delete(n(c) <= n(d) ? c : d); apart++; break; } }
		steps += apart; const cut = apart + under.length + gr.roadNubs(plan, W, H, l, visitableCells, allowedDirs).cut + gr.sideDoorStubs(plan, W, H, l, visitableCells, allowedDirs).cut + gr.trimRoadStubs(plan, W, H, l, visitableCells, blockingCells, allowedDirs).cut; off += cut; if (!cut) break; }
	if (!on && !off && !round1 && !towns && !bare && !steps) return { on, off, round: 0, tiles: [was, was], gone, towns, bare };
	// a tile put on has the ground of the road beside it
	const near = c => { const q = [c], seen = new Set(q); for (let h = 0; h < q.length; h++) { if (kind.has(q[h])) return kind.get(q[h]); for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, u = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && R.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } } } return [...kind.values()][0] || 'pd'; };
	const kinds = new Map([...R].map(c => [c, near(c)]));
	for (const c of kind.keys()) if (!R.has(c)) { const m = ROAD.exec(at(c)); rows[(c / W) | 0][c % W] = m[1] + m[5]; }
	for (const [c, v] of solve(R, W, H, rng)) { const m = ROAD.exec(at(c)), b = m || BARE.exec(at(c)); if (b) rows[(c / W) | 0][c % W] = `${b[1]}${kinds.get(c)}${v.dir}${flips[v.flip]}${m ? m[5] : b[2]}`; }
	return { on, off, round: round1, tiles: [was, R.size], gone, towns, bare };
}

module.exports = { planRoadEnds };
