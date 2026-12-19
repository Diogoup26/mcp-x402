#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { summarizeMcp } from "./mcp-diagnostics.mjs";
import { isMcpGet405, normalizeRailwayRecord, paidResponseFinished } from "./railway-record.mjs";

const FUNNEL_STAGES = [
  "discovery",
  "preflight",
  "valid_request",
  "challenge_402",
  "payment_signature",
  "payment_verification",
  "execution",
  "settlement",
  "success",
  "error",
  "feedback",
];

const KEY_GROUPS = {
  timestamp: ["timestamp", "@timestamp", "time", "createdat", "eventtimestamp"],
  journeyId: ["journeyid", "xjourneyid"],
  journeyIdSource: ["journeyidsource"],
  clientFingerprint: ["clientfingerprint"],
  sourceFingerprint: ["sourcefingerprint"],
  requestId: ["requestid", "xrequestid"],
  railwayRequestId: ["railwayrequestid"],
  userAgent: ["useragent", "clientua"],
  path: ["path", "requestpath", "route", "url"],
  method: ["method", "httpmethod"],
  status: ["status", "statuscode", "httpstatus"],
  event: ["event"],
};

const PROBE_MARKERS = /(?:smithery|glama|coinbase|bazaar|allmcps|mcp\.so|pulsemcp|agentndx|agent402|mcpbeat|sentineloracle|x402-census|x402register|touchstone|nitrograph|assay|mako-pulse|sasame|crawler|spider|indexer|monitor|probe|uptime|searchbot|bot\b|verifier|gort|builtwith|sec-scout)/i;

const CATEGORY_PRIORITY = {
  unknown: 0,
  potential_external: 1,
  probe_or_indexer: 2,
  railway_healthcheck: 3,
  own_test: 4,
};

function normalizedKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9@]/g, "");
}

function embeddedObjects(value) {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? [parsed] : [];
  } catch {
    return [];
  }
}

function collectValues(root, acceptedKeys) {
  const accepted = new Set(acceptedKeys.map(normalizedKey));
  const values = [];
  const seen = new Set();

  function visit(value, depth = 0) {
    if (depth > 8 || value === null || value === undefined) return;
    if (typeof value !== "object") return;
    if (seen.has(value)) return;
    seen.add(value);

    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    for (const [key, child] of Object.entries(value)) {
      if (accepted.has(normalizedKey(key)) && ["string", "number", "boolean"].includes(typeof child)) {
        values.push(String(child));
      }
      if (typeof child === "object" && child !== null) visit(child, depth + 1);
      for (const embedded of embeddedObjects(child)) visit(embedded, depth + 1);
    }
  }

  visit(root);
  return [...new Set(values)];
}

function firstValue(record, group) {
  return collectValues(record, KEY_GROUPS[group])[0] ?? null;
}

function canonicalTimestamp(value) {
  if (!value || typeof value !== "string") return null;
  const timestamp = value.trim();
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? timestamp : null;
}

function extractTimestamp(record) {
  for (const value of collectValues(record, KEY_GROUPS.timestamp)) {
    const timestamp = canonicalTimestamp(value);
    if (timestamp) return timestamp;
  }
  return null;
}

function hasTopLevelKey(record, acceptedKeys) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return false;
  const accepted = new Set(acceptedKeys.map(normalizedKey));
  return Object.keys(record).some((key) => accepted.has(normalizedKey(key)));
}

