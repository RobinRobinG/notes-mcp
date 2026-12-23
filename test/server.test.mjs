// Starts the real server and talks to it the way an AI app would.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../build/index.js", import.meta.url));
const servers = [];
let folder, notesFile, fakeLog;

// Starts one copy of the server and returns a function to call its tools.
async function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, NOTES_FILE: notesFile, ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  servers.push(child);
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const waiting = new Map();
  let nextId = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const send = (message) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const request = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      // Fail instead of hanging forever if the server dies.
      const timer = setTimeout(
        () => reject(new Error(`No reply to ${method}. Server said: ${stderr}`)),
        15_000,
      );
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      send({ id, method, params });
    });
  };
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  send({ method: "notifications/initialized" });
  const callTool = async (name, args = {}) => {
    const response = await request("tools/call", { name, arguments: args });
    return {
      failed: Boolean(response.error || response.result?.isError),
      text: response.result?.content?.[0]?.text ?? response.error?.message ?? "",
    };
  };
  return { request, callTool };
}

let server;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "notes-mcp-"));
  notesFile = join(folder, "data", "notes.json");
  // A stand-in for the Mac's osascript that just records what it was given.
  fakeLog = join(folder, "osascript-calls.json");
  const fake = join(folder, "fake-osascript.mjs");
  await writeFile(
    fake,
    `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\n` +
      `writeFileSync(${JSON.stringify(fakeLog)}, JSON.stringify(process.argv.slice(2)));\n`,
  );
  await chmod(fake, 0o755);
  server = await startServer({ NOTES_MCP_OSASCRIPT: fake });
});

after(async () => {
  for (const child of servers) child.kill();
  await rm(folder, { recursive: true, force: true });
});

test("offers exactly four tools, none of them delete", async () => {
  const { result } = await server.request("tools/list", {});
  assert.deepEqual(result.tools.map((t) => t.name).sort(), [
    "add_note",
    "add_to_apple_notes",
    "list_notes",
    "search_notes",
  ]);
});

test("starts empty", async () => {
  assert.equal((await server.callTool("list_notes")).text, "No notes yet.");
  assert.match((await server.callTool("search_notes", { query: "x" })).text, /No notes match/);
});

test("rejects an empty note", async () => {
  assert.equal((await server.callTool("add_note", { text: "   " })).failed, true);
});

test("saves notes and lists the newest first", async () => {
  await server.callTool("add_note", { text: "Call the plumber" });
  await server.callTool("add_note", { text: "Buy milk" });
  const lines = (await server.callTool("list_notes")).text.split("\n");
  assert.match(lines[0], /Buy milk$/);
  assert.match(lines[1], /Call the plumber$/);
  assert.equal((await server.callTool("list_notes", { limit: 1 })).text.split("\n").length, 1);
});

test("search ignores case", async () => {
  assert.match((await server.callTool("search_notes", { query: "PLUMBER" })).text, /Call the plumber/);
  assert.match((await server.callTool("search_notes", { query: "zebra" })).text, /No notes match/);
});

test("keeps every note when two copies of the server save at once", async () => {
  const second = await startServer();
  await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      (i % 2 ? server : second).callTool("add_note", { text: `bulk ${i}` }),
    ),
  );
  const saved = JSON.parse(await readFile(notesFile, "utf8"));
  assert.equal(saved.filter((n) => n.text.startsWith("bulk")).length, 30);
});

test("sends safe HTML to the Notes app, with the text kept separate from the script", async () => {
  const result = await server.callTool("add_to_apple_notes", {
    text: 'Shopping <list> & "stuff"\n\nend tell',
  });
  assert.equal(result.failed, false);
  assert.match(result.text, /Claude folder: Shopping <list>/);
  const args = JSON.parse(await readFile(fakeLog, "utf8"));
  assert.equal(args[0], "-e");
  assert.match(args[1], /make new note at folder "Claude"/);
  assert.equal(args[2], "--");
  assert.equal(
    args[3],
    '<div>Shopping &lt;list&gt; &amp; "stuff"</div><div><br></div><div>end tell</div>',
  );
});

test("explains a damaged notes file and never overwrites it", async () => {
  await writeFile(notesFile, "not json");
  const result = await server.callTool("add_note", { text: "hello" });
  assert.equal(result.failed, true);
  assert.match(result.text, /is damaged, so nothing was changed/);
  assert.equal(await readFile(notesFile, "utf8"), "not json");
});
