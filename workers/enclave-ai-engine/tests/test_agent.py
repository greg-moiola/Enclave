import asyncio
import unittest

from enclave_ai.engine.agent import Agent


class FakeAI:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.calls = []

    async def run(self, model_id, payload):
        self.calls.append((model_id, payload))
        if self.error:
            raise self.error
        return self.response


class AgentTests(unittest.TestCase):
    def request(self):
        return {
            "request_id": "req-agent-1",
            "conversation_id": "conv-1",
            "user_id": "uid-1",
            "content": "Ciao, chi sei?",
            "context": [],
            "mode": "normal",
        }

    def test_agent_returns_model_answer_without_claiming_actions(self):
        ai = FakeAI({"response": "Sono EnclaveAI."})
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["answer"], "Sono EnclaveAI.")
        self.assertEqual(result["actions"], [])
        self.assertEqual(result["engine"]["tools_executed"], 0)
        self.assertEqual(ai.calls[0][0], "@cf/google/gemma-4-26b-a4b-it")

    def test_agent_returns_typed_failure_when_model_is_unavailable(self):
        ai = FakeAI(error=RuntimeError("private provider detail"))
        result = asyncio.run(Agent(ai).handle(self.request()))
        self.assertEqual(result["status"], "failed")
        self.assertEqual(result["error"]["code"], "MODEL_PROVIDER_UNAVAILABLE")
        self.assertTrue(result["error"]["retryable"])


if __name__ == "__main__":
    unittest.main()
