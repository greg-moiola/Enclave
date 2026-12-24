"""Private Cloudflare Python Worker entry point for EnclaveAI."""
import hmac
import json

from workers import WorkerEntrypoint, Response

from enclave_ai.contracts import ContractError, agent_response, validate_agent_request
from enclave_ai.engine.agent import Agent


def json_response(payload, status=200):
    return Response(
        json.dumps(payload, ensure_ascii=False),
        status=status,
        headers={
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        },
    )


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        path = request.url.split("?", 1)[0]
        method = request.method.upper()

        if method == "GET" and path.endswith("/health"):
            return json_response({
                "ok": True,
                "service": "enclave-ai-engine",
                "state": "ready",
                "api_version": "2026-12-24",
            })

        if method != "POST" or not path.endswith("/internal/v1/agent"):
            return json_response({"error": {"code": "NOT_FOUND"}}, 404)

        expected = getattr(self.env, "GATEWAY_SHARED_SECRET", None)
        supplied = request.headers.get("x-enclave-gateway-secret")
        if not expected or not supplied or not hmac.compare_digest(str(supplied), str(expected)):
            return json_response({"error": {"code": "INTERNAL_AUTH_REQUIRED"}}, 401)

        try:
            payload = await request.json()
            validated = validate_agent_request(payload)
        except ContractError as exc:
            return json_response({"error": {"code": "INVALID_REQUEST", "message": str(exc)}}, 400)
        except Exception:
            return json_response({"error": {"code": "INVALID_JSON"}}, 400)

        try:
            agent = Agent(self.env.AI)
            result = await agent.handle(validated)
            return json_response(result)
        except Exception:
            return json_response(
                agent_response(
                    validated["request_id"],
                    "failed",
                    error={"code": "ENGINE_INTERNAL_ERROR", "retryable": True},
                ),
                500,
            )
