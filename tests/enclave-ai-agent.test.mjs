import test from "node:test";
import assert from "node:assert/strict";
import { EnclaveAIAgent } from "../js/enclave-ai-agent.js";
import { EnclaveAIClient } from "../js/enclave-ai-client.js";

function makeClient(responses) {
  return {
    history: [],
    maxHistory: 20,
    pending: false,
    requests: [],
    getHistory() { return this.history.map(item => ({ ...item })); },
    async request(messages, options) {
      this.lastMessages = messages;
      this.lastOptions = options;
      this.requests.push(messages.map(item => ({ ...item })));
      return responses.shift();
    },
    reset() { this.history = []; }
  };
}

test("Agent executes one allowlisted tool and commits a clean conversation", async () => {
  const client = makeClient([
    {
      engine: "python",
      model: "gemma",
      requestId: "r1",
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call-1",
          type: "function",
          function: { name: "open_app_view", arguments: JSON.stringify({ view: "settings" }) }
        }]
      }
    },
    {
      engine: "python",
      model: "gemma",
      requestId: "r2",
      message: { role: "assistant", content: "Ho aperto le impostazioni.", tool_calls: [] }
    }
  ]);
  const executed = [];
  const agent = new EnclaveAIAgent({
    client,
    executeTool: async action => { executed.push(action); return "Impostazioni aperte."; },
    onAction: () => { throw new Error("observer failure"); }
  });

  const result = await agent.run("Apri le impostazioni");

  assert.equal(result.answer, "Ho aperto le impostazioni.");
  assert.equal(result.engine, "python");
  assert.equal(result.actionsExecuted, 1);
  assert.deepEqual(executed, [{ type: "open_app_view", view: "settings" }]);
  assert.deepEqual(client.history.map(item => item.role), ["user", "assistant"]);
  assert.equal(client.history.length, 2);
});

test("Agent never executes a tool outside the allowlist", async () => {
  const client = makeClient([
    {
      message: {
        role: "assistant",
        content: null,
        tool_calls: [{
          id: "call-unsafe",
          type: "function",
          function: { name: "delete_entire_account", arguments: "{}" }
        }]
      }
    },
    {
      message: { role: "assistant", content: "Non posso eseguire quell'azione.", tool_calls: [] }
    }
  ]);
  let executed = false;
  const agent = new EnclaveAIAgent({
    client,
    executeTool: async () => { executed = true; return "unexpected"; }
  });

  const result = await agent.run("Elimina tutto");

  assert.equal(executed, false);
  assert.equal(result.actionsExecuted, 1);
  assert.match(client.requests[1].at(-1).content, /non autorizzato/i);
});

test("Failed model request does not pollute saved history", async () => {
  const client = {
    history: [],
    maxHistory: 20,
    getHistory() { return this.history; },
    async request() { throw new Error("provider unavailable"); }
  };
  const agent = new EnclaveAIAgent({ client, executeTool: async () => null });

  await assert.rejects(agent.run("Ciao"), /provider unavailable/);
  assert.deepEqual(client.history, []);
});


test("Typed and Voice clients keep independent history and request locks", () => {
  const auth = { currentUser: null };
  const typed = new EnclaveAIClient({ auth });
  const voice = new EnclaveAIClient({ auth });

  typed.history.push({ role: "user", content: "messaggio scritto" });
  voice.history.push({ role: "user", content: "richiesta vocale" });
  typed.pending = true;

  assert.notEqual(typed, voice);
  assert.equal(typed.pending, true);
  assert.equal(voice.pending, false);
  assert.deepEqual(typed.getHistory().map(item => item.content), ["messaggio scritto"]);
  assert.deepEqual(voice.getHistory().map(item => item.content), ["richiesta vocale"]);

  typed.reset();
  assert.deepEqual(typed.getHistory(), []);
  assert.equal(voice.getHistory().length, 1);
});
