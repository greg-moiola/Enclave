import test from "node:test";
import assert from "node:assert/strict";
import { createEnclaveAIGatewayClient } from "../enclave-ai-gateway-client.js";

const conversationId = "conversation-preview";
function makeClient({ response = {}, confirmationResponse = {}, dispatch = async () => {}, verify = async () => ({ verified: true, reference: "pwa:chat:uid-1" }), statusCode = 200, ticketTool = "open_chat" } = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        if (url.endsWith("/v1/chat")) return new Response(JSON.stringify(response), { status: statusCode, headers: { "content-type": "application/json" } });
        if (url.endsWith("/v1/confirmations/approve")) return new Response(JSON.stringify(confirmationResponse), { status: 200, headers: { "content-type": "application/json" } });
        if (url.endsWith("/v1/actions/claim")) {
            const body = JSON.parse(init.body);
            return new Response(JSON.stringify({
                ticket_id: body.ticket_id,
                conversation_id: conversationId,
                tool: ticketTool,
                step_index: 0,
                idempotency_key: "223e4567-e89b-42d3-a456-426614174001",
                arguments: ticketTool === "send_message"
                    ? { recipient_uid: "uid-1", recipient_name: "Luca", message: "Ciao!" }
                    : ticketTool === "create_reminder"
                        ? { title: "Chiama mamma", when: "2026-12-26T09:00:00+01:00", details: "Dopo pranzo" }
                        : ticketTool === "create_calendar_event"
                            ? { title: "Visita", start_at: "2026-12-26T11:00:00+01:00", end_at: "2026-12-26T12:00:00+01:00", details: "Controllo", location: "Verona" }
                            : { recipient_uid: "uid-1", recipient_name: "Luca" }
            }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const client = createEnclaveAIGatewayClient({
        gatewayUrl: "https://gateway.test",
        getIdToken: async () => "firebase-token",
        getConversationId: () => conversationId,
        getMode: () => "future",
        dispatch,
        verify,
        fetchImpl
    });
    return { client, calls };
}

test("sends authenticated natural-language request to the new Gateway", async () => {
    const { client, calls } = makeClient({ response: { status: "completed", answer: "Ciao!" } });
    const result = await client.chat("Ciao Enclave");
    assert.equal(result.answer, "Ciao!");
    assert.equal(calls[0].url, "https://gateway.test/v1/chat");
    assert.equal(calls[0].body.content, "Ciao Enclave");
    assert.equal(calls[0].body.mode, "future");
    assert.equal(calls[0].body.conversation_id, conversationId);
    assert.equal(calls[0].init.headers.Authorization, "Bearer firebase-token");
});

test("claims and executes only Gateway-issued client tickets", async () => {
    let dispatched = 0;
    const { client, calls } = makeClient({
        response: {
            status: "plan_ready",
            answer: "Piano pronto",
            client_execution: { status: "tickets_issued", count: 1 },
            client_actions: [{ ticket_id: "123e4567-e89b-42d3-a456-426614174000", tool: "open_chat", step_index: 0 }]
        },
        dispatch: async () => { dispatched += 1; }
    });
    const result = await client.chat("Apri la chat con Luca");
    assert.equal(dispatched, 1);
    assert.equal(result.actionsExecuted, 1);
    assert.match(result.answer, /Ho aperto la chat/);
    assert.equal(calls.length, 3);
    assert.ok(calls.some(call => call.url.endsWith("/v1/actions/claim")));
    assert.ok(calls.some(call => call.url.endsWith("/v1/actions/report")));
});

test("does not execute plans when the Gateway has not issued supported tickets", async () => {
    let dispatched = false;
    const { client } = makeClient({
        response: {
            status: "plan_ready",
            answer: "Piano pronto",
            client_execution: { status: "unsupported_plan", message: "Azione non ancora collegata." }
        },
        dispatch: async () => { dispatched = true; }
    });
    const result = await client.chat("Cancella la conversazione");
    assert.equal(dispatched, false);
    assert.equal(result.actionsExecuted, 0);
    assert.match(result.answer, /non ancora collegata/);
});

test("confirmation approval executes only the newly issued send-message ticket", async () => {
    let dispatched = 0;
    const { client, calls } = makeClient({
        response: { status: "awaiting_confirmation", answer: "Conferma richiesta.", confirmation: { id: "123e4567-e89b-42d3-a456-426614174000" } },
        confirmationResponse: {
            status: "plan_ready",
            answer: "Piano approvato.",
            client_execution: { status: "tickets_issued", count: 1 },
            client_actions: [{ ticket_id: "223e4567-e89b-42d3-a456-426614174000", tool: "send_message", step_index: 0 }]
        },
        ticketTool: "send_message",
        dispatch: async (tool, args, key) => {
            assert.equal(tool, "send_message");
            assert.equal(args.message, "Ciao!");
            assert.equal(key, "223e4567-e89b-42d3-a456-426614174001");
            dispatched += 1;
            return { messageId: "message-1" };
        },
        verify: async (tool, args, result) => ({ verified: tool === "send_message" && result.messageId === "message-1", reference: "firestore:message-1" })
    });
    const pending = await client.chat("Invia Ciao a Luca");
    assert.equal(pending.status, "awaiting_confirmation");
    assert.equal(dispatched, 0);
    const completed = await client.confirm("123e4567-e89b-42d3-a456-426614174000");
    assert.equal(dispatched, 1);
    assert.equal(completed.status, "completed");
    assert.match(completed.answer, /Ho inviato il messaggio/);
    assert.ok(calls.some(call => call.url.endsWith("/v1/confirmations/approve")));
});



test("confirmed reminder is dispatched only after the Gateway approval response", async () => {
    let dispatched = 0;
    const { client } = makeClient({
        response: { status: "awaiting_confirmation", answer: "Conferma richiesta.", confirmation: { id: "123e4567-e89b-42d3-a456-426614174000" } },
        confirmationResponse: {
            status: "plan_ready",
            answer: "Piano approvato.",
            client_execution: { status: "tickets_issued", count: 1 },
            client_actions: [{ ticket_id: "223e4567-e89b-42d3-a456-426614174000", tool: "create_reminder", step_index: 0 }]
        },
        ticketTool: "create_reminder",
        dispatch: async (tool, args, key) => {
            assert.equal(tool, "create_reminder");
            assert.equal(args.title, "Chiama mamma");
            assert.equal(args.when, "2026-12-26T09:00:00+01:00");
            assert.equal(key, "223e4567-e89b-42d3-a456-426614174001");
            dispatched += 1;
            return "reminder-1";
        },
        verify: async (tool, args, result) => ({ verified: tool === "create_reminder" && result === "reminder-1", reference: "firestore:reminder-1" })
    });
    const pending = await client.chat("Ricordami di chiamare mamma domani alle 9");
    assert.equal(pending.status, "awaiting_confirmation");
    assert.equal(dispatched, 0);
    const completed = await client.confirm("123e4567-e89b-42d3-a456-426614174000");
    assert.equal(dispatched, 1);
    assert.equal(completed.status, "completed");
    assert.match(completed.answer, /Ho creato il promemoria/);
});



test("confirmed calendar event is dispatched only after explicit approval", async () => {
    let dispatched = 0;
    const { client } = makeClient({
        response: { status: "awaiting_confirmation", answer: "Conferma richiesta.", confirmation: { id: "123e4567-e89b-42d3-a456-426614174000" } },
        confirmationResponse: {
            status: "plan_ready",
            answer: "Piano approvato.",
            client_execution: { status: "tickets_issued", count: 1 },
            client_actions: [{ ticket_id: "223e4567-e89b-42d3-a456-426614174000", tool: "create_calendar_event", step_index: 0 }]
        },
        ticketTool: "create_calendar_event",
        dispatch: async (tool, args, key) => {
            assert.equal(tool, "create_calendar_event");
            assert.equal(args.title, "Visita");
            assert.equal(args.location, "Verona");
            assert.equal(key, "223e4567-e89b-42d3-a456-426614174001");
            dispatched += 1;
            return "event-1";
        },
        verify: async (tool, args, result) => ({ verified: tool === "create_calendar_event" && result === "event-1", reference: "firestore:event-1" })
    });
    const pending = await client.chat("Aggiungi una visita domani alle 11");
    assert.equal(pending.status, "awaiting_confirmation");
    assert.equal(dispatched, 0);
    const completed = await client.confirm("123e4567-e89b-42d3-a456-426614174000");
    assert.equal(dispatched, 1);
    assert.equal(completed.status, "completed");
    assert.match(completed.answer, /Ho aggiunto l'evento al calendario/);
});

test("cancels a pending confirmation through the authenticated Gateway", async () => {
    const { client, calls } = makeClient();
    const result = await client.cancelConfirmation("123e4567-e89b-42d3-a456-426614174000");
    assert.equal(result.status, "cancelled");
    assert.match(result.answer, /non ho eseguito nulla/i);
    const call = calls.find(item => item.url.endsWith("/v1/confirmations/cancel"));
    assert.equal(call.body.confirmation_id, "123e4567-e89b-42d3-a456-426614174000");
    assert.equal(call.body.conversation_id, conversationId);
});

test("explicit permission grant is sent to the Gateway", async () => {
    const { client, calls } = makeClient({ response: { status: "completed", answer: "ok" } });
    await client.grantPermission("messages.send");
    const grant = calls.find(call => call.url.endsWith("/v1/permissions"));
    assert.equal(grant.body.permission, "messages.send");
    assert.equal(grant.body.consent, true);
});

test("does not silently fall back when the new Gateway is not configured", async () => {
    const client = createEnclaveAIGatewayClient({
        gatewayUrl: "",
        getIdToken: async () => "firebase-token",
        getConversationId: () => conversationId,
        dispatch: async () => {},
        verify: async () => ({ verified: true, reference: "test" }),
        fetchImpl: async () => { throw new Error("should not fetch"); }
    });
    await assert.rejects(() => client.chat("Ciao"), /Gateway EnclaveAI non è ancora configurato/);
});

test("surfaces Gateway errors without falling back to the legacy Worker", async () => {
    const { client } = makeClient({
        response: { error: { code: "AGENT_ENGINE_UNAVAILABLE" } },
        statusCode: 502
    });
    await assert.rejects(() => client.chat("Ciao"), /AGENT_ENGINE_UNAVAILABLE/);
});
