import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { analyzeFiles } from "./analyze-railway-ndjson.mjs";

test("separates quotes, unsuccessful submissions and linked discovery", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "mcp-")), "mcp.ndjson");
  function row(second, fields) {
    return {
      timestamp: new Date(Date.UTC(2026, 11, 12, 0, 0, second)).toISOString(),
      event: "http_request", path: "/mcp", status: 200, method: "POST",
      requestId: String(second), clientFingerprint: "a", sourceFingerprint: "b",
      journeyId: "test-client", journeyIdSource: "client", ...fields,
    };
  }
  const list = { mcpJsonRpcMethod: "tools/list" };
  const quote = {
    mcpJsonRpcMethod: "tools/call", mcpToolName: "consultar_ia",
    mcpArgumentsValid: true, mcpChallengeIssued: true,
  };
  const rows = [
    row(0, list), row(1, quote), row(1, quote),
    row(2, { ...quote, journeyIdSource: "server" }),
    row(3, { ...quote, mcpChallengeIssued: false, mcpPaymentPayloadPresent: true,
      mcpPaymentVerified: false, mcpPaymentOutcome: "verification_failed",
      funnelStage: "mcp_payment_verification_failed" }),
    row(4, { ...list, status: 400, mcpHandlerErrorCode: -32022,
      mcpEnvelopeKind: "legacy_version_in_modern_envelope" }),
    row(5, list), row(6, list),
    row(7, { event: "conversion_feedback", reason: "integration_error",
      diagnostic: "mcp_output_schema" }),
    { message: JSON.stringify(row(607, quote)) },
  ];
  await writeFile(file, rows.map(JSON.stringify).join("\n"));
  const { summary, journeys } = await analyzeFiles([file], { since: rows[1].timestamp });
  const m = summary.mcp;
  assert.equal(m.quotes, 3);
  assert.equal(m.listByJourney, 1);
  assert.equal(m.listByFingerprintOnly, 1);
  assert.equal(m.noLinkedList, 1);
  assert.equal(m.submitted, 1);
  assert.equal(m.verificationFailed, 1);
  assert.equal(m.verified, 0);
  assert.equal(m.listings, 2);
  assert.equal(m.sameSourceListSuccessWithin10s, 1);
  assert.equal(m.mixedVersionEnvelopes, 1);
  assert.equal(m.clientReports.mcp_output_schema, 1);
  assert.ok(journeys.some(j => j.stages.includes("challenge_402")));
  assert.ok(journeys.every(j => !j.stages.includes("payment_verification")));
});

test("covers every line, filters by time, separates traffic and reconstructs the funnel", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-x402-logs-"));
  const file = join(directory, "sample.ndjson");
  const lines = [
    JSON.stringify({ timestamp: "2026-08-22T16:30:00.000Z", userAgent: "Mozilla/5.0", path: "/.well-known/x402" }),
    "",
    "not-json",
    JSON.stringify({ timestamp: "2026-08-22T16:32:00.000Z", userAgent: "Diogo-Smoke-1", journeyId: "Diogo-1", path: "/agents.json" }),
    JSON.stringify({ timestamp: "2026-08-22T16:32:10.000Z", userAgent: "RailwayHealthcheck/1.0", path: "/health", status: 200 }),
    JSON.stringify({ timestamp: "2026-08-22T16:33:00.000Z", userAgent: "Smithery Indexer", path: "/mcp", method: "POST" }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:00.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", path: "/.well-known/x402" }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:10.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", path: "/preflight/mcp", method: "POST", status: 200, validated: true }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:20.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", status: 402, message: "Payment Required" }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:30.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", event: "payment_signature_received" }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:40.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", event: "payment_verified" }),
    JSON.stringify({ timestamp: "2026-08-22T16:34:50.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", event: "execution_started" }),
    JSON.stringify({ timestamp: "2026-08-22T16:35:00.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", event: "delivery_success" }),
    JSON.stringify({ timestamp: "2026-08-22T16:35:10.000Z", userAgent: "Mozilla/5.0", journeyId: "external-1", path: "/feedback", event: "feedback_received" }),
    JSON.stringify({ message: "valid JSON without timestamp" }),
  ];
  await writeFile(file, `${lines.join("\n")}\n`, "utf8");

  const report = await analyzeFiles([file], { since: "2026-08-22T16:31:22.401228537Z" });
  const coverage = report.coverage.files[0];

  assert.equal(report.coverage.coveragePercent, 100 * 12 / 14);
  assert.equal(coverage.totalLines, lines.length);
  assert.equal(coverage.emptyLines, 1);
  assert.equal(coverage.invalidLines, 1);
  assert.equal(coverage.validJsonLines, 13);
  assert.equal(coverage.beforeSinceLines, 1);
  assert.equal(coverage.timelessValidLinesExcluded, 1);
  assert.equal(coverage.firstTimestamp, "2026-08-22T16:30:00.000Z");
  assert.equal(coverage.lastTimestamp, "2026-08-22T16:35:10.000Z");

  assert.equal(report.summary.categories.own_test, 1);
  assert.equal(report.summary.categories.railway_healthcheck, 1);
  assert.equal(report.summary.categories.probe_or_indexer, 1);
  assert.equal(report.summary.potentialExternalJourneys, 1);
  assert.equal(report.summary.validIntentJourneys, 1);
  assert.equal(report.summary.reachedPaymentChallenge, 1);
  assert.equal(report.summary.signedPayment, 1);
  assert.equal(report.summary.verifiedPayment, 1);
  assert.equal(report.summary.completedPurchases, null);
  assert.equal(report.summary.paidResponseJourneys, 0);
  assert.equal(report.summary.feedbackJourneys, 1);
  assert.equal(report.summary.externalVisitors, null);

  const external = report.journeys.find((journey) => journey.id === "journey:external-1");
  assert.deepEqual(external.stages, [
    "discovery",
    "preflight",
    "valid_request",
    "challenge_402",
    "payment_signature",
    "payment_verification",
    "execution",
    "feedback",
  ]);
  assert.equal(external.stoppedAt, "feedback");
});

