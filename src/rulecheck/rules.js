'use strict';
/**
 * rules.js - the map rules, each once, under the number it has in roster\MAP-RULES.md (S781, the player, 2026-12-26: "Why do we not have a universal flagging algorithm that triggers whenever a map building rule is broken").
 * A rule reads the written map (sight.js), never the plan: a pass can be right when it runs and the map wrong at the end, because a later pass changed it. The readers that were there before are called, not written again:
 * playtest_checks.js, grid_extra.js, k1018_more.js, overlap_scan.js, sight.js.
 *
 * { r, s: its lines in the register, say: the rule in one line, check(M, flag) }. flag(l, x, y, what) names one place. kind 'flag': one place breaks the rule. kind 'share': every place is named, and the map breaks the rule when
 * its share is above the one of VCMI's own maps of that template (bars.json, measured; the lead on D5: the player's words have no share, so no invented one); check then returns { of: how many there are }.
 * A map that lacks what the rule needs: check returns a string, and the rule is named as not judged, never as kept.
 */
const sight = require('./sight');
const { CHECKS } = require('./playtest_checks');

const RIVERS = new Set(['rw', 'ri', 'rm', 'rl', 'ra', 'lr', 'ww', 'ut', 'pw', 'sr']);
const N8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]], N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const cheb = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));

/** The river tiles of a map, and the tiles within three of a water wheel (kept on the model). */
function rivers(M) {
	if (M.river) return M.river;
	const r = new Uint8Array(M.NL * M.W * M.H), known = new Map(); let n = 0;
	for (let l = 0; l < M.NL; l++) for (let y = 0; y < M.H; y++) for (let x = 0; x < M.W; x++) { const c = M.levels[l].rows[y][x]; let v = known.get(c); if (v === undefined) known.set(c, v = sight.tileLayers(c).some(k => RIVERS.has(k))); if (v) { r[M.idx(l, x, y)] = 1; n++; } }
	M.riverTiles = n; return (M.river = r);
}
const atWheel = (M, l, x, y) => M.objs.some(o => o.type === 'waterWheel' && o.l === l && cheb(o.at, [x, y]) <= 4);

/** Tiles of one level that hang together, each piece a list of [x, y], the longest first. */
function pieces(M, tiles, steps) {
	const left = new Map(tiles.map(([x, y]) => [y * M.W + x, [x, y]])), out = [];
	for (const [c, t] of [...left]) { if (!left.delete(c)) continue; const p = [t]; for (let i = 0; i < p.length; i++) for (const [dx, dy] of steps) { const x = p[i][0] + dx, y = p[i][1] + dy, n = y * M.W + x; if (M.inb(x, y) && left.has(n)) { p.push(left.get(n)); left.delete(n); } } out.push(p); }
	return out.sort((a, b) => b.length - a.length);
}
/** The road, both river and road, or river tiles of a level. */
const tilesOf = (M, l, f) => { const out = []; for (let y = 0; y < M.H; y++) for (let x = 0; x < M.W; x++) if (f(M.idx(l, x, y), x, y)) out.push([x, y]); return out; };

/** The stretches of river that keep beside a road on one side, d tiles off. Corner to corner a river that turns round a road's bend after its crossing touches it three times: there one tile more is asked.
 * The road tile a river crosses is no road beside it: the tile before the crossing and the one after it belong to the crossing. */
