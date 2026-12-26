'use strict';
// one-sided.test.js - a prison and a lost wagon are entered from some sides only, so the passes that lay scenery last count their tile as a wall and keep their open sides free (S746: MapGen Dev's 25 cells, 12-24:
// 93 tiles with four buildings shut off behind a prison, a lost wagon walled in on four maps)
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
const { oneSided, allowedDirs } = require('../src/biome/content');
test('a prison and a lost wagon are one-sided, a chest, a stack and a thing with no sides named are not', () => {
	assert.ok(oneSided({ template: { visitableFrom: ['---', '+-+', '+++'] } })); assert.ok(oneSided({ template: { visitableFrom: ['---', '+++', '+++'] } }));
	assert.ok(!oneSided({ template: { visitableFrom: ['+++', '+-+', '+++'] } })); assert.ok(!oneSided({ template: {} })); assert.ok(!oneSided({}));
	assert.strictEqual(allowedDirs({ visitableFrom: ['---', '+-+', '+++'] }).length, 5);
});
test('every late pass on an open field that asks for soft tiles leaves the one-sided ones out', () => {
	const s = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), from = s.indexOf('towns against scenery') - 6000, late = s.slice(from, s.indexOf("Classic's scenery laid as hand-made maps lay it"));
	for (const l of late.split('\n').filter(q => /soft = |\? loot : taken/.test(q))) assert.ok(/oneSided\(o\)/.test(l), l.trim().slice(0, 160));
});
