import test from "node:test";
import assert from "node:assert/strict";
import { parseEnclaveWakePrefix, shouldPromptForWake } from "../enclave-voice-wake.js";

test("recognizes Italian wake phrase and common variants", () => {
  for (const phrase of ["ehi enclave", "ei enclave", "hey enclave", "ehi enclaiv", "ok ehi enclave"]) {
    assert.equal(parseEnclaveWakePrefix(phrase).matched, true, phrase);
  }
});

test("keeps the command after the wake phrase", () => {
  assert.deepEqual(parseEnclaveWakePrefix("ehi enclave apri la chat con Luca"), { matched: true, remainder: "apri la chat con luca" });
});

test("wake-only utterance prompts the user instead of disappearing", () => {
  assert.equal(shouldPromptForWake(parseEnclaveWakePrefix("ehi enclave")), true);
  assert.equal(shouldPromptForWake(parseEnclaveWakePrefix("ei enclave")), true);
});

test("does not mistake the EnclaveAI product name for the wake phrase", () => {
  assert.equal(parseEnclaveWakePrefix("enclave ai").matched, false);
  assert.equal(parseEnclaveWakePrefix("ehi enclave ai").matched, false);
});

test("ordinary speech without wake phrase is not a wake event", () => {
  assert.equal(parseEnclaveWakePrefix("apri la chat con Luca").matched, false);
});
