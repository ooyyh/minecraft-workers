import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({ entryPoints: ["src/world.ts"], bundle: true, write: false, format: "esm", platform: "node" });
const { blockState, decodeBlockPosition, decodeChunk, decodeChunkBulk, mergeChunk, setBlock } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));

function section(blockId) {
  const bytes = Buffer.alloc(8192 + 2048 + 2048 + 256);
  for (let i = 0; i < 4096; i++) bytes.writeUInt16LE(blockId << 4, i * 2);
  return bytes;
}

test("1.8.9 single and bulk chunk packets produce correct surface blocks", () => {
  const data = section(2);
  const single = Buffer.alloc(12);
  single.writeInt32BE(14, 0); single.writeInt32BE(18, 4);
  single[8] = 1; single.writeUInt16BE(1, 9); single[11] = 0x80;
  const chunk = decodeChunk(Buffer.concat([single, Buffer.from([0x62]), data]), true);
  assert.equal(chunk.x, 14); assert.equal(chunk.z, 18);
  assert.equal(chunk.heights[0], 15); assert.equal(chunk.blocks[255], 2);

  const metadata = Buffer.alloc(10);
  metadata.writeInt32BE(14, 0); metadata.writeInt32BE(18, 4); metadata.writeUInt16BE(1, 8);
  const bulk = decodeChunkBulk(Buffer.concat([Buffer.from([1, 1]), metadata, data]));
  assert.deepEqual(bulk[0], chunk);
});

