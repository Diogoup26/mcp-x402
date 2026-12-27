import assert from "node:assert/strict";
import test from "node:test";
import { verificationDecisionSchema } from "../dist/paid-results.js";
import { checkEvidence, verificationText } from "../dist/evidence.js";
import { explicitVerdict } from "../dist/explicit-claims.js";
import { pageReport, verifiedConclusion } from "../dist/answer-quality.js";
import { VERIFICATION_PREVIEW_CASES, BAZAAR_TOOL_EXAMPLES } from "../dist/tool-metadata.js";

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

test("reject every reversed or unsupported assertion even with an authentic quotation", () => {
  const mistakes = [];
  let total = 0;
  for (const [condition, ...examples] of facts) {
    for (const [i, excerpt] of examples.entries()) {
      for (const state of ["confirmada", "rejeitada"]) {
        if (labels[i] === state) continue;
        total++;
        const answer = result(overall[state], row(condition, state, excerpt));
        try {
          checkEvidence(answer, [condition], "Product details. " + excerpt + ". End of terms.");
          mistakes.push([condition, state, excerpt]);
        } catch (error) {
          assert.equal(error.name, "EvidenceError");
        }
      }
    }
  }
  assert.equal(total, 120);
  assert.deepEqual(mistakes, []);
});

test("additional comparisons: boundary, new phrasing, opposite and insufficient proof", () => {
  for (const [condition, yes, no, gap] of [
    ["Devoluções grátis?", "Taxa de devolução: 0,00 €", "Devolução custa 15 €", "Envio gratuito"],
    ["Are returns free?", "Return fee: $0", "Returns cost £0.01", "Price: €20"],
    ["Preço até 749 €", "Preço 748,99 EUR", "Preço 749,01 EUR", "Price 25 USD"],
    ["Minimum warranty of 36 months", "3-year warranty", "Warranty: 35 months", "Lifetime support"],
    ["Return window of at least 21 days", "Returns accepted within 21 days of delivery.", "Return window: 20 days", "Returns accepted"],
    ["Livraison sous 9 jours", "Livraison en 9 jours", "Livraison en 10 jours", "Délai minimum de 5 jours"],
    ["Mindestens drei Jahre Garantie", "36 Monate Garantie", "35 Monate Garantie", "Garantiebedingungen"],
    ["Envío gratuito", "Envío por 0 euros", "Envío por 17 euros", "Pago seguro"],
    ["Vendedor autorizado", "Revendedor autorizado", "Vendedor não autorizado", "Vendedor independente"],
    ["Entrega em Espanha", "Enviamos para Espanha", "Apenas enviamos para França", "Enviamos para Itália"],
  ]) {
    for (const [proof, truth] of [[yes, true], [no, false], [gap, null]]) {
      assert.equal(explicitVerdict(condition, proof), truth, condition + ": " + proof);
      for (const state of ["confirmada", "rejeitada"]) {
        const check = () => checkEvidence(result(overall[state], row(condition, state, proof)), [condition], proof);
        if (truth === (state === "confirmada")) assert.doesNotThrow(check);
        else assert.throws(check, {name:"EvidenceError"});
      }
    }
  }
});

test("questions, not just noun phrases, preserve polarity and strict vs inclusive thresholds", () => {
  for (const [condition, positive, negative] of [
    ["Does the shop accept free returns?", "Free returns", "Buyer pays return postage"],
    ["Is the item in stock?", "In stock", "Sold out"],
    ["A garantia é de pelo menos 24 meses?", "Garantia de 24 meses", "Garantia de 12 meses"],
    ["O vendedor é autorizado?", "Vendedor autorizado", "Vendedor não autorizado"],
    ["O produto é novo?", "Produto novo", "Usado"],
    ["Posso devolver sem custos?", "Devoluções gratuitas", "Devolução custa 5 €"],
    ["Preço inferior a 50 €", "Preço 49,99 €", "Preço 50 €"],
    ["Preço até 50 €", "Preço 50 €", "Preço 50,01 €"],
  ]) {
    for (const [proof, state] of [[positive, "confirmada"], [negative, "rejeitada"]]) {
      const check = s => checkEvidence(result(overall[s], row(condition, s, proof)), [condition], proof);
      assert.doesNotThrow(() => check(state), condition);
      assert.throws(() => check(state === "rejeitada" ? "confirmada" : "rejeitada"), {name:"EvidenceError"}, condition);
    }
  }
});

