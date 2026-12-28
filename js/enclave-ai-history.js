import {
    addDoc,
    collection,
    doc,
    getDocs,
    orderBy,
    query,
    serverTimestamp,
    updateDoc
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";

import { db, auth } from "./firebase.js";

function getConversationCollection() {
    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
        throw new Error("Accedi a Enclave con un account verificato.");
    }
    return collection(db, "users", user.uid, "enclaveAIConversations");
}

function getConversationRef(conversationId) {
    const user = auth.currentUser;
    if (!user || !user.emailVerified) {
        throw new Error("Accedi a Enclave con un account verificato.");
    }
    return doc(db, "users", user.uid, "enclaveAIConversations", conversationId);
}

export async function listEnclaveAIConversations() {
    const snapshot = await getDocs(query(
        getConversationCollection(),
        orderBy("updatedAt", "desc")
    ));
    return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

export async function getEnclaveAIConversationMessages(conversationId) {
    const messagesRef = collection(getConversationRef(conversationId), "messages");
    const snapshot = await getDocs(query(messagesRef, orderBy("createdAt", "asc")));
    return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

export async function saveEnclaveAIExchange({
    conversationId = null,
    title = "",
    userContent,
    contextContent,
    assistantContent
} = {}) {
    if (typeof userContent !== "string" || typeof assistantContent !== "string") {
        throw new Error("La conversazione EnclaveAI non contiene messaggi validi.");
    }

    const conversations = getConversationCollection();
    let conversationRef = conversationId
        ? getConversationRef(conversationId)
        : null;

    if (!conversationRef) {
        const cleanTitle = String(title || "Nuova conversazione").trim().slice(0, 80) || "Nuova conversazione";
        conversationRef = await addDoc(conversations, {
            title: cleanTitle,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            lastMessage: assistantContent.slice(0, 180)
        });
        conversationId = conversationRef.id;
    }

    const messagesRef = collection(conversationRef, "messages");
    await addDoc(messagesRef, {
        role: "user",
        content: userContent,
        contextContent: typeof contextContent === "string" ? contextContent : userContent,
        createdAt: serverTimestamp()
    });
    await addDoc(messagesRef, {
        role: "assistant",
        content: assistantContent,
        createdAt: serverTimestamp()
    });

    await updateDoc(conversationRef, {
        updatedAt: serverTimestamp(),
        lastMessage: assistantContent.slice(0, 180)
    });

    return conversationId;
}
