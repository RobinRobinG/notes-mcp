import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";

// ---------- Storage: one JSON file in your home folder ----------

const NOTES_FILE = resolve(
  process.env.NOTES_FILE || join(homedir(), ".notes-mcp", "notes.json"),
);
const LOCK_FILE = `${NOTES_FILE}.lock`;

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
  try {
    // Some Windows editors add an invisible marker (BOM) at the start. Drop it.
    return z.array(NoteSchema).parse(JSON.parse(raw.replace(/^\uFEFF/, "")));
  } catch {
    throw new Error(
      `The notes file ${NOTES_FILE} is damaged, so nothing was changed. ` +
        "Open it and fix the JSON, or move it somewhere else to start fresh.",
    );
  }
}

async function saveNotes(notes: Note[]): Promise<void> {
  // Write to a temp file, then swap it in, so a crash can't leave half a file.
  const tempFile = `${NOTES_FILE}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempFile, JSON.stringify(notes, null, 2), { encoding: "utf8", mode: 0o600 });
    await rename(tempFile, NOTES_FILE);
  } catch (error) {
    await rm(tempFile, { force: true });
    throw error;
  }
}

// Only one save at a time, even across separate copies of this server
// (for example Claude Desktop and Claude Code both running it).
// Whoever creates the .lock file first may save; everyone else waits.
async function withLock<T>(work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(NOTES_FILE), { recursive: true, mode: 0o700 });
  const giveUpAt = Date.now() + 10_000;
  while (true) {
    try {
      const handle = await open(LOCK_FILE, "wx");
      await handle.close();
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // A lock older than 30 seconds was left by a crashed server. Clear it.
      const age = await stat(LOCK_FILE).then((s) => Date.now() - s.mtimeMs, () => 0);
      if (age > 30_000) await rm(LOCK_FILE, { force: true });
      else if (Date.now() > giveUpAt) throw new Error("The notes file is busy. Try again.");
      else await sleep(20 + Math.random() * 30);
    }
  }
  try {
    return await work();
  } finally {
    await rm(LOCK_FILE, { force: true });
  }
}

function addNote(text: string): Promise<Note> {
  return withLock(async () => {
    const notes = await loadNotes();
    const note = { id: randomUUID(), text, createdAt: new Date().toISOString() };
    await saveNotes([...notes, note]);
    return note;
  });
}

// ---------- Apple Notes (Mac only) ----------

// Tests can point this at a fake script. Normally it's the Mac's built-in tool.
const OSASCRIPT = process.env.NOTES_MCP_OSASCRIPT || "/usr/bin/osascript";

// The note text is passed in as a separate value (argv), never pasted into
// the script itself, so nothing in a note can change what the script does.
const APPLE_SCRIPT = `
on run argv
  tell application "Notes"
    if not (exists folder "Claude") then make new folder with properties {name:"Claude"}
    make new note at folder "Claude" with properties {body:(item 1 of argv)}
  end tell
end run`;

// Notes stores formatted (HTML) text, so turn plain text into safe HTML.
function toNotesHtml(text: string): string {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text
    .split(/\r?\n/)
    .map((line) => `<div>${line ? escape(line) : "<br>"}</div>`)
    .join("");
}

function addToAppleNotes(text: string): Promise<void> {
  return new Promise((done, fail) => {
    execFile(
      OSASCRIPT,
      ["-e", APPLE_SCRIPT, "--", toNotesHtml(text)],
      { timeout: 20_000 },
      (error, _stdout, stderr) => {
        if (!error) return done();
        if (/-1743|not authori[sz]ed/i.test(stderr)) {
          return fail(
            new Error(
              "Your Mac blocked access to the Notes app. Open System Settings → " +
                "Privacy & Security → Automation and allow Claude to control Notes.",
            ),
          );
        }
        fail(new Error(`Couldn't save to the Notes app: ${stderr.trim() || error.message}`));
      },
    );
  });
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

// ---------- The MCP server and its tools ----------

function createServer(): McpServer {
  const server = new McpServer({ name: "notes", version: "1.1.0" });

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

  server.registerTool(
    "add_to_apple_notes",
    {
      description:
        "Save a note in the Mac's Notes app, in a folder called Claude. It syncs to the " +
        "user's iPhone through iCloud. Use only when the user asks for the Notes app; " +
        "otherwise use add_note. The first line becomes the note's title.",
      inputSchema: z.object({
        text: z.string().trim().min(1).max(5000).describe("The note to save"),
      }),
    },
    async ({ text }) => {
      if (process.platform !== "darwin" && !process.env.NOTES_MCP_OSASCRIPT) {
        throw new Error("The Notes app tool only works on a Mac.");
      }
      await addToAppleNotes(text);
      return reply(`Saved to the Notes app, in the Claude folder: ${text.split("\n")[0]}`);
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
