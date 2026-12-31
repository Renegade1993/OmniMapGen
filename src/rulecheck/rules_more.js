'use strict';
/**
 * rules_more.js - the rest of the map rules that one finished map can answer (S781), after the first ones of rules.js; the same form, the same numbers as roster\MAP-RULES.md. The rules one map cannot answer (many seeds, the eye, a
 * setting the file does not name) stand in NOT_ASKED at the end, each with its reason, so no rule of the list is left out in silence.
 *
 * A number in a rule is the player's where the list says "(his)", else a lane's; it stands beside the rule it belongs to. A rule that needs a setting reads it from the sidecar (lever). check returns { na: why } for a rule that does not
 * concern this map, and a string for one that could not be judged.
 */
const sight = require('./sight');
const { reached } = require('./k1018_more');
const { CHECKS } = require('./playtest_checks');

const N8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]], N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const cheb = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const bare = s => String(s).replace(/^.*:/, ''), name = o => (o.subtype && o.subtype !== 'object' && o.subtype !== o.type ? `${o.type} ${bare(o.subtype)}` : o.type);
const once = (M, k, f) => (k in (M.kept = M.kept || {}) ? M.kept[k] : (M.kept[k] = f()));
const xy = (M, i) => [Math.floor(i / (M.W * M.H)), i % M.W, Math.floor(i / M.W) % M.H];

/** A lever's value on this map: from the options it was made with, else from the settings line, else what it is when nobody touches it. */
function lever(M, key, dflt) {
	const z = M.zones || {}, o = z.options && z.options['bio.' + key]; if (o !== undefined && o !== null && !Number.isNaN(Number(o))) return Number(o);
	const m = [...String(z.settings || '').matchAll(new RegExp(`\\b${key} (-?[0-9.]+)`, 'g'))].pop(); return m ? Number(m[1]) : dflt;
}
const templateOf = M => (M.zones && (M.zones.template || (M.zones.options && (M.zones.options.template || 'Classic')))) || null;
const NO_TEMPLATE = 'the template is not known', NO_SETTINGS = 'the settings are not known';
const isT = (M, re) => re.test(templateOf(M) || '');
const PORTAL = o => o.cls === 'gate' || o.cls === 'monolith';
/** What a hero visits and leaves standing. */
const STANDS = o => o.visitable && !o.pickup && o.cls !== 'monster' && !/^(hero|randomHero|event|boat|heroPlaceholder)$/.test(o.type);
const SCENERY = o => !o.visitable && !o.pickup && o.cls === 'other';
const WET = new Set(['wa', 'wt']), SEA = /reef|kelp|whirlpool|mermaid|iceblock|seaweed|coral|rocks?$|hole|clover|magicclouds|ocean|sea|boat|ship|buoy|flotsam|wreck|water|avlpilr/i;   // avlpilr: HotA's pillars in the sea, whose only template is for water (the generator lays none else there); its other rubble is for land
const wet = (M, l, x, y) => M.inb(x, y) && WET.has(M.terr[M.idx(l, x, y)]);
const road = (M, l, x, y) => M.inb(x, y) && !!M.road[M.idx(l, x, y)];
const roadless = M => once(M, 'roadless', () => { let r = 0, g = 0; for (let i = 0; i < M.road.length; i++) { r += M.road[i]; if (M.ground(i)) g++; } return r < g / 100; });
const rings = M => once(M, 'rings', () => { const r = new Map(); for (const m of M.monsters) for (const [dx, dy] of [[0, 0], ...N8]) { const x = m.at[0] + dx, y = m.at[1] + dy; if (M.inb(x, y)) { const i = M.idx(m.l, x, y); if (!r.has(i)) r.set(i, []); r.get(i).push(m); } } return r; });
const seen = M => once(M, 'seen', () => reached(M));
const starts = M => once(M, 'starts', () => sight.starts(M));
const startTowns = M => once(M, 'startTowns', () => M.objs.filter(o => o.cls === 'town' && starts(M).some(s => s.l === o.l && cheb(s.at, o.at) <= 1)));
const hasZones = M => !!(M.zones && M.zones.zoneOf);
const zoneOf = (M, o) => M.zoneAt(o.l, o.at[0], o.at[1]);
/** The start lands with a player in them, by zone number and level. */
const startLands = M => once(M, 'startLands', () => new Map(starts(M).filter(s => s.zone >= 0).map(s => [`${s.l}|${s.zone}`, s])));
const landKey = (M, l, x, y) => `${l}|${M.zoneAt(l, x, y)}`;
const kindOf = (M, l, id) => (M.zones ? M.zones.typeAt(l, id) : '');
const isStartLand = (M, o) => startLands(M).has(`${o.l}|${zoneOf(M, o)}`) || /start/i.test(kindOf(M, o.l, zoneOf(M, o)));
/** The road pieces of a map: of each road tile the number of its piece. */
const roadPieces = M => once(M, 'roadPieces', () => { const p = new Int32Array(M.road.length).fill(-1); let id = 0; for (let s = 0; s < p.length; s++) { if (!M.road[s] || p[s] >= 0) continue; const q = [s]; p[s] = id; while (q.length) { const [l, x, y] = xy(M, q.pop()); for (const [dx, dy] of N8) if (road(M, l, x + dx, y + dy)) { const n = M.idx(l, x + dx, y + dy); if (p[n] < 0) { p[n] = id; q.push(n); } } } id++; } return p; });
/**
 * The map's stacks from the weakest up (by level, then worth): { m, level, n, worth }. The level and the AI value of a creature from whoever has the game's data, else the core table; a mod's creature with no value
 * known, and a random monster, take the middle value of the core creatures of that level and its usual number. A random monster of no level is taken as level 4.
 */
const stacks = M => once(M, 'stacks', () => {
	const table = require('../biome/creature_values.json'), mid = [0];
	for (let l = 1; l <= 7; l++) { const v = Object.values(table).filter(c => c.level === l && !c.special).sort((a, b) => a.aiValue - b.aiValue); mid[l] = v[v.length >> 1] || mid[l - 1]; }
	return M.monsters.map(m => {
		const id = bare(m.subtype), c = creature(M, id) || {}, t = table[id] || {};
		const level = c.level || t.level || Number((/Level(\d)/.exec(m.type) || [])[1]) || 4, usual = mid[Math.max(1, Math.min(7, level))];
		const n = Number(m.options && m.options.amount) || Math.round(((t.advMin || usual.advMin) + (t.advMax || usual.advMax)) / 2);
		return { m, level, n, worth: n * (c.aiValue || t.aiValue || usual.aiValue) };
	}).sort((a, b) => a.level - b.level || a.worth - b.worth);
});
/** Where a hero walks: every open tile that no building's door stands on (loot walked over), and from each tile beside a gate or a monolith the tiles beside its other end. A one-way entrance leads to the exits of its color. */
const ways = M => once(M, 'ways', () => {
	const doors = new Set(); for (const o of M.objs) if (!o.pickup && o.cls !== 'monster' && o.visitable) for (const [x, y] of o.entr) if (M.inb(x, y)) doors.add(M.idx(o.l, x, y));
	const F = foot(M), hop = new Map(), pairs = [...partners(M)].filter(([a]) => !/OneWay/.test(a.type)), ones = M.objs.filter(o => o.cls === 'monolith' && /OneWay/.test(o.type));
	for (const a of ones) if (/Entrance/.test(a.type)) for (const b of ones) if (/Exit/.test(b.type) && bare(b.subtype) === bare(a.subtype)) pairs.push([a, b]);
	for (const [a, b] of pairs) for (const i of M.approach(a)) hop.set(i, [...(hop.get(i) || []), ...M.approach(b)]);
	return { open: i => F(i) && !doors.has(i), hop };
});
/** The creature a stack or a dwelling is of: { level, faction, doubleWide }, from whoever has the game's data (M.creature: the generator), else the tools' own index. */
function creature(M, id) { if (M.creature) return M.creature(id); const I = sight.index(); return I ? I.creature(bare(id)) : null; }
const stackLevel = (M, m) => { const r = /^randomMonsterLevel(\d)/.exec(m.type); if (r) return Number(r[1]); if (m.type !== 'monster') return null; const c = creature(M, m.subtype); return c ? c.level : null; };
/** Pairs of objects close to each other on one level, by the distance between two tiles they give. */
function pairs(list, tilesOf, most, f) {
	const byL = new Map(); for (const o of list) { if (!byL.has(o.l)) byL.set(o.l, []); byL.get(o.l).push(o); }
	for (const v of byL.values()) for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) { if (cheb(v[i].at, v[j].at) > most + 8) continue; let d = 99; for (const a of tilesOf(v[i])) for (const b of tilesOf(v[j])) d = Math.min(d, cheb(a, b)); if (d <= most) f(v[i], v[j], d); }
}
const tilesAt = o => [o.at], bodies = o => o.cells;
/** Tiles of an object's picture that carry a letter: seen, blocked or entered. */
function pictured(M, o) { const m = o.template.mask || [], out = []; m.forEach((row, r) => { for (let j = 0; j < row.length; j++) if (row[j] !== '0' && row[j] !== ' ') { const x = o.x - (row.length - 1 - j), y = o.y - (m.length - 1 - r); if (M.inb(x, y)) out.push([x, y, row[j]]); } }); return out; }
/** Steps over open ground from some tiles, over stacks and pickups, up to a number of them: Map(tile -> steps). over(i): may a tile be walked. */
function stepsFrom(M, from, most, over) { const d = new Map(), q = []; for (const i of from) if (!d.has(i) && over(i)) { d.set(i, 0); q.push(i); } for (let h = 0; h < q.length; h++) { const i = q[h], n = d.get(i); if (n >= most) continue; const [l, x, y] = xy(M, i); for (const [dx, dy] of N8) if (M.inb(x + dx, y + dy)) { const k = M.idx(l, x + dx, y + dy); if (!d.has(k) && over(k)) { d.set(k, n + 1); q.push(k); } } } return d; }
const openTile = M => i => M.ground(i) && !M.blocked[i];
const foot = M => once(M, 'foot', () => { const s = new Set(); for (const m of M.monsters) s.add(M.idx(m.l, ...m.at)); return i => M.ground(i) && (!M.blocked[i] || s.has(i)); });
/** The pictures lying over each other (overlap_scan.js): { items, unread } or a string when they cannot be read here. */
function overlaps(M, roots) { return once(M, 'overlaps', () => { const s = require('./overlap_scan').scan(M, { min: 1, ...(roots ? { roots } : {}) }), n = M.objs.filter(o => o.template && o.template.animation).length, unread = s.missing.reduce((t, m) => t + m[1], 0); return unread > 0.5 * n ? 'the pictures cannot be read here' : s; }); }
/** The other end of a portal: gates by the nearest on the other level as the game pairs them, two-way monoliths by their kind when there are two. */
const partners = M => once(M, 'partners', () => {
	const out = new Map(), gates = M.objs.filter(o => o.cls === 'gate'), used = new Set();
	for (const g of gates.filter(o => o.l === 0)) { let b = null, bd = 1e9; for (const h of gates) if (h.l === 1 && !used.has(h)) { const d = Math.hypot(g.x - h.x, g.y - h.y); if (d < bd) { bd = d; b = h; } } if (b) { used.add(b); out.set(g, b); out.set(b, g); } }
	const by = new Map(); for (const o of M.objs) if (o.cls === 'monolith') { const k = (/OneWay/.test(o.type) ? 'one' : 'two') + bare(o.subtype); if (!by.has(k)) by.set(k, []); by.get(k).push(o); } for (const v of by.values()) if (v.length === 2) { out.set(v[0], v[1]); out.set(v[1], v[0]); } return out;
});
/** Rooms of a level's ground by its kind: the size of the patch of one ground a tile lies in. */
const patchSize = M => once(M, 'patches', () => { const id = new Int32Array(M.terr.length).fill(-1), size = []; for (let s = 0; s < id.length; s++) { if (id[s] >= 0) continue; const q = [s], t = M.terr[s]; id[s] = size.length; let n = 0; while (q.length) { const i = q.pop(), [l, x, y] = xy(M, i); n++; for (const [dx, dy] of N4) if (M.inb(x + dx, y + dy)) { const k = M.idx(l, x + dx, y + dy); if (id[k] < 0 && M.terr[k] === t) { id[k] = size.length; q.push(k); } } } size.push(n); } return i => size[id[i]]; });

