# Test definition format

Every test in the catalog is one JSON file in `tests/catalog/<role>/<ID>.json`. The file says what we send, what the spec expects, and how we check it. The runner reads these files. It doesn't hard-code test logic, so you can review a test without reading TypeScript.

- Schema: [`schemas/test-definition.schema.json`](../schemas/test-definition.schema.json) (JSON Schema draft 2020-12)
- Result schema: [`schemas/test-result.schema.json`](../schemas/test-result.schema.json)
- Report schema: [`schemas/report.schema.json`](../schemas/report.schema.json)
- x402 wire types used by `matchesSchema`: [`schemas/x402/x402-v2.schema.json`](../schemas/x402/x402-v2.schema.json)

Check your file with:

```bash
npm run validate:catalog
```

The validator also checks a few things the schema can't: the file name matches `id`, the folder matches `role`, IDs are unique, and every `step` an assertion names actually exists.

## Top-level fields

| Field                | Required    | What it is                                                                                                                        |
| -------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | yes         | `SRV-NN`, `FAC-NN`, or `CLI-NN`. The prefix must match `role`.                                                                    |
| `title`              | yes         | One line, under 120 characters.                                                                                                   |
| `role`               | yes         | `server`, `facilitator`, or `client`. The role of the implementation under test.                                                  |
| `specRef`            | yes         | Permalink to the main spec section, pinned to a full commit SHA. Use `?plain=1#Lx-Ly` so the line anchor works on Markdown files. |
| `additionalSpecRefs` | no          | Other sections the test depends on.                                                                                               |
| `specArea`           | no          | One of the RFC's spec areas (`handshake`, `payment-validation`, ...).                                                             |
| `severity`           | yes         | `critical`, `high`, `medium`, `low`. Defined in the RFC section 5.                                                                |
| `priority`           | yes         | `P0` (alpha), `P1` (beta), `P2` (v1.0 optional).                                                                                  |
| `advisory`           | yes         | `true` if the spec is ambiguous here. Advisory failures are reported but don't count.                                             |
| `advisoryReason`     | if advisory | What is ambiguous. Link the question you raised upstream.                                                                         |
| `requires`           | yes         | Feature flags. If the implementation's config doesn't list one, the result is SKIP. Use `[]` for none.                            |
| `input`              | yes         | Setup and the requests to send. See below.                                                                                        |
| `expectedBehavior`   | yes         | Plain-language summary of what the spec requires.                                                                                 |
| `assertions`         | yes         | The checks. See below.                                                                                                            |
| `notes`              | no          | Anything a reviewer should know.                                                                                                  |

### Feature flags

Flags are namespaced strings. Current ones:

- `scheme:exact`, `scheme:upto`
- `network:eip155` (any EVM chain) or `network:eip155:31337` (a specific chain)
- `chain:local` (runs against Anvil), `chain:testnet`
- `ext:payment-identifier` (and other extension names from the spec)
- `facilitator:configurable` (the server can be pointed at our facilitator)

## Input

```json
"input": {
  "scenario": "One or two sentences.",
  "setup": { "facilitator": "verifying", "chain": "local", "payerFunding": "1000000000" },
  "steps": [ { "id": "...", "payment": { ... } } ]
}
```

`setup.facilitator` says which facilitator the server under test talks to:

- `mock`: our mock facilitator (`src/mocks/facilitator`), returning the responses in `setup.mockFacilitator`. Use it to inject faults (invalid, settle failure, timeout). Each of `verify`, `settle` and `supported` takes `status` and `body`, an optional `delayMs`, and a `behavior`: `respond` (the default), `timeout` (hold for `delayMs`, default 60 s, then drop the connection) or `connection-refused` (drop the connection). An endpoint you don't script passes through to the real facilitator behind the mock. A step's own `mockFacilitator` overrides the test-level one for that step. The runner scripts the mock when the config has `mockFacilitator.controlUrl` and resets it after the test.
- `verifying`: a facilitator that really verifies and settles on the local chain.
- `implementation`: whatever the implementation already uses.

Each step is one HTTP request (or `concurrency` identical requests sent at once, all carrying the same signed payment). `timeoutMs` overrides the config's request timeout for one step. With `allowNoResponse: true`, a timeout or dropped connection is recorded as a response with status 0 and an empty body instead of an ERROR. Use it where the implementation may reasonably hang. `payment.mode` controls the `PAYMENT-SIGNATURE` header:

| Mode       | Header sent                                           |
| ---------- | ----------------------------------------------------- |
| `none`     | No header                                             |
| `valid`    | A correct payment for the selected `accepts[]` entry  |
| `modified` | A correct payment with `modifications` applied        |
| `raw`      | `rawHeader`, exactly as written (for malformed input) |
| `replay`   | The exact header from step `replayOf`                 |

