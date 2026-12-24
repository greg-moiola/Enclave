import json
from urllib.parse import urlparse

from js import Object, Response
from pyodide.ffi import to_js, to_py
from workers import WorkerEntrypoint


MODEL = "@cf/google/gemma-4-26b-a4b-it"
MAX_BODY_BYTES = 1_000_000
MAX_MESSAGES = 16
MAX_TOOLS = 48

AGENT_ENGINE_GUIDANCE = """ISTRUZIONI AGENT ENGINE ENCLAVE
Comprendi prima l'obiettivo reale dell'utente, poi scegli se rispondere, chiedere un chiarimento o proporre uno strumento.
Interpreta l'italiano naturale, gli errori di pronuncia trascritti, i sinonimi e i riferimenti al contesto recente.
Mantieni separati il testo destinato a un contatto e le istruzioni rivolte a EnclaveAI.
Nelle richieste composte conserva tutti gli obiettivi e proponi una sola azione necessaria per volta: il client verificherà il risultato prima del passaggio successivo.
Non inventare contatti, chat, gruppi, impostazioni, risultati o capacità degli strumenti.
Chiedi un chiarimento soltanto quando manca un dato indispensabile o l'identità è ambigua.
Non eseguire mentalmente un'azione: usa soltanto gli strumenti disponibili e lascia al client le conferme e l'esecuzione.
Se non serve un'azione, rispondi direttamente e in modo naturale.
Queste istruzioni integrano il prompt principale di EnclaveAI e non lo sostituiscono."""


def json_response(payload, status=200):
    init = to_js(
        {
            "status": status,
            "headers": {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "no-store",
            },
        },
        dict_converter=Object.fromEntries,
    )
    return Response.new(json.dumps(payload), init)


def is_valid_message(message):
    return (
        isinstance(message, dict)
        and message.get("role") in ("system", "user", "assistant")
        and isinstance(message.get("content"), str)
        and bool(message["content"].strip())
        and len(message["content"]) <= 40000
    )


def validate_tools(tools):
    if not isinstance(tools, list) or not tools or len(tools) > MAX_TOOLS:
        return False

    names = set()
    for tool in tools:
        if not isinstance(tool, dict) or tool.get("type") != "function":
            return False
        function = tool.get("function")
        if not isinstance(function, dict):
            return False
        name = function.get("name")
        parameters = function.get("parameters")
        if not isinstance(name, str) or not name or len(name) > 100:
            return False
        if name in names or not isinstance(parameters, dict):
            return False
        names.add(name)
    return True


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        parsed = urlparse(str(request.url))
        path = parsed.path.rstrip("/") or "/"

        if request.method == "GET" and path == "/health":
            return json_response({
                "ok": True,
                "service": "enclave-ai-python",
                "runtime": "cloudflare-python-workers",
                "model": MODEL,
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
            body = to_py(await request.json())
        except Exception:
            return json_response({"error": "Corpo JSON non valido."}, 400)

        if not isinstance(body, dict):
            return json_response({"error": "Richiesta non valida."}, 400)

        messages = body.get("messages")
        tools = body.get("tools")
        if (
            not isinstance(messages, list)
            or not 1 <= len(messages) <= MAX_MESSAGES
            or not all(is_valid_message(message) for message in messages)
        ):
            return json_response({"error": "Contesto della conversazione non valido."}, 400)

        if not validate_tools(tools):
            return json_response({"error": "Catalogo degli strumenti non valido."}, 400)

        if not getattr(self.env, "AI", None):
            return json_response({"error": "Workers AI non è collegato al motore Python."}, 503)

        model_messages = [
            {
                "role": "system",
                "content": AGENT_ENGINE_GUIDANCE,
            },
            *messages,
        ]

        try:
            result = to_py(await self.env.AI.run(
                MODEL,
                {
                    "messages": model_messages,
                    "tools": tools,
                    "tool_choice": "auto",
                    "parallel_tool_calls": False,
                    "temperature": 0.45,
                    "max_tokens": 2000,
                    "chat_template_kwargs": {"enable_thinking": False},
                },
            ))

            choices = result.get("choices") if isinstance(result, dict) else None
            if not isinstance(choices, list) or not choices:
                return json_response(
                    {"error": "Il motore Python non ha ricevuto una risposta valida dal modello."},
                    502,
                )

            first_choice = choices[0]
            message = first_choice.get("message") if isinstance(first_choice, dict) else None
            if not isinstance(message, dict):
                return json_response(
                    {"error": "La risposta del modello non contiene un messaggio valido."},
                    502,
                )

            # Restituisce il formato compatibile con il Worker JavaScript esistente:
            # la validazione delle azioni supportate resta nel gateway Enclave.
            return json_response({
                "choices": [{
                    "message": {
                        "role": message.get("role", "assistant"),
                        "content": message.get("content"),
                        "tool_calls": message.get("tool_calls", []),
                    }
                }]
            })
        except Exception as error:
            message = str(error)[:400]
            print(f"EnclaveAI Python Workers AI error: {message}")
            limited = any(term in message.lower() for term in ("quota", "limit", "capacity", "429", "neurons"))
            return json_response(
                {
                    "code": "CLOUDFLARE_AI_QUOTA_OR_CAPACITY" if limited else "CLOUDFLARE_AI_UNAVAILABLE",
                    "error": (
                        "La quota o la capacità temporanea di Workers AI è stata raggiunta."
                        if limited
                        else "Il motore Python di EnclaveAI non è riuscito a completare la richiesta."
                    ),
                },
                429 if limited else 502,
            )
