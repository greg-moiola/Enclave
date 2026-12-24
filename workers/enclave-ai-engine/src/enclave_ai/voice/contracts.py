"""Mode-independent voice lifecycle and diagnostic event contract."""
from __future__ import annotations

VOICE_STATES = {
    "idle",
    "listening",
    "capturing",
    "transcribing",
    "thinking",
    "speaking",
    "interrupted",
    "error",
}

VOICE_EVENTS = {
    "WAKE_DETECTED",
    "AUDIO_CAPTURE_STARTED",
    "TRANSCRIPTION_COMPLETED",
    "AGENT_REQUEST_SENT",
    "AGENT_RESPONSE_RECEIVED",
    "VOICE_PLAYBACK_STARTED",
    "VOICE_PLAYBACK_INTERRUPTED",
    "VOICE_ERROR",
}

VOICE_ERRORS = {
    "MICROPHONE_PERMISSION_DENIED",
    "MICROPHONE_UNAVAILABLE",
    "AUDIO_CAPTURE_FAILED",
    "TRANSCRIPTION_UNAVAILABLE",
    "TRANSCRIPTION_RATE_LIMITED",
    "AGENT_REQUEST_FAILED",
    "VOICE_PLAYBACK_FAILED",
    "BACKGROUND_EXECUTION_UNAVAILABLE",
}


def validate_voice_event(event: dict) -> dict:
    if not isinstance(event, dict):
        raise ValueError("Voice event must be an object")
    name = event.get("name")
    if name not in VOICE_EVENTS:
        raise ValueError("Unknown voice event")
    state = event.get("state")
    if state is not None and state not in VOICE_STATES:
        raise ValueError("Unknown voice state")
    error = event.get("error")
    if error is not None and error not in VOICE_ERRORS:
        raise ValueError("Unknown voice error")
    return {"name": name, "state": state, "error": error}
