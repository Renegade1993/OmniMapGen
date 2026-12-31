/**
 * idlestacks.js - no stack stands in the open and guards nothing (R46; the player, 2026-10-18: "i think the default for random monsters out in the open should be 0"; "high tier monsters standing by serving no purpose"), on every
 * template (S811: 63, 40 and 82 such stacks a map on Headquarters, Jebus Cross and Coldshadow's Fantasy against 33, 18 and 32 on VCMI's own maps of them); a template's settings keep them with `idleStacks: true`.
 *
 * A stack is idle when no way into a pickup, dwelling, bank, mine or portal is shut by it alone and its ring touches no other land: the question src/rulecheck asks of the finished map. Two stacks that shut one way together are
 * both idle by that word, so one goes at a time and the rest are asked again.
 */
'use strict';

const { blockingCells, visitableCells, allowedDirs, REMOVABLE_TYPES } = require('./content');

const STACK = /^(monster|randomMonster)/, HELD = /^(creatureGenerator|randomDwelling|creatureBank|crypt|derelictShip|shipwreck|dragonUtopia|pyramid|mine|abandonedMine|monolith|subterraneanGate)/;
const FLYER = /^(randomArtifactRelic|randomArtifactMajor|artifact|pandoraBox|prison)$/;

/** objects: the level's; ground(c): a hero may walk there when nothing stands on it; zone(c); may(o, c): this stack may go; starts: for each start the tiles [x, y] before its town; keep and near: see trim below. Returns the stacks to take off. */
function idleStacks({ W, H, objects, ground, zone, may, starts = [], keep = 0, near = [], bare = false, unguard = null }) {
	const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1), N = W * H, blocked = new Uint8Array(N), loot = new Uint8Array(N), things = [], stacks = new Set(), tile = new Map();
	const round = (c, fn) => { const x = c % W, y = (c / W) | 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const n = at(x + a, y + b); if (n >= 0) fn(n); } };
	for (const o of objects) {
		if (!o.template || !o.template.mask) continue; const v = visitableCells(o.template, o.x, o.y);
		if (STACK.test(o.type)) { const [x, y] = v[0] || [o.x, o.y]; stacks.add(o); tile.set(o, at(x, y)); continue; }
		const own = blockingCells(o.template, o.x, o.y).concat(v).map(([x, y]) => at(x, y)).filter(c => c >= 0), pickup = REMOVABLE_TYPES.has(o.type);
		for (const c of own) (pickup ? loot : blocked)[c] = 1;
		if (!v.length || !(pickup || HELD.test(o.type)) || (unguard && unguard.test(o.type))) continue; const mine = new Set(own);
		things.push({ flyer: FLYER.test(o.type), door: at(...v[0]), ways: [...new Set(v.flatMap(([x, y]) => allowedDirs(o.template).map(([a, b]) => at(x + a, y + b))))].filter(c => c >= 0 && !mine.has(c)) });
	}
	// and none goes whose ring keeps two starts apart (the player, S781): which starts walk to each other without a fight, with these stacks standing
	const joined = set => {
		const shut = new Uint8Array(N), of = new Int32Array(N).fill(-1), pairs = new Set(), open = c => !shut[c] && !blocked[c] && ground(c);
		for (const m of set) round(tile.get(m), c => { shut[c] = 1; });
		starts.forEach((list, k) => {
			const q = [], meet = c => { if (of[c] >= 0) { if (of[c] !== k) pairs.add(`${of[c]} ${k}`); } else if (open(c)) { of[c] = k; q.push(c); } };
			for (const [x, y] of list) if (at(x, y) >= 0) meet(at(x, y));
			for (let h = 0; h < q.length; h++) round(q[h], meet);
		});
		return pairs;
	};
	// bare: a stack of a start's land goes only when its nine tiles carry no pickup and no way in (stepping there is the fight, whatever R46 counts) and no start comes to one thing more without it (S811, the lead
	// 2026-12-30: what it guarded went in a later pass; VCMI's maps have none of these, ours 2 to 5 a map)
	const door = new Uint8Array(N);
	if (bare) for (const o of objects) if (o.template && o.template.mask && !STACK.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (at(x, y) >= 0) door[at(x, y)] = 1;
	const holds = m => { let any = false; round(tile.get(m), c => { if (loot[c] || door[c]) any = true; }); return any; };
	// unguard (a type pattern, "Guards on dwellings" off on a template, S665): those things hold no stack, and only a stack at one of their ways in with no pile and no other way in on its nine tiles may go
	const off = new Uint8Array(N), other = new Uint8Array(N);
	if (unguard) for (const o of objects) if (o.template && o.template.mask && !STACK.test(o.type)) for (const [x, y] of visitableCells(o.template, o.x, o.y)) if (at(x, y) >= 0) (unguard.test(o.type) ? off : other)[at(x, y)] = 1;
	const only = m => { let its = false, else_ = false; round(tile.get(m), c => { if (off[c]) its = true; if (other[c] || loot[c]) else_ = true; }); return its && !else_; };
	// how many pickups and ways in each start reaches without a fight, with these stacks standing
	const reach = set => {
		const shut = new Uint8Array(N); for (const m of set) round(tile.get(m), c => { shut[c] = 1; });
		return starts.map(list => {
			const seen = new Uint8Array(N), got = new Set(), q = [], open = c => !shut[c] && !blocked[c] && ground(c);
			const meet = c => { if (!seen[c] && open(c)) { seen[c] = 1; q.push(c); } };
			for (const [x, y] of list) if (at(x, y) >= 0) meet(at(x, y));
			for (let h = 0; h < q.length; h++) { if (loot[q[h]]) got.add(q[h]); round(q[h], n => { if (door[n] && !loot[n] && !shut[n]) got.add(n); meet(n); }); }
			return got.size;
		}).join(' ');
	};
	const gone = [], kept = new Set(), apart = starts.length > 1 ? joined(stacks) : null, had = bare ? reach(stacks) : null;
	for (;;) {
		const rings = new Map(); for (const m of stacks) round(tile.get(m), c => { if (!rings.has(c)) rings.set(c, []); rings.get(c).push(m); });
		const need = new Set();
		for (const t of things) {
			const beside = rings.get(t.door) || [], sole = new Set(); let open = false;
			for (const c of t.ways) { if (!ground(c) || blocked[c] || loot[c]) continue; const r = rings.get(c) || []; if (!r.length) { open = true; break; } if (r.length === 1) sole.add(r[0]); }
			if (open || (t.flyer && !beside.length)) continue;
			for (const m of sole) need.add(m); if (t.flyer && beside.length === 1) need.add(beside[0]);
		}
		const idle = [...stacks].find(m => { const c = tile.get(m); if (kept.has(m) || need.has(m) || !may(m, c) || (bare && holds(m)) || (unguard && !only(m))) return false; let other = false; round(c, n => { if (zone(n) >= 0 && zone(n) !== zone(c)) other = true; }); return !other; });
		if (!idle) return gone.length && keep > 0 ? trim(need) : gone;
		stacks.delete(idle);
		if ((apart && [...joined(stacks)].some(p => !apart.has(p))) || (bare && reach(stacks) !== had)) { stacks.add(idle); kept.add(idle); continue; }
		gone.push(idle);
	}
	// VCMI's own maps have stacks that close nothing too (S811, the lead): `keep` of all stacks may stay so, those nearest a road, a mine or a pile. A stack put back only adds a ring, so nothing opens.
	function trim(need) {
		const still = [...stacks].filter(m => { const c = tile.get(m); if (need.has(m)) return false; let other = false; round(c, n => { if (zone(n) >= 0 && zone(n) !== zone(c)) other = true; }); return !other; }).length;
		const back = Math.min(gone.length, Math.max(0, Math.round(keep * (stacks.size + gone.length)) - still));
		if (!back) return gone;
		const far = new Int32Array(N).fill(-1), q = [];
		for (const [x, y] of near) { const c = at(x, y); if (c >= 0 && far[c] < 0) { far[c] = 0; q.push(c); } }
		for (let h = 0; h < q.length; h++) round(q[h], n => { if (far[n] < 0) { far[n] = far[q[h]] + 1; q.push(n); } });
		const d = m => (far[tile.get(m)] < 0 ? N : far[tile.get(m)]), stay = new Set(gone.map((m, i) => [d(m), i, m]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, back).map(e => e[2]));
		return gone.filter(m => !stay.has(m));
	}
}

module.exports = { idleStacks };
