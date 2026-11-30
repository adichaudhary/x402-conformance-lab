import type { ImplementationConfig } from "./config.js";
import {
  decodeBase64Json,
  deepEqual,
  evaluateExpectation,
  getPointer,
  type Check,
  type ExpectContext,
} from "./expect.js";
import type {
  Assertion,
  AssertionResult,
  BodyAssertion,
  HeaderAssertion,
  ResponsesAssertion,
} from "./types.js";

/**
 * What we recorded for one step. Header names are lower-cased.
 * For a client test, headers are the ones the client sent with its payment,
 * body is the client's stdout, and status is its exit code.
 */
export interface StepResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Balances keyed by the assertion account ("payer", "payTo", or an address); "alternate:" prefix on the second chain. */
  balances?: { before: Record<string, string>; after: Record<string, string> };
  /** signer: the address the signature recovers to, checked against our offer's EIP-712 domain (client steps). */
  /** sentAt: unix seconds when the suite received the client's payment (client steps). */
  payment?: {
    payer: string;
    network: string;
    amount: string;
    nonce?: string;
    signer?: string;
    sentAt?: string;
  };
  /** The accepts[] entry the payment was built from (or, for a client test, the one offered). */
  requirement?: Record<string, unknown>;
  /** Every response when the step ran with concurrency > 1. Otherwise just this one. */
  all?: StepResponse[];
  /** The request timed out or the connection dropped (allowNoResponse steps only). */
  noResponse?: boolean;
}

class NotEvaluable extends Error {}

/** Where a balanceDelta assertion's reading is stored in StepResponse.balances. */
export function balanceKey(account: string, chain?: "offered" | "alternate"): string {
  return chain === "alternate" ? `alternate:${account}` : account;
}

/**
 * Expands ${payment.*}, ${requirements.*} and ${steps.<id>.payment.*} inside an
 * expectation. "${requirements}" on its own becomes the whole requirement object.
 */
function resolveExpectation(a: Assertion, res: StepResponse, steps?: Map<string, StepResponse>) {
  if (!("expect" in a) || !a.expect) return undefined;
  const lookup = (key: string, match: string): string => {
    const stepRef = /^steps\.([a-z][a-z0-9-]*)\.payment\.(payer|network|amount|nonce|signer)$/.exec(key);
    if (stepRef) {
      const other = steps?.get(stepRef[1]!);
      const value = other?.payment?.[stepRef[2] as "payer"];
      if (value === undefined) throw new NotEvaluable(`${match}: step ${stepRef[1]} recorded no payment`);
      return value;
    }
    const own = /^payment\.(payer|network|amount|nonce|signer|sentAt)(?:([+-])(\d+))?$/.exec(key);
    if (own) {
      const value = res.payment?.[own[1] as "payer"];
      if (value === undefined) throw new NotEvaluable(`${match}: this step recorded no ${own[1]}`);
      if (!own[2]) return value;
      if (!/^\d+$/.test(value)) throw new NotEvaluable(`${match}: ${own[1]} is not a number`);
      const offset = BigInt(own[3]!);
      return (own[2] === "-" ? BigInt(value) - offset : BigInt(value) + offset).toString();
    }
    if (key.startsWith("requirements.")) {
      const value = res.requirement?.[key.slice("requirements.".length)];
      if (typeof value !== "string" && typeof value !== "number") {
        throw new NotEvaluable(`${match}: no such field in the requirements`);
      }
      return String(value);
    }
    return match;
  };
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (value === "${requirements}") {
        if (!res.requirement) throw new NotEvaluable("${requirements}: no requirements were recorded");
        return res.requirement;
      }
      return value.replace(/\$\{([a-zA-Z0-9.+-]+)\}/g, (match, key: string) => lookup(key, match));
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    }
    return value;
  };
  return visit(a.expect) as typeof a.expect;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Omitted extra.assetTransferMethod resolves to the match default. A present value is used as-is. */
function resolvedTransferMethod(
  entry: Record<string, unknown>,
  whenOmitted: string | undefined,
): string | undefined {
  const extra = entry.extra;
  if (!isRecord(extra) || !("assetTransferMethod" in extra)) return whenOmitted;
  return typeof extra.assetTransferMethod === "string" ? extra.assetTransferMethod : undefined;
}

