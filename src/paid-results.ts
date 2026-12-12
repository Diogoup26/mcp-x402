import * as z from "zod/v4";

export const verificationDecisionSchema = z.object({
  decisao: z.enum(["confirmado", "rejeitado", "incerto"]),
  condicoes: z.array(
    z.object({
      condicao: z.string(),
      estado: z.enum(["confirmada", "rejeitada", "incerta"]),
      prova: z.string().nullable(),
      explicacao: z.string(),
    }),
  ),
  resumo: z.string(),
});

export type VerificationDecision = z.infer<typeof verificationDecisionSchema>;

export const consultOutputSchema = z.object({
  answer: z.string(),
});

export const analyzeOutputSchema = z.object({
  source: z.string().url(),
  title: z.string(),
  report: z.string(),
});

export const verificationOutputSchema = z.object({
  source: z.string().url(),
  title: z.string(),
  verifiedAt: z.string(),
  decisao: verificationDecisionSchema,
  verificationId: z.string().uuid(),
  pageHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
});
