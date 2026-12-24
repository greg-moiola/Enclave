import unittest

from enclave_ai.voice.contracts import validate_voice_event


class VoiceContractTests(unittest.TestCase):
    def test_valid_event_is_accepted(self):
        result = validate_voice_event({
            "name": "WAKE_DETECTED",
            "state": "listening",
        })
        self.assertEqual(result["name"], "WAKE_DETECTED")

    def test_unknown_event_is_rejected(self):
        with self.assertRaises(ValueError):
            validate_voice_event({"name": "RANDOM_EVENT"})

    def test_unknown_error_is_rejected(self):
        with self.assertRaises(ValueError):
            validate_voice_event({
                "name": "VOICE_ERROR",
                "error": "UNKNOWN_FAILURE",
            })


if __name__ == "__main__":
    unittest.main()
