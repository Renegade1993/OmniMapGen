/**
 * planned-eight.test.js (S752P, 2026-12-25)
 *
 * Open Country's plan for seven and eight players too: they got the old open field. Every start stands in its own country, twelve tiles and more from the next castle, no country is a scrap, and the poorest has most of the richest's
 * ground (its country with the side lands and the middle it touches: where each castle has a foreign land behind it the countries themselves are half as large and less alike). Plans only, no map is made.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { drawPlan, layPlan } = require('../src/biome/mapplan');

for (const [side, players] of [[72, 7], [72, 8], [108, 7], [108, 8]]) test(`${players} players on ${side}x${side}`, () => {
	const kinds = new Set(), even = []; for (let seed = 1; seed <= 6; seed++) {
		const p = drawPlan({ W: side, H: side, players, seed }), { zone, roles } = layPlan(p, side, side, p.starts.map(([x, y]) => ({ x, y }))), size = new Array(roles.length).fill(0); for (const z of zone) if (z >= 0) size[z]++; kinds.add(p.layout);
		assert.strictEqual(p.starts.length, players); p.starts.forEach(([x, y], i) => assert.strictEqual(zone[y * side + x], i, `seed ${seed}: start ${i} stands in land ${zone[y * side + x]}`));
		let near = Infinity; p.starts.forEach((a, i) => p.starts.slice(i + 1).forEach(b => { near = Math.min(near, Math.hypot(a[0] - b[0], a[1] - b[1])); })); assert.ok(near >= 12, `seed ${seed}: two castles ${near.toFixed(0)} tiles apart`);
		const homes = roles.map((r, z) => (r === 'home' ? size[z] : null)).filter(v => v !== null), least = Math.min(...homes); even.push(p.even); assert.ok(least >= (side > 72 ? 500 : 280), `seed ${seed}: a country of ${least} tiles`); assert.ok(Math.min(...size) >= 100, `seed ${seed}: a land of ${Math.min(...size)} tiles`);
	}
	even.sort((a, b) => a - b); assert.ok(even[0] >= 0.85 && even[even.length >> 1] >= 0.9, `the poorest country has ${even.map(v => v.toFixed(2)).join(', ')} of the richest`); assert.ok(kinds.size >= 2, `only ${[...kinds]}`);
});

test('the command line asks for a plan with two to eight players', () => {
	const s = fs.readFileSync(path.join(__dirname, '../src/main/generate-cli.js'), 'utf8'); assert.match(s, /mapColors\.length >= 2 && mapColors\.length <= 8 && Math\.min\(W, H\) >= 72/);
});
