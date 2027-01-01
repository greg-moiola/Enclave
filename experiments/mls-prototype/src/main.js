import {
  createApplicationMessage,
  createCommit,
  createGroup,
  generateSignatureKeyPair,
  defaultCredentialTypes,
  defaultProposalTypes,
  encode,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  joinGroup,
  mlsMessageEncoder,
  processKeyPackage,
  processMessage,
  zeroOutUint8Array,
  bytesToBase64
} from "ts-mls";
import "./style.css";

// This volatile registry is a deliberately small prototype trust directory.
// It is NOT an account/device identity service and must never be deployed.
function createPrototypeCredentialDirectory() {
  const trusted = new Map();
  const identityOf = (credential) => bytesToBase64(credential.identity);
  return {
    register(credential, signaturePublicKey) {
      trusted.set(identityOf(credential), bytesToBase64(signaturePublicKey));
    },
    async validateCredentialBatch(batches) {
      for (const batch of batches) {
        for (const item of batch) {
          const identity = identityOf(item.credential);
          const expected = trusted.get(identity);
          if (!expected || expected !== bytesToBase64(item.signaturePublicKey)) {
            return { kind: "error", error: "Credential non registrata o binding chiave-identità non valido." };
          }
          // A prior credential is accepted only for the same identity and
          // only when its identity/public-key binding is already trusted.
          // This is a prototype check, not a production credential-rotation policy.
          if (item.oldCredential !== undefined) {
            const oldIdentity = identityOf(item.oldCredential.credential);
            const oldExpected = trusted.get(oldIdentity);
            const oldPublicKey = bytesToBase64(item.oldCredential.signaturePublicKey);

            if (oldIdentity !== identity) {
              return {
                kind: "error",
                error: "La credenziale precedente appartiene a un'identità diversa."
              };
            }

            if (!oldExpected || oldExpected !== oldPublicKey) {
              return {
                kind: "error",
                error: "Credenziale precedente non registrata o binding chiave-identità non valido."
              };
            }
          }
        }
      }
      return { kind: "ok" };
    },
    batchSize: 32
  };
}

const runButton = document.querySelector("#run");
const statusNode = document.querySelector("#status");
const resultsNode = document.querySelector("#results");
const transportNode = document.querySelector("#transport");
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function report(message, state = "ok") {
  const item = document.createElement("li");
  item.textContent = message;
  item.className = state;
  resultsNode.append(item);
}

