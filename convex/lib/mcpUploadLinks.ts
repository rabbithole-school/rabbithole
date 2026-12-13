// Shared constants for the MCP connector's one-time upload links
// (convex/mcpUploads.ts mints and spends them; convex/http.ts serves the
// upload; lib/scholarWriteTools.ts hands the link to the client).

/** How long a minted link works. Long enough to run one shell command. */
export const MCP_UPLOAD_TICKET_TTL_MS = 10 * 60 * 1000;

/** Convex's documented HTTP action request cap. The Vercel rewrite in front
 *  is not held to the 4.5 MB Functions cap (a 6 MB POST reached Convex
 *  through it, 2026-11-24), so this is the real ceiling. */
export const MCP_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** The public path a client POSTs to. It sits under /api/mcp because Claude
 *  Tag's network gate lets a session reach rabbithole.school only below that
 *  prefix (probed 2026-11-24). next.config.js rewrites it to the route below;
 *  keep the two in step. */
export const MCP_UPLOAD_PUBLIC_PATH = "/api/mcp/upload/";

/** The Convex HTTP action path behind the rewrite. */
export const MCP_UPLOAD_ROUTE_PREFIX = "/mcp-upload/";

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * The Content-Type to send a file with, from its name, or null when document
 * processing can't read that kind of file. The set matches INGESTIBLE_MIMES
 * (lib/ingestMimes.ts), which the upload endpoint enforces.
 */
export function mimeTypeForFileName(fileName: string): string | null {
  const ext = fileName.trim().toLowerCase().split(".").pop() ?? "";
  return MIME_BY_EXTENSION[ext] ?? null;
}
