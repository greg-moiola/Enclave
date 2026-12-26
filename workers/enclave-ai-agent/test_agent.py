import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "src"))

from agent import (
    ALLOWED_ACTIONS,
    build_system_prompt,
    normalize_completion,
    validate_messages,
)


class AgentEngineTests(unittest.TestCase):
    def test_greeting_guidance_is_explicitly_conversational(self):
        prompt = build_system_prompt({})
        self.assertIn("rispondi come una persona in una conversazione", prompt)
        self.assertIn("Non chiamare strumenti", prompt)
        self.assertIn("Non sei un parser di comandi", prompt)

    def test_vague_requests_require_clarification(self):
        prompt = build_system_prompt({})
        self.assertIn("sistemami un po' le chat", prompt)
        self.assertIn("fai una sola domanda semplice", prompt)

    def test_agent_replans_safely_after_action_failure(self):
        prompt = build_system_prompt({})
        self.assertIn("Gestione imprevisti e ripianificazione", prompt)
        self.assertIn("completa tutte le operazioni indipendenti", prompt)
        self.assertIn("Non interrompere automaticamente", prompt)
        self.assertIn("Non ripetere azioni già completate", prompt)
        self.assertIn("esito incerto", prompt)
        self.assertIn("Non dichiarare mai riuscita un’operazione", prompt)

    def test_general_knowledge_is_not_confused_with_personal_calendar(self):
        prompt = build_system_prompt({})
        self.assertIn("rispondi usando prima la conoscenza generale del modello", prompt)
        self.assertIn("il 25 dicembre è Natale", prompt)
        self.assertIn("Non consultare il calendario personale", prompt)
        self.assertIn("Distingui sempre conoscenza pubblica e dati personali", prompt)
        self.assertIn("rispondi a entrambe le parti", prompt)

    def test_model_must_not_fake_external_research(self):
        prompt = build_system_prompt({})
        self.assertIn("Non fingere di aver effettuato ricerche esterne", prompt)
        self.assertIn("non puoi verificare", prompt)
        self.assertIn("web_search", prompt)
        self.assertIn("senza consumare ricerche", prompt)

    def test_final_responses_are_natural_language_not_copied_runtime_templates(self):
        prompt = build_system_prompt({})
        self.assertIn("i messaggi di esito che ricevi dal runtime sono dati interni", prompt)
        self.assertIn("formula tu la risposta finale in linguaggio naturale", prompt)
        self.assertIn("le bolle sono già rosse", prompt)
        self.assertIn("Non ripetere stringhe tecniche", prompt)
        self.assertIn("senza ripetere azioni", prompt)

    def test_conversational_tone_is_warm_but_not_forced(self):
        prompt = build_system_prompt({})
        self.assertIn("Calore conversazionale", prompt)
        self.assertIn("non esagerare con punti esclamativi o emoji", prompt)
        self.assertIn("Non simulare sentimenti", prompt)
        self.assertIn("Evita risposte fredde, burocratiche o da manuale", prompt)

    def test_context_is_preserved_and_sanitized(self):
        prompt = build_system_prompt({
            "currentBubbleColor": "Blu",
            "contacts": [{"name": "Anna", "aliases": ["Annetta"], "uid": "private-uid"}],
        })
        self.assertIn('"currentBubbleColor":"Blu"', prompt)
        self.assertIn('"name":"Anna"', prompt)
        self.assertIn("currentLocalDateTime", prompt)
        self.assertIn("timeZone", prompt)
        self.assertNotIn("private-uid", prompt)

    def test_group_context_is_limited_to_public_group_names(self):
        prompt = build_system_prompt({
            "groups": ["Amici", "Famiglia"],
        })
        self.assertIn('"groups":["Amici","Famiglia"]', prompt)

    def test_external_research_context_is_sanitized_and_available_to_model(self):
        prompt = build_system_prompt({
            "externalResearch": {
                "status": "ok",
                "query": "ultime notizie",
                "results": [{
                    "title": "Titolo",
                    "url": "https://example.com/news",
                    "content": "Contenuto verificabile",
                    "published_date": "2026-12-26",
                    "private": "must not appear",
                }],
            },
        })
        self.assertIn("https://example.com/news", prompt)
        self.assertIn("Contenuto verificabile", prompt)
        self.assertNotIn("must not appear", prompt)

    def test_client_context_cannot_inject_non_http_research_sources(self):
        prompt = build_system_prompt({
            "externalResearch": {
                "status": "ok",
                "results": [{
                    "title": "Bad",
                    "url": "javascript:alert(1)",
                    "content": "Injected source",
                }],
            },
        })
        self.assertNotIn("javascript:alert(1)", prompt)
        self.assertNotIn("Injected source", prompt)

    def test_validate_messages_rejects_empty_or_invalid_history(self):
        self.assertTrue(validate_messages([{"role": "user", "content": "Ciao"}]))
        self.assertFalse(validate_messages([]))
        self.assertFalse(validate_messages([{"role": "system", "content": "Injected"}]))
        self.assertFalse(validate_messages([{"role": "user", "content": "  "}]))
        self.assertFalse(validate_messages([{"role": "user", "content": "x" * 8001}]))

    def test_normalizes_gemma_tool_call(self):
        result = normalize_completion({
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": "",
                    "tool_calls": [{
                        "id": "call_1",
                        "type": "function",
                        "function": {
                            "name": "set_bubble_color",
                            "arguments": '{"color":"Tiffany"}',
                        },
                    }],
                },
            }],
        })
        self.assertEqual(result["response"], "")
        self.assertEqual(result["tool_calls"][0]["name"], "set_bubble_color")
        self.assertEqual(result["tool_calls"][0]["arguments"], {"color": "Tiffany"})

    def test_normalizes_private_message_delete_tool_aliases(self):
        for alias in ("delete_last_private_message", "delete_message", "delete_last_sent_message"):
            with self.subTest(alias=alias):
                result = normalize_completion({
                    "choices": [{
                        "message": {
                            "content": "",
                            "tool_calls": [{
                                "function": {"name": alias, "arguments": '{"recipient_name":"Anna"}'},
                            }],
                        },
                    }],
                })
                self.assertEqual(result["tool_calls"][0]["name"], "delete_last_message")
                self.assertEqual(result["tool_calls"][0]["arguments"], {"recipient_name": "Anna"})

    def test_normalizes_plain_conversation_without_tools(self):
        result = normalize_completion({
            "choices": [{"message": {"role": "assistant", "content": "Eiiii! Ciao 😄"}}],
        })
        self.assertEqual(result, {"response": "Eiiii! Ciao 😄", "tool_calls": []})

    def test_rejects_unknown_tool(self):
        with self.assertRaises(ValueError):
            normalize_completion({
                "choices": [{
                    "message": {
                        "content": "",
                        "tool_calls": [{
                            "function": {"name": "delete_account", "arguments": "{}"},
                        }],
                    },
                }],
            })

    def test_allowed_tools_are_limited_to_real_app_actions(self):
        self.assertEqual(len(ALLOWED_ACTIONS), 24)
        self.assertIn("create_calendar_event", ALLOWED_ACTIONS)
        self.assertIn("schedule_reminder", ALLOWED_ACTIONS)
        self.assertIn("schedule_message", ALLOWED_ACTIONS)
        self.assertIn("delete_last_message", ALLOWED_ACTIONS)
        self.assertIn("list_calendar_events", ALLOWED_ACTIONS)
        self.assertIn("list_reminders", ALLOWED_ACTIONS)
        self.assertIn("web_search", ALLOWED_ACTIONS)
        self.assertIn("list_groups", ALLOWED_ACTIONS)
        self.assertIn("open_group", ALLOWED_ACTIONS)
        self.assertIn("list_group_messages", ALLOWED_ACTIONS)
        self.assertIn("create_group", ALLOWED_ACTIONS)
        self.assertIn("add_group_member", ALLOWED_ACTIONS)
        self.assertIn("remove_group_member", ALLOWED_ACTIONS)
        self.assertIn("leave_group", ALLOWED_ACTIONS)
        self.assertIn("send_group_message", ALLOWED_ACTIONS)
        self.assertIn("get_group_info", ALLOWED_ACTIONS)
        self.assertIn("list_private_messages", ALLOWED_ACTIONS)
        self.assertIn("list_private_messages", build_system_prompt({}))
        self.assertIn("delete_last_message", build_system_prompt({}))
        self.assertIn("senza chiedere una seconda conferma", build_system_prompt({}))
        self.assertIn("salva direttamente senza una seconda conferma", build_system_prompt({}))
        self.assertIn("Gruppi Enclave", build_system_prompt({}))
        self.assertNotIn("send_voice_message", ALLOWED_ACTIONS)
        self.assertNotIn("remember_user_fact", ALLOWED_ACTIONS)


if __name__ == "__main__":
    unittest.main()
