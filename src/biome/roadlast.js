/**
 * roadlast.js - the last word on a map's roads, the same for every template, the free layout and a planned map (S944, S956, S477).
 *
 * Two faults the player circled came through every pass before it:
 *  - road under a portal's or a gate's picture (rule R5; 15 places on 102 maps). portalPictureRoads finds each of them, but where a cliff, water or a building's door touches the picture there is no way round, and it put the
 *    road back. Here it does not (giveUp): what can be led round is led round, the rest is taken up and each arm goes back to its junction or its last door.
 *  - an end one corner off a door (19 on 102 maps: "illegally terminates"), or a tile or two beside it. The tile before that door was shut, mostly by one small tree, when the road was drawn, and the passes before this one
 *    called such a door served. An end is served on a door's own tile or on a tile that touches it on a side, nowhere else. So a small piece of scenery before the door goes and the road takes its last step; where rock, water or
 *    a building shuts it, or the step would lead past the stack that holds the door, the arm goes back to its junction or its last door. Only the arm of that end: another road to the same door stays.
 *
 * settleRoads runs both with the older clean-ups until nothing changes. Returns { off, step, back, parted, rounds }.
 */
'use strict';

const D8RING = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]], SIDES = [[0, 1], [1, 0], [0, -1], [-1, 0]];
const SERVED = /^(mine|abandonedMine|town|randomTown)$|^(monolith|subterraneanGate)/, STACK = /^(monster|randomMonster)/;
const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|hero|event)/;
const GUARDED = /^(mine|abandonedMine|creatureGenerator|randomDwelling|creatureBank|dragonUtopia|crypt|shipwreck|derelictShip|pyramid|prison|randomArtifact|artifact|pandoraBox|spellScroll)/;   // what a guard holds
const LEAST = 7;   // a piece of road of so few tiles that touches one destination leads nowhere
const NET_WAY = 90;   // the dearest way that leads two parted roads together
const TOWN_ROAD = 8;   // the least a town's road is long, as the gate's start-road asks
const SMALL = 5;   // the most tiles a piece of scenery before a door may block and still give way

/**
 * Whether pieces of scenery, taken off, open a way (the Reviewer's findings 39 and 40): ground on their sides that a hero can't walk between without a fight today, an artifact shut in or a wall whose one gap a stack holds.
 * And whether they open a side of a guarded thing (finding 43): a dwelling, mine, bank, prison, artifact, box or scroll that no free tile leads to now, each way in held by a stack, loot or scenery, keeps every one of them shut.
 * Nothing sets a guard after the roads, so a piece that would is never in a road's way: the road stays off it. dry(c): neither rock nor water. Read again after a piece goes.
 */
function opensWay(objects, W, H, d, dry) {
	const { staysJoined } = require('./townwoods'), dirsOf = d.allowedDirs || require('./content').allowedDirs, things = [], loot = new Set(), shut = new Uint8Array(W * H), wood = new Map(), at = ps => ps.filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const vis = d.visitableCells(o.template, o.x, o.y);
		// the tiles a guarded thing is entered from: a loose one from all eight
		if (GUARDED.test(o.type)) { const dirs = PICKUP.test(o.type) ? D8RING : dirsOf(o.template); things.push(at(vis.slice(0, 1).flatMap(([x, y]) => dirs.map(([a, b]) => [x + a, y + b])))); }
		if (PICKUP.test(o.type)) { for (const c of at(vis)) loot.add(c); continue; }
		if (STACK.test(o.type)) { for (const [x, y] of vis.slice(0, 1)) for (const c of at([[x, y], ...D8RING.map(([a, b]) => [x + a, y + b])])) shut[c] = 1; continue; }
		if (d.isDecor(o)) { for (const c of at(d.blockingCells(o.template, o.x, o.y))) { if (!wood.has(c)) wood.set(c, []); wood.get(c).push(o); } continue; }
		for (const c of [...at(d.blockingCells(o.template, o.x, o.y)), ...at(vis)]) shut[c] = 1;
	}
	const calm = c => !shut[c] && dry(c);
	const sides = new Set(things.filter(t => !t.some(c => calm(c) && !wood.has(c) && !loot.has(c))).flat());
	return pieces => { const go = new Set(pieces), cells = [...new Set(pieces.flatMap(o => at(d.blockingCells(o.template, o.x, o.y))))].filter(c => calm(c) && (wood.get(c) || []).every(o => go.has(o))); return cells.length > 0 && (cells.some(c => sides.has(c) && !loot.has(c)) || !staysJoined({ W, H, open: c => calm(c) && !wood.has(c), cells })); };
}

