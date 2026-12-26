import test from "node:test";
import assert from "node:assert/strict";
import { createEnclaveAIRuntime } from "../enclave-ai-runtime.js";

function response(payload) {
    return { ok: true, status: 200, json: async () => payload };
}

test("reads streamed reasoning and web-search activity events before the final answer", async () => {
    const received = [];
    const events = [
        { type: "activity", id: "reasoning", status: "running" },
        { type: "activity", id: "web_search", status: "running" },
        { type: "partial-answer", text: "Ecco le ultime novità." },
        { type: "activity", id: "web_search", status: "completed" },
        { type: "activity", id: "reasoning", status: "completed" },
        { type: "final", payload: { answer: "Ecco le ultime novità." }, httpStatus: 200 }
    ];
    const body = events.map(event => "data: " + JSON.stringify(event) + "\n\n").join("");
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        onActivity: event => received.push(event),
        fetchImpl: async () => new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream; charset=utf-8" }
        })
    });
    const result = await runtime.chat([{ role: "user", content: "Cerca le ultime novità." }]);
    assert.equal(result.answer, "Ecco le ultime novità.");
    assert.deepEqual(received.map(event => event.id || event.type), [
        "reasoning", "web_search", "partial-answer", "web_search", "reasoning", "reasoning"
    ]);
});

test("shows each completed action while the next planned action is still queued", async () => {
    const received = [];
    let color = "Blu";
    const queue = [
        { actions: [
            { name: "open_chat", args: { recipient_name: "Luca" } },
            { name: "set_bubble_color", args: { color: "Rosso" } }
        ] },
        { answer: "Ho aperto la chat con Luca e cambiato il colore delle bolle." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        onActivity: event => received.push(event),
        actions: {
            openChatByUid: async () => ({ uid: "u1" }),
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => response(queue.shift())
    });
    await runtime.chat([{ role: "user", content: "Apri la chat con Luca e cambia il colore in rosso." }]);
    const partialIndex = received.findIndex(event => event.type === "partial-outcome" && /Ho aperto la chat/.test(event.text));
    const nextStartIndex = received.findIndex(event => event.id === "set_bubble_color" && event.status === "running");
    assert.ok(partialIndex >= 0);
    assert.ok(nextStartIndex > partialIndex);
    assert.equal(color, "Rosso");
});

test("changes the bubble color through the app adapter without a second planner round", async () => {
    const calls = [];
    let color = "Blu";
    const queue = [
        { actions: [{ name: "set_bubble_color", args: { color: "Rosso" } }] },
        { answer: "Ho cambiato il colore delle bolle in rosso." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [], bubbleColors: ["Rosso", "Blu"] }),
        actions: {
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async (_url, init) => { calls.push(JSON.parse(init.body)); return response(queue.shift()); }
    });
    const result = await runtime.chat([{ role: "user", content: "Cambia il colore delle bolle in rosso." }]);
    assert.equal(color, "Rosso");
    assert.equal(result.actionsExecuted, 1);
    assert.match(result.answer, /rosso/i);
    assert.equal(calls.length, 2);
});

