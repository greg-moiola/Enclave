import json
import time
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint

from agent import (
    MODEL_ID,
    CHAT_TOOLS,
    build_system_prompt,
    classify_provider_error,
    normalize_completion,
    validate_messages,
)


MAX_BODY_BYTES = 160_000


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
        parsed = urlparse(str(request.url))
        path = parsed.path.rstrip("/") or "/"

        if request.method == "GET" and path == "/health":
            return json_response({
                "ok": True,
                "service": "enclave-ai-agent",
                "runtime": "cloudflare-python-workers",
                "model": MODEL_ID,
            })

        if request.method != "POST" or path != "/v1/infer":
            return json_response({"error": "Endpoint non disponibile."}, 404)

        content_length = request.headers.get("Content-Length")
        if content_length:
            try:
                if int(content_length) > MAX_BODY_BYTES:
                    return json_response({"error": "Richiesta troppo grande."}, 413)
            except ValueError:
                return json_response({"error": "Dimensione della richiesta non valida."}, 400)

        try:
            body = await request.json()
        except Exception:
            return json_response({"error": "Corpo JSON non valido."}, 400)

        if not isinstance(body, dict):
            return json_response({"error": "Richiesta non valida."}, 400)

        messages = body.get("messages")
        if not validate_messages(messages):
            return json_response({"error": "Contesto della conversazione non valido."}, 400)

        context = body.get("context")
        if not isinstance(context, dict):
            context = {}

        if not getattr(self.env, "AI", None):
            return json_response({"error": "Workers AI non è collegato al motore Python."}, 503)

        model_messages = [
            {"role": "system", "content": build_system_prompt(context)},
            *messages,
        ]

        try:
            inference_started = time.perf_counter()
            raw_result = await self.env.AI.run(
                MODEL_ID,
                {
                    "messages": model_messages,
                    "tools": CHAT_TOOLS,
                    "tool_choice": "auto",
                    "parallel_tool_calls": False,
                    "temperature": 0.45,
                    "top_p": 0.9,
                    "max_completion_tokens": 2000,
                },
            )
            inference_ms = round((time.perf_counter() - inference_started) * 1000)
            print(f"EnclaveAI inference completed in {inference_ms} ms")
            result = raw_result.to_py() if hasattr(raw_result, "to_py") else raw_result
            return json_response(normalize_completion(result))
        except Exception as error:
            status, code, message = classify_provider_error(error)
            print(f"EnclaveAI Python Agent error [{code}]: {str(error)[:300]}")
            return json_response({"error": message, "code": code}, status)
