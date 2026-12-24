"""Agent loop: understand, plan, validate, and return without side effects."""
from __future__ import annotations

from enclave_ai.contracts import agent_response
from enclave_ai.engine.planner import PLANNER_SYSTEM_PROMPT, PlanError, parse_plan
from enclave_ai.models.gemma import Gemma4Provider, ModelError


class Agent:
    def __init__(self, ai_binding):
        self._model = Gemma4Provider(ai_binding)

    async def handle(self, request: dict) -> dict:
        messages = [{"role": "system", "content": PLANNER_SYSTEM_PROMPT}]
        messages.extend(request["context"][-8:])
        messages.append({"role": "user", "content": request["content"]})

        try:
            raw_plan = await self._model.generate(messages)
        except ModelError:
            return agent_response(
                request["request_id"],
                "failed",
                error={"code": "MODEL_PROVIDER_UNAVAILABLE", "retryable": True},
            )

        try:
            plan = parse_plan(raw_plan)
        except PlanError:
            return agent_response(
                request["request_id"],
                "failed",
                error={"code": "PLANNER_INVALID_OUTPUT", "retryable": False},
            )

        if plan["kind"] == "conversation":
            status = "completed"
            actions = []
        elif plan["kind"] == "clarification":
            status = "clarification_required"
            actions = []
        else:
            # A plan is only a proposal. Permission checks, confirmation and execution
            # belong to later deterministic layers and are deliberately not wired yet.
            status = "plan_ready"
            actions = plan["steps"]

        return agent_response(
            request["request_id"],
            status,
            answer=plan["answer"],
            plan={"kind": plan["kind"], "steps": actions},
            actions=[],
            engine={
                "model": "gemma-4",
                "tools_executed": 0,
                "plan_validated": True,
            },
        )
