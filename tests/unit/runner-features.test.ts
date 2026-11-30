import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { getAddress, recoverTypedDataAddress, type Hex } from "viem";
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

interface FakeFacilitatorFaults {
  /** Lets a nonce settle twice. */
  doubleSpend?: boolean;
  /** /verify marks the nonce used, so a verified payment can no longer settle. */
  verifyConsumes?: boolean;
  /** /verify approves everything without checking. */
  approveAll?: boolean;
}

interface FakePayload {
  payload: {
    signature: Hex;
    authorization: {
      from: string;
      to: string;
      value: string;
      validAfter: string;
      validBefore: string;
      nonce: Hex;
    };
  };
}
interface FakeRequirements {
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  extra: { name: string; version: string };
}

/** Checks an exact EIP-3009 payment the way section 9 of the spec names the failures. */
async function checkPayment(paymentPayload: FakePayload, req: FakeRequirements): Promise<string | undefined> {
  const auth = paymentPayload.payload.authorization;
  const signer = await recoverTypedDataAddress({
    domain: {
      name: req.extra.name,
      version: req.extra.version,
      chainId: Number(String(req.network).split(":")[1]),
      verifyingContract: getAddress(req.asset),
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: getAddress(auth.from),
      to: getAddress(auth.to),
      value: BigInt(auth.value),
      validAfter: BigInt(auth.validAfter),
      validBefore: BigInt(auth.validBefore),
      nonce: auth.nonce,
    },
    signature: paymentPayload.payload.signature,
  }).catch(() => undefined);
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (!signer || signer.toLowerCase() !== String(auth.from).toLowerCase()) {
    return "invalid_exact_evm_payload_signature";
  }
  if (String(auth.to).toLowerCase() !== String(req.payTo).toLowerCase()) {
    return "invalid_exact_evm_payload_recipient_mismatch";
  }
  if (BigInt(auth.validBefore) <= now) return "invalid_exact_evm_payload_authorization_valid_before";
  if (BigInt(auth.validAfter) > now) return "invalid_exact_evm_payload_authorization_valid_after";
  if (BigInt(auth.value) !== BigInt(req.amount))
    return "invalid_exact_evm_payload_authorization_value_mismatch";
  return undefined;
}

