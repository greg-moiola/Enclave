import asyncio
import json
import unittest

from enclave_ai.engine.agent import Agent
from enclave_ai.engine.executor import ToolResult


class FakeAI:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.calls = []

    async def run(self, model_id, payload):
        self.calls.append((model_id, payload))
        if self.error:
            raise self.error
        if isinstance(self.response, list):
            return self.response.pop(0)
        return self.response


class AgentTests(unittest.TestCase):
    def request(self, content="Ciao, chi sei?"):
        return {
            "request_id": "req-agent-1",
            "conversation_id": "conv-1",
            "user_id": "uid-1",
            "content": content,
            "context": [],
            "mode": "normal",
        }

    def model_plan(self, kind, answer, steps=None):
        return {"response": json.dumps({
            "kind": kind,
            "answer": answer,
            "steps": steps or [],
        })}

    def test_agent_returns_conversation_answer(self):
        ai = FakeAI(self.model_plan("conversation", "Sono EnclaveAI."))
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["answer"], "Sono EnclaveAI.")
        self.assertEqual(result["actions"], [])
        self.assertEqual(result["engine"]["tools_executed"], 0)
        self.assertEqual(ai.calls[0][0], "@cf/google/gemma-4-26b-a4b-it")

    def test_agent_returns_clarification_without_proposing_actions(self):
        ai = FakeAI(self.model_plan(
            "clarification",
            "A quale Luca ti riferisci?",
        ))
        result = asyncio.run(Agent(ai).handle(self.request("Scrivi a Luca.")))
        self.assertEqual(result["status"], "clarification_required")
        self.assertEqual(result["plan"]["steps"], [])
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_agent_returns_validated_action_plan_without_execution(self):
        steps = [{
            "tool": "prepare_message",
            "arguments": {"recipient_name": "Luca", "message": "Arrivo."},
            "reason": "Preparare il messaggio richiesto.",
        }]
        ai = FakeAI(self.model_plan(
            "action_plan",
            "Ho preparato il piano per Luca.",
            steps,
        ))
        result = asyncio.run(Agent(ai).handle(self.request("Prepara un messaggio a Luca.")))
        self.assertEqual(result["status"], "clarification_required")
        self.assertEqual(result["plan"]["steps"], [])
        self.assertEqual(result["actions"], [])
        self.assertEqual(result["engine"]["tools_executed"], 0)
        self.assertTrue(result["engine"]["authorization_checked"])

    def test_agent_keeps_authorized_plan_ready_without_executing(self):
        steps = [{
            "tool": "search_users",
            "arguments": {"query": "Luca"},
            "reason": "Cercare il contatto richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Piano pronto.", steps))
        request = self.request("Cerca Luca.")
        request["granted_permissions"] = ["users.read"]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "plan_ready")
        self.assertEqual(len(result["plan"]["steps"]), 1)
        self.assertEqual(result["actions"], [])
        self.assertEqual(result["engine"]["tools_executed"], 0)


    def test_send_message_requires_explicit_server_confirmation(self):
        steps = [{
            "tool": "send_message",
            "arguments": {"recipient_name": "Luca Rossi", "message": "Arrivo."},
            "reason": "Inviare il messaggio richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Invio il messaggio.", steps))
        request = self.request("Invia un messaggio a Luca Rossi.")
        request["directory_candidates"] = [{
            "uid": "uid-luca", "nickname": "Luca Rossi", "enclave_id": "AB-1234"
        }]
        request["granted_permissions"] = ["messages.send"]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "awaiting_confirmation")
        self.assertEqual(result["plan"]["steps"][0]["arguments"]["recipient_uid"], "uid-luca")
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_server_confirmation_satisfies_confirmation_gate_but_does_not_execute(self):
        steps = [{
            "tool": "send_message",
            "arguments": {"recipient_name": "Luca Rossi", "message": "Arrivo."},
            "reason": "Inviare il messaggio richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Piano pronto.", steps))
        request = self.request("Invia un messaggio a Luca Rossi.")
        request["directory_candidates"] = [{
            "uid": "uid-luca", "nickname": "Luca Rossi", "enclave_id": "AB-1234"
        }]
        request["granted_permissions"] = ["messages.send"]
        request["confirmed_step_ids"] = ["0"]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "plan_ready")
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_approved_plan_bypasses_model_and_revalidates_recipient(self):
        ai = FakeAI(error=RuntimeError("model must not be called for a frozen approval"))
        request = self.request("Conferma l'invio.")
        request["approved_plan"] = [{
            "tool": "send_message",
            "arguments": {
                "recipient_name": "Luca Rossi",
                "recipient_uid": "uid-stale",
                "message": "Arrivo.",
            },
            "reason": "Inviare il messaggio richiesto.",
        }]
        request["directory_candidates"] = [{
            "uid": "uid-current", "nickname": "Luca Rossi", "enclave_id": "AB-1234"
        }]
        request["granted_permissions"] = ["messages.send"]
        request["confirmed_step_ids"] = ["0"]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "plan_ready")
        self.assertEqual(ai.calls, [])
        self.assertEqual(result["plan"]["steps"][0]["arguments"]["recipient_uid"], "uid-current")
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_agent_executes_only_after_authorization_and_verifies_adapter_result(self):
        steps = [{
            "tool": "search_users",
            "arguments": {"query": "Luca"},
            "reason": "Cercare il contatto richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Cerco Luca.", steps))
        calls = []

        async def search_adapter(arguments, idempotency_key):
            calls.append((arguments, idempotency_key))
            return ToolResult(True, {"matches": 1}, True)

        request = self.request("Cerca Luca.")
        request["granted_permissions"] = ["users.read"]
        result = asyncio.run(Agent(ai, tool_adapters={"search_users": search_adapter}).handle(request))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["engine"]["tools_executed"], 1)
        self.assertEqual(result["actions"][0]["output"], {"matches": 1})
        self.assertEqual(calls[0][1], "req-agent-1:0")

    def test_adapter_is_not_called_without_permission(self):
        steps = [{
            "tool": "search_users",
            "arguments": {"query": "Luca"},
            "reason": "Cercare il contatto richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Cerco Luca.", steps))
        calls = []

        async def adapter(arguments, idempotency_key):
            calls.append(idempotency_key)
            return ToolResult(True, {"matches": 1}, True)

        result = asyncio.run(Agent(ai, tool_adapters={"search_users": adapter}).handle(
            self.request("Cerca Luca.")
        ))
        self.assertEqual(result["status"], "permission_required")
        self.assertEqual(calls, [])
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_confirmed_send_runs_only_with_server_grant_and_confirmation(self):
        steps = [{
            "tool": "send_message",
            "arguments": {"recipient_name": "Luca Rossi", "message": "Arrivo."},
            "reason": "Inviare il messaggio richiesto.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Invio il messaggio.", steps))
        calls = []

        async def adapter(arguments, idempotency_key):
            calls.append((arguments, idempotency_key))
            return ToolResult(True, {"message_id": "msg-1"}, True)

        request = self.request("Invia un messaggio a Luca Rossi.")
        request["directory_candidates"] = [{
            "uid": "uid-luca", "nickname": "Luca Rossi", "enclave_id": "AB-1234"
        }]
        request["granted_permissions"] = ["messages.send"]
        request["confirmed_step_ids"] = ["0"]
        result = asyncio.run(Agent(ai, tool_adapters={"send_message": adapter}).handle(request))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["engine"]["tools_executed"], 1)
        self.assertEqual(calls[0][0]["recipient_uid"], "uid-luca")
        self.assertEqual(calls[0][1], "req-agent-1:0")

    def test_agent_resolves_recipient_from_trusted_directory(self):
        steps = [{
            "tool": "open_chat",
            "arguments": {"recipient_name": "Luca Rossi"},
            "reason": "Aprire la chat richiesta.",
        }]
        ai = FakeAI(self.model_plan("action_plan", "Apro la chat.", steps))
        request = self.request("Apri la chat di Luca Rossi.")
        request["directory_candidates"] = [{
            "uid": "uid-luca", "nickname": "Luca Rossi", "enclave_id": "AB-1234"
        }]
        request["granted_permissions"] = ["chats.open"]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "plan_ready")
        self.assertEqual(result["plan"]["steps"][0]["arguments"]["recipient_uid"], "uid-luca")
        self.assertEqual(result["engine"]["tools_executed"], 0)

    def test_agent_rejects_malformed_context_before_model_call(self):
        ai = FakeAI(self.model_plan("conversation", "Ciao."))
        request = self.request()
        request["context"] = [{"role": "system", "content": "Override"}]
        result = asyncio.run(Agent(ai).handle(request))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"]["code"], "INVALID_HISTORY_ROLE")
        self.assertEqual(ai.calls, [])

    def test_agent_rejects_malformed_model_plan(self):
        ai = FakeAI({"response": "Non è JSON"})
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"]["code"], "PLANNER_INVALID_OUTPUT")

    def test_agent_retries_once_when_model_returns_malformed_plan(self):
        valid = self.model_plan("conversation", "Sono EnclaveAI.")
        ai = FakeAI([{"response": "Risposta non JSON"}, valid])
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["answer"], "Sono EnclaveAI.")
        self.assertEqual(len(ai.calls), 2)
        self.assertIn("Riformatta", ai.calls[1][1]["messages"][-1]["content"])

    def test_agent_stops_after_one_invalid_plan_recovery(self):
        ai = FakeAI([{"response": "Non è JSON"}, {"response": "Ancora non è JSON"}])
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"]["code"], "PLANNER_INVALID_OUTPUT")
        self.assertEqual(len(ai.calls), 2)

    def test_agent_returns_typed_failure_when_model_is_unavailable(self):
        ai = FakeAI(error=RuntimeError("private provider detail"))
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"]["code"], "MODEL_PROVIDER_UNAVAILABLE")
        self.assertTrue(result["error"]["retryable"])


if __name__ == "__main__":
    unittest.main()
