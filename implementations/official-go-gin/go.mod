module github.com/adichaudhary/x402-conformance-lab/implementations/official-go-gin

go 1.24.0

// The official Go SDK at the pinned spec commit. scripts/run-local-stack.sh (with WITH_GO=1)
// checks x402-foundation/x402 out into upstream/ at the repo root.
replace github.com/x402-foundation/x402/go/v2 => ../../upstream/go

require (
	github.com/gin-gonic/gin v1.11.0
	github.com/x402-foundation/x402/go/v2 v2.14.0
)
