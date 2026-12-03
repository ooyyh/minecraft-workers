import { DurableObject } from "cloudflare:workers";
import { connect } from "cloudflare:sockets";
import { deflateSync, inflateSync } from "node:zlib";
import { concat, varInt } from "./protocol";
import { DEFAULT_TARGET, serverTarget, type ServerTarget } from "./target";
import { decodeString, encodePlay, FrameDecoder, loginHandshake, readVar, stringField } from "./bot-protocol";
import { blockState, decodeBlockPosition, decodeChunk, decodeChunkBulk, mergeChunk, setBlock, type TerrainChunk } from "./world";
import { stepMotion, supportStatus, occludesVoxel, type MotionState } from "./bot-physics";

type Entry = { at: string; kind: string; text: string };
type BotState = {
  desired: boolean;
  username: string;
  phase: "stopped" | "connecting" | "login" | "play" | "disconnected" | "error";
  since: string | null;
  lastPacket: string | null;
  keepAlives: number;
  packets: number;
  disconnectReason: string | null;
  position: { x: number; y: number; z: number; yaw: number; pitch: number } | null;
  logs: Entry[];
  health?: number | null;
  food?: number | null;
};
type ControlInput = {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  sprint: boolean;
  sneak: boolean;
  yaw: number;
  pitch: number;
};
const INITIAL: BotState = {
  desired: false, username: "CodexBot", phase: "stopped", since: null,
  lastPacket: null, keepAlives: 0, packets: 0, disconnectReason: null, position: null, logs: [],
};