test("the conclusion follows validated conditions, never the prose supplied by the model", () => {
  const yes = row("IVA incluído", "confirmada", "O preço inclui IVA");
  const no = row("Devoluções grátis", "rejeitada", "Devolução custa 15 €");
  const gap = row("Vendedor autorizado", "incerta", null);
  const page = "O preço inclui IVA. Devolução custa 15 €. Vendedor independente.";
  for (const [status, rows, expected] of [
    ["confirmado", [yes], /^AVANÇAR/],
    ["incerto", [yes, gap], /^REVER.*Vendedor autorizado/],
    ["rejeitado", [gap, no, yes], /^REJEITAR.*Devoluções grátis.*15 €.*Vendedor autorizado/],
  ]) {
    const output = verifiedConclusion(result(status, ...rows), rows.map(r => r.condicao), page);
    assert.match(output.resumo, expected);
    assert.doesNotMatch(JSON.stringify(output), /Fixture/);
  }
  assert.throws(() => verifiedConclusion(result("incerto", yes, {...yes, estado:"incerta", prova:null}),
    [yes.condicao, yes.condicao], page), {name:"EvidenceError"});
  const free = row("The page names a seller", "confirmada", "Example Store");
  const uncertain = verifiedConclusion(result("confirmado", free), [free.condicao], "Example Store");
  assert.match(uncertain.resumo, /^REVIEW.*model interpretations/);
  assert.equal(uncertain.decisao, "incerto");
  assert.equal(uncertain.condicoes[0].estado, "incerta");
  assert.equal(uncertain.condicoes[0].prova, null);
});

test("authentic but irrelevant evidence cannot confirm or reject unsupported conditions", () => {
  const examples = [
    ["Certificação ISO 9001 válida", "O prazo de entrega é de 2 dias"],
    ["Compatible with controller AX-782", "Product available in blue"],
    ["Elegibilidade para adesão premium sem pagamento", "Envio gratuito"],
    ["Material de aço inoxidável 316L", "Garantia de 2 anos"],
  ];
  for (const [condition, proof] of examples) {
    for (const state of ["confirmada", "rejeitada"]) {
      const answer = verifiedConclusion(result(overall[state], row(condition, state, proof)), [condition], proof);
      assert.equal(answer.decisao, "incerto", condition);
      assert.equal(answer.condicoes[0].estado, "incerta");
      assert.equal(answer.condicoes[0].prova, null);
      assert.doesNotMatch(answer.resumo, /^(AVANÇAR|PROCEED|REJEITAR|REJECT)/);
    }
  }
  const unknown = row(examples[0][0], "confirmada", examples[0][1]);
  const good = row("Garantia mínima de 2 anos", "confirmada", "Garantia de 3 anos");
  const bad = row("Devoluções grátis", "rejeitada", "Devolução custa 5 €");
  const page = [examples[0][1], good.prova, bad.prova].join(". ") + ".";
  const mixed = verifiedConclusion(result("confirmado", unknown, good), [unknown.condicao, good.condicao], page);
  assert.equal(mixed.decisao, "incerto");
  assert.equal(mixed.condicoes[1].estado, "confirmada");
  const rejected = verifiedConclusion(result("rejeitado", unknown, good, bad), [unknown.condicao, good.condicao, bad.condicao], page);
  assert.equal(rejected.decisao, "rejeitado");
  assert.equal(rejected.condicoes[0].estado, "incerta");
  assert.match(rejected.resumo, /^REJEITAR/);
});

