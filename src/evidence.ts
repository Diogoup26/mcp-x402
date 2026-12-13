import type { VerificationDecision } from "./paid-results.js";

export class EvidenceError extends Error {
  constructor() {
    super("A verificação não corresponde às condições ou ao texto da página.");
    this.name = "EvidenceError";
  }
}

function normalize(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

const words = new Intl.Segmenter("und", { granularity: "word" });

function citationBoundaries(page: string) {
  const boundaries = new Set<number>([page.length]);
  for (const { index } of words.segment(page)) boundaries.add(index);
  // Whitespace including a narrow non-breaking space can group thousands.
  // The segmenter separates the groups, so exclude both sides of that space.
  for (const match of page.matchAll(/[0-9] (?=[0-9]{3}(?![0-9]))/g)) {
    boundaries.delete(match.index + 1);
    boundaries.delete(match.index + 2);
  }
  return boundaries;
}

// Require a continuous excerpt with complete words and numeric tokens.
// Whether the quote supports the claim is a separate question.
function containsQuote(page: string, quote: string, boundaries: ReadonlySet<number>) {
  if (!quote || quote.length > page.length) return false;
  for (let at = page.indexOf(quote); at !== -1; at = page.indexOf(quote, at + 1)) {
    if (boundaries.has(at) && boundaries.has(at + quote.length)) return true;
  }
  return false;
}

export function checkEvidence(decision: VerificationDecision, requested: string[], pageText: string) {
  const rows = decision.condicoes;
  if (!requested.length || rows.length !== requested.length) throw new EvidenceError();
  const remaining = requested.map(normalize);
  const page = normalize(pageText);
  const boundaries = citationBoundaries(page);
  for (const row of rows) {
    const index = remaining.indexOf(normalize(row.condicao));
    if (index < 0) throw new EvidenceError();
    remaining.splice(index, 1);
    if (row.estado === "incerta") {
      if (row.prova !== null) throw new EvidenceError();
    } else if (row.prova === null || !containsQuote(page, normalize(row.prova), boundaries)) {
      throw new EvidenceError();
    }
  }
  if (decision.decisao === "confirmado" && rows.some(r => r.estado !== "confirmada")) {
    throw new EvidenceError();
  }
  if (decision.decisao === "rejeitado" && !rows.some(r => r.estado === "rejeitada")) {
    throw new EvidenceError();
  }
}
