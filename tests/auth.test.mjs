import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({ entryPoints: ["src/auth.ts"], bundle: true, write: false, format: "esm", platform: "node" });
const { authenticated, login, cookie, CLEAR_COOKIE } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const fixture = () => ({ ADMIN_PASSWORD: randomBytes(12).toString("base64url").slice(0, 9) });
const cookieRequest = (token) => new Request("https://example.test/api/bot", { headers: { Cookie: "other=value; mc_session=" + token } });
const basicRequest = (username, password) => new Request("https://example.test/api/bot", { headers: { Authorization: "Basic " + Buffer.from(username + ":" + password).toString("base64") } });
function signedAt(env, expiry) { return expiry + "." + createHmac("sha256", env.ADMIN_PASSWORD).update(String(expiry)).digest("hex"); }

test("existing configured nine-character passwords authenticate and produce signed sessions", async () => {
  const env = fixture(), before = Date.now() / 1000;
  const token = await login(env, "admin", env.ADMIN_PASSWORD);
  assert.equal(typeof token, "string");
  const [expiry, signature] = token.split(".");
  assert.ok(Number(expiry) >= Math.floor(before + 43200));
  assert.ok(Number(expiry) <= Math.floor(Date.now() / 1000 + 43200));
  assert.equal(signature, createHmac("sha256", env.ADMIN_PASSWORD).update(expiry).digest("hex"));
  assert.equal(await authenticated(cookieRequest(token), env), true);
});

test("missing or empty password configuration reports a controlled configuration error", async () => {
  for (const env of [{}, { ADMIN_PASSWORD: "" }]) {
    await assert.rejects(login(env, "admin", "anything"), /not configured/);
    assert.equal(await authenticated(basicRequest("admin", "anything"), env), false);
  }
});

test("incorrect passwords and administrator names cannot create a session", async () => {
  const env = fixture();
  assert.equal(await login(env, "admin", env.ADMIN_PASSWORD + "wrong"), null);
  assert.equal(await login(env, "admin", ""), null);
  assert.equal(await login(env, "other", env.ADMIN_PASSWORD), null);
  assert.equal(await authenticated(new Request("https://example.test"), env), false);
});

test("cookie authentication rejects expired, forged and modified signed tokens", async () => {
  const env = fixture(), token = await login(env, "admin", env.ADMIN_PASSWORD);
  const [expiry, signature] = token.split(".");
  const changedSignature = (signature[0] === "0" ? "1" : "0") + signature.slice(1);
  const expired = signedAt(env, Math.floor(Date.now() / 1000) - 1);
  for (const invalid of [expired, expiry + "." + changedSignature, Number(expiry) + 100 + "." + signature, "invalid", "0." + signature, expiry + "."]) {
    assert.equal(await authenticated(cookieRequest(invalid), env), false);
  }
  assert.equal(await authenticated(cookieRequest(token), fixture()), false, "secret rotation invalidates previous cookies");
});

test("Basic authentication supports existing short passwords and embedded colons", async () => {
  const env = fixture();
  assert.equal(await authenticated(basicRequest("admin", env.ADMIN_PASSWORD), env), true);
  assert.equal(await authenticated(basicRequest("admin", env.ADMIN_PASSWORD + "wrong"), env), false);
  assert.equal(await authenticated(basicRequest("other", env.ADMIN_PASSWORD), env), false);
  env.ADMIN_PASSWORD += ":suffix";
  assert.equal(await authenticated(basicRequest("admin", env.ADMIN_PASSWORD), env), true);
  const malformed = new Request("https://example.test", { headers: { Authorization: "Basic " + Buffer.from("missing-colon").toString("base64") } });
  assert.equal(await authenticated(malformed, env), false);
});

test("session cookies retain secure attributes and logout expires the same cookie", async () => {
  const parts = cookie("test-token").split("; ");
  assert.equal(parts[0], "mc_session=test-token");
  for (const attribute of ["Path=/", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age=43200"]) assert.ok(parts.includes(attribute));
  assert.equal(CLEAR_COOKIE.split("; ")[0], "mc_session=");
  assert.ok(CLEAR_COOKIE.split("; ").includes("Max-Age=0"));
});
