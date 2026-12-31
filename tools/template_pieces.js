'use strict';
/**
 * template_pieces.js TEMPLATE ORIGINAL.vmap - which scenery the original scenario of a template has on each ground of its surface, and how often (S730). Writes src/biome/templatepieces.json:
 * { TEMPLATE: { grounds: { dt: { animation: pieces } }, pictures: { animation: [type, subtype, mask] } } }. Reads the map only. A piece belongs to the ground most of its blocked tiles stand on.
 */
const fs = require('fs'), path = require('path'), S = require('./mapsight/lib/sight.js'), { isPlainScenery } = require('../src/biome/artpass.js');
const [name, file] = process.argv.slice(2), out = path.join(__dirname, '../src/biome/templatepieces.json'), all = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
const M = S.load(file), grounds = {}, pictures = {};
for (const o of M.objs) {
	if ((o.l || 0) !== 0 || !isPlainScenery(o) || /^(reef|kelp)/i.test(o.type)) continue;   // sea plants stay off the land (the player, S060), whatever the map's maker did
	const n = {}; for (const [x, y] of o.cells || []) if (M.inb(x, y)) { const g = String(M.terr[y * M.W + x]).slice(0, 2); n[g] = (n[g] || 0) + 1; }
	const g = Object.keys(n).sort((a, b) => n[b] - n[a] || (a < b ? -1 : 1))[0]; if (!g || /^(wt|wa|rc)$/.test(g)) continue;
	const a = String(o.template.animation).replace(/\.def$/i, '').toLowerCase();
	pictures[a] = [o.type, o.subtype || 'object', o.template.mask.map(String)]; (grounds[g] = grounds[g] || {})[a] = (grounds[g][a] || 0) + 1;
}
for (const g of Object.keys(grounds)) grounds[g] = Object.fromEntries(Object.entries(grounds[g]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
all[name] = { grounds, pictures: Object.fromEntries(Object.entries(pictures).sort((a, b) => (a[0] < b[0] ? -1 : 1))) };
fs.writeFileSync(out, JSON.stringify(all) + '\n');
console.log(Object.entries(grounds).map(([g, l]) => `${g}: ${Object.keys(l).length} pictures, ${Object.values(l).reduce((a, b) => a + b, 0)} pieces`).join('; '));
