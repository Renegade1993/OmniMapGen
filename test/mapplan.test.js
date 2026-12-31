'use strict';
// S752: the plan of an Open Country map (biome/mapplan.js) and the gathering of its woods (biome/gatherwoods.js)
const test = require('node:test'), assert = require('node:assert');
const { waysOf, drawPlan, layPlan, rangeBand, kindsFor, farLands } = require('../src/biome/mapplan'), { gather, woodsOf } = require('../src/biome/gatherwoods');
let drawn = null; const each = f => { if (!drawn) { drawn = []; for (const [W, H] of [[72, 72], [108, 108], [144, 144]]) for (let n = 2; n <= 6; n++) for (let seed = 1; seed <= (W > 72 ? 5 : 25); seed++) { const p = drawPlan({ W, H, players: n, seed }); drawn.push([p, W, H, n, seed, layPlan(p, W, H, p.starts.map(([x, y]) => ({ x, y })))]); } } for (const d of drawn) f(...d); };

test('a seed has its plan, the same every time; the seeds differ', () => {
	assert.deepEqual(drawPlan({ W: 72, H: 72, players: 4, seed: 9 }), drawPlan({ W: 72, H: 72, players: 4, seed: 9 }));
	const kinds = new Set(); for (let s = 1; s <= 160; s++) { const p = drawPlan({ W: 72, H: 72, players: 4, seed: s }); kinds.add(`${p.layout} ${p.center}`); }
	// lanes: only a map that follows an original with them (S883)
	const drawn1 = [...kinds].filter(k => !k.startsWith('lanes ')); assert.equal(drawn1.length, 21, [...kinds].sort().join(', ')); assert.ok(kinds.size > 21, 'no map with lanes among 160');
});

test('every start stands in its own country, thirteen tiles and more from the others, and no land is a scrap', () => {
	const bad = []; each((p, W, H, n, seed, l) => {
		const { zone, roles, grounds } = l, size = roles.map(() => 0); for (const z of zone) size[z]++; assert.equal(grounds.length, roles.length);
		let near = 99; p.starts.forEach(([x, y], i) => { if (zone[y * W + x] !== i) bad.push(`${W} ${n} ${seed} start ${i} outside`); p.starts.slice(i + 1).forEach(([a, b]) => { near = Math.min(near, Math.hypot(a - x, b - y)); }); });
		if (near < 12.9) bad.push(`${W} ${n} ${seed} starts ${near.toFixed(1)} apart (${p.layout})`); if (Math.min(...size) < 60) bad.push(`${W} ${n} ${seed} land of ${Math.min(...size)} tiles`); }); assert.deepEqual(bad, []);
});

test('no castle stands on a ground that costs its player more steps than the others pay', () => {
	// plain: the map's own original is one ground from end to end (3 of the 35, War of the Mighty among them); the grounds themselves: own-lands.test.js
	// the grounds are wide lands that go over the borders of the countries (S779, widegrounds.js), so it is asked where each castle stands
	const cost = { grass: 0, dirt: 0, lava: 0 }; let plain = 0, all = 0; each((p, W, H, n, seed) => { const w = p.ground1, own = new Set(p.starts.map(([x, y], i) => (w ? w.grounds[w.at[(y + 1) * W + x - 2]] : p.homes[p.mine[i]]))), its = require('../src/biome/ownlands').rowFor(seed, W).land; all++; if (Math.max(...Object.values(its)) > 99) { plain++; assert.equal(new Set([...p.homes, p.middle, ...p.bays]).size, 1, 'one ground from end to end'); return; }
		if (own.size > 1) for (const g of own) assert.ok(g in cost, `${W} ${n} ${seed} ${p.layout}: ${[...own]}`); });
	assert.ok(plain > 0.02 * all && plain < 0.25 * all, `${plain} of ${all} plans are of one ground`);
});

