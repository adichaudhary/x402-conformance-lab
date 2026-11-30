<h1 align="center">x402 Conformance Lab</h1>

<p align="center">
  <strong>An open-source test suite for <a href="https://github.com/x402-foundation/x402">x402</a> servers, clients, and facilitators.</strong><br>
  Point it at your implementation and it shows you where it breaks the V2 spec.
</p>

<p align="center">
  <a href="https://github.com/adichaudhary/x402-conformance-lab/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/adichaudhary/x402-conformance-lab/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/adichaudhary/x402-conformance-lab/actions/workflows/conformance.yml"><img alt="Conformance run" src="https://github.com/adichaudhary/x402-conformance-lab/actions/workflows/conformance.yml/badge.svg"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.1.0--alpha.1-orange">
  <a href="https://github.com/x402-foundation/x402/tree/e95b06661e1a2a8a9a21fce34cc28b9934834650/specs"><img alt="Spec" src="https://img.shields.io/badge/x402%20spec-V2%20%40%20e95b066-blue"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-green"></a>
</p>

<p align="center">
  <img src="docs/images/cli-run.svg" alt="The suite running all 18 server tests against the official x402 Go server" width="900">
</p>

x402 lets AI agents and apps pay for API access with stablecoins over HTTP 402. Teams are building it in many languages, and each one tests its own happy path. This suite checks the cases where money is at stake: underpayment, replayed payments, expired signatures, payments to the wrong wallet, and failed settlement. These are the cases where someone loses funds or gets paid data for free.

> **Status: alpha (`v0.1.0-alpha.1`).** 27 of 30 planned tests are written: all 16 P0 and all 11 P1. Only the 3 optional P2 tests remain. Feedback is welcome, especially where you think a test is wrong.

## Results

Every test runs in CI against the official x402 implementations, built from the pinned spec commit and run on a local chain with real token transfers.

<!-- results:start -->

| Implementation                                    | Role        | Result           | Warnings                  |
| ------------------------------------------------- | ----------- | ---------------- | ------------------------- |
| Official TypeScript server (`@x402/hono` 2.32.0)  | Server      | ✅ 18 of 18 pass | ⚠️ SRV-04, SRV-05, SRV-17 |
| Official Python server (FastAPI)                  | Server      | ✅ 18 of 18 pass | ⚠️ SRV-04, SRV-05, SRV-17 |
| Official Go server (Gin)                          | Server      | ✅ 18 of 18 pass | ⚠️ SRV-04, SRV-17         |
| Facilitator on `@x402/core` 2.32.0                | Facilitator | ✅ 7 of 7 pass   | ⚠️ FAC-03                 |
| Official TypeScript client (`@x402/fetch` 2.32.0) | Client      | ✅ 2 of 2 pass   |                           |

<!-- results:end -->

⚠️ marks a should-level warning: the implementation passed, but did something the spec recommends against. The common one is sending 402 instead of 400 for a malformed payment. The full grid, with every test and every warning, is in **[docs/RESULTS.md](docs/RESULTS.md)**.

## Quick start

Requires Node.js 20 or later.

```bash
git clone https://github.com/adichaudhary/x402-conformance-lab && cd x402-conformance-lab
npm install
```

**Check a live server without spending anything.** Copy [`configs/implementations/example-production-server.json`](configs/implementations/example-production-server.json) and set `url`, `resource.path`, and `paidContentMarker` (a string that only appears in the paid response). Then run:

```bash
npm run cli -- run --config my-server.json
```

With no wallet and no local chain, only SRV-01, SRV-02, and SRV-04 run. They send unpaid and malformed requests, and never sign or move money.

