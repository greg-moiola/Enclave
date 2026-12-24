"""Bounded conversation context assembly for server-retrieved history.

This module does not persist data and does not infer durable memories.
Only trusted server-side messages should be passed to it.
"""
from __future__ import annotations

from dataclasses import dataclass


MAX_TURNS = 8
MAX_MESSAGE_CHARS = 8_000
MAX_TOTAL_CHARS = 16_000
VALID_ROLES = {"user", "assistant"}


class ContextError(ValueError):
    """Raised when trusted conversation context is malformed."""


@dataclass(frozen=True)
class ContextResult:
    messages: list[dict[str, str]]
    recent_user_text: tuple[str, ...]


def build_context(history: object, current_message: str) -> ContextResult:
    if not isinstance(current_message, str) or not current_message.strip():
        raise ContextError("CURRENT_MESSAGE_REQUIRED")
    if len(current_message) > MAX_MESSAGE_CHARS:
        raise ContextError("CURRENT_MESSAGE_TOO_LONG")
    if not isinstance(history, list):
        raise ContextError("HISTORY_MUST_BE_LIST")

    cleaned: list[dict[str, str]] = []
    total = 0
    for item in history[-MAX_TURNS:]:
        if not isinstance(item, dict) or set(item) != {"role", "content"}:
            raise ContextError("INVALID_HISTORY_ITEM")
        role = item.get("role")
        content = item.get("content")
        if role not in VALID_ROLES:
            raise ContextError("INVALID_HISTORY_ROLE")
        if not isinstance(content, str) or not content.strip():
            raise ContextError("INVALID_HISTORY_CONTENT")
        if len(content) > MAX_MESSAGE_CHARS:
            raise ContextError("HISTORY_MESSAGE_TOO_LONG")
        total += len(content)
        if total > MAX_TOTAL_CHARS:
            raise ContextError("HISTORY_TOO_LARGE")
        cleaned.append({"role": role, "content": content.strip()})

    recent_users = tuple(
        message["content"] for message in cleaned if message["role"] == "user"
    )[-3:]
    return ContextResult(cleaned, recent_users)
