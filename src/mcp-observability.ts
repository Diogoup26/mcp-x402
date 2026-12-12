export const SUPPORTED_MCP_TOOL_NAMES = [
  "consultar_ia",
  "analisar_url",
  "verificar_condicoes",
] as const;

export type SupportedMcpToolName =
  (typeof SUPPORTED_MCP_TOOL_NAMES)[number];

const supportedTools = new Set<string>(SUPPORTED_MCP_TOOL_NAMES);

export type McpPrePaymentRejectionCategory =
  | "invalid_http_method"
  | "invalid_content_type"
  | "invalid_jsonrpc_envelope"
  | "invalid_arguments"
  | "transport_or_protocol_rejected"
  | "handler_not_reached";

export type McpPrePaymentDiagnostic = {
  httpMethod: string;
  contentType: string | null;
  status: number;
  jsonRpcVersion: string | null;
  jsonRpcIdPresent: boolean;
  jsonRpcMethod: string | null;
  toolName: string | null;
  argumentsValid: boolean | null;
  paymentPayloadPresent: boolean | null;
  handlerReached: boolean;
  challengeIssued: boolean;
  paymentVerified: boolean;
};

export function isSupportedMcpToolName(
  value: string | null,
): value is SupportedMcpToolName {
  return value !== null && supportedTools.has(value);
}

// Describe the protocol shape without recording body metadata, arguments,
// client names, payment data, or session identifiers.
export function mcpEnvelopeKind(
  header: string | undefined,
  meta: Record<string, unknown> | null,
) {
  const key = "io.modelcontextprotocol/protocolVersion";
  if (!meta || !Object.hasOwn(meta, key)) {
    return header === "2026-07-28" ? "missing_modern_envelope" : "no_version_in_body";
  }
  const version = meta[key];
  if (typeof version !== "string") return "invalid_version_field";
  if (!header) return "missing_version_header";
  if (header !== version) return "different_versions";
  if (["2025-03-26", "2025-06-18", "2025-11-25"].includes(version)) {
    return "legacy_version_in_modern_envelope";
  }
  return version === "2026-07-28" ? "modern_version_match" : "other_version";
}

export function mcpArgumentIssue(
  tool: string | null, args: unknown, previewValid: boolean, paidValid: boolean | null,
) {
  if (tool === "preview_verification") return previewValid ? null : "invalid_preview";
  if (!isSupportedMcpToolName(tool)) return tool ? "unadvertised_tool" : "missing_tool";
  if (paidValid) return null;
  if (!args || typeof args !== "object" || Array.isArray(args)) return "missing_or_invalid_object";
  if (tool === "consultar_ia") return "invalid_prompt";
  if (!Object.hasOwn(args, "url")) return "missing_url";
  if (tool === "verificar_condicoes" && !Object.hasOwn(args, "condicoes")) {
    return "missing_conditions";
  }
  return "invalid_argument_value";
}

export function classifyKnownToolPrePaymentRejection(
  input: McpPrePaymentDiagnostic,
): McpPrePaymentRejectionCategory | null {
  if (
    input.jsonRpcMethod !== "tools/call" ||
    !isSupportedMcpToolName(input.toolName) ||
    input.paymentPayloadPresent === true ||
    input.handlerReached ||
    input.challengeIssued ||
    input.paymentVerified
  ) {
    return null;
  }

  if (input.httpMethod !== "POST") {
    return "invalid_http_method";
  }

  if (!input.contentType?.toLowerCase().includes("application/json")) {
    return "invalid_content_type";
  }

  if (input.jsonRpcVersion !== "2.0" || !input.jsonRpcIdPresent) {
    return "invalid_jsonrpc_envelope";
  }

  if (input.argumentsValid === false) {
    return "invalid_arguments";
  }

  if (input.status >= 400) {
    return "transport_or_protocol_rejected";
  }

  return "handler_not_reached";
}
