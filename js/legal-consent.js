/*
 * ENCLAVE — Schermata informativa al primo accesso.
 *
 * Contiene tre elementi distinti:
 *   1. Condizioni di utilizzo          → accettazione obbligatoria
 *   2. Informativa privacy             → presa visione obbligatoria per proseguire
 *   3. Consenso Enclave Voice          → facoltativo, MAI preselezionato
 *
 * Le scelte sono salvate nel documento già esistente users/{uid}, nel solo campo
 * `legalConsent` (updateDoc: non crea profili e non tocca gli altri campi).
 *
 * Il consenso vocale salvato qui abilita l'ascolto automatico in modalità normale
 * e Future Mode. Il permesso tecnico del microfono resta separato ed è richiesto
 * dal browser/sistema operativo. Enclave Voice legge lo stato tramite
 * window.EnclaveLegal.voiceAutoListenAllowed.
 */
import {
    onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";

import {
    doc,
    updateDoc,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";

import { auth, db } from "./firebase.js";

// =========================
// VERSIONE DEI DOCUMENTI
// =========================
// Cambiare questa stringa quando Condizioni o Informativa vengono aggiornate in modo
// rilevante: tutti gli utenti vedranno di nuovo la schermata una volta sola.
export const LEGAL_DOCUMENTS_VERSION = "2026-12-24.1";
const LEGAL_DOCUMENTS_DATE_LABEL = "24 dicembre 2026";

// Dati forniti dal gestore. Non aggiungere qui dati societari o contatti privacy
// che non siano stati forniti.
const LEGAL_OPERATOR_NAME = "Gregorio Moiola";
const LEGAL_SUPPORT_EMAIL = "enclave.support.team@gmail.com";

// =========================
// STATO DEL CONSENSO VOCALE
// =========================
// Fail-closed: finché il profilo non è stato letto (o la conferma non è valida)
// l'avvio automatico dell'ascolto è vietato.
let voiceAutoListenAllowed = false;

function setVoiceAutoListenAllowed(value) {
    const next = value === true;
    if (next === voiceAutoListenAllowed) return;
    voiceAutoListenAllowed = next;
    document.dispatchEvent(new CustomEvent("enclave:voice-consent-change", {
        detail: { granted: next }
    }));
}

window.EnclaveLegal = Object.freeze({
    get documentsVersion() { return LEGAL_DOCUMENTS_VERSION; },
    get voiceAutoListenAllowed() { return voiceAutoListenAllowed; }
});

// =========================
// LETTURA DELLA CONFERMA SALVATA
// =========================
function isCurrentConfirmation(stored) {
    return !!stored &&
        typeof stored === "object" &&
        stored.documentsVersion === LEGAL_DOCUMENTS_VERSION &&
        stored.termsAccepted === true &&
        stored.privacyAcknowledged === true;
}

// Va chiamata dopo la lettura del profilo. Imposta il consenso vocale in base a
// quanto salvato e dice se la schermata deve essere mostrata.
export function applyStoredLegalConsent(userData) {
    const stored = userData && typeof userData === "object" ? userData.legalConsent : null;
    const valid = isCurrentConfirmation(stored);
    setVoiceAutoListenAllowed(valid && stored.voiceAutoListenConsent === true);
    return {
        needsConfirmation: !valid,
        previousVersion: stored && typeof stored.documentsVersion === "string"
            ? stored.documentsVersion
            : null
    };
}

// =========================
// TESTI
// =========================
const TERMS_HTML = `
<h4>1. Il servizio</h4>
<p>Enclave è un’app di messaggistica con chat, gruppi, chiamate vocali, invio di foto e messaggi vocali, più le funzioni EnclaveAI ed Enclave Voice.</p>

<h4>2. Il tuo account</h4>
<p>Per usare Enclave serve un account con email verificata. Sei responsabile della riservatezza delle tue credenziali e di ciò che viene fatto con il tuo account. Le informazioni che fornisci devono essere corrette.</p>

<h4>3. Uso consentito</h4>
<p>Non puoi usare Enclave per attività illecite, molestie, minacce o spam, né per violare i diritti o la riservatezza di altre persone, accedere ad account altrui o interferire con il funzionamento del servizio.</p>

<h4>4. I tuoi contenuti</h4>
<p>Sei responsabile dei messaggi, delle foto e dei vocali che invii. Condividi solo contenuti che hai il diritto di condividere.</p>

<h4>5. EnclaveAI ed Enclave Voice</h4>
<p>Le risposte di EnclaveAI e di Enclave Voice sono generate automaticamente e possono contenere errori; anche la trascrizione della voce può essere imprecisa. Verifica sempre le informazioni importanti: le risposte non costituiscono consulenza medica, legale o finanziaria. Enclave Voice richiede un consenso facoltativo e il permesso del microfono del browser o del sistema operativo; puoi revocare il consenso dalle impostazioni di Enclave.</p>

<h4>6. Disponibilità e sospensione</h4>
<p>Il servizio può subire interruzioni, aggiornamenti o modifiche. L’accesso può essere limitato o sospeso in caso di violazione di queste condizioni.</p>

<h4>7. Aggiornamenti</h4>
<p>Se Condizioni o Informativa cambiano in modo rilevante, ti verrà chiesto di confermarle di nuovo prima di continuare.</p>

<h4>8. Contatti</h4>
<p>Assistenza clienti: ${LEGAL_SUPPORT_EMAIL}</p>
`;

const PRIVACY_HTML = `
<h4>1. Chi gestisce il servizio</h4>
<p>Enclave è gestita da ${LEGAL_OPERATOR_NAME}. Per assistenza e per domande sul trattamento dei tuoi dati puoi scrivere a ${LEGAL_SUPPORT_EMAIL}.</p>

<h4>2. Quali dati vengono trattati</h4>
<ul>
<li><strong>Account e profilo:</strong> indirizzo email, nickname, EnclaveID, data di creazione dell’account e preferenze del profilo. La password è gestita dal servizio di autenticazione e non è salvata nel profilo Enclave.</li>
<li><strong>Contenuti:</strong> messaggi, conversazioni, gruppi, foto e messaggi vocali che invii o ricevi.</li>
<li><strong>Notifiche:</strong> la tua preferenza e gli identificativi tecnici (token) dei dispositivi su cui attivi le notifiche push.</li>
<li><strong>Enclave Voice ed EnclaveAI:</strong> audio, testi, risposte e immagini che scegli di allegare per l'analisi.</li>
<li><strong>Memoria personale, attività e calendario EnclaveAI:</strong> ricordi che scegli di attivare, preferenze e abitudini salvate, attività, obiettivi, appuntamenti e relative date. Sono conservati nel tuo spazio personale Firebase, separati dalla cronologia temporanea della chat.</li>
<li><strong>Sul tuo dispositivo:</strong> alcune preferenze, per esempio la modalità Future o «Rimani connesso», sono memorizzate nel browser.</li>
<li><strong>Le tue conferme:</strong> la scelta fatta su questa schermata, con versione dei documenti e data di conferma.</li>
</ul>

<h4>3. Perché vengono usati</h4>
<p>Per creare e proteggere il tuo account, consegnare messaggi, foto e vocali, inviare notifiche, far funzionare EnclaveAI ed Enclave Voice, organizzare i dati che inserisci in memoria, attività e calendario, prevenire abusi e rispondere alle richieste di assistenza.</p>

<h4>4. Enclave Voice: come vengono trattati audio e testo</h4>
<p><strong>L’elaborazione della voce non avviene interamente sul tuo dispositivo.</strong></p>
<ul>
<li>Se acconsenti, Enclave Voice resta attivo per tutto il tempo in cui Enclave è aperto e visibile, sia in modalità normale sia in Future Mode: il microfono resta aperto. Il dispositivo rileva quando stai parlando e registra la frase.</li>
<li>In modalità normale Enclave prova a rilevare «Ehi Enclave» tramite le API vocali disponibili nel browser; quando viene riconosciuta compare la mini-orb. La disponibilità e le modalità di elaborazione del riconoscimento dipendono dal browser e dal sistema operativo. In Future Mode puoi parlare senza pronunciare la parola di attivazione.</li>
<li>Quando Enclave registra una frase da trascrivere, l’audio viene inviato con il tuo account autenticato al Worker Enclave e trascritto tramite Cloudflare Workers AI usando il modello Whisper large-v3 Turbo. Se il riconoscimento della parola di attivazione non è supportato, può essere usato il percorso di compatibilità basato sulla trascrizione.</li>
<li><strong>Il microfono può rilevare anche parole e voci diverse da «Ehi Enclave» mentre l’ascolto è attivo.</strong> Nel percorso di compatibilità l’audio rilevato può essere inviato per la trascrizione anche quando la frase non contiene la parola di attivazione; in modalità normale le frasi che non attivano una conversazione vengono scartate e non ricevono risposta. Evita di attivare l’ascolto in ambienti in cui altre persone non si aspettano di essere captate.</li>
<li>Il testo trascritto viene inviato a EnclaveAI tramite il Worker Enclave per ottenere la risposta.</li>
<li>Le risposte vocali sono pronunciate tramite la sintesi vocale integrata nel browser o nel sistema operativo. Enclave non invia il testo delle risposte a un servizio TTS esterno per questa riproduzione.</li>
<li>L’ascolto si ferma quando Enclave passa in background, durante una chiamata vocale o quando esci dall’account; in Future Mode puoi anche disattivarlo con «stop». Se il sistema operativo sospende l’app o il browser, Enclave non può continuare ad ascoltare. Il consenso si può modificare o revocare in qualsiasi momento (vedi i tuoi diritti).</li>
<li>Il consenso salvato nel profilo non sostituisce il permesso del microfono: è il browser a chiederti l’autorizzazione, e puoi revocarla in qualsiasi momento dalle impostazioni del browser o del dispositivo.</li>
</ul>


<h4>5. EnclaveAI: immagini, memoria e organizzazione personale</h4>
<ul>
<li><strong>Analisi delle immagini:</strong> quando alleghi un'immagine a EnclaveAI e chiedi di analizzarla, il dispositivo la ridimensiona e la converte in JPEG; la copia viene inviata al Worker EnclaveAI su Cloudflare ed elaborata tramite Cloudflare Workers AI usando il modello Gemma 4. I risultati locali di NEXUS possono essere aggiunti come contesto. Il comando <code>/volti</code> usa invece l'analisi locale NEXUS e non invia l'immagine al modello visivo cloud. L'analisi video resta locale.</li>
<li><strong>Generazione delle immagini:</strong> quando chiedi a EnclaveAI di creare un'immagine, il testo della richiesta viene inviato al Worker EnclaveAI ed elaborato da Cloudflare Workers AI usando FLUX.1 schnell. L'immagine generata viene restituita all'app.</li>
<li><strong>Memoria personale:</strong> è facoltativa e richiede una scelta separata la prima volta che viene attivata. Se la attivi, EnclaveAI può salvare informazioni stabili e utili, come preferenze e abitudini; non viene salvata la cronologia generale delle conversazioni. Puoi chiedere all'assistente di consultare, correggere, cancellare o disattivare la memoria. Disattivarla impedisce nuovi salvataggi e l'uso automatico dei ricordi, ma non cancella quelli già memorizzati.</li>
<li><strong>Attività e calendario:</strong> quando chiedi di creare attività, obiettivi o appuntamenti, i relativi dati vengono salvati nel tuo spazio personale Firebase per poterli consultare nelle richieste successive.</li>
</ul>
<p>Non allegare immagini che non hai il diritto di condividere. Evita immagini contenenti dati altamente riservati o informazioni di altre persone senza una base legittima per condividerle.</p>

<h4>6. Servizi esterni</h4>
<p>Per funzionare Enclave si avvale, tra gli altri, di: Google Firebase (autenticazione, database e notifiche push), Cloudflare (Worker Enclave e archiviazione dei file multimediali) e Cloudflare Workers AI (chat EnclaveAI e analisi delle immagini con Gemma 4, generazione immagini con FLUX.1 schnell e trascrizione audio con Whisper large-v3 Turbo). La riproduzione vocale delle risposte usa la sintesi integrata nel browser o nel sistema operativo. Ciascun servizio esterno tratta i dati secondo le proprie condizioni e informative.</p>

<h4>7. I tuoi diritti</h4>
<p>Puoi chiedere accesso, rettifica o cancellazione dei tuoi dati personali scrivendo a ${LEGAL_SUPPORT_EMAIL}. Puoi inoltre modificare o revocare in qualsiasi momento il consenso all’ascolto automatico di Enclave Voice e gestire o disattivare la Memoria personale di EnclaveAI direttamente tramite l’assistente. La disattivazione della memoria non cancella automaticamente i dati già salvati. Hai inoltre diritto di rivolgerti all’autorità di controllo competente (in Italia, il Garante per la protezione dei dati personali).</p>
`;

// =========================
// ICONE
// =========================
const ICON_TERMS = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg>`;
const ICON_PRIVACY = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z"/><path d="M9.5 12l2 2 3.5-4"/></svg>`;
const ICON_VOICE = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>`;
const ICON_CHECK = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;

// =========================
// SCHERMATA
// =========================
let activePrompt = null;

function buildOverlay(previousVersion) {
    const isUpdate = !!previousVersion;
    const overlay = document.createElement("div");
    overlay.id = "legalConsentOverlay";
    overlay.className = "legal-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "legalConsentTitle");
    overlay.setAttribute("aria-describedby", "legalConsentIntro");

    overlay.innerHTML = `
<div class="legal-panel">
    <header class="legal-header">
        <div class="legal-brand">ENCLAVE</div>
        <h2 id="legalConsentTitle" tabindex="-1">${isUpdate ? "Documenti aggiornati" : "Prima di continuare"}</h2>
        <p id="legalConsentIntro" class="legal-intro">${isUpdate
            ? "Abbiamo aggiornato le Condizioni di utilizzo o l’Informativa privacy. Rivedile e conferma di nuovo per continuare."
            : "Tre punti da confermare, una volta sola. Condizioni e informativa sono necessarie per usare Enclave; l’ascolto vocale automatico è una tua scelta."}</p>
    </header>

    <div class="legal-scroll">
        <section class="legal-card" aria-labelledby="legalTermsHeading">
            <div class="legal-card-head">
                <span class="legal-card-icon">${ICON_TERMS}</span>
                <h3 id="legalTermsHeading">Condizioni di utilizzo</h3>
                <span class="legal-tag legal-tag-required">Obbligatorio</span>
            </div>
            <p class="legal-summary">Le regole per usare Enclave in modo corretto: account personale, rispetto degli altri utenti e uso lecito del servizio.</p>
            <details class="legal-details">
                <summary><span>Leggi le condizioni complete</span>${ICON_CHEVRON}</summary>
                <div class="legal-doc" role="region" aria-label="Testo delle Condizioni di utilizzo" tabindex="0">
                    <p class="legal-doc-version">Versione del ${LEGAL_DOCUMENTS_DATE_LABEL}</p>
                    ${TERMS_HTML}
                </div>
            </details>
            <label class="legal-check">
                <input type="checkbox" id="legalTermsCheck" autocomplete="off">
                <span class="legal-check-box" aria-hidden="true">${ICON_CHECK}</span>
                <span class="legal-check-text">Ho letto e accetto le Condizioni di utilizzo.</span>
            </label>
        </section>

        <section class="legal-card" aria-labelledby="legalPrivacyHeading">
            <div class="legal-card-head">
                <span class="legal-card-icon">${ICON_PRIVACY}</span>
                <h3 id="legalPrivacyHeading">Informativa privacy</h3>
                <span class="legal-tag legal-tag-required">Presa visione</span>
            </div>
            <p class="legal-summary">Quali dati vengono trattati, perché e con quali servizi esterni, incluso il modo in cui Enclave Voice gestisce audio e testo.</p>
            <details class="legal-details">
                <summary><span>Leggi l’informativa completa</span>${ICON_CHEVRON}</summary>
                <div class="legal-doc" role="region" aria-label="Testo dell’Informativa privacy" tabindex="0">
                    <p class="legal-doc-version">Versione del ${LEGAL_DOCUMENTS_DATE_LABEL}</p>
                    ${PRIVACY_HTML}
                </div>
            </details>
            <label class="legal-check">
                <input type="checkbox" id="legalPrivacyCheck" autocomplete="off">
                <span class="legal-check-box" aria-hidden="true">${ICON_CHECK}</span>
                <span class="legal-check-text">Ho preso visione dell’Informativa privacy.</span>
            </label>
        </section>

        <section class="legal-card" aria-labelledby="legalVoiceHeading">
            <div class="legal-card-head">
                <span class="legal-card-icon">${ICON_VOICE}</span>
                <h3 id="legalVoiceHeading">Enclave Voice</h3>
                <span class="legal-tag legal-tag-optional">Facoltativo</span>
            </div>
            <p class="legal-summary">Con un’unica scelta facoltativa autorizzi Enclave Voice ad avviare l’ascolto in modalità normale e Future Mode. Alla conferma Enclave prova subito a chiedere al browser il permesso del microfono e, nello stesso gesto, inizializza la voce in uscita. Se non acconsenti, puoi comunque avviare manualmente Enclave Voice toccando l’orb in Future Mode.</p>
            <ul class="legal-notes">
                <li>Il permesso tecnico del microfono viene richiesto separatamente da iOS, Android o dal browser: questa scelta non lo sostituisce.</li>
                <li>Se autorizzato, il microfono resta attivo mentre Enclave è aperto e visibile; si ferma quando l’app passa in background, durante una chiamata o quando esci. Il sistema operativo può sospendere l’ascolto.</li>
                <li>L’audio delle frasi registrate può essere inviato al Worker Enclave e trascritto tramite Cloudflare Workers AI usando Whisper large-v3 Turbo. La parola di attivazione non è una garanzia che vengano captate soltanto le parole rivolte a Enclave.</li>
                <li>La voce in uscita usa il motore vocale del browser/sistema: il permesso del microfono non garantisce che iOS consenta automaticamente ogni riproduzione audio.</li>
            </ul>
            <label class="legal-check">
                <input type="checkbox" id="legalVoiceCheck" autocomplete="off">
                <span class="legal-check-box" aria-hidden="true">${ICON_CHECK}</span>
                <span class="legal-check-text">Acconsento all’attivazione automatica di Enclave Voice e all’ascolto tramite microfono mentre Enclave è aperto e visibile, in modalità normale e Future Mode.</span>
            </label>
        </section>
    </div>

    <footer class="legal-footer">
        <p id="legalConsentStatus" class="legal-status" role="status" aria-live="polite">Per continuare accetta le condizioni e conferma la presa visione dell’informativa.</p>
        <button id="legalConfirmButton" class="legal-confirm" type="button" disabled>Conferma e continua</button>
        <p class="legal-footnote">Le tue scelte vengono salvate nel tuo profilo Enclave, con versione dei documenti e data di conferma.</p>
    </footer>
</div>`;
    return overlay;
}

function describeSaveError(error) {
    const code = error && error.code ? String(error.code) : "";
    if (code === "permission-denied") {
        return "Non è stato possibile salvare la conferma. Riprova più tardi o contatta l’assistenza.";
    }
    if (code === "unavailable" || code === "deadline-exceeded" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        return "Connessione assente o instabile. Controlla la rete e riprova.";
    }
    return "Non siamo riusciti a salvare la tua conferma. Riprova.";
}

// Mostra la schermata. La promise si risolve SOLO dopo che la conferma è stata
// salvata su Firebase ({ confirmed: true, voiceAutoListen }) oppure se la sessione
// termina mentre la schermata è aperta ({ confirmed: false }).
export function showLegalConsentScreen({ user, previousVersion = null } = {}) {
    if (activePrompt) return activePrompt.promise;
    if (!user || !user.uid) return Promise.resolve({ confirmed: false });

    const overlay = buildOverlay(previousVersion);
    const previouslyFocused = document.activeElement;
    document.body.appendChild(overlay);

    const termsCheck = overlay.querySelector("#legalTermsCheck");
    const privacyCheck = overlay.querySelector("#legalPrivacyCheck");
    const voiceCheck = overlay.querySelector("#legalVoiceCheck");
    const confirmButton = overlay.querySelector("#legalConfirmButton");
    const statusLine = overlay.querySelector("#legalConsentStatus");
    const title = overlay.querySelector("#legalConsentTitle");
    const requiredHint = statusLine.textContent;

    // Il consenso vocale non è mai preselezionato.
    termsCheck.checked = false;
    privacyCheck.checked = false;
    voiceCheck.checked = false;

    let saving = false;
    let settled = false;
    let resolvePrompt;
    const promise = new Promise(resolve => { resolvePrompt = resolve; });
    activePrompt = { promise, close: (result) => finish(result) };

    function refresh() {
        const ready = termsCheck.checked && privacyCheck.checked;
        confirmButton.disabled = !ready || saving;
        if (!saving) {
            statusLine.textContent = ready ? "" : requiredHint;
            statusLine.classList.remove("is-error");
        }
    }

    function finish(result) {
        if (settled) return;
        settled = true;
        document.removeEventListener("keydown", onKeydown, true);
        overlay.classList.add("is-closing");
        window.setTimeout(() => overlay.remove(), 220);
        activePrompt = null;
        try {
            if (previouslyFocused && typeof previouslyFocused.focus === "function" && document.contains(previouslyFocused)) {
                previouslyFocused.focus({ preventScroll: true });
            }
        } catch (_) { /* il focus non è essenziale */ }
        resolvePrompt(result);
    }

    // Focus intrappolato nella schermata; Esc non chiude: la conferma è obbligatoria.
    function onKeydown(event) {
        if (event.key === "Escape") {
            event.preventDefault();
            return;
        }
        if (event.key !== "Tab") return;
        const focusable = Array.from(overlay.querySelectorAll(
            "button:not([disabled]), input:not([disabled]), summary, [tabindex='0']"
        )).filter(el => el.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !overlay.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !overlay.contains(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }
    document.addEventListener("keydown", onKeydown, true);

    termsCheck.addEventListener("change", refresh);
    privacyCheck.addEventListener("change", refresh);

    confirmButton.addEventListener("click", async () => {
        if (saving || !termsCheck.checked || !privacyCheck.checked) return;

        const currentUser = auth.currentUser;
        if (!currentUser || currentUser.uid !== user.uid) {
            finish({ confirmed: false });
            return;
        }

        saving = true;
        const voiceChoice = voiceCheck.checked === true;
        [termsCheck, privacyCheck, voiceCheck].forEach(input => { input.disabled = true; });
        confirmButton.disabled = true;
        confirmButton.classList.add("is-saving");
        statusLine.classList.remove("is-error");
        statusLine.textContent = "Salvataggio in corso…";

        try {
            // Avvia la richiesta del microfono direttamente nel gesto di conferma:
            // iOS deve ricevere getUserMedia e il primer TTS prima di qualsiasi await.
            if (voiceChoice) {
                const voiceApi = window.EnclaveVoice;
                if (!voiceApi || typeof voiceApi.activateFromConsentGesture !== "function") {
                    throw new Error("Enclave Voice non è ancora pronto. Ricarica la pagina e riprova.");
                }
                // Chiamata diretta nel gesto di conferma: startStandby avvia
                // getUserMedia prima della prima attesa asincrona.
                const activation = voiceApi.activateFromConsentGesture();
                if (activation && typeof activation.catch === "function") {
                    activation.catch(error => console.error("Avvio iniziale Enclave Voice:", error));
                }
            }

            // updateDoc modifica solo i campi indicati e fallisce se il profilo
            // non esiste: non crea profili e non sovrascrive i dati esistenti.
            await updateDoc(doc(db, "users", currentUser.uid), {
                legalConsent: {
                    documentsVersion: LEGAL_DOCUMENTS_VERSION,
                    termsAccepted: true,
                    privacyAcknowledged: true,
                    voiceAutoListenConsent: voiceChoice,
                    confirmedAt: serverTimestamp()
                },
                updatedAt: serverTimestamp()
            });
        } catch (error) {
            console.error("Salvataggio conferma legale non riuscito:", error);
            if (voiceChoice) { try { window.EnclaveVoice?.stop?.("consent-save-failed"); } catch (_) {} }
            saving = false;
            [termsCheck, privacyCheck, voiceCheck].forEach(input => { input.disabled = false; });
            confirmButton.classList.remove("is-saving");
            refresh();
            statusLine.textContent = describeSaveError(error);
            statusLine.classList.add("is-error");
            return;
        }

        // Il consenso vocale diventa effettivo solo dopo il salvataggio riuscito.
        setVoiceAutoListenAllowed(voiceChoice);
        finish({ confirmed: true, voiceAutoListen: voiceChoice });
    });

    refresh();
    window.setTimeout(() => { try { title.focus({ preventScroll: true }); } catch (_) {} }, 0);
    return promise;
}

// =========================
// FINE SESSIONE / CAMBIO UTENTE
// =========================
// Il consenso appartiene al singolo profilo: al logout (o al cambio account) viene
// azzerato e un'eventuale schermata aperta viene chiusa senza salvare nulla.
let lastUid = null;
onAuthStateChanged(auth, firebaseUser => {
    const uid = firebaseUser ? firebaseUser.uid : null;
    if (lastUid !== null && uid !== lastUid) {
        setVoiceAutoListenAllowed(false);
        if (activePrompt) activePrompt.close({ confirmed: false });
    }
    lastUid = uid;
});
