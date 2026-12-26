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

test("does not rewrite the bubble color when it is already selected", async () => {
    let color = "Rosso";
    let writes = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: {
            setBubbleColor: async value => { writes++; color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => response({
            actions: [{ name: "set_bubble_color", args: { color: "rosso" } }]
        })
    });
    const result = await runtime.chat([{ role: "user", content: "Metti le bolle rosse." }]);
    assert.equal(writes, 0);
    assert.equal(color, "Rosso");
    assert.equal(result.answer, "Le bolle sono già Rosso.");
});

test("returns one concise clarification without listing unrelated contacts", async () => {
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [
            { uid: "u1", name: "anna", aliases: [] },
            { uid: "u2", name: "comunista", aliases: [] }
        ] }),
        fetchImpl: async () => response({
            actions: [{ name: "open_chat", args: { recipient_name: "Marco" } }]
        })
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con Marco." }]);
    assert.equal(result.answer, "Non trovo nessun Marco tra i tuoi contatti. Chi intendevi?");
    assert.equal(result.status, "clarification_required");
});

test("uses EnclaveAI's natural final wording instead of runtime action phrases", async () => {
    let color = "Blu";
    const queue = [
        { actions: [{ name: "set_bubble_color", args: { color: "Rosso" } }] },
        { answer: "Le bolle sono già rosse! Però non trovo Anastasia tra i tuoi contatti. Intendevi qualcun'altra?" }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: {
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => response(queue.shift())
    });
    const result = await runtime.chat([{
        role: "user",
        content: "Apri chat con Anastasia e poi cambia le bolle in rosse."
    }]);
    assert.equal(color, "Rosso");
    assert.equal(result.answer, "Le bolle sono già rosse! Però non trovo Anastasia tra i tuoi contatti. Intendevi qualcun'altra?");
    assert.equal(result.status, "clarification_required");
    assert.doesNotMatch(result.answer, /Colore delle bolle modificato in/);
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

test("replans after a failed step and can safely complete a separate objective", async () => {
    const receivedMessages = [];
    let opened = 0;
    let color = "Blu";
    const plans = [
        { actions: [
            { name: "open_chat", args: { recipient_name: "Luca" } },
            { name: "set_bubble_color", args: { color: "Rosso" } }
        ] },
        { answer: "Il colore delle bolle è rosso, ma non sono riuscito ad aprire la chat con Luca." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: {
            openChatByUid: async () => { opened++; throw new Error("Chat temporaneamente non raggiungibile."); },
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async (_url, init) => {
            receivedMessages.push(JSON.parse(init.body).messages);
            return response(plans.shift());
        }
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con Luca e cambia il colore delle bolle in rosso." }]);
    assert.equal(opened, 1);
    assert.equal(color, "Rosso");
    assert.equal(result.actionsExecuted, 1);
    assert.equal(receivedMessages.length, 2);
    assert.match(JSON.stringify(receivedMessages[1]), /Chat temporaneamente non raggiungibile/);
    assert.match(result.answer, /non sono riuscito ad aprire la chat con Luca/i);
});

test("preserves an explicit chat-opening request when the planner only proposes a color change", async () => {
    let color = "Blu";
    let openAttempts = 0;
    const plans = [
        { actions: [{ name: "set_bubble_color", args: { color: "Rosso" } }] },
        { answer: "Le bolle sono rosse, ma non trovo Marco tra i tuoi contatti. Chi intendevi?" }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: {
            openChatByUid: async () => { openAttempts++; },
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => response(plans.shift())
    });
    const result = await runtime.chat([{
        role: "user",
        content: "Apri la chat con Marco e cambia le bolle in rosse."
    }]);
    assert.equal(color, "Rosso");
    assert.equal(openAttempts, 0);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /non trovo (?:nessun )?Marco tra i tuoi contatti/i);
    assert.match(result.answer, /Chi intendevi\?/i);
    assert.doesNotMatch(result.answer, /Ho aperto la chat con Marco/i);
});

test("completes independent actions even when another action needs clarification", async () => {
    let color = "Blu";
    let openAttempts = 0;
    const plans = [
        { actions: [
            { name: "open_chat", args: { recipient_name: "Marco" } },
            { name: "set_bubble_color", args: { color: "Rosso" } }
        ] },
        { answer: "Il colore delle bolle è stato aggiornato al rosso, ma non trovo Marco tra i tuoi contatti. Chi intendevi?" }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: {
            openChatByUid: async () => { openAttempts++; },
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => response(plans.shift())
    });
    const result = await runtime.chat([{
        role: "user",
        content: "Apri la chat con Marco e cambia le bolle in rosse."
    }]);
    assert.equal(openAttempts, 0);
    assert.equal(color, "Rosso");
    assert.equal(result.actionsExecuted, 1);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /non trovo Marco tra i tuoi contatti/i);
    assert.match(result.answer, /rosso/i);
    assert.match(result.answer, /Chi intendevi\?/i);
    assert.doesNotMatch(result.answer, /Ho aperto la chat con Marco/i);
});

test("retains a missing-contact clarification when the planner repeats a successful independent action", async () => {
    let color = "Blu";
    let colorChanges = 0;
    let calls = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: {
            setBubbleColor: async value => { color = value; colorChanges++; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => {
            calls++;
            if (calls === 1) return response({ actions: [
                { name: "open_chat", args: { recipient_name: "Marco" } },
                { name: "set_bubble_color", args: { color: "Rosso" } }
            ] });
            if (calls === 2) return response({ actions: [
                { name: "set_bubble_color", args: { color: "Rosso" } }
            ] });
            return response({ answer: "Le bolle sono già rosse, ma non trovo Marco tra i tuoi contatti. Chi intendevi?" });
        }
    });
    const result = await runtime.chat([{
        role: "user",
        content: "Apri la chat con Marco e cambia le bolle in rosse."
    }]);
    assert.equal(color, "Rosso");
    assert.equal(colorChanges, 1);
    assert.equal(result.actionsExecuted, 1);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /non trovo Marco tra i tuoi contatti/i);
    assert.match(result.answer, /bolle sono già rosse/i);
    assert.match(result.answer, /Chi intendevi\?/i);
    assert.doesNotMatch(result.answer, /Ho aperto la chat con Marco/i);
});

test("preserves verified partial action results if final reasoning request fails", async () => {
    let color = "Blu";
    let calls = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: {
            setBubbleColor: async value => { color = value; return value; },
            getBubbleColorName: () => color
        },
        fetchImpl: async () => {
            calls++;
            if (calls === 1) return response({ actions: [
                { name: "open_chat", args: { recipient_name: "Marco" } },
                { name: "set_bubble_color", args: { color: "Rosso" } }
            ] });
            throw new Error("HTTP 502: temporary conversational engine failure");
        }
    });
    const result = await runtime.chat([{
        role: "user",
        content: "Apri la chat con Marco e cambia le bolle in rosse."
    }]);
    assert.equal(color, "Rosso");
    assert.equal(result.actionsExecuted, 1);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /colore delle bolle modificato in Rosso/i);
    assert.match(result.answer, /non trovo nessun Marco tra i tuoi contatti/i);
    assert.doesNotMatch(result.answer, /Ho aperto la chat con Marco/i);
    assert.equal(result.answer, "Colore delle bolle modificato in Rosso.\nNon trovo nessun Marco tra i tuoi contatti. Chi intendevi?");
});