function entryMatches(entry: unknown, match: NonNullable<HeaderAssertion["match"]>): boolean {
  if (!isRecord(entry)) return false;
  if (match.scheme !== undefined && entry.scheme !== match.scheme) return false;
  if (match.networkNamespace !== undefined) {
    const prefix = `${match.networkNamespace}:`;
    if (typeof entry.network !== "string" || !entry.network.startsWith(prefix)) return false;
  }
  if (match.assetTransferMethod !== undefined) {
    const method = resolvedTransferMethod(entry, match.defaultAssetTransferMethod);
    if (method !== match.assetTransferMethod) return false;
  }
  return true;
}

/** Networks the config declares. Without any, "supported network" can't be judged, so the test ERRORs. */
function expectContext(
  expect: NonNullable<HeaderAssertion["expect"]>,
  config: ImplementationConfig,
): ExpectContext {
  const networks = config.features
    .filter((feature) => feature.startsWith("network:"))
    .map((feature) => feature.slice("network:".length));
  if (expect.supportedNetwork && networks.length === 0) {
    throw new NotEvaluable("config declares no network:* feature, so supported networks can't be checked");
  }
  return { networks };
}

function checkEachMatch(
  a: HeaderAssertion,
  value: unknown,
  expect: NonNullable<HeaderAssertion["expect"]>,
  ctx: ExpectContext,
): Check {
  if (!Array.isArray(value)) return { ok: false, message: `${a.path ?? "value"} is not an array` };
  if (!a.itemPath || !a.match) return { ok: false, message: "match requires itemPath" };
  const failures: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry = value[index];
    if (!entryMatches(entry, a.match)) continue;
    const found = getPointer(entry, a.itemPath);
    const where = `${a.path}/${index}`;
    if (!found.found) {
      failures.push(`${where} has no value at ${a.itemPath}`);
      continue;
    }
    const check = evaluateExpectation(found.value, expect, ctx);
    if (!check.ok) failures.push(`${where} ${a.itemPath}: ${check.message}`);
  }
  return failures.length === 0 ? { ok: true } : { ok: false, message: failures.join(". ") };
}

function checkHeader(
  a: HeaderAssertion,
  res: StepResponse,
  config: ImplementationConfig,
  steps?: Map<string, StepResponse>,
): Check {
  const raw = res.headers[a.name.toLowerCase()];
  if (raw === undefined) {
    if (a.present === true) return { ok: false, message: `${a.name} header is missing` };
    if (a.passIfAbsent || a.present === false) return { ok: true, message: `${a.name} absent` };
    if (a.expect) return { ok: false, message: `${a.name} header is missing` };
    return { ok: true };
  }
  if (a.present === false) return { ok: false, message: `${a.name} header is present but should not be` };
  if (!a.expect) return { ok: true };

  let value: unknown = raw;
  if (a.decode === "base64json") {
    const decoded = decodeBase64Json(raw);
    if (!decoded.ok) return { ok: false, message: `${a.name}: ${decoded.error}` };
    value = decoded.value;
  }
  if (a.path !== undefined) {
    const found = getPointer(value, a.path);
    if (!found.found) {
      return a.passIfAbsent ? { ok: true } : { ok: false, message: `${a.name} has no value at ${a.path}` };
    }
    value = found.value;
  }
  const expect = resolveExpectation(a, res, steps);
  if (!expect) return { ok: false, message: `${a.name} assertion has no expect` };
  const ctx = expectContext(expect, config);
  if (a.match) return checkEachMatch(a, value, expect, ctx);
  return evaluateExpectation(value, expect, ctx);
}

/**
 * A 402 is only useful if the client can pay it: the PAYMENT-REQUIRED header or
 * a JSON body must carry a non-empty accepts[]. When both do, they must agree,
 * or clients that read the header pay different terms than clients that read the body.
 */
