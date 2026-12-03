// Java 1.8.9 client motion, in blocks per 50 ms tick. Positions are feet;
// blocks occupy [x,x+1], yaw 0 faces +Z, and the player's right is -X.
// This small solver covers ordinary terrain without loading a world engine.
export type BlockReader = (x: number, y: number, z: number) => number | null;
export type MotionInput = { forward: boolean; back: boolean; left: boolean; right: boolean; jump: boolean; sprint: boolean; sneak: boolean; yaw: number; pitch: number };
export type MotionState = { x: number; y: number; z: number; vx: number; vy: number; vz: number; onGround: boolean; jumpCooldown: number };
type Box = [number, number, number, number, number, number];
const EPS = 1e-7;
const EMPTY = new Set([0, 6, 8, 9, 10, 11, 27, 28, 30, 31, 32, 37, 38, 39, 40, 50, 51, 55, 59, 63, 65, 66, 68, 69, 70, 72, 75, 76, 77, 83, 90, 104, 105, 106, 115, 119, 131, 132, 141, 142, 143, 147, 148, 157, 175, 176, 177]);
const STAIRS = new Set([53, 67, 108, 109, 114, 128, 134, 135, 136, 156, 163, 164, 180]);
const FENCES = new Set([85, 113, 188, 189, 190, 191, 192]);
const GATES = new Set([107, 183, 184, 185, 186, 187]);
const DOORS = new Set([64, 71, 193, 194, 195, 196, 197]);
const FULL: Box = [0, 0, 0, 1, 1, 1];
const NON_OCCLUDING = new Set([...EMPTY, ...STAIRS, ...FENCES, ...GATES, ...DOORS, 18, 20, 26, 44, 54, 60, 78, 79, 81, 88, 92, 95, 96, 101, 102, 111, 116, 126, 130, 139, 140, 144, 146, 160, 161, 167, 171, 174, 182]);
export function occludesVoxel(state: number): boolean { return !NON_OCCLUDING.has(state >> 4); }

