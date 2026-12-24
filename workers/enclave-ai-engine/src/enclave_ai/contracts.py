"""Versioned request and response contracts for the private Agent Engine."""
from __future__ import annotations

from typing import Any
from uuid import uuid4

API_VERSION = "2026-12-24"
MAX_INPUT_CHARS = 8_000
MAX_CONTEXT_ITEMS = 12
MAX_CONTEXT_CHARS = 16_000
MAX_DIRECTORY_CANDIDATES = 50
MAX_PERMISSION_GRANTS = 32
MAX_CONFIRMED_STEPS = 8
VALID_MODES = {"normal", "future"}


class ContractError(ValueError):
    """Raised when an internal Agent Engine request is invalid."""


def _text(value: Any, field: str, limit: int, required: bool = True) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise ContractError(f"{field} must be a string")
    value = value.strip()
    if required and not value:
        raise ContractError(f"{field} is required")
    if len(value) > limit:
        raise ContractError(f"{field} exceeds the allowed length")
    return value


def validate_agent_request(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ContractError("Request body must be an object")

    request_id = _text(payload.get("request_id") or str(uuid4()), "request_id", 128)
    conversation_id = _text(payload.get("conversation_id"), "conversation_id", 128)
    user_id = _text(payload.get("user_id"), "user_id", 128)
    input_type = _text(payload.get("input_type", "text"), "input_type", 16)
    if input_type != "text":
        raise ContractError("Only text input is supported by this endpoint")
    content = _text(payload.get("content"), "content", MAX_INPUT_CHARS)
    mode = _text(payload.get("mode", "normal"), "mode", 16)
    if mode not in VALID_MODES:
        raise ContractError("mode must be normal or future")

    raw_context = payload.get("context", [])
    if not isinstance(raw_context, list) or len(raw_context) > MAX_CONTEXT_ITEMS:
        raise ContractError("context must be a list with at most 12 items")

    context: list[dict[str, str]] = []
    total_chars = 0
    for item in raw_context:
        if not isinstance(item, dict):
            raise ContractError("Each context item must be an object")
        role = item.get("role")
        if role not in {"user", "assistant"}:
            raise ContractError("Context role is invalid")
        text = _text(item.get("content"), "context.content", MAX_INPUT_CHARS)
        total_chars += len(text)
        if total_chars > MAX_CONTEXT_CHARS:
            raise ContractError("Context exceeds the allowed size")
        context.append({"role": role, "content": text})

    raw_permissions = payload.get("granted_permissions", [])
    if not isinstance(raw_permissions, list) or len(raw_permissions) > MAX_PERMISSION_GRANTS:
        raise ContractError("granted_permissions must be a list with at most 32 items")
    granted_permissions = []
    for permission in raw_permissions:
        if not isinstance(permission, str) or not permission.strip() or len(permission) > 128:
            raise ContractError("Permission grant is invalid")
        if permission not in granted_permissions:
            granted_permissions.append(permission)

    raw_approved_plan = payload.get("approved_plan")
    approved_plan = None
    if raw_approved_plan is not None:
        if not isinstance(raw_approved_plan, list) or not raw_approved_plan or len(raw_approved_plan) > 8:
            raise ContractError("approved_plan must contain between 1 and 8 steps")
        approved_plan = []
        for step in raw_approved_plan:
            if not isinstance(step, dict) or set(step) != {"tool", "arguments", "reason"}:
                raise ContractError("approved_plan step shape is invalid")
            if not isinstance(step["tool"], str) or not isinstance(step["arguments"], dict):
                raise ContractError("approved_plan step fields are invalid")
            if not isinstance(step["reason"], str) or not step["reason"].strip() or len(step["reason"]) > 300:
                raise ContractError("approved_plan step reason is invalid")
            approved_plan.append({"tool": step["tool"], "arguments": dict(step["arguments"]), "reason": step["reason"].strip()})

    raw_confirmed = payload.get("confirmed_step_ids", [])
    if not isinstance(raw_confirmed, list) or len(raw_confirmed) > MAX_CONFIRMED_STEPS:
        raise ContractError("confirmed_step_ids must be a list with at most 8 items")
    confirmed_step_ids = []
    for step_id in raw_confirmed:
        if not isinstance(step_id, str) or step_id not in {str(i) for i in range(8)}:
            raise ContractError("Confirmed step identifier is invalid")
        if step_id not in confirmed_step_ids:
            confirmed_step_ids.append(step_id)

    raw_directory = payload.get("directory_candidates", [])
    if not isinstance(raw_directory, list) or len(raw_directory) > MAX_DIRECTORY_CANDIDATES:
        raise ContractError("directory_candidates must contain at most 50 records")
    directory_candidates: list[dict[str, str]] = []
    for item in raw_directory:
        if not isinstance(item, dict) or set(item) != {"uid", "nickname", "enclave_id"}:
            raise ContractError("Directory candidate shape is invalid")
        uid = _text(item.get("uid"), "directory.uid", 128)
        nickname = _text(item.get("nickname"), "directory.nickname", 120)
        enclave_id = _text(item.get("enclave_id", ""), "directory.enclave_id", 32, required=False)
        directory_candidates.append({"uid": uid, "nickname": nickname, "enclave_id": enclave_id})

    return {
        "api_version": API_VERSION,
        "request_id": request_id,
        "conversation_id": conversation_id,
        "user_id": user_id,
        "input_type": input_type,
        "content": content,
        "mode": mode,
        "context": context,
        "directory_candidates": directory_candidates,
        "granted_permissions": granted_permissions,
        "confirmed_step_ids": confirmed_step_ids,
        "approved_plan": approved_plan,
    }


def agent_response(request_id: str, status: str, **fields: Any) -> dict[str, Any]:
    return {
        "api_version": API_VERSION,
        "request_id": request_id,
        "status": status,
        **fields,
    }
