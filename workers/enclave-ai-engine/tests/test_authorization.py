import unittest

from enclave_ai.security.authorization import authorize_plan


class AuthorizationTests(unittest.TestCase):
    def test_missing_permission_blocks_action(self):
        result = authorize_plan(
            [{"tool": "open_chat", "arguments": {
                "recipient_name": "Luca",
                "recipient_uid": "uid-luca",
            }}],
            set(),
        )
        self.assertEqual(result.status, "permission_required")
        self.assertEqual(result.reason, "PERMISSION_NOT_GRANTED")

    def test_recipient_name_is_not_enough_to_resolve_target(self):
        result = authorize_plan(
            [{"tool": "open_chat", "arguments": {"recipient_name": "Luca"}}],
            {"chats.open"},
        )
        self.assertEqual(result.status, "clarification_required")
        self.assertEqual(result.reason, "TARGET_AMBIGUOUS")

    def test_unique_recipient_uid_passes_read_permission(self):
        result = authorize_plan(
            [{"tool": "open_chat", "arguments": {
                "recipient_name": "Luca",
                "recipient_uid": "uid-luca",
            }}],
            {"chats.open"},
        )
        self.assertEqual(result.status, "authorized")

    def test_send_requires_confirmation_after_permission(self):
        result = authorize_plan(
            [{"tool": "send_message", "arguments": {
                "recipient_name": "Luca",
                "recipient_uid": "uid-luca",
                "message": "Arrivo.",
            }}],
            {"messages.send"},
        )
        self.assertEqual(result.status, "awaiting_confirmation")

    def test_confirmation_does_not_replace_permission(self):
        result = authorize_plan(
            [{"tool": "send_message", "arguments": {
                "recipient_name": "Luca",
                "recipient_uid": "uid-luca",
                "message": "Arrivo.",
            }}],
            set(),
            confirmed_step_ids={"0"},
        )
        self.assertEqual(result.status, "permission_required")

    def test_unknown_tool_fails_closed(self):
        result = authorize_plan(
            [{"tool": "run_shell", "arguments": {}}],
            {"*"},
        )
        self.assertEqual(result.status, "failed")
        self.assertEqual(result.reason, "TOOL_NOT_REGISTERED")


if __name__ == "__main__":
    unittest.main()