test("does not count an isolated 402 as valid intent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-x402-logs-"));
  const file = join(directory, "isolated-402.ndjson");
  await writeFile(
    file,
    `${JSON.stringify({ timestamp: "2026-08-26T01:00:00Z", userAgent: "Mozilla/5.0", journeyId: "external-402", status: 402 })}\n`,
    "utf8",
  );

  const report = await analyzeFiles([file]);
  assert.equal(report.summary.reachedPaymentChallenge, 1);
  assert.equal(report.summary.validIntentJourneys, 0);
  assert.equal(report.journeys[0].stoppedAt, "unclassified");
});

test("reads structured lifecycle data embedded in a Railway message field", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-x402-logs-"));
  const file = join(directory, "railway-wrapper.ndjson");
  const lifecycle = {
    timestamp: "2026-08-26T02:00:00Z",
    event: "http_request",
    journeyId: "external-embedded",
    userAgent: "Mozilla/5.0 (compatible external client)",
    path: "/mcp",
    method: "POST",
    mcpJsonRpcMethod: "tools/call",
    mcpToolName: "consultar_ia",
    mcpSettlementSucceeded: true,
    deliveryOutcome: "response_finished",
    status: 200,
    mcpArgumentsValid: true,
    mcpPaymentPayloadPresent: true,
    mcpPaymentVerified: true,
    mcpExecutionSucceeded: true,
    mcpPaymentOutcome: "settled",
    funnelStage: "mcp_paid_success",
  };
  await writeFile(
    file,
    `${JSON.stringify({ timestamp: "2026-08-26T02:00:01Z", message: JSON.stringify(lifecycle) })}\n`,
    "utf8",
  );

  const report = await analyzeFiles([file]);
  assert.equal(report.summary.validIntentJourneys, 1);
  assert.equal(report.summary.signedPayment, 1);
  assert.equal(report.summary.verifiedPayment, 1);
  assert.equal(report.summary.completedPurchases, null);
  assert.equal(report.summary.paidResponseJourneys, 1);
  assert.equal(report.summary.mcp.paidResponsesFinished, 1);
  assert.deepEqual(report.journeys[0].stages, [
    "valid_request",
    "payment_signature",
    "payment_verification",
    "execution",
    "settlement",
    "success",
  ]);
});

test("joins Railway HTTP rows to app rows and does not treat server journey IDs as visitors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-x402-logs-"));
  const appFile = join(directory, "app.ndjson");
  const httpFile = join(directory, "http.ndjson");
  const appRows = [
    {
      timestamp: "2026-08-26T03:00:00Z",
      event: "http_request",
      journeyId: "server-request-1",
      journeyIdSource: "server",
      clientFingerprint: "client-a",
      sourceFingerprint: "source-a",
      railwayRequestId: "edge-1",
      requestId: "internal-1",
      userAgent: "CoinbaseBazaarDiscovery/1.0",
      path: "/.well-known/x402",
      status: 200,
    },
    {
      timestamp: "2026-08-26T03:10:00Z",
      event: "http_request",
      journeyId: "server-request-2",
      journeyIdSource: "server",
      clientFingerprint: "client-a",
      sourceFingerprint: "source-a",
      railwayRequestId: "edge-2",
      requestId: "internal-2",
      userAgent: "CoinbaseBazaarDiscovery/1.0",
      path: "/openapi.json",
      status: 200,
    },
  ];
  const httpRows = [
    { timestamp: "2026-08-26T03:00:00.010Z", requestId: "edge-1", clientUa: "CoinbaseBazaarDiscovery/1.0", path: "/.well-known/x402", httpStatus: 200 },
    { timestamp: "2026-08-26T03:10:00.010Z", requestId: "edge-2", clientUa: "CoinbaseBazaarDiscovery/1.0", path: "/openapi.json", httpStatus: 200 },
  ];
  await writeFile(appFile, `${appRows.map(JSON.stringify).join("\n")}\n`, "utf8");
  await writeFile(httpFile, `${httpRows.map(JSON.stringify).join("\n")}\n`, "utf8");

  const report = await analyzeFiles([appFile, httpFile]);

  assert.equal(report.summary.categories.probe_or_indexer, 1);
  assert.equal(report.summary.potentialExternalJourneys, 0);
  assert.equal(report.summary.requests.total, 2);
  assert.equal(report.summary.requests.categories.probe_or_indexer, 2);
  assert.equal(report.summary.correlation.correlatedRequests, 2);
  assert.equal(report.summary.correlation.joinedAppAndHttpRequests, 2);
  assert.equal(report.journeys[0].eventCount, 4);
});

