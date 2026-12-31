// Every object on a finished map carries a name the engine knows, and only one thing carries it (rulecheck R142, S811; December 29th: the engine refused a whole map for four chests written `treasureChest::object`).
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { namesOf, writeFullNames, slim, corePayloads } = require('../src/parser/objectNames');

const core = [
	slim('core', 'objects', {
		treasureChest: { types: { treasureChest: { compatibilityIdentifiers: ['object'] } } },
		monster: { types: {} }, artifact: { types: {} }, hero: { types: {} }, town: { types: {} },
		monolithTwoWay: { types: { monolith1: {}, monolith2: {} } },
	}),
	slim('core', 'creatures', { pikeman: { level: 1 } }),
	slim('core', 'heroClasses', { knight: {} }),
	slim('core', 'factions', { castle: { town: { mapObject: { compatibilityIdentifiers: ['keep'] } } }, neutral: {} }),
];
// as The Great Expansion does it: a new chest kind under the core's chest, with the core's old alias
const mod = slim('expansion', 'objects', { 'core:treasureChest': { types: { lostWagon: { compatibilityIdentifiers: ['object'] } } }, orchard: { types: { apple: {} } }, 'gone:thing': { types: { x: {} } } });

test('a name two things carry is refused, the full names are not', () => {
	const alone = namesOf(core), both = namesOf([...core, mod, slim('expansion', 'creatures', { pikeman: { level: 2 }, 'core:pikeman': { level: 3 } })]);
	assert.strictEqual(alone('treasureChest', 'object'), null);
	assert.match(both('treasureChest', 'object'), /carried by 2 things \(core:treasureChest, expansion:lostWagon\)/);
	assert.strictEqual(both('treasureChest', 'treasureChest'), null);
	assert.strictEqual(both('treasureChest', 'lostWagon'), null);
	assert.match(both('monster', 'pikeman'), /carried by 2 things/);
	assert.strictEqual(both('monster', 'expansion:pikeman'), null);
	assert.strictEqual(both('monster', 'core:pikeman'), null);
});

test('what nothing carries is refused: a subtype, a type, a faction without a town', () => {
	const ask = namesOf([...core, mod]);
	assert.match(ask('treasureChest', 'chest'), /subtype is no name the engine knows/);
	assert.match(ask('treasureChests', 'treasureChest'), /type is no name the engine knows/);
	assert.match(ask('town', 'neutral'), /no name/);
	assert.match(ask('thing', 'x'), /type is no name/);   // a patch for a mod that is not there adds nothing
	for (const [type, subtype] of [['orchard', 'apple'], ['town', 'castle'], ['town', 'keep'], ['hero', 'knight'], ['artifact', 'sword']]) {
		if (subtype === 'sword') assert.match(ask(type, subtype), /no name/);
		else assert.strictEqual(ask(type, subtype), null, `${type}::${subtype}`);
	}
	assert.strictEqual(ask('grail', 'anything'), null);
});

test('a made-up mod that gives an alias twice: the generator writes the core\'s own name instead', () => {
	// a mod that gives two new things the old alias of the core's chest, one of them a town, one a whole type of its own
	const made = slim('madeup', 'objects', { 'core:treasureChest': { types: { crate: { compatibilityIdentifiers: ['object'] }, sack: { compatibilityIdentifiers: ['object'] } } }, shrine9: { types: { a: { compatibilityIdentifiers: ['x'] }, b: { compatibilityIdentifiers: ['x'] } } } });
	const ask = namesOf([...core, made, slim('madeup', 'creatures', { pikeman: { level: 2 } })]);
	const objects = [{ type: 'treasureChest', subtype: 'object' }, { type: 'treasureChest', subtype: 'crate' }, { type: 'monster', subtype: 'pikeman' }, { type: 'shrine9', subtype: 'x' }, { type: 'grail', subtype: 'object' }, { type: 'treasureChest', subtype: 'nothing' }];
	const changed = writeFullNames(objects, ask);
	assert.deepStrictEqual(objects.map(o => `${o.type}::${o.subtype}`), ['treasureChest::treasureChest', 'treasureChest::crate', 'monster::core:pikeman', 'shrine9::a', 'grail::object', 'treasureChest::nothing']);
	assert.deepStrictEqual(changed, { 'treasureChest::object': 1, 'monster::pikeman': 1, 'shrine9::x': 1 });
	for (const o of objects.slice(0, 4)) assert.strictEqual(ask(o.type, o.subtype), null, `${o.type}::${o.subtype}`);
	assert.match(ask('treasureChest', 'nothing'), /no name/);
});

