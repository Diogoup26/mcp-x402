import { checkEvidence, directComparison } from "./evidence.js";
import type { VerificationDecision } from "./paid-results.js";

// Keep the public result contracts. Do not rely on free-form prose to decide
// whether a mandatory condition failed, including when another row is unknown.
export function verifiedConclusion(decision: VerificationDecision, requested: string[], page: string): VerificationDecision {
  checkEvidence(decision, requested, page);
  const rows = decision.condicoes;
  const failed = rows.filter(r => r.estado === "rejeitada");
  const missing = rows.filter(r => r.estado === "incerta");
  const interpreted = rows.some(r => r.estado !== "incerta" && !directComparison(r.condicao));
  const pt = /[ãõç]|\b(?:garantia|devolução|vendedor|prazo|entrega|envio|produto|preço|iva|portes|página|loja|artigo|em stock|serviço|inclui|aceita|condições)\b/iu.test(requested.join(" "));
  const blocked = failed.map(r => JSON.stringify(r.condicao) + " → " + JSON.stringify(r.prova));
  const gaps = missing.map(r => JSON.stringify(r.condicao));
  const summary: string[] = [];
  if (failed.length) {
    summary.push((pt ? "REJEITAR — a página contradiz: " : "REJECT — the page contradicts: ") + blocked.join("; ") + ".");
  } else if (interpreted && !missing.length) {
    summary.push(pt ? "REVER — a IA considera as condições cumpridas." : "REVIEW — the model considers the conditions met.");
  } else if (!missing.length) {
    summary.push(pt ? "AVANÇAR — a página sustenta todas as condições pedidas. Confirma os termos finais antes de agir."
      : "PROCEED — the page supports all requested conditions. Check the final terms before acting.");
  }
  if (missing.length) {
    if (!failed.length) summary.push(pt ? "REVER — prova insuficiente." : "REVIEW — insufficient evidence.");
    summary.push((pt ? "Pedir confirmação de: " : "Request confirmation of: ") + gaps.join("; ") + ".");
  }
  if (interpreted) {
    summary.push(pt ? "Há interpretações da IA. Revê os excertos antes de decidir."
      : "Includes model interpretations. Review the excerpts before acting.");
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
  return { decisao: decision.decisao, condicoes, resumo: summary.join(" ") };
}
