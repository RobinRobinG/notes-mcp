import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

// ---------- Storage: one JSON file in your home folder ----------

const NOTES_FILE =
  process.env.NOTES_FILE ?? join(homedir(), ".notes-mcp", "notes.json");

const NoteSchema = z.object({
  id: z.string(),
  text: z.string(),
  createdAt: z.string(),
});
type Note = z.infer<typeof NoteSchema>;

async function loadNotes(): Promise<Note[]> {
  let raw: string;
  try {
    raw = await readFile(NOTES_FILE, "utf8");
  } catch (error) {
    // No file yet just means no notes yet. Any other problem is a real error.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return z.array(NoteSchema).parse(JSON.parse(raw));
}

async function saveNotes(notes: Note[]): Promise<void> {
  await mkdir(dirname(NOTES_FILE), { recursive: true });
  // Write to a temp file, then swap it in, so a crash can't leave half a file.
  const tempFile = `${NOTES_FILE}.${randomUUID()}.tmp`;
  await writeFile(tempFile, JSON.stringify(notes, null, 2), "utf8");
  await rename(tempFile, NOTES_FILE);
}

// Run saves one at a time, so two quick calls can't overwrite each other.
let lastSave: Promise<unknown> = Promise.resolve();

function addNote(text: string): Promise<Note> {
  const save = lastSave.then(async () => {
    const notes = await loadNotes();
    const note = { id: randomUUID(), text, createdAt: new Date().toISOString() };
    await saveNotes([...notes, note]);
    return note;
  });
  lastSave = save.catch(() => undefined);
  return save;
}

// ---------- Helpers ----------

function formatNotes(notes: Note[]): string {
  return notes
    .map((n) => `- [${new Date(n.createdAt).toLocaleString()}] ${n.text}`)
    .join("\n");
}

function reply(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

// ---------- The MCP server and its three tools ----------

function createServer(): McpServer {
  const server = new McpServer({ name: "notes", version: "1.0.0" });

  server.registerTool(
    "add_note",
    {
      description: "Save a short note. Use when the user asks to save or jot something down.",
      inputSchema: z.object({
        text: z.string().trim().min(1).max(5000).describe("The note to save"),
      }),
    },
    async ({ text }) => {
      const note = await addNote(text);
      return reply(`Saved: ${note.text}`);
    },
  );

  server.registerTool(
    "list_notes",
    {
      description: "Show the user's most recent notes, newest first.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(10).describe("How many notes to show"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      const notes = (await loadNotes()).reverse().slice(0, limit);
      return reply(notes.length ? formatNotes(notes) : "No notes yet.");
    },
  );

  server.registerTool(
    "search_notes",
    {
      description: "Find notes containing a word or phrase. Ignores upper and lower case.",
      inputSchema: z.object({
        query: z.string().trim().min(1).describe("The word or phrase to look for"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query }) => {
      const wanted = query.toLowerCase();
      const found = (await loadNotes())
        .reverse()
        .filter((n) => n.text.toLowerCase().includes(wanted));
      return reply(found.length ? formatNotes(found) : `No notes match "${query}".`);
    },
  );

  return server;
}

// ---------- Start ----------

serveStdio(createServer, {
  onerror: (error) => console.error("Notes server error:", error),
});

// Use console.error, never console.log: stdout is reserved for MCP messages.
console.error(`Notes server running. Notes file: ${NOTES_FILE}`);