test("delivery coverage distinguishes all territory, mainland and individual islands", () => {
  const need = "Entrega em todo o território português";
  const mainland = "Entregamos em Portugal continental";
  const exclusion = "Não entregamos nos Açores";
  const page = mainland + ". " + exclusion + ". Não entregamos na Madeira.";
  assert.throws(() => verifiedConclusion(result("confirmado", row(need, "confirmada", mainland)), [need], page), {name:"EvidenceError"});
  const no = verifiedConclusion(result("rejeitado", row(need, "rejeitada", exclusion)), [need], page);
  assert.equal(no.decisao, "rejeitado");
  for (const condition of ["Entrega em Portugal continental", "Entrega nos Açores", "Entrega na Madeira", "Entrega em Portugal", need]) {
    const yes = verifiedConclusion(result("confirmado", row(condition, "confirmada", need)), [condition], need);
    assert.equal(yes.decisao, "confirmado", condition);
  }
  assert.throws(() => verifiedConclusion(result("confirmado", row(need, "confirmada", need)), [need], need + ". " + exclusion + "."), {name:"EvidenceError"});
  assert.throws(() => checkEvidence(result("confirmado", row("Entrega em Portugal", "confirmada", mainland)), ["Entrega em Portugal"], mainland), {name:"EvidenceError"});
});

test("advertised static cases agree with the live verdict guard on the supplied reference excerpts", () => {
  for (const example of [...Object.values(VERIFICATION_PREVIEW_CASES), BAZAAR_TOOL_EXAMPLES.verificar_condicoes]) {
    const expected = example.output.decisao;
    const evidence = expected.condicoes.flatMap(r => r.prova ? [r.prova] : []).join(". ");
    const checked = verifiedConclusion(expected, example.input.condicoes, evidence);
    assert.equal(checked.decisao, expected.decisao);
    assert.deepEqual(checked.condicoes.map(r => [r.estado,r.prova]), expected.condicoes.map(r => [r.estado,r.prova]));
  }
  const condition = "The subscription can be cancelled without a penalty";
  assert.equal(explicitVerdict(condition, "Cancellation incurs a penalty"), false);
  assert.equal(explicitVerdict(condition, "Cancellation without penalty"), true);
  assert.equal(explicitVerdict(condition, "Cancellation without penalty only for annual plans"), null);
});

test("conflicting standalone statements, clipped restrictions and unrelated costs cannot support a yes", () => {
  for (const [condition, proof, page] of [
    ["Free returns", "Free returns", "Free returns. Returns cost £3."],
    ["Garantia mínima de 2 anos", "Garantia de 2 anos", "Garantia de 2 anos. Garantia de 12 meses."],
    ["Preço máximo de 50 euros", "49 €", "Desconto de 49 €."],
    ["Preço máximo de 50 euros", "49 €", "Portes: 49 €."],
    ["Preço máximo de 50 euros", "49 €", "49 €/mês."],
    ["Delivery within 2 days", "Delivery takes 2 days", "Delivery takes 2 days for members."],
    ["In stock", "In stock", "In stock. Sold out."],
    ["Free shipping", "Free shipping", "Free shipping?"],
  ]) {
    assert.throws(() => checkEvidence(result("confirmado", row(condition,"confirmada",proof)), [condition], page),
      {name:"EvidenceError"}, page);
    assert.doesNotThrow(() => checkEvidence(result("incerto", row(condition,"incerta",null)), [condition], page));
  }
});

test("reports require direct excerpts, limitations, conclusion and action", () => {
  const data = { conclusao:"Review", provas:["Warranty: 6 months"], limites:"Missing terms", acao:"Ask seller" };
  const render = changes => pageReport(JSON.stringify({...data, ...changes}), "Warranty: 6 months. No free returns.");
  assert.match(render({}), /Review.*Warranty: 6 months.*Missing terms.*Ask seller/s);
  assert.throws(() => render({conclusao:"Warranty at least 1 year"}), {name:"EvidenceError"});
  assert.doesNotThrow(() => render({conclusao:"Warranty at least 6 months"}));
  assert.throws(() => render({conclusao:"Free returns", provas:["No free returns"]}), {name:"EvidenceError"});
  for (const bad of [{provas:[]}, {provas:["free returns"]}, {provas:["Warranty: 12 months"]},
    {acao:" "}, {limites:null}, {conclusao:""}]) assert.throws(() => render(bad), {name:"EvidenceError"});
});

