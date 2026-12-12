// Aggregate application events only. Edge rows, SDK lifecycle events and
// retries cannot establish a second buyer or prove why a journey stopped.
export function summarizeMcp(rows, sinceMs = -Infinity) {
  const counts = {
    listings: 0, rejectedListings: 0, versionRejections: 0,
    sameSourceListSuccessWithin10s: 0, observedEnvelopeKinds: 0, mixedVersionEnvelopes: 0,
    calls: 0, previewsReached: 0, previewsNotReached: 0, invalidArguments: 0,
    unknownToolOrMissingName: 0, quotes: 0, ownTestQuotes: 0,
    listByJourney: 0, listByFingerprintOnly: 0, noLinkedList: 0,
    submitted: 0, verificationFailed: 0, verified: 0, settled: 0,
    clientReports: { mcp_output_schema: 0, mcp_version: 0, mcp_header_mismatch: 0 },
  };
  const seen = new Set(), lists = new Map(), rejected = new Map();
  const paid = new Set(["consultar_ia", "analisar_url", "verificar_condicoes"]);
  const recent = (map, key, time, ms) => key && map.has(key) && time - map.get(key) <= ms;
  for (const r of rows.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
    const time = Date.parse(r.timestamp);
    if (!Number.isFinite(time) || time < sinceMs - 600_000) continue;
    const id = r.requestId || r.railwayRequestId;
    const key = r.event + ":" + id;
    if (id && seen.has(key)) continue;
    if (id) seen.add(key);
    if (time >= sinceMs && r.event === "conversion_feedback" && r.reason === "integration_error"
        && typeof r.diagnostic === "string" && Object.hasOwn(counts.clientReports, r.diagnostic)) {
      counts.clientReports[r.diagnostic]++;
      continue;
    }
    if (r.event !== "http_request" || r.path !== "/mcp") continue;
    const journey = r.journeyIdSource === "client" && r.journeyId && "j:" + r.journeyId;
    const source = r.sourceFingerprint && r.clientFingerprint &&
      "f:" + r.sourceFingerprint + ":" + r.clientFingerprint;
    const ok = r.status >= 200 && r.status < 300;
    // Warm up the lookback window without counting traffic before --since.
    if (time < sinceMs) {
      if (ok && r.mcpJsonRpcMethod === "tools/list") {
        if (source) lists.set(source, time);
        if (journey) lists.set(journey, time);
      }
      continue;
    }
    if (r.mcpEnvelopeKind) counts.observedEnvelopeKinds++;
    if (r.mcpEnvelopeKind === "legacy_version_in_modern_envelope") counts.mixedVersionEnvelopes++;
    if (r.mcpJsonRpcMethod === "tools/list") {
      if (!ok) {
        counts.rejectedListings++;
        if (Number(r.mcpHandlerErrorCode) === -32022) {
          counts.versionRejections++;
          if (source) rejected.set(source, time);
        }
      } else {
        counts.listings++;
        if (recent(rejected, source, time, 10_000)) counts.sameSourceListSuccessWithin10s++;
        if (source) { rejected.delete(source); lists.set(source, time); }
        if (journey) lists.set(journey, time);
      }
    }
    if (r.mcpJsonRpcMethod !== "tools/call") continue;
    counts.calls++;
    if (r.mcpToolName === "preview_verification") {
      if (r.mcpHandlerReached === true) counts.previewsReached++;
      if (r.mcpHandlerReached === false) counts.previewsNotReached++;
      continue;
    }
    if (!paid.has(r.mcpToolName)) { counts.unknownToolOrMissingName++; continue; }
    if (r.mcpArgumentsValid === false) counts.invalidArguments++;
    if (r.mcpChallengeIssued === true && !r.mcpPaymentPayloadPresent && ok) {
      counts.quotes++;
      if (/^Diogo-Smoke/i.test(r.userAgent || "")) counts.ownTestQuotes++;
      if (recent(lists, journey, time, 600_000)) counts.listByJourney++;
      else if (recent(lists, source, time, 600_000)) counts.listByFingerprintOnly++;
      else counts.noLinkedList++;
    }
    if (r.mcpPaymentPayloadPresent === true) counts.submitted++;
    if (r.mcpPaymentOutcome === "verification_failed") counts.verificationFailed++;
    if (r.mcpPaymentVerified === true) counts.verified++;
    if (r.mcpSettlementSucceeded === true) counts.settled++;
  }
  return counts;
}
