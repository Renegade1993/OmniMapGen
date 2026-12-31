'use strict';
/**
 * Keymaster pockets (S340, the player 2026-11-19: "I would also like to have even a smattering of maps where there are keymasters like the oldschool maps").
 * 87 of the 161 original scenario files carry keymaster tents (tents 1 / 3 / 6 on those, border guards 0 / 2 / 5, colours 1 / 3 / 5: 10th, median and
 * 90th percentile), usually as a closed area whose doorway is shut by border guards of one colour and whose tent stands elsewhere on the map.
 *
 * A pocket: one zone that is not a player's, has no portal or gate, and has a few tiles where a hero can step across its border. Border guards of one
 * colour take every such tile (a monster standing on one is taken off it), so no step into or out of the zone is left; a tent of the same colour
 * stands on open ground in another zone that every start reaches without entering the pocket, and the starts reach each other without entering it.
 * Each start reaches the tent, and the middle of the map, without entering another start's zone either (the player, S638: "I swore the only path through to the
 * rest of the map was through another player's area"): the area is never the only way out of a start's zone (S042, 2026-12-21: 72x72 eight players
 * seed 7, two starts shut in behind 8 border guards with the tent on the far side).
 * Anything that fails is left out, so the map is made without the pocket (digest 38: a map is never refused for want of one, and no player is shut off
 * a tent). It runs at the end of generate.js, after every pass that judges what is reachable, on one-level maps; a map of two levels gets none yet.
 * VMAPGEN_KEYMASTERS=0 turns it off.
 */
const { blockingCells, visitableCells } = require('./content');
const { middleBiome } = require('./biomes');

const COLOURS = ['lblue', 'green', 'red', 'dblue', 'brown', 'purple', 'white', 'black'];
const TENT = i => ({ animation: `AVXkey${i}0`, editorAnimation: '', mask: ['VVV', 'VBA'], visitableFrom: ['---', '+-+', '+++'] });
const GUARD = i => ({ animation: `AVXbor${i}0`, editorAnimation: '', mask: ['VV', 'VA'], visitableFrom: ['+++', '+-+', '+++'] });
const entry = (type, x, y, tpl, subtype) => ({ instanceName: `${type}_${x}_${y}_0`, l: 0, x, y, type, subtype, template: tpl });
const PASS = /^(resource|randomResource|treasureChest|campfire|randomArtifact|artifact|pandoraBox|spellScroll|prison|seaChest|flotsam|monster|randomMonster)/;
const N8 = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const N4 = [[0, -1], [-1, 0], [1, 0], [0, 1]];

