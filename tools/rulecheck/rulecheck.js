'use strict';
/**
 * rulecheck.js - are Kaylan's map rules kept on these finished maps? (S781; the rules: src/rulecheck/rules.js, their list: roster\MAP-RULES.md)
 *
 *   node tools/rulecheck/rulecheck.js [--only R1,R20] [--places N] [--json FILE] MAP.vmap|FOLDER ...
 *   node tools/rulecheck/rulecheck.js --table NAME=FOLDER ...      maps that break each rule, a column for each set (--json keeps every place)
 *   node tools/rulecheck/rulecheck.js --bars TEMPLATE=FOLDER ...   the share rules' measure from VCMI's own maps, by template, as bars.json has it
 *   node tools/rulecheck/rulecheck.js --log FILE ...               what the maps of a test run broke (written by the generator for each test's map), by rule; red when anything is
 *   node tools/rulecheck/rulecheck.js --rules                      the rules, with the lines they come from, and those one map cannot answer, with why
 *
 * One verdict a map, then the rule, its lines, the level and the tile. Exit code 0: every rule asked and kept; 1: one broken; 2: a map cannot be read; 3: none broken, but a rule nobody could judge (that is not "kept"). Pictures (R62) need VCMI_ROOT or VMAPGEN_SPRITE_ROOT; --noart leaves them out.
 */
const fs = require('fs'), path = require('path'), { checkMap, linesOf, RULES, NOT_ASKED } = require('../../src/rulecheck');
const args = process.argv.slice(2), take = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args.splice(i, 2)[1]; }, has = k => { const i = args.indexOf(k); if (i >= 0) args.splice(i, 1); return i >= 0; };
if (has('--rules')) { for (const r of RULES) console.log(`${r.r.padEnd(5)} ${r.s.padEnd(16)} ${r.kind === 'share' ? 'share' : 'flag '} ${r.say}`); for (const [k, v] of Object.entries(NOT_ASKED)) console.log(`${k.padEnd(5)} not asked of one map: ${v}`); process.exit(0); }
if (has('--log')) {
	const L = args.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s))), red = L.filter(m => Object.values(m.rules).some(v => v.broken)); console.log(`MAP RULES ${red.length ? 'RED' : 'green'}: ${red.length} of ${L.length} maps the tests made break a rule`);
	for (const q of RULES) { const J = L.filter(m => m.rules[q.r] && m.rules[q.r].broken); if (J.length) { const p = J[0].places.find(x => x.r === q.r); console.log(`  RED ${q.r.padEnd(5)} ${String(J.length).padStart(3)} maps, ${J.reduce((n, m) => n + m.rules[q.r].places, 0)} places  ${q.say}  (${[...new Set(J.map(m => m.test))].slice(0, 4).join(', ')}; ${path.basename(J[0].map)} L${p.l} (${p.x},${p.y}) ${p.what})`); } }
	const blind = new Map(); for (const m of L) for (const u of m.unjudged || []) blind.set(u.r, [...(blind.get(u.r) || []), u.why]); for (const [r, w] of blind) console.log(`  NOT JUDGED ${r} on ${w.length} maps: ${w[0]}`);
	process.exit(red.length ? 1 : blind.size ? 3 : 0);
}
const table = has('--table'), bars = has('--bars'), art = !has('--noart'), json = take('--json', null), places = Number(take('--places', 6)), only = take('--only', '').split(',').filter(Boolean);
const mapsIn = p => (fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter(f => /\.vmap$/i.test(f)).sort().map(f => path.join(p, f)) : [p]);
let bad = 0, unread = 0, blind = 0; const all = [], broken = r => Object.values(r.rules).some(v => v.broken);
const run = f => { try { const r = checkMap(f, { only: only.length ? only : null, art, measure: bars }); all.push(r); if (broken(r)) bad++; if (r.unjudged.length) blind++; return r; } catch (e) { unread++; console.log(`${path.basename(f)}: cannot be read: ${String(e.message).slice(0, 120)}`); return null; } };
if (bars) {
	const out = {}; for (const a of args) for (const r of mapsIn(a.slice(a.indexOf('=') + 1)).map(run).filter(Boolean)) for (const q of RULES) { const v = r.rules[q.r], t = a.slice(0, a.indexOf('=')); if (q.kind !== 'share' || !v) continue; const b = ((out[q.r] = out[q.r] || {})[t] = out[q.r][t] || { share: 0, open: 0, of: 0, maps: 0 }); b.open += v.open !== undefined ? v.open : v.places; b.of += v.of; b.maps++; b.share = b.of ? Math.round(1e4 * b.open / b.of) / 1e4 : 0; }
	console.log(JSON.stringify(out, null, 1)); bad = 0;
} else if (table) {
	const sets = args.map(a => { const i = a.indexOf('='); return { name: a.slice(0, i), res: mapsIn(a.slice(i + 1)).map(run).filter(Boolean) }; }), w = 26;
	console.log(['rule'.padEnd(6), ...sets.map(s => `${s.name} (${s.res.length})`.padEnd(w))].join(''));
	for (const q of RULES) if (!only.length || only.includes(q.r)) console.log([q.r.padEnd(6), ...sets.map(s => {
		const J = s.res.filter(r => r.rules[q.r]), sum = k => J.reduce((n, r) => n + (r.rules[q.r][k] || 0), 0); if (!J.length) return 'not judged'.padEnd(w);
		return (q.kind === 'share' ? `${J.filter(r => r.rules[q.r].places).length} maps, ${sum(J.some(r => r.rules[q.r].open !== undefined) ? 'open' : 'places')} of ${sum('of')} = ${(100 * sum(J.some(r => r.rules[q.r].open !== undefined) ? 'open' : 'places') / Math.max(1, sum('of'))).toFixed(1)}%` : `${J.filter(r => r.rules[q.r].broken).length} maps, ${sum('places')} places`).padEnd(w); })].join('') + q.say);
} else for (const f of args.flatMap(mapsIn)) {
	const r = run(f); if (!r) continue; const n = Object.values(r.rules).filter(v => v.broken).length;
	console.log(`${path.basename(f)}: ${n ? `${n} rule(s) broken` : 'no rule broken'}${r.unjudged.length ? `, ${r.unjudged.length} NOT JUDGED` : ''}, ${r.ms} ms`); for (const x of linesOf(r, places)) console.log('  ' + x);
}
if (json) fs.writeFileSync(json, JSON.stringify(all, null, 1));
process.exit(unread ? 2 : bad ? 1 : blind ? 3 : 0);
