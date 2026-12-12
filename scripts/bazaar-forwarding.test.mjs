import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { x402Client } from "@x402/core/client";
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactEvmScheme as Buyer } from "@x402/evm/exact/client";
import { ExactEvmScheme as Seller } from "@x402/evm/exact/server";
import { paymentMiddleware } from "@x402/express";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import express from "express";
import { verifyTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createPaymentServer } from "../dist/bazaar-forwarding.js";

// Loopback only. No RPC, OpenAI, real wallet, or CDP credentials.
const network = "eip155:84532";
const payTo = "0x1111111111111111111111111111111111111111";
const path = "/verify-conditions";
const resource = { url: "https://seller.example" + path, description: "Test", mimeType: "application/json" };
const input = { url: "https://example.com", condicoes: ["Example page"] };
const types = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" },
    { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};

async function signed(payment, requirements) {
  const { authorization: auth, signature } = payment.payload;
  const { name, version } = requirements.extra;
  if (auth.value !== requirements.amount || auth.to !== payTo) return false;
  return verifyTypedData({
    address: auth.from, signature, types, primaryType: "TransferWithAuthorization",
    domain: { name, version, chainId: 84532, verifyingContract: requirements.asset },
    message: auth,
  }).catch(() => false);
}

async function listen(t, app) {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function fixture(t, baseline = false) {
  const calls = [];
  const used = new Set();
  const mock = express().use(express.json());
  mock.get("/supported", (_req, res) => res.json({
    kinds: [{ scheme: "exact", network, x402Version: 2 }],
    extensions: ["bazaar"], signers: {},
  }));
  mock.post(["/verify", "/settle"], async (req, res) => {
    const { paymentPayload: payment, paymentRequirements: requirements } = req.body;
    const { nonce, from: payer } = payment.payload.authorization;
    calls.push({ endpoint: req.path, payment, requirements });
    const ok = !used.has(nonce) && await signed(payment, requirements);
    if (req.path === "/verify") return res.json({ isValid: ok, payer });
    if (ok) used.add(nonce);
    return res.json({ success: ok, network, payer, transaction: "mock-receipt" });
  });
  const client = new HTTPFacilitatorClient({ url: await listen(t, mock) });
  const server = baseline
    ? new x402ResourceServer(client)
    : createPaymentServer(client, { [path]: resource });
  server.register(network, new Seller());
  await server.initialize();
  const route = {
    accepts: { scheme: "exact", network, payTo, price: "$0.05" },
    resource: resource.url, description: resource.description, mimeType: resource.mimeType,
    extensions: declareDiscoveryExtension({
      bodyType: "json", input,
      inputSchema: {
        type: "object", properties: {
          url: { type: "string" }, condicoes: { type: "array", items: { type: "string" } },
        }, required: ["url", "condicoes"],
      },
      output: { example: { result: true } },
    }),
  };
  let executions = 0;
  const app = express().use(express.json());
  app.use(paymentMiddleware({ ["POST " + path]: route }, server));
  app.post(path, (_req, res) => { executions++; res.json({ result: true }); });
  const url = await listen(t, app) + path;
  const post = (payment) => fetch(url, {
    method: "POST", body: JSON.stringify(input),
    headers: {
      "Content-Type": "application/json",
      ...(payment && { "payment-signature": encodePaymentSignatureHeader(payment) }),
    },
  });
  const unpaid = await post();
  assert.equal(unpaid.status, 402);
  const challenge = decodePaymentRequiredHeader(unpaid.headers.get("payment-required"));
  assert.deepEqual(challenge.resource, resource);
  assert.ok(challenge.extensions.bazaar.info);
  assert.equal(calls.length, 0);
  const buyer = new x402Client().register(network, new Buyer(privateKeyToAccount(generatePrivateKey())));
  async function minimal() {
    const { x402Version, accepted, payload } = await buyer.createPaymentPayload(challenge);
    return { x402Version, accepted, payload };
  }
  return { calls, post, challenge, minimal, executions: () => executions };
}

for (const baseline of [true, false]) {
  test(baseline ? "control reproduces omitted hints" : "REST forwards only omitted hints", async t => {
    const { calls, post, challenge, minimal } = await fixture(t, baseline);
    for (const flags of [0, 1, 2, 3, 4]) {
      const payment = await minimal();
      if (flags & 1) payment.resource = { ...resource, description: "Client description" };
      if (flags !== 4) payment.extensions = { custom: { keep: true } };
      if (flags & 2) payment.extensions.bazaar = challenge.extensions.bazaar;
      assert.ok(await signed(payment, challenge.accepts[0]));
      calls.length = 0;
      const response = await post(payment);
      assert.equal(response.status, 200);
      assert.deepEqual(calls.map(c => c.endpoint), ["/verify", "/settle"]);
      for (const c of calls) {
        assert.deepEqual(c.payment.payload, payment.payload);
        assert.deepEqual(c.payment.accepted, payment.accepted);
        assert.deepEqual(c.requirements, challenge.accepts[0]);
        assert.ok(await signed(c.payment, c.requirements));
        assert.deepEqual(c.payment.extensions?.custom, payment.extensions?.custom);
        assert.deepEqual(c.payment.resource, payment.resource ?? (baseline ? undefined : resource));
        assert.deepEqual(c.payment.extensions?.bazaar,
          baseline ? payment.extensions?.bazaar : challenge.extensions.bazaar);
      }
    }
  });
}

test("mismatched terms, invalid signatures and replay cannot run the handler", async t => {
  const { calls, post, minimal, executions } = await fixture(t);
  const good = await minimal();
  for (const [field, value] of Object.entries({
    amount: "1", network: "eip155:1", asset: payTo, payTo: good.accepted.asset,
  })) {
    const changed = structuredClone(good);
    changed.accepted[field] = value;
    assert.equal((await post(changed)).status, 402, field);
  }
  assert.equal(calls.length, 0);
  const invalid = structuredClone(good);
  invalid.payload.signature = (await minimal()).payload.signature;
  assert.equal((await post(invalid)).status, 402);
  assert.equal(executions(), 0);
  assert.equal((await post(good)).status, 200);
  assert.equal((await post(good)).status, 402);
  assert.equal(executions(), 1);
  assert.equal(calls.filter(c => c.endpoint === "/settle").length, 1);
});

test("retains the SDK extension echo check before the facilitator", async t => {
  for (const baseline of [true, false]) {
    const { calls, post, challenge, minimal, executions } = await fixture(t, baseline);
    const changed = await minimal();
    changed.resource = resource;
    changed.extensions = structuredClone(challenge.extensions);
    changed.extensions.bazaar.info.input.body.url = "https://example.org";
    const response = await post(changed);
    assert.equal(response.status, 402);
    const rejection = decodePaymentRequiredHeader(response.headers.get("payment-required"));
    assert.equal(rejection.error, "extension_echo_mismatch");
    assert.equal(calls.length, 0);
    assert.equal(executions(), 0);
  }
});

test("does not attach this route's hints to an unrelated client resource", async t => {
  for (const baseline of [true, false]) {
    const { calls, post, minimal } = await fixture(t, baseline);
    const other = await minimal();
    other.resource = { url: "https://other.example/other" };
    assert.equal((await post(other)).status, 200);
    assert.equal(calls.length, 2);
    for (const c of calls) assert.deepEqual(c.payment, other);
  }
});