test('every start has nine tenths of the richest one\'s ground, or nearly, and the kinds a map can be come up alike', () => {
	const n = {}, more = {}; let low = 1; for (let players = 2; players <= 6; players++) for (let seed = 1; seed <= 40; seed++) { const p = drawPlan({ W: 72, H: 72, players, seed }); low = Math.min(low, p.even); const m = players < 5 ? n : more; m[p.layout] = (m[p.layout] || 0) + 1; }
	// with five and six players a land behind every castle leaves no room for starts two fifths of the side apart (S830), so that kind is drawn for two to four
	assert.ok(!more.behind && ['between', 'belt', 'knots', 'ends'].every(k => more[k] >= 10), JSON.stringify(more));
	assert.ok(low >= 0.88, `${low}`); for (const [k, least, most] of [['behind', 12, 28], ['between', 12, 28], ['ends', 12, 28], ['knots', 12, 28], ['belt', 12, 28], ['star', 5, 18], ['leaves', 5, 18]]) assert.ok(n[k] >= least && n[k] <= most, `${k} ${JSON.stringify(n)}`);
	assert.ok(!kindsFor(2, 72).includes('star') && !kindsFor(5, 72).includes('leaves') && kindsFor(5, 108).includes('star') && kindsFor(4, 72).length === 7);
});

test('the ranges keep off the starts', () => { each((p, W, H, n, seed, l) => { const band = rangeBand(p, l.roles, l.zone, W, H); for (const [x, y] of p.starts) assert.ok(!band[y * W + x]); }); });

test('gathered woods: as many tiles as before or fewer, larger masses, and no two grounds joined that a wall keeps apart', () => {
	const W = 40, H = 30, wood = new Uint8Array(W * H); let s = 5; const rng = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; }; for (let c = 0; c < W * H; c++) wood[c] = c % W === 20 ? 2 : rng() < 0.3 ? 1 : 0;
	const open = c => !wood[c], ok = () => true, count = () => wood.reduce((n, v) => n + (v === 1), 0), lone = () => { let n = 0; for (let c = 0; c < W * H; c++) if (wood[c] === 1 && ![1, -1, W, -W].some(d => wood[c + d])) n++; return n; }, a = count(), b = lone();
	const r = gather({ W, H, wood: c => wood[c] === 1, may: c => wood[c] !== 2, open, keep: () => false, stay: () => false, calmAt: open, walk: ok, calm: ok, clear: c => { wood[c] = 0; }, fill: c => { wood[c] = 1; return true; } });
	assert.ok(r.moved > 20); assert.ok(count() <= a); assert.ok(lone() < b / 4, `${lone()} of ${b}`); for (let y = 0; y < H; y++) assert.equal(wood[y * W + 20], 2);
});

test('every land is one piece, and a wild land that crosses the map touches every country and has its castles in it', () => {
	const bad = []; each((p, W, H, n, seed, l) => {
		const size = l.roles.map(() => 0), seen = new Uint8Array(W * H), most = l.roles.map(() => 0); for (const z of l.zone) size[z]++;
		for (let c0 = 0; c0 < W * H; c0++) { if (seen[c0]) continue; const q = [c0], z = l.zone[c0]; seen[c0] = 1; for (let h = 0; h < q.length; h++) for (const u of [q[h] % W ? q[h] - 1 : -1, q[h] % W < W - 1 ? q[h] + 1 : -1, q[h] - W, q[h] + W]) if (u >= 0 && u < W * H && !seen[u] && l.zone[u] === z) { seen[u] = 1; q.push(u); } most[z] = Math.max(most[z], q.length); }
		size.forEach((s, z) => { if (most[z] < s) bad.push(`${W} ${n} ${seed} ${p.layout}: land ${z} (${l.roles[z]}) in pieces, ${most[z]} of ${s} in the largest`); });
		if (!p.big) return; const touch = new Array(n).fill(0); for (let c = 0; c < W * H; c++) if (l.zone[c] === n) for (const u of [c % W ? c - 1 : -1, c % W < W - 1 ? c + 1 : -1, c - W, c + W]) if (u >= 0 && u < W * H && l.zone[u] < n) touch[l.zone[u]]++; if (Math.min(...touch) < 12) bad.push(`${W} ${n} ${seed} ${p.layout}: a country with ${Math.min(...touch)} tiles of border to the wild land`);
		for (const t of l.towns) if (l.zone[t.y * W + t.x] !== t.zone) bad.push(`${W} ${n} ${seed} ${p.layout}: a castle to take outside its land at ${t.x},${t.y}`); }); assert.deepEqual(bad, []);
});

test('the woods of a map with a wild land stand in the countries at the same places, and in the wild land off its castles', () => {
	const p = drawPlan({ W: 72, H: 72, players: 4, seed: 11, layout: 'belt' }), l = layPlan(p, 72, 72, p.starts.map(([x, y]) => ({ x, y }))), wild = [...l.zone.keys()].filter(c => l.zone[c] === 4), pull = woodsOf(p, 72, 72, () => 0.5, 3, 0.075, wild, l.towns), sum = [0, 0, 0, 0, 0];
	for (let c = 0; c < 72 * 72; c++) if (pull(c) > 0.5) sum[l.zone[c]]++; assert.ok(Math.min(...sum) >= 20, sum.join('/')); for (const t of l.towns) assert.equal(pull(t.y * 72 + t.x), 0);
});