function besides(M, l, d, run) {
	const R = rivers(M), all = [], on = (x, y) => M.inb(x, y) && M.road[M.idx(l, x, y)] && !R[M.idx(l, x, y)], wet = (x, y) => M.inb(x, y) && R[M.idx(l, x, y)];
	for (const [dx, dy] of d === 1 ? N8 : N4.map(([a, b]) => [2 * a, 2 * b])) {
		const t = tilesOf(M, l, (i, x, y) => R[i] && !M.road[i] && on(x + dx, y + dy) && (d === 1 || !(on(x + dx / 2, y + dy / 2) || wet(x + dx / 2, y + dy / 2))));
		for (const p of pieces(M, t, N8)) if (p.length >= run + (d === 1 && dx && dy ? 1 : 0)) all.push(p);
	}
	const out = [], taken = new Set(); for (const p of all.sort((a, b) => b.length - a.length)) { if (p.some(([x, y]) => taken.has(y * M.W + x))) continue; for (const [x, y] of p) taken.add(y * M.W + x); out.push(p); } return out;
}
const first = p => p.slice().sort((a, b) => a[1] - b[1] || a[0] - b[0])[0];

/** Whether a road end lies at the door of anything a hero visits that stays on the map (MAP-RULES R1: a town, a mine, a gate, a portal or another building). */
const DOOR = /^(town|mine|monolith|gate|bank|dwelling|small building )/;

