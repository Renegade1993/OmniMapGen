/**
 * templatelawns.js - the woods and groves of a template that has an original scenario take the shapes its maker's pieces make (S730, S811; template-settings.json `scenery.bare`, `scenery.feet`, `scenery.groves`).
 *
 * On the scenario Golems Aplenty 98 percent of the open tiles have something beside them: 21 groves of 13 to 40 tiles, 42 of 2 to 12 and 30 single trees, stones and bushes stand between its woods and ranges. Our maps of it kept
 * all scenery in the walls and the large masses: 5, 28 and 15, and 17 percent of the open ground bare (December 27th, 2026, seed 1709038892).
 *
 * And its maker stamped: half of the tree pieces block four tiles, two rows of two a step aslant, a third one tile. Clumps grown tile by tile have room for single trees alone (91 percent of the trees in ours), and small pines at
 * even steps read as an orchard (the lead, round 1). So: 1. a tile of scenery no broad piece fits over gets the tiles that make room for one, where they are free; 2. groves are built of such stamps, islands with a way round them,
 * of the scenario's sizes, the largest first, in the barest places; 3. the smallest things last, until the land is as full as the scenario's.
 *
 * Scenery alone, once everything else stands: never on a road, a way in, a pickup, a stack's ring or a landing place, and never where the open land round it would no longer join, with a fight or without one.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES, oneSided } = require('./content');
const { staysJoined } = require('./openfield');
const { singleTemplate } = require('./decor');

/** The two broad footprints of the game's woods and small mountains (VVBB over VBBV, and VBBV over VVBB). */
const STAMPS = [[[0, 0], [1, 0], [-1, 1], [0, 1]], [[0, 0], [1, 0], [1, 1], [2, 1]]];

/**
 * objects: the map's, pieces are added to it; ground(c): the terrain code of a dry land tile, null for anything else; road(c): a road on the tile; shore: tiles a boat lands on; isScenery(o): a piece that only stands there;
 * bare: the share of the open tiles that may stay two steps from everything; feet: the scenery's share of the land; groves: [[least, most, to 1,000 tiles of land], ...]. Returns counts for the log.
 */
