/**
 * lean.js - a building leans on scenery (S727, rule 5 of the study of the originals' scenery).
 *
 * the player, S727: "THIS IS A GOOD CASE STUDY IN HOW WE DO SCENEREY VS HOW THE BASEGAME DOES IT". On 113 originals 69 percent of the tiles round a mine, less its way in, are scenery, 71 round a dwelling and 63 round any
 * other building (each third of the maps within three points of that); on Classic 42, 60 and 45: the fill took the first tile a building fits on, most of them out in the open.
 *
 * So the fill draws how far a building leans from the originals' own spread, looks at a few of the places it may stand on, and takes the one nearest to that. Which places are allowed, how many buildings a map has and what
 * scenery it has are other rules'. The free layout only: a template's fill has the engine's own order (scenery after the loot).
 */
'use strict';

// the share of the ring under scenery, every tenth building of the originals from the least to the most
const SPREAD = {
	mine: [0.1, 0.37, 0.52, 0.6, 0.66, 0.71, 0.78, 0.84, 0.89, 0.97, 1],
	dwelling: [0.1, 0.3, 0.48, 0.59, 0.67, 0.75, 0.83, 0.94, 1, 1, 1],
	other: [0, 0, 0.33, 0.48, 0.66, 0.67, 0.73, 0.83, 1, 1, 1],
};
/** Places looked at for one building. */
const LOOKS = 40;

/** Which spread a type draws from; null for what does not lean (a pickup, a stack, a town, a gate, a ship's yard at the water). */
function kindOf(type) {
	if (type === 'mine' || type === 'abandonedMine') return 'mine';
	if (/^(creatureGenerator|randomDwelling)/.test(type)) return 'dwelling';
	return /^(monster|randomMonster|town|randomTown|subterraneanGate|monolith|shipyard|boat|garrison|borderGate|borderguard|keymaster|event|prison|resource|random|treasureChest|artifact|campfire|pandoraBox|spellScroll|wagon|seaChest|flotsam)/i.test(type) ? null : 'other';
}
/** How far a building leans, drawn from the originals. */
function drawLean(kind, rng) {
	const l = SPREAD[kind], p = rng() * (l.length - 1), i = Math.min(l.length - 2, Math.floor(p));
	return l[i] + (p - i) * (l[i + 1] - l[i]);
}
/** The tiles round a building at 0,0, less its way in: [dx, dy] of each. */
function ringOf(tpl, { blockingCells, visitableCells, allowedDirs }) {
	const key = ([x, y]) => x + ',' + y, own = blockingCells(tpl, 0, 0), at = new Set(own.map(key)), way = new Set(visitableCells(tpl, 0, 0).flatMap(([x, y]) => allowedDirs(tpl).map(([dx, dy]) => key([x + dx, y + dy])))), ring = new Map();
	for (const [x, y] of own) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const q = [x + dx, y + dy], k = key(q); if (!at.has(k) && !way.has(k)) ring.set(k, q); }
	return [...ring.values()];
}
/** The share of the ring round (x, y) that is scenery; tiles off the map are left out. */
function leanAt(ring, x, y, W, H, scenery) {
	let n = 0, t = 0;
	for (const [dx, dy] of ring) { const u = x + dx, v = y + dy; if (u < 0 || v < 0 || u >= W || v >= H) continue; t++; if (scenery(v * W + u)) n++; }
	return t ? n / t : 0;
}
/** Of `looks` places drawn from the list, the one whose lean is nearest to want; fits(c) turns a place down. undefined where none fits. */
function leanPick(list, want, { ring, W, H, scenery, fits, rng, looks = LOOKS }) {
	let best, off = Infinity;
	for (let k = 0; k < looks && off > 0.04; k++) {
		const c = list[(rng() * list.length) | 0];
		if (c === undefined || c === best) continue;
		const d = Math.abs(leanAt(ring, c % W, (c / W) | 0, W, H, scenery) - want);
		if (d < off && fits(c)) { off = d; best = c; }
	}
	return best;
}

/** Whether a Classic map keeps its mines' piles off the mine, as the originals do, or lays them against it, as the engine does: by its economy's feel (S340; 0 old school to 1 Nostalgia), one draw a map. */
function pilesApart(seed, feel = 0) {
	let t = Math.imul(((Number(seed) || 1) ^ 0x211d) >>> 0, 0x9e3779b1) >>> 0; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296 >= feel;
}

module.exports = { pilesApart, SPREAD, LOOKS, kindOf, drawLean, ringOf, leanAt, leanPick };
