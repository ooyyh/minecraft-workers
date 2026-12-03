import { readVar } from "./bot-protocol";

export type TerrainChunk = {
  x: number;
  z: number;
  sections: Map<number, Uint16Array>;
  groundUp: boolean;
  // Kept as a compact 256-column summary for the admin API and fallback view.
  heights: number[];
  blocks: number[];
};

export function decodeBlockPosition(data: Uint8Array): { x: number; y: number; z: number } {
  if (data.length < 8) throw Error("Block position is incomplete");
  const packed = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(0);
  const signed26 = (value: number) => value >= 1 << 25 ? value - (1 << 26) : value;
  const y = Number((packed >> 26n) & 0xfffn);
  return { x: signed26(Number((packed >> 38n) & 0x3ffffffn)), y: y >= 2048 ? y - 4096 : y, z: signed26(Number(packed & 0x3ffffffn)) };
}

function popcount(mask: number) { let count = 0; for (; mask; mask &= mask - 1) count++; return count; }

function terrain(x: number, z: number, mask: number, bytes: Uint8Array, skyLight: boolean, groundUp = true): TerrainChunk {
  const count = popcount(mask);
  const expected = count * (8192 + 2048 + (skyLight ? 2048 : 0)) + (groundUp ? 256 : 0);
  if (bytes.length !== expected) throw Error("Chunk data size does not match its sections");
  const sections = new Map<number, Uint16Array>();
  let offset = 0;
  for (let section = 0; section < 16; section++) if (mask & (1 << section)) {
    const states = new Uint16Array(4096);
    for (let i = 0; i < states.length; i++) states[i] = bytes[offset + i * 2] | (bytes[offset + i * 2 + 1] << 8);
    sections.set(section, states);
    offset += 8192;
  }
  const chunk = { x, z, sections, groundUp, heights: Array<number>(256).fill(-1), blocks: Array<number>(256).fill(0) };
  for (let column = 0; column < 256; column++) refreshColumn(chunk, column);
  return chunk;
}

function refreshColumn(chunk: TerrainChunk, column: number): void {
  chunk.heights[column] = -1;
  chunk.blocks[column] = 0;
  for (let section = 15; section >= 0; section--) {
    const states = chunk.sections.get(section);
    if (!states) continue;
    for (let y = 15; y >= 0; y--) {
      const block = states[(y << 8) | column] >> 4;
      if (block) { chunk.heights[column] = (section << 4) | y; chunk.blocks[column] = block; return; }
    }
  }
}

/** Section updates replace only their selected sections; full chunks replace the column. */
export function mergeChunk(previous: TerrainChunk | undefined, incoming: TerrainChunk): TerrainChunk {
  if (!previous || incoming.groundUp) return incoming;
  if (previous.x !== incoming.x || previous.z !== incoming.z) throw Error("Cannot merge different chunk coordinates");
  for (const [y, states] of incoming.sections) previous.sections.set(y, states);
  for (let column = 0; column < 256; column++) refreshColumn(previous, column);
  return previous;
}

export function decodeChunk(data: Uint8Array, skyLight: boolean): TerrainChunk | null {
  if (data.length < 12) throw Error("Chunk header is incomplete");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const x = view.getInt32(0), z = view.getInt32(4), groundUp = data[8] !== 0, mask = view.getUint16(9), size = readVar(data, 11);
  if (!size || size.next + size.value !== data.length) throw Error("Chunk payload size is invalid");
  // Protocol 47 uses a full-column update with no sections to unload a chunk.
  if (groundUp && !mask) {
    if (size.value !== 0 && size.value !== 256) throw Error("Invalid chunk unload payload");
    return null;
  }
  return terrain(x, z, mask, data.subarray(size.next, size.next + size.value), skyLight, groundUp);
}

export function decodeChunkBulk(data: Uint8Array, include: (x: number, z: number) => boolean = () => true): TerrainChunk[] {
  if (!data.length) throw Error("Bulk chunk header is incomplete");
  const skyLight = data[0] !== 0, count = readVar(data, 1);
  if (!count || count.value > 256 || count.next + count.value * 10 > data.length) throw Error("Bulk chunk metadata is invalid");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength), metadata: { x: number; z: number; mask: number }[] = [];
  let offset = count.next;
  for (let i = 0; i < count.value; i++, offset += 10) metadata.push({ x: view.getInt32(offset), z: view.getInt32(offset + 4), mask: view.getUint16(offset + 8) });
  const chunks: TerrainChunk[] = [];
  for (const item of metadata) {
    const size = popcount(item.mask) * (8192 + 2048 + (skyLight ? 2048 : 0)) + 256;
    if (offset + size > data.length) throw Error("Bulk chunk payload is incomplete");
    if (include(item.x, item.z)) chunks.push(terrain(item.x, item.z, item.mask, data.subarray(offset, offset + size), skyLight));
    offset += size;
  }
  if (offset !== data.length) throw Error("Unexpected trailing bulk chunk data");
  return chunks;
}

export function blockState(chunks: Map<string, TerrainChunk>, x: number, y: number, z: number): number | null {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return null;
  if (y < 0 || y >= 256) return 0;
  const chunk = chunks.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
  if (!chunk) return null;
  return chunk.sections.get(Math.floor(y / 16))?.[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)] ?? (chunk.groundUp ? 0 : null);
}

export function setBlock(chunks: Map<string, TerrainChunk>, x: number, y: number, z: number, state: number): boolean {
  if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || !Number.isInteger(state) || state < 0 || state > 0xffff) return false;
  const chunk = chunks.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
  if (!chunk || y < 0 || y >= 256) return false;
  const sy = y >> 4;
  let section = chunk.sections.get(sy);
  // One block update cannot establish that an otherwise unknown section is all air.
  if (!section && !chunk.groundUp) return false;
  if (!section) { if (!state) return false; section = new Uint16Array(4096); chunk.sections.set(sy, section); }
  const index = ((y & 15) << 8) | ((z & 15) << 4) | (x & 15);
  if (section[index] === state) return false;
  section[index] = state;
  refreshColumn(chunk, ((z & 15) << 4) | (x & 15));
  return true;
}
