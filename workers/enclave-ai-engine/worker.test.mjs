import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const ORIGIN = "https://greg-moiola.github.io";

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
    let inferenceInput;
    globalThis.fetch = async () => new Response(JSON.stringify({
        users: [{ localId: "test-user", emailVerified: true, disabled: false }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });

    try {
        const response = await worker.fetch(
            new Request("https://enclave-ai-engine.workers.dev/", {
                method: "POST",
                headers: {
                    Origin: ORIGIN,
                    Authorization: "Bearer firebase-test-token",
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    action: "chat",
                    messages: [{ role: "user", content: "Cambia il colore delle bolle in rosso." }],
                    context: { bubbleColors: ["Rosso", "Blu"] }
                })
            }),
            {
                FIREBASE_API_KEY: "test-public-key",
                AI: {
                    run: async (model, input) => {
                        assert.equal(model, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
                        inferenceInput = input;
                        return {
                            response: "",
                            tool_calls: [{
                                name: "set_bubble_color",
                                arguments: { color: "Rosso" }
                            }]
                        };
                    }
                }
            }
        );
        assert.equal(response.status, 200);
        const payload = await response.json();
        assert.equal(payload.actions[0].name, "set_bubble_color");
        assert.deepEqual(payload.actions[0].args, { color: "Rosso" });
        assert.ok(inferenceInput.tools.some(tool => tool.function?.name === "set_bubble_color"));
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
        { FIREBASE_API_KEY: "test-public-key", AI: { run: async () => ({ response: "ok" }) } }
    );
    assert.equal(response.status, 401);
});
