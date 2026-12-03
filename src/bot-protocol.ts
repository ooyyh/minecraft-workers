import { deflateSync, inflateSync } from "node:zlib";
import { concat, packet, varInt } from "./protocol";

const MAX_FRAME = 4 * 1024 * 1024;
// TCP reads can contain the end of one frame and another entire frame.
const MAX_BUFFER = 2 * (MAX_FRAME + 5);
export function readVar(buf: Uint8Array, offset = 0): { value: number; next: number } | undefined {
  if (!Number.isInteger(offset) || offset < 0) throw Error("Invalid VarInt offset");
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buf.length) return undefined;
    const byte = buf[offset + i];
    if (i === 4 && (byte & 0xf0)) throw Error("Invalid VarInt");
    value |= (byte & 127) << (i * 7);
    if (!(byte & 128)) return { value: value >>> 0, next: offset + i + 1 };
  }
  throw Error("Invalid VarInt length");
}
export function stringField(value: string): Uint8Array {
  const bytes = new TextEncoder().encode(value);
  return concat(varInt(bytes.length), bytes);
}
export function decodeString(buf: Uint8Array, offset = 0): { value: string; next: number } {
  const head = readVar(buf, offset);
  if (!head || head.value > 32767 * 4 || head.next + head.value > buf.length) throw Error("Invalid string field");
  const value = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(head.next, head.next + head.value));
  if (value.length > 32767) throw Error("String exceeds character limit");
  return { value, next: head.next + head.value };
}
export function loginHandshake(host: string, port: number, username: string) {
  const login = packet(concat(varInt(0), stringField(username)));
  const address = stringField(host);
  const hello = packet(concat(varInt(0), varInt(47), address, Uint8Array.of(port >>> 8, port & 255), varInt(2)));
  return concat(hello, login);
}
export function encodePlay(id: number, data: Uint8Array, threshold: number): Uint8Array {
  const body = concat(varInt(id), data);
  if (threshold < 0) return packet(body);
  if (body.length < threshold) return packet(concat(varInt(0), body));
  return packet(concat(varInt(body.length), deflateSync(body)));
}
export class FrameDecoder {
  private buffered: Uint8Array = new Uint8Array(0);
  private start = 0;
  private end = 0;
  push(chunk: Uint8Array): void {
    if (!chunk.length) return;
    const pending = this.end - this.start;
    if (pending + chunk.length > MAX_BUFFER) throw Error("Frame buffer limit reached");
    if (this.end + chunk.length > this.buffered.length) {
      if (pending + chunk.length <= this.buffered.length) {
        this.buffered.copyWithin(0, this.start, this.end);
      } else {
        const capacity = Math.min(MAX_BUFFER, Math.max(4096, this.buffered.length * 2, pending + chunk.length));
        const grown = new Uint8Array(capacity);
        grown.set(this.buffered.subarray(this.start, this.end));
        this.buffered = grown;
      }
      this.start = 0;
      this.end = pending;
    }
    this.buffered.set(chunk, this.end);
    this.end += chunk.length;
  }
  next(threshold: number): { id: number; data: Uint8Array } | undefined {
      const available = this.buffered.subarray(this.start, this.end);
      const length = readVar(available);
      if (!length) return undefined;
      if (!length.value || length.value > MAX_FRAME) throw Error("Invalid frame size");
      if (available.length < length.next + length.value) return undefined;
      let body: Uint8Array = available.subarray(length.next, length.next + length.value);
      this.start += length.next + length.value;
      if (threshold >= 0) {
        const rawLength = readVar(body);
        if (!rawLength) throw Error("Missing compression header");
        const compressed = body.subarray(rawLength.next);
        if (rawLength.value) {
          if (rawLength.value > MAX_FRAME || rawLength.value < threshold) throw Error("Invalid decompressed size");
          const inflated = inflateSync(compressed, { maxOutputLength: rawLength.value });
          if (inflated.length !== rawLength.value) throw Error("Decompressed length mismatch");
          body = inflated;
        } else {
          if (compressed.length >= threshold) throw Error("Uncompressed packet above threshold");
          body = compressed;
        }
      }
      const id = readVar(body);
      if (!id) throw Error("Missing packet ID");
      if (id.value > 0x7fffffff) throw Error("Invalid packet ID");
      // Copy only the returned payload, never the whole undecoded TCP remainder.
      const data = Uint8Array.from(body.subarray(id.next));
      if (this.start === this.end) {
        this.start = this.end = 0;
        // Do not keep a multi-megabyte bulk-chunk buffer alive while the bot is idle.
        if (this.buffered.length > 256 * 1024) this.buffered = new Uint8Array(0);
      }
      return { id: id.value, data };
  }
}
