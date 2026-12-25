# EnclaveAI — motore ricostruito

## Architettura attiva nel branch di sviluppo

EnclaveAI usa un solo Worker Cloudflare: `enclave-ai-engine`.

- **Chat testuale:** Workers AI con `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.
- **Generazione immagini:** Workers AI con `@cf/black-forest-labs/flux-1-schnell`.
- **Analisi immagini e video:** NEXUS, eseguito localmente nel browser. Il file non viene inviato al Worker per l'analisi; il contesto testuale prodotto da NEXUS può essere incluso nella richiesta a EnclaveAI.
- **Autenticazione:** verifica locale della firma e delle claim del Firebase ID token tramite le chiavi pubbliche Firebase. Nessun segreto Firebase o Groq è richiesto dal Worker.
- **Azioni dell'app:** il Worker propone strumenti; `js/enclave-ai-runtime.js` risolve i contatti, esegue le azioni consentite nel client e verifica i risultati.

## Azioni abilitate

- Cambiare il colore delle bolle.
- Attivare o disattivare la modalità FUTURE.
- Aprire una chat privata esistente.
- Preparare una bozza senza inviarla.
- Inviare un messaggio solo dopo conferma esplicita.
- Modificare il nickname.
- Cambiare lo sfondo della chat.

Il runtime limita le azioni a una allowlist, risolve i contatti usando la rubrica disponibile, evita di ripetere la stessa azione nella stessa richiesta e verifica gli esiti prima di comunicarli.

## Funzioni deliberatamente escluse

- Voce EnclaveAI: niente wake word, ascolto continuo, Whisper, TTS, ElevenLabs o orb vocale.
- Memoria persistente dell'assistente.
- Calendario e promemoria personali di EnclaveAI.
- Vecchi Gateway, Agent Engine Python, adattatori e sistema di proattività.

Le chiamate e i messaggi vocali tra utenti restano funzionalità dell'app Enclave e non fanno parte di EnclaveAI.

## Endpoint

- Worker: `https://enclave-ai-engine.gpvyw7wnf8.workers.dev/`
- Health check: `GET /health`
- Chat: `POST /` con `action: "chat"`
- Generazione immagini: `POST /` con `action: "generate-image"`

Il Worker richiede un Firebase ID token valido per le richieste operative. Il controllo `/health` è pubblico e non espone dati dell'utente.

## Servizi Enclave mantenuti

`enclave-notification`, `enclave-scheduler` ed `enclave-storage` restano servizi dell'applicazione, separati dal motore EnclaveAI.

## Regola di rilascio

Il branch `enclaveai-architecture` è il branch di sviluppo. Non effettuare merge o deploy sulla versione di produzione finché il nuovo motore non è stato verificato nell'app.
