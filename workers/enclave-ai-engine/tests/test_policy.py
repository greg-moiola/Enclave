import unittest

from enclave_ai.security.policy import evaluate_tool


class PolicyTests(unittest.TestCase):
    def test_unknown_tool_is_blocked(self):
        result = evaluate_tool("run_arbitrary_code", set(), target_is_unambiguous=True)
        self.assertFalse(result.allowed)
        self.assertEqual(result.reason, "TOOL_NOT_REGISTERED")

    def test_permission_is_required(self):
        result = evaluate_tool("open_chat", set(), target_is_unambiguous=True)
        self.assertFalse(result.allowed)
        self.assertEqual(result.reason, "PERMISSION_NOT_GRANTED")

    def test_ambiguous_target_never_executes(self):
        result = evaluate_tool(
            "open_chat", {"chats.open"}, target_is_unambiguous=False
        )
        self.assertFalse(result.allowed)
        self.assertTrue(result.requires_clarification)
        self.assertFalse(result.requires_confirmation)

    def test_sensitive_action_requires_confirmation(self):
        result = evaluate_tool(
            "send_message", {"messages.send"}, target_is_unambiguous=True
        )
        self.assertFalse(result.allowed)
        self.assertEqual(result.reason, "CONFIRMATION_REQUIRED")

    def test_explicitly_confirmed_action_can_pass_policy(self):
        result = evaluate_tool(
            "send_message",
            {"messages.send"},
            target_is_unambiguous=True,
            explicit_confirmation=True,
        )
        self.assertTrue(result.allowed)


if __name__ == "__main__":
    unittest.main()
