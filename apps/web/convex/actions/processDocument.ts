"use node";

import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import axios from "axios";
import { ConvexError, v } from "convex/values";
import fs from "fs/promises";
import { TextLoader } from "langchain/document_loaders/fs/text";
import { RecursiveCharacterTextSplitter } from "langchain/text_splitter";
import os from "os";
import path from "path";
import { api } from "../_generated/api";
import { action } from "../_generated/server";

/**
 * Validates and retrieves the Google API key from environment variables
 * Checks both GOOGLE_API_KEY and GOOGLE_GENERATIVE_AI_API_KEY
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

  // Validate API key format (should start with AIza and be a reasonable length)
  if (!apiKey.startsWith("AIza") || apiKey.length < 35) {
    throw new Error(
      "Invalid Google API key format. Please check your API key configuration."
    );
  }

  return apiKey;
}

/**
 * Implements exponential backoff retry logic for API calls
 * @param fn - The async function to retry
 * @param maxRetries - Maximum number of retry attempts
 * @param baseDelay - Base delay in milliseconds
 * @return The result of the function call
 */
async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelay: number = 1000
): Promise<T> {
  let lastError: Error | undefined;
  
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      lastError = error;
      
      // Don't retry on non-retryable errors
      if (error.status && ![429, 500, 502, 503, 504].includes(Number(error.status))) {
        throw error;
      }
      
      if (attempt < maxRetries - 1) {
        const delay = baseDelay * Math.pow(2, attempt) + Math.random() * 1000;
        console.log(`Retry attempt ${attempt + 1}/${maxRetries} after ${delay.toFixed(0)}ms`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  }
  
  throw lastError || new Error("Max retries exceeded");
}

/**
 * Processes an uploaded document by extracting text content and generating vector embeddings
 * Handles PDF and text files, splits content into chunks, and stores embeddings for semantic search
 * Updates document status throughout the processing pipeline
 *
 * @param documentId - The ID of the document to process
 * @return Success confirmation object
 * @throws ConvexError if document is not found, has no file URL, or processing fails
 */
export const processDocument = action({
  args: { documentId: v.id("documents") },
  handler: async (ctx, { documentId }) => {
    const doc = await ctx.runQuery(api.documents.getDocument, { documentId });
    if (!doc) throw new ConvexError("Document not found");
    if (doc.status !== "processing") return;
    if (!doc.fileUrl) {
      await ctx.runMutation(api.documents.updateDocument, {
        documentId,
        status: "failed",
        updatedAt: Date.now(),
      });
      throw new ConvexError("No file URL available");
    }

    let tmpPath = "";
    try {
      // Download file
      const resp = await axios.get<ArrayBuffer>(doc.fileUrl, {
        responseType: "arraybuffer",
      });
      const buffer = Buffer.from(resp.data);
      const ext = doc.fileType.split("/")[1] || "bin";
      tmpPath = path.join(os.tmpdir(), `${documentId.toString()}.${ext}`);
      await fs.writeFile(tmpPath, buffer);

      // Load document
      let documents;
      if (doc.fileType === "application/pdf") {
        documents = await new PDFLoader(tmpPath).load();
      } else if (doc.fileType.startsWith("text/")) {
        documents = await new TextLoader(tmpPath).load();
      } else {
        throw new ConvexError(`Unsupported file type: ${doc.fileType}`);
      }

      // Split into chunks
      const splitter = new RecursiveCharacterTextSplitter({
        chunkSize: 6000,
        chunkOverlap: 200,
      });
      const chunks = await splitter.splitDocuments(documents);
      const fullContent = chunks.map((chunk) => chunk.pageContent).join("\n\n");

      await ctx.runMutation(api.documents.updateDocument, {
        documentId,
        content: fullContent,
        updatedAt: Date.now(),
      });

      // Embeddings
      const embeddingsClient = new GoogleGenerativeAIEmbeddings({
        apiKey: process.env.GOOGLE_API_KEY,
        model: "models/embedding-001",
      });
      const maxChunks = 10;
      const texts = chunks.slice(0, maxChunks).map((c) => c.pageContent);
      const vectors = await embeddingsClient.embedDocuments(texts);

      // Run Gemini legal check synchronously
      const checkResult = await ctx.runAction(
        api.actions.checkLegalDocument.checkLegalDocument,
        { documentId }
      );
      if (checkResult && checkResult.deleted) {
        // Document was deleted for not being legal, do not set status to completed
        return { success: false, deleted: true };
      }

      await ctx.runMutation(api.documents.updateDocument, {
        documentId,
        vectorEmbedding: vectors.flat(),
        status: "completed",
        updatedAt: Date.now(),
      });
    } catch (err) {
      await ctx.runMutation(api.documents.updateDocument, {
        documentId,
        status: "failed",
        updatedAt: Date.now(),
      });
      throw err;
    } finally {
      if (tmpPath) {
        try {
          await fs.unlink(tmpPath);
        } catch {}
      }
    }
    return { success: true };
  },
});
