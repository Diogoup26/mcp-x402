import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { DELIVERY_HEADER, DELIVERY_VERSION, deliveryInput } from "./delivery.js";
import { analyzeOutputSchema, consultOutputSchema, verificationOutputSchema } from "./paid-results.js";

const outputs = {
  analisar_url: analyzeOutputSchema,
  consultar_ia: consultOutputSchema,
  verificar_condicoes: verificationOutputSchema,
};
type Buyer = {
  origin: string; journeyId: string; userAgent: string; network: string;
  tool: keyof typeof outputs;
};

function settled(value: unknown, network: string) {
  if (!value || typeof value !== "object") return false;
  const receipt = value as Record<string, unknown>;
  return receipt.success === true && receipt.network === network &&
    typeof receipt.transaction === "string" && receipt.transaction.trim().length > 0;
}

// One instance per purchase attempt, only when enabled by the buyer. Nothing
// here has access to a signer, payment transport or automatic payment retry.
export class DeliveryReporter {
  readonly headers = { [DELIVERY_HEADER]: DELIVERY_VERSION };
  private responseRequestId: string | null = null;
  private validOutput = false;
  private sent = false;
  constructor(private readonly buyer: Buyer) {}

  capture(response: Response) {
    this.validOutput = false;
    this.responseRequestId = response.ok && !response.redirected &&
      response.url.startsWith(this.buyer.origin + "/") &&
      response.headers.get(DELIVERY_HEADER) === DELIVERY_VERSION &&
      response.headers.get("x-journey-id") === this.buyer.journeyId
      ? response.headers.get("x-request-id") : null;
  }

  // The x402 wrapper exposes text but not structuredContent to its caller.
  // Observe the SDK's normal validator without changing its decision. Keep
  // only the boolean for the final success shape, never the model output.
  mcpValidator() {
    const ajv = new AjvJsonSchemaValidator();
    return {
      getValidator: (schema: Parameters<typeof ajv.getValidator>[0]) => {
        const validate = ajv.getValidator(schema);
        return (value: unknown) => {
          const result = validate(value);
          this.validOutput = result.valid && outputs[this.buyer.tool].safeParse(value).success;
          return result;
        };
      },
    };
  }

  async confirmMcp(result: { paymentMade: boolean; paymentResponse?: unknown; isError?: boolean | undefined }) {
    if (!result.paymentMade || result.isError || !this.validOutput) return false;
    return this.report(result.paymentResponse);
  }

  async confirmRest(response: Response, body: string) {
    try {
      this.capture(response);
      const encoded = response.headers.get("payment-response");
      if (!this.responseRequestId || !encoded || !outputs[this.buyer.tool].safeParse(JSON.parse(body)).success) return false;
      const receipt = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
      return await this.report(receipt);
    } catch { return false; }
  }

  private async report(receipt: unknown) {
    if (this.sent || !settled(receipt, this.buyer.network)) return false;
    const { origin, userAgent, journeyId } = this.buyer;
    const body = deliveryInput.safeParse({
      journeyId, reason: "delivery_received", stage: "delivery",
      responseRequestId: this.responseRequestId,
    });
    if (!body.success) return false;
    this.sent = true;
    try {
      const result = await fetch(origin + "/feedback", {
        method: "POST", redirect: "error", credentials: "omit",
        headers: { "Content-Type": "application/json", "User-Agent": userAgent, "x-journey-id": journeyId },
        body: JSON.stringify(body.data), signal: AbortSignal.timeout(3000),
      });
      if (result.status !== 202) return false;
      const ack = await result.json() as { accepted?: unknown; reason?: unknown };
      return ack.accepted === true && ack.reason === "delivery_received";
    } catch { return false; }
  }
}

export function optionalDeliveryReporter(buyer: Buyer) {
  return process.env.X402_CONFIRM_DELIVERY === "1" ? new DeliveryReporter(buyer) : null;
}
