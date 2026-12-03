import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/request-body.ts"], bundle: true, write: false, format: "esm", platform: "node" });
const { limitedJSON, RequestBodyError } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const encoder = new TextEncoder();
const request = (body, headers) => new Request("https://example.test/api/config", { method: "POST", body, headers, duplex: "half" });

test("JSON limit counts UTF-8 bytes, accepts exactly 1024, and rejects one byte more", async () => {
  const prefix = '{"x":"', suffix = '"}';
  const exact = prefix + "x".repeat(1024 - prefix.length - suffix.length) + suffix;
  assert.equal((await limitedJSON(request(exact))).x.length, 1016);
  await assert.rejects(limitedJSON(request(exact + " ")), (error) => error instanceof RequestBodyError && error.status === 413);
  const unicode = JSON.stringify({ x: "界".repeat(400) });
  assert.ok(unicode.length < 1024);
  await assert.rejects(limitedJSON(request(unicode)), (error) => error.status === 413);
});

test("split UTF-8 sequences and individual-byte stream fragments retain valid JSON", async () => {
  const bytes = encoder.encode(JSON.stringify({ x: "你好🌍" }));
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  assert.deepEqual(await limitedJSON(request(body)), { x: "你好🌍" });
});

test("overflow cancels the stream immediately without reading later chunks or trusting Content-Length", async () => {
  let reads = 0, cancelled = false;
  const body = new ReadableStream({
    pull(controller) { reads++; controller.enqueue(new Uint8Array(600).fill(32)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  await assert.rejects(limitedJSON(request(body, { "Content-Length": "1" })), (error) => error.status === 413);
  assert.equal(reads, 2);
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test("oversized declared content length cancels before consumption", async () => {
  let reads = 0, cancelled = false;
  const body = new ReadableStream({ pull() { reads++; }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
  await assert.rejects(limitedJSON(request(body, { "Content-Length": "1025" })), (error) => error.status === 413);
  assert.equal(reads, 0);
  assert.equal(cancelled, true);
});

test("invalid JSON, invalid UTF-8 and non-object roots are rejected", async () => {
  for (const body of ["", "[]", "null", "123", '"text"', "{", Uint8Array.of(123, 34, 120, 34, 58, 34, 195, 40, 34, 125)]) {
    assert.equal(await limitedJSON(request(body)), null);
  }
  assert.equal(await limitedJSON(new Request("https://example.test", { method: "POST" })), null);
});

test("stream failures become controlled request errors and release the reader", async () => {
  const body = new ReadableStream({ pull(controller) { controller.error(new Error("network reset")); } });
  await assert.rejects(limitedJSON(request(body)), (error) => error instanceof RequestBodyError && error.status === 400);
  assert.equal(body.locked, false);
});

const workerBundle = await build({
  entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "test-cloudflare-runtime", setup(builder) {
    builder.onResolve({ filter: /^cloudflare:/ }, (args) => ({ path: args.path, namespace: "cloudflare-test" }));
    builder.onLoad({ filter: /.*/, namespace: "cloudflare-test" }, (args) => ({ contents: args.path.endsWith("workers") ? "export class DurableObject {}" : "export function connect() { throw Error('Unexpected socket connection'); }" }));
  } }],
});
const { default: worker } = await import("data:text/javascript;base64," + Buffer.from(workerBundle.outputFiles[0].text).toString("base64"));

test("real API routes return controlled body errors and never start a bot from invalid JSON", async () => {
  let starts = 0;
  const env = { ADMIN_PASSWORD: "test-password-at-least-twenty-characters", MC_BOT: { getByName() { return { start(username) { starts++; return { username }; } }; } } };
  const headers = { Authorization: "Basic " + Buffer.from("admin:" + env.ADMIN_PASSWORD).toString("base64") };
  for (const [body, expected] of [["{", 400], ["[]", 400], ['{"username":123}', 400], ["x".repeat(1025), 413]]) {
    const response = await worker.fetch(new Request("https://example.test/api/bot/start", { method: "POST", body, headers }), env);
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(typeof (await response.json()).error, "string");
  }
  assert.equal(starts, 0);
  const ok = await worker.fetch(new Request("https://example.test/api/bot/start", { method: "POST", body: "{}", headers }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).username, "CodexBot");
  assert.equal(starts, 1);
});

test("login rejects oversized and cross-origin bodies with JSON and no-store responses", async () => {
  const env = { ADMIN_PASSWORD: "test-password-at-least-twenty-characters" };
  const tooLarge = await worker.fetch(new Request("https://example.test/api/login", { method: "POST", body: "x".repeat(1025) }), env);
  assert.equal(tooLarge.status, 413);
  assert.equal(typeof (await tooLarge.json()).error, "string");
  const crossSite = await worker.fetch(new Request("https://example.test/api/login", { method: "POST", body: "{}", headers: { Origin: "https://other.test" } }), env);
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.headers.get("Cache-Control"), "no-store");
});
