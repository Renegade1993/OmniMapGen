/**
 * golems-ground.test.js - Golems Aplenty's ground lies as its original scenario has it (src/biome/weave.js, mod/template-settings.json; S730, S725). No map is made: a 72 x 72 land woven under many seeds.
 * The original: one dirt land that runs through the whole surface, 13 patches of grass of 17 to 371 tiles (28 percent) with the largest round the starting towns, three fields of snow (13.6 percent) round the Tower town.
 */
'use strict';
const test = require('node:test'), assert = require('node:assert');
const { weaveGrounds } = require('../src/biome/weave'), { templateSettings } = require('../src/rmg/template'), { styleOf } = require('../src/biome/artpass');
const { xorshift } = require('../src/wfc/solver');
const W = 72, H = 72, own = templateSettings('Golems Aplenty'), at = (x, y) => y * W + x;
const STARTS = [at(12, 10), at(58, 10), at(12, 34), at(58, 34)], HEART = at(36, 58), wet = c => c % W > 66 && c > at(0, 60);
const run = seed => { const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r();
	return weaveGrounds({ W, H, rng: r, land: c => !wet(c), lead: 'dt', woven: { ...own.ground.woven, ground: 'gr' }, fields: { ...own.ground.fields, ground: 'sn' }, starts: STARTS, heart: HEART, far: c => c > at(0, 40), towns: [...STARTS, HEART], townLand: own.ground.townLand }); };
const patches = (g, code) => { const seen = new Uint8Array(W * H), out = []; for (let s = 0; s < W * H; s++) { if (seen[s] || g[s] !== code) continue; const q = [s]; seen[s] = 1; for (let h = 0; h < q.length; h++) { const x = q[h] % W, y = (q[h] / W) | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = x + a, v = y + b, n = v * W + u; if (u >= 0 && v >= 0 && u < W && v < H && !seen[n] && g[n] === code) { seen[n] = 1; q.push(n); } } } out.push(q); } return out; };
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

test('the settings name the original\'s grounds and scenery', () => {
	assert.strictEqual(own.ground.lead, 'dirt'); assert.strictEqual(own.ground.woven.ground, 'grass'); assert.strictEqual(own.ground.fields.ground, 'snow');
	const s = styleOf(own.scenery); assert.strictEqual(s.shares('sn').mountain, 51); assert.strictEqual(s.shares('zz').tree, s.shares('dt').tree, 'a ground it does not name');
});

test('dirt runs through the map, grass lies in it in patches, snow in three fields round the town', () => {
	const grass = [], snow = [], one = [];
	for (const seed of SEEDS) {
		const { ground: g } = run(seed), land = g.filter(v => v !== null).length, n = k => g.filter(v => v === k).length / land;
		for (let c = 0; c < W * H; c++) assert.strictEqual(g[c] === null, wet(c), 'the water stays');
		grass.push(n('gr')); snow.push(n('sn')); const dirt = patches(g, 'dt').map(p => p.length), all = dirt.reduce((a, b) => a + b, 0); one.push(Math.max(...dirt) / all);
		const fields = patches(g, 'sn').filter(p => p.length >= 40); assert.ok(fields.length >= 2 && fields.length <= 4, `seed ${seed}: ${fields.length} fields`); assert.ok(fields.some(p => p.some(c => Math.hypot(c % W - 36, ((c / W) | 0) - 58) <= 2)), `seed ${seed}: the town stands in one`);
		assert.ok(patches(g, 'gr').filter(p => p.length >= 12).length >= 6, `seed ${seed}: patches of grass`);
		for (let c = 0; c < W * H; c++) if (g[c] === 'gr') for (const d of [c % W ? c - 1 : c, c % W < W - 1 ? c + 1 : c, c - W, c + W]) if (g[d] === 'sn') assert.fail(`seed ${seed}: grass on snow at ${c % W},${(c / W) | 0}`);
	}
	const mid = a => a.slice().sort((x, y) => x - y)[a.length >> 1]; assert.ok(Math.abs(mid(grass) - 0.28) < 0.05, `grass ${mid(grass).toFixed(2)}`); assert.ok(Math.abs(mid(snow) - 0.136) < 0.03, `snow ${mid(snow).toFixed(2)}`); assert.ok(mid(one) > 0.9, `the dirt hangs together: ${mid(one).toFixed(2)}`);
});

