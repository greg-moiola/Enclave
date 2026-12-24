"""Bounded sequential action execution with verified outcomes and idempotency."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Awaitable, Callable


@dataclass(frozen=True)
class ToolResult:
    ok: bool
    output: dict[str, Any]
    verified: bool
    error_code: str | None = None


ToolAdapter = Callable[[dict[str, Any], str], Awaitable[ToolResult]]


@dataclass(frozen=True)
class ExecutionReport:
    status: str
    completed: tuple[dict[str, Any], ...]
    failed_step: int | None
    error_code: str | None


class ActionExecutor:
    """Executes only registered, authorized steps through injected trusted adapters.

    The model never supplies adapters or idempotency keys. Steps run sequentially;
    execution stops on the first failure or unverifiable result.
    """

    def __init__(self, adapters: dict[str, ToolAdapter], *, max_steps: int = 8):
        if not isinstance(adapters, dict):
            raise TypeError("ADAPTERS_MUST_BE_A_MAPPING")
        self._adapters = dict(adapters)
        self._max_steps = max(1, min(int(max_steps), 8))

    async def execute(
        self,
        steps: list[dict[str, Any]],
        *,
        request_id: str,
    ) -> ExecutionReport:
        if not isinstance(request_id, str) or not request_id.strip():
            return ExecutionReport("failed", (), None, "INVALID_REQUEST_ID")
        if not isinstance(steps, list) or not steps or len(steps) > self._max_steps:
            return ExecutionReport("failed", (), None, "INVALID_STEP_COUNT")

        completed: list[dict[str, Any]] = []
        for index, step in enumerate(steps):
            if not isinstance(step, dict) or set(step) != {"tool", "arguments"}:
                return ExecutionReport("failed", tuple(completed), index, "INVALID_PLAN_STEP")
            tool = step.get("tool")
            arguments = step.get("arguments")
            if not isinstance(tool, str) or not isinstance(arguments, dict):
                return ExecutionReport("failed", tuple(completed), index, "INVALID_TOOL_CALL")
            adapter = self._adapters.get(tool)
            if adapter is None:
                return ExecutionReport("failed", tuple(completed), index, "TOOL_ADAPTER_UNAVAILABLE")

            idempotency_key = f"{request_id}:{index}"
            try:
                result = await adapter(dict(arguments), idempotency_key)
            except Exception:
                return ExecutionReport("partially_completed" if completed else "failed",
                                       tuple(completed), index, "TOOL_EXECUTION_FAILED")
            if (not isinstance(result, ToolResult) or not result.ok or not result.verified\n                    or not isinstance(result.output, dict)):
                code = result.error_code if isinstance(result, ToolResult) else None
                return ExecutionReport("partially_completed" if completed else "failed",
                                       tuple(completed), index, code or "TOOL_RESULT_UNVERIFIED")
            completed.append({
                "tool": tool,
                "output": dict(result.output),
                "verified": True,
                "idempotency_key": idempotency_key,
            })

        return ExecutionReport("completed", tuple(completed), None, None)
