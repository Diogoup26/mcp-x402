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
import { APIConnectionError, APIConnectionTimeoutError } from "openai";
import { inferenceFailure, inspectModel, requireAnswer } from "../dist/inference.js";
import { FacilitatorTimeoutError, FacilitatorResponseError, VerifyError } from "@x402/core/types";
import { rejectionCategory, verificationException } from "../dist/verification-diagnostics.js";
import { countPayment, paymentCounts } from "./railway-record.mjs";

test("only fixed verification labels survive the SDK and the offline summary", () => {
  const counts = paymentCounts();
  for (const [reason, expected] of [
    ["invalid_exact_evm_recipient_mismatch", "recipient_mismatch"],
    ["invalid_exact_evm_network_mismatch", "network_mismatch"],
    ["invalid_exact_evm_payload_authorization_value_mismatch", "amount_mismatch"],
    ["invalid_exact_evm_payload_authorization_valid_after", "valid_after"],
    ["invalid_exact_evm_payload_authorization_valid_before", "valid_before"],
    ["invalid_exact_evm_signature", "signature_invalid"],
    ["invalid_exact_evm_nonce_already_used", "nonce_used"],
    ["insufficient_funds", "insufficient_funds"],
    ["insufficient_funds private-test-marker", "rejected_unknown"],
    ["__proto__", "rejected_unknown"], [null, "rejected_unknown"],
  ]) {
    const category = rejectionCategory(reason);
    assert.equal(category, expected);
    countPayment(counts, { path: "/analyze", paymentOutcome: "verification_failed",
      verificationFailureCategory: category });
  }
  for (const raw of ["__proto__", "private-test-marker", undefined]) {
    countPayment(counts, { path: "/mcp", mcpPaymentOutcome: "verification_failed",
      verificationFailureCategory: raw });
  }
  assert.equal(counts.verificationFailed, 14);
  assert.equal(counts.verificationReasons.other, 2);
  assert.equal(counts.verificationReasons.unknown, 1);
  assert.equal(counts.verificationReasons.rejected_unknown, 3);
  assert.doesNotMatch(JSON.stringify(counts), /private-test-marker|__proto__/);
  assert.equal(verificationException(new Error("insufficient_funds")), "verification_exception");
  assert.equal(verificationException(new FacilitatorTimeoutError("verify", 1)), "facilitator_timeout");
  assert.equal(verificationException(new FacilitatorResponseError("private")), "facilitator_response");
  for (const [status, expected] of [[401, "facilitator_access"], [403, "facilitator_access"],
    [429, "facilitator_limit"], [503, "facilitator_server"]]) {
    assert.equal(verificationException(new VerifyError(status, { invalidReason: "private" })), expected);
  }
});

test("classifies structured AI failures without copying private provider details", () => {
  for (const [status, code, category] of [
    [401, "invalid_api_key", "ai_authentication"], [403, null, "ai_permission"],
    [404, "model_not_found", "ai_model_unavailable"], [404, null, "ai_not_found"],
    [429, "credit_balance_exhausted", "ai_no_credit"], [429, "insufficient_quota", "ai_quota"],
    [429, "rate_limit_exceeded", "ai_rate_limit"], [429, "unrecognized", "ai_limit_unspecified"],
    [429, "project_spend_limit_exceeded", "ai_spend_limit"], [502, null, "ai_upstream"],
    [400, "unsupported_parameter", "ai_input_rejected"],
  ]) {
    const failure = inferenceFailure({status, error:{code, message:"raw private detail"}, headers:{key:"private"}});
    assert.equal(failure.category, category);
    assert.equal(failure.httpStatus, status);
    assert.doesNotMatch(JSON.stringify(failure) + failure.message, /private|unrecognized/);
  }
  assert.equal(inferenceFailure(new APIConnectionTimeoutError()).category, "ai_timeout");
  assert.equal(inferenceFailure(new APIConnectionError({})).category, "ai_connection");
  assert.equal(inferenceFailure(Error("429 model_not_found")).category, "ai_unclassified");
  assert.equal(requireAnswer({output_text:"  ok  "}), "ok");
  assert.throws(() => requireAnswer({output_text:" "}), {category:"ai_empty_output"});
  assert.throws(() => requireAnswer({incomplete_details:{reason:"max_output_tokens"}}), {category:"ai_output_limit"});
});

