#!/usr/bin/env bash
# Runs the whole suite on the local chain:
#   anvil (:8545) and a second anvil (:8546, chain 31338) -> TestUSDC on both (setup-local.sh)
#   -> verifying facilitator (:4022, settles on both chains)
#   -> mock facilitator (:4023, passes through to :4022 unless a test scripts it)
#   -> official @x402/hono server (:4021, pointed at the mock)
# then the suite against the server, the facilitator, and the official client.
#
# Needs Foundry (anvil, forge, cast) and npm ci. Usage: npm run stack:local [-- <report-dir>]
# Implementation FAILs are results, not errors: this script only fails when our
# setup is broken (a service didn't start, a report is missing, or a test ERRORed).
set -euo pipefail

OUT=${1:-reports/local-stack}
LOGS=${LOGS:-logs}
mkdir -p "$OUT" "$LOGS"

pids=()
cleanup() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup EXIT

wait_for() {
  local url=$1 name=$2
  for _ in $(seq 1 90); do
    if curl -s -o /dev/null "$url"; then return 0; fi
    sleep 1
  done
  echo "::error::$name did not start ($url)"
  tail -n 50 "$LOGS"/*.log || true
  exit 1
}

anvil --silent > "$LOGS/anvil.log" 2>&1 &
pids+=($!)
anvil --silent --port 8546 --chain-id 31338 > "$LOGS/anvil-31338.log" 2>&1 &
pids+=($!)
for _ in $(seq 1 30); do cast block-number > /dev/null 2>&1 && break; sleep 1; done
for _ in $(seq 1 30); do cast block-number --rpc-url http://127.0.0.1:8546 > /dev/null 2>&1 && break; sleep 1; done

ALT_RPC=http://127.0.0.1:8546 bash scripts/setup-local.sh
set -a
# shellcheck disable=SC1091
. ./.env.local
set +a
# The server config hard-codes where the second token lands on a fresh Anvil. Fail loudly if it moved.
if ! grep -qi "\"alternateAsset\": \"$X402_LOCAL_ALT_TOKEN\"" configs/implementations/official-typescript-hono-local.json; then
  echo "Second token deployed to $X402_LOCAL_ALT_TOKEN, but official-typescript-hono-local.json names another alternateAsset." >&2
  exit 1
fi
if ! grep -q "\"network\": \"$X402_LOCAL_ALT_NETWORK\", \"rpcUrl\": \"$X402_LOCAL_ALT_RPC_URL\"" configs/implementations/official-typescript-hono-local.json; then
  echo "Second chain is $X402_LOCAL_ALT_NETWORK at $X402_LOCAL_ALT_RPC_URL, but official-typescript-hono-local.json names another alternateNetwork." >&2
  exit 1
fi
# Anvil account 4, the "wrong signer" for SRV-10. Public test key, local use only.
export X402_TEST_OTHER_PRIVATE_KEY=0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a

npx tsx src/facilitator/main.ts > "$LOGS/facilitator.log" 2>&1 &
pids+=($!)
wait_for http://localhost:4022/supported "verifying facilitator"

npx tsx src/mocks/facilitator/main.ts --port 4023 --upstream http://localhost:4022 > "$LOGS/mock-facilitator.log" 2>&1 &
pids+=($!)
wait_for http://localhost:4023/health "mock facilitator"

FACILITATOR_URL=http://localhost:4023 npx tsx implementations/official-typescript-hono/server.ts > "$LOGS/official-hono.log" 2>&1 &
pids+=($!)
wait_for http://localhost:4021/health "official @x402/hono server"

for cfg in official-typescript-hono-local local-facilitator official-typescript-fetch-client; do
  echo "::group::$cfg"
  npx tsx src/cli/index.ts run --config "configs/implementations/$cfg.json" --out "$OUT/$cfg.json" || true
  echo "::endgroup::"
done

node --input-type=module - "$OUT" <<'JS'
import { readFileSync } from "node:fs";
const dir = process.argv[2];
let broken = false;
for (const name of ["official-typescript-hono-local", "local-facilitator", "official-typescript-fetch-client"]) {
  let report;
  try {
    report = JSON.parse(readFileSync(`${dir}/${name}.json`, "utf8"));
  } catch {
    console.log(`::error::no report for ${name}`);
    broken = true;
    continue;
  }
  const s = report.summary;
  console.log(`${name}: ${s.pass} pass, ${s.fail} fail, ${s.advisoryFail} advisory fail, ${s.skip} skip, ${s.error} error`);
  for (const r of report.results) {
    if (r.status === "ERROR") {
      console.log(`::error::${name} ${r.testId} ERROR: ${r.error?.message}`);
      broken = true;
    }
  }
}
process.exit(broken ? 1 : 0);
JS
