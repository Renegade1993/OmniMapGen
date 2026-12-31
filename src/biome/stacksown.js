/**
 * stacksown.js - the stacks of a planned map as strong and as well placed as on the one original it follows (S881, S824; the player, 2026-12-29, on the free loot of a start: "looks like this is where one of our main divergences is. We need to work on that").
 *
 * On Shadow Valleys half the stacks are of level 4 and up and every way out of a start's land is held by one of level 4 to 6; a start takes its sawmill and its ore pit without a fight and nothing else. Ours had as many stacks, 13 percent of level 4 and up, levels 1 and 2 at 13 of 14 ways,
 * and a start took twice as much. So, once everything else of the map stands and without moving anything but stacks:
 *   1. a stack that guards little comes before what lies free in a start's land, the start with most first, until each takes about what a start of the original takes (`free`). The sawmill and the ore pit stay free, and most of the ground a start walks.
 *   2. every stack gets a level: as many of each as the original has (`levels`, percent of level 1 to 7), the highest where a stack matters most: at a way out of a start's land, then at dear things, at ways between other lands, at mines and buildings, at loose loot. A way out of
 *      a start's land has the least level the original has there (`gate`: 4 on Shadow Valleys, 2 on Daeyan's Ford).
 * The player's own monster sliders rule: what they ask is added to every level and number, and with a slider of how many stacks or whether loot is guarded moved the places stay as they are.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');

const STACK = /^(monster|randomMonster)/, OWN = /^(sawmill|orePit)$/, LOOSE = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox)/;
const MINE = { goldMine: 5000 }, RES = { wood: 300, ore: 300, gold: 750 };
/** What a thing counts in a start's take (plan.js evenStartTakes; an artifact as one of the lowest class; the sawmill and the ore pit stay free on every map and count nothing). */
const valueOf = o => (o.type === 'mine' ? (OWN.test(o.subtype) ? 0 : MINE[o.subtype] || 3000) : o.type === 'resource' ? RES[o.subtype] || 1000 : o.type === 'randomResource' ? 750 : o.type === 'treasureChest' ? 1500 : o.type === 'campfire' ? 600 : LOOSE.test(o.type) ? 5000 : 0);
const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

/** The map as a hero walks it: walls, stacks with their rings, things with their ways in. */
function ground({ W, H, objects, dry }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), wall = new Uint8Array(N), ring = new Uint8Array(N), body = new Uint8Array(N), stacks = [], things = [];
	const r9 = c => { const x = c % W, y = (c / W) | 0, l = [c]; for (const [a, b] of D8) { const n = at(x + a, y + b); if (n >= 0) l.push(n); } return l; };
	for (let c = 0; c < N; c++) if (!dry(c)) wall[c] = 1;
	for (const o of objects) {
		if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y).map(([x, y]) => at(x, y)).filter(c => c >= 0);
		if (STACK.test(o.type)) { const c = v.length ? v[0] : at(o.x, o.y); if (c < 0) continue; stacks.push({ o, c }); for (const n of r9(c)) ring[n]++; continue; }
		const pickup = REMOVABLE_TYPES.has(o.type) && !oneSided(o), own = [...new Set([...blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y)), ...v])].filter(c => c >= 0), set = new Set(own); for (const c of own) { if (pickup) body[c] = 1; else wall[c] = 1; }
		if (!v.length) continue; const dirs = pickup ? D8 : allowedDirs(o.template); things.push({ o, v, pickup, value: valueOf(o), ways: [...new Set(v.flatMap(c => dirs.map(([a, b]) => at(c % W + a, ((c / W) | 0) + b))))].filter(c => c >= 0 && !set.has(c)) });
	}
	return { N, at, r9, wall, ring, body, stacks, things };
}

/**
 * ownStacks({ W, H, objects, gates: [[x, y]] of the starts' castles, dry(c), road(c), piece(c): the piece of one ground a tile lies in, veiled(c), levels: [percent of level 1 to 7], gate: the least level at a way out of a start's land, free: what a start of the original takes, most: stacks the map may have, shift: levels the player asks on top,
 *   places: whether stacks may move, setLevel(o, level): writes a stack anew, rng }) -> { moved, added, takes: [[before, after]], had, now: [stacks by level], gates: [levels at the ways out of the starts' lands] }
 */
