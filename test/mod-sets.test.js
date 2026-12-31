// A mod may change the game's own scenery sets, and what mods add is as likely as the game's own of its kind (S744; the player, 2026-12-24: "IF A MOD OVERRIDES A BIOME, IT SHOULD RETAIN THE ABILITY TO DO THAT, BUT IF IT JUST ADDS ACTORS FOR A
// BIOME, IT SHOULD BE INCLUDED AT THE SAME PROBABILITY OF APPEARANCE AND APPROPRIATELY SET IN THE RIGHT FEATURE CLUSTER/AMONG ITS OWN PEERS RIGHT?"). None of the player's mods replaces a set, so a made-up one does here (the lead).
'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi'), { buildAssetIndex } = require('../src/parser/assetIndex'), { readVmap } = require('../src/preview/render');
const { changeCoreSet, registerModSet, clearModSets, setsFor, bySize } = require('../src/biome/retile'), { kindFor } = require('../src/biome/artpass'), { xorshift } = require('../src/wfc/solver');

const mod = (id, biomes, objects = {}) => {
	const dir = fs.mkdtempSync(path.join(testTmp(), `vmapgen-sets-${id}-`)); fs.mkdirSync(path.join(dir, 'Content', 'config'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'Content', 'config', 'objects.json'), JSON.stringify(objects)); fs.writeFileSync(path.join(dir, 'Content', 'config', 'biomes.json'), JSON.stringify(biomes));
	return { name: id, objects: ['config/objects'], biomes: ['config/biomes'], __dir: dir, __id: id };
};

test('a patch of another scope\'s set is laid on it as the engine lays it, in load order', () => {
	const own = ['a', 'b', 'c'], set = { biome: { terrain: 'grass', objectType: 'tree' }, templates: own };
	const base = mod('base', { oaks: set, firs: set, elms: set, gone: set, limes: set });
	const more = mod('more', { 'base:oaks': { templates: { append: 'd', appendItems: ['e', 'f'] } }, 'base:firs': { templates: ['x', 'y'] }, 'base:elms': { biome: { terrain: ['snow', 'sand'] } }, 'base:gone': { biome: null }, 'base:nobody': { templates: ['z'] }, mine: set });
	const last = mod('last', { 'base:oaks': { templates: { 'insert@0': 'first', 'modify@1': 'A' } }, 'Base:firs': { templates: { append: 'w' } }, 'base:limes': { 'biome#override': { terrain: 'lava', objectType: 'rock' } } });
	const sets = Object.fromEntries(buildAssetIndex(null, [base, more, last]).obstacleSets.map(s => [`${s.scope}:${s.name}`, s]));
	assert.deepStrictEqual(sets['base:oaks'].templates, ['first', 'A', 'b', 'c', 'd', 'e', 'f']); assert.deepStrictEqual(sets['base:oaks'].patchedBy, ['more', 'last']);
	assert.deepStrictEqual(sets['base:firs'].templates, ['x', 'y', 'w'], 'a list takes the old one\'s place'); assert.deepStrictEqual([sets['base:elms'].terrains, sets['base:elms'].templates], [['snow', 'sand'], own]);
	assert.deepStrictEqual([sets['base:gone'].terrains, sets['base:gone'].templates], [[], []]); assert.deepStrictEqual([sets['base:limes'].terrains, sets['base:limes'].type], [['lava'], 'rock']);
	assert.ok(sets['more:mine'] && !sets['more:mine'].patchedBy); assert.strictEqual(Object.keys(sets).length, 6, 'a patch of a set nobody defines is dropped');
});

test('a set one mod takes out may be patched, or given back, by the next (MapGen Dev, 2026-12-24)', () => {
	const set = { biome: { terrain: 'grass', objectType: 'tree' }, templates: ['a', 'b'] }, read = (...patches) => buildAssetIndex(null, [mod('base', { oaks: set }), ...patches.map((p, i) => mod(`m${i}`, { 'base:oaks': p }))]).obstacleSets.map(s => [s.name, s.type, s.terrains, s.templates]);
	const none = [['oaks', 'tree', [], []]]; assert.deepStrictEqual(read({ biome: null }, { templates: { append: 'c' } }), none); assert.deepStrictEqual(read(null), none); assert.deepStrictEqual(read(null, { templates: { append: 'c' } }), none);
	assert.deepStrictEqual(read({ biome: null }, { biome: { terrain: 'snow', objectType: 'rock' } }), [['oaks', 'rock', ['snow'], ['a', 'b']]]); assert.deepStrictEqual(read(null, { biome: { terrain: 'snow', objectType: 'rock' }, templates: ['z'] }), [['oaks', 'rock', ['snow'], ['z']]]);
});

