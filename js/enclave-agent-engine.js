// Enclave Agent Engine
// Coordinates bounded tool execution for EnclaveAI.
// The model plans against the user's real goal; the client executes one tool,
// returns its verified result, and lets the model reassess before continuing.

const DEFAULT_MAX_ACTIONS = 8;
const MAX_ACTIONS_HARD_LIMIT = 12;
const MAX_CONTEXT_MESSAGES = 12;
const MAX_PENDING_ACTIONS_IN_CONTEXT = 6;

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

function resolveGoalAnchor(messages) {
    const lastUserIndex = messages.map(message => message?.role).lastIndexOf("user");
    if (lastUserIndex < 0) return null;

    // If the latest user turn answers a clarification, keep the request that
    // caused that question as the goal instead of mistaking "Marco" / "sì" /
    // "alle 18" for a new standalone objective.
    let lastAssistantIndex = -1;
    for (let index = lastUserIndex - 1; index >= 0; index--) {
        if (messages[index]?.role === "assistant") {
            lastAssistantIndex = index;
            break;
        }
    }

    if (lastAssistantIndex > 0) {
        const assistantText = typeof messages[lastAssistantIndex].content === "string"
            ? messages[lastAssistantIndex].content
            : "";
        const looksLikeClarification = assistantText.trim().endsWith("?") ||
            /(?:a chi vuoi|a chi devo|quale contatto|quale orario|che cosa devo|cosa devo|quale dei|quale colore|quale giorno|quale data|quale ora|mi confermi|vuoi che proceda)/i.test(assistantText);
        if (looksLikeClarification) {
            for (let index = lastAssistantIndex - 1; index >= 0; index--) {
                if (messages[index]?.role === "user" &&
                    typeof messages[index].content === "string" &&
                    messages[index].content.trim()) {
                    return messages[index];
                }
            }
        }
    }

    return messages[lastUserIndex];
}

function describePendingAction(action, index) {
    const safeAction = { ...action };
    delete safeAction.type;
    return `${index + 1}. ${action.type}: ${JSON.stringify(stableValue(safeAction)).slice(0, 700)}`;
}

function buildReasoningContext(conversationContext, originalRequest, executed, pendingActions = []) {
    // Preserve the full recent conversation window: it contains references,
    // corrections and clarification answers that must survive every tool turn.
    const context = conversationContext.slice(-MAX_CONTEXT_MESSAGES);
    const hasGoal = context.some(message =>
        message.role === "user" && message.content === originalRequest.content
    );
    if (!hasGoal) context.unshift(originalRequest);

    if (executed.length || pendingActions.length) {
        const outcomes = executed.length
            ? executed.map((item, index) =>
                `${index + 1}. ${item.type}: ${String(item.result).slice(0, 900)}`
            ).join("\n")
            : "Nessuna operazione completata finora.";
        const pending = pendingActions.length
            ? pendingActions.slice(0, MAX_PENDING_ACTIONS_IN_CONTEXT)
                .map(describePendingAction).join("\n")
            : "Nessuna proposta di operazione rimasta in sospeso.";
        context.push({
            role: "assistant",
            content: [
                "[STATO VERIFICATO DEL PIANO]",
                `Obiettivo da completare: ${originalRequest.content}`,
                "Operazioni completate (risultati restituiti dal client):",
                outcomes,
                "Altre operazioni proposte dal modello ma NON ancora eseguite:",
                pending,
                "Le proposte in sospeso non sono un ordine automatico: rivaluta se sono ancora pertinenti, autorizzate e necessarie alla luce dei risultati. Non ripetere quelle completate."
            ].join("\n")
        });
        context.push({
            role: "user",
            content: "Riprendi l'obiettivo nel contesto della conversazione. Considera le operazioni proposte ancora in sospeso, rivalutale e scegli al massimo una prossima azione necessaria. Se l'obiettivo è raggiunto, rispondi naturalmente senza altre operazioni. Se è emersa un'ambiguità, chiedi soltanto il chiarimento residuo."
        });
    }
    return context;
}

/**
 * request(messages) returns { answer, action } (legacy) or { answer, actions }.
 * One tool is executed per model turn; additional proposals are carried into
 * the next turn for reassessment, never executed blindly or discarded.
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
    const conversationContext = messages.slice(-MAX_CONTEXT_MESSAGES);
    const originalRequest = resolveGoalAnchor(conversationContext);
    if (!originalRequest || typeof originalRequest.content !== "string" || !originalRequest.content.trim()) {
        throw new Error("La richiesta originale di EnclaveAI non è disponibile.");
    }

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

        // Preserve the remaining proposals for reassessment after the first
        // action returns. This avoids silently losing compound intentions.
        const pendingActions = requestedActions.slice(1, 1 + MAX_PENDING_ACTIONS_IN_CONTEXT)
            .filter(action => action && typeof action.type === "string" && action.type.trim());

        const nextAction = requestedActions[0];
        if (!nextAction || typeof nextAction !== "object" ||
            typeof nextAction.type !== "string" || !nextAction.type.trim() ||
            (nextAction.args !== undefined &&
                (!nextAction.args || typeof nextAction.args !== "object" || Array.isArray(nextAction.args)))) {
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
            const finalMessages = buildReasoningContext(conversationContext, originalRequest, executed, pendingActions);
            finalMessages.push({
                role: "user",
                content: "Non eseguire altre operazioni. Riassumi ciò che è stato completato e indica chiaramente quali passaggi restano in sospeso."
            });
            const finalResponse = await request(finalMessages);
            return {
                answer: typeof finalResponse?.answer === "string" && finalResponse.answer.trim()
                    ? finalResponse.answer.trim()
                    : `Ho completato ${executed.length} operazioni. Mi fermo qui per sicurezza; possiamo continuare.`,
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
                ].join("\n"),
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
                ].join("\n"),
                actionsExecuted: executed.length,
                partialFailure: true
            };
        }

        executed.push({
            type: nextAction.type,
            result: result.trim()
        });
        workingMessages = buildReasoningContext(
            conversationContext,
            originalRequest,
            executed,
            pendingActions
        );
    }
}