// Collision is separate from opacity: glass and leaves both support players.
export function collisionShapes(state: number, x = 0, y = 0, z = 0, read?: BlockReader): Box[] {
  const id = state >> 4, meta = state & 15;
  if (EMPTY.has(id)) return [];
  if (id === 44 || id === 126 || id === 182) return [[0, meta & 8 ? .5 : 0, 0, 1, meta & 8 ? 1 : .5, 1]];
  if (id === 78) return meta === 0 ? [] : [[0, 0, 0, 1, meta / 8, 1]];
  if (id === 171) return [[0, 0, 0, 1, 1 / 16, 1]];
  if (id === 111) return [[0, 0, 0, 1, 1 / 64, 1]];
  if (id === 60) return [[0, 0, 0, 1, 15 / 16, 1]];
  if (id === 88) return [[0, 0, 0, 1, 7 / 8, 1]];
  if (id === 26) return [[0, 0, 0, 1, 9 / 16, 1]];
  if (id === 92) return [[(1 + meta * 2) / 16, 0, 1 / 16, 15 / 16, .5, 15 / 16]];
  if (id === 116) return [[0, 0, 0, 1, .75, 1]];
  if (id === 54 || id === 130 || id === 146) return [[1 / 16, 0, 1 / 16, 15 / 16, 14 / 16, 15 / 16]];
  if (id === 81) return [[1 / 16, 0, 1 / 16, 15 / 16, 15 / 16, 15 / 16]];
  if (id === 140 || id === 144) return [[5 / 16, 0, 5 / 16, 11 / 16, id === 140 ? 6 / 16 : .5, 11 / 16]];
  if (STAIRS.has(id)) {
    const upper = Boolean(meta & 4), a = upper ? 0 : .5, b = upper ? .5 : 1;
    const step: Box = [0, a, 0, 1, b, 1];
    if ((meta & 3) === 0) step[0] = .5;
    if ((meta & 3) === 1) step[3] = .5;
    if ((meta & 3) === 2) step[2] = .5;
    if ((meta & 3) === 3) step[5] = .5;
    return [[0, upper ? .5 : 0, 0, 1, upper ? 1 : .5, 1], step];
  }
  if (GATES.has(id)) return meta & 4 ? [] : (meta & 1 ? [[6 / 16, 0, 0, 10 / 16, 1.5, 1]] : [[0, 0, 6 / 16, 1, 1.5, 10 / 16]]);
  if (id === 96 || id === 167) {
    if (!(meta & 4)) return [[0, meta & 8 ? 13 / 16 : 0, 0, 1, meta & 8 ? 1 : 3 / 16, 1]];
    return [([[0, 0, 13 / 16, 1, 1, 1], [0, 0, 0, 1, 1, 3 / 16], [13 / 16, 0, 0, 1, 1, 1], [0, 0, 0, 3 / 16, 1, 1]] as Box[])[meta & 3]];
  }
  if (DOORS.has(id)) {
    const lower = meta & 8 ? ((read?.(x, y - 1, z) ?? state) & 15) : meta;
    const upper = meta & 8 ? meta : ((read?.(x, y + 1, z) ?? 0) & 15);
    let direction = lower & 3;
    if (lower & 4) direction = (direction + (upper & 1 ? 1 : 3)) & 3;
    return [([[0, 0, 0, 3 / 16, 1, 1], [0, 0, 0, 1, 1, 3 / 16], [13 / 16, 0, 0, 1, 1, 1], [0, 0, 13 / 16, 1, 1, 1]] as Box[])[direction]];
  }
  if (FENCES.has(id) || id === 139 || id === 101 || id === 102 || id === 160) {
    const fence = FENCES.has(id), wall = id === 139, half = fence ? 2 / 16 : wall ? 4 / 16 : 1 / 16, height = fence || wall ? 1.5 : 1;
    const connects = (dx: number, dz: number) => {
      const neighbor = read?.(x + dx, y, z + dz), nid = neighbor == null ? 0 : neighbor >> 4;
      return nid === id || (fence && GATES.has(nid)) || (!EMPTY.has(nid) && ![44, 126, 182, 78, 171, 111].includes(nid) && !DOORS.has(nid));
    };
    const west = connects(-1, 0), east = connects(1, 0), north = connects(0, -1), south = connects(0, 1);
    const result: Box[] = [[.5 - half, 0, .5 - half, .5 + half, height, .5 + half]];
    if (west || east) result.push([west ? 0 : .5 - half, 0, .5 - half, east ? 1 : .5 + half, height, .5 + half]);
    if (north || south) result.push([.5 - half, 0, north ? 0 : .5 - half, .5 + half, height, south ? 1 : .5 + half]);
    return result;
  }
  return [FULL];
}

