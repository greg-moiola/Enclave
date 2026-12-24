import json
from urllib.parse import urlparse

from js import Object, Response
from pyodide.ffi import to_js
from workers import WorkerEntrypoint

from contracts import MAX_BODY_BYTES, validate_request


MODEL = "@cf/google/gemma-4-26b-a4b-it"

CORE_SYSTEM_PROMPT = """Sei il nucleo di ragionamento di EnclaveAI, l'assistente integrato in Enclave.
Comprendi l'obiettivo reale dell'utente prima di rispondere o proporre uno strumento.
Interpreta italiano naturale, sinonimi, errori di trascrizione, riferimenti al contesto e correzioni.
Mantieni distinti i messaggi destinati ai contatti dalle istruzioni rivolte all'assistente.
Per richieste composte conserva tutti gli obiettivi e pianifica passaggi ordinati.
Non inventare persone, chat, dati, risultati o capacità non presenti nel contesto e negli strumenti.
Chiedi chiarimenti quando manca un dato indispensabile o un riferimento è ambiguo.
Non dichiarare mai completata un'azione che non è stata realmente eseguita e verificata dal gateway.
Gli strumenti descrivono capacità disponibili, non autorizzazioni automatiche: rispetta conferme e limiti.
La memoria durevole non viene creata da questo servizio: usa soltanto il contesto esplicitamente fornito.
Se non serve un'azione, rispondi direttamente, in modo naturale e conciso.
Rispondi in italiano salvo diversa richiesta."""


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
    return Response.new(json.dumps(payload, ensure_ascii=False), init)


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        path = urlparse(str(request.url)).path.rstrip("/") or "/"

        if request.method == "GET" and path == "/health":
            return json_response({
                "ok": True,
                "service": "enclave-ai-core",
                "runtime": "cloudflare-python-workers",
                "model": MODEL,
                "contract": "v1",
            })

        if request.method != "POST" or path != "/v1/respond":
            return json_response({"error": "Endpoint non disponibile."}, 404)

        content_length = request.headers.get("Content-Length")
        if content_length:
            try:
                if int(content_length) > MAX_BODY_BYTES:
                    return json_response({"code": "BODY_TOO_LARGE", "error": "Richiesta troppo grande."}, 413)
            except ValueError:
                return json_response({"code": "INVALID_CONTENT_LENGTH", "error": "Dimensione della richiesta non valida."}, 400)

        try:
            body = (await request.json()).to_py()
        except Exception:
            return json_response({"code": "INVALID_JSON", "error": "Corpo JSON non valido."}, 400)

        valid, reason = validate_request(body)
        if not valid:
            return json_response({
                "code": reason,
                "error": "La richiesta non rispetta il contratto EnclaveAI Core.",
            }, 400)

        ai = getattr(self.env, "AI", None)
        if ai is None:
            return json_response({
                "code": "AI_BINDING_MISSING",
                "error": "Workers AI non è collegato a EnclaveAI Core.",
            }, 503)

        messages = [
            {"role": "system", "content": CORE_SYSTEM_PROMPT},
            *body["messages"],
        ]
        if body.get("mode") == "voice":
            messages.insert(1, {
                "role": "system",
                "content": "Questa richiesta arriva dalla voce: rispondi in italiano parlato, naturale e diretto. Preferisci frasi brevi, senza markdown, emoji o elenchi salvo necessità. Mantieni però tutte le informazioni importanti e usa gli strumenti quando l'intenzione dell'utente è chiara; non fingere di aver eseguito azioni.",
            })

        user_context = body.get("user_context") or {}
        if user_context:
            # Context is explicitly supplied by the authenticated gateway;
            # never infer identity or load private data inside this model worker.
            messages.insert(1, {
                "role": "system",
                "content": "CONTESTO AUTORIZZATO PER QUESTA RICHIESTA:\n"
                + json.dumps(user_context, ensure_ascii=False)[:12000],
            })

        payload = {
            "messages": messages,
            "temperature": 0.35,
            "max_tokens": 2400,
            "chat_template_kwargs": {"enable_thinking": False},
        }
        tools = body.get("tools")
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"
            payload["parallel_tool_calls"] = False

        try:
            result = (await ai.run(MODEL, payload)).to_py()
            choices = result.get("choices") if isinstance(result, dict) else None
            if not isinstance(choices, list) or not choices:
                return json_response({
                    "code": "MODEL_EMPTY_RESPONSE",
                    "error": "Il modello non ha restituito una risposta valida.",
                }, 502)

            message = choices[0].get("message") if isinstance(choices[0], dict) else None
            if not isinstance(message, dict):
                return json_response({
                    "code": "MODEL_INVALID_MESSAGE",
                    "error": "La risposta del modello non contiene un messaggio valido.",
                }, 502)

            return json_response({
                "ok": True,
                "service": "enclave-ai-core",
                "engine": "python",
                "model": MODEL,
                "choices": [{
                    "message": {
                        "role": message.get("role", "assistant"),
                        "content": message.get("content"),
                        "tool_calls": message.get("tool_calls", []),
                    }
                }],
            })
        except Exception as error:
            detail = str(error)[:350]
            print(f"EnclaveAI Core provider error: {detail}")
            limited = any(term in detail.lower() for term in ("quota", "limit", "capacity", "429", "neurons"))
            return json_response({
                "code": "AI_CAPACITY_LIMIT" if limited else "AI_PROVIDER_UNAVAILABLE",
                "error": "Capacità AI temporaneamente esaurita." if limited else "Il motore AI non è al momento disponibile.",
            }, 429 if limited else 502)
