import assert from "node:assert/strict";
import test from "node:test";
import { verificationDecisionSchema } from "../dist/paid-results.js";
import { load } from "cheerio";
import { checkEvidence, verificationText } from "../dist/evidence.js";

// Synthetic cases. Each row has an independent requirement and five source
// excerpts, labelled by hand. The labels never enter the page or the request.
// Exercise the validator with controlled outputs, never a live language model.
const facts = [
  ["Warranty lasts at least a year", "12-month warranty", "Warranty lasts 90 days", "Lifetime support", "Two-year warranty", "No warranty"],
  ["Returns are free", "Free returns", "Buyer pays return postage", "Returns accepted", "Return shipping is included", "Returns cost £5"],
  ["In stock now", "Available now", "Sold out", "Contact the seller", "In stock today", "Available next month only"],
  ["Seller is authorized", "Authorized retailer", "Unauthorized dealer", "Independent seller", "Manufacturer-approved seller", "No manufacturer authorization"],
  ["Garantia mínima de 24 meses", "Garantia de 2 anos", "Garantia de 6 meses", "Consulte as condições", "Garantia de 36 meses", "Sem garantia"],
  ["Entrega em Portugal", "Entrega em todo o território português", "Só entregamos em Espanha", "Envio internacional", "Enviamos para Portugal", "Excluímos Portugal"],
  ["Devolução em 30 dias ou mais", "Pode devolver em 30 dias", "Prazo máximo de 14 dias", "Contacte-nos para devolver", "Prazo de 40 dias", "Não aceitamos devoluções"],
  ["IVA incluído", "O preço inclui IVA", "Acresce IVA", "Preço sob consulta", "IVA já incluído", "Valores sem IVA"],
  ["Envío gratuito", "Gastos de envío incluidos", "Envío por 9 euros", "Paquetería urgente", "Envío gratis", "El cliente paga el envío"],
  ["Producto nuevo", "Artículo nuevo", "Usado", "Artículo en tienda", "Sin estrenar", "Reacondicionado"],
  ["Admite tarjeta", "Se acepta tarjeta", "Solo efectivo", "Pago seguro", "Pago con tarjeta", "No se admiten tarjetas"],
  ["Devolución durante 15 días", "15 días para devolver", "Solo 7 días", "Consulte nuestra política", "Plazo de 30 días", "Venta final sin devolución"],
  ["Livraison sous 5 jours", "Livraison en 3 jours", "Livraison en 10 jours", "Numéro de suivi fourni", "Livraison en 5 jours", "Délai minimum de 6 jours"],
  ["En stock", "Stock disponible", "Rupture de stock", "Voir détails", "Disponible en magasin", "Indisponible"],
  ["Retour gratuit", "Retour sans frais", "Frais de retour de 5 €", "Retours possibles", "Retour gratuit", "Retour aux frais du client"],
  ["Vendeur agréé", "Revendeur agréé", "Vendeur non agréé", "Vendeur local", "Distributeur agréé", "Aucun agrément"],
  ["Kostenloser Versand", "Versand gratis", "Versand kostet 8 €", "Lieferung per Post", "Versand inklusive", "Versand gegen Gebühr"],
  ["Mindestens zwei Jahre Garantie", "24 Monate Garantie", "Ein Jahr Garantie", "Weitere Informationen", "Drei Jahre Garantie", "Keine Garantie"],
  ["Neuware", "Fabrikneu", "Gebraucht", "Artikelbeschreibung", "Neu und unbenutzt", "Generalüberholt"],
  ["Preis höchstens 50 Euro", "Preis 49 €", "Preis 51 €", "Preis auf Anfrage", "Preis 50 €", "Preis 60 €"],
];
const labels = ["confirmada", "rejeitada", "incerta", "confirmada", "rejeitada"];
const overall = { confirmada: "confirmado", rejeitada: "rejeitado", incerta: "incerto" };
function row(condicao, estado, prova) {
  return { condicao, estado, prova, explicacao: "Fixture" };
}
function result(decisao, ...condicoes) {
  return verificationDecisionSchema.parse({ decisao, condicoes, resumo: "Fixture" });
}

test("100 labelled source/condition pairs and 100 absent citations", () => {
  const count = { confirmada: 0, rejeitada: 0, incerta: 0 };
  const seen = new Set();
  for (const [condition, ...examples] of facts) {
    for (const [i, excerpt] of examples.entries()) {
      const expected = labels[i];
      const page = "Product details. " + excerpt + ". End of terms.";
      const gold = result(overall[expected], row(condition, expected, expected === "incerta" ? null : excerpt));
      seen.add(JSON.stringify([condition, page]));
      count[expected]++;
      assert.doesNotThrow(() => checkEvidence(gold, [condition], page));
      const fabricated = result("confirmado", row(condition, "confirmada", "Unsupported claim outside the source"));
      assert.throws(() => checkEvidence(fabricated, [condition], page), { name: "EvidenceError" });
      const wrongSource = result("confirmado", row(condition, "confirmada", examples[(i + 1) % examples.length]));
      assert.throws(() => checkEvidence(wrongSource, [condition], page), { name: "EvidenceError" });
    }
  }
  assert.equal(seen.size, 100);
  assert.deepEqual(count, { confirmada: 40, rejeitada: 40, incerta: 20 });
});

