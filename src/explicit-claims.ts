// Compare clear, standalone statements only. Never infer the opposite from a
// different subject, an unsupported unit or the absence of a match.
function clause(text: string) {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase()
    .replace(/[’]/gu, "'").replace(/[.!?]$/u, "");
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
  if (/^entrega em todo o território português$/u.test(text)) return { key: "ships:portugal", positive: true };
  const match = pt ?? en;
  return match && { key: "ships:" + match[2], positive: !match[1] };
}

function policy(text: string): { key: string; positive: boolean } | null {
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
  ["um", 1], ["uma", 1], ["one", 1], ["a", 1], ["dois", 2], ["duas", 2], ["two", 2],
  ["três", 3], ["three", 3], ["quatro", 4], ["four", 4], ["cinco", 5], ["five", 5],
  ["seis", 6], ["six", 6], ["doze", 12], ["twelve", 12],
]);

function duration(token: string, units: "months" | "hours") {
  const match = /^(\d{1,5}|[\p{L}]+)[ -](meses|mês|anos?|months?|years?|horas?|hours?|h|dias?|days?)$/u.exec(token);
  if (!match) return null;
  const n = quantities.get(match[1]!) ?? Number(match[1]);
  if (!Number.isSafeInteger(n)) return null;
  const unit = match[2]!;
  if (units === "months") {
    if (/^(?:anos?|years?)$/u.test(unit)) return n * 12;
    return /^(?:meses|mês|months?)$/u.test(unit) ? n : null;
  }
  if (/^(?:dias?|days?)$/u.test(unit)) return n * 24;
  return /^(?:horas?|hours?|h)$/u.test(unit) ? n : null;
}

function warranty(text: string) {
  if (/^(?:sem garantia|no warranty)$/u.test(text)) return 0;
  const part = /^(?:(?:(?:a )?|(?:o )?período de |todos os produtos têm )garantia(?: dura| de| é de|:)? (?:só |apenas )?|warranty(?: of| lasts|:)? (?:only )?)(.+)$/u.exec(text)
    ?? /^(.+) warranty$/u.exec(text);
  return part ? duration(part[1]!, "months") : null;
}

const maxPrice = /^(?:preço máximo de|preço até|maximum price(?: of)?|price at most) (\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u;
const minimumWarranty = /^(?:garantia (?:mínima de|de pelo menos)|warranty (?:lasts |of )?at least) (.+)$/u;
const exactWarranty = /^(?:(?:tem )?garantia de|warranty of) (.+)$/u;
const deliveryLimit = /^(?:entrega em (.+) ou menos|entrega (?:em até|até|no máximo em) (.+)|delivery (?:within|in at most) (.+))$/u;
const minimumWindow = /^(?:prazo (?:mínimo de devolução de|de devolução de pelo menos)|devolução em pelo menos|return window of at least) (\d{1,4}) (?:dias?|days?)$/u;

// Don't treat a missing parse as a contradiction. Block clear mismatches
// between comparable fields and ambiguous qualifications on affirmative claims.
// Longer, free-form descriptions still need the model and a verbatim quote.
export function ambiguousSupport(condition: string, citation: string) {
  const need = clause(condition);
  const proof = clause(citation);
  const requested = policy(need);
  if (requested) {
    const found = policy(proof);
    if (found) return found.key !== requested.key;
    // Unparsed exclusions and conditions cannot establish an unconditional yes.
    return /(?:^|[\s,])(?:não|nunca|exceto|excluindo|salvo|apenas|só|somente|except|unless|not|never|only|excluding|se|if|desde que|a partir de)(?:\s|$)/u.test(proof);
  }
  if (maxPrice.test(need) || minimumWindow.test(need)) return true;
  const period = minimumWarranty.exec(need) ?? exactWarranty.exec(need);
  if (period && duration(period[1]!, "months") !== null) {
    // A longer warranty can be consistent with "has a 2 year warranty".
    return !exactWarranty.test(need) || warranty(proof) === null;
  }
  const eta = deliveryLimit.exec(need);
  return !!eta && duration((eta[1] ?? eta[2] ?? eta[3])!, "hours") !== null;
}

export function explicitVerdict(condition: string, citation: string): boolean | null {
  const need = clause(condition);
  const proof = clause(citation);
  const wanted = policy(need);
  const actual = policy(proof);
  if (wanted && actual && wanted.key === actual.key) return wanted.positive === actual.positive;

  // EURO amounts only. A discount, instalment, lower bound or range isn't a price.
  const max = maxPrice.exec(need);
  const price = /^(?:(?:o )?preço(?: é| de|:)? |(?:the )?price(?: is|:)? )?(\d{1,9}(?:[.,]\d{1,2})?) ?(?:€|euros?|eur)$/u.exec(proof)
    ?? /^(?:(?:the )?price(?: is|:)? |(?:o )?preço(?: é|:)? )?€ ?(\d{1,9}(?:[.,]\d{1,2})?)$/u.exec(proof);
  if (max && price) return cents(price[1]!) <= cents(max[1]!);

  const min = minimumWarranty.exec(need);
  const exact = exactWarranty.exec(need);
  const bound = min ?? exact;
  if (bound) {
    const required = duration(bound[1]!, "months");
    const stated = warranty(proof);
    if (required !== null && stated !== null) {
      // A longer period does not contradict a non-minimum requirement.
      if (exact && stated > required) return null;
      return stated >= required;
    }
  }

  const limit = deliveryLimit.exec(need);
  const arrival = /^(?:(?:a )?entrega (?:demora|em|leva)|prazo de entrega(?: de|:)?|delivery (?:in|takes)) (.+)$/u.exec(proof);
  if (limit && arrival) {
    const hours = duration((limit[1] ?? limit[2] ?? limit[3])!, "hours");
    const eta = duration(arrival[1]!, "hours");
    if (hours !== null && eta !== null) return eta <= hours;
  }

  const days = minimumWindow.exec(need);
  const window = /^(?:(?:o )?prazo de devolução (?:é de |de )?|return window(?: of|:)? )(\d{1,4}) (?:dias?|days?)$/u.exec(proof);
  return days && window ? Number(window[1]) >= Number(days[1]) : null;
}
