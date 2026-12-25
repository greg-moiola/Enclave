"""Server-owned tool definitions and strict proposal validation.

This registry describes capabilities; it does not execute them.
"""
from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ToolDefinition:
    name: str
    required: frozenset[str]
    optional: frozenset[str]
    max_lengths: dict[str, int]


TOOL_REGISTRY = {
    "search_users": ToolDefinition(
        "search_users", frozenset({"query"}), frozenset(), {"query": 160}
    ),
    "open_chat": ToolDefinition(
        "open_chat", frozenset({"recipient_name"}), frozenset(), {"recipient_name": 120}
    ),
    "prepare_message": ToolDefinition(
        "prepare_message",
        frozenset({"recipient_name", "message"}),
        frozenset(),
        {"recipient_name": 120, "message": 4_000},
    ),
    "send_message": ToolDefinition(
        "send_message",
        frozenset({"recipient_name", "message"}),
        frozenset(),
        {"recipient_name": 120, "message": 4_000},
    ),
    "create_reminder": ToolDefinition(
        "create_reminder",
        frozenset({"title", "when"}),
        frozenset({"details"}),
        {"title": 180, "when": 180, "details": 1_000},
    ),
    "create_calendar_event": ToolDefinition(
        "create_calendar_event",
        frozenset({"title", "start_at"}),
        frozenset({"end_at", "details", "location"}),
        {"title": 180, "start_at": 180, "end_at": 180, "details": 1_200, "location": 300},
    ),
    "delete_conversation": ToolDefinition(
        "delete_conversation",
        frozenset({"conversation_name"}),
        frozenset(),
        {"conversation_name": 160},
    ),
}


class ToolArgumentsError(ValueError):
    """Raised when a proposed tool call does not match its registered schema."""


def validate_tool_arguments(tool_name: str, arguments: object) -> dict[str, str]:
    if not isinstance(tool_name, str):
        raise ToolArgumentsError("UNREGISTERED_TOOL")
    definition = TOOL_REGISTRY.get(tool_name)
    if definition is None:
        raise ToolArgumentsError("UNREGISTERED_TOOL")
    if not isinstance(arguments, dict):
        raise ToolArgumentsError("INVALID_TOOL_ARGUMENTS")

    keys = set(arguments)
    if not definition.required.issubset(keys):
        raise ToolArgumentsError("MISSING_TOOL_ARGUMENT")
    if not keys.issubset(definition.required | definition.optional):
        raise ToolArgumentsError("UNKNOWN_TOOL_ARGUMENT")

    normalized = {}
    for key, value in arguments.items():
        if not isinstance(value, str):
            raise ToolArgumentsError("TOOL_ARGUMENT_MUST_BE_TEXT")
        value = value.strip()
        if not value:
            raise ToolArgumentsError("EMPTY_TOOL_ARGUMENT")
        if len(value) > definition.max_lengths[key]:
            raise ToolArgumentsError("TOOL_ARGUMENT_TOO_LONG")
        normalized[key] = value
    return normalized
