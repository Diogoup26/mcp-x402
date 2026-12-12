export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";

// Standard USD per million tokens, with the default 30-minute cache.
// https://developers.openai.com/api/docs/models/gpt-6-luna
export function estimateModelCostUsd(
  model: string,
  input: number,
  cached: number,
  written: number,
  output: number,
): number | null {
  // Avoid reporting Luna pricing for a custom model or long-context request.
  if (model !== DEFAULT_OPENAI_MODEL || input > 272_000) return null;
  const ordinary = Math.max(0, input - cached - written);
  const usd = (ordinary * 0.10 + cached * 0.01 + written * 0.125 + output * 0.50) / 1_000_000;
  return Number(usd.toFixed(9));
}
