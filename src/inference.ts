import { APIConnectionError, APIConnectionTimeoutError } from "openai";
import type OpenAI from "openai";

// Only closed categories and HTTP status may reach the private operational log.
// Never copy an SDK message, body, request headers, input or credential.
export class InferenceFailure extends Error {
  constructor(readonly category: string, readonly httpStatus: number | null = null) {
    super("A consulta de IA não foi concluída.");
  }
}

function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

export function inferenceFailure(value: unknown): InferenceFailure {
  if (value instanceof InferenceFailure) return value;
  const e = fields(value);
  const api = fields(e.error);
  const status = typeof e.status === "number" && Number.isInteger(e.status)
    && e.status >= 400 && e.status < 600 ? e.status : null;
  const code = e.code ?? api.code ?? e.type ?? api.type;
  const result = (category: string) => new InferenceFailure(category, status);
  switch (code) {
    case "credit_balance_exhausted": return result("ai_no_credit");
    case "insufficient_quota": return result("ai_quota");
    case "billing_hard_limit_reached":
    case "organization_spend_limit_exceeded":
    case "project_spend_limit_exceeded":
    case "api_key_spend_limit_exceeded": return result("ai_spend_limit");
    case "organization_usage_limit_exceeded": return result("ai_usage_limit");
    case "model_not_found": return result("ai_model_unavailable");
    case "invalid_api_key":
    case "invalid_authentication": return result("ai_authentication");
    case "rate_limit_error":
    case "rate_limit_exceeded": return result("ai_rate_limit");
    case "unsupported_parameter":
    case "unsupported_value":
    case "invalid_prompt": return result("ai_input_rejected");
    case "context_length_exceeded": return result("ai_context_length");
    case "insufficient_permissions":
    case "permission_denied": return result("ai_permission");
    case "server_error": return result("ai_upstream");
  }
  if (status === 401) return result("ai_authentication");
  if (status === 403) return result("ai_permission");
  if (status === 404) return result("ai_not_found");
  if (status === 429) return result("ai_limit_unspecified");
  if (value instanceof APIConnectionTimeoutError || status === 408 || status === 504 || e.name === "APIConnectionTimeoutError" ||
      e.name === "TimeoutError" || e.name === "AbortError") return result("ai_timeout");
  if (status !== null && status >= 500) return result("ai_upstream");
  if (status !== null) return result("ai_request_error");
  if (value instanceof APIConnectionError || e.name === "APIConnectionError" || ["ENOTFOUND","ECONNRESET","EAI_AGAIN","ECONNREFUSED"]
        .includes(String(fields(e.cause).code ?? e.code ?? ""))) return result("ai_connection");
  return result("ai_unclassified");
}

export function requireAnswer(response: {
  status?: string | null; output_text?: string; error?: unknown;
  incomplete_details?: { reason?: string | null } | null;
}): string {
  if (response.status === "failed" || response.error) throw inferenceFailure(response.error);
  // A truncated response may still contain useful-looking text or even valid JSON.
  // Reject it before the paid handler can return success to the facilitator.
  if (response.incomplete_details?.reason === "max_output_tokens") throw new InferenceFailure("ai_output_limit");
  if (response.incomplete_details?.reason === "content_filter") throw new InferenceFailure("ai_filtered");
  if (response.incomplete_details != null ||
      (response.status != null && response.status !== "completed")) {
    throw new InferenceFailure("ai_upstream");
  }
  const text = response.output_text?.trim();
  if (text) return text;
  throw new InferenceFailure("ai_empty_output");
}

// Read-only startup check. The model catalogue has separate permissions
// from inference. A positive result is never a successful generation.
export async function inspectModel(client: () => Pick<OpenAI, "models">, model: string) {
  const options = { maxRetries: 0, timeout: 10_000, fetchOptions: { redirect: "error" as const } };
  try {
    const result = await client().models.retrieve(model, options);
    const matched = result.object === "model" && result.id === model;
    return { category: matched ? "model_visible" : "model_unconfirmed", httpStatus: 200 };
  } catch (error) {
    const { category, httpStatus } = inferenceFailure(error);
    if (httpStatus !== 404) return { category, httpStatus };
    // A generic 404 does not establish that the account lacks this model.
    // Compare the list endpoint, without serializing the tenant's catalogue.
    const lookup = { category, httpStatus, requestIdPresent: !!fields(error).requestID };
    try {
      const { data } = await client().models.list(options);
      if (!Array.isArray(data) || data.some(entry => !entry || typeof entry.id !== "string")) {
        return { ...lookup, catalogue: "invalid_list" };
      }
      const ids = new Set(data.map(entry => entry.id));
      return {
        ...lookup, catalogue: ids.size ? "readable" : "empty",
        configuredListed: ids.has(model),
        luna: ids.has("gpt-6-luna"),
        datedLuna: data.some(entry => /^gpt-6-luna-\d{4}-\d{2}-\d{2}$/.test(entry.id)),
        terra: ids.has("gpt-6.1-terra"), sol: ids.has("gpt-6.2-sol"),
        nano54: ids.has("gpt-5.4-nano"), mini54: ids.has("gpt-5.4-mini"),
        mini41: ids.has("gpt-4.1-mini"), mini4o: ids.has("gpt-4o-mini"),
        legacyMini: ids.has("gpt-5-mini"),
      };
    } catch (problem) {
      const failure = inferenceFailure(problem);
      return { ...lookup, catalogue: failure.category, catalogueStatus: failure.httpStatus };
    }
  }
}
