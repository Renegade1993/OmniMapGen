/**
 * homeground.js - every player's land on a planned map has the ground of the town he plays (S954; the player, December 30th, 2026: "whatever template i have rolled the last two times doesn't care about town biomes").
 *
 * The plan deals the grounds of the original it follows (ownlands.js, widegrounds.js), whatever towns the players take. On the originals 12 of the 15 towns that players own and whose faction is fixed stand on their own
 * ground, so a settled town (picked in the lobby, or rolled there as Random) brings its ground with it: as many tiles round every castle, the same number for all, at least 450 where the country has them and else three
 * fifths of the smallest country, with a border that waves. What is left of a country in scraps goes with it. The rest of the map keeps the grounds of its original. A player whose town is not settled keeps the plan's.
 *
 * A mod's ground (Conflux on HotA's highlands) has no scenery of its own that the passes know, and a land dressed for it got one-tile bushes in rows: it is laid out and dressed as the core ground it is nearest
 * (terrainArt.js kinOf) and painted as itself once everything stands (repaint).
 *
 * sea: 1 on the water that is there. starts: [{ x, y, ground, paint }] in the order of plan.starts; ground: the core terrain's name ("snow") or null, paint: the short id of the mod's terrain it becomes, or null. Changes plan.homes and plan.ground1. Returns [[ground, tiles]] or null when nothing was settled.
 */
'use strict';

function homeGrounds(plan, W, H, starts, sea = plan.sea) {
	if (!starts.some(s => s && s.ground)) return null;
	const mp = require('./mapplan'), lay = mp.layPlan(plan, W, H, null), N = W * H, n = plan.n, size = new Array(n).fill(0), zone = lay.zone;
	for (let c = 0; c < N; c++) if (zone[c] >= 0 && zone[c] < n && !(sea && sea[c])) size[zone[c]]++;
	const names = plan.ground1 ? plan.ground1.grounds.slice() : [...new Set(lay.grounds)], at = plan.ground1 ? plan.ground1.at.slice() : Uint8Array.from(zone, z => Math.max(0, names.indexOf(lay.grounds[z])));
	const many = Math.max(450, Math.round(0.6 * Math.min(...size))), out = [], side = c => [c % W ? c - 1 : -1, c % W < W - 1 ? c + 1 : -1, c - W, c + W].filter(u => u >= 0 && u < N);
	starts.forEach((s, i) => {
		if (!s || !s.ground || i >= n) { out.push(null); return; }
		let g = names.indexOf(s.ground); if (g < 0) { g = names.length; names.push(s.ground); }
		// from the castle outward, nearest first; the distance swings, or the border would be a circle
		const f = 1.7 * i + (plan.wave ? plan.wave[0] : 0), far = c => { const dx = c % W - s.x + 2, dy = ((c / W) | 0) - s.y, th = Math.atan2(dy, dx); return Math.hypot(dx, dy) * (1 + 0.13 * Math.sin(3 * th + f) + 0.08 * Math.sin(7 * th + 2 * f) + 0.04 * Math.sin(13 * th + f)); };
		const mine = []; for (let c = 0; c < N; c++) if (zone[c] === i && !(sea && sea[c])) mine.push(c); mine.sort((a, b) => far(a) - far(b) || a - b);
		const own = new Set(mine.slice(0, many)), seen = new Set();
		for (const c0 of mine) { if (own.has(c0) || seen.has(c0)) continue; const q = [c0]; seen.add(c0); for (let h = 0; h < q.length; h++) for (const u of side(q[h])) if (zone[u] === i && !own.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } if (q.length < 90) for (const c of q) own.add(c); }
		for (const c of own) at[c] = g; if (s.paint) (plan.paint = plan.paint || []).push([s.paint, [...own]]); out.push([s.ground, own.size]);
		plan.mine.forEach((k, j) => { if (j === i) plan.homes[k] = s.ground; });
	});
	plan.home = plan.homes[plan.mine[0]];
	plan.ground1 = { ...(plan.ground1 || { have: names.map(g => [g, 0, 0]) }), at, grounds: names };
	plan.townGrounds = true; plan.say = mp.tell(plan);
	return out;
}

