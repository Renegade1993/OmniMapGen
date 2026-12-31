/**
 * roadbumps.js - long straight arms broken into small steps (S829, the lead December 30th: the scenario's followed originals have 49 and 53 right corners to 100 road tiles, Golems Aplenty 22 to 37, with 38
 * to 63 percent of its road in straight stretches of 8 and more). A piece of three or four tiles of a straight arm steps one tile aside, which gives four corners, until the road has the corners asked or no
 * arm can take another step. For a template whose settings ask (`roadCorners`); roadswing.js does the slants.
 *
 * bumps({ W, H, cells, open(c), fixed(c), rng, want }) -> { cells, bumps, before, after }   want, before, after: right corners to 100 road tiles
 */
'use strict';

function bumps({ W, H, cells, open, fixed, rng, want }) {
	const R = new Set(cells), inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H, is = (x, y) => inb(x, y) && R.has(y * W + x);
	const corner = c => { const x = c % W, y = (c / W) | 0; return (is(x + 1, y) || is(x - 1, y)) && (is(x, y + 1) || is(x, y - 1)); };
	const per = () => { let n = 0; for (const c of R) if (corner(c)) n++; return R.size ? (100 * n) / R.size : 0; };
	const before = per();
	let done = 0;
	const places = [];
	for (const c of R) for (const [dx, dy] of [[1, 0], [0, 1]]) for (const len of [3, 4]) places.push([rng(), c, dx, dy, len]);
	places.sort((a, b) => a[0] - b[0]);
	for (const [, c, dx, dy, len] of places) {
		if (per() >= want) break;
		const x = c % W, y = (c / W) | 0, side = rng() < 0.5 ? 1 : -1;
		// the piece and one tile of arm past each end, all straight: two road neighbors along the arm and none across
		const straight = i => { const u = x + dx * i, v = y + dy * i; return is(u, v) && is(u - dx, v - dy) && is(u + dx, v + dy) && !is(u + dy, v + dx) && !is(u - dy, v - dx); };
		let ok = true;
		for (let i = 0; i < len && ok; i++) ok = straight(i) && !fixed((y + dy * i) * W + x + dx * i);
		if (!ok) continue;
		for (const s of [side, -side]) {
			const on = [];
			for (let i = 0; i < len; i++) on.push([x + dx * i + dy * s, y + dy * i + dx * s]);
			const fresh = on.map(([u, v]) => (inb(u, v) ? v * W + u : -1));
			const gone = [];
			for (let i = 1; i < len - 1; i++) gone.push((y + dy * i) * W + x + dx * i);
			const ends = new Set([c, (y + dy * (len - 1)) * W + x + dx * (len - 1), ...gone, ...fresh]);
			// every new tile is free ground that touches no other road: the arm stays one tile wide
			if (!fresh.every(f => f >= 0 && !R.has(f) && open(f) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => { const u = (f % W) + a, v = ((f / W) | 0) + b; return !is(u, v) || ends.has(v * W + u); }))) continue;
			// nor meets one at a corner only: road art joins across a tile's sides
			const then = (u, v) => inb(u, v) && (fresh.includes(v * W + u) || (R.has(v * W + u) && !gone.includes(v * W + u)));
			if (!fresh.every(f => [[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([a, b]) => { const u = f % W, v = (f / W) | 0; return !then(u + a, v + b) || then(u + a, v) || then(u, v + b); }))) continue;
			for (const g of gone) R.delete(g);
			for (const f of fresh) R.add(f);
			done++;
			break;
		}
	}
	return { cells: R, bumps: done, before, after: per() };
}

module.exports = { bumps };
