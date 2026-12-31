/**
 * zones-whole-inside.test.js - no zone of a Classic map is held together by the map's outermost ring of tiles alone (zonesWholeInside, biomes.js).
 * 72x72 two levels, two players, seed 610084796 with the player's mods (2026-12-22): red's cave zone lay along two edges of the map in two parts, joined only by the bottom row,
 * which no pass opens. Three of its four doorways stood out of red's reach: 659 tiles of the cave, two neutral towns and 312 objects were cut off.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { zonesWholeInside } = require('../src/biome/biomes');

const W = 16, H = 12, N = W * H;
const grid = rows => Int32Array.from(rows.join(''), ch => Number(ch));
const show = z => Array.from({ length: H }, (_, y) => Array.from(z.slice(y * W, y * W + W)).join(''));

/** The parts of every zone inside the outermost ring, four ways: zone -> sizes. */
const parts = z => {
	const seen = new Uint8Array(N), out = {};
	for (let s = 0; s < N; s++) {
		const inside = c => c % W >= 1 && c % W < W - 1 && c >= W && c < N - W;
		if (seen[s] || !inside(s)) continue;
		const q = [s];
		seen[s] = 1;
		for (let k = 0; k < q.length; k++) for (const m of [q[k] - 1, q[k] + 1, q[k] - W, q[k] + W]) if (inside(m) && !seen[m] && z[m] === z[s]) { seen[m] = 1; q.push(m); }
		(out[z[s]] = out[z[s]] || []).push(q.length);
	}
	return out;
};

// zone 0 on both sides of zone 1, which comes down to the last row but one
const ROWS = [
	'2222222222222222',
	'2222222222222222',
	'2222222222222222',
	'0002211111122000',
	'0000111111110000',
	'0000111111110000',
	'0000111111110000',
	'0000111111110000',
	'0000111111110000',
	'0000111111110000',
	'0000111111110000',
	'0000000000000000',
];

test('the part beyond the outermost row goes to the zone beside it, the start keeps the part with its town', () => {
	const z = grid(ROWS), seeds = [{ x: 13, y: 7, player: 'red' }, { x: 7, y: 6 }, { x: 7, y: 1 }];
	const moved = zonesWholeInside(z, W, H, seeds);
	assert.ok(moved > 0);
	assert.strictEqual(z[7 * W + 13], 0, 'red keeps the ground its town stands on');
	assert.strictEqual(z[7 * W + 2], 1, 'the far part belongs to the zone it lies against');
	for (const [k, v] of Object.entries(parts(z))) assert.strictEqual(v.length, 1, `zone ${k} in parts ${v}\n${show(z).join('\n')}`);
});

test('a map without such a zone is left as it is', () => {
	const rows = ROWS.slice();
	rows[10] = '0000000000000000';   // one row inside the ring joins the two sides
	const z = grid(rows), before = Array.from(z);
	assert.strictEqual(zonesWholeInside(z, W, H, [{ x: 13, y: 7, player: 'red' }, { x: 7, y: 6 }, { x: 7, y: 1 }]), 0);
	assert.deepStrictEqual(Array.from(z), before);
});

const path = require('path'), fs = require('fs');
const { spawnSync } = require('child_process');
const { genEnv, testTmp } = require('./_vcmi');
const CELL = ['--w', '72', '--h', '72', '--players', '2', '--humans', '2', '--underground', '1', '--seed', '610084796', '--factions', 'random,random'];
const run = (...more) => spawnSync(process.execPath, [path.join(__dirname, '../src/main/generate-cli.js'), ...CELL, ...more],
	{ encoding: 'utf8', timeout: 300000, maxBuffer: 1 << 28, cwd: path.join(__dirname, '..'), windowsHide: true, env: genEnv() });

test('72x72 two levels, seed 610084796: every zone of the layout is whole inside the ring', () => {
	const r = run('--out', path.join(testTmp(), 'unused.vmap'), '--layout', '1');
	const line = (r.stdout || '').split('\n').find(l => l.startsWith('{"plan"'));
	assert.ok(line, (r.stderr || '').slice(-600));
	JSON.parse(line).layout.forEach((L, l) => {
		const seen = new Uint8Array(L.W * L.H), sizes = {}, inside = c => c % L.W >= 1 && c % L.W < L.W - 1 && c >= L.W && c < L.W * (L.H - 1);
		for (let s = 0; s < L.zone.length; s++) {
			if (seen[s] || !inside(s)) continue;
			const q = [s];
			seen[s] = 1;
			for (let k = 0; k < q.length; k++) for (const m of [q[k] - 1, q[k] + 1, q[k] - L.W, q[k] + L.W]) if (inside(m) && !seen[m] && L.zone[m] === L.zone[s]) { seen[m] = 1; q.push(m); }
			(sizes[L.zone[s]] = sizes[L.zone[s]] || []).push(q.length);
		}
		for (const [k, v] of Object.entries(sizes)) assert.strictEqual(v.length, 1, `level ${l} zone ${k} in parts of ${v.join(' and ')} tiles`);
	});
});

test('72x72 two levels, seed 610084796: the cave is not emptied for want of a way in', () => {
	const out = path.join(testTmp(), `vmapgen_ring_${process.pid}.vmap`), r = run('--out', out);
	try {
		assert.strictEqual(r.status, 0, (r.stderr || '').slice(-600));
		const lost = [...r.stderr.matchAll(/level 1: dropped (\d+) object\(s\) nothing could reach/g)].reduce((a, m) => a + Number(m[1]), 0);
		assert.ok(lost < 50, `${lost} objects taken off the cave as unreachable`);
	} finally {
		for (const f of [out, out + '.zones.json']) fs.rmSync(f, { force: true });
	}
});
