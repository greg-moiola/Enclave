"""Deterministic, consent-first memory admission policy."""
from __future__ import annotations

from dataclasses import dataclass

ALLOWED_CATEGORIES = {
    "preferences",
    "habits",
    "user_designated_facts",
    "project_context",
    "operational_state",
}
ALLOWED_SCOPES = {"user", "project", "conversation"}
ALLOWED_ORIGINS = {"user_stated", "user_confirmed", "app_observed", "assistant_inferred"}


@dataclass(frozen=True)
class MemoryDecision:
    allowed: bool
    reason: str


def evaluate_memory_candidate(candidate: dict, consent: dict) -> MemoryDecision:
    if not isinstance(candidate, dict) or not isinstance(consent, dict):
        return MemoryDecision(False, "INVALID_MEMORY_REQUEST")

    if consent.get("enabled") is not True:
        return MemoryDecision(False, "MEMORY_DISABLED")

    category = candidate.get("category")
    if category not in ALLOWED_CATEGORIES:
        return MemoryDecision(False, "CATEGORY_NOT_ALLOWED")

    if category not in set(consent.get("allowed_categories") or []):
        return MemoryDecision(False, "CATEGORY_CONSENT_MISSING")

    purpose = candidate.get("purpose")
    if not isinstance(purpose, str) or purpose not in set(consent.get("allowed_purposes") or []):
        return MemoryDecision(False, "PURPOSE_CONSENT_MISSING")

    scope = candidate.get("scope")
    if scope not in ALLOWED_SCOPES:
        return MemoryDecision(False, "INVALID_SCOPE")

    origin = candidate.get("origin")
    if origin not in ALLOWED_ORIGINS:
        return MemoryDecision(False, "INVALID_ORIGIN")

    if category in {"preferences", "habits", "user_designated_facts"}:
        if origin not in {"user_stated", "user_confirmed"}:
            return MemoryDecision(False, "USER_CONFIRMATION_REQUIRED")

    if candidate.get("sensitive") is True:
        if consent.get("sensitive_memory_explicitly_authorized") is not True:
            return MemoryDecision(False, "SENSITIVE_MEMORY_CONSENT_MISSING")
        if candidate.get("manual_reviewed") is not True:
            return MemoryDecision(False, "SENSITIVE_MEMORY_REQUIRES_MANUAL_REVIEW")

    content = candidate.get("content")
    if not isinstance(content, str) or not content.strip() or len(content) > 1_000:
        return MemoryDecision(False, "INVALID_MEMORY_CONTENT")

    return MemoryDecision(True, "ALLOWED")
