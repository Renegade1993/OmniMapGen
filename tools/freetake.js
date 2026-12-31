'use strict';
/**
 * freetake.js - what the starts of finished maps take without a fight, by kind, in the generator's own prices (src/biome/freetake.js; S829, S881).
 *
 *   node tools/freetake.js [--each] [--json FILE] NAME=MAP.vmap|FOLDER ...     --each: a line for every map too
 *
 * One line a set: the mean of its starts, the middle half of them, the poorest over the richest start of a map; then each kind as free / held within 22 tiles and what the free ones are worth. Read only.
 */
const fs = require('fs'), path = require('path'), S = require('./mapsight/lib/sight.js'), { freeTake } = require('../src/biome/freetake'), { visitableCells } = require('../src/biome/content');
const args = process.argv.slice(2), has = k => { const i = args.indexOf(k); if (i >= 0) args.splice(i, 1); return i >= 0; }, each = has('--each'), j = args.indexOf('--json'), json = j < 0 ? null : args.splice(j, 2)[1], KINDS = ['own mine', 'gold mine', 'mine', 'chest', 'pile', 'fire', 'dear'], out = {};
for (const a of args) {
	const [name, p] = a.split(/=(.*)/s), files = fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter(f => /\.vmap$/i.test(f)).sort().map(f => path.join(p, f)) : [p], all = [], even = [], sizes = new Set();
	for (const f of files) {
		let M; try { M = S.load(f); } catch (e) { console.log(`${path.basename(f)} cannot be read: ${e.message}`); continue; }
		const W = M.W, H = M.H, N = W * H, st = S.starts(M), mine = [];
		for (const l of new Set(st.map(s => s.l || 0))) { const objects = M.objs.filter(o => (o.l || 0) === l).map(o => ({ ...o, x: o.x === undefined ? o.at[0] : o.x, y: o.y === undefined ? o.at[1] : o.y })); mine.push(...freeTake({ W, H, objects, gates: st.filter(s => (s.l || 0) === l).map(s => s.at), dry: c => !/^(wt|wa|rc)/.test(String(M.terr[l * N + c])) })); }
		if (!mine.length) continue; const v = mine.map(r => r.value); all.push(...mine); even.push(Math.min(...v) / Math.max(1, ...v)); sizes.add(`${W}x${H}${M.NL > 1 ? '+u' : ''}, ${mine.length} starts`); if (each) console.log(`  ${path.basename(f)} ${v.join(' ')} | ${(even[even.length - 1]).toFixed(2)}`);
	}
	if (!all.length) { console.log(`${name}: no start`); continue; }
	const mean = f => all.reduce((s, r) => s + f(r), 0) / all.length, v = all.map(r => r.value).sort((x, y) => x - y), q = k => v[Math.min(v.length - 1, Math.floor(k * v.length))], r = out[name] = { maps: even.length, starts: all.length, sizes: [...sizes], mean: Math.round(mean(x => x.value)), low: q(0.25), mid: q(0.5), high: q(0.75), even: +(even.reduce((s, x) => s + x, 0) / even.length).toFixed(2), walk: Math.round(mean(x => x.walk)), stacks: +mean(x => x.stacks).toFixed(1), kinds: {}, steps: Object.fromEntries([12, 20, 30].map(k => [k, Object.fromEntries(['value', 'pieces', 'walk'].map(f => [f, Math.round(mean(x => x.steps[k][f]))]))])) };
	for (const k of KINDS) { const g = f => mean(x => (x.kinds[k] ? x.kinds[k][f] : 0)); r.kinds[k] = { free: +g('free').toFixed(1), held: +g('held').toFixed(1), value: Math.round(g('value')) }; }
	console.log(`${name}: ${r.maps} map(s) (${r.sizes.join('; ')}), ${r.starts} starts | free take ${r.mean} (middle half ${r.low} to ${r.high}), poorest over richest ${r.even}, walks ${r.walk} tiles, ${r.stacks} stacks within 14 | within 12, 20, 30 steps: ${[12, 20, 30].map(k => `${r.steps[k].value} on ${r.steps[k].walk} tiles`).join(', ')} | ${KINDS.map(k => `${k} ${r.kinds[k].free}/${r.kinds[k].held}${r.kinds[k].value ? ` ${r.kinds[k].value}` : ''}`).join(', ')}`);
}
if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
