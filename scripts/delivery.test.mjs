import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { once } from "node:events";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { generatePrivateKey } from "viem/accounts";
import { DeliveryRegistry, deliveryInput } from "../dist/delivery.js";
import { DeliveryReporter } from "../dist/delivery-buyer.js";

const origin = "https://seller.example", network = "eip155:8453";
const example = "https://example.com/";
const journeyId = "fixture-" + randomUUID();
const responseRequestId = randomUUID();
const receipt = { journeyId, responseRequestId, reason: "delivery_received", stage: "delivery" };
const settlement = { success: true, network, transaction: "mock-transaction" };

test("only a finished paid response for the matching journey can be acknowledged once", () => {
  let now = 0;
  const registry = new DeliveryRegistry(() => now, 1);
  const completed = {
    journeyId, requestId: responseRequestId, journeyIdSource: "client", method: "POST",
    path: "/analyze", status: 200, deliveryOutcome: "response_finished",
    paymentVerified: true, paymentSignaturePresent: true, executionSucceeded: true,
    paymentSettlementSucceeded: true, paymentOutcome: "settled",
  };
  for (const change of [
    { status: 402 }, { status: 500 }, { method: "GET" }, { path: "/feedback" },
    { deliveryOutcome: "connection_closed_before_finish" }, { paymentSignaturePresent: false },
    { paymentVerified: false }, { executionSucceeded: false }, { paymentSettlementSucceeded: null },
    { paymentOutcome: "success_without_settlement_header" }, { path: "/mcp" },
    { journeyIdSource: "server" },
  ]) {
    registry.remember({ ...completed, ...change });
    assert.equal(registry.consume(receipt), false);
  }
  registry.remember(completed);
  assert.equal(registry.consume({ ...receipt, responseRequestId: randomUUID() }), false);
  assert.equal(registry.consume({ ...receipt, journeyId: randomUUID() }), false);
  assert.equal(registry.consume(receipt), true);
  assert.equal(registry.consume(receipt), false);
  registry.remember(completed);
  now = 600_000;
  assert.equal(registry.consume(receipt), false);
  registry.remember(completed);
  registry.remember({ ...completed, requestId: randomUUID() });
  assert.equal(registry.consume(receipt), false);
  for (const extra of [{ url: example }, { automatic: true }, { stage: "payment" },
    { responseRequestId: "invalid" }, { transaction: "forbidden" }, { prompt: "wrong" }]) {
    assert.equal(deliveryInput.safeParse({ ...receipt, ...extra }).success, false);
  }
});

test("incomplete results, quotes, wrong receipts and redirects never emit confirmation", async t => {
  const reporter = new DeliveryReporter({ journeyId, origin, network, tool: "analisar_url", userAgent: "test" });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; throw Error("offline"); });
  const result = JSON.stringify({ source: example, title: "title", report: "ok" });
  function response(value = settlement, url = origin + "/analyze") {
    const headers = { "x-request-id": responseRequestId, "x-journey-id": journeyId,
      "x-delivery-confirmation": "v1", "payment-response": Buffer.from(JSON.stringify(value)).toString("base64") };
    return { ok: true, headers: new Headers(headers), url };
  }
  for (const invalid of [{}, { ...settlement, success: false }, { ...settlement, transaction: "" },
    { ...settlement, network: "different" }]) assert.equal(await reporter.confirmRest(response(invalid), result), false);
  assert.equal(await reporter.confirmRest(response(), "{}"), false);
  assert.equal(await reporter.confirmRest(response(), "not json"), false);
  assert.equal(await reporter.confirmRest(response(settlement, "https://other.example/"), result), false);
  assert.equal(await reporter.confirmRest({ ...response(), redirected: true }, result), false);
  reporter.capture(response());
  const validator = reporter.mcpValidator().getValidator({ type: "object" });
  validator({ x402Version: 2, accepts: [] });
  assert.equal(await reporter.confirmMcp({ paymentMade: true, paymentResponse: settlement }), false);
  validator(JSON.parse(result));
  assert.equal(await reporter.confirmMcp({ paymentMade: false, paymentResponse: settlement }), false);
  assert.equal(await reporter.confirmMcp({ paymentMade: true, isError: true, paymentResponse: settlement }), false);
  assert.equal(calls, 0);
  assert.equal(await reporter.confirmRest(response(), result), false);
  assert.equal(await reporter.confirmRest(response(), result), false);
  assert.equal(calls, 1);
});

