// Authenticated bridge between Gateway-issued one-time tickets and the Enclave UI.
// The browser never supplies action arguments: they are read only from the claimed ticket.
const ALLOWED_TOOLS = new Set(["open_chat", "prepare_message", "send_message", "create_reminder", "create_calendar_event"]);

function endpoint(base, path) {
    const value = String(base || "").trim();
    if (!value) throw new Error("Gateway EnclaveAI non configurato.");
    return value.replace(/\/+$/, "") + path;
}

async function readJson(response, label) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data?.error?.code || data?.message || label + " (" + response.status + ")");
        error.status = response.status;
        error.code = data?.error?.code || "GATEWAY_REQUEST_FAILED";
        throw error;
    }
    return data;
}

export function createEnclaveClientActionRunner({
    gatewayUrl,
    getIdToken,
    dispatch,
    verify,
    fetchImpl = globalThis.fetch
} = {}) {
    if (typeof getIdToken !== "function" || typeof dispatch !== "function" || typeof verify !== "function" || typeof fetchImpl !== "function") {
        throw new Error("Configurazione adattatore EnclaveAI incompleta.");
    }

    async function request(path, payload) {
        const token = await getIdToken();
        if (typeof token !== "string" || !token) throw new Error("Sessione Enclave non autenticata.");
        const response = await fetchImpl(endpoint(gatewayUrl, path), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Authorization": "Bearer " + token
            },
            body: JSON.stringify(payload),
            cache: "no-store"
        });
        return readJson(response, "Richiesta Gateway non riuscita");
    }

    async function report(ticketId, conversationId, outcome, verification = null) {
        return request("/v1/actions/report", {
            ticket_id: ticketId,
            conversation_id: conversationId,
            outcome,
            verified: verification?.verified === true,
            ...(verification?.reference ? { verification_ref: String(verification.reference).slice(0, 256) } : {})
        });
    }

    return Object.freeze({
        async execute(clientAction, conversationId) {
            if (!clientAction || typeof clientAction.ticket_id !== "string" ||
                !/^[a-f0-9-]{36}$/i.test(clientAction.ticket_id) ||
                !ALLOWED_TOOLS.has(clientAction.tool) ||
                !Number.isInteger(clientAction.step_index) ||
                typeof conversationId !== "string" || !conversationId.trim()) {
                throw new Error("Ticket azione EnclaveAI non valido.");
            }

            const ticket = await request("/v1/actions/claim", {
                ticket_id: clientAction.ticket_id,
                conversation_id: conversationId
            });

            if (ticket.ticket_id !== clientAction.ticket_id ||
                ticket.conversation_id !== conversationId ||
                ticket.tool !== clientAction.tool ||
                !ALLOWED_TOOLS.has(ticket.tool) ||
                !ticket.arguments || typeof ticket.arguments !== "object" || Array.isArray(ticket.arguments)) {
                throw new Error("Il ticket Gateway non corrisponde all'azione richiesta.");
            }

            try {
                var dispatchResult = await dispatch(ticket.tool, Object.freeze({ ...ticket.arguments }), ticket.idempotency_key);
            } catch (error) {
                await report(ticket.ticket_id, conversationId, "failed").catch(() => {});
                throw error;
            }

            let verification;
            try {
                verification = await verify(ticket.tool, ticket.arguments, dispatchResult);
            } catch (error) {
                await report(ticket.ticket_id, conversationId, "uncertain").catch(() => {});
                throw error;
            }

            if (!verification || verification.verified !== true ||
                typeof verification.reference !== "string" || !verification.reference.trim()) {
                await report(ticket.ticket_id, conversationId, "uncertain").catch(() => {});
                throw new Error("Azione eseguita, ma non ho potuto verificarne lo stato nella PWA.");
            }

            await report(ticket.ticket_id, conversationId, "succeeded", verification);
            return {
                ok: true,
                tool: ticket.tool,
                step_index: ticket.step_index,
                verification_ref: verification.reference
            };
        }
    });
}