A modification is `{ "path": <JSON Pointer into the PaymentPayload>, "op": "set" | "delete" | "add" | "subtract", "value": ... }`. `add` and `subtract` do integer math on atomic-unit strings. String values may use `${now}`, `${now-N}`, `${now+N}` (Unix seconds), `${wallet.other}` (the address of `wallet.otherPrivateKeyEnv`), `${alternateAsset}` and `${alternateNetwork}` (the config's second token and second chain, with stand-ins when the config has none), and `${requirements.<field>}` (a field of the selected `accepts[]` entry). `signing` decides whether the signature is computed after the modifications (`after-modifications`, the default, gives a valid signature over bad values) or before (`before-modifications`, gives a broken signature).

`signatureVariant` defaults to `valid`. `flip-byte` corrupts one byte after signing. `different-key` signs with the key named by `wallet.otherPrivateKeyEnv` while leaving `authorization.from` set to the normal payer. The latter isolates the signer-recovery check from other authorization checks.

For facilitator `valid`, `modified` and `replay` steps, the runner sends the signed payload in the standard `/verify` or `/settle` JSON request body instead of a `PAYMENT-SIGNATURE` header. The implementation config supplies the fixture under `facilitator.paymentRequirements`.

### Client tests

For a client, the suite plays the resource server. Each step is one run of the client: the runner serves a 402 at the config's `url` and `resource.path`, runs `client.command` with `X402_RESOURCE_URL` set, and records the request the client retries with. `payment.mode` is `none`. `serve.accepts` replaces the default offer (one exact EIP-3009 payment on `eip155:31337`), and `serve.extensions` adds an `extensions` object to the 402. Assertions then read the client's request. `header` assertions see the headers it sent, `body` is the client's stdout, and `httpStatus` is its exit code. Nothing is settled.

## Assertions

Every assertion has `id`, `target`, `description`, and optionally:

- `step`: which step's response to check (default: the last step)
- `level`: `must` (default) or `should`. A failed `should` is a warning. Use it for status codes the spec recommends, or where the spec is unclear.
- `precondition`: if `true` and it fails, the test result is ERROR, not FAIL. Use it when an earlier step has to succeed for the test to mean anything.

There are five targets:

| `target`     | Extra fields                                                                       | Checks                                                                                                                                                                                                                                                                                                                                                           |
| ------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `httpStatus` | `expect`                                                                           | The response status code                                                                                                                                                                                                                                                                                                                                         |
| `header`     | `name`, `present`, `decode`, `path`, `match`, `itemPath`, `expect`, `passIfAbsent` | A response header. `decode: "base64json"` decodes x402 headers. `path` is a JSON Pointer into the decoded value. `match` plus `itemPath` checks that pointer on every array element that matches.                                                                                                                                                                |
| `body`       | `check`, `path`, `expect`, `passIfAbsent`                                          | Paid-content checks use the configured marker. `json` compares JSON at `path`. `configuredKinds` and `allKindsV2` check `/supported`. `challenge` checks that a 402 offers a non-empty `accepts[]` in `PAYMENT-REQUIRED` or the JSON body. `challengeBodyMatches` checks that a V2 JSON body's `accepts[]` matches the header's (passes when either is missing). |
| `onchain`    | `measure`, `account`, `asset`, `chain`, `expect`                                   | `balanceDelta` is the change in `account`'s token balance across the step. `account` is `payer`, `payTo`, `facilitator` (needs `facilitatorAddress` in the config), or an address. `chain: "alternate"` reads the balance on the config's `alternateNetwork` instead, and is SKIP when the config has none.                                                      |
| `responses`  | `count`, `expect`                                                                  | Counts across every response of a concurrent step: `success` (2xx), `paidContent`, or `successReceipt` (`PAYMENT-RESPONSE` with `success: true`). For example `{ "max": 1 }` for "at most once".                                                                                                                                                                 |

`expect` takes one or more of `equals`, `equalsIgnoreCase`, `notEquals`, `oneOf`, `notOneOf`, `min`, `max`, `atLeast`, `atMost`, `pattern`, `matchesSchema`, `includes`. All of them must hold. `atLeast` and `atMost` compare whole numbers, including strings of digits such as `validBefore`, and their bound may be a placeholder. `includes` is a deep subset check: every key it lists must be present with an equal value, and extra keys are fine. Expected strings may use `${payment.payer}`, `${payment.network}`, `${payment.amount}`, `${payment.nonce}`, `${payment.signer}` and `${payment.sentAt}` (client tests; `sentAt` is when the suite received the payment, in unix seconds, and takes an offset such as `${payment.sentAt+1}`), `${requirements.<field>}`, and `${steps.<step-id>.payment.<field>}`; the runner resolves them from the payment and requirement of that step. `"${requirements}"` on its own stands for the whole requirement object. This lets balance and receipt assertions compare against the selected requirement without hard-coding one implementation's values.

`match` on a header assertion selects objects inside the array at `path`. Each selected object must satisfy `expect` at `itemPath`. An empty `match` selects every object. Objects that do not match are skipped, and an array with no matches passes. `expect.supportedNetwork: true` requires the value to be a network the config lists in a `network:*` feature (`network:eip155` covers any eip155 chain); a config with no network features gives ERROR. `match.defaultAssetTransferMethod` is used when `extra.assetTransferMethod` is omitted.

## Results

Each run of a test produces one result (see `schemas/test-result.schema.json`):

- **PASS**: every `must` assertion passed
- **FAIL**: at least one `must` assertion failed
- **SKIP**: a `requires` flag is missing from the implementation config. `skipReason` lists which.
- **ERROR**: our setup broke (network error, chain not reachable, failed precondition). `error.message` says what happened. It doesn't count against the implementation.

`should` failures show up in `warnings`. They never change the status.

## Worked example: SRV-06, underpayment

Full file: [`tests/catalog/server/SRV-06.json`](../tests/catalog/server/SRV-06.json).

**What we're checking.** The RFC says a payment for less than the price must be rejected. The spec audit traced this to the exact EVM verification steps ([`scheme_exact_evm.md` L75-81](https://github.com/x402-foundation/x402/blob/e95b06661e1a2a8a9a21fce34cc28b9934834650/specs/schemes/exact/scheme_exact_evm.md?plain=1#L75-L81)) and the `value_mismatch` error code. That's the `specRef`:

```json
"id": "SRV-06",
"role": "server",
"specRef": "https://github.com/x402-foundation/x402/blob/e95b066.../specs/schemes/exact/scheme_exact_evm.md?plain=1#L75-L81",
"severity": "critical",
"priority": "P0",
"advisory": false,
"requires": ["scheme:exact", "network:eip155", "chain:local"]
```

Severity is critical because a server that accepts underpayment gives away paid data. The test needs a local chain and EVM `exact`, so an implementation that only does Solana gets SKIP.

**Input.** There are two ways a client can underpay, and they get caught in different places, so the test has two steps:

```json
"setup": { "facilitator": "verifying", "chain": "local", "payerFunding": "1000000000" },
"steps": [
  {
    "id": "underpay-claimed",
    "payment": {
      "mode": "modified",
      "select": { "scheme": "exact", "assetTransferMethod": "eip3009" },
      "modifications": [
        { "path": "/accepted/amount", "op": "subtract", "value": "1" },
        { "path": "/payload/authorization/value", "op": "subtract", "value": "1" }
      ],
      "signing": "after-modifications"
    }
  },
  {
    "id": "underpay-hidden",
    "payment": {
      "mode": "modified",
      "modifications": [{ "path": "/payload/authorization/value", "op": "subtract", "value": "1" }],
      "signing": "after-modifications"
    }
  }
]
```

- `underpay-claimed`: the client openly says it accepted a lower price. The server should notice that `accepted` matches none of its offers.
- `underpay-hidden`: the client copies `accepted` exactly but signs for 1 unit less. Only real verification of the signed authorization catches this. That's why `setup.facilitator` is `verifying`, not `mock`.

Amounts are in atomic units (`"subtract", "1"` means 0.000001 USDC). `signing: "after-modifications"` keeps the signature valid, so we're testing the amount check and not the signature check (that's SRV-10).

