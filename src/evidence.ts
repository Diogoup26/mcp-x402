import type { VerificationDecision } from "./paid-results.js";
import type { CheerioAPI } from "cheerio";

export class EvidenceError extends Error {
  constructor() {
    super("A verificação não corresponde às condições ou ao texto da página.");
    this.name = "EvidenceError";
  }
}

function normalize(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

// Preserve visible breaks in the exact text sent to the model, checked for
// evidence and hashed. Inline formatting inside a word must stay intact.
export function verificationText($: CheerioAPI, plain: string | null, limit: number) {
  let text: string;
  if (plain !== null) {
    text = normalize(plain);
  } else {
    $("br,hr").replaceWith(" ");
    $("address,article,aside,blockquote,dd,details,div,dl,dt,figcaption,figure,h1,h2,h3,h4,h5,h6,li,main,ol,p,pre,section,summary,table,td,th,tr,ul")
      .prepend(" ").append(" ");
    const preferred = $("main, article").first();
    text = normalize((preferred.length ? preferred : $("body")).text());
  }
  // Never turn a truncated word or price into a whole piece of evidence.
  if (text.length <= limit) return text;
  let end = text.lastIndexOf(" ", limit);
  while (end > 0 && /[0-9]/.test(text[end - 1]!) && /^[0-9]{3}(?![0-9])/.test(text.slice(end + 1, end + 5))) {
    end = text.lastIndexOf(" ", end - 1);
  }
  return end > 0 ? text.slice(0, end) : "";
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

// Only classify short, standalone statements. A substring in a historical,
// conditional or multi-product sentence is not enough to infer availability.
function stockState(value: string): boolean | null {
  const phrase = normalize(value).toLowerCase().replace(/[.!]+$/u, "");
  if (/^(?:(?:the )?(?:product|item) (?:is )?)?in stock(?: now)?$/u.test(phrase) ||
      /^(?:(?:o )?produto (?:está )?)?em (?:stock|estoque)$/u.test(phrase) ||
      /^(?:en stock|auf lager)$/u.test(phrase)) return true;
  if (/^(?:(?:the )?(?:product|item) (?:is )?)?(?:sold out|out of stock|not in stock)$/u.test(phrase) ||
      /^(?:(?:o )?produto )?(?:esgotad[oa]|sem stock|sem estoque|não está em stock|não está em estoque)$/u.test(phrase) ||
      /^(?:agotad[oa]|sin stock|rupture de stock|ausverkauft|nicht auf lager)$/u.test(phrase)) return false;
  return null;
}

// Require a continuous excerpt with complete words and numeric tokens.
function containsQuote(page: string, quote: string, boundaries: ReadonlySet<number>) {
  if (!quote || quote.length > page.length) return false;
  const stock = stockState(quote);
  for (let at = page.indexOf(quote); at !== -1; at = page.indexOf(quote, at + 1)) {
    if (!boundaries.has(at) || !boundaries.has(at + quote.length)) continue;
    if (stock !== null && /(?:^|\s)(?:not|no|não(?: está)?|pas|nicht) $/iu.test(page.slice(Math.max(0, at - 24), at))) continue;
    return true;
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
    } else {
      if (row.prova === null || !containsQuote(page, normalize(row.prova), boundaries)) throw new EvidenceError();
      const desired = stockState(row.condicao);
      const observed = stockState(row.prova);
      if (desired !== null && observed !== null && (desired === observed) !== (row.estado === "confirmada")) {
        throw new EvidenceError();
      }
    }
  }
  if (decision.decisao === "confirmado" && rows.some(r => r.estado !== "confirmada")) {
    throw new EvidenceError();
  }
  if (decision.decisao === "rejeitado" && !rows.some(r => r.estado === "rejeitada")) {
    throw new EvidenceError();
  }
}
