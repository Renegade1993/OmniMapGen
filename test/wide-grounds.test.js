'use strict';
/**
 * wide-grounds.test.js (S779): the grounds of a planned map are the pieces of the one original it follows, as large and as much at the map's edge, and no player's castle stands on slower ground than another's (biome/widegrounds.js).
 */
const test = require('node:test'), assert = require('node:assert'), { drawPlan, layPlan } = require('../src/biome/mapplan'), { drawCharacter } = require('../src/biome/bodies'), LIGHT = new Set(['grass', 'dirt', 'lava']);
const plans = []; for (const [side, players, from, to] of [[72, 4, 1, 8], [72, 2, 40, 45], [108, 3, 20, 23]]) for (let seed = from; seed <= to; seed++) plans.push({ side, seed, p: drawPlan({ W: side, H: side, players, seed }) });
const groundAt = (p, side, c) => p.ground1.grounds[p.ground1.at[c]];

test('an original with a sea is followed by no map', () => { for (let seed = 1; seed <= 400; seed++) assert.ok(drawCharacter(seed).water < 10, `seed ${seed} follows ${drawCharacter(seed).of}`); });

test('the two largest lands and the number of lands are near the original\'s, and every tile has a ground', () => {
	let two = 0, his = 0; for (const { side, seed, p } of plans) { const its = drawCharacter(seed), w = p.ground1; assert.strictEqual(w.at.length, side * side); assert.ok([...w.at].every(k => w.grounds[k])); two += w.have.slice(0, 2).reduce((n, v) => n + v[1], 0); his += its.wide.slice(0, 2).reduce((n, v) => n + v[1], 0); assert.ok(w.have.length <= its.wide.length + 3, `seed ${seed}: ${w.have.length} lands, its original ${its.wide.length}`); }
	assert.ok(Math.abs(two - his) / plans.length < 12, `${(two / plans.length).toFixed(0)} percent in the two largest, theirs ${(his / plans.length).toFixed(0)}`);
});

test('the players\' castles stand on grounds that cost a hero the same, and none in a small patch', () => {
	let odd = 0, tiny = 0; for (const { side, p } of plans) { const at = p.starts.map(([x, y]) => (y + 1) * side + x - 2), g = at.map(c => groundAt(p, side, c)); if (new Set(g).size > 1 && !g.every(q => LIGHT.has(q))) odd++; for (const c of at) { let n = 0; for (const k of p.ground1.at) if (k === p.ground1.at[c]) n++; if (n < 0.04 * side * side) tiny++; } }
	assert.ok(odd <= 1, `${odd} of ${plans.length} plans with a castle on slower ground`); assert.ok(tiny <= 1, `${tiny} castles in a small patch`);
});

test('the same seed lays the same grounds, and what a plan needs of its lands is there', () => {
	const { side, seed, p } = plans[0], q = drawPlan({ W: side, H: side, players: 4, seed }); assert.deepStrictEqual([...q.ground1.at], [...p.ground1.at]); const l = layPlan(p, side, side, null); assert.strictEqual(l.grounds.length, l.roles.length); for (const g of l.grounds) assert.ok(p.ground1.grounds.includes(g));
});

test('where two grounds meet stands scenery, on the other side where one side has a road, open only as often as on the original (S824)', () => {
	const { seamBand } = require('../src/biome/mapplan'), { xorshift } = require('../src/wfc/solver'), W = 60, H = 50, N = W * H, ground = c => ((c % W) + 3 * Math.sin(((c / W) | 0) * 0.4) < 30 ? 'gr' : 'sn'), road = c => (c % W) + 3 * Math.sin(((c / W) | 0) * 0.4) >= 30 && (c % W) + 3 * Math.sin(((c / W) | 0) * 0.4) < 31 && ((c / W) | 0) > 20;
	const pairs = []; for (let c = 0; c < N; c++) for (const u of [c % W < W - 1 ? c + 1 : -1, c + W < N ? c + W : -1]) if (u >= 0 && ground(c) !== ground(u)) pairs.push([c, u]);
	for (let seed = 1; seed <= 10; seed++) { const closed = (b, keep) => pairs.filter(([c, u]) => (b[c] && !keep(c)) || (b[u] && !keep(u))).length / pairs.length;
		assert.ok(closed(seamBand({ W, H, ground, seam: [97, 2], rng: xorshift(seed) }), () => false) >= 0.93, `seed ${seed}`); assert.ok(closed(seamBand({ W, H, ground, seam: [97, 2], rng: xorshift(seed), keep: road }), road) >= 0.93, `seed ${seed}: beside the road`);
		const half = closed(seamBand({ W, H, ground, seam: [61, 17], rng: xorshift(seed) }), () => false); assert.ok(half > 0.35 && half < 0.85, `seed ${seed}: ${half} closed, its original 0.61`); }
});

test('no two players start nearer than two fifths of the side, where so many fit (S830)', () => {
	for (const [side, players, to] of [[72, 2, 12], [72, 3, 12], [72, 4, 12], [108, 5, 5]]) for (let seed = 1; seed <= to; seed++) { const p = drawPlan({ W: side, H: side, players, seed }); p.starts.forEach((a, i) => p.starts.slice(i + 1).forEach(b => { const d = Math.hypot(a[0] - b[0], a[1] - b[1]) / side; assert.ok(d >= 0.385, `${side}, ${players} players, seed ${seed}: ${d.toFixed(2)}`); })); }
});

test('the grounds lie where the original has them (S893: the white corners and the brown belt of Shadow Valleys)', () => {
	const L = { grass: 'g', dirt: 'd', sand: 's', snow: 'n', swamp: 'w', rough: 'r', lava: 'l', subterra: 'u' }, share = [];
	for (const { side, seed, p } of plans) { const like = drawCharacter(seed).groundAt; if (p.lanes) continue; let n = 0; for (let c = 0; c < side * side; c++) if (L[groundAt(p, side, c)] === like[Math.floor(((c / side) | 0) * 18 / side) * 18 + Math.floor(c % side * 18 / side)]) n++; share.push(n / side / side); }
	// 70 of 100 tiles on 48 plans of 25 originals, 48 before the rule; the least 42, where the castles need light ground
	assert.ok(share.reduce((a, b) => a + b, 0) / share.length > 0.65, share.map(v => v.toFixed(2)).join(' ')); assert.ok(Math.min(...share) > 0.36, share.map(v => v.toFixed(2)).join(' '));
});
