/*
 * ENCLAVE — conferma iniziale delle Condizioni e presa visione della Privacy.
 * EnclaveAI non richiede microfono, ascolto automatico, trascrizione o sintesi vocale.
 */
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import { doc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";

export const LEGAL_DOCUMENTS_VERSION = "2026-12-25-v2";
const LEGAL_DOCUMENTS_DATE_LABEL = "25 dicembre 2026";
const LEGAL_OPERATOR_NAME = "Gregorio Moiola";
const LEGAL_SUPPORT_EMAIL = "enclave.support.team@gmail.com";

function isCurrentConfirmation(stored) {
    return !!stored && typeof stored === "object" &&
        stored.documentsVersion === LEGAL_DOCUMENTS_VERSION &&
        stored.termsAccepted === true && stored.privacyAcknowledged === true;
}

export function applyStoredLegalConsent(userData) {
    const stored = userData && typeof userData === "object" ? userData.legalConsent : null;
    return {
        needsConfirmation: !isCurrentConfirmation(stored),
        previousVersion: typeof stored?.documentsVersion === "string" ? stored.documentsVersion : null
    };
}

const TERMS_HTML = [
    "<h4>1. Il servizio</h4>",
    "<p>Enclave è un’app di messaggistica con chat, gruppi, chiamate vocali, invio di foto e messaggi vocali. Include EnclaveAI per conversazioni testuali e generazione di immagini, oltre al motore locale NEXUS.</p>",
    "<h4>2. Il tuo account</h4>",
    "<p>Per usare Enclave serve un account con email verificata. Sei responsabile della riservatezza delle tue credenziali e di ciò che viene fatto con il tuo account.</p>",
    "<h4>3. Uso consentito</h4>",
    "<p>Non puoi usare Enclave per attività illecite, molestie, minacce o spam, né per violare i diritti o la riservatezza di altre persone, accedere ad account altrui o interferire con il funzionamento del servizio.</p>",
    "<h4>4. I tuoi contenuti</h4>",
    "<p>Sei responsabile dei messaggi, delle foto e dei vocali che invii. Condividi solo contenuti che hai il diritto di condividere.</p>",
    "<h4>5. EnclaveAI e NEXUS</h4>",
    "<p>Le risposte generate automaticamente possono contenere errori. Verifica le informazioni importanti: le risposte non costituiscono consulenza medica, legale o finanziaria. NEXUS analizza immagini e video localmente sul dispositivo. Quando chiedi di creare un'immagine, il prompt testuale viene inviato a Cloudflare Workers AI per la generazione.</p>",
    "<h4>6. Disponibilità e sospensione</h4>",
    "<p>Il servizio può subire interruzioni, aggiornamenti o modifiche. L’accesso può essere limitato o sospeso in caso di violazione di queste condizioni.</p>",
    "<h4>7. Aggiornamenti</h4>",
    "<p>Se Condizioni o Informativa cambiano in modo rilevante, ti verrà chiesto di confermarle di nuovo prima di continuare.</p>",
    "<h4>8. Contatti</h4>",
    "<p>Assistenza clienti: " + LEGAL_SUPPORT_EMAIL + "</p>"
].join("");

const PRIVACY_HTML = [
    "<h4>1. Chi gestisce il servizio</h4>",
    "<p>Enclave è gestita da " + LEGAL_OPERATOR_NAME + ". Per assistenza e per domande sul trattamento dei tuoi dati puoi scrivere a " + LEGAL_SUPPORT_EMAIL + ".</p>",
    "<h4>2. Quali dati vengono trattati</h4>",
    "<ul>",
    "<li><strong>Account e profilo:</strong> email, nickname, EnclaveID, data di creazione e preferenze del profilo. La password è gestita dal servizio di autenticazione.</li>",
    "<li><strong>Contenuti:</strong> messaggi, conversazioni, gruppi, foto, chiamate vocali e messaggi vocali che invii o ricevi.</li>",
    "<li><strong>Notifiche:</strong> preferenze e identificativi tecnici dei dispositivi su cui attivi le notifiche push.</li>",
    "<li><strong>EnclaveAI:</strong> testi delle richieste, risposte, prompt di generazione e risultati testuali dell’analisi locale NEXUS che scegli di inviare nella conversazione.</li>",
    "<li><strong>Sul tuo dispositivo:</strong> alcune preferenze, per esempio la modalità Future o «Rimani connesso», sono memorizzate nel browser.</li>",
    "<li><strong>Conferme:</strong> la scelta fatta su questa schermata, con versione dei documenti e data di conferma.</li>",
    "</ul>",
    "<h4>3. Perché vengono usati</h4>",
    "<p>Per creare e proteggere il tuo account, consegnare messaggi, foto e vocali, gestire le chiamate, inviare notifiche, fornire le funzioni testuali e visive di EnclaveAI, prevenire abusi e rispondere alle richieste di assistenza.</p>",
    "<h4>4. EnclaveAI e NEXUS</h4>",
    "<ul>",
    "<li><strong>Conversazioni testuali:</strong> il testo delle richieste e il contesto conversazionale necessario a generare le risposte vengono inviati al Worker EnclaveAI e a Cloudflare Workers AI.</li>",
    "<li><strong>Analisi delle immagini:</strong> NEXUS esegue il rilevamento e l’analisi di immagini e video localmente sul dispositivo. Il file non viene inviato al motore testuale per questa analisi. I risultati testuali prodotti da NEXUS possono essere trasmessi a EnclaveAI se chiedi una risposta.</li>",
    "<li><strong>Generazione immagini:</strong> viene inviato a Cloudflare Workers AI soltanto il prompt testuale richiesto dall’utente.</li>",
    "</ul>",
    "<p>Non allegare immagini che non hai il diritto di condividere. Evita immagini contenenti dati altamente riservati o informazioni di altre persone senza una base legittima per condividerle.</p>",
    "<h4>5. Servizi esterni</h4>",
    "<p>Enclave utilizza Google Firebase (autenticazione, database e notifiche push) e Cloudflare (Worker EnclaveAI, Workers AI per le risposte testuali e la generazione immagini, oltre all’archiviazione dei file multimediali). Ciascun servizio tratta i dati secondo le proprie condizioni e informative.</p>",
    "<h4>6. I tuoi diritti</h4>",
    "<p>Puoi chiedere accesso, rettifica o cancellazione dei tuoi dati personali scrivendo a " + LEGAL_SUPPORT_EMAIL + ". Hai inoltre diritto di rivolgerti all’autorità di controllo competente (in Italia, il Garante per la protezione dei dati personali).</p>"
].join("");

const ICON_TERMS = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/><path d="M10 13h6M10 17h6"/></svg>';
const ICON_PRIVACY = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6z"/><path d="M9.5 12l2 2 3.5-4"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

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
    overlay.innerHTML =
        '<div class="legal-panel">' +
            '<header class="legal-header">' +
                '<div class="legal-brand">ENCLAVE</div>' +
                '<h2 id="legalConsentTitle" tabindex="-1">' + (isUpdate ? "Documenti aggiornati" : "Prima di continuare") + '</h2>' +
                '<p id="legalConsentIntro" class="legal-intro">' +
                    (isUpdate
                        ? "Abbiamo aggiornato le Condizioni di utilizzo o l’Informativa privacy. Rivedile e conferma di nuovo per continuare."
                        : "Due punti da confermare, una volta sola. Le Condizioni e l’Informativa privacy sono necessarie per usare Enclave.") +
                '</p>' +
            '</header>' +
            '<div class="legal-scroll">' +
                '<section class="legal-card" aria-labelledby="legalTermsHeading">' +
                    '<div class="legal-card-head"><span class="legal-card-icon">' + ICON_TERMS + '</span><h3 id="legalTermsHeading">Condizioni di utilizzo</h3><span class="legal-tag legal-tag-required">Obbligatorio</span></div>' +
                    '<p class="legal-summary">Le regole per usare Enclave in modo corretto: account personale, rispetto degli altri utenti e uso lecito del servizio.</p>' +
                    '<details class="legal-details"><summary><span>Leggi le condizioni complete</span>' + ICON_CHEVRON + '</summary><div class="legal-doc" role="region" aria-label="Testo delle Condizioni di utilizzo" tabindex="0"><p class="legal-doc-version">Versione del ' + LEGAL_DOCUMENTS_DATE_LABEL + '</p>' + TERMS_HTML + '</div></details>' +
                    '<label class="legal-check"><input type="checkbox" id="legalTermsCheck" autocomplete="off"><span class="legal-check-box" aria-hidden="true">' + ICON_CHECK + '</span><span class="legal-check-text">Ho letto e accetto le Condizioni di utilizzo.</span></label>' +
                '</section>' +
                '<section class="legal-card" aria-labelledby="legalPrivacyHeading">' +
                    '<div class="legal-card-head"><span class="legal-card-icon">' + ICON_PRIVACY + '</span><h3 id="legalPrivacyHeading">Informativa privacy</h3><span class="legal-tag legal-tag-required">Presa visione</span></div>' +
                    '<p class="legal-summary">Quali dati vengono trattati, perché e con quali servizi esterni, incluse le funzioni testuali e visive di EnclaveAI.</p>' +
                    '<details class="legal-details"><summary><span>Leggi l’informativa completa</span>' + ICON_CHEVRON + '</summary><div class="legal-doc" role="region" aria-label="Testo dell’Informativa privacy" tabindex="0"><p class="legal-doc-version">Versione del ' + LEGAL_DOCUMENTS_DATE_LABEL + '</p>' + PRIVACY_HTML + '</div></details>' +
                    '<label class="legal-check"><input type="checkbox" id="legalPrivacyCheck" autocomplete="off"><span class="legal-check-box" aria-hidden="true">' + ICON_CHECK + '</span><span class="legal-check-text">Ho preso visione dell’Informativa privacy.</span></label>' +
                '</section>' +
            '</div>' +
            '<footer class="legal-footer"><p id="legalConsentStatus" class="legal-status" role="status" aria-live="polite">Per continuare accetta le condizioni e conferma la presa visione dell’informativa.</p><button id="legalConfirmButton" class="legal-confirm" type="button" disabled>Conferma e continua</button><p class="legal-footnote">Le tue scelte vengono salvate nel tuo profilo Enclave, con versione dei documenti e data di conferma.</p></footer>' +
        '</div>';
    return overlay;
}