/** Every end on a door, or gone. d: { visitableCells, blockingCells, isDecor, clearScenery, blocked } */
function strictEnds(plan, W, H, l, d) {
	const R = plan.roadCells, out = { step: 0, back: 0 };
	if (!R || !R.size) return out;
	const N = W * H, ins = (x, y) => x >= 0 && y >= 0 && x < W && y < H, wet = l === 0 && plan.p && plan.p.water, near = (c, dirs) => dirs.map(([a, b]) => (ins(c % W + a, ((c / W) | 0) + b) ? c + b * W + a : -1)).filter(u => u >= 0);
	const doors = new Set(), roads = new Set(), beside = new Set(), firm = new Uint8Array(N), wood = new Map(), held = new Map(), under = require('./gateroad').portalPictures(plan, W, H, l);
	for (const o of plan.objects) {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) continue;
		const v = d.visitableCells(o.template, o.x, o.y).filter(p => ins(...p)).map(([x, y]) => y * W + x), b = d.blockingCells(o.template, o.x, o.y).filter(p => ins(...p)).map(([x, y]) => y * W + x);
		if (STACK.test(o.type)) { for (const c of v.length ? v.slice(0, 1) : b) for (const u of [c, ...near(c, D8RING)]) { if (!held.has(u)) held.set(u, new Set()); held.get(u).add(o); } continue; }
		if (PICKUP.test(o.type)) continue;
		if (d.isDecor(o)) { for (const c of b) { if (!wood.has(c)) wood.set(c, []); wood.get(c).push([o, b]); } continue; }
		for (const c of b) firm[c] = 1;
		// a portal that carries no road is no end of one (S477)
		if (/^(monolith|subterraneanGate)/.test(o.type) && o._roadWanted === false) continue;
		// a tile beside a door serves only on a side the door is entered from: a road that ends above a mine's door has not arrived (the Reviewer, finding 23)
		const dirs = d.allowedDirs ? d.allowedDirs(o.template) : SIDES;
		for (const c of v) { doors.add(c); if (SERVED.test(o.type)) roads.add(c); for (const [a, b1] of SIDES) if (dirs.some(([p, q]) => p === a && q === b1)) for (const u of near(c, [[a, b1]])) beside.add(u); }
	}
	// an end the plan wants (joinBareTowns) stays only where it is a landing: at a shore
	const kept = new Set([...(plan.roadEndsKept || [])].filter(c => wet && near(c, D8RING).some(u => wet[u])).flatMap(c => [c, ...near(c, D8RING)]));
	const nb = c => near(c, D8RING).filter(u => R.has(u)), runs = c => { const r = D8RING.map(([a, b]) => (ins(c % W + a, ((c / W) | 0) + b) && R.has(c + b * W + a) ? 1 : 0)); let k = 0; for (let i = 0; i < 8; i++) if (r[i] && !r[(i + 7) % 8]) k++; return { n: r.reduce((a, b) => a + b, 0), runs: k }; };
	const isEnd = c => { const r = runs(c); return r.n <= 1 || (r.n === 2 && r.runs === 1); }, edge = c => c % W < 1 || c < W || c % W > W - 2 || c >= N - W;
	const served = c => edge(c) || kept.has(c) || doors.has(c) || beside.has(c), dry = c => !(plan.openMask && !plan.openMask[c]) && !(wet && wet[c]);
	// the last step: the tile that touches both the end and a door on a side, the one below the door first
	const lastStep = e => {
		const x = e % W, y = (e / W) | 0;
		for (const door of near(e, [[1, -1], [-1, -1], [1, 1], [-1, 1]]).filter(c => roads.has(c)).concat(near(e, [[1, -1], [-1, -1], [1, 1], [-1, 1]]).filter(c => doors.has(c) && !roads.has(c)))) {
			const vx = door % W, vy = (door / W) | 0;
			for (const f of [y * W + vx, vy * W + x]) {
				if (R.has(f) || firm[f] || !dry(f) || under.has(f) || !beside.has(f) || (d.once && d.once.has(f))) continue;
				const pieces = wood.get(f) || [];
				if (pieces.some(([, b]) => b.length > SMALL || (plan.zone && b.some(c => plan.zone[c] !== plan.zone[f])))) continue;
				// no way in past the stack that holds the door
				if (pieces.length && [e, door].some(c => held.has(c)) && ![...(held.get(e) || []), ...(held.get(door) || [])].some(s => (held.get(f) || new Set()).has(s))) continue;
				if (pieces.length && opensWay(plan.objects.filter(o => (o.l || 0) === l), W, H, d, dry)(pieces.map(p => p[0]))) continue;
				return { f, gone: new Set(pieces.map(p => p[0])) };
			}
		}
		return null;
	};
	for (let any = true; any;) {
		any = false;
		for (const e of [...R]) {
			if (!R.has(e) || served(e) || !isEnd(e)) continue;
			const s = lastStep(e);
			if (s) {
				if (s.gone.size) { d.clearScenery(plan, l, W, H, d.blocked, { gone: s.gone }); for (const [c, list] of wood) wood.set(c, list.filter(p => !s.gone.has(p[0]))); }
				if (d.once) d.once.add(s.f); R.add(s.f); out.step++; any = true; continue;
			}
			for (let c = e, k = 0; c >= 0 && k < 600 && R.has(c) && !served(c) && (k ? runs(c).runs <= 1 : isEnd(c)); k++) { const n = nb(c); R.delete(c); out.back++; any = true; c = n.length ? n.sort((a, b) => (a % W === c % W || ((a / W) | 0) === ((c / W) | 0) ? 0 : 1) - (b % W === c % W || ((b / W) | 0) === ((c / W) | 0) ? 0 : 1))[0] : -1; }
		}
	}
	return out;
}

/**
 * A pair of this level with a road at one door and none at the other: a road of its own is laid from that door to the nearest road, mine, town or portal door (S046, S295, S944), at most 1,500 tiles looked at, never under a
 * portal's picture. Where no open ground leads to one (a door in a pocket, Headquarters 108x108 seed 7110) and d can clear scenery, the road goes through small pieces of the door's own land: none that touches another land's
 * ground, none beside an artifact, a box or a scroll. Returns [[x, y, to x, to y], ...], x and y the portal's.
 */
