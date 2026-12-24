# Enclave Voice v2 — transport and UI contract

Enclave Voice v2 is a separate client from the typed EnclaveAI panel. It has its own conversation history and request lock, so voice processing cannot block typed replies.

## Input modes

- **Future Mode:** when the browser supports the Web Speech Recognition API and the user has granted Enclave Voice consent, the UI listens for natural Italian commands without requiring the wake phrase. After each response it returns to listening.
- **Normal mode:** the same API listens for “Ehi Enclave” / “Hey Enclave”. If the browser does not support speech recognition, the mini-orb remains a manual push-to-talk control.
- **Future Mode fallback:** the existing Future Voice button starts/stops a MediaRecorder capture. This is also the manual fallback on browsers without speech recognition.

## Processing pipeline

1. A user gesture or the saved, explicit Voice consent starts the available recognition path.
2. MediaRecorder fallback captures one bounded utterance (maximum 30 seconds).
3. Cloudflare Gateway authenticates the Firebase user and transcribes audio with Workers AI Whisper.
4. The transcript is sent to the dedicated Voice Agent and its independent conversation history.
5. The shared Python Core reasons and returns a response or a proposed tool call.
6. The Agent validates the tool allowlist and invokes the Enclave app action adapter.
7. Browser speech synthesis speaks the response; a timeout prevents the UI from remaining stuck if the browser never emits an end event.

## States and events

States: `idle`, `requesting-permission`, `listening`, `transcribing`, `thinking`, `speaking`, `error`.

The transport emits `enclave:voice-state`, `enclave:voice-transcript`, `enclave:voice-answer`, and `enclave:voice-error`. The UI adapter maps these to the existing mini-orb and Future Mode orb without changing their artwork or layout.

## Privacy and separation

- Auto-listening is gated by the existing saved Voice consent.
- Recognition is stopped while the page is hidden or a WebRTC call is active.
- Voice and typed EnclaveAI use separate Agent/Client instances and separate transient histories.
- Durable memory is not inferred from ordinary conversation; only the existing explicit memory tools can save it.
- Voice failure does not replace or disable the typed EnclaveAI path.

## Current limitation

The hands-free path depends on browser speech recognition support and permissions, which differ across desktop browsers, iOS Safari and installed PWAs. Where unavailable, the visible controls use the MediaRecorder + Cloudflare Whisper path. Browser speech synthesis is currently the TTS fallback; provider-specific TTS can be added later without changing the Core or Voice input contract.
