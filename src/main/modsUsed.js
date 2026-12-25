'use strict';
/**
 * modsUsed.js - the mods whose content lies on a finished map (S393, 2026-12-22). The map file names them, and a player who opens the map without one of them is told which is missing. (With the mod active the game
 * opens the map whether it is named or not: ModScope.h scopeMap.) The passes that place things name their mods as they go; what a later pass puts down, or a pool that forgets to say, is found here, from the
 * objects themselves: a seer's hut's artifact of a mod, HotA's cannon yard (2 on a Jebus Cross 144, 6 on a Coldshadow 200, never named before).
 *
 * ownersOf(index, h3Art): the asset index turned round, name -> the mods that bring it. h3Art: the names of the game's own pictures (h3data.js h3ArtTerrains), which a mod may use without owning them.
 * unnamed(own, named, objects) -> [{ mods: [...], what }], a row for each thing whose every owner is a mod that is not in `named`.
 */
const bare = s => String(s).split(':').pop(), scopeOf = id => String(id).split(':')[0], pic = s => String(s).replace(/\.def$/i, '').toLowerCase();

function ownersOf(index, h3Art = new Map()) {
	const own = { object: new Map(), art: new Map(), creature: new Map(), town: new Map() };
	const add = (m, k, scope) => { k = String(k).toLowerCase(); if (!m.has(k)) m.set(k, new Set()); m.get(k).add(scope); };
	for (const [id, o] of index.objects) {
		add(own.object, `${o.type}.${bare(o.subtype)}`, scopeOf(id));
		for (const t of o.templates || []) if (t.raw && t.raw.animation) add(own.art, pic(t.raw.animation), t.scope || scopeOf(id));
	}
	for (const a of h3Art.keys()) own.art.delete(pic(a));
	for (const id of index.creatures.keys()) add(own.creature, bare(id), scopeOf(id));
	for (const id of index.factions.keys()) add(own.town, bare(id), scopeOf(id));
	return own;
}

function unnamed(own, named, objects) {
	const out = [];
	const check = (owners, what) => { if (owners && !owners.has('core') && ![...owners].some(m => named.has(m))) out.push({ mods: [...owners], what }); };
	for (const o of objects) {
		const type = String(o.type), sub = String(o.subtype || ''), at = `${type} ${sub} (${o.x},${o.y},${o.l || 0})`;
		if (sub.includes(':')) check(new Set([scopeOf(sub)]), at);
		else if (type === 'monster') check(own.creature.get(sub.toLowerCase()), at);
		else if (type === 'town') check(own.town.get(sub.toLowerCase()), at);
		else if (type !== 'artifact') check(own.object.get(`${type}.${sub}`.toLowerCase()), at);
		if (o.template && o.template.animation) check(own.art.get(pic(o.template.animation)), `the picture ${o.template.animation} of ${at}`);
		for (const id of ((((o.options || {}).quest || {}).limiter || {}).artifacts || [])) if (String(id).includes(':')) check(new Set([scopeOf(id)]), `${id}, asked for by ${at}`);
	}
	return out;
}

module.exports = { ownersOf, unnamed };
