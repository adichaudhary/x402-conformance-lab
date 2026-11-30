// Types mirroring schemas/test-definition.schema.json and schemas/test-result.schema.json.
// The JSON Schemas are the source of truth. Keep these in sync when the schemas change.

export type Role = "server" | "facilitator" | "client";
export type Severity = "critical" | "high" | "medium" | "low";
export type Priority = "P0" | "P1" | "P2";
export type Status = "PASS" | "FAIL" | "SKIP" | "ERROR";
export type AssertionLevel = "must" | "should";

export interface Expectation {
  equals?: unknown;
  equalsIgnoreCase?: string;
  notEquals?: unknown;
  oneOf?: unknown[];
  notOneOf?: unknown[];
  min?: number;
  max?: number;
  /** Whole number (or a string of digits) at least this value. Strings may use placeholders. */
  atLeast?: number | string;
  /** Whole number (or a string of digits) at most this value. Strings may use placeholders. */
  atMost?: number | string;
  pattern?: string;
  /** The value must be a network the implementation config declares in a network:* feature. */
  supportedNetwork?: boolean;
  /** Deep subset: every key in the expected object must be present with an equal (or deeper-included) value. */
  includes?: unknown;
  matchesSchema?:
    "PaymentRequired" | "PaymentPayload" | "SettlementResponse" | "VerifyResponse" | "SupportedResponse";
}

export interface Modification {
  path: string;
  op: "set" | "delete" | "add" | "subtract";
  value?: unknown;
}

export interface PaymentSpec {
  mode: "none" | "valid" | "modified" | "raw" | "replay";
  select?: { scheme?: string; network?: string; assetTransferMethod?: string };
  modifications?: Modification[];
  signing?: "after-modifications" | "before-modifications";
  signatureVariant?: "valid" | "flip-byte" | "different-key";
  rawHeader?: string;
  replayOf?: string;
}

export interface MockResponse {
  status?: number;
  body?: unknown;
  delayMs?: number;
  behavior?: "respond" | "timeout" | "connection-refused";
}

export interface MockFacilitatorScript {
  verify?: MockResponse;
  settle?: MockResponse;
  supported?: MockResponse;
}

/** What the suite's resource server offers a client under test (client role only). */
export interface ServeSpec {
  /** accepts[] entries to offer. Defaults to one exact EIP-3009 offer on eip155:31337. */
  accepts?: Record<string, unknown>[];
  /** Extensions object to advertise in PaymentRequired. */
  extensions?: Record<string, unknown>;
}

export interface Step {
  id: string;
  description?: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";
  path?: string;
  payment: PaymentSpec;
  concurrency?: number;
  waitForSettlementMs?: number;
  /** Overrides input.setup.mockFacilitator for this step. */
  mockFacilitator?: MockFacilitatorScript;
  /** Per-step request timeout. Defaults to the config's requestTimeoutMs. */
  timeoutMs?: number;
  /** Record a timeout or dropped connection as "no response" instead of a setup ERROR. */
  allowNoResponse?: boolean;
  /** Client role: what the suite's resource server offers for this run. */
  serve?: ServeSpec;
}

interface AssertionBase {
  id: string;
  description: string;
  step?: string;
  level?: AssertionLevel;
  precondition?: boolean;
}

export interface HttpStatusAssertion extends AssertionBase {
  target: "httpStatus";
  expect: Expectation;
}

export interface HeaderMatch {
  scheme?: string;
  networkNamespace?: string;
  assetTransferMethod?: string;
  /** Used when extra.assetTransferMethod is omitted. Requires assetTransferMethod. */
  defaultAssetTransferMethod?: string;
}

export interface HeaderAssertion extends AssertionBase {
  target: "header";
  name: string;
  present?: boolean;
  decode?: "none" | "base64json";
  path?: string;
  /** When set, path is an array and itemPath is checked on each matching element. */
  match?: HeaderMatch;
  itemPath?: string;
  expect?: Expectation;
  passIfAbsent?: boolean;
}

export interface BodyAssertion extends AssertionBase {
  target: "body";
  check:
    | "paidContentAbsent"
    | "paidContentPresent"
    | "json"
    | "configuredKinds"
    | "allKindsV2"
    | "challenge"
    | "challengeBodyMatches";
  path?: string;
  expect?: Expectation;
  passIfAbsent?: boolean;
}

export interface OnchainAssertion extends AssertionBase {
  target: "onchain";
  measure: "balanceDelta" | "authorizationUsed";
  account: string;
  asset?: string;
  /** offered (default): the chain of the selected requirements. alternate: the config's alternateNetwork. */
  chain?: "offered" | "alternate";
  expect: Expectation;
}

export interface ResponsesAssertion extends AssertionBase {
  target: "responses";
  /** What to count across every response of the step (more than one when concurrency > 1). */
  count: "success" | "paidContent" | "successReceipt";
  expect: Expectation;
}

export type Assertion =
  HttpStatusAssertion | HeaderAssertion | BodyAssertion | OnchainAssertion | ResponsesAssertion;

export interface TestDefinition {
  id: string;
  title: string;
  role: Role;
  specRef: string;
  additionalSpecRefs?: string[];
  specArea?: string;
  severity: Severity;
  priority: Priority;
  advisory: boolean;
  advisoryReason?: string;
  requires: string[];
  input: {
    scenario: string;
    setup?: {
      facilitator?: "mock" | "verifying" | "implementation";
      chain?: "local" | "testnet" | "none";
      payerFunding?: string;
      mockFacilitator?: MockFacilitatorScript;
    };
    steps: Step[];
  };
  expectedBehavior: string;
  assertions: Assertion[];
  notes?: string;
}

export interface AssertionResult {
  id: string;
  target: Assertion["target"];
  level: AssertionLevel;
  step?: string;
  description: string;
  status: Status;
  expected?: unknown;
  actual?: unknown;
  message?: string;
}

export interface TestResult {
  testId: string;
  title: string;
  role: Role;
  severity: Severity;
  advisory: boolean;
  specRef?: string;
  status: Status;
  durationMs: number;
  startedAt: string;
  assertions: AssertionResult[];
  warnings?: string[];
  skipReason?: string;
  error?: { message: string; stack?: string; step?: string };
}
