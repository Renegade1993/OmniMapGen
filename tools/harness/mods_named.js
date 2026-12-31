'use strict';
/**
 * mods_named.js INSTALL USERDIR MAP... : does each map file name every mod whose content lies on it (src/main/modsUsed.js; S393, the lead, 2026-12-22)? One line a map; exits 1 when a map leaves one out.
 * INSTALL and USERDIR are the ones the maps were made with (a test copy, never the player's own folders). Reads only.
 */
const path = require('path'), { crawlMods, resolveLoadOrder, loadActivationState } = require('../../src/parser/modCrawler'), { buildAssetIndex } = require('../../src/parser/assetIndex');
const { h3ArtTerrains } = require('../../src/parser/h3data'), { readVmap } = require('../../src/preview/render'), { ownersOf, unnamed } = require('../../src/main/modsUsed');

function readOwners(installDir, userDir) {
	const ordered = resolveLoadOrder(crawlMods({ installDir, userDir }), loadActivationState(userDir));
	return ownersOf(buildAssetIndex(path.join(installDir, 'config'), ordered), h3ArtTerrains([userDir, installDir]));
}
const leftOut = (own, map) => unnamed(own, new Set(((map.header && map.header.mods) || []).map(m => m.modId)), map.objects);

module.exports = { readOwners, leftOut };

if (require.main === module) {
	const [install, userDir, ...maps] = process.argv.slice(2), own = readOwners(install, userDir);
	let bad = 0;
	for (const f of maps) {
		const by = new Map();
		for (const r of leftOut(own, readVmap(f))) { const k = r.mods.join(' or '); if (!by.has(k)) by.set(k, []); by.get(k).push(r.what); }
		if (by.size) bad++;
		console.log(path.basename(f), by.size ? [...by].map(([k, v]) => `NOT NAMED ${k}: ${v.length}, ${v[0]}`).join(' | ') : 'every mod named');
	}
	process.exit(bad ? 1 : 0);
}
