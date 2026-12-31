'use strict';
/**
 * showloot.js - what lies on the map is seen (the player, S731, a ring round one artifact a third hidden by a mountain; S616: "some loot items are too close to other objects and thus are too difficult to see"; October 4th: "multi-grid
 * creatures improperly placed clipping onto loot"). The passes that keep pickups clear of pictures run in the middle of the making; after them come the creatures' own pictures, the last scenery and the towns' new places, and on 21
 * Classic maps 77 pickups still lay a third or more under something (rulecheck R62 and R53, 2026-12-27). This runs once, on the objects as they will be written, for every template.
 *
 * A pickup a third or more hidden, in this order: the creature over it becomes another of its level and strength whose picture leaves it free; the pickup goes to a free tile within four, inside the ring of every stack that watched
 * it, with a way for a hero from the old tile to the new; the scenery over it is laid anew over the same blocked tiles from pieces of the same ground on this map that do not cover it. A cheap pickup that none of this helps goes, a
 * piece of scenery in its place where its tile shut something in; a dear one takes the place of a cheap one that lies in sight in the same land, behind stacks worth three quarters of its own at the least, and the cheap one goes; with
 * none of that it stays and is counted. After every change the dear loot round it is asked again: what was shut stays shut.
 * Then a dear piece with no stack beside it (the player, October 5th: "if i get fly ... i can just fly over tile blockers and clean these biomes out without fighting"; R41) changes places with a cheap one of its land inside the ring of a stack
 * strong enough for it, both in sight where they come to lie: the last guard pass had no tile for a stack of its own on 23 of 24 such piles of a Headquarters map, for another stood two tiles off.
 * Judged by the pixels the game draws, in its order (pictures.js). No random number is drawn, so nothing else on the map changes. Returns the counts.
 */
const D8 = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const PICKUP = /^(resource|randomResource|treasureChest|campfire|randomArtifact\w*|artifact|spellScroll|pandoraBox|seaChest|flotsam)$/, DEAR = /^(randomArtifactMajor|randomArtifactRelic|pandoraBox|spellScroll|artifact)$/, MON = /^(monster|randomMonster)/, TOWN = /^(town|randomTown)$/;
const FLOWN = /^(randomArtifactMajor|randomArtifactRelic|pandoraBox|artifact)$/, ALL = ['+++', '+-+', '+++'];
const HIDDEN = 1 / 3, CLEAR = 1 / 4, NEAR = 4, BEHIND = 0.24, HALF = 0.45, GONE = 0.75, UNSEEN = 0.9;

