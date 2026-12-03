import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/bot-physics.ts"], bundle: true, write: false, format: "esm", platform: "node" });
const { stepMotion, supportStatus, collisionShapes } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const input = (extra = {}) => ({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, yaw: 0, pitch: 0, ...extra });
const motion = (extra = {}) => ({ x: .5, y: 1, z: .5, vx: 0, vy: 0, vz: 0, onGround: true, jumpCooldown: 0, ...extra });
const floor = (x, y, z) => y === 0 ? 16 : 0;
const near = (a, b, tolerance = 1e-7) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

test("glass is solid, leaves support players, rails do not", () => {
  for (const id of [1, 18, 20, 95]) assert.equal(supportStatus((x, y) => y === 0 ? id << 4 : 0, .5, 1, .5), true);
  assert.deepEqual(collisionShapes(66 << 4), []);
});
test("jump applies displacement before gravity and clears a full block", () => {
  let s = motion(), peak = s.y;
  const heights = [];
  for (let tick = 0; tick < 20; tick++) { s = stepMotion(floor, s, input({ jump: tick === 0 })); heights.push(s.y); peak = Math.max(peak, s.y); }
  near(heights[0], 1.42); near(heights[1], 1.7532);
  assert.ok(peak > 2.24 && peak < 2.26);
  near(s.y, 1); assert.equal(s.onGround, true);
});
test("idle player falls when its support is removed", () => {
  let s = motion();
  for (let i = 0; i < 4; i++) s = stepMotion(floor, s, input());
  const withoutFloor = () => 0;
  s = stepMotion(withoutFloor, s, input());
  assert.equal(s.onGround, false); assert.ok(s.y < 1);
});
test("unloaded terrain does not invent ground or advance through unknown chunks", () => {
  const s = stepMotion(() => null, motion(), input({ forward: true }));
  assert.equal(s.ready, false); assert.equal(s.onGround, false); near(s.z, .5); near(s.y, 1);
  const loadedEdge = (x, y, z) => z > 0 ? null : y === 0 ? 16 : 0;
  const edge = stepMotion(loadedEdge, motion({ z: .69, vz: .2 }), input({ forward: true }));
  near(edge.z, .69); assert.equal(edge.ready, false);
});
test("Minecraft yaw and strafe use the same handedness at all cardinal views", () => {
  for (const [yaw, forward, right] of [[0, [0, 1], [-1, 0]], [90, [-1, 0], [0, -1]], [180, [0, -1], [1, 0]], [-90, [1, 0], [0, 1]]]) {
    const f = stepMotion(floor, motion(), input({ yaw, forward: true }));
    const r = stepMotion(floor, motion(), input({ yaw, right: true }));
    near(f.x - .5, forward[0] * .098); near(f.z - .5, forward[1] * .098);
    near(r.x - .5, right[0] * .098); near(r.z - .5, right[1] * .098);
  }
});
test("walking converges to vanilla speed and diagonals are normalized", () => {
  let walk = motion(), diagonal = motion(), sprint = motion();
  for (let i = 0; i < 30; i++) {
    const old = { ...walk };
    walk = stepMotion(floor, walk, input({ forward: true }));
    diagonal = stepMotion(floor, diagonal, input({ forward: true, right: true }));
    sprint = stepMotion(floor, sprint, input({ forward: true, sprint: true }));
    if (i === 29) assert.ok(walk.z - old.z > .215 && walk.z - old.z < .217);
  }
  assert.ok(sprint.z > walk.z * 1.25);
  assert.ok(Math.hypot(diagonal.x - .5, diagonal.z - .5) < (walk.z - .5) * 1.03);
});
test("swept collisions stop at walls and slide along the other axis", () => {
  const world = (x, y, z) => x === 1 && y >= 1 && y <= 2 ? 16 : floor(x, y, z);
  const s = stepMotion(world, motion({ vx: 1.5, vz: .2 }), input());
  near(s.x, .7); assert.ok(s.z > .5); near(s.vx, 0);
});
test("half slabs step up and top slabs have the correct supporting height", () => {
  const world = (x, y, z) => y === 1 && z === 1 ? 44 << 4 : floor(x, y, z);
  let s = motion();
  for (let i = 0; i < 8; i++) s = stepMotion(world, s, input({ forward: true }));
  assert.ok(s.z > 1); near(s.y, 1.5); assert.equal(s.onGround, true);
  assert.equal(supportStatus((x, y) => y === 1 ? (44 << 4) | 8 : 0, .5, 2, .5), true);
  assert.equal(supportStatus((x, y) => y === 1 ? 44 << 4 : 0, .5, 2, .5), false);
});
test("full blocks require jumping and ceilings stop ascent", () => {
  const wall = (x, y, z) => y === 1 && z === 1 ? 16 : floor(x, y, z);
  let s = motion();
  for (let i = 0; i < 12; i++) s = stepMotion(wall, s, input({ forward: true }));
  near(s.z, .7); near(s.y, 1);
  const ceiling = (x, y, z) => y === 3 ? 16 : floor(x, y, z);
  s = stepMotion(ceiling, motion(), input({ jump: true }));
  near(s.y, 1.2); assert.ok(s.vy < 0);
});
test("sneak retains footing at edges", () => {
  const edge = (x, y, z) => y === 0 && z === 0 ? 16 : 0;
  let s = motion();
  for (let i = 0; i < 80; i++) s = stepMotion(edge, s, input({ forward: true, sneak: true }));
  assert.ok(s.z < 1.3); near(s.y, 1); assert.equal(s.onGround, true);
});
test("fences cannot be stepped over and their top is 1.5 blocks high", () => {
  const fence = (x, y, z) => y === 1 && z === 1 ? 85 << 4 : floor(x, y, z);
  let s = motion();
  for (let i = 0; i < 12; i++) s = stepMotion(fence, s, input({ forward: true }));
  assert.ok(s.z <= 1.075 + 1e-7); near(s.y, 1);
  assert.equal(supportStatus(fence, .5, 2.5, 1.5), true);
});
test("water supports swimming input without marking the player grounded", () => {
  const water = (x, y, z) => y >= 1 && y <= 3 ? 9 << 4 : floor(x, y, z);
  const s = stepMotion(water, motion({ y: 1.5, onGround: false }), input({ jump: true }));
  assert.ok(s.y > 1.5); assert.equal(s.onGround, false);
});
test("soul sand slows motion at its lowered collision surface", () => {
  const soul = (x, y) => y === 0 ? 88 << 4 : 0;
  let s = motion({ y: .875 }), old;
  for (let i = 0; i < 30; i++) { old = s; s = stepMotion(soul, s, input({ forward: true })); }
  near(s.y, .875); assert.ok(s.z - old.z < .13, `soul sand speed ${s.z - old.z}`);
});

