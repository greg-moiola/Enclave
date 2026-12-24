# Enclave Voice v2 — initial transport contract

The first replacement implementation is deliberately push-to-talk, not always-listening. It establishes a dependable, testable pipeline before adding wake-word/standby behavior.

1. User gesture requests microphone permission.
2. MediaRecorder captures one utterance.
3. Gateway transcribes it with Workers AI Whisper.
4. The transcript is submitted to the same EnclaveAI Core conversation API with `mode: voice`.
5. The answer is spoken using browser speech synthesis.
6. State events drive the existing mini-orb renderer.

States: `idle`, `requesting-permission`, `listening`, `transcribing`, `thinking`, `speaking`, `error`.

The module does not import the text panel, Agent Engine legacy file, Future Mode, or mini-orb renderer. It emits stable DOM events so UI adapters can be replaced independently.

No continuous wake-word behavior is enabled in this first foundation. That will be designed only after push-to-talk works consistently on desktop browsers and installed mobile PWAs.
