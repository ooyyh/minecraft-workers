import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../src/dashboard.ts", import.meta.url), "utf8");
const script = runInNewContext(source.replace("export const", "const") + "\ndashboardScript;");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const event = { preventDefault() {} };
function state(overrides = {}) {
  return { phase: "play", connected: true, desired: true, username: "Builder", health: 20, food: 20, keepAlives: 10, packets: 20, chunkCount: 9, position: { x: 1, y: 80, z: 2 }, target: { hostname: "old.example", port: 25565 }, logs: [], ...overrides };
}
function harness() {
  const nodes = new Map(), requests = [], intervals = [], listeners = {}, activity = [];
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { id, hidden: id === "app", disabled: false, value: id === "logFilter" ? "all" : "", textContent: "", dataset: {}, className: "" });
    return nodes.get(id);
  };
  const context = {
    document: { getElementById: node, activeElement: null, hidden: false, addEventListener(type, cb) { listeners[type] = cb; } },
    window: { mcWorldView: { setActive(value) { activity.push(value); } } },
    fetch(path, options) { return new Promise((resolve, reject) => requests.push({ path, options, resolve(data, status = 200) { resolve({ status, ok: status >= 200 && status < 300, json: async () => data }); }, reject })); },
    AbortController, TextEncoder, Blob, URL,
    setTimeout() { return 1; }, clearTimeout() {}, setInterval(cb) { intervals.push(cb); },
  };
  runInNewContext(script, context);
  const take = (path) => { const index = requests.findIndex((r) => r.path === path); assert.notEqual(index, -1, "expected request " + path); return requests.splice(index, 1)[0]; };
  return { node, requests, context, activity, take, async ready() { take("/api/bot").resolve(state()); await flush(); }, tick() { intervals[0](); } };
}

test("first anonymous status probe shows a clean login form without an expiry warning", async () => {
  const h = harness();
  h.take("/api/bot").resolve({ error: "请先登录" }, 401); await flush();
  assert.equal(h.node("app").hidden, true);
  assert.equal(h.node("login").hidden, false);
  assert.equal(h.node("loginError").textContent, "");
  assert.equal(h.node("loginButton").disabled, false);
});

test("an authenticated session receiving 401 returns to login with an expiry explanation", async () => {
  const h = harness(); await h.ready();
  h.tick(); h.take("/api/bot").resolve({ error: "请先登录" }, 401); await flush();
  assert.equal(h.node("app").hidden, true);
  assert.equal(h.node("login").hidden, false);
  assert.match(h.node("loginError").textContent, /登录已过期/);
  assert.equal(h.activity.at(-1), false);
});

test("polls started before a bot action cannot overwrite the action result", async () => {
  const h = harness(); await h.ready();
  h.tick(); const stale = h.take("/api/bot");
  const stopping = h.node("stop").onclick();
  h.take("/api/bot/stop").resolve(state({ phase: "stopped", connected: false, desired: false }));
  await stopping;
  stale.resolve(state()); await flush();
  assert.equal(h.node("connection").textContent, "未连接");
  assert.equal(h.node("stop").disabled, true);
  assert.equal(h.requests.length, 0, "start/stop status responses do not need a second GET");
});

test("logout cancels prior work and old finally handlers cannot unlock controls or restart the view", async () => {
  const h = harness(); await h.ready();
  const saving = h.node("configForm").onsubmit(event), old = h.take("/api/config");
  const logout = h.node("logout").onclick(), exit = h.take("/api/logout");
  assert.equal(old.options.signal.aborted, true);
  old.resolve({ target: { hostname: "changed.example", port: 25565 } }); await saving;
  assert.equal(h.node("startButton").disabled, true);
  assert.equal(h.activity.at(-1), false);
  assert.equal(h.requests.length, 0);
  exit.resolve({ ok: true }); await logout;
  assert.equal(h.node("app").hidden, true);
  assert.equal(h.node("login").hidden, false);
});

test("acknowledged chat clears once even when subsequent status refresh fails", async () => {
  const h = harness(); await h.ready(); h.node("message").value = "/list";
  const sent = h.node("chatForm").onsubmit(event);
  h.take("/api/bot/chat").resolve({ sent: true }); await flush();
  h.take("/api/bot").reject(new Error("offline")); await sent;
  assert.equal(h.node("message").value, "");
  assert.equal(h.node("actionError").textContent, "");
  assert.match(h.node("updated").textContent, /操作已完成/);
});

test("editing server settings while save is pending retains the newer unsaved draft", async () => {
  const h = harness(); await h.ready();
  h.node("host").value = "first.example"; h.node("configForm").oninput();
  const save = h.node("configForm").onsubmit(event);
  h.node("host").value = "second.example"; h.node("configForm").oninput();
  h.take("/api/config").resolve({ target: { hostname: "first.example", port: 25565 }, reconnecting: true }); await flush();
  h.take("/api/bot").resolve(state({ target: { hostname: "first.example", port: 25565 } })); await save;
  assert.equal(h.node("host").value, "second.example");
  assert.equal(h.node("targetLabel").textContent, "first.example:25565");
  assert.match(h.node("configNotice").textContent, /尚未保存/);
  h.tick(); h.take("/api/bot").resolve(state()); await flush();
  assert.equal(h.node("host").value, "second.example");
});

test("an old unauthorized poll cannot interrupt a newer successful login", async () => {
  const h = harness(), initial = h.take("/api/bot");
  h.node("user").value = "admin"; h.node("password").value = "secret";
  const loggingIn = h.node("loginForm").onsubmit(event);
  assert.equal(initial.options.signal.aborted, true);
  h.take("/api/login").resolve({ ok: true }); await flush();
  h.take("/api/bot").resolve(state()); await loggingIn;
  initial.resolve({ error: "expired" }, 401); await flush();
  assert.equal(h.node("app").hidden, false);
  assert.equal(h.node("password").value, "");
});

test("duplicate login submissions are ignored and failed logout keeps the authenticated console usable", async () => {
  const h = harness();
  h.take("/api/bot").resolve({ error: "login" }, 401); await flush();
  h.node("user").value = "admin"; h.node("password").value = "secret";
  const login = h.node("loginForm").onsubmit(event);
  await h.node("loginForm").onsubmit(event);
  assert.equal(h.requests.filter((r) => r.path === "/api/login").length, 1);
  h.take("/api/login").resolve({ ok: true }); await flush();
  h.take("/api/bot").resolve(state()); await login;
  const logout = h.node("logout").onclick(); h.take("/api/logout").reject(new Error("offline")); await logout;
  assert.equal(h.node("app").hidden, false);
  assert.equal(h.node("logout").disabled, false);
  assert.equal(h.node("startButton").disabled, false);
  assert.match(h.node("actionError").textContent, /退出失败/);
  assert.equal(h.activity.at(-1), true);
});

test("multibyte chat limit produces local feedback before sending a rejected API request", async () => {
  const h = harness(); await h.ready(); h.node("message").value = "界".repeat(34);
  await h.node("chatForm").onsubmit(event);
  assert.equal(h.requests.length, 0);
  assert.equal(h.node("actionError").dataset.tone, "error");
  assert.equal(h.node("message").value.length, 34);
});

test("non-JSON success responses are treated as failures without discarding chat drafts", async () => {
  const h = harness(); await h.ready(); h.node("message").value = "hello";
  const send = h.node("chatForm").onsubmit(event);
  h.take("/api/bot/chat").resolve(null); await send;
  assert.equal(h.node("message").value, "hello");
  assert.equal(h.node("actionError").dataset.tone, "error");
  assert.equal(h.requests.length, 0);
});