function classifyTraffic(record) {
  const userAgents = collectValues(record, KEY_GROUPS.userAgent);
  const journeyIds = collectValues(record, KEY_GROUPS.journeyId);
  const paths = collectValues(record, KEY_GROUPS.path);
  const combined = [...userAgents, ...journeyIds].join(" ");

  if (userAgents.some((value) => /^Diogo-(?:MCP-Buyer|REST-Analyze|REST-Verify)\//i.test(value))) {
    return "unknown";
  }
  if (userAgents.some((value) => /^Diogo-/i.test(value)) || journeyIds.some((value) => /^Diogo-/i.test(value))) {
    return "own_test";
  }
  if (userAgents.some((value) => /RailwayHealthcheck/i.test(value))) return "railway_healthcheck";
  if (PROBE_MARKERS.test(combined) || paths.some((value) => /%5c/i.test(value))) return "probe_or_indexer";
  if (userAgents.length > 0) {
    return userAgents.some((value) => /^Mozilla\/5\.0/i.test(value))
      ? "potential_external"
      : "unknown";
  }
  return "unknown";
}

function detectStages(record) {
  // Free-form log text, client names and URLs must not create payment stages.
  const { event, funnelStage, mcpJsonRpcMethod: rpc, path, method } = record;
  const status = Number(record.status ?? record.httpStatus);
  const ok = status >= 200 && status < 300;
  const stages = new Set();
  if ((ok && (/(?:agents\.json|llms\.txt|\.well-known|openapi|swagger)/.test(path ?? "")
      || (path === "/" && ["GET", "HEAD"].includes(method))
      || ["initialize", "tools/list", "server/discover"].includes(rpc))) ||
      ["discovery_request", "discovery_success", "runtime_discovery"].includes(event) ||
      (!Number.isFinite(status) && /^\/\.well-known\//.test(path ?? ""))) stages.add("discovery");

  const preflight = /^\/preflight\//.test(path ?? "");
  if (preflight || funnelStage === "preflight_ready" ||
      ["preflight_request", "preflight_ready", "preflight_success", "preflight_validated"].includes(event)) {
    stages.add("preflight");
  }
  if (record.validated === true || record.requestIntent === "valid_input" || record.mcpArgumentsValid === true ||
      ["request_validated", "validation_success", "preflight_ready", "preflight_success"].includes(event) ||
      (method === "POST" && preflight && ok && record.validated !== false)) stages.add("valid_request");

  const submitted = record.mcpPaymentPayloadPresent === true || record.paymentSignaturePresent === true;
  if (!submitted && (status === 402 || record.mcpChallengeIssued === true ||
      ["challenge_402", "payment_challenge", "mcp_payment_challenge"].includes(event))) stages.add("challenge_402");
  if (submitted || ["payment_signature_received", "payment_payload_received", "signature_received"].includes(event)) {
    stages.add("payment_signature");
  }
  if (record.paymentVerified === true || record.mcpPaymentVerified === true ||
      ["payment_verified", "mcp_payment_verified", "payment_verification_success",
        "payment_verification_confirmed"].includes(event)) stages.add("payment_verification");
  if (record.mcpToolName !== "preview_verification" && (
      record.executionStarted === true || typeof record.executionSucceeded === "boolean" ||
      typeof record.mcpExecutionSucceeded === "boolean" ||
      ["execution_started", "execution_success", "execution_failed", "mcp_execution_started",
        "mcp_execution_finished", "tool_execution", "tool_call_started"].includes(event))) stages.add("execution");
  if (record.paymentSettlementSucceeded === true || record.mcpSettlementSucceeded === true ||
      (event === "mcp_payment_settled" && record.settlementSucceeded === true)) stages.add("settlement");
  if (paidResponseFinished(record)) stages.add("success");
  const cosmetic = path === "/favicon.ico" && status === 404;
  if ((!cosmetic && !isMcpGet405(record) && status >= 400 && status !== 402) ||
      record.paymentSettlementSucceeded === false || record.mcpSettlementSucceeded === false ||
      record.mcpArgumentsValid === false || record.mcpArgumentIssue ||
      ["request_aborted", "request_parse_error", "execution_failed", "delivery_error", "request_failed",
        "mcp_payment_verification_failed", "mcp_payment_settlement_failed", "mcp_pre_payment_rejection"].includes(event) ||
      ["paid_retry_error", "mcp_pre_payment_rejection", "mcp_payment_verification_failed",
        "mcp_settlement_error", "mcp_execution_error"].includes(funnelStage) ||
      ["verification_failed", "execution_failed", "settlement_failed"].includes(record.mcpPaymentOutcome ?? record.paymentOutcome)) {
    stages.add("error");
  }
  if (["conversion_feedback", "feedback_received", "feedback_stored", "feedback_submitted"].includes(event) ||
      (path === "/feedback" && method === "POST" && ok)) stages.add("feedback");
  return [...stages];
}

function eventIdentity(record) {
  const requestId = firstValue(record, "requestId");
  const railwayRequestId = firstValue(record, "railwayRequestId");
  const isRailwayHttpRecord = hasTopLevelKey(record, ["httpStatus", "clientUa", "edgeRegion"]);
  return {
    journeyId: firstValue(record, "journeyId"),
    journeyIdSource: firstValue(record, "journeyIdSource"),
    clientFingerprint: firstValue(record, "clientFingerprint"),
    sourceFingerprint: firstValue(record, "sourceFingerprint"),
    requestId,
    railwayRequestId,
    requestCorrelationId: railwayRequestId ?? (isRailwayHttpRecord ? requestId : null),
    userAgent: firstValue(record, "userAgent"),
  };
}

function preferredCategory(categories) {
  return categories.reduce(
    (best, category) => CATEGORY_PRIORITY[category] > CATEGORY_PRIORITY[best] ? category : best,
    "unknown",
  );
}

function reconcileCorrelatedEvents(events) {
  const correlated = new Map();
  for (const event of events) {
    const correlationId = event.identity.requestCorrelationId;
    if (!correlationId) continue;
    const group = correlated.get(correlationId) ?? [];
    group.push(event);
    correlated.set(correlationId, group);
  }

  let joinedAppAndHttpRequests = 0;
  for (const group of correlated.values()) {
    if (group.some((event) => event.isRailwayHttpRecord) && group.some((event) => event.eventName === "http_request")) {
      joinedAppAndHttpRequests += 1;
    }
    const category = preferredCategory(group.map((event) => event.category));
    const sharedIdentity = {};
    for (const event of group) {
      for (const [field, value] of Object.entries(event.identity)) {
        if (!sharedIdentity[field] && value) sharedIdentity[field] = value;
      }
    }
    for (const event of group) {
      event.category = category;
      for (const [field, value] of Object.entries(sharedIdentity)) {
        if (!event.identity[field] && value) event.identity[field] = value;
      }
    }
  }

  return {
    correlatedRequests: correlated.size,
    joinedAppAndHttpRequests,
  };
}

function reclassifyAutomatedBrowserTraffic(events) {
  const browserGroups = new Map();
  for (const event of events) {
    if (event.category !== "potential_external" || !event.identity.userAgent) continue;
    const group = browserGroups.get(event.identity.userAgent) ?? {
      events: [],
      requestIds: new Set(),
      fingerprints: new Set(),
      paths: new Set(),
    };
    group.events.push(event);
    if (event.identity.requestCorrelationId) group.requestIds.add(event.identity.requestCorrelationId);
    if (event.identity.clientFingerprint || event.identity.sourceFingerprint) {
      group.fingerprints.add(`${event.identity.clientFingerprint ?? "-"}:${event.identity.sourceFingerprint ?? "-"}`);
    }
    if (event.requestPath) group.paths.add(event.requestPath);
    browserGroups.set(event.identity.userAgent, group);
  }

  const automatedRequestIds = new Set();
  for (const group of browserGroups.values()) {
    const repeatedFingerprintPattern = group.fingerprints.size >= 5;
    const highVolumeOrPathScan = group.requestIds.size >= 10 || group.paths.size >= 8;
    if (!repeatedFingerprintPattern && !highVolumeOrPathScan) continue;
    for (const event of group.events) {
      if (event.identity.requestCorrelationId) automatedRequestIds.add(event.identity.requestCorrelationId);
      event.category = "probe_or_indexer";
    }
  }

  const rootEvents = events
    .filter((event) => event.category === "potential_external" && event.requestPath === "/")
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  for (let start = 0; start < rootEvents.length; start += 1) {
    const windowStart = Date.parse(rootEvents[start].timestamp);
    const burst = [];
    for (let index = start; index < rootEvents.length; index += 1) {
      if (Date.parse(rootEvents[index].timestamp) - windowStart > 60_000) break;
      burst.push(rootEvents[index]);
    }
    const fingerprints = new Set(
      burst.map((event) => `${event.identity.clientFingerprint ?? "-"}:${event.identity.sourceFingerprint ?? "-"}`),
    );
    if (burst.length < 4 || fingerprints.size < 3) continue;
    for (const event of burst) {
      if (event.identity.requestCorrelationId) automatedRequestIds.add(event.identity.requestCorrelationId);
      event.category = "probe_or_indexer";
    }
  }

  if (automatedRequestIds.size > 0) {
    for (const event of events) {
      if (automatedRequestIds.has(event.identity.requestCorrelationId)) event.category = "probe_or_indexer";
    }
  }

  return automatedRequestIds.size;
}

function sessionKey(event) {
  const identity = event.identity;
  if (identity.journeyId && identity.journeyIdSource !== "server") {
    return `journey:${identity.journeyId}`;
  }
  if (identity.clientFingerprint || identity.sourceFingerprint) {
    return `fingerprint:${event.category}:${identity.clientFingerprint ?? "-"}:${identity.sourceFingerprint ?? "-"}:${identity.userAgent ?? "-"}`;
  }
  if (identity.requestCorrelationId) return `request:${identity.requestCorrelationId}`;
  if (identity.requestId) return `request:${identity.requestId}`;
  return `line:${event.file}:${event.line}`;
}

function reconstructJourneys(events, sessionMinutes = 30) {
  const buckets = new Map();
  for (const event of events) {
    const key = sessionKey(event);
    const timestampMs = Date.parse(event.timestamp);
    const candidates = buckets.get(key) ?? [];
    let journey = candidates.at(-1);
    if (!journey || timestampMs - journey.lastTimestampMs > sessionMinutes * 60_000) {
      journey = {
        id: candidates.length === 0 ? key : `${key}#${candidates.length + 1}`,
        category: event.category,
        firstTimestamp: event.timestamp,
        lastTimestamp: event.timestamp,
        lastTimestampMs: timestampMs,
        identity: { ...event.identity },
        stages: new Set(),
        events: [],
      };
      candidates.push(journey);
      buckets.set(key, candidates);
    }

    journey.lastTimestamp = event.timestamp;
    journey.lastTimestampMs = timestampMs;
    journey.category = preferredCategory([journey.category, event.category]);
    for (const [field, value] of Object.entries(event.identity)) {
      if (!journey.identity[field] && value) journey.identity[field] = value;
    }
    for (const stage of event.stages) journey.stages.add(stage);
    journey.events.push({ file: event.file, line: event.line, timestamp: event.timestamp, stages: event.stages });
  }

  return [...buckets.values()].flat().map((journey) => {
    const stages = FUNNEL_STAGES.filter((stage) => journey.stages.has(stage));
    const lastStage = journey.events.flatMap(event => event.stages)
      .filter(stage => stage !== "challenge_402" || stages.includes("valid_request")).at(-1);
    return {
      id: journey.id,
      category: journey.category,
      firstTimestamp: journey.firstTimestamp,
      lastTimestamp: journey.lastTimestamp,
      identity: journey.identity,
      stages,
      stoppedAt: lastStage ?? "unclassified",
      eventCount: journey.events.length,
      events: journey.events,
    };
  });
}

function summarizeRequests(events) {
  const requests = new Map();
  for (const event of events) {
    if (event.eventName !== "http_request" && !event.isRailwayHttpRecord) continue;
    const requestKey = event.identity.requestCorrelationId ??
      (event.eventName === "http_request" && event.identity.requestId ? `app:${event.identity.requestId}` : null);
    if (!requestKey) continue;
    const request = requests.get(requestKey) ?? {
      category: "unknown",
      stages: new Set(),
      events: 0,
    };
    request.category = preferredCategory([request.category, event.category]);
    for (const stage of event.stages) request.stages.add(stage);
    request.events += 1;
    requests.set(requestKey, request);
  }

  const values = [...requests.values()];
  return {
    total: values.length,
    categories: Object.fromEntries(
      Object.keys(CATEGORY_PRIORITY).map((category) => [
        category,
        values.filter((request) => request.category === category).length,
      ]),
    ),
  };
}

function summarizeJourneys(journeys) {
  const categories = Object.fromEntries(
    ["own_test", "railway_healthcheck", "probe_or_indexer", "potential_external", "unknown"].map((category) => [
      category,
      journeys.filter((journey) => journey.category === category).length,
    ]),
  );
  const external = journeys.filter((journey) => journey.category === "potential_external");
  const funnel = Object.fromEntries(FUNNEL_STAGES.map((stage) => [stage, external.filter((journey) => journey.stages.includes(stage)).length]));
  const stoppedAt = {};
  for (const journey of external) stoppedAt[journey.stoppedAt] = (stoppedAt[journey.stoppedAt] ?? 0) + 1;

  return {
    categories,
    potentialExternalJourneys: external.length,
    externalVisitors: null,
    externalVisitorsLimitation: "Journey correlation does not prove a stable human identity.",
    validIntentJourneys: funnel.valid_request,
    isolated402IsIntent: false,
    reachedPaymentChallenge: funnel.challenge_402,
    signedPayment: funnel.payment_signature,
    verifiedPayment: funnel.payment_verification,
    paidResponseJourneys: funnel.success,
    // Neither server finish nor a browser user agent establishes a sale.
    completedPurchases: null,
    feedbackJourneys: funnel.feedback,
    allFeedbackJourneys: journeys.filter((journey) => journey.stages.includes("feedback")).length,
    funnel,
    stoppedAt,
  };
}

function splitPhysicalLines(text) {
  if (text.length === 0) return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

// Intended for a complete application stream. With an HTTP-only export
// the second source is absent and the comparison is inconclusive.
function archiveWarnings(mcp, files, appRequests) {
  const c = mcp.coverage, warnings = [];
  if (files.some(f => f.invalidLines || f.timelessValidLinesExcluded)) warnings.push("unparsed_lines");
  if (!appRequests) warnings.push("no_application_requests");
  if (c.postMissingRpcField) warnings.push("missing_rpc_field");
  if (c.missingChallengeFlag) warnings.push("missing_challenge_flag");
  if (mcp.missingHandlerFlag) warnings.push("missing_preview_handler_flag");
  if (c.unmatchedReceipts || c.duplicateReceipts || c.missingPaidRequestId) warnings.push("check_delivery_pairing");
  if ((c.lifecycleChallenges || c.challengeFlags) && c.challengeComparison !== "aligned") {
    warnings.push("check_challenge_pairing");
  }
  return warnings;
}

export async function analyzeFiles(filePaths, options = {}) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) throw new Error("At least one NDJSON file is required.");
  const sinceMs = options.since ? Date.parse(options.since) : Number.NEGATIVE_INFINITY;
  if (options.since && !Number.isFinite(sinceMs)) throw new Error(`Invalid --since timestamp: ${options.since}`);
  const untilMs = options.until ? Date.parse(options.until) : Infinity;
  if (options.until && !Number.isFinite(untilMs)) throw new Error("Invalid --until timestamp");
  if (sinceMs >= untilMs) throw new Error("--until must be later than --since");

  const files = [];
  const events = [];
  const mcpRows = [];
  let appRequests = 0;
  let observedThrough = -Infinity;

  for (const filePath of filePaths) {
    const source = await readFile(filePath, "utf8");
    const lines = splitPhysicalLines(source);
    const stats = {
      file: filePath,
      totalLines: lines.length,
      emptyLines: 0,
      validJsonLines: 0,
      invalidLines: 0,
      timestampedLines: 0,
      firstTimestamp: null,
      lastTimestamp: null,
      analyzedLines: 0,
      analyzedFirstTimestamp: null,
      analyzedLastTimestamp: null,
      beforeSinceLines: 0,
      atOrAfterUntilLines: 0,
      timelessValidLinesExcluded: 0,
      invalidLineNumbers: [],
    };

    for (let index = 0; index < lines.length; index += 1) {
      let line = lines[index];
      if (index === 0) line = line.replace(/^\uFEFF/, "");
      if (line.trim().length === 0) {
        stats.emptyLines += 1;
        continue;
      }

      let record;
      try {
        record = normalizeRailwayRecord(JSON.parse(line));
        stats.validJsonLines += 1;
      } catch {
        stats.invalidLines += 1;
        if (stats.invalidLineNumbers.length < 20) stats.invalidLineNumbers.push(index + 1);
        continue;
      }

      const timestamp = extractTimestamp(record);
      if (!timestamp) {
        stats.timelessValidLinesExcluded += 1;
        continue;
      }
      stats.timestampedLines += 1;
      if (!stats.firstTimestamp || Date.parse(timestamp) < Date.parse(stats.firstTimestamp)) stats.firstTimestamp = timestamp;
      if (!stats.lastTimestamp || Date.parse(timestamp) > Date.parse(stats.lastTimestamp)) stats.lastTimestamp = timestamp;

      const timestampMs = Date.parse(timestamp);
      // These carry the provider's HTTP status. They are never ingress requests.
      const providerEvent = record.event === "openai_model_check" || record.event === "openai_failure";
      const isRailwayHttpRecord = !providerEvent && hasTopLevelKey(record, ["httpStatus", "clientUa", "edgeRegion"]);
      if (!isRailwayHttpRecord && record.event) {
        observedThrough = Math.max(observedThrough, timestampMs + 1);
        if (timestampMs >= sinceMs - 600_000 && timestampMs <= untilMs + 600_000 &&
            (providerEvent || ["conversion_feedback", "delivery_confirmed", "mcp_payment_challenge", "request_aborted",
              "request_parse_error"].includes(record.event) ||
            (record.event === "http_request" && ["/mcp", "/analyze", "/verify-conditions"].includes(record.path)))) {
          mcpRows.push({ ...record, timestamp, trafficCategory: classifyTraffic(record) });
        }
      }
      if (timestampMs < sinceMs) {
        stats.beforeSinceLines += 1;
        continue;
      }
      if (timestampMs >= untilMs) {
        stats.atOrAfterUntilLines++;
        continue;
      }

      stats.analyzedLines += 1;
      if (!isRailwayHttpRecord && record.event === "http_request") appRequests++;
      if (!stats.analyzedFirstTimestamp || timestampMs < Date.parse(stats.analyzedFirstTimestamp)) stats.analyzedFirstTimestamp = timestamp;
      if (!stats.analyzedLastTimestamp || timestampMs > Date.parse(stats.analyzedLastTimestamp)) stats.analyzedLastTimestamp = timestamp;
      if (providerEvent) continue;
      events.push({
        file: filePath,
        line: index + 1,
        timestamp,
        category: classifyTraffic(record),
        identity: eventIdentity(record),
        eventName: firstValue(record, "event"),
        isRailwayHttpRecord,
        requestPath: firstValue(record, "path"),
        stages: detectStages(record),
      });
    }

    files.push(stats);
  }

  events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp) || a.file.localeCompare(b.file) || a.line - b.line);
  const correlation = reconcileCorrelatedEvents(events);
  correlation.reclassifiedAutomatedBrowserRequests = reclassifyAutomatedBrowserTraffic(events);
  const journeys = reconstructJourneys(events, options.sessionMinutes ?? 30);

  const totalLinesRead = files.reduce((sum, f) => sum + f.totalLines, 0);
  const nonEmptyLines = files.reduce((sum, f) => sum + f.totalLines - f.emptyLines, 0);
  const timestampedLines = files.reduce((sum, f) => sum + f.timestampedLines, 0);
  const mcp = summarizeMcp(mcpRows, sinceMs, untilMs, observedThrough);
  return {
    generatedAt: new Date().toISOString(),
    analyzedSince: options.since ?? null,
    analyzedUntilExclusive: options.until ?? null,
    coverage: {
      filesAnalyzed: files.length,
      totalLinesRead, nonEmptyLines, timestampedLines,
      applicationRequestLines: appRequests,
      archiveWarnings: archiveWarnings(mcp, files, appRequests),
      coveragePercent: nonEmptyLines ? 100 * timestampedLines / nonEmptyLines : null,
      files: options.summaryOnly ? files.map(({ file, ...stats }) => stats) : files,
    },
    summary: {
      ...summarizeJourneys(journeys),
      mcp,
      requests: summarizeRequests(events),
      correlation,
    },
    ...(!options.summaryOnly && { journeys }),
    limitations: [
      "Coverage measures timestamped non-empty input lines. Check source continuity and truncation separately.",
      "A paid response finished on the server is not proof of receipt or an independent purchase.",
      "No observed submission is relative to available logs. A missing event does not establish a motive.",
      "A potentially external journey is not proof of a distinct human visitor.",
      "Server-generated journey IDs are request correlation identifiers, not stable human identities.",
      "A 402 challenge without a validated request is not counted as purchase intent.",
      "Psychological or commercial motives cannot be inferred without explicit feedback.",
      "Valid JSON records without a parseable timestamp are covered by validation counts but excluded from the time window.",
    ],
  };
}

