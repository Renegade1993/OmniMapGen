'use strict';
/**
 * lakes.test.js (S893, the player 2026-12-29: "i see almost mirrored lakes on the original"): a planned map that follows When Dragons Clash has its two lakes, one on either side of the lanes, each with a river that ends in it (biome/lakes.js, lakeriver.js).
 * Plans and the river's way alone, no map is made here.
 */
const test = require('node:test'), assert = require('node:assert'), { drawPlan, layPlan, laneAt, laneRoads } = require('../src/biome/mapplan'), { drawCharacter } = require('../src/biome/bodies'), { lakeRivers, lakeRocks } = require('../src/biome/lakeriver'), { xorshift } = require('../src/wfc/solver');
const follows = (of, from, n) => { const l = []; for (let s = from; l.length < n; s++) if ((drawCharacter(s).of === 'When_Dragons_Clash') === of) l.push(s); return l; };
const round = (c, W, H) => [-1, 0, 1].flatMap(b => [-1, 0, 1].map(a => [c % W + a, ((c / W) | 0) + b])).filter(([x, y]) => x >= 0 && y >= 0 && x < W && y < H).map(([x, y]) => y * W + x);

test('two lakes of the original\'s size, one in the corner on either side of the lanes, off the castles, and every country in one piece round them', () => {
	const jobs = [...follows(true, 1, 3).map((s, k) => [72, [6, 4, 2][k], s]), [72, 6, 649725917], [72, 3, 649725917], [108, 5, 649725917]], bad = [];
	for (const [W, players, seed] of jobs) {
		const name = `${W} ${players} ${seed}`, p = drawPlan({ W, H: W, players, seed }), l = layPlan(p, W, W, p.starts.map(([x, y]) => ({ x, y }))); assert.equal(p.layout, 'lanes', name);
		if (!p.lakes || p.lakes.length !== 2) { bad.push(`${name}: ${p.lakes ? p.lakes.length : 'no'} lakes`); continue; }
		const co = Math.cos(p.lanes.phi), si = Math.sin(p.lanes.phi), v = p.lakes.map(q => (q.y - p.cy) * co - (q.x - p.cx) * si); if (!(v[0] * v[1] < 0)) bad.push(`${name}: both lakes on one side of the middle lane`);
		if (Math.abs(p.lanes.phi - Math.PI / 4) > 0.06) bad.push(`${name}: the lanes run another way than the original's`);
		for (const q of p.lakes) {
			const want = 100 * W * W / 5184, wet = new Set(q.tiles), z = l.zone[q.tiles[0]]; if (q.tiles.length < 0.88 * want || q.tiles.length > 1.12 * want) bad.push(`${name}: a lake of ${q.tiles.length} tiles`); if (q.tiles.some(c => l.zone[c] !== z)) bad.push(`${name}: a lake over a border`);
			for (const [x, y] of p.starts) if (q.tiles.some(c => { const a = c % W - x + 2, b = ((c / W) | 0) - y - 1; return b > 0 ? b <= 3 && Math.abs(a) <= 2 : b >= -6 && a >= -5 && a <= 4; })) bad.push(`${name}: a lake under the castle at ${x},${y}`);
			const m = q.mouth; if (!m) bad.push(`${name}: no place kept for a river`); else for (let y = m.y0; y < m.y0 + m.h; y++) for (let x = m.x0; x < m.x0 + m.w; x++) if (wet.has(y * W + x) || l.zone[y * W + x] !== z || p.starts.some(([a, b]) => x > a - 6 && x < a + 2 && y > b - 7 && y <= b)) bad.push(`${name}: the river's mouth at ${x},${y}`);
			const land = [...l.zone.keys()].filter(c => l.zone[c] === z && !wet.has(c)), seen = new Set([land[0]]), go = [land[0]]; for (let h = 0; h < go.length; h++) for (const u of round(go[h], W, W)) if (l.zone[u] === z && !wet.has(u) && !seen.has(u)) { seen.add(u); go.push(u); } if (seen.size < 0.97 * land.length) bad.push(`${name}: a lake parts its country`); }
		const dry = l.roles.map((r, z) => (r === 'home' ? l.zone.filter((q, c) => q === z && !p.lakes.some(k => k.tiles.includes(c))).length : 0)).filter(Boolean); if (Math.min(...dry) < 0.86 * Math.max(...dry)) bad.push(`${name}: dry land of the countries ${dry.join('/')}`);
	}
	assert.deepEqual(bad, []);
});

