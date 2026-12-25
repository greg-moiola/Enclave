// Narrow PWA-side adapters for Gateway-approved chat, draft, message, reminder and calendar actions.
const ALLOWED_TOOLS = new Set(["open_chat", "prepare_message", "send_message", "create_reminder", "create_calendar_event"]);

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
    createReminder,
    verifyReminder,
    createCalendarEvent,
    verifyCalendarEvent,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
    timeoutMs = 3000
} = {}) {
    if ([listContacts, openChatByUid, getActiveChatUid, setDraft, getDraft].some(fn => typeof fn !== "function") ||
        (typeof sendMessageByUid !== "function") || (typeof verifySentMessage !== "function") ||
        (typeof createReminder !== "function") || (typeof verifyReminder !== "function") ||
        (typeof createCalendarEvent !== "function") || (typeof verifyCalendarEvent !== "function")) {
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
            if (tool === "create_calendar_event") {
                const title = typeof args.title === "string" ? args.title.trim() : "";
                const startAt = typeof args.start_at === "string" ? args.start_at.trim() : "";
                const endAt = typeof args.end_at === "string" ? args.end_at.trim() : "";
                const details = typeof args.details === "string" ? args.details.trim() : "";
                const location = typeof args.location === "string" ? args.location.trim() : "";
                const startMs = Date.parse(startAt);
                const endMs = endAt ? Date.parse(endAt) : null;
                const zoned = value => /(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
                if (!title || title.length > 180 || details.length > 1200 || location.length > 300 ||
                    !zoned(startAt) || !Number.isFinite(startMs) || startMs < Date.now() + 15000 ||
                    (endAt && (!zoned(endAt) || !Number.isFinite(endMs) || endMs <= startMs))) {
                    throw new Error("Titolo o date dell'evento non validi.");
                }
                if (typeof idempotencyKey !== "string" || !/^[a-f0-9-]{36}$/i.test(idempotencyKey)) {
                    throw new Error("Chiave idempotenza dell'evento non valida.");
                }
                return createCalendarEvent({ title, start_at: startAt, end_at: endAt, details, location }, idempotencyKey);
            }
            if (tool === "create_reminder") {
                const title = typeof args.title === "string" ? args.title.trim() : "";
                const details = typeof args.details === "string" ? args.details.trim() : "";
                const when = typeof args.when === "string" ? args.when.trim() : "";
                const whenMs = Date.parse(when);
                if (!title || title.length > 180 || details.length > 1000 ||
                    !/(?:Z|[+-]\d{2}:\d{2})$/i.test(when) || !Number.isFinite(whenMs) || whenMs < Date.now() + 15000) {
                    throw new Error("Testo o data del promemoria non validi.");
                }
                if (typeof idempotencyKey !== "string" || !/^[a-f0-9-]{36}$/i.test(idempotencyKey)) {
                    throw new Error("Chiave idempotenza del promemoria non valida.");
                }
                const text = details ? title + "\n" + details : title;
                return createReminder(text, whenMs, idempotencyKey);
            }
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
            if (tool === "create_calendar_event") {
                return verifyCalendarEvent({
                    title: args.title,
                    start_at: args.start_at,
                    end_at: args.end_at || "",
                    details: args.details || "",
                    location: args.location || ""
                }, dispatchResult);
            }
            if (tool === "create_reminder") {
                const title = typeof args.title === "string" ? args.title.trim() : "";
                const details = typeof args.details === "string" ? args.details.trim() : "";
                const whenMs = Date.parse(String(args.when || ""));
                const expected = details ? title + "\n" + details : title;
                return verifyReminder(expected, whenMs, dispatchResult);
            }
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
