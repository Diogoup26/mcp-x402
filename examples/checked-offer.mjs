import { createHash } from "node:crypto";
import { checkEvidence, EvidenceError } from "../dist/evidence.js";
import { verificationOutputSchema } from "../dist/paid-results.js";
import { decideOffer } from "./offer-decision.mjs";

// Select a unique capability from an already connected MCP server, independent
// of the tool name, language, description and list order. Ambiguity stops here.
export function chooseVerifier(tools) {
  const candidates = tools.filter(tool => {
    const input = tool.inputSchema;
    const output = tool.outputSchema;
    const required = input?.required ?? [];
    const result = output?.anyOf ?? [];
    const has = (schema, keys) => keys.every(key => schema?.required?.includes(key));
    return typeof tool.name === "string" && required.includes("url") &&
      required.includes("condicoes") && input.properties?.url?.type === "string" &&
      input.properties?.condicoes?.type === "array" &&
      input.properties.condicoes.items?.type === "string" &&
      result.some(s => has(s, ["source", "decisao", "pageHash", "verifiedAt", "verificationId"]) &&
        has(s.properties?.decisao, ["condicoes", "decisao"])) &&
      result.some(s => has(s, ["x402Version", "resource", "accepts"]));
  });
  return candidates.length === 1 ? candidates[0].name : null;
}

const review = reason => ({ action: "review", reason, reasons: [] });

// A matching digest binds the response to supplied bytes. It cannot establish
// who supplied those bytes or whether the underlying seller is trustworthy.
// This example requires the buyer's own matching extraction, no redirects.
export function checkOffer(request, response, extractedText) {
  const result = verificationOutputSchema.safeParse(response);
  if (!result.success || !Array.isArray(request?.condicoes) || !request.condicoes.length ||
      request.condicoes.length > 10 || request.condicoes.some(c => typeof c !== "string" ||
        c.trim().length < 3 || c.trim().length > 300)) return review("invalid_contract");
  const parsed = result.data;
  try {
    const url = new URL(request.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.href !== new URL(parsed.source).href) return review("different_source");
  } catch { return review("invalid_url"); }
  if (typeof extractedText !== "string" || !extractedText.trim()) return review("missing_text");
  const digest = "sha256:" + createHash("sha256").update(extractedText, "utf8").digest("hex");
  if (digest !== parsed.pageHash) return review("different_page");
  const required = request.condicoes.map(c => c.trim());
  try {
    checkEvidence(parsed.decisao, required, extractedText);
  } catch (e) {
    if (e instanceof EvidenceError) return review("invalid_evidence");
    throw e;
  }
  const decision = decideOffer(required, parsed);
  if (decision.action === "recommend" && parsed.decisao.decisao !== "confirmado")
    return review("inconclusive");
  return decision;
}
