'use strict';
/**
 * The grounds, the castles to take and the kinds of mines of a planned map are those of the one original whose row it follows (biome/ownlands.js, S752). No map is made here: plans of 72 and 108 tiles, with their patches of other grounds.
 */
const test = require('node:test'), assert = require('node:assert'), { drawPlan, layPlan, mineDecks } = require('../src/biome/mapplan'), { rowFor, castlesFor, dealMines, LIGHT, TABLE } = require('../src/biome/ownlands'), { layPatches } = require('../src/biome/groundpatches'), { drawCharacter } = require('../src/biome/bodies');
const seeded = s => { let a = (s * 7919 + 17) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const plans = []; for (let s = 1; s <= 48; s++) { const W = s % 4 ? 72 : 108, players = 2 + s % 4, seed = 9000 + 31 * s, p = drawPlan({ W, H: W, players, seed, levers: {} }); plans.push({ p, W, players, seed, l: layPlan(p, W, W, p.starts.map(([x, y]) => ({ x, y }))), its: rowFor(seed, W) }); }
const mean = v => v.reduce((a, b) => a + b, 0) / v.length, r = (x, y) => { const mx = mean(x), my = mean(y); let xy = 0, xx = 0, yy = 0; x.forEach((v, i) => { xy += (v - mx) * (y[i] - my); xx += (v - mx) ** 2; yy += (y[i] - my) ** 2; }); return xy / Math.sqrt(xx * yy); };

test('a planned map has the grounds of its own original, each on as much of the land', () => {
	const off = [], grass = [[], []], slow = [], scraps = []; for (const { p, W, l, its: part, seed } of plans) {
		// since S779 the grounds are the wide lands of the whole original (widegrounds.js), on a small map too; without them the patches of its part, as before
		const w = p.ground1, wide = {}; if (w) { const row = drawCharacter(seed).wide, all = row.reduce((a, q) => a + q[1], 0); for (const [g, n] of row) wide[g] = (wide[g] || 0) + 100 * n / all; } const its = w ? { land: wide } : part;
		for (const g of [...p.homes, p.middle, ...p.bays]) assert.ok(its.land[g] > 0, `${seed}: ${g} is no ground of its original`);
		const out = w ? Array.from(w.at, k => w.grounds[k]) : Array.from(l.zone, z => l.grounds[z]), homes = l.roles.map((q, z) => (q === 'home' ? z : -1)).filter(z => z >= 0).map(z => ({ z, at: [l.seeds[z].x, l.seeds[z].y] }));
		if (!w) layPatches({ W, H: W, out, zone: c => l.zone[c], homes, others: l.roles.map((q, z) => z).filter(z => l.roles[z] !== 'home'), center: [p.cx, p.cy], towns: [...homes.map(h => h.at), ...l.towns.map(t => [t.x, t.y])], codeOf: g => g, nameOf: g => g, rng: seeded(seed), its });
		const n = {}; for (const g of out) n[g] = (n[g] || 0) + 100 / out.length; let sum = 0; for (const g of new Set([...Object.keys(n), ...Object.keys(its.land)])) sum += Math.abs((n[g] || 0) - (its.land[g] || 0)) / 2; off.push(sum); grass[0].push(its.land.grass || 0); grass[1].push(n.grass || 0);
		if (!w) for (const h of homes) assert.strictEqual(out[h.at[1] * W + h.at[0]], l.grounds[h.z], `${seed}: a castle stands in a patch`);
		// stretches of 60 tiles and fewer to 72 by 72 tiles: one on the originals at the middle (the lead, 2026-12-26), ten here before what a patch cuts off went to the ground beside it
		{ const seen = new Uint8Array(W * W); let k = 0; for (let c0 = 0; c0 < W * W; c0++) { if (seen[c0]) continue; const q = [c0]; seen[c0] = 1; for (let h = 0; h < q.length; h++) for (const u of [q[h] % W ? q[h] - 1 : -1, q[h] % W < W - 1 ? q[h] + 1 : -1, q[h] - W, q[h] + W]) if (u >= 0 && u < W * W && !seen[u] && out[u] === out[c0]) { seen[u] = 1; q.push(u); } if (q.length <= 60) k++; } scraps.push(k * 5184 / W / W); }
		// a ground that slows a hero: the same share of every player's country, or nearly
		const shares = homes.map(h => { let a = 0, b = 0; for (let c = 0; c < out.length; c++) if (l.zone[c] === h.z) { a++; if (!LIGHT.includes(out[c])) b++; } return 100 * b / a; }); slow.push(Math.max(...shares) - Math.min(...shares)); }
	assert.ok(scraps.sort((a, b) => a - b)[scraps.length >> 1] <= 1, `scraps to 72x72: ${scraps.map(v => v.toFixed(0)).join(' ')}`); assert.ok(mean(off) < 8, `${mean(off).toFixed(1)} percent of the land on another ground than its original's`); assert.ok(r(...grass) > 0.9, `grass r ${r(...grass).toFixed(2)}`); assert.ok(mean(slow) < 9, `slow ground in the countries differs by ${mean(slow).toFixed(1)} percent of a country`);
});

test('a map smaller than its original follows one part of it', () => {
	const big = TABLE.rows.filter(q => q.tiles > 1.5 * 72 * 72); assert.ok(big.every(q => q.parts && q.parts[72].length)); let same = 0; for (let s = 1; s <= 60; s++) { const a = rowFor(s, 72), b = rowFor(s, 144); assert.deepEqual(a.mines, b.mines); if (a.land === b.land) same++; } assert.ok(same > 10 && same < 60, `${same} of 60 alike`);
});

test('there are as many castles to take as on the original, or as near to it as gives every player the same', () => {
	const theirs = [], ours = []; for (const { p, W, players, l, seed, its } of plans) {
		const want = castlesFor(seed, W * W, players), side = l.towns.filter(t => l.roles[t.zone] === 'bay' && !l.free.includes(t.zone)); theirs.push(its.castles); ours.push(1000 * (players + l.towns.length) / W / W);
		assert.ok([0, p.heads.length, p.heads.length / 2].includes(side.length), `${seed}: ${side.length} castles in ${p.heads.length} side lands`); if (p.layout === 'behind') assert.ok(!side.length || side.length === players, `${seed}: ${side.length} of ${players} players have a castle behind theirs`); if (!want && !p.free.length) assert.ok(l.towns.length <= 1, `${seed}: ${l.towns.length} where its original has none`); }
	/* the pool has 19 originals (S907), too alike in their castles for a correlation: each map is held against its own number, as far as every player gets the same */ const near = plans.filter(v => castlesFor(v.seed, v.W * v.W, v.players) <= v.p.heads.length + v.p.free.length + 1), miss = near.filter(v => Math.abs(v.l.towns.length - castlesFor(v.seed, v.W * v.W, v.players)) > Math.max(1, v.players / 2)); assert.ok(near.length >= 10 && miss.length <= 0.15 * near.length, `${miss.length} of ${near.length}: ${miss.map(v => `${v.seed} ${v.l.towns.length} for ${castlesFor(v.seed, v.W * v.W, v.players)}`).join(', ')}`); assert.ok(Math.abs(mean(theirs) - mean(ours)) < 0.25, `${mean(theirs).toFixed(2)} and ${mean(ours).toFixed(2)} to 1,000 tiles`);
});

test('the mines are of its kinds, in its numbers; every country has the same, and every kind stands somewhere', () => {
	const gold = [[], []]; for (const { p, W, l, its, seed } of plans) {
		const size = l.roles.map(() => 0); for (const z of l.zone) size[z]++; const decks = mineDecks(p, l, size, {}).map(d => d.list), homes = l.roles.map((q, z) => z).filter(z => l.roles[z] === 'home'), all = decks.flat(); for (const z of homes) assert.deepEqual(decks[z], decks[homes[0]], `${seed}`);
		if (p.layout === 'behind') { const own = l.roles.map((q, z) => z).filter(z => l.owners[z]), n = Math.min(...own.map(z => decks[z].length)), worth = z => decks[z].slice(0, n).map(k => (/^(alch|sulf|crys|gem)/.test(k) ? 'dear' : k)); for (const z of own) assert.deepEqual(worth(z), worth(own[0]), `${seed}: side lands`); }
		TABLE.kinds.forEach((k, j) => { if (its.mines[j] && j > 1 && l.roles.some((q, z) => q !== 'home' && !l.owners[z])) assert.ok(all.includes(k), `${seed}: no ${k}`); }); gold[0].push(its.mines[6]); gold[1].push(1000 * all.filter(k => k === 'goldMine').length / W / W); }
	assert.ok(r(...gold) > 0.7, `gold mines r ${r(...gold).toFixed(2)}`); assert.deepEqual(dealMines([{ home: true, count: 0 }, { count: 0 }], 5), [[], []], 'the Mines slider at none');
});