function doorRoads(plan, W, H, l, d) {
	const R = plan.roadCells, out = [], pairs = new Map(), ends = new Set(), stacks = new Set(); if (!R) return out;
	const sides = new Map(), enters = (q, u) => !sides.has(u) || R.has(u) || sides.get(u).has(q);   // a door is entered from a side it has, never from above
	// a river is crossed straight and in one tile, never followed (R19, S345): from: the way so far
	const wet1 = d.river || (() => false), wades = (from, q, u) => (wet1(q) ? !wet1(u) && u - q === q - from.get(q) : true);
	// what a tile costs beside a river, and beside a river's end: the road keeps off its banks where there is another way (R20, R22)
	const bank = new Map(); if (d.river) for (let c = 0; c < W * H; c++) if (wet1(c)) { const n = SIDES.filter(([a, b]) => c % W + a >= 0 && c % W + a < W && ((c / W) | 0) + b >= 0 && ((c / W) | 0) + b < H && wet1(c + b * W + a)).length; for (const [a, b] of D8RING) if (c % W + a >= 0 && c % W + a < W && ((c / W) | 0) + b >= 0 && ((c / W) | 0) + b < H && (n < 2 || !a || !b)) { const u = c + b * W + a; bank.set(u, Math.max(bank.get(u) || 0, n < 2 ? 12 : 3)); } }
	const door = o => { const [x, y] = d.visitableCells(o.template, o.x, o.y)[0] || [-1, -1]; return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; };
	for (const o of plan.objects || []) {
		if ((o.l || 0) !== l || !o.template) continue;
		if (o._pair) { if (!pairs.has(o._pair)) pairs.set(o._pair, []); pairs.get(o._pair).push(o); }
		if (SERVED.test(o.type) && !(d.skip && d.skip(o, door(o)))) { ends.add(door(o)); if (d.allowedDirs) sides.set(door(o), new Set(d.allowedDirs(o.template).map(([a, b]) => door(o) + b * W + a))); } if (STACK.test(o.type)) for (const [x, y] of d.visitableCells(o.template, o.x, o.y)) stacks.add(y * W + x);
	}
	const { OCCUPIED } = require('./content'), under = require('./gateroad').portalPictures(plan, W, H, l), wet = l === 0 && plan.p && plan.p.water;
	const open = c => !under.has(c) && !(plan.openMask && !plan.openMask[c]) && !(wet && wet[c]) && (stacks.has(c) || ends.has(c) || !(d.blocked[l * W * H + c] & OCCUPIED));
	const steps = (c, all) => (all ? D8RING : SIDES).map(([a, b]) => (c % W + a >= 0 && c % W + a < W && ((c / W) | 0) + b >= 0 && ((c / W) | 0) + b < H ? c + b * W + a : -1)).filter(u => u >= 0);
	// the cheapest way from a door to a road or another door, a small piece of scenery at the price of eight tiles; it leaves the way in from and takes the pieces off
	const through = (s, from) => {
		const z = plan.zone[s], wood = new Map(), firm = new Set(), dear = new Set();
		for (const q of plan.objects) if ((q.l || 0) === l && q.template && q.template.mask && /^(randomArtifact|artifact|pandoraBox|spellScroll)/.test(q.type)) for (const [x, y] of d.visitableCells(q.template, q.x, q.y)) if (x >= 0 && y >= 0 && x < W && y < H) for (const u of [y * W + x, ...steps(y * W + x, true)]) dear.add(u);
		for (const q of plan.objects) {
			if ((q.l || 0) !== l || !q.template || !q.template.mask || STACK.test(q.type) || PICKUP.test(q.type)) continue;
			const b = d.blockingCells(q.template, q.x, q.y).map(([x, y]) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1));
			const may = d.isDecor(q) && b.length <= SMALL && b.every(c => c >= 0 && plan.zone[c] === z && !dear.has(c) && steps(c, true).every(u => plan.zone[u] === z || !open(u)));
			for (const c of b) if (may) { if (!wood.has(c)) wood.set(c, []); wood.get(c).push(q); } else firm.add(c);
		}
		const cost = new Map([[s, 0]]), heap = [[s]]; from.clear(); from.set(s, -1);
		const opens = d.opens || opensWay(plan.objects.filter(o => (o.l || 0) === l), W, H, d, c => !(plan.openMask && !plan.openMask[c]) && !(wet && wet[c])), known = new Map(), bars = u => { if (!known.has(u)) known.set(u, opens(wood.get(u))); return known.get(u); };
		for (let k = 0; k < heap.length && k < (d.skip ? 260 : 160); k++) for (const c of heap[k] || []) {
			if (cost.get(c) !== k) continue;
			if (c !== s && (ends.has(c) || R.has(c))) { const gone = new Set(); for (let u = c; u >= 0; u = from.get(u)) if (!open(u)) for (const q of wood.get(u) || []) gone.add(q); if (gone.size && opens([...gone])) return -1; if (gone.size) d.clearScenery(plan, l, W, H, d.blocked, { gone }); return c; }
			for (const u of steps(c)) { const soft = wood.has(u) && !firm.has(u) && !under.has(u) && !(plan.openMask && !plan.openMask[u]) && !(wet && wet[u]) && !bars(u); if ((!R.has(u) && !open(u) && !soft) || !enters(c, u) || !wades(from, c, u)) continue; const w = k + (R.has(u) || open(u) ? (wet1(u) ? 3 : 1) : 8) + (R.has(u) ? 0 : bank.get(u) || 0); if (cost.has(u) && cost.get(u) <= w) continue; cost.set(u, w); from.set(u, c); (heap[w] = heap[w] || []).push(u); }
		}
		return -1;
	};
	const lay = o => {
			const from = new Map([[door(o), -1]]), q = [door(o)]; let hit = -1;
			if (d.skip && plan.zone) { hit = through(door(o), from); if (hit < 0) { from.clear(); from.set(door(o), -1); } }   // a town's: the cheapest way, not the shortest
			for (let h = 0; h < q.length && hit < 0 && h < 1500; h++) for (const u of [q[h] % W ? q[h] - 1 : -1, q[h] % W < W - 1 ? q[h] + 1 : -1, q[h] - W, q[h] + W]) {
				if (u < 0 || u >= W * H || from.has(u) || !(R.has(u) || open(u)) || !enters(q[h], u) || !wades(from, q[h], u)) continue;
				from.set(u, q[h]); if (ends.has(u) || R.has(u)) { hit = u; break; } q.push(u);
			}
			if (hit < 0 && !d.skip && d.isDecor && d.clearScenery && plan.zone) hit = through(door(o), from);
			if (hit < 0) return false;
			for (let c = hit; c >= 0; c = from.get(c)) R.add(c);
			out.push([o.x, o.y, hit % W, (hit / W) | 0]); return true;
	};
	if (d.only) { if (door(d.only) >= 0) lay(d.only); return out; }
	for (const list of pairs.values()) if (list.length > 1 && list.some(o => R.has(door(o)))) for (const o of list.filter(q => door(q) >= 0 && !R.has(door(q)))) lay(o);
	return out;
}

