import assert from "node:assert/strict";
import { test } from "node:test";
import { getChatModelAsync, getLlmClient } from "../workers/lib/llm.ts";

const remoteModel = "@cf/zai-org/glm-4.7-flash";
const cloud = (run) => ({ AI: { run }, LLM_WORKERS_AI_MODEL: remoteModel });
const input = {
	messages: [{ role: "user", content: "Synthetic fixture" }],
	max_tokens: 10,
	temperature: 0,
};

test("Workers AI is selected by default and uses the configured model for scans", async () => {
	const calls = [];
	const env = cloud(async (model, args) => {
		calls.push({ model, args });
		return { response: "NO", usage: { prompt_tokens: 4, completion_tokens: 1 } };
	});
	assert.equal((await getChatModelAsync(env)).modelId, remoteModel);
	assert.deepEqual(await getLlmClient(env).run("ignored-hint", input), { response: "NO" });
	assert.equal(calls.length, 1);
	assert.equal(calls[0].model, remoteModel);
	assert.match(JSON.stringify(calls[0].args), /Synthetic fixture/);
});

test("incomplete or unsafe proxy configuration does not silently send to another provider", async () => {
	const env = cloud(() => assert.fail("Workers AI must not run"));
	await assert.rejects(getChatModelAsync({ ...env, LLM_MODEL: "proxied" }), /Incomplete/);
	await assert.rejects(getChatModelAsync({
		...env, LLM_MODEL: "proxied", LLM_API_KEY: "synthetic-only",
		LLM_BASE_URL: "http://example.test/v1",
	}), /Invalid/);
});

test("the optional proxy uses Chat Completions, with no Workers AI fallback on errors", async (t) => {
	const requests = [];
	const calls = t.mock.method(globalThis, "fetch", async (url, opts) => {
		requests.push({ url: String(url), body: JSON.parse(opts.body) });
		if (requests.length > 1) return new Response("sensitive fixture error", { status: 500 });
		return Response.json({
			id: "chat-example", object: "chat.completion", created: 1, model: "fixture-model",
			choices: [{ index: 0, message: { role: "assistant", content: "NO" }, finish_reason: "stop" }],
			usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
		});
	});
	const env = {
		...cloud(() => assert.fail("Workers AI must not run")),
		LLM_BASE_URL: "https://proxy.example.test/v1",
		LLM_API_KEY: "synthetic-only",
		LLM_MODEL: "fixture-model",
	};
	assert.equal((await getChatModelAsync(env)).modelId, "fixture-model");
	assert.deepEqual(await getLlmClient(env).run("ignored", input), { response: "NO" });
	assert.equal(requests[0].url, "https://proxy.example.test/v1/chat/completions");
	assert.equal(requests[0].body.model, "fixture-model");
	assert.equal(requests[0].body.messages[0].content, "Synthetic fixture");
	await assert.rejects(getLlmClient(env).run("ignored", input), { message: "LLM request failed" });
	assert.equal(calls.mock.callCount(), 2);
});

test("an empty model response is not accepted as a scan verdict", async () => {
	const env = cloud(async () => ({ response: " ", usage: { prompt_tokens: 1, completion_tokens: 1 } }));
	await assert.rejects(getLlmClient(env).run("ignored", input), /LLM returned no text/);
});
