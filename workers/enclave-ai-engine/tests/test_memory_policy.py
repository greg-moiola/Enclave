import unittest

from enclave_ai.memory.policy import evaluate_memory_candidate


class MemoryPolicyTests(unittest.TestCase):
    def candidate(self, **overrides):
        value = {
            "category": "preferences",
            "purpose": "personalization",
            "scope": "user",
            "origin": "user_stated",
            "content": "Preferisco risposte concise.",
            "sensitive": False,
            "sensitivity_reviewed": True,
        }
        value.update(overrides)
        return value

    def consent(self, **overrides):
        value = {
            "enabled": True,
            "allowed_categories": ["preferences"],
            "allowed_purposes": ["personalization"],
            "sensitive_memory_explicitly_authorized": False,
        }
        value.update(overrides)
        return value

    def test_explicitly_consented_user_stated_preference_is_allowed(self):
        result = evaluate_memory_candidate(self.candidate(), self.consent())
        self.assertTrue(result.allowed)

    def test_memory_disabled_blocks_all_candidates(self):
        result = evaluate_memory_candidate(
            self.candidate(), self.consent(enabled=False)
        )
        self.assertEqual(result.reason, "MEMORY_DISABLED")

    def test_unconsented_category_is_blocked(self):
        result = evaluate_memory_candidate(
            self.candidate(category="habits"), self.consent()
        )
        self.assertEqual(result.reason, "CATEGORY_CONSENT_MISSING")

    def test_inferred_personal_preference_is_not_saved(self):
        result = evaluate_memory_candidate(
            self.candidate(origin="assistant_inferred"), self.consent()
        )
        self.assertEqual(result.reason, "USER_CONFIRMATION_REQUIRED")

    def test_missing_sensitivity_review_is_blocked(self):
        candidate = self.candidate()
        candidate.pop("sensitivity_reviewed")
        result = evaluate_memory_candidate(candidate, self.consent())
        self.assertEqual(result.reason, "SENSITIVITY_REVIEW_REQUIRED")

    def test_sensitive_memory_requires_explicit_consent_and_review(self):
        result = evaluate_memory_candidate(
            self.candidate(sensitive=True), self.consent()
        )
        self.assertEqual(result.reason, "SENSITIVE_MEMORY_CONSENT_MISSING")

    def test_sensitive_memory_requires_manual_review(self):
        result = evaluate_memory_candidate(
            self.candidate(sensitive=True),
            self.consent(sensitive_memory_explicitly_authorized=True),
        )
        self.assertEqual(result.reason, "SENSITIVE_MEMORY_REQUIRES_MANUAL_REVIEW")


if __name__ == "__main__":
    unittest.main()
