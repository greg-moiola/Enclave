import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const ORIGIN = "https://greg-moiola.github.io";
let sharedFirebaseTestAuth = null;

function base64UrlEncode(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replaceAll("+", "-").replaceAll("/", "_");
}

async function createSignedFirebaseToken() {
    if (sharedFirebaseTestAuth) return sharedFirebaseTestAuth;
    sharedFirebaseTestAuth = (async () => {
        const keyPair = await crypto.subtle.generateKey({
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256"
        }, true, ["sign", "verify"]);
        const jwk = await crypto.subtle.exportKey("jwk", keyPair.publicKey);
        jwk.kid = "test-firebase-key";
        jwk.alg = "RS256";
        jwk.use = "sig";
        const now = Math.floor(Date.now() / 1000);
        const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: jwk.kid, typ: "JWT" })));
        const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({
            iss: "https://securetoken.google.com/enclave-v2",
            aud: "enclave-v2",
            sub: "test-user",
            email_verified: true,
            iat: now,
            exp: now + 3600,
            auth_time: now - 60
        })));
        const input = header + "." + payload;
        const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(input));
        return { token: input + "." + base64UrlEncode(new Uint8Array(signature)), jwk };
    })();
    return sharedFirebaseTestAuth;
}

function mockGoogleJwks(jwk) {
    return async url => {
        assert.ok(String(url).includes("/service_accounts/v1/jwk/securetoken"));
        return new Response(JSON.stringify({ keys: [jwk] }), {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
        });
    };
}

async function authenticatedRequest(body, token) {
    return new Request("https://enclave-ai-engine.workers.dev/", {
        method: "POST",
        headers: { Origin: ORIGIN, Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
}

test("health endpoint is public and identifies the Python-backed engine", async () => {
    const response = await worker.fetch(
        new Request("https://enclave-ai-engine.workers.dev/health"),
        { AI: { run: async () => ({}) }, AGENT_ENGINE: { fetch: async () => new Response("{}") } }
    );
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.service, "enclave-ai-engine");
    assert.equal(payload.ok, true);
    assert.equal(payload.model, "@cf/google/gemma-4-26b-a4b-it");
});

test("authenticated chat forwards history and app context to the Python Agent Engine", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    let forwarded;
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(await authenticatedRequest({
            action: "chat",
            messages: [
                { role: "user", content: "Ciao" },
                { role: "assistant", content: "Ciao! Come va?" },
                { role: "user", content: "Cambia il colore delle bolle in rosso." }
            ],
            context: { currentBubbleColor: "Blu", contacts: [{ uid: "u1", name: "Anna", aliases: [] }] }
        }, token), {
            AI: { run: async () => { throw new Error("Text inference must be delegated to Python."); } },
            AGENT_ENGINE: {
                fetch: async request => {
                    assert.equal(new URL(request.url).pathname, "/v1/infer");
                    forwarded = await request.json();
                    return new Response(JSON.stringify({
                        response: "",
                        tool_calls: [{ name: "set_bubble_color", arguments: { color: "Rosso" } }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
            }
        });
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.actions[0].name, "set_bubble_color");
        assert.deepEqual(payload.actions[0].args, { color: "Rosso" });
        assert.equal(forwarded.messages.length, 3);
        assert.equal(forwarded.context.currentBubbleColor, "Blu");
        assert.equal(forwarded.context.contacts[0].name, "Anna");
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("authenticated greeting is returned as conversation with no action", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(await authenticatedRequest({
            action: "chat",
            messages: [{ role: "user", content: "eiiii ciaoooo" }]
        }, token), {
            AI: { run: async () => ({}) },
            AGENT_ENGINE: {
                fetch: async () => new Response(JSON.stringify({
                    response: "Eiiii! Ciaooo 😄 Come va?",
                    tool_calls: []
                }), { status: 200, headers: { "Content-Type": "application/json" } })
            }
        });
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.answer, "Eiiii! Ciaooo 😄 Come va?");
        assert.deepEqual(payload.actions, []);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("authenticated image generation still uses Workers AI FLUX", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(await authenticatedRequest({
            action: "generate-image",
            prompt: "Un paesaggio futuristico."
        }, token), {
            AI: {
                run: async (model, input) => {
                    assert.equal(model, "@cf/black-forest-labs/flux-1-schnell");
                    assert.equal(input.prompt, "Un paesaggio futuristico.");
                    return { image: "ZmFrZS1pbWFnZQ==" };
                }
            },
            AGENT_ENGINE: { fetch: async () => { throw new Error("Not used for image generation."); } }
        });
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.imageBase64, "ZmFrZS1pbWFnZQ==");
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("rejects a request without Firebase authentication", async () => {
    const response = await worker.fetch(
        new Request("https://enclave-ai-engine.workers.dev/", {
            method: "POST",
            headers: { Origin: ORIGIN, "Content-Type": "application/json" },
            body: JSON.stringify({ action: "chat", messages: [{ role: "user", content: "Ciao" }] })
        }),
        { AI: { run: async () => ({}) }, AGENT_ENGINE: { fetch: async () => new Response("{}") } }
    );
    assert.equal(response.status, 401);
});

test("chat fails closed when the private Python Agent binding is missing", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(await authenticatedRequest({
            action: "chat",
            messages: [{ role: "user", content: "Ciao" }]
        }, token), { AI: { run: async () => ({}) } });
        assert.equal(response.status, 503);
        assert.equal((await response.json()).code, "AGENT_ENGINE_BINDING_MISSING");
    } finally {
        globalThis.fetch = originalFetch;
    }
});