test('the town to take stands beside the middle lane, twelve tiles and more from every start, and leaves the lane open for its road', () => {
	for (const [players, seed] of [[6, 649725917], [6, 649725905], [4, 649725945]]) { const p = drawPlan({ W: 72, H: 72, players, seed }), l = layPlan(p, 72, 72, p.starts.map(([x, y]) => ({ x, y }))), t = l.towns[0]; assert.ok(t && t.zone === p.n, `${seed}: no town in the lane`); assert.ok(p.starts.every(([a, b]) => Math.max(Math.abs(a - t.x), Math.abs(b - t.y)) >= 12), `${seed}: a start beside it`);
		const at = laneAt(p, 72, 72), wall = new Set(); for (let y = t.y - 2; y <= t.y; y++) for (let x = t.x - 5; x <= t.x; x++) wall.add(y * 72 + x); const road = laneRoads(p, 72, 72, l.zone, c => !wall.has(c)); let gone = 0; const co = Math.cos(p.lanes.phi), si = Math.sin(p.lanes.phi), have = new Set([...road].filter(c => at(c)[0] === 1).map(c => Math.round((c % 72 - p.cx) * co + (((c / 72) | 0) - p.cy) * si))); for (let u = -30; u <= 30; u++) if (![u - 1, u, u + 1].some(v => have.has(v))) gone++; assert.ok(gone <= 4, `${seed}: the lane's road is broken for ${gone} tiles`); }
});

test('Water content None makes a dry map, and two seeds of one original are no copies', () => {
	const p = drawPlan({ W: 72, H: 72, players: 6, seed: 649725917, levers: { noLakes: true } }); assert.equal(p.layout, 'lanes'); assert.ok(!p.lakes); assert.ok(p.even >= 0.86, `${p.even}`);
	const by = new Map(); for (let s = 1; s <= 400; s++) { const c = drawCharacter(s); if (!by.has(c.of)) by.set(c.of, new Set()); by.get(c.of).add(c.groundAt); } assert.ok([...by.values()].filter(v => v.size >= 4).length >= 0.72 * by.size, [...by].map(([k, v]) => `${k} ${v.size}`).join(', '));
});

test('a map that follows another original has none', () => { for (const s of follows(false, 1, 6)) assert.ok(!drawPlan({ W: 72, H: 72, players: 4, seed: s }).lakes, `seed ${s}`); });

test('a river comes from a mountain or the edge of the map to the mouth, not along the shore; the rocks stand off it', () => {
	const W = 40, H = 40, tiles = []; for (let y = 16; y < 26; y++) for (let x = 14; x < 25; x++) tiles.push(y * W + x); const wet = new Set(tiles), lakes = [{ x: 19, y: 21, tiles }], hill = new Set([5, 6, 7].flatMap(x => [2, 3].map(y => y * W + x)));
	const mouth = { entry: 13 * W + 19, from: 12 * W + 19, x: 20, y: 16, art: 'clrdelt1', shut: [14 * W + 18, 14 * W + 19, 14 * W + 20, 15 * W + 18, 15 * W + 19, 15 * W + 20] };
	// and from below: the delta's own tile lies further from the water there
	{ const below = { entry: 28 * W + 19, from: 29 * W + 19, x: 20, y: 27, art: 'clrdelt2', shut: [26, 27].flatMap(y => [18, 19, 20].map(x => y * W + x)).concat([28 * W + 18, 28 * W + 20]) }; assert.equal(lakeRivers({ W, H, lakes, mouths: [below], may: c => !wet.has(c), wood: () => false, source: () => false, rng: xorshift(5) }).length, 1, 'no river from below'); }
	for (let seed = 1; seed <= 12; seed++) {
		const [r] = lakeRivers({ W, H, lakes, mouths: [mouth], may: c => !wet.has(c), wood: () => false, source: c => hill.has(c), rng: xorshift(seed * 77) }); assert.ok(r, `seed ${seed}: no river`); assert.ok(r.cells.length >= 5 && r.cells.length <= 36, `seed ${seed}: ${r.cells.length} tiles`); assert.equal(r.cells[0], mouth.entry); assert.equal(r.cells[1], mouth.from);
		r.cells.slice(1).forEach((c, k) => assert.equal(Math.abs(c % W - r.cells[k] % W) + Math.abs(((c / W) | 0) - ((r.cells[k] / W) | 0)), 1, 'a gap in the river')); const e = r.cells[r.cells.length - 1], x = e % W, y = (e / W) | 0; assert.ok(hill.has(e) || !x || !y || x === W - 1 || y === H - 1, `seed ${seed}: it begins at ${x},${y}`);
		const rocks = lakeRocks({ W, H, lakes, rng: xorshift(seed) }); assert.equal(rocks.length, 2); for (const c of rocks) assert.ok(round(c, W, H).every(u => wet.has(u)), 'a rock at the shore');
	}
});