test("reference buyers against loopback with isolated facilitator, page and model", { timeout: 45000 }, async t => {
  const key = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const env = process.env, argv = process.argv, exit = process.exitCode;
  const nativeFetch = globalThis.fetch, listen = http.Server.prototype.listen, lookup = dns.lookup;
  let server, local, payments = 0, executions = 0, failReport = false;
  const rows = [], posts = [], errors = [], blocked = [];
  process.env = {
    HOST: "127.0.0.1", PORT: "0", PUBLIC_SERVICE_URL: origin, NO_PROXY: "127.0.0.1",
    X402_NETWORK: network, X402_PAY_TO: "0x1111111111111111111111111111111111111111",
    EVM_PRIVATE_KEY: generatePrivateKey(), OPENAI_API_KEY: "local-only", CDP_API_KEY_ID: "test-only",
    CDP_API_KEY_SECRET: Buffer.concat([Buffer.from(key.d, "base64url"), Buffer.from(key.x, "base64url")]).toString("base64"),
    MCP_ENDPOINT: origin + "/mcp", VERIFY_ENDPOINT: origin + "/verify-conditions", ANALYZE_ENDPOINT: origin + "/analyze",
  };
  t.after(() => {
    process.env = env; process.argv = argv; process.exitCode = exit;
    dns.lookup = lookup; syncBuiltinESMExports();
    server?.closeAllConnections(); server?.close();
  });
  t.mock.method(http.Server.prototype, "listen", function (...args) {
    server = this;
    return listen.apply(this, args);
  });
  dns.lookup = async host => {
    assert.equal(host, "example.com");
    return [{ address: "93.184.216.34", family: 4 }];
  };
  syncBuiltinESMExports();
  t.mock.method(console, "log", input => {
    if (typeof input === "string" && input.startsWith("{")) {
      const row = JSON.parse(input);
      if (["http_request", "delivery_confirmed"].includes(row.event)) rows.push(row);
    }
  });
  t.mock.method(console, "error", (...args) => errors.push(String(args[0])));
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.origin === origin) {
      const req = new Request(input, init);
      const body = req.body ? await req.text() : null;
      if (url.pathname === "/feedback") {
        assert.equal(req.redirect, "error");
        assert.equal(req.headers.has("payment-signature"), false);
        assert.equal(req.headers.has("authorization"), false);
        const data = JSON.parse(body);
        assert.equal(deliveryInput.safeParse(data).success, true);
        posts.push(data);
        if (failReport) return new Response(null, { status: 503 });
      }
      const headers = new Headers(req.headers);
      headers.set("x-forwarded-proto", "https");
      const response = await nativeFetch(local + url.pathname, {
        method: req.method, headers, body, redirect: "error", signal: req.signal,
      });
      // Simulate the URL visible outside the loopback transport.
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    }
    if (url.hostname === "api.cdp.coinbase.com") {
      const op = url.pathname.split("/").at(-1);
      if (op === "supported") return Response.json({
        kinds: [{ scheme: "exact", network, x402Version: 2 }], extensions: ["bazaar"], signers: {},
      });
      assert.ok(["verify", "settle"].includes(op));
      const { paymentPayload: payload } = JSON.parse(init.body);
      const payer = payload.payload.authorization.from;
      if (op === "verify") return Response.json({ isValid: true, payer });
      payments++;
      return Response.json({ ...settlement, payer });
    }
    if (url.href === example) return new Response("<title>Example</title><main>" + "Warranty for twelve months. ".repeat(5) + "</main>",
      { headers: { "Content-Type": "text/html" } });
    if (url.hostname === "api.openai.com" && url.pathname === "/v1/responses") {
      executions++;
      const text = JSON.parse(init.body).max_output_tokens === 1800 ? JSON.stringify({
        decisao: "confirmado", condicoes: [{ condicao: "Warranty", estado: "confirmada",
          prova: "Warranty for twelve months", explicacao: "Shown" }], resumo: "Yes",
      }) : "Example warranty";
      return Response.json({ object: "response", id: "local", status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }] });
    }
    blocked.push(url.hostname);
    throw Error("External network disabled");
  });
  await import("../dist/server.js");
  if (!server.listening) await once(server, "listening");
  local = "http://127.0.0.1:" + server.address().port;
  const confirm = data => nativeFetch(local + "/feedback", {
    method: "POST", headers: { "Content-Type": "application/json", "x-journey-id": data.journeyId },
    body: JSON.stringify(data),
  });
  assert.equal((await confirm(receipt)).status, 409);
  assert.equal((await confirm({ ...receipt, prompt: "private" })).status, 400);
  const fixtures = [
    ["mcp-buyer", ["consultar_ia", "Sample"]],
    ["mcp-buyer", ["analisar_url", example, "Summarize"]],
    ["mcp-buyer", ["verificar_condicoes", example, "Warranty"]],
    ["buyer", [example, "Summarize"]],
    ["verify-buyer", [example, "Warranty"]],
  ];
  for (const [file, args] of fixtures) {
    await t.test("opted in " + (file === "mcp-buyer" ? args[0] : file), async () => {
      process.env.X402_CONFIRM_DELIVERY = "1";
      process.argv = ["node", file, ...args];
      const before = posts.length;
      await import("../dist/" + file + ".js?case=" + randomUUID());
      assert.deepEqual(errors, []);
      assert.equal(posts.length, before + 1);
      const report = posts.at(-1);
      const original = rows.find(row => row.requestId === report.responseRequestId);
      assert.equal(original.deliveryConfirmationRequested, true);
      assert.equal(original.deliveryOutcome, "response_finished");
      assert.equal(original.mcpSettlementSucceeded ?? original.paymentSettlementSucceeded, true);
      assert.equal(original.journeyId, report.journeyId);
      assert.equal((await confirm(report)).status, 409);
      const matches = rows.filter(r => r.event === "delivery_confirmed" && r.paidRequestId === report.responseRequestId);
      assert.equal(matches.length, 1);
      assert.deepEqual(Object.keys(matches[0]).sort(), ["event","level","paidRequestId","requestId","timestamp"]);
    });
  }
  await t.test("no consent means no report or pending receipt", async () => {
    delete process.env.X402_CONFIRM_DELIVERY;
    process.argv = ["node", "buyer", example, "Summarize"];
    await import("../dist/buyer.js?off");
    const paid = rows.findLast(row => row.paymentSettlementSucceeded === true);
    assert.equal(paid.deliveryConfirmationRequested, undefined);
    assert.equal(posts.length, 5);
    assert.equal((await confirm({ ...receipt, responseRequestId: paid.requestId, journeyId: paid.journeyId })).status, 409);
  });
  await t.test("unavailable feedback does not change delivery or cause a second payment", async () => {
    failReport = true;
    process.env.X402_CONFIRM_DELIVERY = "1";
    process.argv = ["node", "mcp-buyer", "consultar_ia", "Sample"];
    await import("../dist/mcp-buyer.js?outage");
    assert.equal(posts.length, 6);
    assert.equal(executions, 7);
    assert.equal(payments, 7);
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
    assert.equal(process.exitCode, exit);
  });
});
