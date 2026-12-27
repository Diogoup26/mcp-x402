import type { VerificationDecision } from "./paid-results.js";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { explicitVerdict, comparable, requirement } from "./explicit-claims.js";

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
type HtmlNode = DefaultTreeAdapterMap["node"];
const excludedTags = new Set("script style noscript svg nav footer header form template iframe object".split(" "));
const blockTags = new Set("address article aside blockquote dd details div dl dt figcaption figure h1 h2 h3 h4 h5 h6 li main ol p pre section summary table td th tr ul br hr".split(" "));
const tag = (node: HtmlNode) => "tagName" in node ? node.tagName : "";
const hidden = (node: HtmlNode) => excludedTags.has(tag(node)) ||
  ("attrs" in node && node.attrs.some(a => a.name === "hidden" || (a.name === "aria-hidden" && a.value === "true")));

// Iterative traversal avoids recursive DOM operations and bounds structural
// complexity before accepting any evidence. No scripts or external files run.
function visit(root: HtmlNode, onEnter: (node: HtmlNode) => void, onExit?: (node: HtmlNode) => void) {
  const stack: { node: HtmlNode; depth: number; exit?: boolean }[] = [{node: root, depth: 0}];
  let count = 0;
  while (stack.length) {
    const item = stack.pop()!;
    if (item.exit) { onExit?.(item.node); continue; }
    if (++count > 100_000 || item.depth > 512) throw new Error("A página excede o limite de complexidade HTML.");
    if (hidden(item.node)) continue;
    onEnter(item.node);
    if (onExit) stack.push({ ...item, exit: true });
    if ("childNodes" in item.node) {
      for (let i = item.node.childNodes.length - 1; i >= 0; i--) {
        stack.push({ node: item.node.childNodes[i]!, depth: item.depth + 1 });
      }
    }
  }
}
function visibleText(root: HtmlNode) {
  const chunks: string[] = [];
  visit(root, node => {
    if (blockTags.has(tag(node))) chunks.push(" ");
    if ("value" in node && node.nodeName === "#text") chunks.push(node.value);
  }, node => { if (blockTags.has(tag(node))) chunks.push(" "); });
  return normalize(chunks.join(""));
}
export function extractVisiblePage(html: string, plain: string | null, limit: number) {
  let title = "", text: string;
  if (plain !== null) text = normalize(plain);
  else {
    const document = parse(html);
    let body: HtmlNode | undefined, preferred: HtmlNode | undefined, titleNode: HtmlNode | undefined;
    visit(document, node => {
      if (tag(node) === "body" && !body) body = node;
      if (["main", "article"].includes(tag(node)) && !preferred) preferred = node;
      if (tag(node) === "title" && !titleNode) titleNode = node;
    });
    title = titleNode ? visibleText(titleNode) : "";
    text = visibleText(preferred ?? body ?? document);
  }
  // Never turn a truncated word or price into a whole piece of evidence.
  if (text.length <= limit) return { title, text };
  let end = text.lastIndexOf(" ", limit);
  while (end > 0 && /[0-9]/.test(text[end - 1]!) && /^[0-9]{3}(?![0-9])/.test(text.slice(end + 1, end + 5))) {
    end = text.lastIndexOf(" ", end - 1);
  }
  return { title, text: end > 0 ? text.slice(0, end) : "" };
}
export function verificationText(html: string, plain: string | null, limit: number) {
  return extractVisiblePage(html, plain, limit).text;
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
  if (/^(?:(?:the )?(?:product|item) (?:is )?)?in stock(?: now| today)?$/u.test(phrase) ||
      /^(?:available now|stock disponible|disponible en magasin|previously (?:sold out|unavailable), now in stock)$/u.test(phrase) ||
      /^(?:(?:(?:o|este) )?(?:produto|artigo) (?:está )?)?em (?:stock|estoque)$/u.test(phrase) ||
      /^(?:en stock|auf lager)$/u.test(phrase)) return true;
  if (/^(?:(?:the )?(?:product|item) (?:is )?)?(?:sold out|out of stock|not in stock)$/u.test(phrase) ||
      /^(?:(?:(?:o|este) )?(?:produto|artigo) )?(?:(?:está )?(?:esgotad[oa]|sem stock|sem estoque)|não (?:está|se encontra) em (?:stock|estoque))$/u.test(phrase) ||
      /^(?:agotad[oa]|sin stock|rupture de stock|indisponible|ausverkauft|nicht auf lager|available next (?:month|year|week) only)$/u.test(phrase)) return false;
  return null;
}

export function directComparison(condition: string) {
  return stockState(requirement(condition)) !== null || comparable(condition);
}