test('a changed set of the game stands in place of its own on every ground, until the sets are cleared', () => {
	clearModSets(); const names = g => Object.values(setsFor(g)).flat().map(s => s.name), piece = { type: 'oakTrees', animation: 'fxOak', mask: ['BB'] }; assert.ok(names('gr').includes('greenOakTrees'));
	changeCoreSet('greenOakTrees', { type: 'tree', terrains: ['gr', 'sn'], factions: [], templates: [piece] });
	for (const g of ['gr', 'sn']) assert.deepStrictEqual(setsFor(g).tree.filter(s => s.name === 'greenOakTrees').map(s => s.templates.map(t => t.animation)), [['fxOak']], g);
	assert.ok(names('gr').includes('autumnOakTrees')); changeCoreSet('greenOakTrees', { type: 'tree', terrains: [], factions: [], templates: [] }); assert.ok(!names('gr').includes('greenOakTrees'));
	clearModSets(); assert.ok(setsFor('gr').tree.find(s => s.name === 'greenOakTrees').templates.length > 5);
});

test('every piece of a kind is as likely as the next, whoever brought it', () => {
	const rng = xorshift(9241), sets = [{ templates: Array(12).fill(0) }, { templates: Array(3).fill(0) }, { templates: Array(5).fill(0) }], n = [0, 0, 0]; for (let i = 0; i < 20000; i++) n[sets.indexOf(bySize(sets, rng))]++;
	n.forEach((v, i) => assert.ok(Math.abs(v / 20000 - sets[i].templates.length / 20) < 0.015, `${v}`));
});

test('the biome entry says the kind, the type where the entry is silent', () => {
	assert.deepStrictEqual([['rock', 'mountain'], ['mountain', 'barchanDunes'], ['tree', 'deadVegetation'], ['tree', 'spruces'], ['rock', 'dirtHills'], ['crater', 'hole'], ['plant', 'trees'], ['other', 'desertHills'], ['animal', 'pig'], ['pineTrees', 'pineTrees']].map(a => kindFor(...a)),
		['rock', 'mountain', 'dead', 'tree', 'hill', 'lake', 'plant', 'hill', 'other', 'tree']);
});

test('a map shows the replacement: none of the replaced set\'s pieces, the mod\'s in their place, the mod declared', () => {
	const user = fs.mkdtempSync(path.join(testTmp(), 'vmapgen-setmap-')), dir = path.join(user, 'Mods', 'fixtureoaks'), run = (seed, mods) => {
		fs.writeFileSync(path.join(user, 'config', 'modSettings.json'), JSON.stringify({ activePreset: 'test', presets: { test: { mods, settings: {} } } })); const out = path.join(testTmp(), `vmapgen_setmap_${seed}_${mods.length}.vmap`);
		const r = spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), '--w', '36', '--h', '36', '--players', '2', '--seed', String(seed), '--declaremods', '1', '--vcmiuserdir', user, '--nocache', '1', '--out', out], { cwd: path.join(__dirname, '..'), env: genEnv(), encoding: 'utf8', timeout: 240000, windowsHide: true });
		assert.strictEqual(r.status, 0, r.stderr); return { log: r.stderr, map: readVmap(out), out };
	};
	fs.mkdirSync(path.join(dir, 'Content', 'config'), { recursive: true }); fs.mkdirSync(path.join(user, 'config'), { recursive: true });
	fs.writeFileSync(path.join(dir, 'mod.json'), JSON.stringify({ name: 'Fixture oaks', version: '1.0', modType: 'Graphical', objects: ['config/objects'], biomes: ['config/biomes'] })); const all = ['grass', 'dirt', 'sand', 'snow', 'swamp', 'rough', 'lava'], tpl = (n, mask) => ({ animation: `fixtureoaks/${n}.def`, mask, allowedTerrains: all });
	fs.writeFileSync(path.join(dir, 'Content', 'config', 'objects.json'), JSON.stringify({ fixtureOak: { handler: 'static', types: { tall: { templates: { fxOak1: tpl('fxOak1', ['B']), fxOak2: tpl('fxOak2', ['BB']), fxOak4: tpl('fxOak4', ['BB', 'BB']) } } } } }));
	// every set of trees and mountains of the game replaced by the mod's three pieces
	const { sets } = require('../src/biome/decor.sets.json'), patch = {}, was = new Set(); for (const [g, by] of Object.entries(sets)) if (g !== 'sb') for (const t of ['tree', 'mountain']) for (const s of by[t] || []) { patch[`core:${s.name}`] = { templates: ['fxOak1', 'fxOak2', 'fxOak4'] }; for (const p of s.templates) was.add(p.animation.toLowerCase()); }
	fs.writeFileSync(path.join(dir, 'Content', 'config', 'biomes.json'), JSON.stringify(patch));
	const count = m => { let own = 0, fx = 0; for (const o of m.objects) { const a = String((o.template || {}).animation || '').toLowerCase().replace(/\.def$/, ''); if (was.has(a)) own++; if (o.type === 'fixtureOak') fx++; } return [own, fx]; };
	const plain = run(77, []), changed = run(77, ['fixtureoaks']), [o0, f0] = count(plain.map), [o1, f1] = count(changed.map);
	assert.ok(o0 > 40 && f0 === 0, `without the mod ${o0} of the game's, ${f0} of the mod's`); assert.ok(f1 > 40, `${f1} of the mod's`); assert.strictEqual(o1, 0, `${o1} pieces of the replaced sets still on the map`);
	assert.ok(/of the game's own changed/.test(changed.log)); assert.ok(JSON.stringify(changed.map.mods || changed.map.header || changed.map).includes('fixtureoaks'), 'the map declares the mod');
});