/** accepts[] from the PAYMENT-REQUIRED header and from a V2 JSON body, when present. */
function challengeOffers(res: StepResponse): { header?: unknown[]; body?: unknown[]; error?: string } {
  const out: { header?: unknown[]; body?: unknown[]; error?: string } = {};
  const raw = res.headers["payment-required"];
  if (raw !== undefined) {
    const decoded = decodeBase64Json(raw);
    if (!decoded.ok) return { error: `PAYMENT-REQUIRED: ${decoded.error}` };
    if (isRecord(decoded.value) && Array.isArray(decoded.value.accepts)) out.header = decoded.value.accepts;
  }
  try {
    const parsed: unknown = JSON.parse(res.body);
    if (isRecord(parsed) && parsed.x402Version === 2 && Array.isArray(parsed.accepts))
      out.body = parsed.accepts;
  } catch {
    // A non-JSON body carries no challenge.
  }
  return out;
}

/**
 * The header is the protocol; a body is a server's own choice (http.md: "Response
 * bodies are a server implementation concern"). So a V2 body that disagrees with
 * the header is only checked by its own should-level assertion.
 */
function checkChallengeBodyMatches(res: StepResponse): Check {
  const offers = challengeOffers(res);
  if (offers.error) return { ok: false, message: offers.error };
  if (offers.header === undefined || offers.body === undefined) return { ok: true };
  if (!deepEqual(offers.header, offers.body)) {
    return { ok: false, message: "accepts[] in the PAYMENT-REQUIRED header and the V2 JSON body disagree" };
  }
  return { ok: true };
}

function checkChallenge(res: StepResponse): Check {
  const raw = res.headers["payment-required"];
  let fromHeader: unknown[] | undefined;
  if (raw !== undefined) {
    const decoded = decodeBase64Json(raw);
    if (!decoded.ok) return { ok: false, message: `PAYMENT-REQUIRED: ${decoded.error}` };
    if (isRecord(decoded.value) && Array.isArray(decoded.value.accepts)) fromHeader = decoded.value.accepts;
  }
  let fromBody: unknown[] | undefined;
  try {
    const parsed: unknown = JSON.parse(res.body);
    if (isRecord(parsed) && Array.isArray(parsed.accepts)) fromBody = parsed.accepts;
  } catch {
    // A non-JSON body carries no challenge.
  }
  const headerOk = fromHeader !== undefined && fromHeader.length > 0;
  const bodyOk = fromBody !== undefined && fromBody.length > 0;
  if (!headerOk && !bodyOk) {
    return { ok: false, message: "neither PAYMENT-REQUIRED nor the body offers a non-empty accepts[]" };
  }
  return { ok: true };
}

function checkBody(
  a: BodyAssertion,
  res: StepResponse,
  config: ImplementationConfig,
  steps?: Map<string, StepResponse>,
): Check {
  if (a.check === "configuredKinds" || a.check === "allKindsV2") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      return { ok: false, message: "body is not JSON" };
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { kinds?: unknown }).kinds)) {
      return { ok: false, message: "body has no kinds array" };
    }
    const kinds = (parsed as { kinds: unknown[] }).kinds;
    if (a.check === "allKindsV2") {
      const bad = kinds.find(
        (kind) => !kind || typeof kind !== "object" || (kind as { x402Version?: unknown }).x402Version !== 2,
      );
      return bad === undefined
        ? { ok: true }
        : { ok: false, message: "one or more supported kinds do not use x402Version 2" };
    }
    const schemes = config.features
      .filter((feature) => feature.startsWith("scheme:"))
      .map((feature) => feature.slice("scheme:".length));
    const networks = config.features
      .filter((feature) => feature.startsWith("network:"))
      .map((feature) => feature.slice("network:".length));
    const records = kinds.filter(
      (kind): kind is { scheme?: unknown; network?: unknown } => kind !== null && typeof kind === "object",
    );
    const missingSchemes = schemes.filter((scheme) => !records.some((kind) => kind.scheme === scheme));
    const missingNetworks = networks.filter(
      (network) =>
        !records.some(
          (kind) =>
            typeof kind.network === "string" &&
            (kind.network === network || (!network.includes(":") && kind.network.startsWith(`${network}:`))),
        ),
    );
    const missing = [
      ...missingSchemes.map((v) => `scheme:${v}`),
      ...missingNetworks.map((v) => `network:${v}`),
    ];
    return missing.length === 0
      ? { ok: true }
      : { ok: false, message: `kinds is missing configured features: ${missing.join(", ")}` };
  }
  if (a.check === "challenge") return checkChallenge(res);
  if (a.check === "challengeBodyMatches") return checkChallengeBodyMatches(res);
  if (a.check === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(res.body);
    } catch {
      return { ok: false, message: "body is not JSON" };
    }
    const found = a.path ? getPointer(parsed, a.path) : { found: true, value: parsed };
    if (!found.found) {
      return a.passIfAbsent
        ? { ok: true, message: `body has no value at ${a.path}` }
        : { ok: false, message: `body has no value at ${a.path}` };
    }
    return a.expect ? evaluateExpectation(found.value, resolveExpectation(a, res, steps)!) : { ok: true };
  }
  const marker = config.resource?.paidContentMarker;
  if (!marker) {
    throw new NotEvaluable("config has no resource.paidContentMarker, so paid content can't be detected");
  }
  const present = res.body.includes(marker);
  if (a.check === "paidContentAbsent") {
    return present ? { ok: false, message: "paid content was returned" } : { ok: true };
  }
  return present ? { ok: true } : { ok: false, message: "paid content was not returned" };
}

