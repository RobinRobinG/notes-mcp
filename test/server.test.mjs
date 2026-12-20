// Starts the real server and talks to it the way an AI app would.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../build/index.js", import.meta.url));
let folder, notesFile, server;
let nextId = 1;
const waiting = new Map();

function send(message) {
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

function request(method, params) {
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    send({ id, method, params });
  });
}

async function callTool(name, args = {}) {
  const response = await request("tools/call", { name, arguments: args });
  return {
    failed: Boolean(response.error || response.result?.isError),
    text: response.result?.content?.[0]?.text ?? "",
  };
}

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "notes-mcp-"));
  notesFile = join(folder, "data", "notes.json");
  server = spawn(process.execPath, [serverPath], {
    env: { ...process.env, NOTES_FILE: notesFile },
    stdio: ["pipe", "pipe", "ignore"],
  });
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  send({ method: "notifications/initialized" });
});

after(async () => {
  server.kill();
  await rm(folder, { recursive: true, force: true });
});

test("offers exactly three tools", async () => {
  const { result } = await request("tools/list", {});
  assert.deepEqual(result.tools.map((t) => t.name).sort(), [
    "add_note",
    "list_notes",
    "search_notes",
  ]);
});

test("starts empty", async () => {
  assert.equal((await callTool("list_notes")).text, "No notes yet.");
});

test("rejects an empty note", async () => {
  assert.equal((await callTool("add_note", { text: "   " })).failed, true);
});

test("saves notes and lists the newest first", async () => {
  await callTool("add_note", { text: "Call the plumber" });
  await callTool("add_note", { text: "Buy milk" });
  const lines = (await callTool("list_notes")).text.split("\n");
  assert.match(lines[0], /Buy milk$/);
  assert.match(lines[1], /Call the plumber$/);
  assert.equal((await callTool("list_notes", { limit: 1 })).text.split("\n").length, 1);
});

test("search ignores case", async () => {
  assert.match((await callTool("search_notes", { query: "PLUMBER" })).text, /Call the plumber/);
  assert.match((await callTool("search_notes", { query: "zebra" })).text, /No notes match/);
});

test("keeps every note when many are saved at once", async () => {
  await Promise.all(
    Array.from({ length: 20 }, (_, i) => callTool("add_note", { text: `bulk ${i}` })),
  );
  const saved = JSON.parse(await readFile(notesFile, "utf8"));
  assert.equal(saved.filter((n) => n.text.startsWith("bulk")).length, 20);
});

test("never overwrites a damaged notes file", async () => {
  await writeFile(notesFile, "not json");
  assert.equal((await callTool("add_note", { text: "hello" })).failed, true);
  assert.equal(await readFile(notesFile, "utf8"), "not json");
});