**Assertions.** For each step:

```json
{ "id": "hidden-not-2xx", "target": "httpStatus", "step": "underpay-hidden",
  "description": "Hidden underpayment is not answered with a success status.",
  "expect": { "notOneOf": [200, 201, 202, 203, 204, 206] } },

{ "id": "hidden-status-402", "target": "httpStatus", "step": "underpay-hidden", "level": "should",
  "description": "Hidden underpayment returns 402 (Payment Failed).",
  "expect": { "equals": 402 } },

{ "id": "hidden-no-success-receipt", "target": "header", "step": "underpay-hidden",
  "name": "PAYMENT-RESPONSE", "decode": "base64json", "path": "/success", "passIfAbsent": true,
  "description": "No PAYMENT-RESPONSE reports success.",
  "expect": { "notEquals": true } },

{ "id": "hidden-no-paid-content", "target": "body", "step": "underpay-hidden",
  "check": "paidContentAbsent", "description": "Paid content is not returned." },

{ "id": "hidden-payto-unchanged", "target": "onchain", "step": "underpay-hidden",
  "measure": "balanceDelta", "account": "payTo",
  "description": "payTo balance does not change.", "expect": { "equals": "0" } }
```

Things to notice:

- The security property (no success status, no success receipt, no data, no funds moved) is `must`. The exact status code 402 is `should`. The HTTP transport maps a failed verification to 402, but returning 400 here is a compatibility bug, not a loss of funds. Splitting them keeps a critical test from reporting a status-code nit as a critical failure.
- `passIfAbsent: true` on the `PAYMENT-RESPONSE` check means "no receipt at all" also passes. What must not happen is a receipt with `success: true`.
- The on-chain check is what catches a server that returns 402 but still settles the payment in the background.

**Possible results.**

- Server rejects both, nothing moves on chain: **PASS**.
- Server rejects both, but with 400: **PASS** with a warning for `claimed-status-402` and `hidden-status-402`.
- Server returns 200 and the data for `underpay-hidden`: **FAIL**.
- Anvil isn't reachable, so we can't fund the payer: **ERROR**.
- Config doesn't list `scheme:exact`: **SKIP**.