// Check each match in context. A trimmed quote can be verbatim and still
// reverse the claim if it starts just after the negative. Do not treat
// Portuguese "no" (e.g. "no Porto") as a general English negation.
function dropsNegation(prefix: string, quote: string, stock: boolean) {
  const left = prefix.replace(/[\s"“‘«(]+$/u, "");
  if (/(?:^|[^\p{L}\p{N}_])(?:não|not|cannot|never|nunca|[a-z]+n['’]t)(?: (?:está|é|há|oferece|oferecemos|aceita|aceitamos|faz|fazemos|tem|inclui|offer|accept|provide|allow|available|include|includes))?$/iu.test(left)) return true;
  if (/(?:^|[^\p{L}\p{N}_])(?:sem|without|exceto|except|excluding|excluindo)$/iu.test(left)) return true;
  if (stock && /(?:^|[^\p{L}\p{N}_])(?:no|pas|nicht|sin|sem)$/iu.test(left)) return true;
  return /(?:^|[^\p{L}\p{N}_])no$/iu.test(left) &&
    /^(?:(?:free|international) )?(?:returns?|refunds?|shipping|delivery|warrant(?:y|ies))\b/iu.test(quote);
}

// Require a continuous excerpt with complete words and numeric tokens.
function containsQuote(page: string, quote: string, boundaries: ReadonlySet<number>) {
  if (!quote || quote.length > page.length) return false;
  const stock = stockState(quote);
  for (let at = page.indexOf(quote); at !== -1; at = page.indexOf(quote, at + 1)) {
    if (!boundaries.has(at) || !boundaries.has(at + quote.length)) continue;
    if (dropsNegation(page.slice(Math.max(0, at - 48), at), quote, stock !== null)) continue;
    const before = page.slice(Math.max(0, at - 64), at);
    if (/^(?:€\s*)?\d[\d.,]*\s*(?:€|eur|euros?)?$/iu.test(quote) &&
      /(?:^| )(?:shipping|delivery|portes|frete|envio|poupança|poupa|save|instalment|prestaç[ãa]o|discount|desconto|returns?|devolução|was)(?: costs?| custa| de)?[: ]+$/iu.test(before)) continue;
    if (/(?:^| )(?:from|starting at|up to|a partir de|até|desconto de|discount of|previously|anteriormente|formerly|example|exemplo|nicht|kein|sin|aucun|pas de|if|se)[: ]+$/iu.test(before)) continue;
    const tail = page.slice(at + quote.length, at + quote.length + 80);
    if (/^(?:\?|\/(?:mês|month|mo|dia)|(?:,? |[:;] )(?:if|se|unless|desde que|a partir de|for|para|on orders|over|or more|or less|por mês|per month|per day|mensais|minimum|mínimo|máximo|em prestações|excluding|except|sauf|nur|solo)(?: |[.!,;]|$))/iu.test(tail)) continue;
    // Keep exclusions and restrictions attached to the offer, not the next sentence.
    if (/^(?:,? |[:;] )(?:não (?:incluíd[oa]s?|disponível|se aplica)|(?:is |are )?(?:not |no longer )|except |excluding |exceto |salvo |apenas (?:para|em|se|a partir de) |only (?:for|if|on|when) )/iu.test(tail)) continue;
    return true;
  }
  return false;
}

export function checkQuotes(quotes: string[], pageText: string) {
  const page = normalize(pageText);
  const boundaries = citationBoundaries(page);
  for (const quote of quotes) {
    if (!containsQuote(page, normalize(quote), boundaries)) throw new EvidenceError();
  }
}

export function checkEvidence(decision: VerificationDecision, requested: string[], pageText: string) {
  const rows = decision.condicoes;
  if (!requested.length || rows.length !== requested.length) throw new EvidenceError();
  const remaining = requested.map(normalize);
  const states = new Map<string, string>();
  const page = normalize(pageText);
  const boundaries = citationBoundaries(page);
  const sentences = page.split(/(?:[.!;]\s+|\s+[|•]\s+)/u).filter(s => s.length > 0 && s.length <= 300);
  for (const row of rows) {
    const condition = normalize(row.condicao);
    const index = remaining.indexOf(condition);
    if (index < 0) throw new EvidenceError();
    if (states.has(condition) && states.get(condition) !== row.estado) throw new EvidenceError();
    states.set(condition, row.estado);
    remaining.splice(index, 1);
    if (row.estado === "incerta") {
      if (row.prova !== null) throw new EvidenceError();
    } else {
      if (row.prova === null || !containsQuote(page, normalize(row.prova), boundaries)) throw new EvidenceError();
      const desired = stockState(requirement(row.condicao));
      const observed = stockState(row.prova);
      const expected = desired !== null && observed !== null
        ? desired === observed
        : explicitVerdict(row.condicao, row.prova);
      if (expected === null && directComparison(row.condicao)) {
        throw new EvidenceError();
      }
      if (expected !== null) {
        if (expected !== (row.estado === "confirmada")) throw new EvidenceError();
        for (const sentence of sentences) {
          const other = desired !== null ? stockState(sentence) : explicitVerdict(row.condicao, sentence);
          if (other !== null && (desired !== null ? desired === other : other) !== expected) {
            throw new EvidenceError();
          }
        }
      }
    }
  }
  const verdict = rows.some(r => r.estado === "rejeitada") ? "rejeitado" :
    rows.some(r => r.estado === "incerta") ? "incerto" : "confirmado";
  if (decision.decisao !== verdict) throw new EvidenceError();
}