/**
 * The mod grounds of plan.paint on the finished tiles: every tile of theirs that still has the core ground they were laid out as (from: its short id), the border made such that it can be drawn (smooth: tile -> short id, water and rock
 * stay), and the pictures of the tiles round every changed one drawn anew. rows: tile codes, changed in place. Returns the number of tiles painted.
 */
function repaint({ W, H, rows, paint, from, smooth, views, flips }) {
	const N = W * H, at = c => rows[(c / W) | 0][c % W], ids = new Array(N); for (let c = 0; c < N; c++) ids[c] = at(c).slice(0, 2);
	const was = ids.slice(); let n = 0;
	for (const [to, cells] of paint) for (const c of cells) if (ids[c] === from(to)) ids[c] = to;
	if (!ids.some((v, c) => v !== was[c])) return 0;
	smooth(ids); const art = views(ids), redo = new Set();
	for (let c = 0; c < N; c++) if (ids[c] !== was[c]) { n++; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = c % W + a, y = ((c / W) | 0) + b; if (x >= 0 && y >= 0 && x < W && y < H) redo.add(y * W + x); } }
	for (const c of redo) { const m = /^..\d+[_|+-](.*)$/.exec(at(c)); if (m) rows[(c / W) | 0][c % W] = `${ids[c]}${art.views[c]}${flips[art.flips[c]]}${m[1]}`; }
	return n;
}

/**
 * A land painted as a mod's ground is dressed in that ground's own things (the Opus Reviewer's finding 21, December 31st, 2026: HotA-style Shallows, laid out as the snow it is nearest to in color, stood full of snowy pines, snow hills and mines
 * on snow). Its scenery is laid anew from the pieces whose own files allow them on that ground, whatever mod brings them (retile.js setsOrPieces), on exactly the tiles the old pieces blocked, so no way opens or closes; its mines and buildings
 * take the picture made for that ground, or one that stands on any land. A ground with no pieces of its own keeps what the core ground gave it.
 *
 * cells: the painted tiles. pieces: [{ type, subtype, animation, mask }] of the ground. zonePieces: the smaller choice one land draws (retile.js zoneTemplates). single(): a one-tile piece for a tile nothing else fits, or null.
 * artOf(o): pictures for a building, the best first: [{ animation, mask, visitableFrom }]. Returns { gone: Set, laid: [objects], worn, kept: tiles nothing of the ground fitted }.
 */
