import { FacilitatorResponseError, FacilitatorTimeoutError, VerifyError } from "@x402/core/types";

// Exact SDK tokens only. Never copy a reason, message, payer or payload into telemetry.
const reasons = new Map([
  ["insufficient_funds", "insufficient_funds"],
  ["invalid_exact_evm_insufficient_balance", "insufficient_funds"],
  ["invalid_signature", "signature_invalid"],
  ["invalid_exact_evm_signature", "signature_invalid"],
  ["invalid_exact_evm_non_canonical_signature", "signature_invalid"],
  ["invalid_exact_evm_failed_to_parse_signature", "signature_format"],
  ["invalid_exact_evm_failed_to_verify_signature", "signature_check_failed"],
  ["invalid_exact_evm_payload_authorization_valid_before", "valid_before"],
  ["invalid_exact_evm_payload_authorization_valid_after", "valid_after"],
  ["invalid_exact_evm_nonce_already_used", "nonce_used"],
  ["invalid_exact_evm_payload_authorization_value_mismatch", "amount_mismatch"],
  ["invalid_exact_evm_authorization_value", "invalid_amount"],
  ["invalid_exact_evm_recipient_mismatch", "recipient_mismatch"],
  ["invalid_exact_evm_network_mismatch", "network_mismatch"],
  ["invalid_network", "network_mismatch"],
  ["invalid_scheme", "invalid_scheme"],
  ["invalid_exact_evm_scheme", "invalid_scheme"],
  ["invalid_payment_requirements", "requirements_mismatch"],
  ["invalid_payload", "invalid_payload"],
  ["invalid_x402_version", "invalid_version"],
  ["invalid_exact_evm_transaction_simulation_failed", "simulation_failed"],
  ["invalid_exact_evm_token_name_mismatch", "token_mismatch"],
  ["invalid_exact_evm_token_version_mismatch", "token_mismatch"],
]);

export function rejectionCategory(reason: unknown): string {
  return (typeof reason === "string" && reasons.get(reason)) || "rejected_unknown";
}

export function verificationException(error: unknown): string {
  if (error instanceof FacilitatorTimeoutError) return "facilitator_timeout";
  if (error instanceof FacilitatorResponseError) return "facilitator_response";
  if (error instanceof VerifyError) {
    if (error.statusCode === 401 || error.statusCode === 403) return "facilitator_access";
    if (error.statusCode === 429) return "facilitator_limit";
    if (error.statusCode >= 500) return "facilitator_server";
    return rejectionCategory(error.invalidReason);
  }
  return "verification_exception";
}