export class MinecraftBot extends DurableObject<Env> {
  private socket: ReturnType<typeof connect> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private loop: Promise<void> | null = null;
  private state: BotState = structuredClone(INITIAL);
  private threshold = -1;
  private mode: "login" | "play" = "login";
  private generation = 0;
  private sendQueue: Promise<void> = Promise.resolve();
  private position = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
  private chunks = new Map<string, TerrainChunk>();
  private coldChunks = new Map<string, { x: number; z: number; data: Uint8Array }>();
  private coldBytes = 0;
  private hotCenter = "";
  private skyLight = true;
  private spawn: { x: number; y: number; z: number } | null = null;
  private chunksSeen = 0;
  private nearbySeen = 0;
  private controls: ControlInput = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, yaw: 0, pitch: 0 };
  private jumpQueued = false;
  private controlsAt = 0;
  private controlTimer: ReturnType<typeof setInterval> | null = null;
  private tickInFlight = false;
  private respawnRequested = false;
  private positionReady = false;
  private onGround = false;
  private physicsReady = false;
  private motion: MotionState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, onGround: false, jumpCooldown: 0 };
  private dead = false;
  private entityId: number | null = null;
  private sentSprint = false;
  private sentSneak = false;
  private movementTicks = 0;
  private positionSequence = 0;
  private positionSequenceLimit = 0;
  private chunkRevision = 0;
  private worldCache: { key: string; chunks: unknown[]; voxels: number[]; voxelStates: number[] } | null = null;
  private target: ServerTarget = { ...DEFAULT_TARGET };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.state = await ctx.storage.get<BotState>("bot") ?? structuredClone(INITIAL);
      this.target = await ctx.storage.get<ServerTarget>("target") ?? { ...DEFAULT_TARGET };
      await this.reservePositionSequences();
      if (this.state.desired && this.state.phase === "play") this.state.phase = "disconnected";
      if (this.state.desired) await ctx.storage.setAlarm(Date.now() + 1000);
    });
  }

  private async reservePositionSequences() {
    // Persist a high water mark before using an interval. An evicted object's
    // replacement starts beyond every sequence its predecessor could send,
    // including corrections that never reached the last state checkpoint.
    const saved = await this.ctx.storage.get<number>("positionSequenceHighWater");
    if (saved !== undefined && (!Number.isSafeInteger(saved) || saved < 0)) throw Error("Invalid position sequence storage");
    const base = Math.max(saved ?? 0, this.positionSequence);
    const limit = base + 1_000_000;
    if (!Number.isSafeInteger(limit)) throw Error("Position sequence exhausted");
    await this.ctx.storage.put("positionSequenceHighWater", limit);
    this.positionSequence = base;
    this.positionSequenceLimit = limit;
  }

  private async save() {
    await this.ctx.storage.put("bot", this.state);
  }
  private async note(kind: string, text: string) {
    this.state.logs.push({ at: new Date().toISOString(), kind, text: text.slice(0, 500) });
    if (this.state.logs.length > 80) this.state.logs = this.state.logs.slice(-80);
    await this.save();
  }
  async status() {
    return { ...this.state, position: this.state.position ?? null, positionSequence: this.positionSequence, chunkCount: this.chunks.size, cachedChunkCount: this.chunks.size + this.coldChunks.size, coldCacheBytes: this.coldBytes, chunksSeen: this.chunksSeen, nearbySeen: this.nearbySeen, connected: this.socket !== null && this.state.phase === "play", target: { ...this.target } };
  }
  async config() { return { target: { ...this.target } }; }
  async setConfig(input: Record<string, unknown>) {
    const target = serverTarget(input);
    const changed = target.hostname !== this.target.hostname || target.port !== this.target.port;
    await this.ctx.storage.put("target", target);
    this.target = target;
    if (changed) {
      await this.shutdown();
      this.state.position = null;
      this.chunks.clear();
      this.clearColdChunks();
      this.chunkRevision++;
      this.state.disconnectReason = null;
      this.state.since = null;
      this.state.phase = this.state.desired ? "connecting" : "stopped";
      await this.note("system", `服务器已更新为 ${target.hostname}:${target.port}`);
      if (this.state.desired && !this.loop) {
        await this.ctx.storage.setAlarm(Date.now() + 1000);
        this.launch();
      }
    }
    return { target: { ...this.target }, changed, reconnecting: changed && this.state.desired };
  }
  async world() {
    const position = this.state.position ?? null;
    const centerX = Math.floor((position?.x ?? 0) / 16);
    const centerZ = Math.floor((position?.z ?? 0) / 16);
    const key = `${this.chunkRevision}:${Math.floor(position?.x ?? 0)}:${Math.floor(position?.y ?? 80)}:${Math.floor(position?.z ?? 0)}`;
    if (this.worldCache?.key === key) return this.worldSnapshot(position, this.worldCache.chunks, this.worldCache.voxels, this.worldCache.voxelStates);
    const nearby = [...this.chunks.values()].filter(chunk => Math.abs(chunk.x - centerX) <= 1 && Math.abs(chunk.z - centerZ) <= 1);
    const chunks = nearby
      .map(chunk => {
        const heights: number[] = [], blocks: number[] = [];
        for (let z = 0; z < 16; z += 2) for (let x = 0; x < 16; x += 2) {
          const index = z * 16 + x;
          heights.push(chunk.heights[index]); blocks.push(chunk.blocks[index]);
        }
        return { x: chunk.x, z: chunk.z, step: 2, heights, blocks };
      });
    // Keep the authoritative world in compact section arrays on the DO, but
    // only send exposed blocks in a small bubble to the browser. Four numbers
    // per voxel are cheaper than serialising full chunk objects and allow the
    // client to draw walls, trees and overhangs instead of a radar heightmap.
    const voxels: number[] = [];
    const voxelStates: number[] = [];
    const px = Math.floor(position?.x ?? centerX * 16 + 8), py = Math.floor(position?.y ?? 80), pz = Math.floor(position?.z ?? centerZ * 16 + 8);
    const minY = Math.max(0, Math.floor(py) - 18), maxY = Math.min(255, Math.floor(py) + 22);
    const radius = 26, radiusSq = radius * radius;
    terrain: for (const chunk of nearby) {
      const minX = Math.max(chunk.x * 16, Math.floor(px - radius));
      const maxX = Math.min(chunk.x * 16 + 15, Math.floor(px + radius));
      const minZ = Math.max(chunk.z * 16, Math.floor(pz - radius));
      const maxZ = Math.min(chunk.z * 16 + 15, Math.floor(pz + radius));
      for (let y = minY; y <= maxY; y++) for (let z = minZ; z <= maxZ; z++) for (let x = minX; x <= maxX; x++) {
        const dx = x + .5 - px, dz = z + .5 - pz;
        if (dx * dx + dz * dz > radiusSq) continue;
        const state = blockState(this.chunks, x, y, z);
        const id = state === null ? 0 : state >> 4;
        if (!id) continue;
        const exposed = !occludesVoxel(state!) || [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([ox, oy, oz]) => {
          const neighbour = blockState(this.chunks, x + ox, y + oy, z + oz);
          return neighbour === null || !occludesVoxel(neighbour);
        });
        if (!exposed) continue;
        voxels.push(x, y, z, id);
        voxelStates.push(state!);
        if (voxels.length >= 48_000) break terrain;
      }
      if (voxels.length >= 48_000) break;
    }
    this.worldCache = { key, chunks, voxels, voxelStates };
    return this.worldSnapshot(position, chunks, voxels, voxelStates);
  }
  private worldSnapshot(position: BotState["position"], chunks: unknown[], voxels: number[], voxelStates: number[]) {
    const centerX = Math.floor((position?.x ?? 0) / 16), centerZ = Math.floor((position?.z ?? 0) / 16);
    return { position, positionSequence: this.positionSequence, chunks, voxels, voxelStates, voxelCount: voxels.length / 4, nearest: [...this.chunks.values()].map(chunk => ({ x: chunk.x, z: chunk.z })).sort((a,b) => Math.abs(a.x-centerX)+Math.abs(a.z-centerZ)-Math.abs(b.x-centerX)-Math.abs(b.z-centerZ)).slice(0, 6), chunkCount: this.chunks.size, phase: this.state.phase, connected: this.socket !== null && this.state.phase === "play" };
  }
  async start(username = "CodexBot") {
    if (!/^[a-zA-Z0-9_]{3,16}$/.test(username)) throw Error("用户名需为 3–16 位英文字母、数字或下划线");
    if (this.state.desired && this.state.username === username && this.loop) return this.status();
    if (this.state.username !== username && this.loop) await this.shutdown();
    this.state.username = username;
    this.state.desired = true;
    this.state.disconnectReason = null;
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
    if (!this.loop) this.launch();
    return this.status();
  }
  async stop() {
    this.state.desired = false;
    this.state.phase = "stopped";
    this.state.since = null;
    await this.note("system", "已手动停止");
    await this.ctx.storage.deleteAlarm();
    await this.shutdown();
    return this.status();
  }
  async chat(message: string) {
    if (typeof message !== "string" || !message.trim() || new TextEncoder().encode(message).length > 100) {
      throw Error("聊天消息需要 1–100 字节");
    }
    if (this.state.phase !== "play" || !this.writer) throw Error("机器人尚未进入游戏");
    await this.sendPlay(0x01, stringField(message));
    await this.note("sent", message);
    return { sent: true };
  }
  async control(input: Partial<ControlInput> & { positionSequence?: number }) {
    if (!this.positionReady) throw Error("Waiting for server position");
    if (this.state.phase !== "play" || !this.writer) throw Error("机器人尚未进入游戏");
    if (Number.isInteger(input.positionSequence) && input.positionSequence !== this.positionSequence) return this.status();
    const next: ControlInput = {
      forward: Boolean(input.forward), back: Boolean(input.back), left: Boolean(input.left), right: Boolean(input.right),
      jump: Boolean(input.jump), sprint: Boolean(input.sprint), sneak: Boolean(input.sneak),
      yaw: Number(input.yaw), pitch: Number(input.pitch),
    };
    if (![next.yaw, next.pitch].every(Number.isFinite)) throw Error("视角参数无效");
    next.yaw = ((next.yaw % 360) + 540) % 360 - 180;
    next.pitch = Math.max(-90, Math.min(90, next.pitch));
    if (next.jump && !this.controls.jump) this.jumpQueued = true;
    this.controls = next;
    this.controlsAt = Date.now();
    // The 50 ms loop owns packet emission. HTTP requests only replace the
    // current input state, so overlapping browser requests cannot race the
    // local position prediction or flood the server with duplicate moves.
    return this.status();
  }
  async alarm() {
    if (!this.state.desired) return;
    if (!this.loop) this.launch();
    await this.ctx.storage.setAlarm(Date.now() + 60_000);
  }
  private launch() {
    const generation = ++this.generation;
    const pending = this.run(generation).catch(async error => {
      if (generation !== this.generation) return;
      this.state.phase = "error";
      this.state.disconnectReason = error instanceof Error ? error.message : String(error);
      await this.note("error", this.state.disconnectReason);
    }).finally(async () => {
      if (this.loop !== pending || generation !== this.generation) return;
      this.stopControlLoop();
      this.loop = null;
      this.socket = null;
      this.reader = null;
      this.writer = null;
      this.clearControls();
      this.positionReady = false;
      if (this.state.desired) {
        if (this.state.phase !== "error") this.state.phase = "disconnected";
        await this.save();
        await this.ctx.storage.setAlarm(Date.now() + 10_000);
      }
    });
    this.loop = pending;
    // The TCP socket keeps the object alive while connected; the alarm recovers after eviction.
    void pending.catch(error => console.error("bot loop failed", error));
  }
  private async run(generation: number) {
    this.mode = "login";
    this.threshold = -1;
    this.position = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    this.state.position = null;
    this.chunks.clear();
    this.clearColdChunks();
    this.chunkRevision++;
    this.chunksSeen = 0;
    this.nearbySeen = 0;
    this.skyLight = true;
    this.spawn = null;
    this.respawnRequested = false;
    this.positionReady = false;
    this.resetMotion();
    this.dead = false;
    this.entityId = null;
    this.sentSprint = this.sentSneak = false;
    this.state.health = null;
    this.state.food = null;
    this.sendQueue = Promise.resolve();
    this.state.phase = "connecting";
    await this.note("system", `正在连接 ${this.target.hostname}:${this.target.port}`);
    if (!this.state.desired || generation !== this.generation) return;
    const socket = connect(this.target);
    this.socket = socket;
    void socket.closed.catch(() => undefined);
    const reader = socket.readable.getReader(), writer = socket.writable.getWriter();
    this.reader = reader;
    this.writer = writer;
    try {
      await socket.opened;
      if (!this.state.desired || generation !== this.generation) return;
      this.state.phase = "login";
      await this.note("system", `登录用户名: ${this.state.username}`);
      if (!this.state.desired || generation !== this.generation) return;
      await this.write(loginHandshake(this.target.hostname, this.target.port, this.state.username));
      const decoder = new FrameDecoder();
      let lastSave = Date.now();
      while (this.state.desired && generation === this.generation) {
        const read = await reader.read();
        if (!this.state.desired || generation !== this.generation) return;
        if (read.done) throw Error("服务器断开连接");
        decoder.push(read.value);
        let frame: ReturnType<FrameDecoder["next"]>;
        while ((frame = decoder.next(this.threshold))) {
          await this.handle(frame.id, frame.data);
          if (!this.state.desired || generation !== this.generation) return;
          this.state.packets++;
          this.state.lastPacket = new Date().toISOString();
        }
        if (Date.now() - lastSave > 3000) { await this.save(); lastSave = Date.now(); }
      }
    } finally {
      await socket.close().catch(() => undefined);
      reader.releaseLock();
      writer.releaseLock();
    }
  }
  private async handle(id: number, data: Uint8Array) {
    const generation = this.generation;
    if (this.mode === "login") {
      if (id === 0x00) {
        const reason = decodeString(data).value;
        throw Error(`登录被拒绝: ${reason}`);
      }
      if (id === 0x01) throw Error("目标服要求在线模式加密；当前版本仅支持该服的离线模式");
      if (id === 0x03) {
        const threshold = readVar(data);
        if (!threshold) throw Error("压缩阈值缺失");
        this.threshold = threshold.value;
        await this.note("system", `服务端启用压缩，阈值 ${this.threshold}`);
      }
      if (id === 0x02) {
        const uuidField = decodeString(data);
        const uuid = uuidField.value;
        const username = decodeString(data, uuidField.next).value;
        this.mode = "play";
        this.state.phase = "play";
        this.state.since = new Date().toISOString();
        this.state.disconnectReason = null;
        await this.note("joined", `已进入服务器: ${username} (${uuid})`);
        if (generation !== this.generation) return;
        // 1.8.9 client settings: locale, view distance, chat flags, colors, skin bits.
        await this.sendPlay(0x15, concat(stringField("zh_CN"), Uint8Array.of(2, 0, 1, 0x7f)));
        if (generation !== this.generation) return;
        this.startControlLoop();
      }
      return;
    }
    // 1.8.9 Play packet IDs: Keep Alive 0x00, Chat 0x02, Update Health 0x06,
    // Respawn 0x07, Position 0x08, Client Status (serverbound) 0x16.
    if (id === 0x01) {
      if (data.length >= 6) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        this.entityId = view.getInt32(0);
        this.skyLight = view.getInt8(5) === 0;
      }
    } else if (id === 0x07) {
      if (data.length >= 4) this.skyLight = new DataView(data.buffer, data.byteOffset, data.byteLength).getInt32(0) === 0;
      this.chunks.clear();
      this.clearColdChunks();
      this.chunkRevision++;
      this.positionReady = false;
      this.state.position = null;
      this.resetMotion();
      this.dead = false;
      this.respawnRequested = false;
      this.sentSprint = this.sentSneak = false;
    } else if (id === 0x05) {
      this.spawn = decodeBlockPosition(data);
      this.refreshHotChunks();
    } else if (id === 0x06) {
      // Update Health: Float health, VarInt food, Float saturation.
      // Health <= 0 means the death screen is active. Client Status action 0
      // asks a vanilla 1.8.9 server to respawn immediately.
      if (data.length < 4) throw Error("Update Health packet is incomplete");
      const health = new DataView(data.buffer, data.byteOffset, data.byteLength).getFloat32(0);
      if (!Number.isFinite(health)) throw Error("Update Health contains invalid health");
      this.state.health = health;
      const food = readVar(data, 4);
      if (food && food.next + 4 <= data.length) this.state.food = Math.max(0, Math.min(20, food.value));
      if (health > 0) {
        this.respawnRequested = false;
        this.dead = false;
      } else if (!this.respawnRequested) {
        this.dead = true;
        this.resetMotion();
        this.respawnRequested = true;
        await this.sendPlay(0x16, Uint8Array.of(0));
        if (generation !== this.generation) return;
        await this.note("system", "死亡后自动复活");
      }
    } else if (id === 0x21) {
      const chunk = decodeChunk(data, this.skyLight);
      if (chunk) this.rememberChunk(chunk);
      else if (data.length >= 8) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const key = `${view.getInt32(0)},${view.getInt32(4)}`;
        if (this.chunks.delete(key)) this.chunkRevision++;
        this.removeColdChunk(key);
      }
    } else if (id === 0x26) {
      for (const chunk of decodeChunkBulk(data)) this.rememberChunk(chunk);
    } else if (id === 0x12) {
      const entity = readVar(data);
      if (!entity || entity.next + 6 > data.length) throw Error("Entity Velocity is incomplete");
      if (entity.value === this.entityId) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        this.motion.vx = view.getInt16(entity.next) / 8000;
        this.motion.vy = view.getInt16(entity.next + 2) / 8000;
        this.motion.vz = view.getInt16(entity.next + 4) / 8000;
      }
    } else if (id === 0x23) {
      const position = decodeBlockPosition(data), state = readVar(data, 8);
      if (!state || state.value < 0 || state.value > 65535) throw Error("Block Change is incomplete");
      this.warmChunk(`${Math.floor(position.x / 16)},${Math.floor(position.z / 16)}`);
      if (setBlock(this.chunks, position.x, position.y, position.z, state.value)) this.chunkRevision++;
      this.refreshHotChunks(true);
    } else if (id === 0x22) {
      if (data.length < 9) throw Error("Multi Block Change is incomplete");
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength), count = readVar(data, 8);
      if (!count || count.value < 0 || count.value > 65536) throw Error("Multi Block Change count is invalid");
      const cx = view.getInt32(0) * 16, cz = view.getInt32(4) * 16;
      this.warmChunk(`${cx / 16},${cz / 16}`);
      let offset = count.next;
      for (let i = 0; i < count.value; i++) {
        if (offset + 2 >= data.length) throw Error("Multi Block Change record is incomplete");
        const packed = data[offset++], y = data[offset++], state = readVar(data, offset);
        if (!state || state.value < 0 || state.value > 65535) throw Error("Multi Block Change state is invalid");
        offset = state.next;
        if (setBlock(this.chunks, cx + (packed >> 4), y, cz + (packed & 15), state.value)) this.chunkRevision++;
      }
      this.refreshHotChunks(true);
    } else if (id === 0x00) {
      if (!readVar(data) || data.length > 5) throw Error("KeepAlive 格式异常");
      await this.sendPlay(0x00, data);
      if (generation !== this.generation) return;
      this.state.keepAlives++;
    } else if (id === 0x02) {
      const msg = decodeString(data).value;
      await this.note("chat", msg);
    } else if (id === 0x08) {
      if (data.length < 33) throw Error("位置包长度异常");
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const flags = view.getUint8(32);
      const x = view.getFloat64(0) + (flags & 1 ? this.position.x : 0);
      const y = view.getFloat64(8) + (flags & 2 ? this.position.y : 0);
      const z = view.getFloat64(16) + (flags & 4 ? this.position.z : 0);
      const yaw = view.getFloat32(24) + (flags & 8 ? this.position.yaw : 0);
      const pitch = view.getFloat32(28) + (flags & 16 ? this.position.pitch : 0);
      if (![x, y, z, yaw, pitch].every(Number.isFinite) || [x, y, z].some(value => Math.abs(value) > 32_000_000)) throw Error("Position contains invalid coordinates");
      if (this.positionSequence + 1 >= this.positionSequenceLimit) {
        await this.reservePositionSequences();
        if (generation !== this.generation) return;
      }
      this.position = { x, y, z, yaw, pitch };
      this.state.position = { x, y, z, yaw, pitch };
      this.positionReady = true;
      this.resetMotion();
      this.positionSequence++;
      this.refreshHotChunks(true);
      const supported = supportStatus((bx, by, bz) => blockState(this.chunks, bx, by, bz), x, y, z);
      this.onGround = supported === true;
      this.motion.onGround = this.onGround;
      this.physicsReady = supported !== undefined;
      const reply = new Uint8Array(33);
      const out = new DataView(reply.buffer);
      out.setFloat64(0, x); out.setFloat64(8, y); out.setFloat64(16, z);
      out.setFloat32(24, yaw); out.setFloat32(28, pitch); out.setUint8(32, this.onGround ? 1 : 0);
      await this.sendPlay(0x06, reply);
    } else if (id === 0x40) {
      throw Error(`服务器踢出: ${decodeString(data).value}`);
    }
  }
  private rememberChunk(chunk: TerrainChunk) {
    this.chunksSeen++;
    const key = `${chunk.x},${chunk.z}`;
    const previous = chunk.groundUp ? this.chunks.get(key) : this.warmChunk(key);
    const merged = mergeChunk(previous, chunk);
    this.removeColdChunk(key);
    if (this.isNearby(chunk.x, chunk.z) && (this.state.position || this.spawn || this.chunks.size < 25)) {
      this.nearbySeen++;
      this.chunks.set(key, merged);
      this.chunkRevision++;
    } else {
      if (this.chunks.delete(key)) this.chunkRevision++;
      this.coolChunk(merged);
    }
  }
  private clearColdChunks() {
    this.coldChunks.clear(); this.coldBytes = 0; this.hotCenter = "";
  }
  private removeColdChunk(key: string) {
    const old = this.coldChunks.get(key);
    if (old) { this.coldBytes -= old.data.length; this.coldChunks.delete(key); }
  }
  private coolChunk(chunk: TerrainChunk) {
    // 1.8 servers can ignore Client Settings' requested view distance. Retain
    // their actual subscription, compressed, until an explicit unload arrives.
    const bytes = new Uint8Array(3 + 1024 + chunk.sections.size * 8193), view = new DataView(bytes.buffer);
    bytes[0] = chunk.groundUp ? 1 : 0; view.setUint16(1, chunk.sections.size);
    for (let i = 0; i < 256; i++) { view.setInt16(3 + i * 4, chunk.heights[i]); view.setUint16(5 + i * 4, chunk.blocks[i]); }
    let offset = 1027;
    for (const [index, states] of chunk.sections) {
      bytes[offset++] = index;
      for (let i = 0; i < states.length; i++) view.setUint16(offset + i * 2, states[i]);
      offset += 8192;
    }
    const data = new Uint8Array(deflateSync(bytes)), key = `${chunk.x},${chunk.z}`;
    this.removeColdChunk(key);
    if (this.coldBytes + data.length > 32 * 1024 * 1024 || this.coldChunks.size >= 4356) throw Error("Server terrain exceeds the 32 MiB compressed cache limit");
    this.coldChunks.set(key, { x: chunk.x, z: chunk.z, data }); this.coldBytes += data.length;
  }
  private warmChunk(key: string): TerrainChunk | undefined {
    const hot = this.chunks.get(key); if (hot) return hot;
    const cold = this.coldChunks.get(key); if (!cold) return undefined;
    const bytes = new Uint8Array(inflateSync(cold.data, { maxOutputLength: 132115 }));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), sections = new Map<number, Uint16Array>();
    const heights: number[] = [], blocks: number[] = [];
    for (let i = 0; i < 256; i++) { heights.push(view.getInt16(3 + i * 4)); blocks.push(view.getUint16(5 + i * 4)); }
    let offset = 1027;
    for (let count = view.getUint16(1); count > 0; count--) {
      const index = bytes[offset++], states = new Uint16Array(4096);
      for (let i = 0; i < states.length; i++) states[i] = view.getUint16(offset + i * 2);
      offset += 8192; sections.set(index, states);
    }
    const chunk = { x: cold.x, z: cold.z, sections, groundUp: bytes[0] !== 0, heights, blocks };
    this.removeColdChunk(key); this.chunks.set(key, chunk); this.chunkRevision++;
    return chunk;
  }
  private refreshHotChunks(force = false) {
    const center = this.state.position ?? this.spawn; if (!center) return;
    const cx = Math.floor(center.x / 16), cz = Math.floor(center.z / 16), key = `${cx},${cz}`;
    if (!force && this.hotCenter === key) return;
    this.hotCenter = key;
    // Promote first to release the cold-space needed to demote the old view.
    // At most 25 extra decoded chunks exist during this bounded transition.
    for (let z = cz - 2; z <= cz + 2; z++) for (let x = cx - 2; x <= cx + 2; x++) this.warmChunk(`${x},${z}`);
    for (const [chunkKey, chunk] of this.chunks) if (!this.isNearby(chunk.x, chunk.z)) {
      this.coolChunk(chunk); this.chunks.delete(chunkKey); this.chunkRevision++;
    }
  }
  private isNearby(x: number, z: number): boolean {
    const pos = this.state.position;
    const center = pos ?? this.spawn;
    // Keep a 5x5 working set decoded, including the next row of chunks.
    // More distant server subscriptions remain in coldChunks until unload.
    // world() exposes only the smaller 3x3 rendering bubble.
    return !center || (Math.abs(x - Math.floor(center.x / 16)) <= 2 && Math.abs(z - Math.floor(center.z / 16)) <= 2);
  }
  private async sendPlay(id: number, data: Uint8Array) {
    await this.write(encodePlay(id, data, this.threshold));
  }
  private startControlLoop() {
    if (this.controlTimer) return;
    const generation = this.generation;
    this.controlTimer = setInterval(() => {
      void this.sendTick().catch(error => {
        if (generation !== this.generation || this.state.phase !== "play") return;
        this.stopControlLoop();
        this.state.disconnectReason = error instanceof Error ? error.message : String(error);
        // Closing wakes the read loop, which records one error and schedules
        // reconnection. Do not write an error log twenty times per second.
        void this.socket?.close().catch(() => undefined);
      });
    }, 50);
  }
  private stopControlLoop() {
    if (this.controlTimer) {
      clearInterval(this.controlTimer);
      this.controlTimer = null;
    }
    this.tickInFlight = false;
  }
  private async sendTick() {
    const generation = this.generation;
    if (!this.writer || !this.positionReady || this.dead || this.state.phase !== "play" || this.tickInFlight) return;
    this.tickInFlight = true;
    try {
      if (Date.now() - this.controlsAt > 750) this.clearControls();
      if (this.state.food != null && this.state.food <= 6) this.controls.sprint = false;
      const sequence = this.positionSequence;
      await this.syncActions();
      if (generation !== this.generation || sequence !== this.positionSequence || this.dead || !this.positionReady) return;
      const previous = { ...this.position };
      this.refreshHotChunks();
      const next = stepMotion((x, y, z) => blockState(this.chunks, x, y, z), this.motion, { ...this.controls, jump: this.controls.jump || this.jumpQueued });
      this.jumpQueued = false;
      this.motion = next;
      this.physicsReady = next.ready;
      this.onGround = next.onGround;
      this.position = { x: next.x, y: next.y, z: next.z, yaw: this.controls.yaw, pitch: this.controls.pitch };
      this.state.position = { ...this.position };
      if (++this.movementTicks < 20 && previous.x === next.x && previous.y === next.y && previous.z === next.z && previous.yaw === this.position.yaw && previous.pitch === this.position.pitch) {
        await this.sendPlay(0x03, Uint8Array.of(this.onGround ? 1 : 0));
      } else {
        this.movementTicks = 0;
        const data = new Uint8Array(33), view = new DataView(data.buffer);
        view.setFloat64(0, this.position.x); view.setFloat64(8, this.position.y); view.setFloat64(16, this.position.z);
        view.setFloat32(24, this.position.yaw); view.setFloat32(28, this.position.pitch); view.setUint8(32, this.onGround ? 1 : 0);
        await this.sendPlay(0x06, data);
      }
    } finally {
      if (generation === this.generation) this.tickInFlight = false;
    }
  }
  private async syncActions() {
    if (this.entityId === null) return;
    const sprint = this.controls.sprint && this.controls.forward && !this.controls.back && !this.controls.sneak;
    const sneak = this.controls.sneak;
    const generation = this.generation;
    const packets: Uint8Array[] = [];
    if (sneak !== this.sentSneak) packets.push(encodePlay(0x0b, concat(varInt(this.entityId), varInt(sneak ? 0 : 1), varInt(0)), this.threshold));
    if (sprint !== this.sentSprint) packets.push(encodePlay(0x0b, concat(varInt(this.entityId), varInt(sprint ? 3 : 4), varInt(0)), this.threshold));
    if (!packets.length) return;
    await this.write(concat(...packets));
    if (generation === this.generation) { this.sentSneak = sneak; this.sentSprint = sprint; }
  }
  private clearControls() {
    this.controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false, yaw: this.position.yaw, pitch: this.position.pitch };
    this.jumpQueued = false;
    this.controlsAt = 0;
  }
  private resetMotion() {
    this.motion = { x: this.position.x, y: this.position.y, z: this.position.z, vx: 0, vy: 0, vz: 0, onGround: false, jumpCooldown: 0 };
    this.onGround = false;
    this.physicsReady = false;
    this.movementTicks = 0;
    this.clearControls();
  }
  private async write(bytes: Uint8Array) {
    const writer = this.writer;
    const generation = this.generation;
    if (!writer) throw Error("没有可用连接");
    const next = this.sendQueue.catch(() => undefined).then(() => {
      if (generation !== this.generation || writer !== this.writer) throw Error("Connection was replaced");
      return writer.write(bytes);
    });
    this.sendQueue = next;
    await next;
  }
  private async shutdown() {
    this.generation++;
    this.stopControlLoop();
    this.resetMotion();
    this.positionReady = false;
    this.tickInFlight = false;
    const socket = this.socket;
    this.socket = null;
    this.reader = null;
    this.writer = null;
    this.loop = null;
    this.sendQueue = Promise.resolve();
    if (socket) await socket.close().catch(() => undefined);
  }
}
