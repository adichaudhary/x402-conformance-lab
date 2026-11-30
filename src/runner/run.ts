import { getAddress, type Address } from "viem";
import { SPEC_COMMIT, SUITE_VERSION } from "../version.js";
import { balanceKey, evaluateAssertion, type StepResponse } from "./assertions.js";
import { readErc20Balance } from "./chain.js";
import { runClientStep } from "./client.js";
import { missingFeatures, type ImplementationConfig } from "./config.js";
import { decodeBase64Json } from "./expect.js";
import { createPaymentSignature, signingAccount, type SignedPayment } from "./payment.js";
import { SetupError } from "./setup-error.js";
import type { AssertionResult, MockFacilitatorScript, Step, TestDefinition, TestResult } from "./types.js";

export { SetupError } from "./setup-error.js";

export interface RunnerDeps {
  /**
   * ERC-20 `balanceOf`. rpcUrl is set for the config's alternateNetwork and undefined for the
   * offered chain, which defaults to Anvil at `X402_RPC_URL` or `http://127.0.0.1:8545`.
   */
  balanceOf?: (asset: Address, account: Address, rpcUrl?: string) => Promise<bigint>;
  /** Used for `waitForSettlementMs`. Defaults to a real delay. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Report {
  suiteVersion: string;
  specCommit: string;
  implementation: { name: string; role: ImplementationConfig["role"]; url: string; version?: string };
  startedAt: string;
  finishedAt: string;
  summary: { total: number; pass: number; fail: number; skip: number; error: number; advisoryFail: number };
  results: TestResult[];
}

interface ResolvedDeps {
  balanceOf: (asset: Address, account: Address, rpcUrl?: string) => Promise<bigint>;
  sleep: (ms: number) => Promise<void>;
}

function resolveDeps(deps?: RunnerDeps): ResolvedDeps {
  return {
    balanceOf: deps?.balanceOf ?? readErc20Balance,
    sleep: deps?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

/** A timeout or dropped connection, as opposed to an HTTP response. */
class NoResponse extends Error {}

async function request(
  url: URL,
  method: string,
  headers: Record<string, string>,
  timeoutMs: number,
  stepId: string,
  body?: string,
): Promise<Response> {
  try {
    return await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
    });
  } catch (err) {
    const cause = (err as Error & { cause?: Error }).cause;
    const message = `request to ${url} failed: ${cause?.message ?? (err as Error).message}`;
    throw new NoResponse(message);
  }
}

async function recordResponse(response: Response): Promise<Omit<StepResponse, "payment" | "balances">> {
  let body = "";
  try {
    body = await response.text();
  } catch {
    // The status and headers arrived but the body stalled past our timeout or was cut off.
    // Keep what we got: a 2xx that never finishes still counts as a 2xx.
  }
  return {
    status: response.status,
    headers: Object.fromEntries([...response.headers].map(([k, v]) => [k.toLowerCase(), v])),
    body,
  };
}

async function fetchPaymentRequired(
  url: URL,
  method: string,
  timeoutMs: number,
  stepId: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await request(url, method, { Accept: "application/json" }, timeoutMs, stepId);
  } catch (err) {
    throw new SetupError((err as Error).message, stepId);
  }
  const header = response.headers.get("payment-required");
  await response.text();
  if (!header) {
    throw new SetupError(
      `no PAYMENT-REQUIRED header to build a payment from (status ${response.status})`,
      stepId,
    );
  }
  const decoded = decodeBase64Json(header);
  if (!decoded.ok) throw new SetupError(`PAYMENT-REQUIRED: ${decoded.error}`, stepId);
  return decoded.value;
}

function stepIdOf(def: TestDefinition, step: string | undefined): string {
  return step ?? def.input.steps[def.input.steps.length - 1]!.id;
}

/** One balance to read: key is how assertions find it ("payTo", or "alternate:payTo" on the second chain). */
interface BalanceRead {
  key: string;
  account: Address;
  rpcUrl?: string;
}

