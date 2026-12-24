// Server-owned tool catalogue. The browser cannot inject or expand capabilities.
export const ENCLAVE_AI_TOOLS = [
{
    type: "function",
    function: {
      name: "send_private_message",
      description: "Invia un messaggio a un contatto Enclave soltanto quando l'utente ha indicato chiaramente destinatario e contenuto. Il campo text deve contenere ESCLUSIVAMENTE il messaggio destinato al contatto: escludi ogni istruzione successiva rivolta a EnclaveAI, come aprire un'altra chat, cambiare sezione o svolgere un'altra azione. Individua il punto in cui termina il contenuto del messaggio anche se l'utente parla in modo spontaneo, senza virgolette o formule fisse. Il client mostrerà sempre una conferma esplicita prima dell'invio.",
      parameters: {
        type: "object",
        properties: {
          recipientName: { type: "string", description: "Nome o soprannome esatto del contatto." },
          text: { type: "string", description: "Testo del messaggio da inviare." }
        },
        required: ["recipientName", "text"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "open_private_chat",
      description: "Apre una chat privata già esistente con un contatto Enclave identificato in modo univoco. Se la richiesta contiene anche altre azioni, mantieni separati i rispettivi obiettivi e lascia che l'orchestratore le gestisca una alla volta, dopo aver verificato il risultato di ciascuna.",
      parameters: {
        type: "object",
        properties: { contactName: { type: "string" } },
        required: ["contactName"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "open_app_view",
      description: "Apre una sezione di Enclave quando è utile o richiesto nel contesto. Valori supportati: chat (elenco conversazioni), settings (impostazioni), search (ricerca utenti), ai (EnclaveAI), future (Future Mode). Non inventare altre sezioni.",
      parameters: {
        type: "object",
        properties: { view: { type: "string", enum: ["chat", "settings", "search", "ai", "future"] } },
        required: ["view"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "call_contact",
      description: "Avvia una chiamata vocale Enclave con un contatto identificato in modo univoco. Interpreta richieste naturali come voler chiamare, sentire o parlare con una persona; non avviare chiamate se l'utente sta soltanto parlando dell'idea di chiamarla.",
      parameters: { type: "object", properties: { contactName: { type: "string" } }, required: ["contactName"], additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "set_bubble_color",
      description: "Modifica il colore globale delle bolle delle chat usando un colore disponibile nelle impostazioni Enclave.",
      parameters: { type: "object", properties: { color: { type: "string" } }, required: ["color"], additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "set_nickname",
      description: "Modifica il nickname personale dell'utente. Il client chiederà conferma prima del salvataggio.",
      parameters: { type: "object", properties: { nickname: { type: "string", maxLength: 40 } }, required: ["nickname"], additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "get_profile_settings",
      description: "Legge il nickname e il colore delle bolle attualmente impostati dall'utente.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "read_unread_messages",
      description: "Legge i messaggi non letti delle chat private e restituisce il contenuto disponibile. Usalo quando l'utente chiede cosa si è perso, se qualcuno gli ha scritto o di aggiornarsi sui messaggi; non affermare di aver letto contenuti non restituiti dallo strumento.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "search_messages",
      description: "Cerca nei messaggi delle chat private un argomento, una frase o parole ricordate dall'utente, anche con una formulazione approssimativa. Può limitare la ricerca a un contatto. Ricava parole chiave pertinenti dal significato della richiesta, senza pretendere una frase esatta.",
      parameters: {
        type: "object",
        properties: { keywords: { type: "string" }, contactName: { type: "string" } },
        required: ["keywords"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "summarize_chat",
      description: "Ricostruisce e riassume il contenuto recente di una chat privata con un contatto identificato. Usalo anche quando l'utente chiede un aggiornamento o vuole capire di cosa si è parlato; distingui ciò che emerge dai messaggi da eventuali interpretazioni.",
      parameters: { type: "object", properties: { contactName: { type: "string" } }, required: ["contactName"], additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "list_groups",
      description: "Consulta i gruppi Enclave di cui l'utente fa parte. Usalo quando chiede quali gruppi ha, in quali gruppi è presente o vuole un riepilogo dei gruppi; non inventare gruppi o partecipanti.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "open_group_chat",
      description: "Apre una chat di gruppo Enclave già esistente identificata in modo univoco dal nome. Non confonderla con una chat privata.",
      parameters: {
        type: "object",
        properties: { groupName: { type: "string", description: "Nome del gruppo da aprire." } },
        required: ["groupName"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "summarize_group_chat",
      description: "Legge e riassume i messaggi recenti di un gruppo Enclave identificato in modo univoco. Distingui i messaggi effettivi dalle interpretazioni e non attribuire un messaggio a una persona se il mittente non è identificabile.",
      parameters: {
        type: "object",
        properties: { groupName: { type: "string", description: "Nome del gruppo da riassumere." } },
        required: ["groupName"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "schedule_message",
      description: "Programma un messaggio da inviare a un contatto in una data e ora future. Il client chiederà conferma prima di salvarlo.",
      parameters: {
        type: "object",
        properties: {
          recipientName: { type: "string" },
          text: { type: "string" },
          sendAt: { type: "string", format: "date-time" }
        },
        required: ["recipientName", "text", "sendAt"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "schedule_reminder",
      description: "Programma un promemoria personale per l'utente quando lo chiede chiaramente.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Testo breve del promemoria." },
          sendAt: { type: "string", format: "date-time", description: "Data e ora future ISO 8601 con offset." }
        },
        required: ["text", "sendAt"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "save_memory",
      description: "Salva una sola informazione personale stabile e utile, come preferenza, abitudine o dato di profilo. Non salvare domande casuali, opinioni momentanee o dettagli sensibili. Per impegni con una data usa attività, calendario o promemoria.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Informazione da ricordare, formulata chiaramente." },
          category: { type: "string", enum: ["preference", "habit", "profile", "other"] }
        },
        required: ["text", "category"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "list_memories",
      description: "Mostra la Memoria personale completa soltanto quando l'utente chiede esplicitamente cosa ricordi o di vedere i ricordi salvati. Non usare questo strumento per il normale recupero contestuale: in quel caso usa search_memories.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "search_memories",
      description: "Cerca soltanto i ricordi pertinenti a una richiesta attuale. Usalo se una preferenza, abitudine, decisione o informazione personale già condivisa può cambiare materialmente la risposta e la conversazione corrente non contiene il dato. Costruisci una query breve con concetti specifici, sinonimi utili e il tema della richiesta. Non usarlo per curiosità irrilevanti, non mostrare l'intera memoria e non presumere che un ricordo sia ancora attuale.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Concetti e parole chiave specifici per cercare i ricordi pertinenti." } },
        required: ["query"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "edit_memory",
      description: "Corregge un'informazione già presente nella Memoria personale. Usa il testo attuale esatto o sufficientemente distintivo e il nuovo testo.",
      parameters: {
        type: "object",
        properties: {
          currentText: { type: "string" },
          newText: { type: "string" },
          category: { type: "string", enum: ["preference", "habit", "profile", "other"] }
        },
        required: ["currentText", "newText"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "delete_memory",
      description: "Elimina un'informazione dalla Memoria personale quando l'utente lo chiede chiaramente.",
      parameters: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "clear_memory",
      description: "Cancella tutti i ricordi personali soltanto quando l'utente lo chiede chiaramente.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "enable_memory",
      description: "Riattiva la Memoria personale soltanto quando l'utente lo chiede esplicitamente.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "disable_memory",
      description: "Disattiva la Memoria personale impedendo nuovi salvataggi e consultazioni. Non cancella i dati già salvati.",
      parameters: { type: "object", properties: {}, additionalProperties: false }
    }
  },
{
    type: "function",
    function: {
      name: "create_task",
      description: "Crea un'attività personale o un obiettivo da svolgere. Usa una scadenza solo se indicata o chiaramente ricavabile.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Titolo breve dell'attività." },
          details: { type: "string", description: "Dettagli facoltativi." },
          dueAt: { type: "string", description: "Scadenza ISO 8601 con offset; ometti se non specificata." }
        },
        required: ["title"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "list_tasks",
      description: "Consulta le attività personali aperte e, se l'utente lo chiede, anche quelle completate. Usalo per rispondere a domande come cosa resta da fare, quali impegni ha o cosa è in ritardo; non inventare attività.",
      parameters: {
        type: "object",
        properties: { includeCompleted: { type: "boolean", description: "Includi anche le attività completate." } },
        additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "complete_task",
      description: "Contrassegna come completata un'attività identificata in modo univoco dal suo titolo.",
      parameters: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "create_calendar_event",
      description: "Crea un evento o appuntamento nel calendario personale dell'utente.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          startAt: { type: "string", description: "Inizio ISO 8601 con offset." },
          endAt: { type: "string", description: "Fine ISO 8601 con offset, se nota." },
          details: { type: "string" },
          location: { type: "string" }
        },
        required: ["title", "startAt"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "set_chat_wallpaper",
      description: "Cambia lo sfondo personale delle chat Enclave. Comprendi richieste naturali come 'metti quello bordeaux', 'vorrei uno sfondo più scuro' o 'torna allo sfondo normale'. Scegli soltanto tra gli sfondi disponibili: Ethereal Horizon, Noir Atmosphere, Crimson Galaxy, Cyber Pastel, Midnight Electric, Emerald Nebula, Amber Cosmos, Nero, Bordeaux, Marrone, Azzurro e Rosa. Per ripristinare lo sfondo predefinito usa 'predefinito'. Se la richiesta è soggettiva e non identifica uno sfondo, chiedi quale preferisce invece di indovinare.",
      parameters: {
        type: "object",
        properties: { wallpaperName: { type: "string", description: "Nome dello sfondo disponibile oppure 'predefinito' per ripristinare quello standard." } },
        required: ["wallpaperName"], additionalProperties: false
      }
    }
  },
{
    type: "function",
    function: {
      name: "list_calendar_events",
      description: "Consulta gli appuntamenti futuri nel calendario personale entro il numero di giorni richiesto (massimo 90). Usalo quando l'utente chiede cosa ha in programma, quando è libero o quali appuntamenti si avvicinano; non dedurre disponibilità oltre i dati restituiti.",
      parameters: {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 90 } },
        additionalProperties: false
      }
    }
  }
];
