/**
 * objectNames.js - which `type` and `subtype` names of a map object the engine knows (rulecheck R142, S811).
 *
 * The engine refuses a whole map for one object name it cannot resolve: it asks for the name among the core and every
 * active mod and wants exactly one owner (lib/modding/IdentifierStorage.cpp getIdentifierImpl; the map is read in the
 * "game" scope, which sees them all). So a name is bad when nothing carries it and also when two things do: The Great
 * Expansion gives each of its treasure chest kinds the old alias "object", and `treasureChest::object` stopped loading
 * (December 29th, 2026). Everything here is read from the install's config/gameConfig.json and the mods' own files.
 *
 * Registration as the engine does it (lib/mapObjectConstructors/CObjectClassesHandler.cpp and the four callers of
 * loadSubObject): a key of an "objects" file is a type and each of its "types" a subtype, with their
 * compatibilityIdentifiers; a "scope:name" key patches that scope's type and may add subtypes to it; a creature is a
 * subtype of monster, an artifact of artifact, a hero class of hero, a faction with a town of town; monolithTwoWay is
 * filled up to monolith100 (generateExtraMonolithsForRMG).
 */
'use strict';

const fs = require('fs');
const path = require('path');
// (assetIndex.js requires this file too: it is asked for at call time)
const assets = () => require('./assetIndex');

const CATEGORIES = ['objects', 'creatures', 'artifacts', 'heroClasses', 'factions'];
const BY_CATEGORY = { creatures: 'monster', artifacts: 'artifact', heroClasses: 'hero', factions: 'town' };
const PORTALS = 100;

const isNode = v => !!v && typeof v === 'object' && !Array.isArray(v);
const aliases = node => (isNode(node) && Array.isArray(node.compatibilityIdentifiers) ? node.compatibilityIdentifiers.map(String) : null);

/** A file's names alone, copied before anything merges into it: keys, "types", aliases and whether a faction has a town. */
function slim(scope, category, json) {
	const pick = node => (isNode(node) ? { ...(aliases(node) ? { compatibilityIdentifiers: aliases(node) } : {}) } : node);
	const one = node => {
		const out = pick(node);
		if (!isNode(node)) return out;
		if (isNode(node.types)) out.types = Object.fromEntries(Object.entries(node.types).map(([k, v]) => [k, pick(v)]));
		if (isNode(node.town)) out.town = { mapObject: pick(node.town.mapObject) };
		return out;
	};
	return { scope, category, json: Object.fromEntries(Object.entries(json || {}).map(([k, v]) => [k, one(v)])) };
}

/** [{ scope, category, json }] of the core, in the order gameConfig.json lists its files; null without that file. */
function corePayloads(installDir) {
	const read = f => {
		const file = path.join(installDir, f);
		return fs.existsSync(file) ? assets().parseJsonSafe(fs.readFileSync(file, 'utf8')) : null;
	};
	const cfg = read('config/gameConfig.json');
	if (!isNode(cfg)) return null;
	const out = [];
	for (const category of CATEGORIES)
		for (const rel of [].concat(cfg[category] || [])) {
			const json = read(/\.json$/i.test(rel) ? rel : `${rel}.json`);
			if (json) out.push(slim('core', category, json));
		}
	return out;
}

/** The index from payloads in load order. */
function indexNames(payloads) {
	const types = new Map();   // "scope:typename" -> { scope, name, compat, subs: Map("scope:subname" -> { scope, name, compat }) }
	const typeOf = (scope, name) => {
		const key = `${scope}:${name}`;
		let t = types.get(key);
		if (!t) types.set(key, t = { scope, name, compat: [], subs: new Map() });
		return t;
	};
	const addSub = (type, name, scope, compat) => {
		const had = type.subs.get(`${scope}:${name}`);
		if (!had) type.subs.set(`${scope}:${name}`, { scope, name, compat: compat || [] });
		else if (compat) had.compat = compat;
	};
	// an "objects" file's subtype merges into the one of that name the type already has, whichever mod added it (the engine
	// merges the configs); two creatures, artifacts, heroes or towns of one name from two mods are two things
	const patchSub = (type, name, scope, compat) => {
		const had = [...type.subs.values()].find(s => s.name === name);
		if (!had) addSub(type, name, scope, compat);
		else if (compat) had.compat = compat;
	};
	// the engine merges every file of a mod and every patch before it loads anything, so types come first
	for (const { scope, category, json } of payloads.filter(p => p.category === 'objects'))
		for (const [key, val] of Object.entries(json)) {
			if (!isNode(val)) continue;
			const colon = key.indexOf(':');
			let type;
			if (colon < 0) { type = typeOf(scope, key); type.compat = aliases(val) || type.compat; }
			else type = types.get(`${key.slice(0, colon).toLowerCase()}:${key.slice(colon + 1)}`);
			if (!type || !isNode(val.types)) continue;
			for (const [sub, node] of Object.entries(val.types)) {
				if (node === null || sub.includes(':')) continue;
				patchSub(type, sub, scope, aliases(node));
			}
		}
	for (const { scope, category, json } of payloads) {
		const into = BY_CATEGORY[category];
		if (!into) continue;
		const type = types.get(`core:${into}`);
		if (!type) continue;
		for (const [key, val] of Object.entries(json)) {
			if (!isNode(val) || key.includes(':')) continue;
			if (category === 'heroClasses') addSub(type, key, scope, aliases(val));
			else if (category !== 'factions') addSub(type, key, scope, null);
			else if (isNode(val.town)) addSub(type, key, scope, aliases(val.town.mapObject));
		}
	}
	const portal = types.get('core:monolithTwoWay');
	if (portal && portal.subs.size) for (let i = portal.subs.size + 1; i <= PORTALS; i++) addSub(portal, `monolith${i}`, 'core', null);
	return types;
}