/** Balances named by this step's balanceDelta assertions, and the token to read. */
function balanceReads(
  def: TestDefinition,
  config: ImplementationConfig,
  stepId: string,
  payer: Address,
  payTo: string,
  asset: string,
): { reads: BalanceRead[]; asset: Address } {
  const reads = new Map<string, BalanceRead>();
  const assets = new Set<string>();
  for (const a of def.assertions) {
    if (a.target !== "onchain" || a.measure !== "balanceDelta" || stepIdOf(def, a.step) !== stepId) continue;
    // Without a second chain in the config these checks are SKIPped, so there is nothing to read.
    if (a.chain === "alternate" && !config.alternateNetwork) continue;
    if (a.asset) assets.add(a.asset);
    let account: Address;
    if (a.account === "facilitator") {
      if (!config.facilitatorAddress) {
        throw new SetupError("facilitator balance checks need facilitatorAddress in the config", stepId);
      }
      account = getAddress(config.facilitatorAddress);
    } else if (a.account === "payer") account = payer;
    else if (a.account === "payTo") account = getAddress(payTo);
    else account = getAddress(a.account);
    const key = balanceKey(a.account, a.chain);
    reads.set(key, {
      key,
      account,
      ...(a.chain === "alternate" ? { rpcUrl: config.alternateNetwork!.rpcUrl } : {}),
    });
  }
  if (assets.size > 1)
    throw new SetupError("on-chain assertions for this step name different assets", stepId);
  return { reads: [...reads.values()], asset: getAddress([...assets][0] ?? asset) };
}

async function snapshotBalances(
  reads: BalanceRead[],
  asset: Address,
  balanceOf: ResolvedDeps["balanceOf"],
  stepId: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const { key, account, rpcUrl } of reads) {
    try {
      out[key] = (await balanceOf(asset, account, rpcUrl)).toString();
    } catch (err) {
      throw new SetupError(`balance of ${key} (${account}) failed: ${(err as Error).message}`, stepId);
    }
  }
  return out;
}

/**
 * Points the suite's mock facilitator at this step's script, or back to
 * pass-through. Does nothing unless the config names the mock's control URL.
 */
async function scriptMockFacilitator(
  config: ImplementationConfig,
  script: MockFacilitatorScript | undefined,
  stepId?: string,
): Promise<void> {
  const control = config.mockFacilitator?.controlUrl;
  if (!control) return;
  const url = new URL("__mock/script", control.endsWith("/") ? control : `${control}/`);
  try {
    const res = script
      ? await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(script),
          signal: AbortSignal.timeout(5_000),
        })
      : await fetch(url, { method: "DELETE", signal: AbortSignal.timeout(5_000) });
    await res.text();
    if (!res.ok) throw new Error(`status ${res.status}`);
  } catch (err) {
    throw new SetupError(
      `could not script the mock facilitator at ${control}: ${(err as Error).message}`,
      stepId,
    );
  }
}

/** The /verify or /settle body a resource server would send for this payment. */
function nonceOf(signed: SignedPayment): { nonce?: string } {
  try {
    const payload = JSON.parse(Buffer.from(signed.header, "base64").toString("utf8")) as {
      payload?: { authorization?: { nonce?: unknown } };
    };
    const nonce = payload.payload?.authorization?.nonce;
    return typeof nonce === "string" ? { nonce } : {};
  } catch {
    return {};
  }
}

function facilitatorBody(signed: SignedPayment): string {
  const paymentPayload: unknown = JSON.parse(Buffer.from(signed.header, "base64").toString("utf8"));
  return JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: signed.requirement });
}

