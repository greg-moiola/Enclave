"""Deterministic policy layer. The model never grants permissions."""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ToolPolicy:
    name: str
    risk: str
    permission: str
    confirmation_required: bool


# Server-owned catalogue. No model- or browser-created tool definitions.
TOOL_POLICIES: dict[str, ToolPolicy] = {
    "search_users": ToolPolicy("search_users", "low", "users.read", False),
    "open_chat": ToolPolicy("open_chat", "low", "chats.open", False),
    "prepare_message": ToolPolicy("prepare_message", "low", "messages.draft", False),
    "send_message": ToolPolicy("send_message", "medium", "messages.send", True),
    "create_reminder": ToolPolicy("create_reminder", "medium", "reminders.write", True),
    "create_calendar_event": ToolPolicy("create_calendar_event", "medium", "calendar.write", True),
    "delete_conversation": ToolPolicy("delete_conversation", "high", "conversations.delete", True),
}


@dataclass(frozen=True)
class PolicyDecision:
    allowed: bool
    requires_confirmation: bool
    requires_clarification: bool
    reason: str


def evaluate_tool(
    tool_name: str,
    granted_permissions: set[str] | frozenset[str],
    *,
    target_is_unambiguous: bool,
    explicit_confirmation: bool = False,
) -> PolicyDecision:
    policy = TOOL_POLICIES.get(tool_name)
    if policy is None:
        return PolicyDecision(False, False, False, "TOOL_NOT_REGISTERED")

    # Resolve the target before asking for a permission: do not request access
    # for an action whose intended recipient or object is not yet known.
    if not target_is_unambiguous:
        return PolicyDecision(False, False, True, "TARGET_AMBIGUOUS")

    if policy.permission not in granted_permissions:
        return PolicyDecision(False, False, False, "PERMISSION_NOT_GRANTED")

    if policy.confirmation_required and not explicit_confirmation:
        return PolicyDecision(False, True, False, "CONFIRMATION_REQUIRED")

    return PolicyDecision(True, False, False, "ALLOWED")
