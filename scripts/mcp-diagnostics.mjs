import { aiFailures, countPayment, isMcpGet405, isOk, isRest, paidResponseFinished, paidTools, paymentCounts } from "./railway-record.mjs";

const TEN_MINUTES = 600_000;
const CHECKS = new Set([...aiFailures, "model_visible", "model_unconfirmed"]);
const CATALOGUE = new Set([...aiFailures, "empty", "readable", "invalid_list"]);
const STAGES = new Set(["discovery", "preflight", "payment", "execution", "delivery"]);
const HTTP_ERRORS = new Set([400, 401, 403, 404, 408, 409, 422, 429, 500, 502, 503, 504]);
const ARGUMENT_ISSUES = new Set(["invalid_preview", "missing_tool", "unadvertised_tool",
  "missing_or_invalid_object", "invalid_prompt", "missing_url", "missing_conditions",
  "invalid_argument_value"]);
const ENVELOPES = new Set(["no_version_in_body", "missing_modern_envelope",
  "invalid_version_field", "missing_version_header", "different_versions",
  "legacy_version_in_modern_envelope", "modern_version_match", "other_version"]);
const CATEGORIES = new Set(["payment_required", "requirements_mismatch", "extension_invalid",
  "verification_failed", "settlement_failed", "payment_rejected_other"]);
const METHODS = new Set(["initialize", "notifications/initialized", "server/discover",
  "tools/list", "tools/call", "ping", "prompts/list", "resources/list"]);
const VERSIONS = new Set(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]);

function bump(histogram, value, allowed) {
  const key = allowed.has(value) ? value : value == null ? "unknown" : "other";
  histogram[key] = (histogram[key] ?? 0) + 1;
}

function traffic(r) {
  if (r.trafficCategory === "own_test" || /^Diogo-Smoke/i.test(r.userAgent || "")) return "ownTest";
  if (["probe_or_indexer", "railway_healthcheck"].includes(r.trafficCategory)) return "automation";
  return "unclassified";
}

function link(r, time) {
  const journey = r.journeyIdSource === "client" && r.journeyId || null;
  const source = r.sourceFingerprint && r.clientFingerprint
    ? JSON.stringify([r.sourceFingerprint, r.clientFingerprint]) : null;
  return { journey, source, time, group: traffic(r) };
}

// Technical proximity is weaker than a client-supplied journey ID. Never
// link two different explicit journeys, or our tests to other traffic.
function match(a, b) {
  if (a.group !== b.group) return null;
  if (a.journey && b.journey) return a.journey === b.journey ? "journey" : null;
  return a.source && a.source === b.source ? "fingerprintOnly" : null;
}

function prior(entries, current, maxAge = TEN_MINUTES) {
  let weak;
  for (let i = entries.length - 1; i >= 0; i--) {
    const item = entries[i];
    if (current.time - item.time > maxAge) break;
    const strength = match(item, current);
    if (strength === "journey") return { strength, item };
    if (strength && !weak) weak = { strength, item };
  }
  return weak;
}

const continuation = () => ({
  journey: 0, fingerprintOnly: 0, ambiguous: 0, pending: 0, untraceable: 0, noObservedSubmission: 0,
});

// Evaluate outcomes only after seeing the next ten minutes. Do not assign
// one submission to several quotes or force a match after repeated quotes.
function followQuotes(quotes, submissions, observedThrough, totals) {
  const associations = new Map();
  for (const submission of submissions) {
    const candidates = quotes.filter(q => q.tool === submission.tool && submission.time > q.time
      && submission.time - q.time <= TEN_MINUTES && match(q, submission));
    const exact = candidates.filter(q => match(q, submission) === "journey");
    const best = exact.length ? exact : candidates;
    for (const q of best) {
      const result = best.length > 1 ? "ambiguous" : match(q, submission);
      if (!associations.has(q) || result === "journey") associations.set(q, result);
    }
  }
  for (const q of quotes) {
    if (!q.inWindow) continue;
    const result = associations.get(q) ?? (!q.source && !q.journey ? "untraceable"
      : q.time + TEN_MINUTES >= observedThrough ? "pending" : "noObservedSubmission");
    totals.followUp[result]++;
    totals.byTraffic[q.group].followUp[result]++;
  }
}

function trafficCounts() {
  return { calls: 0, previewsReached: 0, previewsNotReached: 0, invalidArguments: 0,
    unknownToolOrMissingName: 0, quotes: 0, followUp: continuation(), ...paymentCounts() };
}

// Application requests are authoritative for counts. Compare SDK events
// independently as a completeness check. Do not add them to request totals.
const restCounts = () => ({
  ...paymentCounts(),
  responses402: { validQuote: 0, emptyInput: 0, invalidInput: 0, submitted: 0, unknown: 0 },
});