test("page excerpts keep visible block breaks without splitting inline words", () => {
  for (const [markup, proof] of [
    ["<h1>Oferta</h1><p>Garantia de 12 meses</p><p>Entrega</p>", "Garantia de 12 meses"],
    ["<ul><li>Returns accepted</li><li>In stock</li><li>New product</li></ul>", "In stock"],
    ["<table><tr><th>Tipo</th><td>Novo</td></tr><tr><th>Cor</th><td>Azul</td></tr></table>", "Novo"],
    ["<p>Oferta</p><p>Produto <strong>em</strong> stock.</p>", "Produto em stock."],
    ["Preços<br>19,99 €<hr>devoluções", "19,99 €"],
  ]) {
    const page = verificationText("<main>" + markup + "<p>Other terms and conditions apply. Please consult the product and service specifications before purchase.</p></main>", null, 12000);
    assert.ok(page.length > 80);
    assert.doesNotThrow(() => checkEvidence(result("confirmado", row("Item", "confirmada", proof)), ["Item"], page));
  }
  const negated = verificationText("<main>un<b>available</b></main>", null, 12000);
  assert.equal(negated, "unavailable");
  assert.throws(() => checkEvidence(result("confirmado", row("Item", "confirmada", "available")), ["Item"], negated));
  assert.equal(verificationText("", "Product <A> costs 10 €", 100), "Product <A> costs 10 €");
  assert.equal(verificationText("", "Price 50.99 EUR", 8), "Price");
  assert.equal(verificationText("", "Price 1 200,99 EUR", 8), "Price");
  assert.equal(verificationText("", "Price 20 EUR", 8), "Price 20");
  assert.equal(verificationText("<main>Visible <script>Hidden</script><div hidden>Hidden</div><template>Hidden</template> text</main>", null, 100), "Visible text");
  assert.throws(() => verificationText("<div>".repeat(520) + "Text" + "</div>".repeat(520), null, 100), /complexidade/);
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
    ["Em stock", "O produto está esgotado."], ["Produto em estoque", "Produto está sem estoque"],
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

test("a quote cannot omit an adjacent negation about returns or delivery", () => {
  for (const [condition, fragment, sentence] of [
    ["Aceita devoluções", "aceita devoluções", "A loja não aceita devoluções."],
    ["Entrega em Portugal", "entrega em Portugal", "A loja na\u0303o\u00a0entrega em Portugal."],
    ["Free returns", "free returns", "There are no free returns."],
    ["Free returns", "free returns", "We do not offer free returns."],
    ["Ships to Portugal", "ship to Portugal", "We do not ship to Portugal."],
    ["Ships to Portugal", "ship to Portugal", "We don’t ship to Portugal."],
    ["Aceita devoluções", "aceita devoluções", "O vendedor (não aceita devoluções)."],
  ]) {
    const clipped = result("confirmado", row(condition, "confirmada", fragment));
    assert.throws(() => checkEvidence(clipped, [condition], sentence), { name: "EvidenceError" });
    const complete = result("rejeitado", row(condition, "rejeitada", sentence));
    assert.doesNotThrow(() => checkEvidence(complete, [condition], sentence));
  }
});

test("a complete negation, a separate positive occurrence and Portuguese place names remain valid", () => {
  for (const [condition, fragment, sentence] of [
    ["Não aceita devoluções", "não aceita devoluções", "A loja não aceita devoluções."],
    ["Loja B aceita devoluções", "aceita devoluções", "A não aceita devoluções. B aceita devoluções."],
    ["Recolha no Porto", "Porto", "Recolha no Porto."],
    ["Entrega em Portugal", "entrega em Portugal", "A loja entrega em Portugal."],
    ["Ships to Portugal", "ship to Portugal", "We ship to Portugal."],
    ["Free returns", "free returns", "We offer free returns."],
  ]) {
    const valid = result("confirmado", row(condition, "confirmada", fragment));
    assert.doesNotThrow(() => checkEvidence(valid, [condition], sentence));
  }
});

test("a full sentence must agree with the verdict for a directly comparable requirement", () => {
  for (const [condition, positive, negative] of [
    ["Aceita devoluções", "A loja aceita devoluções.", "A loja não aceita devoluções."],
    ["Entrega em Portugal", "We ship to Portugal.", "A loja não entrega em Portugal."],
    ["Ships to Portugal", "The seller ships to Portugal.", "We do not ship to Portugal."],
    ["Free returns", "We offer free returns.", "There are no free returns."],
    ["Não aceita devoluções", "Não aceitamos devoluções", "Aceitamos devoluções."],
    ["Preço máximo de 50 euros", "O preço é 50,00 €.", "Preço 50,01 EUR."],
    ["Maximum price of 20.25 EUR", "Price: 20.24 EUR", "O preço é 65 euros."],
    ["Garantia mínima de 24 meses", "Garantia de 2 anos.", "Garantia de 12 meses."],
    ["Warranty at least 1 year", "12-month warranty", "Warranty of 11 months."],
    ["Prazo de devolução de pelo menos 30 dias", "Return window: 30 days", "O prazo de devolução é de 7 dias."],
  ]) {
    for (const [proof, truth] of [[positive, true], [negative, false]]) {
      assert.equal(explicitVerdict(condition, proof), truth, condition);
      for (const status of ["confirmada", "rejeitada"]) {
        const check = () => checkEvidence(result(overall[status], row(condition, status, proof)), [condition], proof);
        if ((status === "confirmada") === truth) assert.doesNotThrow(check);
        else assert.throws(check, {name:"EvidenceError"});
      }
    }
  }
});

test("different subjects, currencies, ambiguous periods and qualifications cannot settle a direct comparison", () => {
  for (const [condition, proof] of [
    ["Entrega em Portugal", "We do not ship to Spain."],
    ["Entrega em Portugal", "Não entregamos em Portugal aos domingos."],
    ["Free returns", "We accept returns."],
    ["Aceita devoluções", "Não aceita devoluções gratuitas."],
    ["Free returns", "No free returns for customers abroad."],
    ["Garantia mínima de 24 meses", "Garantia de 12 meses para baterias."],
    ["Garantia mínima de 24 meses", "Garantia até 36 meses."],
    ["Preço máximo de 50 euros", "Preço 55 USD"],
    ["Preço máximo de 50 euros", "Preço: 1.000 EUR"],
    ["Preço máximo de 50 euros", "Preço de 50 € por mês."],
    ["Devolução em 30 dias", "O prazo de devolução é de 7 dias."],
    ["Return window of at least 30 days", "Return window: 7 business days."],
  ]) assert.equal(explicitVerdict(condition, proof), null);
});

test("commercial terms are checked in both directions, including exact limits", () => {
  for (const [condition, positive, negative] of [
    ["Entrega em França", "A loja envia para França.", "Não enviamos para França."],
    ["Preço até 65 EUR", "Preço: 63,25 euros.", "O preço é 65,01 EUR."],
    ["Garantia de pelo menos 3 anos", "Garantia: 36 meses.", "Garantia: 35 meses."],
    ["Free returns", "We offer free returns.", "We don’t offer free returns."],
    ["Produto em stock", "Produto em stock.", "Produto está sem stock."],
    ["Return window of at least 14 days", "Return window: 21 days", "Return window: 13 days"],
    ["Envio gratuito", "O envio é gratuito.", "O envio custa 7 euros."],
    ["Entrega nos Açores", "Enviamos para os Açores.", "Não enviamos para os Açores."],
    ["Tem garantia de dois anos", "A garantia dura dois anos.", "A garantia dura só um ano."],
    ["Entrega em 48 horas ou menos", "A entrega demora 36 horas.", "A entrega demora 72 horas."],
    ["O preço inclui IVA", "IVA incluído.", "Ao preço acresce o IVA."],
    ["O artigo está disponível para compra", "Pode comprar agora.", "As vendas deste artigo foram suspensas."],
    ["Portes grátis", "Portes: 0,00 €", "Os portes custam 0,01 EUR."],
    ["Delivery within 2 days", "Delivery takes 48 hours.", "Delivery takes 49 hours."],
    ["VAT included", "O preço inclui o IVA.", "IVA não incluído."],
    ["Envio gratuito", "Shipping costs 0 EUR.", "Shipping is not free."],
    ["Entrega na Madeira", "Enviamos para a Madeira.", "Não enviamos para a Madeira."],
    ["Garantia mínima de 2 anos", "Two-year warranty", "Warranty lasts one year."],
    ["Available for purchase", "Buy now.", "Sales are suspended."],
  ]) {
    for (const [proof, truth] of [[positive, true], [negative, false]]) {
      for (const status of ["confirmada", "rejeitada"]) {
        const check = () => checkEvidence(result(overall[status], row(condition, status, proof)), [condition], proof);
        if ((status === "confirmada") === truth) assert.doesNotThrow(check, condition);
        else assert.throws(check, {name:"EvidenceError"}, condition + " / " + proof);
      }
    }
  }
});

test("incomplete quotes omit exclusions, negations or shipping thresholds", () => {
  for (const [condition, fragment, page] of [
    ["Free returns", "Free returns", "Free returns are not available."],
    ["Entrega em Portugal", "Entrega em Portugal", "Entrega em Portugal, exceto nas ilhas."],
    ["Envio gratuito", "Envio gratuito", "Envio gratuito apenas para compras acima de 50 €."],
    ["IVA incluído", "IVA", "Valores sem IVA."],
    ["Free shipping", "Free shipping", "Free shipping only for orders over 25 EUR."],
  ]) {
    assert.throws(() => checkEvidence(result("confirmado", row(condition, "confirmada", fragment)), [condition], page),
      {name:"EvidenceError"});
  }
  for (const [condition, excerpt] of [
    ["Entrega na Madeira", "Não enviamos para os Açores."],
    ["Delivery within two days", "Delivery takes 3 business days."],
    ["Garantia mínima de dois anos", "Garantia de 12 meses para acessórios."],
    ["Tem garantia de dois anos", "Garantia de 36 meses."],
    ["Envio gratuito", "Portes grátis a partir de 100 euros."],
    ["O preço inclui IVA", "IVA incluído apenas na Europa."],
  ]) assert.equal(explicitVerdict(condition, excerpt), null);
});

test("mixed conditions must agree with the overall result", () => {
  const yes = row("A", "confirmada", "A");
  const no = row("B", "rejeitada", "B");
  const unknown = row("C", "incerta", null);
  const check = (status, ...rows) => checkEvidence(result(status, ...rows), rows.map(r => r.condicao), "A B C");
  assert.doesNotThrow(() => check("incerto", yes, unknown));
  assert.doesNotThrow(() => check("rejeitado", yes, no, unknown));
  assert.throws(() => check("incerto", yes));
  assert.throws(() => check("incerto", yes, no, unknown));
});

test("do not narrow positive evidence to just one wording", () => {
  for (const [condition, proof] of [
    ["Envio gratuito", "Não cobramos portes."],
    ["Free shipping", "There is no delivery charge."],
    ["Entrega nos Açores", "Enviamos para os Açores e Madeira."],
    ["Ships to Portugal", "Shipping to Portugal is available."],
    ["O preço inclui IVA", "Todos os preços incluem IVA."],
    ["IVA incluído", "Preço com IVA."],
    ["IVA incluído", "Inclui IVA."],
    ["Aceita devoluções", "Aceitamos devoluções no prazo de 30 dias."],
    ["Free returns", "Free returns within 30 days."],
    ["Garantia mínima de 24 meses", "Todos os produtos têm garantia de 3 anos."],
    ["Preço máximo de 50 euros", "€49.90"],
    ["Entrega em Portugal continental", "Entregamos em Portugal continental."],
  ]) assert.doesNotThrow(() => checkEvidence(result("confirmado", row(condition, "confirmada", proof)), [condition], proof));
});

test("incompatible price, duration, destination and eligibility cannot confirm a requirement", () => {
  for (const [condition, proof] of [
    ["Preço máximo de 50 euros", "55 euros"], ["Preço até 10 euros", "Price: 8 USD"],
    ["Preço máximo de 50 euros", "Preço de 40 € por mês."],
    ["Envio gratuito", "Portes grátis apenas para compras de 100 euros."],
    ["Free returns", "We accept returns."],
    ["Entrega nos Açores", "Entregamos em Portugal, exceto nos Açores."],
    ["Entrega na Madeira", "A loja não efetua entregas na Madeira."],
    ["Entrega nos Açores", "Enviamos para a Madeira."],
    ["Produto em stock", "Este produto não se encontra em stock."],
    ["Garantia mínima de 2 anos", "O período de garantia é de 1 ano."],
    ["Delivery within 2 days", "Delivery takes 2 business days."],
  ]) assert.throws(() => checkEvidence(result("confirmado", row(condition, "confirmada", proof)), [condition], proof),
    {name:"EvidenceError"}, proof);
});