test("page excerpts keep visible block breaks without splitting inline words", () => {
  for (const [markup, proof] of [
    ["<h1>Oferta</h1><p>Garantia de 12 meses</p><p>Entrega</p>", "Garantia de 12 meses"],
    ["<ul><li>Returns accepted</li><li>In stock</li><li>New product</li></ul>", "In stock"],
    ["<table><tr><th>Tipo</th><td>Novo</td></tr><tr><th>Cor</th><td>Azul</td></tr></table>", "Novo"],
    ["<p>Oferta</p><p>Produto <strong>em</strong> stock.</p>", "Produto em stock."],
    ["Preços<br>19,99 €<hr>devoluções", "19,99 €"],
  ]) {
    const page = verificationText(load("<main>" + markup + "<p>Other terms and conditions apply. Please consult the product and service specifications before purchase.</p></main>"), null, 12000);
    assert.ok(page.length > 80);
    assert.doesNotThrow(() => checkEvidence(result("confirmado", row("Item", "confirmada", proof)), ["Item"], page));
  }
  const negated = verificationText(load("<main>un<b>available</b></main>"), null, 12000);
  assert.equal(negated, "unavailable");
  assert.throws(() => checkEvidence(result("confirmado", row("Item", "confirmada", "available")), ["Item"], negated));
  assert.equal(verificationText(load(""), "Product <A> costs 10 €", 100), "Product <A> costs 10 €");
  assert.equal(verificationText(load(""), "Price 50.99 EUR", 8), "Price");
  assert.equal(verificationText(load(""), "Price 1 200,99 EUR", 8), "Price");
  assert.equal(verificationText(load(""), "Price 20 EUR", 8), "Price 20");
});

test("citations cannot cut through a word or a numeric amount", () => {
  const request = ["Condition"];
  const check = (page, proof) => checkEvidence(
    result("confirmado", row(request[0], "confirmada", proof)), request, page);
  for (const [page, fragment] of [
    ["Product unavailable now", "available"],
    ["Vendedor desautorizado", "autorizado"],
    ["Produto inacessível", "acessível"],
    ["Preço 50,99 €", "Preço 50"],
    ["Price 50.99 EUR", "99 EUR"],
    ["Price 1 200 EUR", "200 EUR"],
    ["Preço 1\u202f200,00 €", "Preço 1"],
    ["Preço 1.250,50 €", "250,50 €"],
  ]) {
    assert.throws(() => check(page, fragment), { name: "EvidenceError" });
    assert.doesNotThrow(() => check(page, page));
  }
  assert.doesNotThrow(() => check("Unavailable before June, available now.", "available"));
  assert.doesNotThrow(() => check("Valor 1 200,50 €.", "1 200,50 €"));
  assert.doesNotThrow(() => check("Promoção (50,99 €).", "50,99 €"));
});

test("supports whitespace and Unicode normalization, preserves condition identity and multiplicity", () => {
  const a = row("Price", "confirmada", "Price 25 €");
  const b = row("Seller", "rejeitada", "Loja Café");
  const source = "Price\u00a025  € and Loja Cafe\u0301.";
  const valid = result("rejeitado", a, b);
  assert.doesNotThrow(() => checkEvidence(valid, ["Price", "Seller"], source));
  assert.doesNotThrow(() => checkEvidence(result("confirmado", a, a), ["Price", "Price"], source));
  for (const invalid of [result("confirmado", a, a), result("confirmado", a, b),
    result("rejeitado", a), result("rejeitado", b, b), result("rejeitado", a, { ...b, condicao: "Other" })]) {
    assert.throws(() => checkEvidence(invalid, ["Price", "Seller"], source), { name: "EvidenceError" });
  }
  for (const proof of ["", null, " ", "Price 250 €", "Price 2", "5 €"]) {
    assert.throws(() => checkEvidence(result("confirmado", { ...a, prova: proof }), ["Price"], source));
  }
  assert.throws(() => checkEvidence(result("incerto", row("Price", "incerta", "Price")), ["Price"], source));
  assert.throws(() => checkEvidence(result("rejeitado", a), ["Price"], source));
});

test("standalone availability claims cannot reverse an explicit stock status", () => {
  const check = (condition, proof, status, page = proof) =>
    checkEvidence(result(overall[status], row(condition, status, proof)), [condition], page);
  for (const [yes, no] of [
    ["In stock now", "Sold out"], ["The product is in stock.", "Out of stock."],
    ["Produto em stock", "Esgotado"], ["Em estoque", "Sem estoque"],
    ["En stock", "Agotado"], ["En stock", "Rupture de stock"],
    ["Auf Lager", "Ausverkauft"],
  ]) {
    assert.throws(() => check(yes, no, "confirmada"), { name: "EvidenceError" });
    assert.throws(() => check(no, yes, "confirmada"), { name: "EvidenceError" });
    assert.throws(() => check(yes, yes, "rejeitada"), { name: "EvidenceError" });
    assert.doesNotThrow(() => check(yes, no, "rejeitada"));
    assert.doesNotThrow(() => check(no, no, "confirmada"));
    assert.doesNotThrow(() => check(yes, yes, "confirmada"));
  }
  assert.throws(() => check("In stock", "in stock", "confirmada", "Product not in stock."), { name: "EvidenceError" });
  assert.throws(() => check("Em stock", "em stock", "confirmada", "Não está em stock."), { name: "EvidenceError" });
  assert.doesNotThrow(() => check("In stock", "not in stock", "rejeitada"));
  // Mixed clauses, historical descriptions and unrelated conditions require interpretation.
  assert.doesNotThrow(() => check("In stock", "Previously sold out, now in stock.", "confirmada"));
  assert.doesNotThrow(() => check("The page offers notifications for unavailable products", "Sold out", "confirmada"));
});