test("does not retry a message send when the first attempt has an uncertain outcome", async () => {
    let sendAttempts = 0;
    const plans = [
        { actions: [{ name: "send_message", args: { recipient_name: "Luca", message: "Ci vediamo alle 18." } }] },
        { actions: [{ name: "send_message", args: { recipient_name: "Luca", message: "Ci vediamo alle 18." } }] },
        { answer: "Non riesco a verificare se il messaggio sia partito; per evitare duplicati non l'ho reinviato." }
    ];
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: {
            sendMessage: async () => {
                sendAttempts++;
                throw new Error("Timeout: esito invio non verificabile.");
            }
        },
        fetchImpl: async () => response(plans.shift())
    });
    const result = await runtime.chat([{ role: "user", content: "Invia a Luca: Ci vediamo alle 18." }]);
    assert.equal(sendAttempts, 1);
    assert.equal(result.actionsExecuted, 0);
    assert.match(result.answer, /non riesco a verificare se il messaggio sia partito/i);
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

test("sends a private message directly without a confirmation prompt", async () => {
    let sent = false;
    let confirmationCalls = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { sendMessage: async () => { sent = true; return { messageId: "m1" }; } },
        confirmImpl: () => { confirmationCalls++; return false; },
        fetchImpl: async () => response({ actions: [{ name: "send_message", args: { recipient_name: "Luca", message: "Ciao!" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia a Luca: Ciao!" }]);
    assert.equal(sent, true);
    assert.equal(confirmationCalls, 0);
    assert.match(result.answer, /Messaggio inviato a Luca/i);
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
            return response(callCount < 3
                ? { actions: [{ name: "open_chat", args: { recipient_name: "Luca" } }] }
                : { answer: "Ho aperto la chat con Luca." });
        }
    });
    const result = await runtime.chat([{ role: "user", content: "Apri la chat con Luca." }]);
    assert.equal(openCount, 1);
    assert.equal(callCount, 3);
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


test("sends a group message directly without a confirmation prompt", async () => {
    let payload = null;
    let confirmationCalls = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        actions: { sendGroupMessage: async value => { payload = value; return { chatId: "g1", messageId: "m1" }; } },
        confirmImpl: () => { confirmationCalls++; return false; },
        fetchImpl: async () => response({ actions: [{ name: "send_group_message", args: { group_name: "Amici", message: "Ci vediamo!" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia nel gruppo Amici: Ci vediamo!" }]);
    assert.equal(payload.groupName, "Amici");
    assert.equal(payload.message, "Ci vediamo!");
    assert.equal(confirmationCalls, 0);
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


test("deletes an unread last private message without asking for confirmation", async () => {
    let calls = 0;
    let confirmations = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { deleteLastPrivateMessage: async () => { calls++; return { deleted: true, messageId: "m1", wasRead: false }; } },
        confirmImpl: () => { confirmations++; return false; },
        fetchImpl: async () => response({ actions: [{ name: "delete_last_message", args: { recipient_name: "Luca" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Elimina il mio ultimo messaggio nella chat con Luca." }]);
    assert.equal(calls, 1);
    assert.equal(confirmations, 0);
    assert.match(result.answer, /eliminato il tuo ultimo messaggio/i);
});

test("asks before deleting a message already read and deletes only after approval", async () => {
    const calls = [];
    let confirmations = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { deleteLastPrivateMessage: async value => {
            calls.push(value);
            return calls.length === 1
                ? { requiresConfirmation: true, messageId: "m1", text: "Ci vediamo domani" }
                : { deleted: true, messageId: "m1", wasRead: true };
        } },
        confirmImpl: () => { confirmations++; return true; },
        fetchImpl: async () => response({ actions: [{ name: "delete_last_message", args: { recipient_name: "Luca" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Elimina il mio ultimo messaggio nella chat con Luca." }]);
    assert.equal(confirmations, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].expectedMessageId, "m1");
    assert.equal(calls[1].allowRead, true);
    assert.match(result.answer, /eliminato il tuo ultimo messaggio/i);
});

test("does not delete a read message when the user declines", async () => {
    let calls = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { deleteLastPrivateMessage: async () => {
            calls++;
            return { requiresConfirmation: true, messageId: "m1", text: "Già letto" };
        } },
        confirmImpl: () => false,
        fetchImpl: async () => response({ actions: [{ name: "delete_last_message", args: { recipient_name: "Luca" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Elimina il mio ultimo messaggio nella chat con Luca." }]);
    assert.equal(calls, 1);
    assert.match(result.answer, /lasciato il messaggio/i);
});

test("does not send when the recipient is unknown and asks for clarification", async () => {
    let sent = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [] }),
        actions: { sendMessage: async () => { sent = true; return { messageId: "m1" }; } },
        fetchImpl: async () => response({ actions: [{ name: "send_message", args: { recipient_name: "Sconosciuto", message: "Ciao" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia a Sconosciuto: Ciao" }]);
    assert.equal(sent, false);
    assert.equal(result.status, "clarification_required");
    assert.match(result.answer, /non trovo|non è presente|contatto/i);
});

test("schedules an explicitly requested message without a confirmation prompt", async () => {
    let saved = null;
    let confirmations = 0;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { scheduleMessage: async value => { saved = value; return { id: "s1" }; } },
        confirmImpl: () => { confirmations++; return false; },
        fetchImpl: async () => response({ actions: [{ name: "schedule_message", args: {
            recipient_name: "Luca", message: "Ci vediamo domani", send_at: new Date(Date.now() + 3600000).toISOString()
        } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Programma per Luca: Ci vediamo domani, tra un'ora." }]);
    assert.equal(confirmations, 0);
    assert.equal(saved.uid, "u1");
    assert.equal(saved.message, "Ci vediamo domani");
    assert.match(result.answer, /programmato/i);
});

test("does not schedule an invalid date and reports the error", async () => {
    let scheduled = false;
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { scheduleMessage: async () => { scheduled = true; return { id: "s1" }; } },
        fetchImpl: async () => response({ actions: [{ name: "schedule_message", args: { recipient_name: "Luca", message: "Ciao", send_at: "non-è-una-data" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Programma un messaggio a Luca." }]);
    assert.equal(scheduled, false);
    assert.match(result.answer, /data|orario|futuro/i);
});

test("does not report a private send as successful when the app adapter fails", async () => {
    const runtime = createEnclaveAIRuntime({
        workerUrl: "https://example.test",
        getIdToken: async () => "token",
        getContext: async () => ({ contacts: [{ uid: "u1", name: "Luca", aliases: [] }] }),
        actions: { sendMessage: async () => { throw new Error("Permesso Firestore negato."); } },
        fetchImpl: async () => response({ actions: [{ name: "send_message", args: { recipient_name: "Luca", message: "Ciao" } }] })
    });
    const result = await runtime.chat([{ role: "user", content: "Invia a Luca: Ciao" }]);
    assert.equal(result.actionsExecuted, 0);
    assert.match(result.answer, /Permesso Firestore negato/);
});

test("retrieves recent private chat messages only for the resolved contact", async () => {
    let requested = null;
    const queue = [
        { actions: [{ name: "list_private_messages", args: { recipient_name: "Anna" } }] },
        { answer: "" }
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
        { answer: "" }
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
