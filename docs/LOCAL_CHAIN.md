# Running the suite on the local chain

Paid tests (valid payments, underpayment, replay, settlement) need a chain. By default that is Anvil with a USDC-compatible test token (`contracts/src/TestUSDC.sol`).

## One command

Needs [Foundry](https://book.getfoundry.sh/getting-started/installation) (`anvil`, `forge`, `cast`) and `npm ci`.

```bash
npm run stack:local
```

This is what the `End to end (local chain)` CI job runs. It starts:

| Port | What                                                                                                           |
| ---- | -------------------------------------------------------------------------------------------------------------- |
| 8545 | Anvil, with TestUSDC deployed by `scripts/setup-local.sh` and the payer funded with 1000 USDC                  |
| 8546 | A second Anvil (chain 31338) with TestUSDC at the same address. SRV-09 pays on it to test the network check    |
| 4022 | The verifying facilitator (`src/facilitator`, built on the official `@x402/core` and `@x402/evm`), both chains |
| 4023 | The mock facilitator (`src/mocks/facilitator`). It passes through to 4022 unless a test scripts a fault        |
| 4021 | The official `@x402/hono` server (`implementations/official-typescript-hono`), pointed at the mock facilitator |

Then it runs the suite three times and writes reports to `reports/local-stack/`:

- `official-typescript-hono-local`: every server test
- `local-facilitator`: every facilitator test, against port 4022
- `official-typescript-fetch-client`: every client test. The suite serves the 402 itself, so no chain is involved.

With `WITH_PYTHON=1` and `WITH_GO=1` it also starts the official Python FastAPI server (port 4031, `implementations/official-python-fastapi`) and Go Gin server (port 4041, `implementations/official-go-gin`), both pointed at the mock facilitator, and runs every server test against them too (`official-python-fastapi-local`, `official-go-gin-local`). Both build the official SDK from `x402-foundation/x402` checked out in `upstream/` at the pinned commit. The `End to end (local chain, Python and Go servers)` CI job does this.

Implementation failures are results. The script only fails when our own setup breaks: a service doesn't start, a report is missing, or a test is ERROR.

## By hand

```bash
anvil                                   # terminal 1
npm run chain:setup                     # deploys TestUSDC, writes .env.local
set -a; . ./.env.local; set +a          # in every terminal below
npm run facilitator                     # terminal 2, :4022
npm run mock:facilitator -- --upstream http://localhost:4022   # terminal 3, :4023
npm run impl:hono                       # terminal 4, :4021
export X402_TEST_OTHER_PRIVATE_KEY=0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a
npm run cli -- run --config configs/implementations/official-typescript-hono-local.json
```

All keys here are Anvil's public default accounts. Never use them anywhere else.

| Anvil account | Role                                       |
| ------------- | ------------------------------------------ |
| 0             | Deploys TestUSDC                           |
| 1             | Payer (`X402_TEST_PRIVATE_KEY`)            |
| 2             | `payTo`                                    |
| 3             | Facilitator, settles and pays gas          |
| 4             | Wrong signer for SRV-10                    |
| 5             | Wrong recipient for SRV-08 (receives only) |

## Testing your own server against the local chain

Point your server's facilitator URL at the mock facilitator (`http://localhost:4023`). Offer an `exact` payment on `eip155:31337` in TestUSDC (`X402_LOCAL_TOKEN`, with `extra: { name: "USDC", version: "2" }`). Then copy `configs/implementations/official-typescript-hono-local.json` and change `url`, `resource`, and `paidContentMarker`. Keep `mockFacilitator.controlUrl` so the runner can inject facilitator faults for SRV-15 to SRV-18.
