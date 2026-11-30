// Verifying facilitator for the local Anvil chain. Run: npm run facilitator
// With X402_LOCAL_ALT_RPC_URL set it also settles on a second Anvil (eip155:31338 by default),
// so SRV-09 can catch a server that forwards a payment for a chain it never offered.
import { serve } from "@hono/node-server";
import { x402Facilitator } from "@x402/core/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { Hono } from "hono";
import { createWalletClient, defineChain, http, publicActions, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";

// Anvil account 3 settles payments and pays the gas. Public test key, local use only.
const account = privateKeyToAccount("0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6");

function schemeFor(chain: Chain, rpcUrl?: string): ExactEvmScheme {
  const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) }).extend(publicActions);
  return new ExactEvmScheme(toFacilitatorEvmSigner({ ...wallet, address: account.address } as never));
}

// The official x402 rules for "exact" payments, used for our chain.
const facilitator = new x402Facilitator().register("eip155:31337", schemeFor(foundry));

const altRpc = process.env.X402_LOCAL_ALT_RPC_URL;
if (altRpc) {
  const network = process.env.X402_LOCAL_ALT_NETWORK ?? "eip155:31338";
  const id = Number(network.split(":")[1]);
  const chain = defineChain({
    ...foundry,
    id,
    name: `Anvil ${id}`,
    rpcUrls: { default: { http: [altRpc] } },
  });
  facilitator.register(network as `${string}:${string}`, schemeFor(chain, altRpc));
  console.log(`Also settling on ${network} at ${altRpc}`);
}

const app = new Hono();
app.get("/supported", (c) => c.json(facilitator.getSupported()));
app.post("/verify", async (c) => {
  const { paymentPayload, paymentRequirements } = await c.req.json();
  return c.json(await facilitator.verify(paymentPayload, paymentRequirements));
});
app.post("/settle", async (c) => {
  const { paymentPayload, paymentRequirements } = await c.req.json();
  return c.json(await facilitator.settle(paymentPayload, paymentRequirements));
});

serve({ fetch: app.fetch, port: 4022 });
console.log("Facilitator listening on http://localhost:4022");
