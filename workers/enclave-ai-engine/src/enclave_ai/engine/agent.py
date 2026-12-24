"""First vertical slice of the EnclaveAI agent loop."""
from __future__ import annotations

from enclave_ai.contracts import agent_response
from enclave_ai.models.gemma import Gemma4Provider, ModelError

SYSTEM_PROMPT = """Sei EnclaveAI, l'assistente personale integrato esclusivamente in Enclave.
Il tuo compito è capire l'intento, il contesto, i riferimenti e le correzioni dell'utente.
Non fingere di aver eseguito azioni: in questa versione non hai strumenti operativi.
Non inventare utenti, messaggi inviati, promemoria creati o dati dell'app.
Se manca un'informazione essenziale o il destinatario/oggetto è ambiguo, fai una sola domanda mirata.
Gestisci richieste composte distinguendo gli obiettivi, ma non dichiarare completate azioni non eseguite.
Rispondi nella lingua dell'utente, con naturalezza e in modo conciso."""


class Agent:
    def __init__(self, ai_binding):
        self._model = Gemma4Provider(ai_binding)

    async def handle(self, request: dict) -> dict:
        messages = [{"role": "system", "content": SYSTEM_PROMPT}]
        messages.extend(request["context"][-8:])
        messages.append({"role": "user", "content": request["content"]})

        try:
            answer = await self._model.generate(messages)
        except ModelError as exc:
            code = str(exc) if str(exc) else "MODEL_PROVIDER_UNAVAILABLE"
            return agent_response(
                request["request_id"],
                "failed",
                error={"code": code, "retryable": True},
            )

        return agent_response(
            request["request_id"],
            "completed",
            answer=answer,
            actions=[],
            engine={"model": "gemma-4", "tools_executed": 0},
        )
