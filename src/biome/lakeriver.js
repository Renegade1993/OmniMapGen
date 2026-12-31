'use strict';
/**
 * lakeriver.js - a river into every lake of a planned map, and the rocks in its water (S893). On When Dragons Clash one river comes down from the north into the eastern lake and one runs from the band round the southwestern lake,
 * each with the game's own delta at the shore (riverdelta.js); three rocks stand in the one lake and two in the other. The rivers of the other steps look for mountains and mills and passed the lakes by.
 *
 *   lakeRivers({ W, H, lakes, mouths, may, road, wood, source, rng }) -> [{ mouth, cells: [tile, ..] }], one for each lake that has a place for it
 *     mouths: findMouths' places; may(c): a river can run there; wood(c): a tile of plain scenery; source(c): a river may begin there (a mountain, a pond); the map's edge is a beginning too
 *   lakeRocks({ W, H, lakes, rng, keep }) -> [tile, ..], two or three to a lake, off the shore and apart
 */
const D4 = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function lakeRivers({ W, H, lakes, mouths, may, road = () => false, wood, source, rng, long: usual = [12, 24] }) {
	const out = [], used = new Set(), side = c => { const x = c % W, y = (c / W) | 0; return D4.map(([a, b]) => (x + a >= 0 && y + b >= 0 && x + a < W && y + b < H ? (y + b) * W + x + a : -1)); };
	for (const q of lakes) {
		const long = q.long || usual, wet = new Set(q.tiles), here = mouths.filter(m => q.tiles.some(c => Math.max(Math.abs(c % W - m.entry % W), Math.abs(((c / W) | 0) - ((m.entry / W) | 0))) <= 3)), want = long[0] + Math.floor(rng() * (long[1] - long[0])); let best = null;
		for (const m of here) {
			if (best && q.mouth && best.mouth.entry === q.mouth.entry) break;   // the place kept for it does
			if (!may(m.entry) || !may(m.from) || used.has(m.from)) continue; const shut = new Set([...m.shut, m.entry]), cost = new Map([[m.from, 0]]), by = new Map(), steps = new Map([[m.from, 2]]), done = new Set(), heap = [[0, m.from]];
			// away from the lake with a wander of its own: over open ground where it can, a third of the originals' river tiles lie under trees; never along the shore
			while (heap.length) {
				let i = 0; for (let k = 1; k < heap.length; k++) if (heap[k][0] < heap[i][0]) i = k; const [v, c] = heap[i]; heap[i] = heap[heap.length - 1]; heap.pop(); if (done.has(c)) continue; done.add(c); const n = steps.get(c); if (n > long[1] + 10) continue;
				const rim = side(c).includes(-1); if (n >= (rim ? (long[0] > 40 ? 0.8 * long[0] : 5) : long[0]) && !road(c) && (source(c) || rim)) { const gap = Math.hypot(c % W - q.x, ((c / W) | 0) - q.y), off = Math.abs(n - want) + (rim ? 0 : long[0] > 40 ? 25 : 6) /* the hills are laid anew later, the map's edge stays */ - (long[0] > 40 ? 0.5 * gap : 0) /* a long one crosses the land */ + 0.4 * (v - n) /* and keeps off the roads: up a narrow strip beside one it was cut to pieces */ + 2 * rng(); if (!best || off < best.off) { const l = [m.entry]; const back = []; for (let u = c; u !== undefined; u = by.get(u)) back.push(u); best = { off, mouth: m, cells: l.concat(back.reverse()) }; } continue; } if (rim) continue;   // at the map's edge it leaves the map, it does not run along it
				// a road is crossed straight, where it runs across the river's way, and never followed: tiles beside one are dear
				const from = by.get(c), on = road(c); for (const u of on ? [2 * c - from] : side(c)) {
					if (u < 0 || done.has(u) || shut.has(u) || used.has(u) || wet.has(u) || side(u).some(w => w >= 0 && wet.has(w))) continue; const d = u - c, over = road(u); if (over ? on || side(u).includes(-1) || !road(u + (Math.abs(d) === 1 ? W : 1)) || !road(u - (Math.abs(d) === 1 ? W : 1)) : !may(u)) continue;
					const x1 = u % W, y1 = (u / W) | 0, skirts = Math.max(0, 4 - Math.min(x1, y1, W - 1 - x1, H - 1 - y1)), g = v + 0.8 * skirts /* it leaves the map, it does not run along its edge */ + (over ? 3 : wood(u) ? 3 : 1) + (!over && side(u).some(w => w >= 0 && road(w)) ? 14 : 0) + 1.4 * rng(); if (g < (cost.has(u) ? cost.get(u) : Infinity)) { cost.set(u, g); by.set(u, c); steps.set(u, n + 1); heap.push([g, u]); } }
			}
		}
		if (!best) continue; out.push({ mouth: best.mouth, cells: best.cells }); for (const c of best.cells) for (const u of [c, ...side(c)]) used.add(u);
	}
	return out;
}

function lakeRocks({ W, H, lakes, rng, keep = () => false }) {
	return lakes.flatMap((q, k) => { const wet = new Set(q.tiles), l = q.tiles.filter(c => !keep(c) && [-1, 0, 1].every(b => [-1, 0, 1].every(a => wet.has(c + b * W + a)))), got = [];
		for (let t = 0; t < 60 && got.length < (k ? 3 : 2) && l.length; t++) { const c = l[(rng() * l.length) | 0]; if (got.every(d => Math.hypot(d % W - c % W, ((d / W) | 0) - ((c / W) | 0)) >= 3.5)) got.push(c); } return got; });
}

module.exports = { lakeRivers, lakeRocks };
