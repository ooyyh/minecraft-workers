import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { deflateSync, inflateSync } from "node:zlib";

const bundle = await build({
  entryPoints: ["src/bot-protocol.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const { FrameDecoder, decodeString, encodePlay, loginHandshake, readVar, stringField } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64")
);
function bodyOf(frame) {
  const length = readVar(frame);
  return frame.subarray(length.next, length.next + length.value);
}

test("offline login sends 1.8.9 handshake and username", () => {
  const wire = loginHandshake("play.simpfun.cn", 32101, "CodexBot");
  const first = readVar(wire);
  assert.equal(Buffer.from(wire.subarray(first.next, first.next + first.value)).toString("hex"),
    "002f0f706c61792e73696d7066756e2e636e7d6502");
  assert.equal(Buffer.from(wire.subarray(first.next + first.value)).toString("hex"),
    "0a0008436f646578426f74");
});

function varint(value) {
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(byte | (value ? 128 : 0)); } while (value);
  return Buffer.from(bytes);
}
function frame(body) { return Buffer.concat([varint(body.length), body]); }
function decode(wire, threshold) {
  const decoder = new FrameDecoder(); decoder.push(wire); return decoder.next(threshold);
}

test("bytewise fragmentation and coalesced packets decode without sharing mutable buffers", () => {
  const first = encodePlay(0x20, Uint8Array.from({ length: 300 }, (_, i) => i), -1);
  const second = encodePlay(1, Uint8Array.of(40, 41), -1);
  const decoder = new FrameDecoder();
  for (const byte of first.subarray(0, -1)) {
    decoder.push(Uint8Array.of(byte));
    assert.equal(decoder.next(-1), undefined);
  }
  decoder.push(Buffer.concat([first.subarray(-1), second]));
  const a = decoder.next(-1), b = decoder.next(-1);
  assert.equal(a.id, 0x20);
  assert.deepEqual(a.data, Uint8Array.from({ length: 300 }, (_, i) => i));
  assert.deepEqual(Array.from(b.data), [40, 41]);
  assert.equal(decoder.next(-1), undefined);
  decoder.push(encodePlay(7, new Uint8Array(1024).fill(250), -1));
  decoder.next(-1);
  assert.deepEqual(Array.from(b.data), [40, 41], "previous packets must not alias reused input storage");
});

test("a TCP read can complete one large frame and contain another large frame", () => {
  const payload = new Uint8Array(2300 * 1024).fill(17);
  const first = encodePlay(1, payload, -1), second = encodePlay(2, payload, -1);
  const decoder = new FrameDecoder();
  decoder.push(first.subarray(0, 100));
  assert.equal(decoder.next(-1), undefined);
  decoder.push(Buffer.concat([first.subarray(100), second]));
  assert.equal(decoder.next(-1).data.length, payload.length);
  assert.equal(decoder.next(-1).id, 2);
  assert.equal(decoder.next(-1), undefined);
});

test("many coalesced keepalive frames preserve order", () => {
  const wire = Buffer.concat(Array.from({ length: 2000 }, (_, i) => encodePlay(0, Uint8Array.of(i & 255), -1)));
  const decoder = new FrameDecoder(); decoder.push(wire);
  for (let i = 0; i < 2000; i++) assert.equal(decoder.next(-1).data[0], i & 255);
  assert.equal(decoder.next(-1), undefined);
});

test("compression thresholds including zero round-trip and enforce announced lengths", () => {
  for (const threshold of [0, 1, 256]) {
    const value = decode(encodePlay(5, Uint8Array.of(1, 2, 3), threshold), threshold);
    assert.equal(value.id, 5);
    assert.deepEqual(Array.from(value.data), [1, 2, 3]);
  }
  assert.throws(() => decode(frame(Buffer.from([0, 1])), 0), /threshold/);
  assert.throws(() => decode(frame(Buffer.from([0, 1, 2, 3])), 3), /threshold/);
  assert.throws(() => decode(frame(Buffer.concat([varint(3), deflateSync(Buffer.from([1, 2, 3]))])), 4), /decompressed size/);
  assert.throws(() => decode(frame(Buffer.concat([varint(4), deflateSync(Buffer.from([1, 2, 3]))])), 1), /length mismatch/);
  assert.throws(() => decode(frame(Buffer.concat([varint(2), deflateSync(Buffer.from([1, 2, 3]))])), 1));
  assert.throws(() => decode(frame(Buffer.concat([varint(10), Buffer.from([1, 2, 3])])), 1));
});

