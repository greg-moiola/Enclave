const ACTIVITY_LABELS = {
    reasoning: "Sto ragionando…",
    web_search: "Sto cercando sul web…",
    create_calendar_event: "Sto preparando l'evento…",
    update_calendar_event: "Sto modificando l'evento…",
    delete_calendar_event: "Sto eliminando l'evento…",
    list_calendar_events: "Sto consultando il calendario…",
    schedule_reminder: "Sto preparando il promemoria…",
    list_reminders: "Sto consultando i promemoria…",
    update_reminder: "Sto modificando il promemoria…",
    delete_reminder: "Sto eliminando il promemoria…",
    open_chat: "Sto aprendo la chat…",
    prepare_message: "Sto preparando il messaggio…",
    send_message: "Sto inviando il messaggio…",
    delete_last_message: "Sto controllando l'ultimo messaggio…",
    schedule_message: "Sto preparando il messaggio programmato…",
    set_bubble_color: "Sto modificando il colore delle bolle…",
    set_future_mode: "Sto aggiornando la modalità FUTURE…",
    set_nickname: "Sto aggiornando il nickname…",
    set_chat_wallpaper: "Sto aggiornando lo sfondo della chat…",
    list_groups: "Sto consultando i gruppi…",
    open_group: "Sto aprendo il gruppo…",
    list_group_messages: "Sto consultando i messaggi del gruppo…",
    create_group: "Sto preparando il nuovo gruppo…",
    add_group_member: "Sto preparando aggiunta al gruppo…",
    remove_group_member: "Sto preparando rimozione dal gruppo…",
    leave_group: "Sto preparando uscita dal gruppo…",
    send_group_message: "Sto preparando il messaggio al gruppo…",
    get_group_info: "Sto consultando i dettagli del gruppo…",
    list_private_messages: "Sto consultando la conversazione privata…"
};

const ALLOWED_ACTIONS = new Set([
    "set_bubble_color",
    "set_future_mode",
    "open_chat",
    "prepare_message",
    "send_message",
    "delete_last_message",
    "set_nickname",
    "set_chat_wallpaper",
    "create_calendar_event",
    "update_calendar_event",
    "delete_calendar_event",
    "schedule_reminder",
    "update_reminder",
    "delete_reminder",
    "schedule_message",
    "list_calendar_events",
    "list_reminders", "list_groups", "open_group", "list_group_messages",
    "create_group", "add_group_member", "remove_group_member", "leave_group", "send_group_message", "get_group_info", "list_private_messages"
]);

