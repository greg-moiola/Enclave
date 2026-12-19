# Enclave Proactivity Worker

Worker indipendente per i suggerimenti proattivi di EnclaveAI.

## Stato
Prima versione tecnica. Non modifica gli altri Worker e non invia nulla finché:
- non viene configurato il secret Firebase dedicato;
- non viene attivato il Cron Trigger.

## Configurazione Cloudflare
- Nome Worker: `enclave-proactivity`
- Secret richiesto: `FIREBASE_SERVICE_ACCOUNT_JSON`
- Cron consigliato: `*/15 * * * *`

Il secret deve contenere il JSON di un service account Google/Firebase dedicato al progetto `enclave-v2`, con permessi sufficienti per Firestore e Firebase Cloud Messaging. Non inserire mai il JSON nel repository.

## Dati letti
- `users/{uid}.enclaveAIProactivitySettings`
- `users/{uid}.fcmTokens`
- `users/{uid}/enclaveCalendar`
- `users/{uid}/enclaveTasks`

## Stato delle notifiche
Le deduplicazioni vengono registrate in:
`users/{uid}/enclaveAIProactivityLog/{day}_{kind}_{sourceId}`

## Prima versione
- Rispetta l'attivazione, il livello, la frequenza, le ore di silenzio e il limite giornaliero.
- Suggerisce eventi imminenti e attività aperte con scadenza vicina.
- Non modifica eventi o attività.
- Non usa il Worker notifiche o lo scheduler esistente.
- Endpoint diagnostico: `GET /health`.
