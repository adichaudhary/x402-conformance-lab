import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { spawn } from "node:child_process";
import { getAddress, recoverTypedDataAddress, type Hex } from "viem";
import type { StepResponse } from "./assertions.js";
import type { ImplementationConfig } from "./config.js";
import { decodeBase64Json } from "./expect.js";
import { chainIdOf, EIP3009_TYPES } from "./payment.js";
import { SetupError } from "./setup-error.js";
import type { Step } from "./types.js";

/**
 * Testing a client (RFC section 4): the suite plays the resource server. For
 * each step it serves a 402 with the step's offer, runs the client command
 * pointed at it, and records the payment the client sends back. Nothing is
 * settled, so no chain is needed. The paid retry gets 200 with the marker.
 */

export const CLIENT_PAID_CONTENT_MARKER = "x402-conformance-client-paid-content";

/** One exact EIP-3009 offer. The asset is where setup-local.sh deploys TestUSDC. */
export const DEFAULT_CLIENT_OFFER = {
  scheme: "exact",
  network: "eip155:31337",
  amount: "10000",
  asset: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  payTo: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  maxTimeoutSeconds: 60,
  extra: { name: "USDC", version: "2" },
} as const;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface Captured {
  headers: Record<string, string>;
  /** Unix seconds when the paid request arrived. */
  at: number;
}

function startHarness(
  port: number,
  path: string,
  paymentRequired: Record<string, unknown>,
  captured: Captured[],
): Promise<ServerType> {
  const app = new Hono();
  app.all(path, (c) => {
    const header = c.req.header("PAYMENT-SIGNATURE");
    if (header === undefined) {
      return c.json(paymentRequired, 402, { "PAYMENT-REQUIRED": encode(paymentRequired) });
    }
    captured.push({
      headers: Object.fromEntries(Object.entries(c.req.header()).map(([k, v]) => [k.toLowerCase(), v])),
      at: Math.floor(Date.now() / 1000),
    });
    const accepted = paymentRequired.accepts as Record<string, unknown>[];
    return c.json({ data: CLIENT_PAID_CONTENT_MARKER }, 200, {
      "PAYMENT-RESPONSE": encode({
        success: true,
        transaction: `0x${"00".repeat(31)}01`,
        network: accepted[0]?.network ?? DEFAULT_CLIENT_OFFER.network,
      }),
    });
  });
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port }, () => resolve(server));
    server.once("error", reject);
  });
}

function runCommand(
  command: string[],
  env: Record<string, string>,
  timeoutMs: number,
  stepId: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const [program, ...args] = command;
  const bin = program === "node" ? process.execPath : program!;
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(new SetupError(`could not start client command ${bin}: ${err.message}`, stepId));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export async function runClientStep(step: Step, config: ImplementationConfig): Promise<StepResponse> {
  if (!config.client) throw new SetupError("client tests need config.client.command", step.id);
  const base = new URL(config.url);
  const port = Number(base.port || (base.protocol === "https:" ? 443 : 80));
  const path = step.path ?? config.resource?.path ?? "/paid";
  const accepts = step.serve?.accepts ?? [DEFAULT_CLIENT_OFFER];
  // Filled in once we know the port we got (config.url may say port 0).
  const paymentRequired: Record<string, unknown> = {
    x402Version: 2,
    error: "PAYMENT-SIGNATURE header is required",
    resource: { url: "", description: "x402 conformance client probe", mimeType: "application/json" },
    accepts,
    ...(step.serve?.extensions ? { extensions: step.serve.extensions } : {}),
  };

  const captured: Captured[] = [];
  let server: ServerType;
  try {
    server = await startHarness(port, path, paymentRequired, captured);
  } catch (err) {
    throw new SetupError(`could not listen on ${config.url}: ${(err as Error).message}`, step.id);
  }
  const address = server.address();
  const actual = new URL(base);
  if (address && typeof address === "object") actual.port = String(address.port);
  const resourceUrl = new URL(path, actual).toString();
  (paymentRequired.resource as Record<string, unknown>).url = resourceUrl;
  let run: { code: number; stdout: string; stderr: string };
  try {
    run = await runCommand(
      config.client.command,
      { X402_RESOURCE_URL: resourceUrl },
      config.client.timeoutMs ?? 30_000,
      step.id,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const headers = captured[0]?.headers ?? {};
  const response: StepResponse = { status: run.code, headers, body: run.stdout };
  const decoded = headers["payment-signature"] ? decodeBase64Json(headers["payment-signature"]) : undefined;
  if (decoded?.ok && isRecord(decoded.value)) {
    const payload = decoded.value;
    const accepted = isRecord(payload.accepted) ? payload.accepted : {};
    const inner = isRecord(payload.payload) ? payload.payload : {};
    const auth = isRecord(inner.authorization) ? inner.authorization : {};
    response.payment = {
      payer: String(auth.from ?? ""),
      network: String(accepted.network ?? ""),
      amount: String(auth.value ?? ""),
      nonce: String(auth.nonce ?? ""),
      sentAt: String(captured[0]!.at),
    };
    // The offer the client says it accepted, so assertions can compare against what we offered.
    const offered = accepts.find(
      (o) => o.network === accepted.network && o.scheme === accepted.scheme && o.asset === accepted.asset,
    );
    response.requirement = (offered ?? accepts[0]) as Record<string, unknown>;
    response.payment.signer = await recoverSigner(response.requirement, auth, inner.signature);
  } else {
    response.requirement = accepts[0] as Record<string, unknown>;
  }
  return response;
}

/**
 * Who signed the authorization, checked against the EIP-712 domain of the offer
 * we made (not the one the client claims), so a wrong domain, chain or token
 * recovers to some other address.
 */
async function recoverSigner(
  offer: Record<string, unknown>,
  auth: Record<string, unknown>,
  signature: unknown,
): Promise<string> {
  const extra = (offer.extra ?? {}) as { name?: unknown; version?: unknown };
  if (typeof signature !== "string") return "(no signature)";
  if (typeof extra.name !== "string" || typeof extra.version !== "string") {
    return "(the offer has no EIP-712 name and version)";
  }
  try {
    return await recoverTypedDataAddress({
      domain: {
        name: extra.name,
        version: extra.version,
        chainId: chainIdOf(String(offer.network)),
        verifyingContract: getAddress(String(offer.asset)),
      },
      types: EIP3009_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: getAddress(String(auth.from)),
        to: getAddress(String(auth.to)),
        value: BigInt(String(auth.value)),
        validAfter: BigInt(String(auth.validAfter)),
        validBefore: BigInt(String(auth.validBefore)),
        nonce: auth.nonce as Hex,
      },
      signature: signature as Hex,
    });
  } catch {
    return "(the signature does not recover)";
  }
}
