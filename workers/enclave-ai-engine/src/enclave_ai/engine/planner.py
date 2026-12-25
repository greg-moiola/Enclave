"""Structured intent planner. It proposes plans but never executes tools."""
from __future__ import annotations

import json
from typing import Any

from enclave_ai.engine.tool_registry import ToolArgumentsError, validate_tool_arguments

PLANNER_SYSTEM_PROMPT = """Sei il planner di EnclaveAI. Comprendi l'obiettivo dell'utente usando tutto il contesto.
Rispondi ESCLUSIVAMENTE con un singolo oggetto JSON valido, senza markdown o testo esterno.
Schema:
{
  "kind": "conversation" | "clarification" | "action_plan",
  "answer": "risposta naturale o singola domanda mirata",
  "steps": [
    {"tool": "nome_tool_catalogo", "arguments": {}, "reason": "motivo breve"}
  ]
}
Regole:
- Usa "conversation" per domande, spiegazioni e chiacchiere senza azioni nell'app.
- Usa "clarification" se manca un dato essenziale o il riferimento è ambiguo. Fai una sola domanda mirata e lascia steps vuoto.
- Usa "action_plan" solo quando l'utente vuole una o più azioni dentro Enclave.
- Per richieste composte, crea un passaggio per ogni azione nell'ordine logico e usa i riferimenti risolti dal contesto.
- I nomi tool consentiti sono: search_users, open_chat, prepare_message, send_message, create_reminder, create_calendar_event, delete_conversation.
- Argomenti richiesti: search_users(query); open_chat(recipient_name); prepare_message(recipient_name,message); send_message(recipient_name,message); create_reminder(title,when,details facoltativo); create_calendar_event(title,start_at,end_at facoltativo,details facoltativo,location facoltativo); delete_conversation(conversation_name).
- Non inventare tool, ID, destinatari, date o dati dell'app. Se un dato indispensabile non è noto, chiedilo.
- Non aggiungere mai campi oltre a quelli dello schema.
- Non dichiarare che un'azione è stata eseguita: stai solo preparando un piano.
- Rispondi nella lingua dell'utente. Sii naturale e conciso."""


class PlanError(ValueError):
    """Raised when model output cannot be converted into a safe plan."""


def _decode_single_plan_object(raw: str) -> dict[str, Any]:
    """Accept a JSON object even when the model wraps it in markdown or prose.

    The extracted object is still validated strictly below; this only removes
    presentation noise and never repairs or invents action arguments.
    """
    candidate = raw.strip()
    if candidate.startswith("```"):
        lines = candidate.splitlines()
        if len(lines) >= 3 and lines[-1].strip() == "```":
            candidate = "\n".join(lines[1:-1]).strip()

    start = candidate.find("{")
    if start < 0:
        raise PlanError("INVALID_PLAN_JSON")

    depth = 0
    in_string = False
    escaped = False
    end = -1
    for index in range(start, len(candidate)):
        char = candidate[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\\\":
                escaped = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                end = index + 1
                break

    if end < 0:
        raise PlanError("INVALID_PLAN_JSON")
    try:
        data = json.loads(candidate[start:end])
    except (TypeError, json.JSONDecodeError) as exc:
        raise PlanError("INVALID_PLAN_JSON") from exc
    if not isinstance(data, dict):
        raise PlanError("INVALID_PLAN_SHAPE")
    return data


def parse_plan(raw: str) -> dict[str, Any]:
    if not isinstance(raw, str) or not raw.strip():
        raise PlanError("EMPTY_PLAN")
    data = _decode_single_plan_object(raw)

    if not isinstance(data, dict):
        raise PlanError("INVALID_PLAN_SHAPE")
    if set(data) != {"kind", "answer", "steps"}:
        raise PlanError("INVALID_PLAN_FIELDS")

    kind = data.get("kind")
    if not isinstance(kind, str) or kind not in {"conversation", "clarification", "action_plan"}:
        raise PlanError("INVALID_PLAN_KIND")

    answer = data.get("answer")
    if not isinstance(answer, str) or not answer.strip() or len(answer) > 2_000:
        raise PlanError("INVALID_PLAN_ANSWER")

    steps = data.get("steps")
    if not isinstance(steps, list) or len(steps) > 8:
        raise PlanError("INVALID_PLAN_STEPS")

    normalized_steps = []
    for step in steps:
        if not isinstance(step, dict) or set(step) != {"tool", "arguments", "reason"}:
            raise PlanError("INVALID_PLAN_STEP")
        tool = step.get("tool")
        arguments = step.get("arguments")
        try:
            normalized_arguments = validate_tool_arguments(tool, arguments)
        except ToolArgumentsError as exc:
            raise PlanError(str(exc)) from exc
        reason = step.get("reason")
        if not isinstance(reason, str) or not reason.strip() or len(reason) > 300:
            raise PlanError("INVALID_STEP_REASON")
        normalized_steps.append({
            "tool": tool,
            "arguments": normalized_arguments,
            "reason": reason.strip(),
        })

    if kind in {"conversation", "clarification"} and normalized_steps:
        raise PlanError("NON_ACTION_PLAN_HAS_STEPS")
    if kind == "action_plan" and not normalized_steps:
        raise PlanError("EMPTY_ACTION_PLAN")

    return {"kind": kind, "answer": answer.strip(), "steps": normalized_steps}
