'use strict';
/**
 * ownlands.js - what the land of a planned map is made of, and how many castles and mines of each kind stand on it: those of the ONE original whose row the map follows (S752; the lead, 2026-12-25: "give each map its own original's").
 *
 * Until December 26th, 2026 a plan drew its grounds by weights over all originals, put a castle to take into every side land and dealt its mines from a fixed deck. Read on 14 maps beside their originals (thingsown.js, minekinds.js): castles r 0.01,
 * four maps without a mine of two to four kinds where the original has two or three of each, a gold mine on the middle square of all 14 where theirs had none. The table: ownlands.json, made by ownlands_make.js.
 */
const TABLE = require('./ownlands.json'), { xorshift } = require('../wfc/solver');
/** Grounds that cost a hero the same: only among these may the players' countries differ. */
const LIGHT = ['grass', 'dirt', 'lava'];

/** The row of the original this seed follows; for a map smaller than it (side: tiles along its shorter side) the grounds, their pieces and the castles on them are those of one part of it of 72 or 108 tiles, or the small map had all of them in one screen. */
const rowFor = (seed, side = Infinity) => {
	const d = require('./bodies').drawCharacter(seed), row = TABLE.rows[d.row], parts = row.parts && (side < 100 ? row.parts[72] : side < 130 ? row.parts[108] : null); return parts && parts.length ? { ...row, ...parts[Math.floor(d.draw / TABLE.rows.length) % parts.length] } : row; };
const stream = (seed, salt) => { const r = xorshift((Math.imul((Number(seed) || 1) ^ salt, 0x9e3779b1) >>> 0) || 1); for (let k = 0; k < 6; k++) r(); return r; };

/**
 * The grounds of a plan's lands. zone: the land of every tile, own: the land of every country (mapplan.js layPlan without starts). For every ground the players' countries can have (one, or by turns, along a belt on either side, two or three that cost a
 * hero the same) the other lands take theirs one after the other, whichever brings the shares of the land nearest to the original's, until none changes; the best of all is kept. What counts beside the shares: how many grounds a square of 36 by 36
 * tiles shows, and that the castles stand on the grounds its castles stand on. Changes plan.homes, home, middle, bays, bare.
 */
