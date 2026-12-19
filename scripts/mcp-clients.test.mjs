import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { createx402MCPClient } from "@x402/mcp";
import { z } from "zod";
import { paidToolOutput } from "../dist/mcp-paid-output.js";
import { conversionFeedbackInput, mcpClientDiagnostic } from "../dist/feedback.js";
import { mcpArgumentIssue, mcpEnvelopeKind } from "../dist/mcp-observability.js";
import { BAZAAR_TOOL_EXAMPLES } from "../dist/tool-metadata.js";
import { summarizeMcp } from "./mcp-diagnostics.mjs";

const info = { name: "local-discovery-test", version: "1.0.0" };
const network = "eip155:84532";
const payTo = "0x1111111111111111111111111111111111111111";

async function startLocalService(t) {
  // The CDP library signs /supported locally. No credentials or external
  // connections are needed, and no facilitator operation can reach a network.
  const key = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {
    HOST: "127.0.0.1", PORT: "0", PUBLIC_SERVICE_URL: "https://seller.example",
    NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
    X402_NETWORK: network, X402_PAY_TO: payTo, CDP_API_KEY_ID: "test-only",
    CDP_API_KEY_SECRET: Buffer.concat([
      Buffer.from(key.d, "base64url"), Buffer.from(key.x, "base64url"),
    ]).toString("base64"),
  };

  let server, endpoint;
  const listen = http.Server.prototype.listen;
  t.mock.method(http.Server.prototype, "listen", function (...args) {
    server = this;
    return listen.apply(this, args);
  });
  t.after(() => {
    server?.close();
    server?.closeAllConnections();
  });
  const logs = [];
  t.mock.method(console, "log", message => {
    if (typeof message === "string" && message.startsWith("{")) {
      const record = JSON.parse(message);
      if (record.event === "http_request" || record.event === "mcp_payment_challenge") logs.push(record);
    }
  });
  const localFetch = globalThis.fetch;
  const blocked = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.href === endpoint) return localFetch(input, { ...init, redirect: "error" });
    if (url.hostname === "api.cdp.coinbase.com" && url.pathname.endsWith("/supported")) {
      return Response.json({
        kinds: [{ scheme: "exact", network, x402Version: 2 }],
        extensions: ["bazaar"], signers: {},
      });
    }
    blocked.push(url.hostname);
    throw new Error("Offline test blocked a network request");
  });
  t.after(() => assert.deepEqual(blocked, []));
  await import("../dist/server.js");
  if (!server.listening) await once(server, "listening");
  endpoint = "http://127.0.0.1:" + server.address().port + "/mcp";
  return { endpoint: new URL(endpoint), logs };
}