test('no start stands on a spot: its land has the scenario\'s 371 tiles at least and the whole town lies in it; the Tower\'s snow is as it was (S746)', () => {
	assert.strictEqual(own.ground.townLand, 371); let green = 0, dirt = 0; const mid = [at(12, 30), at(17, 11), at(58, 43), at(58, 13)], middle = at(39, 31);
	for (const [starts, heart, south] of [[STARTS, HEART, 40], [mid, middle, 25]]) for (const seed of SEEDS) {
		const r = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r(); const round = c => starts.some(s => Math.hypot(c % W - s % W, ((c / W) | 0) - ((s / W) | 0)) < 13);
		const { ground: g } = weaveGrounds({ W, H, rng: r, land: c => !wet(c), lead: 'dt', woven: { ...own.ground.woven, ground: 'gr' }, fields: { ...own.ground.fields, ground: 'sn' }, starts, heart, far: c => c > at(0, south) && !round(c), towns: [...starts, heart], townLand: 371 });
		for (const t of starts) {
			const land = patches(g, g[t]).find(p => p.includes(t)); assert.ok(land.length >= 371, `seed ${seed}: the town at ${t % W},${(t / W) | 0} on ${land.length} tiles of ${g[t]}`); g[t] === 'gr' ? green++ : dirt++;
			for (let y = -5; y <= 2; y++) for (let x = -3; x <= 3; x++) if (g[t + y * W + x] !== null) assert.strictEqual(g[t + y * W + x], g[t], `seed ${seed}: the town at ${t % W},${(t / W) | 0} on two grounds`);
		}
		const r2 = xorshift((Math.imul(seed ^ 0x51ed, 0x9e3779b1) >>> 0) || 1); for (let i = 0; i < 8; i++) r2();
		const was = weaveGrounds({ W, H, rng: r2, land: c => !wet(c), lead: 'dt', woven: { ...own.ground.woven, ground: 'gr' }, fields: { ...own.ground.fields, ground: 'sn' }, starts, heart, far: c => c > at(0, south) && !round(c) }).ground; for (let c = 0; c < W * H; c++) assert.strictEqual(g[c] === 'sn', was[c] === 'sn', `seed ${seed}: the snow`);
	}
	assert.ok(green >= 30 && dirt >= 100, `${green} starts on grass, ${dirt} on dirt`);
});

test('no two seeds weave alike, and the same seed weaves the same', () => {
	const a = run(1).ground, b = run(2).ground; assert.deepStrictEqual(run(1).ground, a); assert.ok(a.filter((v, c) => v !== b[c]).length > 600);
});

test('on two levels the Tower\'s land stays on the surface and the caves lie below, on every seed', () => {
	const { loadTemplate, resolveZones, buildZonePlan } = require('../src/rmg/template'), raw = JSON.parse(JSON.stringify(loadTemplate('Golems Aplenty').raw));
	for (const [id, level] of Object.entries(own.zoneLevels)) raw.zones[id] = { ...raw.zones[id], forcedLevel: level };
	for (const undergroundStarts of [0, 1]) for (const seed of SEEDS) {
		const p = buildZonePlan(raw, resolveZones(raw), { w: 72, h: 72, levels: 2, players: 4, humans: 4, seed, starts: ['surface', 'surface', 'surface', 'surface'], undergroundStarts }, new Set());
		assert.deepStrictEqual(p.perLevel.map(l => l.map(z => z.id).sort()), [[1, 2, 3, 4, 5], [6, 7]], `seed ${seed}, underground starts ${undergroundStarts}`);
	}
});
