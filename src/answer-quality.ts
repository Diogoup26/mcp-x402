import * as z from "zod/v4";
import { checkEvidence, checkQuotes, directComparison, EvidenceError } from "./evidence.js";
import type { VerificationDecision } from "./paid-results.js";

// Keep the public result contracts. Do not rely on free-form prose to decide
// whether a mandatory condition failed, including when another row is unknown.
export function verifiedConclusion(decision: VerificationDecision, requested: string[], page: string): VerificationDecision {
  checkEvidence(decision, requested, page);
  // An authentic quotation establishes its presence, not relevance or truth.
  // Recognized predicates have undergone the independent semantic comparison
  // in checkEvidence. For other predicates, never emit a machine-readable
  // confirmation or rejection based solely on a model interpretation.
  const rows = decision.condicoes.map(r =>
    r.estado !== "incerta" && !directComparison(r.condicao)
      ? { ...r, estado: "incerta" as const, prova: null }
      : r);
  const failed = rows.filter(r => r.estado === "rejeitada");
  const missing = rows.filter(r => r.estado === "incerta");
  const interpreted = decision.condicoes.some(r => r.estado !== "incerta" && !directComparison(r.condicao));
  const pt = /[ãõç]|\b(?:garantia|devolução|vendedor|prazo|entrega|envio|produto|preço|iva|portes|página|loja|artigo|em stock|serviço|inclui|aceita|condições)\b/iu.test(requested.join(" "));
  const blocked = failed.map(r => JSON.stringify(r.condicao) + " → " + JSON.stringify(r.prova));
  const gaps = missing.map(r => JSON.stringify(r.condicao));
  const summary: string[] = [];
  if (failed.length) {
    summary.push((pt ? "REJEITAR — a página contradiz: " : "REJECT — the page contradicts: ") + blocked.join("; ") + ".");
  } else if (!missing.length) {
    summary.push(pt ? "AVANÇAR — a página sustenta todas as condições pedidas. Confirma os termos finais antes de agir."
      : "PROCEED — the page supports all requested conditions. Check the final terms before acting.");
  }
  if (missing.length) {
    if (!failed.length) summary.push(pt ? "REVER — prova insuficiente." : "REVIEW — insufficient evidence.");
    summary.push((pt ? "Pedir confirmação de: " : "Request confirmation of: ") + gaps.join("; ") + ".");
  }
  if (interpreted) {
    summary.push(pt ? "Existem interpretações da IA cuja relação com a condição não pôde ser validada. Não as trates como prova."
      : "Includes model interpretations whose relevance could not be independently verified. Do not treat them as evidence.");
  }
  // Avoid a second, unchecked verdict embedded in a model-generated explanation.
  const condicoes = rows.map(r => ({
    ...r,
    explicacao: r.estado === "incerta"
      ? (pt ? "O texto não permite decidir. Confirma esta condição na fonte." : "Insufficient evidence. Check this condition with the source.")
      : (r.estado === "confirmada"
        ? (pt ? "A página sustenta " : "The page supports ")
        : (pt ? "A página contradiz " : "The page contradicts ")) + JSON.stringify(r.condicao) + ": " + JSON.stringify(r.prova),
  }));
  const decisao = failed.length ? "rejeitado" : missing.length ? "incerto" : "confirmado";
  return { decisao, condicoes, resumo: summary.join(" ") };
}

const line = z.string().trim().min(1).max(1200).regex(/^[^\r\n]+$/u);
const analysis = z.object({
  conclusao: line,
  provas: z.array(line).min(1).max(8),
  limites: line,
  acao: line,
}).strict();

// Facts are excerpts, not model paraphrases. Summary and action are explicitly
// interpretations, not a second decision-verification API.
export function pageReport(raw: string, page: string) {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new EvidenceError(); }
  const parsed = analysis.safeParse(value);
  if (!parsed.success) throw new EvidenceError();
  const { conclusao, provas, limites, acao } = parsed.data;
  checkQuotes(provas, page);
  if (directComparison(conclusao)) {
    // A standalone verifiable assertion cannot rely on an unrelated excerpt.
    let supported = false;
    for (const prova of provas) {
      try {
        checkEvidence({
          decisao: "confirmado", resumo: "",
          condicoes: [{ condicao: conclusao, estado: "confirmada", prova, explicacao: "" }],
        }, [conclusao], page);
        supported = true;
        break;
      } catch (error) {
        if (!(error instanceof EvidenceError)) throw error;
      }
    }
    if (!supported) throw new EvidenceError();
  }
  return [
    (directComparison(conclusao) ? "1. Resumo — conclusão sustentada pelo excerto: " :
      "1. Resumo — interpretação da IA (relevância não verificada de forma independente): ") + conclusao,
    "2. Factos principais — excertos da página:\n" + provas.map(q => "- " + JSON.stringify(q)).join("\n"),
    "3. Riscos ou limitações: " + limites,
    "4. Ações recomendadas pela IA (não constituem confirmação): " + acao,
  ].join("\n\n");
}