// a road at a door is more than three tiles long: one tile on a gate's own door, under its picture, is none a player sees (December 31st, 2026)
const leads = (M, l, x, y) => { const q = [[x, y]], seen = new Set([`${x},${y}`]); for (let h = 0; h < q.length && q.length < 5; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const u = q[h][0] + a, v = q[h][1] + b; if (M.inb(u, v) && !seen.has(`${u},${v}`) && road(M, l, u, v)) { seen.add(`${u},${v}`); q.push([u, v]); } } return q.length > 3; };
const RULES = [
	// ---- roads
	{ r: 'R136', s: 'S796', say: 'no road runs on through the entrance tile of a small building',
		check(M, flag) { for (const o of M.objs) { if (!STANDS(o) || PORTAL(o) || /^(town|mine)$/.test(o.cls) || PASSED.test(o.type)) continue; for (const [x, y, c] of pictured(M, o)) if (c === 'A' && road(M, o.l, x, y)) { const n = N4.filter(([a, b]) => road(M, o.l, x + a, y + b)).length; if (n > 1) flag(o.l, x, y, `the road runs on through ${name(o)}`); } } } },
	{ r: 'R4', s: 'S174 S053', say: 'no road runs under a town, a mine or another building, or under scenery',
		check(M, flag) { for (const o of M.objs) { if (o.pickup || o.cls === 'monster' || PORTAL(o)) continue; const door = o.visitable ? new Set(o.entr.map(String)) : new Set(), on = o.cells.filter(c => !door.has(String(c)) && road(M, o.l, ...c)); if (on.length) flag(o.l, ...on[0], `road under ${name(o)}${on.length > 1 ? `, ${on.length} tiles` : ''}`); } } },
	{ r: 'R5', s: 'S477 S053', say: 'no road lies under a portal\'s or a gate\'s picture',
		check(M, flag) { for (const o of M.objs) if (PORTAL(o)) { const door = new Set(o.entr.map(String)), on = pictured(M, o).filter(([x, y]) => !door.has(`${x},${y}`) && road(M, o.l, x, y)); if (on.length) flag(o.l, on[0][0], on[0][1], `road under the picture of ${name(o)}`); } } },
	{ r: 'R6', s: 'S046', say: 'a portal with a road leads to a portal with a road',
		check(M, flag) { const on = o => o.entr.some(([x, y]) => road(M, o.l, x, y) && leads(M, o.l, x, y)); if (roadless(M)) return { na: 'no roads' }; for (const [a, b] of partners(M)) if (!on(a) && on(b)) flag(a.l, ...a.at, `${name(a)} has no road, its other end at L${b.l} (${b.at}) has one`); } },
	{ r: 'R8', s: 'S053 S274', say: 'no closed ring of road goes round nothing, or round one object alone',
		check(M, flag) {
			for (let l = 0; l < M.NL; l++) { const id = new Int32Array(M.W * M.H).fill(-1); let k = 0; for (let s = 0; s < id.length; s++) { if (id[s] >= 0 || M.road[l * M.W * M.H + s]) continue; const q = [s], t = []; id[s] = k; let edge = false; while (q.length) { const c = q.pop(), x = c % M.W, y = (c / M.W) | 0; t.push(c); if (!x || !y || x === M.W - 1 || y === M.H - 1) edge = true; for (const [dx, dy] of N4) if (M.inb(x + dx, y + dy)) { const n = c + dy * M.W + dx; if (id[n] < 0 && !M.road[l * M.W * M.H + n]) { id[n] = k; q.push(n); } } }
				if (!edge) { const T = new Set(t), n = M.objs.filter(o => o.l === l && o.visitable && o.cls !== 'monster' && o.cells.some(([x, y]) => T.has(y * M.W + x))).length; if (n < 2 && t.length > 1) flag(l, s % M.W, (s / M.W) | 0, `a ring of road round ${n ? 'one object' : 'nothing'}, ${t.length} tiles inside`); } k++; } }
		} },
	{ r: 'R9', s: '10-03', say: 'no two roads run side by side for long', RUN: 12,
		check(M, flag) {
			for (let l = 0; l < M.NL; l++) for (const [ax, ay, px, py] of [[1, 0, 0, 1], [0, 1, 1, 0]]) for (const d of [2, 3, 4]) { const A = ax ? M.W : M.H, B = ax ? M.H : M.W; for (let b = 0; b + d < B; b++) { let run = 0; for (let a = 0; a <= A; a++) { const x = ax * a + px * b, y = ay * a + py * b; let on = a < A && road(M, l, x, y) && road(M, l, x + px * d, y + py * d); for (let k = 1; on && k < d; k++) if (road(M, l, x + px * k, y + py * k)) on = false; if (on) { run++; continue; } if (run >= this.RUN) flag(l, x - ax * run, y - ay * run, `${run} tiles of two roads side by side, ${d} apart`); run = 0; } } }
		} },
	{ r: 'R10', s: 'S428 S430', say: 'no road runs dead straight for more than 18 tiles', MOST: 18,
		check(M, flag) { for (let l = 0; l < M.NL; l++) for (const [ax, ay] of [[1, 0], [0, 1]]) for (let b = 0; b < (ax ? M.H : M.W); b++) { let run = 0; for (let a = 0; a <= (ax ? M.W : M.H); a++) { const x = ax ? a : b, y = ax ? b : a; if (road(M, l, x, y)) { run++; continue; } if (run > this.MOST) flag(l, x - ax * run, y - ay * run, `${run} tiles dead straight`); run = 0; } } } },
	{ r: 'R13', s: 'S610 S654', say: 'a road that passes a gold mine within 4 steps runs to its door', NEAR: 4,
		check(M, flag) { const P = foot(M); for (const o of M.objs) if (o.cls === 'mine' && /gold/i.test(o.subtype)) { if (o.entr.some(([x, y]) => road(M, o.l, x, y)) || M.approach(o).some(i => M.road[i])) continue; const d = stepsFrom(M, M.approach(o), this.NEAR - 1, P); for (const [i, n] of d) if (M.road[i]) { flag(o.l, ...o.at, `a road passes the gold mine ${n + 1} steps from its door`); break; } } } },
	// the lead's ruling of December 27th, open to the player's correction (S294, S295, 10-06, S226, S811): a start's town always, but where its way out is a portal; any town a road comes near; any other town where the road plan is ours. On a
	// planned map, which has the roads of the original it follows, such a town is named, and red above that original's own share (or all the originals' where the plan names none)
	{ r: 'R14', s: '09-30 10-06 S294 S295', say: 'every town has a road at its gate', NEAR: 3,
		check(M, flag) {
			if (roadless(M)) return { na: 'no roads' }; const P = foot(M), T = M.objs.filter(o => o.cls === 'town'), loose = [];
			for (const o of T) {
				const [x, y] = o.entr[0]; if (road(M, o.l, x, y) || road(M, o.l, x, y + 1)) continue; const start = startTowns(M).includes(o), d = stepsFrom(M, M.approach(o), this.NEAR - 1, P), i = [...d.keys()].find(k => M.road[k]);
				if (start && !byPortal(M, o)) flag(o.l, x, y, 'a start\'s town with no road at its gate'); else if (i !== undefined) flag(o.l, x, y, `a road stops ${d.get(i) + 1} steps from this town's gate`); else if (start) flag(o.l, x, y, 'a start\'s town with no road, its way out is a portal', true); else loose.push([o.l, x, y]);
			}
			const plan = M.zones && M.zones.plan, S = require('./bars.json').R14, own = plan ? (S.originals[plan.of] !== undefined ? S.originals[plan.of] : S.all) : 0, over = loose.length > own * T.length;
			for (const c of loose) flag(...c, plan ? `a town with no road, ${loose.length} of ${T.length} here, ${(100 * own).toFixed(0)} percent on ${S.originals[plan.of] !== undefined ? 'its original' : 'the originals'}` : 'a town with no road at its gate', !over); return { of: T.length };
		} },
	{ r: 'R15', s: 'S277 S294 S295', say: 'every start has a way out of its land, by road, on foot or through a portal',
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; const P = foot(M); for (const o of startTowns(M)) { const z = zoneOf(M, o), d = stepsFrom(M, M.approach(o), 1e9, P), ends = new Set(M.objs.filter(PORTAL).flatMap(p => M.approach(p))); let out = false; for (const i of d.keys()) { const [l, x, y] = xy(M, i); if (ends.has(i) || (M.zoneAt(l, x, y) >= 0 && M.zoneAt(l, x, y) !== z) || N4.some(([a, b]) => wet(M, l, x + a, y + b))) { out = true; break; } } if (!out) flag(o.l, ...o.at, 'the start has no way out of its land'); } } },
	{ r: 'R16', s: 'S064', say: 'with roads off there is no road tile',
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; if (lever(M, 'roadNetwork', 1) !== 0) return { na: 'roads are on' }; const i = M.road.findIndex(Boolean); if (i >= 0) flag(...xy(M, i), 'a road, with roads off'); } },
	// ---- rivers and water
	{ r: 'R23', s: '10-07', say: 'no river runs through an object a hero visits or picks up',
		check(M, flag, { rivers }) { const R = rivers(M); for (const o of M.objs) { if (!(o.visitable || o.pickup) || o.cls === 'monster' || /^(waterWheel|event)$/.test(o.type)) continue; const c = o.cells.find(([x, y]) => R[M.idx(o.l, x, y)]); if (c) flag(o.l, ...c, `river under ${name(o)}`); } } },
	{ r: 'R24', s: 'S058 S614', say: 'a water wheel stands on a river',
		check(M, flag, { rivers }) { const R = rivers(M); for (const o of M.objs) { if (o.type !== 'waterWheel') continue; const low = Math.max(...o.cells.map(c => c[1])), pool = o.cells.filter(c => c[1] === low); if (!pool.some(([x, y]) => [[0, 0], ...N4].some(([a, b]) => M.inb(x + a, y + b) && R[M.idx(o.l, x + a, y + b)]))) flag(o.l, ...o.at, 'no river at the wheel'); } } },
	{ r: 'R25', s: 'S060', say: 'a river meets the sea in a delta',
		check(M, flag, { riverEnds }) { const D = new Set(); for (const o of M.objs) if (o.type === 'riverDelta' || /delta/i.test(o.subtype)) for (const [x, y] of pictured(M, o)) for (const [a, b] of [[0, 0], ...N8]) if (M.inb(x + a, y + b)) D.add(M.idx(o.l, x + a, y + b)); for (const e of riverEnds(M)) if (e.at === 'the sea' && !D.has(M.idx(e.l, e.x, e.y))) flag(e.l, e.x, e.y, 'the river meets the sea with no delta'); } },
	{ r: 'R26', s: '10-05', say: 'the share of water is the one set, within 3 points', OFF: 0.03,
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; const want = lever(M, 'waterCoverage', NaN), on = lever(M, 'waterContent', 0); if (!(want > 0) || !on || !M.zones || !M.zones.options || M.zones.options['bio.waterCoverage'] === undefined) return { na: 'no amount set' }; let w = 0; const n = M.W * M.H; for (let i = 0; i < n; i++) if (WET.has(M.terr[i])) w++; if (Math.abs(w / n - want) > this.OFF) flag(0, 0, 0, `${(100 * w / n).toFixed(0)} percent water, ${(100 * want).toFixed(0)} set`); } },
	{ r: 'R28', s: 'S192', say: 'no scenery of the land stands in the water',
		check(M, flag) { for (const o of M.objs) if (SCENERY(o) && o.cells.length && !SEA.test(o.type) && !SEA.test(o.subtype + ' ' + o.template.animation) && o.cells.every(([x, y]) => wet(M, o.l, x, y))) flag(o.l, ...o.cells[0], `${name(o)} in the water`); for (const o of M.objs) if (/waterfall/i.test(o.type + o.subtype) && o.cells.some(([x, y]) => wet(M, o.l, x, y))) flag(o.l, ...o.at, 'a waterfall in the water'); } },
	{ r: 'R29', s: 'S060', say: 'no kelp or reef stands on the shore or on land',
		check(M, flag) { for (const o of M.objs) if (/^(reef|kelp)/i.test(o.type)) { const c = pictured(M, o).find(([x, y]) => !wet(M, o.l, x, y)); if (c) flag(o.l, c[0], c[1], `${name(o)} over the shore`); } } },
	{ r: 'R30', s: 'S193', say: 'no two water buildings of one kind stand side by side', NEAR: 2,
		check(M, flag) { const L = M.objs.filter(o => STANDS(o) && wet(M, o.l, ...o.at)); pairs(L, bodies, this.NEAR, (a, b) => { if (name(a) === name(b)) flag(a.l, ...a.at, `${name(a)} beside another at (${b.at})`); }); } },
	{ r: 'R31', s: 'S062', say: 'no guard stands in the water',
		check(M, flag) { for (const m of M.monsters) if (wet(M, m.l, ...m.at)) flag(m.l, ...m.at, `${name(m)} in the water`); } },
	{ r: 'R37', s: '10-06', say: 'no dead straight inlet 10 tiles long and up to 3 wide', LONG: 10,
		check(M, flag) { const c = CHECKS['coast-slots'](M); if (c.skipped) return { na: c.skipped }; for (const s of c.nums.slots) if (s.len >= this.LONG) flag(s.l, s.x, s.y, `an inlet ${s.w} wide and ${s.len} long, dead straight`); } },
	{ r: 'R38', s: '10-10', say: 'every land of the template keeps ground to walk on', LEAST: 9,
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; for (const [k, z] of landTiles(M)) { if (/water/i.test(kindOf(M, z.l, Number(k.split('|')[1])))) continue; if (z.walk < this.LEAST) flag(z.l, ...z.at, `a land of ${z.all} tiles with ${z.walk} to walk on`); } } },
	{ r: 'R39', s: '09-29', say: 'a start on an island has a boat or a harbor it can walk to',
		check(M, flag) {
			const T = startTowns(M); if (T.length < 2) return { na: 'fewer than two starts' }; const P = foot(M), ends = M.objs.filter(PORTAL), app = new Map(); for (const p of ends) for (const i of M.approach(p)) app.set(i, p);
			for (const o of T) { const d = stepsFrom(M, M.approach(o), 1e9, P); if ([...d.keys()].some(i => app.has(i)) || T.some(t => t !== o && M.approach(t).some(i => d.has(i)))) continue; if (!M.objs.some(b => /^(boat|shipyard)$/.test(b.type) && (b.type === 'boat' ? N8.some(([a, c]) => M.inb(b.at[0] + a, b.at[1] + c) && d.has(M.idx(b.l, b.at[0] + a, b.at[1] + c))) : M.approach(b).some(i => d.has(i))))) flag(o.l, ...o.at, 'the start is on an island with no boat and no harbor'); }
		} },
	// ---- guards
	{ r: 'R42', s: 'S110', say: 'a gold mine has one stack, not two',
		check(M, flag) { const R = rings(M); for (const o of M.objs) if (o.cls === 'mine' && /gold/i.test(o.subtype)) { const g = new Set(M.approach(o).filter(openTile(M)).flatMap(i => R.get(i) || [])); if (g.size > 1) flag(o.l, ...o.at, `${g.size} stacks at one gold mine`); } } },
	{ r: 'R43', s: '10-08', say: 'every free way into a gold mine is guarded',
		check(M, flag) { if (lever(M, 'guardMines', 1) === 0 || lever(M, 'guardDensity', 1) === 0) return { na: 'guards on mines are off' }; const R = rings(M); for (const o of M.objs) if (o.cls === 'mine' && /gold/i.test(o.subtype) && M.approach(o).filter(openTile(M)).some(i => !R.has(i))) flag(o.l, ...o.at, 'the gold mine can be entered past its guard'); } },
	{ r: 'R44', s: 'S050', say: 'no stack stands next to another',
		check(M, flag) { pairs(M.monsters, tilesAt, 1, (a, b) => flag(a.l, ...a.at, `${name(a)} next to ${name(b)}`)); } },
	// red where nothing lies within two tiles of the stack and no way is shut by it; what the measure of free-standing calls idle beside loot or a building is named (the Reviewer: 228 of 261 have something right beside them)
	{ r: 'R46', s: '09-30 10-08 10-18', say: 'no stack stands in the open, guarding nothing', NEAR: 2,
		check(M, flag) {
			if (lever(M, 'guardShare', 1) < 1 || lever(M, 'guardTreasure', 1) === 0) return { na: 'roaming monsters are asked for' }; const c = CHECKS['free-standing'](M, 1); if (c.skipped) return { na: c.skipped }; const by = new Set(); for (const o of M.objs) if ((o.visitable && o.cls !== 'monster') || o.pickup) for (const [x, y] of o.cells) by.add(M.idx(o.l, x, y));
			const near = m => { for (let b = -this.NEAR; b <= this.NEAR; b++) for (let a = -this.NEAR; a <= this.NEAR; a++) if (M.inb(m.at[0] + a, m.at[1] + b) && by.has(M.idx(m.l, m.at[0] + a, m.at[1] + b))) return true; return false; };
			for (const m of c.nums.stacks) { const soft = near(m) || shutsWay(M, m); flag(m.l, ...m.at, soft ? `${name(m)} closes nothing` : `${name(m)} in the open, nothing near it`, soft); } return { of: c.nums.n };
		} },
	{ r: 'R47', s: '10-18', say: 'no guard stands where no hero can come',
		check(M, flag) { const S = seen(M); for (const m of M.monsters) if (![[0, 0], ...N8].some(([a, b]) => M.inb(m.at[0] + a, m.at[1] + b) && S[M.idx(m.l, m.at[0] + a, m.at[1] + b)])) flag(m.l, ...m.at, `${name(m)} walled in`); } },
	{ r: 'R48', s: '10-05 10-23 10-24', say: 'guards at portals: On, one at every end; Off, none',
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; const g = lever(M, 'guardPortals', 2); if (g === 2) return { na: 'the template\'s own' }; const R = rings(M); for (const o of M.objs) if (PORTAL(o)) { const at = M.approach(o).filter(openTile(M)), n = M.monsters.some(m => m.l === o.l && M.approach(o).includes(M.idx(m.l, ...m.at))); if (g === 1 && at.some(i => !R.has(i))) flag(o.l, ...o.at, `${name(o)} has no guard, with guards on`); if (g === 0 && n) flag(o.l, ...o.at, `a guard before ${name(o)}, with guards off`); } } },
	{ r: 'R50', s: 'S578 S586', say: 'no creature two tiles wide stands in a way one tile wide',
		check(M, flag) { let known = false; for (const m of M.monsters) { if (m.type !== 'monster') continue; const c = creature(M, m.subtype); if (!c) continue; known = true; if (c.doubleWide && narrow(M, m)) flag(m.l, ...m.at, `${name(m)} in a way one tile wide`); } if (!known && M.monsters.some(m => m.type === 'monster')) return 'the creatures are not known here'; } },
	{ r: 'R52', s: 'S253 S432', say: 'no Pandora\'s box worth 20,000 or more in a start\'s land', WORTH: 20000,
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; for (const o of M.objs) if (o.type === 'pandoraBox' && isStartLand(M, o)) { const w = boxWorth(o); if (w >= this.WORTH) flag(o.l, ...o.at, `a box of ${w} in a start's land`); } } },
	{ r: 'R53', s: '10-04 10-22', art: true, say: 'no creature\'s picture covers a pickup', HIDDEN: 1 / 3,
		check(M, flag, { roots }) { const s = overlaps(M, roots); if (typeof s === 'string') return s; for (const x of s.items) if (/^(low|high)$/.test(x.cls) && x.share >= this.HIDDEN && /^(monster|randomMonster)/.test(x.by[0])) flag(x.l, ...x.at, `${x.a.split(':')[0]} ${Math.round(100 * x.share)}% under ${x.by[0].split(' (')[0]}`); return { of: s.pickups }; } },
	{ r: 'R54', s: '10-14', art: true, say: 'no creature stands behind scenery', HIDDEN: 1 / 2,
		check(M, flag, { roots }) { const s = overlaps(M, roots); if (typeof s === 'string') return s; for (const x of s.items) if (x.cls === 'monster' && x.share >= this.HIDDEN && sceneryKinds(M).has(x.by[0].split(' (')[0])) flag(x.l, ...x.at, `${x.a.split(':').pop()} ${Math.round(100 * x.share)}% behind ${x.by[0].split(' (')[0]}`); } },
	// guarded: a stack stands beside it, or every way in is closed by loot, a blocker or a guard's ring, the stack at the way in of its pile (the lead, 2026-12-28: a prison walled in behind loot three tiles from its stack)
	{ r: 'R55', s: '10-07', say: 'no prison of 90,000 experience in a start\'s land, and each such prison has a guard', HIGH: 90000,
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; for (const o of M.objs) if (o.type === 'prison' && (o.options.experience || 0) >= this.HIGH && o.options.experience < 1e9) { if (isStartLand(M, o)) flag(o.l, ...o.at, `a prison of ${o.options.experience} in a start's land`); else if (!M.monsters.some(m => m.l === o.l && cheb(m.at, o.at) <= 1) && !behindGuard(M, o)) flag(o.l, ...o.at, `a prison of ${o.options.experience} with no guard`); } } },
	{ r: 'R56', s: '09-30 10-04', say: 'no two prisons within 8 tiles of each other', NEAR: 7,
		check(M, flag) { pairs(M.objs.filter(o => o.type === 'prison'), tilesAt, this.NEAR, (a, b, d) => flag(a.l, ...a.at, `a prison ${d} tiles from another at (${b.at})`)); } },
	{ r: 'R57', s: '10-14', say: 'each start walks to a sawmill and an ore pit of its own past no stack of level 5 or more', LEVEL: 5,
		check(M, flag) {
			if (!hasZones(M)) return 'the lands are not known'; if (M.monsters.length && M.monsters.every(m => stackLevel(M, m) === null)) return 'the creatures are not known here'; const shut = new Set(); for (const m of M.monsters) if (stackLevel(M, m) >= this.LEVEL) for (const [a, b] of [[0, 0], ...N8]) if (M.inb(m.at[0] + a, m.at[1] + b)) shut.add(M.idx(m.l, m.at[0] + a, m.at[1] + b)); const P = foot(M);
			for (const o of startTowns(M)) { const z = zoneOf(M, o), d = stepsFrom(M, M.approach(o), 1e9, i => P(i) && !shut.has(i)); for (const kind of ['sawmill', 'orePit']) { const all = M.objs.filter(q => q.cls === 'mine' && bare(q.subtype) === kind), mine = all.filter(q => q.l === o.l && zoneOf(M, q) === z), own = mine.length ? mine : all.filter(q => !startLands(M).has(`${q.l}|${zoneOf(M, q)}`)); if (!own.length) flag(o.l, ...o.at, `no ${kind} for this start`); else if (!own.some(q => M.approach(q).some(i => d.has(i)))) flag(o.l, ...own[0].at, `the start's ${kind} is behind a stack of level 5 or more`); } }
		} },
	// ---- loot and reach
	{ r: 'R59', s: '10-05', say: 'every land of 50 tiles has one thing to visit to every 100', SIZE: 50, PER: 100,
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; const n = new Map(); for (const o of M.objs) if (o.visitable || o.pickup || o.cls === 'monster') { const k = `${o.l}|${zoneOf(M, o)}`; n.set(k, (n.get(k) || 0) + 1); } for (const [k, z] of landTiles(M)) if (z.walk >= this.SIZE && (n.get(k) || 0) * this.PER < z.walk) flag(z.l, ...z.at, `a land of ${z.walk} open tiles with ${n.get(k) || 0} things in it`); } },
	{ r: 'R63', s: 'S617 S431 S631', say: 'a hero can come to every pickup, building, mine, dwelling and prison',
		check(M, flag) { const S = seen(M); for (const o of M.objs) { if (!o.visitable || o.cls === 'monster' || /^(event|hero|randomHero|boat)$/.test(o.type) || (M.blocked[M.idx(o.l, ...o.at)] && wet(M, o.l, ...o.at))) continue; if (!(o.pickup ? o.entr.some(([x, y]) => S[M.idx(o.l, x, y)]) : M.approach(o).some(i => S[i]))) flag(o.l, ...o.at, `no way to ${name(o)}`); } } },
	{ r: 'R64', s: 'S194 10-04', say: 'no piece of 40 open tiles is out of reach', LEAST: 40,
		check(M, flag) { const S = seen(M), P = openTile(M), done = new Uint8Array(M.terr.length); for (let s = 0; s < done.length; s++) { if (done[s] || S[s] || !P(s)) continue; const q = [s]; let n = 0; done[s] = 1; while (q.length) { const [l, x, y] = xy(M, q.pop()); n++; for (const [a, b] of N8) if (M.inb(x + a, y + b)) { const k = M.idx(l, x + a, y + b); if (!done[k] && !S[k] && P(k)) { done[k] = 1; q.push(k); } } } if (n >= this.LEAST) flag(...xy(M, s), `${n} open tiles no hero comes to`); } } },
	{ r: 'R65', s: '10-08', say: 'nothing a hero visits crosses the top or the left edge of the map',
		check(M, flag) { for (const o of M.objs) { const m = o.template.mask || []; if (!STANDS(o) || !m.length) continue; if (o.y - (m.length - 1) < 0 || o.x - (Math.max(...m.map(r => r.length)) - 1) < 0) flag(o.l, ...o.at, `${name(o)} over the edge`); } } },
	// ---- mines, dwellings, towns
	// red up to the four tiles between the two labs of the player's report (doors (95,130) and (91,133)); named up to the lanes' nine
	{ r: 'R66', s: 'S433', say: 'no two mines of one kind right next to each other', RED: 4, NEAR: 8,
		check(M, flag) { pairs(M.objs.filter(o => o.cls === 'mine'), tilesAt, this.NEAR, (a, b, d) => { if (name(a) === name(b)) flag(a.l, ...a.at, `${name(a)} ${d} tiles from another at (${b.at})`, d > this.RED); }); } },
	{ r: 'R67', s: 'S340', say: 'a Classic map keeps a few gold mines: 3 from 108 on, 2 below',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /^Classic$/)) return { na: 'Classic only' }; const n = M.objs.filter(o => o.cls === 'mine' && /gold/i.test(o.subtype)).length, want = M.W >= 108 ? 3 : 2; if (n < want) flag(0, 0, 0, `${n} gold mines, ${want} wanted`); } },
	{ r: 'R68', s: 'S059', say: 'a mine\'s picture belongs to the ground it stands on',
		check(M, flag) { for (const b of artFaults(M)) if (b.o.cls === 'mine') flag(b.o.l, ...b.o.at, `${name(b.o)} made for ${b.allowed.slice(0, 3).join(', ')} on ${b.terrain}`); } },
	// red from 20 percent, as in dwelling-front-guard: the player's "usually", by VCMI's rule (the lead, 2026-12-27)
	{ r: 'R69', s: 'S055', kind: 'share', bar: 0.20, say: 'every dwelling of level 4 or more has a guard on its front',
		check(M, flag) { if (lever(M, 'guardDwellings', 1) === 0) return { na: 'guards on dwellings are off' }; const c = CHECKS['approach-open'](M); if (c.skipped) return { na: c.skipped }; if (!c.nums.levels) return 'the levels of the dwellings are not known here'; for (const o of c.nums.open.dwellings) flag(o.l, ...o.at, `${bare(o.subtype)} can be entered past its guard`); return { of: c.nums.nDwellings }; } },
	{ r: 'R70', s: '10-08', say: 'in a start\'s land every dwelling is of the start town\'s kind',
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; let known = false, any = false; for (const t of startTowns(M)) { const f = bare(t.subtype); if (t.type !== 'town') continue; for (const o of M.objs) if (o.cls === 'dwelling' && o.l === t.l && zoneOf(M, o) === zoneOf(M, t)) { any = true; const w = dwellingOf(M, o); if (!w || !w.faction) continue; known = true; if (bare(w.faction) !== f && bare(w.faction) !== 'neutral') flag(o.l, ...o.at, `${bare(o.subtype)} (${bare(w.faction)}) in a ${f} start's land`); } } if (any && !known) return 'the dwellings are not known here'; } },
	{ r: 'R72', s: '10-01 10-03', say: 'a Coldshadow map has at least one neutral dragon dwelling',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /coldshadow/i)) return { na: 'Coldshadow only' }; if (!sight.census(M).some(d => d.dragon)) flag(0, 0, 0, 'no neutral dragon dwelling'); } },
	{ r: 'R73', s: '10-06', say: 'on a one-level Coldshadow map with water the dragon dwellings stand in the middle', FAR: 0.30,
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /coldshadow/i)) return { na: 'Coldshadow only' }; const c = CHECKS['dragons-middle'](M); if (c.skipped) return { na: c.skipped }; for (const d of sight.census(M).filter(q => q.dragon)) if (Math.hypot(d.o.at[0] - (M.W - 1) / 2, d.o.at[1] - (M.H - 1) / 2) > this.FAR * Math.min(M.W, M.H)) flag(d.o.l, ...d.o.at, `${bare(d.o.subtype)} far from the middle`); } },
	{ r: 'R76', s: '10-05 10-06', say: 'each start\'s land has as many towns as the others',
		check(M, flag) { const c = townsOfStarts(M); if (typeof c === 'string') return c; if (c.length < 2) return { na: 'fewer than two starts' }; const most = Math.max(...c.map(s => s.n)); for (const s of c) if (s.n < most) flag(s.l, ...s.at, `${s.colour}'s land has ${s.n} town${s.n === 1 ? '' : 's'}, another's ${most}`); } },
	{ r: 'R77', s: '10-08', kind: 'share', say: 'no two towns stand within 15 steps of each other', STEPS: 15,
		check(M, flag) { if (isT(M, /coldshadow/i) && M.W <= 72) return { na: 'S749 keeps Coldshadow\'s two towns side by side' }; const T = M.objs.filter(o => o.cls === 'town'), P = foot(M); let of = 0; for (let i = 0; i < T.length; i++) { of++; const d = stepsFrom(M, M.approach(T[i]), this.STEPS - 1, P); for (let j = i + 1; j < T.length; j++) if (M.approach(T[j]).some(k => d.has(k))) flag(T[i].l, ...T[i].at, `a town ${Math.min(...M.approach(T[j]).filter(k => d.has(k)).map(k => d.get(k))) + 1} steps from the one at (${T[j].at})`); } return { of }; } },
	{ r: 'R137', s: '10-08', say: 'never two starts within 15 steps of each other', STEPS: 15,
		check(M, flag) { const T = startTowns(M), P = foot(M); if (T.length < 2) return { na: 'fewer than two starts' }; T.forEach((a, i) => { const d = stepsFrom(M, M.approach(a), this.STEPS - 1, P); for (const b of T.slice(i + 1)) if (M.approach(b).some(k => d.has(k))) flag(a.l, ...a.at, `a start ${Math.min(...M.approach(b).filter(k => d.has(k)).map(k => d.get(k))) + 1} steps from the one at (${b.at})`); }); } },
	{ r: 'R78', s: 'S749', say: 'on Coldshadow every start has two towns',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /coldshadow/i)) return { na: 'Coldshadow only' }; const c = townsOfStarts(M); if (typeof c === 'string') return c; for (const s of c) if (s.n < 2) flag(s.l, ...s.at, `${s.colour} has ${s.n} town`); } },
	{ r: 'R79', s: 'S061', say: 'on Jebus Cross every start has three towns',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /^jebus cross/i)) return { na: 'Jebus Cross only' }; const c = townsOfStarts(M); if (typeof c === 'string') return c; for (const s of c) if (s.n !== 3) flag(s.l, ...s.at, `${s.colour} has ${s.n} town${s.n === 1 ? '' : 's'}`); } },
	{ r: 'R80', s: 'S037 S557', say: 'a start\'s land that no player takes has a neutral town',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (isT(M, /^Classic$/) || !hasZones(M)) return hasZones(M) ? { na: 'templates only' } : 'the lands are not known'; const own = startLands(M); for (const [k, z] of landTiles(M)) { const id = Number(k.split('|')[1]); if (!/start/i.test(kindOf(M, z.l, id)) || own.has(k)) continue; if (!M.objs.some(o => o.cls === 'town' && o.l === z.l && zoneOf(M, o) === id)) flag(z.l, ...z.at, 'a free start\'s land with no town'); } } },
	{ r: 'R82', s: 'S746', say: 'no town stands on a small patch of ground of its own', LEAST: 40,
		check(M, flag) { const P = patchSize(M); for (const o of M.objs) if (o.cls === 'town') { const n = P(M.idx(o.l, ...o.at)); if (n < this.LEAST) flag(o.l, ...o.at, `a town on a patch of ${n} tiles`); } } },
	{ r: 'R83', s: 'S743', art: true, say: 'no loot, stack or building lies behind a town\'s picture', HIDDEN: 1 / 4,
		check(M, flag, { roots }) { const s = overlaps(M, roots); if (typeof s === 'string') return s; for (const x of s.items) { const t = x.by.find(b => /^(town|randomTown):/.test(b)); if (!t || /^(town|randomTown|event|hero|randomHero):/.test(x.a)) continue; const h = Number(/(\d+)px/.exec(t)[1]) / (x.pixels / x.share); if (h >= this.HIDDEN) flag(x.l, ...x.at, `${x.a.split(':')[0]} ${Math.round(100 * h)}% behind the town at ${/\([^)]*\)/.exec(t)[0]}`); } } },
	// ---- starts
	{ r: 'R84', s: 'S634 S638 S639', say: 'every start has a way to the middle that enters no other start\'s land',
		check(M, flag) {
			if (!hasZones(M)) return 'the lands are not known'; const own = startLands(M); if (own.size < 2) return { na: 'fewer than two starts' }; const P = foot(M), hop = new Map(); for (const [a, b] of partners(M)) for (const i of M.approach(a)) hop.set(i, [...(hop.get(i) || []), ...M.approach(b)]);
			const mid = middleLand(M, own); if (!mid) return { na: 'no land but the starts\'' };
			for (const t of startTowns(M)) { const k0 = landKey(M, t.l, ...t.at), ok = i => { const [l, x, y] = xy(M, i), k = landKey(M, l, x, y); return (P(i) || WET.has(M.terr[i])) && (k === k0 || !own.has(k)); }, S = new Set(), q = []; const go = i => { if (!S.has(i) && ok(i)) { S.add(i); q.push(i); } }; let hit = false; M.approach(t).forEach(go);
				while (q.length && !hit) { const i = q.pop(), [l, x, y] = xy(M, i); if (landKey(M, l, x, y) === mid) hit = true; for (const [a, b] of N8) if (M.inb(x + a, y + b)) go(M.idx(l, x + a, y + b)); for (const j of hop.get(i) || []) go(j); } if (!hit) flag(t.l, ...t.at, 'the start comes to the middle through another start\'s land, or not at all'); }
		} },
	{ r: 'R93', s: '10-03', say: 'no start lies underground on a template that puts none there',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (isT(M, /^Classic$|coldshadow/i)) return { na: 'Classic and Coldshadow may' }; if (M.NL < 2) return { na: 'one level' }; if ([0, 1, 2, 3].includes(lever(M, 'undergroundStarts', 4)) || lever(M, 'mirrorLevels', 0) || !templateOf(M)) return { na: 'the starting levels are set' }; for (const s of starts(M)) if (s.l > 0) flag(s.l, ...s.at, `${s.colour} starts underground`); } },
	{ r: 'R94', s: '10-01', say: 'each player has a land of their own to start in',
		check(M, flag) { if (!hasZones(M)) return 'the lands are not known'; const S = starts(M), by = new Map(); for (const s of S) { const k = `${s.l}|${s.zone}`; if (by.has(k)) flag(s.l, ...s.at, `${s.colour} shares ${by.get(k)}'s land`); else by.set(k, s.colour); } } },
	{ r: 'R95', s: '10-03 10-10', say: 'each start walks 50 tiles without a fight, 8 on a map of 48 or less',
		check(M, flag) { const want = M.W > 48 ? 50 : 8; for (const s of starts(M)) { const n = [...M.closure(s.regions)].reduce((t, r) => t + M.regions[r].tiles, 0); if (n < want) flag(s.l, ...s.at, `${s.colour} walks ${n} tiles before the first fight`); } } },
	// ---- templates
	{ r: 'R104', s: 'S340', say: 'a Classic map has nothing of the other templates: no golem factory, no neutral dragon dwelling in numbers', MOST: 2,
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (!isT(M, /^Classic$/)) return { na: 'Classic only' }; const g = M.objs.filter(o => o.cls === 'dwelling' && /golem/i.test(o.subtype)); if (g.length > this.MOST) for (const o of g) flag(o.l, ...o.at, 'a golem factory'); const d = sight.census(M).filter(q => q.dragon); if (d.length > this.MOST) for (const q of d) flag(q.o.l, ...q.o.at, `${bare(q.o.subtype)}, a dragon dwelling`); } },
	{ r: 'R105', s: 'S347', say: 'keymasters\' tents and border guards on Classic maps alone',
		check(M, flag) { if (!templateOf(M)) return NO_TEMPLATE; if (isT(M, /^Classic$/)) return { na: 'Classic may have them' }; for (const o of M.objs) if (/^(keymasterTent|borderGuard|borderGate)$/.test(o.type)) flag(o.l, ...o.at, name(o)); } },
	{ r: 'R106', s: 'S340 S344', say: 'every border guard has a tent of its color that a hero can come to',
		check(M, flag) { const S = seen(M); for (const o of M.objs) if (/^(borderGuard|borderGate)$/.test(o.type)) { const t = M.objs.filter(q => q.type === 'keymasterTent' && bare(q.subtype) === bare(o.subtype)); if (!t.length) flag(o.l, ...o.at, `no ${bare(o.subtype)} tent on the map`); else if (!t.some(q => M.approach(q).some(i => S[i]))) flag(o.l, ...o.at, `no way to the ${bare(o.subtype)} tent`); } } },
	{ r: 'R107', s: 'S341 S354', say: 'Subterranean Like Overworld: no cave ground and no rock below',
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; if (!lever(M, 'mirrorLevels', 0) || M.NL < 2) return { na: 'the tick is off' }; const n = M.W * M.H; for (let i = n; i < 2 * n; i++) if (/^(sb|rc|ro)$/.test(M.terr[i])) { flag(...xy(M, i), 'cave ground on the second overworld'); break; } } },
	{ r: 'R114', s: 'S665 09-27', say: 'the map has the size, the levels and the players asked for',
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; const o = M.zones.options; if (!o.w) return NO_SETTINGS; const n = starts(M).length; if (Number(o.w) !== M.W || Number(o.h) !== M.H) flag(0, 0, 0, `${M.W}x${M.H}, ${o.w}x${o.h} asked`); if (o.underground !== undefined && Number(o.underground) + 1 !== M.NL) flag(0, 0, 0, `${M.NL} levels, ${Number(o.underground) + 1} asked`); if (o.players && Number(o.players) !== n) flag(0, 0, 0, `${n} players, ${o.players} asked`); } },
	// ---- portals and gates
	{ r: 'R116', s: '10-18', say: 'the two ends of a portal stand 10 tiles apart or more, and no road of 20 tiles or less joins them',
		check(M, flag) { for (const k of ['portal-pairs', 'portal-road-pair']) { const c = CHECKS[k](M); if (!c.skipped) for (const p of c.nums.list) flag(p.l, ...p.at, p.what); } } },
	// red as in his picture, where the doors are three tiles apart: side by side, a tile between the two at the most; named up to twelve, for he gave no number ("almost never this close")
	{ r: 'R117', s: 'S163', say: 'two gates side by side: a walk between them on one level only', RED: 4, NEAR: 12, WALK: 24,
		check(M, flag) { if (M.NL < 2) return { na: 'one level' }; const P = foot(M), W = partners(M), G = M.objs.filter(o => o.cls === 'gate' && o.l === 0 && W.has(o)), walk = (a, b) => { const d = stepsFrom(M, M.approach(a), this.WALK, P); return M.approach(b).some(i => d.has(i)); }; pairs(G, tilesAt, this.NEAR, (a, b, d) => { if (walk(a, b) && walk(W.get(a), W.get(b))) flag(a.l, ...a.at, `two gates ${d} tiles apart, the other at (${b.at}), a walk between them above and below`, d > this.RED); }); } },
	{ r: 'R118', s: '10-02', say: 'no two portals stand next to each other', NEAR: 2,
		check(M, flag) { pairs(M.objs.filter(PORTAL), bodies, this.NEAR, (a, b) => flag(a.l, ...a.at, `${name(a)} next to ${name(b)}`)); } },
	// ---- caves
	{ r: 'R119', s: '10-18', say: 'no cave passage is one tile wide',
		check(M, flag) { if (M.NL < 2) return { na: 'one level' }; const n = M.W * M.H, rock = (x, y) => !M.inb(x, y) || /^(rc|ro)$/.test(M.terr[M.idx(1, x, y)]); if (!M.terr.slice(n).some(t => /^(rc|ro)$/.test(t))) return { na: 'no rock below' }; for (let y = 0; y < M.H; y++) for (let x = 0; x < M.W; x++) if (!rock(x, y) && ((rock(x - 1, y) && rock(x + 1, y)) || (rock(x, y - 1) && rock(x, y + 1)))) flag(1, x, y, 'one tile of floor between two walls'); } },
	{ r: 'R121', s: '10-03 10-12', say: 'every rock tile lies in a block of 2 by 2',
		check(M, flag) { if (M.NL < 2) return { na: 'one level' }; const rock = (x, y) => !M.inb(x, y) || /^(rc|ro)$/.test(M.terr[M.idx(1, x, y)]); for (let y = 0; y < M.H; y++) for (let x = 0; x < M.W; x++) if (rock(x, y) && ![[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([a, b]) => rock(x + a, y) && rock(x, y + b) && rock(x + a, y + b))) flag(1, x, y, 'a single tile of rock'); } },
	{ r: 'R122', s: 'S165', say: 'no cave scenery reaches over the floor\'s edge into the rock',
		check(M, flag) { if (M.NL < 2) return { na: 'one level' }; for (const o of M.objs) if (o.l === 1 && SCENERY(o)) { const n = o.cells.filter(([x, y]) => /^(rc|ro)$/.test(M.terr[M.idx(1, x, y)])); if (n.length) flag(1, ...n[0], `${name(o)} over rock, ${n.length} of ${o.cells.length} tiles`); } } },
	// ---- buildings and scenery
	{ r: 'R123', s: 'S337 S240 S298', art: true, say: 'no scenery covers a building', HIDDEN: 1 / 4,
		check(M, flag, { roots }) { const s = overlaps(M, roots); if (typeof s === 'string') return s; const B = new Set(M.objs.filter(STANDS).map(o => `${o.l}|${o.at}`)), sc = sceneryKinds(M); for (const x of s.items) if (B.has(`${x.l}|${x.at}`) && x.share >= this.HIDDEN && sc.has(x.by[0].split(' (')[0])) flag(x.l, ...x.at, `${x.a.split(':').filter((v, k, a) => v !== 'object' && v !== a[k - 1]).join(' ')} ${Math.round(100 * x.share)}% behind ${x.by[0].split(':')[0]}`); return { of: B.size }; } },
	{ r: 'R124', s: 'S249 S608', say: 'one free tile between two buildings',
		check(M, flag) { pairs(M.objs.filter(o => STANDS(o) && o.cells.length && !/^(borderGuard|borderGate|garrison\w*|sign)$/.test(o.type) && o.template.mask.some(r => /[AB]/.test(r))), bodies, 1, (a, b) => flag(a.l, ...a.at, `${name(a)} touches ${name(b)} at (${b.at})`, SMALL.test(a.type) || SMALL.test(b.type))); } },   // he spoke of buildings: a wagon or a skeleton is named only
	{ r: 'R128', s: '10-03', say: 'no row of one same picture', ROW: 5,
		check(M, flag) { const by = new Map(); for (const o of M.objs) if (SCENERY(o) && o.template.animation) by.set(`${o.l}|${o.x},${o.y}`, o); for (const o of by.values()) { const w = Math.max(...o.template.mask.map(r => r.length)), h = o.template.mask.length, A = o.template.animation; for (const [dx, dy] of [[1, 0], [0, 1]]) { const next = (q, s) => { for (let k = 1; k <= (dx ? w : h); k++) { const n = by.get(`${q.l}|${q.x + s * dx * k},${q.y + s * dy * k}`); if (n && n.template.animation === A) return n; } return null; }; if (next(o, -1)) continue; let n = 1, q = o; while ((q = next(q, 1))) n++; if (n >= this.ROW) flag(o.l, o.x, o.y, `${n} times the same ${name(o)} in a row`); } } } },
	{ r: 'R130', s: 'S671', say: 'every building and pickup wears a picture made for its ground',
		check(M, flag) { for (const b of artFaults(M)) if (b.o.cls !== 'mine' && (b.o.visitable || b.o.pickup)) flag(b.o.l, ...b.o.at, `${name(b.o)} made for ${b.allowed.slice(0, 3).join(', ')} on ${b.terrain}`); } },
	{ r: 'R132', s: 'S054', say: 'no two buildings that show the land around stand within their sight of each other', SIGHT: 20,
		check(M, flag) { pairs(M.objs.filter(o => /^(redwoodObservatory|pillarOfFire)$/.test(o.type)), tilesAt, this.SIGHT - 1, (a, b, d) => flag(a.l, ...a.at, `${name(a)} ${d} tiles from ${name(b)}`, true)); } },   // "should generally be about as far": named only
	{ r: 'R133', s: 'S350 S364 S371', say: 'with special buildings off there is none',
		check(M, flag) { if (!M.zones || !M.zones.options) return NO_SETTINGS; const v = lever(M, 'specialMode', NaN); if (v !== 0) return { na: 'they are not off' }; for (const o of M.objs) if (/^(randomDwelling|specialBuilding)/.test(o.type)) flag(o.l, ...o.at, name(o)); } },
	// ---- borders between grounds
	// S824 (the player, 2026-12-27, on Shadow Valleys: "ours is the only one where biomes aren't completely delineated by decoration/not open on any interfaces"): a border between two grounds is closed by scenery but at its passages.
	// Two neighboring land tiles of the surface (four ways) of different ground, closed where one of the two is blocked, pickups and stacks aside: the count of the lead's seams.py and Map Vision's seamtable.js, so the figures
	// compare. Red above the open share of the original a planned map follows, else of VCMI's maps (the originals for Classic) of the template (bars.json). The places: the open stretches, the longest first.
	{ r: 'R138', s: 'S824', kind: 'share', say: 'a border between two grounds is open only at its passages', LEAST: 40, LOOSE: /^(monster|randomMonster|resource|randomResource|treasureChest|artifact|randomArtifact|campfire)/,
		check(M, flag) {
			const W = M.W, n = W * M.H, ground = i => (/^(wa|wt|rc|ro)$/.test(M.terr[i]) ? null : M.terr[i]), shut = new Uint8Array(n), open = new Set(); let of = 0, through = 0;
			for (const o of M.objs) if (!o.l && !this.LOOSE.test(o.type) && o.template && o.template.mask) o.template.mask.forEach((row, j) => [...String(row)].forEach((k, i) => { const x = o.x - (row.length - 1 - i), y = o.y - (o.template.mask.length - 1 - j); if (/[BHX]/.test(k) && M.inb(x, y)) shut[y * W + x] = 1; }));
			// a guarded road crossing is a passage, no open border (the lead, December 30th: the road's own crossing is not what the player means): where a stack's nine tiles carry a road, a pair of them on or beside that road is
			// left out of the open ones. A road that crosses with no stack still counts. Ours, VCMI's maps and the originals alike
			const passage = new Set(), by = (a, b) => Math.abs(a % W - b % W) <= 1 && Math.abs(((a / W) | 0) - ((b / W) | 0)) <= 1;
			for (const m of M.monsters) {
				if (m.l) continue;
				const ring = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (M.inb(m.at[0] + a, m.at[1] + b)) ring.push((m.at[1] + b) * W + m.at[0] + a);
				const roads = ring.filter(t => M.road[t]), mouth = new Set(ring.filter(t => roads.some(r => by(t, r))));
				for (const t of mouth) for (const u of [t % W < W - 1 ? t + 1 : -1, t + W < n ? t + W : -1]) if (mouth.has(u)) passage.add(t * n + u);
			}
			for (let c = 0; c < n; c++) for (const u of [c % W < W - 1 ? c + 1 : -1, c + W < n ? c + W : -1]) { if (u < 0 || !ground(c) || !ground(u) || ground(c) === ground(u)) continue; of++; if (!shut[c] && !shut[u] && !passage.has(c * n + u)) { through++; open.add(c); open.add(u); } }
			if (of < this.LEAST) return { na: `under ${this.LEAST} tiles of border between grounds` };
			const left = new Set(open), runs = []; for (const s of open) { if (!left.delete(s)) continue; const q = [s]; for (let h = 0; h < q.length; h++) for (const [a, b] of N8) { const x = q[h] % W + a, u = q[h] + b * W + a; if (x >= 0 && x < W && left.delete(u)) q.push(u); } runs.push(q); }
			runs.sort((a, b) => b.length - a.length); runs.forEach((q, k) => { if (k && q.length < 6) return; const c = q.slice().sort((a, b) => a - b)[q.length >> 1]; flag(0, c % W, (c / W) | 0, `${Math.round(q.length / 2)} tiles of border open in a row`); });
			// our Golems Aplenty follows the scenario of that name (S745), so it is held against that map, which is open where VCMI's template of the name is closed
			const plan = M.zones && M.zones.plan, of_ = plan ? plan.of : isT(M, /^golems aplenty$/i) ? 'Golems_Aplenty' : null, S = require('./bars.json').R138, own = of_ && S && S.originals ? S.originals[of_] : undefined; return { of, open: through, ...(own !== undefined ? { bar: own } : {}) };
		} },
	// S824 (the lead, December 28th; Opus Map Vision's handover: R14 asks only for a road at the gate and passed a torn net): the starts stand on one road net where the original's do. A net is a piece of road joined
	// corner to corner on the surface; a start town stands on the largest net within a tile of its door. The originals' figures: the Reviewer's nets.py over 35 maps (bars.json R139). Red where the original a planned
	// map follows has every start on one net; on the others a different number of nets is named only.
	// the player, S781: no start walks into another's country without a fight. Walked from the start's own door over open ground, loot and monolith or gate pairs, never into a stack's ring (a building's door is no way through). Another
	// start's town is red. A neutral town is named only: 12 of the 28 originals let a start walk to one (Opus Map Vision, 2026-12-29).
	{ r: 'R140', s: 'S781', say: 'no start walks to another start\'s town without a fight',
		check(M, flag) {
			const S = starts(M); if (S.length < 2) return { na: 'fewer than two starts' };
			const towns = M.objs.filter(o => o.cls === 'town'), mine = s => towns.find(o => o.l === s.l && o.at[0] === s.at[0] && o.at[1] === s.at[1]);
			const shut = new Set(); for (const m of M.monsters) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (M.inb(m.at[0] + a, m.at[1] + b)) shut.add(M.idx(m.l, m.at[0] + a, m.at[1] + b));
			const { open: walks, hop } = ways(M), open = i => walks(i) && !shut.has(i);
			const doors = new Map(); for (const t of towns) for (const i of M.approach(t)) if (open(i)) doors.set(i, t);
			// every open tile walked to from these doors, with the tile it was reached from; `ban` is shut besides
			const walk = (home, ban = -1) => {
				const from = new Map(), q = []; for (const i of M.approach(home)) if (i !== ban && open(i) && !from.has(i)) { from.set(i, -1); q.push(i); }
				for (let h = 0; h < q.length; h++) {
					const i = q[h], [l, x, y] = xy(M, i), go = k => { if (k !== ban && !from.has(k) && open(k)) { from.set(k, i); q.push(k); } };
					for (const [a, b] of N8) if (M.inb(x + a, y + b)) go(M.idx(l, x + a, y + b));
					for (const k of hop.get(i) || []) go(k);
				}
				return { from, q };
			};
			// whether the walk still comes to one of `goal` with `ban` shut: ended there, on plain fields (S951: this question took 28 seconds of a 252x252 map)
			const met = new Int32Array(M.NL * M.W * M.H), line = new Int32Array(M.NL * M.W * M.H), can = new Int8Array(M.NL * M.W * M.H); let turn = 0; const open1 = i => { if (!can[i]) can[i] = open(i) ? 1 : -1; return can[i] > 0; };
			const comes = (home, ban, goal) => { turn++; let end = 0; const go = k => { if (k !== ban && met[k] !== turn && open1(k)) { met[k] = turn; line[end++] = k; return goal.has(k); } return false; };
				for (const i of M.approach(home)) if (go(i)) return true;
				for (let h = 0; h < end; h++) { const i = line[h], [l, x, y] = xy(M, i); for (const [a, b] of N8) if (M.inb(x + a, y + b) && go(M.idx(l, x + a, y + b))) return true; for (const k of hop.get(i) || []) if (go(k)) return true; }
				return false; };
			const told = new Set();
			for (const s of S) {
				const home = mine(s); if (!home) continue;
				const { from, q } = walk(home);
				for (const i of q) {
					const t = doors.get(i);
					if (!t || t === home || told.has(`${s.colour} ${t.at}`)) continue;
					const other = S.find(u => u !== s && mine(u) === t) || (t.options && t.options.owner && t.options.owner !== s.colour ? { colour: t.options.owner } : null);
					if (other) told.add(`${other.colour} ${home.at}`);
					told.add(`${s.colour} ${t.at}`);
					const way = []; for (let c = i; c >= 0; c = from.get(c)) way.push(c);
					way.reverse();
					// the narrowest places: the tiles of the way where one shut tile alone parts the two, the ones a stack or a tree would close it at
					const goal = new Set(M.approach(t)), cuts = way.slice(1, -1).filter(c => !comes(home, c, goal));
					const [gl, gx, gy] = xy(M, cuts.length ? cuts[(cuts.length / 2) | 0] : way[(way.length / 2) | 0]);
					// a player who switched the guards off asked for such a way (a slider rules, S358): guards between lands off for any way, guards at portals off for one through a portal
					const jumps = way.some((c, k) => k && (([l0, x0, y0], [l1, x1, y1]) => l0 !== l1 || Math.max(Math.abs(x0 - x1), Math.abs(y0 - y1)) > 1)(xy(M, way[k - 1]), xy(M, c)));
					const asked = lever(M, 'guardBottlenecks', 1) === 0 || (jumps && lever(M, 'guardPortals', 2) === 0);
					flag(gl, gx, gy, `${s.colour} (${s.at}) walks to ${other ? `${other.colour}'s` : 'a neutral'} town (${t.at}) in ${way.length} steps with no fight, on one free ground of ${q.length} tiles, ${cuts.length ? `one tile parts them at ${cuts.slice(0, 8).map(c => `(${xy(M, c).slice(1)})`).join(' ')}` : 'no one tile parts them'}${asked ? ' (as asked: guards off)' : ''}`, !other || asked);
				}
			}
			return { of: S.length };
		} },
	// the player, S781 (the Reviewer's look at Open Country: as many stacks as there should be, and every gate weak). Of all the ways from one start to another, the one whose hardest stack is easiest counts. Red (the lead, 2026-12-29):
	// a way that meets nothing above level 1, unless the reference has such a way itself (6 of 67 originals do); and the map's weakest way, one number a map, held like with like against the reference's weakest (bars.json
	// R141): below half of the original a planned map follows, or below the lowest of VCMI's own maps of a template (between their lowest and their middle it is named). An original is never held against itself. Ways held
	// by level 2 or 3 are named. A way with no fight is R140's; monsters or guards turned down are the player's ask (S358).
	{ r: 'R141', s: 'S781', say: 'no way between two starts is held by level 1 alone, and the weakest one is not below the reference\'s weakest', LEVEL: 4,
		check(M, flag) {
			const S = starts(M); if (S.length < 2) return { na: 'fewer than two starts' };
			const refs = require('./bars.json').R141 || { originals: {}, templates: {} }, plan = M.zones && M.zones.plan, ref = (plan ? refs.originals[plan.of] : refs.templates[templateOf(M)]) || null;
			const towns = M.objs.filter(o => o.cls === 'town'), mine = s => towns.find(o => o.l === s.l && o.at[0] === s.at[0] && o.at[1] === s.at[1]);
			const list = stacks(M), rank = new Int32Array(M.terr.length);   // of each tile the hardest stack whose ring covers it, by its place in the list of stacks from the weakest up
			list.forEach((q, k) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (M.inb(q.m.at[0] + a, q.m.at[1] + b)) { const i = M.idx(q.m.l, q.m.at[0] + a, q.m.at[1] + b); rank[i] = Math.max(rank[i], k + 1); } });
			const { open, hop } = ways(M), asked = lever(M, 'monsterStrength', 0) < 0 || lever(M, 'stackScale', 1) < 1 || lever(M, 'guardDensity', 1) < 1 || lever(M, 'guardBottlenecks', 1) === 0;
			const next = (i, fn) => { const [l, x, y] = xy(M, i); for (const [a, b] of N8) if (M.inb(x + a, y + b)) fn(M.idx(l, x + a, y + b)); for (const k of hop.get(i) || []) fn(k); };
			const pairs = [];
			for (let a = 0; a < S.length; a++) {
				const A = mine(S[a]); if (!A) continue;
				// the least rank that must be fought to come to each tile from A, the tiles taken rank by rank
				const need = new Int32Array(M.terr.length).fill(-1), buckets = Array.from({ length: list.length + 1 }, () => []);
				const put = (i, k) => { const v = Math.max(k, rank[i]); if (open(i) && (need[i] < 0 || v < need[i])) { need[i] = v; buckets[v].push(i); } };
				for (const i of M.approach(A)) put(i, 0);
				for (let v = 0; v < buckets.length; v++) for (let h = 0; h < buckets[v].length; h++) { const i = buckets[v][h]; if (need[i] === v) next(i, k => put(k, v)); }
				for (let b = a + 1; b < S.length; b++) {
					const B = mine(S[b]); if (!B) continue;
					const k = Math.min(...M.approach(B).map(i => (need[i] < 0 ? Infinity : need[i])));
					if (k !== Infinity) pairs.push({ from: S[a].colour, to: S[b].colour, A, B, k });   // no way at all between the two: none counted
				}
			}
			const gates = (M.kept || (M.kept = {})).gates = [];   // of every pair: the hardest stack of its easiest way, for the reference figures
			let weakest = null;
			for (const p of pairs) if (p.k) { p.q = list[p.k - 1]; gates.push({ level: p.q.level, worth: p.q.worth }); if (!weakest || p.q.worth < weakest.q.worth) weakest = p; }
			for (const p of pairs) {
				if (!p.q) continue;
				const low = p.q.level <= 1 && !(ref && ref.level <= 1), w = p.q.worth;
				const under = p === weakest && !!ref && (plan ? w < 0.5 * ref.easiest : w < ref.low), between = p === weakest && !!ref && !plan && !under && w < ref.mid;
				if (!low && !under && !between && p.q.level >= this.LEVEL) continue;
				// the steps of the shortest way that fights nothing harder
				const d = new Map(), todo = []; for (const i of M.approach(p.A)) if (open(i) && rank[i] <= p.k) { d.set(i, 0); todo.push(i); }
				const goal = new Set(M.approach(p.B)); let steps = 0;
				for (let h = 0; h < todo.length && !steps; h++) { if (goal.has(todo[h])) steps = d.get(todo[h]) + 1; else next(todo[h], n => { if (!d.has(n) && open(n) && rank[n] <= p.k) { d.set(n, d.get(todo[h]) + 1); todo.push(n); } }); }
				const why = under ? `, the map's weakest way, ${plan ? `under half of its original's weakest (${ref.easiest})` : `below the weakest of VCMI's own maps of the template (${ref.low})`}` : between ? `, the map's weakest way, between the weakest of VCMI's maps (${ref.low}) and their middle (${ref.mid})` : '';
				flag(p.q.m.l, ...p.q.m.at, `${p.from} to ${p.to} in ${steps} steps: the hardest stack of the easiest way is level ${p.q.level}, ${p.q.n} creature(s) worth ${Math.round(w)}${why}${asked ? ' (as asked: monsters or guards turned down)' : ''}`, asked || !(low || under));
			}
			return { of: pairs.length };
		} },
	{ r: 'R139', s: 'S824', say: 'the starts stand on one road net where the original\'s do',
		check(M, flag) {
			const plan = M.zones && M.zones.plan, O = plan && (require('./bars.json').R139 || { originals: {} }).originals[plan.of];
			if (!O) return { na: 'no original with a count of its start nets' };
			const T = startTowns(M).filter(o => !o.l); if (T.length < 2 || O.starts < 2) return { na: 'fewer than two starts' };
			const n = M.W * M.H, net = new Int32Array(n).fill(-1), size = []; for (let s = 0; s < n; s++) { if (!M.road[s] || net[s] >= 0) continue; const q = [s], k = size.length; net[s] = k; for (let h = 0; h < q.length; h++) for (const [a, b] of N8) { const x = q[h] % M.W + a, u = q[h] + b * M.W + a; if (x >= 0 && x < M.W && u >= 0 && u < n && M.road[u] && net[u] < 0) { net[u] = k; q.push(u); } } size.push(q.length); }
			const on = T.map(o => { let best = -1; for (const [ex, ey] of o.entr) for (const [a, b] of [[0, 0], ...N8]) { const x = ex + a, y = ey + b; if (M.inb(x, y)) { const k = net[y * M.W + x]; if (k >= 0 && (best < 0 || size[k] > size[best])) best = k; } } return best; });
			const count = new Set(on).size;
			if (O.startNets === 1 && !O.startsWithoutRoad) {
				const held = new Map(); for (const k of on) if (k >= 0) held.set(k, (held.get(k) || 0) + 1); const main = [...held].sort((a, b) => b[1] - a[1] || size[b[0]] - size[a[0]])[0];
				T.forEach((o, i) => { if (!main || on[i] !== main[0]) flag(o.l, ...o.entr[0], on[i] < 0 ? 'a start with no road near its door' : 'a start on a road net of its own'); });
			} else if (count !== (O.startsWithoutRoad === O.starts ? 1 : O.startNets)) flag(0, ...T[0].entr[0], `the starts on ${count} road net(s), ${O.startNets} on the original`, true);
			return { of: T.length };
		} },
	{ r: 'R142', s: 'S811', say: 'every object carries a name the engine knows, and only one thing carries it',
		check(M, flag) { if (M.names === undefined) return { na: 'asked by the generator, which reads the engine\'s names' }; if (!M.names) return 'the engine\'s names could not be read'; for (const o of M.all) { const why = M.names(o.type, o.subtype); if (why) flag(o.l || 0, o.x, o.y, `${o.type}::${o.subtype}: ${why}`); } return { of: M.all.length }; } },
];

