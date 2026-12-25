/**
 * reach.js - what a hero can come to on a finished map, by the game's own step rule, from every start and over all levels: a tile with blocking cells and nothing to visit is shut, a thing to visit is entered from its open
 * sides, stacks and pickups are walked through, portals and gates are joined. By boat too: a hero boards a boat he stands beside, or one a shipyard he reached builds on the first free water tile round it
 * (CGShipyard::getOutOffsets), sails over free water and lands on a free shore tile with nothing to visit on it (LayerTransitionRule).
 *
 *   reach(M) -> { alone, open, walked, missed }   M: sight.js load(); alone: starts that come to no other start; missed: the things nobody comes to
 */
'use strict';
const S = require('./sight');
const PASS = /^(monster|randomMonster|resource|randomResource|treasureChest|campfire|randomArtifact|artifact|spellScroll|pandoraBox|prison|scholar|borderGuard|borderGate|questGuard|seaChest|flotsam|jetsam)/;
function reach(M) {
	const { W, H, NL } = M, N = W * H, A = new Map(), B = new Uint8Array(N * NL), I = (l, x, y) => l * N + y * W + x;
	for (const o of M.objs) {
		const m = o.template.mask || [];
		for (let i = 0; i < m.length; i++) for (let j = 0; j < m[i].length; j++) {
			const k = m[i][j]; if (!'BHAT'.includes(k)) continue;
			const x = o.x - (m[i].length - 1 - j), y = o.y - (m.length - 1 - i); if (x < 0 || y < 0 || x >= W || y >= H) continue;
			if (k === 'A' || k === 'T') { const c = I(o.l, x, y); if (!A.has(c)) A.set(c, []); A.get(c).push([o, x, y]); } else B[I(o.l, x, y)] = 1;
		}
	}
	const from = (o, x, y, u, v) => { const vf = o.template.visitableFrom; return !vf || (vf[v - y + 1] || '')[u - x + 1] === '+'; };
	const SHIP = true, wet = c => M.terr[c] === 'wt' || M.terr[c] === 'wa', boats = new Set(SHIP ? M.objs.filter(o => o.type === 'boat').flatMap(o => o.entr.map(([x, y]) => I(o.l, x, y))) : []);
	const free = c => !(B[c] && !A.has(c)), ok = c => M.ground(c) && free(c), step = (l, x, y, u, v) => { const a = I(l, x, y), b = I(l, u, v); if (!free(b) || !(M.ground(b) || (SHIP && wet(b)))) return false; if (wet(b) && !wet(a) && !boats.has(b)) return false; if (wet(a) && !wet(b) && A.has(b)) return false; for (const [o, p, q] of A.get(b) || []) if (!from(o, p, q, x, y)) return false; for (const [o, p, q] of A.get(a) || []) if (!PASS.test(o.type) && !from(o, p, q, u, v)) return false; return true; /* a taken pickup or a beaten stack no longer bars its sides */ };
	const jump = new Map(), kinds = new Map(), gates = [];
	for (const o of M.objs) { if (/^monolith/.test(o.type)) { const k = String(o.subtype); (kinds.get(k) || kinds.set(k, []).get(k)).push(o); } if (o.type === 'subterraneanGate') gates.push(o); }
	const link = (a, b) => { const p = I(a.l, ...a.at), q = I(b.l, ...b.at); (jump.get(p) || jump.set(p, []).get(p)).push(q); };
	for (const list of kinds.values()) for (const a of list) for (const b of list) if (a !== b && a.type !== 'monolithOneWayExit' && (a.type === 'monolithTwoWay' ? b.type === a.type : b.type === 'monolithOneWayExit')) link(a, b);
	gates.sort((a, b) => a.l - b.l || a.y - b.y || a.x - b.x); const used = new Set();
	for (const g of gates) { if (used.has(g)) continue; used.add(g); let best = null, far = 1e9; for (const h of gates) if (!used.has(h) && h.l > g.l) { const d = (h.x - g.x) ** 2 + (h.y - g.y) ** 2; if (d < far) { far = d; best = h; } } if (best) { used.add(best); link(g, best); link(best, g); } }
	const OUT = [[-2, 0], [2, 0], [-2, 1], [2, 1], [-1, 1], [1, 1], [0, 1], [-2, -1], [2, -1], [-1, -1], [1, -1], [0, -1]], st = S.starts(M), any = new Uint8Array(N * NL); let alone = [];
	for (const s of st) {
		const seen = new Uint8Array(N * NL), q = [I(s.l, ...s.at)]; seen[q[0]] = 1;
		while (q.length) {
			const c = q.pop(), l = (c / N) | 0, x = c % N % W, y = ((c % N) / W) | 0;
			for (const t of jump.get(c) || []) if (!seen[t]) { seen[t] = 1; q.push(t); }
			// a building's tile is entered, not walked through (a pickup, a stack, a portal and the start's town are left again)
			if (SHIP) for (const [o, p, r] of A.get(c) || []) if (o.type === 'shipyard') for (const [dx, dy] of OUT) { const u = p + dx, v = r + dy; if (!M.inb(u, v)) continue; const n = I(l, u, v); if (!wet(n) || !free(n) || (A.has(n) && !boats.has(n))) continue; if (!seen[n]) { seen[n] = 1; q.push(n); } break; }
			if ((A.get(c) || []).some(([o]) => !PASS.test(o.type) && !/^(boat|monolith|subterraneanGate|town|randomTown)/.test(o.type))) continue;
			for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const u = x + dx, v = y + dy; if ((!dx && !dy) || !M.inb(u, v)) continue; const n = I(l, u, v); if (!seen[n] && step(l, x, y, u, v)) { seen[n] = 1; q.push(n); } }
		}
		if (st.length > 1 && !st.some(t => t !== s && seen[I(t.l, ...t.at)])) alone.push(s.colour);
		for (let i = 0; i < seen.length; i++) if (seen[i]) any[i] = 1;
	}
	let walk = 0, open = 0; for (let i = 0; i < any.length; i++) if (ok(i) && !A.has(i)) { open++; if (any[i]) walk++; }
	const cells = new Map(); for (const [c, list] of A) for (const [q] of list) (cells.get(q) || cells.set(q, []).get(q)).push(c);
	const SEA = /^(boat|whirlpool|sea|flotsam|jetsam|shipwreck|buoy|derelict|ocean|mermaid|siren|grail)/i, onLand = o => M.ground(I(o.l, ...o.at));
	const miss = M.objs.filter(o => o.visitable && !/^(boat|whirlpool|grail)/i.test(o.type) && (SHIP ? onLand(o) || wet(I(o.l, ...o.at)) : !SEA.test(o.type) && onLand(o)) && !(cells.get(o) || []).some(c => any[c]));
	return { alone, open, walked: walk, missed: miss };
}
module.exports = { reach };
