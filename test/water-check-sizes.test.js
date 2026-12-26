/**
 * water-check-sizes.test.js - on a map with water every layout up to the water decision is laid at the template's own sizes (S684, S650; 2026-12-24): the starts' places, the lands' places and the water check's trials fit
 * each other, and as much of the asked water stays as before the sizes varied (S650). With the draw in them Coldshadow's Fantasy with lakes at 30 percent came out dry on 15 of 20 seeds at 72x72. The finished maps are read
 * by waterkept.py (heroes3-mapgen-checks), seed by seed against the release.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { chooseTemplateLayout } = require('../src/biome/plan');

const zones = [1, 2, 3, 4, 5, 6, 7].map(id => ({ id, type: id <= 2 ? 'playerStart' : 'treasure', owner: id <= 2 ? id : null, size: 15 }));
const conns = [[0, 2], [1, 3], [2, 4], [3, 4], [4, 5], [5, 6]].map(([a, b]) => ({ a, b, type: 'guarded' }));
const lay = (seed, p) => chooseTemplateLayout({ tplZones: zones, tplConns: conns, W: 48, H: 48, playerStarts: [], seed, p, tries: 1, balance: false });

test('sizeDraw 0 lays the template\'s own sizes, whatever the seed', () => {
	assert.ok(lay(9, { sizeDraw: 1 }).drawn.some(f => Math.abs(f - 1) > 0.05), 'the sizes are drawn otherwise');
	for (const s of [9, 101, 202]) assert.strictEqual(lay(s, { sizeDraw: 0 }).drawn, null);
});

test('no layout up to the water decision draws sizes on a map with water', () => {
	const src = fs.readFileSync(path.join(__dirname, '../src/main/generate.js'), 'utf8'), at = src.indexOf('const SEEDS = [101, 202, 303];');
	assert.match(src.slice(at, src.indexOf('const judge = ', at)), /sizeDraw: 0/);
	assert.match(src, /layoutBiomes = Number\(\(params\.biomes \|\| \{\}\)\.waterCoverage\) > 0 \? \{ \.\.\.params\.biomes, sizeDraw: 0 \}/);
	const early = src.slice(src.indexOf('const layoutBiomes'), at);
	assert.ok(!/chooseTemplateLayout\([^;]*p: params\.biomes/.test(early), 'the starts\' layouts and a template\'s own land places take layoutBiomes');
});