function showLoot(objects, { W, H, NL, C, pics, roots, ground, road, code, zone, swap = null, worth = () => 1, need = null, river = () => false, show = true, widen = false, townCover = null }) {
	const { blockingCells, visitableCells, allowedDirs } = C, out = { seen: 0, creature: 0, moved: 0, scenery: 0, gone: 0, traded: 0, left: 0, bare: 0, watched: 0, narrow: 0, widened: 0, mods: new Set(), names: [] };
	const inMap = (x, y) => x >= 0 && y >= 0 && x < W && y < H, order = new Map(objects.map((o, k) => [o, k])), dead = new Set(), born = [];
	for (let l = 0; l < NL; l++) {
		const here = objects.filter(o => (o.l || 0) === l && o.template && o.template.mask); if (!here.some(o => PICKUP.test(o.type) || (widen && MON.test(o.type)))) continue;
		// ---- the pictures: of each object its pixels by tile, and by tile who draws there
		const seenAs = new Map(), byTile = new Map(), cellsOf = o => new Set([...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)].map(c => c.join(',')));
		const look = (tpl, x, y, k, cells) => { const s = pics.spriteOf(tpl.animation, roots) || (pics.spriteOfInZip ? pics.spriteOfInZip(tpl.animation, roots) : null); return s && { cov: pics.coverage(x, y, s), x, y, z: tpl.zIndex || 0, k, hero: false, cells }; };
		const enter = o => { let d = look(o.template, o.x, o.y, order.get(o) ?? 1e9, cellsOf(o)); if (townCover && o.type === 'randomTown') { const cov = townCover(o.x, o.y); if (cov) d = { x: o.x, y: o.y, z: 0, k: order.get(o) ?? 1e9, hero: false, cells: cellsOf(o), cov }; /* as the game draws a player's castle; the stand-in has no picture of its own */ } if (!d) return; d.o = o; d.hero = o.type === 'hero'; seenAs.set(o, d); for (const t of d.cov.keys()) { if (!byTile.has(t)) byTile.set(t, new Set()); byTile.get(t).add(d); } };
		const leave = o => { const d = seenAs.get(o); if (d) for (const t of d.cov.keys()) byTile.get(t).delete(d); seenAs.delete(o); };
		for (const o of here) enter(o);
		/** How much of a picture lies under others: { share, by: who, the most first }. skip: one left out; plus: one more that would stand there. */
		const under = (me, { skip = null, plus = [] } = {}) => {
			let own = 0, all = 0, town = 0; const by = new Map();
			for (const [t, rows] of me.cov) {
				const u = new Uint32Array(32), put = d => { const r = d.cov.get(t); if (!r || !pics.drawnBefore(me, d)) return; let n = 0; for (let i = 0; i < 32; i++) { u[i] |= r[i]; n += pics.pop((rows[i] & r[i]) >>> 0); } if (n) by.set(d.o, (by.get(d.o) || 0) + n); };
				for (const d of byTile.get(t) || []) if (d.o !== me.o && d.o !== skip) put(d); for (const d of plus) put(d);
				for (let i = 0; i < 32; i++) { own += pics.pop(rows[i]); all += pics.pop((rows[i] & u[i]) >>> 0); }
			}
			for (const [o, n] of by) if (TOWN.test(o.type)) town += n;
			return { share: own ? all / own : 0, town: own ? town / own : 0, by: [...by].sort((a, b) => b[1] - a[1]).map(e => e[0]) };
		};
		// ---- the ground: what stands on a tile, the stacks' rings, the ways in
		const solid = new Map(), loot = new Map(), ring = new Map(), doors = new Set(), idx = (x, y) => y * W + x, stackAt = o => visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y];
		for (const o of here) {
			if (PICKUP.test(o.type) || o.type === 'prison') { for (const [x, y] of [...blockingCells(o.template, o.x, o.y), ...visitableCells(o.template, o.x, o.y)]) if (inMap(x, y)) loot.set(idx(x, y), o); continue; }
			if (MON.test(o.type)) { const [x, y] = stackAt(o); solid.set(idx(x, y), o); for (const [a, b] of [[0, 0], ...D8]) if (inMap(x + a, y + b)) { const c = idx(x + a, y + b); if (!ring.has(c)) ring.set(c, new Set()); ring.get(c).add(o); } continue; }
			for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inMap(x, y)) solid.set(idx(x, y), o);
			for (const [x, y] of visitableCells(o.template, o.x, o.y)) for (const [a, b] of [[0, 0], ...allowedDirs(o.template)]) if (inMap(x + a, y + b)) doors.add(idx(x + a, y + b));
		}
		const free = c => ground(l, c) && !solid.has(c), bare = c => free(c) && !loot.has(c), foot = c => ground(l, c) && (!solid.has(c) || MON.test(solid.get(c).type));
		const sides = o => visitableCells(o.template, o.x, o.y).flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => [x + a, y + b])).filter(([x, y]) => inMap(x, y)).map(([x, y]) => idx(x, y));
		/** Whether a dear piece can be taken past every stack. */
		const open = o => sides(o).some(c => bare(c) && !ring.has(c));
		const dearNear = (x, y) => here.filter(o => !dead.has(o) && (DEAR.test(o.type) || /^(creatureGenerator|prison)/.test(o.type)) && Math.max(Math.abs(o.x - x), Math.abs(o.y - y)) <= 5);
		const flown = o => { const [x, y] = [o.x, o.y]; return !!ring.get(idx(x, y)); };
		const pickNear = (x, y) => here.filter(o => PICKUP.test(o.type) && !dead.has(o) && seenAs.has(o) && Math.abs(o.x - x) <= 9 && Math.abs(o.y - y) <= 9);
		/** Whether the tile alone joins ground on two sides of it. */
		const joins = c => { const x = c % W, y = (c / W) | 0, left = D8.map(([a, b]) => [x + a, y + b]).filter(([u, v]) => inMap(u, v) && foot(idx(u, v))); let n = 0; while (left.length) { const g = [left.pop()]; for (let k = 0; k < g.length; k++) for (let i = left.length - 1; i >= 0; i--) if (Math.max(Math.abs(left[i][0] - g[k][0]), Math.abs(left[i][1] - g[k][1])) <= 1) g.push(...left.splice(i, 1)); n++; } return n > 1; };
		const singles = new Map();   // ground -> the one-tile pieces of scenery this map has on it, and by their blocked tiles the greater ones
		const sceneryOf = o => !PICKUP.test(o.type) && !MON.test(o.type) && !TOWN.test(o.type) && !visitableCells(o.template, o.x, o.y).length && blockingCells(o.template, o.x, o.y).length > 0 && !/^(hero|event|riverDelta)/.test(o.type);
		const sign = o => blockingCells(o.template, o.x, o.y).map(([a, b]) => `${a - o.x},${b - o.y}`).sort().join(' ');
		/* (a piece at the map's edge has tiles outside it: the ground is that of its first tile inside) */
		for (const o of here) if (sceneryOf(o)) { const at0 = blockingCells(o.template, o.x, o.y).find(([x, y]) => inMap(x, y)); if (!at0) continue; const g = code(l, idx(...at0)), k = g + '|' + sign(o); if (!singles.has(k)) singles.set(k, new Map()); singles.get(k).set(o.template.animation, o); }

		const piece = (from, x, y) => ({ ...from, x, y, l, instanceName: `${from.type}_${x}_${y}_${l}`, template: { ...from.template }, options: from.options ? { ...from.options } : undefined });
		/** Pieces of the same ground over the same blocked tiles that leave every pickup near them in sight, or null. */
		const instead = (q, only = null) => {
			const cells = only || blockingCells(q.template, q.x, q.y).filter(([x, y]) => inMap(x, y)), made = [], drawn = [], P = pickNear(q.x, q.y).filter(o => o !== q), G = here.filter(m => MON.test(m.type) && seenAs.has(m) && Math.abs(m.x - q.x) <= 9 && Math.abs(m.y - q.y) <= 9);
			// nor may it come to stand before a stack (rulecheck R54)
			// nor may it come to cover a building (R123)
			const B = here.filter(o => !dead.has(o) && seenAs.has(o) && !PICKUP.test(o.type) && !MON.test(o.type) && visitableCells(o.template, o.x, o.y).length && Math.abs(o.x - q.x) <= 9 && Math.abs(o.y - q.y) <= 9);
			const good = d => B.every(b => under(seenAs.get(b), { skip: q, plus: [...drawn, d] }).share <= Math.max(0.2, under(seenAs.get(b)).share)) && G.every(m => { const a = under(seenAs.get(m), { skip: q, plus: [...drawn, d] }).share; return a < 0.45 || a <= under(seenAs.get(m)).share + 1e-9; }) && P.every(p => { const a = under(seenAs.get(p), { skip: q, plus: [...drawn, d] }).share; return a < CLEAR || a <= under(seenAs.get(p), { skip: q, plus: drawn }).share + 1e-9; });
			const tryAt = (list, x, y) => { for (const t of list) { const e = piece(t, x, y), d = look(e.template, x, y, 1e9, cellsOf(e)); if (!d) continue; d.o = e; if (good(d)) { made.push(e); drawn.push(d); return true; } } return false; };
			if (!only) { const same = [...(singles.get(code(l, idx(...cells[0])) + '|' + sign(q)) || new Map()).values()].filter(t => t.template.animation !== q.template.animation); if (tryAt(same, q.x, q.y)) return made; }
			for (const [x, y] of cells) { const list = [...(singles.get(code(l, idx(x, y)) + '|0,0') || new Map()).values()]; if (!list.length || !tryAt(list.slice((x * 7 + y * 13) % list.length).concat(list.slice(0, (x * 7 + y * 13) % list.length)), x, y)) return null; }
			return made;
		};
		const putIn = list => { for (const e of list) { born.push(e); here.push(e); order.set(e, 1e9 + born.length); enter(e); for (const [x, y] of blockingCells(e.template, e.x, e.y)) if (inMap(x, y)) solid.set(idx(x, y), e); } };
		const takeOut = o => { dead.add(o); leave(o); for (const [x, y] of blockingCells(o.template, o.x, o.y)) if (inMap(x, y)) { const c = idx(x, y); if (solid.get(c) === o) solid.delete(c); if (loot.get(c) === o) loot.delete(c); } };

		const hiddenNow = p => { const d = seenAs.get(p); return d && under(d); };
		/** Whether taking p off its tile would leave a stack that watches it with nothing to guard within two tiles (R46). */
		const stranded = p => [...(ring.get(idx(p.x, p.y)) || [])].some(m => { const [x, y] = stackAt(m); return !here.some(o => o !== p && !dead.has(o) && !MON.test(o.type) && (PICKUP.test(o.type) || visitableCells(o.template, o.x, o.y).length) && blockingCells(o.template, o.x, o.y).concat(visitableCells(o.template, o.x, o.y)).some(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)) <= 2)); });
		/** Whether a river may end at this piece of scenery (rulecheck R21): it stays as it is, for a tree in its place would leave the river ending in the open. */
		const feeds = s => /mountain|cliff|glacier|volcan|lake|pond|waterfall|delta/i.test(s.type) && s.template.mask.some((row, j) => [...row].some((k, i) => { if (k === '0' || k === ' ') return false; const x = s.x - (row.length - 1 - i), y = s.y - (s.template.mask.length - 1 - j); return [[0, 0], ...D8].some(([a, b]) => inMap(x + a, y + b) && river(l, idx(x + a, y + b))); }));
		const bad = h => h.share >= HIDDEN || h.town >= BEHIND;   // a third under anything that stands, or a quarter behind a town (R62, R83)
		for (const p of here.filter(o => show && PICKUP.test(o.type) && seenAs.has(o))) {
			if (dead.has(p)) continue; let h = hiddenNow(p); if (!bad(h)) continue; out.seen++;
			// 1. another creature for the stack over it
			if (swap) for (const m of h.by.filter(o => MON.test(o.type))) {
				if (!bad(h)) break; const P = pickNear(m.x, m.y), was = new Map(P.map(q => [q, under(seenAs.get(q)).share])), [sx, sy] = stackAt(m);
				const done = swap(m, sx, sy, (tpl, x, y) => { const cells = new Set([`${sx},${sy}`]), d = look(tpl, x, y, order.get(m), cells); if (!d) return false; d.o = m; if (under(d, { skip: m }).share >= 0.5) return false; return P.every(q => { const a = under(seenAs.get(q), { skip: m, plus: [d] }).share; return a < CLEAR || a <= was.get(q) - 1e-9 && a < HIDDEN || (a < HIDDEN && was.get(q) < HIDDEN); }); });
				if (done) { for (const k of done.mods) out.mods.add(k); leave(m); enter(m); out.creature++; h = hiddenNow(p); }
			}
			if (!bad(h)) continue;
			// 2. a tile near by, guarded by the same stacks
			const c0 = idx(p.x, p.y), one = blockingCells(p.template, p.x, p.y).length <= 1, guards = [...(ring.get(c0) || [])], z = zone(l, c0); let moved = false;
			if (one) {
				const reach = new Map([[c0, 0]]), q = [c0]; for (let k = 0; k < q.length; k++) { const x = q[k] % W, y = (q[k] / W) | 0; for (const [a, b] of D8) { const u = x + a, v = y + b, c = idx(u, v); if (inMap(u, v) && Math.abs(u - p.x) <= NEAR && Math.abs(v - p.y) <= NEAR && !reach.has(c) && foot(c)) { reach.set(c, reach.get(q[k]) + 1); q.push(c); } } }
				const dear = dearNear(p.x, p.y), before = new Map(dear.map(o => [o, open(o)]));
				for (const c of q.slice(1)) {
					// on the same ground: its picture was chosen for it (R130)
					const x = c % W, y = (c / W) | 0; if (!bare(c) || doors.has(c) || road(l, c) || zone(l, c) !== z || code(l, c) !== code(l, c0) || x < 1 || y < 1 || x >= W - 1 || y >= H - 1 || joins(c)) continue;
					if (!guards.every(g => (ring.get(c) || new Set()).has(g)) || (!guards.length && ring.has(c))) continue;
					const d = look(p.template, x, y, order.get(p), new Set([`${x},${y}`])); d.o = p; const u = under(d); if (u.share >= CLEAR || u.town >= BEHIND - 0.05) continue;
					// it lies over nobody else's picture either
					const [ox, oy] = [p.x, p.y]; if (pickNear(x, y).some(o => o !== p && under(seenAs.get(o), { skip: p, plus: [d] }).share >= CLEAR && under(seenAs.get(o)).share < CLEAR)) continue;
					loot.delete(c0); loot.set(c, p); p.x = x; p.y = y;
					if (dear.some(o => open(o) && !before.get(o)) || (DEAR.test(p.type) && guards.length && !flown(p))) { loot.delete(c); loot.set(c0, p); p.x = ox; p.y = oy; continue; }
					p.instanceName = `${p.type}_${x}_${y}_${l}`; leave(p); enter(p); out.moved++; moved = true; break;
				}
			}
			if (moved) continue;
			// 3. other scenery over the same tiles
			for (const s of h.by.filter(s => sceneryOf(s) && !feeds(s))) { if (!bad(h)) break; const list = instead(s); if (!list) continue; takeOut(s); putIn(list); out.scenery++; h = hiddenNow(p); }
			if (!bad(h)) continue;
			// 4. what is cheap goes; where its tile kept something shut, scenery stands there
			if (!DEAR.test(p.type) && !stranded(p)) {
				const dear = dearNear(p.x, p.y), before = new Map(dear.map(o => [o, open(o)])), cells = blockingCells(p.template, p.x, p.y).filter(([x, y]) => inMap(x, y)); loot.delete(c0); const opens = dear.some(o => o !== p && open(o) && !before.get(o)); loot.set(c0, p);
				if (!opens) { takeOut(p); out.gone++; continue; }
				if (!cells.some(([x, y]) => joins(idx(x, y)))) { const list = instead(p, cells); if (list) { takeOut(p); putIn(list); out.gone++; continue; } }
			}
			// 5. a dear one trades with a cheap one in sight
			else if (DEAR.test(p.type) && one) {
				// where its stack would be left with nothing, the cheap one comes over in exchange, and only if it is seen there
				const lone = stranded(p), mine = Math.max(0, ...guards.map(worth)), Q = here.filter(q => q !== p && !dead.has(q) && PICKUP.test(q.type) && !DEAR.test(q.type) && seenAs.has(q) && blockingCells(q.template, q.x, q.y).length <= 1 && zone(l, idx(q.x, q.y)) === z).map(q => [Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y)), q]).sort((a, b) => a[0] - b[0]);
				let to = null, plug = null; const [ox, oy] = [p.x, p.y];
				for (const [, q] of Q) {
					const c = idx(q.x, q.y), G = [...(ring.get(c) || [])]; if ((mine && Math.max(0, ...G.map(worth)) < 0.75 * mine) || code(l, c) !== code(l, c0)) continue; const d = look(p.template, q.x, q.y, order.get(p), new Set([`${q.x},${q.y}`])); d.o = p; if (under(d, { skip: q }).share >= CLEAR) continue;
					if (lone) { const e = look(q.template, ox, oy, order.get(q), new Set([`${ox},${oy}`])); e.o = q; if (under(e, { skip: p }).share >= CLEAR) continue; }
					const dear = [...dearNear(ox, oy), ...dearNear(q.x, q.y)].filter(o => o !== p), before = new Map(dear.map(o => [o, open(o)])), shutBefore = !open(p); loot.delete(c0); loot.set(c, p); p.x = q.x; p.y = q.y;
					// where the tile it leaves would open another dear one, scenery stands there afterwards: two boxes behind a tower shut each other in and neither could go (S829)
					plug = null; if (!lone && !(shutBefore && open(p)) && !joins(c0) && dear.some(o => open(o) && !before.get(o))) {
						solid.set(c0, p); const shut = !dear.some(o => open(o) && !before.get(o)); solid.delete(c0);
						if (shut) { const [nx, ny] = [p.x, p.y]; leave(p); plug = instead({ ...p, x: ox, y: oy }, [[ox, oy]]); p.x = ox; p.y = oy; enter(p); p.x = nx; p.y = ny; }
					}
					if (!plug && (dear.some(o => open(o) && !before.get(o)) || (shutBefore && open(p)))) { p.x = ox; p.y = oy; loot.set(c, q); loot.set(c0, p); continue; }
					to = q; break;
				}
				if (to) {
					leave(to); p.instanceName = `${p.type}_${p.x}_${p.y}_${l}`; leave(p); enter(p);
					if (lone) { to.x = ox; to.y = oy; to.instanceName = `${to.type}_${ox}_${oy}_${l}`; loot.set(c0, to); enter(to); } else dead.add(to); if (plug) putIn(plug);
					out.traded++; continue;
				}
			}
			// 6. nothing a hero picks up may be invisible (the lead, S957): a clear tile of its ground and land within nine, inside a stack's ring where it had one or is dear, opening no other dear piece;
			// one practically unseen with no such tile comes off the map, unless that would open a dear piece or leave a stack with nothing. A named artifact may be what a seer asks for: it stays
			if (one) {
				const dear = dearNear(p.x, p.y), before = new Map(dear.map(o => [o, open(o)])), opens = () => dear.some(o => o !== p && !dead.has(o) && open(o) && !before.get(o)), near = [];
				for (let b = -9; b <= 9; b++) for (let a = -9; a <= 9; a++) { const x = p.x + a, y = p.y + b, c = idx(x, y); if ((a || b) && x >= 1 && y >= 1 && x < W - 1 && y < H - 1 && bare(c) && !doors.has(c) && !road(l, c) && zone(l, c) === z && code(l, c) === code(l, c0) && !joins(c) && (ring.has(c) || (!guards.length && !DEAR.test(p.type)))) near.push([Math.max(Math.abs(a), Math.abs(b)), x, y, c]); }
				near.sort((q, r) => q[0] - r[0] || q[3] - r[3]);
				let put = false;
				for (const [, x, y, c] of near) {
					const d = look(p.template, x, y, order.get(p), new Set([`${x},${y}`])); d.o = p; const u = under(d); if (u.share >= CLEAR || u.town >= BEHIND - 0.05) continue;
					if (pickNear(x, y).some(o => o !== p && under(seenAs.get(o), { skip: p, plus: [d] }).share >= CLEAR && under(seenAs.get(o)).share < CLEAR)) continue;
					const [ox, oy] = [p.x, p.y]; loot.delete(c0); loot.set(c, p); p.x = x; p.y = y;
					if (opens()) { loot.delete(c); loot.set(c0, p); p.x = ox; p.y = oy; continue; }
					p.instanceName = `${p.type}_${x}_${y}_${l}`; leave(p); enter(p); out.moved++; put = true; break;
				}
				if (put) continue;
				if ((h.share >= GONE || h.town >= GONE) && p.type !== 'artifact' && !stranded(p)) {
					loot.delete(c0); const bares = opens(); loot.set(c0, p);
					if (!bares) { takeOut(p); out.gone++; continue; }
				}
			}
			// nine tenths covered is never left (the lead, S956): it goes, and scenery stands where it shut something
			if (Math.max(h.share, h.town) >= UNSEEN && p.type !== 'artifact') {
				const cells = blockingCells(p.template, p.x, p.y).filter(([x, y]) => inMap(x, y)), list = !cells.some(([x, y]) => joins(idx(x, y))) && instead(p, cells);
				takeOut(p); if (list) putIn(list); out.gone++; continue;
			}
			out.left++; if (out.names.length < 6) out.names.push(`${p.type} (${p.x},${p.y}) L${l}`);
		}
		// ---- no creature stands behind scenery (R54): the piece over it gives way to others over the same tiles
		for (const m of here.filter(o => show && MON.test(o.type) && !dead.has(o) && seenAs.has(o))) {
			if (under(seenAs.get(m)).share < HALF) continue;
			for (const s of under(seenAs.get(m)).by.filter(s => sceneryOf(s) && !feeds(s))) { if (under(seenAs.get(m)).share < HALF) break; const list = instead(s); if (!list) continue; takeOut(s); putIn(list); out.scenery++; }
		}
		// ---- the dear pieces no stack watches
		const side = o => JSON.stringify(o.template.visitableFrom || ALL), single = o => blockingCells(o.template, o.x, o.y).length <= 1;
		if (show && need) for (const p of here.filter(o => FLOWN.test(o.type) && !dead.has(o) && seenAs.has(o) && single(o) && !ring.has(idx(o.x, o.y)))) {
			out.bare++; const least = need(p, l), z = zone(l, idx(p.x, p.y)), Q = here.filter(q => PICKUP.test(q.type) && !DEAR.test(q.type) && !dead.has(q) && seenAs.has(q) && single(q) && ring.has(idx(q.x, q.y)) && zone(l, idx(q.x, q.y)) === z && code(l, idx(q.x, q.y)) === code(l, idx(p.x, p.y)) && side(q) === side(p) && [...ring.get(idx(q.x, q.y))].some(m => worth(m) >= least)).sort((a, b) => Math.max(Math.abs(a.x - p.x), Math.abs(a.y - p.y)) - Math.max(Math.abs(b.x - p.x), Math.abs(b.y - p.y)));
			for (const q of Q) {
				const [ax, ay, bx, by] = [p.x, p.y, q.x, q.y], set = (a, b, c, d) => { leave(p); leave(q); p.x = a; p.y = b; q.x = c; q.y = d; enter(p); enter(q); loot.set(idx(a, b), p); loot.set(idx(c, d), q); };
				set(bx, by, ax, ay); if (open(p) || under(seenAs.get(p)).share >= CLEAR || under(seenAs.get(q)).share >= CLEAR || [...pickNear(ax, ay), ...pickNear(bx, by)].some(o => o !== p && o !== q && under(seenAs.get(o)).share >= HIDDEN)) { set(ax, ay, bx, by); continue; }
				for (const o of [p, q]) o.instanceName = `${o.type}_${o.x}_${o.y}_${l}`; out.watched++; break;
			}
		}
		// ---- a guarded way one tile wide gets a second tile (S586B; the player: "Both: wider doorways and no wide creature on a narrow one"): the planner widens the ways between two lands alone, and 170 of 183 such ways lie inside a land.
		// A tile beside the stack is opened, so inside its ring: nothing comes to be reached without the fight. Its scenery goes, and what else that piece blocked is laid anew in one-tile pieces of the same ground.
		if (widen) for (const m of here.filter(o => MON.test(o.type) && !dead.has(o))) {
			const [mx, my] = stackAt(m); if (!inMap(mx, my)) continue; const own = idx(mx, my), round = c => D8.map(([a, b]) => [c % W + a, ((c / W) | 0) + b]).filter(([x, y]) => inMap(x, y)).map(([x, y]) => idx(x, y));
			// one tile wide: the open tiles round the stack fall into groups that do not touch, and two of them lead to 30 tiles or more without the stack's own (rulecheck's measure)
			const narrow = () => {
				const left = new Set(round(own).filter(foot)), sides = []; for (const s of [...left]) { if (!left.delete(s)) continue; const g = [s]; for (let h = 0; h < g.length; h++) for (const k of round(g[h])) if (left.delete(k)) g.push(k); sides.push(s); }
				const far = s => { const d = new Set([s]), q = [s]; for (let h = 0; h < q.length && d.size < 30; h++) for (const k of round(q[h])) if (k !== own && !d.has(k) && foot(k)) { d.add(k); q.push(k); } return d.size >= 30; };
				return sides.length > 1 && sides.filter(far).length > 1;
			};
			if (!narrow()) continue; out.narrow++;
			// the tiles beside the stack that scenery alone shuts; one of them is opened, or two where one is not enough (a way that bends)
			const over = c => { const x = c % W, y = (c / W) | 0; return here.filter(o => !dead.has(o) && blockingCells(o.template, o.x, o.y).some(([a, b]) => a === x && b === y)); };
			const soft = round(own).filter(c => ground(l, c) && solid.has(c) && !road(l, c) && over(c).every(s => sceneryOf(s) && !feeds(s)));
			const sets = [...soft.map(c => [c]), ...soft.flatMap((c, k) => soft.slice(k + 1).map(d => [c, d]))];
			for (const open2 of sets) {
				const was = open2.map(c => solid.get(c)); for (const c of open2) solid.delete(c); const wide = !narrow(); open2.forEach((c, k) => solid.set(c, was[k])); if (!wide) continue;
				const gone = new Set(open2), laid = [...new Set(open2.flatMap(over))].map(s => [s, instead(s, blockingCells(s.template, s.x, s.y).filter(([a, b]) => inMap(a, b) && !gone.has(idx(a, b))))]); if (laid.some(([, list]) => !list)) continue;
				for (const [s, list] of laid) { takeOut(s); putIn(list); } out.widened++; break;
			}
		}
	}
	if (dead.size || born.length) { const keep = objects.filter(o => !dead.has(o)); objects.length = 0; objects.push(...keep, ...born.filter(o => !dead.has(o))); }
	return out;
}

module.exports = { showLoot };