function describeSaveError(error) {
    const code = error && error.code ? String(error.code) : "";
    if (code === "permission-denied") return "Non è stato possibile salvare la conferma. Riprova più tardi o contatta l’assistenza.";
    if (code === "unavailable" || code === "deadline-exceeded" || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        return "Connessione assente o instabile. Controlla la rete e riprova.";
    }
    return "Non siamo riusciti a salvare la tua conferma. Riprova.";
}

export function showLegalConsentScreen({ user, previousVersion = null } = {}) {
    if (activePrompt) return activePrompt.promise;
    if (!user || !user.uid) return Promise.resolve({ confirmed: false });

    const overlay = buildOverlay(previousVersion);
    const previouslyFocused = document.activeElement;
    document.body.appendChild(overlay);
    const termsCheck = overlay.querySelector("#legalTermsCheck");
    const privacyCheck = overlay.querySelector("#legalPrivacyCheck");
    const confirmButton = overlay.querySelector("#legalConfirmButton");
    const statusLine = overlay.querySelector("#legalConsentStatus");
    const title = overlay.querySelector("#legalConsentTitle");
    const requiredHint = statusLine.textContent;
    let saving = false;
    let settled = false;
    let resolvePrompt;
    const promise = new Promise(resolve => { resolvePrompt = resolve; });
    activePrompt = { promise, close: result => finish(result) };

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
        } catch (_) {}
        resolvePrompt(result);
    }

    function onKeydown(event) {
        if (event.key === "Escape") { event.preventDefault(); return; }
        if (event.key !== "Tab") return;
        const focusable = Array.from(overlay.querySelectorAll("button:not([disabled]), input:not([disabled]), summary, [tabindex='0']"))
            .filter(element => element.offsetParent !== null);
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
        [termsCheck, privacyCheck].forEach(input => { input.disabled = true; });
        confirmButton.disabled = true;
        confirmButton.classList.add("is-saving");
        statusLine.classList.remove("is-error");
        statusLine.textContent = "Salvataggio in corso…";
        try {
            await updateDoc(doc(db, "users", currentUser.uid), {
                legalConsent: {
                    documentsVersion: LEGAL_DOCUMENTS_VERSION,
                    termsAccepted: true,
                    privacyAcknowledged: true,
                    confirmedAt: serverTimestamp()
                },
                updatedAt: serverTimestamp()
            });
        } catch (error) {
            console.error("Salvataggio conferma legale non riuscito:", error);
            saving = false;
            [termsCheck, privacyCheck].forEach(input => { input.disabled = false; });
            confirmButton.classList.remove("is-saving");
            refresh();
            statusLine.textContent = describeSaveError(error);
            statusLine.classList.add("is-error");
            return;
        }
        finish({ confirmed: true });
    });

    refresh();
    window.setTimeout(() => { try { title.focus({ preventScroll: true }); } catch (_) {} }, 0);
    return promise;
}

let lastUid = null;
onAuthStateChanged(auth, firebaseUser => {
    const uid = firebaseUser ? firebaseUser.uid : null;
    if (lastUid !== null && uid !== lastUid && activePrompt) {
        activePrompt.close({ confirmed: false });
    }
    lastUid = uid;
});
