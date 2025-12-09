import { ConvexError, v } from "convex/values";
import { api } from "./_generated/api";
import { mutation, query } from "./_generated/server";

/**
 * Creates or retrieves a user record in Convex based on Clerk user ID
 * @param userId - The Clerk user ID
 * @param name - User's display name
 * @param email - User's email address
 * @param avatar - User's avatar URL
 * @return The user ID
 */
export const createUserIfNotExists = mutation({
  args: {
    userId: v.string(),
    name: v.string(),
    email: v.string(),
    avatar: v.string(),
  },
  handler: async (ctx, args) => {
    // Check if user already exists
    const existingUser = await ctx.db
      .query("users")
      .filter((q) => q.eq(q.field("userId"), args.userId))
      .first();

    if (existingUser) {
      return existingUser._id;
    }

    // Create new user
    const userId = await ctx.db.insert("users", {
      userId: args.userId,
      name: args.name,
      email: args.email,
      avatar: args.avatar,
      role: "user",
    });

    return userId;
  },
});

/**
 * Retrieves all documents owned by a specific user
 * @param userId - The Clerk user ID (optional)
 * @return Array of documents owned by the user, or empty array if no userId
 */
export const getDocuments = query({
  args: {
    userId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!args.userId) {
      return [];
    }

    const user = await ctx.db
      .query("users")
      .filter((q) => q.eq(q.field("userId"), args.userId))
      .first();

    if (!user) {
      return [];
    }

    const documents = await ctx.db
      .query("documents")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .collect();

    return documents;
  },
});

/**
 * Retrieves a single document by its ID
 * @param documentId - The ID of the document to retrieve
 * @return The document object
 * @throws ConvexError if document is not found
 */
export const getDocument = query({
  args: {
    documentId: v.id("documents"),
  },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.documentId);
    if (!document) {
      throw new ConvexError("Document not found");
    }
    return document;
  },
});

/**
 * Creates a new document record before file upload
 * @param title - The title of the document
 * @param userId - The Clerk user ID
 * @param userName - The user's display name
 * @param userEmail - The user's email address
 * @param userAvatar - The user's avatar URL
 * @param fileType - The MIME type of the file
 * @param fileSize - The size of the file in bytes
 * @return The ID of the created document
 */
export const createDocument: any = mutation({
  args: {
    title: v.string(),
    userId: v.string(),
    userName: v.string(),
    userEmail: v.string(),
    userAvatar: v.string(),
    fileType: v.string(),
    fileSize: v.number(),
  },
  handler: async (ctx, args) => {
    // Ensure user exists in Convex database
    const userId = await ctx.runMutation(api.documents.createUserIfNotExists, {
      userId: args.userId,
      name: args.userName,
      email: args.userEmail,
      avatar: args.userAvatar,
    });

    // Get the user object
    const user = await ctx.db.get(userId);
    if (!user) {
      throw new ConvexError("Failed to create or retrieve user");
    }

    const documentId = await ctx.db.insert("documents", {
      title: args.title,
      content: "",
      ownerId: user._id,
      fileType: args.fileType,
      fileSize: args.fileSize,
      fileUrl: "",
      status: "processing",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    return documentId;
  },
});

/**
 * Generates a URL for uploading a file associated with a document
 * @param documentId - The ID of the document to generate upload URL for
 * @return Object containing the upload URL
 * @throws ConvexError if document is not found
 */
export const generateUploadUrl = mutation({
  args: {
    documentId: v.id("documents"),
  },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.documentId);
    if (!document) {
      throw new ConvexError("Document not found");
    }

    const uploadUrl = await ctx.storage.generateUploadUrl();

    return { uploadUrl };
  },
});

/**
 * Updates a document with the file URL after upload and triggers processing
 * @param documentId - The ID of the document to update
 * @param storageId - The storage ID of the uploaded file
 * @return The document ID
 * @throws ConvexError if document is not found or file URL cannot be retrieved
 */
export const updateDocumentWithFileUrl = mutation({
  args: {
    documentId: v.id("documents"),
    storageId: v.string(),
  },
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.documentId);
    if (!doc) {
      throw new ConvexError("Document not found");
    }

    const fileUrl = await ctx.storage.getUrl(args.storageId);
    if (!fileUrl) {
      throw new ConvexError("Failed to retrieve file URL");
    }

    await ctx.db.patch(args.documentId, {
      fileUrl,
      status: "processing",
      updatedAt: Date.now(),
    });

    console.log(
      `[UpdateDocument] Starting document processing for ${args.documentId}`
    );
    
    // Schedule processing asynchronously to avoid handler timeout
    // Using runAfter with a small delay to ensure mutation completes first
    await ctx.scheduler.runAfter(
      100, // 100ms delay to ensure mutation is committed
      api.actions.processDocument.processDocument,
      {
        documentId: args.documentId,
      }
    );

    return args.documentId;
  },
});

/**
 * Deletes a document and optionally its associated file from storage
 * @param documentId - The ID of the document to delete
 * @return Success confirmation object
 * @throws ConvexError if document is not found
 */
export const deleteDocument = mutation({
  args: {
    documentId: v.id("documents"),
  },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.documentId);
    if (!document) {
      throw new ConvexError("Document not found");
    }

    // Attempt to delete the file from storage if fileUrl exists
    if (document.fileUrl) {
      try {
        // Extract storageId from fileUrl (Convex storage URLs are of the form /api/storage/FILE_ID)
        const match = document.fileUrl.match(/\/api\/storage\/(.+)$/);
        if (match && match[1]) {
          const storageId = match[1];
          await ctx.storage.delete(storageId);
        }
      } catch (err) {
        // Log but do not block document deletion
        console.error("Failed to delete file from storage:", err);
      }
    }

    await ctx.db.delete(args.documentId);

    return { success: true };
  },
});

/**
 * Updates specific fields of a document
 * @param documentId - The ID of the document to update
 * @param status - Optional new status for the document
 * @param vectorEmbedding - Optional vector embedding array
 * @param content - Optional new content for the document
 * @param updatedAt - Optional timestamp for the update
 * @return Success confirmation object
 * @throws ConvexError if document is not found
 */
export const updateDocument = mutation({
  args: {
    documentId: v.id("documents"),
    status: v.optional(
      v.union(
        v.literal("processing"),
        v.literal("completed"),
        v.literal("failed")
      )
    ),
    vectorEmbedding: v.optional(v.array(v.number())),
    content: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const document = await ctx.db.get(args.documentId);
    if (!document) {
      throw new ConvexError("Document not found");
    }

    const updateData: any = {};
    if (args.status) updateData.status = args.status;
    if (args.vectorEmbedding) updateData.vectorEmbedding = args.vectorEmbedding;
    if (args.updatedAt) updateData.updatedAt = args.updatedAt;
    if (args.content) updateData.content = args.content;

    await ctx.db.patch(args.documentId, updateData);
    return { success: true };
  },
});
