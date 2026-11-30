#!/usr/bin/env bash
# Deploys TestUSDC (and a second copy for SRV-09) to a running Anvil, gives the payer 1000 of each,
# and writes .env.local.
# Usage: start `anvil` in another terminal, then: npm run chain:setup
# With ALT_RPC set (for example a second `anvil --port 8546 --chain-id 31338`), it also deploys
# TestUSDC there, at the same address, and funds the payer, for SRV-09's wrong-network step.
set -euo pipefail

RPC=http://127.0.0.1:8545
ALT_RPC=${ALT_RPC:-}

# Anvil's default accounts. These keys are public: local use only.
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80    # account 0
PAYER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d       # account 1
FACILITATOR_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6 # account 3
PAYER=$(cast wallet address --private-key "$PAYER_KEY")
PAY_TO=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC # account 2 (only receives, so no key needed)
FACILITATOR=$(cast wallet address --private-key "$FACILITATOR_KEY")

# 1. Deploy the token (forge compiles it first if needed).
TOKEN=$(forge create contracts/src/TestUSDC.sol:TestUSDC \
  --rpc-url "$RPC" --private-key "$DEPLOYER_KEY" --broadcast | awk '/Deployed to:/ {print $3}')
if [ -z "$TOKEN" ]; then echo "Deploy failed. Is anvil running?" >&2; exit 1; fi

# 2. Fund the payer: 1000 USDC = 1000000000 atomic units (6 decimals).
cast send "$TOKEN" "mint(address,uint256)" "$PAYER" 1000000000 \
  --rpc-url "$RPC" --private-key "$DEPLOYER_KEY" > /dev/null

# 3. A second token with the same name and version, also held by the payer. SRV-09 pays in it,
#    so a server that skips its own asset check is caught even though the facilitator would approve.
ALT_TOKEN=$(forge create contracts/src/TestUSDC.sol:TestUSDC   --rpc-url "$RPC" --private-key "$DEPLOYER_KEY" --broadcast | awk '/Deployed to:/ {print $3}')
if [ -z "$ALT_TOKEN" ]; then echo "Second token deploy failed." >&2; exit 1; fi
cast send "$ALT_TOKEN" "mint(address,uint256)" "$PAYER" 1000000000   --rpc-url "$RPC" --private-key "$DEPLOYER_KEY" > /dev/null

# 4. Optionally, the same token on a second chain. A fresh deployer nonce gives the same address.
if [ -n "$ALT_RPC" ]; then
  ALT_CHAIN_TOKEN=$(forge create contracts/src/TestUSDC.sol:TestUSDC     --rpc-url "$ALT_RPC" --private-key "$DEPLOYER_KEY" --broadcast | awk '/Deployed to:/ {print $3}')
  if [ "$ALT_CHAIN_TOKEN" != "$TOKEN" ]; then
    echo "TestUSDC on the second chain landed at '$ALT_CHAIN_TOKEN', not $TOKEN. Start it fresh." >&2
    exit 1
  fi
  cast send "$TOKEN" "mint(address,uint256)" "$PAYER" 1000000000     --rpc-url "$ALT_RPC" --private-key "$DEPLOYER_KEY" > /dev/null
  ALT_NETWORK="eip155:$(cast chain-id --rpc-url "$ALT_RPC")"
fi

# 5. Save everything for the facilitator and tests.
cat > .env.local <<ENV
X402_LOCAL_RPC_URL=$RPC
X402_LOCAL_NETWORK=eip155:31337
X402_LOCAL_TOKEN=$TOKEN
X402_LOCAL_ALT_TOKEN=$ALT_TOKEN
X402_LOCAL_PAYER=$PAYER
X402_LOCAL_PAY_TO=$PAY_TO
X402_LOCAL_FACILITATOR=$FACILITATOR
X402_TEST_PRIVATE_KEY=$PAYER_KEY
X402_FACILITATOR_PRIVATE_KEY=$FACILITATOR_KEY
ENV
if [ -n "$ALT_RPC" ]; then
  {
    echo "X402_LOCAL_ALT_RPC_URL=$ALT_RPC"
    echo "X402_LOCAL_ALT_NETWORK=$ALT_NETWORK"
  } >> .env.local
  echo "Second chain: $ALT_NETWORK at $ALT_RPC, same token, payer funded"
fi

echo "Token:  $TOKEN"
echo "Second token: $ALT_TOKEN"
echo "Payer:  $PAYER ($(cast call "$TOKEN" "balanceOf(address)(uint256)" "$PAYER" --rpc-url "$RPC") atomic units)"
echo "Wrote .env.local"