function varint(value) {
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(byte | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}

function chunkPacket({ x = 0, z = 0, sections = [0], groundUp = true, skyLight = true, block = (sy) => sy + 1 } = {}) {
  const header = Buffer.alloc(11);
  header.writeInt32BE(x, 0); header.writeInt32BE(z, 4); header[8] = +groundUp;
  header.writeUInt16BE(sections.reduce((mask, sy) => mask | (1 << sy), 0), 9);
  const payload = Buffer.alloc(sections.length * (8192 + 2048 + (skyLight ? 2048 : 0)) + (groundUp ? 256 : 0));
  sections.forEach((sy, index) => {
    for (let i = 0; i < 4096; i++) payload.writeUInt16LE(block(sy, i), index * 8192 + i * 2);
  });
  return Buffer.concat([header, varint(payload.length), payload]);
}

test("non-adjacent sections use contiguous little-endian states before light arrays", () => {
  const chunk = decodeChunk(chunkPacket({ sections: [0, 3], block: (sy) => sy ? 0x1234 : 0x20 }), true);
  assert.equal(chunk.sections.get(0)[4095], 0x20);
  assert.equal(chunk.sections.get(3)[0], 0x1234);
  assert.equal(chunk.heights[255], 63);
  assert.equal(chunk.blocks[255], 0x123);
  const nether = decodeChunk(chunkPacket({ skyLight: false, block: () => 0x571 }), false);
  assert.equal(nether.sections.get(0)[0], 0x571);
});

test("full empty columns unload; zero-section partial updates keep the loaded column", () => {
  assert.equal(decodeChunk(chunkPacket({ sections: [] }), true), null);
  const emptyUnload = chunkPacket({ sections: [] }).subarray(0, 12);
  emptyUnload[11] = 0;
  assert.equal(decodeChunk(emptyUnload, true), null);
  const previous = decodeChunk(chunkPacket({ block: () => 0x10 }), true);
  const partial = decodeChunk(chunkPacket({ sections: [], groundUp: false }), true);
  assert.ok(partial);
  assert.equal(mergeChunk(previous, partial), previous);
  assert.equal(previous.sections.get(0)[0], 0x10);
});

test("partial section updates preserve other sections and full replacement clears old sections", () => {
  const initial = decodeChunk(chunkPacket({ sections: [0, 3], block: () => 0x10 }), true);
  const partial = decodeChunk(chunkPacket({ sections: [3], groundUp: false, block: () => 0 }), true);
  const merged = mergeChunk(initial, partial);
  assert.equal(merged.groundUp, true);
  assert.equal(merged.sections.get(0)[0], 0x10);
  assert.equal(merged.sections.get(3)[0], 0);
  assert.equal(merged.heights[0], 15);
  assert.equal(merged.blocks[0], 1);
  const replacement = decodeChunk(chunkPacket({ sections: [1], block: () => 0x20 }), true);
  assert.equal(mergeChunk(merged, replacement), replacement);
  assert.equal(replacement.sections.has(0), false);
});

test("missing partial sections stay unknown and negative chunk coordinates index correctly", () => {
  const partial = decodeChunk(chunkPacket({ x: -1, z: -2, groundUp: false, block: () => 0x45 }), true);
  const chunks = new Map([["-1,-2", partial]]);
  assert.equal(blockState(chunks, -1, 15, -17), 0x45);
  assert.equal(blockState(chunks, -16, 0, -32), 0x45);
  assert.equal(blockState(chunks, -1, 16, -17), null);
  assert.equal(setBlock(chunks, -1, 16, -17, 0x10), false);
  assert.equal(blockState(chunks, -1, 17, -17), null, "an isolated update must not invent air for an unknown section");
  assert.equal(blockState(chunks, 0, 0, 0), null);
  assert.equal(blockState(chunks, -1, -1, -17), 0);
  assert.equal(blockState(chunks, -1, 256, -17), 0);
  assert.equal(blockState(chunks, -0.5, 0, -17), null);
  assert.equal(blockState(chunks, NaN, 0, -17), null);
});

test("block edits update height summaries and retain block metadata", () => {
  const chunk = decodeChunk(chunkPacket({ x: -1, z: -2, block: () => 0x20 }), true);
  const chunks = new Map([["-1,-2", chunk]]);
  assert.equal(setBlock(chunks, -1, 15, -17, 0), true);
  assert.equal(chunk.heights[255], 14);
  assert.equal(chunk.blocks[255], 2);
  assert.equal(setBlock(chunks, -1, 40, -17, 0x53), true);
  assert.equal(chunk.heights[255], 40);
  assert.equal(chunk.blocks[255], 5);
  assert.equal(blockState(chunks, -1, 40, -17), 0x53);
  assert.equal(setBlock(chunks, -1, 40, -17, 0x53), false);
  assert.equal(setBlock(chunks, -1, 40, -17, 0), true);
  assert.equal(chunk.heights[255], 14);
  for (const [x, y, z, state] of [[-1, 256, -17, 1], [-1, 0.5, -17, 1], [-1, 0, -17, -1], [-1, 0, -17, 65536]]) {
    assert.equal(setBlock(chunks, x, y, z, state), false);
  }
});

test("packed 1.8 positions preserve signed X/Y/Z and typed-array offsets", () => {
  for (const [x, y, z] of [[-1, -1, -1], [-33554432, -2048, 33554431], [11, 255, -47]]) {
    const bytes = Buffer.alloc(12);
    const packed = (BigInt.asUintN(26, BigInt(x)) << 38n) | (BigInt.asUintN(12, BigInt(y)) << 26n) | BigInt.asUintN(26, BigInt(z));
    bytes.writeBigUInt64BE(packed, 2);
    assert.deepEqual(decodeBlockPosition(bytes.subarray(2, 10)), { x, y, z });
  }
  assert.throws(() => decodeBlockPosition(Buffer.alloc(7)), /incomplete/);
});

test("chunk lengths include biomes and reject trailing or truncated data", () => {
  const packet = chunkPacket({ block: () => 0x10 });
  assert.throws(() => decodeChunk(packet.subarray(0, -1), true), /payload/);
  assert.throws(() => decodeChunk(Buffer.concat([packet, Buffer.from([0])]), true), /payload/);
  const partialWithoutBiomes = chunkPacket({ groundUp: false, block: () => 0x10 });
  partialWithoutBiomes[8] = 1;
  assert.throws(() => decodeChunk(partialWithoutBiomes, true), /sections/);
  assert.throws(() => decodeChunk(packet, false), /sections/);
  const header = Buffer.alloc(11);
  assert.throws(() => decodeChunk(Buffer.concat([header, Buffer.from([255, 255, 255, 255, 15])]), true), /payload/);
});

test("bulk selection skips decoding distant chunks while validating the complete wire payload", () => {
  const meta = Buffer.alloc(20);
  meta.writeInt32BE(-3, 0); meta.writeInt32BE(4, 4); meta.writeUInt16BE(1, 8);
  meta.writeInt32BE(9, 10); meta.writeInt32BE(-8, 14); meta.writeUInt16BE(1, 18);
  const bulk = Buffer.concat([Buffer.from([1, 2]), meta, section(2), section(5)]);
  const result = decodeChunkBulk(bulk, (x, z) => x === 9 && z === -8);
  assert.equal(result.length, 1);
  assert.equal(result[0].blocks[0], 5);
  assert.throws(() => decodeChunkBulk(bulk.subarray(0, -1), () => false), /incomplete/);
  assert.throws(() => decodeChunkBulk(Buffer.concat([bulk, Buffer.from([0])])), /trailing/);
  assert.throws(() => decodeChunkBulk(Buffer.from([1, 255, 255, 255, 255, 15])), /metadata/);
});
