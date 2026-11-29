// Starts the mock facilitator: npm run mock:facilitator [-- --port 4023 --upstream http://localhost:4022]
import { serve } from "@hono/node-server";
import { parseArgs } from "node:util";
import { createMockFacilitator } from "./app.js";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: process.env.PORT ?? "4023" },
    upstream: { type: "string", default: process.env.X402_UPSTREAM_FACILITATOR_URL },
  },
});

const { app } = createMockFacilitator({ upstream: values.upstream });

serve({ fetch: app.fetch, port: Number(values.port) }, (info) => {
  console.log(`Mock facilitator listening on http://localhost:${info.port}`);
  console.log(
    values.upstream ? `Unscripted requests go to ${values.upstream}` : "No upstream: canned approvals",
  );
});
