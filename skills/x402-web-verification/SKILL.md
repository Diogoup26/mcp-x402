---
name: x402-web-verification
description: Analyze a public web page or verify specific conditions with evidence, using the free preflight and explicit approval before paying for an MCP x402 request.
---

# Analyze or verify a public page

- Use `analisar_url` (HTTP `POST /analyze`) for a summary or an open-ended question about a public HTTP(S) page. Provide the URL and, when useful, an objective.
- Use `verificar_condicoes` (HTTP `POST /verify-conditions`) for a decision based on 1 to 10 explicit conditions. Ask for the public URL or missing conditions when needed. To demonstrate the result format for free, call `preview_verification`. Its example is simulated.
- Validate the request through the free `POST /preflight/mcp` for MCP or the matching `POST /preflight/analyze` or `POST /preflight/verify-conditions` for HTTP. Fix validation errors before proceeding.

## Payment and results

1. Obtain the x402 challenge with the exact validated request and an unsigned client with automatic payment disabled. If the client cannot guarantee an unsigned request, stop at preflight.
2. Check the challenge's amount, asset, network and recipient against the service's published requirements and the preflight quote. Present the verified price and operation to the user and wait for explicit approval. If the requirements change, ask again. Never request wallet keys or seed phrases.
3. Only after approval, use a compatible x402 wallet client to resend the same request and preserve its journey ID when present. The MCP client supplies `x402/payment` in request metadata. The HTTP client supplies `payment-signature`. If a compatible payment client is unavailable, stop and explain what is needed. Check the settlement response before reporting payment success. If settlement is uncertain, check its status before any further payment attempt.
4. Report the source and the result. For condition checks, show the decision and supporting quotes for each condition. Keep missing or insufficient evidence marked as uncertain.
