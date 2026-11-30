import { formatErrors, validators } from "./schemas.js";
import type { Expectation } from "./types.js";

export interface Check {
  ok: boolean;
  message?: string;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Deep subset: every key of `expected` must exist in `actual` with an included
 * value. Arrays and scalars must be deep-equal. Extra keys in `actual` are fine.
 */
export function deepIncludes(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object" || Array.isArray(expected)) {
    return deepEqual(actual, expected);
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected as Record<string, unknown>).every(
    ([key, value]) =>
      key in (actual as object) && deepIncludes((actual as Record<string, unknown>)[key], value),
  );
}

/** RFC 6901 JSON Pointer lookup. Returns { found: false } if any segment is missing. */
export function getPointer(value: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === "") return { found: true, value };
  let current: unknown = value;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (current === null || typeof current !== "object" || !(key in (current as object))) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[key];
  }
  return { found: true, value: current };
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decodes an x402 header: base64 (standard alphabet) of a UTF-8 JSON document. */
export function decodeBase64Json(
  header: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = header.trim();
  if (trimmed.length === 0 || trimmed.length % 4 !== 0 || !BASE64.test(trimmed)) {
    return { ok: false, error: "header is not valid base64" };
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.from(trimmed, "base64").toString("utf8")) };
  } catch {
    return { ok: false, error: "header base64-decodes to something that is not JSON" };
  }
}

const show = (v: unknown) => JSON.stringify(v);

/** A whole number given as a number or a string of digits, as uint256 fields are in x402 payloads. */
function wholeNumber(v: unknown): bigint | undefined {
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  if (typeof v === "string" && /^-?\d+$/.test(v)) return BigInt(v);
  return undefined;
}

/** What an expectation may need from the implementation config. */
export interface ExpectContext {
  /** Values of the config's network:* features, without the "network:" prefix. */
  networks: string[];
}

/** "eip155" covers every eip155 network. "eip155:*" does the same. Anything else must match exactly. */
export function networkSupported(network: unknown, declared: string[]): boolean {
  if (typeof network !== "string") return false;
  return declared.some((d) => {
    if (d === network) return true;
    if (d.endsWith(":*")) return network.startsWith(d.slice(0, -1));
    return !d.includes(":") && network.startsWith(`${d}:`);
  });
}

/** Every comparison listed in the expectation must hold. */
export function evaluateExpectation(actual: unknown, expect: Expectation, ctx?: ExpectContext): Check {
  const failures: string[] = [];
  if (expect.supportedNetwork && !networkSupported(actual, ctx?.networks ?? [])) {
    failures.push(
      `expected a network the config supports (${show(ctx?.networks ?? [])}), got ${show(actual)}`,
    );
  }
  if ("equals" in expect && !deepEqual(actual, expect.equals)) {
    failures.push(`expected ${show(expect.equals)}, got ${show(actual)}`);
  }
  if ("includes" in expect && !deepIncludes(actual, expect.includes)) {
    failures.push(`expected to include ${show(expect.includes)}, got ${show(actual)}`);
  }
  if (
    expect.equalsIgnoreCase !== undefined &&
    !(typeof actual === "string" && actual.toLowerCase() === expect.equalsIgnoreCase.toLowerCase())
  ) {
    failures.push(`expected ${show(expect.equalsIgnoreCase)} ignoring case, got ${show(actual)}`);
  }
  if ("notEquals" in expect && deepEqual(actual, expect.notEquals)) {
    failures.push(`expected anything but ${show(expect.notEquals)}`);
  }
  if (expect.oneOf && !expect.oneOf.some((v) => deepEqual(actual, v))) {
    failures.push(`expected one of ${show(expect.oneOf)}, got ${show(actual)}`);
  }
  if (expect.notOneOf && expect.notOneOf.some((v) => deepEqual(actual, v))) {
    failures.push(`expected none of ${show(expect.notOneOf)}, got ${show(actual)}`);
  }
  if (expect.min !== undefined && !(typeof actual === "number" && actual >= expect.min)) {
    failures.push(`expected >= ${expect.min}, got ${show(actual)}`);
  }
  if (expect.max !== undefined && !(typeof actual === "number" && actual <= expect.max)) {
    failures.push(`expected <= ${expect.max}, got ${show(actual)}`);
  }
  for (const [name, bound] of [
    ["atLeast", expect.atLeast],
    ["atMost", expect.atMost],
  ] as const) {
    if (bound === undefined) continue;
    const a = wholeNumber(actual);
    const b = wholeNumber(bound);
    if (b === undefined) {
      failures.push(`${name} bound ${show(bound)} is not a whole number`);
    } else if (a === undefined || (name === "atLeast" ? a < b : a > b)) {
      failures.push(`expected ${name === "atLeast" ? ">=" : "<="} ${b}, got ${show(actual)}`);
    }
  }
  if (
    expect.pattern !== undefined &&
    !(typeof actual === "string" && new RegExp(expect.pattern).test(actual))
  ) {
    failures.push(`expected to match /${expect.pattern}/, got ${show(actual)}`);
  }
  if (expect.matchesSchema) {
    const validate = validators.x402(expect.matchesSchema);
    if (!validate(actual)) {
      failures.push(`not a valid ${expect.matchesSchema}: ${formatErrors(validate.errors).join("; ")}`);
    }
  }
  return failures.length === 0 ? { ok: true } : { ok: false, message: failures.join(". ") };
}
