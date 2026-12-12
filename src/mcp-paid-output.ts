import { PaymentRequiredV2Schema } from "@x402/core/schemas";
import { z } from "zod";

type ObjectContract = Pick<z.ZodObject, "~standard">;

// Older MCP clients use an AJV instance that silently skips schemas for
// unknown dialects. Generate draft-07 from the source schemas at discovery
// time. Never change the negotiated protocol or the runtime validators.
export function schemasForMcp(era: "legacy" | "modern", version?: string | null) {
  const draft7 = era === "legacy" && (
    !version || version === "2025-03-26" || version === "2025-06-18"
  );
  return <T extends ObjectContract>(schema: T): Pick<T, "~standard"> => {
    if (!draft7) return schema;
    const standard = schema["~standard"];
    const json = standard.jsonSchema;
    return {
      "~standard": {
        ...standard,
        jsonSchema: {
          input: options => json.input({ ...options, target: "draft-07" }),
          output: options => json.output({ ...options, target: "draft-07" }),
        },
      },
    };
  };
}

// Use the wire (input) shape. The x402 parser transforms nullable fields.
const challenge = PaymentRequiredV2Schema.strict().extend({
  error: z.string().min(1),
});

export function paidToolOutput(success: z.ZodObject): ObjectContract {
  const standard = success["~standard"];
  const json = standard.jsonSchema;
  return {
    "~standard": {
      // The server calls validate only for successful results. Keep that
      // validator unchanged. Some clients also check isError responses
      // against the schema cached by tools/list, before x402 can read them.
      ...standard,
      jsonSchema: {
        ...json,
        output(options: Parameters<typeof json.output>[0]) {
          const { $schema, ...result } = json.output(options);
          const { $schema: _draft, ...payment } =
            challenge["~standard"].jsonSchema.input(options);
          return { $schema, type: "object", anyOf: [result, payment] };
        },
      },
    },
  };
}
