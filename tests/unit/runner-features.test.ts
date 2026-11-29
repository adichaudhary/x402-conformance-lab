import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import {
  createOfficialHonoApp,
  OFFICIAL_HONO_PAID_MARKER,
} from "../../implementations/official-typescript-hono/app.js";
import { createMockFacilitator } from "../../src/mocks/facilitator/app.js";
import {
  createMockServer,
  MOCK_PAID_CONTENT_MARKER,
  type MockServerFault,
} from "../../src/mocks/server/app.js";
import { validateReport } from "../../src/report/json.js";
import { loadCatalog } from "../../src/runner/catalog.js";
import { CLIENT_PAID_CONTENT_MARKER } from "../../src/runner/client.js";
import { parseConfig, type ImplementationConfig } from "../../src/runner/config.js";
import { deepIncludes } from "../../src/runner/expect.js";
import { expandPlaceholders } from "../../src/runner/payment.js";
import { runTests, type RunnerDeps } from "../../src/runner/run.js";
import type { TestDefinition } from "../../src/runner/types.js";

const PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const OTHER_KEY = "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" as const;
const PAYER = privateKeyToAccount(PAYER_KEY).address.toLowerCase();
const PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C".toLowerCase();
const FACILITATOR = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

const catalog = loadCatalog().tests;
const test = (id: string): TestDefinition => structuredClone(catalog.find((t) => t.id === id)!);

const servers: ServerType[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

beforeAll(() => {
  process.env.X402_TEST_PRIVATE_KEY = PAYER_KEY;
  process.env.X402_TEST_OTHER_PRIVATE_KEY = OTHER_KEY;
});

function listen(fetch: Parameters<typeof serve>[0]["fetch"]): Promise<number> {
  return new Promise((resolve) => {
    const s = serve({ fetch, port: 0 }, (info: AddressInfo) => resolve(info.port));
    servers.push(s);
  });
}

function fakeChain(balances: Map<string, bigint>): RunnerDeps {
  return {
    balanceOf: async (_asset, account) => balances.get(account.toLowerCase()) ?? 0n,
    sleep: async () => {},
  };
}

function serverConfig(port: number, extra: Partial<ImplementationConfig> = {}): ImplementationConfig {
  return parseConfig({
    name: "under-test",
    role: "server",
    url: `http://localhost:${port}`,
    resource: { path: "/paid", paidContentMarker: MOCK_PAID_CONTENT_MARKER },
    features: ["facilitator:configurable", "scheme:exact", "network:eip155:31337", "chain:local"],
    wallet: { privateKeyEnv: "X402_TEST_PRIVATE_KEY", otherPrivateKeyEnv: "X402_TEST_OTHER_PRIVATE_KEY" },
    ...extra,
  });
}

async function runAgainstMockServer(ids: string[], faults: MockServerFault[] = []) {
  const balances = new Map<string, bigint>([
    [PAYER, 1_000_000n],
    [PAY_TO, 0n],
  ]);
  const port = await listen(createMockServer({ faults, balances }).fetch);
  return runTests(ids.map(test), serverConfig(port), fakeChain(balances));
}

describe("helpers", () => {
  it("expands time, wallet and requirement placeholders", () => {
    const ctx = {
      now: 1_000n,
      requirement: {
        scheme: "exact",
        network: "eip155:1",
        amount: "5",
        asset: "0x1",
        payTo: "0x2",
        maxTimeoutSeconds: 60,
      },
      otherAddress: "0x0000000000000000000000000000000000000003" as const,
    };
    expect(expandPlaceholders("${now-60}", ctx)).toBe("940");
    expect(expandPlaceholders("${now+5}", ctx)).toBe("1005");
    expect(expandPlaceholders("${wallet.other}", ctx)).toBe(ctx.otherAddress);
    expect(expandPlaceholders("${requirements.amount}", ctx)).toBe("5");
    expect(() => expandPlaceholders("${nope}", ctx)).toThrow(/unknown placeholder/);
  });

  it("deepIncludes accepts supersets and rejects changes", () => {
    const expected = { a: 1, nested: { list: [1, 2], flag: true } };
    expect(deepIncludes({ a: 1, extra: 2, nested: { list: [1, 2], flag: true, more: 1 } }, expected)).toBe(
      true,
    );
    expect(deepIncludes({ a: 1, nested: { list: [1], flag: true } }, expected)).toBe(false);
    expect(deepIncludes({ nested: { list: [1, 2], flag: true } }, expected)).toBe(false);
  });
});

describe("challenge check (SRV-01)", () => {
  it("passes when PAYMENT-REQUIRED offers accepts[]", async () => {
    const report = await runAgainstMockServer(["SRV-01"]);
    expect(report.results[0]!.assertions.find((a) => a.id === "is-a-challenge")?.status).toBe("PASS");
  });

  it("fails a 402 that offers nothing to pay", async () => {
    const report = await runAgainstMockServer(["SRV-01"], ["omit-payment-required"]);
    expect(report.results[0]!.assertions.find((a) => a.id === "is-a-challenge")?.status).toBe("FAIL");
  });
});

describe("new payment-validation tests against the mock server", () => {
  it("SRV-08, SRV-09 and SRV-11 pass for a server that rejects every payment", async () => {
    const report = await runAgainstMockServer(["SRV-08", "SRV-09", "SRV-11"]);
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["SRV-08", "PASS"],
      ["SRV-09", "PASS"],
      ["SRV-11", "PASS"],
    ]);
    expect(validateReport(report)).toEqual([]);
  });

  it("SRV-08, SRV-09 and SRV-11 fail for a server that accepts anything", async () => {
    const report = await runAgainstMockServer(["SRV-08", "SRV-09", "SRV-11"], ["accept-payment"]);
    expect(report.results.every((r) => r.status === "FAIL")).toBe(true);
  });
});