function helpText() {
  return `Usage: node scripts/analyze-railway-ndjson.mjs [options] <file...>\n\nOptions:\n  --since <ISO-8601>       Analyze events at or after this timestamp\n  --until <ISO-8601>       Exclude later events except ten minutes of follow-up\n  --summary-only           Omit journey identifiers, per-event details and file names\n  --check-archive          Aggregate only. Exit 2 on archive warnings (full app stream)\n  --session-minutes <n>    Temporal grouping window (default: 30)\n  --out <path>             Write the JSON report to a file\n  --pretty                 Pretty-print JSON\n  --help                   Show this help\n`;
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      since: { type: "string" },
      until: { type: "string" },
      "summary-only": { type: "boolean", default: false },
      "check-archive": { type: "boolean", default: false },
      "session-minutes": { type: "string", default: "30" },
      out: { type: "string" },
      pretty: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  if (values.help) {
    process.stdout.write(helpText());
    return;
  }
  if (positionals.length === 0) throw new Error("No NDJSON files supplied. Use --help for usage.");
  const sessionMinutes = Number.parseInt(values["session-minutes"], 10);
  if (!Number.isInteger(sessionMinutes) || sessionMinutes < 1) throw new Error("--session-minutes must be a positive integer.");

  const report = await analyzeFiles(positionals, {
    since: values.since, until: values.until, sessionMinutes,
    summaryOnly: values["summary-only"] || values["check-archive"],
  });
  const json = `${JSON.stringify(report, null, values.pretty ? 2 : 0)}\n`;
  if (values.out) await writeFile(values.out, json, "utf8");
  else process.stdout.write(json);
  if (values["check-archive"] && report.coverage.archiveWarnings.length) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`railway-log-analyzer: ${error.message}\n`);
    process.exitCode = 1;
  });
}