function dressAs({ W, H, objects, cells, pieces, zonePieces, single, artOf, isScenery, isPickup, blockingCells, visitableCells, allowedDirs, rng }) {
	const land = new Set(cells), key = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), blocks = o => blockingCells(o.template, o.x, o.y).map(([x, y]) => key(x, y)).filter(c => c >= 0), gone = new Set(), laid = [], full = new Set(), firm = new Set(), seen = new Set(), here = [], stays = [];
	const drawn = (m, x, y) => { const l = []; m.forEach((r, j) => [...String(r)].forEach((ch, i, a) => { if (ch !== ' ' && ch !== '0') l.push([x - (a.length - 1 - i), y - (m.length - 1 - j), ch]); })); return l; };
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const b = blocks(o);
		if (isScenery(o)) { if (pieces.length && b.length && 2 * b.filter(c => land.has(c)).length >= b.length) { gone.add(o); for (const c of b) full.add(c); } else for (const c of b) firm.add(c); continue; }
		for (const c of b) firm.add(c); for (const [x, y] of visitableCells(o.template, o.x, o.y)) { const c = key(x, y); if (c >= 0) { firm.add(c); seen.add(c); if (land.has(c) && !isPickup(o)) here.push(o); } } if (isPickup(o)) for (const [x, y] of drawn(o.template.mask, o.x, o.y)) seen.add(key(x, y)); else stays.push(o);
	}
	// a building in the ground's own picture: the same door, and no tile blocked that was open, or opened that was shut
	let worn = 0; const solid = (t, x, y) => ({ v: visitableCells(t, x, y).map(([a, b]) => key(a, b)), b: blockingCells(t, x, y).map(([a, b]) => key(a, b)) });
	for (const o of new Set(here)) { const was = solid(o.template, o.x, o.y), own = new Set([...was.b, ...was.v]); for (const a of artOf(o)) { const [p, q] = [visitableCells(o.template, 0, 0)[0], visitableCells(a, 0, 0)[0]]; if (!p || !q) continue; const x = o.x + p[0] - q[0], y = o.y + p[1] - q[1], now = solid(a, x, y); if (now.v.some(c => c < 0) || now.b.some(c => c < 0) || String(now.v) !== String(was.v)) continue;
		if (!now.b.every(c => own.has(c) || (full.has(c) && !firm.has(c))) || !allowedDirs(o.template).some(d => (d[0] || d[1]) && d[1] > 0 && allowedDirs(a).some(q => q[0] === d[0] && q[1] === d[1]) && was.v.some(v => { const c = key(v % W + d[0], ((v / W) | 0) + d[1]); return c >= 0 && !firm.has(c) && !full.has(c); })) /* an open tile before it from which the old and the new picture are entered (a mod's mines are entered from below alone) */ || (!pieces.length && !was.b.every(c => now.b.includes(c) || now.v.includes(c)))) continue; if (drawn(a.mask, x, y).some(([i, j]) => { const c = key(i, j); return seen.has(c) && !own.has(c); })) continue;
		for (const c of was.b) { firm.delete(c); if (!now.b.includes(c) && !now.v.includes(c)) full.add(c); } for (const c of [...now.b, ...now.v]) { firm.add(c); full.delete(c); } o.x = x; o.y = y; o.template = { ...o.template, animation: a.animation, mask: a.mask, ...(a.visitableFrom ? { visitableFrom: a.visitableFrom } : {}) }; worn++; break; } }
	for (const c of firm) full.delete(c);
	const open = new Set(full), mix = l => l.map(v => [rng(), v]).sort((a, b) => a[0] - b[0]).map(v => v[1]), shape = t => ({ t, b: blockingCells(t, 0, 0) }), byMask = new Map();
	const put = (s, x, y) => { laid.push({ instanceName: `${s.t.type}_${x}_${y}_d`, l: 0, x, y, type: s.t.type, subtype: s.t.subtype || 'object', template: { animation: s.t.animation, editorAnimation: '', mask: s.t.mask } }); for (const [a, b] of s.b) open.delete(key(x + a, y + b)); };
	// the largest first, a piece only where nearly all it blocks is still bare of the new ones
	const lay = (list, least) => { const sizes = [...new Set(list.map(s => s.b.length))].sort((a, b) => b - a); for (const n of sizes) { const l = list.filter(s => s.b.length === n); for (const c of mix([...open])) { if (!open.has(c)) continue; for (let k = 0; k < Math.min(8, 2 * l.length); k++) { const s = l[(rng() * l.length) | 0], [a, b] = s.b[(rng() * s.b.length) | 0], x = c % W - a, y = ((c / W) | 0) - b; if (x < 0 || y < 0 || x >= W || y >= H) continue;
		const at = s.b.map(([i, j]) => key(x + i, y + j)); if (at.some(q => q < 0 || !full.has(q)) || at.filter(q => open.has(q)).length < least * n || drawn(s.t.mask, x, y).some(([i, j]) => seen.has(key(i, j)) || (key(i, j) < 0))) continue; put(s, x, y); break; } } } };
	const of = l => l.filter(t => t && t.mask && !t.mask.some(r => /[AT]/.test(String(r)))).map(shape).filter(s => s.b.length); void byMask;
	if (full.size) { const all = of(pieces), some = of(zonePieces); lay(some.length ? some : all, 0.75); lay(all.filter(s => s.b.length <= 4), 0.6); lay(all.filter(s => s.b.length <= 6), 0.01); }
	let kept = 0; for (const c of [...open]) { kept++; const t = single(); if (!t) continue; const s = shape(t); if (s.b.length === 1) put(s, c % W - s.b[0][0], ((c / W) | 0) - s.b[0][1]); }
	return { gone, laid, worn, kept, tiles: full.size };
}

