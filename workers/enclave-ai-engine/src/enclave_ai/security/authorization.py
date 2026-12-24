"""Deterministic authorization gate for validated planner proposals."""
from __future__ import annotations

from dataclasses import dataclass

from enclave_ai.security.policy import evaluate_tool


@dataclass(frozen=True)
class AuthorizationResult:
    status: str
    steps: list[dict]
    blocked_step: int | None
    reason: str | None


def authorize_plan(
    steps: list[dict],
    granted_permissions: set[str] | frozenset[str],
    *,
    confirmed_step_ids: set[str] | frozenset[str] = frozenset(),
) -> AuthorizationResult:
    """Authorize proposals only; this function never invokes an application tool."""
    if not isinstance(steps, list) or not steps:
        return AuthorizationResult("failed", [], None, "EMPTY_ACTION_PLAN")

    approved: list[dict] = []
    for index, step in enumerate(steps):
        if not isinstance(step, dict) or not isinstance(step.get("tool"), str):
            return AuthorizationResult("failed", [], index, "INVALID_PLAN_STEP")

        tool = step["tool"]
        args = step.get("arguments")
        if not isinstance(args, dict):
            return AuthorizationResult("failed", [], index, "INVALID_TOOL_ARGUMENTS")

        # A display name is not a resolved app identity. Recipient-bearing actions
        # stay blocked until the Enclave directory adapter resolves a unique UID.
        target_is_unambiguous = True
        if tool in {"open_chat", "prepare_message", "send_message"}:
            target_is_unambiguous = isinstance(args.get("recipient_uid"), str) and bool(
                args["recipient_uid"].strip()
            )

        step_id = str(index)
        decision = evaluate_tool(
            tool,
            granted_permissions,
            target_is_unambiguous=target_is_unambiguous,
            explicit_confirmation=step_id in confirmed_step_ids,
        )
        if decision.requires_clarification:
            return AuthorizationResult(
                "clarification_required", approved, index, decision.reason
            )
        if decision.reason == "PERMISSION_NOT_GRANTED":
            return AuthorizationResult(
                "permission_required", approved, index, decision.reason
            )
        if decision.requires_confirmation:
            return AuthorizationResult(
                "awaiting_confirmation", approved, index, decision.reason
            )
        if not decision.allowed:
            return AuthorizationResult("failed", approved, index, decision.reason)

        approved.append(step)

    return AuthorizationResult("authorized", approved, None, None)
