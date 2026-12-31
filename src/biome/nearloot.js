/**
 * nearloot.js - the loose treasure of a start lies as near its castle as on the template's own maps (S881; the player, 2026-12-29: "looks like this is where one of our main divergences is. We need to work on that"; template-settings.json `freeTake`).
 *
 * On Jebus Cross a start of ours takes nearly as much without a fight as one of VCMI's own maps (155,000 against 176,000), but within thirty steps of the castle, two days' ride, it is 61,000 against 117,000: ours is strewn over the whole land. So pieces
 * from the far end of the start's own peaceful ground come nearer, into nooks in twos and threes. Nothing is added and nothing is taken off, the sum of a start stays, and with it how even the starts are.
 *
 * aims: { steps: [value, tiles], ... } what a start of the template's own maps takes within so many steps (biome/freetake.js counts it) and on how many tiles. Where a castle of ours has less open ground, its share of the value is asked, a tenth more at the most:
 * the same treasure on half the ground would be a carpet.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');
const { valueOf, LOOSE, DEAR, OWN } = require('./freetake');
const { heapAt } = require('./lootnooks');
const { staysJoined } = require('./openfield');

const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]], STACK = /^(monster|randomMonster)/, MORE = 1.1, MOST = { heap: 5, row: 4 };

/** ground(c): the terrain code of a dry tile, null else; road(c), river(c); shut(c): behind a castle. objects: one level's, moved in place; gates: its starts' castles. Returns { moved, starts: [{ steps: [value before, after, asked] }] }. */
function nearLoot({ W, H, objects, gates, ground, road, river = () => false, shut = () => false, aims, rng }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), wall = new Uint8Array(N), hold = new Uint8Array(N), ring = new Uint8Array(N), thing = new Uint8Array(N), lootAt = new Map(), stacks = [], loose = [], mines = [];
	const eight = c => D8.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b)).filter(n => n >= 0), put = (g, x, y) => { const c = at(x, y); if (c >= 0) g[c] = 1; }, bare = s => String(s || '').replace(/^.*:/, '');
	for (let c = 0; c < N; c++) { if (!ground(c)) wall[c] = 1; if (road(c) || river(c) || shut(c)) hold[c] = 1; }
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y);
		if (STACK.test(o.type)) { const [x, y] = v[0] || [o.x, o.y]; stacks.push(at(x, y)); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(ring, x + a, y + b); continue; }
		if (REMOVABLE_TYPES.has(o.type) && !oneSided(o)) { for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...v]) { const c = at(x, y); if (c >= 0) lootAt.set(c, o); } if (LOOSE.test(o.type) && v.length === 1 && blockingCells(o.template, o.x, o.y).length <= 1) loose.push(o); continue; }
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) put(wall, x, y);
		const ways = [], door = v.map(([x, y]) => at(x, y)).filter(c => c >= 0); for (const [x, y] of v) { put(wall, x, y); put(thing, x, y); for (const [a, b] of allowedDirs(o.template)) { put(hold, x + a, y + b); ways.push(at(x + a, y + b)); } }
		if (o.type === 'mine' && !OWN.test(bare(o.subtype))) mines.push({ o, door, ways: ways.filter(c => c >= 0) });
	}
	for (const [x, y] of gates) for (let b = 1; b <= 3; b++) for (let a = -1; a <= 1; a++) put(hold, x + a, y + b);
	const tileOf = o => { const [x, y] = visitableCells(o.template, o.x, o.y)[0]; return at(x, y); }, steps = gates.map(g => { const s = new Uint16Array(N), q = [], go = (c, d) => { if (c >= 0 && !s[c] && !wall[c] && !ring[c]) { s[c] = d; q.push(c); } }; go(at(g[0], g[1] + 1), 1); for (let h = 0; h < q.length; h++) for (const n of eight(q[h])) go(n, s[q[h]] + 1); return s; });
	// whose piece it is: the start it is nearest to
	const nearest = c => { let k = -1; steps.forEach((s, i) => { if (s[c] && (k < 0 || s[c] < steps[k][c])) k = i; }); return k; }, KS = Object.keys(aims).map(Number).sort((a, b) => a - b), out = { moved: 0, starts: [] };
	const round2 = c => { const r = []; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const n = at(c % W + a, ((c / W) | 0) + b); if (n >= 0) r.push(n); } return r; };
	// as in lootnooks.js: a piece stays where it shuts the last way into a dear one (R40), and where a stack would have nothing left to guard (R46)
	const needed = (o, c) => eight(c).some(n => { const d = lootAt.get(n); return d && d !== o && DEAR.test(d.type) && !eight(n).some(m => !wall[m] && !ring[m] && !lootAt.has(m)); }) || round2(c).some(s => stacks.includes(s) && !round2(s).some(n => thing[n] || (lootAt.has(n) && lootAt.get(n) !== o)));
	gates.forEach((g, i) => {
		const s = steps[i], own = loose.filter(o => { const c = tileOf(o); return s[c] && nearest(c) === i; }), fixed = mines.map(m => [m.door.some(c => !ring[c]) ? Math.min(...m.ways.filter(c => s[c]).map(c => s[c]), Infinity) : Infinity, valueOf(m.o)]);
		const all = k => fixed.reduce((v, [d, w]) => v + (d <= k ? w : 0), 0) + loose.reduce((v, o) => { const c = tileOf(o); return v + (s[c] && s[c] <= k ? valueOf(o) : 0); }, 0), walk = k => { let n = 0; for (let c = 0; c < N; c++) if (s[c] && s[c] <= k) n++; return n; };
		const goal = new Map(KS.map(k => [k, Math.min(aims[k][0], MORE * aims[k][0] / aims[k][1] * walk(k))])), was = KS.map(all), stuck = new Set();
		// the tiles of each band, the best nook first: beside one other piece, between walls, not where much lies already
		const nook = (o, lo, hi) => {
			let best = -1, top = -Infinity; const from = tileOf(o), on = n => n !== from && lootAt.has(n); for (let c = 0; c < N; c++) {
				if (!s[c] || s[c] <= lo || s[c] > hi || hold[c] || lootAt.has(c) || nearest(c) !== i || (o.type === 'campfire' && ground(c) !== ground(from))) continue;
				const e = eight(c), walls = 8 - e.filter(n => !wall[n]).length, mates = e.filter(on).length; if (walls < 2 || mates > 2) continue; let much = 0; for (let b = -4; b <= 4; b++) for (let a = -4; a <= 4; a++) { const n = at(c % W + a, ((c / W) | 0) + b); if (n >= 0 && on(n)) much++; }
				const v = [0, 2.2, 1.2][mates] + 0.7 * Math.min(5, walls) - 0.35 * Math.max(0, much - 5) + 0.6 * rng(); if (v <= top) continue; const h = heapAt(c, on, W, H); if (h.heap > MOST.heap || h.row > MOST.row || !staysJoined({ W, H, open: n => !wall[n] && n !== c, cells: [c] })) continue; top = v; best = c;
			}
			return best;
		};
		for (let turn = 0; turn < 160; turn++) {
			const n = KS.findIndex(k => !stuck.has(k) && all(k) < 0.97 * goal.get(k)); if (n < 0) break; const k = KS[n], short = goal.get(k) - all(k), far = own.filter(o => { const c = tileOf(o); return s[c] > k && valueOf(o) <= 1.5 * short + 300 && !needed(o, c); });
			// from beyond the last ring first; a ring that has more than its own gives too
			const spare = far.filter(o => { const d = s[tileOf(o)], r = KS.find(q => q >= d); return r === undefined || all(r) - valueOf(o) * (r > k ? 0 : 1) >= goal.get(r); }), list = (spare.length ? spare : far).map(o => [s[tileOf(o)] + 12 * rng(), o]).sort((a, b) => b[0] - a[0]);
			let done = false; for (const [, o] of list.slice(0, 6)) { const c = nook(o, n ? KS[n - 1] : 5, k); if (c < 0) continue; const from = tileOf(o); lootAt.delete(from); o.x += c % W - from % W; o.y += ((c / W) | 0) - ((from / W) | 0); o.instanceName = `${o.type}_${o.x}_${o.y}_${o.l || 0}`; lootAt.set(c, o); out.moved++; done = true; break; }
			if (!done) stuck.add(k);
		}
		out.starts.push(Object.fromEntries(KS.map((k, j) => [k, [was[j], all(k), Math.round(goal.get(k))]])));
	});
	return out;
}

module.exports = { nearLoot };