async function sendStep(
  step: Step,
  def: TestDefinition,
  config: ImplementationConfig,
  sent: Map<string, string>,
  signedPayments: Map<string, SignedPayment>,
  deps: ResolvedDeps,
): Promise<StepResponse> {
  const headers: Record<string, string> = { Accept: "application/json" };
  const path = step.path ?? config.resource?.path ?? "/";
  const url = new URL(path, config.url);
  const method = step.method ?? config.resource?.method ?? "GET";
  const timeoutMs = step.timeoutMs ?? config.requestTimeoutMs ?? 10_000;
  let signed: SignedPayment | undefined;
  let requestBody: string | undefined;
  const p = step.payment;
  switch (p.mode) {
    case "none":
      break;
    case "raw":
      headers["PAYMENT-SIGNATURE"] = p.rawHeader!;
      break;
    case "replay": {
      const prior = sent.get(p.replayOf!);
      if (prior === undefined)
        throw new SetupError(`step "${p.replayOf}" sent no payment to replay`, step.id);
      signed = signedPayments.get(p.replayOf!);
      if (def.role === "facilitator") {
        if (!signed) throw new SetupError(`step "${p.replayOf}" has no signed payment to replay`, step.id);
        requestBody = facilitatorBody(signed);
        headers["Content-Type"] = "application/json";
      } else {
        headers["PAYMENT-SIGNATURE"] = prior;
      }
      break;
    }
    case "valid":
    case "modified": {
      let required: unknown;
      if (def.role === "facilitator") {
        const requirement = config.facilitator?.paymentRequirements;
        if (!requirement) {
          throw new SetupError(
            "facilitator payment tests need config.facilitator.paymentRequirements",
            step.id,
          );
        }
        required = {
          x402Version: 2,
          resource: { url: url.toString() },
          accepts: [requirement],
        };
      } else {
        required = await fetchPaymentRequired(url, method, timeoutMs, step.id);
      }
      try {
        const payer = signingAccount(config.wallet?.privateKeyEnv);
        const needsOther =
          p.signatureVariant === "different-key" ||
          (p.modifications ?? []).some((m) => JSON.stringify(m.value ?? "").includes("${wallet.other}"));
        const other = needsOther ? signingAccount(config.wallet?.otherPrivateKeyEnv) : undefined;
        signed = await createPaymentSignature(required, p, payer, other, {
          asset: config.alternateAsset,
          network: config.alternateNetwork?.network,
        });
      } catch (err) {
        throw new SetupError((err as Error).message, step.id);
      }
      if (def.role === "facilitator") {
        requestBody = facilitatorBody(signed);
        headers["Content-Type"] = "application/json";
      } else {
        headers["PAYMENT-SIGNATURE"] = signed.header;
      }
      break;
    }
  }
  if (signed) {
    sent.set(step.id, signed.header);
    signedPayments.set(step.id, signed);
  } else if (headers["PAYMENT-SIGNATURE"]) sent.set(step.id, headers["PAYMENT-SIGNATURE"]);

  const wantsBalances = def.assertions.some(
    (a) => a.target === "onchain" && a.measure === "balanceDelta" && stepIdOf(def, a.step) === step.id,
  );
  if (wantsBalances && !signed) {
    throw new SetupError("on-chain checks need a signed payment to identify payer and payTo", step.id);
  }
  const reads = signed
    ? balanceReads(def, config, step.id, signed.payer, signed.requirement.payTo, signed.requirement.asset)
    : undefined;
  const before =
    reads && reads.reads.length > 0
      ? await snapshotBalances(reads.reads, reads.asset, deps.balanceOf, step.id)
      : undefined;

  const copies = step.concurrency ?? 1;
  const sendOne = async (): Promise<StepResponse> => {
    try {
      return await recordResponse(await request(url, method, headers, timeoutMs, step.id, requestBody));
    } catch (err) {
      if (err instanceof NoResponse && step.allowNoResponse) {
        return { status: 0, headers: {}, body: "", noResponse: true };
      }
      throw new SetupError((err as Error).message, step.id);
    }
  };
  const all = await Promise.all(Array.from({ length: copies }, sendOne));

  if (step.waitForSettlementMs) await deps.sleep(step.waitForSettlementMs);
  const after = before
    ? await snapshotBalances(reads!.reads, reads!.asset, deps.balanceOf, step.id)
    : undefined;

  const extra: Partial<StepResponse> = {
    ...(signed
      ? {
          payment: {
            payer: signed.payer,
            network: signed.requirement.network,
            amount: signed.requirement.amount,
            ...nonceOf(signed),
          },
          requirement: signed.requirement as unknown as Record<string, unknown>,
        }
      : {}),
    ...(before && after ? { balances: { before, after } } : {}),
  };
  const first = { ...all[0]!, ...extra };
  return copies > 1 ? { ...first, all: all.map((r) => ({ ...r, ...extra })) } : first;
}

