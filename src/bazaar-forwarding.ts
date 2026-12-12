import {
  x402ResourceServer,
  type FacilitatorClient,
  type HTTPTransportContext,
  type VerifyContext,
} from "@x402/core/server";
import type { PaymentPayload, ResourceInfo } from "@x402/core/types";

/**
 * The SDK passes the parsed envelope to the facilitator. Keep the read-only
 * hook context intact and add public discovery hints only to the outgoing copy.
 */
export function createPaymentServer(
  client: FacilitatorClient,
  resources: Readonly<Record<string, ResourceInfo>>,
): x402ResourceServer {
  const hints = new WeakMap<object, { resource: ResourceInfo; bazaar: unknown }>();

  async function remember(context: VerifyContext) {
    const { paymentPayload: payment, requirements, declaredExtensions } = context;
    const request = (context.transportContext as HTTPTransportContext | undefined)?.request;
    if (request?.method !== "POST" || !Object.hasOwn(resources, request.path)) return;
    const resource = resources[request.path];
    if (
      !resource || !declaredExtensions.bazaar ||
      payment.x402Version !== 2 || requirements.scheme !== "exact" ||
      !requirements.network.startsWith("eip155:") ||
      !payment.payload?.authorization || typeof payment.payload.signature !== "string" ||
      (payment.resource !== undefined && payment.resource?.url !== resource.url)
    ) return;
    hints.set(payment, { resource, bazaar: declaredExtensions.bazaar });
  }

  function forFacilitator(payment: PaymentPayload): PaymentPayload {
    const hint = hints.get(payment);
    if (!hint) return payment;
    const { extensions } = payment;
    const canAdd = extensions === undefined || (
      extensions !== null && typeof extensions === "object" &&
      !Array.isArray(extensions) && !Object.hasOwn(extensions, "bazaar")
    );
    return {
      ...payment,
      ...(payment.resource === undefined && { resource: hint.resource }),
      ...(canAdd && { extensions: { ...extensions, bazaar: hint.bazaar } }),
    };
  }

  const server = new x402ResourceServer({
    getSupported: () => client.getSupported(),
    verify: (payment, requirements) => client.verify(forFacilitator(payment), requirements),
    settle: (payment, requirements) => client.settle(forFacilitator(payment), requirements),
  });
  return server.onBeforeVerify(remember).onBeforeSettle(remember);
}
