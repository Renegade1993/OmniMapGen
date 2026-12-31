/**
 * templatewoods.js - a template that has an original of its own gets its woods' outline (S829, the lead December 30th: ours stood in solid blocks, 109 to 142 tree tiles a map in 4 by 3 boxes against the
 * scenario's 12 to 27). The outline is Open Country's (woodshape.js, S752): the scenario's counts are the goal (template-settings `woods.goal`, woodshape.js NAMES), all of them kept at once while single
 * tiles change. The amount of scenery stays (the first count is the map's own). Only loose scenery moves; it is put back a tile at a time and the art pass makes pieces of it after.
 *
 * A tile may change when nothing else uses it. One put on must leave the ground as joined as before, walking freely and walking without a fight; one taken off may join no two lands, no two grounds and no
 * two pieces of ground walked without a fight, and may open no new side to anything a hero visits (R40).
 *
 * shapeTemplateWoods({ W, H, objects, goal, rng, ground(c), road(c), zone(c), isScenery(o), cells(o), ways(o), single(c) }) -> { filled, cleared, from, to } and objects changed in place
 */
'use strict';

const { shapeTo } = require('./woodshape');
const { staysJoined } = require('./townwoods');

function shapeTemplateWoods({ W, H, objects, goal, rng, ground, road, zone, isScenery, cells, ways, single }) {
	const N = W * H, inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
	const wood = new Uint8Array(N), firm = new Uint8Array(N), ring = new Uint8Array(N), used = new Uint8Array(N), visit = new Uint8Array(N), off = new Set();
	const tiles = list => list.filter(([x, y]) => inb(x, y)).map(([x, y]) => y * W + x);
	const round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (inb(x + a, y + b)) fn((y + b) * W + x + a); };
	// a dry tile; only scenery that stands wholly on land is taken up and laid again: the sea's and a lake's own things stay where they are (a reef taken up came back as a grass piece on the water; OmniAI Dev, seed 1230)
	const dry = c => ground(c) !== null;
	for (const o of objects) {
		if ((o.l || 0) !== 0 || !o.template || !o.template.mask) continue;
		const at = tiles(cells(o));
		if (/^(monster|randomMonster)/.test(o.type)) { const v = tiles(ways(o).at)[0]; if (v !== undefined) round(v, c => { ring[c] = 1; }); continue; }
		if (at.length && isScenery(o) && at.every(dry)) { off.add(o); for (const c of at) wood[c] = 1; continue; }
		for (const c of at) firm[c] = 1;
		// what is visited, and the tiles it is entered from, stay as they are
		for (const c of tiles(ways(o).at)) { used[c] = 1; visit[c] = 1; }
		for (const c of tiles(ways(o).from)) used[c] = 1;
	}
	for (let c = 0; c < N; c++) if (firm[c]) wood[c] = 0;
	const taken =c => wood[c] || firm[c] || !dry(c), calm = c => !taken(c) && !ring[c];
	// the pieces of ground walked without a fight
	const root = new Int32Array(N).fill(-1);
	for (let s = 0, k = 0; s < N; s++) {
		if (root[s] >= 0 || !calm(s)) continue;
		const q = [s]; root[s] = k;
		for (let h = 0; h < q.length; h++) round(q[h], u => { if (root[u] < 0 && calm(u)) { root[u] = k; q.push(u); } });
		k++;
	}
	const may = c => dry(c) && !firm[c] && !ring[c] && (wood[c] || (!used[c] && !road(c)));
	const fill = (c, back) => {
		if (!back && !(staysJoined({ W, H, open: u => !taken(u), cells: [c] }) && staysJoined({ W, H, open: calm, cells: [c] }))) return false;
		wood[c] = 1;
		return true;
	};
	const clear = (c, back) => {
		if (!back) {
			let k = -1, ok = true;
			round(c, u => { if (visit[u] && u !== c) ok = false; if (u === c || taken(u)) return; if (zone(u) !== zone(c) || ground(u) !== ground(c)) ok = false; else if (calm(u)) { if (k >= 0 && root[u] !== k) ok = false; k = root[u]; } });
			if (!ok || k < 0) return false;
			root[c] = k;
		}
		wood[c] = 0;
		return true;
	};
	const full = c => !!taken(c);
	const M = require('./woodshape').woods({ W, H, land: dry, wood: c => !!wood[c] || !!firm[c], full });
	const own = M.features()[0];
	const r = shapeTo({ W, H, land: dry, wood: c => !!wood[c] || !!firm[c], full, goal: goal.map((v, j) => (j ? v : own)), may, fill, clear, rng, tries: 20 });
	const rest = objects.filter(o => !off.has(o));
	objects.length = 0;
	objects.push(...rest);
	let bare = 0;
	for (let c = 0; c < N; c++) if (wood[c]) { const o = single(c); if (o) objects.push(o); else bare++; }
	return { filled: r.filled, cleared: r.cleared, from: r.from, to: r.to, cost: r.cost, pieces: off.size, bare };
}

module.exports = { shapeTemplateWoods };