export async function runTest(
  def: TestDefinition,
  config: ImplementationConfig,
  deps?: RunnerDeps,
): Promise<TestResult> {
  const startedAt = new Date();
  const t0 = performance.now();
  const base = {
    testId: def.id,
    title: def.title,
    role: def.role,
    severity: def.severity,
    advisory: def.advisory,
    specRef: def.specRef,
    startedAt: startedAt.toISOString(),
  };
  const done = (rest: Omit<TestResult, keyof typeof base | "durationMs">): TestResult => ({
    ...base,
    durationMs: Math.round(performance.now() - t0),
    ...rest,
  });

  if (def.role !== config.role) {
    return done({
      status: "SKIP",
      assertions: [],
      skipReason: `test is for a ${def.role}, config is a ${config.role}`,
    });
  }
  const missing = missingFeatures(def.requires, config.features);
  if (missing.length > 0) {
    return done({ status: "SKIP", assertions: [], skipReason: `missing features: ${missing.join(", ")}` });
  }

  const lastStep = def.input.steps[def.input.steps.length - 1]!.id;
  const responses = new Map<string, StepResponse>();
  const sent = new Map<string, string>();
  const signedPayments = new Map<string, SignedPayment>();
  const resolved = resolveDeps(deps);
  const usesMock = def.input.steps.some((s) => s.mockFacilitator) || def.input.setup?.mockFacilitator;
  if (usesMock && !config.mockFacilitator?.controlUrl) {
    return done({
      status: "SKIP",
      assertions: [],
      skipReason:
        "scripts the suite's mock facilitator, so the config needs mockFacilitator.controlUrl " +
        "and the server must be pointed at that mock",
    });
  }
  try {
    for (const step of def.input.steps) {
      if (usesMock) {
        await scriptMockFacilitator(
          config,
          step.mockFacilitator ?? def.input.setup?.mockFacilitator,
          step.id,
        );
      }
      const response =
        def.role === "client"
          ? await runClientStep(step, config)
          : await sendStep(step, def, config, sent, signedPayments, resolved);
      responses.set(step.id, response);
    }
  } catch (err) {
    const e = err as SetupError;
    return done({
      status: "ERROR",
      assertions: [],
      error: { message: e.message, ...(e.step && { step: e.step }) },
    });
  } finally {
    if (usesMock) await scriptMockFacilitator(config, undefined).catch(() => {});
  }

  const assertions: AssertionResult[] = def.assertions.map((a) => {
    const stepId = a.step ?? lastStep;
    return evaluateAssertion(a, stepId, responses.get(stepId)!, config, responses);
  });

  const failedPrecondition = def.assertions.find(
    (a, i) => a.precondition && assertions[i]!.status !== "PASS",
  );
  if (failedPrecondition) {
    return done({
      status: "ERROR",
      assertions,
      error: {
        message: `precondition "${failedPrecondition.id}" failed, so the test could not run as designed`,
      },
    });
  }

  const warnings = assertions
    .filter((r) => r.level === "should" && r.status === "FAIL")
    .map((r) => `${r.id}: ${r.message ?? r.description}`);
  const mustFailed = assertions.some((r) => r.level === "must" && r.status === "FAIL");
  const errored = assertions.find((r) => r.status === "ERROR");

  if (mustFailed) return done({ status: "FAIL", assertions, ...(warnings.length > 0 ? { warnings } : {}) });
  if (errored) {
    return done({ status: "ERROR", assertions, error: { message: `${errored.id}: ${errored.message}` } });
  }
  return done({ status: "PASS", assertions, ...(warnings.length > 0 ? { warnings } : {}) });
}

/** Called around each test so a caller can show progress while the suite runs. */
export interface RunHooks {
  onTestStart?: (def: TestDefinition, index: number, total: number) => void;
  onTestEnd?: (result: TestResult, index: number, total: number) => void;
}

export async function runTests(
  tests: TestDefinition[],
  config: ImplementationConfig,
  deps?: RunnerDeps,
  hooks?: RunHooks,
): Promise<Report> {
  const startedAt = new Date().toISOString();
  const results: TestResult[] = [];
  for (const [i, t] of tests.entries()) {
    hooks?.onTestStart?.(t, i, tests.length);
    const result = await runTest(t, config, deps);
    results.push(result);
    hooks?.onTestEnd?.(result, i, tests.length);
  }
  const count = (pred: (r: TestResult) => boolean) => results.filter(pred).length;
  return {
    suiteVersion: SUITE_VERSION,
    specCommit: SPEC_COMMIT,
    implementation: {
      name: config.name,
      role: config.role,
      url: config.url,
      ...(config.version && { version: config.version }),
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    summary: {
      total: results.length,
      pass: count((r) => r.status === "PASS"),
      fail: count((r) => r.status === "FAIL" && !r.advisory),
      skip: count((r) => r.status === "SKIP"),
      error: count((r) => r.status === "ERROR"),
      advisoryFail: count((r) => r.status === "FAIL" && r.advisory),
    },
    results,
  };
}
