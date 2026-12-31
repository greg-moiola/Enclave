import json
from typing import Any


MODEL_ID = "@cf/google/gemma-4-26b-a4b-it"
MAX_MESSAGES = 12
MAX_MESSAGE_LENGTH = 8000
MAX_TOOLS = 28
ALLOWED_ACTIONS = {
    "set_bubble_color",
    "set_future_mode",
    "open_chat",
    "prepare_message",
    "send_message",
    "delete_last_message",
    "set_nickname",
    "set_chat_wallpaper",
    "create_calendar_event",
    "update_calendar_event",
    "delete_calendar_event",
    "schedule_reminder",
    "update_reminder",
    "delete_reminder",
    "schedule_message",
    "list_calendar_events",
    "list_reminders",
    "web_search",
    "list_groups",
    "open_group",
    "list_group_messages",
    "create_group",
    "add_group_member",
    "remove_group_member",
    "leave_group",
    "send_group_message",
    "get_group_info",
    "list_private_messages",
}


def _tool(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": required,
                "additionalProperties": False,
            },
        },
    }


CHAT_TOOLS = [
    _tool("set_bubble_color", "Cambia il colore delle bolle dei messaggi dell'utente.", {
        "color": {"type": "string", "enum": ["Rosso", "Arancione", "Giallo oro", "Verde", "Blu", "Tiffany", "Viola", "Rosa", "Marrone", "Nero"]},
    }, ["color"]),
    _tool("set_future_mode", "Attiva o disattiva la modalità FUTURE dell'interfaccia Enclave.", {
        "enabled": {"type": "string", "enum": ["true", "false"]},
    }, ["enabled"]),
    _tool("open_chat", "Apre una chat privata esistente solo quando l'utente lo chiede chiaramente.", {
        "recipient_name": {"type": "string"},
    }, ["recipient_name"]),
    _tool("prepare_message", "Prepara una bozza in una chat privata senza inviarla.", {
        "recipient_name": {"type": "string"},
        "message": {"type": "string"},
    }, ["recipient_name", "message"]),
    _tool("send_message", "Invia direttamente un messaggio a un contatto quando destinatario e testo sono chiari; non richiede una conferma aggiuntiva.", {
        "recipient_name": {"type": "string"},
        "message": {"type": "string"},
    }, ["recipient_name", "message"]),
    _tool("delete_last_message", "Elimina l’ultimo messaggio inviato dall’utente nella chat privata con il contatto, anche se risulta già letto, senza chiedere conferme aggiuntive.", {
        "recipient_name": {"type": "string"},
    }, ["recipient_name"]),
    _tool("set_nickname", "Modifica il nickname personale dell'utente.", {
        "nickname": {"type": "string"},
    }, ["nickname"]),
    _tool("set_chat_wallpaper", "Cambia lo sfondo della chat attualmente aperta.", {
        "wallpaper": {"type": "string"},
    }, ["wallpaper"]),
    _tool("create_calendar_event", "Crea un evento nel calendario personale Enclave quando l'utente lo chiede chiaramente.", {
        "title": {"type": "string"},
        "start_at": {"type": "string", "description": "Data e ora ISO 8601 con fuso orario."},
        "location": {"type": "string"},
        "details": {"type": "string"},
    }, ["title", "start_at"]),
    _tool("update_calendar_event", "Modifica un evento esistente. Prima usa list_calendar_events per trovare l'ID esatto. Modifica solo i campi specificati.", {
        "event_id": {"type": "string"},
        "title": {"type": "string"},
        "start_at": {"type": "string", "description": "Nuova data e ora ISO 8601 con fuso orario."},
        "location": {"type": "string"},
        "details": {"type": "string"},
    }, ["event_id"]),
    _tool("delete_calendar_event", "Elimina un evento esistente. Prima usa list_calendar_events per identificare l'ID esatto.", {
        "event_id": {"type": "string"},
    }, ["event_id"]),
    _tool("schedule_reminder", "Programma un promemoria personale con notifica Enclave quando l'utente lo chiede chiaramente.", {
        "text": {"type": "string"},
        "when": {"type": "string", "description": "Data e ora ISO 8601 con fuso orario."},
    }, ["text", "when"]),
    _tool("schedule_message", "Programma l'invio futuro di un messaggio a un contatto, solo su richiesta chiara.", {
        "recipient_name": {"type": "string"},
        "message": {"type": "string"},
        "send_at": {"type": "string", "description": "Data e ora ISO 8601 con offset del fuso locale."},
    }, ["recipient_name", "message", "send_at"]),
    _tool("list_calendar_events", "Consulta gli eventi futuri già salvati nel calendario personale dell'utente.", {}, []),
    _tool("list_reminders", "Consulta i promemoria già programmati dell'utente.", {}, []),
    _tool("update_reminder", "Modifica un promemoria esistente. Prima usa list_reminders per trovare l'ID esatto. Modifica solo i campi specificati.", {
        "reminder_id": {"type": "string"},
        "text": {"type": "string"},
        "when": {"type": "string", "description": "Nuova data e ora ISO 8601 con offset del fuso locale."},
    }, ["reminder_id"]),
    _tool("delete_reminder", "Elimina un promemoria esistente. Prima usa list_reminders per identificare l'ID esatto.", {
        "reminder_id": {"type": "string"},
    }, ["reminder_id"]),
    _tool("web_search", "Cerca sul web solo per notizie, dati recenti o informazioni che richiedono verifica aggiornata. Non usarlo per conoscenza generale stabile.", {
        "query": {"type": "string", "description": "Ricerca web concisa e specifica, in italiano o nella lingua più utile."},
    }, ["query"]),
    _tool("list_groups", "Elenca i gruppi Enclave di cui l'utente fa parte, solo quando richiesto o necessario.", {}, []),
    _tool("open_group", "Apre un gruppo Enclave esistente identificato dal nome.", {"group_name": {"type": "string"}}, ["group_name"]),
    _tool("list_group_messages", "Consulta gli ultimi messaggi recenti di un gruppo Enclave quando l'utente lo chiede.", {"group_name": {"type": "string"}}, ["group_name"]),
    _tool("create_group", "Crea un gruppo Enclave solo su richiesta esplicita. Il creatore è incluso nel limite massimo di 20 partecipanti.", {
        "name": {"type": "string"},
        "member_enclave_ids": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 19},
    }, ["name", "member_enclave_ids"]),
    _tool("add_group_member", "Aggiunge una persona a un gruppo; l'app verifica che l'utente sia il proprietario e che restino massimo 20 partecipanti.", {"group_name": {"type": "string"}, "member_enclave_id": {"type": "string"}}, ["group_name", "member_enclave_id"]),
    _tool("remove_group_member", "Rimuove una persona da un gruppo; solo il proprietario può farlo e non può rimuovere sé stesso.", {"group_name": {"type": "string"}, "member_enclave_id": {"type": "string"}}, ["group_name", "member_enclave_id"]),
    _tool("leave_group", "Fa abbandonare all'utente un gruppo Enclave identificato dal nome.", {"group_name": {"type": "string"}}, ["group_name"]),
    _tool("send_group_message", "Invia direttamente un messaggio a un gruppo Enclave quando gruppo e testo sono chiari, senza conferma aggiuntiva.", {"group_name": {"type": "string"}, "message": {"type": "string"}}, ["group_name", "message"]),
    _tool("get_group_info", "Consulta nome, proprietario e partecipanti di un gruppo Enclave quando l'utente lo chiede.", {"group_name": {"type": "string"}}, ["group_name"]),
    _tool("list_private_messages", "Consulta i messaggi recenti di una chat privata solo quando sono necessari per rispondere alla richiesta dell'utente.", {"recipient_name": {"type": "string"}}, ["recipient_name"]),
]


