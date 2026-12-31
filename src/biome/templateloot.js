/**
 * templateloot.js - what kind of loose treasure a template's original has (S829; the lead, 2026-12-28, after the Reviewer's look at the strip: named colored piles read as rich; template-settings.json `piles`, `startRing.plain`).
 *
 * The scenario Golems Aplenty writes no gems, crystal, mercury or sulfur by name anywhere: 89 of its 117 surface piles are random resources, 12 gold, 8 wood, 8 ore. Ours had 51 a map by name and 35 random. And within 14 tiles
 * of a start castle it has no Pandora's box and no spell scroll, chests alone. A piece changes its kind and keeps its tile, so every way, ring and pile stays as it was laid. Runs before the starts' takes are evened, for a random pile
 * is worth less than a rare one by name.
 */
'use strict';

const { visitableCells } = require('./content');
const bare = s => String(s || '').replace(/^.*:/, '');

/**
 * objects; piles: kind -> the greatest share of all piles written by name (1: as many as there are), a kind not named here is written as a random pile, null: left alone; plain: tiles round a gate with no box and no scroll, 0: not asked;
 * gates: [[x, y]] of the starts; random, chest, gold: the templates (gold: what a pile by name becomes in the top row or the left column, where the random pile's picture would hang over the edge; it is worth as much). Changes the surface's pieces in place; returns { random, chests, kept }.
 */
function templateLoot({ objects, piles = null, plain = 0, gates = [], random, chest, gold = null, rng }) {
	const out = { random: 0, chests: 0, kept: 0 }, here = objects.filter(o => (o.l || 0) === 0 && o.template && o.template.mask);
	const become = (o, type, template, subtype = type) => { o.type = type; o.subtype = subtype; o.template = { ...template }; delete o.options; o.instanceName = `${type}_${o.x}_${o.y}_0`; };
	// the random pile's picture reaches a tile up and left of its own
	const fits = o => o.y >= random.mask.length - 1 && o.x >= Math.max(...random.mask.map(r => r.length)) - 1;
	if (piles) {
		const all = here.filter(o => /^(resource|randomResource)$/.test(o.type)), named = all.filter(o => o.type === 'resource'), by = new Map();
		for (const o of named) { const k = bare(o.subtype); if (!by.has(k)) by.set(k, []); by.get(k).push(o); }
		for (const [k, list] of by) {
			const most = piles[k] === undefined ? 0 : piles[k] >= 1 ? list.length : Math.round(piles[k] * all.length); for (let i = list.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [list[i], list[j]] = [list[j], list[i]]; }
			for (const o of list.slice(most)) if (fits(o)) { become(o, 'randomResource', random); out.random++; } else { out.kept++; if (gold && k !== 'gold') become(o, 'resource', gold, 'gold'); }
		}
	}
	if (plain) for (const o of here) if (/^(pandoraBox|spellScroll)$/.test(o.type)) {
		const [x, y] = visitableCells(o.template, o.x, o.y)[0] || [o.x, o.y]; if (gates.some(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)) <= plain)) { become(o, 'treasureChest', chest); out.chests++; }
	}
	return out;
}

module.exports = { templateLoot };