function settleRoads(plan, W, H, l, d) {
	const gr = require('./gateroad'), out = { off: 0, step: 0, back: 0, parted: 0, rounds: 0 }, R = plan.roadCells;
	if (!R || !R.size) return out;
	d = { ...d, once: new Set() };   // a last step another clean-up took away is not laid again: the two undid each other to the last round
	for (let round = 0; round < 8; round++) {
		out.rounds++;
		const pic = gr.portalPictureRoads(plan, W, H, l, d.blocked, { ...d, giveUp: true }); if (pic.cut) gr.thinRoadBlocks(plan, W, H, l, { visitableCells: d.visitableCells });
		const ends = strictEnds(plan, W, H, l, d);
		const cut = gr.roadNubs(plan, W, H, l, d.visitableCells, d.allowedDirs).cut + gr.sideDoorStubs(plan, W, H, l, d.visitableCells, d.allowedDirs).cut + gr.trimRoadStubs(plan, W, H, l, d.visitableCells, d.blockingCells, d.allowedDirs).cut;
		const corner = d.corners ? d.corners() : 0;
		out.off += pic.tiles; out.parted += pic.parted || 0; out.step += ends.step; out.back += ends.back + cut;
		if (!pic.cut && !pic.armTiles && !ends.step && !ends.back && !cut && !corner) break;
	}
	return out;
}

/**
 * The finished map's roads, asked once more when every object lies where it stays (S944, S046, S477): the passes after the drawing move and take off buildings, and the older clean-ups could undo each other. What has to be true:
 *   0 no road on rock or in water, and no branch that ends in a ring   1 no road under a portal's picture   2 no two tiles that touch at a corner alone   3 every end on a door or beside it on a side it is entered from; a portal's on its door   4 a road at every door of a portal pair or at none,
 *   on both levels   5 no break of up to four steps between two roads   6 no four tiles two by two, which are drawn as a small ring (finding 46, S972): asked last of all, for a corner filled or a town led on makes new ones.
 * Each fault is mended by a tile more where one may lie, else by taking the arm back; a tile is laid once and one taken off is never laid again, so it comes to an end. levels: [{ l, W, H, R, objects, zone, dry }], R and objects
 * changed in place. d: { visitableCells, blockingCells, allowedDirs, isDecor }. Returns the counts, and what is left (0 when all is true).
 */