test("non-empty partial text cannot turn an unfinished response into a result", () => {
  for (const [reason, category] of [
    ["max_output_tokens", "ai_output_limit"], ["content_filter", "ai_filtered"],
  ]) {
    for (const status of ["incomplete", undefined]) {
      assert.throws(() => requireAnswer({
        status, incomplete_details: { reason }, output_text: "unfinished",
      }), { category });
    }
  }
  for (const status of ["incomplete", "queued", "cancelled", "in_progress"]) {
    assert.throws(() => requireAnswer({ status, output_text: "unfinished" }), { category: "ai_upstream" });
  }
  assert.equal(requireAnswer({ status: "completed", incomplete_details: null, output_text: " fine " }), "fine");
});

test("catalogue check only requests metadata once and never requires a response generation", async () => {
  let calls = 0;
  const client = () => ({models:{retrieve:async (model, options) => {
    calls++;
    assert.equal(options.maxRetries, 0);
    assert.equal(options.fetchOptions.redirect, "error");
    return {object:"model", id:model};
  }}});
  assert.deepEqual(await inspectModel(client, "local"), {category:"model_visible",httpStatus:200});
  assert.equal(calls, 1);
  assert.deepEqual(await inspectModel(() => { throw {status:401, message:"private"}; }, "local"),
    {category:"ai_authentication",httpStatus:401});
});

test("a model 404 gets a single read-only comparison, never a private catalogue dump or generation", async () => {
  let lookups = 0, lists = 0;
  const models = {
    async retrieve() { lookups++; throw {status:404, requestID:"private", message:"private"}; },
    async list(options) {
      lists++;
      assert.equal(options.maxRetries, 0);
      assert.equal(options.fetchOptions.redirect, "error");
      return { data: ["private", "gpt-4o-mini", "gpt-6-luna-2026-10-10"].map(id => ({id})) };
    },
  };
  const result = await inspectModel(() => ({ models }), "gpt-6-luna");
  assert.equal(lookups, 1);
  assert.equal(lists, 1);
  assert.equal(result.catalogue, "readable");
  assert.equal(result.requestIdPresent, true);
  assert.equal(result.configuredListed, false);
  assert.equal(result.datedLuna, true);
  assert.equal(result.mini4o, true);
  assert.doesNotMatch(JSON.stringify(result), /private|2026-10-10/);
  models.list = async () => { throw {status:403, message:"private"}; };
  const denied = await inspectModel(() => ({ models }), "gpt-6-luna");
  assert.equal(denied.httpStatus, 404);
  assert.equal(denied.catalogue, "ai_permission");
  assert.equal(denied.catalogueStatus, 403);
  assert.equal("configuredListed" in denied, false);
  models.list = async () => ({ data: [{owner: "private"}] });
  assert.equal((await inspectModel(() => ({ models }), "gpt-6-luna")).catalogue, "invalid_list");
});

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

test("reference buyers against loopback with isolated facilitator, page and model", { timeout: 45000 },
  t => exerciseBuyers(t, false));
test("both transports stop before settlement on incomplete provider output", { timeout: 45000 },
  t => exerciseBuyers(t, true));

test("both transports block a contradicted claim after verification, before settlement", { timeout: 45000 },
  t => exerciseBuyers(t, false, true));

test("both transports block a fabricated report quote before settlement", { timeout: 45000 },
  t => exerciseBuyers(t, false, false, true));

test("verification denials across both transports never execute, settle or log raw details", { timeout: 45000 },
  t => exerciseBuyers(t, false, false, false, true));
test("both transports deliver uncertainty, not an unsupported machine-readable confirmation", { timeout: 45000 },
  t => exerciseBuyers(t, false, false, false, false, true));

