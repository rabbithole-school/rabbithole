// One-time upload links for files sent over the MCP connector.
//
// A connector client (Claude Tag in Slack, a Claude Code session) often holds
// the file a teacher wants filed, such as an assessment PDF a family sent, but
// MCP can't carry file bytes in a tool call: written out as base64 tool
// arguments, a 200 KB PDF would take on the order of 100k tokens. So over MCP,
// upload_scholar_document mints a ticket here and hands back a curl command,
// and the client POSTs the bytes to rabbithole.school/api/mcp/upload/<token>.
// next.config.js rewrites that path to the /mcp-upload/ HTTP action in
// convex/http.ts, which spends the ticket and files the document through the
// same registration the in-app and Slack uploads use.
//
// The ticket is the only authority at the upload endpoint. It records who
// asked, which scholar and what kind of document, and the same checks run when
// it is minted and again when it is spent. The endpoint ignores the
// Authorization header on purpose: Claude Tag's network gate adds the
// channel's Staff credential to every request under /api/mcp, and that shared
// identity must never be what files a sensitive document.

import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { registerAideDocument } from "./scholarDocuments";
import { ROLES, isTeacherRole } from "./lib/roles";
import { canUserReadScholarWork } from "./lib/access";
import { READ_ONLY_ACCOUNT_ERROR } from "./lib/auth";
import { randomToken, sha256Hex } from "./lib/oauthCrypto";
import {
  aideDocumentKindValidator,
  type AideDocumentKind,
} from "./lib/aideDocumentKinds";
import { MCP_UPLOAD_TICKET_TTL_MS } from "./lib/mcpUploadLinks";

/** Why this caller may not file a document for this scholar, or null. */
async function uploadRefusal(
  ctx: MutationCtx,
  callerUserId: Id<"users">,
  scholarId: Id<"users">,
): Promise<string | null> {
  const caller = await ctx.db.get(callerUserId);
  if (!caller || !isTeacherRole(caller.role)) {
    return "Only a teacher or admin can file a scholar document.";
  }
  if (caller.readOnly === true) return READ_ONLY_ACCOUNT_ERROR;
  // A service account is one identity for a whole Claude Tag channel. The
  // connector never offers it this tool (its surface is "channel"); this
  // keeps a sensitive document from ever being filed under a shared name.
  if (caller.isSystem === true) {
    return "A shared service account can't file scholar documents. Ask from your own account.";
  }
  const scholar = await ctx.db.get(scholarId);
  if (!scholar || scholar.role !== ROLES.SCHOLAR) return "Scholar not found.";
  // The learning-record boundary: teachers and admins at the scholar's
  // school, and platform admins. Operations staff never reach it.
  if (!(await canUserReadScholarWork(ctx, caller, scholarId))) {
    return "That scholar isn't at your school.";
  }
  return null;
}

export const mintDocumentUploadTicket = internalMutation({
  args: {
    callerUserId: v.id("users"),
    scholarId: v.id("users"),
    kind: aideDocumentKindValidator,
    title: v.string(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | { ok: true; token: string; expiresAt: number }
    | { ok: false; message: string }
  > => {
    const refusal = await uploadRefusal(ctx, args.callerUserId, args.scholarId);
    if (refusal) return { ok: false, message: refusal };
    const token = randomToken(32);
    const expiresAt = Date.now() + MCP_UPLOAD_TICKET_TTL_MS;
    await ctx.db.insert("mcpUploadTickets", {
      tokenHash: await sha256Hex(token),
      callerUserId: args.callerUserId,
      scholarId: args.scholarId,
      kind: args.kind,
      title: args.title.trim() || "Untitled document",
      expiresAt,
    });
    return { ok: true, token, expiresAt };
  },
});

/**
 * Whether a token names a live ticket, without spending it: the upload
 * endpoint asks this before it reads or stores anything, so a stranger's
 * random token never costs a storage write. `now` comes from the caller
 * because a query must not read the clock.
 */
export const peekDocumentUploadTicket = internalQuery({
  args: { tokenHash: v.string(), now: v.number() },
  handler: async (
    ctx,
    { tokenHash, now },
  ): Promise<{ ok: true } | { ok: false; status: 404 | 410; message: string }> => {
    const ticket = await ticketByHash(ctx, tokenHash);
    return ticket ? ticketState(ticket, now) : NOT_FOUND;
  },
});

/**
 * Spend a ticket and file its document in one transaction: refuse an
 * unknown, used or expired ticket, re-check that the person who asked may
 * still file for this scholar, register the stored file, and only then mark
 * the ticket used. Anything that refuses leaves the ticket unspent; the
 * caller deletes the stored file.
 */
export const fileDocumentUpload = internalMutation({
  args: {
    tokenHash: v.string(),
    storageId: v.id("_storage"),
    fileMimeType: v.string(),
    fileSizeBytes: v.number(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<
    | {
        ok: true;
        scholarId: Id<"users">;
        scholarName: string;
        kind: AideDocumentKind;
        title: string;
      }
    | { ok: false; status: 403 | 404 | 410; message: string }
  > => {
    const ticket = await ticketByHash(ctx, args.tokenHash);
    if (!ticket) return NOT_FOUND;
    const state = ticketState(ticket, Date.now());
    if (!state.ok) return state;
    const refusal = await uploadRefusal(ctx, ticket.callerUserId, ticket.scholarId);
    if (refusal) return { ok: false, status: 403, message: refusal };

    const registered = await registerAideDocument(ctx, {
      callerUserId: ticket.callerUserId,
      scholarId: ticket.scholarId,
      storageId: args.storageId,
      kind: ticket.kind,
      title: ticket.title,
      fileMimeType: args.fileMimeType,
      fileSizeBytes: args.fileSizeBytes,
    });
    if (!registered.ok) return { ok: false, status: 403, message: registered.message };

    await ctx.db.patch(ticket._id, { usedAt: Date.now() });
    const scholar = await ctx.db.get(ticket.scholarId);
    return {
      ok: true,
      scholarId: ticket.scholarId,
      scholarName: scholar?.name ?? "the scholar",
      kind: ticket.kind,
      title: ticket.title,
    };
  },
});

const NOT_FOUND = {
  ok: false as const,
  status: 404 as const,
  message: "This upload link isn't valid.",
};

async function ticketByHash(ctx: QueryCtx, tokenHash: string) {
  return await ctx.db
    .query("mcpUploadTickets")
    .withIndex("by_hash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
}

function ticketState(
  ticket: Doc<"mcpUploadTickets">,
  now: number,
): { ok: true } | { ok: false; status: 410; message: string } {
  if (ticket.usedAt !== undefined) {
    return {
      ok: false,
      status: 410,
      message: "This upload link was already used. Ask for a new one.",
    };
  }
  if (ticket.expiresAt <= now) {
    return {
      ok: false,
      status: 410,
      message: "This upload link has expired. Ask for a new one.",
    };
  }
  return { ok: true };
}