function ownStacks({ W, H, objects, gates, dry, road = () => false, piece = () => 0, veiled = () => false, levels, gate = 2, free, most, shift = 0, places = true, setLevel, rng, seen = null, levelOf: named = null }) {
	const G = ground({ W, H, objects, dry }), { N, at, r9, wall, ring, body, stacks, things } = G, calm = c => !wall[c] && !ring[c], far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	const starts = gates.map(([x, y]) => at(x, y)), towns = things.filter(t => /^(town|randomTown)$/.test(t.o.type)).map(t => t.v[0]), front = c => [c + W, c + W + 1, c + W - 1].filter(n => n < N);
	const flood = s => { const seen = new Uint8Array(N), q = front(s).filter(calm); for (const c of q) seen[c] = 1; for (let h = 0; h < q.length; h++) for (const n of r9(q[h])) if (!seen[n] && calm(n)) { seen[n] = 1; q.push(n); } return { seen, size: q.length, tiles: q }; };
	const lies = (t, seen) => !t.v.every(c => ring[c]) && (t.ways.some(c => seen[c]) || (t.pickup && t.v.some(c => seen[c]))), takeOf = f => things.reduce((a, t) => a + (t.value && lies(t, f.seen) ? t.value : 0), 0);
	const plain = f => [/^sawmill$/, /^orePit$/].map(k => (things.some(t => t.o.type === 'mine' && k.test(t.o.subtype) && lies(t, f.seen)) ? 1 : 0)).join(''), levelOf = o => { const m = /Level(\d)/.exec(o.type); return m ? +m[1] : (named && named(o)) || 0; };
	const out = { moved: 0, added: 0, takes: [], had: null, now: null, gates: [] }, aim = Math.max(1.05 * free, 750), dear = t => t.o.type === 'mine' && t.value >= 2500;

	/** The pieces of ground walked without a fight, by number, and the size of each. */
	const pieces = () => { const id = new Int32Array(N).fill(-1), size = []; for (let s = 0; s < N; s++) { if (id[s] >= 0 || !calm(s)) continue; const q = [s]; id[s] = size.length; for (let h = 0; h < q.length; h++) for (const n of r9(q[h])) if (id[n] < 0 && calm(n)) { id[n] = size.length; q.push(n); } size.push(q.length); } return { id, size }; };
	/** Where the road goes from one ground to the next and no stack watches, the nearest within four tiles stands for the passage (on seed 649725946 at 54,30 it was one of level 2). */
	const nearPass = () => { const eyes = new Set(stacks.flatMap(s => r9(s.c))), l = new Set(); for (let c = 0; c < N; c++) for (const u of [c % W < W - 1 ? c + 1 : -1, c + W < N ? c + W : -1]) { if (u < 0 || !road(c) || !road(u) || piece(c) === piece(u) || eyes.has(c) || eyes.has(u)) continue; const s = stacks.map(s => [far(s.c, c), s]).sort((a, b) => a[0] - b[0])[0]; if (s && s[0] <= 4) l.add(s[1]); } return l; };
	/** What a stack is there for: 5 and more at a way out of a start's land, 4 before something dear, 3 at a way between other lands, 2 before a mine or a building, 1 at loose loot, 0 for nothing. */
	const weigh = (s, P, home) => {
		const own = r9(s.c), mine = own.filter(c => !wall[c]), ids = new Set(); for (const c of mine) for (const n of r9(c)) if (P.id[n] >= 0 && P.size[P.id[n]] >= 12) ids.add(P.id[n]);
		const st = [...ids].filter(k => home.has(k)), set = new Set(own); let w = ids.size > 1 ? 3 : 0; if (st.length && ids.size > 1) w = 5 + (st.length > 1 ? 1 : 0) + (mine.some(road) ? 0.4 : 0);
		// a passage of the road from one ground to the next is a way out as well, whatever small piece of ground lies behind it (on Shadow Valleys all twelve have level 4 to 6)
		if (w < 5 && own.some(c => road(c) && [c + 1, c + W, c - 1, c - W].some(u => u >= 0 && u < N && road(u) && piece(u) !== piece(c)))) w = 5;
		for (const t of things) { if (!t.v.some(c => set.has(c)) && !t.ways.some(c => set.has(c))) continue; const o = t.o, v = !t.pickup && o.type !== 'mine' ? 2.2 : t.value >= 5000 ? 4 : o.type === 'mine' ? (OWN.test(o.subtype) ? 0.8 : 2.4) : 1 + t.value / 10000; if (v > w) w = v; }
		return w; };

	if (places && gates.length) {
		const never = new Uint8Array(N); for (let c = 0; c < N; c++) if (road(c)) never[c] = 1; for (const t of things) if (!t.pickup && (/^(town|randomTown|monolith|subterraneanGate|border|quest|garrison)/.test(t.o.type) || (t.o.type === 'mine' && OWN.test(t.o.subtype)))) for (const c of t.ways) never[c] = 1;
		const fields = starts.map(flood), first = fields.map(takeOf), had = fields.map(f => f.size), basics = fields.map(plain);
		const put = (c, k) => { for (const n of r9(c)) ring[n] += k; };
		// stacks that may go elsewhere: those whose ring parts no ground and lies in no start's field, the least of use first
		const idle = () => { const P = pieces(), home = new Set(starts.flatMap(s => front(s).map(c => P.id[c])).filter(k => k >= 0)); return stacks.filter(s => !s.sent).map(s => [weigh(s, P, home), s]).filter(([w, s]) => w < 1.2 && !r9(s.c).some(c => r9(c).some(n => home.has(P.id[n])))).sort((a, b) => a[0] - b[0]).map(v => v[1]); };
		const spare = idle(), stuck = starts.map(() => false); let again = 0;
		for (let turn = 0; turn < 60; turn++) {
			// the dear mines first, whatever a start takes besides: on the originals one hardly ever stands free in a start's land, on ours two of three did
			const take = fields.map(takeOf), mines1 = fields.map((f, j) => (stuck[j] ? 0 : things.filter(t => dear(t) && lies(t, f.seen)).length)), byMine = mines1.some(v => v > 0), rank = j => (byMine ? 1e6 * mines1[j] : 0) + take[j], k = take.reduce((b, v, j) => (!stuck[j] && (b < 0 || rank(j) > rank(b)) ? j : b), -1); if (k < 0 || (!byMine && take[k] <= aim)) { if (byMine || !stuck.some(Boolean) || again++) break; stuck.fill(false); continue; } if (!spare.length && stacks.length >= most) break;
			// every tile beside something free in this start's land: the one that leaves the start least of it
			const f = fields[k], open1 = things.filter(t => t.value && lies(t, f.seen) && (!byMine || dear(t))), spots = new Set(); for (const t of open1) for (const c of [...t.ways, ...t.v].flatMap(r9)) if (!wall[c] && !body[c] && !never[c] && far(c, starts[k]) > 5 && towns.every(t1 => far(c, t1) > 3) && !veiled(c)) spots.add(c);
			let best = null; for (const c of spots) {
				if (stacks.some(s => far(s.c, c) <= 1)) continue; put(c, 1); const g = flood(starts[k]), t = takeOf(g); let ok = t < take[k] && g.size >= Math.max(150, 0.45 * had[k]) && plain(g) === basics[k];
				// no building loses its last way in that is not under an eye already but by being watched, and no other start loses anything
				if (ok) for (let j = 0; j < starts.length && ok; j++) if (j !== k) { const h = flood(starts[j]); if (h.size < 0.9 * fields[j].size || plain(h) !== basics[j]) ok = false; }
				put(c, -1); if (!ok) continue; const v = (take[k] - t) - (!byMine && t < 0.8 * free ? 1.5 * (0.8 * free - t) : 0) - 0.5 * (f.size - g.size) + 200 * rng(); if (!best || v > best.v) best = { v, c }; }
			if (!best || best.v <= 0) { stuck[k] = true; continue; }
			let s = spare.shift(); if (s) { put(s.c, -1); out.moved++; } else { const like = stacks[(rng() * stacks.length) | 0]; s = { o: { ...like.o, options: JSON.parse(JSON.stringify(like.o.options || {})) }, c: like.c }; objects.push(s.o); stacks.push(s); out.added++; }
			s.o.x += best.c % W - s.c % W; s.o.y += ((best.c / W) | 0) - ((s.c / W) | 0); s.o.instanceName = `${s.o.type}_${s.o.x}_${s.o.y}_s`; s.c = best.c; s.sent = true; put(s.c, 1); for (let j = 0; j < starts.length; j++) fields[j] = flood(starts[j]);
		}
		out.takes = starts.map((s, j) => [first[j], takeOf(flood(s))]);
	}
	// the levels, the highest where a stack matters most
	const P = pieces(), home = new Set(starts.flatMap(s => front(s).map(c => P.id[c])).filter(k => k >= 0)), posts = nearPass(), order = stacks.map(s => [Math.max(weigh(s, P, home), posts.has(s) ? 5 : 0) + 0.5 * rng(), s]).sort((a, b) => b[0] - a[0]), n = order.length, sum = levels.reduce((a, b) => a + b, 0) || 1, list = []; { let acc = 0; for (let l = 1; l <= 7; l++) { acc += levels[l - 1]; while (list.length < Math.round(n * acc / sum)) list.push(l); } while (list.length < n) list.push(3); }
	const hist = () => { const h = Array(7).fill(0); for (const s of stacks) h[Math.min(7, Math.max(1, levelOf(s.o))) - 1]++; return h; }; out.had = hist(); const pool = list.sort((a, b) => b - a), clip = l => Math.max(1, Math.min(7, l + shift));
	const at1 = order.map(([w, s]) => { // no seventh level in the way out of a start's land: the originals keep those before what is dear
		let i = 0; if (w >= 5) { i = pool.findIndex(l => l <= 6); if (i < 0) i = 0; } let l = pool.splice(i, 1)[0]; if (w >= 5 && l < gate) l = gate; return { w, s, l }; });
	// the easiest way from start to start: its hardest stack has the least level of a way out at the least (R141). It changes levels with a stack that matters less
	if (!seen && starts.length > 1) { const cover = Array.from({ length: N }, () => []); at1.forEach((v, i) => { for (const c of r9(v.s.c)) cover[c].push(i); }); const lost = new Set();
		for (let turn = 0; turn < 80; turn++) { const hard = new Int8Array(N); for (let c = 0; c < N; c++) for (const i of cover[c]) hard[c] = Math.max(hard[c], at1[i].l); let weak = null;
			for (let a = 0; a < starts.length && !weak; a++) { const best = new Int8Array(N).fill(100), by = new Int32Array(N).fill(-1), q = Array.from({ length: 9 }, () => []); for (const c of front(starts[a])) if (!wall[c]) { best[c] = hard[c]; q[hard[c]].push(c); } for (let l = 0; l < 9; l++) for (let h = 0; h < q[l].length; h++) { const c = q[l][h]; if (best[c] < l) continue; for (const n of r9(c)) { if (wall[n]) continue; const v = Math.max(l, hard[n]); if (v < best[n]) { best[n] = v; by[n] = c; q[v].push(n); } } }
				for (let b = a + 1; b < starts.length; b++) { const e = front(starts[b]).filter(c => !wall[c] && best[c] < 100).sort((x, y) => best[x] - best[y])[0]; if (e === undefined || !best[e] || best[e] >= gate) continue; const l = []; for (let c = e; c >= 0; c = by[c]) for (const i of cover[c]) if (at1[i].l === best[e] && !lost.has(i) && !l.includes(i)) l.push(i); if (l.length) { weak = l.sort((x, y) => at1[y].w - at1[x].w)[0]; break; } } }
			if (weak === null) break; const from = at1.map((v, i) => [v.w, i]).filter(([w, i]) => i !== weak && w < 5 && at1[i].l >= gate && at1[i].l <= 6).sort((x, y) => x[0] - y[0])[0]; if (from) { const l = at1[weak].l; at1[weak].l = at1[from[1]].l; at1[from[1]].l = l; } else at1[weak].l = gate; at1[weak].w = Math.max(5, at1[weak].w); lost.add(weak); out.easy = (out.easy || 0) + 1; } }
	for (const { w, s, l } of at1) { if (w >= 5) out.gates.push(clip(l)); if (seen) seen(s.o, w); else setLevel(s.o, clip(l), s.c); }
	out.now = hist(); return out;
}
/**
 * moreFree({ W, H, objects, gates, dry, road(c), free, share, move(o, dx, dy), rng }) -> { moved, aim, takes: [[before, after]] }
 *   where the original of a map lets a start take more without a fight than ours does (When Dragons Clash 22,050, ours 5,600 to 7,350; S883, the lead: "chests and random piles of the map's own amount moved into the starts' free fields"), loose pieces that lie in no start's field come into
 *   it, the poorest start first, a piece here and a few there beside the scenery. No piece comes or goes, so the aim is what the original's start takes, but never more than all starts can have together: `share` of the worth of all loose pieces, dealt out alike.
 */
