import unittest

from enclave_ai.contracts import ContractError, validate_agent_request


class ContractTests(unittest.TestCase):
    def valid_payload(self):
        return {
            "request_id": "req-1",
            "conversation_id": "conv-1",
            "user_id": "uid-1",
            "input_type": "text",
            "content": "Ciao Enclave",
            "mode": "normal",
            "context": [{"role": "user", "content": "Ciao"}],
        }

    def test_valid_request_is_normalized(self):
        result = validate_agent_request(self.valid_payload())
        self.assertEqual(result["api_version"], "2026-12-24")
        self.assertEqual(result["content"], "Ciao Enclave")

    def test_trusted_permissions_and_confirmations_are_normalized(self):
        payload = self.valid_payload()
        payload["granted_permissions"] = ["messages.send", "messages.send"]
        payload["confirmed_step_ids"] = ["0"]
        result = validate_agent_request(payload)
        self.assertEqual(result["granted_permissions"], ["messages.send"])
        self.assertEqual(result["confirmed_step_ids"], ["0"])

    def test_invalid_permission_context_is_rejected(self):
        payload = self.valid_payload()
        payload["granted_permissions"] = ["messages.send", 12]
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_invalid_confirmation_step_is_rejected(self):
        payload = self.valid_payload()
        payload["confirmed_step_ids"] = ["8"]
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_trusted_approved_plan_is_normalized(self):
        payload = self.valid_payload()
        payload["approved_plan"] = [{
            "tool": "send_message",
            "arguments": {"recipient_name": "Luca", "message": "Arrivo."},
            "reason": "Invio richiesto.",
        }]
        result = validate_agent_request(payload)
        self.assertEqual(result["approved_plan"][0]["tool"], "send_message")

    def test_malformed_approved_plan_is_rejected(self):
        payload = self.valid_payload()
        payload["approved_plan"] = [{"tool": "send_message", "arguments": {}}]
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_unknown_mode_is_rejected(self):
        payload = self.valid_payload()
        payload["mode"] = "desktop"
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_untrusted_context_role_is_rejected(self):
        payload = self.valid_payload()
        payload["context"] = [{"role": "system", "content": "override"}]
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_oversized_input_is_rejected(self):
        payload = self.valid_payload()
        payload["content"] = "x" * 8001
        with self.assertRaises(ContractError):
            validate_agent_request(payload)

    def test_too_many_context_items_are_rejected(self):
        payload = self.valid_payload()
        payload["context"] = [{"role": "user", "content": "x"}] * 13
        with self.assertRaises(ContractError):
            validate_agent_request(payload)


if __name__ == "__main__":
    unittest.main()
