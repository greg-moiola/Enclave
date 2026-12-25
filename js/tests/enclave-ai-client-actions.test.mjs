import test from "node:test";
import assert from "node:assert/strict";
import { createEnclaveClientActionRunner } from "../enclave-ai-client-actions.js";

const ticketId = "123e4567-e89b-42d3-a456-426614174000";
const conversationId = "conv-test";

function harness({ dispatch = async () => {}, verify = async () => ({ verified: true, reference: "ui:chat:uid-1" }), claim = {} } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        const payload = JSON.parse(init.body);
        calls.push({ url, payload, headers: init.headers });
        if (url.endsWith("/v1/actions/claim")) {
            return new Response(JSON.stringify({
                ticket_id: ticketId,
                conversation_id: conversationId,
                tool: "open_chat",
                step_index: 0,
                arguments: { recipient_uid: "uid-1", recipient_name: "Luca Rossi" },
                ...claim
            }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true, status: payload.outcome }), {
            status: 200, headers: { "content-type": "application/json" }
        });
    };
    const runner = createEnclaveClientActionRunner({
        gatewayUrl: "https://gateway.test",
        getIdToken: async () => "firebase-token",
        dispatch,
        verify,
        fetchImpl
    });
    return { runner, calls };
}

const action = { ticket_id: ticketId, tool: "open_chat", step_index: 0 };

test("claims frozen ticket, dispatches it and reports verified UI state", async () => {
    let dispatched;
    const { runner, calls } = harness({
        dispatch: async (tool, args) => { dispatched = { tool, args }; }
    });
    const result = await runner.execute(action, conversationId);
    assert.deepEqual(dispatched, {
        tool: "open_chat",
        args: { recipient_uid: "uid-1", recipient_name: "Luca Rossi" }
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].payload.ticket_id, ticketId);
    assert.equal(calls[1].payload.outcome, "succeeded");
    assert.equal(calls[1].payload.verified, true);
    assert.equal(calls[1].payload.verification_ref, "ui:chat:uid-1");
    assert.equal(calls[0].headers.Authorization, "Bearer firebase-token");
});

test("rejects a claimed ticket whose frozen tool differs", async () => {
    const { runner, calls } = harness({ claim: { tool: "prepare_message" } });
    await assert.rejects(() => runner.execute(action, conversationId), /non corrisponde/);
    assert.equal(calls.length, 1);
});

test("reports dispatch failures without claiming success", async () => {
    const { runner, calls } = harness({
        dispatch: async () => { throw new Error("chat UI unavailable"); }
    });
    await assert.rejects(() => runner.execute(action, conversationId), /chat UI unavailable/);
    assert.equal(calls[1].payload.outcome, "failed");
    assert.equal(calls[1].payload.verified, false);
});

test("reports uncertain when UI verification is missing", async () => {
    const { runner, calls } = harness({ verify: async () => ({ verified: false }) });
    await assert.rejects(() => runner.execute(action, conversationId), /non ho potuto verificarne/);
    assert.equal(calls[1].payload.outcome, "uncertain");
});

test("does not accept unsupported tools or malformed ticket IDs", async () => {
    const { runner, calls } = harness();
    await assert.rejects(() => runner.execute({ ...action, tool: "unknown_action" }, conversationId), /non valido/);
    await assert.rejects(() => runner.execute({ ...action, ticket_id: "bad" }, conversationId), /non valido/);
    assert.equal(calls.length, 0);
});
