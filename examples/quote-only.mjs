// A fixed, public example, no wallet, no model call and no paid retry.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chooseVerifier } from "./checked-offer.mjs";
import { decideOffer } from "./offer-decision.mjs";

const origin = "https://mcp-x402-production.up.railway.app";
const url = new URL("/mcp", origin);
const journey = "Diogo-Smoke-" + randomUUID();
const headers = { "user-agent": "Diogo-Smoke/Offer-Quote", "x-journey-id": journey };
const input = { url: "https://example.com/", condicoes: [
  "The page explicitly identifies its purpose.", "The page gives an example for documentation."
] };
const client = new Client({ name: "Diogo-Smoke-Offer", version: "1.0.0" });
let verifier, quotes = 0;
async function unsigned(inputRequest, init) {
  const request = new Request(inputRequest, init);
  assert.equal(request.url, url.href);
  for (const name of ["authorization", "payment-signature", "x-payment"]) assert(!request.headers.has(name));
  assert(["GET", "POST"].includes(request.method));
  if (request.method === "POST") {
    const rpc = await request.clone().json();
    assert(["initialize", "notifications/initialized", "tools/list", "tools/call"].includes(rpc.method));
    if (rpc.method === "tools/call") {
      assert(!rpc.params._meta?.["x402/payment"]);
      if (rpc.params.name === "preview_verification") {
        assert(["offer_terms", "seller_trust", "policy_compliance"].includes(rpc.params.arguments.useCase));
      } else {
        assert(verifier && rpc.params.name === verifier);
        assert.deepEqual(rpc.params.arguments, input);
        assert.equal(++quotes, 1);
      }
    }
  }
  for (const [k,v] of Object.entries(headers)) request.headers.set(k,v);
  return fetch(request, { redirect: "error", signal: AbortSignal.timeout(15000) });
}
try {
  await client.connect(new StreamableHTTPClientTransport(url, {fetch: unsigned}));
  const { tools } = await client.listTools();
  verifier = chooseVerifier(tools);
  assert(verifier, "No unique verification contract");
  for (const useCase of ["offer_terms","seller_trust","policy_compliance"]) {
    const result = await client.callTool({ name: "preview_verification", arguments: { useCase } });
    const demo = result.structuredContent;
    assert(!result.isError && demo.kind === "static_example" && demo.useCase === useCase);
    assert(demo.paymentRequired === false && demo.openAiUsed === false && demo.liveRequestPerformed === false);
    assert.equal(demo.paidTool, verifier);
    assert.equal(demo.price, "$0.05");
    const example = decideOffer(demo.exampleInput.condicoes, demo.exampleOutput);
    console.log("Illustrative decision only",useCase,example.action,example.reasons.map(r=>r.status));
  }
  const preflight = await fetch(origin + "/preflight/mcp", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({toolName:verifier, arguments:input})
  });
  assert(preflight.ok);
  const ready = await preflight.json();
  assert(ready.ready && ready.target?.toolName === verifier && ready.target?.url === url.href);
  assert.equal(ready.journey?.id, journey);
  assert.equal(ready.payment.price, "$0.05");
  const result = await client.callTool({name: verifier, arguments: input});
  const q = result.structuredContent;
  assert(result.isError && q.x402Version === 2 && q.resource.url === url.href);
  assert.deepEqual(JSON.parse(result.content[0].text), q);
  assert.equal(q.extensions.bazaar.info.input.toolName,verifier);
  assert.equal(q.accepts.length,1);
  const terms = q.accepts[0];
  assert.equal(terms.network,"eip155:8453");
  assert.equal(terms.scheme,"exact");
  assert.equal(terms.asset.toLowerCase(), "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913");
  assert.equal(terms.amount,"50000");
  assert.equal(quotes,1);
  console.log("Selected",verifier,"0.05 USDC on Base. Stopped at the quote. No payment.");
} finally {
  await client.close();
}
