import { PaymentRequiredV2Schema } from "@x402/core/schemas";
import { z } from "zod";

// Use the wire (input) shape. The x402 parser transforms nullable fields.
const challenge = PaymentRequiredV2Schema.strict().extend({
  error: z.string().min(1),
});

export function paidToolOutput(success: z.ZodObject): Pick<z.ZodObject, "~standard"> {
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