test("counts only accepted normalized feedback, not invalid feedback probes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mcp-x402-logs-"));
  const file = join(directory, "feedback.ndjson");
  const rows = [
    {
      timestamp: "2026-08-26T03:00:00Z",
      event: "http_request",
      userAgent: "Mozilla/5.0",
      journeyId: "invalid-feedback",
      journeyIdSource: "client",
      path: "/feedback",
      method: "POST",
      status: 400,
    },
    {
      timestamp: "2026-08-26T03:05:00Z",
      event: "conversion_feedback",
      userAgent: "Mozilla/5.0",
      journeyId: "accepted-feedback",
      journeyIdSource: "client",
      path: "/feedback",
      method: "POST",
      status: 202,
      reason: "other",
    },
  ];
  await writeFile(file, `${rows.map(JSON.stringify).join("\n")}\n`, "utf8");

  const report = await analyzeFiles([file]);
  const invalid = report.journeys.find((journey) => journey.id === "journey:invalid-feedback");
  const accepted = report.journeys.find((journey) => journey.id === "journey:accepted-feedback");

  assert.equal(report.summary.feedbackJourneys, 1);
  assert.equal(invalid.stages.includes("feedback"), false);
  assert.equal(accepted.stages.includes("feedback"), true);
});

function instant(second) {
  return new Date(Date.UTC(2026, 11, 12, 0, 0, second)).toISOString();
}

function request(second, fields = {}) {
  return {
    timestamp: instant(second), event: "http_request", method: "POST",
    requestId: "private-" + second, path: "/mcp", status: 200,
    clientFingerprint: "private-client", sourceFingerprint: "private-source",
    mcpJsonRpcMethod: "tools/call", mcpToolName: "consultar_ia", ...fields,
  };
}

const challenge = { mcpChallengeIssued: true, mcpPaymentPayloadPresent: false };
const submitted = { mcpPaymentPayloadPresent: true, mcpPaymentOutcome: "verification_failed" };

async function aggregate(rows, options = {}) {
  const file = join(await mkdtemp(join(tmpdir(), "private-test-")), "private.ndjson");
  await writeFile(file, rows.map(JSON.stringify).join("\n"));
  const result = await analyzeFiles([file], { summaryOnly: true, ...options });
  assert.equal(Object.hasOwn(result, "journeys"), false);
  assert.doesNotMatch(JSON.stringify(result), /private-|private\.ndjson/);
  return result;
}

test("decodes Railway get_logs pairs, map attributes and printed JSON, without double counting", async () => {
  function railway(row) {
    return { timestamp: row.timestamp, message: "", attributes: Object.entries(row)
      .map(([key, value]) => ({ key, value: JSON.stringify(value) })) };
  }
  const q = request(1, { ...challenge, userAgent: "Diogo-Smoke/test", mcpHandlerReached: true });
  const result = await aggregate([
    railway(q), railway(q), railway({ ...q, event: "mcp_payment_challenge" }),
    { timestamp: instant(2), attributes: { event: '"http_request"', path: '"/mcp"',
      status: "200", mcpJsonRpcMethod: '"tools/call"', mcpHandlerReached: "false",
      mcpToolName: '"preview_verification"', mcpChallengeIssued: "false", mcpArgumentIssue: '"invalid_preview"' } },
    { timestamp: instant(3), message: JSON.stringify(request(3, { ...challenge, userAgent: "Probe/1" })) },
    { timestamp: instant(3), httpStatus: 200, path: "/mcp", mcpChallengeIssued: true },
  ]);
  const m = result.summary.mcp;
  assert.equal(m.calls, 3);
  assert.equal(m.quotes, 2);
  assert.equal(m.submitted, 0);
  assert.equal(m.previewsNotReached, 1);
  assert.equal(m.argumentIssues.invalid_preview, 1);
  assert.equal(m.ownTestQuotes, 1);
  assert.equal(m.byTraffic.automation.quotes, 1);
  assert.equal(m.coverage.duplicateEvents, 1);
  assert.equal(m.coverage.lifecycleChallenges, 1);
  assert.equal(m.coverage.challengeComparison, "mismatch");
  assert.deepEqual(result.coverage.archiveWarnings, ["check_challenge_pairing"]);
  assert.equal(m.coverage.missingChallengeFlag, 0);
  assert.equal(result.coverage.coveragePercent, 100);
});

