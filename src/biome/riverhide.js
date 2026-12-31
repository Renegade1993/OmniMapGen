/**
 * riverhide.js - every end of a river lies under the picture of a mountain, a lake or a pond, or leaves the map (S780, S829; Kaylan, 2026-12-26: "one that terminates on the road dead-end style"), on the maps that have no drawn plan
 * (a planned map's: generate.js riverEndsLate). rivershape.js hideEnds does the work: an end runs on to the nearest tile that is covered, or goes back to one, or the river goes.
 *
 * On 143 hand-made maps 65 percent of the ends lie under such a picture and 2 in 100 only beside one; ours stopped on the tile before it: 15 percent under, and a mountain at the side of the last tile looked like open ground.
 * Asked last of all, when every picture and every piece lies where it stays: new water keeps off doors, loot, stacks' rings, castles, the sea and rock, and three tiles off every road (S449, rules R20 and R22). It is of the kind
 * of the river it belongs to, whatever ground it comes to (S824).
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES } = require('./content');
const { isPlainScenery } = require('./artpass');
const { hideEnds, coverOf } = require('./rivershape');

const RIVERS = new Set(['rw', 'ri', 'rm', 'rl', 'ra', 'lr', 'ww', 'ut', 'pw', 'sr']), SOURCE = /mountain|cliff|glacier|volcan|lake|pond|waterfall/i, STILL = /^(monster|randomMonster|hero|randomHero|event|grail)/;
const layers = code => [...String(code).matchAll(/([a-z]{2}\w*?)(\d+)([_|+-])/g)].map(m => ({ kind: m[1], text: m[0] }));

/**
 * One level. rows: its tile codes, changed in place; objects: its objects; road(c): a road that is not drawn; shut(c): no river may run here (behind a castle); pixels(template): content.js artPix; solve(cells, W, H, rng): roads.js solveRiverTiles; flips: the
 * letters of the four turns. Returns null where there is no river, else { ends, hidden: [before, after], on, back, gone, left, tiles: [before, after] }.
 */
