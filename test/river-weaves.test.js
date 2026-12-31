/** river-weaves.test.js - one river, with those it joins, crosses roads at most twice within 16 tiles (rulecheck R19; S829, seed 840777: three times). On drawn ground, no map is made. */
'use strict';
const test = require('node:test'), assert = require('node:assert'), { buildRiverNetwork } = require('../src/biome/rivernet');
// a strip 16 tiles wide from the upper to the lower edge, with roads across it
const W = 40, H = 40, forbid = Uint8Array.from({ length: W * H }, (_, c) => (c % W < 12 || c % W > 27 ? 1 : 0));
const roads = rows => { const r = new Uint8Array(W * H); for (const y of rows) for (let x = 0; x < W; x++) r[y * W + x] = 1; return r; };
const draw = s => () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** The most crossings of one river within 16 tiles of one of them. */
function most(cells, road) {
	const left = new Set(cells); let top = 0;
	while (left.size) {
		const s = left.values().next().value, q = [s]; left.delete(s);
		for (let h = 0; h < q.length; h++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const x = q[h] % W + a, y = ((q[h] / W) | 0) + b, n = y * W + x; if (x >= 0 && y >= 0 && x < W && y < H && left.delete(n)) q.push(n); }
		const on = q.filter(c => road[c]); for (const c of on) top = Math.max(top, on.filter(d => Math.max(Math.abs(c % W - d % W), Math.abs(((c / W) | 0) - ((d / W) | 0))) <= 16).length);
	}
	return top;
}
const sweep = road => { const r = { laid: 0, crossed: 0, top: 0 }; for (let s = 1; s <= 40; s++) { const cells = buildRiverNetwork(W, H, draw(s), 0.03, { road, forbid, water: new Uint8Array(W * H) }), n = most(cells, road); r.laid += cells.size > 0; r.crossed += n > 0; r.top = Math.max(r.top, n); } return r; };

test('three roads close together are not all crossed by one river, one road is still crossed', () => {
	const three = sweep(roads([14, 20, 26])); assert.ok(three.top <= 2 && three.laid >= 36, JSON.stringify(three));
	const one = sweep(roads([20])); assert.ok(one.crossed >= 30, JSON.stringify(one));
});
