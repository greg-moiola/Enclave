// Narrow PWA-side adapters for Gateway-approved chat, draft and confirmed send actions.
const ALLOWED_TOOLS = new Set(["open_chat", "prepare_message", "send_message"]);

function normalize(value) {
    return String(value || "").normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

export function createEnclavePwaActionAdapters({
    listContacts,
    openChatByUid,
    getActiveChatUid,
    setDraft,
    getDraft,
    sendMessageByUid,
    verifySentMessage,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
    timeoutMs = 3000
} = {}) {
    if ([listContacts, openChatByUid, getActiveChatUid, setDraft, getDraft].some(fn => typeof fn !== "function") ||
        (typeof sendMessageByUid !== "function") || (typeof verifySentMessage !== "function")) {
        throw new Error("Adattatori PWA EnclaveAI incompleti.");
    }

    async function resolveRecipient(args) {
        const uid = typeof args?.recipient_uid === "string" ? args.recipient_uid.trim() : "";
        const requestedName = typeof args?.recipient_name === "string" ? args.recipient_name.trim() : "";
        if (!uid || !requestedName) throw new Error("Destinatario dell'azione non valido.");
        const contacts = await listContacts();
        if (!Array.isArray(contacts)) throw new Error("La rubrica Enclave non è disponibile.");
        const matches = contacts.filter(contact => contact?.uid === uid);
        if (matches.length !== 1) throw new Error("Il destinatario risolto non è più presente nella rubrica.");
        const contact = matches[0];
        const names = [contact.name, ...(Array.isArray(contact.aliases) ? contact.aliases : [])].map(normalize);
        if (!names.includes(normalize(requestedName))) {
            throw new Error("Il nome del destinatario non corrisponde al contatto risolto.");
        }
        return contact;
    }

    async function waitForChat(uid) {
        const deadline = Date.now() + timeoutMs;
        while (getActiveChatUid() !== uid && Date.now() < deadline) await wait(50);
        if (getActiveChatUid() !== uid) throw new Error("La chat richiesta non si è aperta.");
    }

    return Object.freeze({
        async dispatch(tool, args, idempotencyKey) {
            if (!ALLOWED_TOOLS.has(tool)) throw new Error("Azione PWA non consentita.");
            const contact = await resolveRecipient(args);
            if (tool === "send_message") {
                const message = typeof args.message === "string" ? args.message.trim() : "";
                if (!message || message.length > 4000) throw new Error("Testo del messaggio non valido.");
                if (typeof idempotencyKey !== "string" || !/^[a-f0-9-]{36}$/i.test(idempotencyKey)) {
                    throw new Error("Chiave idempotenza del messaggio non valida.");
                }
                return sendMessageByUid(contact.uid, message, idempotencyKey);
            }
            if (getActiveChatUid() !== contact.uid) {
                await openChatByUid(contact.uid);
                await waitForChat(contact.uid);
            }
            if (tool === "prepare_message") {
                const message = typeof args.message === "string" ? args.message.trim() : "";
                if (!message || message.length > 4000) throw new Error("Testo della bozza non valido.");
                await setDraft(message);
            }
            return true;
        },

        async verify(tool, args, dispatchResult) {
            const contact = await resolveRecipient(args);
            if (tool === "send_message") {
                return verifySentMessage(contact.uid, args.message, dispatchResult);
            }
            if (getActiveChatUid() !== contact.uid) return { verified: false };
            if (tool === "open_chat") {
                return { verified: true, reference: "pwa:private-chat:" + contact.uid };
            }
            if (tool === "prepare_message") {
                const expected = typeof args.message === "string" ? args.message.trim() : "";
                if (!expected || getDraft() !== expected) return { verified: false };
                return { verified: true, reference: "pwa:draft:" + contact.uid + ":" + expected.length };
            }
            return { verified: false };
        }
    });
}