test("discovery before payment on the actual MCP handler", { timeout: 20000 }, async (t) => {
  const { endpoint, logs } = await startLocalService(t);
  const sdk = new Client(info);
  const buyer = createx402MCPClient({ ...info, schemes: [], autoPayment: false });
  for (const client of [sdk, buyer]) {
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(endpoint));
    // listTools caches the validators that previously rejected the challenge.
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(),
      [...Object.keys(BAZAAR_TOOL_EXAMPLES), "preview_verification"].sort());
  }
  const preview = await sdk.callTool({ name: "preview_verification", arguments: {} });
  assert.equal(preview.structuredContent.kind, "static_example");
  assert.equal(preview.structuredContent.openAiUsed, false);

  await t.test("distinguish invalid requests from an actual recovery and price on the real handler", async () => {
    const start = logs.length;
    for (const [name, args] of [
      ["preview_verification", { useCase: "invalid" }],
      ["consultar_ia", {}], ["analisar_url", {}],
      ["verificar_condicoes", { url: "https://example.org" }], ["not_listed", {}],
    ]) {
      // Some clients throw a JSON-RPC error and others return isError.
      // Keep payment and model access disabled for every case.
      try {
        const result = await sdk.callTool({ name, arguments: args });
        assert.equal(result.isError, true);
        assert.equal(result.structuredContent?.x402Version, undefined);
      } catch (error) {
        assert.ok([-32601, -32602].includes(error.code), "expected an MCP input error");
      }
    }
    const fixed = await sdk.callTool({ name: "preview_verification", arguments: { useCase: "offer_terms" } });
    assert.equal(fixed.structuredContent.openAiUsed, false);
    const price = await sdk.callTool({ name: "consultar_ia", arguments: BAZAAR_TOOL_EXAMPLES.consultar_ia.input });
    assert.equal(price.structuredContent.x402Version, 2);
    const m = summarizeMcp(logs.slice(start));
    assert.equal(m.invalidArguments, 3);
    assert.equal(m.previewsNotReached, 1);
    assert.equal(m.previewsReached, 1);
    assert.equal(m.unknownToolOrMissingName, 1);
    assert.equal(m.quotes, 1);
    assert.equal(m.coverage.challengeComparison, "aligned");
    assert.equal(m.submitted, 0);
    assert.deepEqual(m.argumentIssues, {
      invalid_preview: 1, invalid_prompt: 1, missing_url: 1, missing_conditions: 1, unadvertised_tool: 1,
    });
  });

  await t.test("use matching version and envelope to discover tools", async () => {
    const legacy = "2025-06-18", modern = "2026-07-28";
    const list = async (version, envelope) => {
      const headers = {
        "Content-Type": "application/json", Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": version, "Mcp-Method": "tools/list",
      };
      const params = envelope ? { _meta: {
        "io.modelcontextprotocol/protocolVersion": envelope,
        "io.modelcontextprotocol/clientInfo": info,
        "io.modelcontextprotocol/clientCapabilities": {},
      } } : {};
      const response = await fetch(endpoint, {
        method: "POST", headers,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params }),
      });
      const text = await response.text();
      const data = text.split(/\r?\n/).find(line => line.startsWith("data:"));
      return { status: response.status, ...JSON.parse(data ? data.slice(5) : text) };
    };
    const mixed = await list(legacy, legacy);
    assert.equal(mixed.status, 400);
    assert.equal(mixed.error.code, -32022);
    assert.ok(mixed.error.data.supported.includes(modern));
    assert.equal((await list(modern, legacy)).error.code, -32020);
    const requests = [
      [legacy, undefined, "http://json-schema.org/draft-07/schema#"],
      ["2025-11-25", undefined, "https://json-schema.org/draft/2020-12/schema"],
      [modern, modern, "https://json-schema.org/draft/2020-12/schema"],
      ["2025-03-26", undefined, "http://json-schema.org/draft-07/schema#"],
    ];
    const responses = await Promise.all(requests.map(([v, meta]) => list(v, meta)));
    for (const [index, response] of responses.entries()) {
      assert.equal(response.status, 200);
      assert.equal(response.result.tools.length, 4);
      for (const tool of response.result.tools) {
        assert.equal(tool.inputSchema.$schema, requests[index][2]);
        assert.equal(tool.outputSchema.$schema, requests[index][2]);
        const validate = new AjvJsonSchemaValidator().getValidator(tool.outputSchema);
        const example = BAZAAR_TOOL_EXAMPLES[tool.name]?.output ?? preview.structuredContent;
        assert.equal(validate(example).valid, true);
        assert.equal(validate({}).valid, false);
      }
    }
  });

  for (const [name, { input, output }] of Object.entries(BAZAAR_TOOL_EXAMPLES)) {
    await t.test(name + " exposes matching structured and text requirements", async () => {
      const result = await sdk.callTool({ name, arguments: input });
      assert.equal(result.isError, true);
      const challenge = result.structuredContent;
      assert.deepEqual(JSON.parse(result.content[0].text), challenge);
      assert.equal(challenge.x402Version, 2);
      assert.equal(challenge.resource.url, "https://seller.example/mcp");
      assert.equal(challenge.extensions.bazaar.info.input.toolName, name);
      assert.equal(challenge.accepts[0].network, network);
      assert.equal(challenge.accepts[0].payTo, payTo);
      assert.equal(challenge.accepts[0].amount, name === "consultar_ia" ? "20000" : "50000");
      const quote = await buyer.getToolPaymentRequirements(name, input);
      assert.deepEqual(quote.accepts, challenge.accepts);
      await assert.rejects(buyer.callTool(name, input),
        err => err.code === 402 && err.paymentRequired.resource.url === challenge.resource.url);

      const { tools } = await sdk.listTools();
      const schema = tools.find(tool => tool.name === name).outputSchema;
      const validate = new AjvJsonSchemaValidator().getValidator(schema);
      assert.equal(validate(output).valid, true);
      assert.equal(validate({}).valid, false);
      assert.equal(validate({ ...challenge, accepts: [] }).valid, false);
      assert.equal(validate({ ...challenge, x402Version: 1 }).valid, false);
      assert.equal(validate({ ...challenge, resource: {} }).valid, false);
      assert.equal(validate({ ...challenge, ...output }).valid, false);
    });
  }
});

test("protocol and client diagnostics have a fixed vocabulary and omit inputs", () => {
  const key = "io.modelcontextprotocol/protocolVersion";
  const old = "2025-06-18", modern = "2026-07-28";
  assert.equal(mcpEnvelopeKind(old, null), "no_version_in_body");
  assert.equal(mcpEnvelopeKind(old, { [key]: old }), "legacy_version_in_modern_envelope");
  assert.equal(mcpEnvelopeKind(modern, { [key]: old }), "different_versions");
  assert.equal(mcpEnvelopeKind(modern, {}), "missing_modern_envelope");
  assert.equal(mcpEnvelopeKind(undefined, { [key]: modern }), "missing_version_header");
  assert.equal(mcpEnvelopeKind(modern, { [key]: modern }), "modern_version_match");
  assert.equal(mcpArgumentIssue("preview_verification", {}, false, null), "invalid_preview");
  assert.equal(mcpArgumentIssue("verificar_condicoes", {}, false, false), "missing_url");
  assert.equal(mcpArgumentIssue("unknown", {}, false, null), "unadvertised_tool");
  const error = Object.assign(new Error(
    "Structured content does not match the tool's output schema: do not copy this",
  ), { code: -32602 });
  assert.equal(mcpClientDiagnostic(error), "mcp_output_schema");
  assert.equal(mcpClientDiagnostic(Object.assign(new Error("bad input"), { code: -32602 })), undefined);
  const feedback = {
    reason: "integration_error", journeyId: "test-journey", automatic: true,
    diagnostic: mcpClientDiagnostic(error),
  };
  assert.ok(conversionFeedbackInput.safeParse(feedback).success);
  assert.ok(!conversionFeedbackInput.safeParse({ ...feedback, diagnostic: error.message }).success);
  assert.ok(!conversionFeedbackInput.safeParse({ ...feedback, reason: "price" }).success);
});

test("a challenge cannot pass as a successful output in the handler", async () => {
  const success = z.object({ answer: z.string() });
  const contract = paidToolOutput(success)["~standard"];
  assert.equal(contract.validate, success["~standard"].validate);
  assert.ok((await contract.validate({ x402Version: 2, accepts: [] })).issues);
  assert.deepEqual(await contract.validate({ answer: "ok" }), { value: { answer: "ok" } });
});
