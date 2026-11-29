// Starts the official @x402/hono server on the local chain. Run: npm run impl:hono
//
// Env (npm run chain:setup writes the first two to .env.local):
//   X402_LOCAL_TOKEN   TestUSDC address (default: first deploy on a fresh Anvil)
//   X402_LOCAL_PAY_TO  where payments go (default: Anvil account 2)
//   FACILITATOR_URL    default http://localhost:4023, the suite's mock facilitator,
//                      which passes unscripted calls through to the verifying one at :4022
//   PORT               default 4021
import { serve } from "@hono/node-server";
import { createOfficialHonoApp } from "./app.js";

const facilitatorUrl = process.env.FACILITATOR_URL ?? "http://localhost:4023";
const app = createOfficialHonoApp({
  facilitatorUrl,
  token: process.env.X402_LOCAL_TOKEN,
  payTo: process.env.X402_LOCAL_PAY_TO,
});

serve({ fetch: app.fetch, port: Number(process.env.PORT ?? "4021") }, (info) => {
  console.log(
    `Official @x402/hono server on http://localhost:${info.port}/weather (facilitator ${facilitatorUrl})`,
  );
});