function dress(plan, { zone, own }, W, H, seed) {
	const its = rowFor(seed, Math.min(W, H)), rng = stream(seed, 0x6b1d5), P = plan.n, heads = plan.heads.map((_, k) => P + 1 + k), L = P + 1 + heads.length + plan.free.length, G = Object.keys(its.land), pct = G.map(g => its.land[g] / 100), castles = Object.values(its.seats).reduce((a, b) => a + b, 0) || 1, seats = G.map(g => (its.seats[g] || 0) / castles);
	const read = (x0, y0, w, h) => { const s = new Float64Array(L), n = w * h; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) s[zone[y * W + x]] += 1 / n; return s; }, area = read(0, 0, W, H), squares = []; for (let y = 0; y === 0 || y + 36 <= H; y += 18) for (let x = 0; x === 0 || x + 36 <= W; x += 18) squares.push(read(x, y, Math.min(36, W), Math.min(36, H)));
	const group = (lands, g = -1) => ({ lands, g, set: g >= 0, area: lands.reduce((n, z) => n + area[z], 0), at: squares.map(s => lands.reduce((n, z) => n + s[z], 0)) });
	// the players' countries: [[ground, lands], ..]
	const all = plan.mine.map(k => own[k]), turn = plan.belt ? plan.mine.map(k => plan.belt.sides[k]) : plan.mine.map((_, j) => j), stand = G.map((_, i) => i).filter(i => seats[i] > 0), light = stand.filter(i => LIGHT.includes(G[i])), ways = (stand.length ? stand : [0]).map(g => [[g, all]]), by = (...l) => l.map((g, j) => [g, all.filter((_, i) => turn[i] % l.length === j)]);
	if (light.length > 1 && (plan.belt || P <= 3 || P % 2 === 0)) for (const a of light) for (const b of light) if (a !== b) { if (P === 3 && !plan.belt) light.filter(c => c !== a && c !== b).forEach(c => ways.push(by(a, b, c))); else ways.push(by(a, b)); }
	const wild = plan.free.map(k => own[k]), middle = group([P]), free = [0, 1].map(j => group(wild.filter((_, i) => i % 2 === j))).filter(g => g.lands.length), sides = [1, 2, 3].filter(q => q <= Math.max(1, heads.length)).map(q => [...Array(q).keys()].map(j => group(heads.filter((_, k) => k % q === j))).filter(g => g.lands.length));
	const luck = [...Array(6)].map(() => G.map(() => 0.05 * rng())), have = new Float64Array(G.length), n = new Float64Array(G.length); let best = null;
	const cost = groups => { have.fill(0); for (const q of groups) have[q.g] += q.area; let off = 0; for (let g = 0; g < G.length; g++) off += Math.abs(have[g] - pct[g]); let seen = 0; for (let i = 0; i < squares.length; i++) { n.fill(0); for (const q of groups) n[q.g] += q.at[i]; for (let g = 0; g < G.length; g++) if (n[g] >= 0.03) seen++; }
		// too many grounds are seen at once; too few get their patches still (groundpatches.js)
		// and a pyramid likes sand, a large wild land another ground than the countries round it
		seen /= squares.length; return off + (seen > plan.tone ? 0.3 * (seen - plan.tone) : 0.06 * (plan.tone - seen)) - (plan.center === 'temple' && G[middle.g] === 'sand' ? 0.12 : 0) + ((plan.big || plan.layout === 'ends') && groups.some(q => q.set && q.g === middle.g) ? 0.2 : 0); };
	for (const way of ways) { const set = way.filter(v => v[1].length).map(([g, l]) => group(l, g)); let far = 0; G.forEach((_, g) => { far += Math.abs(way.filter(v => v[0] === g).reduce((k, v) => k + v[1].length / P, 0) - seats[g]); });
		for (const side of sides) { const open = [middle, ...free, ...side], groups = [...set, ...open]; open.forEach(q => { q.g = way[0][0]; }); let low = Infinity;
			for (let round = 0; round < 4; round++) { let moved = false; open.forEach((q, j) => { const was = q.g; let at = was, v = Infinity; for (let g = 0; g < G.length; g++) { q.g = g; const c = cost(groups) + luck[j][g]; if (c < v) { v = c; at = g; } } q.g = at; low = v; if (at !== was) moved = true; }); if (!moved) break; }
			low += 0.2 * far + 0.05 * rng(); if (!best || low < best.low) best = { low, way, middle: middle.g, free: free.map(q => q.g), side: side.map(q => q.g) }; } }
	plan.homes = plan.axis.map((_, k) => { const z = own[k], j = wild.indexOf(z); return G[j >= 0 ? best.free[j % best.free.length] : best.way.find(v => v[1].includes(z))[0]]; }); plan.home = plan.homes[plan.mine[0]]; plan.middle = G[best.middle]; plan.bays = heads.map((_, k) => G[best.side[k % best.side.length]]);
	// the grounds themselves are wide lands, as many and as large as the original's (widegrounds.js); a land of the plan has the ground most of it lies on, for what is drawn before the ground is painted
	const row1 = require('./bodies').drawCharacter(seed); if (row1.wide && row1.wide.length) { const w = require('./widegrounds').wideGrounds({ W, H, zone, lands: all, starts: plan.starts, pieces: row1.wide, border: row1.border * 108 / Math.min(W, H), like: row1.groundAt, rng: stream(seed, 0x51de7) }), most = z => { const m = new Map(); for (let c = 0; c < W * H; c++) if (zone[c] === z) m.set(w.at[c], (m.get(w.at[c]) || 0) + 1); return m.size ? w.grounds[[...m].sort((a, b) => b[1] - a[1])[0][0]] : 'grass'; };
		plan.ground1 = w; plan.homes = plan.axis.map((_, k) => most(own[k])); plan.home = plan.homes[plan.mine[0]]; plan.middle = most(P); plan.bays = heads.map(z => most(z));
		// a map with lanes: the middle lane on the second ground of its original, everything else on the first (S883: When Dragons Clash has a belt of bare earth through its grass)
		if (plan.lanes) { const sum = new Map(); for (const [g, pc] of row1.wide) sum.set(g, (sum.get(g) || 0) + pc); const [first, second] = [...sum].sort((a, b) => b[1] - a[1]).map(v => v[0]); plan.homes = plan.homes.map(() => first); plan.home = first; plan.middle = second || (first === 'dirt' ? 'grass' : 'dirt'); plan.ground1 = require('./mapplan').laneGround(plan, W, H); } }
	plan.bare = plan.homes.some(g => g === 'lava' || g === 'sand');
}

