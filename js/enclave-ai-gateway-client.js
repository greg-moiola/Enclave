import { createEnclaveClientActionRunner } from "./enclave-ai-client-actions.js";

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

    return Object.freeze({
        async chat(content) {
            const message = typeof content === "string" ? content.trim() : "";
            if (!message || message.length > 8_000) throw new Error("La richiesta EnclaveAI non è valida.");
            const conversationId = String(getConversationId() || "").trim();
            if (!conversationId || conversationId.length > 128) throw new Error("La conversazione EnclaveAI non è valida.");
            const token = await getIdToken();
            if (typeof token !== "string" || !token) throw new Error("Sessione Enclave non autenticata.");

            const response = await fetchImpl(gatewayEndpoint(gatewayUrl, "/v1/chat"), {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + token
                },
                body: JSON.stringify({
                    content: message,
                    conversation_id: conversationId,
                    mode: getMode() === "future" ? "future" : "normal"
                }),
                cache: "no-store"
            });
            const result = await parseResponse(response);
            const status = result.status;

            if (status === "plan_ready") {
                if (result.client_execution?.status !== "tickets_issued" ||
                    !Array.isArray(result.client_actions) || !result.client_actions.length) {
                    const detail = result.client_execution?.message || "Il piano non contiene azioni client attualmente disponibili.";
                    return { answer: detail, status, actionsExecuted: 0, raw: result };
                }

                const completed = [];
                for (const action of [...result.client_actions].sort((a, b) => a.step_index - b.step_index)) {
                    const outcome = await actions.execute(action, conversationId);
                    completed.push(outcome);
                }
                const answer = completed.map(item =>
                    item.tool === "open_chat"
                        ? "Ho aperto la chat richiesta."
                        : item.tool === "prepare_message"
                            ? "Ho preparato la bozza nella chat, senza inviarla."
                            : "Ho completato il passaggio richiesto."
                ).join("\n");
                return { answer, status, actionsExecuted: completed.length, raw: result };
            }

            if (status === "awaiting_confirmation") {
                return {
                    answer: (typeof result.answer === "string" ? result.answer : "Questa operazione richiede una conferma.") +
                        " La schermata di conferma del nuovo motore non è ancora collegata: non ho eseguito l'azione.",
                    status,
                    actionsExecuted: 0,
                    raw: result
                };
            }

            if (status === "permission_required") {
                return {
                    answer: typeof result.answer === "string" ? result.answer : "Questa operazione richiede un'autorizzazione.",
                    status,
                    actionsExecuted: 0,
                    raw: result
                };
            }

            if (status === "completed" || status === "clarification_required") {
                return {
                    answer: typeof result.answer === "string" ? result.answer.trim() : "",
                    status,
                    actionsExecuted: 0,
                    raw: result
                };
            }

            if (status === "failed") {
                const code = result.error?.code || "AGENT_ENGINE_FAILED";
                const error = new Error("EnclaveAI non è riuscita a completare la richiesta (" + code + ").");
                error.code = code;
                throw error;
            }

            throw new Error("Il nuovo Agent Engine ha restituito uno stato non riconosciuto.");
        }
    });
}
