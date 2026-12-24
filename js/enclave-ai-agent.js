/**
 * EnclaveAI Agent Engine v2
 *
 * Owns multi-step reasoning orchestration. The Python Core proposes tools;
 * this client-side adapter validates each proposal and delegates execution
 * to the Enclave app's explicitly injected action bridge.
 */
const ALLOWED_TOOLS = new Set([
  "send_private_message", "open_private_chat", "open_app_view", "call_contact",
  "set_bubble_color", "set_nickname", "get_profile_settings", "read_unread_messages",
  "search_messages", "summarize_chat", "list_groups", "open_group_chat",
  "summarize_group_chat", "schedule_message", "schedule_reminder", "save_memory",
  "list_memories", "search_memories", "edit_memory", "delete_memory",
  "clear_memory", "enable_memory", "disable_memory", "create_task", "list_tasks",
  "complete_task", "create_calendar_event",
  "set_chat_wallpaper", "list_calendar_events"
]);

export class EnclaveAIAgent {
  constructor({ client, executeTool, maxActions = 8, onAction = null } = {}) {
    if (!client || typeof client.request !== "function") {
      throw new TypeError("EnclaveAIAgent requires an EnclaveAIClient.");
    }
    if (typeof executeTool !== "function") {
      throw new TypeError("EnclaveAIAgent requires an application action adapter.");
    }
    this.client = client;
    this.executeTool = executeTool;
    this.maxActions = Math.max(1, Math.min(12, Number(maxActions) || 8));
    this.onAction = typeof onAction === "function" ? onAction : null;
    this.pending = false;
  }

  reset() {
    this.client.reset();
  }

  async run(text, { mode = "text", clientContext = {} } = {}) {
    const content = typeof text === "string" ? text.trim() : "";
    if (!content) throw this.error("EMPTY_MESSAGE", "Non ho ricevuto una richiesta.");
    if (this.pending) throw this.error("AGENT_BUSY", "EnclaveAI sta già elaborando una richiesta.");

    this.pending = true;
    const messages = [...this.client.getHistory(), { role: "user", content }];
    let executedActions = 0;
    let lastMeta = { engine: "unknown", model: null, requestId: null };

    try {
      while (executedActions <= this.maxActions) {
        const result = await this.client.request(messages, { mode, clientContext });
        lastMeta = { engine: result.engine, model: result.model, requestId: result.requestId };
        const message = result.message;
        const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

        if (!calls.length) {
          const answer = typeof message.content === "string" ? message.content.trim() : "";
          if (!answer) throw this.error("EMPTY_CORE_RESPONSE", "EnclaveAI non ha generato una risposta.");
          messages.push({ role: "assistant", content: answer });
          this.client.history = messages
            .filter(item => (item.role === "user" || item.role === "assistant") && typeof item.content === "string" && item.content.trim())
            .slice(-this.client.maxHistory);
          return { answer, ...lastMeta, actionsExecuted: executedActions };
        }

        if (executedActions + calls.length > this.maxActions) {
          throw this.error("ACTION_LIMIT_REACHED", "La richiesta richiede troppi passaggi. La divido in richieste più piccole.");
        }

        messages.push({
          role: "assistant",
          content: typeof message.content === "string" ? message.content : null,
          tool_calls: calls
        });

        for (let index = 0; index < calls.length; index++) {
          const call = calls[index];
          const callId = typeof call?.id === "string" ? call.id : "";
          const name = call?.function?.name;
          let args = {};
          let toolResult = "";

          try {
            if (!callId || !ALLOWED_TOOLS.has(name)) {
              throw this.error("TOOL_NOT_ALLOWED", "Il motore ha proposto uno strumento non autorizzato.");
            }
            const rawArgs = call.function.arguments;
            args = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs;
            if (!args || typeof args !== "object" || Array.isArray(args)) {
              throw this.error("INVALID_TOOL_ARGUMENTS", "I parametri dell'azione non sono validi.");
            }
            this.notifyAction({ stage: "start", name, args });
            const result = await this.executeTool({ type: name, ...args });
            toolResult = typeof result === "string" ? result : JSON.stringify(result ?? { ok: true });
            this.notifyAction({ stage: "complete", name, args, result: toolResult });
          } catch (error) {
            toolResult = `Azione non completata: ${error?.message || "errore non specificato"}`;
            this.notifyAction({ stage: "error", name, args, error });
          }

          messages.push({
            role: "tool",
            tool_call_id: callId || `invalid_call_${executedActions + 1}`,
            content: String(toolResult).slice(0, 12000)
          });
          executedActions += 1;
        }
      }
      throw this.error("ACTION_LOOP_LIMIT", "Non sono riuscito a completare tutti i passaggi della richiesta.");
    } catch (error) {
      // Only successful turns are committed to the conversational context.
      throw error;
    } finally {
      this.pending = false;
    }
  }

  notifyAction(detail) {
    try { this.onAction?.(detail); }
    catch (error) { console.warn("EnclaveAI action observer failed:", error); }
  }

  error(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }
}