test("resolves a contact nickname alias before opening the chat", async () => {
    let opened = "";
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: ["comunista"] }] }),
        actions: { openChatByUid: async uid => { opened = uid; } },
        fetchImpl: async () => response({ actions: [{ name: "open_chat", args: { recipient_name: "comunista" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con comunista." }]);
    assert.equal(opened, "u1");
    assert.match(result.answer, /Ho aperto la chat/);
});

test("asks for clarification instead of guessing between matching contacts", async () => {
    let opened = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [
            { uid: "u1", name: "Luca", aliases: ["comunista"] },
            { uid: "u2", name: "Marco", aliases: ["comunista"] }
        ] }),
        actions: { openChatByUid: async () => { opened = true; } },
        fetchImpl: async () => response({ actions: [{ name: "open_chat", args: { recipient_name: "comunista" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con comunista." }]);
    assert.equal(opened, false);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /più contatti/i);
});

test("requires explicit confirmation before sending a message", async () => {
    let sent = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: {},
        confirmImpl: () => false,
        fetchImpl: async () => response({ actions: [{ name: "send_message", args: { recipient_name: "Luca", message: "Ciao!" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia a Luca: Ciao!" }]);
    assert.equal(sent, false);
    assert.match(result.answer, /Invio annullato/i);
});

test("rejects malformed or unknown actions without dispatching them", async () => {
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        fetchImpl: async () => response({ actions: [{ name: "delete_everything", args: {} }] })
    });
    const result = await runtime.chat([{ role: "user", content: "..." }]);
    assert.equal(result.actionsExecuted, 0);
    assert.match(result.answer, /azione non valida/i);
});

test("does not execute the same action twice when the model repeats it", async () => {
    let openCount = 0;
    let callCount = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { openChatByUid: async () => { openCount++; } },
        fetchImpl: async () => {
            callCount++;
            return response({ actions: [{ name: "open_chat", args: { recipient_name: "Luca" } }] });
        }
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con Luca." }]);
    assert.equal(openCount, 1);
    assert.equal(callCount, 2);
    assert.match(result.answer, /Ho aperto la chat con Luca/);
});

test("can enable Future Mode through a verified app action", async () => {
    let enabled = false;
    const queue = [
        { actions: [{ name: "set_future_mode", args: { enabled: "true" } }] },
        { answer: "Ho attivato la modalità FUTURE." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: {
            setFutureMode: async value => { enabled = value; },
            getFutureMode: () => enabled
        },
        fetchImpl: async () => response(queue.shift())
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la modalità Future." }]);
    assert.equal(enabled, true);
    assert.equal(result.actionsExecuted, 1);
    assert.match(result.answer, /attivato la modalità FUTURE/i);
});


test("requires explicit confirmation before sending a group message", async () => {
    let sent = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: { sendGroupMessage: async () => { sent = true; return { messageId: "m1" }; } },
        confirmImpl: () => false,
        fetchImpl: async () => response({ actions: [{ name: "send_group_message", args: { group_name: "Amici", message: "Ci vediamo!" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Scrivi nel gruppo Amici: Ci vediamo!" }]);
    assert.equal(sent, false);
    assert.match(result.answer, /annullato/i);
});

test("sends a group message only after confirmation and verifies the returned message id", async () => {
    let payload = null;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: { sendGroupMessage: async value => { payload = value; return { chatId: "g1", messageId: "m1" }; } },
        confirmImpl: () => true,
        fetchImpl: async () => response({ actions: [{ name: "send_group_message", args: { group_name: "Amici", message: "Ci vediamo!" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia nel gruppo Amici: Ci vediamo!" }]);
    assert.equal(payload.groupName, "Amici");
    assert.equal(payload.message, "Ci vediamo!");
    assert.match(result.answer, /Messaggio inviato al gruppo Amici/);
});

test("requires explicit confirmation before creating a group", async () => {
    let created = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: { createGroup: async () => { created = true; return { id: "g1", name: "Amici", participantCount: 3 }; } },
        confirmImpl: () => false,
        fetchImpl: async () => response({ actions: [{ name: "create_group", args: { name: "Amici", member_enclave_ids: ["AB-1234", "CD-5678"] } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Crea il gruppo Amici." }]);
    assert.equal(created, false);
    assert.match(result.answer, /annullata/i);
});


test("retrieves recent private chat messages only for the resolved contact", async () => {
    let requested = null;
    const queue = [
        { actions: [{ name: "list_private_messages", args: { recipient_name: "Anna" } }] },
        { answer: "Anna ti ha scritto che arriverà alle 18." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "anna-uid", name: "Anna", aliases: [] }] }),
        actions: {
            listPrivateMessages: async value => {
                requested = value;
                return [{ sender: "Anna", text: "Arrivo alle 18.", when: "26/12 10:00" }];
            }
        },
        fetchImpl: async () => response(queue.shift())
    });
    const result = await runtime.chat([{ role: "user", content: "Cosa mi ha scritto Anna?" }]);
    assert.deepEqual(requested, { contactUid: "anna-uid", contactName: "Anna" });
    assert.match(result.answer, /Messaggi recenti nella chat con Anna/);
    assert.match(result.answer, /Arrivo alle 18/);
});

test("returns group owner and member details through the group info adapter", async () => {
    let requested = "";
    const queue = [
        { actions: [{ name: "get_group_info", args: { group_name: "Amici" } }] },
        { answer: "Il gruppo Amici ha tre partecipanti." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: {
            getGroupInfo: async name => {
                requested = name;
                return { name: "Amici", participantCount: 2, members: [
                    { name: "Greg", role: "Proprietario", enclaveId: "AA-1111" },
                    { name: "Anna", role: "Partecipante", enclaveId: "BB-2222" }
                ] };
            }
        },
        fetchImpl: async () => response(queue.shift())
    });
    const result = await runtime.chat([{ role: "user", content: "Chi fa parte del gruppo Amici?" }]);
    assert.equal(requested, "Amici");
    assert.match(result.answer, /Greg \[Proprietario\]/);
    assert.match(result.answer, /Anna/);
});
