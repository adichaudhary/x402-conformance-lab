// The official x402 TypeScript server (@x402/hono middleware), set up like the
// upstream examples/typescript/servers/hono example, but on the local Anvil
// chain with TestUSDC so paid tests can run.
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/hono";
import { Hono } from "hono";

export const OFFICIAL_HONO_PAID_MARKER = '"weather":"sunny"';

export interface OfficialHonoOptions {
  /** TestUSDC address. Default: the first deploy on a fresh Anvil. */
  token?: string;
  /** Where payments go. Default: Anvil account 2. */
  payTo?: string;
  /** Facilitator base URL. */
  facilitatorUrl: string;
  network?: `${string}:${string}`;
}

export function createOfficialHonoApp(options: OfficialHonoOptions) {
  const network = options.network ?? "eip155:31337";
  const token = options.token ?? "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const payTo = options.payTo ?? "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
  const app = new Hono();
  app.get("/health", (c) => c.json({ ok: true }));
  app.use(
    paymentMiddleware(
      {
        "GET /weather": {
          accepts: [
            {
              scheme: "exact",
              price: { amount: "10000", asset: token, extra: { name: "USDC", version: "2" } },
              network,
              payTo,
            },
          ],
          description: "Weather data",
          mimeType: "application/json",
        },
      },
      new x402ResourceServer(new HTTPFacilitatorClient({ url: options.facilitatorUrl })).register(
        network,
        new ExactEvmScheme(),
      ),
    ),
  );
  app.get("/weather", (c) => c.json({ report: { weather: "sunny", temperature: 70 } }));
  return app;
}