const playerBox = (s: Pick<MotionState, "x" | "y" | "z">): Box => [s.x - .3, s.y, s.z - .3, s.x + .3, s.y + 1.8, s.z + .3];
const offset = (box: Box, axis: number, amount: number) => { box[axis] += amount; box[axis + 3] += amount; };
function scan(read: BlockReader, box: Box) {
  const boxes: Box[] = [];
  let unknown = false;
  // Fences extend half a block above their containing block.
  for (let y = Math.floor(box[1]) - 1; y < Math.ceil(box[4]); y++) for (let z = Math.floor(box[2]); z < Math.ceil(box[5]); z++) for (let x = Math.floor(box[0]); x < Math.ceil(box[3]); x++) {
    const state = read(x, y, z);
    if (state === null) { if (y + 1 >= box[1] - EPS) unknown = true; continue; }
    for (const shape of collisionShapes(state, x, y, z, read)) boxes.push([x + shape[0], y + shape[1], z + shape[2], x + shape[3], y + shape[4], z + shape[5]]);
  }
  return { boxes, unknown };
}
function clip(box: Box, blocks: Box[], axis: number, delta: number): number {
  const others = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
  for (const block of blocks) {
    if (others.some(a => box[a + 3] <= block[a] + EPS || box[a] >= block[a + 3] - EPS)) continue;
    if (delta > 0 && box[axis + 3] <= block[axis] + EPS) delta = Math.min(delta, Math.max(0, block[axis] - box[axis + 3]));
    else if (delta < 0 && box[axis] >= block[axis + 3] - EPS) delta = Math.max(delta, Math.min(0, block[axis + 3] - box[axis]));
  }
  return delta;
}
export function supportStatus(read: BlockReader, x: number, y: number, z: number): boolean | undefined {
  const box = playerBox({ x, y, z }), query: Box = [...box];
  query[1] -= .001;
  const { boxes, unknown } = scan(read, query);
  if (clip(box, boxes, 1, -.001) > -.001 + EPS) return true;
  return unknown ? undefined : false;
}
function liquidAt(read: BlockReader, box: Box): number {
  for (let y = Math.floor(box[1] + .001); y < Math.ceil(box[4] - .001); y++) for (let z = Math.floor(box[2] + .001); z < Math.ceil(box[5] - .001); z++) for (let x = Math.floor(box[0] + .001); x < Math.ceil(box[3] - .001); x++) {
    const state = read(x, y, z) ?? 0, id = state >> 4;
    if (id < 8 || id > 11) continue;
    const surface = y + 1 - (((state & 15) >= 8 ? 0 : state & 15) + 1) / 9;
    if (box[1] + .1 < surface) return id < 10 ? 8 : 10;
  }
  return 0;
}

