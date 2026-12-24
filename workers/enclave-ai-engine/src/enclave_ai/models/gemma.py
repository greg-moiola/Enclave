"""Gemma 4 provider adapter for Cloudflare Workers AI."""
from __future__ import annotations

MODEL_ID = "@cf/google/gemma-4-26b-a4b-it"


class ModelError(RuntimeError):
    """Raised when the model provider fails or returns unusable output."""


class Gemma4Provider:
    def __init__(self, ai_binding):
        self._ai = ai_binding

    async def generate(self, messages: list[dict[str, str]]) -> str:
        try:
            result = await self._ai.run(
                MODEL_ID,
                {
                    "messages": messages,
                    "temperature": 0.25,
                    "max_completion_tokens": 900,
                },
            )
        except Exception as exc:
            raise ModelError("MODEL_PROVIDER_UNAVAILABLE") from exc

        text = None
        if isinstance(result, dict):
            text = result.get("response")
            if not text:
                choices = result.get("choices") or []
                if choices and isinstance(choices[0], dict):
                    message = choices[0].get("message") or {}
                    text = message.get("content")
        else:
            text = getattr(result, "response", None)
            if not text:
                choices = getattr(result, "choices", None) or []
                if choices:
                    message = getattr(choices[0], "message", None)
                    text = getattr(message, "content", None)

        if not isinstance(text, str) or not text.strip():
            raise ModelError("MODEL_EMPTY_RESPONSE")
        return text.strip()
