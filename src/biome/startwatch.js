/**
 * startwatch.js - the ground round a start castle is watched as on the template's original scenario (S829; the player, 2026-12-27: "generally looking good, but ours looks rich"; template-settings.json `startRing`).
 *
 * On the scenario Golems Aplenty six to nine stacks stand within ten tiles of a castle, over the mines and the treasure of the ring from seven tiles out; ours had four, and more than twice the mines and treasure lay free. So a
 * few stacks more go there, each before things that nothing guards yet: where its ring shuts every way into two pieces of loose treasure or a mine. The sawmill and the ore pit stay free (S086 R57), no road and no gate comes under
 * a stack, every other building keeps a way in, and the ground a hero walks without a fight stays in one piece.
 *
 * Even starts: each new stack takes something from its start's free take (the table of plan.js evenStartTakes). The richest start is served first, and a place
 * counts only while its start keeps nearly as much as the richest other one, or loses nothing by it: a stack of the ring may stand past the border too, in a land that is no start's.
 * At the end a start may still be far poorer than the others (74 free tiles against 160 to 230 on seed 872453, each stack round it on a border or at its gold mine, and no ground to bring loot to): then the richest hand loose pieces on
 * to the lands that are no start's, one at a time, the farthest from the castle first, until the poorest has EVEN of the richest.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');
const { staysJoined } = require('./openfield'), { heapAt } = require('./lootnooks');

const { valueOf, LOOSE, OWN } = require('./freetake'), STACK = /^(monster|randomMonster)/;
/** A pickup whose template names no sides is entered from all of them. */
const D8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
/** A start's free take stays at this share of the richest's and more (plan.js evenStartTakes evens to 0.85). */
const EVEN = 0.87, CLOSE = 3;

/**
 * gates: [[x, y]] of the starts' castles; ground(c), road(c), zone(c) as everywhere; worth(stack): its strength. want: { stacks, within, from }. post(like, x, y): sets a stack like `like` whose tile is (x, y); lay(c): a tile of scenery; move(o, dx, dy): puts a piece down so many tiles on;
 * veiled(c): a tile behind a castle as it is drawn, where nobody sees a stack; trade(a, b): two pieces change places; lessen(o): writes a chest as a random pile; become(o): writes a random pile as a chest, the last evening, on the finished objects: a chest is worth two piles, and the scenario has more chests and fewer piles round a castle than ours. Returns { posted, closed, handed, turned, starts: [[stacks before, after, free take before, after], ...] }.
 */
