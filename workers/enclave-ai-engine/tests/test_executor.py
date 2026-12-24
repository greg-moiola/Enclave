import unittest

from enclave_ai.engine.executor import ActionExecutor, ToolResult


class ActionExecutorTests(unittest.IsolatedAsyncioTestCase):
    async def test_executes_steps_sequentially_with_server_idempotency_keys(self):
        calls = []

        async def adapter(arguments, key):
            calls.append((arguments, key))
            return ToolResult(True, {"saved": True}, True)

        executor = ActionExecutor({"save": adapter})
        report = await executor.execute(
            [{"tool": "save", "arguments": {"value": "a"}},
             {"tool": "save", "arguments": {"value": "b"}}],
            request_id="req-1",
        )
        self.assertEqual(report.status, "completed")
        self.assertEqual([call[1] for call in calls], ["req-1:0", "req-1:1"])
        self.assertTrue(all(item["verified"] for item in report.completed))

    async def test_stops_after_first_unverified_result(self):
        calls = []

        async def adapter(arguments, key):
            calls.append(key)
            return ToolResult(True, {"saved": True}, False)

        executor = ActionExecutor({"save": adapter})
        report = await executor.execute(
            [{"tool": "save", "arguments": {}}, {"tool": "save", "arguments": {}}],
            request_id="req-2",
        )
        self.assertEqual(report.status, "failed")
        self.assertEqual(report.error_code, "TOOL_RESULT_UNVERIFIED")
        self.assertEqual(calls, ["req-2:0"])

    async def test_reports_partial_completion_and_stops_on_adapter_error(self):
        calls = []

        async def first(arguments, key):
            calls.append(key)
            return ToolResult(True, {"saved": True}, True)

        async def second(arguments, key):
            calls.append(key)
            raise RuntimeError("private adapter detail")

        executor = ActionExecutor({"first": first, "second": second})
        report = await executor.execute(
            [{"tool": "first", "arguments": {}}, {"tool": "second", "arguments": {}}],
            request_id="req-3",
        )
        self.assertEqual(report.status, "partially_completed")
        self.assertEqual(report.failed_step, 1)
        self.assertEqual(report.error_code, "TOOL_EXECUTION_FAILED")
        self.assertEqual(calls, ["req-3:0", "req-3:1"])

    async def test_unknown_adapter_never_executes(self):
        executor = ActionExecutor({})
        report = await executor.execute(
            [{"tool": "delete_everything", "arguments": {}}],
            request_id="req-4",
        )
        self.assertEqual(report.error_code, "TOOL_ADAPTER_UNAVAILABLE")

    async def test_rejects_too_many_steps_and_empty_request_id(self):
        executor = ActionExecutor({})
        self.assertEqual((await executor.execute([], request_id="req")).error_code,
                         "INVALID_STEP_COUNT")
        self.assertEqual((await executor.execute([{"tool": "x", "arguments": {}}],
                                                 request_id=" ")).error_code,
                         "INVALID_REQUEST_ID")


if __name__ == "__main__":
    unittest.main()
