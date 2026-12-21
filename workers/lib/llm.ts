// Copyright (c) 2026 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0

import { createOpenAI } from "@ai-sdk/openai";
import { generateText, type LanguageModel } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import type { Env } from "../types";

type LlmInput = {
	messages: { role: "system" | "user" | "assistant"; content: string }[];
	max_tokens: number;
	temperature: number;
};

export interface LlmClient {
	run(_modelHint: string, input: LlmInput): Promise<{ response: string }>;
}

function resolveProvider(env: Env) {
	const baseURL = env.LLM_BASE_URL?.trim();
	const apiKey = env.LLM_API_KEY?.trim();
	const model = env.LLM_MODEL?.trim();

	if (baseURL || apiKey || model) {
		if (!baseURL || !apiKey || !model) {
			throw new Error("Incomplete local LLM proxy configuration");
		}
		let url: URL;
		try {
			url = new URL(baseURL);
		} catch {
			throw new Error("Invalid LLM proxy URL");
		}
		const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
		if (
			(url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
			url.username || url.password || url.search || url.hash
		) {
			throw new Error("Invalid LLM proxy URL");
		}
		return { kind: "proxy" as const, model: createOpenAI({ baseURL, apiKey }).chat(model) };
	}

	const workersModel = env.LLM_WORKERS_AI_MODEL?.trim();
	if (!env.AI || !workersModel) throw new Error("Workers AI is not configured");
	return {
		kind: "workers" as const,
		model: createWorkersAI({ binding: env.AI })(workersModel),
	};
}

export async function getChatModelAsync(env: Env): Promise<LanguageModel> {
	return resolveProvider(env).model;
}

export function getLlmClient(env: Env): LlmClient {
	return {
		async run(_modelHint, input) {
			const { model } = resolveProvider(env);
			let response: string;
			try {
				const result = await generateText({
					model,
					messages: input.messages,
					maxOutputTokens: input.max_tokens,
					temperature: input.temperature,
					maxRetries: 0,
				});
				response = result.text.trim();
			} catch {
				// Provider errors can contain private email content or request details.
				throw new Error("LLM request failed");
			}
			if (!response) throw new Error("LLM returned no text");
			return { response };
		},
	};
}