const FIRST = [
	{ r: 'R1', s: 'S281 S780 S610', say: 'every road ends at a door, not in open ground, at loot, at a river or short of a door',
		check(M, flag) {
			for (const e of roadEnds(M)) {
				if (e.kind === 'gap') continue; if (/^(a stub|a ring|on rock|in the sea)$/.test(e.kind)) { flag(e.l, ...e.at, /^(a stub|a ring)$/.test(e.kind) ? `the road leads nowhere: ${e.to}` : `the road lies ${e.kind}: ${e.to}`); continue; } const doors = e.doors.filter(t => DOOR.test(t.kind + ' ') || DOOR.test(t.kind)), kind = e.stack || e.kind;
				// on a building's own tile or on the tile before its door the road has arrived, whatever else is near (the obelisk beside an ore pit); a door two tiles off is not reached
				if (doors.some(t => t.d === 0) || (kind !== 'short of the door' && doors.some(t => t.d <= 1))) continue;
				if (kind === 'proper' && !doors.length) continue;
				flag(e.l, ...e.at, `the road ends ${kind === 'proper' || (doors.length && kind !== 'short of the door') ? 'short of a door' : kind}${e.touch.length ? ': ' + e.touch[0] : ''}`);
			}
		} },
	{ r: 'R2', s: '10-08 M62', say: 'no gap of 1 to 4 tiles between two roads',
		check(M, flag) { for (const e of roadEnds(M)) if (e.kind === 'gap') flag(e.l, ...e.at, `the road breaks off, the next begins at (${e.gapTo})`); } },
	{ r: 'R3', s: 'M54', say: 'no road steps over a corner alone',
		check(M, flag) { for (let l = 0; l < M.NL; l++) for (const [x, y] of tilesOf(M, l, i => M.road[i])) for (const dx of [1, -1]) if (M.inb(x + dx, y + 1) && M.road[M.idx(l, x + dx, y + 1)] && !M.road[M.idx(l, x + dx, y)] && !M.road[M.idx(l, x, y + 1)]) flag(l, x, y, `only a corner joins the road to (${x + dx},${y + 1})`); } },
	{ r: 'R17', s: 'S053', say: 'no road under a prison',
		check(M, flag) { for (const o of M.objs) if (o.type === 'prison') for (const [x, y] of o.cells) if (M.road[M.idx(o.l, x, y)]) flag(o.l, x, y, 'a prison on the road'); } },
	{ r: 'R19', s: 'S345 S449', say: 'a river crosses a road in one tile and never runs along under it',
		check(M, flag) { const R = rivers(M); for (let l = 0; l < M.NL; l++) for (const p of pieces(M, tilesOf(M, l, i => R[i] && M.road[i]), N4)) if (p.length > 1) flag(l, ...first(p), `${p.length} tiles of river under the road`);
			// one river over one road again and again (the Reviewer's C4: eight times in 16 tiles): three crossings within 16 tiles
			for (let l = 0; l < M.NL; l++) { const cross = pieces(M, tilesOf(M, l, i => R[i] && M.road[i]), N4).map(p => first(p)), wet = pieces(M, tilesOf(M, l, i => R[i]), N8), of = new Map(); wet.forEach((p, k) => { for (const t of p) of.set(String(t), k); }); const taken = new Set(); for (const c of cross) { if (taken.has(String(c))) continue; const near = cross.filter(d => of.get(String(d)) === of.get(String(c)) && cheb(c, d) <= 16 && !taken.has(String(d))); if (near.length < 3) continue; near.forEach(d => taken.add(String(d))); flag(l, ...c, `the river crosses the road ${near.length} times in 16 tiles`); } } } },
	// a crossing is the river's tile before the road and the one after it, two tiles; three in a row beside the road are a run (S449). Two tiles off, five in a row look parallel (the lead, 2026-12-26)
	{ r: 'R20', s: 'S449 S780', say: 'no river runs side by side with a road', RUN: 3, RUN2: 5,
		check(M, flag) { for (let l = 0; l < M.NL; l++) for (const d of [1, 2]) for (const p of besides(M, l, d, d === 1 ? this.RUN : this.RUN2)) flag(l, ...first(p), `${p.length} tiles of river beside the road${d === 2 ? ', at two tiles' : ''}${p.some(([x, y]) => atWheel(M, l, x, y)) ? ', at a wheel' : ''}`); } },
	{ r: 'R21', s: 'S679', say: 'a river ends at a mountain, a lake, the sea, the map\'s edge or a water wheel',
		check(M, flag) { for (const e of riverEnds(M)) if (!e.at) flag(e.l, e.x, e.y, 'the river ends in open ground'); } },
	{ r: 'R22', s: 'S780', say: 'no river ends on a road, beside one or at the end of one',
		check(M, flag) { for (const e of riverEnds(M)) if (e.road && !e.pool) flag(e.l, e.x, e.y, `the river ends ${e.road}`); } },
	{ r: 'R40', s: 'S166 S050', kind: 'share', say: 'every way to dear loot is closed by loot, a blocker or a guard\'s ring',
		check(M, flag) { const c = CHECKS['approach-open'](M); if (c.skipped) return c.skipped; for (const o of c.nums.open.piles) flag(o.l, ...o.at, `${o.type} has an open side`); return { of: c.nums.nPiles }; } },
	// red from 18 percent, as in approach-tiles (the lead, 2026-12-27): the originals hardly guard a dwelling, so their share said nothing
	{ r: 'R41', s: 'M41', kind: 'share', bar: 0.18, say: 'a flying hero meets a guard at every dear pile and every dwelling of level 4 or higher',
		check(M, flag) {
			const f = CHECKS['flyer-open'](M), c = CHECKS['approach-open'](M); if (f.skipped && c.skipped) return f.skipped; if (!c.skipped && !c.nums.levels) return 'the levels of the dwellings are not known here';
			for (const o of f.skipped ? [] : f.nums.open) flag(o.l, ...o.at, `${o.type} has no guard beside it`); for (const o of c.skipped ? [] : c.nums.open.dwellings) flag(o.l, ...o.at, `${o.subtype} can be entered past its guard`);
			return { of: (f.skipped ? 0 : f.nums.n) + (c.skipped ? 0 : c.nums.nDwellings) };
		} },
	// a third: the player's own case, the ring round an artifact a third hidden by a mountain (October 18th)
	{ r: 'R62', s: 'S616 S731', say: 'no pickup is hidden under a building\'s or a piece of scenery\'s picture', HIDDEN: 1 / 3, art: true,
		check(M, flag, { roots }) {
			const s = require('./overlap_scan').scan(M, { min: 1, pickups: true, ...(roots ? { roots } : {}) }), pictured = M.objs.filter(o => o.template && o.template.animation).length, unread = s.missing.reduce((n, m) => n + m[1], 0); if (unread > 0.5 * pictured) return 'the pictures cannot be read here';
			for (const x of s.items) if ((x.cls === 'low' || x.cls === 'high') && x.share >= this.HIDDEN && !/^(monster|randomMonster)/.test(x.by[0])) flag(x.l, ...x.at, `${x.a.split(':')[0]} ${Math.round(100 * x.share)}% under ${x.by[0].split(' (')[0]}`); return { of: s.pickups };
		} },
];