test('a large map with few players has countries that are nobody\'s, each with a castle to take, and every player as much ground as the others', () => {
	const { countriesEach } = require('../src/biome/mapplan'); assert.deepEqual([[2, 72], [2, 108], [3, 108], [4, 108], [2, 144], [4, 144], [6, 144], [2, 252]].map(([n, w]) => countriesEach(n, w * w)), [1, 2, 2, 1, 3, 2, 1, 4]);
	const bad = [], kinds = new Set(); for (const [W, n] of [[108, 2], [108, 3], [144, 2], [144, 4]]) for (const layout of kindsFor(n * countriesEach(n, W * W), W)) {
		const seed = 5, p = drawPlan({ W, H: W, players: n, seed, layout }), l = layPlan(p, W, W, p.starts.map(([x, y]) => ({ x, y }))), size = l.roles.map(() => 0); for (const z of l.zone) size[z]++; const name = `${W} ${n} ${layout}`; kinds.add(layout);
		if (p.starts.length !== n || p.mine.length + p.free.length !== p.axis.length || l.free.length !== p.free.length || !l.free.length) bad.push(`${name}: ${p.starts.length} starts, ${l.free.length} free`);
		p.starts.forEach(([x, y], i) => { if (l.zone[y * W + x] !== i) bad.push(`${name}: start ${i} outside its country`); }); if (p.even < 0.88) bad.push(`${name}: even ${p.even.toFixed(2)}`);
		for (const z of l.free) { if (size[z] < 400) bad.push(`${name}: nobody's country of ${size[z]} tiles`); if (!l.towns.some(t => t.zone === z)) bad.push(`${name}: no castle in ${z}`); if (l.roles[z] !== 'bay') bad.push(`${name}: role ${l.roles[z]}`); }
		const own = l.free.length ? size.slice(0, n) : []; if (Math.min(...own) < 0.7 * Math.max(...own)) bad.push(`${name}: countries of ${own.join('/')}`); }
	assert.deepEqual(bad, []);
});

test('a planned map deals mines, dwellings and guarded places: every player the same, by the land, in the numbers of the originals', () => {
	const { dealOf, amountsOf } = require('../src/biome/mapplan'), p = drawPlan({ W: 72, H: 72, players: 4, seed: 3, layout: 'belt' }), a = dealOf(p, 'home', 700, 900), b = dealOf(p, 'home', 1100, 900);
	assert.deepEqual([a.mines, a.dwellings, a.banks], [b.mines, b.dwellings, b.banks]); assert.ok(a.dwellings.length >= 1 && a.dwellings[0] <= 2 && a.mines >= 1);
	assert.equal(dealOf(p, 'home', 900, 900, { mines: 0, dwellings: 0 }).dwellings.length, 0); assert.ok(dealOf(p, 'middle', 1600, 900, { mines: 2 }).mines > dealOf(p, 'middle', 1600, 900).mines);
	// all of them from the one original the map follows (S752, thingsown.js, 2026-12-25): the empty ones and the crowded ones both come up
	const { drawCharacter } = require('../src/biome/bodies'), all = [...Array(300)].map((_, i) => { const q = amountsOf(i + 1, 72), row = drawCharacter(i + 1); assert.deepEqual([q.mines, q.dwellings, q.banks, q.others, q.stacks], [Math.max(3, row.mines), row.dwellings, row.guarded, row.others, row.stacks]); return q; });
	for (const [k, few, many] of [['mines', 3.6, 7], ['dwellings', 1.2, 5], ['others', 9, 25], ['stacks', 8, 16]]) assert.ok(Math.min(...all.map(q => q[k])) < few && Math.max(...all.map(q => q[k])) > many, k);
});

