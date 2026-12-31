/**
 * rimfill.js - post-object blocking just inside a zone's rim and along the
 * map edge, grown as lobes (queue item 21).
 *
 * Engine zones are open basins inside a thick rim. Over the 71-map corpus
 * (.tmp/opus/rim_profile.js, surface) the blocked share of floor is 85% two
 * cells in from a zone line, 61% three in and 49% four to five in; the outer
 * rows of the map run 66 / 68 / 61 / 52%. Two engine passes make it:
 *   - Zone::fractalize (Zone.cpp:267-423) blocks every tile more than about
 *     six from the zone's own free paths. Those paths rarely come near a zone
 *     line, and its path nodes keep 3 tiles off the map edge.
 *   - ObstaclePlacer (ObstaclePlacer.cpp:75-110) then blocks every leftover
 *     POSSIBLE tile whose blocked neighbours, the map edge counting as
 *     blocked, form one group, and repeats until nothing changes.
 * So the rim thickens into lobes where the paths are far and stays thin where
 * one comes near. After the rim band (boundaries.js addRimBand) ours ran
 * 68 / 44 / 39% on the zone rows and 43 / 47 / 48 / 49% on the edge rows.
 *
 * This pass runs on the finished level, after the content fill and the
 * roads, so it takes nothing from the fill's budget. Farthest first from the
 * ground the engine would keep free (corridors, doorways, roads, objects' ways
 * in), it lays whole obstacle pieces from the zone's own sets against the
 * scenery already there, so what it adds is lobes. Rules per piece:
 *   - the engine's: the scenery around it is one group (it grows one mass
 *     and never joins two). Objects do not count as mass: the engine grows
 *     BLOCKED tiles, and an object's tiles are USED;
 *   - the open ground around it stays one group, so it splits nothing;
 *   - it leaves no new one-cell sliver (content.js sliverCount), so the open
 *     side stays two wide. A full port of the engine pass without this cut
 *     roomy to 54-59 (SID-20260924-d3a91f);
 *   - doorways, roads and town forecourts stay open, and no object loses its
 *     last way in.
 * A lone cell goes in only where it fills a notch between two scenery faces.
 * Each row stops at its corpus share; the retile then re-covers everything.
 *
 * Tried first and dropped (72x72, one-cell decor per 1k floor, corpus 8.3):
 * one cell at a time, closest row first, 8 -> 15; the same growing runs along
 * the row, 14; two-deep dominoes, 15; farthest-first lobes of single cells,
 * 21, then 17 once objects stopped counting as mass. Cells added one by one
 * leave ragged edges the retile can only cover with one- and two-cell pieces.
 * Whole pieces: 8.8.
 *
 * VMAPGEN_RIMFILL=off turns it off; VMAPGEN_RIMFILL_TRACE=1 reports per row.
 */
'use strict';

const { OCCUPIED, RESERVED, APPROACH, blockingCells, sliverCount,
	visitableCells, allowedDirs } = require('./content');
const { singleTemplate } = require('./decor');
const { zoneTemplates, sizeGroups } = require('./retile');
const { rimLobeScale } = require('./biomes');

const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const TRACE = !!process.env.VMAPGEN_RIMFILL_TRACE;
// the 8-ring in cyclic order: consecutive entries are 4-adjacent
const RING = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];

/** Distance in 4-steps to the nearest cell with a 4-neighbour in another zone. */
function zoneLineDistance(zone, W, H) {
	const N = W * H;
	const d = new Int32Array(N).fill(-1);
	const q = [];
	for (let c = 0; c < N; c++) {
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of DIRS4) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			if (zone[ny * W + nx] !== zone[c]) { d[c] = 0; q.push(c); break; }
		}
	}
	for (let h = 0; h < q.length; h++) {
		const c = q[h], x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of DIRS4) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = ny * W + nx;
			if (d[n] < 0) { d[n] = d[c] + 1; q.push(n); }
		}
	}
	return d;
}

