// Official live token pricing table (USD per 1M tokens)
// Includes Caimex gateway models (Gemini 3.x, GPT-6 Luna, GPT-5, GLM, DeepSeek)
// as well as direct OpenAI API models.

export interface ModelPricing {
  canonicalName: string;
  inputPer1M: number;       // USD per 1M uncached input tokens
  cachedInputPer1M: number; // USD per 1M cached input tokens
  outputPer1M: number;      // USD per 1M output tokens
}

export const MODEL_PRICING_TABLE: Record<string, ModelPricing> = {
  // --- Caimex / Google Gemini Models (live from caimex.econetai.co.zw:2052/v1/models) ---
  "gemini-3.1-flash-lite-preview": {
    canonicalName: "gemini-3.1-flash-lite-preview",
    inputPer1M: 0.25,
    cachedInputPer1M: 0.025,
    outputPer1M: 1.50,
  },
  "gemini-3.5-flash-lite": {
    canonicalName: "gemini-3.5-flash-lite",
    inputPer1M: 0.30,
    cachedInputPer1M: 0.03,
    outputPer1M: 2.50,
  },
  "gemini-3-flash-preview": {
    canonicalName: "gemini-3-flash-preview",
    inputPer1M: 0.50,
    cachedInputPer1M: 0.05,
    outputPer1M: 3.00,
  },
  "gemini-3.6-flash": {
    canonicalName: "gemini-3.6-flash",
    inputPer1M: 0.75,
    cachedInputPer1M: 0.075,
    outputPer1M: 3.75,
  },
  "gemini-flash-latest": {
    canonicalName: "gemini-flash-latest",
    inputPer1M: 1.50,
    cachedInputPer1M: 0.075,
    outputPer1M: 7.50,
  },
  "gemini-pro-latest": {
    canonicalName: "gemini-pro-latest",
    inputPer1M: 2.00,
    cachedInputPer1M: 0.10,
    outputPer1M: 10.00,
  },
  "gemini-3.1-pro-preview-customtools": {
    canonicalName: "gemini-3.1-pro-preview-customtools",
    inputPer1M: 2.00,
    cachedInputPer1M: 0.20,
    outputPer1M: 12.00,
  },

  // --- GPT-6 / GPT-5 / GPT-4 (Caimex & OpenAI) ---
  "gpt-6-luna": {
    canonicalName: "gpt-6-luna",
    inputPer1M: 0.10,
    cachedInputPer1M: 0.01,
    outputPer1M: 0.50,
  },
  "gpt-5.4-nano": {
    canonicalName: "gpt-5.4-nano",
    inputPer1M: 0.20,
    cachedInputPer1M: 0.02,
    outputPer1M: 1.25,
  },
  "gpt-5-mini": {
    canonicalName: "gpt-5-mini",
    inputPer1M: 0.25,
    cachedInputPer1M: 0.025,
    outputPer1M: 2.00,
  },
  "gpt-5": {
    canonicalName: "gpt-5",
    inputPer1M: 1.25,
    cachedInputPer1M: 0.125,
    outputPer1M: 10.00,
  },
  "gpt-4.1": {
    canonicalName: "gpt-4.1",
    inputPer1M: 2.00,
    cachedInputPer1M: 0.50,
    outputPer1M: 8.00,
  },
  "gpt-4.1-mini": {
    canonicalName: "gpt-4.1-mini",
    inputPer1M: 0.40,
    cachedInputPer1M: 0.10,
    outputPer1M: 1.60,
  },
  "gpt-4.1-nano": {
    canonicalName: "gpt-4.1-nano",
    inputPer1M: 0.10,
    cachedInputPer1M: 0.025,
    outputPer1M: 0.40,
  },
  "gpt-4o": {
    canonicalName: "gpt-4o",
    inputPer1M: 2.50,
    cachedInputPer1M: 1.25,
    outputPer1M: 10.00,
  },
  "gpt-4o-mini": {
    canonicalName: "gpt-4o-mini",
    inputPer1M: 0.15,
    cachedInputPer1M: 0.075,
    outputPer1M: 0.60,
  },

  // --- Caimex Self-Hosted / Other Vision Models ---
  "glm-5.3-flash": {
    canonicalName: "glm-5.3-flash",
    inputPer1M: 0.45,
    cachedInputPer1M: 0.12,
    outputPer1M: 0.80,
  },
  "zai-glm-5-3": {
    canonicalName: "zai-glm-5-3",
    inputPer1M: 1.40,
    cachedInputPer1M: 0.078,
    outputPer1M: 4.40,
  },
  "deepseek-v4-flash": {
    canonicalName: "deepseek-v4-flash",
    inputPer1M: 0.38,
    cachedInputPer1M: 0.10,
    outputPer1M: 0.80,
  },
  "qwen3.5-122b": {
    canonicalName: "qwen3.5-122b",
    inputPer1M: 1.00,
    cachedInputPer1M: 0.25,
    outputPer1M: 2.20,
  },
};

