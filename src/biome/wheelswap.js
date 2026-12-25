/**
 * wheelswap.js - a water wheel no river can reach gives its place to a mystical garden (S058, S449; the lead's ruling of 2026-12-21: "Where no legal way exists, the wheel does not stand there ... or another
 * building of its value takes the place. No dry wheel and no parallel river").
 *
 * The garden is the wheel's neighbour in the pool the generator draws both from (content.js resourceGenerators; VCMI's rewardableOncePerWeek.json, value 500 against 750, a gift once a week), and its body, one
 * row of three, lies on the wheel's own bottom row, so no tile is taken that was free. The wheel's upper row comes free: where that would open a way between two pieces of ground, a one-tile piece of scenery
 * keeps each of those tiles shut.
 *
 * gardenFor(o, { objects, W, H, ground(c), scenery(c), art(tpl, type) }) changes the object in place (the plans and the export share it) and returns the scenery entries to add.
 */
'use strict';

function gardenFor(o, { objects, W, H, ground, scenery = () => null, art = t => t }) {
	const { blockingCells, REMOVABLE_TYPES } = require('./content'), { STRUCTURES, STRUCTURE_SUBTYPE } = require('./economy');
	const l = o.l || 0, was = blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x), shut = new Uint8Array(W * H);
	const stand = () => { shut.fill(0); for (const q of objects) if ((q.l || 0) === l && q.template && q.template.mask && !REMOVABLE_TYPES.has(q.type)) for (const [x, y] of blockingCells(q.template, q.x, q.y)) if (x >= 0 && y >= 0 && x < W && y < H) shut[y * W + x] = 1; };
	stand();
	// the garden is entered from the row below, by two of the tiles the wheel was entered from; where both are shut (the wheel was entered from its right only) the windmill, the third of the pool, takes the
	// place: it stands on one tile, the wheel's own visiting tile, entered from the same sides
	const below = [o.x - 1, o.x].some(x => x >= 0 && o.y + 1 < H && ground((o.y + 1) * W + x) && !shut[(o.y + 1) * W + x]);
	const type = below ? 'mysticalGarden' : 'windmill', tpl = art(STRUCTURES[type], type) || STRUCTURES[type];
	if (!below) o.x += 1;
	o.type = type; o.subtype = STRUCTURE_SUBTYPE[type]; o.instanceName = `${type}_${o.x}_${o.y}_${l}`; delete o.options;
	o.template = { animation: tpl.animation, editorAnimation: '', mask: tpl.mask, visitableFrom: tpl.visitableFrom };
	const now = new Set(blockingCells(o.template, o.x, o.y).map(([x, y]) => y * W + x));
	// what stands for good on the level, the new building in place of the wheel
	stand();
	const freed = was.filter(c => !now.has(c) && !shut[c]);
	if (!freed.length) return [];
	const open = c => ground(c) && !shut[c], held = new Set(freed);
	const nb = c => { const x = c % W, y = (c / W) | 0, r = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H) r.push((y + dy) * W + x + dx); return r; };
	const round = [...new Set(freed.flatMap(nb))].filter(c => !held.has(c) && open(c));
	if (round.length < 2) return [];
	const seen = new Set([round[0]]), q = [round[0]], want = new Set(round.slice(1));
	for (let i = 0; i < q.length && want.size; i++) for (const n of nb(q[i])) if (!seen.has(n) && !held.has(n) && open(n)) { seen.add(n); want.delete(n); q.push(n); }
	return want.size ? freed.map(c => scenery(c)).filter(Boolean) : [];
}

module.exports = { gardenFor };