function dressLawns({ W, H, objects, ground, road, shore = new Set(), isScenery, backs = [], bare: want, feet = 1, groves = [], rng }) {
	const N = W * H, taken = new Uint8Array(N), hold = new Uint8Array(N), ring = new Uint8Array(N), scen = new Uint8Array(N), at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1);
	const put = (g, x, y) => { const c = at(x, y); if (c >= 0) g[c] = 1; }, box = (g, x, y) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) put(g, x + a, y + b); };
	let land = 0; for (let c = 0; c < N; c++) { if (!ground(c)) taken[c] = 1; else land++; if (road(c) || shore.has(c)) hold[c] = 1; }
	for (const o of objects) {
		if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
		// a pickup and a stack leave their tile open once taken or beaten; without a fight a stack's ring is a wall
		const stack = /^(monster|randomMonster)/.test(o.type), soft = stack || (REMOVABLE_TYPES.has(o.type) && !oneSided(o)), plain = !soft && isScenery(o);
		for (const [x, y] of blockingCells(o.template, o.x, o.y)) { put(soft ? hold : taken, x, y); if (plain) put(scen, x, y); }
		for (const [x, y] of visitableCells(o.template, o.x, o.y)) { put(soft ? hold : taken, x, y); put(hold, x, y); if (stack) { box(hold, x, y); box(ring, x, y); } else if (!soft) for (const [a, b] of allowedDirs(o.template)) put(hold, x + a, y + b); }
	}
	const near = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (a || b) { const n = at(x + a, y + b); if (n >= 0) fn(n); } };
	const joined = open => cells => staysJoined({ W, H, open, cells }), walk = joined(c => !taken[c]), calm = joined(c => !taken[c] && !ring[c]), may = c => c >= 0 && !taken[c] && !hold[c], accepts = cells => walk(cells) && calm(cells);
	const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
	const out = { feet: [0, 0], bare: [0, 0], backs: 0, widened: 0, groves: groves.map(() => 0), tiles: 0 }; let have = 0; for (let c = 0; c < N; c++) have += scen[c]; out.feet[0] = have / land;
	const lay = c => {
		const t = singleTemplate(ground(c), rng) || singleTemplate('gr', rng), foot = t ? blockingCells(t.tpl, 0, 0) : []; if (foot.length !== 1) return false;
		// a one-tile piece may block the tile beside its foot: the foot goes where the tile asked for is the one it blocks
		const x = c % W - foot[0][0], y = ((c / W) | 0) - foot[0][1]; if (at(x, y) < 0) return false;
		taken[c] = scen[c] = 1; have++; out.tiles++; objects.push({ instanceName: `${t.type}_${x}_${y}_0`, l: 0, x, y, type: t.type, subtype: t.subtype, template: { animation: t.tpl.animation, editorAnimation: '', mask: t.tpl.mask } }); return true;
	};
	const stampsOver = c => { const x = c % W, y = (c / W) | 0, r = []; for (const s of STAMPS) for (const [ox, oy] of s) { const cells = s.map(([a, b]) => at(x - ox + a, y - oy + b)); if (cells.every(n => n >= 0 && ground(n) === ground(c))) r.push(cells); } return r; };
	const isBare = c => { if (taken[c]) return false; let r = true; near(c, n => { if (taken[n]) r = false; }); return r; }, bareShare = () => { let b = 0, o = 0; for (let c = 0; c < N; c++) if (!taken[c]) { o++; if (isBare(c)) b++; } return b / Math.max(1, o); };
	out.bare[0] = bareShare();

	const full = () => have >= feet * land;
	// 0. a castle's back leans on a wood: over its roof and shoulders, three rows deep and a tile wider on both sides, as behind the four castles of the scenario (their strips are 60 to 95 percent scenery; one thin row was ours;
	// the lead, round 2). From the castle outward, broad stamps first. Before the gate nothing is laid
	for (const cells of backs) {
		const xs = cells.map(q => q[0]), ys = cells.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), strip = []; for (let y = y0 - 3; y <= y0 + 1; y++) for (let x = x0 - 1; x <= x1 + 1; x++) { const c = at(x, y); if (c >= 0 && !cells.some(q => q[0] === x && q[1] === y) && (y <= y0 || x < x0 || x > x1)) strip.push(c); }
		const goal = (0.65 + 0.25 * rng()) * strip.length, done = () => strip.filter(c => scen[c]).length >= goal, inStrip = new Set(strip), off = c => y0 - ((c / W) | 0) + 0.8 * rng(), order = strip.map(c => [off(c), c]).sort((a, b) => a[0] - b[0]).map(q => q[1]);
		for (const c of order) { if (done()) break; if (scen[c]) continue; for (const q of shuffle(stampsOver(c))) { const add = q.filter(n => !scen[n]); if (add.every(n => may(n) && (inStrip.has(n) || ((n / W) | 0) < y0)) && accepts(add)) { for (const n of add) if (lay(n)) out.backs++; break; } } }
		for (const c of order) { if (done()) break; if (!scen[c] && may(c) && accepts([c]) && lay(c)) out.backs++; }
	}

	// 1. room for a broad piece over every tile of scenery, one or two tiles at a time
	for (const c of shuffle([...scen.keys()].filter(n => scen[n]))) {
		if (full()) break; const over = stampsOver(c), lack = cells => cells.filter(n => !scen[n]); if (over.some(s => !lack(s).length)) continue;
		for (const add of shuffle(over.map(lack)).filter(l => l.length <= 2 && l.every(may)).sort((a, b) => a.length - b.length)) if (accepts(add)) { for (const n of add) if (lay(n)) out.widened++; break; }
	}

	// 2. and 3. groves, the largest first. An island: every tile keeps a step from other scenery, so it is a grove and no bulge of a wall
	const comp = () => { const id = new Int32Array(N).fill(-1), size = []; for (let s = 0; s < N; s++) { if (!scen[s] || id[s] >= 0) continue; const q = [s]; id[s] = size.length; for (let h = 0; h < q.length; h++) near(q[h], n => { if (scen[n] && id[n] < 0) { id[n] = size.length; q.push(n); } }); size.push(q.length); } return size; };
	const sizes = comp(), dead = new Uint8Array(N);
	groves.forEach(([least, most, per], k) => {
		let need = Math.round(per * land / 1000) - sizes.filter(n => n >= least && n <= most).length; dead.fill(0);
		for (let tries = 0; tries < 300 && need > 0 && !full(); tries++) {
			const free = c => may(c) && !dead[c] && (() => { let ok = true; near(c, n => { if (scen[n]) ok = false; }); return ok; })(), pool = []; for (let c = 0; c < N; c++) if (free(c)) pool.push(c); if (!pool.length) break;
			// of eight places the one with the most room round it
			let seed = -1, best = -1; const room = new Set(pool); for (let i = 0; i < 8; i++) { const c = pool[(rng() * pool.length) | 0], x = c % W, y = (c / W) | 0; let n = 0; for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) if (room.has(at(x + a, y + b))) n++; if (n > best) { best = n; seed = c; } }
			const size = least + Math.floor((most - least + 1) * rng()), has = new Set(), ok = cells => cells.every(n => n >= 0 && (has.has(n) || room.has(n)) && ground(n) === ground(seed));
			if (most < 4) has.add(seed); else {
				const first = shuffle(stampsOver(seed)).find(ok); if (!first) { dead[seed] = 1; continue; } for (const n of first) has.add(n);
				// stamp by stamp, each over the edge of the last ones: the edge comes out uneven as the pieces are
				for (let miss = 0; has.size < size && miss < 12;) { const edge = [...has], from = edge[(rng() * edge.length) | 0], s = shuffle(stampsOver(from)).find(q => ok(q) && q.some(n => !has.has(n)) && q.filter(n => has.has(n)).length <= 2); if (!s) { miss++; continue; } for (const n of s) has.add(n); }
			}
			const cells = [...has]; if (cells.length < least || !accepts(cells)) { dead[seed] = 1; continue; }
			for (const n of cells) lay(n); out.groves[k]++; need--;
		}
	});

	// what is still bare gets a stamp or a single thing, down to the scenario's share
	for (let tries = 0; tries < 400 && !full() && bareShare() > want; tries++) {
		const pool = []; for (let c = 0; c < N; c++) if (may(c) && !dead[c] && isBare(c)) pool.push(c); if (!pool.length) break;
		const c = pool[(rng() * pool.length) | 0], s = shuffle(stampsOver(c)).find(q => q.every(may) && accepts(q)); if (s) for (const n of s) lay(n); else if (accepts([c])) lay(c); else dead[c] = 1;
	}
	out.feet[1] = have / land; out.bare[1] = bareShare(); return out;
}

module.exports = { dressLawns, STAMPS };