/** "mod:name" asks that mod alone, a bare name everybody. */
function split(full) {
	const at = String(full).indexOf(':');
	return at < 0 ? [null, String(full)] : [String(full).slice(0, at).toLowerCase(), String(full).slice(at + 1)];
}

/** ask(type, subtype) -> null when the engine resolves it, else why not. */
function asker(types) {
	const byName = new Map(), subsOf = new Map();
	const put = (map, name, owner) => { let s = map.get(name); if (!s) map.set(name, s = new Map()); s.set(owner.id, owner); };
	for (const [key, t] of types) for (const n of [t.name, ...t.compat]) put(byName, n, { id: key, scope: t.scope });
	const subs = key => {
		let m = subsOf.get(key);
		if (m) return m;
		subsOf.set(key, m = new Map());
		for (const [id, s] of types.get(key).subs) for (const n of [s.name, ...s.compat]) put(m, n, { id, scope: s.scope });
		return m;
	};
	const owners = (map, full) => { const [scope, name] = split(full); return [...(map.get(name) || new Map()).values()].filter(o => !scope || o.scope === scope); };
	const why = list => (list.length === 0 ? 'is no name the engine knows' : `is carried by ${list.length} things (${list.map(o => o.id).join(', ')})`);
	const ask = (type, subtype) => {
		if (type === 'grail') return null;   // read before any lookup (MapFormatJson.cpp, MapObjectLoader::construct)
		const t = owners(byName, type);
		if (t.length !== 1) return `type ${why(t)}`;
		const s = owners(subs(t[0].id), subtype);
		return s.length === 1 ? null : `subtype ${why(s)}`;
	};
	// one of several owners, the core's before a mod's, by the shortest name the engine gives to that one alone
	const settle = (map, full) => {
		const list = owners(map, full);
		if (list.length < 2) return { owner: list[0], name: full };
		const owner = list.find(o => o.scope === 'core') || list[0], bare = owner.id.slice(owner.id.indexOf(':') + 1);
		return { owner, name: owners(map, bare).length === 1 ? bare : owner.id };
	};
	/** [type, subtype] to write: as given when the engine resolves them or nothing carries them; R142 names the latter. */
	ask.written = (type, subtype) => {
		if (type === 'grail') return [type, subtype];
		const t = settle(byName, type);
		return t.owner ? [t.name, settle(subs(t.owner.id), subtype).name] : [type, subtype];
	};
	return ask;
}

/** Rewrites, in place, every object whose name two things carry; returns what was changed as { "type::subtype": count }. */
function writeFullNames(objects, ask) {
	const changed = {};
	if (!ask) return changed;
	for (const o of objects) {
		const [type, subtype] = ask.written(o.type, o.subtype);
		if (type === o.type && subtype === o.subtype) continue;
		const key = `${o.type}::${o.subtype}`;
		changed[key] = (changed[key] || 0) + 1;
		o.type = type;
		o.subtype = subtype;
	}
	return changed;
}

/**
 * The names of this install with these mods. installDir: the VCMI install; orderedMods: the manifests of the active mods
 * in load order, as modCrawler.resolveLoadOrder gives them (every active one, whatever the generator itself was told to
 * use: the engine that opens the map has them all). Returns ask(type, subtype), or null when the core cannot be read.
 */
function objectNames(installDir, orderedMods) {
	const core = installDir ? corePayloads(installDir) : null;
	if (!core) return null;
	const payloads = [...core];
	// only the five kinds of file that carry map object names are read (a mod's sounds, spells and templates are not)
	for (const m of orderedMods)
		for (const p of assets().modConfigPayloads(m.__dir, Object.fromEntries(CATEGORIES.map(c => [c, m[c]]))))
			payloads.push(slim(m.__id, p.category, p.json));
	return namesOf(payloads);
}

/** ask(type, subtype) from slim payloads (what the asset index keeps: buildAssetIndex().namePayloads). */
const namesOf = payloads => (payloads && payloads.length ? asker(indexNames(payloads)) : null);

module.exports = { objectNames, namesOf, writeFullNames, corePayloads, slim, CATEGORIES, indexNames, asker };
