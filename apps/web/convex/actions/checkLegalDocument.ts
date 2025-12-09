"use node";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { ConvexError, v } from "convex/values";
import { api } from "../_generated/api";
import { action } from "../_generated/server";

/**
 * Validates and retrieves the Google API key from environment variables
 * @throws Error if no valid API key is found
 * @return The validated API key
 */
function getValidatedApiKey(): string {
  const apiKey = process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;

  if (!apiKey) {
    throw new Error(
      "Google API key not found. Please set GOOGLE_API_KEY or GOOGLE_GENERATIVE_AI_API_KEY in your environment variables."
    );
  }

  if (!apiKey.startsWith("AIza") || apiKey.length < 35) {
    throw new Error("Invalid Google API key format.");
  }

  return apiKey;
}

/**
 * Implements retry logic with exponential backoff for API calls
 */
async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 2,
  baseDelay: number = 1000
): Promise<T> {
  let lastError: Error | undefined;
  
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      
      if (error.status && ![429, 500, 502, 503, 504].includes(Number(error.status))) {
        throw error;
      }
      
      if (attempt < maxRetries - 1) {
        const delay = baseDelay * Math.pow(2, attempt) + Math.random() * 500;
        console.log(`[checkLegalDocument] Retry attempt ${attempt + 1}/${maxRetries} after ${delay.toFixed(0)}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  throw lastError || new Error("Max retries exceeded");
}

/**
 * Checks if a document is a legal document using Gemini and updates the document record.
 * Implements robust error handling and retry logic for API failures.
 * @param documentId - The ID of the document to check
 */
export const checkLegalDocument = action({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const doc = await ctx.runQuery(api.documents.getDocument, { documentId });
    if (!doc || !doc.content)
      throw new ConvexError("Document not found or has no content");

    try {
      // Validate API key
      const apiKey = getValidatedApiKey();
      
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: "gemini-1.5-flash",
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 100,
        }
      });
      
      const prompt = `Is the following document a legal document? Answer 'yes' or 'no'.\n\n${doc.content.slice(0, 20000)}`;
      
      // Use retry logic for API call
      const result = await retryWithBackoff(async () => {
        return await model.generateContent(prompt);
      });
      
      const response = await result.response;
      const geminiText = await response.text();
      
      console.log(`[checkLegalDocument] Gemini response for ${documentId}: ${geminiText.substring(0, 50)}`);
      
      if (/no/i.test(geminiText)) {
        // Delete the document if not legal
        console.log(`[checkLegalDocument] Document ${documentId} is not legal, deleting...`);
        await ctx.runMutation(api.documents.deleteDocument, { documentId });
        return { deleted: true };
      }
      
      // Do nothing if legal or unknown
      return { deleted: false };
    } catch (err: any) {
      // Do not delete on error, just log
      console.error(`[checkLegalDocument] Error checking document ${documentId}:`, {
        message: err.message,
        status: err.status,
        code: err.code
      });
      
      return {
        deleted: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
});