test("declared and buffered sizes are bounded before allocation or decompression", () => {
  assert.throws(() => decode(Buffer.from([0]), -1), /frame size/);
  assert.throws(() => decode(varint(4 * 1024 * 1024 + 1), -1), /frame size/);
  assert.throws(() => decode(frame(Buffer.concat([varint(4 * 1024 * 1024 + 1), Buffer.from([0])])), 1), /decompressed size/);
  const decoder = new FrameDecoder();
  assert.throws(() => decoder.push(new Uint8Array(9 * 1024 * 1024)), /buffer limit/);
  assert.throws(() => decode(frame(Buffer.from([0x80])), -1), /packet ID/);
  assert.throws(() => decode(frame(varint(0xffffffff)), -1), /packet ID/);
});

test("VarInts distinguish incomplete input from malformed values and invalid offsets", () => {
  assert.equal(readVar(Uint8Array.of(0x80)), undefined);
  assert.deepEqual(readVar(Uint8Array.of(255, 255, 255, 255, 15)), { value: 0xffffffff, next: 5 });
  assert.throws(() => readVar(Uint8Array.of(255, 255, 255, 255, 31)), /VarInt/);
  assert.throws(() => readVar(Uint8Array.of(128, 128, 128, 128, 128)), /VarInt/);
  assert.throws(() => readVar(Uint8Array.of(1), -1), /offset/);
  assert.throws(() => readVar(Uint8Array.of(1), 0.5), /offset/);
});

test("Minecraft string lengths count decoded characters and reject invalid UTF-8", () => {
  const value = "世界".repeat(10000);
  const encoded = stringField(value);
  assert.equal(decodeString(encoded).value, value, "valid multibyte text can exceed 32767 UTF-8 bytes");
  assert.throws(() => decodeString(stringField("x".repeat(32768))), /character limit/);
  assert.throws(() => decodeString(Uint8Array.of(2, 0xc3, 0x28)), /encoded data|encoding/i);
  assert.throws(() => decodeString(Uint8Array.of(3, 1)), /string field/);
  assert.throws(() => decodeString(varint(32767 * 4 + 1)), /string field/);
});

test("decoder handles a compression switch within one TCP chunk", () => {
  const decoder = new FrameDecoder();
  const compression = Uint8Array.of(3, 3, 0x80, 2);
  const success = encodePlay(2, Uint8Array.of(0), 256);
  const chunk = Buffer.concat([compression, success]);
  decoder.push(chunk.subarray(0, 2));
  assert.equal(decoder.next(-1), undefined);
  decoder.push(chunk.subarray(2));
  const first = decoder.next(-1);
  assert.equal(first.id, 3);
  assert.deepEqual(Array.from(first.data), [0x80, 2]);
  const second = decoder.next(256);
  assert.equal(second.id, 2);
  assert.deepEqual(Array.from(second.data), [0]);
  assert.equal(decoder.next(256), undefined);
});

test("outgoing frames compress at threshold, and keepalive payload survives", () => {
  const keepAlive = Uint8Array.of(0x80, 0x01);
  const frame = encodePlay(0, keepAlive, 256);
  assert.deepEqual(Array.from(bodyOf(frame)), [0, 0, 0x80, 1]);
  const large = encodePlay(1, new Uint8Array(300), 256);
  const body = bodyOf(large);
  const length = readVar(body);
  assert.equal(length.value, 301);
  assert.equal(inflateSync(body.subarray(length.next)).length, 301);
});