**Run everything on a local chain.** Paid tests need [Foundry](https://book.getfoundry.sh/getting-started/installation) for Anvil:

```bash
npm run stack:local   # two Anvil chains, test USDC, facilitators, the official server, then every test
```

See [docs/LOCAL_CHAIN.md](docs/LOCAL_CHAIN.md) for what it starts and how to run the pieces by hand.

**Exit codes:** 0 when nothing fails, 1 when at least one non-advisory test fails, 2 for setup problems or ERROR results. Every run also writes a JSON report that matches [`schemas/report.schema.json`](schemas/report.schema.json).

## What it tests

| Role            | The suite acts as                       | Example checks                                                 |
| --------------- | --------------------------------------- | -------------------------------------------------------------- |
| Resource server | A paying client plus a mock facilitator | Rejects underpayment, replays, wrong recipient, bad signatures |
| Facilitator     | A resource server sending payments      | Settles the exact amount, rejects double settlement            |
| Client          | A mock resource server                  | Pays the right amount to the right wallet with a fresh payment |

Each test links to the spec lines it checks and has a severity from Critical to Low. The full list is in [docs/RFC.md](docs/RFC.md).

| Result    | Meaning                                                  |
| --------- | -------------------------------------------------------- |
| **PASS**  | The implementation behaved correctly                     |
| **FAIL**  | It broke the spec                                        |
| **SKIP**  | It doesn't support a feature the test needs              |
| **ERROR** | Our setup failed, so the result doesn't count against it |

Tests where the spec is ambiguous are **advisory**. They still run, but a failure doesn't count. [docs/SPEC_AUDIT.md](docs/SPEC_AUDIT.md) lists which ones and why.

## Testing your own implementation

Copy a config from [`configs/implementations/`](configs/implementations/), point it at your implementation, and list your `features`. The config is checked against [`schemas/implementation-config.schema.json`](schemas/implementation-config.schema.json).

- **Wallet keys** are read from the environment variables named in `wallet.privateKeyEnv` (and `wallet.otherPrivateKeyEnv` for wrong-signer tests). They are never stored in the config.
- **Facilitator tests** also need a `facilitator.paymentRequirements` fixture, so the runner can build signed `/verify` and `/settle` requests.
- **Paid tests** build real EIP-3009 payments and check ERC-20 balance changes on chain, so the implementation and the local Anvil chain must both be running.

We're looking for design partners. If you maintain an x402 library, gateway, or facilitator, open an issue or reach out. You'll see your results privately before anything is published, and you'll get credit in the grid.

## How it works

- **Test catalog:** one JSON file per test in [`tests/catalog/`](tests/catalog/), checked against [`schemas/test-definition.schema.json`](schemas/test-definition.schema.json). Writing a test needs no TypeScript. See [docs/TEST_FORMAT.md](docs/TEST_FORMAT.md).
- **CLI runner:** reads your config and runs the tests that apply.
- **Mock server and mock facilitator:** inject faults on purpose, like rejected payments, failed settlement, and timeouts.
- **Local chain:** Anvil with a test USDC, so runs are fast, free, and repeatable.
- **Spec pin:** every test targets x402 V2 at [`e95b066`](https://github.com/x402-foundation/x402/tree/e95b06661e1a2a8a9a21fce34cc28b9934834650/specs). [docs/SPEC_VERSION.md](docs/SPEC_VERSION.md) covers how the pin gets bumped.

<details>
<summary>Repository layout</summary>

```
src/cli                  CLI entry point
src/runner               Loads the catalog, runs tests, checks results
src/mocks/server         Mock resource server (for testing clients)
src/mocks/facilitator    Mock facilitator (for testing servers): passes through, or injects faults
src/facilitator          Verifying facilitator for the local chain
src/report               Terminal, JSON, and grid reports
implementations/         The official TypeScript, Python, and Go servers and client, set up for the local chain
tests/catalog/           Test definitions, one JSON file per test
tests/unit/              Unit tests for the suite itself (vitest)
configs/implementations  One config per implementation under test
schemas/                 JSON Schemas for tests, results, reports, configs, and x402 types
docs/                    RFC, results, spec pin, spec audit, test format guide
```

</details>

## Contributing

New tests and fixes to existing ones are the most useful contributions. See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
npm run check   # lint, format, typecheck, unit tests, catalog validation (what CI runs)
```

## Team

Built by Boiler Blockchain at Purdue University.

- Adi Chaudhary, Product Manager
- Chinmay Kamjith, Blockchain Infrastructure Engineer
- Jay Kohut, Test Engineer
- Krish Gupta, Integration Engineer
- Pardhu Konakandla, Test Framework Engineer

## License

Apache-2.0. See [LICENSE](LICENSE).