function normalizeName(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

function resolveContact(query, contacts) {
    const needle = normalizeName(query);
    if (!needle) return { error: "Non ho capito quale contatto intendi." };
    const exact = contacts.filter(contact =>
        [contact.name, ...(Array.isArray(contact.aliases) ? contact.aliases : [])]
            .some(name => normalizeName(name) === needle)
    );
    const matches = exact.length ? exact : contacts.filter(contact =>
        [contact.name, ...(Array.isArray(contact.aliases) ? contact.aliases : [])]
            .some(name => normalizeName(name).includes(needle) || needle.includes(normalizeName(name)))
    );
    if (matches.length === 1) return { contact: matches[0] };
    if (matches.length > 1) return { error: "Ho trovato più contatti compatibili: " + matches.map(item => item.name).join(", ") + ". Quale intendi?" };
    return { error: "Non trovo nessun " + query + " tra i tuoi contatti. Chi intendevi?" };
}

function extractExplicitOpenChatAction(messages) {
    const latestUser = [...messages].reverse().find(item => item?.role === "user" && typeof item.content === "string");
    if (!latestUser) return null;
    const source = latestUser.content.trim();
    const match = /\b(?:apri|aprimi|aprite|aprire)\s+(?:la\s+)?chat\s+con\s+(.+?)(?=\s+(?:e|poi|ma|mentre|dopo|prima)\b|[,.;!?]|$)/iu.exec(source);
    if (!match) return null;
    const prefix = source.slice(0, match.index);
    if (/\bnon\s*$/iu.test(prefix)) return null;
    const recipientName = match[1].trim().replace(/^(?:il|lo|la|l['’])\s+/iu, "");
    return recipientName ? { name: "open_chat", args: { recipient_name: recipientName } } : null;
}

function actionKey(action) {
    const args = action?.args && typeof action.args === "object" && !Array.isArray(action.args) ? action.args : {};
    const stableArgs = Object.fromEntries(Object.keys(args).sort().map(key => [key, args[key]]));
    return JSON.stringify([action?.name || "", stableArgs]);
}

function latestUserText(history) {
    return [...history].reverse().find(item => item?.role === "user" && typeof item.content === "string")?.content?.trim() || "";
}

function normalizeActionText(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

async function runFastReminderDelete(text, actions, onActivity) {
    const normalized = normalizeActionText(text);
    if (!/\b(elimina|eliminami|cancella|cancellami|rimuovi|rimuovimi)\b/.test(normalized) ||
        !/\b(promemoria|promemorie|reminder)\b/.test(normalized)) return null;
    // Do not let the single-delete fast path swallow compound requests such as
    // "elimina il promemoria e creane/program m ane un altro": those must reach
    // the planner so every requested operation can be handled in sequence.
    if (/\b(crea|creane|creami|scrivi|scrivine|programma|programmane|aggiungi|imposta|impostane|modifica|aggiorna|sposta|rinvia|anticipa|un altro|uno nuovo|una nuova)\b/.test(normalized)) return null;
    if (typeof actions.listReminders !== "function" || typeof actions.deleteReminder !== "function") {
        return { answer: "Non posso eliminare il promemoria perché Enclave Reminder non è disponibile.", actionsExecuted: 0, researchPerformed: false, status: "unavailable" };
    }
    onActivity({ type: "activity", id: "delete_reminder", label: "Sto individuando il promemoria…", status: "running" });
    try {
        const items = await actions.listReminders();
        if (!Array.isArray(items) || !items.length) return { answer: "Non trovo promemoria programmati da eliminare.", actionsExecuted: 0, researchPerformed: false, status: "completed" };
        const wantsAll = /\b(tutti|tutte|ogni|qualsiasi)\b/.test(normalized);
        let matches = items;
        if (!wantsAll) {
            const match = /\b(?:promemoria|promemorie|reminder)\s+(?:(?:che dice|che diceva|di|per|con|:|del|della)\s+)?(.+)$/.exec(normalized);
            const target = (match?.[1] || "").replace(/\b(per favore|per piacere|grazie|per cortesia)\b/g, "").trim();
            if (!target || target.length < 3) return { answer: "Dimmi quale promemoria vuoi eliminare, così non rischio di scegliere quello sbagliato.", actionsExecuted: 0, researchPerformed: false, status: "clarification_required" };
            matches = items.filter(item => {
                const candidate = normalizeActionText(item.text);
                return candidate.includes(target) || target.includes(candidate);
            });
        }
        if (!matches.length) return { answer: "Non trovo un promemoria che corrisponda alla descrizione. Non ho eliminato nulla.", actionsExecuted: 0, researchPerformed: false, status: "not_found" };
        if (!wantsAll && matches.length > 1) return { answer: "Ho trovato più promemoria compatibili: " + matches.map(item => item.text + " (" + item.when + ")").join("; ") + ". Quale vuoi eliminare?", actionsExecuted: 0, researchPerformed: false, status: "clarification_required" };
        let deletedCount = 0;
        for (const item of matches) {
            const result = await actions.deleteReminder(item.id);
            if (!result?.deleted) throw new Error("Non ho ricevuto conferma dell'eliminazione di: " + item.text);
            const remaining = await actions.listReminders();
            if (remaining.some(current => current.id === item.id)) throw new Error("Il promemoria «" + item.text + "» risulta ancora presente. Non posso dichiararlo eliminato.");
            deletedCount++;
        }
        onActivity({ type: "activity", id: "delete_reminder", label: "Eliminazione verificata", status: "completed" });
        return { answer: deletedCount === 1 ? "Ho eliminato e verificato il promemoria: " + matches[0].text + "." : "Ho eliminato e verificato " + deletedCount + " promemoria.", actionsExecuted: deletedCount, researchPerformed: false, status: "completed" };
    } catch (error) {
        onActivity({ type: "activity", id: "delete_reminder", label: "Eliminazione non riuscita", status: "failed" });
        return { answer: error?.message || "Non sono riuscito a eliminare il promemoria.", actionsExecuted: 0, researchPerformed: false, status: "failed" };
    }
}

async function runFastRead(text, actions, onActivity) {
    const normalized = normalizeActionText(text);
    const wantsReminders = /\b(promemoria|promemorie|reminder)\b/.test(normalized) &&
        /\b(leggi|leggimi|mostra|mostrami|elenca|elencami|quali|quanti|consulta|controlla|vedi|visualizza)\b/.test(normalized);
    const wantsCalendar = /\b(calendario|eventi|appuntamenti)\b/.test(normalized) &&
        /\b(leggi|leggimi|mostra|mostrami|elenca|elencami|quali|quanti|consulta|controlla|vedi|visualizza)\b/.test(normalized);
    if (!wantsReminders && !wantsCalendar) return null;
    const actionName = wantsReminders ? "list_reminders" : "list_calendar_events";
    const method = wantsReminders ? actions.listReminders : actions.listCalendarEvents;
    if (typeof method !== "function") return { answer: wantsReminders ? "Enclave Reminder non è disponibile in questo momento." : "Enclave Calendar non è disponibile in questo momento.", actionsExecuted: 0, researchPerformed: false, status: "unavailable" };
    onActivity({ type: "activity", id: actionName, label: wantsReminders ? "Sto leggendo i promemoria…" : "Sto leggendo il calendario…", status: "running" });
    try {
        const items = await method();
        const answer = Array.isArray(items) && items.length
            ? (wantsReminders
                ? "Hai " + items.length + " promemoria programmati: " + items.map(item => item.text + " — " + item.when).join("; ")
                : "Hai " + items.length + " eventi in calendario: " + items.map(item => item.title + " — " + item.when + (item.location ? " — " + item.location : "")).join("; "))
            : (wantsReminders ? "Non hai promemoria programmati." : "Non hai eventi futuri in Enclave Calendar.");
        onActivity({ type: "activity", id: actionName, label: wantsReminders ? "Promemoria aggiornati" : "Calendario aggiornato", status: "completed" });
        return { answer, actionsExecuted: 1, researchPerformed: false, status: "completed" };
    } catch (error) {
        onActivity({ type: "activity", id: actionName, label: "Consultazione non riuscita", status: "failed" });
        return { answer: error?.message || "Non riesco a consultare i dati in questo momento.", actionsExecuted: 0, researchPerformed: false, status: "failed" };
    }
}

export function createEnclaveAIRuntime({
    workerUrl,
    getIdToken,
    getContext = async () => ({}),
    actions = {},
    fetchImpl = globalThis.fetch,
    confirmImpl = message => globalThis.confirm?.(message) === true,
    onActivity = () => {},
    onDiagnostic = () => {}
} = {}) {
    if (!workerUrl || typeof getIdToken !== "function" || typeof fetchImpl !== "function") {
        throw new Error("Configurazione del nuovo motore EnclaveAI incompleta.");
    }

    async function request(messages, options = {}) {
        const controller = new AbortController();
        let timeoutId;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
                controller.abort();
                reject(new Error("EnclaveAI non ha completato la risposta entro 90 secondi. Riprova."));
            }, 90000);
        });
        const requestPromise = (async () => {
            const token = await getIdToken();
            if (typeof token !== "string" || !token) throw new Error("Sessione Enclave non autenticata.");
            const baseContext = await getContext();
            const capabilityMap = {
                calendar_read: "listCalendarEvents",
                calendar_create: "createCalendarEvent",
                calendar_update: "updateCalendarEvent",
                calendar_delete: "deleteCalendarEvent",
                reminders_read: "listReminders",
                reminders_create: "createReminder",
                reminders_update: "updateReminder",
                reminders_delete: "deleteReminder",
                private_message_send: "sendMessage",
                private_message_delete: "deleteLastPrivateMessage",
                group_read: "listGroups",
                group_create: "createGroup",
                group_update_members: "addGroupMember",
                group_delete_members: "removeGroupMember",
                group_message_send: "sendGroupMessage",
                web_search: "webSearch"
            };
            const runtimeCapabilities = Object.fromEntries(
                Object.entries(capabilityMap).map(([capability, method]) => [capability, typeof actions[method] === "function"])
            );
            const context = {
                ...(baseContext && typeof baseContext === "object" ? baseContext : {}),
                runtimeCapabilities,
                appConnectivity: typeof navigator !== "undefined" ? (navigator.onLine ? "online" : "offline") : "unknown"
            };
            const response = await fetchImpl(workerUrl, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + token,
                    "Accept": "text/event-stream"
                },
                body: JSON.stringify({ action: "chat", messages: messages.slice(-12), context }),
                cache: "no-store",
                signal: controller.signal
            });
            let payload = {};
            if (response.headers?.get?.("content-type")?.includes("text/event-stream") && response.body?.getReader) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                let finalEvent = null;
                while (true) {
                    const { value, done } = await reader.read();
                    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
                    const blocks = buffer.split(/\r?\n\r?\n/);
                    buffer = blocks.pop() || "";
                    for (const block of blocks) {
                        const dataLine = block.split(/\r?\n/).find(line => line.startsWith("data: "));
                        if (!dataLine) continue;
                        let event;
                        try { event = JSON.parse(dataLine.slice(6)); } catch { continue; }
                        if (event.type === "activity" || event.type === "partial-answer") onActivity(event);
                        if (event.type === "final") {
                            finalEvent = event;
                            if (options.stopOnFinalEvent === true) break;
                        }
                    }
                    if (done && buffer.trim()) {
                        const dataLine = buffer.split(/\r?\n/).find(line => line.startsWith("data: "));
                        if (dataLine) {
                            try {
                                const event = JSON.parse(dataLine.slice(6));
                                if (event.type === "activity" || event.type === "partial-answer") onActivity(event);
                                if (event.type === "final") finalEvent = event;
                            } catch {}
                        }
                    }
                    if (finalEvent && options.stopOnFinalEvent === true) {
                        try { reader.cancel().catch(() => {}); } catch {}
                        break;
                    }
                    if (done) break;
                }
                if (!finalEvent) throw new Error("Il flusso di EnclaveAI si è interrotto prima della risposta finale.");
                payload = finalEvent.payload || {};
                if (!response.ok || (finalEvent.httpStatus && finalEvent.httpStatus >= 400)) {
                    const error = new Error(payload.error || "EnclaveAI non disponibile.");
                    error.code = payload.code || "ENCLAVE_AI_REQUEST_FAILED";
                    error.status = finalEvent.httpStatus || response.status;
                    throw error;
                }
            } else {
                payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const error = new Error(payload.error || "EnclaveAI non disponibile (" + response.status + ").");
                    error.code = payload.code || "ENCLAVE_AI_REQUEST_FAILED";
                    error.status = response.status;
                    throw error;
                }
            }
            return payload;
        })();
        try {
            return await Promise.race([requestPromise, timeoutPromise]);
        } catch (error) {
            const diagnosticCode = String(error?.code || error?.name || "ENCLAVE_AI_REQUEST_FAILED")
                .replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64) || "ENCLAVE_AI_REQUEST_FAILED";
            try { onDiagnostic({ component: "enclave-ai", stage: "worker_request", code: diagnosticCode, status: controller.signal.aborted ? "timeout" : "error" }); } catch {}
            if (controller.signal.aborted && error?.name === "AbortError") {
                throw new Error("EnclaveAI non ha completato la risposta entro 90 secondi. Riprova.");
            }
            throw error;
        } finally {
            clearTimeout(timeoutId);
        }
    }

    async function executeAction(action, context) {
        if (!action || !ALLOWED_ACTIONS.has(action.name) || !action.args ||
            typeof action.args !== "object" || Array.isArray(action.args)) {
            return { ok: false, message: "Il motore ha proposto un'azione non valida. Non è stato eseguito nulla." };
        }
        const args = action.args;
        onActivity({ type: "activity", id: action.name, label: ACTIVITY_LABELS[action.name] || "Sto eseguendo un'operazione…", status: "running" });
        let activityStatus = "completed";
        try {
            if (action.name === "create_calendar_event") {
                const title = String(args.title || "").trim();
                const startAt = String(args.start_at || "").trim();
                const whenMs = Date.parse(startAt);
                if (!title || title.length > 180 || !Number.isFinite(whenMs) || whenMs <= Date.now()) {
                    throw new Error("Per creare l'evento servono un titolo e una data futura validi.");
                }
                if (typeof actions.createCalendarEvent !== "function") throw new Error("Enclave Calendar non è disponibile.");
                const details = String(args.details || "").trim().slice(0, 1200);
                const location = String(args.location || "").trim().slice(0, 300);
                onActivity({ type: "activity", id: action.name, label: "Sto salvando l'evento…", status: "running" });
                const saved = await actions.createCalendarEvent({ title, startAt: new Date(whenMs), location, details });
                if (!saved?.id) throw new Error("Non ho ricevuto conferma del salvataggio dell'evento.");
                return { ok: true, message: "Evento «" + title + "» salvato in Enclave Calendar per " + new Date(whenMs).toLocaleString("it-IT") + "." };
            }
            if (action.name === "schedule_reminder") {
                const text = String(args.text || "").trim();
                const when = String(args.when || "").trim();
                const whenMs = Date.parse(when);
                if (!text || text.length > 4000 || !Number.isFinite(whenMs) || whenMs < Date.now() + 15000) {
                    throw new Error("Per programmare il promemoria servono un testo e un orario futuro validi.");
                }
                if (typeof actions.createReminder !== "function") throw new Error("Enclave Reminder non è disponibile.");
                onActivity({ type: "activity", id: action.name, label: "Sto salvando il promemoria…", status: "running" });
                const saved = await actions.createReminder({ text, whenMs });
                if (!saved?.id) throw new Error("Non ho ricevuto conferma del salvataggio del promemoria.");
                return { ok: true, message: "Promemoria programmato per " + new Date(whenMs).toLocaleString("it-IT") + "." };
            }
            if (action.name === "update_calendar_event") {
                const eventId = String(args.event_id || "").trim();
                const patch = {};
                if (args.title !== undefined) patch.title = String(args.title || "").trim().slice(0, 180);
                if (args.start_at !== undefined) {
                    const whenMs = Date.parse(String(args.start_at || ""));
                    if (!Number.isFinite(whenMs) || whenMs <= Date.now()) throw new Error("La nuova data dell'evento non è valida o non è futura.");
                    patch.startAt = new Date(whenMs);
                }
                if (args.location !== undefined) patch.location = String(args.location || "").trim().slice(0, 300);
                if (args.details !== undefined) patch.details = String(args.details || "").trim().slice(0, 1200);
                if (!eventId || !Object.keys(patch).length) throw new Error("Indica quale evento modificare e almeno un campo da aggiornare.");
                if (patch.title !== undefined && !patch.title) throw new Error("Il titolo dell'evento non può essere vuoto.");
                if (typeof actions.updateCalendarEvent !== "function") throw new Error("Modifica eventi non disponibile.");
                const updated = await actions.updateCalendarEvent(eventId, patch);
                if (!updated?.id) throw new Error("Non sono riuscito a verificare la modifica dell'evento.");
                return { ok: true, message: "Evento aggiornato correttamente." };
            }
            if (action.name === "delete_calendar_event") {
                const eventId = String(args.event_id || "").trim();
                if (!eventId || typeof actions.deleteCalendarEvent !== "function") throw new Error("Indica l'evento da eliminare.");
                const deleted = await actions.deleteCalendarEvent(eventId);
                if (!deleted?.deleted) throw new Error("Non sono riuscito a eliminare l'evento.");
                return { ok: true, message: "Evento eliminato da Enclave Calendar." };
            }
            if (action.name === "update_reminder") {
                const reminderId = String(args.reminder_id || "").trim();
                const patch = {};
                if (args.text !== undefined) {
                    patch.text = String(args.text || "").trim().slice(0, 4000);
                    if (!patch.text) throw new Error("Il testo del promemoria non può essere vuoto.");
                }
                if (args.when !== undefined) {
                    const whenMs = Date.parse(String(args.when || ""));
                    if (!Number.isFinite(whenMs) || whenMs < Date.now() + 15000) throw new Error("Il nuovo orario del promemoria non è valido o è già passato.");
                    patch.whenMs = whenMs;
                }
                if (!reminderId || !Object.keys(patch).length) throw new Error("Indica quale promemoria modificare e almeno un campo da aggiornare.");
                if (typeof actions.updateReminder !== "function") throw new Error("Modifica promemoria non disponibile.");
                const updated = await actions.updateReminder(reminderId, patch);
                if (!updated?.id) throw new Error("Non sono riuscito a verificare la modifica del promemoria.");
                return { ok: true, message: "Promemoria aggiornato correttamente." };
            }
            if (action.name === "delete_reminder") {
                const reminderId = String(args.reminder_id || "").trim();
                if (!reminderId || typeof actions.deleteReminder !== "function") throw new Error("Indica il promemoria da eliminare.");
                const deleted = await actions.deleteReminder(reminderId);
                if (!deleted?.deleted) throw new Error("Non sono riuscito a eliminare il promemoria.");
                return { ok: true, message: "Promemoria eliminato." };
            }
            if (action.name === "list_calendar_events") {
                if (typeof actions.listCalendarEvents !== "function") throw new Error("Enclave Calendar non è disponibile.");
                const items = await actions.listCalendarEvents();
                const summary = Array.isArray(items) && items.length
                    ? items.map(item => "ID " + item.id + ": " + item.title + " — " + item.when + (item.location ? " — " + item.location : "")).join("\\n")
                    : "Non hai eventi futuri salvati in Enclave Calendar.";
                return { ok: true, message: summary };
            }
            if (action.name === "list_reminders") {
                if (typeof actions.listReminders !== "function") throw new Error("Enclave Reminder non è disponibile.");
                const items = await actions.listReminders();
                const summary = Array.isArray(items) && items.length
                    ? items.map(item => "ID " + item.id + ": " + item.text + " — " + item.when).join("\\n")
                    : "Non hai promemoria programmati.";
                return { ok: true, message: summary };
            }

            // Group actions: explicit user requests are executed directly by the app adapter.
            if (action.name === "get_group_info") {
                const groupName = String(args.group_name || "").trim();
                if (!groupName || typeof actions.getGroupInfo !== "function") throw new Error("Dettagli del gruppo non disponibili.");
                const info = await actions.getGroupInfo(groupName);
                return { ok: true, message: "Gruppo " + info.name + " (" + info.participantCount + "/20). " +
                    info.members.map(member => member.name + (member.role === "Proprietario" ? " [Proprietario]" : "") +
                    (member.enclaveId ? " — " + member.enclaveId : "")).join("; ") };
            }
            if (action.name === "list_private_messages") {
                const recipientName = String(args.recipient_name || "").trim();
                const resolved = resolveContact(recipientName, Array.isArray(context.contacts) ? context.contacts : []);
                if (!resolved.contact) {
                    activityStatus = "failed";
                    return { ok: false, clarification: true, message: resolved.error };
                }
                if (typeof actions.listPrivateMessages !== "function") throw new Error("Consultazione chat private non disponibile.");
                const items = await actions.listPrivateMessages({
                    contactUid: resolved.contact.uid,
                    contactName: resolved.contact.name
                }, 20);
                const summary = items.length
                    ? "Messaggi recenti nella chat con " + resolved.contact.name + ":\n" +
                        items.map(item => "[" + item.when + "] " + item.sender + ": " + item.text).join("\n")
                    : "Non risultano messaggi recenti nella chat con " + resolved.contact.name + ".";
                return { ok: true, message: summary };
            }
            if (action.name === "list_groups") {
                if (typeof actions.listGroups !== "function") throw new Error("Elenco gruppi non disponibile.");
                const groups = await actions.listGroups();
                return { ok: true, message: groups.length
                    ? "I tuoi gruppi Enclave: " + groups.map(group => group.name + " (" + group.participantCount + "/20)").join("; ")
                    : "Non fai ancora parte di gruppi Enclave." };
            }
            if (action.name === "open_group") {
                const groupName = String(args.group_name || "").trim();
                if (!groupName || typeof actions.openGroup !== "function") throw new Error("Non riesco ad aprire il gruppo richiesto.");
                const opened = await actions.openGroup(groupName);
                return { ok: true, message: "Ho aperto il gruppo " + opened.name + "." };
            }
            if (action.name === "list_group_messages") {
                const groupName = String(args.group_name || "").trim();
                if (!groupName || typeof actions.listGroupMessages !== "function") throw new Error("Consultazione messaggi dei gruppi non disponibile.");
                const items = await actions.listGroupMessages(groupName, 20);
                const summary = items.length
                    ? "Messaggi recenti nel gruppo " + groupName + ":\n" + items.map(item => "[" + item.when + "] " + item.sender + ": " + item.text).join("\n")
                    : "Non risultano messaggi recenti nel gruppo " + groupName + ".";
                return { ok: true, message: summary };
            }
            if (action.name === "create_group") {
                const name = String(args.name || "").trim();
                const ids = Array.isArray(args.member_enclave_ids) ? args.member_enclave_ids.map(value => String(value || "").trim().toUpperCase()) : [];
                if (!name || !ids.length || ids.length > 19 || ids.some(id => !/^[A-Z0-9]{2}-[A-Z0-9]{4}$/.test(id))) {
                    throw new Error("Per creare il gruppo servono un nome e da 1 a 19 Enclave ID validi.");
                }
                if (typeof actions.createGroup !== "function") throw new Error("Creazione gruppi non disponibile.");
                const saved = await actions.createGroup({ name, memberEnclaveIds: ids });
                if (!saved?.id) throw new Error("Non ho ricevuto conferma della creazione del gruppo.");
                return { ok: true, message: "Gruppo «" + saved.name + "» creato con " + saved.participantCount + " partecipanti." };
            }
            if (action.name === "add_group_member" || action.name === "remove_group_member") {
                const groupName = String(args.group_name || "").trim();
                const memberEnclaveId = String(args.member_enclave_id || "").trim().toUpperCase();
                if (!groupName || !/^[A-Z0-9]{2}-[A-Z0-9]{4}$/.test(memberEnclaveId)) throw new Error("Indica il gruppo e un Enclave ID valido.");
                const add = action.name === "add_group_member";
                const method = add ? actions.addGroupMember : actions.removeGroupMember;
                if (typeof method !== "function") throw new Error("Gestione partecipanti non disponibile.");
                const saved = await method({ groupName, memberEnclaveId });
                return { ok: true, message: (add ? "Partecipante aggiunto al gruppo " : "Partecipante rimosso dal gruppo ") + saved.name + ". Ora ci sono " + saved.participantCount + " partecipanti." };
            }
            if (action.name === "leave_group") {
                const groupName = String(args.group_name || "").trim();
                if (!groupName || typeof actions.leaveGroup !== "function") throw new Error("Uscita dai gruppi non disponibile.");
                const saved = await actions.leaveGroup(groupName);
                return { ok: true, message: "Hai abbandonato il gruppo " + saved.name + "." };
            }
            if (action.name === "send_group_message") {
                const groupName = String(args.group_name || "").trim();
                const message = String(args.message || "").trim();
                if (!groupName || !message || message.length > 4000) throw new Error("Indica il gruppo e un messaggio valido.");
                if (typeof actions.sendGroupMessage !== "function") throw new Error("Invio ai gruppi non disponibile.");
                onActivity({ type: "activity", id: action.name, label: "Sto inviando il messaggio al gruppo…", status: "running" });
                const sent = await actions.sendGroupMessage({ groupName, message, idempotencyKey: globalThis.crypto?.randomUUID?.() });
                if (!sent?.messageId) throw new Error("Non ho ricevuto conferma del salvataggio del messaggio nel gruppo.");
                return { ok: true, message: "Messaggio inviato al gruppo " + groupName + "." };
            }
            if (action.name === "set_bubble_color") {
                const color = String(args.color || "").trim();
                if (!color || typeof actions.setBubbleColor !== "function" || typeof actions.getBubbleColorName !== "function") {
                    throw new Error("Modifica del colore delle bolle non disponibile.");
                }
                const current = actions.getBubbleColorName();
                if (normalizeName(current) === normalizeName(color)) {
                    return { ok: true, message: "Le bolle sono già " + current + "." };
                }
                const saved = await actions.setBubbleColor(color);
                const actual = actions.getBubbleColorName();
                if (normalizeName(actual) !== normalizeName(saved || color)) throw new Error("Non sono riuscito a verificare il nuovo colore.");
                return { ok: true, message: "Colore delle bolle modificato in " + actual + "." };
            }
            if (action.name === "set_future_mode") {
                const normalizedEnabled = String(args.enabled).trim().toLowerCase();
                const enabled = args.enabled === true || normalizedEnabled === "true"
                    ? true
                    : args.enabled === false || normalizedEnabled === "false"
                        ? false
                        : null;
                if (enabled === null) throw new Error("Valore della modalità FUTURE non valido.");
                if (typeof actions.setFutureMode !== "function" || typeof actions.getFutureMode !== "function") {
                    throw new Error("Controllo della modalità FUTURE non disponibile.");
                }
                await actions.setFutureMode(enabled);
                if (actions.getFutureMode() !== enabled) throw new Error("Non sono riuscito a verificare la modalità FUTURE.");
                return { ok: true, message: enabled ? "Ho attivato la modalità FUTURE." : "Ho disattivato la modalità FUTURE." };
            }
            if (action.name === "set_nickname") {
                const nickname = String(args.nickname || "").trim();
                if (!nickname || nickname.length > 40 || typeof actions.setNickname !== "function") throw new Error("Nickname non valido.");
                const saved = await actions.setNickname(nickname);
                if (typeof actions.getMyNickname === "function" && normalizeName(actions.getMyNickname()) !== normalizeName(saved || nickname)) {
                    throw new Error("Non sono riuscito a verificare il nuovo nickname.");
                }
                return { ok: true, message: "Nickname aggiornato." };
            }
            if (action.name === "set_chat_wallpaper") {
                const wallpaper = String(args.wallpaper || "").trim();
                if (!wallpaper || typeof actions.setChatWallpaper !== "function") throw new Error("Sfondo non valido o funzione non disponibile.");
                const saved = await actions.setChatWallpaper(wallpaper);
                return { ok: true, message: "Sfondo della chat aggiornato" + (saved ? " a " + saved : "") + "." };
            }

            const recipientName = String(args.recipient_name || "").trim();
            const resolved = resolveContact(recipientName, Array.isArray(context.contacts) ? context.contacts : []);
            if (!resolved.contact) {
                activityStatus = "failed";
                return { ok: false, clarification: true, message: resolved.error };
            }
            const contact = resolved.contact;

            if (action.name === "open_chat") {
                if (typeof actions.openChatByUid !== "function") throw new Error("Apertura chat non disponibile.");
                await actions.openChatByUid(contact.uid);
                return { ok: true, message: "Ho aperto la chat con " + contact.name + "." };
            }
            if (action.name === "delete_last_message") {
                if (typeof actions.deleteLastPrivateMessage !== "function") throw new Error("Eliminazione messaggi non disponibile.");
                const result = await actions.deleteLastPrivateMessage({ contactUid: contact.uid, contactName: contact.name });
                if (result?.requiresConfirmation) {
                    const deleted = await actions.deleteLastPrivateMessage({
                        contactUid: contact.uid,
                        contactName: contact.name,
                        expectedMessageId: result.messageId,
                        allowRead: true
                    });
                    if (!deleted?.deleted) throw new Error(deleted?.message || "Non sono riuscito a eliminare il messaggio.");
                    return { ok: true, message: "Ho eliminato il tuo ultimo messaggio dalla chat con " + contact.name + "." };
                }
                if (!result?.deleted) throw new Error(result?.message || "Non ho trovato un tuo ultimo messaggio da eliminare.");
                return { ok: true, message: "Ho eliminato il tuo ultimo messaggio dalla chat con " + contact.name + "." };
            }
            if (action.name === "schedule_message") {
                const message = String(args.message || "").trim();
                const sendAt = String(args.send_at || "").trim();
                const whenMs = Date.parse(sendAt);
                if (!message || message.length > 4000 || !Number.isFinite(whenMs) || whenMs < Date.now() + 15000) {
                    throw new Error("Per programmare il messaggio servono un testo e un orario futuro validi.");
                }
                if (typeof actions.scheduleMessage !== "function") throw new Error("Programmazione dei messaggi non disponibile.");
                onActivity({ type: "activity", id: action.name, label: "Sto programmando il messaggio…", status: "running" });
                const saved = await actions.scheduleMessage({ uid: contact.uid, name: contact.name, message, whenMs });
                if (!saved?.id) throw new Error("Non ho ricevuto conferma del salvataggio del messaggio programmato.");
                return { ok: true, message: "Messaggio per " + contact.name + " programmato per " + new Date(whenMs).toLocaleString("it-IT") + "." };
            }
            const message = String(args.message || "").trim();
            if (!message || message.length > 4000) throw new Error("Il testo del messaggio non è valido.");
            if (action.name === "prepare_message") {
                if (typeof actions.prepareMessage !== "function") throw new Error("Preparazione della bozza non disponibile.");
                await actions.prepareMessage(contact.uid, message);
                return { ok: true, message: "Ho preparato una bozza nella chat con " + contact.name + ". Non l'ho inviata." };
            }
            if (action.name === "send_message") {
                onActivity({ type: "activity", id: action.name, label: "Sto inviando il messaggio…", status: "running" });
                if (typeof actions.sendMessage !== "function") throw new Error("Invio messaggi non disponibile.");
                const result = await actions.sendMessage(contact.uid, message, globalThis.crypto?.randomUUID?.());
                if (!result?.messageId) throw new Error("Non ho ricevuto la conferma del salvataggio del messaggio.");
                if (typeof actions.verifyMessage === "function") {
                    const verification = await actions.verifyMessage(contact.uid, message, result);
                    if (!verification?.verified) throw new Error("Il messaggio non è stato verificato nel database.");
                }
                return { ok: true, message: "Messaggio inviato a " + contact.name + "." };
            }
            return { ok: false, message: "Azione non supportata." };
        } catch (error) {
            activityStatus = "failed";
            const diagnosticCode = String(error?.code || error?.name || "ENCLAVE_AI_ACTION_FAILED")
                .replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 64) || "ENCLAVE_AI_ACTION_FAILED";
            try { onDiagnostic({ component: "enclave-ai", stage: "action_" + action.name, code: diagnosticCode, status: "error" }); } catch {}
            return { ok: false, message: error?.message || "L'azione non è riuscita." };
        } finally {
            onActivity({ type: "activity", id: action.name, label: ACTIVITY_LABELS[action.name] || "Operazione", status: activityStatus });
        }
    }

    return Object.freeze({
        async chat(history, options = {}) {
            if (!Array.isArray(history) || !history.length) throw new Error("La conversazione EnclaveAI è vuota.");
            let messages = history.filter(item =>
                item && ["user", "assistant"].includes(item.role) && typeof item.content === "string"
            ).slice(-12);
            const latestText = latestUserText(messages);
            const fastDelete = await runFastReminderDelete(latestText, actions, onActivity);
            if (fastDelete) return fastDelete;
            const fastRead = await runFastRead(latestText, actions, onActivity);
            if (fastRead) return fastRead;
            let actionsExecuted = 0;
            let researchPerformed = false;
            let lastOutcomes = [];
            const outcomeHistory = new Map();
            let needsClarification = false;
            const actionResults = new Map();
            const maxPlanningRounds = 3;
            const verifiedOutcomeAnswer = () => {
                const allOutcomes = Array.from(outcomeHistory.values());
                const succeeded = allOutcomes.filter(item => item.ok && !item.cancelled);
                const blocked = allOutcomes.filter(item => !item.ok || item.cancelled);
                const parts = [];
                if (succeeded.length) parts.push(succeeded.map(item => item.message).filter(Boolean).join(" "));
                if (blocked.length) parts.push(blocked.map(item => item.message).filter(Boolean).join(" "));
                if (needsClarification && !blocked.some(item => /[?？]\s*$/.test(String(item.message || "")))) {
                    parts.push("Quale contatto intendevi?");
                }
                return parts.join("\n");
            };

            for (let round = 0; round < maxPlanningRounds; round++) {
                let result;
                try {
                    result = await request(messages, options);
                } catch (error) {
                    // Once app actions have run, a failure in the follow-up reasoning
                    // must not erase the verified outcomes or surface as a total failure.
                    if (!actionsExecuted && !lastOutcomes.length) throw error;
                    const allOutcomes = Array.from(outcomeHistory.values());
                    const succeeded = allOutcomes.filter(item => item.ok && !item.cancelled);
                    const blocked = allOutcomes.filter(item => !item.ok || item.cancelled);
                    return {
                        answer: verifiedOutcomeAnswer() || "Ho completato i passaggi verificabili.",
                        actionsExecuted,
                        researchPerformed,
                        status: needsClarification ? "clarification_required" : (blocked.length ? "partial" : "completed")
                    };
                }
                onActivity({ type: "activity", id: "reasoning", status: "completed" });
                researchPerformed = researchPerformed || result.researchPerformed === true;
                const proposed = Array.isArray(result.actions) ? result.actions.slice(0, 4) : [];
                // Preserve an explicit "open chat with X" objective even if the
                // model omitted that tool while planning another independent action.
                const explicitOpenChat = extractExplicitOpenChatAction(messages);
                if (explicitOpenChat && !actionResults.has(actionKey(explicitOpenChat)) && !proposed.some(action =>
                    action?.name === "open_chat" &&
                    normalizeName(action.args?.recipient_name) === normalizeName(explicitOpenChat.args.recipient_name)
                )) {
                    proposed.push(explicitOpenChat);
                }
                for (const action of proposed) {
                    onActivity({ type: "activity", id: action.name, label: ACTIVITY_LABELS[action.name] || "Operazione in coda…", status: "queued" });
                }
                if (!proposed.length) {
                    return {
                        // The reasoning model owns user-facing language. Runtime outcomes are
                        // factual evidence, not canned replies; use the model's final
                        // answer whenever it has produced one.
                        answer: (typeof result.answer === "string" && result.answer.trim())
                            ? result.answer.trim()
                            : verifiedOutcomeAnswer(),
                        actionsExecuted,
                        researchPerformed,
                        status: needsClarification ? "clarification_required" : "completed"
                    };
                }

                const context = await getContext();
                lastOutcomes = [];
                let hasUnresolvedOutcome = false;
                let reusedCachedAction = false;
                let attemptedNewAction = false;
                for (let index = 0; index < proposed.length; index++) {
                    const action = proposed[index];
                    const key = actionKey(action);
                    let outcome;
                    if (actionResults.has(key)) {
                        reusedCachedAction = true;
                        outcome = actionResults.get(key);
                        onActivity({
                            type: "activity",
                            id: action.name,
                            label: ACTIVITY_LABELS[action.name] || "Operazione",
                            status: outcome.ok ? "completed" : "failed"
                        });
                    } else {
                        attemptedNewAction = true;
                        outcome = await executeAction(action, context);
                        actionResults.set(key, outcome);
                        if (outcome.ok && !outcome.cancelled) actionsExecuted++;
                    }
                    lastOutcomes.push(outcome);
                    outcomeHistory.set(key, outcome);
                    if (!reusedCachedAction && outcome.message) onActivity({ type: "partial-outcome", text: outcome.message });
                    if (outcome.clarification) needsClarification = true;
                    if (outcome.cancelled) continue;
                    if (!outcome.ok) hasUnresolvedOutcome = true;
                }

                // Repeated tool calls are served from the result cache, never re-executed.
                // Give the model another chance to turn verified facts into a
                // natural-language response instead of returning runtime wording.

                const recoveryGuidance = hasUnresolvedOutcome
                    ? "Una o più operazioni non sono riuscite o richiedono chiarimento. Non considerare fallita l'intera richiesta: completa e conserva gli esiti di tutte le altre operazioni indipendenti già proposte. Non interrompere automaticamente le operazioni successive solo perché una precedente è fallita. Evita soltanto un'azione che dipende direttamente da un prerequisito non riuscito (per esempio inviare un messaggio a un gruppo che non è stato creato). Non ripetere azioni già completate o la stessa azione fallita. Se l'esito di un invio o di una scrittura è incerto, non ritentare: comunica che non puoi verificarne l'esito. Nella risposta finale distingui i successi dai blocchi e chiedi un chiarimento mirato soltanto per questi ultimi."
                    : "Le operazioni indicate sono state completate. Formula una risposta finale veritiera e naturale senza ripeterle.";
                messages = [
                    ...messages,
                    {
                        role: "assistant",
                        content: "Esito delle operazioni richieste: " + JSON.stringify(lastOutcomes) + ". " + recoveryGuidance
                    }
                ].slice(-12);
            }

            return {
                answer: verifiedOutcomeAnswer() ||
                    "Ho completato i passaggi disponibili, ma non ho ricevuto una risposta finale.",
                actionsExecuted,
                researchPerformed,
                status: needsClarification ? "clarification_required" : "completed"
            };
        }
    });
}
