"""Agent loop: understand, assemble context, authorize, and never fake execution."""
from __future__ import annotations

import json

from enclave_ai.contracts import agent_response
from enclave_ai.directory import resolve_recipient
from enclave_ai.engine.context import ContextError, build_context
from enclave_ai.engine.executor import ActionExecutor
from enclave_ai.engine.planner import PLANNER_SYSTEM_PROMPT, PlanError, parse_plan
from enclave_ai.models.gemma import Gemma4Provider, ModelError
from enclave_ai.security.authorization import authorize_plan


class Agent:
    def __init__(self, ai_binding, *, tool_adapters=None):
        self._model = Gemma4Provider(ai_binding)
        self._executor = ActionExecutor(tool_adapters) if tool_adapters is not None else None

    async def handle(self, request: dict) -> dict:
        try:
            context = build_context(request.get("context", []), request["content"])
        except ContextError as exc:
            return agent_response(
                request["request_id"],
                "failed",
                error={"code": str(exc), "retryable": False},
            )

        messages = [{"role": "system", "content": PLANNER_SYSTEM_PROMPT}]
        messages.extend(context.messages)
        messages.append({"role": "user", "content": request["content"]})

        try:
            approved_plan = request.get("approved_plan")
            if approved_plan is not None:
                # This path is reachable only through the authenticated Gateway's
                # private Service Binding after its Durable Object consumed approval.
                # Recipient UIDs are re-resolved against the current trusted directory below.
                frozen_steps = []
                for item in approved_plan:
                    frozen = dict(item)
                    arguments = dict(frozen["arguments"])
                    if frozen["tool"] in {"open_chat", "prepare_message", "send_message"}:
                        arguments.pop("recipient_uid", None)
                    frozen["arguments"] = arguments
                    frozen_steps.append(frozen)
                raw_plan = json.dumps({
                    "kind": "action_plan",
                    "answer": "Piano approvato dall'utente.",
                    "steps": frozen_steps,
                }, ensure_ascii=False)
            else:
                raw_plan = await self._model.generate(messages)
        except ModelError:
            return agent_response(
                request["request_id"],
                "failed",
                error={"code": "MODEL_PROVIDER_UNAVAILABLE", "retryable": True},
            )

        planner_retries = 0
        try:
            plan = parse_plan(raw_plan)
        except PlanError:
            # One constrained formatting recovery. The model must preserve its
            # original intent and may not add recipients, dates, tools or arguments.
            # Strict parse/authorization still runs on the recovered output.
            if request.get("approved_plan") is not None:
                return agent_response(
                    request["request_id"],
                    "failed",
                    error={"code": "PLANNER_INVALID_OUTPUT", "retryable": False},
                )
            repair_messages = [
                *messages,
                {"role": "assistant", "content": raw_plan[:8_000]},
                {
                    "role": "user",
                    "content": (
                        "Riformatta la tua risposta precedente come un singolo oggetto JSON "
                        "valido conforme ESATTAMENTE allo schema e alle regole del system prompt. "
                        "Mantieni lo stesso intento. Non aggiungere né indovinare strumenti, "
                        "destinatari, date o argomenti. Se un dato manca, usa clarification. "
                        "Restituisci soltanto JSON."
                    ),
                },
            ]
            try:
                raw_plan = await self._model.generate(repair_messages)
                planner_retries = 1
                plan = parse_plan(raw_plan)
            except ModelError:
                return agent_response(
                    request["request_id"],
                    "failed",
                    error={"code": "MODEL_PROVIDER_UNAVAILABLE", "retryable": True},
                )
            except PlanError:
                return agent_response(
                    request["request_id"],
                    "failed",
                    error={"code": "PLANNER_INVALID_OUTPUT", "retryable": False},
                )

        actions = []
        tools_executed = 0
        if plan["kind"] == "conversation":
            status = "completed"
            steps = []
        elif plan["kind"] == "clarification":
            status = "clarification_required"
            steps = []
        else:
            # Permissions are injected only by trusted server-side identity/storage.
            # No client field can grant itself access or confirmation.
            permissions = request.get("granted_permissions", [])
            if not isinstance(permissions, (list, tuple, set, frozenset)) or not all(
                isinstance(value, str) for value in permissions
            ):
                return agent_response(
                    request["request_id"],
                    "failed",
                    error={"code": "INVALID_PERMISSION_CONTEXT", "retryable": False},
                )
            resolved_steps = []
            directory = request.get("directory_candidates", [])
            for step in plan["steps"]:
                prepared = {"tool": step["tool"], "arguments": dict(step["arguments"]), "reason": step["reason"]}
                if step["tool"] in {"open_chat", "prepare_message", "send_message"}:
                    match = resolve_recipient(prepared["arguments"].get("recipient_name", ""), directory)
                    if match.status != "resolved":
                        status = "clarification_required"
                        answer = (
                            "Ho trovato più contatti compatibili. Puoi indicarmi il nome completo o l'Enclave ID?"
                            if match.status == "ambiguous"
                            else "Non riesco a identificare con certezza questo contatto tra quelli disponibili. Puoi indicarmi il nome completo o l'Enclave ID?"
                        )
                        resolved_steps = []
                        break
                    prepared["arguments"]["recipient_uid"] = match.uid
                resolved_steps.append(prepared)
            else:
                confirmed = request.get("confirmed_step_ids", [])
                if not isinstance(confirmed, (list, tuple, set, frozenset)) or not all(
                    isinstance(value, str) for value in confirmed
                ):
                    return agent_response(
                        request["request_id"],
                        "failed",
                        error={"code": "INVALID_CONFIRMATION_CONTEXT", "retryable": False},
                    )
                authorization = authorize_plan(
                    resolved_steps,
                    set(permissions),
                    confirmed_step_ids=set(confirmed),
                )
                status = "plan_ready" if authorization.status == "authorized" else authorization.status
                steps = resolved_steps if status in {
                    "plan_ready", "permission_required", "awaiting_confirmation"
                } else []
            if status == "clarification_required":
                steps = []
            if status == "plan_ready" and self._executor is not None:
                report = await self._executor.execute(
                    [{"tool": step["tool"], "arguments": step["arguments"]} for step in resolved_steps],
                    request_id=request["request_id"],
                )
                actions = list(report.completed)
                tools_executed = len(actions)
                status = report.status
                if status == "completed":
                    answer = "Ho completato le azioni richieste e verificato i risultati."
                elif status == "partially_completed":
                    answer = "Ho completato alcuni passaggi, ma un'operazione successiva non è riuscita. Mi sono fermato per sicurezza."
                else:
                    answer = "Non sono riuscito a completare l'operazione. Non la considero eseguita."
            elif status == "plan_ready":
                answer = "Ho preparato il piano. Non ho ancora eseguito nessuna azione."
            elif status == "permission_required":
                answer = "Questa azione richiede un'autorizzazione che al momento non risulta concessa."
            elif status == "awaiting_confirmation":
                answer = "Ho preparato l'azione. Prima di procedere, mi serve la tua conferma."
            elif status == "clarification_required":
                answer = "Devo identificare con certezza il destinatario o l'elemento prima di poter procedere."
            else:
                answer = plan["answer"]

        return agent_response(
            request["request_id"],
            status,
            answer=plan["answer"] if plan["kind"] != "action_plan" else answer,
            plan={"kind": plan["kind"], "steps": steps},
            actions=actions,
            engine={
                "model": "gemma-4",
                "tools_executed": tools_executed,
                "plan_validated": True,
                "authorization_checked": plan["kind"] == "action_plan",
                "authorization_reason": authorization.reason if plan["kind"] == "action_plan" and "authorization" in locals() else None,
                "context_messages": len(context.messages),
                "planner_retries": planner_retries,
            },
        )
