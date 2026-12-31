/**
 * goldfront.js - one owner for the ground before a gold mine (S110, the player: "but there should only need to be one guard, even if there aren't any
 * blockers....not every gold mine needs forced scenery in front of it").
 *
 * The engine places a mine and its guard as one object, so nothing else's guard can stand over the mine's entrance. Ours placed the mine first and
 * looked for a guard later, and a bank's, a monolith's or a chest's guard could already ring part of the entrance; the mine's own pass then added a
 * second stack (9 of 451 gold mines on the 80-map grid of a91da95). Here the mine takes its guard's tile as it is placed: a tile whose ring covers
 * every open tile before the entrance. From then on the mine owns that ground: no other pass posts or moves a stack to a tile whose ring touches it
 * (claimed(), read by footprintFits for every stack and by the passes that test tiles themselves). A spot with no such tile is not a gold mine's spot.
 */
'use strict';

// per `blocked` grid: tile (level offset included) -> the claims on it, the mines whose entrance a stack there would ring
const CLAIMS = new WeakMap();
const cheb = (a, b, W) => Math.max(Math.abs(a % W - b % W), Math.abs(((a / W) | 0) - ((b / W) | 0)));

/** The tiles a hero enters this mine from, its own body left out; with `sides`, the two tiles of its body beside the entrance too (a stack at the
 *  mine's shoulder rings those and no way in, and stands there as a second guard to the eye and to the gold scan). */
function frontOf(tpl, x, y, W, H, sides = false) {
	const { visitableCells, blockingCells, allowedDirs } = require('./content');
	const own = new Set(sides ? [] : blockingCells(tpl, x, y).map(([a, b]) => b * W + a)), out = [];
	for (const [vx, vy] of visitableCells(tpl, x, y)) for (const [dx, dy] of allowedDirs(tpl)) {
		const u = vx + dx, v = vy + dy, c = v * W + u;
		if (u >= 0 && v >= 0 && u < W && v < H && !own.has(c) && !out.includes(c)) out.push(c);
	}
	return out;
}

/**
 * The tile for the one guard of a gold mine at (x, y), or -1: it covers every tile of ground before the entrance, no stack rings any of them yet, and
 * its own ring touches no other gold mine's front. open(c): a hero can stand there now; ground(c): no rock and no water; stand(c): a stack may;
 * stackAt(c): one stands or is held there.
 * The tile straight below the entrance comes first, as the engine's guard stands.
 */
function guardTile(blocked, l, W, H, tpl, x, y, { open, stand, stackAt, ground = () => true }) {
	const { visitableCells } = require('./content');
	const front = frontOf(tpl, x, y, W, H), free = front.filter(open);
	if (!free.length) return -1;
	for (const f of frontOf(tpl, x, y, W, H, true)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
		const u = f % W + dx, v = ((f / W) | 0) + dy;
		if (u >= 0 && v >= 0 && u < W && v < H && stackAt(v * W + u)) return -1;
	}
	const [vx, vy] = visitableCells(tpl, x, y)[0], below = (vy + 1) * W + vx;
	// the whole front that is ground, open now or not: a late pass takes scenery away, and a guard at the end of the front left the other end open then (p2_144L2_s3 (98,12), 2026-12-21)
	const cover = front.filter(f => ground(f));
	const cands = free.filter(c => { const u = c % W, v = (c / W) | 0; return u > 0 && v > 0 && u < W - 1 && v < H - 1 && stand(c) && !claimed(blocked, l * W * H + c) && cover.every(f => cheb(f, c, W) <= 1); });
	cands.sort((a, b) => cheb(a, below, W) - cheb(b, below, W) || a - b);
	return cands.length ? cands[0] : -1;
}

/** The mine at (x, y) owns its front: every tile whose 3x3 touches it is refused to other stacks. */
function claim(blocked, l, W, H, tpl, x, y) {
	let m = CLAIMS.get(blocked);
	if (!m) CLAIMS.set(blocked, m = new Map());
	const key = `${l}:${x}:${y}`;
	for (const f of frontOf(tpl, x, y, W, H, true)) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
		const u = f % W + dx, v = ((f / W) | 0) + dy;
		if (u < 0 || v < 0 || u >= W || v >= H) continue;
		const i = l * W * H + v * W + u;
		if (!m.has(i)) m.set(i, new Set());
		m.get(i).add(key);
	}
}

/** A gold mine taken off the map gives its ground up. */
function release(blocked, l, x, y) {
	const m = CLAIMS.get(blocked), key = `${l}:${x}:${y}`;
	if (m) for (const [i, s] of m) if (s.delete(key) && !s.size) m.delete(i);
}

/** The claims of level l follow the gold mines that stand on it: one whose mine was taken out goes. */
function sync(blocked, l, objects) {
	const m = CLAIMS.get(blocked);
	if (!m) return;
	const there = new Set(objects.filter(o => isGold(o) && (o.l || 0) === l).map(o => `${l}:${o.x}:${o.y}`)), gone = new Set();
	for (const s of m.values()) for (const k of s) if (k.startsWith(l + ':') && !there.has(k)) gone.add(k);
	for (const k of gone) release(blocked, ...k.split(':'));
}
/** Whether any gold mine on this grid owns its front. */
const claims = blocked => { const m = CLAIMS.get(blocked); return !!(m && m.size); };

/** Whether a stack on tile `i` (level offset included) would ring a gold mine's front. */
function claimed(blocked, i) {
	const m = CLAIMS.get(blocked);
	return !!(m && m.has(i));
}

const isGold = o => !!o && o.type === 'mine' && o.subtype === 'goldMine';
/** The guard levers: Guards on mines off, or Mine guard weight 0, leaves a gold mine without a guard; under 1 it is that share. */
const wantsGuard = (p, rng) => {
	const w = Number.isFinite(Number(p.mineGuardWeight)) ? Number(p.mineGuardWeight) : 1;
	return Number(p.guardMines) !== 0 && w > 0 && (w >= 1 || rng() < w);
};

module.exports = { frontOf, guardTile, claim, release, sync, claims, claimed, isGold, wantsGuard };