// only: the lands a planned map has set aside for it (S752), most: the border tiles that may be shut, clear: { can(tile), cut(tiles) } its scenery that may go for the tent, used: is told the lands that were shut
function addKeymasterPockets({ objects, plans, W, H, starts, rng, count, only = null, most = 10, clear = null, used = new Set() }) {
	if (process.env.VMAPGEN_KEYMASTERS === '0' || !(count >= 1) || plans.length !== 1 || !plans[0].zone || !plans[0].classes) return null;
	const pl = plans[0], zone = pl.zone, water = pl.p && pl.p.water, openMask = pl.openMask, road = pl.roadCells || new Set();
	const colours = COLOURS.map((c, i) => i).sort(() => rng() - 0.5);
	const out = [];
	for (let n = 0; n < Math.min(3, count); n++) {
		const why = {};
		const occ = new Uint8Array(W * H), pass = new Uint8Array(W * H), at = new Map();
		for (const o of objects) {
			if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
			for (const [x, y] of blockingCells(o.template, o.x, o.y)) {
				if (x < 0 || y < 0 || x >= W || y >= H) continue;
				const c = y * W + x;
				occ[c] = 1;
				if (PASS.test(o.type)) { pass[c] = 1; at.set(c, o); }
			}
		}
		const walk = c => (!occ[c] || pass[c]) && !(water && water[c]) && (!openMask || openMask[c]);
		const inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
		// zones with their tiles, objects and the tiles where a step crosses their border
		const tiles = new Map(), cross = new Map();
		for (let c = 0; c < W * H; c++) if (zone[c] >= 0) { if (!tiles.has(zone[c])) tiles.set(zone[c], []); tiles.get(zone[c]).push(c); }
		for (let c = 0; c < W * H; c++) {
			const z = zone[c];
			if (z < 0 || !walk(c)) continue;
			const x = c % W, y = (c / W) | 0;
			for (const [dx, dy] of N8) {
				const u = x + dx, v = y + dy;
				if (!inMap(u, v)) continue;
				const d = v * W + u;
				if (zone[d] >= 0 && zone[d] !== z && walk(d)) { if (!cross.has(z)) cross.set(z, new Set()); cross.get(z).add(c); break; }
			}
		}
		const startZones = new Set((starts || []).map(s => zone[s.y * W + s.x]));
		const hasLink = new Set();
		for (const o of objects) if ((o.l || 0) === 0 && /^(monolith|subterraneanGate|randomTown|town)/.test(String(o.type))) { const z = zone[o.y * W + o.x]; if (z >= 0) hasLink.add(o.type.startsWith('monolith') || o.type.startsWith('sub') ? z + ':portal' : z + ':town'); }
		const objsIn = new Map();
		for (const o of objects) if ((o.l || 0) === 0 && o.template) { const z = zone[Math.max(0, Math.min(H - 1, o.y)) * W + Math.max(0, Math.min(W - 1, o.x))]; objsIn.set(z, (objsIn.get(z) || 0) + 1); }
		const cands = [];
		for (const [z, ts] of tiles) {
			const X = cross.get(z);
			if (only && !only.has(z)) continue;
			if (!X || X.size < 1 || X.size > most) { why.border = (why.border || 0) + 1; continue; }
			if (pl.classes[z] === 'player' || startZones.has(z) || hasLink.has(z + ':portal')) { why.zone = (why.zone || 0) + 1; continue; }
			if (ts.length < (only ? 90 : 150) || ts.length > 0.35 * W * H) { why.size = (why.size || 0) + 1; continue; }
			if (used.has(z)) continue;
			// not next to a pocket already made
			let near = false;
			for (const c of X) for (const [dx, dy] of N8) { const u = (c % W) + dx, v = ((c / W) | 0) + dy; if (inMap(u, v) && used.has(zone[v * W + u])) near = true; }
			if (near) continue;
			// a crossing tile that holds anything but a monster is left alone
			// (on a planned map up to six things to pick up may lie there: they move into the area, off its border)
			let bad = false;
			const lying = new Map(), room = [];
			for (const c of X) if (occ[c] && !(at.get(c) && /^(monster|randomMonster)/.test(at.get(c).type))) { if (clear && at.get(c) && at.get(c).type !== 'prison') lying.set(c, at.get(c)); else bad = true; }
			if (lying.size && !bad) for (const c of ts) { const x = c % W, y = (c / W) | 0; if (!road.has(c) && !occ[c] && walk(c) && !X.has(c) && N8.every(([dx, dy]) => !inMap(x + dx, y + dy) || !X.has((y + dy) * W + x + dx)) && room.every(d => Math.max(Math.abs(d % W - x), Math.abs(((d / W) | 0) - y)) > 1)) room.push(c); }
			if (bad || lying.size > Math.min(6, room.length)) { why.occupied = (why.occupied || 0) + 1; continue; }
			cands.push({ z, X: [...X], lying, room, score: (objsIn.get(z) || 0) + rng() * 5 });
		}
		cands.sort((a, b) => b.score - a.score);
		let done = false;
		for (const cd of cands.slice(0, 12)) {
			const Zt = new Set(tiles.get(cd.z));
			// the starts reach each other and one tent spot without entering the pocket (4-step moves over walkable tiles); `own`: nor any start's zone but this one
			const flood = (sx, sy, own, no = null, yes = null) => {   // no: tiles shut besides; yes: tiles to be cleared
				const seen = new Uint8Array(W * H), q = [];
				const s = sy * W + sx;
				const barred = c => (no && no.has(c)) || Zt.has(c) || used.has(zone[c]) || (own !== undefined && zone[c] !== own && (startZones.has(zone[c]) || pl.classes[zone[c]] === 'player'));
				if (!inMap(sx, sy) || !walk(s) || barred(s)) return null;
				seen[s] = 1; q.push(s);
				for (let i = 0; i < q.length; i++) {
					const c = q[i], x = c % W, y = (c / W) | 0;
					for (const [dx, dy] of N8) {
						const u = x + dx, v = y + dy;
						if (!inMap(u, v)) continue;
						const d = v * W + u;
						if (seen[d] || !(walk(d) || (yes && yes.has(d))) || barred(d)) continue;
						seen[d] = 1; q.push(d);
					}
				}
				return seen;
			};
			const reach = (starts || []).map(s => flood(s.x, s.y + 1) || flood(s.x - 1, s.y + 1) || flood(s.x + 1, s.y + 1));
			if (!reach.length || reach.some(r => !r)) { why.start = (why.start || 0) + 1; continue; }
			// the starts all in one piece with the pocket shut
			const first = reach[0];
			if ((starts || []).some(s => !(first[(s.y + 1) * W + s.x] || first[(s.y + 1) * W + s.x - 1] || first[(s.y + 1) * W + s.x + 1]))) { why.apart = (why.apart || 0) + 1; continue; }
			// and each start on its own, out of every other start's zone, still gets to the middle (the zone nearest the centre that is no start's and not the pocket)
			const mid = middleBiome(zone, W, H, water, new Set(tiles.keys()), z => z === cd.z || startZones.has(z) || pl.classes[z] === 'player');
			const ownWay = (starts || []).map(s => { const z = zone[s.y * W + s.x]; return flood(s.x, s.y + 1, z) || flood(s.x - 1, s.y + 1, z) || flood(s.x + 1, s.y + 1, z); });
			if (mid < 0 || ownWay.some(r => !r || !tiles.get(mid).some(c => r[c]))) { why.shutsIn = (why.shutsIn || 0) + 1; continue; }
			// and to half of the open ground that is no other start's, the areas shut so far counted as shut (S638, the Checker's bar): a map's largest area shut left two
			// starts 48 and 49 percent (Classic 72x72 three players seed 11)
			const half = (starts || []).every((s, i) => {
				const mine = zone[s.y * W + s.x]; let all = 0, got = 0;
				for (let c = 0; c < W * H; c++) if (zone[c] >= 0 && walk(c) && (zone[c] === mine || !(startZones.has(zone[c]) || pl.classes[zone[c]] === 'player'))) { all++; if (ownWay[i][c]) got++; }
				return got >= 0.5 * all;
			});
			if (!half) { why.half = (why.half || 0) + 1; continue; }
			// a tent on open ground of another zone, a ring of free tiles round it, reached from every start
			const ci = colours[n % colours.length], tpl = TENT(ci);
			const spots = [];
			for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
				const z = zone[y * W + x];
				if (z < 0 || z === cd.z || startZones.has(z) || pl.classes[z] === 'player') continue;
				// the tent's six cells and the tile in front of its door, free of objects and roads, all in the one zone
				let ok = true;
				for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -2; dx <= 0 && ok; dx++) {
					const c = (y + dy) * W + x + dx;
					if (occ[c] || road.has(c) || zone[c] !== z || (water && water[c]) || (openMask && !openMask[c])) ok = false;
				}
				if (ok && first[(y + 1) * W + x] && ownWay.every(r => r[(y + 1) * W + x])) spots.push([x, y]);
			}
			// a planned map's lands are full: where nothing is open enough the tent gets a glade, the one with the fewest pieces of scenery to cut, beside ground every start walks to
			const glades = []; if (clear) {
				const beside = (r, c) => !!r[c] || N8.some(([dx, dy]) => inMap((c % W) + dx, ((c / W) | 0) + dy) && !!r[c + dy * W + dx]);
				for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
					const z = zone[y * W + x], cells = []; if (z < 0 || z === cd.z || startZones.has(z) || pl.classes[z] === 'player' || used.has(z)) continue;
					// its two tiles and the two before them go free, a road may run before it; behind it and beside it the trees stay
					let ok = true; for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -2; dx <= 0 && ok; dx++) { const c = (y + dy) * W + x + dx, own = dx > -2 && dy >= 0; if ((road.has(c) && !(own && dy === 1)) || (own && zone[c] !== z) || (water && water[c]) || (openMask && !openMask[c]) || (occ[c] && !clear.can(c))) ok = false; else if (own && occ[c]) cells.push(c); }
					if (ok && beside(first, (y + 1) * W + x) && ownWay.every(r => beside(r, (y + 1) * W + x))) glades.push([cells.length + rng(), x, y, cells]);
				}
				glades.sort((a, b) => a[0] - b[0]);
			}
			if (!spots.length && !glades.length) { why.tent = (why.tent || 0) + 1; continue; }
			// the tent is a wall to a hero: it takes the last way in to nothing (heroways.js; a bank at (32,3) whose one open door tile was the tent's own, Classic 72 three players, 2026-12-24)
			const hero = require('./heroways').heroWays({ W, H, objects: objects.filter(o => (o.l || 0) === 0), C: require('./content'), ground: c => zone[c] >= 0 && !(water && water[c]) && !(openMask && !openMask[c]), water: water ? c => !!water[c] : null });
			// and it may not part the starts: the walk above begins at every town at once, so a tent in the last way between two halves of the map, each with its towns, lost nobody anything (Classic 108x108 four players seed 1, 2026-12-26: two starts on either side of it, the
			// tent out of reach of two). With the tent there every start still comes to all others, and on its own way to the tent and to the middle
			const doorOf = (r, s) => r[(s.y + 1) * W + s.x] || r[(s.y + 1) * W + s.x - 1] || r[(s.y + 1) * W + s.x + 1], fits = (x, y, cells) => {
				if (hero.loses([y * W + x - 1, y * W + x])) return false; const no = new Set([y * W + x - 1, y * W + x]), yes = new Set(cells), from = (s, own) => flood(s.x, s.y + 1, own, no, yes) || flood(s.x - 1, s.y + 1, own, no, yes) || flood(s.x + 1, s.y + 1, own, no, yes), all = from(starts[0]);
				return !!all && !!all[(y + 1) * W + x] && starts.every(s => doorOf(all, s)) && starts.every(s => { const r = from(s, zone[s.y * W + s.x]); return r && r[(y + 1) * W + x] && tiles.get(mid).some(c => r[c]); }); };
			// the open spots from a drawn one on, then the glades, the fewest pieces to cut first
			const at0 = (rng() * spots.length) | 0; let spot = spots.map((_, i) => spots[(at0 + i) % spots.length]).slice(0, 60).find(([x, y]) => fits(x, y, [])), glade = null;
			if (!spot) { glade = glades.slice(0, 60).find(([, x, y, cells]) => fits(x, y, cells)); if (glade) { clear.cut(glade[3]); spot = [glade[1], glade[2]]; } }
			if (!spot) { why.tent = (why.tent || 0) + 1; continue; }
			const [tx, ty] = spot;
			// shut the pocket: a border guard on every crossing tile, the monster that stood on one taken off
			const guard = GUARD(ci), colour = COLOURS[ci];
			for (const [c, o] of cd.lying) { const to = cd.room.splice((rng() * cd.room.length) | 0, 1)[0]; o.x += to % W - c % W; o.y += ((to / W) | 0) - ((c / W) | 0); o.instanceName = `${o.type}_${o.x}_${o.y}_0`; at.delete(c); }
			// one guard to a way in (S824: two stood one behind the other on one road): the tiles beside the guard's are shut with scenery, and of two road tiles in a row the outer one stays open where what leads past the guard from it can be shut
			const spare = new Set(), outs = new Set(); if (clear && clear.shut) {
				const X = new Set(cd.X), round = c => N8.filter(([dx, dy]) => inMap(c % W + dx, ((c / W) | 0) + dy)).map(([dx, dy]) => c + dy * W + dx), open = c => walk(c) && !occ[c], met = new Set();
				const whole = (g, no) => { const go = less => { const q = [g], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const u of round(q[h])) if (Zt.has(u) && walk(u) && !less.has(u) && !X.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } return seen; }, was = go(new Set()), now = go(no); return [...was].every(c => no.has(c) || now.has(c)); };
				for (const s of cd.X) { if (met.has(s)) continue; const l = [s]; met.add(s); for (let h = 0; h < l.length; h++) for (const u of round(l[h])) if (X.has(u) && !met.has(u)) { met.add(u); l.push(u); } if (l.length < 2 || l.length > 4) continue; let found = false;
					for (const g of [...l].sort((p, q) => road.has(q) - road.has(p))) { const no = new Set(), rest = l.filter(c => c !== g); let ok = true;
						for (const r of rest) { if (!road.has(r)) { if (at.get(r) || cd.lying.has(r)) ok = false; no.add(r); continue; } for (const u of round(r)) if (Zt.has(u) && !X.has(u) && walk(u)) { if (road.has(u) || !open(u)) ok = false; no.add(u); } }
						if (!ok || no.size > 3 || !whole(g, no)) continue; found = true; const shut1 = new Set([...no].filter(c => clear.shut(c))); for (const r of rest) if (shut1.size === no.size || shut1.has(r)) { spare.add(r); if (!no.has(r)) outs.add(r); } break; }
					// a road that leaves aslant, or beside a second way: each tile besides the guard's lies on the area's side of it (what leads out from it is shut) or on the outer side (what leads in to it is). Three guards stood in a row on seed 649725946 at 64,10 to 64,12
					if (found) continue; const outer = c => !Zt.has(c) && walk(c), holds = (g, no, may) => { const go = less => { const q = [g], seen = new Set(q); for (let h = 0; h < q.length; h++) for (const u of round(q[h])) if (may(u) && !less.has(u) && !seen.has(u)) { seen.add(u); q.push(u); } return seen; }, now = go(no); return [...go(new Set())].every(c => no.has(c) || now.has(c)); };
					let best = null; for (const g of l) { const rest = l.filter(c => c !== g), inside = (m, i) => !!(m >> i & 1); for (let m = 0; m < 1 << rest.length; m++) { const no = new Set(); let ok = true;
						rest.forEach((r, i) => { for (const u of round(r)) { if (inside(m, i) ? outer(u) : Zt.has(u) && !X.has(u) && walk(u)) { if (road.has(u) || (!open(u) && !(at.get(u) && /^(monster|randomMonster)/.test(at.get(u).type)))) ok = false; no.add(u); } if (rest.some((q, j) => q === u && inside(m, j) !== inside(m, i))) ok = false; } });
						if (ok && no.size <= 3 && (!best || no.size < best.no.size) && holds(g, no, u => (Zt.has(u) && !X.has(u) && walk(u)) || rest.some((r, i) => r === u && inside(m, i))) && holds(g, no, u => outer(u) || rest.some((r, i) => r === u && !inside(m, i)))) best = { g, no, rest, out: rest.filter((r, i) => !inside(m, i)) }; } }
					// a stack on a tile that is shut goes, as those on the border's own tiles do
					if (best) { for (const c of best.no) { const o = at.get(c); if (!o) continue; for (const list of [objects, pl.objects]) { const i = list ? list.indexOf(o) : -1; if (i >= 0) list.splice(i, 1); } at.delete(c); occ[c] = 0; pass[c] = 0; } if ([...best.no].filter(c => clear.shut(c)).length === best.no.size) { for (const r of best.rest) spare.add(r); for (const r of best.out) outs.add(r); } } } }
			// what lies before the guard is no part of the area any more, but of the land the way comes from (108x108 seed 3: two road tiles before the guard at 16,63 were counted as an open pocket)
			for (let k = 0; k < 3 && outs.size; k++) for (const c of [...outs]) { const u = N8.filter(([dx, dy]) => inMap(c % W + dx, ((c / W) | 0) + dy)).map(([dx, dy]) => c + dy * W + dx).find(d => zone[d] >= 0 && zone[d] !== cd.z && walk(d)); if (u !== undefined) { zone[c] = zone[u]; outs.delete(c); } }
			for (const c of cd.X) {
				const m = at.get(c);
				if (m) { const i = objects.indexOf(m); if (i >= 0) objects.splice(i, 1); const j = pl.objects ? pl.objects.indexOf(m) : -1; if (j >= 0) pl.objects.splice(j, 1); }
				// at the upper or left edge its picture would cross the edge (R65): scenery shuts the tile where another one has the guard
				if ((!(c % W) || c < W) && clear && clear.shut && cd.X.some(q => q % W && q >= W) && clear.shut(c)) continue;
				if (spare.has(c)) continue;
				const g = entry('borderGuard', c % W, (c / W) | 0, guard, colour);
				objects.push(g); if (pl.objects) pl.objects.push(g);
			}
			const t = entry('keymasterTent', tx, ty, tpl, colour);
			objects.push(t); if (pl.objects) pl.objects.push(t);
			used.add(cd.z);
			out.push(`${colour}: pocket zone ${cd.z} (${Zt.size} tiles) shut by ${cd.X.filter(c => objects.some(o => o.type === 'borderGuard' && o.y * W + o.x === c)).length} border guard(s) on ${cd.X.length} tile(s), tent (${tx},${ty})`);
			done = true;
			break;
		}
		if (!done) { out.push(`pocket ${n + 1} found no place ${JSON.stringify(why)}`); break; }
	}
	return out.length ? out.join('; ') : null;
}