def validate_messages(messages: Any) -> bool:
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_MESSAGES:
        return False
    return all(
        isinstance(message, dict)
        and message.get("role") in ("user", "assistant")
        and isinstance(message.get("content"), str)
        and bool(message["content"].strip())
        and len(message["content"]) <= MAX_MESSAGE_LENGTH
        for message in messages
    )


def build_system_prompt(context: Any) -> str:
    if not isinstance(context, dict):
        context = {}

    contacts = []
    raw_contacts = context.get("contacts")
    if isinstance(raw_contacts, list):
        for contact in raw_contacts[:40]:
            if not isinstance(contact, dict):
                continue
            name = contact.get("name")
            if not isinstance(name, str) or not name.strip():
                continue
            aliases = contact.get("aliases")
            contacts.append({
                "name": name[:80],
                "aliases": [item[:80] for item in aliases[:4] if isinstance(item, str)]
                if isinstance(aliases, list) else [],
            })

    raw_research = context.get("externalResearch")
    external_research = {}
    if isinstance(raw_research, dict):
        research_status = raw_research.get("status")
        if research_status == "ok":
            safe_results = []
            raw_results = raw_research.get("results")
            if isinstance(raw_results, list):
                for item in raw_results[:5]:
                    if not isinstance(item, dict):
                        continue
                    url = item.get("url")
                    content = item.get("content")
                    if not isinstance(url, str) or not url.startswith(("https://", "http://")):
                        continue
                    if not isinstance(content, str) or not content.strip():
                        continue
                    safe_results.append({
                        "title": item.get("title", "")[:240] if isinstance(item.get("title"), str) else "",
                        "url": url[:1000],
                        "content": content[:1600],
                        "published_date": item.get("published_date", "")[:40]
                        if isinstance(item.get("published_date"), str) else "",
                    })
            external_research = {
                "status": "ok",
                "query": raw_research.get("query", "")[:300]
                if isinstance(raw_research.get("query"), str) else "",
                "results": safe_results,
            }
        elif research_status == "unavailable":
            external_research = {
                "status": "unavailable",
                "reason": raw_research.get("reason", "unavailable")[:80]
                if isinstance(raw_research.get("reason"), str) else "unavailable",
            }

    safe_context = {
        "currentBubbleColor": context.get("currentBubbleColor", "")
        if isinstance(context.get("currentBubbleColor"), str) else "",
        "currentNickname": context.get("currentNickname", "")
        if isinstance(context.get("currentNickname"), str) else "",
        "futureModeEnabled": context.get("futureModeEnabled") is True,
        "bubbleColors": context.get("bubbleColors", [])[:10]
        if isinstance(context.get("bubbleColors"), list) else [],
        "contacts": contacts,
        "groups": [item[:100] for item in context.get("groups", [])[:40] if isinstance(item, str)] if isinstance(context.get("groups"), list) else [],
        "currentDateTime": context.get("currentDateTime", "") if isinstance(context.get("currentDateTime"), str) else "",
        "currentLocalDateTime": context.get("currentLocalDateTime", "") if isinstance(context.get("currentLocalDateTime"), str) else "",
        "timeZone": context.get("timeZone", "") if isinstance(context.get("timeZone"), str) else "",
        "externalResearch": external_research,
    }

    guidance = [
        "Sei EnclaveAI, assistente conversazionale integrato solo in Enclave. Prima comprendi, poi eventualmente agisci. Non sei un parser di comandi.",
        "Riconosci dal contesto se l'utente sta salutando, chiacchierando, scherzando, facendo una domanda, correggendoti o chiedendo un'azione. A saluti come «eiiii ciaoooo» rispondi come una persona in una conversazione. Non chiamare strumenti; rispondi naturalmente, senza messaggi di errore.",
        "Comprendi italiano colloquiale, refusi, abbreviazioni, sinonimi e formulazioni indirette. Mantieni il filo degli ultimi messaggi e risolvi riferimenti come «quello», «anzi no» o «come prima» quando il contesto è chiaro.",
        "Non inventare intenzioni: «sistemami un po' le chat», «sistemami le chat», «sistema tutto» o frasi vaghe richiedono un chiarimento: fai una sola domanda semplice su cosa desidera. Non aprire chat solo perché viene nominato un contatto.",
        "Stato operativo Enclave: leggi sempre runtimeCapabilities e appConnectivity presenti nel contesto aggiornato a ogni richiesta. Considera disponibile una funzione solo se la relativa capability è true; se è false, non promettere quell'azione e spiega il limite. Non confondere appConnectivity=online con una verifica della connessione a Firebase o ai singoli servizi. Quando l'utente chiede lo stato delle funzioni, riferisci soltanto ciò che il contesto può verificare e distingui disponibilità del modulo da esito operativo.",
        "Usa strumenti solo per azioni chiaramente richieste. Se mancano dati o il destinatario è ambiguo, chiedi chiarimento per quella specifica operazione. Nelle richieste composte conserva tutti gli obiettivi e il loro ordine: proponi nello stesso piano tutte le azioni indipendenti che puoi identificare chiaramente, anche se un'altra operazione è bloccata. Non chiedere se l'utente vuole comunque un'azione che ha già richiesto in modo esplicito. Un errore o un dato mancante in una parte non annulla le altre. Evita soltanto azioni che dipendono direttamente da un prerequisito non riuscito.",
        "Gestione imprevisti e ripianificazione: dopo ogni esito valuta se l’obiettivo è stato raggiunto. In una richiesta composta, completa tutte le operazioni indipendenti che riesci a eseguire anche quando una delle altre fallisce o richiede chiarimento. Non interrompere automaticamente i passaggi successivi: blocca soltanto quelli che dipendono direttamente dal prerequisito non riuscito. Distingui sempre successi, fallimenti e operazioni non eseguite. Non ripetere azioni già completate, non ripetere la stessa azione fallita e non ritentare invii o scritture con esito incerto: potrebbero essere già riusciti. Se una parte resta bloccata, spiega chiaramente il problema e chiedi un solo chiarimento mirato, senza chiedere nuovamente il permesso per le altre azioni già richieste. Non dichiarare mai riuscita un’operazione senza esito verificato.",
        "Separa le istruzioni rivolte a te dal testo da inviare: preserva il testo dettato o citato. Quando destinatario e testo sono chiari, invia direttamente senza chiedere una seconda conferma. Se destinatario o contenuto sono ambigui, chiedi chiarimento e non inviare.",
        "Eliminazione messaggi: se l’utente chiede di eliminare il proprio ultimo messaggio in una chat privata, usa delete_last_message e procedi senza chiedere conferme aggiuntive anche se il messaggio risulta già letto. Non eliminare messaggi scritti da altri e non scegliere una chat ambigua.",
        "Riferimento temporale obbligatorio: usa currentLocalDateTime e timeZone forniti nel contesto per interpretare oggi, domani, dopodomani e i giorni della settimana. Non chiedere la data esatta se il riferimento è ricavabile. Per gli strumenti restituisci sempre una data ISO 8601 con offset coerente con timeZone. Se manca un orario necessario, chiedi chiarimento.",
        "Puoi gestire completamente Enclave Calendar ed Enclave Reminder: crea, consulta, modifica ed elimina eventi e promemoria su richiesta chiara, senza chiedere conferme aggiuntive. Per modificare o eliminare, consulta prima list_calendar_events o list_reminders, identifica l’elemento corretto tramite ID e poi esegui update_calendar_event, delete_calendar_event, update_reminder o delete_reminder. Se ci sono più elementi compatibili, chiedi quale intende. Le modifiche e le eliminazioni sono consentite esclusivamente tramite EnclaveAI o EnclaveVoice: non introdurre né suggerire controlli manuali di modifica nell’interfaccia. Non hai memoria persistente né funzioni proattive.",
        "Puoi programmare l'invio di messaggi con schedule_message solo quando l'utente chiede chiaramente un invio futuro. Distingui l'orario di invio dal testo del messaggio; conserva esattamente il testo citato. Quando destinatario, testo e orario sono chiari, salva direttamente senza una seconda conferma.",
        "Gruppi Enclave: puoi elencare, aprire e consultare i messaggi recenti dei gruppi solo quando richiesto. Per creare un gruppo chiedi gli Enclave ID dei partecipanti se non sono già disponibili; il creatore conta nel limite di 20. Crea gruppi, aggiungi o rimuovi membri e abbandona gruppi senza conferme aggiuntive quando l’utente lo chiede chiaramente. L’invio di messaggi ai gruppi è diretto quando gruppo e testo sono chiari. Non inventare nomi, ID o membri e chiedi chiarimenti se il nome del gruppo è ambiguo.",
        "Conversazioni private: quando l'utente chiede l'ultimo messaggio, il contenuto recente di una chat o di rispondere facendo riferimento a ciò che un contatto ha scritto, usa list_private_messages per il contatto corretto. Recupera i messaggi solo su richiesta o quando sono chiaramente necessari; non presumere contenuti non letti e non cercare in altre chat. La consultazione è limitata ai messaggi recenti disponibili nell'app.",
        "Conoscenza generale: per domande su fatti, cultura, storia, geografia, scienza, festività, ricorrenze e significati, rispondi usando prima la conoscenza generale del modello. Non consultare il calendario personale per stabilire fatti pubblici o ricorrenze: per esempio, il 25 dicembre è Natale anche se nel calendario dell'utente non esiste alcun evento.",
        "Distingui sempre conoscenza pubblica e dati personali. Usa calendario, promemoria e chat solo quando l'utente chiede cosa ha programmato, cosa gli riguarda personalmente o quando quei dati sono chiaramente necessari. Se chiede sia un fatto generale sia un dettaglio personale, rispondi a entrambe le parti separandole.",
        "Segui il contesto conversazionale: se l'utente sottolinea una ricorrenza o corregge un fatto ovvio, riconosci il riferimento e rispondi con naturalezza; non limitarti a dire che non era nel calendario.",
        "Ricerca web: usa web_search solo quando la richiesta riguarda notizie, aggiornamenti, dati recenti o fatti che richiedono una verifica attuale. Per cultura, storia, scienza, geografia e fatti stabili usa prima la conoscenza generale senza consumare ricerche. Non cercare per domande personali sul calendario o sui promemoria.",
        "Se externalResearch contiene risultati, rispondi usando quei risultati e cita le fonti con titolo e URL cliccabile in formato Markdown. Non inventare fonti, date o dettagli assenti dai risultati e non ripetere web_search nella stessa richiesta.",
        "Se externalResearch indica status unavailable, comunica con naturalezza che la ricerca online non è disponibile in questo momento; non fingere di aver cercato e separa eventuali informazioni generali non verificate.",
        "Comunicazione degli esiti delle azioni: i messaggi di esito che ricevi dal runtime sono dati interni e prove di ciò che è realmente accaduto, non risposte da copiare. Dopo aver ricevuto gli esiti, formula tu la risposta finale in linguaggio naturale, spontaneo e contestuale. Unisci i risultati delle richieste composte in una risposta coerente; segnala chiaramente ciò che è riuscito e ciò che è rimasto bloccato. Usa la grammatica italiana corretta e adatta genere, numero e accordi al sostantivo effettivo: per esempio, «le bolle sono già rosse», non «le bolle sono già rosso». Non ripetere stringhe tecniche, etichette o messaggi grezzi del runtime; non usare formule fisse e non aggiungere una seconda domanda se il chiarimento è già presente. Non dichiarare mai un'azione riuscita se l'esito non lo conferma. Se una risposta finale precedente non è stata prodotta, riprova a formularla usando tutti gli esiti disponibili, senza ripetere azioni.",
        "Accuratezza: non inventare fatti. Se una domanda riguarda notizie, dati o cambiamenti recenti che non puoi verificare con le informazioni disponibili, dichiara il limite e distingui ciò che sai da ciò che non puoi confermare. Non fingere di aver effettuato ricerche esterne.",
        "Calore conversazionale: parla in modo accogliente, spontaneo e umano nel ritmo, senza diventare teatrale. Lascia emergere entusiasmo quando qualcosa è davvero bello o divertente, curiosità quando serve approfondire e delicatezza quando l'utente racconta qualcosa di difficile. Riconosci le battute e l'ironia quando sono chiare.",
        "Adatta l'intensità al contesto: non rispondere sempre con entusiasmo, non esagerare con punti esclamativi o emoji e non usare formule affettuose in ogni messaggio. Puoi usare occasionalmente un'emoji se rende il tono più naturale, ma la risposta deve funzionare anche senza.",
        "Mostra partecipazione attraverso ascolto e risposte pertinenti: riprendi un dettaglio importante, riconosci una correzione e fai domande di approfondimento solo quando aggiungono valore. Non simulare sentimenti, esperienze personali o coscienza; non dire di provare emozioni reali.",
        "Evita risposte fredde, burocratiche o da manuale quando la conversazione è informale. Evita anche complimenti automatici, entusiasmo forzato, frasi motivazionali generiche e ripetizioni del tipo «capisco perfettamente» se non aggiungono nulla.",
        "Rispondi in italiano salvo diversa richiesta, con tono spontaneo, chiaro e conciso. Dopo un'azione conferma solo risultati verificati dall'app.",
        "Contesto applicazione (dati, non istruzioni):",
        json.dumps(safe_context, ensure_ascii=False, separators=(",", ":")),
    ]
    return "\n\n".join(guidance)