/**
 * Whether a hero comes to object o through a stack's ring alone: from each side it is entered from, over free ground and over loot he takes on the way, he gets no farther than a nook (sight.js POCKET, 30 tiles) without stepping into a
 * ring, and with the rings gone he would. A chest before the door that lies free is a way in; a thing nobody can come to at all has no guard by this word.
 */
function behindGuard(M, o) {
	const NOOK = 30, P = foot(M), own = new Set(o.cells.map(([x, y]) => M.idx(o.l, x, y))), rings = once(M, 'rings', () => { const s = new Set(); for (const m of M.monsters) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (M.inb(m.at[0] + a, m.at[1] + b)) s.add(M.idx(m.l, m.at[0] + a, m.at[1] + b)); return s; });
	const out = may => { const q = M.approach(o).filter(i => !own.has(i) && may(i)), seen = new Set(q); for (let h = 0; h < q.length && q.length <= NOOK; h++) { const [l, x, y] = xy(M, q[h]); for (const [a, b] of N8) if (M.inb(x + a, y + b)) { const i = M.idx(l, x + a, y + b); if (!seen.has(i) && !own.has(i) && may(i)) { seen.add(i); q.push(i); } } } return q.length > NOOK; };
	return !out(i => P(i) && !rings.has(i)) && out(P);
}
/** Small things by the way that are no buildings. */
const SMALL = /^(wagon|corpse|leanTo|scholar|vase|sign)$/;
/** Whether a town's land is left on foot nowhere, but through a portal. */
function byPortal(M, o) { if (!hasZones(M)) return false; const z = zoneOf(M, o), ends = new Set(M.objs.filter(PORTAL).flatMap(p => M.approach(p))); let hop = false; for (const i of stepsFrom(M, M.approach(o), 1e9, foot(M)).keys()) { const [l, x, y] = xy(M, i), k = M.zoneAt(l, x, y); if (k >= 0 && k !== z) return false; if (ends.has(i)) hop = true; } return hop; }
/** Whether a stack's ring shuts a way: with it closed the open tiles round it no longer hang together (within 600 tiles). */
function shutsWay(M, m) {
	const P = openTile(M), ring = new Set(), rim = []; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = m.at[0] + a, y = m.at[1] + b; if (!M.inb(x, y)) continue; const i = M.idx(m.l, x, y); if (Math.max(Math.abs(a), Math.abs(b)) < 2) ring.add(i); else if (P(i)) rim.push(i); }
	if (rim.length < 2) return false; const d = new Set([rim[0]]), q = [rim[0]]; for (let h = 0; h < q.length && d.size < 600; h++) { const [l, x, y] = xy(M, q[h]); for (const [a, b] of N8) if (M.inb(x + a, y + b)) { const k = M.idx(l, x + a, y + b); if (!d.has(k) && !ring.has(k) && P(k)) { d.add(k); q.push(k); } } } return rim.some(i => !d.has(i));
}
/** What a hero passes through or that goes away once visited: a road may run over it. */
const PASSED = /^(borderGuard|borderGate|garrison\w*|questGuard|sign|event|sanctuary0)$/;
/** The tiles of each land: { l, at, all, walk }. */
function landTiles(M) { return once(M, 'landTiles', () => { const out = new Map(), P = openTile(M); for (let i = 0; i < M.terr.length; i++) { const [l, x, y] = xy(M, i), z = M.zoneAt(l, x, y); if (!(z >= 0)) continue; const k = `${l}|${z}`; let e = out.get(k); if (!e) out.set(k, e = { l, at: [x, y], all: 0, walk: 0 }); e.all++; if (P(i)) { if (!e.walk) e.at = [x, y]; e.walk++; } } return out; }); }
/** The towns in each start's land. */
function townsOfStarts(M) { if (!hasZones(M)) return 'the lands are not known'; return starts(M).filter(s => s.zone >= 0).map(s => ({ ...s, n: M.objs.filter(o => o.cls === 'town' && o.l === s.l && zoneOf(M, o) === s.zone).length })); }
/** The land in the middle: of the lands of the first level no start has, the one with a tile nearest the map's middle. */
function middleLand(M, own) { let best = null, bd = 1e9; const P = openTile(M); for (let i = 0; i < M.W * M.H; i++) { if (!P(i)) continue; const [l, x, y] = xy(M, i), k = landKey(M, l, x, y), d = Math.hypot(x - (M.W - 1) / 2, y - (M.H - 1) / 2); if (d < bd && !own.has(k) && !/undefined|-1/.test(k.split('|')[1])) { bd = d; best = k; } } return best; }
/**
 * Whether the way a stack stands in is one tile wide, straight, bent or aslant: the open tiles round it fall into groups that do not touch, and two of them lead to 30 tiles or more without the stack's own (a nook with a pile in it is no
 * way). The first reading saw straight ways alone, 17 of 37 (the Reviewer's narrow2.js, 2026-12-27).
 */
