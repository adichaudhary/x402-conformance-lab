// The official x402 TypeScript client (@x402/fetch), set up like the upstream
// examples/typescript/clients/fetch example. The suite runs it once per client
// test step with X402_RESOURCE_URL pointing at its own resource server.
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const key = process.env.X402_TEST_PRIVATE_KEY as `0x${string}` | undefined;
const url = process.env.X402_RESOURCE_URL;
if (!key || !url) {
  console.error("X402_TEST_PRIVATE_KEY and X402_RESOURCE_URL are required");
  process.exit(2);
}

const client = new x402Client();
// By default the client only pays tokens it knows (real USDC and friends).
// Allow the local TestUSDC, capped at 1 USDC per payment.
client.setSpendControls({
  allowedAssets: [
    {
      network: "eip155:31337",
      asset: process.env.X402_LOCAL_TOKEN ?? "0x5FbDB2315678afecb367f032d93F642f64180aa3",
      maxAmountPerPayment: "1000000",
    },
  ],
});
client.register("eip155:*", new ExactEvmScheme(privateKeyToAccount(key)));

const response = await wrapFetchWithPayment(fetch, client)(url, { method: "GET" });
console.log(response.status);
console.log(await response.text());
process.exit(response.ok ? 0 : 1);
