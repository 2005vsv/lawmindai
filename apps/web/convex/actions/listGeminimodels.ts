"use node";
import { action } from "../_generated/server";
import fetch from "node-fetch";

export const listGeminiModels = action({
  args: {},
  handler: async () => {
    const key = process.env.GOOGLE_API_KEY;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1/models?key=${key}`
    );

    const data = await res.json();

    console.log("=== GEMINI MODELS ===");
    console.log(JSON.stringify(data, null, 2));

    return data;
  },
});