function classify402(r) {
  if (r.paymentSignaturePresent === true) return "submitted";
  if (r.paymentSignaturePresent !== false || r.method !== "POST") return "unknown";
  if (r.requestIntent === "empty_input") return "emptyInput";
  if (r.requestIntent === "invalid_input") return "invalidInput";
  return r.requestIntent === "valid_input" && r.paymentOutcome === "challenge_issued"
    ? "validQuote" : "unknown";
}

function paymentGroups(counts, r) {
  const group = traffic(r);
  return isRest(r)
    ? [counts.rest, counts.rest.byTraffic[group], counts.rest.byEndpoint[r.path]]
    : [counts, counts.byTraffic[group], counts.byTool[r.mcpToolName]];
}

// Count acknowledgements by arrival time and follow up paid responses by
// their own window. Never link an acknowledgement by journey or fingerprint.
function reconcileReceipts(paid, reports, counts, through) {
  for (const { r, time, inWindow } of reports) {
    const response = typeof r.paidRequestId === "string" && paid.get(r.paidRequestId);
    if (!response || !r.requestId || r.requestId === r.paidRequestId ||
        time < response.time || time >= response.time + TEN_MINUTES) {
      if (inWindow) counts.coverage.unmatchedReceipts++;
      continue;
    }
    if (response.confirmed) {
      if (inWindow) counts.coverage.duplicateReceipts++;
      continue;
    }
    response.confirmed = true;
    if (inWindow) for (const group of response.groups) group.clientConfirmed++;
  }
  for (const response of paid.values()) {
    if (!response.inWindow) continue;
    const stage = response.confirmed ? "confirmed"
      : through < response.time + TEN_MINUTES ? "pending" : "noObservedConfirmation";
    for (const group of response.groups) group.receiptFollowUp[stage]++;
  }
}

