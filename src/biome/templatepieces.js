/**
 * templatepieces.js - a template that has an original scenario lays its scenery with that map's own pieces, each as often as its maker used it (S730; the lists: templatepieces.json, made by tools/template_pieces.js).
 *
 * VCMI's sets for a ground are not what the makers laid there: Golems Aplenty has its brown ranges on the grass too (22 percent of the scenery there; the sets have none) and pines and gold oaks side by side, where one set
 * led over a quarter of our map. Of our scenery on dirt, grass and snow 63, 37 and 38 percent was the original's mix (December 27th, 2026, seed 1709038892).
 *
 * Mods keep what the player gave them (S744): a piece a mod adds is as likely as one of the game's own of its kind on that ground, so the original's pieces of a kind weigh together as much as the game's own do; and what a mod takes
 * out of the game's sets is not laid from the original's list either.
 */
'use strict';

const LISTS = require('./templatepieces.json'), CORE = require('./decor.sets.json').sets;
const look = a => String(a).replace(/^.*[\\/]/, '').replace(/\.def$/i, '').toLowerCase();
/** Families that are under this share of their kind stay out where a kind makes woods and ranges: a snow mountain or two at a border are no part of the dirt's look. */
const RARE = 0.02;

/** Whether a template has a list. */
const hasPieces = name => !!LISTS[name];

/**
 * setsOf(ground) for layArt (artpass.js) in the place of retile.js setsOrPieces. base: that function. kindFor, kindOf: artpass.js. A set to each family of pictures (avlpntr0 to 9 are one); w: what the set weighs beside the
 * others of its kind, use: a piece's own weight.
 */
function templateSets(name, base, { kindFor, kindOf }) {
	const list = LISTS[name], done = new Map();
	return ground => {
		if (!list || !list.grounds[ground]) return base(ground);
		if (done.has(ground)) return done.get(ground);
		const now = base(ground) || {}, games = new Map(), here = new Set(), added = {};
		for (const [word, sets] of Object.entries(CORE[ground] || {})) for (const s of sets) if (!(s.factions && s.factions.length)) for (const t of s.templates) games.set(look(t.animation), word);
		for (const sets of Object.values(now)) for (const s of sets) for (const t of s.templates || []) here.add(look(t.animation));
		// the game's own pieces of each kind on this ground, and what mods add to them, in the sets they came in. The ranges are the original's alone, the base game's art: no mod's mountains (S829, the lead
		// 2026-12-30: HotA's pale grass mountains stood as patches in them)
		const count = {}; for (const [a, word] of games) { const t = (CORE[ground][word] || []).flatMap(s => s.templates).find(q => look(q.animation) === a), k = kindOf(t.type); count[k] = (count[k] || 0) + 1; }
		for (const [word, sets] of Object.entries(now)) for (const s of sets) {
			if (s.factions && s.factions.length) continue;
			const more = (s.templates || []).filter(t => !games.has(look(t.animation)) && kindFor(word, t.type) !== 'mountain'); if (!more.length) continue;
			(added[word] = added[word] || []).push({ ...s, name: `mod:${s.name || word}`, templates: more.map(t => ({ ...t, use: 1 })) });
		}
		const kinds = {}; for (const [a, n] of Object.entries(list.grounds[ground])) {
			if (games.has(a) && !here.has(a)) continue;   // a mod took it out
			const [type, subtype, mask] = list.pictures[a], k = kindOf(type), family = `${type.replace('DUPLICATE', '')} ${a.replace(/\d+/g, '#')}`;
			// a tree stands only on a ground it is made for, and snow takes nothing else: the original's list counts autumn and green trees rooted at a snow edge, and laid anew they stood in the snow (R130)
			if ((k === 'tree' || k === 'dead' || ground === 'sn') && !games.has(a)) continue;
			((kinds[k] = kinds[k] || {})[family] = kinds[k][family] || []).push({ type, subtype, animation: a, mask, n });
		}
		const own = []; for (const [k, families] of Object.entries(kinds)) {
			const sum = l => l.reduce((a, t) => a + t.n, 0), all = Object.values(families).reduce((a, l) => a + sum(l), 0), keep = Object.entries(families).filter(([, l]) => !/^(mountain|tree|dead|hill)$/.test(k) || sum(l) >= RARE * all);
			const each = (count[k] || 10) / keep.reduce((a, [, l]) => a + sum(l), 0);
			for (const [family, l] of keep) own.push({ name: family, w: sum(l) * each, templates: l.map(({ n, ...t }) => ({ ...t, use: n * each, maker: true })) });
		}
		const out = { own, ...added };   // "own" is no word of the biome entries: the kind is the type's (kindFor)
		done.set(ground, out); return out;
	};
}

module.exports = { templateSets, hasPieces };