test("reconciles an independent challenge signal, marks unknown fields and counts interrupted requests", async () => {
  const rows = [
    request(0, challenge), request(0, { event: "mcp_payment_challenge" }),
    request(1, { mcpToolName: "private-unknown" }),
    request(2, { mcpToolName: "preview_verification" }),
    request(3, { event: "request_aborted" }), request(4, { event: "request_parse_error" }),
    request(5, { mcpJsonRpcMethod: "server/discover", status: 400, mcpHandlerErrorCode: -32022,
      mcpProtocolVersion: "private-version", mcpEnvelopeKind: "other_version" }),
    request(6, { mcpJsonRpcMethod: "private-method", status: 400, mcpHandlerErrorCode: -32020,
      mcpProtocolVersion: "2026-07-28", mcpMethodHeaderPresent: false, mcpEnvelopeKind: "private-value" }),
    request(7, { mcpJsonRpcMethod: null }),
  ];
  const m = (await aggregate(rows)).summary.mcp;
  assert.equal(m.coverage.challengeComparison, "aligned");
  assert.equal(m.coverage.postMissingMethod, 1);
  assert.equal(m.coverage.missingChallengeFlag, 2);
  assert.equal(m.missingHandlerFlag, 1);
  assert.equal(m.abortedBeforeFinish, 1);
  assert.equal(m.malformedJson, 1);
  assert.equal(m.versionRejections, 0);
  assert.equal(m.versionRejectionsAllMethods, 1);
  assert.equal(m.missingMethodHeaderOnModernRequests, 1);
  assert.equal(m.headerErrors, 1);
  assert.equal(m.rejectedMethods["server/discover"], 1);
  assert.equal(m.unknownToolOrMissingName, 1);
});

test("archive check catches equal totals with different requests, missing data and missing application rows", async () => {
  const flag = request(0, challenge);
  const event = request(1, { event: "mcp_payment_challenge" });
  const mismatch = await aggregate([flag, event]);
  assert.equal(mismatch.summary.mcp.coverage.matchedChallengeIds, 0);
  assert.deepEqual(mismatch.coverage.archiveWarnings, ["check_challenge_pairing"]);
  const complete = await aggregate([flag, { ...event, requestId: flag.requestId }]);
  assert.equal(complete.summary.mcp.coverage.matchedChallengeIds, 1);
  assert.deepEqual(complete.coverage.archiveWarnings, []);
  const missing = await aggregate([request(1, { mcpJsonRpcMethod: undefined }), request(2)]);
  assert.deepEqual(missing.coverage.archiveWarnings, ["missing_rpc_field", "missing_challenge_flag"]);
  const empty = await aggregate([{ timestamp: instant(1), httpStatus: 200 }, {}]);
  assert.deepEqual(empty.coverage.archiveWarnings, ["unparsed_lines", "no_application_requests"]);
});

test("matches the same tool across an exclusive boundary without counting the tail or the warmup", async () => {
  const journey = { journeyIdSource: "client", journeyId: "private-a" };
  const rows = [
    request(0, { ...journey, mcpJsonRpcMethod: "tools/list" }),
    request(1, { ...journey, mcpToolName: "preview_verification", mcpHandlerReached: false }),
    request(2, { ...journey, ...challenge }),
    request(3, { ...challenge, mcpToolName: "analisar_url" }),
    request(4, { ...submitted, ...journey }),
    request(5, { ...submitted, mcpToolName: "analisar_url" }),
    request(6, { ...submitted, ...journey }),
  ];
  const m = (await aggregate(rows.reverse(), { since: instant(2), until: instant(4) })).summary.mcp;
  assert.equal(m.listings, 0);
  assert.equal(m.listByJourney, 1);
  assert.equal(m.calls, 2);
  assert.equal(m.quotesAfter.previewNotReached, 2);
  assert.equal(m.submitted, 0);
  assert.deepEqual(m.followUp, { journey: 1, fingerprintOnly: 1, ambiguous: 0,
    pending: 0, untraceable: 0, noObservedSubmission: 0 });
  await assert.rejects(aggregate(rows, { until: instant(3), since: instant(3) }), /later/);
});

