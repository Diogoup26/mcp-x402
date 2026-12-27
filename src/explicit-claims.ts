// Compare clear, standalone statements only. Never infer the opposite from a
// different subject, an unsupported unit or the absence of a match.
function clause(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase()
    .replace(/[’]/gu, "'").replace(/[.!]$/u, "");
}

function cents(value: string) {
  const [whole, fraction = ""] = value.split(/[.,]/u);
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

// Keep the destination as part of the subject. "No Porto" is a location.
function destination(text: string) {
  const pt = /^(?:(?:a loja|o vendedor) )?(não |nunca )?(?:entregas?|entregamos|envia|enviamos|envio|(?:faz|efetua|fazemos|efetuamos) entregas) (?:em|para|n[oa]s?) (?:(?:a|o|os|as) )?([\p{L}-]+)$/u.exec(text);
  const en = /^(?:we |the seller |the shop )?(do not |does not |don't |doesn't |never )?(?:ships?|delivers?|shipping|delivery) to (?:the )?([\p{L}-]+)$/u.exec(text);
  const available = /^(?:shipping|delivery) to (?:the )?([\p{L}-]+) is available$/u.exec(text);
  if (available) return { key: "ships:" + available[1], positive: true };
  const excluded = /^(?:shipping|delivery) to (?:the )?([\p{L}-]+) is (?:not available|unavailable)$/u.exec(text)
    ?? /^(?:entregamos|enviamos|entrega|envio) (?:em|para) [\p{L} -]+, (?:exceto|salvo) (?:n[oa]s? |em )?([\p{L}-]+)$/u.exec(text);
  if (excluded) return { key: "ships:" + excluded[1], positive: false };
  if (/^(?:entrega|entregamos|envio|enviamos) (?:em|para) (?:todo o território português|todo o portugal|todo o território de portugal)$/u.test(text) ||
      /^(?:we )?(?:ship|deliver|shipping|delivery) (?:to all of portugal|throughout portugal)$/u.test(text)) return { key: "ships:portugal_all", positive: true };
  if (/^(?:entrega|entregamos|envio|enviamos) (?:em|para) portugal continental$/u.test(text) ||
      /^(?:we )?(?:ship|deliver|shipping|delivery) to mainland portugal$/u.test(text)) return { key: "ships:portugal_mainland", positive: true };
  const match = pt ?? en;
  return match && { key: "ships:" + match[2], positive: !match[1] };
}

// Compare like with like. Paying for delivery says nothing about refunds.
const policies: [string, RegExp, RegExp][] = [
  ["penalty-free-cancellation",
    /^(?:(?:the )?subscription can be cancelled without (?:a )?penalty|cancellation without (?:a )?penalty|cancel(?:lation)? without (?:a )?penalty|cancelamento sem penalização)$/u,
    /^(?:cancellation (?:incurs|carries|is subject to) (?:a )?penalty|cancelamento (?:tem|implica) penalização)$/u],
  ["free-returns",
    /^(?:devoluç(?:ão|ões) (?:grátis|gratuita|sem custos)|retours? (?:gratuits?|sans frais)|devoluciones gratis|kostenlose rücksendung|free return shipping)$/u,
    /^(?:retours? aux frais du client|(?:o )?comprador paga (?:os portes de devolução|a devolução)|devolução paga|customer pays return shipping)$/u],
  ["shipping-cost",
    /^(?:envío (?:gratuito|gratis)|gastos de envío incluidos|kostenloser versand|versand (?:gratis|kostenlos|inklusive)|livraison gratuite)$/u,
    /^(?:el cliente paga el envío|versand gegen gebühr|envío de pago|livraison payante)$/u],
  ["authorization",
    /^(?:(?:the )?seller is authori[sz]ed|authori[sz]ed (?:retailer|reseller|dealer|seller)|manufacturer-approved (?:seller|dealer)|(?:re)?vendeur agréé|distributeur agréé|(?:re)?vendedor autorizado)$/u,
    /^(?:(?:the )?seller is not authori[sz]ed|unauthori[sz]ed (?:dealer|seller|retailer|reseller)|no manufacturer authori[sz]ation|(?:re)?vendeur non agréé|aucun agrément|(?:re)?vendedor não autorizado)$/u],
  ["new",
    /^(?:(?:producto|artículo) nuevo|sin estrenar|neuware|fabrikneu|neu und unbenutzt|(?:produto|artigo) novo|(?:brand )?new (?:product|item))$/u,
    /^(?:(?:(?:producto|artículo|produto|artigo) )?(?:usado|reacondicionado|recondicionado)|gebraucht|generalüberholt|(?:used|refurbished) (?:product|item))$/u],
  ["card",
    /^(?:(?:admite|se aceptan?|aceptamos) tarjetas?|pago con tarjeta|aceita cartão|cards accepted)$/u,
    /^(?:solo efectivo|no se (?:admiten|aceptan) tarjetas|apenas dinheiro|cash only)$/u],
];

function policy(text: string): { key: string; positive: boolean } | null {
  text = text.replace(/^(?:o )?((?:re)?vendedor|artigo|produto) (não )?é /u, "$1 $2");
  for (const [key, yes, no] of policies) {
    if (yes.test(text)) return { key, positive: true };
    if (no.test(text)) return { key, positive: false };
  }
  const fee = /^(returns? (?:costs?|fee:?)|return shipping costs|frais de retour de|devolução (?:custa|de)|taxa de devolução:?|envío por|versand kostet|shipping costs) (?:[€£$] ?(\d{1,9}(?:[.,]\d{1,2})?)|(\d{1,9}(?:[.,]\d{1,2})?) ?(?:[€£$]|euros?|eur|gbp|usd))$/u.exec(text);
  if (fee) return {
    key: /^(?:envío|versand|shipping)/u.test(text) ? "shipping-cost" : "free-returns",
    positive: cents((fee[2] ?? fee[3])!) === 0,
  };
  const excludes = /^(?:excluímos|não entregamos em|we do not ship to) ([\p{L}-]+)$/u.exec(text);
  if (excludes) return { key: "ships:" + excludes[1], positive: false };
  text = text.replace(/^(?:o vendedor )?\(([^()]+)\)$/u, "$1");
  // A finite return window still permits returns. Preserve its duration for
  // a separate minimum-window comparison when the buyer requests one.
  text = text.replace(/ (?:no prazo de|em|within) \d{1,4} (?:dias?|days?)$/u, (suffix) =>
    /(?:devoluções|returns)/u.test(text) ? "" : suffix);
  const returns = /^(?:(?:a loja|o vendedor) )?(não |nunca )?(?:aceita|aceitamos) devoluções( gratuitas)?$/u.exec(text);
  if (returns) return { key: returns[2] ? "free-returns" : "returns", positive: !returns[1] };
  const enReturns = /^(?:(?:we )?(?:(do not |don't |never )?(?:accept|offer) )?|(there are no |no ))(free )?returns$/u.exec(text);
  if (enReturns) return { key: enReturns[3] ? "free-returns" : "returns", positive: !(enReturns[1] || enReturns[2]) };
  if (/^(?:(?:as )?devoluções (?:são )?gratuitas|returns are free|return shipping is included|there is a choice of free returns)$/u.test(text)) return { key: "free-returns", positive: true };
  if (/^(?:(?:as )?devoluções não (?:são )?gratuitas|returns are not free|buyer pays return postage|devolução a cargo do comprador)$/u.test(text)) return { key: "free-returns", positive: false };

  if (/^(?:(?:todos os )?preços incluem (?:o )?iva|inclui (?:o )?iva|(?:preço |valores )?com iva|(?:all )?prices include vat)$/u.test(text)) {
    return { key: "tax", positive: true };
  }
  const tax = /^(?:(?:o )?preço (não )?inclui (?:o )?iva|(?:o )?iva (?:já )?(não )?(?:está |é )?incluído|(?:the )?price (does not )?includes? vat|vat (?:is )?(not )?included)$/u.exec(text);
  if (tax) return { key: "tax", positive: !tax.slice(1).some(Boolean) };
  if (/^(?:(?:ao preço )?acresce (?:o )?iva|(?:preço |valores )?sem iva|(?:o )?iva (?:está |é )?excluído|vat excluded|excluding vat|plus vat)$/u.test(text)) {
    return { key: "tax", positive: false };
  }

  if (/^(?:não cobramos (?:portes|envio)|(?:envio |entrega )?sem (?:custos de envio|portes|custos)|(?:there is )?no (?:delivery|shipping) charge)$/u.test(text)) {
    return { key: "shipping-cost", positive: true };
  }
  const free = /^(?:(?:o |a )?(?:envio|entrega) (não )?(?:é )?(?:grátis|gratuito|gratuita)|(?:os )?portes (não )?(?:são )?(?:grátis|gratuitos|incluídos)|free (?:shipping|delivery)|(?:shipping|delivery) (?:is )?(not )?free)$/u.exec(text);
  if (free) return { key: "shipping-cost", positive: !free.slice(1).some(Boolean) };
  const shipping = /^(?:(?:o |a |os )?(?:envio|entrega|portes)(?: custa| custam| de| são de| é de|:)? |(?:shipping|delivery)(?: costs|:)? )(\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u.exec(text);
  const cost = shipping ?? /^(?:shipping|delivery)(?: costs|:)? € ?(\d{1,9}(?:[.,]\d{1,2})?)$/u.exec(text);
  if (cost) return { key: "shipping-cost", positive: cents(cost[1]!) === 0 };
  if (/^(?:portes a cargo do comprador|(?:o )?envio (?:é )?pago|(?:os )?portes (?:são )?pagos|buyer pays shipping|shipping not included)$/u.test(text)) return { key: "shipping-cost", positive: false };

  // An item can still have physical stock while sales are suspended.
  const sale = /^(?:(?:o )?(?:artigo|produto) )?(?:(não )?(?:está )?disponível para compra|indisponível para compra)$/u.exec(text);
  if (sale) return { key: "sale", positive: !sale[1] && !text.includes("indisponível") };
  if (/^(?:pode comprar(?: agora)?|comprar agora|available for purchase|buy now|vendas abertas)$/u.test(text)) return { key: "sale", positive: true };
  if (/^(?:(?:as )?vendas(?: (?:deste|do) (?:artigo|produto))? (?:(?:foram|estão) )?(?:suspensas|encerradas)|não pode comprar(?: agora)?|not available for purchase|unavailable for purchase|sales (?:are )?suspended)$/u.test(text)) {
    return { key: "sale", positive: false };
  }
  return destination(text);
}

// Convert only explicitly compatible durations, never working days into hours.
const quantities = new Map([
  ["ein", 1], ["zwei", 2], ["drei", 3], ["vier", 4], ["fünf", 5], ["um", 1], ["uma", 1], ["one", 1], ["a", 1], ["dois", 2], ["duas", 2], ["two", 2],
  ["três", 3], ["three", 3], ["quatro", 4], ["four", 4], ["cinco", 5], ["five", 5],
  ["seis", 6], ["six", 6], ["doze", 12], ["twelve", 12],
]);

function duration(token: string, units: "months" | "hours") {
  const match = /^(\d{1,5}|[\p{L}]+)[ -](monate?|jahre?|jours?|meses|mês|anos?|months?|years?|horas?|hours?|h|dias?|days?)$/u.exec(token);
  if (!match) return null;
  const n = quantities.get(match[1]!) ?? Number(match[1]);
  if (!Number.isSafeInteger(n)) return null;
  const unit = match[2]!;
  if (units === "months") {
    if (/^(?:jahre?|anos?|years?)$/u.test(unit)) return n * 12;
    return /^(?:monate?|meses|mês|months?)$/u.test(unit) ? n : null;
  }
  if (/^(?:jours?|dias?|days?)$/u.test(unit)) return n * 24;
  return /^(?:horas?|hours?|h)$/u.test(unit) ? n : null;
}

function warranty(text: string) {
  if (/^(?:sem garantia|no warranty|keine garantie)$/u.test(text)) return 0;
  const part = /^(?:(?:(?:a )?|(?:o )?período de |todos os produtos têm )garantia(?: dura| de| é de|:)? (?:só |apenas )?|warranty(?: of| lasts|:)? (?:only )?)(.+)$/u.exec(text)
    ?? /^(.+) (?:warranty|garantie)$/u.exec(text);
  return part ? duration(part[1]!, "months") : null;
}

const maxPrice = /^(?:preço máximo de|preço até|maximum price(?: of)?|price at most|preis höchstens) (\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u;
const belowPrice = /^(?:preço (?:inferior a|abaixo de)|price (?:below|under|less than)) (\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u;
const minimumWarranty = /^(?:garantia (?:mínima de|de pelo menos)|warranty (?:lasts |of )?at least|minimum warranty of) (.+)$/u;
const exactWarranty = /^(?:(?:tem )?garantia de|warranty of) (.+)$/u;
const deliveryLimit = /^(?:entrega em (.+) ou menos|entrega (?:em até|até|no máximo em) (.+)|(?:delivery (?:within|in at most)|livraison sous) (.+))$/u;
const minimumWindow = /^(?:prazo (?:mínimo de devolução de|de devolução de pelo menos)|devolução em pelo menos|return window of at least|(?:the )?return period is at least|devolución durante) (\d{1,4}) (?:dias?|days?|días?)$/u;
const returnLimit = /^devolução em (\d{1,4}) dias? ou mais$/u;
const germanWarranty = /^mindestens (.+) garantie$/u;

export function requirement(condition: string) {
  return clause(condition).replace(/\?$/u, "")
    .replace(/^(?:o )?preço (?:é |está )?(?=até |inferior a |abaixo de )/u, "preço ")
    .replace(/^(?:a )?garantia (?:é )?(?:de )?pelo menos /u, "garantia mínima de ")
    .replace(/^(?:o )?((?:re)?vendedor|artigo|produto) é /u, "$1 ")
    .replace(/^(?:the |is the )?(?:item|product) (?:is )?(new|used|refurbished)$/u, "$1 item")
    .replace(/^(?:posso devolver|devolver|devolução) (?:gratuitamente|sem custos|grátis)$/u, "devoluções gratuitas")
    .replace(/^(?:does (?:the )?(?:seller|shop|store)|do (?:they|you)) (?:offer|accept) (free )?returns$/u, "$1returns")
    .replace(/^(?:o produto tem |o artigo tem |tem )(garantia mínima de .+)$/u, "$1")
    .replace(/^at least (.+) (?:of )?warranty$/u, "warranty at least $1")
    .replace(/^(?:the offer includes a |a )(.+) warranty$/u, "warranty of $1")
    .replace(/^(?:is (?:the )?seller authorized|(?:the )?seller is an authorized (?:manufacturer )?reseller)$/u, "seller is authorized")
    .replace(/^(?:as )?devoluções (?:são )?grátis$/u, "devoluções gratuitas")
    .replace(/^are returns free$/u, "free returns")
    .replace(/^is shipping free$/u, "free shipping")
    .replace(/^is (?:the )?(?:item |product )?in stock$/u, "in stock");
}

// For a recognized comparison, require positive support in BOTH directions.
// A failed parse is not a negative answer. Never convert it to a rejection.
export function comparable(condition: string) {
  const need = requirement(condition);
  const period = minimumWarranty.exec(need) ?? germanWarranty.exec(need) ?? exactWarranty.exec(need);
  const eta = deliveryLimit.exec(need);
  return !!policy(need) || maxPrice.test(need) || belowPrice.test(need) || minimumWindow.test(need) || returnLimit.test(need)
    || (!!period && duration(period[1]!, "months") !== null)
    || (!!eta && duration((eta[1] ?? eta[2] ?? eta[3])!, "hours") !== null);
}

export function explicitVerdict(condition: string, citation: string): boolean | null {
  const need = requirement(condition);
  const proof = clause(citation);
  const wanted = policy(need);
  const actual = policy(proof);
  if (wanted && actual && wanted.key === actual.key) return wanted.positive === actual.positive;
  // Scope is part of the requirement. Mainland is not all of Portugal.
  const portugalRegions = new Set(["ships:portugal_mainland", "ships:açores", "ships:azores", "ships:madeira"]);
  if (wanted && actual) {
    if (wanted.key === "ships:portugal_all" && portugalRegions.has(actual.key) && !actual.positive) return !wanted.positive;
    if (actual.key === "ships:portugal_all" && actual.positive &&
      (portugalRegions.has(wanted.key) || wanted.key === "ships:portugal")) return wanted.positive;
  }
  if (wanted?.key.startsWith("ships:")) {
    const place = wanted.key.slice(6);
    const list = /^(?:(?:só|apenas) )?(?:entregamos|enviamos) (?:em|para) (?:os? |as? )?([\p{L}-]+)(?: e (?:os? |as? )?([\p{L}-]+))?$/u.exec(proof);
    if (list && list.slice(1).includes(place)) return wanted.positive;
    // Two distinct countries, not a city vs. its country.
    const countries = new Set(["portugal", "espanha", "frança", "alemanha", "itália"]);
    if (list && /^(só|apenas) /u.test(proof) && countries.has(place) &&
      list.slice(1).every(p => !p || countries.has(p))) return !wanted.positive;
  }

  // EURO amounts only. A discount, instalment, lower bound or range isn't a price.
  const max = maxPrice.exec(need);
  const price = /^(?:(?:o )?preço(?: é| de|:)? |preis:? |(?:the )?price(?: is|:)? )?(\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u.exec(proof)
    ?? /^(?:(?:the )?price(?: is|:)? |(?:o )?preço(?: é|:)? )?€ ?(\d{1,9}(?:[.,]\d{1,2})?)$/u.exec(proof);
  if (max && price) return cents(price[1]!) <= cents(max[1]!);
  const below = belowPrice.exec(need);
  if (below && price) return cents(price[1]!) < cents(below[1]!);

  const min = minimumWarranty.exec(need) ?? germanWarranty.exec(need);
  const exact = exactWarranty.exec(need);
  const bound = min ?? exact;
  if (bound) {
    const required = duration(bound[1]!, "months");
    const stated = warranty(proof.replace(/^includes a (.+) limited warranty$/u, "$1 warranty"));
    // Disjoint ranges only: no assumption that a month is exactly 30 days.
    const short = /^(?:warranty (?:lasts|of)|garantia de) (\d{1,5}) (?:days?|dias?)$/u.exec(proof);
    if (short && required !== null && Number(short[1]) < 28 * required) return false;
    if (required !== null && stated !== null) {
      // A longer period does not contradict a non-minimum requirement.
      if (exact && stated > required) return null;
      return stated >= required;
    }
  }

  const limit = deliveryLimit.exec(need);
  const arrival = /^(?:(?:a )?entrega (?:demora|em|leva)|prazo de entrega(?: de|:)?|delivery (?:in|takes)|livraison en|délai minimum de) (.+)$/u.exec(proof);
  if (limit && arrival) {
    const hours = duration((limit[1] ?? limit[2] ?? limit[3])!, "hours");
    const eta = duration(arrival[1]!, "hours");
    if (hours !== null && eta !== null) {
      if (proof.startsWith("délai minimum") && eta <= hours) return null;
      return eta <= hours;
    }
  }

  const days = minimumWindow.exec(need) ?? returnLimit.exec(need);
  if (days && Number(days[1]) > 0 && ((actual?.key === "returns" && !actual.positive)
    || /^(?:venta final sin devolución|sem devoluções)$/u.test(proof))) return false;
  const window = /^(?:(?:o )?prazo de devolução (?:é de |de )?|return window(?: of|:)? |pode devolver em |returns accepted within )(\d{1,4}) (?:dias?|days?)(?: of delivery)?$/u.exec(proof)
    ?? /^(\d{1,4}) días? para devolver$/u.exec(proof)
    ?? (/^devolução em /u.test(need) ? /^prazo (?:máximo )?de (\d{1,4}) dias?$/u.exec(proof) : null)
    ?? (/^devolución durante /u.test(need) ? /^(?:solo|plazo de) (\d{1,4}) días?$/u.exec(proof) : null);
  return days && window ? Number(window[1]) >= Number(days[1]) : null;
}
