/**
 * EnclaveAI Client v2
 *
 * UI-independent conversation transport. It knows nothing about the DOM,
 * microphone, orb, Future Mode, Firebase data models, or tool execution.
 */
export class EnclaveAIClient {
  constructor({ auth, endpoint = "https://enclave-ai-gateway.gpvyw7wnf8.workers.dev/v1/chat", maxHistory = 20 } = {}) {
    if (!auth) throw new TypeError("EnclaveAIClient requires Firebase Auth.");
    this.auth = auth;
    this.endpoint = endpoint;
    this.maxHistory = Math.max(2, Math.min(40, Number(maxHistory) || 20));
    this.history = [];
    this.pending = false;
    this.authUid = auth.currentUser?.uid || null;
    if (typeof auth.onAuthStateChanged === "function") {
      auth.onAuthStateChanged(user => {
        const nextUid = user?.uid || null;
        if (nextUid !== this.authUid) this.reset();
        this.authUid = nextUid;
      });
    }
  }

  reset() {
    this.history = [];
  }

  getHistory() {
    return this.history.map(message => ({ ...message }));
  }

  async request(messages, { mode = "text", clientContext = {} } = {}) {
    if (this.pending) throw this.error("REQUEST_IN_PROGRESS", "EnclaveAI sta già elaborando una richiesta.");
    if (!Array.isArray(messages) || !messages.length || messages.length > 40) {
      throw this.error("INVALID_CONTEXT", "Contesto della conversazione non valido.");
    }
    if (!["text", "voice"].includes(mode)) throw this.error("INVALID_MODE", "Modalità di richiesta non valida.");

    const user = this.auth.currentUser;
    if (!user || !user.emailVerified) throw this.error("AUTH_REQUIRED", "Accedi a Enclave con un account verificato.");
    this.pending = true;
    try {
      const idToken = await user.getIdToken(true);
      const response = await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${idToken}`
        },
        body: JSON.stringify({
          mode,
          messages,
          clientContext: {
            now: typeof clientContext.now === "string" ? clientContext.now : new Date().toISOString(),
            timeZone: typeof clientContext.timeZone === "string"
              ? clientContext.timeZone
              : (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
          }
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw this.error(
          result.code || `HTTP_${response.status}`,
          result.error || `EnclaveAI non disponibile (${response.status}).`,
          response.status
        );
      }
      const message = result.choices?.[0]?.message;
      if (!message || typeof message !== "object") {
        throw this.error("INVALID_CORE_RESPONSE", "EnclaveAI ha restituito una risposta non valida.");
      }
      return {
        message,
        engine: result.engine || "unknown",
        model: result.model || null,
        requestId: result.request_id || null
      };
    } finally {
      this.pending = false;
    }
  }

  async send(text, { mode = "text", clientContext = {} } = {}) {
    const content = typeof text === "string" ? text.trim() : "";
    if (!content) throw this.error("EMPTY_MESSAGE", "Non ho ricevuto una richiesta.");
    const nextHistory = [...this.history, { role: "user", content }].slice(-this.maxHistory);
    const result = await this.request(nextHistory, { mode, clientContext });
    const message = result.message;
    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      throw this.error("AGENT_ORCHESTRATOR_REQUIRED", "La richiesta richiede un'azione che deve essere gestita dall'Agent Engine.");
    }
    const answer = typeof message.content === "string" ? message.content.trim() : "";
    if (!answer) throw this.error("EMPTY_CORE_RESPONSE", "EnclaveAI non ha generato una risposta.");
    this.history = [...nextHistory, { role: "assistant", content: answer }].slice(-this.maxHistory);
    return { answer, engine: result.engine, model: result.model, requestId: result.requestId };
  }

  error(code, message, status = null) {
    const error = new Error(message);
    error.code = code;
    error.status = status;
    return error;
  }
}
