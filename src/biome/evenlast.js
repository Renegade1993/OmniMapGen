/**
 * evenlast.js - on a free layout every start finds about as much without a fight, on the finished map (S906, S681).
 *
 * The takes are evened while the map is made (plan.js evenStartTakes), and later passes undo it: an open Relic counted at 30,000 had the other starts filled with chests, and then a stack came to stand before the Relic (Classic 72x72, three players,
 * seed 6003: 10,350, 31,950 and 33,400); on a planned map the woods and stacks laid last cut one start's walk. So the finished objects are counted once more (freetake.js), in all and within 30 steps of the castle, and pieces are written as others
 * where they lie: a pile of a poorer start as a chest, a chest of a richer one as a pile, a pile of it as wood or ore. Nothing moves, comes or goes, so no way, guard or picture's place changes, and what the starts find together stays as it was.
 */
'use strict';

const { visitableCells } = require('./content'), { freeTake, valueOf } = require('./freetake');
/** The poorest has this share of the richest and more, in all and within STEPS. */
const EVEN = 0.87, STEPS = 30;

const share = v => (v.length < 2 || !Math.max(...v) ? 1 : Math.min(...v) / Math.max(...v));
const PILE = /^(resource|randomResource)$/, bare = o => String(o.subtype || '').replace(/^.*:/, ''), common = o => o.type === 'resource' && /^(wood|ore)$/.test(bare(o));

/**
 * levels: [{ objects, gates: [[x, y]], dry(c) }], one a level, gates the tiles heroes enter the players' castles by; write(o, kind): writes a piece as 'chest', 'pile', 'wood' or 'ore'. Only kinds the map has are written: a player who asked for no chests gets none.
 * Returns { before: [share in all, within STEPS], after, up, down, starts: [[in all before, after, within STEPS before, after], ...] }, or null with fewer than two starts.
 */
function evenLast({ W, H, levels, write }) {
	const starts = [], pieces = [];
	for (const L of levels) {
		if (!L.gates.length) continue; const first = starts.length, taken = new Map();
		freeTake({ W, H, objects: L.objects, gates: L.gates, dry: L.dry, each: (g, o, steps) => { if (!taken.has(o)) taken.set(o, []); taken.get(o).push([first + g, steps <= STEPS]); } }).forEach(t => starts.push([t.value, t.steps[STEPS].value]));
		// a mod's own pile stays what it is
		for (const [o, by] of taken) if (o.type === 'treasureChest' || (PILE.test(o.type) && !/^(?!core:).*:/.test(o.subtype || ''))) pieces.push({ o, by, common: common(o), edge: visitableCells(o.template, o.x, o.y).some(([x, y]) => !x || !y) });
	}
	if (starts.length < 2) return null;
	const all = levels.flatMap(L => L.objects), has = { chest: all.some(o => o.type === 'treasureChest'), pile: all.some(o => PILE.test(o.type) && !common(o)), wood: all.some(common) }, mean = [0, 1].map(m => starts.reduce((s, v) => s + v[m], 0) / starts.length);
	const now = starts.map(v => v.slice()), shares = () => [0, 1].map(m => share(now.map(v => v[m]))), out = { before: shares(), up: 0, down: 0 }, worth = { chest: 1500, pile: 750, wood: 300, ore: 300 };
	const off = () => [0, 1].reduce((s, m) => s + (mean[m] ? now.reduce((e, v) => e + (v[m] / mean[m] - 1) ** 2, 0) : 0), 0), add = (p, d) => { for (const [i, near] of p.by) { now[i][0] += d; if (near) now[i][1] += d; } };
	for (let guard = 0; guard < 400 && shares().some(v => v < EVEN); guard++) {
		const was = off(); let best = null;
		for (const p of pieces) {
			const kind = p.o.type === 'treasureChest' ? 'chest' : p.common ? 'wood' : 'pile';
			for (const to of kind === 'chest' ? ['pile'] : kind === 'pile' ? ['chest', 'wood'] : ['chest']) {
				if (!has[to] || p.was === to) continue; const d = worth[to] - valueOf(p.o); if (!d) continue;
				// wood and ore are what a start builds with: they become chests last
				add(p, d); const gain = (was - off()) * (kind === 'wood' ? 0.25 : 1); add(p, -d); if (gain > 1e-6 && (!best || gain > best.gain)) best = { p, to, d, kind, gain };
			}
		}
		if (!best) break;
		const { p, to, d, kind } = best; add(p, d); p.was = kind; p.common = to === 'wood'; write(p.o, to === 'wood' ? ((p.o.x + p.o.y) % 2 ? 'ore' : 'wood') : to, p.edge); if (d > 0) out.up++; else out.down++;
	}
	out.after = shares(); out.starts = starts.map((v, i) => [v[0], now[i][0], v[1], now[i][1]]); return out;
}

module.exports = { evenLast, EVEN };