/**
 * The engine's test, for a whole piece: the scenery around it is one
 * 4-connected group (it grows one mass), and the open ground around it is one
 * 8-connected group (it splits nothing). Ring cells are keyed on a grid padded
 * by one so off-map neighbours take part, as blocked.
 */
// a single tile, which is most of what is asked: its ring as eight bits, and for every ring whether the scenery in it is one group by sides and the open ground one group by sides and corners
const RING1 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]], ringOne = corners => Uint8Array.from({ length: 256 }, (_, m) => { let first = -1, n = 0; for (let k = 0; k < 8; k++) if (m >> k & 1) { n++; if (first < 0) first = k; } if (n < 2) return 1; let met = 1 << first; for (let go = true; go;) { go = false; for (let k = 0; k < 8; k++) if (met >> k & 1) for (let q = 0; q < 8; q++) { if (!(m >> q & 1) || met >> q & 1) continue; const a = Math.abs(RING1[k][0] - RING1[q][0]), b = Math.abs(RING1[k][1] - RING1[q][1]); if (corners ? a <= 1 && b <= 1 : a + b === 1) { met |= 1 << q; go = true; } } } return met === m ? 1 : 0; });
const SCEN1 = ringOne(false), FREE1 = ringOne(true);
let GRID = new Int32Array(0), TURN = 0;
function pieceGrowsOneMass(cells, W, H, isScen, isB, float = false) {
	if (cells.length === 1 && !float) { const x = cells[0] % W, y = (cells[0] / W) | 0; let scen = 0, free = 0; for (let k = 0; k < 8; k++) { const nx = x + RING1[k][0], ny = y + RING1[k][1]; if (isScen(nx, ny)) scen |= 1 << k; else if (!isB(nx, ny)) free |= 1 << k; } return scen !== 0 && SCEN1[scen] === 1 && FREE1[free] === 1; }
	// asked for every try of every piece, so what a tile is stands as a number of this call in one field kept for the run (S951): IN the piece, SC scenery round it, FR open ground round it, GO walked
	const P = W + 2; if (GRID.length < P * (H + 2)) GRID = new Int32Array(P * (H + 2)); if (TURN > 2e9) { GRID.fill(0); TURN = 0; }
	const G = GRID, IN = TURN += 4, SC = IN + 1, FR = IN + 2, GO = IN + 3, scen = [], free = [];
	for (const c of cells) G[(((c / W) | 0) + 1) * P + (c % W) + 1] = IN;
	for (const c of cells) {
		const x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of RING) {
			const nx = x + dx, ny = y + dy, k = (ny + 1) * P + (nx + 1);
			if (G[k] >= IN) continue;
			if (isScen(nx, ny)) { G[k] = SC; scen.push(k); }
			else if (!isB(nx, ny)) { G[k] = FR; free.push(k); }
		}
	}
	const oneGroup = (l, kind, dirs) => {
		if (l.length <= 1) return true;
		const st = [l[0]]; let n = 1; G[l[0]] = GO;
		while (st.length) {
			const k = st.pop();
			for (const [dx, dy] of dirs) { const u = k + dy * P + dx; if (G[u] === kind) { G[u] = GO; n++; st.push(u); } }
		}
		return n === l.length;
	};
	// float (S442, the interior row): a piece may also stand clear of every mass, as a loose outcrop does in open ground
	if (!float) return scen.length > 0 && oneGroup(scen, SC, DIRS4) && oneGroup(free, FR, RING);
	// the interior row (S442): the piece may stand clear of a mass or join several, and the open ground round it may be more than one group ring-wise as long as it stays one group by going round the
	// piece through open ground within WINDOW tiles: then no path through the piece's cells is lost (every way in or out of them is by a ring cell, and the ring cells are joined without them)
	if (free.length <= 1) return true;
	const WINDOW = 6;
	let x0 = W, y0 = H, x1 = -1, y1 = -1;
	for (const c of cells) { const x = c % W, y = (c / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	const open = (x, y) => x >= 0 && y >= 0 && x < W && y < H && x >= x0 - WINDOW && x <= x1 + WINDOW && y >= y0 - WINDOW && y <= y1 + WINDOW && G[(y + 1) * P + x + 1] !== IN && !isScen(x, y) && !isB(x, y);
	const stW = [free[0]]; let toMeet = free.length - 1; G[free[0]] = GO;   // it ends when the last of them is met
	while (stW.length) {
		const k = stW.pop(), x = (k % P) - 1, y = ((k / P) | 0) - 1;
		for (const [dx, dy] of RING) {
			const nx = x + dx, ny = y + dy;
			const n = (ny + 1) * P + (nx + 1);
			if (G[n] === GO || !open(nx, ny)) continue;
			if (G[n] === FR && --toMeet === 0) return true;
			G[n] = GO; stW.push(n);
		}
	}
	return false;
}

function shuffle(a, rng) {
	for (let i = a.length - 1; i > 0; i--) {
		const j = (rng() * (i + 1)) | 0;
		const t = a[i]; a[i] = a[j]; a[j] = t;
	}
	return a;
}

/**
 * Grow rim lobes on one finished surface level. Returns the number of cells
 * blocked; new scenery objects are pushed onto plan.objects.
 */
function fillRimRows(plan, W, H, l, blocked, rng, objectEntry, isScenery) {
	if (process.env.VMAPGEN_RIMFILL === 'off' || !plan.zone || !plan.biomeTerrain) return 0;
	const massInterior = require('./biomes').massOf(plan.p).interior || 0;
	if (rimLobeScale(plan.p) <= 0 && !(massInterior > 0)) return 0;
	const N = W * H, base = l * N;
	const zone = plan.zone;
	// Scenery cells. The engine's pass grows BLOCKED tiles only; an object's
	// tiles are USED, a different state, so ground beside a mine does not
	// erode. Counting objects as mass put 60% of the added one-cell pieces
	// against a functional object (72x72: one-cell decor 8 -> 21 per 1k).
	const scen = new Uint8Array(N);
	for (const o of plan.objects)
		if ((o.l || 0) === l && isScenery(o))
			for (const [x, y] of blockingCells(o.template, o.x, o.y))
				if (x >= 0 && y >= 0 && x < W && y < H) scen[y * W + x] = 1;
	const isScen = (x, y) => x < 0 || y < 0 || x >= W || y >= H || !!scen[y * W + x];
	const dz = zoneLineDistance(zone, W, H);
	const edgeD = c => { const x = c % W, y = (c / W) | 0; return Math.min(x, y, W - 1 - x, H - 1 - y); };

	// Held open whatever the shares say: doorways and the passages out of the
	// band, roads, and a town's forecourt (the 5x5 apron planLevel reserves in
	// front of each gate, and a little more).
	const keep = new Uint8Array(N);
	for (const c of plan.roadCells || []) keep[c] = 1;
	for (const o of plan.openings || []) {
		for (const c of o.hole || []) keep[c] = 1;
		for (const c of o.inner || []) keep[c] = 1;
	}
	if (plan.rim && plan.rim.passage)
		for (let c = 0; c < N; c++) if (plan.rim.passage[c]) keep[c] = 1;
	for (const t of plan.towns || []) {
		if ((t.l || 0) !== l) continue;
		for (const [gx, gy] of t.gates || [])
			for (let dy = -3; dy <= 3; dy++)
				for (let dx = -3; dx <= 3; dx++) {
					const x = gx + dx, y = gy + dy;
					if (x >= 0 && y >= 0 && x < W && y < H) keep[y * W + x] = 1;
				}
	}

	// the roads: laid before the fill (roadplan.js), never covered by the rows
	for (const c of plan.roadCells || []) keep[c] = 1;
	// and the tile straight below a town's, a gate's or a monolith's door: with it covered the door was entered at a corner only and its road
	// met it at a corner, two dead ends in the game (the pairwise grid's pw_035, 144x144 two levels: the gate at (64,37) on level 1, rock under
	// its door but the tile below right). VMAPGEN_RIM_KEEP_FRONT=0 lets the rows take it
	if (process.env.VMAPGEN_RIM_KEEP_FRONT !== '0')
		for (const o of plan.objects) if ((o.l || 0) === l && o.template && o.template.mask && /^(randomTown|town)$|^(subterraneanGate|monolith)/.test(o.type))
			for (const [vx, vy] of visitableCells(o.template, o.x, o.y)) if (vy + 1 < H && allowedDirs(o.template).some(([dx, dy]) => !dx && dy === 1)) keep[(vy + 1) * W + vx] = 1;

	// Every object's ways in. RESERVED and APPROACH did their job during the
	// fill; the engine's pass blocks such ground too and only a hero's way in
	// has to survive, so an approach cell may go while every object it serves
	// keeps another one open.
	const owners = new Map(), open = [];
	plan.objects.forEach((o, i) => {
		if ((o.l || 0) !== l || !o.template || !o.template.mask) return;
		const own = new Set(blockingCells(o.template, o.x, o.y).map(([a, b]) => b * W + a));
		const cells = new Set();
		for (const [vx, vy] of visitableCells(o.template, o.x, o.y))
			for (const [dx, dy] of allowedDirs(o.template)) {
				const nx = vx + dx, ny = vy + dy;
				if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
				const c = ny * W + nx;
				if (own.has(c) || (blocked[base + c] & OCCUPIED)) continue;
				cells.add(c);
			}
		open[i] = cells.size;
		for (const c of cells) {
			if (!owners.has(c)) owners.set(c, []);
			owners.get(c).push(i);
		}
	});

	// Distance from the ground the engine keeps FREE: our corridors and
	// aprons (RESERVED), objects' ways in (APPROACH), roads and doorways.
	// Chebyshev steps, through blocking as the engine's distanceSqr is.
	const cd = new Int32Array(N).fill(-1);
	const q = [];
	for (let c = 0; c < N; c++) {
		const f = blocked[base + c];
		if (!(f & OCCUPIED) && ((f & (RESERVED | APPROACH)) || keep[c])) { cd[c] = 0; q.push(c); }
	}
	for (let h = 0; h < q.length; h++) {
		const c = q[h], x = c % W, y = (c / W) | 0;
		for (const [dx, dy] of RING) {
			const nx = x + dx, ny = y + dy;
			if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
			const n = ny * W + nx;
			if (cd[n] < 0) { cd[n] = cd[c] + 1; q.push(n); }
		}
	}

	// [label, corpus blocked share of floor, membership]
	const rows = [
		['zone 2', 0.85, c => dz[c] === 2],
		['zone 3', 0.61, c => dz[c] === 3],
		['zone 4-5', 0.49, c => dz[c] === 4 || dz[c] === 5],
		['edge 0', 0.66, c => edgeD(c) === 0],
		['edge 1', 0.68, c => edgeD(c) === 1],
		['edge 2', 0.61, c => edgeD(c) === 2],
		['edge 3', 0.52, c => edgeD(c) === 3],
	];
	// S442 (Border solidity): the ground deeper than the rim rows reach (six or more from a zone line, more than three from the map's edge) takes its own share of blocking, set by massOf, so the lever
	// reaches the interior mass the rim rows leave to the ridge passes (which saturate near 0.62 of the land)
	// The inside of a zone is the Scenery slider's (S358: a value the player sets is law; its help says 0 is none): below 1x the row adds the slider's part of what it is short of, at 0 there is no such row, and no piece
	// of the rim reaches in. At 1x and more the ridges and packs answer the slider (plan.js rimBlockD), and the row's share stays Border solidity's.
	const inside = plan.p && Number.isFinite(plan.p.decorDensity) ? Math.max(0, Math.min(1, plan.p.decorDensity)) : 1;
	if (massInterior > 0 && inside > 0) rows.push(['interior', massInterior, c => dz[c] >= 6 && edgeD(c) > 3]);
	const floor = rows.map(() => 0), have = rows.map(() => 0);
	const rowsOf = new Array(N);
	const cand = [];
	for (let c = 0; c < N; c++) {
		const m = [];
		rows.forEach(([, , at], i) => { if (at(c)) m.push(i); });
		if (!m.length) continue;
		rowsOf[c] = m;
		for (const i of m) {
			floor[i]++;
			if (blocked[base + c] & OCCUPIED) have[i]++;
		}
		if (!(blocked[base + c] & OCCUPIED) && !keep[c]) cand.push(c);
	}
	// borderSolidity scales the lobes: full corpus shares at 1, nothing added
	// at 0.5 (the band alone) and below
	const t = rimLobeScale(plan.p);
	const rimK = require('./biomes').massOf(plan.p).rim;
	const target = rows.map(([label, share0], i) => {
		if (label === 'interior') return Math.max(have[i], Math.round(have[i] + inside * (share0 * floor[i] - have[i])));
		const share = Math.min(1, share0 * rimK);
		return t >= 1 ? Math.round(share * floor[i]) : Math.round(have[i] + t * Math.max(0, share * floor[i] - have[i]));
	});
	const startHave = have.slice();
	const isB = (x, y) => x < 0 || y < 0 || x >= W || y >= H
		|| !!(blocked[base + y * W + x] & OCCUPIED);
	const why = { full: 0, approach: 0, groups: 0, sliver: 0, art: 0 };

	// Whole pieces from the zone's own obstacle sets, the way the retile draws
	// them: cells added one at a time left ragged edges the retile could only
	// cover with one- and two-cell pieces, whatever order they went in.
	const groupCache = new Map();
	const groupsFor = z => {
		if (!groupCache.has(z))
			groupCache.set(z, sizeGroups(zoneTemplates(plan.biomeTerrain[z], rng))
				.filter(([size]) => size >= 2 && size <= 12));
		return groupCache.get(z);
	};
	const cellOK = (k, z) => !(blocked[base + k] & OCCUPIED) && !keep[k] && rowsOf[k] && zone[k] === z;
	const interiorIdx = rows.findIndex(r => r[0] === 'interior');
	const lawful = (cells, float = false) => {
		const lose = new Map();
		for (const k of cells)
			for (const i of owners.get(k) || []) lose.set(i, (lose.get(i) || 0) + 1);
		for (const [i, n] of lose) if (open[i] - n < 1) { why.approach++; return false; }
		if (!pieceGrowsOneMass(cells, W, H, isScen, isB, float)) { why.groups++; return false; }
		if (sliverCount(cells, blocked, l, W, H) > 0) { why.sliver++; return false; }
		return true;
	};
	// The largest piece covering c that fits, a few draws per size; a lone
	// cell only where it fills a notch (two scenery faces), never as a spur.
	const pieceAt = c => {
		const x = c % W, y = (c / W) | 0, z = zone[c];
		const floatOK = interiorIdx >= 0 && rowsOf[c].includes(interiorIdx);
		for (const [, temps] of groupsFor(z)) {
			let tries = 0;
			for (const e of shuffle(temps.slice(), rng)) {
				if (tries > 12) break;
				for (const [odx, ody] of e.offs) {
					const ax = x - odx, ay = y - ody;
					if (ax < 0 || ay < 0 || ax >= W || ay >= H) continue;
					tries++;
					const cells = [];
					let ok = true;
					for (const [dx, dy] of e.offs) {
						const px = ax + dx, py = ay + dy;
						if (px < 0 || py < 0 || px >= W || py >= H || !cellOK(py * W + px, z)) { ok = false; break; }
						cells.push(py * W + px);
					}
					if (ok && lawful(cells, floatOK))
						return { cells, ax, ay, type: e.type, subtype: e.subtype, tpl: { animation: e.animation, mask: e.mask } };
				}
			}
		}
		let faces = 0;
		for (const [dx, dy] of DIRS4) if (isScen(x + dx, y + dy)) faces++;
		if (faces < 2 || !lawful([c])) return null;
		const s = singleTemplate(plan.biomeTerrain[z], rng);
		if (!s) { why.art++; return null; }
		const [[bx, by]] = blockingCells(s.tpl, 0, 0);
		const ax = x - bx, ay = y - by;
		// art may hang off the top or left edge; the anchor may not leave the map
		if (ax >= W || ay >= H) { why.art++; return null; }
		return { cells: [c], ax, ay, type: s.type, subtype: s.subtype, tpl: s.tpl };
	};

	// farthest from the free ground first; a random order among equals
	shuffle(cand, rng);
	cand.sort((a, b) => cd[b] - cd[a]);
	let total = 0;
	const layAt = c => {
		if (blocked[base + c] & OCCUPIED) return false;
		if (rowsOf[c].some(i => have[i] >= target[i])) { why.full++; return false; }
		if ((owners.get(c) || []).some(i => open[i] < 2)) { why.approach++; return false; }
		const piece = pieceAt(c);
		if (!piece) return false;
		for (const k of piece.cells) {
			blocked[base + k] |= OCCUPIED;
			scen[k] = 1;
			for (const i of owners.get(k) || []) open[i]--;
			for (const i of rowsOf[k]) have[i]++;
		}
		// a mod's piece keeps its own subtype (the engine refuses "spruces::object")
		plan.objects.push(objectEntry(piece.type, piece.ax, piece.ay, l, piece.tpl, piece.subtype || 'object'));
		total += piece.cells.length;
		return true;
	};
	// Round the buildings first (S727, rule 5; lean.js): on the originals two thirds of the tiles round a building are scenery, ours had under half with as much scenery on the map. Each building of the free layout draws
	// how far it leans, and what the rows are still short of goes behind those that fall short of it. The rows' shares stay as they are: the same amount, in another place.
	if (!plan.zoneMeta) {
		const LEAN = require('./lean'), short = [];
		for (const o of plan.objects) {
			const kind = (o.l || 0) === l && o.template && o.template.mask && LEAN.kindOf(o.type);
			if (!kind || !visitableCells(o.template, o.x, o.y).length) continue;
			const ring = LEAN.ringOf(o.template, { blockingCells, visitableCells, allowedDirs }), lean = () => LEAN.leanAt(ring, o.x, o.y, W, H, c => !!scen[c]), want = LEAN.drawLean(kind, rng);
			if (lean() < want) short.push({ lean, want, cells: ring.map(([dx, dy]) => [o.x + dx, o.y + dy]).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x).filter(c => rowsOf[c] && !keep[c]) });
		}
		shuffle(short, rng);
		for (const b of short) for (const c of shuffle(b.cells, rng)) { if (b.lean() >= b.want) break; layAt(c); }
	}
	// the engine repeats until nothing changes: a cell refused because its
	// neighbour was still open can qualify once that neighbour fills
	for (let sweep = 0; sweep < 8; sweep++) {
		let placed = 0;
		for (const c of cand) {
			if (layAt(c)) placed++;
		}
		if (!placed) break;
	}
	if (TRACE) {
		console.error('[rimfill] ' + rows.map(([name], i) =>
			`${name} ${Math.round(100 * startHave[i] / (floor[i] || 1))}->`
			+ `${Math.round(100 * have[i] / (floor[i] || 1))}% (target ${Math.round(100 * target[i] / (floor[i] || 1))})`).join(', '));
		console.error(`[rimfill] refusals (all sweeps): ${JSON.stringify(why)}`);
	}
	return total;
}

module.exports = { fillRimRows, zoneLineDistance, pieceGrowsOneMass };