// Medium-quality portrait/square image edit cost for gpt-image-1 / gpt-image-2.5-sunburst
export const IMAGE_EDIT_COST_USD: Record<string, number> = {
  "1024x1792": 0.063,
  "1024x1536": 0.063,
  "1024x1024": 0.042,
};

export function resolveModelPricing(modelName: string): ModelPricing {
  // Strip optional provider prefix like "Caimex/" or "google/" or "openai/"
  const raw = (modelName || "gpt-6-luna").trim();
  const stripped = raw.includes("/") ? raw.split("/").pop()!.trim() : raw;
  const m = stripped.toLowerCase();

  if (MODEL_PRICING_TABLE[m]) return MODEL_PRICING_TABLE[m];

  // Match versioned snapshots (e.g. gpt-5.4-nano-2026-03-17 -> gpt-5.4-nano)
  const orderedKeys = Object.keys(MODEL_PRICING_TABLE).sort((a, b) => b.length - a.length);
  for (const key of orderedKeys) {
    if (m.startsWith(key)) {
      return MODEL_PRICING_TABLE[key];
    }
  }

  return {
    canonicalName: stripped || "unknown",
    inputPer1M: 2.50,
    cachedInputPer1M: 1.25,
    outputPer1M: 10.00,
  };
}

export interface ModelUsageEntry {
  model: string;
  calls: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  input_rate_per_1m: number;
  cached_input_rate_per_1m: number;
  output_rate_per_1m: number;
  input_cost_usd: number;
  output_cost_usd: number;
  total_cost_usd: number;
}

export interface MarkingCostSummary {
  currency: "USD";
  total_cost_usd: number;
  total_input_tokens: number;
  total_cached_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  api_calls: number;
  image_edits: number;
  image_edit_cost_usd: number;
  models: ModelUsageEntry[];
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export class TokenCostTracker {
  private byModel = new Map<string, ModelUsageEntry>();
  private imageEdits = 0;
  private imageEditCostUsd = 0;

  recordChatUsage(modelName: string, usage: any): void {
    if (!usage) return;
    const pricing = resolveModelPricing(modelName);
    const key = pricing.canonicalName;

    const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const cachedTokens = Number(
      usage.prompt_tokens_details?.cached_tokens ??
      usage.input_tokens_details?.cached_tokens ??
      0
    ) || 0;
    const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;

    const uncachedInput = Math.max(0, inputTokens - cachedTokens);
    const inputCost =
      (uncachedInput / 1_000_000) * pricing.inputPer1M +
      (cachedTokens / 1_000_000) * pricing.cachedInputPer1M;
    const outputCost = (outputTokens / 1_000_000) * pricing.outputPer1M;

    let entry = this.byModel.get(key);
    if (!entry) {
      entry = {
        model: key,
        calls: 0,
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        input_rate_per_1m: pricing.inputPer1M,
        cached_input_rate_per_1m: pricing.cachedInputPer1M,
        output_rate_per_1m: pricing.outputPer1M,
        input_cost_usd: 0,
        output_cost_usd: 0,
        total_cost_usd: 0,
      };
      this.byModel.set(key, entry);
    }

    entry.calls += 1;
    entry.input_tokens += inputTokens;
    entry.cached_input_tokens += cachedTokens;
    entry.output_tokens += outputTokens;
    entry.input_cost_usd = round6(entry.input_cost_usd + inputCost);
    entry.output_cost_usd = round6(entry.output_cost_usd + outputCost);
    entry.total_cost_usd = round6(entry.input_cost_usd + entry.output_cost_usd);
  }

  recordImageEdit(size: string = "1024x1792", responseUsage?: any, wrapperModel: string = "gpt-6-luna"): void {
    if (responseUsage) {
      this.recordChatUsage(wrapperModel, responseUsage);
    }
    this.imageEdits += 1;
    const perEdit = IMAGE_EDIT_COST_USD[size] ?? 0.063;
    this.imageEditCostUsd = round6(this.imageEditCostUsd + perEdit);
  }

  getSummary(): MarkingCostSummary {
    const models = Array.from(this.byModel.values()).sort(
      (a, b) => b.total_cost_usd - a.total_cost_usd
    );
    const totalInputTokens = models.reduce((s, m) => s + m.input_tokens, 0);
    const totalCachedInputTokens = models.reduce((s, m) => s + m.cached_input_tokens, 0);
    const totalOutputTokens = models.reduce((s, m) => s + m.output_tokens, 0);
    const apiCalls = models.reduce((s, m) => s + m.calls, 0);
    const modelsCost = models.reduce((s, m) => s + m.total_cost_usd, 0);
    const totalCostUsd = round6(modelsCost + this.imageEditCostUsd);

    return {
      currency: "USD",
      total_cost_usd: totalCostUsd,
      total_input_tokens: totalInputTokens,
      total_cached_input_tokens: totalCachedInputTokens,
      total_output_tokens: totalOutputTokens,
      total_tokens: totalInputTokens + totalOutputTokens,
      api_calls: apiCalls,
      image_edits: this.imageEdits,
      image_edit_cost_usd: round6(this.imageEditCostUsd),
      models,
    };
  }
}
