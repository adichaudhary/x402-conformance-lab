"""The official x402 Python server (FastAPI middleware), set up like the upstream
examples/python/servers/fastapi example, but on the local Anvil chain with TestUSDC
so paid tests can run.

Needs the official package at the pinned commit (scripts/run-local-stack.sh with
WITH_PYTHON=1 installs it):  pip install -e "upstream/python/x402[fastapi,evm]" uvicorn

Env:
  X402_LOCAL_TOKEN   TestUSDC address (default: first deploy on a fresh Anvil)
  X402_LOCAL_PAY_TO  where payments go (default: Anvil account 2)
  FACILITATOR_URL    default http://localhost:4023, the suite's mock facilitator
  PORT               default 4031
"""

import os

import uvicorn
from fastapi import FastAPI
from x402.http import FacilitatorConfig, HTTPFacilitatorClient, PaymentOption
from x402.http.middleware.fastapi import PaymentMiddlewareASGI
from x402.http.types import RouteConfig
from x402.mechanisms.evm.exact import ExactEvmServerScheme
from x402.schemas import AssetAmount, Network
from x402.server import x402ResourceServer

TOKEN = os.getenv("X402_LOCAL_TOKEN", "0x5FbDB2315678afecb367f032d93F642f64180aa3")
PAY_TO = os.getenv("X402_LOCAL_PAY_TO", "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC")
FACILITATOR_URL = os.getenv("FACILITATOR_URL", "http://localhost:4023")
PORT = int(os.getenv("PORT", "4031"))
NETWORK: Network = "eip155:31337"

app = FastAPI()

server = x402ResourceServer(HTTPFacilitatorClient(FacilitatorConfig(url=FACILITATOR_URL)))
server.register(NETWORK, ExactEvmServerScheme())

routes = {
    "GET /weather": RouteConfig(
        accepts=[
            PaymentOption(
                scheme="exact",
                pay_to=PAY_TO,
                price=AssetAmount(amount="10000", asset=TOKEN, extra={"name": "USDC", "version": "2"}),
                network=NETWORK,
            ),
        ],
        mime_type="application/json",
        description="Weather data",
    ),
}
app.add_middleware(PaymentMiddlewareASGI, routes=routes, server=server)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/weather")
async def weather() -> dict[str, object]:
    return {"report": {"weather": "sunny", "temperature": 70}}


if __name__ == "__main__":
    print(f"Official x402 Python FastAPI server on http://localhost:{PORT}/weather (facilitator {FACILITATOR_URL})")
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
