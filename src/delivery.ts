import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { JOURNEY_ID_PATTERN } from "./feedback.js";

export const DELIVERY_HEADER = "x-delivery-confirmation";
export const DELIVERY_VERSION = "v1";
export const DELIVERY_TTL_SECONDS = 600;

export const deliveryInput = z.object({
  journeyId: z.string().regex(JOURNEY_ID_PATTERN),
  reason: z.literal("delivery_received"),
  stage: z.literal("delivery"),
  responseRequestId: z.uuidv4(),
}).strict();

export const deliveryInstructions = {
  optional: true,
  defaultEnabled: false,
  requestHeader: DELIVERY_HEADER,
  requestValue: DELIVERY_VERSION,
  referenceHeader: "x-request-id",
  reason: "delivery_received",
  stage: "delivery",
  expiresInSeconds: DELIVERY_TTL_SECONDS,
  guidance: "Opt in on the paid request. After validating the result and settlement, POST to /feedback once with the same x-journey-id and a JSON body containing journeyId, reason, stage and responseRequestId from the successful response. Never resend a payment for feedback.",
};

type Finished = {
  method: string; path: string; status: number; requestId: string; journeyId: string;
  journeyIdSource: string; deliveryOutcome: string;
  paymentSignaturePresent: boolean | null; paymentVerified: boolean | null;
  executionSucceeded: boolean | null; paymentSettlementSucceeded: boolean | null;
  paymentOutcome: string | null;
  mcpJsonRpcMethod: string | null; mcpPaymentPayloadPresent: boolean | null;
  mcpPaymentVerified: boolean | null; mcpExecutionSucceeded: boolean | null;
  mcpSettlementSucceeded: boolean | null; mcpPaymentOutcome: string | null;
};

function key(requestId: string, journeyId: string) {
  return createHash("sha256").update(requestId).update("\0").update(journeyId).digest("hex");
}

// Best effort and local to this process. A restart, eviction or missing report
// leaves delivery unconfirmed. This registry cannot trigger a payment or retry.
export class DeliveryRegistry {
  private readonly pending = new Map<string, { expires: number; timer: NodeJS.Timeout }>();
  constructor(private readonly now = Date.now, private readonly maxSize = 1024) {}

  private forget(id: string) {
    const entry = this.pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
    }
    return entry;
  }

  remember(row: Finished) {
    if (row.method !== "POST" || row.status < 200 || row.status >= 300 ||
        row.journeyIdSource !== "client" || row.deliveryOutcome !== "response_finished") return;
    const paid = row.path === "/mcp"
      ? row.mcpJsonRpcMethod === "tools/call" && row.mcpPaymentPayloadPresent === true &&
        row.mcpPaymentVerified === true && row.mcpExecutionSucceeded === true &&
        row.mcpSettlementSucceeded === true && row.mcpPaymentOutcome === "settled"
      : (row.path === "/analyze" || row.path === "/verify-conditions") &&
        row.paymentSignaturePresent === true && row.paymentVerified === true &&
        row.executionSucceeded === true && row.paymentSettlementSucceeded === true &&
        row.paymentOutcome === "settled";
    if (!paid) return;
    const id = key(row.requestId, row.journeyId);
    if (this.pending.has(id)) return;
    if (this.pending.size >= this.maxSize) {
      const oldest = this.pending.keys().next().value;
      if (oldest) this.forget(oldest);
    }
    const lifetime = DELIVERY_TTL_SECONDS * 1000;
    const timer = setTimeout(() => this.pending.delete(id), lifetime).unref();
    this.pending.set(id, { expires: this.now() + lifetime, timer });
  }

  consume(input: z.infer<typeof deliveryInput>) {
    const id = key(input.responseRequestId, input.journeyId);
    const entry = this.forget(id);
    return entry !== undefined && this.now() < entry.expires;
  }
}
