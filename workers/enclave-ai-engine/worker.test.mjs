import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const ORIGIN = "https://greg-moiola.github.io";
let sharedFirebaseTestAuth = null;

function base64UrlEncode(bytes) {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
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
        assert.match(String(url), /service_accounts\/v1\/jwk\/securetoken/);
        return new Response(JSON.stringify({ keys: [jwk] }), {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
        });
    };
}

test("health endpoint is public and identifies the text engine", async () => {
    const response = await worker.fetch(
        new Request("https://enclave-ai-engine.workers.dev/health"),
        { AI: { run: async () => ({}) } }
    );
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.service, "enclave-ai-engine");
    assert.equal(payload.ok, true);
});

test("authenticated chat returns a validated action plan from Workers AI", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    let inferenceInput;
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(
            new Request("https://enclave-ai-engine.workers.dev/", {
                method: "POST",
                headers: { Origin: ORIGIN, Authorization: "Bearer " + token, "Content-Type": "application/json" },
                body: JSON.stringify({
                    action: "chat",
                    messages: [{ role: "user", content: "Cambia il colore delle bolle in rosso." }],
                    context: { bubbleColors: ["Rosso", "Blu"] }
                })
            }),
            {
                AI: {
                    run: async (model, input) => {
                        assert.equal(model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
                        inferenceInput = input;
                        return { response: "", tool_calls: [{ name: "set_bubble_color", arguments: { color: "Rosso" } }] };
                    }
                }
            }
        );
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.actions[0].name, "set_bubble_color");
        assert.deepEqual(payload.actions[0].args, { color: "Rosso" });
        assert.ok(inferenceInput.tools.some(tool => tool.name === "set_bubble_color" || tool.function?.name === "set_bubble_color"));
        assert.ok(inferenceInput.tools.some(tool => tool.function?.name === "set_future_mode" || tool.name === "set_future_mode"));
        const systemPrompt = inferenceInput.messages.find(message => message.role === "system")?.content || "";
        assert.match(systemPrompt, /richieste vaghe o generiche/);
        assert.match(systemPrompt, /Apri una chat soltanto quando l’utente lo chiede chiaramente/);
        assert.match(systemPrompt, /tono spontaneo, caldo e semplice/);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("authenticated image generation returns the FLUX image payload", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const response = await worker.fetch(
            new Request("https://enclave-ai-engine.workers.dev/", {
                method: "POST",
                headers: { Origin: ORIGIN, Authorization: "Bearer " + token, "Content-Type": "application/json" },
                body: JSON.stringify({ action: "generate-image", prompt: "Un paesaggio futuristico." })
            }),
            {
                AI: {
                    run: async (model, input) => {
                        assert.equal(model, "@cf/black-forest-labs/flux-1-schnell");
                        assert.equal(input.prompt, "Un paesaggio futuristico.");
                        return { image: "ZmFrZS1pbWFnZQ==" };
                    }
                }
            }
        );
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
        { AI: { run: async () => ({ response: "ok" }) } }
    );
    assert.equal(response.status, 401);
});