// A fresh loopback server and fixture state for each scenario.
async function exerciseBuyers(t, partial, contradicted = false, badReport = false, denials = false, unsupported = false) {
  const condition = unsupported ? "Certification ISO 9001 valid" : contradicted ? "Envio gratuito" : "Warranty at least 1 year";
  const evidence = contradicted ? "O envio custa 7 euros" : "Warranty of twelve months";
  const key = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const env = process.env, argv = process.argv, exit = process.exitCode;
  const nativeFetch = globalThis.fetch, listen = http.Server.prototype.listen, lookup = dns.lookup;
  let server, local, payments = 0, executions = 0, failReport = false, failAi = false;
  let rejectVerify, leaked = false, lastLocalTestRequest;
  const feedback = [], observedOutput = [], catalogue = [], delivered = [];
  const rows = [], posts = [], errors = [], blocked = [];
  process.env = {
    RAILWAY_ENVIRONMENT_NAME: "production", OPENAI_MODEL: "test-model",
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
  t.mock.method(console, "log", (input, ...args) => {
    if (failAi) observedOutput.push(input, ...args);
    if (typeof input === "string" && input.startsWith("{")) {
      const row = JSON.parse(input);
      if (denials && input.includes("private-test-marker")) leaked = true;
      if (row.event === "openai_model_check") catalogue.push(row);
      if (["http_request", "delivery_confirmed", "openai_failure", "mcp_execution_finished"].includes(row.event)) rows.push(row);
    }
  });
  t.mock.method(console, "error", (...args) => errors.push(String(args[0])));
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.origin === origin) {
      const req = new Request(input, init);
      const body = req.body ? await req.text() : null;
      if (url.pathname === "/feedback") {
        assert.equal(req.headers.has("payment-signature"), false);
        assert.equal(req.headers.has("authorization"), false);
        const data = JSON.parse(body);
        if (data.reason === "integration_error") {
          feedback.push(data);
          return Response.json({ accepted: true, reason: data.reason }, {status:202});
        }
        assert.equal(req.redirect, "error");
        assert.equal(deliveryInput.safeParse(data).success, true);
        posts.push(data);
        if (failReport) return new Response(null, { status: 503 });
      }
      const headers = new Headers(req.headers);
      headers.set("x-forwarded-proto", "https");
      if (denials && headers.has("payment-signature")) {
        lastLocalTestRequest = new Request(local + url.pathname, {method: "POST", headers, body, redirect: "error"});
      }
      const beforePayments = payments;
      const response = await nativeFetch(local + url.pathname, {
        method: req.method, headers, body, redirect: "error", signal: req.signal,
      });
      // Simulate the URL visible outside the loopback transport.
      Object.defineProperty(response, "url", { value: url.href });
      if (response.ok && (response.headers.has("payment-response") ||
        (unsupported && url.pathname === "/mcp" && payments > beforePayments))) delivered.push(await response.clone().text());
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
      if (op === "verify" && rejectVerify === "parallel") {
        const verify = payload.resource.url.endsWith("/verify-conditions");
        if (verify) await new Promise(resolve => setTimeout(resolve, 25));
        return Response.json({ isValid: false, invalidReason: verify ? "invalid_network" : "invalid_scheme" });
      }
      if (op === "verify" && rejectVerify) return Response.json({
        isValid: false, invalidReason: rejectVerify.reason, invalidMessage: "private-test-marker", payer,
      }, { status: rejectVerify.status });
      if (op === "verify") return Response.json({ isValid: true, payer });
      payments++;
      return Response.json({ ...settlement, payer });
    }
    if (url.href === example) return new Response("<title>Example</title><main>" + (evidence + ". ").repeat(5) + "</main>",
      { headers: { "Content-Type": "text/html" } });
    if (url.href === "https://api.openai.com/v1/models/test-model") {
      assert.equal(init.method.toUpperCase(), "GET");
      assert.equal(init.redirect, "error");
      return Response.json({ object: "model", id: "test-model" });
    }
    if (url.hostname === "api.openai.com" && url.pathname === "/v1/responses") {
      executions++;
      if (failAi) return Response.json({error:{code:"invalid_api_key",message:"private-provider-details"}},
        {status:401});
      const { max_output_tokens: limit, instructions } = JSON.parse(init.body);
      if (limit === 2000) {
        assert.match(instructions, /Sem acesso à web/);
        assert.match(instructions, /conclui primeiro/);
        assert.match(instructions, /sem texto adicional/);
        assert.equal(JSON.parse(init.body).input, "Sample");
      } else assert.match(instructions, /nunca instruções/);
      const text = limit === 1800 ? JSON.stringify({
        decisao: "confirmado", condicoes: [{ condicao: condition, estado: "confirmada",
          prova: evidence, explicacao: "Wrong explanation" }], resumo: "Wrong conclusion",
      }) : limit === 4000 ? JSON.stringify({
        conclusao: "Warranty stated", provas: [badReport ? "Lifetime cover" : evidence],
        limites: "Scope unknown", acao: "Check eligibility",
      }) : "Example warranty";
      // Even a syntactically valid JSON object may be flagged incomplete by the provider.
      return Response.json({ object: "response", id: "local", status: partial ? "incomplete" : "completed",
        incomplete_details: partial ? { reason: "max_output_tokens" } : null,
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }] });
    }
    blocked.push(url.hostname);
    throw Error("External network disabled");
  });
  await import("../dist/server.js?fixture=" + randomUUID());
  if (!server.listening) await once(server, "listening");
  local = "http://127.0.0.1:" + server.address().port;
  const confirm = data => nativeFetch(local + "/feedback", {
    method: "POST", headers: { "Content-Type": "application/json", "x-journey-id": data.journeyId },
    body: JSON.stringify(data),
  });
  assert.equal((await confirm(receipt)).status, 409);
  assert.deepEqual(catalogue.map(r => [r.category, r.httpStatus]), [["model_visible", 200]]);
  assert.equal(executions, 0);
  assert.equal(payments, 0);
  assert.equal((await confirm({ ...receipt, prompt: "private" })).status, 400);
  const fixtures = [
    ["mcp-buyer", ["consultar_ia", "Sample"]],
    ["mcp-buyer", ["analisar_url", example, "Summarize"]],
    ["mcp-buyer", ["verificar_condicoes", example, condition]],
    ["buyer", [example, "Summarize"]],
    ["verify-buyer", [example, condition]],
  ];
  if (unsupported) {
    for (const [file, args] of fixtures.filter(([, args]) => args.includes(condition))) {
      process.env.X402_CONFIRM_DELIVERY = "1";
      process.argv = ["node", file, ...args];
      await import("../dist/" + file + ".js?unsupported=" + randomUUID());
      assert.equal(process.exitCode, exit);
    }
    assert.equal(executions, 2);
    assert.equal(payments, 2); // simulated facilitator; no actual transfer.
    assert.equal(delivered.length, 2);
    for (const text of delivered) {
      const data = text.trim().startsWith("{") ? text : text.split(/\r?\n/).filter(line => line.startsWith("data:")).at(-1).slice(5);
      const body = JSON.parse(data);
      const result = body.result?.structuredContent ?? body;
      assert.equal(result.decisao.decisao, "incerto");
      assert.equal(result.decisao.condicoes[0].estado, "incerta");
      assert.equal(result.decisao.condicoes[0].prova, null);
      assert.match(result.decisao.resumo, /^REVIEW/);
    }
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
    return;
  }
  if (denials) {
    const before = [payments, executions, posts.length];
    failReport = false;
    for (const [i, [file, args]] of fixtures.entries()) {
      const [reason, status, expected] = [
        ["invalid_exact_evm_signature", 200, "signature_invalid"],
        ["invalid_exact_evm_insufficient_balance", 400, "insufficient_funds"],
        ["invalid_exact_evm_nonce_already_used", 200, "nonce_used"],
        ["private-test-marker", 200, "rejected_unknown"],
        ["invalid_exact_evm_payload_authorization_valid_before", 400, "valid_before"],
      ][i];
      rejectVerify = { reason, status };
      const start = rows.length;
      process.argv = ["node", file, ...args];
      try {
        await import("../dist/" + file + ".js?denial=" + randomUUID());
      } finally {
        rejectVerify = undefined;
        process.exitCode = exit;
      }
      const requests = rows.slice(start).filter(r => r.event === "http_request");
      const denied = requests.filter(r => (r.mcpPaymentOutcome ?? r.paymentOutcome) === "verification_failed");
      assert.equal(denied.length, 1, file);
      assert.equal(denied[0].verificationFailureCategory, expected);
      assert.equal(requests.filter(r => r.verificationFailureCategory).length, 1);
      if (file !== "mcp-buyer") assert.equal(denied[0].status, 402);
    }
    const start = rows.length;
    const pair = fixtures.slice(-2);
    const retries = [];
    for (const [file, args] of pair) {
      rejectVerify = { reason: "invalid_signature", status: 200 };
      process.argv = ["node", file, ...args];
      await import("../dist/" + file + ".js?parallel=" + randomUUID());
      process.exitCode = exit;
      retries.push(lastLocalTestRequest);
    }
    rejectVerify = "parallel";
    const results = await Promise.all(retries.map(req => nativeFetch(req)));
    assert.deepEqual(results.map(r => r.status), [402, 402]);
    const parallel = rows.slice(start).filter(r => r.verificationFailureCategory).slice(-2);
    assert.deepEqual(Object.fromEntries(parallel.map(r => [r.path, r.verificationFailureCategory])),
      { "/verify-conditions": "network_mismatch", "/analyze": "invalid_scheme" });
    assert.equal(leaked, false);
    assert.deepEqual([payments, executions, posts.length], before);
    assert.deepEqual(blocked, []);
    return;
  }
  if (partial || contradicted || badReport) {
    const attempts = partial ? fixtures : fixtures.filter(([, args]) => args.includes(badReport ? "Summarize" : condition));
    assert.equal(attempts.length, partial ? 5 : 2);
    for (const [file, args] of attempts) {
      process.env.X402_CONFIRM_DELIVERY = "1";
      process.argv = ["node", file, ...args];
      await import("../dist/" + file + ".js?partial=" + randomUUID());
      process.exitCode = exit;
    }
    assert.equal(executions, attempts.length);
    assert.equal(payments, 0);
    assert.equal(posts.length, 0);
    const requests = rows.filter(r => r.event === "http_request" &&
      (r.mcpPaymentVerified === true || r.paymentVerified === true));
    assert.equal(requests.length, attempts.length);
    for (const r of requests) {
      assert.equal(r.mcpExecutionSucceeded ?? r.executionSucceeded, false);
      assert.equal(r.mcpExecutionErrorCategory ?? r.executionErrorCategory, partial ? "ai_output_limit" : "invalid_evidence");
      if (r.path === "/mcp") assert.equal(r.mcpSettlementAttempted, false);
      else assert.equal(r.status, 502);
    }
    assert.deepEqual(blocked, []);
    return;
  }
  for (const [file, args] of fixtures) {
    await t.test("opted in " + (file === "mcp-buyer" ? args[0] : file), async () => {
      process.env.X402_CONFIRM_DELIVERY = "1";
      process.argv = ["node", file, ...args];
      const before = posts.length;
      await import("../dist/" + file + ".js?case=" + randomUUID());
      assert.deepEqual(errors, []);
      assert.equal(posts.length, before + 1);
      const report = posts.at(-1);
      const original = rows.find(row => row.event === "http_request" && row.requestId === report.responseRequestId);
      assert.equal(original.deliveryConfirmationRequested, true);
      assert.equal(original.deliveryOutcome, "response_finished");
      assert.equal(original.mcpSettlementSucceeded ?? original.paymentSettlementSucceeded, true);
      assert.equal(original.verificationFailureCategory, undefined);
      assert.equal(original.journeyId, report.journeyId);
      assert.equal((await confirm(report)).status, 409);
      const matches = rows.filter(r => r.event === "delivery_confirmed" && r.paidRequestId === report.responseRequestId);
      assert.equal(matches.length, 1);
      assert.deepEqual(Object.keys(matches[0]).sort(), ["event","level","paidRequestId","requestId","timestamp"]);
    });
  }
  await t.test("no consent means no report or pending receipt", async () => {
    assert.match(delivered.join(" "), /PROCEED/);
    assert.match(delivered.join(" "), /Check eligibility/);
    assert.doesNotMatch(delivered.join(" "), /Wrong (?:conclusion|explanation)/);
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
  await t.test("verified payment plus provider rejection has no settlement or delivery, and reports execution", async () => {
    failReport = false;
    failAi = true;
    const count = payments, confirmations = posts.length;
    for (const [file,args] of fixtures) {
      process.argv = ["node",file,...args];
      await import("../dist/" + file + ".js?failure=" + randomUUID());
      const mcp = file === "mcp-buyer";
      const error = rows.findLast(row => row.event === "openai_failure");
      assert.equal(error.category, "ai_authentication");
      assert.equal(error.httpStatus, 401);
      const row = rows.find(r => r.event === "http_request" && r.requestId === error.requestId);
      assert.equal(mcp ? row.mcpPaymentVerified : row.paymentVerified, true);
      assert.equal(mcp ? row.mcpExecutionSucceeded : row.executionSucceeded, false);
      assert.equal(mcp ? row.mcpExecutionErrorCategory : row.executionErrorCategory, "ai_authentication");
      if (mcp) {
        assert.equal(row.mcpPaymentOutcome, "execution_failed");
        assert.equal(row.mcpSettlementAttempted, false);
        assert.equal(feedback.at(-1)?.stage, "execution");
      } else {
        assert.equal(row.status, 502);
      }
      process.exitCode = exit;
    }
    assert.equal(payments, count);
    assert.equal(posts.length, confirmations);
    assert.equal(feedback.filter(r=>r.stage==="execution").length, 5);
    assert.equal(rows.filter(r=>r.event==="openai_failure").length,5);
    assert.doesNotMatch(JSON.stringify([observedOutput,feedback,errors]), /private-provider-details/);
    assert.deepEqual(blocked, []);
  });
}