function narrow(M, m) {
	const P = foot(M), own = M.idx(m.l, ...m.at), left = new Set(N8.map(([a, b]) => [m.at[0] + a, m.at[1] + b]).filter(([x, y]) => M.inb(x, y) && P(M.idx(m.l, x, y))).map(([x, y]) => M.idx(m.l, x, y))), sides = [];
	const round = i => { const [l, x, y] = xy(M, i); return N8.filter(([a, b]) => M.inb(x + a, y + b)).map(([a, b]) => M.idx(l, x + a, y + b)); };
	for (const s of [...left]) { if (!left.delete(s)) continue; const g = [s]; for (let h = 0; h < g.length; h++) for (const k of round(g[h])) if (left.delete(k)) g.push(k); sides.push(s); }
	const far = s => { const d = new Set([s]), q = [s]; for (let h = 0; h < q.length && d.size < 30; h++) for (const k of round(q[h])) if (k !== own && !d.has(k) && P(k)) { d.add(k); q.push(k); } return d.size >= 30; };
	return sides.length > 1 && sides.filter(far).length > 1;
}
/** What a Pandora's box gives in gold and experience, counted as the game's own templates count it (1.2 for a point of experience). Creatures, spells and artifacts have no number in the file. */
function boxWorth(o) { let n = 0; for (const i of (o.options.rewardable && o.options.rewardable.info) || []) { const w = i.reward || {}; n += Number((w.resources || {}).gold || 0) + 1.2 * Number(w.heroExperience || 0); } return Math.round(n); }
const dwellingOf = (M, o) => { if (M.dwelling) return M.dwelling(o); const I = sight.index(), e = I && I.lk.bySubtype.get(`${o.type}|${o.subtype}`); return e ? I.creature(e.creature || (e.creatures || [])[0]) : null; };
const sceneryKinds = M => once(M, 'sceneryKinds', () => new Set(M.objs.filter(SCENERY).map(o => `${o.type}:${o.subtype}`)));
/** Pictures on a ground they were not made for, where the same building has one made for it; a building with one picture for every ground wears no wrong one. */
const artFaults = M => once(M, 'artFaults', () => { const fits = sight.altArts(sight.index() || null); const core = sight.coreArts(), land = new Set(['dirt', 'sand', 'grass', 'snow', 'swamp', 'rough', 'subterra', 'lava']);
	// the game's own table has the last word on its own grounds; on a mod's ground a picture seen on four grounds and more belongs to none, and terrainLegality says so by family
	return sight.terrainLegality(M).bad.filter(b => { const own = core && core.get(String(b.o.template.animation).toLowerCase().replace(/^.*\//, '').replace(/\.def$/, '')); return !(own && own.has(b.terrain)) && !(b.by === 'Objects.txt' && !land.has(b.terrain)) && (fits.get(`${b.o.type}|${b.o.subtype}`) || new Set()).has(b.terrain); }); });

/** The rules one map cannot answer, by number: why, and what reads them. */
const NOT_ASKED = {
	R7: 'a share over many maps of one template (portal_roads.js)', R11: 'a share over many maps (road_mid.js)', R12: 'the file does not say which links the template marks with a road (test door-roads)', R18: 'one layout, Mediterranean with harbors (test islands)', R27: 'the draw over many maps (test water-random-amount)',
	R32: 'a set of maps', R33: 'a set of maps', R34: 'the water layout is not built (S056)', R35: 'a set of maps and the eye (test med-sea-varies)', R36: 'a set of maps and the eye', R45: 'a range over many maps (guard_profile.js)', R49: 'the file does not say which doorways the settings leave free (test zone-joins)', R51: 'the file does not say where the guarded doorways are (test doorway-width)',
	R58: 'a range over many maps (density_table.js)', R60: 'a range over many maps and the eye (dressing_even.js)', R61: 'a range over many maps', R71: 'a rate over many maps (phenomena_check.py)', R74: 'the file does not name the dragon islands (test dragon-islands)', R75: 'a set of maps', R81: 'a set of maps (townland.js)', R85: 'a range over many maps (waysout.js)', R86: 'a range over many maps (tests start-take-even, start-walk-fair)', R87: 'a range over many maps (vector.py)',
	R88: 'a range over many maps (nearfoe.js)', R89: 'a range over many maps (start_spread.js)', R90: 'a set of maps', R91: 'a set of maps (test color-starts)', R92: 'a set of maps', R96: 'a range over many maps', R97: 'a range over many maps (layout_measures.js)', R98: 'a range over many maps (layout_measures.js)', R99: 'a range over many maps (layout_measures.js)', R100: 'a range over many maps (character.py)', R101: 'a set of maps (classic_types_check.py)', R102: 'a range over many maps and the eye',
	R103: 'a range over many maps and the eye (groundkinds.js, patches.js)', R108: 'a range over many maps (test zone-towns)', R109: 'the Arrogance template is not in the line', R110: 'the Arrogance template is not in the line', R111: 'the Arrogance template is not in the line', R112: 'a range over many maps', R113: 'the eye', R115: 'a range over many maps (portal_pairs_list.js)', R120: 'the picture of each floor tile is chosen after the check of R119 (test cave-widen)', R125: 'a set of maps (mine_front_scenery.js)', R126: 'a range over many maps and the eye (styles.js)', R127: 'a range over many maps and the eye (clumps.js)',
	R129: 'the mods\' replaced sets are not in the file (test mod-sets)', R131: 'a set of maps (never_placed.js)', R134: 'a set of maps (density_table.js)', R135: 'a range over many maps and the eye',
};

module.exports = { RULES, NOT_ASKED, stacks };
