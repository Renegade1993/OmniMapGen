/**
 * classic-types.test.js - S676 and S677 (K, 2026-12-03: "All six, with these names."; "which one gets used at any given time can change based on what
 * settings the user has picked"): the draw of a Classic map's layout type (src/rmg/classicTypes.js). No map is generated here.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { drawType, allowedTypes, TYPES, BUILT } = require('../src/rmg/classicTypes');

const NAMES = TYPES.map(t => t.name);
const at = o => ({ W: 144, H: 144, levels: 1, players: 4, water: 0, shape: 'lakes', cave: 0.57, teams: 0, ...o });

test('each of the six types is allowed by some settings, and settings with no water on one level allow the three dry ones', () => {
	assert.deepStrictEqual(allowedTypes(at({})), ['Prize in the Middle', 'Walled Corners', 'Open Country']);
	assert.deepStrictEqual(allowedTypes(at({ levels: 2 })), ['Two Worlds']);
	assert.deepStrictEqual(allowedTypes(at({ water: 0.45, shape: 'islands' })), ['Island Hopping']);
	assert.deepStrictEqual(allowedTypes(at({ water: 0.2, shape: 'islands' })), ['Across the Water']);
	assert.ok(!allowedTypes(at({ water: 0.2, shape: 'mediterranean' })).includes('Prize in the Middle'), 'a sea in the middle leaves no prize there');
	assert.ok(!allowedTypes(at({ players: 4, teams: 3 })).includes('Walled Corners'), 'allies in corners of their own need two corners a team');
});

test('with every type built the draw follows the originals: 3,000 seeds within three points of the weights, the same seed the same type', () => {
	const n = {}, s = at({}), can = TYPES.filter(t => allowedTypes(s).includes(t.name)), all = can.reduce((a, t) => a + t.weight, 0);
	for (let i = 1; i <= 3000; i++) { const t = drawType(s, i, NAMES).type; n[t] = (n[t] || 0) + 1; assert.strictEqual(drawType(s, String(i), NAMES).type, t); }
	for (const t of can) assert.ok(Math.abs(n[t.name] / 3000 - t.weight / all) < 0.03, `${t.name}: ${n[t.name]} of 3000`);
	assert.strictEqual(Object.keys(n).length, can.length);
});

test('no type is built for players while K has accepted none (S752): Classic draws none, whatever the settings, and no step of Open Country is switched on', () => {
	assert.deepStrictEqual(BUILT, ['Open Country'], 'Map Vision\'s branch has it on, S811');
	for (const W of [36, 108, 252]) for (const levels of [1, 2]) for (const water of [0, 0.45]) for (const seed of [1, 2, 3]) assert.strictEqual(drawType(at({ W, H: W, levels, water, shape: water ? 'islands' : 'lakes' }), seed).type, 'Open Country');
	const src = require('fs').readFileSync(require('path').join(__dirname, '../src/main/generate-cli.js'), 'utf8');
	for (const set of ['biomes.openRich = true', 'biomes.openGround = lg.drawGround', 'biomes.openTowns = require']) { const i = src.indexOf(set); assert.ok(i > 0); assert.ok(src.lastIndexOf("kind.type === 'Open Country'", i) > src.lastIndexOf('drawType(', i), set); }
});

test('only a built type is drawn, and settings that allow none still get a map', () => {
	const built = ['Open Country'];
	for (const W of [36, 72, 144, 252]) for (const levels of [1, 2]) for (const players of [1, 2, 4, 8]) for (const water of [0, 0.2, 0.45, 0.7]) for (const shape of ['lakes', 'coastal', 'islands', 'mediterranean'])
		for (const seed of [1, 2, 3]) {
			const r = drawType(at({ W, H: W, levels, players, water, shape }), seed, built);
			assert.ok(built.includes(r.type), r.type);
			assert.strictEqual(r.fallback, !r.allowed.some(t => built.includes(t)));
		}
	assert.strictEqual(drawType(at({ W: 36, H: 36, players: 8 }), 1, built).fallback, true);
});
