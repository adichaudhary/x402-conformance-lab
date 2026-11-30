# Results

Every implementation we can run in CI, against every test for its role. These come from [this CI run](https://github.com/adichaudhary/x402-conformance-lab/actions/runs/46363505790) (commit `d45461f`, the alpha on main), on the local chain from [docs/LOCAL_CHAIN.md](LOCAL_CHAIN.md). The official SDKs are built from `x402-foundation/x402` at the pinned spec commit. The weekly [Conformance run](../.github/workflows/conformance.yml) workflow rebuilds this grid in its job summary.

Outside implementations will be added here after their maintainers have seen their results.

## Summary

All 27 tests pass for every official implementation. The ⚠️ marks are should-level warnings, which are places where the implementation and the spec text disagree on something the spec doesn't strictly require:

| Warning                                                                          | TypeScript                    | Python | Go     |
| -------------------------------------------------------------------------------- | ----------------------------- | ------ | ------ |
| SRV-04: payment header that isn't base64, or isn't JSON, gets 400                | 402                           | 402    | 400 ✅ |
| SRV-04: payment missing required fields gets 400                                 | 402                           | 402    | 402    |
| SRV-05: unknown `x402Version` (3 or 0) gets 400                                  | 402                           | 402    | 400 ✅ |
| SRV-17: facilitator down or erroring gets a 5xx                                  | 402                           | 402    | 402    |
| FAC-03: bad signature uses the spec's code `invalid_exact_evm_payload_signature` | `invalid_exact_evm_signature` |        |        |

The HTTP transport spec lists 400 for a malformed request. Live servers mostly send 402 (see [x402-foundation/x402#4145](https://github.com/x402-foundation/x402/issues/4145)), so this is a warning, not a failure. See items 2 and 3 in [SPEC_AUDIT.md](SPEC_AUDIT.md).

## Grid

### Servers

| Test                                                                                                | official-go-gin-local | official-python-fastapi-local | official-typescript-hono-local |
| --------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------- | ------------------------------ |
| **SRV-01** Unpaid request returns 402 with payment requirements                                     | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-02** Accepts entries have required fields, CAIP-2 networks, atomic amounts, and scheme extras | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-03** Valid payment returns paid content and a settlement receipt                              | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-04** Malformed payment returns no paid data                                                   | ✅ PASS ⚠️            | ✅ PASS ⚠️                    | ✅ PASS ⚠️                     |
| **SRV-05** Payment with an unknown protocol version is rejected                                     | ✅ PASS               | ✅ PASS ⚠️                    | ✅ PASS ⚠️                     |
| **SRV-06** Underpayment is rejected                                                                 | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-07** Overpayment is rejected                                                                  | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-08** Payment to the wrong wallet is rejected                                                  | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-09** Payment in the wrong token or on the wrong chain is rejected                             | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-10** Invalid or altered signatures are rejected                                               | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-11** Expired payment is rejected                                                              | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-12** Payment that is not valid yet is rejected                                                | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-13** Replaying a settled payment is rejected                                                  | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-14** Concurrent duplicate payments succeed at most once                                       | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-15** Invalid facilitator verification returns no paid data                                    | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-16** Settlement failure returns 402 and a failure receipt                                     | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |
| **SRV-17** No paid data when the facilitator is down or times out                                   | ✅ PASS ⚠️            | ✅ PASS ⚠️                    | ✅ PASS ⚠️                     |
| **SRV-18** Pending settlement is not reported as success                                            | ✅ PASS               | ✅ PASS                       | ✅ PASS                        |

### Facilitators

| Test                                                                             | local-facilitator |
| -------------------------------------------------------------------------------- | ----------------- |
| **FAC-01** Supported reports schemes, networks, extensions, and signers          | ✅ PASS           |
| **FAC-02** Verify approves a valid payment and identifies the payer              | ✅ PASS           |
| **FAC-03** Verify rejects invalid payments with the spec's error codes           | ✅ PASS ⚠️        |
| **FAC-04** Verify does not use up the payment                                    | ✅ PASS           |
| **FAC-05** Settlement moves exactly the right amount to exactly the right wallet | ✅ PASS           |
| **FAC-06** Settling the same payment twice fails the second time                 | ✅ PASS           |
| **FAC-07** Failure responses are correctly formatted                             | ✅ PASS           |

### Clients

| Test                                                                             | official-typescript-fetch-client |
| -------------------------------------------------------------------------------- | -------------------------------- |
| **CLI-01** Client pays the right amount to the right wallet with a fresh payment | ✅ PASS                          |
| **CLI-02** Client passes through server extension data                           | ✅ PASS                          |

- **local-facilitator** (@x402/core 2.32.0): 7 of 7 pass, 0 fail, 0 advisory fail, 0 skip, 0 error
- **official-go-gin-local** (x402/go/v2 @ x402-foundation/x402@e95b066): 18 of 18 pass, 0 fail, 0 advisory fail, 0 skip, 0 error
- **official-python-fastapi-local** (x402 (python) @ x402-foundation/x402@e95b066): 18 of 18 pass, 0 fail, 0 advisory fail, 0 skip, 0 error
- **official-typescript-fetch-client** (@x402/fetch 2.32.0): 2 of 2 pass, 0 fail, 0 advisory fail, 0 skip, 0 error
- **official-typescript-hono-local** (@x402/hono 2.32.0): 18 of 18 pass, 0 fail, 0 advisory fail, 0 skip, 0 error

Spec `e95b066`, suite 0.1.0-alpha.1. ⚠️ means the test passed with should-level warnings. Advisory failures are on tests where the spec is ambiguous. SKIP means the implementation lacks a feature the test needs. ERROR means our setup could not run the test, and it does not count against the implementation.