describe("concurrency (SRV-14)", () => {
  it("passes when only the first of 5 identical payments is served", async () => {
    const report = await runAgainstMockServer(["SRV-14"], ["accept-first-payment"]);
    const result = report.results[0]!;
    expect(result.status).toBe("PASS");
    expect(result.assertions.find((a) => a.id === "at-most-one-success")?.actual).toBe(1);
    expect(validateReport(report)).toEqual([]);
  });

  it("fails when every concurrent copy is served", async () => {
    const report = await runAgainstMockServer(["SRV-14"], ["accept-payment"]);
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "at-most-one-success")?.actual).toBe(5);
  });
});

/** A facilitator that settles on a fake ledger. `doubleSpend` lets a nonce settle twice. */
function fakeFacilitator(balances: Map<string, bigint>, doubleSpend = false) {
  const used = new Set<string>();
  const app = new Hono();
  app.post("/settle", async (c) => {
    const { paymentPayload, paymentRequirements } = await c.req.json();
    const auth = paymentPayload.payload.authorization;
    const network = paymentRequirements.network as string;
    if (used.has(auth.nonce) && !doubleSpend) {
      return c.json({ success: false, errorReason: "invalid_transaction_state", transaction: "", network });
    }
    used.add(auth.nonce);
    const from = String(auth.from).toLowerCase();
    const to = String(auth.to).toLowerCase();
    balances.set(from, (balances.get(from) ?? 0n) - BigInt(auth.value));
    balances.set(to, (balances.get(to) ?? 0n) + BigInt(auth.value));
    return c.json({ success: true, transaction: `0x${"11".repeat(32)}`, network, payer: auth.from });
  });
  return app;
}

async function runAgainstFacilitator(ids: string[], doubleSpend = false) {
  const balances = new Map<string, bigint>([[PAYER, 1_000_000n]]);
  const port = await listen(fakeFacilitator(balances, doubleSpend).fetch);
  const config = parseConfig({
    name: "fake-facilitator",
    role: "facilitator",
    url: `http://localhost:${port}`,
    features: ["scheme:exact", "network:eip155:31337", "chain:local"],
    wallet: { privateKeyEnv: "X402_TEST_PRIVATE_KEY" },
    facilitatorAddress: FACILITATOR,
    facilitator: {
      paymentRequirements: {
        scheme: "exact",
        network: "eip155:31337",
        amount: "10000",
        asset: "0x5FbDB2315678afecb367f032d93F642f64180aa3",
        payTo: PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: "USDC", version: "2" },
      },
    },
  });
  return runTests(ids.map(test), config, fakeChain(balances));
}

describe("facilitator settlement (FAC-05, FAC-06)", () => {
  it("passes for a facilitator that settles once, exactly", async () => {
    const report = await runAgainstFacilitator(["FAC-05", "FAC-06"]);
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["FAC-05", "PASS"],
      ["FAC-06", "PASS"],
    ]);
    expect(validateReport(report)).toEqual([]);
  });

  it("FAC-06 fails for a facilitator that settles the same payment twice", async () => {
    const report = await runAgainstFacilitator(["FAC-06"], true);
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "again-payto-unchanged")?.status).toBe("FAIL");
  });
});

