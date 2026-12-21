// Enclave Agent Engine
// Coordinates bounded tool execution for EnclaveAI.
// Execute one tool at a time. After each verified result, ask the model to
// reassess the original goal before choosing the next operation.

const DEFAULT_MAX_ACTIONS = 8;
const MAX_ACTIONS_HARD_LIMIT = 12;

function actionFingerprint(action) {
    return JSON.stringify(action);
}

function shouldStopAfterResult(result) {
    const text = String(result || "").trim();
    return /^(?:va bene, non ho|va bene, la memoria personale resta|non ho trovato|non ho salvato nulla|non ho cancellato|la memoria personale non è attiva|non risultano|nessuna modifica)/i.test(text);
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
            content: "Riprendi dall'obiettivo originale tenendo conto di tutti i risultati verificati. Le operazioni già completate non vanno ripetute. Valuta se l'obiettivo è già raggiunto; se restano passaggi necessari, considera dipendenze e ambiguità prima di procedere. Se non serve altro, rispondi in modo naturale."
        });
    }
    return context;
}

/**
 * request(messages) returns { answer, action } (legacy) or { answer, actions }.
 * Actions in one batch are executed concurrently; later batches are coordinated
 * by another model turn, so dependencies are never guessed by the client.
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
        const batch = Array.isArray(response?.actions)
            ? response.actions
            : response?.action
                ? [response.action]
                : [];

        if (!batch.length) {
            const answer = typeof response?.answer === "string" ? response.answer.trim() : "";
            return {
                answer: answer || (executed.length
                    ? executed.map(item => item.result).join("\n")
                    : ""),
                actionsExecuted: executed.length
            };
        }

        const uniqueBatch = [];
        for (const action of batch) {
            if (!action || typeof action.type !== "string") {
                throw new Error("EnclaveAI ha restituito un'operazione non valida.");
            }
            const fingerprint = actionFingerprint(action);
            if (seenActions.has(fingerprint) || uniqueBatch.some(item => actionFingerprint(item) === fingerprint)) {
                const completed = executed.map(item => item.result).filter(Boolean).join("\n");
                return {
                    answer: [completed, "Mi sono fermato per evitare di ripetere un'operazione già richiesta."].filter(Boolean).join("\n"),
                    actionsExecuted: executed.length
                };
            }
            uniqueBatch.push(action);
        }

        // Even if a provider returns multiple tool calls, execute only the first.
        // The next model turn must observe its result and consciously choose what follows.
        const nextAction = uniqueBatch[0];

        if (executed.length + 1 > actionLimit) {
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

        seenActions.add(actionFingerprint(nextAction));
        const outcomes = await Promise.allSettled([execute(nextAction)]);
        const batchResults = outcomes.map((outcome, index) => {
            const action = nextAction;
            if (outcome.status === "rejected") {
                return {
                    type: action.type,
                    result: `Operazione non riuscita: ${outcome.reason?.message || "errore sconosciuto"}`,
                    failed: true
                };
            }
            if (typeof outcome.value !== "string" || !outcome.value.trim()) {
                return {
                    type: action.type,
                    result: "Operazione non riuscita: il client non ha restituito una conferma verificabile.",
                    failed: true
                };
            }
            return { type: action.type, result: outcome.value.trim(), failed: false };
        });

        executed.push(...batchResults);
        if (batchResults.some(item => item.failed)) {
            const completed = batchResults.filter(item => !item.failed).map(item => item.result);
            const failed = batchResults.filter(item => item.failed).map(item => item.result);
            return {
                answer: [
                    ...completed,
                    ...failed,
                    "Mi sono fermato dopo il problema per non avviare altre operazioni su uno stato incompleto."
                ].join("\n"),
                actionsExecuted: executed.length,
                partialFailure: true
            };
        }

        const stopResult = batchResults.find(item => shouldStopAfterResult(item.result));
        if (stopResult) {
            return {
                answer: batchResults.map(item => item.result).join("\n"),
                actionsExecuted: executed.length
            };
        }

        workingMessages = buildReasoningContext(conversationContext, originalRequest, executed);
    }
}