test("separates conflicting journeys, probes, wrong tools, ambiguous retries, missing keys and open windows", async () => {
  const rows = [
    request(0, { ...challenge, journeyIdSource: "client", journeyId: "private-x" }),
    request(1, { ...submitted, journeyIdSource: "client", journeyId: "private-y" }),
    request(2, { ...submitted, userAgent: "Diogo-Smoke/test" }),
    request(3, { ...submitted, mcpToolName: "analisar_url" }),
    request(4, { ...challenge, clientFingerprint: null, journeyIdSource: "server", journeyId: "private-x" }),
    request(610, challenge), request(611, challenge), request(612, submitted),
    request(613, challenge),
  ];
  const m = (await aggregate(rows)).summary.mcp;
  assert.deepEqual(m.followUp, { journey: 0, fingerprintOnly: 0, ambiguous: 2,
    pending: 1, untraceable: 1, noObservedSubmission: 1 });
  assert.equal(m.byTraffic.ownTest.submitted, 1);
  assert.equal(m.byTool.analisar_url.submitted, 1);
  assert.equal(m.byTraffic.unclassified.verificationFailed, 3);
});

test("distinguishes preview use, invalid arguments and technical recovery from a payment", async () => {
  const rows = [
    request(0, { mcpToolName: "preview_verification", mcpHandlerReached: true, mcpExecutionSucceeded: true }),
    request(1, { mcpArgumentsValid: false, mcpArgumentIssue: "invalid_prompt" }),
    request(2, challenge),
    request(3, { ...submitted, mcpPaymentErrorCategory: "requirements_mismatch" }),
    request(4, { ...submitted, mcpPaymentErrorCategory: "private-text" }),
    request(5, submitted),
  ];
  const m = (await aggregate(rows)).summary.mcp;
  assert.equal(m.argumentIssues.invalid_prompt, 1);
  assert.equal(m.previewsReached, 1);
  assert.equal(m.executionSucceeded, 0);
  assert.equal(m.quotesAfter.invalidArgumentsSameTool, 1);
  assert.equal(m.quotesAfter.previewReached, 1);
  assert.equal(m.followUp.fingerprintOnly, 1);
  assert.deepEqual(m.verificationFailureCategories, { requirements_mismatch: 1, other: 1, unknown: 1 });
  assert.equal(m.verified, 0);
  assert.equal(m.settled, 0);
  assert.equal(m.paidResponsesFinished, 0);
});

test("provider status never invents a client request, error journey or confirmed sale", async () => {
  const check = {event:"openai_model_check", timestamp:instant(2), httpStatus:404,
    category:"ai_not_found", catalogue:"empty", configuredListed:false};
  const failure = {event:"openai_failure", timestamp:instant(3), httpStatus:404,
    requestId:"private-4", category:"ai_model_unavailable"};
  const call = request(4, {mcpPaymentPayloadPresent:true, mcpPaymentVerified:true,
    mcpExecutionSucceeded:false, mcpPaymentOutcome:"execution_failed",
    mcpExecutionErrorCategory:"ai_model_unavailable", userAgent:"Diogo-Smoke/1"});
  const feedback = {event:"conversion_feedback", timestamp:instant(5), reason:"integration_error",
    stage:"payment", requestId:"private-report"};
  const base = (await aggregate([call, feedback])).summary;
  const report = await aggregate([check, check, failure, failure, call, feedback]);
  const m = report.summary.mcp;
  assert.equal(report.coverage.applicationRequestLines, 1);
  assert.deepEqual(report.summary.requests, base.requests);
  assert.equal(report.summary.requests.total, 1);
  assert.equal(m.byTraffic.ownTest.executionFailed, 1);
  assert.deepEqual(m.executionFailureCategories, {ai_model_unavailable:1});
  assert.equal(m.settled, 0);
  assert.equal(m.paidResponsesFinished, 0);
  assert.equal(m.verificationFailed, 0);
  assert.deepEqual(m.clientErrorStages, {payment:1});
  assert.deepEqual(m.provider, {failureEvents:{ai_model_unavailable:1}, failureHttpStatus:{404:1},
    modelChecks:{ai_not_found:1}, catalogue:{empty:1}, configuredListed:0, configuredMissing:1});
});

