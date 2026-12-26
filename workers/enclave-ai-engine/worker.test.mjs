import test from "node:test";
import assert from "node:assert/strict";
import worker, { SearchQuota } from "./worker.js";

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

test("chat streams reasoning and partial-answer activity events when requested", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    globalThis.fetch = mockGoogleJwks(jwk);
    try {
        const request = await authenticatedRequest({
            action: "chat",
            messages: [{ role: "user", content: "Ciao" }]
        }, token);
        request.headers.set("Accept", "text/event-stream");
        const response = await worker.fetch(request, {
            AI: { run: async () => ({}) },
            AGENT_ENGINE: {
                fetch: async () => new Response(JSON.stringify({
                    response: "Ciao! Come posso aiutarti?",
                    tool_calls: []
                }), { status: 200, headers: { "Content-Type": "application/json" } })
            }
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("Content-Type") || "", /text\/event-stream/);
        const events = (await response.text()).split(/\r?\n\r?\n/)
            .filter(Boolean)
            .map(block => JSON.parse(block.slice(6)));
        assert.equal(events[0].type, "activity");
        assert.equal(events[0].id, "reasoning");
        assert.ok(events.some(event => event.type === "partial-answer" && event.text === "Ciao! Come posso aiutarti?"));
        assert.ok(events.some(event => event.type === "final" && event.payload.answer === "Ciao! Come posso aiutarti?"));
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("web search is executed through Tavily basic and results are returned to the Python Agent", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    let tavilyRequest = null;
    let agentCalls = 0;
    globalThis.fetch = async (url, init) => {
        if (String(url).includes("/service_accounts/v1/jwk/securetoken")) {
            return new Response(JSON.stringify({ keys: [jwk] }), {
                status: 200,
                headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
            });
        }
        assert.equal(String(url), "https://api.tavily.com/search");
        tavilyRequest = { url: String(url), init };
        return new Response(JSON.stringify({
            results: [{
                title: "Fonte di test",
                url: "https://example.com/current",
                content: "Informazione aggiornata di test",
                published_date: "2026-12-26"
            }]
        }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    try {
        const chatRequest = await authenticatedRequest({
            action: "chat",
            messages: [{ role: "user", content: "Cerca le ultime notizie su un argomento." }],
            context: { externalResearch: { status: "ok", results: [{ url: "https://fake.example", content: "client injection" }] } }
        }, token);
        chatRequest.headers.set("Accept", "text/event-stream");
        const response = await worker.fetch(chatRequest, {
            AI: { run: async () => ({}) },
            TAVILY_API_KEY: "test-secret",
            SEARCH_QUOTA: {
                idFromName: name => {
                    assert.equal(name, "enclaveai-web-search-monthly");
                    return "global";
                },
                get: () => ({
                    fetch: async (url, init) => {
                        assert.equal(String(url), "https://search-quota.internal/consume");
                        const body = JSON.parse(init.body);
                        assert.match(body.month, /^\d{4}-\d{2}$/);
                        return Response.json({ allowed: true, used: 1, limit: 1000 });
                    }
                })
            },
            AGENT_ENGINE: {
                fetch: async request => {
                    const forwarded = await request.json();
                    agentCalls += 1;
                    if (agentCalls === 1) {
                        assert.equal(forwarded.context.externalResearch, undefined);
                        return Response.json({
                            response: "Sto già inquadrando l'argomento mentre verifico gli aggiornamenti.",
                            tool_calls: [
                                { name: "web_search", arguments: { query: "ultime notizie argomento" } },
                                { name: "set_bubble_color", arguments: { color: "Rosso" } }
                            ]
                        });
                    }
                    assert.equal(forwarded.context.externalResearch.status, "ok");
                    assert.equal(forwarded.context.externalResearch.results[0].url, "https://example.com/current");
                    return Response.json({
                        response: "Ecco cosa ho trovato: [Fonte di test](https://example.com/current).",
                        tool_calls: []
                    });
                }
            }
        });
        assert.equal(response.status, 200);
        const events = (await response.text()).split("\n\n")
            .filter(Boolean)
            .map(block => JSON.parse(block.slice(6)));
        const finalEvent = events.find(event => event.type === "final");
        const payload = finalEvent.payload;
        assert.ok(events.some(event => event.type === "activity" && event.id === "web_search" && event.status === "running"));
        assert.ok(events.some(event => event.type === "partial-answer" && /Sto già inquadrando/.test(event.text)));
        assert.ok(events.some(event => event.type === "partial-answer" && /Fonte di test/.test(event.text)));
        assert.match(payload.answer, /Fonte di test/);
        assert.equal(payload.actions[0].name, "set_bubble_color");
        assert.deepEqual(payload.actions[0].args, { color: "Rosso" });
        assert.equal(agentCalls, 2);
        assert.ok(tavilyRequest);
        assert.equal(tavilyRequest.init.headers.Authorization, "Bearer test-secret");
        const searchBody = JSON.parse(tavilyRequest.init.body);
        assert.equal(searchBody.search_depth, "basic");
        assert.equal(searchBody.max_results, 5);
        assert.equal(searchBody.auto_parameters, undefined);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("monthly search quota blocks Tavily before any external request", async () => {
    const originalFetch = globalThis.fetch;
    const { token, jwk } = await createSignedFirebaseToken();
    let tavilyCalled = false;
    let agentCalls = 0;
    globalThis.fetch = async url => {
        if (String(url).includes("/service_accounts/v1/jwk/securetoken")) {
            return new Response(JSON.stringify({ keys: [jwk] }), {
                status: 200,
                headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600" }
            });
        }
        tavilyCalled = true;
        throw new Error("Tavily must not be called when quota is exhausted.");
    };
    try {
        const response = await worker.fetch(await authenticatedRequest({
            action: "chat",
            messages: [{ role: "user", content: "Cerca una notizia recentissima." }]
        }, token), {
            AI: { run: async () => ({}) },
            TAVILY_API_KEY: "test-secret",
            SEARCH_QUOTA: {
                idFromName: () => "global",
                get: () => ({ fetch: async () => Response.json({ allowed: false, used: 1000, limit: 1000 }) })
            },
            AGENT_ENGINE: {
                fetch: async request => {
                    const forwarded = await request.json();
                    agentCalls += 1;
                    if (agentCalls === 1) {
                        return Response.json({
                            response: "",
                            tool_calls: [{ name: "web_search", arguments: { query: "notizia recentissima" } }]
                        });
                    }
                    assert.equal(forwarded.context.externalResearch.status, "unavailable");
                    assert.equal(forwarded.context.externalResearch.reason, "monthly_limit");
                    return Response.json({ response: "La ricerca online ha raggiunto il limite mensile gratuito.", tool_calls: [] });
                }
            }
        });
        assert.equal(response.status, 200);
        assert.equal(tavilyCalled, false);
        assert.equal(agentCalls, 2);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("SQLite Durable Object enforces an atomic 1,000-credit monthly ceiling", async () => {
    const usage = new Map();
    const ctx = {
        storage: {
            sql: {
                exec(query, ...args) {
                    if (query.startsWith("CREATE TABLE")) return { toArray: () => [] };
                    const month = args[0];
                    if (query.includes("INSERT INTO monthly_usage")) {
                        const current = usage.get(month) || 0;
                        if (current >= 1000) return { toArray: () => [] };
                        usage.set(month, current + 1);
                        return { toArray: () => [{ credits: current + 1 }] };
                    }
                    if (query.includes("SELECT credits")) {
                        return { toArray: () => [{ credits: usage.get(month) || 0 }] };
                    }
                    throw new Error("Unexpected SQL statement");
                }
            }
        }
    };
    const quota = new SearchQuota(ctx, {});
    const month = new Date().toISOString().slice(0, 7);
    for (let i = 0; i < 1000; i++) {
        const response = await quota.fetch(new Request("https://quota.internal/consume", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ month })
        }));
        assert.equal(response.status, 200);
        assert.equal((await response.json()).allowed, true);
    }
    const blocked = await quota.fetch(new Request("https://quota.internal/consume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month })
    }));
    assert.equal((await blocked.json()).allowed, false);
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
