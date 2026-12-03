import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const protocolBundle = await build({ entryPoints: ["src/bot-protocol.ts"], bundle: true, write: false, platform: "node", format: "esm" });
const { FrameDecoder, encodePlay, stringField } = await import("data:text/javascript;base64," + Buffer.from(protocolBundle.outputFiles[0].text).toString("base64"));
const v = value => { const bytes = []; do { const byte = value & 127; value >>>= 7; bytes.push(byte | (value ? 128 : 0)); } while (value); return Buffer.from(bytes); };
const positionPacket = (x, y, z) => {
  const data = Buffer.alloc(33); data.writeDoubleBE(x, 0); data.writeDoubleBE(y, 8); data.writeDoubleBE(z, 16); return data;
};
function chunkPacket(x, z) {
  const header = Buffer.alloc(11); header.writeInt32BE(x, 0); header.writeInt32BE(z, 4); header[8] = 1; header.writeUInt16BE(1, 9);
  const blocks = Buffer.alloc(8192 + 2048 + 2048 + 256);
  for (let i = 0; i < 256; i++) blocks.writeUInt16LE(16, i * 2);
  return Buffer.concat([header, v(blocks.length), blocks]);
}

test("real workerd DO connects over TCP, decodes compressed terrain and emits grounded movement", { timeout: 30_000 }, async t => {
  const sockets = new Set(), received = [], errors = [];
  const server = createServer(socket => {
    sockets.add(socket); socket.on("close", () => sockets.delete(socket)); socket.on("error", error => errors.push(error));
    const decoder = new FrameDecoder(); let loginPackets = 0, threshold = -1;
    socket.on("data", data => {
      try {
        decoder.push(data); let frame;
        while ((frame = decoder.next(threshold))) {
          received.push(frame);
          if (threshold === -1 && ++loginPackets === 2) {
            const join = Buffer.alloc(10); join.writeInt32BE(42); join[5] = 0;
            const health = Buffer.alloc(9); health.writeFloatBE(20); health[4] = 20;
            const outgoing = [encodePlay(3, v(128), -1), encodePlay(2, Buffer.concat([stringField("00000000-0000-0000-0000-000000000042"), stringField("PhysicsFixture")]), 128), encodePlay(1, join, 128)];
            // Vanilla/Spigot 1.8 can ignore the client's viewDistance=2.
            for (let z = -3; z <= 3; z++) for (let x = -3; x <= 3; x++) outgoing.push(encodePlay(0x21, chunkPacket(x, z), 128));
            outgoing.push(encodePlay(8, positionPacket(.5, 1, .5), 128), encodePlay(6, health, 128), encodePlay(0, v(12345), 128));
            threshold = 128; socket.write(Buffer.concat(outgoing));
          }
        }
      } catch (error) { errors.push(error); socket.destroy(); }
    });
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  const port = server.address().port;
  const worker = await build({
    stdin: { contents: `import { MinecraftBot } from "./src/bot.ts";
      export class FixtureBot extends MinecraftBot {
        async fixtureStart(port) { this.target = { hostname: "127.0.0.1", port }; return this.start("PhysicsFixture"); }
      }
      export default { async fetch(request, env) {
        const bot = env.BOT.getByName("physics-runtime");
        const { action, data } = await request.json();
        return Response.json(await bot[action](data));
      } };`, resolveDir: process.cwd(), loader: "js" },
    bundle: true, write: false, platform: "node", format: "esm", external: ["cloudflare:workers", "cloudflare:sockets"],
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: worker.outputFiles[0].text, compatibilityDate: "2026-10-13", compatibilityFlags: ["nodejs_compat"], durableObjects: { BOT: { className: "FixtureBot", useSQLite: true } }, cf: false }));
  t.after(() => mf.dispose());
  const rpc = async (action, data) => {
    const response = await mf.dispatchFetch("http://fixture.test/", { method: "POST", body: JSON.stringify({ action, data }) });
    const text = await response.text(); assert.equal(response.status, 200, text); return JSON.parse(text);
  };
  async function until(predicate) {
    let state;
    for (let i = 0; i < 100; i++) { state = await rpc("status"); if (predicate(state)) return state; if (state.phase === "error") assert.fail(state.disconnectReason); await delay(30); }
    assert.fail(`Timed out: ${JSON.stringify(state)}`);
  }
  await rpc("fixtureStart", port);
  const joined = await until(state => state.phase === "play" && state.position && state.chunkCount === 25 && state.keepAlives === 1);
  assert.equal(joined.health, 20); assert.equal(joined.position.y, 1);
  assert.equal(joined.cachedChunkCount, 49); assert.ok(joined.coldCacheBytes > 0);
  const world = await rpc("world"); assert.ok(world.voxelCount > 0); assert.equal(world.voxelStates.length, world.voxelCount);
  await rpc("control", { forward: true, jump: true, yaw: 0, pitch: 0 });
  let peak = 1;
  for (let i = 0; i < 12; i++) { await delay(40); const status = await rpc("status"); peak = Math.max(peak, status.position.y); }
  assert.ok(peak > 2.2, `jump peak ${peak}`);
  await rpc("control", { yaw: 0, pitch: 0 });
  const landed = await until(state => state.position.y === 1);
  assert.ok(landed.position.z > .5);
  assert.ok(received.some(frame => frame.id === 0 && Buffer.from(frame.data).equals(v(12345))));
  const moves = received.filter(frame => frame.id === 6 && frame.data.length === 33);
  assert.ok(moves.some(frame => frame.data[32] === 0));
  assert.ok(moves.some(frame => frame.data[32] === 1));
  // Teleport into a chunk sent once outside the client's hot cache. It must
  // be promoted from compressed storage, not wait for a nonexistent resend.
  for (const socket of sockets) socket.write(encodePlay(8, positionPacket(48.5, 1, .5), 128));
  await until(state => state.positionSequence === 2 && state.position.x === 48.5);
  await rpc("control", { forward: true, yaw: 0, pitch: 0, positionSequence: 2 });
  await until(state => state.position.z > .6);
  await rpc("control", { yaw: 0, pitch: 0 });
  const stopped = await rpc("stop"); assert.equal(stopped.phase, "stopped");
  assert.deepEqual(errors, []);
});