test("historical execution failures remain unattributed and catalogue checks respect the window", async () => {
  const m = (await aggregate([
    request(0, {event:"openai_model_check", category:"model_visible"}),
    request(1, {mcpExecutionSucceeded:false, mcpPaymentVerified:true}),
    request(2, {path:"/analyze", executionSucceeded:false, executionErrorCategory:"private-mistake"}),
    request(3, {path:"/analyze", executionSucceeded:false, executionErrorCategory:"ai_quota"}),
    request(4, {event:"openai_model_check", category:"ai_not_found", catalogue:"ai_permission"}),
    request(5, {event:"openai_failure", httpStatus:429, category:"private-secret"}),
    request(6, {event:"conversion_feedback", reason:"integration_error", stage:"execution"}),
    request(7, {event:"openai_model_check", category:"model_visible"}),
  ], {since:instant(1), until:instant(7)})).summary.mcp;
  assert.deepEqual(m.executionFailureCategories, {unknown:1});
  assert.deepEqual(m.rest.executionFailureCategories, {other:1, ai_quota:1});
  assert.deepEqual(m.rest.byEndpoint["/analyze"].executionFailureCategories, {other:1, ai_quota:1});
  assert.deepEqual(m.provider.modelChecks, {ai_not_found:1});
  assert.deepEqual(m.provider.failureEvents, {other:1});
  assert.equal(m.provider.configuredMissing, 0);
  assert.deepEqual(m.clientErrorStages, {execution:1});
});

test("REST execution, settlement and finish must coexist on a verified request", async () => {
  const base = { path: "/verify-conditions", paymentSignaturePresent: true, paymentVerified: true,
    paymentOutcome: "settled", paymentSettlementSucceeded: true, executionSucceeded: true,
    deliveryOutcome: "response_finished", userAgent: "Mozilla/5.0", funnelStage: "paid_success" };
  const rows = [
    request(0, { ...base, paymentSettlementSucceeded: null, paymentOutcome: "success_without_settlement_header" }),
    request(1, { ...base, paymentSettlementSucceeded: false, paymentOutcome: "settlement_failed" }),
    request(2, { ...base, deliveryOutcome: "connection_closed_before_finish" }),
    request(3, { ...base, executionSucceeded: false }),
    request(4, { ...base, status: 500 }), request(5, { ...base, paymentVerified: false }),
    request(6, { ...base, paymentSignaturePresent: false }),
    request(7, base), request(7, base), request(8, { ...base, event: "request_aborted" }),
    request(9, { ...base, paymentOutcome: "challenge_issued", status: 402, paymentSignaturePresent: false,
      paymentVerified: false, executionSucceeded: null, paymentSettlementSucceeded: null }),
  ];
  const { summary } = await aggregate(rows);
  const rest = summary.mcp.rest;
  assert.equal(rest.paidResponsesFinished, 1);
  assert.equal(rest.abortedBeforeFinish, 1);
  assert.equal(rest.quotes, 1);
  assert.equal(rest.successfulExecutionWithoutConfirmedSettlement, 2);
  assert.equal(rest.settlementFailed, 1);
  assert.equal(summary.completedPurchases, null);
  assert.equal(summary.paidResponseJourneys, 1);
});

const optedMcp = {
  deliveryConfirmationRequested: true, deliveryOutcome: "response_finished",
  mcpChallengeIssued: false, mcpPaymentPayloadPresent: true, mcpPaymentVerified: true,
  mcpExecutionSucceeded: true, mcpSettlementSucceeded: true, mcpPaymentOutcome: "settled",
  journeyIdSource: "client", journeyId: "private-journey",
};
function receipt(second, original, overrides = {}) {
  return {
    timestamp: instant(second), event: "delivery_confirmed",
    requestId: "private-ack-" + second, paidRequestId: "private-" + original, ...overrides,
  };
}

test("binds voluntary reports to per-request paid evidence and attributes them once", async () => {
  const rows = [
    receipt(5, 2), receipt(5, 2), receipt(8, 2),
    request(2, { ...optedMcp, userAgent: "Diogo-Smoke/1.2.12" }),
    request(1, { ...optedMcp, mcpToolName: "analisar_url", userAgent: "Smithery Indexer" }),
    request(3, { path: "/verify-conditions", paymentSignaturePresent: true,
      paymentVerified: true, executionSucceeded: true, paymentSettlementSucceeded: true,
      paymentOutcome: "settled", deliveryOutcome: "response_finished",
      deliveryConfirmationRequested: true, userAgent: "Diogo-REST-Verify/1.2.12" }),
    { timestamp: instant(4), attributes: Object.entries(receipt(4, 3))
      .map(([key, value]) => ({ key, value: JSON.stringify(value) })) },
    { message: JSON.stringify(receipt(6, 1)) },
  ];
  const { summary, coverage } = await aggregate(rows);
  const m = summary.mcp;
  assert.equal(m.clientConfirmed, 2);
  assert.equal(m.confirmationRequested, 2);
  assert.equal(m.receiptFollowUp.confirmed, 2);
  assert.equal(m.byTraffic.ownTest.clientConfirmed, 1);
  assert.equal(m.byTraffic.automation.clientConfirmed, 1);
  assert.equal(m.byTool.analisar_url.clientConfirmed, 1);
  assert.equal(m.byTool.consultar_ia.clientConfirmed, 1);
  assert.equal(m.rest.confirmationRequested, 1);
  assert.equal(m.rest.clientConfirmed, 1);
  assert.equal(m.rest.byEndpoint["/verify-conditions"].clientConfirmed, 1);
  assert.equal(m.rest.byTraffic.unclassified.clientConfirmed, 1);
  assert.equal(m.coverage.duplicateEvents, 1);
  assert.equal(m.coverage.duplicateReceipts, 1);
  assert.deepEqual(coverage.archiveWarnings, ["check_delivery_pairing"]);
  assert.equal(summary.completedPurchases, null);
});