function finishRoads(levels, d) {
	const { footprintCells, OCCUPIED } = require('./content'), PORTAL = /^(monolith|subterraneanGate)/, out = { wet: 0, rings: 0, nets: 0, under: 0, corners: 0, on: 0, back: 0, joined: 0, doors: 0, given: 0, towns: 0, bare: 0, gone: 0, blocks: 0, left: [] }, banned = new Set(), tried = new Set();
	const ctx = levels.map(v => {
		const { W, H, R, l } = v, N = W * H, cell = ([x, y]) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), near = (c, dirs) => dirs.map(([a, b]) => cell([c % W + a, ((c / W) | 0) + b])).filter(u => u >= 0), laid = new Set(), taken = new Set();
		let g = null;
		// what stands where; read again after a piece of scenery goes
		const read = () => {
			g = { door: new Map(), beside: new Map(), firm: new Uint8Array(N), wood: new Map(), under: new Set(), held: new Map(), towns: new Set(), opens: null };
			for (const o of v.objects) {
				if (!o.template || !o.template.mask) continue; const vis = d.visitableCells(o.template, o.x, o.y).map(cell).filter(c => c >= 0), b = d.blockingCells(o.template, o.x, o.y).map(cell);
				if (STACK.test(o.type)) { for (const c of vis.slice(0, 1)) for (const u of [c, ...near(c, D8RING)]) { if (!g.held.has(u)) g.held.set(u, new Set()); g.held.get(u).add(o); } continue; }
				if (PICKUP.test(o.type)) continue;
				if (d.isDecor(o)) { for (const c of b) if (c >= 0) { if (!g.wood.has(c)) g.wood.set(c, []); g.wood.get(c).push([o, b]); } continue; }
				for (const c of b) if (c >= 0) g.firm[c] = 1; const portal = PORTAL.test(o.type);
				if (portal) for (const c of footprintCells(o.template, o.x, o.y).map(cell)) if (c >= 0 && (banned.has(o) || !vis.includes(c))) g.under.add(c);
				if ((portal && banned.has(o)) || !SERVED.test(o.type)) continue;   // a road leads to a town, a mine, a portal or a gate: mapsight's list
				const dirs = d.allowedDirs(o.template); for (const c of vis) { g.door.set(c, o); if (/^(town|randomTown)$/.test(o.type)) { g.towns.add(c); if (c + W < N) g.towns.add(c + W); } for (const s of SIDES) if (dirs.some(([p, q]) => p === s[0] && q === s[1])) for (const u of near(c, [s])) { if (!g.beside.has(u)) g.beside.set(u, []); g.beside.get(u).push([c, o]); } }
			}
		};
		read();
		const open = c => v.dry(c) && !g.firm[c] && !g.wood.has(c), runs = c => { const r = D8RING.map(([a, b]) => { const u = cell([c % W + a, ((c / W) | 0) + b]); return u >= 0 && R.has(u) ? 1 : 0; }); let k = 0; for (let i = 0; i < 8; i++) if (r[i] && !r[(i + 7) % 8]) k++; return { n: r.reduce((a, b) => a + b, 0), runs: k }; };
		const opens = pieces => (g.opens = g.opens || opensWay(v.objects, W, H, d, v.dry))(pieces);
		// a road may lie on c: 1 on open ground, 2 where small scenery of the same land gives way and opens nothing, 0 not
		const may = (c, watch = []) => { if (c < 0 || taken.has(c) || !v.dry(c) || g.firm[c] || g.under.has(c) || (g.door.has(c) && PORTAL.test(g.door.get(c).type))) return 0; const w = g.wood.get(c); if (!w) return 1;
			if (w.some(([, b]) => b.length > SMALL || b.some(u => u < 0 || (v.zone && (v.zone[u] !== v.zone[c] || near(u, D8RING).some(q => v.zone[q] !== v.zone[u] && open(q))))))) return 0;
			if (watch.some(q => g.held.has(q)) && !watch.some(q => [...(g.held.get(q) || [])].some(s => (g.held.get(c) || new Set()).has(s)))) return 0; return opens(w.map(q => q[0])) ? 0 : 2; };
		const add = c => { const w = g.wood.get(c); R.add(c); laid.add(c); if (w) { const gone = new Set(w.map(q => q[0])); out.gone += gone.size; for (let i = v.objects.length - 1; i >= 0; i--) if (gone.has(v.objects[i])) v.objects.splice(i, 1); read(); } }, del = c => { R.delete(c); taken.add(c); };
		const isEnd = c => { const r = runs(c); return r.n <= 1 || (r.n === 2 && r.runs === 1); };
		const served = c => g.door.has(c) || (g.beside.get(c) || []).some(([, o]) => !PORTAL.test(o.type));
		const piece = s => { const q = [s], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const u of near(q[h], D8RING)) if (R.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } return seen; };
		const back = e => { for (let c = e, k = 0; c >= 0 && k < 900 && R.has(c) && !served(c) && (k ? runs(c).runs <= 1 : true); k++) { const n = near(c, D8RING).filter(u => R.has(u)), side = u => (u % W === c % W || ((u / W) | 0) === ((c / W) | 0) ? 0 : 1); del(c); out.back++; c = n.length ? n.sort((a, b) => side(a) - side(b))[0] : -1; } };
		const pictures = () => { let any = false; for (const c of [...R]) if (!v.dry(c)) { del(c); out.wet++; any = true; } else if (g.under.has(c)) { del(c); out.under++; any = true; } return any; };
		// a branch that hangs on one tile and comes to no door, ring or curl at its end
		const rings = () => { const b = require('../rulecheck/roadbranches').deadBranches(R, W, served); for (const { at, tiles } of b) { for (const c of tiles) del(c); out.rings++; out.back += tiles.length; if (R.has(at) && !served(at) && runs(at).runs <= 1) back(at); } return b.length > 0; };
		// four road tiles two by two: the one goes that the fewest road tiles lie beside, a door's never; what then hangs on the road and serves nothing goes with it. Returns the blocks that stay
		const blocks = () => { let stay = 0; const full = c => c % W < W - 1 && c + W < N && [c, c + 1, c + W, c + W + 1].every(u => R.has(u)); for (const c of [...R].sort((a, b) => a - b)) { if (!full(c)) continue; const four = [c, c + 1, c + W, c + W + 1];
			const needed = t => g.door.has(t) || g.towns.has(t) || (g.beside.get(t) || []).some(([q]) => !R.has(q) && ![...g.beside].some(([u, l]) => u !== t && R.has(u) && l.some(([p]) => p === q)));
			// the road beside t hangs together without it, side by side, within a few tiles
			const whole = t => { const side = near(t, SIDES).filter(u => R.has(u)), q = side.slice(0, 1), met = new Set(q); for (let h = 0; h < q.length; h++) for (const u of near(q[h], SIDES)) if (u !== t && R.has(u) && !met.has(u) && Math.max(Math.abs(u % W - t % W), Math.abs(((u / W) | 0) - ((t / W) | 0))) <= 4) { met.add(u); q.push(u); } return side.every(u => met.has(u)) && near(t, D8RING).every(u => !R.has(u) || met.has(u)); };
			const hangs = u => R.has(u) && !needed(u) && !served(u) && near(u, SIDES).filter(q => R.has(q)).length <= 1, loose = t => { const was = near(t, SIDES).filter(u => R.has(u) && !hangs(u)); R.delete(t); const l = was.filter(hangs); R.add(t); return l; };   // hangs: one road tile beside it, also where two more touch it at a corner (drawn as a stub of one tile)
			const may1 = four.filter(t => !needed(t) && whole(t)).map(t => [t, loose(t).length, near(t, SIDES).filter(u => R.has(u)).length + (served(t) ? 2 : 0)]).sort((a, b) => a[2] - b[2] || a[1] - b[1])[0]; if (!may1) { stay++; continue; }
			const after = loose(may1[0]); del(may1[0]); out.blocks++; for (let e of after) while (e >= 0 && hangs(e)) { const on = near(e, SIDES).filter(q => R.has(q))[0]; del(e); out.back++; e = on === undefined ? -1 : on; } } return stay; };
		const corners = () => { let any = false; for (const a of [...R]) for (const s of [1, -1]) { const b = cell([a % W + s, ((a / W) | 0) + 1]); if (!R.has(a) || b < 0 || !R.has(b) || R.has(a + s) || R.has(a + W)) continue;
			const e = [a + s, a + W].map(c => [c, may(c, [a, b])]).filter(q => q[1]).sort((p, q) => p[1] - q[1])[0]; out.corners++; any = true; if (e) { add(e[0]); continue; }
			// no tile can join them: the one goes that nothing hangs on, never a town's
			const free = [a, b].filter(c => !g.towns.has(c)).sort((p, q) => runs(p).runs - runs(q).runs || (served(p) ? 1 : 0) - (served(q) ? 1 : 0)); if (free.length) del(free[0]); else del(b); } return any; };
		const ends = () => { let any = false; for (const e of [...R]) { if (!R.has(e) || !isEnd(e) || served(e)) continue; any = true;
			const x = e % W, y = (e / W) | 0, has = o => d.visitableCells(o.template, o.x, o.y).map(cell).some(c => R.has(c) || (R.has(c + W) && c + W !== e)), way = [];
			for (const [c, o] of g.beside.get(e) || []) if (PORTAL.test(o.type) && !taken.has(c) && !has(o)) way.push([c]);   // beside a portal's door: on to it
			for (const [a, b] of [[1, -1], [-1, -1], [1, 1], [-1, 1]]) { const c = cell([x + a, y + b]), o = g.door.get(c); if (!o || has(o)) continue; for (const f of [y * W + x + a, (y + b) * W + x]) if ((g.beside.get(f) || []).some(q => q[0] === c) && may(f, [e, c])) way.push(PORTAL.test(o.type) ? [f, c] : [f]); }
			if (way.length) { for (const c of way[0]) add(c); out.on++; } else back(e); } return any; };
		const loose = () => { let any = false; const seen = new Set(); for (const s of [...R]) { if (seen.has(s) || !R.has(s)) continue; const p = piece(s); for (const c of p) seen.add(c); 
			// a piece leads somewhere: one of seven tiles or fewer that touches a single portal or mine is no road a player sees (the Reviewer, finding 28: one tile on a gate's own door, under its picture, passed as its road)
			const to = new Set(); for (const c of p) { if (g.door.has(c)) to.add(g.door.get(c)); for (const [, o] of g.beside.get(c) || []) if (!PORTAL.test(o.type)) to.add(o); }
			if (!to.size || (p.size <= LEAST && to.size < 2 && ![...p].some(c => g.towns.has(c)))) { for (const c of p) del(c); out.back += p.size; any = true; } } return any; };
		// the cheapest way over land from one piece of road to another, at most NET_WAY: open ground 1, the banks of a river 3, a river crossed straight in one tile. No scenery gives way: it may be what shuts a relic in or stands beside a guard (the Reviewer, finding 39)
		const link = (A, B) => {
			const wet = v.river || (() => false), cost = new Map(), from = new Map(), heap = [[...A]]; for (const c of A) { cost.set(c, 0); from.set(c, -1); }
			const can = c => { const t = taken.delete(c), m = may(c); if (t) taken.add(c); return m; };
			for (let k = 0; k < heap.length && k < NET_WAY; k++) for (const c of heap[k] || []) {
				if (cost.get(c) !== k) continue; if (B.has(c)) { let n = 0; for (let u = from.get(c); u >= 0 && !A.has(u); u = from.get(u)) { taken.delete(u); add(u); n++; } return n; }
				for (const u of near(c, SIDES)) { if (A.has(u)) continue; const m = B.has(u) ? 1 : R.has(u) ? 0 : can(u); if (m !== 1 || (wet(c) && (wet(u) || u - c !== c - from.get(c)))) continue; const w = k + 1 + (!wet(u) && near(u, SIDES).some(wet) ? 3 : 0); if (cost.has(u) && cost.get(u) <= w) continue; cost.set(u, w); from.set(u, c); (heap[w] = heap[w] || []).push(u); }
			}
			return 0;
		};
		// towns one road joins as this step begins, or joined before the first cut at a portal (o._net), are of one net; note() reads it before anything is taken off, nets() names those on two roads now
		const townRoad = o => { const c = cell(d.visitableCells(o.template, o.x, o.y)[0] || [-1, -1]); return c < 0 ? undefined : [c, c + W].find(u => R.has(u)); }, netOf = new Map(), isTown = o => /^(town|randomTown)$/.test(o.type) && o.template;
		const note = () => { const seen = [], put = (a, b) => { for (const [o, k] of netOf) if (k === b) netOf.set(o, a); }; let k = 0; for (const o of v.objects) { if (!isTown(o)) continue; const s = townRoad(o); if (s === undefined) continue; netOf.set(o, ++k); for (const [q, p] of seen) if (p.has(s) || (o._net && o._net === q._net)) put(netOf.get(q), netOf.get(o)); seen.push([o, piece(s)]); } };
		const nets = () => { const m = new Map(), out1 = []; for (const [o, k] of netOf) { const s = townRoad(o); if (s === undefined) continue; if (!m.has(k)) m.set(k, []); const list = m.get(k); if (!list.some(p => p.has(s))) list.push(piece(s)); } for (const [k, list] of m) for (let i = 1; i < list.length; i++) out1.push([k, list[0], list[i]]); return out1; };
		// a break: another road a hero comes to from an end in four steps; joined side to side over at most six tiles
		const gaps = lay => { let n = 0; for (const e of [...R]) { if (!R.has(e) || !isEnd(e)) continue; const mine = piece(e), dist = new Map([[e, 0]]), q = [e]; let hit = false;
			for (let h = 0; h < q.length && !hit; h++) { if (dist.get(q[h]) >= 4) continue; for (const u of near(q[h], D8RING)) { if (dist.has(u)) continue; if (R.has(u)) { if (!mine.has(u)) { hit = true; break; } continue; } if ((!open(u) && !g.door.has(u)) || g.under.has(u)) continue; dist.set(u, dist.get(q[h]) + 1); q.push(u); } }
			if (!hit) continue; if (!lay) { n++; continue; } if (tried.has(`${l}:${e}`)) continue; tried.add(`${l}:${e}`);
			const from = new Map([[e, -1]]), w = [e], dep = new Map([[e, 0]]); let end = -1; for (let h = 0; h < w.length && end < 0; h++) { if (dep.get(w[h]) > 6) continue; for (const u of near(w[h], SIDES)) { if (from.has(u)) continue; if (R.has(u)) { if (!mine.has(u)) { end = w[h]; break; } continue; } if (may(u) !== 1) continue; from.set(u, w[h]); dep.set(u, dep.get(w[h]) + 1); w.push(u); } }
			if (end >= 0) { for (let c = end; c !== e && c >= 0; c = from.get(c)) add(c); out.joined++; return 1; } } return n; };
		// how many towns, mines and portals a piece of road leads to
		const leads = p => { const to = new Set(); for (const c of p) { if (g.door.has(c)) to.add(g.door.get(c)); for (const [, o] of g.beside.get(c) || []) if (!PORTAL.test(o.type)) to.add(o); } return to.size; };
		// whether a hero comes from a town's door to another road, town or portal, on foot, past stacks and over loot
		const wayOut = (o, own) => { const goal = new Set(); for (const q of v.objects) if (q !== o && q.template && (PORTAL.test(q.type) || /^(town|randomTown)$/.test(q.type))) { const [x, y] = d.visitableCells(q.template, q.x, q.y)[0] || [-9, -9]; for (const [a, b] of d.allowedDirs(q.template)) goal.add(cell([x + a, y + b])); }
			const s = cell(d.visitableCells(o.template, o.x, o.y)[0] || [-1, -1]), q = near(s, d.allowedDirs(o.template)).filter(open), seen = new Set(q); for (let h = 0; h < q.length; h++) { if (goal.has(q[h]) || (R.has(q[h]) && !own.has(q[h]))) return true; for (const u of near(q[h], D8RING)) if (!seen.has(u) && open(u)) { seen.add(u); q.push(u); } } return false; };
		return { v, W, read, del, blocks, opens, leads, wayOut, piece, rings, link, note, nets, pictures, corners, ends, loose, gaps, door: o => cell(d.visitableCells(o.template, o.x, o.y)[0] || [-1, -1]), laid, taken, isEnd, served, cell };
	});
	const settle = () => { for (let k = 0, any = true; any && k < 400; k++) { any = false; for (const c of ctx) if (c.v.R.size) any = c.pictures() || c.corners() || c.ends() || c.loose() || c.rings() || any; } };
	const pairs = () => { const m = new Map(); for (const c of ctx) for (const o of c.v.objects) if (PORTAL.test(o.type) && o._pair && o.template && !banned.has(o)) { if (!m.has(o._pair)) m.set(o._pair, []); m.get(o._pair).push([o, c]); } return [...m].filter(([, s]) => s.length > 1).map(([k, s]) => [k, s, s.filter(([o, c]) => c.v.R.has(c.door(o))).length]).filter(([, s, n]) => n > 0 && n < s.length); };
	// a road of its own from the door of o (doorRoads); own: the tiles of its road so far, which are no goal, skip(o, door): what is none either
	const lay = (c, o, own = new Set(), skip = null) => {
		const { W, H, l, R, objects, zone, dry } = c.v;
		const grid = new Uint8Array((l + 1) * W * H), plan = { roadCells: new Set([...R].filter(q => !own.has(q))), objects: objects.slice(), zone, p: {}, openMask: Uint8Array.from({ length: W * H }, (_, i) => (dry(i) && (skip || R.has(i) || !c.taken.has(i)) ? 1 : 0)) };
		for (const q of objects) if (q.template && q.template.mask && !STACK.test(q.type) && !PICKUP.test(q.type)) for (const p of d.blockingCells(q.template, q.x, q.y)) if (c.cell(p) >= 0) grid[l * W * H + c.cell(p)] = OCCUPIED;
		const got = doorRoads(plan, W, H, l, { ...d, blocked: grid, only: o, skip, river: c.v.river, opens: c.opens, clearScenery: (p, l1, w1, h1, b1, spot) => { p.objects = p.objects.filter(q => !spot.gone.has(q)); out.gone += spot.gone.size; } });
		if (!got.length) return false; for (const q of plan.roadCells) if (!R.has(q)) { R.add(q); c.laid.add(q); c.taken.delete(q); } if (plan.objects.length !== objects.length) { const stay = new Set(plan.objects); for (let i = objects.length - 1; i >= 0; i--) if (!stay.has(objects[i])) objects.splice(i, 1); } c.read(); return true;
	};
	for (const c of ctx) if (c.v.R.size) c.note();
	settle();
	for (let turn = 0; turn < 90; turn++) {
		if (ctx.some(c => c.v.R.size && c.gaps(true))) { settle(); continue; }
		if (ctx.some(c => c.v.R.size && c.nets().some(([k, a, b]) => { const key = `n${c.v.l}:${k}:${Math.min(...a)}:${Math.min(...b)}`; if (tried.has(key)) return false; tried.add(key); const n = c.link(a, b); if (n) out.nets++; return n > 0; }))) { settle(); continue; }
		const bad = pairs()[0];
		if (!bad) {   // a town whose road is the door and a tile or two before it is led on to the nearest road, mine or town, until it has eight tiles (S944, S953; the Reviewer, finding 33); where no way is found it stays
			let led = false;
			for (const c of ctx) {
				if (!c.v.R.size) continue;
				for (const o of c.v.objects.slice()) {
					if (!/^(town|randomTown)$/.test(o.type) || !o.template || led) continue; const g = c.door(o), { W, H, R } = c.v; if (g < 0) continue;
					const own = new Set([g, g + W].filter(q => R.has(q)).flatMap(q => [...c.piece(q)])); if (own.size >= TOWN_ROAD) continue;
					for (let k = 0; k < 4; k++) { const key = `t${c.v.l}:${g}:${k}`; if (tried.has(key)) continue; tried.add(key); const no = (q, at) => own.has(at) || [1, -1, W, -W].some(s => own.has(at + s));
						// a portal only where nothing else is reached: a land whose one way out it is; its partner's door gets a road by the rule of pairs, or both give theirs up
						if (lay(c, o, own, (q, at) => PORTAL.test(q.type) || no(q, at)) || lay(c, o, own, (q, at) => banned.has(q) || no(q, at))) { out.towns++; led = true; } break; }
				}
			}
			if (led) { settle(); continue; } break;
		}
		const [k, list] = bad;
		if (!tried.has(k)) {   // the door without one gets a road of its own once
			tried.add(k); for (const [o, c] of list) if (!c.v.R.has(c.door(o)) && lay(c, o)) out.doors++;
		} else { for (const [o, c] of list) { banned.add(o); o._roadWanted = false; if (c.v.R.has(c.door(o))) c.del(c.door(o)); } for (const [, c] of list) c.read(); out.given++; }
		settle();
	}
	for (const c of ctx) if (c.v.R.size) { const n = c.blocks(); if (n) out.left.push(`${n} block(s) of road two by two on level ${c.v.l}`); }
	for (const c of ctx) { if (!c.v.R.size) continue; const n = c.gaps(false); if (n) out.left.push(`${n} break(s) on level ${c.v.l}`); }
	// the towns no way was found for, by name: under eight tiles of road at this one door. A neutral town has no road then (S944, S294, finding 44; the lead, December 31st) where a hero can walk or fight the way out; a player's own town keeps its tiles
	for (const c of ctx) if (c.v.R.size) for (const o of c.v.objects) if (/^(town|randomTown)$/.test(o.type) && o.template) {
		const { W, l, R } = c.v, g = c.door(o), q = g < 0 ? undefined : [g, g + W].find(u => R.has(u)); if (q === undefined) continue; const own = c.piece(q); if (own.size >= TOWN_ROAD || c.leads(own) > 1) continue;
		const name = `town at ${g % W},${(g / W) | 0} on level ${l}`, mine = !!(o.options && o.options.owner);
		if (mine || !c.wayOut(o, own)) { out.left.push(`the ${mine ? 'START ' : ''}${name} with ${own.size} tile(s) of road${mine ? '' : ' and no way out on land'}`); continue; }
		for (const u of own) c.del(u); out.bare++; out.left.push(`the ${name} without a road: every way for one opens a guarded place`);
	}
	for (const c of ctx) if (c.v.R.size && c.nets().length) out.left.push(`${c.nets().length} road(s) between towns not led together on level ${c.v.l}`);
	if (pairs().length) out.left.push(`${pairs().length} pair(s)`);
	return out;
}

module.exports = { settleRoads, strictEnds, doorRoads, finishRoads, opensWay };
