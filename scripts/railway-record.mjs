// Railway's deploy API returns key/value pairs. Strings (including the
// event name) may be JSON-quoted. Decode one layer, never parse arbitrary
// request data as telemetry, and never coerce "false" with Boolean().
function scalar(value) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (text.startsWith('"') || /^(true|false|null|-?\d+)$/.test(text)) {
    try { return JSON.parse(text); } catch { /* unquoted text */ }
  }
  return value;
}

export function normalizeRailwayRecord(line) {
  if (!line || typeof line !== "object" || Array.isArray(line)) return {};
  let data = {};
  if (typeof line.message === "string" && line.message.trimStart().startsWith("{")) {
    try {
      const parsed = JSON.parse(line.message);
      if (typeof parsed?.event === "string") data = parsed;
    } catch { /* ordinary log message */ }
  }
  const attributes = line.attributes;
  if (attributes && typeof attributes === "object") {
    const pairs = Array.isArray(attributes) ? attributes : Object.entries(attributes)
      .map(([key, value]) => ({ key, value }));
    const fields = Object.fromEntries(pairs
      .filter(pair => typeof pair?.key === "string" && Object.hasOwn(pair, "value"))
      .map(({ key, value }) => [key, scalar(value)]));
    data = { ...data, ...fields };
  }
  const { attributes: unused, ...outer } = line;
  if (data.event) delete outer.message;
  // The Railway timestamp defines block membership, including at a boundary.
  return { ...data, ...outer };
}

export const paidTools = new Set(["consultar_ia", "analisar_url", "verificar_condicoes"]);
export const isOk = r => r.status >= 200 && r.status < 300;
export const isRest = r => r.path === "/analyze" || r.path === "/verify-conditions";
// Streamable HTTP permits 405 on the optional GET stream. Keep this transport
// response visible without attributing a failed RPC to a client.
export const isMcpGet405 = r => r.path === "/mcp" && r.method === "GET" &&
  (r.status ?? r.httpStatus) === 405 && !r.mcpJsonRpcMethod && !r.mcpPaymentPayloadPresent;

// Use explicit positive evidence on ONE finished request. A paid_success
// label can also mean success_without_settlement_header on older servers.
// Node's response finish is not a client acknowledgement.
export function paidResponseFinished(r) {
  if (r.event !== "http_request" || !isOk(r) || r.deliveryOutcome !== "response_finished"
      || r.method !== "POST") return false;
  if (r.path === "/mcp") {
    return r.mcpJsonRpcMethod === "tools/call" && paidTools.has(r.mcpToolName)
      && r.mcpPaymentPayloadPresent === true && r.mcpPaymentVerified === true
      && r.mcpExecutionSucceeded === true && r.mcpSettlementSucceeded === true
      && r.mcpPaymentOutcome === "settled";
  }
  return isRest(r) && r.paymentSignaturePresent === true && r.paymentVerified === true
    && r.executionSucceeded === true && r.paymentSettlementSucceeded === true
    && r.paymentOutcome === "settled";
}

export const aiFailures = new Set([
  "ai_no_credit", "ai_quota", "ai_spend_limit", "ai_usage_limit", "ai_model_unavailable",
  "ai_authentication", "ai_rate_limit", "ai_input_rejected", "ai_context_length", "ai_permission",
  "ai_upstream", "ai_not_found", "ai_limit_unspecified", "ai_timeout", "ai_request_error",
  "ai_connection", "ai_unclassified", "ai_output_limit", "ai_filtered", "ai_empty_output", "ai_key_missing",
]);
const executionFailures = new Set([...aiFailures, "timeout", "dns_failure", "target_blocked",
  "download_limit", "invalid_evidence", "provider_failure", "upstream_http_failure", "unknown_failure"]);

// Logs are untrusted; never group on arbitrary text or user-controlled keys.
const verificationReasons = new Set([
  "insufficient_funds", "signature_invalid", "signature_format", "signature_check_failed",
  "valid_before", "valid_after", "nonce_used", "amount_mismatch", "invalid_amount",
  "recipient_mismatch", "network_mismatch", "invalid_scheme", "requirements_mismatch",
  "invalid_payload", "invalid_version", "simulation_failed", "token_mismatch",
  "facilitator_timeout", "facilitator_response", "facilitator_access", "facilitator_limit",
  "facilitator_server", "verification_exception", "rejected_unknown", "no_verifier_detail",
]);

export function paymentCounts() {
  return {
    submitted: 0, verificationFailed: 0, verificationReasons: {}, verified: 0, executionFailed: 0,
    executionSucceeded: 0, executionFailureCategories: {}, settlementFailed: 0, settled: 0,
    successfulExecutionWithoutConfirmedSettlement: 0, paidResponsesFinished: 0,
    confirmationRequested: 0, clientConfirmed: 0,
    receiptFollowUp: { confirmed: 0, pending: 0, noObservedConfirmation: 0, untraceable: 0 },
  };
}

export function countPayment(counts, r) {
  const mcp = r.path === "/mcp";
  const outcome = mcp ? r.mcpPaymentOutcome : r.paymentOutcome;
  const executed = mcp ? r.mcpExecutionSucceeded : r.executionSucceeded;
  const settlement = mcp ? r.mcpSettlementSucceeded : r.paymentSettlementSucceeded;
  if ((mcp ? r.mcpPaymentPayloadPresent : r.paymentSignaturePresent) === true) counts.submitted++;
  if (outcome === "verification_failed") counts.verificationFailed++;
  if (outcome === "verification_failed" ||
      (r.verificationFailureCategory && ["facilitator_unavailable", "payment_middleware_error", "transport_rejected"].includes(outcome))) {
    const raw = r.verificationFailureCategory;
    const key = verificationReasons.has(raw) ? raw : raw == null ? "unknown" : "other";
    counts.verificationReasons[key] = (counts.verificationReasons[key] ?? 0) + 1;
  }
  if ((mcp ? r.mcpPaymentVerified : r.paymentVerified) === true) counts.verified++;
  if (executed === false) {
    counts.executionFailed++;
    const raw = mcp ? r.mcpExecutionErrorCategory : r.executionErrorCategory;
    const key = executionFailures.has(raw) ? raw : raw == null ? "unknown" : "other";
    const categories = counts.executionFailureCategories;
    categories[key] = (categories[key] ?? 0) + 1;
  }
  if (executed === true) counts.executionSucceeded++;
  if (outcome === "settlement_failed" || settlement === false) counts.settlementFailed++;
  if (settlement === true) counts.settled++;
  if (executed === true && settlement !== true) counts.successfulExecutionWithoutConfirmedSettlement++;
  if (paidResponseFinished(r)) {
    counts.paidResponsesFinished++;
    if (r.deliveryConfirmationRequested === true) counts.confirmationRequested++;
  }
}
