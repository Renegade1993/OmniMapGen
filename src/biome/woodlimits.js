/**
 * woodlimits.js - a template whose original has little of its woods in solid blocks and only small ranges (S829; Golems Aplenty's scenario: 27 of 1,425 tree tiles in boxes of 4 by 3, a largest lump of
 * 77 mountain tiles; ours had 90 and 147). The art pass asks before it lays a picture, and lays another kind where a tree or a mountain would take the map past either. The blocked tiles stay as they are.
 *
 * woodLimits({ W, H, hedge, lump }) -> { over(animation, cells), add(animation, cells), read() }   cells: tile numbers; hedge: the most tree tiles in solid boxes of 4 by 3 or 3 by 4; lump: the most
 * mountain tiles that touch (8 ways). A picture that adds no new tree or mountain tile is never over.
 */
'use strict';

const TREE = /tree|avltr|avlau|avlsp|avlpn/i, ROCKS = /mount|avlmt/i;

function woodLimits({ W, H, hedge = Infinity, lump = Infinity }) {
	const tree = new Uint8Array(W * H), rock = new Uint8Array(W * H), boxed = new Uint8Array(W * H);
	let hedged = 0, largest = 0;
	const kind = a => (ROCKS.test(a) ? rock : TREE.test(a) ? tree : null);
	// the tiles newly in a solid box, given the trees as marked now
	const boxes = cells => {
		const found = new Set();
		for (const c of cells) {
			const x = c % W, y = (c / W) | 0;
			for (const [w, h] of [[4, 3], [3, 4]]) for (let y0 = y - h + 1; y0 <= y; y0++) for (let x0 = x - w + 1; x0 <= x; x0++) {
				if (x0 < 0 || y0 < 0 || x0 + w > W || y0 + h > H) continue;
				const box = [];
				for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) box.push((y0 + j) * W + x0 + i);
				if (box.every(t => tree[t])) for (const t of box) if (!boxed[t]) found.add(t);
			}
		}
		return found;
	};
	// the size of the lump of mountain tiles the cells are part of
	const mass = cells => {
		const seen = new Set(cells), queue = [...seen];
		for (let k = 0; k < queue.length; k++) {
			const x = queue[k] % W, y = (queue[k] / W) | 0;
			for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
				const u = x + a, v = y + b, t = v * W + u;
				if (u >= 0 && v >= 0 && u < W && v < H && rock[t] && !seen.has(t)) { seen.add(t); queue.push(t); }
			}
		}
		return seen.size;
	};
	const over = (animation, cells) => {
		const marks = kind(animation), fresh = marks ? cells.filter(c => !marks[c]) : [];
		if (!fresh.length) return false;
		for (const c of fresh) marks[c] = 1;
		const past = marks === tree ? hedged + boxes(fresh).size > hedge : mass(fresh) > lump;
		for (const c of fresh) marks[c] = 0;
		return past;
	};
	const add = (animation, cells) => {
		const marks = kind(animation), fresh = marks ? cells.filter(c => !marks[c]) : [];
		if (!fresh.length) return;
		for (const c of fresh) marks[c] = 1;
		if (marks === rock) largest = Math.max(largest, mass(fresh));
		else for (const t of boxes(fresh)) { boxed[t] = 1; hedged++; }
	};
	return { over, add, read: () => ({ hedged, largest }) };
}

module.exports = { woodLimits };