export function summarizeMcp(rows, sinceMs = -Infinity, untilMs = Infinity, observedThrough = null) {
  const counts = {
    listings: 0, rejectedListings: 0, versionRejections: 0, getMethodNotAllowed: 0,
    sameSourceListSuccessWithin10s: 0, observedEnvelopeKinds: 0, mixedVersionEnvelopes: 0,
    ...trafficCounts(), ownTestQuotes: 0, listByJourney: 0, listByFingerprintOnly: 0, noLinkedList: 0,
    byTraffic: { ownTest: trafficCounts(), automation: trafficCounts(), unclassified: trafficCounts() },
    byTool: Object.fromEntries([...paidTools].map(name => [name, { quotes: 0, ...paymentCounts() }])),
    byProtocol: {}, envelopeKinds: {}, argumentIssues: {}, verificationFailureCategories: {},
    versionRejectionsByMethod: {}, versionRejectionsByProtocol: {},
    rejectedMethods: {}, versionRejectionsAllMethods: 0, headerErrors: 0,
    missingMethodHeaderOnModernRequests: 0, missingHandlerFlag: 0,
    quotesAfter: { previewReached: 0, previewNotReached: 0, invalidArgumentsSameTool: 0 },
    abortedBeforeFinish: 0, malformedJson: 0,
    rest: { quotes: 0, abortedBeforeFinish: 0, ...restCounts(),
      byTraffic: { ownTest: restCounts(), automation: restCounts(), unclassified: restCounts() },
      byEndpoint: { "/analyze": restCounts(), "/verify-conditions": restCounts() } },
    coverage: { mcpRequests: 0, postMissingMethod: 0, postMissingRpcField: 0, duplicateEvents: 0,
      unmatchedReceipts: 0, duplicateReceipts: 0, missingPaidRequestId: 0,
      missingChallengeFlag: 0, missingEnvelopeField: 0, lifecycleChallenges: 0,
      matchedChallengeIds: 0, challengeFlags: 0, challengeComparison: "unavailable" },
    clientReports: { mcp_output_schema: 0, mcp_version: 0, mcp_header_mismatch: 0 },
    clientErrorStages: {},
    provider: { failureEvents: {}, failureHttpStatus: {}, modelChecks: {}, catalogue: {},
      configuredListed: 0, configuredMissing: 0 },
  };
  const seen = new Set(), lists = [], rejected = [], previews = [], quotes = [], submissions = [];
  const lifecycleIds = new Set(), flaggedIds = new Set();
  const paid = new Map(), reports = [];
  const invalid = new Map([...paidTools].map(name => [name, []]));
  let lastTime = -Infinity;
  for (const r of [...rows].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
    const time = Date.parse(r.timestamp);
    if (!Number.isFinite(time) || time < sinceMs - TEN_MINUTES || time > untilMs + TEN_MINUTES) continue;
    lastTime = Math.max(lastTime, time);
    const inWindow = time >= sinceMs && time < untilMs;
    const id = r.requestId || r.railwayRequestId || (r.event === "openai_model_check" && r.timestamp);
    const key = r.event + ":" + id;
    if (id && seen.has(key)) {
      if (inWindow) counts.coverage.duplicateEvents++;
      continue;
    }
    if (id) seen.add(key);
    if (r.event === "delivery_confirmed") {
      reports.push({ r, time, inWindow });
      continue;
    }
    if (r.event !== "http_request") {
      if (!inWindow) continue;
      if (r.event === "openai_failure") {
        bump(counts.provider.failureEvents, r.category, aiFailures);
        bump(counts.provider.failureHttpStatus, r.httpStatus, HTTP_ERRORS);
      }
      if (r.event === "openai_model_check") {
        bump(counts.provider.modelChecks, r.category, CHECKS);
        if (r.catalogue != null) bump(counts.provider.catalogue, r.catalogue, CATALOGUE);
        if (["readable", "empty"].includes(r.catalogue)) {
          if (r.configuredListed === false) counts.provider.configuredMissing++;
          if (r.configuredListed === true) counts.provider.configuredListed++;
        }
      }
      if (r.event === "conversion_feedback" && r.reason === "integration_error") {
        bump(counts.clientErrorStages, r.stage, STAGES);
      }
      if (r.event === "conversion_feedback" && r.reason === "integration_error"
          && typeof r.diagnostic === "string" && Object.hasOwn(counts.clientReports, r.diagnostic)) {
        counts.clientReports[r.diagnostic]++;
      }
      if (r.event === "mcp_payment_challenge") {
        counts.coverage.lifecycleChallenges++;
        if (id) lifecycleIds.add(id);
      }
      if (r.event === "request_aborted" && r.path === "/mcp") counts.abortedBeforeFinish++;
      if (r.event === "request_aborted" && isRest(r)) counts.rest.abortedBeforeFinish++;
      if (r.event === "request_parse_error" && r.path === "/mcp") counts.malformedJson++;
      continue;
    }
    if (paidResponseFinished(r) && r.deliveryConfirmationRequested === true) {
      const groups = paymentGroups(counts, r);
      if (typeof r.requestId === "string" && r.requestId) {
        paid.set(r.requestId, { time, inWindow, groups, confirmed: false });
      } else if (inWindow) {
        counts.coverage.missingPaidRequestId++;
        for (const group of groups) group.receiptFollowUp.untraceable++;
      }
    }
    if (isRest(r) && inWindow) {
      if (r.paymentOutcome === "challenge_issued" && r.paymentSignaturePresent === false
          && r.status === 402) counts.rest.quotes++;
      for (const group of paymentGroups(counts, r)) {
        countPayment(group, r);
        if (r.status === 402) group.responses402[classify402(r)]++;
      }
    }
    if (r.path !== "/mcp") continue;
    const entry = link(r, time);
    const ok = isOk(r);
    const rpc = r.mcpJsonRpcMethod;
    const tool = r.mcpToolName;
    const call = rpc === "tools/call";
    const quote = call && paidTools.has(tool) && ok && r.mcpChallengeIssued === true
      && r.mcpPaymentPayloadPresent !== true && r.mcpPaymentOutcome !== "verification_failed";
    if (quote) quotes.push({ ...entry, tool, inWindow });
    if (call && paidTools.has(tool) && r.mcpPaymentPayloadPresent === true) {
      submissions.push({ ...entry, tool });
    }
    if (rpc === "tools/list" && ok) {
      if (inWindow) counts.listings++;
      // Read the tail to close a rejection just before the boundary. The
      // recovered listing itself belongs to its own window.
      for (let i = rejected.length - 1; entry.source && i >= 0; i--) {
        const candidate = rejected[i];
        if (time - candidate.time > 10_000) break;
        if (candidate.source !== entry.source || !match(candidate, entry)) continue;
        if (candidate.inWindow) counts.sameSourceListSuccessWithin10s++;
        rejected.splice(i, 1);
        break;
      }
      lists.push(entry);
    }
    if (rpc === "tools/list" && !ok && Number(r.mcpHandlerErrorCode) === -32022) {
      rejected.push({ ...entry, inWindow });
    }
    if (time >= untilMs) continue;
    if (call && tool === "preview_verification" && typeof r.mcpHandlerReached === "boolean") {
      previews.push({ ...entry, reached: r.mcpHandlerReached });
    }
    if (call && paidTools.has(tool) && r.mcpArgumentsValid === false) invalid.get(tool).push(entry);
    if (!inWindow) continue;
    counts.coverage.mcpRequests++;
    if (r.method === "POST" && !rpc) counts.coverage.postMissingMethod++;
    if (r.method === "POST" && !Object.hasOwn(r, "mcpJsonRpcMethod")) counts.coverage.postMissingRpcField++;
    if (!Object.hasOwn(r, "mcpEnvelopeKind")) counts.coverage.missingEnvelopeField++;
    if (r.mcpEnvelopeKind) {
      counts.observedEnvelopeKinds++;
      bump(counts.envelopeKinds, r.mcpEnvelopeKind, ENVELOPES);
    }
    bump(counts.byProtocol, r.mcpProtocolVersion, VERSIONS);
    if (r.mcpEnvelopeKind === "legacy_version_in_modern_envelope") counts.mixedVersionEnvelopes++;
    if (r.mcpProtocolVersion === "2026-07-28" && r.method === "POST"
        && r.mcpMethodHeaderPresent === false) counts.missingMethodHeaderOnModernRequests++;
    if (isMcpGet405(r)) {
      counts.getMethodNotAllowed++;
      continue;
    }
    if (!ok) {
      bump(counts.rejectedMethods, rpc, METHODS);
      const versionError = Number(r.mcpHandlerErrorCode) === -32022;
      if (versionError) {
        counts.versionRejectionsAllMethods++;
        bump(counts.versionRejectionsByMethod, rpc, METHODS);
        bump(counts.versionRejectionsByProtocol, r.mcpProtocolVersion, VERSIONS);
      }
      if (Number(r.mcpHandlerErrorCode) === -32020) counts.headerErrors++;
      if (rpc === "tools/list") {
        counts.rejectedListings++;
        if (versionError) counts.versionRejections++;
      }
    }
    if (r.mcpChallengeIssued === true) {
      counts.coverage.challengeFlags++;
      if (id) flaggedIds.add(id);
    }
    if (!call) continue;
    const group = counts.byTraffic[entry.group];
    counts.calls++;
    group.calls++;
    if (typeof r.mcpChallengeIssued !== "boolean") counts.coverage.missingChallengeFlag++;
    if (r.mcpArgumentIssue) bump(counts.argumentIssues, r.mcpArgumentIssue, ARGUMENT_ISSUES);
    if (tool === "preview_verification") {
      if (typeof r.mcpHandlerReached !== "boolean") { counts.missingHandlerFlag++; continue; }
      const stage = r.mcpHandlerReached ? "previewsReached" : "previewsNotReached";
      counts[stage]++;
      group[stage]++;
      continue;
    }
    if (!paidTools.has(tool)) {
      counts.unknownToolOrMissingName++;
      group.unknownToolOrMissingName++;
      continue;
    }
    if (r.mcpArgumentsValid === false) { counts.invalidArguments++; group.invalidArguments++; }
    const byTool = counts.byTool[tool];
    if (quote) {
      counts.quotes++;
      group.quotes++;
      byTool.quotes++;
      if (entry.group === "ownTest") counts.ownTestQuotes++;
      const list = prior(lists, entry);
      if (list?.strength === "journey") counts.listByJourney++;
      else if (list) counts.listByFingerprintOnly++;
      else counts.noLinkedList++;
      const preview = prior(previews, entry);
      if (preview) counts.quotesAfter[preview.item.reached ? "previewReached" : "previewNotReached"]++;
      if (prior(invalid.get(tool), entry)) counts.quotesAfter.invalidArgumentsSameTool++;
    }
    if (r.mcpPaymentOutcome === "verification_failed") {
      bump(counts.verificationFailureCategories, r.mcpPaymentErrorCategory, CATEGORIES);
    }
    for (const item of [counts, group, byTool]) countPayment(item, r);
  }
  reconcileReceipts(paid, reports, counts, observedThrough ?? lastTime + 1);
  followQuotes(quotes, submissions, observedThrough ?? lastTime + 1, counts);
  const c = counts.coverage;
  for (const id of lifecycleIds) if (flaggedIds.has(id)) c.matchedChallengeIds++;
  if (c.lifecycleChallenges > 0) {
    if (c.challengeFlags !== c.lifecycleChallenges) c.challengeComparison = "mismatch";
    else if (c.matchedChallengeIds === c.challengeFlags) c.challengeComparison = "aligned";
    else c.challengeComparison = lifecycleIds.size === c.lifecycleChallenges && flaggedIds.size === c.challengeFlags
      ? "mismatch" : "missing_ids";
  }
  return counts;
}
