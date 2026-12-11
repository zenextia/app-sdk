import assert from "node:assert/strict";
import test from "node:test";
import { connectToPortal, createSimulatedApp, openUrl } from "@zenextia/app-sdk";

const installation = "00000000-0000-0000-0000-000000000001";
const token = "zaf_s_" + "s".repeat(43);

test("connectToPortal requires the platform context of a hosted application", async () => {
  await assert.rejects(connectToPortal(), { code: "AI_FACTORY_BRIDGE_REQUIRED" });
  globalThis.__ZENEXTIA_HOST__ = { schemaVersion: 2, getAccessToken: async () => token, disconnect() {} };
  try { await assert.rejects(connectToPortal(), { code: "AI_FACTORY_BRIDGE_REQUIRED" }); }
  finally { delete globalThis.__ZENEXTIA_HOST__; }
});

test("the connected client sends the application token only, and revoking closes the context", async () => {
  let disconnected = false;
  const calls = [];
  const fetcher = globalThis.fetch;
  globalThis.__ZENEXTIA_HOST__ = { schemaVersion: 1, apiOrigin: "https://api.example.com", installationId: installation,
    getAccessToken: async () => token, disconnect() { disconnected = true; } };
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/identity")) {
      return new Response(JSON.stringify({ data: { member: { id: 1, name: "TEST" }, workspace: { id: 2, name: "TEST" },
        installation: { id: installation, version: "1.0.0" } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(null, { status: 204 });
  };
  try {
    const client = await connectToPortal();
    assert.equal(client.mode, "live");
    assert.equal((await client.identity.get()).member.name, "TEST");
    assert.equal(calls[0].options.headers.Authorization, `Bearer ${token}`);
    assert.equal(calls[0].options.credentials, "omit");
    await client.session.revoke();
    assert.equal(disconnected, true);
  } finally { delete globalThis.__ZENEXTIA_HOST__; globalThis.fetch = fetcher; }
});

test("openUrl goes through the portal inside Zenextia and opens the tab outside (ADR 0102)", () => {
  const sent = [];
  globalThis.__ZENEXTIA_HOST__ = { openUrl: (url) => { sent.push(url); return true; } };
  try {
    assert.equal(openUrl(new URL("https://www.linkedin.com/in/test")), true);
    assert.deepEqual(sent, ["https://www.linkedin.com/in/test"]);
  } finally { delete globalThis.__ZENEXTIA_HOST__; }
  const opened = [];
  const previous = globalThis.open;
  globalThis.open = (...args) => { opened.push(args); return null; };
  try {
    assert.equal(openUrl("https://app.hubspot.com/x"), true);
    assert.equal(openUrl("javascript:alert(1)"), false);
    assert.deepEqual(opened, [["https://app.hubspot.com/x", "_blank", "noopener,noreferrer"]]);
  } finally { globalThis.open = previous; }
});

test("the simulator accepts link origins and refuses loose ones", () => {
  const manifest = { schemaVersion: 1, sdkMajor: 1, id: "test-links", version: "1.0.0", name: "TEST", description: "TEST", author: "TEST" };
  assert.ok(createSimulatedApp({ manifest: { ...manifest, linkOrigins: ["https://www.linkedin.com"] } }));
  assert.throws(() => createSimulatedApp({ manifest: { ...manifest, linkOrigins: ["https://*.hubspot.com"] } }));
});

// ADR 0126. The platform context checks the portal's message (its window, its
// origin, the frame nonce) before it calls back; this fake stands for it.
function hostWithChanges() {
  const subscribed = new Set();
  globalThis.__ZENEXTIA_HOST__ = { schemaVersion: 1, apiOrigin: "https://api.example.com", installationId: installation,
    getAccessToken: async () => token, disconnect() {},
    onDataChange(listener) { subscribed.add(listener); return () => { subscribed.delete(listener); }; } };
  return { subscribed, changed: () => { for (const listener of [...subscribed]) listener(); } };
}

test("data.onChange runs each listener when the portal says records changed, until it unsubscribes (ADR 0126)", async () => {
  const host = hostWithChanges();
  try {
    const client = await connectToPortal();
    const seen = [];
    const stopFirst = client.data.onChange(() => seen.push("first"));
    const same = () => seen.push("same");
    const stopSame = client.data.onChange(same);
    client.data.onChange(same);
    host.changed();
    assert.deepEqual(seen, ["first", "same", "same"]);
    assert.equal(stopFirst(), undefined);
    stopFirst();
    stopSame();
    host.changed();
    assert.deepEqual(seen, ["first", "same", "same", "same"]);
    assert.throws(() => client.data.onChange("refresh"), { code: "AI_FACTORY_INPUT_INVALID" });
  } finally { delete globalThis.__ZENEXTIA_HOST__; }
});

test("a listener that throws is reported and does not stop the others (ADR 0126)", async () => {
  const host = hostWithChanges();
  const reported = [];
  const previous = globalThis.reportError;
  globalThis.reportError = (error) => reported.push(error.message);
  try {
    const client = await connectToPortal();
    let calls = 0;
    client.data.onChange(() => { throw new Error("broken listener"); });
    client.data.onChange(() => { calls++; });
    assert.doesNotThrow(() => host.changed());
    host.changed();
    assert.equal(calls, 2);
    assert.deepEqual(reported, ["broken listener", "broken listener"]);
  } finally { delete globalThis.__ZENEXTIA_HOST__; globalThis.reportError = previous; }
});

test("revoking stops listening, and a platform context without change events never calls back (ADR 0126)", async () => {
  const fetcher = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 204 });
  const host = hostWithChanges();
  try {
    const client = await connectToPortal();
    let calls = 0;
    client.data.onChange(() => { calls++; });
    assert.equal(host.subscribed.size, 1);
    await client.session.revoke();
    assert.equal(host.subscribed.size, 0);
    globalThis.__ZENEXTIA_HOST__ = { schemaVersion: 1, apiOrigin: "https://api.example.com", installationId: installation,
      getAccessToken: async () => token, disconnect() {} };
    const older = await connectToPortal();
    const stop = older.data.onChange(() => { calls++; });
    stop();
    assert.equal(calls, 0);
  } finally { delete globalThis.__ZENEXTIA_HOST__; globalThis.fetch = fetcher; }
});

test("the simulator accepts every records operation and refuses an unknown one (ADR 0126)", () => {
  const manifest = { schemaVersion: 1, sdkMajor: 1, id: "test-tools", version: "1.0.0", name: "TEST", description: "TEST", author: "TEST",
    permissions: ["data.read", "data.write"],
    entities: [{ entityType: "line", label: "Lines", fields: [{ name: "label", label: "Label", type: "string", required: true }] }] };
  const tool = (operation) => ({ name: `${operation ?? "unknown"}_line`, description: "TEST",
    mode: ["list", "get"].includes(operation) ? "read" : "write", target: { type: "records", entityType: "line", operation } });
  assert.ok(createSimulatedApp({ manifest: { ...manifest, tools: ["list", "get", "create", "replace", "update", "delete"].map(tool) } }));
  for (const operation of ["remove", "patch", undefined]) {
    assert.throws(() => createSimulatedApp({ manifest: { ...manifest, tools: [tool(operation)] } }), { code: "MANIFEST_INVALID" });
  }
  assert.ok(createSimulatedApp({ manifest: { ...manifest, externalOrigins: ["https://api.example.org"],
    tools: [{ name: "file_line", description: "TEST", mode: "write", target: { type: "endpoint", url: "https://api.example.org/tools/line" } }] } }));
});

test("simulateDataChange exercises data.onChange without the portal (ADR 0126)", async () => {
  const manifest = { schemaVersion: 1, sdkMajor: 1, id: "test-change", version: "1.0.0", name: "TEST", description: "TEST", author: "TEST" };
  const app = createSimulatedApp({ manifest });
  let calls = 0;
  const stop = app.data.onChange(() => { calls++; });
  app.data.onChange(() => { throw new Error("broken listener"); });
  app.simulateDataChange();
  stop();
  app.simulateDataChange();
  assert.equal(calls, 1);
  await app.session.revoke();
  assert.doesNotThrow(() => app.simulateDataChange());
});