test('two-way portals are filled up to the hundredth, as the engine does it', () => {
	const ask = namesOf(core);
	assert.strictEqual(ask('monolithTwoWay', 'monolith100'), null);
	assert.match(ask('monolithTwoWay', 'monolith101'), /no name/);
});

test('the core of the test install: every subtype it lists is known by its own name', () => {
	const { TEST_ROOT } = require('./_vcmi');
	const payloads = corePayloads(TEST_ROOT);
	assert.ok(payloads && payloads.some(p => p.category === 'objects'), 'config/gameConfig.json lists the object files');
	const ask = namesOf(payloads), bad = [];
	for (const p of payloads.filter(q => q.category === 'objects'))
		for (const [type, val] of Object.entries(p.json)) for (const sub of Object.keys((val && val.types) || {})) { const why = ask(type, sub); if (why) bad.push(`${type}::${sub} ${why}`); }
	assert.deepStrictEqual(bad, []);
	assert.strictEqual(ask('treasureChest', 'treasureChest'), null);
	assert.strictEqual(ask('randomTown', 'object'), null);
});

test('a map made with such a mod installed is written with names the engine takes', () => {
	const { genEnv, testTmp } = require('./_vcmi');
	const { spawnSync } = require('child_process');
	const user = path.join(testTmp(), 'object-names-user'), mod = path.join(user, 'Mods', 'aliastwice');
	fs.mkdirSync(path.join(mod, 'Content', 'config'), { recursive: true });
	fs.mkdirSync(path.join(user, 'config'), { recursive: true });
	fs.writeFileSync(path.join(mod, 'mod.json'), JSON.stringify({ name: 'Alias twice', description: 'test', version: '1.0', modType: 'Other', objects: ['config/objects'] }));
	fs.writeFileSync(path.join(mod, 'Content', 'config', 'objects.json'), JSON.stringify({ 'core:randomTown': { types: { madeUp: { compatibilityIdentifiers: ['object'] } } } }));
	fs.writeFileSync(path.join(user, 'config', 'modSettings.json'), JSON.stringify({ activePreset: 'default', presets: { default: { mods: ['aliastwice'] } } }));
	const out = path.join(testTmp(), 'object-names-mod.vmap');
	const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'main', 'generate-cli.js'), '--vcmiuserdir', user, '--w', '36', '--h', '36', '--players', '2', '--seed', '5', '--out', out], { env: genEnv(), encoding: 'utf8', timeout: 300000, windowsHide: true });
	assert.strictEqual(run.status, 0, String(run.stderr).slice(-600));
	assert.match(run.stderr, /\[gen\] \d+ object\(s\) written under their full name: randomTown::object/);
	const side = JSON.parse(fs.readFileSync(`${out}.zones.json`, 'utf8'));
	assert.strictEqual(side.rules.rules.R142.places, 0, JSON.stringify(side.rules.places.filter(p => p.r === 'R142').slice(0, 5)));
});

test('a map as generated carries no other name (R142 in the generator\'s own check)', () => {
	const { genEnv, testTmp, TEST_ROOT } = require('./_vcmi');
	const { spawnSync } = require('child_process');
	const out = path.join(testTmp(), 'object-names.vmap');
	const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'main', 'generate-cli.js'), '--w', '36', '--h', '36', '--players', '2', '--seed', '5', '--out', out], { env: genEnv(), encoding: 'utf8', timeout: 300000, windowsHide: true });
	assert.strictEqual(run.status, 0, `no map from ${TEST_ROOT}: ${String(run.stderr).slice(-600)}`);
	const side = JSON.parse(fs.readFileSync(`${out}.zones.json`, 'utf8'));
	assert.ok(!side.rules.unjudged.some(u => u.r === 'R142'), 'the names were read');
	assert.strictEqual(side.rules.rules.R142.places, 0, JSON.stringify(side.rules.places.filter(p => p.r === 'R142').slice(0, 5)));
	assert.ok(side.rules.rules.R142.of > 50);
});