function includesBytes(haystack, needle) {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

async function makeClient(identity, cipherSuite, directory) {
  const credential = {
    credentialType: defaultCredentialTypes.basic,
    identity: encoder.encode(identity)
  };
  const signatureKeyPair = await generateSignatureKeyPair(cipherSuite);
  directory.register(credential, signatureKeyPair.publicKey);
  const keyPackage = await generateKeyPackageWithKey({
    credential,
    signatureKeyPair,
    cipherSuite
  });
  return { credential, keyPackage };
}

async function runPrototype() {
  runButton.disabled = true;
  resultsNode.replaceChildren();
  transportNode.textContent = "Preparazione…";
  statusNode.textContent = "Test in esecuzione";
  let aliceGroup;
  let bobGroup;
  try {
    if (!globalThis.crypto?.subtle) throw new Error("Web Crypto non disponibile: usa localhost o HTTPS.");
    const cipherSuite = await getCiphersuiteImpl("MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519");
    const directory = createPrototypeCredentialDirectory();
    const context = {
      cipherSuite,
      authService: directory
    };

    const alice = await makeClient("enclave-prototype:alice", cipherSuite, directory);
    const bob = await makeClient("enclave-prototype:bob", cipherSuite, directory);
    report("Identità e KeyPackage creati per Alice e Bob; credenziali registrate nel trust directory volatile.");

    aliceGroup = await createGroup({
      context,
      groupId: encoder.encode("enclave-mls-isolated-demo"),
      keyPackage: alice.keyPackage.publicPackage,
      privateKeyPackage: alice.keyPackage.privatePackage
    });
    report("Alice ha creato il gruppo MLS.");

    const addBob = await processKeyPackage({
      context,
      state: aliceGroup,
      keyPackage: bob.keyPackage.publicPackage
    });
    const addCommit = await createCommit({
      context,
      state: aliceGroup,
      extraProposals: [addBob]
    });
    aliceGroup = addCommit.newState;
    addCommit.consumed.forEach(zeroOutUint8Array);

    bobGroup = await joinGroup({
      context,
      welcome: addCommit.welcome.welcome,
      keyPackage: bob.keyPackage.publicPackage,
      privateKeys: bob.keyPackage.privatePackage,
      ratchetTree: aliceGroup.ratchetTree
    });
    report("Bob è entrato tramite Welcome; Alice e Bob sono sincronizzati nell'epoch successivo.");

    const plaintext = "Messaggio di prova Enclave: solo i membri devono leggerlo.";
    const sent = await createApplicationMessage({
      context,
      state: aliceGroup,
      message: encoder.encode(plaintext)
    });
    aliceGroup = sent.newState;
    sent.consumed.forEach(zeroOutUint8Array);

    const wireBytes = encode(mlsMessageEncoder, sent.message);
    const wireBase64 = bytesToBase64(wireBytes);
    transportNode.textContent = wireBase64;
    if (includesBytes(wireBytes, encoder.encode(plaintext))) {
      throw new Error("Il testo in chiaro è stato trovato nel payload trasportato.");
    }
    report("Il payload trasportato è un messaggio MLS codificato; il testo in chiaro non compare nei byte inviati.");

    const received = await processMessage({
      context,
      state: bobGroup,
      message: sent.message
    });
    bobGroup = received.newState;
    received.consumed.forEach(zeroOutUint8Array);
    if (received.kind !== "applicationMessage") {
      throw new Error("Bob ha ricevuto un tipo di messaggio inatteso.");
    }
    const receivedText = decoder.decode(received.message);
    if (receivedText !== plaintext) throw new Error("Il testo decifrato non corrisponde all'originale.");
    report("Bob ha decifrato il messaggio e il testo coincide esattamente.");

    const fakeCredential = {
      credential: {
        credentialType: defaultCredentialTypes.basic,
        identity: encoder.encode("enclave-prototype:attacker")
      },
      signaturePublicKey: new Uint8Array(32).fill(7)
    };
    const rejected = await directory.validateCredentialBatch([[fakeCredential]]);
    if (rejected.kind !== "error") throw new Error("Il trust directory ha accettato una credenziale sconosciuta.");
    report("Una credenziale sconosciuta è stata rifiutata (fail-closed).");

    const removeBob = {
      proposalType: defaultProposalTypes.remove,
      remove: { removed: 1 }
    };
    const removal = await createCommit({
      context,
      state: aliceGroup,
      extraProposals: [removeBob]
    });
    aliceGroup = removal.newState;
    removal.consumed.forEach(zeroOutUint8Array);
    const bobRemoval = await processMessage({
      context,
      state: bobGroup,
      message: removal.commit
    });
    bobGroup = bobRemoval.newState;
    bobRemoval.consumed.forEach(zeroOutUint8Array);
    report("Alice ha rimosso Bob con un commit MLS; lo stato del gruppo è avanzato.");

    const postRemoval = await createApplicationMessage({
      context,
      state: aliceGroup,
      message: encoder.encode("Messaggio successivo alla rimozione.")
    });
    aliceGroup = postRemoval.newState;
    postRemoval.consumed.forEach(zeroOutUint8Array);
    let removedMemberRejected = false;
    try {
      const attempt = await processMessage({
        context,
        state: bobGroup,
        message: postRemoval.message
      });
      attempt.consumed?.forEach(zeroOutUint8Array);
    } catch {
      removedMemberRejected = true;
    }
    if (!removedMemberRejected) {
      report("Il client rimosso non è stato respinto come atteso: serve analisi prima di proseguire.", "fail");
      throw new Error("La verifica post-rimozione non ha dimostrato il rifiuto.");
    }
    report("Il client rimosso non è riuscito a decifrare il messaggio del nuovo epoch.");
    statusNode.textContent = "Test dimostrativo completato";
  } catch (error) {
    console.error("[Enclave MLS prototype]", error);
    report(error instanceof Error ? error.message : String(error), "fail");
    statusNode.textContent = "Test interrotto: controllare i risultati";
  } finally {
    runButton.disabled = false;
  }
}

runButton.addEventListener("click", runPrototype);