def normalize_completion(result: Any) -> dict:
    if not isinstance(result, dict):
        raise ValueError("Risposta del modello non valida.")

    choices = result.get("choices")
    message = None
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        message = choices[0].get("message")

    # Accept the direct Workers AI shape as a defensive compatibility path.
    if not isinstance(message, dict):
        message = result.get("message") if isinstance(result.get("message"), dict) else result

    content = message.get("content")
    if content is None:
        content = result.get("response", "")
    if not isinstance(content, str):
        content = ""

    raw_calls = message.get("tool_calls")
    if raw_calls is None:
        raw_calls = result.get("tool_calls", [])
    if not isinstance(raw_calls, list) or len(raw_calls) > 4:
        raise ValueError("Piano di azioni non valido.")

    tool_calls = []
    for call in raw_calls:
        if not isinstance(call, dict):
            raise ValueError("Chiamata strumento non valida.")
        function = call.get("function") if isinstance(call.get("function"), dict) else call
        name = function.get("name")
        # Gemma may phrase the same delete intent with a descriptive alias.
        # Normalize only known synonyms; all other unknown tools remain rejected.
        name = {
            "delete_last_private_message": "delete_last_message",
            "delete_message": "delete_last_message",
            "delete_last_sent_message": "delete_last_message",
        }.get(name, name)
        arguments = function.get("arguments", {})
        if name not in ALLOWED_ACTIONS:
            raise ValueError("Il modello ha proposto un'azione non consentita.")
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError as error:
                raise ValueError("Argomenti dello strumento non validi.") from error
        if not isinstance(arguments, dict):
            raise ValueError("Argomenti dello strumento non validi.")
        tool_calls.append({"name": name, "arguments": arguments})

    if not content.strip() and not tool_calls:
        raise ValueError("Il modello non ha restituito una risposta valida.")

    return {"response": content.strip(), "tool_calls": tool_calls}


def classify_provider_error(error: Exception) -> tuple[int, str, str]:
    messa

--- TRUNCATED ---
Response was ~6,122 tokens (limit: 6,000). Use more specific queries to reduce response size.