const botBundle = await build({
  entryPoints: ["src/bot.ts"], bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "cloudflare-test-runtime", setup(builder) {
    builder.onResolve({ filter: /^cloudflare:/ }, args => ({ path: args.path, namespace: "test-runtime" }));
    builder.onLoad({ filter: /.*/, namespace: "test-runtime" }, args => ({ contents: args.path === "cloudflare:workers"
      ? "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }"
      : "export const connect = (...args) => globalThis.__physicsTestConnect(...args);", loader: "js" }));
  } }],
});
const { MinecraftBot } = await import("data:text/javascript;base64," + Buffer.from(botBundle.outputFiles[0].text).toString("base64"));
async function fixture(storage = new Map()) {
  const sent = [], writes = [], alarms = [];
  let initialized;
  const ctx = {
    blockConcurrencyWhile(fn) { initialized = fn(); },
    storage: { async get(key) { return structuredClone(storage.get(key)); }, async put(key, value) { storage.set(key, structuredClone(value)); writes.push(structuredClone(value)); }, async setAlarm(at) { alarms.push(at); }, async deleteAlarm() {} },
  };
  const bot = new MinecraftBot(ctx, {});
  await initialized;
  bot.mode = "play"; bot.state.phase = "play"; bot.state.desired = true;
  bot.position = { x: .5, y: 1, z: .5, yaw: 0, pitch: 0 }; bot.state.position = { ...bot.position };
  bot.positionReady = true; bot.motion = motion(); bot.controlsAt = Date.now();
  bot.writer = { async write(data) { sent.push(new Uint8Array(data)); } };
  for (let cz = -1; cz <= 1; cz++) for (let cx = -1; cx <= 1; cx++) {
    const section = new Uint16Array(4096); section.fill(16, 0, 256);
    bot.chunks.set(`${cx},${cz}`, { x: cx, z: cz, groundUp: true, sections: new Map([[0, section]]), heights: Array(256).fill(0), blocks: Array(256).fill(1) });
  }
  return { bot, ctx, sent, writes, alarms };
}
const positionPacket = (x, y, z, yaw = 0, pitch = 0) => {
  const data = new Uint8Array(33), view = new DataView(data.buffer);
  view.setFloat64(0, x); view.setFloat64(8, y); view.setFloat64(16, z); view.setFloat32(24, yaw); view.setFloat32(28, pitch);
  return data;
};
const healthPacket = health => { const bytes = new Uint8Array(9); new DataView(bytes.buffer).setFloat32(0, health); bytes[4] = 17; return bytes; };
const blockPacket = (x, y, z, state = 0) => {
  const position = Buffer.alloc(8);
  position.writeBigUInt64BE((BigInt(x & 0x3ffffff) << 38n) | (BigInt(y & 0xfff) << 26n) | BigInt(z & 0x3ffffff));
  const varint = []; do { const byte = state & 127; state >>>= 7; varint.push(byte | (state ? 128 : 0)); } while (state);
  return new Uint8Array([...position, ...varint]);
};

