# Outreach drafts

Drafts for the design partner plan in RFC section 9. Sent 2026-11-04 from @adichaudhary, no assignees.

---

## x402 maintainers + spec questions (issue; Discussions are off on that repo)

Sent: https://github.com/x402-foundation/x402/issues/4145

**Title:** Open-source conformance suite for x402 V2, plus 5 spec questions

Hi all. We're a student team at Purdue building an open-source conformance suite for x402 V2. It tests servers, clients, and facilitators against the spec, with a focus on failure cases like underpayment, replay, and failed settlement. Every test links to a line range in `specs/` at a pinned commit (e95b066).

While mapping tests to the spec we found a few spots we couldn't resolve. One example: the HTTP transport says a malformed payment gets 400, but the TypeScript server returns 402. The full list is in our spec audit [link].

Would you look at those questions? We'd also love to run the alpha against the official TypeScript, Python, and Go packages and share results with you first.

---

## x402-rs (Rust)

Sent: https://github.com/x402-rs/x402-rs/issues/144

Hi. We're building an open-source conformance suite for x402 V2 at Purdue, and we'd like x402-rs to be one of our first outside implementations.

The suite plays the client and facilitator against your server, then checks things like underpayment, wrong recipient, expired authorizations, and replayed payments. Results include on-chain balance checks on a local Anvil chain.

Would you run our alpha against x402-rs and tell us what breaks, in our tool or yours? You'd see results privately before anything is published, and you'd get credit in the compatibility grid. Alpha lands around week 10. Repo: [link]

---

## x402-rails (Quicknode)

Sent: https://github.com/quiknode-labs/x402-rails/issues/25

Hi. We're a Purdue team building an open-source conformance suite for x402 V2, and we'd like to include x402-rails.

Rails middleware is a good test of the server side. Our suite checks that a server returns 402 with a valid PAYMENT-REQUIRED header, rejects bad payments, and never serves paid content when the facilitator fails or times out. We inject those faults with a mock facilitator.

Would you be open to running our alpha against x402-rails? You'd see results privately first, we'd tell you about any failure before publishing, and you'd get credit in the grid. Repo: [link]

---

## Mogami (Java library and facilitator)

Sent: https://github.com/mogami-tech/x402-facilitator/issues/172

Hi. We're building an open-source conformance suite for x402 V2 at Purdue. Mogami is interesting to us because it covers two roles: a Java library and a facilitator.

For the facilitator we'd check /supported, that /verify doesn't consume a payment, that settlement moves exactly the required amount to payTo, and that settling twice fails. For the library we'd run the server tests.

Could we run our alpha against your public test endpoint and share the results with you privately before anything goes public? You'd get credit in the compatibility grid. Repo: [link]

---

## PayAI (facilitator)

Sent: https://github.com/PayAINetwork/x402-solana/issues/64

Hi. We're a Purdue team building an open-source conformance suite for x402 V2. We'd like to include PayAI's facilitator in our first round of testing.

The facilitator tests cover /supported, /verify, and /settle. Examples: verify approves a valid payment without consuming it, invalid payments get the right error code, settlement sends exactly the required amount to payTo, and a second settle of the same payment fails.

Would you be OK with us running the alpha against your public test endpoint? You'd see results privately first and get credit in the grid. Happy to adjust anything that doesn't fit how you operate. Repo: [link]

---

## Dexter (facilitator)

Sent: https://github.com/Dexter-DAO/dexter-x402-sdk/issues/97

Hi. We're building an open-source conformance suite for x402 V2 at Purdue, and we'd like Dexter to be one of the facilitators we test against.

We check the facilitator API end to end: /supported lists what you actually accept, /verify is read-only, settlement moves the exact amount, and double settlement fails. Each test links to the spec line it checks, so any failure points at something concrete.

Could we run our alpha against your public test endpoint? Results go to you privately before anything is published, and you'd get credit in the compatibility grid. Feedback on the tests themselves is just as welcome. Repo: [link]

---

## Corbits (facilitator)

Sent: https://github.com/faremeter/faremeter/issues/177

Hi. We're a Purdue team building an open-source conformance suite for x402 V2. Corbits is on our list of facilitators with public test endpoints, and we'd like to include you.

The suite sends test payments on a testnet and checks /supported, /verify, and /settle against the spec. That includes failure formats, unsupported networks, and replayed settlements.

Would you be willing to let us run the alpha against your test endpoint and tell us where our tests are wrong? You'd see results privately first, we'd flag any failure before publishing, and you'd get credit in the grid. Repo: [link]

---

## Alpha: reply to GenTech Labs and minia2auk (comment on x402-foundation/x402#4145)

Not sent yet.

Thanks @ProtoJay4789 and @minia2auk. Your answers changed the suite, so here's what we did with them, plus the alpha.

**Alpha:** [v0.1.0-alpha.1](https://github.com/adichaudhary/x402-conformance-lab/releases/tag/v0.1.0-alpha.1). It has 27 tests across servers, facilitators, and clients, and all of them pass against the official TypeScript server, facilitator, and client. The official Python and Go servers also run every server test in CI. Results grid: [docs/RESULTS.md](https://github.com/adichaudhary/x402-conformance-lab/blob/main/docs/RESULTS.md).

**What came from this thread:**

- 400 vs 402 for a malformed payment or an unknown `x402Version` is now a should-level check. It shows as a warning, not a failure. Your data plus the 160-route sample made it clear that 402 is what servers actually do, and the spec question stays open.
- Overpayment (SRV-07) is advisory, because `scheme_exact_evm.md` says "meet" while the error list says "exactly". A server that accepts more doesn't fail.
- SRV-01 now checks that a 402 is a real challenge. It needs `PAYMENT-REQUIRED` or a body with `accepts[]`, and when both are present, the body must match the header field for field (should-level). That's minia2auk's first suggestion.
- Still to add: charge-then-redirect (a trailing-slash URL that settles and then returns a 307 with no content), and a garbage header burning replay state before a valid payment.

**Running it against your gateway:** `configs/implementations/example-production-server.json` is a template that's safe for production. With no wallet and no local chain, only SRV-01, SRV-02 and SRV-04 run. They send unpaid and malformed requests, and never sign or move money.

```
git clone https://github.com/adichaudhary/x402-conformance-lab && cd x402-conformance-lab && npm install
npm run cli -- run --config my-gateway.json
```

If you run it, we'd like to see the report (or just what looked wrong). You'll see your results before anything is published, and you get credit in the grid. Or, if you're OK with it, we can run those three tests against your public routes ourselves and send you the report first.
