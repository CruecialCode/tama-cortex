import json, os, tempfile, unittest
from pathlib import Path
from unittest.mock import patch

import sys
sys.path.insert(0, str(Path(__file__).parents[2] / "integrations" / "tama"))
import tama

class FakeClient:
    model = "fixture/local"
    def __init__(self, answer="ok"): self.answer=answer; self.calls=[]
    def chat(self, messages, **kwargs): self.calls.append(messages); return self.answer

class TamaTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.env=patch.dict(os.environ, {"TAMA_HOME": self.tmp.name, "TAMA_INCLUDE_CORTEX":"0"})
        self.env.start()
    def tearDown(self): self.env.stop(); self.tmp.cleanup()
    def test_ask_returns_answer_and_persists_visible_turn_count(self):
        out=tama.ask("hello", session="s", client=FakeClient("reply"))
        self.assertEqual(out["answer"], "reply")
        self.assertEqual(tama.status()["turns"], 2)
    def test_accepted_lesson_is_the_only_lesson_used(self):
        client=FakeClient(json.dumps({"statement":"s","occasion":"o","action":"a","exception":"e","test":"t"}))
        out=tama.dream("verified observation", client=client)
        self.assertEqual(tama.status()["lessons"], {"proposed": 1})
        tama.set_lesson(out["candidate"], "accepted")
        self.assertEqual(tama.status()["lessons"], {"accepted": 1})
    def test_dream_malformed_output_stays_a_proposal(self):
        out=tama.dream("verified observation", client=FakeClient("not json"))
        self.assertEqual(out["status"], "proposed")
        self.assertEqual(tama.status()["lessons"], {"proposed": 1})
    def test_ask_does_not_change_weight_manifest(self):
        manifest=Path(self.tmp.name)/"manifest.json"; manifest.write_text(json.dumps({"model":"fixture","weights_mutable":False}))
        tama.ask("hello", client=FakeClient("reply"))
        self.assertEqual(json.loads(manifest.read_text())["weights_mutable"], False)

    def test_personality_contract_is_behavioral_not_a_consciousness_claim(self):
        client = FakeClient("reply")
        tama.ask("What should we do next?", client=client)
        system = "\n".join(message["content"] for message in client.calls[0] if message["role"] == "system")
        self.assertIn("observable conduct", system)
        self.assertIn("counter-model", system)
        self.assertIn("Stay quiet while a cheap experiment is still reversible", system)
        self.assertIn("Never", system)
        self.assertIn("private consciousness", system)

    def test_accepted_lesson_is_visible_as_continuity(self):
        dream_client = FakeClient(json.dumps({
            "statement": "Treat a corrected assumption as retired.",
            "occasion": "Josh supplies checked contrary evidence.",
            "action": "Update the next decision and name the retired assumption.",
            "exception": "Do not update from an unverified assertion.",
            "test": "The next isomorphic choice changes for the right reason.",
        }))
        proposal = tama.dream("Josh checked the prior assumption and it was wrong.", client=dream_client)
        tama.set_lesson(proposal["candidate"], "accepted")
        ask_client = FakeClient("updated")
        tama.ask("The evidence changed. What now?", client=ask_client)
        packet = "\n".join(message["content"] for message in ask_client.calls[0] if message["role"] == "system")
        self.assertIn("Treat a corrected assumption as retired.", packet)
        self.assertIn("The next isomorphic choice changes for the right reason.", packet)

    def test_no_history_is_a_real_fresh_harness(self):
        tama.ask("First turn", session="same", client=FakeClient("first"))
        client = FakeClient("second")
        tama.ask("Second turn", session="same", include_history=False, client=client)
        packet = "\n".join(message["content"] for message in client.calls[0] if message["role"] == "system")
        self.assertNotIn("First turn", packet)

    def test_sessions_do_not_leak_raw_turns(self):
        tama.ask("Private first turn", session="one", client=FakeClient("first"))
        client = FakeClient("second")
        tama.ask("Other session", session="two", client=client)
        packet = "\n".join(message["content"] for message in client.calls[0] if message["role"] == "system")
        self.assertNotIn("Private first turn", packet)

    def test_default_session_carries_raw_turns(self):
        tama.ask("The shared marker is local-only.", client=FakeClient("first"))
        client = FakeClient("second")
        tama.ask("Continue this conversation.", client=client)
        packet = "\n".join(message["content"] for message in client.calls[0] if message["role"] == "system")
        self.assertIn("The shared marker is local-only.", packet)

if __name__ == "__main__": unittest.main()
