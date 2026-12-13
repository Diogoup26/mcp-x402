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

// Require a contiguous excerpt and reject cuts through digits. This checks
// the source of a quote. Whether it supports the claim is a separate question.
function containsQuote(page: string, quote: string) {
  if (!quote || quote.length > page.length) return false;
  for (let at = page.indexOf(quote); at !== -1; at = page.indexOf(quote, at + 1)) {
    const startCut = /\d/u.test(page.charAt(at - 1)) && /^\d/u.test(quote);
    const endCut = /\d/u.test(page.charAt(at + quote.length)) && /\d$/u.test(quote);
    if (!startCut && !endCut) return true;
  }
  return false;
}

export function checkEvidence(decision: VerificationDecision, requested: string[], pageText: string) {
  const rows = decision.condicoes;
  if (!requested.length || rows.length !== requested.length) throw new EvidenceError();
  const remaining = requested.map(normalize);
  const page = normalize(pageText);
  for (const row of rows) {
    const index = remaining.indexOf(normalize(row.condicao));
    if (index < 0) throw new EvidenceError();
    remaining.splice(index, 1);
    if (row.estado === "incerta") {
      if (row.prova !== null) throw new EvidenceError();
    } else if (row.prova === null || !containsQuote(page, normalize(row.prova))) {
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
