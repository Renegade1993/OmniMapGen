'use strict';
/**
 * mapkinds.js - which kinds of thing a planned map has at all (S752, 2026-12-25). Every map of ours had every kind of building and of small scenery, a few of each; an original has 28 of these 42 kinds of building, and then more of each,
 * and dead trees stand on the grass of 63 maps in 100. A classifier told our squares from theirs by the buildings alone at 0.95 and by the kinds of scenery at 0.88 (0.5 is no difference, the originals among themselves 0.6;
 * jointparts.py). special.js has the same rule for the special buildings (S350). The table is kinds.json (kinds_make.js, 127 originals).
 *
 * Since 2026-12-26 a map has the kinds of the one original it follows, as many of each as that has (ownkinds.json, a row to each row of characters.json): drawn one by one, every map had the usual thirty.
 *
 * buildingKinds(seed) -> { type: to 1,000 tiles of land }: 0 for a kind this map does not have
 * sceneryFactor(draw, ground, type) -> 0 where this map lays none of the type on that ground, else how much more often it is laid than on the average original (one over the share of maps that have it)
 */
const TABLE = require('./kinds.json'), OWN = require('./ownkinds.json');

/** 0..1 from a number and a word, the same every time. */
function hash01(draw, word) { let h = (Math.imul((Number(draw) || 1) ^ 0x3c6ef372, 0x9e3779b1)) >>> 0; for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619) >>> 0; h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0; h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }

function buildingKinds(seed) {
	const own = OWN.buildings[require('./bodies').drawCharacter(seed).row]; if (own) return Object.fromEntries(Object.keys(TABLE.buildings).map(t => [t, own[t] || 0]));
	const out = {}; for (const [type, [rate, on]] of Object.entries(TABLE.buildings)) { if (100 * hash01(seed, 'has ' + type) >= on) { out[type] = 0; continue; }
		const bell = Math.sqrt(-2 * Math.log(1 - 0.9999 * hash01(seed, 'much ' + type))) * Math.cos(2 * Math.PI * hash01(seed, 'more ' + type)); out[type] = rate * 100 / on * Math.exp(0.35 * bell - 0.06); }
	return out;
}

/** The mean over the originals, for the kinds of a list: what a drawn map's sum is measured against. */
const meanOf = types => [...new Set(types)].reduce((a, t) => a + (TABLE.buildings[t] ? TABLE.buildings[t][0] : 0), 0);

function sceneryFactor(draw, ground, type) {
	const on = (TABLE.scenery[ground] || {})[String(type).replace('DUPLICATE', '')]; if (on === undefined) return 1;
	return 100 * hash01(draw, 'lays ' + type) < on ? 100 / Math.max(25, on) : 0;
}

/**
 * How much more or less often a map lays each type of one kind of scenery on a ground than the makers do together: as the original it follows does there, which has some types not at all; where that has under eight pieces of the kind there, or the
 * map follows none, by sceneryFactor. own: drawCharacter's row; list: [[type, how often the makers lay it], ...], a type may come more than once (its families) -> a factor for each
 */
function typeFactors(own, ground, list) {
	const name = t => String(t).replace('DUPLICATE', ''), has = (OWN.scenery[own.row] || {})[ground], sum = {}; let all = 0; for (const [t, w] of list) { sum[name(t)] = (sum[name(t)] || 0) + w; all += w; }
	const mine = has ? Object.keys(sum).reduce((a, t) => a + (has[t] || 0), 0) : 0; if (mine < 8 || !(all > 0)) return list.map(([t]) => sceneryFactor(own.draw, ground, t));
	return list.map(([t]) => (has[name(t)] || 0) / mine / Math.max(1e-6, sum[name(t)] / all));
}

module.exports = { buildingKinds, meanOf, sceneryFactor, typeFactors };
