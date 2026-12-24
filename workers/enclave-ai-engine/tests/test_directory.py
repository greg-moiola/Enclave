import unittest
from enclave_ai.directory import resolve_recipient

class DirectoryResolverTests(unittest.TestCase):
    def setUp(self):
        self.directory = [
            {"uid": "uid-1", "nickname": "Luca Rossi", "enclave_id": "AB-1234"},
            {"uid": "uid-2", "nickname": "Lucia", "enclave_id": "CD-5678"},
        ]
    def test_resolves_unique_exact_nickname_case_insensitively(self):
        result = resolve_recipient("LUCA ROSSI", self.directory)
        self.assertEqual(result.status, "resolved")
        self.assertEqual(result.uid, "uid-1")
    def test_normalizes_repeated_whitespace(self):\n        self.assertEqual(resolve_recipient("  Luca   Rossi  ", self.directory).uid, "uid-1")\n    def test_resolves_exact_enclave_id(self):
        self.assertEqual(resolve_recipient("ab-1234", self.directory).uid, "uid-1")
    def test_does_not_guess_partial_nickname(self):
        self.assertEqual(resolve_recipient("Luca", self.directory).status, "not_found")
    def test_duplicate_nickname_is_ambiguous(self):
        records = self.directory + [{"uid": "uid-3", "nickname": "Luca Rossi", "enclave_id": "EF-9999"}]
        self.assertEqual(resolve_recipient("Luca Rossi", records).status, "ambiguous")
    def test_ignores_malformed_records(self):
        self.assertEqual(resolve_recipient("Luca", [None, {"uid": "x"}]).status, "not_found")
    def test_caps_candidate_scan(self):
        records = self.directory * 25 + [{"uid": "uid-hidden", "nickname": "Luca", "enclave_id": ""}]
        self.assertEqual(resolve_recipient("Luca", records).status, "not_found")

if __name__ == "__main__":
    unittest.main()