/**
 * Every piece of scenery in a picture made for the ground it stands on (S954; the lead, December 31st, 2026: on Open Country up to 99 percent of a land's scenery stood on ground its file does not name, on VCMI's own maps 2). A planned map takes
 * its scenery by the mix of the original it follows and its grounds are laid after that, so dirt mountains stood on stones and grass trees on bare earth. A piece whose picture is not among those of the ground most of it stands on is changed for
 * one of that ground with the same feet, of its own type where there is one, else of its own kind (mountain, tree, stone, plant). Nothing moves and no tile changes.
 *
 * groundOf(c): two letters. piecesOf(ground): [{ type, subtype, animation, mask }]. fits(animation, ground): whether the base game's own table lets that picture stand there (stones have trees there and no set of them). Returns { worn, left }.
 */
function rightGround({ W, H, objects, groundOf, piecesOf, fits = () => false, isScenery, isPickup, blockingCells, visitableCells, rng }) {
	const low = a => String(a || '').toLowerCase().replace(/\.def$/, ''), key = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), feet = m => { const l = []; m.forEach((r, j) => [...String(r)].forEach((ch, i, a) => { if (ch === 'B' || ch === 'H') l.push(`${a.length - 1 - i},${m.length - 1 - j}`); })); return l.sort().join(';'); };
	const kind = t => (/mountain|volcano|hill|cliff|canyon/i.test(t) ? 1 : /tree|palm|pine|willow|oak|log|stump|cact|deadVeg/i.test(t) ? 2 : /rock|stalagmite|crater|dune/i.test(t) ? 3 : /lake|river|pool|swamp|pond/i.test(t) ? 4 : 5), drawn = (m, x, y) => { const l = []; m.forEach((r, j) => [...String(r)].forEach((ch, i, a) => { if (ch !== ' ' && ch !== '0') l.push(key(x - (a.length - 1 - i), y - (m.length - 1 - j))); })); return l; };
	const shelf = new Map(), of = g => { if (!shelf.has(g)) { const names = new Set(), by = new Map(); for (const t of piecesOf(g) || []) { if (!t || !t.mask || t.mask.some(r => /[AT]/.test(String(r)))) continue; names.add(low(t.animation)); const f = feet(t.mask); if (!by.has(f)) by.set(f, []); by.get(f).push(t); } shelf.set(g, { names, by }); } return shelf.get(g); };
	const seen = new Set(); for (const o of objects) if (o.template && o.template.mask && !isScenery(o)) { for (const [x, y] of visitableCells(o.template, o.x, o.y)) seen.add(key(x, y)); if (isPickup(o)) for (const c of drawn(o.template.mask, o.x, o.y)) seen.add(c); }
	let worn = 0, left = 0;
	for (const o of objects) { if (!o.template || !o.template.mask || !isScenery(o)) continue; const b = blockingCells(o.template, o.x, o.y).map(([x, y]) => key(x, y)).filter(c => c >= 0); if (!b.length) continue;
		const n = new Map(); for (const c of b) n.set(groundOf(c), (n.get(groundOf(c)) || 0) + 1); const g = [...n].sort((a, q) => q[1] - a[1])[0][0], s = of(g); if (!s.names.size || s.names.has(low(o.template.animation)) || fits(low(o.template.animation), g)) continue;
		const own = new Set(drawn(o.template.mask, o.x, o.y)), can = (s.by.get(feet(o.template.mask)) || []).filter(t => !drawn(t.mask, o.x, o.y).some(c => c < 0 || (seen.has(c) && !own.has(c)))); if (!can.length) { left++; continue; }
		const same = can.filter(t => t.type === o.type), like = same.length ? same : can.filter(t => kind(t.type) === kind(o.type)), from = like.length ? like : can, t = from[(rng() * from.length) | 0];
		o.type = t.type; o.subtype = t.subtype || 'object'; o.template = { ...o.template, animation: t.animation, mask: t.mask }; o.instanceName = `${o.type}_${o.x}_${o.y}_e`; worn++; }
	return { worn, left };
}

module.exports = { homeGrounds, repaint, dressAs, rightGround };