export function stepMotion(read: BlockReader, previous: MotionState, input: MotionInput): MotionState & { ready: boolean } {
  const s = { ...previous, ready: true };
  const support = supportStatus(read, s.x, s.y, s.z);
  if (support === undefined) return { ...s, vx: 0, vy: 0, vz: 0, onGround: false, ready: false };
  s.onGround = support && s.vy <= 0;
  s.jumpCooldown = Math.max(0, s.jumpCooldown - 1);
  if (!input.jump) s.jumpCooldown = 0;
  for (const key of ["vx", "vy", "vz"] as const) if (Math.abs(s[key]) < .005) s[key] = 0;
  const box = playerBox(s), fluid = liquidAt(read, box);
  const yaw = input.yaw * Math.PI / 180;
  const sprint = input.sprint && input.forward && !input.back && !input.sneak;
  if (input.jump) {
    if (fluid) s.vy += .04;
    else if (s.onGround && !s.jumpCooldown) {
      s.vy = .42;
      if (sprint) { s.vx -= Math.sin(yaw) * .2; s.vz += Math.cos(yaw) * .2; }
      s.jumpCooldown = 10;
    }
  }
  const below = (read(Math.floor(s.x), Math.floor(s.y - 1), Math.floor(s.z)) ?? 0) >> 4;
  const slipperiness = below === 79 || below === 174 ? .98 : below === 165 ? .8 : .6;
  const inertia = fluid ? fluid === 8 ? .8 : .5 : s.onGround ? slipperiness * .91 : .91;
  const acceleration = fluid ? .02 : s.onGround ? .1 * (sprint ? 1.3 : 1) * (.16277136 / inertia ** 3) : .02 * (sprint ? 1.3 : 1);
  let forward = Number(input.forward) - Number(input.back), strafe = Number(input.right) - Number(input.left);
  const inputScale = .98 * (input.sneak ? .3 : 1);
  forward *= inputScale; strafe *= inputScale;
  const length = Math.max(1, Math.hypot(forward, strafe));
  s.vx += (-Math.sin(yaw) * forward - Math.cos(yaw) * strafe) / length * acceleration;
  s.vz += (Math.cos(yaw) * forward - Math.sin(yaw) * strafe) / length * acceleration;
  const feetId = (read(Math.floor(s.x), Math.floor(s.y), Math.floor(s.z)) ?? 0) >> 4;
  const ladder = feetId === 65 || feetId === 106;
  if (ladder) { s.vx = Math.max(-.15, Math.min(.15, s.vx)); s.vz = Math.max(-.15, Math.min(.15, s.vz)); s.vy = Math.max(input.sneak ? 0 : -.15, s.vy); }
  let dx = s.vx, dy = s.vy, dz = s.vz;
  if (feetId === 30) { dx *= .25; dy *= .05; dz *= .25; s.vx = s.vy = s.vz = 0; }
  const query: Box = [box[0] + Math.min(0, dx), box[1] + Math.min(0, dy) - .001, box[2] + Math.min(0, dz), box[3] + Math.max(0, dx), box[4] + Math.max(.6, dy), box[5] + Math.max(0, dz)];
  const { boxes, unknown } = scan(read, query);
  if (unknown) return { ...previous, vx: 0, vy: 0, vz: 0, onGround: support, ready: false };
  if (input.sneak && s.onGround) {
    const edge = (x: number, z: number) => { const probe: Box = [...box]; offset(probe, 0, x); offset(probe, 2, z); return clip(probe, boxes, 1, -1) > -1 + EPS; };
    const reduce = (v: number) => Math.abs(v) < .05 ? 0 : v - Math.sign(v) * .05;
    while (dx && !edge(dx, 0)) dx = reduce(dx);
    while (dz && !edge(0, dz)) dz = reduce(dz);
    while (dx && dz && !edge(dx, dz)) { dx = reduce(dx); dz = reduce(dz); }
  }
  const wantedX = dx, wantedY = dy, wantedZ = dz;
  const start: Box = [...box];
  dy = clip(box, boxes, 1, dy); offset(box, 1, dy);
  dx = clip(box, boxes, 0, dx); offset(box, 0, dx);
  dz = clip(box, boxes, 2, dz); offset(box, 2, dz);
  // Vanilla automatically steps at most 0.6 blocks, never a full cube.
  if ((s.onGround || (wantedY < 0 && dy !== wantedY)) && wantedY <= 0 && (dx !== wantedX || dz !== wantedZ)) {
    const step: Box = [...start];
    const up = clip(step, boxes, 1, .6); offset(step, 1, up);
    const sx = clip(step, boxes, 0, wantedX); offset(step, 0, sx);
    const sz = clip(step, boxes, 2, wantedZ); offset(step, 2, sz);
    const down = clip(step, boxes, 1, -up + wantedY); offset(step, 1, down);
    if (sx * sx + sz * sz > dx * dx + dz * dz + EPS) { dx = sx; dz = sz; dy = up + down; for (let i = 0; i < 6; i++) box[i] = step[i]; }
  }
  s.x = (box[0] + box[3]) / 2; s.y = box[1]; s.z = (box[2] + box[5]) / 2;
  s.onGround = wantedY <= 0 && supportStatus(read, s.x, s.y, s.z) === true;
  if (dx !== wantedX) s.vx = 0;
  if (dz !== wantedZ) s.vz = 0;
  if (dy !== wantedY) s.vy = 0;
  if (ladder && (dx !== wantedX || dz !== wantedZ)) s.vy = .2;
  // Jump displacement precedes gravity: .42, .3332, .248136, ...
  s.vy = fluid ? s.vy * inertia - .02 : (s.vy - .08) * .98;
  s.vx *= inertia; s.vz *= inertia;
  // Soul sand slows entities intersecting its containing block. Its collision
  // top is only .875 high, so floor(feetY - 1) misses it entirely.
  let soulSand = false;
  for (let y = Math.floor(s.y + .001); y <= Math.floor(s.y + 1.799); y++) for (let z = Math.floor(s.z - .299); z <= Math.floor(s.z + .299); z++) for (let x = Math.floor(s.x - .299); x <= Math.floor(s.x + .299); x++) {
    if (((read(x, y, z) ?? 0) >> 4) === 88) soulSand = true;
  }
  if (soulSand) { s.vx *= .4; s.vz *= .4; }
  return s;
}
