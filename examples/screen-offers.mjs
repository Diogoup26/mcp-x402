import { createHash, randomUUID } from "node:crypto";
import { checkOffer } from "./checked-offer.mjs";

// No network. These are sample outputs, with the same requirements for each shop.
const requirements = ["The warranty lasts at least 12 months.", "In stock"];
for (const [shop, warranty, quote, state, verdict] of [
  ["one", "24-month warranty", "In stock", "confirmada", "confirmado"],
  ["two", "24-month warranty", "Sold out", "rejeitada", "rejeitado"],
  ["three", "24-month warranty", null, "incerta", "incerto"],
]) {
  const url = "https://" + shop + ".example/item";
  const text = ["Refurbished computer", warranty, quote ?? "Call for details", "Terms apply to purchases from this store."].join(". ");
  const response = {
    source: url, title: "Illustrative offer", verifiedAt: "2026-01-01T00:00:00Z",
    verificationId: randomUUID(), pageHash: "sha256:" + createHash("sha256").update(text).digest("hex"),
    decisao: { decisao: verdict, resumo: "Illustrative outcome", condicoes: [
      { condicao: requirements[0], estado: "confirmada", prova: warranty, explicacao: "Warranty exceeds one year." },
      { condicao: requirements[1], estado: state, prova: quote, explicacao: quote ?? "No stock status given." },
    ] },
  };
  const { action, reasons } = checkOffer({ url, condicoes: requirements }, response, text);
  console.log("Simulated offer", shop, action);
  for (const reason of reasons) console.log(" ", reason.condition, reason.status, reason.quote ?? "no quote");
}
