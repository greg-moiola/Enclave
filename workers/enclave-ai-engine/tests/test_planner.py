import json
import unittest

from enclave_ai.engine.planner import PlanError, parse_plan


class PlannerTests(unittest.TestCase):
    def plan(self, **overrides):
        value = {
            "kind": "action_plan",
            "answer": "Preparo il piano.",
            "steps": [{
                "tool": "open_chat",
                "arguments": {"recipient_name": "Luca"},
                "reason": "Aprire la chat richiesta.",
            }],
        }
        value.update(overrides)
        return value

    def test_valid_plan_is_normalized(self):
        result = parse_plan(json.dumps(self.plan()))
        self.assertEqual(result["kind"], "action_plan")
        self.assertEqual(result["steps"][0]["tool"], "open_chat")

    def test_non_string_plan_kind_is_rejected(self):
        plan = self.plan(kind=["action_plan"])
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_unknown_tool_is_rejected(self):
        plan = self.plan()
        plan["steps"][0]["tool"] = "run_shell"
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_unknown_tool_argument_is_rejected(self):
        plan = self.plan()
        plan["steps"][0]["arguments"]["execute"] = "true"
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_missing_required_tool_argument_is_rejected(self):
        plan = self.plan()
        plan["steps"][0]["arguments"] = {}
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_model_cannot_add_extra_top_level_fields(self):
        plan = self.plan()
        plan["execute_now"] = True
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_clarification_must_not_include_steps(self):
        plan = self.plan(kind="clarification")
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_action_plan_requires_at_least_one_step(self):
        plan = self.plan(steps=[])
        with self.assertRaises(PlanError):
            parse_plan(json.dumps(plan))

    def test_markdown_wrapped_json_plan_is_accepted(self):
        raw = "```json\\n" + json.dumps(self.plan()) + "\\n```"
        result = parse_plan(raw)
        self.assertEqual(result["kind"], "action_plan")

    def test_json_plan_surrounded_by_explanatory_text_is_accepted(self):
        plan = self.plan(answer='Ho capito: il testo contiene {parentesi} e "virgolette".')
        raw = "Ecco il piano richiesto:\\n" + json.dumps(plan) + "\\nFine."
        result = parse_plan(raw)
        self.assertIn("{parentesi}", result["answer"])
        self.assertIn('"virgolette"', result["answer"])

    def test_invalid_json_is_rejected(self):
        with self.assertRaises(PlanError):
            parse_plan("Here is a plan: {}")


if __name__ == "__main__":
    unittest.main()
