// The official x402 Go server (Gin middleware), set up like the upstream
// examples/go/servers/gin example, but on the local Anvil chain with TestUSDC
// so paid tests can run.
//
// Run from this folder (CI does): go mod tidy && go run .
//
// Env:
//
//	X402_LOCAL_TOKEN   TestUSDC address (default: first deploy on a fresh Anvil)
//	X402_LOCAL_PAY_TO  where payments go (default: Anvil account 2)
//	FACILITATOR_URL    default http://localhost:4023, the suite's mock facilitator
//	PORT               default 4041
package main

import (
	"fmt"
	"net/http"
	"os"
	"time"

	ginfw "github.com/gin-gonic/gin"
	x402 "github.com/x402-foundation/x402/go/v2"
	x402http "github.com/x402-foundation/x402/go/v2/http"
	ginmw "github.com/x402-foundation/x402/go/v2/http/gin"
	evm "github.com/x402-foundation/x402/go/v2/mechanisms/evm/exact/server"
)

func env(name, fallback string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return fallback
}

func main() {
	token := env("X402_LOCAL_TOKEN", "0x5FbDB2315678afecb367f032d93F642f64180aa3")
	payTo := env("X402_LOCAL_PAY_TO", "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC")
	facilitatorURL := env("FACILITATOR_URL", "http://localhost:4023")
	port := env("PORT", "4041")
	network := x402.Network("eip155:31337")

	ginfw.SetMode(ginfw.ReleaseMode)
	r := ginfw.New()

	facilitatorClient := x402http.NewHTTPFacilitatorClient(&x402http.FacilitatorConfig{URL: facilitatorURL})

	routes := x402http.RoutesConfig{
		"GET /weather": {
			Accepts: x402http.PaymentOptions{
				{
					Scheme: "exact",
					Price: map[string]interface{}{
						"amount": "10000",
						"asset":  token,
						"extra":  map[string]interface{}{"name": "USDC", "version": "2"},
					},
					Network: network,
					PayTo:   payTo,
				},
			},
			Description: "Weather data",
			MimeType:    "application/json",
		},
	}

	r.GET("/health", func(c *ginfw.Context) {
		c.JSON(http.StatusOK, ginfw.H{"status": "ok"})
	})

	r.Use(ginmw.X402Payment(ginmw.Config{
		Routes:      routes,
		Facilitator: facilitatorClient,
		Schemes:     []ginmw.SchemeConfig{{Network: network, Server: evm.NewExactEvmScheme()}},
		Timeout:     30 * time.Second,
	}))

	r.GET("/weather", func(c *ginfw.Context) {
		c.JSON(http.StatusOK, ginfw.H{"weather": "sunny", "temperature": 70})
	})

	fmt.Printf("Official x402 Go Gin server on http://localhost:%s/weather (facilitator %s)\n", port, facilitatorURL)
	if err := r.Run(":" + port); err != nil {
		fmt.Printf("Error starting server: %v\n", err)
		os.Exit(1)
	}
}
