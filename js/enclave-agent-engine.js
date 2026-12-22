// Enclave Agent Engine
// Coordinates bounded tool execution for EnclaveAI.
// The model plans against the original goal; the client executes one tool,
// returns its verified result, and lets the model reassess before continuing.

const DEFAULT_MAX_ACTIONS = 8;
const MAX_ACTIONS_HARD_LIMIT = 12;

function stableValue(value) {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value && typeof value === "object") {
        return Object.keys(value).sort().reduce((result, key) => {
            result[key] = stableValue(value[key]);
            return result;
        }, {});
    }
    return value;
}

function actionFingerprint(action) {
    return JSON.stringify(stableValue(action));
}

function buildReasoningContext(conversationContext, originalRequest, executed) {
    // Keep the user's actual goal stable across every reasoning round.
    const context = conversationContext.slice(-9);
    const hasOriginalRequest = context.some(message =>
        message.role === "user" && message.content === originalRequest.content
    );
    if (!hasOriginalRequest) context.unshift(originalRequest);

    if (executed.length) {
        const outcomes = executed.map((item, index) =>
            `${index + 1}. ${item.type}: ${String(item.result).slice(0, 900)}`
        ).join("\n");
        context.push({
            role: "assistant",
            content: `[STATO VERIFICATO DEL PIANO — non ripetere le operazioni già completate]\nObiettivo originale: ${originalRequest.content}\nRisultati effettivi:\n${outcomes}`
        });
        context.push({
            role: "user",
            content: "Riprendi dall'obiettivo originale tenendo conto di tutti i risultati verificati. Le operazioni già completate non vanno ripetute. Valuta dipendenze, ambiguità e passaggi ancora necessari. Se l'obiettivo è raggiunto, rispondi in modo naturale senza altre operazioni."
        });
    }
    return context;
}

/**
 * request(messages) returns { answer, action } (legacy) or { answer, actions }.
 * Only the first requested action is executed. The next model turn receives
 * the verified result before it can choose another action.
 */
export async function runEnclaveAgent({
    messages,
    request,
    execute,
    maxActions = DEFAULT_MAX_ACTIONS
} = {}) {
    if (!Array.isArray(messages) || !messages.length) {
        throw new Error("Contesto della richiesta EnclaveAI non valido.");
    }
    if (typeof request !== "function" || typeof execute !== "function") {
        throw new Error("Configurazione dell'Agent Engine incompleta.");
    }

    const actionLimit = Math.max(
        1,
        Math.min(MAX_ACTIONS_HARD_LIMIT, Number(maxActions) || DEFAULT_MAX_ACTIONS)
    );
    const conversationContext = messages.slice(-9);
    const originalRequest = [...messages].reverse().find(message =>
        message?.role === "user" && typeof message.content === "string" && message.content.trim()
    );
    if (!originalRequest) throw new Error("La richiesta originale di EnclaveAI non è disponibile.");

    let workingMessages = buildReasoningContext(conversationContext, originalRequest, []);
    const executed = [];
    const seenActions = new Set();

    while (true) {
        const response = await request(workingMessages);
        const requestedActions = Array.isArray(response?.actions)
            ? response.actions
            : response?.action
                ? [response.action]
                : [];

        if (!requestedActions.length) {
            const answer = typeof response?.answer === "string" ? response.answer.trim() : "";
            return {
                answer: answer || (executed.length
                    ? executed.map(item => item.result).join("\n")
                    : ""),
                actionsExecuted: executed.length
            };
        }

        // The Worker is configured for one tool call per model turn. Keep this
        // guard in the client too, so a provider response can never fan out.
        const nextAction = requestedActions[0];
        if (!nextAction || typeof nextAction.type !== "string" || !nextAction.type.trim()) {
            throw new Error("EnclaveAI ha restituito un'operazione non valida.");
        }

        const fingerprint = actionFingerprint(nextAction);
        if (seenActions.has(fingerprint)) {
            const completed = executed.map(item => item.result).filter(Boolean).join("\n");
            return {
                answer: [completed, "Mi sono fermato per evitare di ripetere un'operazione già richiesta."].filter(Boolean).join("\n"),
                actionsExecuted: executed.length,
                repeatedAction: true
            };
        }

        if (executed.length >= actionLimit) {
            const finalMessages = buildReasoningContext(conversationContext, originalRequest, executed);
            finalMessages.push({
                role: "user",
                content: "Non eseguire altre operazioni. Riassumi soltanto ciò che è stato completato finora e indica chiaramente cosa resta da fare, mantenendo come riferimento l'obiettivo originale."
            });
            const finalResponse = await request(finalMessages);
            return {
                answer: typeof finalResponse?.answer === "string" && finalResponse.answer.trim()
                    ? finalResponse.answer.trim()
                    : `Ho completato ${executed.length} operazioni. Mi fermo qui per sicurezza; se vuoi, possiamo continuare.`,
                actionsExecuted: executed.length,
                limitReached: true
            };
        }

        seenActions.add(fingerprint);
        let result;
        try {
            result = await execute(nextAction);
        } catch (error) {
            const completed = executed.map(item => item.result).filter(Boolean);
            return {
                answer: [
                    ...completed,
                    `Operazione non riuscita: ${error?.message || "errore sconosciuto"}.`,
                    "Mi sono fermato per non proseguire su uno stato incompleto."
                ].join("\\n"),
                actionsExecuted: executed.length,
                partialFailure: true
            };
        }

        if (typeof result !== "string" || !result.trim()) {
            const completed = executed.map(item => item.result).filter(Boolean);
            return {
                answer: [
                    ...completed,
                    "Operazione non riuscita: il client non ha restituito una conferma verificabile.",
                    "Mi sono fermato per sicurezza."
                ].join("\\n"),
                actionsExecuted: executed.length,
                partialFailure: true
            };
        }

        executed.push({
            type: nextAction.type,
            result: result.trim()
        });
        workingMessages = buildReasoningContext(conversationContext, originalRequest, executed);
    }
}