function moreFree({ W, H, objects, gates, dry, road = () => false, free, share = 0.65, move, rng }) {
	const { N, r9, wall, ring, body, things } = ground({ W, H, objects, dry }), starts = gates.map(([x, y]) => y * W + x), far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0))), calm = c => !wall[c] && !ring[c];
	const LOOSE1 = /^(resource|randomResource|treasureChest|campfire)$/, loose = things.filter(t => t.pickup && LOOSE1.test(t.o.type) && t.v.length === 1), dearAt = new Set(things.filter(t => t.pickup && t.value >= 5000).flatMap(t => t.v)), steps = new Uint8Array(N); for (const t of things) if (!t.pickup) for (const c of t.ways) steps[c] = 1;
	const fields = starts.map(s => { const seen = new Uint8Array(N), q = [s + W, s + W + 1, s + W - 1].filter(c => c < N && calm(c)); for (const c of q) seen[c] = 1; for (let h = 0; h < q.length; h++) for (const n of r9(q[h])) if (!seen[n] && calm(n)) { seen[n] = 1; q.push(n); } return { seen, q }; });
	const inside = (t, f) => (t.pickup ? t.v.some(c => !ring[c] && r9(c).some(n => f.seen[n])) : t.v.some(c => !ring[c]) && t.ways.some(c => f.seen[c])), take = fields.map(f => things.reduce((a, t) => a + (t.value && !(t.pickup && !LOOSE1.test(t.o.type)) && inside(t, f) ? t.value : 0), 0)), was = take.slice();   // an open artifact has no price, as in freetake.js: a start with two of them and two chests passed for one with 13,000 (72x72, three players, seed 7106; S906)
	const aim = Math.min(free, share * loose.reduce((a, t) => a + t.value, 0) / Math.max(1, starts.length)), out = { moved: 0, aim, takes: [] };
	// what may come: loose pieces in no start's field; one that closes a way to something dear stays, and one a stack stands for comes last
	const from = loose.filter(t => !fields.some(f => inside(t, f)) && !r9(t.v[0]).some(c => dearAt.has(c))).map(t => [(ring[t.v[0]] ? 1 : 0) + rng(), t]).sort((a, b) => a[0] - b[0]).map(v => v[1]), full = starts.map(() => false);
	while (from.length) {
		const k = take.reduce((b, v, j) => (!full[j] && (b < 0 || v < take[b]) ? j : b), -1); if (k < 0 || take[k] >= 0.95 * aim) break; let best = null;
		for (const c of fields[k].q) { const d = far(c, starts[k]); if (body[c] || steps[c] || road(c) || d < 5) continue; const l = r9(c), near = l.filter(n => n !== c && body[n]).length; if (near > 2) continue; const v = Math.min(4, l.filter(n => wall[n]).length) + (near ? 0.6 : 0) + 2.5 * rng() - Math.abs(d - 13) / 9; if (!best || v > best.v) best = { v, c }; }
		if (!best || best.v < 0) { full[k] = true; continue; }
		const i = from.findIndex(t => take[k] + t.value <= 1.12 * aim); if (i < 0) { full[k] = true; continue; } const t = from.splice(i, 1)[0], c = t.v[0]; move(t.o, best.c % W - c % W, ((best.c / W) | 0) - ((c / W) | 0)); body[c] = 0; body[best.c] = 1; t.v[0] = best.c; take[k] += t.value; out.moved++; }
	out.takes = take.map((v, j) => [was[j], v]); return out;
}
/** The levels of the stacks at the ways out of the starts' lands of a map (freeof.js reads the originals with it): gates as above, level(o). */
function gateLevels({ W, H, objects, gates, dry, level }) { const g = []; ownStacks({ W, H, objects, gates, dry, levels: [1, 0, 0, 0, 0, 0, 0], places: false, rng: () => 0, free: 0, most: 0, setLevel: () => {}, seen: (o, w) => { if (w >= 5) g.push(level(o)); } }); return g; }
module.exports = { moreFree, ownStacks, gateLevels, ground, valueOf };