test('the sliders of the zones and borders pages move a planned map, and a map with none moved is what it was', () => {
	const { richLands } = require('../src/biome/mapplan'), make = levers => { const p = drawPlan({ W: 72, H: 72, players: 4, seed: 90004, layout: 'between', levers }); return [p, layPlan(p, 72, 72, p.starts.map(([x, y]) => ({ x, y })))]; }, [p0, l0] = make(undefined), other = l => l.zone.reduce((n, z, c) => n + (z !== l0.zone[c] ? 1 : 0), 0);
	assert.equal(other(make({})[1]), 0); for (const [k, v] of [['zoneCells', 3000], ['zoneCells', 150], ['startZoneShare', 0.8], ['startZoneShare', 0.2], ['zoneSizeVariety', 1], ['biomeWobble', 0], ['biomeWobble', 1.5], ['zoneCap', 4]]) assert.ok(other(make({ [k]: v })[1]) >= 100, `${k} ${v}: ${other(make({ [k]: v })[1])} tiles changed hands`);
	assert.equal(make({ zoneCap: 4 })[1].roles.filter(r => r === 'bay').length, 0); assert.ok(drawPlan({ W: 108, H: 108, players: 2, seed: 7, levers: { zoneCells: 150 } }).free.length > drawPlan({ W: 108, H: 108, players: 2, seed: 7, levers: { zoneCells: 3000 } }).free.length);
	const rng = () => 0.5, rich = levers => richLands({ ...p0, levers }, l0, rng); assert.equal(rich({}), null); assert.equal(rich({ highLootRatio: 1 }).rich.size, l0.roles.length - 4); assert.equal(rich({ highLootRatio: 0, lowLootRatio: 1 }).poor.size, l0.roles.length - 4); assert.ok(rich({ richPlacement: 1 }).rich.has(4)); assert.ok(!rich({ richPlacement: 0 }).rich.has(4));
});

test('castles stand off the middle of their country on three maps of four, seven tiles from its border; the spurs keep off them, a wild land has rooms at its ends', () => {
	const { roomWalls } = require('../src/biome/mapplan'); let off = 0, all = 0, spurred = 0; const bad = []; each((p, W, H, n, seed, l) => {
		const size = new Array(l.roles.length).fill(0), sx = size.slice(), sy = size.slice(); for (let c = 0; c < W * H; c++) { const z = l.zone[c]; size[z]++; sx[z] += c % W; sy[z] += (c / W) | 0; }
		if (p.big || p.layout === 'ends' || p.layout === 'knots') { all++; const far = p.starts.map(([x, y], i) => Math.hypot(x - 2 - sx[i] / size[i], y - 1 - sy[i] / size[i]) / Math.sqrt(size[i] / Math.PI)); if (far.reduce((a, b) => a + b, 0) / n > 0.2) off++; }
		const band = rangeBand(p, l.roles, l.zone, W, H, l.own); p.starts.forEach(([x, y], i) => { let near = 99; for (let b = -5; b <= 5; b++) for (let a = -5; a <= 5; a++) { const u = x - 2 + a, v = y - 1 + b; if (u >= 0 && v >= 0 && u < W && v < H && band[v * W + u] && l.zone[v * W + u] === i) near = Math.min(near, Math.max(Math.abs(a), Math.abs(b))); } if (near < 2) bad.push(`${W} ${n} ${seed} ${p.layout}: a range ${near} tiles from start ${i}`); });
		if (band.some((v, c) => v && l.zone[c] < n)) spurred++; const rooms = roomWalls(p, l.zone, W, H); if (rooms.some(Boolean)) { if (!p.big) bad.push('rooms without a wild land'); for (let c = 0; c < W * H; c++) if (rooms[c] && l.zone[c] !== n) { bad.push('a room\'s wall outside the wild land'); break; } } });
	assert.deepEqual(bad.slice(0, 12), []); assert.ok(off >= 0.55 * all && off <= 0.95 * all, `${off} of ${all} off the middle`); assert.ok(spurred >= 0.95 * drawn.length, `${spurred} of ${drawn.length} with ranges in the countries`);
});

