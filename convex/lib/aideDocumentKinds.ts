// The document kinds a staff agent (the in-app aide, the Slack bot, the MCP
// connector) may file through upload_scholar_document. A subset of
// scholarDocuments.kind: the front-office and report kinds stay with their own
// filing paths. One validator so the registration mutation and the MCP upload
// tickets (convex/mcpUploads.ts) can't drift apart.

import { v, type Infer } from "convex/values";

export const aideDocumentKindValidator = v.union(
  v.literal("assessment"),
  v.literal("iep"),
  v.literal("parent_email"),
  v.literal("observation"),
  v.literal("other"),
);

export type AideDocumentKind = Infer<typeof aideDocumentKindValidator>;
