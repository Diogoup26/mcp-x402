<p align="center">
  <img src="assets/mcp-x402-logo.png" alt="MCP x402 logo" width="160" />
</p>

# MCP x402 — Evidence-Backed Web Verification for AI Agents

[![AllMCPs Verified](https://allmcps.com/api/badge/mcp-x402-evidence-backed-web-verification)](https://allmcps.com/mcp/mcp-x402-evidence-backed-web-verification?verify=b470dbc0-c40c-43b7-b705-c3c789b04402)

## Verify a seller, product, offer, policy, or claim before an agent acts

Give an AI agent a public HTTP(S) page and 1 to 10 concrete conditions. The `verificar_condicoes` tool returns an evidence-based decision for every condition:

- `confirmado` — the page clearly supports the condition.
- `rejeitado` — the page clearly contradicts the condition.
- `incerto` — the available page evidence is insufficient.

Each verification includes the final source URL, page title, timestamp, condition-by-condition explanation, quoted evidence when available, a unique `verificationId`, and a SHA-256 `pageHash`.

### Designed for

- AI purchasing and procurement agents;
- offer, warranty, returns and availability checks;
- seller identity and authorization checks;
- policy and terms compliance checks;
- commercial automation that requires evidence before taking action.

### Three buyer decisions

| Buyer need | Select this tool when the agent must decide |
| --- | --- |
| Offer terms | Whether an offer satisfies warranty, returns, price or delivery requirements before purchase |
| Seller trust | Whether the page identifies the seller and supports authorization or registration claims |
| Policy compliance | Whether terms or policies contain required cancellation, privacy or support conditions |

An exact quotation is not sufficient on its own: a condition is confirmed or
rejected only where the service can independently compare the claim with its
quoted evidence. Open-ended requirements, such as legal seller identity or
registration, privacy and support claims, may return `incerto` even if related
text is present. The page report is an interpretation, not a verification of
arbitrary factual claims. No external registry or legal identity check is performed.

Use the free `preview_verification` MCP tool or the free HTTP endpoint
`POST /preview/verify-conditions` first when the buyer needs to inspect
the complete result contract without fetching a page, calling OpenAI or making a
payment. Use `verificar_condicoes` for a fresh verification of a real public URL.

### Simple x402 integration

- Free preflight validation before payment.
- `$0.05 USDC` per verification on Base mainnet.
- No account or subscription required.
- Available through MCP and HTTP.
- Ready-to-run buyer included in this repository.
- Bazaar discovery metadata enabled on the paid HTTP and MCP surfaces.

### Free static result demonstration

The following example is fictitious and performs no request, OpenAI call, or
payment. It shows the complete result contract an agent receives for `0.05
USDC` when using `verificar_condicoes`.

Example input:

```json
{
  "url": "https://shop.example/offers/refurbished-laptop",
  "condicoes": [
    "The offer includes a 12-month warranty.",
    "The return period is at least 30 days.",
    "The seller is an authorized manufacturer reseller."
  ],
  "contexto": "Pre-purchase seller verification."
}
```

Example result:

```json
{
  "source": "https://shop.example/offers/refurbished-laptop",
  "title": "Refurbished Laptop Offer — Example Seller",
  "verifiedAt": "2026-01-01T00:00:00.000Z",
  "decisao": {
    "decisao": "rejeitado",
    "condicoes": [
      {
        "condicao": "The offer includes a 12-month warranty.",
        "estado": "confirmada",
        "prova": "Includes a 12-month limited warranty.",
        "explicacao": "The offer explicitly states the warranty duration."
      },
      {
        "condicao": "The return period is at least 30 days.",
        "estado": "rejeitada",
        "prova": "Returns accepted within 14 days of delivery.",
        "explicacao": "The stated 14-day return period contradicts the required minimum of 30 days."
      },
      {
        "condicao": "The seller is an authorized manufacturer reseller.",
        "estado": "incerta",
        "prova": null,
        "explicacao": "The page provides no evidence of manufacturer authorization."
      }
    ],
    "resumo": "REJECT — the return window is 14 days, not the required 30. Check reseller authorization separately."
  },
  "verificationId": "00000000-0000-4000-8000-000000000000",
  "pageHash": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
}
```

This demonstrates the distinction between supporting evidence, contradictory
evidence, and absence of evidence. The real paid result uses the fetched page,
current timestamp, a unique `verificationId`, and the SHA-256 hash of the page
content.

### Screen a shortlisted refurbished laptop

Apply the [local decision example](examples/offer-decision.mjs) to the buyer's original request and the parsed verification response for the same offer. To try it offline, assign the example input and result above to `request` and `verification` in a Node.js module in the repository root.

```js
import { decideOffer } from "./examples/offer-decision.mjs";
const decision = decideOffer(request.condicoes, verification);
console.log(decision.action, decision.reasons);
```

The laptop is excluded because its quoted 14-day return period contradicts the required 30 days. A quoted contradiction excludes the offer even if another requirement is unclear. All mandatory terms need quoted support to recommend. Missing, duplicated or inconclusive evidence sends the offer to review when there is no supported contradiction. This local step makes no payment or purchase.

### Free MCP preview tool

`preview_verification` is a free, model-callable MCP tool. It performs no live
web request, OpenAI call or payment. Choose one of these values:

- `offer_terms`
- `seller_trust`
- `policy_compliance`

It returns a realistic structured input and result, identifies the paid
`verificar_condicoes` tool and provides the exact next step. Preview calls are
logged separately and never counted as paid demand or revenue.

### Live endpoints

- MCP: `https://mcp-x402-production.up.railway.app/mcp`
- Free MCP preflight: `POST https://mcp-x402-production.up.railway.app/preflight/mcp`
- Free verification preflight: `POST https://mcp-x402-production.up.railway.app/preflight/verify-conditions`
- Free static HTTP preview: `POST https://mcp-x402-production.up.railway.app/preview/verify-conditions`
- Paid verification: `POST https://mcp-x402-production.up.railway.app/verify-conditions`
- Health: `GET https://mcp-x402-production.up.railway.app/health`

The service also provides paid public URL analysis and general AI consultation through `analisar_url` and `consultar_ia`.

## Live Service

- Base URL: `https://mcp-x402-production.up.railway.app`
- Health check: `GET /health`
- MCP endpoint: `POST /mcp`
- Paid URL analysis: `POST /analyze`
- Price: `$0.05 USDC` per paid request
- Network: Base mainnet (`eip155:8453`)

## Production Status

- Production deployment active on Railway
- x402 version 2 payment flow
- Base mainnet payments (`eip155:8453`)
- Paid HTTP endpoints return valid x402 challenges with Bazaar metadata
- MCP and HTTP payment, execution, settlement, and delivery confirmed on-chain
- MCP Bazaar metadata advertises the public HTTPS MCP server URL
- CDP native MCP catalog indexing is not yet claimed as confirmed; upstream tracking: [coinbase/cdp-sdk#764](https://github.com/coinbase/cdp-sdk/issues/764)

## MCP Tools

## Decision verification

### `verificar_condicoes` — $0.05 USDC

A paid decision-verification tool for agents.

Give it a public URL and one or more concrete conditions. It returns a decision based only on evidence extracted from that page:

- `confirmado` — the page clearly proves the condition.
- `rejeitado` — the page clearly contradicts the condition.
- `incerto` — the page does not provide enough evidence.

All requested conditions are mandatory. A contradiction takes priority over an unknown.
The server renders the recommendation in `decisao.resumo`: reject on any contradiction,
review if evidence is missing or support relies on free-form interpretation, otherwise
proceed only with respect to the stated conditions. No actual purchase is made.
The checks compare excerpts with the extracted
text and apply additional rules for recognized commercial terms. Unrecognized wording
still relies on model interpretation. A page claim is not independent proof of authenticity.

Each result includes the final source URL, page title, verification timestamp, condition-by-condition explanation, and a short quoted proof where available.

Example conditions:

- “The page identifies the seller.”
- “The product is available in Portugal.”
- “The page shows a price in euros.”
- “The document states that the service supports x402.”

This is designed for agents that need an evidence-based decision before taking the next action.

| Tool | Description | Price |
| --- | --- | --- |
| `preview_verification` | Returns a static structured example for offer, seller or policy verification. No network retrieval or OpenAI call. | Free |
| `consultar_ia` | Sends a prompt to the OpenAI Responses API. | $0.02 USDC |
| `analisar_url` | Fetches and analyzes a public HTTP or HTTPS page. | $0.05 USDC |
| `verificar_condicoes` | Verifies concrete conditions on a public page and returns evidence-based decisions. | $0.05 USDC |

## Technology

- Node.js and TypeScript
- Express
- Model Context Protocol
- OpenAI Responses API
- x402 payments
- viem
- Cheerio
- Railway

## Security

- HTTPS provided by Railway
- Helmet security headers
- Rate limit of 100 requests per 15 minutes
- Structured request logs with unique request IDs
- Host validation and Railway health-check support
- Restricted OpenAI API key with access only to `/v1/responses`
- Environment files and secrets excluded from Git

## Environment Variables

### Server

| Variable | Required | Description |
| --- | --- | --- |
| `OPENAI_API_KEY` | Yes | OpenAI project API key. |
| `OPENAI_MODEL` | No | Responses API model. Defaults to `gpt-6-luna`. For other models the internal USD estimate is null. |
| `HOST` | No | Listening host. Defaults to `0.0.0.0`. |
| `PORT` | No | Listening port. Defaults to `3000`. |
| `RAILWAY_PUBLIC_DOMAIN` | Railway | Automatically supplied by Railway. |
| `PUBLIC_SERVICE_URL` | No | Canonical public HTTPS origin used in discovery metadata. Railway derives it automatically from `RAILWAY_PUBLIC_DOMAIN`; the production URL is the fallback. |
| `OBSERVABILITY_SALT` | Recommended | Stable secret salt used only to pseudonymize source/client fingerprints across restarts. |

### Local Buyer

| Variable | Required | Description |
| --- | --- | --- |
| `EVM_PRIVATE_KEY` | Yes | Private key of the Base mainnet buyer wallet. Never commit this value. |
| `JOURNEY_ID` | No | Existing correlation ID to reuse; otherwise the buyer generates one. |

Example local `.env.test` file:

```env
EVM_PRIVATE_KEY=your_private_key_here
```

## Local Development

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Build the project:

```bash
npm run build
```

Start the compiled server:

```bash
npm start
```

## Health Check

The health endpoint is public and does not require payment:

```bash
curl https://mcp-x402-production.up.railway.app/health
```

## Railway Log Diagnostics

Railway currently accepts `--since` for historical HTTP logs but rejects
`--until`. On Windows PowerShell, export a bounded application and HTTP log
window without using the broken flag:

```powershell
.\scripts\export-railway-window.ps1 `
  -StartUtc "2026-08-22T16:31:22.401228537Z" `
  -EndUtc "2026-08-23T06:21:18.045229877Z" `
  -OutputPrefix "railway-diagnostic"
```

The script retrieves logs from the lower bound and applies the upper UTC bound
locally using ordinal ISO-8601 comparison, which preserves Railway's nanosecond
timestamps. It writes raw captures plus bounded `app` and `http` NDJSON files.

Analyze both bounded files while reading and validating every physical line:

```bash
npm run logs:analyze -- \
  --since "2026-08-22T16:31:22.401228537Z" \
  --pretty \
  --out railway-diagnostic-report.json \
  railway-diagnostic-app.ndjson railway-diagnostic-http.ndjson
```

The report includes per-file coverage, empty/valid/invalid line counts,
timestamp bounds, separation of `Diogo-*`, `RailwayHealthcheck`, known probes
or indexers and potentially external traffic, journey reconstruction and funnel
stopping points. It joins application `railwayRequestId` values to Railway HTTP
`requestId` values, understands HTTP `clientUa`, groups server-generated journey
IDs by fingerprint and temporal proximity, and counts only accepted normalized
feedback. It deliberately does not treat an isolated `402` as purchase intent
and does not infer human identity or motivation from request metadata.

### Audit a bounded application log export

The analyzer also reads Railway deploy records with an `attributes` array of
key/value pairs, attribute maps, JSON in `message`, and flat application events.
Pass one record per line. Use a complete application stream for the archive
check. Do not mix an edge-only capture into application counts.

```bash
node scripts/analyze-railway-ndjson.mjs --check-archive \
  --since 2026-01-02T00:00:00Z --until 2026-01-02T04:00:00Z \
  --out summary.json application.ndjson
```

The time range includes the start and excludes the end. Include ten minutes of
context on each side when available. Only events inside the range contribute to
totals. The additional rows support matching around a boundary. Revisit pending
quotes when the next block arrives. Use `--summary-only` for aggregate output
from a partial stream. It omits file names, event details and journey identifiers.

`--check-archive` also emits aggregates and exits 2 on `coverage.archiveWarnings`.
Inspect the source if request fields are missing or application quote flags
disagree with `mcp_payment_challenge` by count or request ID. Check adjacent
blocks for a pair split across a boundary. An empty interval needs a separate
source check. Preserve valid data and mark unresolved gaps. Recheck after
writing the archive. Line coverage measures the fraction of non-empty input
lines with a parseable timestamp. Verify source caps and time continuity separately.

`summary.mcp` separates tool calls, previews, argument issues, protocol errors,
retries, client reports and price requests. `byTraffic` separates own tests,
recognized automation and unclassified traffic. `followUp` counts quotes with a
subsequent submission for the same tool within ten minutes. Explicit journey
matches, weaker technical matches, competing quotes, untraceable requests and
open windows are separate. A failed submission still counts as a submission.
Absence of an observed submission cannot establish the reason. `quotesAfter`
counts price requests after a preview or invalid arguments, including repeats.
The [optional MCP GET stream](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#listening-for-messages-from-the-server)
can return 405. A GET 405 without an RPC or payment remains visible in
`getMethodNotAllowed` and transport coverage. Count a recovered listing against
the version rejection's window, including a retry up to ten seconds into the next
window. Only the most recent matching rejection gets credit for a given retry.

`summary.mcp.rest` tracks the REST payment stages alongside the MCP counts.
`responses402` separates verified input shape (`validQuote`), empty or invalid
input, submitted signatures and unknown cases. The same breakdown is available
by endpoint and traffic group. Older `quotes` totals reflect the challenge flag
and may include requests with no recorded input classification. Count each
request once and keep the breakdowns separate. A price alone cannot establish
purchase intent.
`executionFailureCategories` splits failed application requests by their
recorded reason. Missing historical reasons remain unknown. `summary.mcp.provider`
separates provider failure events and model access checks for both transports.
These are diagnostic views and must never be added to request or purchase counts.
`clientErrorStages` describes what clients reported and may differ from the
verified server lifecycle. A catalogue check cannot establish available credit.
`paidResponsesFinished` requires submission, verification, successful execution,
positive settlement and a finished 2xx response on a single application request.
The historical `completedPurchases` field stays null. Neither a server response
nor a voluntary client acknowledgement establishes a commercial sale.

Include `delivery_confirmed` events and the `deliveryConfirmationRequested`
flag in the ten-minute margins. Within one analysis run, replace the event's
`paidRequestId` and the matching paid response's `requestId` with the same
ephemeral label. Keep the report's own request label distinct. Retain only
aggregates. An opted-in, finished paid request increments `confirmationRequested`.
The first matching report within ten minutes increments `clientConfirmed` in
the report's time window. `receiptFollowUp` classifies that same delivery in
the response's window as confirmed, pending, untraceable or without an observed
confirmation. Do not add these two views. A missing report leaves receipt
unknown. Unmatched or conflicting reports raise `check_delivery_pairing`.
MCP traffic and tool counts and REST traffic and endpoint counts use the
original paid response for attribution.


## Ready-to-Run x402 Buyer

The repository includes ready-to-run buyers for applications and AI agents. The MCP buyer connects to the live service, validates the x402 payment requirements against Base mainnet USDC and a maximum payment of $0.05, signs the payment, retries the same tool call, and prints the settlement receipt and result.

Clone and prepare the buyer:

```bash
git clone https://github.com/Diogoup26/mcp-x402.git
cd mcp-x402
npm install
```

Create a local `.env.test` file in the project root:

```env
EVM_PRIVATE_KEY=0xYOUR_64_HEX_CHARACTER_PRIVATE_KEY
```

Never commit `.env.test` or expose the private key.

Build the project:

```bash
npm run build
```

The following commands authorize real x402 payments on Base mainnet:

- `consultar_ia`: $0.02 USDC
- `analisar_url`: $0.05 USDC
- `verificar_condicoes`: $0.05 USDC

### HTTP URL Analysis

```bash
npm run analyze -- "https://example.com" "Summarize this page."
```

### HTTP Decision Verification

```bash
npm run verify -- "https://example.com" "The page identifies the seller."
```

### MCP URL Analysis

```bash
npm run mcp:analyze -- "https://example.com" "Summarize this page."
```

### MCP AI Consultation

```bash
npm run mcp:consult -- "Reply only with: MCP OK"
```

### MCP Decision Verification

```bash
npm run mcp:verify -- "https://example.com" "The page identifies the seller."
```

A successful MCP payment prints:

- `PAGAMENTO MCP: success`
- the settlement receipt
- the tool response

The MCP buyer never prints the private key and rejects any payment that:

- is not on Base mainnet;
- does not use the configured Base USDC contract;
- exceeds $0.05 USDC.

## Machine-Readable Payment Continuation

The discovery document at `GET /.well-known/x402` and every successful free
preflight response publish a complete continuation sequence. A compatible
agent no longer has to infer what to do after the first unpaid request:

1. run the free preflight and keep its `x-journey-id`;
2. send the validated request without a payment signature;
3. read and verify the `payment-required` requirements;
4. authorize only the expected network, asset, amount and recipient;
5. retry the identical request with the x402 payment payload;
6. verify both delivery and the settlement receipt.

REST metadata recommends `@x402/fetch`; MCP metadata recommends `@x402/mcp`.
Paid responses also link back to the discovery instructions through
`x-payment-instructions`. They additionally publish an RFC 8288 `Link` header
with the registered `payment` and `help` relations, so generic HTTP agents can
discover the same machine-readable continuation and optional feedback path
without depending on project-specific headers. The flow never requests a
private key, Railway or GitHub credentials, or an OpenAI key.

## Optional Conversion Feedback

Every paid HTTP or MCP response advertises `x-feedback-endpoint` and the
allowed normalized reason, stage, and intent values. The free preflight
responses include the same information in a `feedback` block. Feedback is
submitted to `POST /feedback`, contains no free text, and never includes a
private key, prompt, URL, page content, or payment payload.

The three buyers accept:

```text
--feedback-reason <research_only|no_wallet|unsupported_network|insufficient_funds|spending_not_authorized|price|insufficient_value|integration_error|other>
--feedback-stage <discovery|preflight|payment|execution|delivery>
--feedback-intent <research|analyze_page|verify_conditions|general_question|evaluate_service|other>
```

When `--feedback-reason` is supplied without `--feedback-stage`, the stage
defaults to `payment` and the buyer does not authorize a payment. The HTTP
buyers first receive the unsigned 402 challenge, submit the explicit feedback,
and stop. The MCP buyer stops after its free preflight and submits the explicit
feedback without requiring a wallet.

Example: report that the price stopped an evaluation, without paying:

```bash
npm run analyze -- "https://example.com" "Summarize this page." --feedback-reason price --feedback-intent evaluate_service
```

To submit explicit feedback after a completed delivery, select that stage:

```bash
npm run mcp:consult -- "Reply only with: MCP OK" --feedback-reason other --feedback-stage delivery --feedback-intent general_question
```

By default, buyers automatically submit only `integration_error`, and only for an
objectively detected technical failure such as failed discovery/preflight, an
HTTP 5xx result, a paid MCP tool error, or a missing settlement receipt after
a payment was made. They never infer `price`, `research_only`, `no_wallet`, or
another human or commercial motivation.

### Optional delivery confirmation

Set `X402_CONFIRM_DELIVERY=1` on an updated reference buyer to opt in. It is
off by default. This setting grants no spending permission. The buyer checks
the final output against the tool schema and the settlement receipt before
making one free, separate request. A failed confirmation never retries payment.

Other agents can use `feedback.deliveryConfirmation` in discovery or preflight.
Send `x-delivery-confirmation: v1` and a private random `x-journey-id` on the paid
request. Check the echoed headers, the successful result and the settlement.
Within ten minutes, POST JSON to the same origin at `/feedback` with that
`x-journey-id` header and exactly these fields.

| Field | Value |
|---|---|
| `journeyId` | Same client journey ID |
| `responseRequestId` | Server-issued `x-request-id` from the final paid response |
| `stage` | `delivery` |
| `reason` | `delivery_received` |

Never include the result, URL, question, wallet or payment signature. The
server accepts each eligible response once (202). Malformed confirmations
return 400. A quote, duplicate, expired or unknown reference returns 409.
The pending registry holds up to 1,024 hashed references for ten minutes per
process. Restarts, routing to another instance or eviction may prevent a match.
The `delivery_confirmed` event links the two existing request IDs. It records
a client report only. Missing confirmation leaves receipt unknown.

## MCP client compatibility and diagnostics

Use the protocol negotiated by your SDK. The 2025-03-26 and 2025-06-18
clients get JSON Schema draft-07. The 2025-11-25 and 2026-07-28 clients get
JSON Schema 2020-12. For 2026-07-28, keep the HTTP headers and per-request
metadata consistent. Do not mix the 2025 handshake with a 2026 envelope.
Refresh `tools/list` after an upgrade. Each paid tool advertises both the
successful result and the x402 quote. Treat `isError: true` with a valid
`PaymentRequired` object as a quote. Always check the terms before authorizing.

Generate one random `x-journey-id` per attempt and reuse it across discovery,
preflight, the quote, an authorized retry and optional feedback. Do not put
account identifiers in this header. A client reporting `integration_error`
may include a `diagnostic` of `mcp_output_schema`, `mcp_version` or
`mcp_header_mismatch`. The reference buyer only sends a category for a
recognized technical error. Never send prompts, URLs, signatures or stack traces.

Run `npm run test:mcp` for offline client tests. The `summary.mcp` section of
`npm run logs:analyze` counts application events, including probes. Provide
ten minutes of prior logs when using `--since`. The counts separate a shared
client-supplied journey ID from a timing match on technical fingerprints.
Neither establishes a person's identity. A successful listing after an error
is a technical observation. Only a client can report its local validation
failure. Missing events leave the reason for a stop unknown.

## Controlled Smoke Test (No Payment)

After deployment, validate discovery, preflight, the OpenAPI feedback contract,
normalized feedback submission, HTTP 402 challenges and feedback headers, HTTP
method handling, MCP initialization, tool discovery and the MCP x402 challenge:

```bash
npm run build
npm run smoke
```

Use `SERVICE_URL` to target another deployment. The test uses one persistent
`x-journey-id`, sends `User-Agent: Diogo-Smoke/1.2.12`, checks that an unpaid
quote cannot be acknowledged as delivery and verifies that the MCP
x402 challenge advertises the public HTTPS endpoint with `type=mcp` and the
correct `toolName`, and never creates or
signs a payment.

The three payment buyers now perform discovery and a free preflight before the
paid request, using the same persistent journey ID throughout. Set `JOURNEY_ID`
to reuse an existing journey; otherwise each buyer creates and prints one.
The MCP buyer additionally requires the exact advertised price, Base USDC,
Base mainnet, and the configured service recipient before it can sign.

## Funnel Observability

The server emits structured events for MCP tool attempts, x402 challenges,
payment verification, execution, settlement and final tool outcome. It does
not log tool arguments or payment payloads. Settlement logs include the public
network and transaction identifier so completed purchases can be counted and
deduplicated.

Rejected MCP requests include safe protocol diagnostics such as method,
content type, `Accept`, JSON-RPC shape and the SDK error classification. All
events include the request and journey correlation fields when available.
Calls to a known paid tool that never reach its payment wrapper additionally
emit `mcp_pre_payment_rejection`, classified as invalid method, content type,
JSON-RPC envelope, arguments, transport/protocol rejection, or an otherwise
unreached handler. Argument values and payment payloads are never logged.
OpenAI usage events inherit the same request, journey, client, and source
correlation. Railway's `X-Railway-Request-Id`, edge POP, and request-start time
are also recorded, while client source fingerprints use Railway's stable
`X-Real-IP` value and remain pseudonymized with `OBSERVABILITY_SALT`.

For provider errors, `openai_failure` records a closed category, HTTP status
when available, operation and internal request ID. The same issue may appear
on the execution and request events. Count each request once. An
`[execution_failed]` response tells the reference MCP client which step
failed. Verify settlement separately before any retry.

On each Railway production start, a read-only model metadata check
emits `openai_model_check`. Only on a 404, one extra GET compares the
configured ID with the list endpoint. It records availability flags for a
fixed shortlist of public IDs, never the full list, and never switches models.
Catalogue access does not establish permission to
generate text or available credit. This check never invokes a tool, signs
a payment or requests a generation. Never infer a zero balance from HTTP 429
alone or record provider error bodies, prompts or credentials.

## Deployment

The `main` branch is connected to Railway. Every successful push triggers a new deployment. Railway uses:

```bash
npm run build
npm start
```

The deployment health-check path is `/health`.

## License

ISC
