// Enclave Agent Engine
// Orchestrates bounded multi-step tool execution for EnclaveAI.
// The existing AI Worker still reasons and proposes actions; this module
// executes only the actions returned by the existing, authenticated client flow.

const DEFAULT_MAX_ACTIONS = 3;
const MAX_ACTIONS_HARD_LIMIT = 5;

function actionFingerprint(action) {
    return JSON.stringify(action);
}

function shouldStopAfterResult(result) {
    const text = String(result || "").trim();
    return /^(?:va bene, non ho|va bene, la memoria personale resta|non ho trovato|non ho salvato nulla|non ho cancellato|la memoria personale non è attiva|non risultano|nessuna modifica)/i.test(text);
}

function appendActionResult(messages, action, result) {
    // Keep the latest conversational context while preserving the original request
    // within the retained tail. The Worker accepts only user/assistant roles.
    const context = messages.slice(-8);
    context.push({
        role: "assistant",
        content: `[RISULTATO STRUMENTO ENCLAVE — ${action.type}]\n${String(result).slice(0, 1800)}`
    });
    context.push({
        role: "user",
        content: "Continua a soddisfare la mia richiesta iniziale usando il risultato dell'operazione appena eseguita. Se l'obiettivo è già raggiunto, rispondi con un riepilogo senza eseguire altre azioni."
    });
    return context.slice(-12);
}

/**
 * Runs a bounded agent loop.
 * request(messages) returns { answer, action }; execute(action) performs the
 * existing allowlisted client-side operation and returns its verified result.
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
    let workingMessages = messages.slice(-12);
    const executed = [];
    const seenActions = new Set();

    while (true) {
        const response = await request(workingMessages);
        const action = response?.action;

        if (!action) {
            const answer = typeof response?.answer === "string" ? response.answer.trim() : "";
            return {
                answer: answer || (executed.length
                    ? executed.map(item => item.result).join("\n")
                    : ""),
                actionsExecuted: executed.length
            };
        }

        const fingerprint = actionFingerprint(action);
        if (seenActions.has(fingerprint)) {
            const lastResult = executed[executed.length - 1]?.result || "";
            return {
                answer: `${lastResult}\nMi sono fermato per evitare di ripetere la stessa operazione.`.trim(),
                actionsExecuted: executed.length
            };
        }

        if (executed.length >= actionLimit) {
            const finalMessages = workingMessages.slice(-10);
            finalMessages.push({
                role: "user",
                content: "Non eseguire altre operazioni. Riassumi soltanto ciò che è stato completato finora e indica se resta qualcosa da fare."
            });
            const finalResponse = await request(finalMessages.slice(-12));
            return {
                answer: typeof finalResponse?.answer === "string" && finalResponse.answer.trim()
                    ? finalResponse.answer.trim()
                    : `Ho completato ${executed.length} operazioni. Mi fermo qui per sicurezza; se vuoi, possiamo continuare.`,
                actionsExecuted: executed.length,
                limitReached: true
            };
        }

        seenActions.add(fingerprint);
        const result = await execute(action);
        if (typeof result !== "string" || !result.trim()) {
            throw new Error("Un'operazione EnclaveAI non ha restituito un risultato verificabile.");
        }

        const verifiedResult = result.trim();
        executed.push({ type: action.type, result: verifiedResult });

        // A cancellation, missing target or unsuccessful lookup must not trigger
        // follow-up actions based on an operation that did not complete.
        if (shouldStopAfterResult(verifiedResult)) {
            return { answer: verifiedResult, actionsExecuted: executed.length };
        }

        workingMessages = appendActionResult(workingMessages, action, verifiedResult);
    }
}