/** The four mines that are worth the same, by their place in TABLE.kinds: mercury, sulfur, crystal, gems. */
const DEAR = k => k > 1 && k < 6;

/** How many castles there are to take on a planned map: the original's to 1,000 tiles, less the players' own. */
const castlesFor = (seed, tiles, players) => Math.max(0, Math.round(rowFor(seed).castles * tiles / 1000) - players);

/**
 * The mines of every land by kind, dealt over the whole map at once in the numbers of the original. lands: [{ home, group, count, tiles }] by land number: home for a player's country, group for side lands that are one player's own (all of a group get
 * mines of the same worth: where one gets a mine of mercury, sulfur, crystal or gems the others get one of these, by turns), count the mines to deal (a home's sawmill and ore pit are placed before them). The seed's own order breaks ties. Returns
 * [[kind, ..]] by land.
 */
function dealMines(lands, seed) {
	const its = rowFor(seed), K = TABLE.kinds, sum = its.mines.reduce((a, b) => a + b, 0) || 1, homes = lands.filter(l => l.home).length, total = lands.reduce((n, l) => n + l.count, 0) + 2 * homes, rng = stream(seed, 0x51d9b), luck = K.map(() => 0.3 * rng());
	const left = its.mines.map((v, k) => total * v / sum - (k < 2 ? homes : 0)), out = lands.map(() => []);
	// a turn: one mine more for every land of a group at once, the countries first; what is most lacking, but not what the land has already while others are as wanted
	const groups = new Map(); lands.forEach((l, z) => { const key = l.home ? 'home' : l.group === undefined ? `land ${z}` : `group ${l.group}`; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(z); });
	const order = [...groups.values()].sort((a, b) => (lands[b[0]].home ? 1 : 0) - (lands[a[0]].home ? 1 : 0)), has = order.map(l => K.map((_, k) => (lands[l[0]].home && k < 2 ? 1 : 0)));
	for (let turn = 0; turn < 40; turn++) { let any = false; order.forEach((l, j) => { if (turn >= Math.max(...l.map(z => lands[z].count))) return; any = true; let best = 0, v = -Infinity; for (let k = 0; k < K.length; k++) { const s = left[k] / l.length - 1.1 * has[j][k] + luck[k] - (its.mines[k] ? 0 : 9); if (s > v) { v = s; best = k; } }
		has[j][best]++; for (const z of l) if (turn < lands[z].count) { let k = best; if (lands[z].group !== undefined && DEAR(best)) for (let q = 2; q < 6; q++) if (its.mines[q] && left[q] + luck[q] - 1.1 * out[z].filter(v => v === K[q]).length > left[k] + luck[k] - 1.1 * out[z].filter(v => v === K[k]).length) k = q; out[z].push(K[k]); left[k]--; } }); if (!any) break; }
	// a kind the original has and no land got (on 7 plans of 100, where a player could buy nothing that costs it; none of the 35 originals lacks one but gold): in place of another of its worth in a side land of a player's own, or on top in the
	// land that is nobody's own with the most room for it
	const wild = lands.map((l, z) => z).filter(z => !lands[z].home && lands[z].group === undefined), num = k => out.reduce((n, l) => n + l.filter(v => v === k).length, 0), roomiest = () => wild.reduce((a, z) => (lands[z].tiles / (out[z].length + 1) > lands[a].tiles / (out[a].length + 1) ? z : a));
	if (out.some(l => l.length)) K.forEach((k, j) => { if (!its.mines[j] || (j < 2 && homes) || num(k)) return; const own = DEAR(j) ? lands.map((l, z) => z).filter(z => lands[z].group !== undefined).flatMap(z => out[z].map((v, i) => [z, i, num(v), K.indexOf(v)])).filter(v => DEAR(v[3]) && v[2] > 1).sort((a, b) => b[2] - a[2])[0] : null; if (own) out[own[0]][own[1]] = k; else if (wild.length) out[roomiest()].push(k); });
	return out;
}

module.exports = { rowFor, dress, castlesFor, dealMines, LIGHT, TABLE };