test("discounts unsigned, failed, unrequested, expired, missing and misordered reports", async () => {
  const rows = [
    request(0, { ...challenge, deliveryConfirmationRequested: true }), receipt(8, 0),
    request(1, { ...optedMcp, mcpPaymentVerified: false }), receipt(9, 1),
    request(2, { ...optedMcp, mcpSettlementSucceeded: false }), receipt(10, 2),
    request(3, { ...optedMcp, deliveryConfirmationRequested: undefined }), receipt(11, 3),
    request(4, optedMcp), receipt(604, 4),
    request(5, optedMcp), receipt(1, 5), receipt(12, 5, { requestId: "private-5" }),
    request(6, { ...optedMcp, requestId: undefined, railwayRequestId: "private-6" }),
    receipt(13, 6), receipt(14, 7, { paidRequestId: null, journeyId: "private-journey" }),
    request(30, optedMcp), receipt(15, 30, { requestId: undefined }),
    request(31, { ...optedMcp, event: "conversion_feedback", reason: "delivery_received" }),
    request(32, { path: "/feedback", status: 202 }),
  ];
  const { summary, coverage } = await aggregate(rows);
  assert.equal(summary.mcp.clientConfirmed, 0);
  assert.equal(summary.mcp.rest.clientConfirmed, 0);
  assert.equal(summary.mcp.coverage.unmatchedReceipts, 10);
  assert.equal(summary.mcp.coverage.missingPaidRequestId, 1);
  assert.equal(summary.mcp.confirmationRequested, 4);
  assert.deepEqual(summary.mcp.receiptFollowUp,
    { confirmed: 0, pending: 2, noObservedConfirmation: 1, untraceable: 1 });
  assert.ok(coverage.archiveWarnings.includes("check_delivery_pairing"));
  assert.equal(summary.completedPurchases, null);
});

test("uses a ten-minute margin but counts an acknowledgement in exactly one reporting window", async () => {
  const rows = [request(0, optedMcp), receipt(599, 0), request(600, optedMcp), receipt(600, 600)];
  const left = (await aggregate(rows, { since: instant(0), until: instant(599) })).summary.mcp;
  const right = (await aggregate(rows, { since: instant(599), until: instant(601) })).summary.mcp;
  assert.equal(left.clientConfirmed, 0);
  assert.equal(left.receiptFollowUp.confirmed, 1);
  assert.equal(right.clientConfirmed, 2);
  assert.equal(right.receiptFollowUp.confirmed, 1);
  assert.equal(right.coverage.unmatchedReceipts, 0);
  const pending = (await aggregate(rows.slice(0, 1))).summary.mcp;
  assert.equal(pending.receiptFollowUp.pending, 1);
  assert.equal(pending.receiptFollowUp.noObservedConfirmation, 0);
});

test("ignores free-text claims and follows the last observed stage after recovery", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "mcp-")), "recovery.ndjson");
  const rows = [
    request(0, { mcpArgumentsValid: false, mcpArgumentIssue: "invalid_prompt",
      userAgent: "Mozilla/5.0 payment_verified", message: "x-payment execution_success feedback_stored" }),
    request(1, { ...challenge, mcpArgumentsValid: true, userAgent: "Mozilla/5.0 payment_verified" }),
  ];
  await writeFile(file, rows.map(JSON.stringify).join("\n"));
  const { summary, journeys } = await analyzeFiles([file]);
  assert.equal(journeys.length, 1);
  assert.equal(journeys[0].stoppedAt, "challenge_402");
  assert.equal(summary.signedPayment, 0);
  assert.equal(summary.verifiedPayment, 0);
  assert.equal(summary.funnel.execution, 0);
  assert.equal(summary.allFeedbackJourneys, 0);
});

