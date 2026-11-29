import { Hono, type Context } from "hono";
import type { MockFacilitatorScript, MockResponse } from "../../runner/types.js";

/**
 * A scriptable x402 facilitator for testing resource servers (RFC section 4).
 *
 * Point the server under test at it. By default every request passes through
 * to `upstream` (a real, verifying facilitator), or, without one, gets a
 * canned approval. A test can script /verify, /settle, or /supported to
 * return a chosen response, hang, or drop the connection, so we can check
 * how the server handles a facilitator that rejects, fails, or is down.
 *
 * Control API, used by the runner:
 *   PUT    /__mock/script    body: MockFacilitatorScript
 *   DELETE /__mock/script    back to pass-through
 *   GET    /__mock/requests  what the server sent us since the last reset
 *
 * It holds no settlement logic of its own (RFC section 10: no real facilitator).
 */

export type FacilitatorEndpoint = "verify" | "settle" | "supported";

export interface RecordedFacilitatorRequest {
  endpoint: FacilitatorEndpoint;
  body: unknown;
}

export interface MockFacilitatorOptions {
  /** Base URL of a real facilitator to forward unscripted requests to. */
  upstream?: string;
  /** Network used in canned responses when there is no upstream. */
  network?: string;
}

const DEFAULT_NETWORK = "eip155:31337";
const DEFAULT_TIMEOUT_HOLD_MS = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface NodeBindings {
  incoming?: { socket?: { destroy(): void } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Payer from a /verify or /settle body, if it is an exact EVM payload. */
function payerOf(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.paymentPayload)) return undefined;
  const payload = body.paymentPayload.payload;
  if (!isRecord(payload) || !isRecord(payload.authorization)) return undefined;
  const from = payload.authorization.from;
  return typeof from === "string" ? from : undefined;
}

function networkOf(body: unknown, fallback: string): string {
  if (isRecord(body) && isRecord(body.paymentRequirements)) {
    const network = body.paymentRequirements.network;
    if (typeof network === "string") return network;
  }
  return fallback;
}

export function createMockFacilitator(options: MockFacilitatorOptions = {}) {
  const network = options.network ?? DEFAULT_NETWORK;
  let script: MockFacilitatorScript = {};
  const requests: RecordedFacilitatorRequest[] = [];
  const app = new Hono<{ Bindings: NodeBindings }>();

  const dropConnection = (c: Context<{ Bindings: NodeBindings }>): Response => {
    const socket = c.env?.incoming?.socket;
    if (socket) {
      socket.destroy();
      return new Response(null, { status: 499 });
    }
    // Not running under @hono/node-server, so there is no socket to drop.
    throw new Error("mock facilitator: connection dropped");
  };

  const scripted = async (
    c: Context<{ Bindings: NodeBindings }>,
    response: MockResponse,
  ): Promise<Response> => {
    const behavior = response.behavior ?? "respond";
    if (behavior === "connection-refused") {
      if (response.delayMs) await sleep(response.delayMs);
      return dropConnection(c);
    }
    if (behavior === "timeout") {
      await sleep(response.delayMs ?? DEFAULT_TIMEOUT_HOLD_MS);
      return dropConnection(c);
    }
    if (response.delayMs) await sleep(response.delayMs);
    return c.json((response.body ?? {}) as object, (response.status ?? 200) as 200);
  };

  const canned = (endpoint: FacilitatorEndpoint, body: unknown): unknown => {
    const payer = payerOf(body);
    switch (endpoint) {
      case "supported":
        return {
          kinds: [{ x402Version: 2, scheme: "exact", network }],
          extensions: [],
          signers: {},
        };
      case "verify":
        return { isValid: true, ...(payer ? { payer } : {}) };
      case "settle":
        return {
          success: true,
          transaction: `0x${"00".repeat(31)}01`,
          network: networkOf(body, network),
          ...(payer ? { payer } : {}),
        };
    }
  };

  const forward = async (endpoint: FacilitatorEndpoint, method: string, raw: string | undefined) => {
    const url = new URL(
      endpoint,
      options.upstream!.endsWith("/") ? options.upstream : `${options.upstream}/`,
    );
    const upstream = await fetch(url, {
      method,
      headers: raw === undefined ? {} : { "Content-Type": "application/json" },
      body: raw,
    });
    return new Response(await upstream.text(), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  };

  const handle = (endpoint: FacilitatorEndpoint) => async (c: Context<{ Bindings: NodeBindings }>) => {
    const raw = c.req.method === "GET" ? undefined : await c.req.text();
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    requests.push({ endpoint, body });
    const response = script[endpoint];
    if (response) return scripted(c, response);
    if (options.upstream) return forward(endpoint, c.req.method, raw);
    return c.json(canned(endpoint, body) as object);
  };

  app.get("/supported", handle("supported"));
  app.post("/verify", handle("verify"));
  app.post("/settle", handle("settle"));

  app.put("/__mock/script", async (c) => {
    const next: unknown = await c.req.json();
    if (!isRecord(next)) return c.json({ error: "script must be an object" }, 400);
    script = next as MockFacilitatorScript;
    requests.length = 0;
    return c.json({ ok: true });
  });
  app.delete("/__mock/script", (c) => {
    script = {};
    requests.length = 0;
    return c.json({ ok: true });
  });
  app.get("/__mock/requests", (c) => c.json(requests));
  app.get("/health", (c) => c.json({ ok: true }));

  return {
    app,
    setScript(next: MockFacilitatorScript) {
      script = next;
      requests.length = 0;
    },
    reset() {
      script = {};
      requests.length = 0;
    },
    requests,
  };
}