test('roads and rivers come as often as on the originals, and the towns slider sets how many castles there are to take', () => {
	// the draw itself, many times: of the 23 large originals 4 have no road at all, 13 few, 6 a net (roadmaps.js, 2026-12-25; before, the 8 without a road at a castle were taken for maps without any, and eight of twenty of ours had none)
	const n = { none: 0, own: 0, net: 0 }; let dry = 0, s = 12345; const r = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return ((s >>> 8) & 0xffffff) / 0x1000000; }, t = 6000; for (let i = 0; i < t; i++) { const w = waysOf(r); n[w.roads]++; if (!w.rivers) dry++; }
	for (const [k, want] of [['none', 5], ['own', 15], ['net', 8]]) assert.ok(Math.abs(n[k] / t - want / 28) < 0.03, JSON.stringify(n)); assert.ok(Math.abs(dry / t - 3 / 28) < 0.03, `${dry} of ${t} without rivers`);   // 6 of 100 large originals have none (riverbits.js)
	const seen = new Set(); each(p => seen.add(p.roads)); assert.deepStrictEqual([...seen].sort(), ['net', 'own'], 'no plan without roads (S295, S953: they should all have a road out)');
	// a plan takes its roads from the original it follows: none on 4 of the 35, 10 to 45 tiles to 1,000 of land on 19, a net of 58 to 101 on 12 (roadrows.js, 2026-12-25; 25 of 100 of ours were bare before, 11 of 100 originals are)
	const by = { none: 0, own: 0, net: 0 }; for (let seed = 1; seed <= 350; seed++) { const p = drawPlan({ W: 72, H: 72, players: 3, seed, levers: {} }), row = require('../src/biome/bodies').drawCharacter(seed); by[p.roads]++; assert.strictEqual(p.roads, row.roads < 50 ? 'own' : 'net'); assert.strictEqual(p.roadGoal, p.roads === 'own' ? Math.max(16, row.roads) : row.roads); }
	for (const [k, want] of [['none', 0], ['own', 23], ['net', 12]]) assert.ok(Math.abs(by[k] / 350 - want / 35) < 0.08, JSON.stringify(by));
	// a map of an original with many castles to take, and one of an original with none: the slider sets both
	const towns = (seed, v) => { const p = drawPlan({ W: 108, H: 108, players: 4, seed, levers: v === undefined ? {} : { townRatio: v } }); return layPlan(p, 108, 108, p.starts.map(([x, y]) => ({ x, y }))).towns.length; }, usual = [...Array(12).keys()].map(s => towns(s + 1)), most = usual.indexOf(Math.max(...usual)) + 1, none = usual.indexOf(Math.min(...usual)) + 1, many = usual[most - 1]; assert.ok(many >= 4, usual.join(' '));
	assert.equal(towns(most, 0), 0); assert.equal(towns(most, 0.1), many); assert.ok(towns(most, 0.05) < many && towns(most, 0.05) > 0); assert.ok(towns(most, 0.3) > many); assert.ok(towns(none, 0.3) > usual[none - 1], `${usual[none - 1]} and at three times ${towns(none, 0.3)}`);
	for (let seed = 1; seed <= 12; seed++) assert.ok(['between', 'knots'].includes(drawPlan({ W: 72, H: 72, players: 3, seed, levers: { keymasterPockets: 1 } }).layout));
	assert.equal(drawPlan({ W: 72, H: 72, players: 6, seed: 649725905, levers: { keymasterPockets: 1, rolledPockets: true } }).layout, 'lanes', 'a pocket drawn by chance took the lanes of When Dragons Clash away');
});

test('monoliths join far lands that are no player\'s own, on about half of the plans; the tents\' lands stay free of them; Portal share rules', () => {
	let some = 0; const bad = []; each((p, W, H, n, seed, l) => { const f = farLands(p, l, W, H, seed); if (f.length) some++; const used = f.flat(); if (new Set(used).size !== used.length) bad.push(`${W} ${n} ${seed}: a land twice`);
		for (const [a, b] of f) { if (l.roles[a] !== 'bay' || l.roles[b] !== 'bay' || l.owners[a] || l.owners[b]) bad.push(`${W} ${n} ${seed}: ${a} or ${b} is somebody's`); if (Math.hypot(l.seeds[a].x - l.seeds[b].x, l.seeds[a].y - l.seeds[b].y) < W / 3) bad.push(`${W} ${n} ${seed}: ${a} and ${b} are near`); }
		const off = farLands({ ...p, levers: { interconnectPortal: 0 } }, l, W, H, seed), tents = farLands({ ...p, levers: { keymasterPockets: 2 } }, l, W, H, seed), free = l.roles.filter((r, z) => r === 'bay' && !l.owners[z]).length; if (off.length) bad.push('some at Portal share 0'); if (free - 2 * tents.length < Math.min(2, free)) bad.push(`${W} ${n} ${seed}: no land left for two tents`); });
	assert.deepEqual(bad.slice(0, 8), []); assert.ok(some >= 0.35 * drawn.length && some <= 0.65 * drawn.length, `${some} of ${drawn.length} plans`);   // 63 of 127 originals
});
