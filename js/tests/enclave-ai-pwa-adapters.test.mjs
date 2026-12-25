import test from "node:test";
import assert from "node:assert/strict";
import { createEnclavePwaActionAdapters } from "../enclave-ai-pwa-adapters.js";

function makePwa() {
    let activeUid = null;
    let draft = "";
    const opened = [];
    const sent = [];
    const adapters = createEnclavePwaActionAdapters({
        listContacts: async () => [{ uid: "uid-luca", name: "Luca", aliases: ["Luca Rossi"] }],
        openChatByUid: async uid => { opened.push(uid); activeUid = uid; },
        getActiveChatUid: () => activeUid,
        setDraft: async value => { draft = value; },
        getDraft: () => draft,
        sendMessageByUid: async (uid, message, key) => { sent.push({ uid, message, key }); return { chatId: "chat-1", messageId: "message-1" }; },
        verifySentMessage: async (uid, message, result) => ({ verified: uid === "uid-luca" && message === "Ciao!" && result?.messageId === "message-1", reference: "firestore:message-1" }),
        wait: async () => {}
    });
    return { adapters, opened, sent, get draft() { return draft; }, get activeUid() { return activeUid; } };
}

test("open_chat resolves the exact UID and verifies the active conversation", async () => {
    const pwa = makePwa();
    const args = { recipient_uid: "uid-luca", recipient_name: "Luca Rossi" };
    await pwa.adapters.dispatch("open_chat", args);
    const result = await pwa.adapters.verify("open_chat", args);
    assert.deepEqual(pwa.opened, ["uid-luca"]);
    assert.equal(result.verified, true);
    assert.equal(result.reference, "pwa:private-chat:uid-luca");
});

test("prepare_message fills and verifies a draft without invoking send", async () => {
    const pwa = makePwa();
    const args = { recipient_uid: "uid-luca", recipient_name: "Luca", message: "Arrivo tra dieci minuti." };
    await pwa.adapters.dispatch("prepare_message", args);
    const result = await pwa.adapters.verify("prepare_message", args);
    assert.equal(pwa.draft, "Arrivo tra dieci minuti.");
    assert.equal(result.verified, true);
    assert.equal(result.reference, "pwa:draft:uid-luca:24");
});

test("rejects a name that does not match the server-resolved UID", async () => {
    const pwa = makePwa();
    await assert.rejects(() => pwa.adapters.dispatch("open_chat", {
        recipient_uid: "uid-luca", recipient_name: "Marco"
    }), /non corrisponde/);
    assert.equal(pwa.opened.length, 0);
});

test("send_message uses the server ticket idempotency key and verifies the stored message", async () => {
    const pwa = makePwa();
    const args = { recipient_uid: "uid-luca", recipient_name: "Luca", message: "Ciao!" };
    const key = "123e4567-e89b-42d3-a456-426614174000";
    const dispatched = await pwa.adapters.dispatch("send_message", args, key);
    const result = await pwa.adapters.verify("send_message", args, dispatched);
    assert.deepEqual(pwa.sent, [{ uid: "uid-luca", message: "Ciao!", key }]);
    assert.equal(result.verified, true);
    assert.equal(result.reference, "firestore:message-1");
});

test("rejects unknown tools and missing recipient identity", async () => {
    const pwa = makePwa();
    await assert.rejects(() => pwa.adapters.dispatch("unknown_action", {}), /non consentita/);
    await assert.rejects(() => pwa.adapters.dispatch("open_chat", { recipient_name: "Luca" }), /Destinatario/);
});