test("controller lease stops stale held keys after 750ms", async () => {
  const { bot } = await fixture();
  await bot.control(input({ forward: true, jump: true, yaw: 37 }));
  bot.controlsAt = Date.now() - 751;
  await bot.sendTick();
  assert.equal(bot.controls.forward, false); assert.equal(bot.jumpQueued, false);
  near(bot.position.z, .5); near(bot.position.y, 1);
});
test("teleports reset stale velocity and retain server yaw instead of snapping to zero", async () => {
  const { bot } = await fixture();
  bot.motion.vy = -2; bot.controls.yaw = 0;
  await bot.handle(0x08, positionPacket(.5, 1, .5, 126, -25));
  assert.equal(bot.positionSequence, 1); assert.equal(bot.controls.yaw, 126); assert.equal(bot.controls.pitch, -25);
  near(bot.motion.vy, 0);
  await bot.sendTick(); near(bot.position.yaw, 126); near(bot.position.pitch, -25);
});
test("malformed positions cannot poison physics or create non-terminating world loops", async () => {
  const { bot } = await fixture();
  for (const x of [NaN, Infinity, 1e100]) await assert.rejects(bot.handle(0x08, positionPacket(x, 1, .5)), /invalid coordinates/);
  near(bot.position.x, .5);
});
test("stale browser control cannot overwrite a server teleport orientation", async () => {
  const { bot } = await fixture();
  await bot.handle(0x08, positionPacket(.5, 1, .5, 90));
  const result = await bot.control({ ...input({ forward: true, yaw: 0 }), positionSequence: 0 });
  assert.equal(result.positionSequence, 1); assert.equal(bot.controls.yaw, 90); assert.equal(bot.controls.forward, false);
  await bot.control({ ...input({ forward: true, yaw: 95 }), positionSequence: 1 });
  assert.equal(bot.controls.yaw, 95); assert.equal(bot.controls.forward, true);
});
test("position sequence stays monotonic across Durable Object recreation", async () => {
  const storage = new Map();
  const first = await fixture(storage);
  for (let i = 0; i < 3; i++) await first.bot.handle(0x08, positionPacket(.5, 1, .5, i * 30));
  const oldSequence = (await first.bot.status()).positionSequence;
  assert.equal(oldSequence, 3);
  const second = await fixture(storage);
  assert.ok((await second.bot.status()).positionSequence > oldSequence);
  await second.bot.handle(0x08, positionPacket(.5, 1, .5, 150));
  const nextSequence = (await second.bot.world()).positionSequence;
  assert.ok(nextSequence > oldSequence);
  const rejected = await second.bot.control({ ...input({ forward: true, yaw: 0 }), positionSequence: oldSequence });
  assert.equal(rejected.positionSequence, nextSequence); assert.equal(second.bot.controls.yaw, 150);
  await second.bot.control({ ...input({ forward: true, yaw: 150 }), positionSequence: nextSequence });
  assert.equal(second.bot.controls.forward, true);
});
test("position sequence reserves the next durable interval before exhausting its range", async () => {
  const storage = new Map(), { bot } = await fixture(storage);
  bot.positionSequence = 999_998;
  await bot.handle(0x08, positionPacket(.5, 1, .5));
  assert.equal(bot.positionSequence, 999_999); assert.equal(storage.get("positionSequenceHighWater"), 1_000_000);
  await bot.handle(0x08, positionPacket(.5, 1, .5));
  assert.equal(bot.positionSequence, 1_000_001); assert.equal(storage.get("positionSequenceHighWater"), 2_000_000);
  const replacement = await fixture(storage);
  assert.equal(replacement.bot.positionSequence, 2_000_000);
});
test("death requests one respawn, suspends movement, and clears held keys", async () => {
  const { bot, sent } = await fixture();
  await bot.control(input({ forward: true, jump: true }));
  await bot.handle(0x06, healthPacket(0));
  await bot.handle(0x06, healthPacket(0));
  await bot.sendTick();
  assert.equal(sent.length, 1); assert.deepEqual([...sent[0]], [2, 0x16, 0]);
  assert.equal(bot.dead, true); assert.equal(bot.controls.forward, false);
  assert.equal((await bot.status()).health, 0); assert.equal((await bot.status()).food, 17);
  await bot.handle(0x07, new Uint8Array(4));
  assert.equal(bot.positionReady, false); assert.equal(bot.motion.vx, 0); assert.equal(bot.jumpQueued, false);
  await bot.handle(0x06, healthPacket(20));
  assert.equal(bot.dead, false); assert.equal((await bot.status()).health, 20);
});
test("single and multi block packets change collision immediately", async () => {
  const { bot } = await fixture();
  await bot.sendTick();
  await bot.handle(0x23, blockPacket(0, 0, 0));
  await bot.sendTick();
  assert.ok(bot.position.y < 1); assert.equal(bot.onGround, false);
  const multi = new Uint8Array(12); multi[8] = 1; multi[9] = 0; multi[10] = 0; multi[11] = 16;
  await bot.handle(0x22, multi);
  assert.equal(bot.chunks.get("0,0").sections.get(0)[0], 16);
  assert.equal(bot.chunkRevision, 2);
});
test("world mesh cache reuses geometry, keeps live positions and invalidates edits", async () => {
  const { bot } = await fixture();
  const first = await bot.world();
  bot.state.position = { ...bot.position, x: .6 };
  const second = await bot.world();
  assert.equal(first.voxels, second.voxels); assert.equal(second.position.x, .6);
  assert.equal(first.voxelStates, second.voxelStates);
  assert.equal(first.voxelStates.length, first.voxelCount);
  assert.ok(first.voxelStates.every((state, i) => state >> 4 === first.voxels[i * 4 + 3]));
  await bot.handle(0x23, blockPacket(0, 0, 0));
  const third = await bot.world();
  assert.notEqual(third.voxels, first.voxels);
});
test("world payload cap exits every loop even in dense exposed geometry", async () => {
  const { bot } = await fixture();
  bot.position.y = 70; bot.state.position = { ...bot.position };
  for (const chunk of bot.chunks.values()) for (let sy = 3; sy <= 5; sy++) {
    const section = new Uint16Array(4096);
    for (let i = 0; i < 4096; i++) if (((i & 15) + ((i >> 4) & 15) + (i >> 8)) % 2 === 0) section[i] = 16;
    chunk.sections.set(sy, section);
  }
  const result = await bot.world();
  assert.equal(result.voxels.length, 48000);
  assert.equal(result.voxelStates.length, 12000);
});
test("requested view distance retains the next chunk row when walking across a boundary", async () => {
  const { bot } = await fixture();
  for (let z = -2; z <= 2; z++) for (let x = -2; x <= 2; x++) {
    const section = new Uint16Array(4096); section.fill(16, 0, 256);
    bot.rememberChunk({ x, z, groundUp: true, sections: new Map([[0, section]]), heights: Array(256).fill(0), blocks: Array(256).fill(1) });
  }
  assert.equal(bot.chunks.size, 25); assert.equal(bot.chunks.has("2,0"), true);
  bot.position = { x: 31.7, y: 1, z: .5, yaw: -90, pitch: 0 }; bot.state.position = { ...bot.position };
  bot.resetMotion();
  await bot.control(input({ forward: true, yaw: -90 }));
  for (let i = 0; i < 5; i++) await bot.sendTick();
  assert.ok(bot.position.x > 32, `stuck at ${bot.position.x}`);
});
test("world retains visible surfaces next to partial or transparent blocks and preserves metadata", async () => {
  const { bot } = await fixture();
  const section = bot.chunks.get("0,0").sections.get(0);
  for (let y = 1; y <= 3; y++) for (let z = 1; z <= 3; z++) for (let x = 1; x <= 3; x++) section[(y << 8) | (z << 4) | x] = 16;
  section[(2 << 8) | (2 << 4) | 3] = (44 << 4) | 8;
  const result = await bot.world();
  const index = result.voxels.findIndex((value, i, all) => i % 4 === 0 && value === 2 && all[i + 1] === 2 && all[i + 2] === 2);
  assert.ok(index >= 0, "cube face beside upper slab must reach renderer");
  const slab = result.voxels.findIndex((value, i, all) => i % 4 === 0 && value === 3 && all[i + 1] === 2 && all[i + 2] === 2);
  assert.equal(result.voxelStates[slab / 4], (44 << 4) | 8);
});
test("cold terrain retains partial edits, block changes, metadata and unload semantics", async () => {
  const { bot } = await fixture();
  const section = new Uint16Array(4096); section.fill(16, 0, 256); section[256] = (44 << 4) | 8;
  bot.rememberChunk({ x: 8, z: 0, groundUp: true, sections: new Map([[0, section]]), heights: Array(256).fill(0), blocks: Array(256).fill(1) });
  assert.equal(bot.chunks.has("8,0"), false); assert.equal(bot.coldChunks.has("8,0"), true);
  const other = new Uint16Array(4096); other[0] = 20 << 4;
  bot.rememberChunk({ x: 8, z: 0, groundUp: false, sections: new Map([[1, other]]), heights: Array(256).fill(16), blocks: Array(256).fill(20) });
  await bot.handle(0x23, blockPacket(128, 0, 0, 32));
  assert.equal(bot.chunks.has("8,0"), false);
  await bot.handle(0x08, positionPacket(128.5, 2, .5));
  const hot = bot.chunks.get("8,0");
  assert.equal(hot.sections.get(0)[0], 32); assert.equal(hot.sections.get(0)[256], (44 << 4) | 8); assert.equal(hot.sections.get(1)[0], 20 << 4);
  assert.equal(bot.coldChunks.has("8,0"), false);
  const unload = new Uint8Array(12); const view = new DataView(unload.buffer); view.setInt32(0, 8); unload[8] = 1;
  await bot.handle(0x21, unload);
  assert.equal(bot.chunks.has("8,0"), false); assert.equal(bot.coldChunks.has("8,0"), false);
  bot.rememberChunk({ x: 16, z: 0, groundUp: true, sections: new Map([[0, section]]), heights: Array(256).fill(0), blocks: Array(256).fill(1) });
  const beforeUnload = bot.coldBytes, expectedBytes = bot.coldChunks.get("16,0").data.length;
  view.setInt32(0, 16); await bot.handle(0x21, unload);
  assert.equal(bot.coldChunks.has("16,0"), false); assert.equal(bot.coldBytes, beforeUnload - expectedBytes);
});
test("cold cache promotion precedes eviction when subscription is at capacity", async () => {
  const { bot, sent } = await fixture();
  const chunk = bot.chunks.get("0,0"); bot.chunks.clear(); bot.chunks.set("0,0", chunk);
  bot.coolChunk({ ...chunk, x: 8 });
  const template = bot.coldChunks.get("8,0");
  for (let i = 1; i < 4356; i++) { bot.coldChunks.set(`${100 + i},0`, { ...template, x: 100 + i }); bot.coldBytes += template.data.length; }
  assert.equal(bot.coldChunks.size, 4356);
  await bot.handle(0x08, positionPacket(128.5, 1, .5));
  assert.equal(bot.coldChunks.size, 4356); assert.equal(bot.chunks.has("8,0"), true);
  assert.equal(bot.onGround, true); assert.equal(sent.at(-1).at(-1), 1);
});
test("a stop during connecting storage awaits never creates a late socket", async () => {
  const { bot } = await fixture();
  let resume;
  bot.note = () => new Promise(resolve => { resume = resolve; });
  let connections = 0;
  globalThis.__physicsTestConnect = () => { connections++; throw Error("unexpected connect"); };
  const pending = bot.run(bot.generation);
  await bot.shutdown();
  resume(); await pending;
  assert.equal(connections, 0); assert.equal(bot.writer, null);
});
test("queued writes cannot reach a socket after it has been replaced", async () => {
  const { bot } = await fixture();
  let release, writes = 0;
  bot.writer = { write() { writes++; return new Promise(resolve => { release = resolve; }); } };
  const first = bot.write(new Uint8Array([1]));
  await new Promise(resolve => setImmediate(resolve));
  const second = bot.write(new Uint8Array([2]));
  const rejected = assert.rejects(second, /replaced/);
  await bot.shutdown(); release(); await first; await rejected;
  assert.equal(writes, 1);
});
test("server velocity applies only to this bot and jump preserves knockback", async () => {
  const { bot } = await fixture();
  const join = new Uint8Array(6); new DataView(join.buffer).setInt32(0, 42);
  await bot.handle(0x01, join);
  const velocity = new Uint8Array(7); velocity[0] = 41;
  const view = new DataView(velocity.buffer); view.setInt16(1, 1200); view.setInt16(3, 2400); view.setInt16(5, -800);
  await bot.handle(0x12, velocity); near(bot.motion.vy, 0);
  velocity[0] = 42; await bot.handle(0x12, velocity);
  near(bot.motion.vx, .15); near(bot.motion.vy, .3); near(bot.motion.vz, -.1);
  await bot.sendTick(); assert.ok(bot.position.y > 1);
});
test("sprint and sneak send entity actions when state changes, including expired input", async () => {
  const { bot, sent } = await fixture();
  bot.entityId = 42;
  await bot.control(input({ forward: true, sprint: true }));
  await bot.sendTick();
  assert.deepEqual([...sent[0]], [4, 0x0b, 42, 3, 0]);
  sent.length = 0;
  bot.controlsAt = Date.now() - 751;
  await bot.sendTick();
  assert.deepEqual([...sent[0]], [4, 0x0b, 42, 4, 0]);
  sent.length = 0;
  await bot.control(input({ sneak: true })); await bot.sendTick();
  assert.deepEqual([...sent[0]], [4, 0x0b, 42, 0, 0]);
});
test("idle player periodically reasserts its full position", async () => {
  const { bot, sent } = await fixture();
  for (let i = 0; i < 20; i++) await bot.sendTick();
  assert.equal(sent[19][1], 0x06);
});
