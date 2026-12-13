// MCP one-time upload links (convex/mcpUploads.ts + the /mcp-upload/ HTTP
// action in convex/http.ts): who may mint one, and that spending it files the
// document exactly once, for the scholar and person it was minted for.

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../schema";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { makeWorld } from "./factories/world";

const modules = (
  import.meta as ImportMeta & {
    glob: (pattern: string) => Record<string, () => Promise<unknown>>;
  }
).glob("../**/*.ts");

type T = ReturnType<typeof convexTest>;

const PDF_BYTES = new TextEncoder().encode("%PDF-1.4 fictional test file");

async function setup() {
  const t = convexTest(schema, modules);
  const world = await makeWorld(t);
  const [home, other] = world.schools;
  return { t, world, home, other };
}

async function mint(
  t: T,
  callerUserId: Id<"users">,
  scholarId: Id<"users">,
) {
  return await t.mutation(internal.mcpUploads.mintDocumentUploadTicket, {
    callerUserId,
    scholarId,
    kind: "assessment",
    title: "Score report.pdf",
  });
}

async function upload(
  t: T,
  token: string,
  body: BodyInit = PDF_BYTES,
  contentType = "application/pdf",
) {
  const response = await t.fetch(`/mcp-upload/${token}`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });
  return {
    status: response.status,
    body: (await response.json()) as { ok: boolean; message?: string; error?: string },
  };
}

async function documentsFor(t: T, scholarId: Id<"users">) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("scholarDocuments")
      .filter((q) => q.eq(q.field("scholarId"), scholarId))
      .collect(),
  );
}

describe("MCP upload links", () => {
  test("a teacher's link files the document once, for the scholar it names", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    const ticket = await mint(t, home.teacher.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);

    const first = await upload(t, ticket.token);
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);
    expect(first.body.message).toContain(scholar.name);
    expect(first.body.message).toContain(`/teacher/scholars/${scholar.id}/documents`);

    const docs = await documentsFor(t, scholar.id);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      kind: "assessment",
      title: "Score report.pdf",
      uploadedBy: home.teacher.id,
      fileMimeType: "application/pdf",
      fileSizeBytes: PDF_BYTES.byteLength,
      processingStatus: "pending",
    });
    const storedSize = await t.run(
      async (ctx) => (await ctx.storage.get(docs[0].fileStorageId!))?.size ?? null,
    );
    expect(storedSize).toBe(PDF_BYTES.byteLength);

    // Single use: the same link can't file a second copy.
    const second = await upload(t, ticket.token);
    expect(second.status).toBe(410);
    expect(await documentsFor(t, scholar.id)).toHaveLength(1);
  });

  test("an unknown or expired link files nothing", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    expect((await upload(t, "not-a-real-token")).status).toBe(404);

    const ticket = await mint(t, home.teacher.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);
    await t.run(async (ctx) => {
      const row = await ctx.db.query("mcpUploadTickets").first();
      await ctx.db.patch(row!._id, { expiresAt: Date.now() - 1 });
    });
    expect((await upload(t, ticket.token)).status).toBe(410);
    expect(await documentsFor(t, scholar.id)).toHaveLength(0);
  });

  test("a file type processing can't read is refused, and the link stays usable", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    const ticket = await mint(t, home.teacher.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);

    const wrong = await upload(t, ticket.token, PDF_BYTES, "application/msword");
    expect(wrong.status).toBe(415);
    expect(await documentsFor(t, scholar.id)).toHaveLength(0);

    expect((await upload(t, ticket.token)).status).toBe(200);
    expect(await documentsFor(t, scholar.id)).toHaveLength(1);
  });

  test("an empty upload (curl couldn't read the path) files nothing and leaves the link usable", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    const ticket = await mint(t, home.teacher.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);
    const empty = await upload(t, ticket.token, new Uint8Array(0));
    expect(empty.status).toBe(400);
    expect(empty.body.error).toMatch(/file path/);
    expect(await documentsFor(t, scholar.id)).toHaveLength(0);

    expect((await upload(t, ticket.token)).status).toBe(200);
    expect(await documentsFor(t, scholar.id)).toHaveLength(1);
  });

  test("a shared service account can't mint a link, even with a teacher role", async () => {
    const { t, home } = await setup();
    await t.run(async (ctx) => ctx.db.patch(home.teacher.id, { isSystem: true }));
    const result = await mint(t, home.teacher.id, home.scholars[0].id);
    expect(result.ok).toBe(false);
  });

  test("a teacher can't mint a link for another school's scholar", async () => {
    const { t, home, other } = await setup();
    const result = await mint(t, home.teacher.id, other.scholars[0].id);
    expect(result.ok).toBe(false);
    const tickets = await t.run(async (ctx) => ctx.db.query("mcpUploadTickets").collect());
    expect(tickets).toHaveLength(0);
  });

  test("operations staff and read-only accounts can't mint a link", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    expect((await mint(t, home.ops.id, scholar.id)).ok).toBe(false);

    await t.run(async (ctx) => ctx.db.patch(home.teacher.id, { readOnly: true }));
    expect((await mint(t, home.teacher.id, scholar.id)).ok).toBe(false);
  });

  test("a platform admin can file for any school's scholar", async () => {
    const { t, world, other } = await setup();
    const scholar = other.scholars[0];
    const ticket = await mint(t, world.platformAdmin!.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);
    expect((await upload(t, ticket.token)).status).toBe(200);
    expect(await documentsFor(t, scholar.id)).toHaveLength(1);
  });

  test("access is checked again when the link is spent", async () => {
    const { t, home } = await setup();
    const scholar = home.scholars[0];
    const ticket = await mint(t, home.teacher.id, scholar.id);
    if (!ticket.ok) throw new Error(ticket.message);

    // The teacher stops being a teacher between asking and uploading.
    await t.run(async (ctx) => ctx.db.patch(home.teacher.id, { role: "parent" }));
    expect((await upload(t, ticket.token)).status).toBe(403);
    expect(await documentsFor(t, scholar.id)).toHaveLength(0);
    // The refused upload's bytes don't linger in storage.
    const stored = await t.run(async (ctx) =>
      (await ctx.db.system.query("_storage").collect()).length,
    );
    expect(stored).toBe(0);
  });
});