/** A facilitator that verifies for real and settles on a fake ledger. */
function fakeFacilitator(balances: Map<string, bigint>, faults: FakeFacilitatorFaults = {}) {
  const used = new Set<string>();
  const app = new Hono();
  app.post("/verify", async (c) => {
    const { paymentPayload, paymentRequirements } = await c.req.json();
    const auth = paymentPayload.payload.authorization;
    const reason = faults.approveAll ? undefined : await checkPayment(paymentPayload, paymentRequirements);
    if (reason) return c.json({ isValid: false, invalidReason: reason, payer: auth.from });
    if (faults.verifyConsumes) used.add(auth.nonce);
    return c.json({ isValid: true, payer: auth.from });
  });
  app.post("/settle", async (c) => {
    const { paymentPayload, paymentRequirements } = await c.req.json();
    const auth = paymentPayload.payload.authorization;
    const network = paymentRequirements.network as string;
    const reason = await checkPayment(paymentPayload, paymentRequirements);
    if (reason) return c.json({ success: false, errorReason: reason, transaction: "", network });
    if (used.has(auth.nonce) && !faults.doubleSpend) {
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

async function runAgainstFacilitator(ids: string[], faults: FakeFacilitatorFaults = {}) {
  const balances = new Map<string, bigint>([[PAYER, 1_000_000n]]);
  const port = await listen(fakeFacilitator(balances, faults).fetch);
  const config = parseConfig({
    name: "fake-facilitator",
    role: "facilitator",
    url: `http://localhost:${port}`,
    features: ["scheme:exact", "network:eip155:31337", "chain:local"],
    wallet: { privateKeyEnv: "X402_TEST_PRIVATE_KEY", otherPrivateKeyEnv: "X402_TEST_OTHER_PRIVATE_KEY" },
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

describe("wrong network on a second chain (SRV-09)", () => {
  const ASSET = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const OFFER = {
    scheme: "exact",
    network: "eip155:31337",
    amount: "10000",
    asset: ASSET,
    payTo: PAY_TO,
    maxTimeoutSeconds: 60,
    extra: { name: "USDC", version: "2" },
  };
  const ALT = { network: "eip155:31338", rpcUrl: "http://127.0.0.1:8546" };

  /**
   * Settles on whichever chain the payment names, as a facilitator serving both chains would.
   * checksNetwork false: the server compares everything in accepted except the network.
   */
  function twoChainServer(ledger: Map<string, bigint>, checksNetwork: boolean) {
    const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64");
    const required = { x402Version: 2, resource: { url: "http://x/paid" }, accepts: [OFFER] };
    const app = new Hono();
    app.get("/paid", async (c) => {
      const header = c.req.header("PAYMENT-SIGNATURE");
      if (!header) return c.json(required, 402, { "PAYMENT-REQUIRED": encode(required) });
      const payment = JSON.parse(Buffer.from(header, "base64").toString());
      const accepted = payment.accepted;
      const offered = Object.entries(OFFER).every(
        ([k, v]) => (k === "network" && !checksNetwork) || JSON.stringify(accepted[k]) === JSON.stringify(v),
      );
      const reason = offered ? await checkPayment(payment, accepted) : "no matching offer";
      if (reason)
        return c.json({ ...required, error: reason }, 402, { "PAYMENT-REQUIRED": encode(required) });
      const auth = payment.payload.authorization;
      const from = `${accepted.network}|${String(auth.from).toLowerCase()}`;
      const to = `${accepted.network}|${String(auth.to).toLowerCase()}`;
      ledger.set(from, (ledger.get(from) ?? 0n) - BigInt(auth.value));
      ledger.set(to, (ledger.get(to) ?? 0n) + BigInt(auth.value));
      return c.json({ data: MOCK_PAID_CONTENT_MARKER }, 200, {
        "PAYMENT-RESPONSE": encode({
          success: true,
          transaction: `0x${"22".repeat(32)}`,
          network: accepted.network,
        }),
      });
    });
    return app;
  }

  async function run(checksNetwork: boolean, withAlt: boolean) {
    const ledger = new Map<string, bigint>([
      [`eip155:31337|${PAYER}`, 1_000_000n],
      [`eip155:31338|${PAYER}`, 1_000_000n],
    ]);
    const port = await listen(twoChainServer(ledger, checksNetwork).fetch);
    const deps: RunnerDeps = {
      balanceOf: async (_asset, account, rpcUrl) =>
        ledger.get(`${rpcUrl === ALT.rpcUrl ? ALT.network : "eip155:31337"}|${account.toLowerCase()}`) ?? 0n,
      sleep: async () => {},
    };
    const config = serverConfig(port, withAlt ? { alternateNetwork: ALT } : {});
    return (await runTests([test("SRV-09")], config, deps)).results[0]!;
  }

  it("fails a server that settles a payment for a chain it never offered", async () => {
    const result = await run(false, true);
    const status = (id: string) => result.assertions.find((a) => a.id === id)?.status;
    expect(result.status).toBe("FAIL");
    expect(status("network-not-2xx")).toBe("FAIL");
    expect(status("network-other-chain-payto-unchanged")).toBe("FAIL");
    // The offered chain is untouched, which is why the old checks alone could not catch this.
    expect(status("network-payto-unchanged")).toBe("PASS");
    expect(status("asset-not-2xx")).toBe("PASS");
  });

  it("passes a server that checks the network", async () => {
    const result = await run(true, true);
    expect(result.status).toBe("PASS");
    expect(result.assertions.find((a) => a.id === "network-other-chain-payto-unchanged")?.status).toBe(
      "PASS",
    );
  });

  it("skips the second-chain checks when the config has no alternateNetwork", async () => {
    const result = await run(true, false);
    expect(result.status).toBe("PASS");
    expect(result.assertions.find((a) => a.id === "network-other-chain-payto-unchanged")?.status).toBe(
      "SKIP",
    );
  });
});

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
    const report = await runAgainstFacilitator(["FAC-06"], { doubleSpend: true });
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "again-payto-unchanged")?.status).toBe("FAIL");
  });
});

describe("facilitator verification and failures (FAC-03, FAC-04, FAC-07)", () => {
  it("pass for a facilitator that verifies correctly", async () => {
    const report = await runAgainstFacilitator(["FAC-03", "FAC-04", "FAC-07"]);
    expect(report.results.map((r) => [r.testId, r.status, r.warnings ?? []])).toEqual([
      ["FAC-03", "PASS", []],
      ["FAC-04", "PASS", []],
      ["FAC-07", "PASS", []],
    ]);
    expect(validateReport(report)).toEqual([]);
  });

  it("FAC-03 fails for a facilitator that approves everything", async () => {
    const report = await runAgainstFacilitator(["FAC-03"], { approveAll: true });
    const failed = report.results[0]!.assertions.filter((a) => a.status === "FAIL").map((a) => a.id);
    expect(report.results[0]!.status).toBe("FAIL");
    expect(failed).toContain("bad-signature-rejected");
    expect(failed).toContain("wrong-amount-rejected");
  });

  it("FAC-04 fails when /verify uses up the payment", async () => {
    const report = await runAgainstFacilitator(["FAC-04"], { verifyConsumes: true });
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "settle-succeeds")?.status).toBe("FAIL");
  });
});