function hideRiverEnds({ W, H, rows, objects, road = () => false, shut = () => false, pixels, solve, flips, rng }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), code = c => String(rows[(c / W) | 0][c % W]), kinds = new Map(), way = new Uint8Array(N), wet = new Uint8Array(N), sea = new Uint8Array(N);
	for (let c = 0; c < N; c++) { const l = layers(code(c)); if (/^(wt|wa|rc)/.test(code(c))) wet[c] = 1; if (/^(wt|wa)/.test(code(c))) sea[c] = 1; for (const s of l.slice(1)) if (RIVERS.has(s.kind)) kinds.set(c, s.kind); else way[c] = 1; if (road(c)) way[c] = 1; }
	if (!kinds.size) return null;
	const near = new Uint8Array(N), firm = new Uint8Array(N), source = new Uint8Array(N), pool = new Set(), mouth = new Set(), put = (g, x, y) => { const c = at(x, y); if (c >= 0) g[c] = 1; };
	for (let c = 0; c < N; c++) if (way[c]) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const n = at(c % W + a, ((c / W) | 0) + b); if (n >= 0) near[n] = Math.max(near[n], 3 - Math.max(Math.abs(a), Math.abs(b))); }
	const body = o => o.template.mask.flatMap((r, j) => [...String(r)].map((k, i) => (k === '0' || k === ' ' ? -1 : at(o.x - (String(r).length - 1 - i), o.y - (o.template.mask.length - 1 - j))))).filter(c => c >= 0);
	const here = objects.filter(o => o.template && o.template.mask);
	for (const o of here) {
		const v = visitableCells(o.template, o.x, o.y);
		if (o.type === 'riverDelta') { for (const c of body(o)) mouth.add(c); continue; }
		if (!v.length && SOURCE.test(o.type)) for (const c of body(o)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(source, c % W + a, ((c / W) | 0) + b);
		if (!isPlainScenery(o)) for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(firm, x, y);
		for (const [x, y] of v) { put(firm, x, y); if (!REMOVABLE_TYPES.has(o.type)) for (const [a, b] of allowedDirs(o.template)) put(firm, x + a, y + b); if (/^(monster|randomMonster)/.test(o.type)) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(firm, x + a, y + b); }
		// a mill's river begins at its pool, beside the building where a road or a stack stood at the pool (S058): those tiles are no end to mend
		if (o.type === 'waterWheel') for (let b = -2; b <= 1; b++) for (let a = -3; a <= 1; a++) { const c = at(o.x + a, o.y + b); if (c >= 0) pool.add(c); }
	}
	const D = [[1, 0], [0, 1], [-1, 0], [0, -1]], step = (c, d) => at(c % W + D[d][0], ((c / W) | 0) + D[d][1]), was = new Set(kinds.keys()), cover = coverOf({ W, H, objects: here.filter(o => !STILL.test(o.type) && !visitableCells(o.template, o.x, o.y).length), pixels });   // scenery alone: a river that ends behind a wheel of fortune looks as if it stopped there
	// at the sea a river has its delta (S060): those ends stay, and no new water comes to the shore
	const out = (c, d) => { const n = step(c, d); return n < 0 || mouth.has(n); }, bar = c => near[c] >= 2 || !source[c], coast = c => [-1, 0, 1].some(b => [-1, 0, 1].some(a => { const n = at(c % W + a, ((c / W) | 0) + b); return n >= 0 && (sea[n] || mouth.has(n)); })), done = c => pool.has(c) || (was.has(c) && coast(c)), sides = (R, c) => [0, 1, 2, 3].filter(d => { const n = step(c, d); return n >= 0 && R.has(n); });
	const seen = R => { let ends = 0, hid = 0; for (const c of R) { const s = sides(R, c); if (s.length > 1 || done(c)) continue; ends++; const d = s.length ? (s[0] + 2) % 4 : -1; if (d >= 0 && (out(c, d) || (!bar(c) && cover.under(c, d) >= 0.6))) hid++; } return [ends, hid]; };
	// tiles of river within two tiles of a road, more than four in a row, eight with a crossing among them: they look like a river along the road (R20)
	const along = R => { let n = 0; const met = new Set(); for (const s of R) { if (met.has(s) || !near[s]) continue; const q = [s]; met.add(s); for (let h = 0; h < q.length; h++) for (const d of sides(R, q[h])) { const u = step(q[h], d); if (near[u] && !met.has(u)) { met.add(u); q.push(u); } } const most = q.some(c => way[c]) ? 8 : 4; if (q.length > most) n += q.length - most; } return n; };
	// new water keeps three tiles off the roads; where rivers would lose more than a tenth that way it may come to two, if none runs along a road for it
	const go = least => hideEnds({ W, H, river: was, under: cover.under, free: c => !firm[c] && !wet[c] && near[c] <= least && !shut(c) && !coast(c), done, out, bar, rng, shy: c => near[c], drop: 14 });
	const [ends, hidden] = seen(was); let r = go(0); if (r.river.size < 0.9 * was.size) { const q = go(1); if (q.river.size > r.river.size && along(q.river) <= along(was)) r = q; }
	// new water is of the kind of the river it goes on from
	const now = r.river, q = [...now].filter(c => kinds.has(c)); for (let h = 0; h < q.length; h++) for (let d = 0; d < 4; d++) { const n = step(q[h], d); if (n >= 0 && now.has(n) && !kinds.has(n)) { kinds.set(n, kinds.get(q[h])); q.push(n); } }
	const same = now.size === was.size && [...now].every(c => was.has(c));
	if (!same) { const art = solve(now, W, H, rng); for (const c of new Set([...was, ...now])) { const w = art.get(c), rest = layers(code(c)).filter((s, i) => !i || !RIVERS.has(s.kind)).map(s => s.text).join(''); rows[(c / W) | 0][c % W] = rest + (w ? `${kinds.get(c)}${w.dir}${flips[w.flip]}` : ''); } }
	return { ends, hidden: [hidden, seen(now)[1]], open: seen(now)[0] - seen(now)[1], on: r.on, back: r.back, gone: r.gone, tiles: [was.size, now.size] };
}

module.exports = { hideRiverEnds };