test("keeps the optional MCP GET 405 visible without inventing a failed RPC or a purchase error", async () => {
  const get = { path: "/mcp", method: "GET", status: 405, mcpJsonRpcMethod: null,
    mcpToolName: null, userAgent: "Mozilla/5.0", mcpPaymentOutcome: "transport_rejected" };
  const neutral = await aggregate([request(0, get), request(0, get)]);
  assert.equal(neutral.summary.mcp.getMethodNotAllowed, 1);
  assert.deepEqual(neutral.summary.mcp.rejectedMethods, {});
  assert.equal(neutral.summary.funnel.error, 0);
  assert.equal(neutral.summary.mcp.coverage.mcpRequests, 1);
  const errors = await aggregate([request(1, { ...get, method: "POST" }),
    request(2, { ...get, status: 500 }), request(3, { ...get, path: "/analyze" }),
    request(4, { ...get, mcpJsonRpcMethod: "tools/list" })]);
  assert.equal(errors.summary.mcp.getMethodNotAllowed, 0);
  assert.deepEqual(errors.summary.mcp.rejectedMethods, { unknown: 2, "tools/list": 1 });
  assert.equal(errors.summary.funnel.error, 1);
});

test("splits REST 402s by validated input and keeps submitted, missing and malformed requests separate", async () => {
  const base = { path: "/analyze", status: 402, mcpJsonRpcMethod: null, mcpToolName: null,
    paymentSignaturePresent: false, paymentOutcome: "challenge_issued", requestIntent: "valid_input" };
  const rows = [
    request(0, base), request(0, base),
    request(1, { ...base, requestIntent: "empty_input", userAgent: "Probe/1" }),
    request(2, { ...base, requestIntent: "invalid_input", paymentOutcome: "not_attempted_invalid_input" }),
    request(3, { ...base, requestIntent: undefined }),
    request(4, { ...base, paymentSignaturePresent: true, paymentOutcome: "verification_failed" }),
    request(5, { ...base, requestIntent: "private-surprise" }),
    request(6, { ...base, paymentSignaturePresent: null }),
    request(7, { ...base, path: "/verify-conditions", userAgent: "Diogo-Smoke/1" }),
    request(8, { ...base, status: 405, method: "GET" }),
  ];
  const { summary } = await aggregate(rows);
  const rest = summary.mcp.rest;
  assert.deepEqual(rest.responses402, {validQuote:2, emptyInput:1, invalidInput:1, submitted:1, unknown:3});
  assert.equal(rest.byTraffic.ownTest.responses402.validQuote, 1);
  assert.equal(rest.byTraffic.automation.responses402.emptyInput, 1);
  assert.equal(rest.byEndpoint["/analyze"].responses402.validQuote, 1);
  assert.equal(rest.byEndpoint["/verify-conditions"].responses402.validQuote, 1);
  assert.equal(rest.verified, 0);
  assert.equal(rest.submitted, 1);
  assert.equal(rest.settled, 0);
});

test("attributes a retry across the boundary only to the window of the rejected listing", async () => {
  const list = { mcpJsonRpcMethod: "tools/list", mcpToolName: null };
  const reject = { ...list, status:400, mcpHandlerErrorCode:-32022 };
  const rows = [request(0, reject), request(1, list), request(2, list),
    request(5, reject), request(6, { ...list, sourceFingerprint:"private-other" }), request(16, list)];
  const first = await aggregate(rows, {since:instant(0), until:instant(1)});
  const second = await aggregate(rows, {since:instant(1), until:instant(18)});
  assert.equal(first.summary.mcp.listings, 0);
  assert.equal(first.summary.mcp.sameSourceListSuccessWithin10s, 1);
  assert.equal(second.summary.mcp.listings, 4);
  assert.equal(second.summary.mcp.sameSourceListSuccessWithin10s, 0);
  assert.equal(second.summary.mcp.rejectedListings, 1);
  const competing = [request(0, reject), request(1, reject), request(2, list)];
  const earlier = await aggregate(competing, { since: instant(0), until: instant(1) });
  const later = await aggregate(competing, { since: instant(1), until: instant(3) });
  assert.equal(earlier.summary.mcp.sameSourceListSuccessWithin10s, 0);
  assert.equal(later.summary.mcp.sameSourceListSuccessWithin10s, 1);
});

test("failed evidence checks stay separate from a provider error or a settled purchase", async () => {
  const { summary: { mcp } } = await aggregate([
    request(0, { mcpToolName: "verificar_condicoes", mcpPaymentVerified: true,
      mcpExecutionSucceeded: false, mcpExecutionErrorCategory: "invalid_evidence" }),
    request(1, { path: "/verify-conditions", status: 502, paymentVerified: true,
      executionSucceeded: false, executionErrorCategory: "invalid_evidence" }),
  ]);
  assert.deepEqual(mcp.byTool.verificar_condicoes.executionFailureCategories, { invalid_evidence: 1 });
  assert.deepEqual(mcp.rest.executionFailureCategories, { invalid_evidence: 1 });
  assert.deepEqual(mcp.provider.failureEvents, {});
  assert.equal(mcp.settled + mcp.rest.settled, 0);
});