describe("version, overpayment and not-yet-valid tests (SRV-05, SRV-07, SRV-12)", () => {
  it("pass for a server that rejects every payment", async () => {
    const report = await runAgainstMockServer(["SRV-05", "SRV-07", "SRV-12"]);
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["SRV-05", "PASS"],
      ["SRV-07", "PASS"],
      ["SRV-12", "PASS"],
    ]);
    expect(validateReport(report)).toEqual([]);
  });

  it("fail for a server that accepts anything", async () => {
    const report = await runAgainstMockServer(["SRV-05", "SRV-07", "SRV-12"], ["accept-payment"]);
    expect(report.results.map((r) => [r.testId, r.status])).toEqual([
      ["SRV-05", "FAIL"],
      ["SRV-07", "FAIL"],
      ["SRV-12", "FAIL"],
    ]);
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

  it("skips mock-facilitator tests when the config gives no way to script the mock", async () => {
    const { port } = await officialStack();
    const report = await runTests(["SRV-15", "SRV-16", "SRV-17", "SRV-18"].map(test), officialConfig(port));
    expect(report.results.map((r) => r.status)).toEqual(["SKIP", "SKIP", "SKIP", "SKIP"]);
    expect(report.results[0]!.skipReason).toMatch(/mockFacilitator\.controlUrl/);
  });
});

describe("audit fixes in the runner", () => {
  it("SRV-14 is an ERROR, not a PASS, when no request succeeds", async () => {
    const report = await runAgainstMockServer(["SRV-14"]);
    const result = report.results[0]!;
    expect(result.status).toBe("ERROR");
    expect(result.error?.message).toMatch(/some-success/);
  });

  it("waits waitForSettlementMs even on steps with no on-chain checks", async () => {
    const balances = new Map<string, bigint>([[PAYER, 1_000_000n]]);
    const port = await listen(fakeFacilitator(balances).fetch);
    const sleeps: number[] = [];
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
    await runTests([test("FAC-06")], config, {
      balanceOf: async (_asset, account) => balances.get(account.toLowerCase()) ?? 0n,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    // settle-first has no on-chain checks of its own, but its wait must still run.
    expect(sleeps).toEqual([1000, 1000]);
  });

  it("keeps a 2xx status when the body then stalls past the timeout", async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.write("partial");
      // never ends
    });
    const port = await new Promise<number>((resolve) =>
      server.listen(0, () => resolve((server.address() as AddressInfo).port)),
    );
    try {
      const def = {
        ...test("SRV-01"),
        input: {
          scenario: "stall",
          steps: [{ id: "stall", payment: { mode: "none" }, timeoutMs: 300, allowNoResponse: true }],
        },
        assertions: [
          {
            id: "not-2xx",
            target: "httpStatus",
            description: "not a success",
            expect: { notOneOf: [200] },
          },
        ],
      } as unknown as TestDefinition;
      const report = await runTests([def], serverConfig(port));
      expect(report.results[0]!.error?.message ?? "").toBe("");
      expect(report.results[0]!.status).toBe("FAIL");
      expect(report.results[0]!.assertions[0]!.actual).toBe(200);
    } finally {
      server.closeAllConnections();
      server.close();
    }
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

  // Pays the right amount to the right wallet, but the signature is junk.
  // validAfter and validBefore are JavaScript expressions over now (unix seconds).
  function junkClient(validAfter = "now - 600", validBefore = "now + 60"): string[] {
    const script = `(async () => {
      const url = process.env.X402_RESOURCE_URL;
      const first = await fetch(url);
      const offer = JSON.parse(Buffer.from(first.headers.get("payment-required"), "base64").toString()).accepts[0];
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        x402Version: 2,
        accepted: offer,
        payload: {
          signature: "0x" + "11".repeat(65),
          authorization: {
            from: "${PAYER}",
            to: offer.payTo,
            value: offer.amount,
            validAfter: String(${validAfter}),
            validBefore: String(${validBefore}),
            nonce: "0x" + require("node:crypto").randomBytes(32).toString("hex"),
          },
        },
      };
      const header = Buffer.from(JSON.stringify(payload)).toString("base64");
      await (await fetch(url, { headers: { "PAYMENT-SIGNATURE": header } })).text();
    })();`;
    return ["node", "-e", script];
  }

  it("fails CLI-01 for a client whose signature does not match the offer", async () => {
    const report = await runTests([test("CLI-01")], clientConfig(junkClient()));
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "signature-valid")?.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "pays-amount")?.status).toBe("PASS");
  }, 30_000);

  it("fails CLI-01 for a client that sends an expired or not-yet-valid payment", async () => {
    const expired = (await runTests([test("CLI-01")], clientConfig(junkClient("now - 600", "now - 10"))))
      .results[0]!;
    expect(expired.assertions.find((a) => a.id === "valid-before-open")?.status).toBe("FAIL");
    expect(expired.assertions.find((a) => a.id === "valid-after-started")?.status).toBe("PASS");

    const early = (await runTests([test("CLI-01")], clientConfig(junkClient("now + 300", "now + 600"))))
      .results[0]!;
    expect(early.assertions.find((a) => a.id === "valid-after-started")?.status).toBe("FAIL");
    expect(early.assertions.find((a) => a.id === "valid-before-open")?.status).toBe("PASS");
  }, 30_000);

  it("fails for a client that never pays", async () => {
    const report = await runTests([test("CLI-01")], clientConfig(["node", "-e", "process.exit(0)"]));
    const result = report.results[0]!;
    expect(result.status).toBe("FAIL");
    expect(result.assertions.find((a) => a.id === "payment-sent")?.status).toBe("FAIL");
  });
});
