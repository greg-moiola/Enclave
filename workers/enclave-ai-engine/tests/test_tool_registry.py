import unittest

from enclave_ai.engine.tool_registry import (
    ToolArgumentsError,
    validate_tool_arguments,
)


class ToolRegistryTests(unittest.TestCase):
    def test_valid_prepare_message_arguments(self):
        result = validate_tool_arguments(
            "prepare_message",
            {"recipient_name": "Luca", "message": "Arrivo."},
        )
        self.assertEqual(result["recipient_name"], "Luca")

    def test_calendar_event_schema_accepts_optional_fields(self):
        result = validate_tool_arguments(
            "create_calendar_event",
            {"title": "Visita", "start_at": "2026-12-26T11:00:00+01:00", "location": "Verona"},
        )
        self.assertEqual(result["title"], "Visita")
        self.assertEqual(result["location"], "Verona")

    def test_missing_required_argument_is_rejected(self):
        with self.assertRaises(ToolArgumentsError):
            validate_tool_arguments("send_message", {"recipient_name": "Luca"})

    def test_unknown_argument_is_rejected(self):
        with self.assertRaises(ToolArgumentsError):
            validate_tool_arguments(
                "open_chat",
                {"recipient_name": "Luca", "execute": "true"},
            )

    def test_non_string_argument_is_rejected(self):
        with self.assertRaises(ToolArgumentsError):
            validate_tool_arguments("search_users", {"query": ["Luca"]})

    def test_non_string_tool_name_is_rejected(self):
        with self.assertRaises(ToolArgumentsError):
            validate_tool_arguments(["not", "a", "tool"], {})

    def test_unknown_tool_is_rejected(self):
        with self.assertRaises(ToolArgumentsError):
            validate_tool_arguments("run_shell", {})


if __name__ == "__main__":
    unittest.main()