function isSuccessReceipt(res: StepResponse): boolean {
  const raw = res.headers["payment-response"];
  if (raw === undefined) return false;
  const decoded = decodeBase64Json(raw);
  return decoded.ok && isRecord(decoded.value) && decoded.value.success === true;
}

/** Counts something across every response of a step (several when it ran concurrently). */
function checkResponses(
  a: ResponsesAssertion,
  res: StepResponse,
  config: ImplementationConfig,
  steps?: Map<string, StepResponse>,
): { check: Check; actual: number } {
  const all = res.all ?? [res];
  let count: number;
  if (a.count === "success") {
    count = all.filter((r) => r.status >= 200 && r.status < 300).length;
  } else if (a.count === "successReceipt") {
    count = all.filter(isSuccessReceipt).length;
  } else {
    const marker = config.resource?.paidContentMarker;
    if (!marker) {
      throw new NotEvaluable("config has no resource.paidContentMarker, so paid content can't be detected");
    }
    count = all.filter((r) => r.body.includes(marker)).length;
  }
  const check = evaluateExpectation(count, resolveExpectation(a, res, steps)!);
  return {
    check: check.ok ? check : { ok: false, message: `${a.count} count of ${all.length}: ${check.message}` },
    actual: count,
  };
}

export function evaluateAssertion(
  a: Assertion,
  stepId: string,
  res: StepResponse,
  config: ImplementationConfig,
  steps?: Map<string, StepResponse>,
): AssertionResult {
  const base: AssertionResult = {
    id: a.id,
    target: a.target,
    level: a.level ?? "must",
    step: stepId,
    description: a.description,
    status: "PASS",
  };
  try {
    let check: Check;
    switch (a.target) {
      case "httpStatus":
        check = evaluateExpectation(res.status, resolveExpectation(a, res, steps)!);
        base.expected = a.expect;
        base.actual = res.status;
        break;
      case "header":
        check = checkHeader(a, res, config, steps);
        break;
      case "body":
        check = checkBody(a, res, config, steps);
        break;
      case "onchain": {
        if (a.measure !== "balanceDelta") {
          throw new NotEvaluable("authorizationUsed is not implemented yet");
        }
        if (a.chain === "alternate" && !config.alternateNetwork) {
          return {
            ...base,
            status: "SKIP",
            message: "the config has no alternateNetwork, so balances on a second chain can't be read",
          };
        }
        const snap = res.balances;
        if (!snap) throw new NotEvaluable("no balance snapshot was taken for this step");
        const key = balanceKey(a.account, a.chain);
        const before = snap.before[key];
        const after = snap.after[key];
        if (before === undefined || after === undefined) {
          throw new NotEvaluable(`no balance was read for ${key}`);
        }
        const delta = (BigInt(after) - BigInt(before)).toString();
        check = evaluateExpectation(delta, resolveExpectation(a, res, steps)!);
        base.expected = a.expect;
        base.actual = delta;
        break;
      }
      case "responses": {
        const counted = checkResponses(a, res, config, steps);
        check = counted.check;
        base.expected = a.expect;
        base.actual = counted.actual;
        break;
      }
    }
    return {
      ...base,
      status: check.ok ? "PASS" : "FAIL",
      ...(check.message ? { message: check.message } : {}),
    };
  } catch (err) {
    return { ...base, status: "ERROR", message: (err as Error).message };
  }
}