function watchStarts({ W, H, objects, gates, ground, road, zone, worth, want, post, lay, move = null, become = null, lessen = null, trade = null, veiled = () => false, rng }) {
	const N = W * H, at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), far = (c, [x, y]) => Math.max(Math.abs(c % W - x), Math.abs(((c / W) | 0) - y));
	const ringOf = c => { const x = c % W, y = (c / W) | 0, r = []; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const n = at(x + a, y + b); if (n >= 0) r.push(n); } return r; };
	const wall = new Uint8Array(N), ring = new Uint8Array(N), never = new Uint8Array(N), lootAt = new Uint8Array(N), stacks = [], things = [], doors = [], gold = [], ownWays = [];
	for (let c = 0; c < N; c++) { if (!ground(c)) wall[c] = 1; if (road(c)) never[c] = 1; }
	for (const o of objects) {
		if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
		const v = visitableCells(o.template, o.x, o.y).map(([x, y]) => at(x, y)).filter(c => c >= 0), own = blockingCells(o.template, o.x, o.y).map(([x, y]) => at(x, y)).filter(c => c >= 0);
		if (STACK.test(o.type)) { const c = v[0] === undefined ? at(o.x, o.y) : v[0]; stacks.push({ o, c }); for (const n of ringOf(c)) ring[n] = 1; continue; }
		const pickup = REMOVABLE_TYPES.has(o.type) && !oneSided(o), body = new Set([...own, ...v]), dirs = allowedDirs(o.template), ways = [...new Set(v.flatMap(c => (dirs.length || !pickup ? dirs : D8).map(([a, b]) => at(c % W + a, ((c / W) | 0) + b))))].filter(c => c >= 0 && !body.has(c));
		if (o.type === 'mine' && OWN.test(o.subtype)) ownWays.push(ways);
		if (o.type === 'mine' && o.subtype === 'goldMine') gold.push(ways); if (pickup) for (const c of body) lootAt[c] = 1; else for (const c of body) wall[c] = 1;
		if ((pickup && LOOSE.test(o.type)) || (o.type === 'mine' && !OWN.test(o.subtype))) things.push({ o, ways, tiles: [...body], door: v, loose: pickup });
		else if (!pickup && ways.length) { if (/^(town|randomTown|monolith|subterraneanGate|borderGate|garrison)/.test(o.type) || (o.type === 'mine')) for (const c of ways) never[c] = 1; else doors.push(ways); }
	}
	for (const [x, y] of gates) for (let b = 0; b <= 3; b++) for (let a = -1; a <= 1; a++) { const c = at(x + a, y + b); if (c >= 0) never[c] = 1; }
	const open = c => !wall[c], calm = c => !wall[c] && !ring[c], ways = t => t.ways.filter(open), watched = t => !t.loose && !t.door.some(c => !ring[c]), free = t => ways(t).some(calm) && !watched(t) && (!t.loose || !t.tiles.some(c => ring[c]));   // watched: a mine whose door lies in a stack's ring, as biome/freetake.js counts
	const flood = ([x, y]) => { const s = at(x, y + 1), seen = new Uint8Array(N), q = []; if (s >= 0 && calm(s)) { seen[s] = 1; q.push(s); } for (let h = 0; h < q.length; h++) for (const n of ringOf(q[h])) if (!seen[n] && calm(n)) { seen[n] = 1; q.push(n); } return seen; };
	const takeOf = g => { const seen = flood(g); return things.filter(t => (t.loose ? t.tiles.some(c => seen[c]) : t.ways.some(c => seen[c]) && !watched(t))).reduce((s, t) => s + valueOf(t.o), 0); };
	// the strength of what already stands on the starts' lands, the weaker half: the new ones are like these, the same place in the row for every start
	const lands = new Set(gates.map(([x, y]) => zone(at(x, y)))), models = stacks.filter(s => lands.has(zone(s.c)) && worth(s.o) > 0 && s.o.options && s.o.options.amount).map(s => [worth(s.o), s.o]).sort((a, b) => a[0] - b[0]).map(v => v[1]), weak = models.slice(Math.floor(models.length * 0.15), Math.max(1, Math.ceil(models.length * 0.5)));
	const DEAR = /^(randomArtifactMajor|randomArtifactRelic|artifact|spellScroll|pandoraBox)$/, dearAt = new Set(); for (const o of objects) if ((o.l || 0) === 0 && DEAR.test(o.type) && o.template) for (const [x, y] of visitableCells(o.template, o.x, o.y)) dearAt.add(at(x, y));
	const dearBy = t => ringOf(t.tiles[0]).some(n => dearAt.has(n)), shut1 = t => ringOf(t.tiles[0]).some(n => dearAt.has(n)), wide = c => { const seen = new Set([c]), q = [c]; for (let h = 0; h < q.length && q.length < 60; h++) for (const n of ringOf(q[h])) if (!seen.has(n) && calm(n)) { seen.add(n); q.push(n); } return q.length >= 60; };
	const count = g => stacks.filter(s => far(s.c, g) <= want.within).length, S = gates.map(g => ({ g, z: zone(at(...g)), had: count(g), was: takeOf(g), take: 0, new: 0, done: false })); for (const s of S) s.take = s.was;
	const out = { posted: 0, closed: 0, handed: 0, turned: 0, traded: 0, starts: [] }, front = new Set(doors.flat()), homes = new Set(S.map(s => s.z));
	/** Whether start s keeps four fifths of the ground it walks without a fight, 110 tiles at the least, and its sawmill and ore pit, with this stack: before a mine one may part the ground, as on the scenario, where the stacks stand in the ways. */
	const keepsWalk = (s, mine, close) => {
		const was = flood(s.g), put = mine.filter(n => !ring[n]); for (const n of put) ring[n] = 1; for (const n of close) wall[n] = 1; const now = flood(s.g); for (const n of put) ring[n] = 0; for (const n of close) wall[n] = 0;
		let a = 0, b = 0; for (let c = 0; c < N; c++) { a += was[c]; b += now[c]; } return b >= Math.max(110, 0.8 * a) && ownWays.every(w => !w.some(c => was[c]) || w.some(c => now[c]));
	};
	/** The places where a stack would shut something for start s, the fitting ones first: [[fit, tile, scenery tiles], ...]. */
	const places = (s, { from, within, seek, mineOnly = false }) => {
		const found = [];
		for (let c = 0; c < N; c++) {
			const d = far(c, s.g); if (d < from || d > within || (zone(c) !== s.z && homes.has(zone(c))) || wall[c] || never[c] || lootAt[c] || ring[c] || veiled(c)) continue;
			const mine = ringOf(c); if (mine.some(n => never[n]) || mine.some(n => ring[n] && stacks.some(q => ringOf(q.c).includes(n) && far(q.c, [c % W, (c / W) | 0]) <= 1))) continue;
			// a gold mine has one stack, not two (R42)
			if (gold.some(w => w.some(n => ring[n]) && w.some(n => mine.includes(n)))) continue;
			// no treasure under its picture: the tiles left of it and above
			if ([c - 1, c - W, c - W - 1].some(n => n >= 0 && lootAt[n])) continue;
			// what this stack would shut, with at most CLOSE tiles past its ring closed by scenery, as the makers closed a nook with a tree
			const has = new Set(mine), close = new Set(), shut = []; for (const t of things) {
				if (!free(t) || (t.loose && !t.tiles.some(n => far(n, [c % W, (c / W) | 0]) <= 2))) continue; const w = ways(t); if (!w.some(n => has.has(n))) continue;
				const gap = w.filter(n => !has.has(n) && !ring[n] && !lootAt[n] && !close.has(n)); if (close.size + gap.length > CLOSE || gap.some(n => never[n] || front.has(n) || !ground(n))) continue; for (const n of gap) close.add(n); shut.push(t);
			}
			if (!shut.length) continue;
			// one cheap piece is enough: on the scenario a stack stands before a single pile too, and asked for two pieces a start stayed at three or four stacks of its seven for want of a place
			const mines = shut.filter(t => !t.loose).length, pieces = shut.length - mines; if (mineOnly && !mines) continue;
			// every other building keeps a way in without a fight, if it had one
			if (doors.some(w => w.some(n => has.has(n)) && w.some(calm) && !w.some(n => calm(n) && !has.has(n) && !close.has(n)))) continue;
			// nor does the scenery of this nook take the last way into a mine or a piece of treasure (R63: a tree beside a pile stood in the one way into a crystal cavern)
			if (close.size && things.some(t => { const w = ways(t); return w.some(n => close.has(n)) && !w.some(n => !close.has(n) && !lootAt[n]); })) continue;
			const pocket = new Set([...mine, ...close, ...shut.flatMap(t => t.tiles)]); if (!staysJoined({ W, H, open: n => calm(n) && !pocket.has(n), cells: [...pocket].filter(calm) }) && !(mineOnly && keepsWalk(s, mine, close))) continue;
			// a hero comes to the stack itself, and with the fight won to all behind it
			if (!mine.some(n => open(n) && !close.has(n) && ringOf(n).some(q => calm(q) && !pocket.has(q))) || (close.size && !staysJoined({ W, H, open: n => open(n) && !close.has(n), cells: [...close] }))) continue;
			const value = shut.reduce((v, t) => v + valueOf(t.o), 0), fit = -Math.abs(value - seek) / seek + 0.25 * Math.min(3, pieces + 1.5 * mines) + 0.2 * rng() - 0.08 * close.size; found.push([fit, c, [...close]]);
		}
		return found.sort((a, b) => b[0] - a[0]);
	};
	/** Sets a stack at the first of 25 places with which the start still takes enough: ok(take). Asked on the ground itself: what the start still walks to with the stack in place. */
	const set = (s, found, ok) => {
		for (const [, c, close] of found.slice(0, 25)) {
			const put = ringOf(c).filter(n => !ring[n]); for (const n of put) ring[n] = 1; for (const n of close) wall[n] = 1; const then = takeOf(s.g); for (const n of put) ring[n] = 0; for (const n of close) wall[n] = 0; if (!ok(then)) continue;
			const like = weak[(s.new * 2 + Math.floor(rng() * 2)) % weak.length]; if (!post(like, c % W, (c / W) | 0)) return false;
			for (const n of close) if (lay(n)) { wall[n] = 1; out.closed++; } stacks.push({ o: like, c }); for (const n of ringOf(c)) ring[n] = 1; if (far(c, s.g) <= want.within) s.new++; out.posted++; s.take = then; return true;
		}
		return false;
	};
	// want.free: [least, most] a start takes without a fight, as on the scenario, where no mine but the sawmill and the ore pit lies free (S829: 14,200 there, 28,800 here, 8,300 of it mines and 9,750 chests against 4,500). A stack before each mine
	// first, the richest start first; then its free chests change places with piles that lie behind a stack in its land; then stacks before what else lies free. Nothing is taken away
	const [least, most] = want.free || [0, Infinity];
	if (want.free) {
		const over = (above = most) => S.filter(q => !q.done && q.take > above).sort((a, b) => b.take - a.take)[0], again = () => { for (const q of S) q.done = false; };
		// a start already below the most gets its mines shut too, down to the least: there is no free mine on the scenario, and the piles and chests alone are worth its 14,200
		if (weak.length) for (let s, guard = 0; guard < 60 && (s = over(least)); guard++) if (!set(s, places(s, { from: 5, within: 20, seek: 4000, mineOnly: true }), t => t >= least)) s.done = true;
		again(); if (trade) for (let s, guard = 0; guard < 80 && (s = over()); guard++) {
			const own = flood(s.g), one = t => t.loose && t.tiles.length === 1, chest = things.filter(t => one(t) && t.o.type === 'treasureChest' && own[t.tiles[0]] && !dearBy(t)).sort((a, b) => far(b.tiles[0], s.g) - far(a.tiles[0], s.g)), pile = things.filter(t => one(t) && /^(resource|randomResource)$/.test(t.o.type) && (zone(t.tiles[0]) === s.z || (!homes.has(zone(t.tiles[0])) && far(t.tiles[0], s.g) <= 22)) && ring[t.tiles[0]] && !t.ways.some(c => own[c]) && !dearBy(t));
			let best = null; for (const a of chest.slice(0, 12)) for (const b of pile) { const gain = valueOf(a.o) - valueOf(b.o), e = Math.max(Math.abs(a.tiles[0] % W - b.tiles[0] % W), Math.abs(((a.tiles[0] / W) | 0) - ((b.tiles[0] / W) | 0))); if (gain > 0 && s.take - gain >= least && (!best || e - gain / 400 < best.e)) best = { a, b, e: e - gain / 400 }; }
			if (!best) { s.done = true; continue; }
			const { a, b } = best; trade(a.o, b.o); [a.tiles, a.ways, b.tiles, b.ways] = [b.tiles, b.ways, a.tiles, a.ways]; s.take = takeOf(s.g); out.traded++;
		}
		again(); if (weak.length) for (let s, guard = 0; guard < 60 && (s = over()); guard++) if (!set(s, places(s, { from: 5, within: 16, seek: s.take - (least + most) / 2 }), t => t >= least)) s.done = true;
		again();
	}
	for (let guard = 0; weak.length && guard < 60; guard++) {
		// the richest first; a start none of whose places keeps it even waits until another one has come down
		const s = S.filter(q => !q.done && q.had + q.new < want.stacks).sort((a, b) => b.take - a.take)[0]; if (!s) break; const top = Math.max(...S.filter(q => q !== s).map(q => q.take), 0);
		const level = Math.max(least, Math.min(...S.map(q => q.take)) * 0.9), left = want.stacks - s.had - s.new, seek = Math.max(1500, (s.take - level) / left);
		if (set(s, places(s, { from: want.from, within: want.within, seek }), t => (t >= EVEN * top && t >= least) || t >= s.take)) for (const q of S) q.done = false; else s.done = true;
	}
	// and a start that still finds more than the most: with no place left for a stack two starts stayed at 25,000 of a wanted 17,000, and the poorer ones were brought up to them (seed 880372, S829)
	const stuck = new Set(); if (move) for (let guard = 0; guard < 60; guard++) {
		const s = S.filter(q => !stuck.has(q)).sort((a, b) => b.take - a.take)[0], low = Math.min(...S.map(q => q.take)), much = s && s.take > most, floor = much ? Math.min(low, least) : low; if (!s || (!much && low >= EVEN * s.take)) break;
		const seen = S.map(q => flood(q.g)), own = seen[S.indexOf(s)], anyone = c => seen.some(m => m[c]), near2 = (c, d) => { const x = c % W, y = (c / W) | 0, r = []; for (let b = -d; b <= d; b++) for (let a = -d; a <= d; a++) { const n = at(x + a, y + b); if (n >= 0) r.push(n); } return r; };
		// never a piece that shuts a dear one in (R40) or keeps a stack busy (R46), nor one of the few close to the castle
		const give = things.filter(t => t.loose && t.tiles.length === 1 && own[t.tiles[0]] && !shut1(t) && !stacks.some(q => near2(q.c, 2).includes(t.tiles[0])) && s.take - valueOf(t.o) >= floor).sort((a, b) => far(b.tiles[0], s.g) - far(a.tiles[0], s.g));
		let done = false; for (const t of give.slice(0, 12)) {
			const from = t.tiles[0], g = ground(from); let best = -1, score = -Infinity;
			for (let c = 0; c < N; c++) {
				if (homes.has(zone(c)) || !calm(c) || lootAt[c] || never[c] || front.has(c) || anyone(c) || (t.o.type === 'campfire' && ground(c) !== g) || Math.max(Math.abs(c % W - from % W), Math.abs(((c / W) | 0) - ((from / W) | 0))) > 32 || S.some(q => far(c, q.g) <= want.within + 4)) continue;
				const e = ringOf(c), walls = e.filter(n => wall[n]).length, mates = e.filter(n => lootAt[n]).length; if (walls < 2 || mates > 2 || (want.most && mates && (h => h.heap > want.most.heap || h.row > want.most.row)(heapAt(c, n => lootAt[n] && n !== from, W, H)))) continue;
				const v = [0, 2.2, 1.2][mates] + 0.7 * Math.min(5, walls) - 0.06 * far(c, s.g) + 0.4 * rng(); if (v > score && wide(c) && staysJoined({ W, H, open: n => open(n) && n !== c, cells: [c] })) { score = v; best = c; }
			}
			// no such land in reach, as on a small map: then the poorest start itself gets the piece, on the ground it walks, off its castle's door (36x36 with four players, S829)
			if (best < 0 && low < EVEN * s.take) {
				const p = S.slice().sort((a, b) => a.take - b.take)[0], his = seen[S.indexOf(p)]; if (p !== s && s.take - valueOf(t.o) >= p.take) for (let c = 0; c < N; c++) {
					if (!his[c] || own[c] || !calm(c) || lootAt[c] || never[c] || front.has(c) || far(c, p.g) < 3 || (t.o.type === 'campfire' && ground(c) !== g)) continue;
					const e = ringOf(c), walls = e.filter(n => wall[n]).length, mates = e.filter(n => lootAt[n]).length; if (mates > 2 || (want.most && mates && (h => h.heap > want.most.heap || h.row > want.most.row)(heapAt(c, n => lootAt[n] && n !== from, W, H)))) continue;
					const v = 0.7 * Math.min(5, walls) + 0.1 * Math.min(8, far(c, p.g)) - mates + 0.4 * rng(); if (v > score && staysJoined({ W, H, open: n => calm(n) && n !== c, cells: [c] })) { score = v; best = c; }
				}
			}
			if (best < 0) continue; move(t.o, best % W - from % W, ((best / W) | 0) - ((from / W) | 0)); lootAt[from] = 0; lootAt[best] = 1; const [dx, dy] = [best % W - from % W, ((best / W) | 0) - ((from / W) | 0)];
			t.tiles = [best]; t.ways = t.ways.map(c => at(c % W + dx, ((c / W) | 0) + dy)).filter(c => c >= 0); for (const q of S) q.take = takeOf(q.g); out.handed++; done = true; break;
		}
		if (!done) stuck.add(s);
	}
	// and a start still above the most, whose loose pieces no other land near it could take, has its farthest chests written as random piles, half their worth (seed 848696: ten chests free, 18,000 to 20,000 a start; S829)
	if (lessen && want.free) for (const s of S) for (let guard = 0; guard < 20 && s.take > most; guard++) {
		const own = flood(s.g), o = things.filter(t => t.o.type === 'treasureChest' && t.tiles.length === 1 && own[t.tiles[0]] && s.take - valueOf(t.o) / 2 >= least).sort((a, b) => far(b.tiles[0], s.g) - far(a.tiles[0], s.g))[0]; if (!o) break;
		lessen(o.o); s.take = takeOf(s.g); out.lessened = (out.lessened || 0) + 1;
	}
	if (become) for (let guard = 0; guard < 60; guard++) {
		const s = S.slice().sort((a, b) => a.take - b.take)[0], top = Math.max(...S.map(q => q.take)); if (!s || s.take >= EVEN * top) break;
		const own = flood(s.g), o = things.filter(t => t.o.type === 'randomResource' && t.tiles.some(c => own[c])).sort((a, b) => far(b.tiles[0], s.g) - far(a.tiles[0], s.g))[0]; if (!o) break;
		become(o.o); s.take = takeOf(s.g); out.turned++;
	}
	out.starts = S.map(s => [s.had, s.had + s.new, s.was, s.take]); return out;
}

module.exports = { watchStarts };