/**
 * The ways into a planned map's area (S752): where its border is open, one way of one tile stays for each land beside it (or of to: Set), at the way cut for it (at: tiles) or else the narrowest; the rest is to be shut with scenery, or the area
 * is fenced by a row of eighteen border guards (72x72, seeds 700205 and 700211; the originals have 3.5 to a map). Returns { keep: Set, close: [tile] }.
 */
function doorsOf({ W, H, zone, z, open, at = [], to = null }) {
	const near = c => N8.map(([dx, dy]) => { const x = (c % W) + dx, y = ((c / W) | 0) + dy; return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; }).filter(d => d >= 0), far = (a, b) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));
	const X = new Map(), groups = [], seen = new Set(), keep = new Set();
	for (let c = 0; c < W * H; c++) if (zone[c] === z && open(c)) { const n = new Set(near(c).filter(d => zone[d] >= 0 && zone[d] !== z && open(d)).map(d => zone[d])); if (n.size) X.set(c, n); }
	for (const c0 of X.keys()) { if (seen.has(c0)) continue; const g = [c0]; seen.add(c0); for (let h = 0; h < g.length; h++) for (const d of near(g[h])) if (X.has(d) && !seen.has(d)) { seen.add(d); g.push(d); } groups.push(g); }
	for (const n of new Set([...X.values()].flatMap(t => [...t]))) {
		if (to && !to.has(n)) continue;
		const of = groups.map(g => g.filter(c => X.get(c).has(n))).filter(g => g.length); if (of.flat().some(c => keep.has(c))) continue;
		const cut = g => (at.some(a => g.some(c => far(a, c) <= 3)) ? 0 : 1), g = of.sort((a, b) => cut(a) - cut(b) || a.length - b.length)[0], off = a => g.reduce((s, c) => s + far(a, c), 0), mid = g.slice().sort((a, b) => off(a) - off(b))[0];
		keep.add(mid);   // one tile: the originals have one border guard to a color almost everywhere, a way of two had two (649725946: six round one land)
	}
	return { keep, close: [...X.keys()].filter(c => !keep.has(c)) };
}

module.exports = { addKeymasterPockets, doorsOf, COLOURS };