describe("mock facilitator", () => {
  it("answers with canned approvals, scripted responses, and dropped connections", async () => {
    const mock = createMockFacilitator();
    const port = await listen(mock.app.fetch);
    const url = `http://localhost:${port}`;
    const verify = () => fetch(`${url}/verify`, { method: "POST", body: "{}" });

    expect(await (await verify()).json()).toEqual({ isValid: true });

    await fetch(`${url}/__mock/script`, {
      method: "PUT",
      body: JSON.stringify({ verify: { status: 503, body: { error: "down" } } }),
    });
    const scripted = await verify();
    expect(scripted.status).toBe(503);
    expect(await scripted.json()).toEqual({ error: "down" });

    mock.setScript({ verify: { behavior: "connection-refused" } });
    await expect(verify()).rejects.toThrow();

    await fetch(`${url}/__mock/script`, { method: "DELETE" });
    expect((await verify()).status).toBe(200);
    expect(mock.requests).toHaveLength(1);
  });

  it("forwards unscripted calls to an upstream facilitator", async () => {
    const upstream = new Hono().post("/settle", (c) => c.json({ from: "upstream" }));
    const upstreamPort = await listen(upstream.fetch);
    const mock = createMockFacilitator({ upstream: `http://localhost:${upstreamPort}` });
    const port = await listen(mock.app.fetch);
    const res = await fetch(`http://localhost:${port}/settle`, { method: "POST", body: "{}" });
    expect(await res.json()).toEqual({ from: "upstream" });
  });
});

describe("official @x402/hono server behind the mock facilitator", () => {
  async function officialStack() {
    const mock = createMockFacilitator();
    const mockPort = await listen(mock.app.fetch);
    const app = createOfficialHonoApp({ facilitatorUrl: `http://localhost:${mockPort}` });
    const port = await listen(app.fetch);
    return { mockPort, port };
  }

  function officialConfig(port: number, mockPort?: number) {
    return serverConfig(port, {
      resource: { path: "/weather", paidContentMarker: OFFICIAL_HONO_PAID_MARKER },
      ...(mockPort ? { mockFacilitator: { controlUrl: `http://localhost:${mockPort}` } } : {}),
    });
  }

  it("passes SRV-15, SRV-16, SRV-17 and SRV-18 when the runner scripts the mock", async () => {
    const { mockPort, port } = await officialStack();
    const srv17 = test("SRV-17");
    // Keep the unit test fast: hang for 300 ms instead of 15 s.
    const timeoutStep = srv17.input.steps.find((s) => s.id === "verify-timeout")!;
    timeoutStep.mockFacilitator!.verify!.delayMs = 300;
    timeoutStep.timeoutMs = 5_000;
    const report = await runTests(
      [test("SRV-15"), test("SRV-16"), srv17, test("SRV-18")],
      officialConfig(port, mockPort),
    );
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["SRV-15", "PASS"],
      ["SRV-16", "PASS"],
      ["SRV-17", "PASS"],
      ["SRV-18", "PASS"],
    ]);
    expect(validateReport(report)).toEqual([]);
  });

  it("serves paid content when nothing scripts the mock, so SRV-15 catches it", async () => {
    const { port } = await officialStack();
    const report = await runTests([test("SRV-15")], officialConfig(port));
    expect(report.results[0]!.status).toBe("FAIL");
  });
});

describe("client role (CLI-01, CLI-02)", () => {
  function clientConfig(command: string[]) {
    return parseConfig({
      name: "client-under-test",
      role: "client",
      url: "http://localhost:0",
      resource: { path: "/paid", paidContentMarker: CLIENT_PAID_CONTENT_MARKER },
      features: ["scheme:exact", "network:eip155:31337"],
      wallet: { privateKeyEnv: "X402_TEST_PRIVATE_KEY" },
      client: { command, timeoutMs: 20_000 },
    });
  }

  it("passes for the official @x402/fetch client", async () => {
    const report = await runTests(
      [test("CLI-01"), test("CLI-02")],
      clientConfig(["node", "--import", "tsx", "implementations/official-typescript-fetch/client.ts"]),
    );
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["CLI-01", "PASS"],
      ["CLI-02", "PASS"],
    ]);
    expect(validateReport(report)).toEqual([]);
  }, 60_000);

  it("fails for a client that never pays", async () => {
    const report = await runTests([test("CLI-01")], clientConfig(["node", "-e", "process.exit(0)"]));
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "payment-sent")?.status).toBe("FAIL");
  });
});
