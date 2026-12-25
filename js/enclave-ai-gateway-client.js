import { createEnclaveClientActionRunner } from "./enclave-ai-client-actions.js";

const PERMISSION_BY_TOOL = Object.freeze({
    search_users: "users.read",
    open_chat: "chats.open",
    prepare_message: "messages.draft",
    send_message: "messages.send",
    create_reminder: "reminders.write",
    create_calendar_event: "calendar.write",
    delete_conversation: "conversations.delete"
});

function gatewayEndpoint(base, path) {
    const value = String(base || "").trim();
    if (!value) throw new Error("Il nuovo Gateway EnclaveAI non è ancora configurato.");
    return value.replace(/\/+$/, "") + path;
}

async function parseResponse(response) {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(payload?.error?.message || payload?.error?.code || "Gateway EnclaveAI non disponibile (" + response.status + ").");
        error.code = payload?.error?.code || "GATEWAY_REQUEST_FAILED";
        error.status = response.status;
        throw error;
    }
    return payload;
}

export function createEnclaveAIGatewayClient({
    gatewayUrl,
    getIdToken,
    getConversationId,
    getMode = () => "normal",
    dispatch,
    verify,
    fetchImpl = globalThis.fetch
} = {}) {
    if (typeof getIdToken !== "function" || typeof getConversationId !== "function" ||
        typeof dispatch !== "function" || typeof verify !== "function" || typeof fetchImpl !== "function") {
        throw new Error("Configurazione del nuovo Agent Engine incompleta.");
    }

    const actions = createEnclaveClientActionRunner({
        gatewayUrl,
        getIdToken,
        dispatch,
        verify,
        fetchImpl
    });

    async function authenticatedRequest(path, payload) {
        const token = await getIdToken();
        if (typeof token !== "string" || !token) throw new Error("Sessione Enclave non autenticata.");
        const response = await fetchImpl(gatewayEndpoint(gatewayUrl, path), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },
            body: JSON.stringify(payload),
            cache: "no-store"
        });
        return parseResponse(response);
    }

    async function executeClientActions(result, conversationId) {
        if (result.client_execution?.status !== "tickets_issued" ||
            !Array.isArray(result.client_actions) || !result.client_actions.length) {
            return {
                answer: result.client_execution?.message ||
                    "La conferma è stata ricevuta, ma questa azione non dispone ancora di un adattatore operativo.",
                status: result.status,
                actionsExecuted: 0,
                raw: result
            };
        }

        const completed = [];
        for (const action of [...result.client_actions].sort((a, b) => a.step_index - b.step_index)) {
            const outcome = await actions.execute(action, conversationId);
            completed.push(outcome);
        }
        const answer = completed.map(item => {
            if (item.tool === "open_chat") return "Ho aperto la chat richiesta.";
            if (item.tool === "prepare_message") return "Ho preparato la bozza nella chat, senza inviarla.";
            if (item.tool === "send_message") return "Ho inviato il messaggio e verificato che sia presente nella conversazione.";
            if (item.tool === "create_reminder") return "Ho creato il promemoria e verificato che sia stato salvato.";
            if (item.tool === "create_calendar_event") return "Ho aggiunto l'evento al calendario e verificato che sia stato salvato.";
            return "Ho completato il passaggio richiesto.";
        }).join("\n");
        return { answer, status: "completed", actionsExecuted: completed.length, raw: result };
    }

    function permissionFor(result) {
        const tool = result?.plan?.steps?.[0]?.tool;
        return PERMISSION_BY_TOOL[tool] || null;
    }

    return Object.freeze({
        async chat(content) {
            const message = typeof content === "string" ? content.trim() : "";
            if (!message || message.length > 8_000) throw new Error("La richiesta EnclaveAI non è valida.");
            const conversationId = String(getConversationId() || "").trim();
            if (!conversationId || conversationId.length > 128) throw new Error("La conversazione EnclaveAI non è valida.");

            const result = await authenticatedRequest("/v1/chat", {
                content: message,
                conversation_id: conversationId,
                mode: getMode() === "future" ? "future" : "normal"
            });

            if (result.status === "plan_ready") {
                return executeClientActions(result, conversationId);
            }

            if (result.status === "awaiting_confirmation") {
                return {
                    answer: typeof result.answer === "string" ? result.answer : "Prima di procedere, mi serve la tua conferma.",
                    status: result.status,
                    actionsExecuted: 0,
                    raw: result
                };
            }

            if (result.status === "permission_required") {
                return {
                    answer: typeof result.answer === "string" ? result.answer : "Questa azione richiede un'autorizzazione.",
                    status: result.status,
                    requiredPermission: permissionFor(result),
                    raw: result
                };
            }

            if (result.status === "completed" || result.status === "clarification_required") {
                return {
                    answer: typeof result.answer === "string" ? result.answer.trim() : "",
                    status: result.status,
                    actionsExecuted: 0,
                    raw: result
                };
            }

            if (result.status === "failed") {
                const code = result.error?.code || "AGENT_ENGINE_FAILED";
                const error = new Error("EnclaveAI non è riuscita a completare la richiesta (" + code + ").");
                error.code = code;
                throw error;
            }

            throw new Error("Il nuovo Agent Engine ha restituito uno stato non riconosciuto.");
        },

        async confirm(confirmationId) {
            if (typeof confirmationId !== "string" || !/^[a-f0-9-]{36}$/i.test(confirmationId)) {
                throw new Error("Identificativo di conferma non valido.");
            }
            const conversationId = String(getConversationId() || "").trim();
            const result = await authenticatedRequest("/v1/confirmations/approve", {
                confirmation_id: confirmationId,
                conversation_id: conversationId,
                approved: true
            });
            if (result.status === "plan_ready") return executeClientActions(result, conversationId);
            if (result.status === "failed") {
                throw new Error("L'azione confermata non è stata completata: " + (result.error?.code || "ENGINE_FAILED"));
            }
            return {
                answer: result.client_execution?.message ||
                    "La conferma è stata registrata, ma l'azione richiesta non è ancora collegata a un esecutore.",
                status: result.status || "unsupported",
                actionsExecuted: 0,
                raw: result
            };
        },

        async cancelConfirmation(confirmationId) {
            if (typeof confirmationId !== "string" || !/^[a-f0-9-]{36}$/i.test(confirmationId)) {
                throw new Error("Identificativo di conferma non valido.");
            }
            const conversationId = String(getConversationId() || "").trim();
            await authenticatedRequest("/v1/confirmations/cancel", {
                confirmation_id: confirmationId,
                conversation_id: conversationId
            });
            return {
                answer: "Va bene, ho annullato l'operazione. Non ho eseguito nulla.",
                status: "cancelled",
                actionsExecuted: 0
            };
        },

        async grantPermission(permission) {
            if (!Object.values(PERMISSION_BY_TOOL).includes(permission)) {
                throw new Error("Autorizzazione EnclaveAI non riconosciuta.");
            }
            return authenticatedRequest("/v1/permissions", { permission, consent: true });
        }
    });
}