/** The road ends of a map (sight.js), read once. */
function roadEnds(M) { return M.ends || (M.ends = sight.roadEnds(M)); }

/**
 * Every river end: a river tile with one river neighbour or none, four ways. at: what it may end at, the list of S679 (the originals'), within one tile: a mountain, a lake, a wheel, the sea, the edge; road: how it meets a road.
 */
function riverEnds(M) {
	if (M.riverEnds) return M.riverEnds; const R = rivers(M), out = [], source = new Map();
	for (const o of M.objs) { const k = o.type === 'waterWheel' ? 'a wheel' : /mountain|cliff|glacier|volcan/i.test(o.type) && !o.visitable ? 'a mountain' : /lake|pond|waterfall|delta/i.test(o.type) && !o.visitable ? 'a lake' : null; if (!k) continue;
		const m = o.template.mask; m.forEach((row, r) => { for (let j = 0; j < row.length; j++) { if (row[j] === '0' || row[j] === ' ') continue; const x = o.x - (row.length - 1 - j), y = o.y - (m.length - 1 - r); for (const [dx, dy] of [[0, 0], ...N8]) if (M.inb(x + dx, y + dy) && source.get(M.idx(o.l, x + dx, y + dy)) !== 'a wheel') source.set(M.idx(o.l, x + dx, y + dy), k); } }); }
	const road = (l, x, y) => M.inb(x, y) && M.road[M.idx(l, x, y)];
	for (let l = 0; l < M.NL; l++) for (const [x, y] of tilesOf(M, l, i => R[i])) {
		const next = N4.filter(([dx, dy]) => M.inb(x + dx, y + dy) && R[M.idx(l, x + dx, y + dy)]); if (next.length > 1) continue;
		const sea = N8.some(([dx, dy]) => M.inb(x + dx, y + dy) && /^(wa|wt)$/.test(M.terr[M.idx(l, x + dx, y + dy)])), e = { l, x, y, at: x === 0 || y === 0 || x === M.W - 1 || y === M.H - 1 ? 'the edge' : sea ? 'the sea' : source.get(M.idx(l, x, y)) || null, road: null };
		{
			// on a road; at a road straight ahead; or beside the last tile of one; whatever else lies there (the end the player ringed on December 26th has a pond's picture beside it)
			const [dx, dy] = next.length ? [-next[0][0], -next[0][1]] : [0, 0], stop = N8.find(([a, b]) => road(l, x + a, y + b) && N8.filter(([c, d]) => road(l, x + a + c, y + b + d)).length <= 1);
			// ...or the road beside it, not the one it has just crossed (C5); a wheel's river begins in the pool at its door, where the player wants it (S058, C8)
			const beside = N4.some(([a, b]) => road(l, x + a, y + b) && !R[M.idx(l, x + a, y + b)]);
			e.road = road(l, x, y) ? 'on the road' : stop ? 'at the road\'s last tile' : next.length && road(l, x + dx, y + dy) ? 'at the road' : beside ? 'beside the road' : null; e.pool = e.at === 'a wheel';
		}
		out.push(e);
	}
	return (M.riverEnds = out);
}

/** Every rule, in the order of the list; each check gets the river readers too. */
const MORE = require('./rules_more'), RULES = [...FIRST, ...MORE.RULES].sort((a, b) => Number(a.r.slice(1)) - Number(b.r.slice(1)));

module.exports = { RULES, NOT_ASKED: MORE.NOT_ASKED, besides, rivers, riverEnds };
