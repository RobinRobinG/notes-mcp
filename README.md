# notes-mcp

A small MCP server, written in TypeScript, that lets Claude save and search notes on your computer.

## Tools

| Tool | What it does |
| --- | --- |
| `add_note` | Saves a note with the date and time |
| `list_notes` | Shows your recent notes, newest first |
| `search_notes` | Finds notes containing a word or phrase |
| `add_to_apple_notes` | Saves a note in the Mac's Notes app, in a folder called Claude (Mac only) |

There is no delete tool, so Claude can't erase a note by mistake.

## The Notes app (Mac only)

Ask Claude to "save this in my Notes app" and it uses `add_to_apple_notes`. The note goes into a **Claude** folder in the Notes app, which is created the first time. Notes there sync to your iPhone through iCloud.

The first time, your Mac asks whether Claude may control Notes. Choose **Allow**. If you said no by mistake, turn it back on in System Settings → Privacy & Security → Automation.

Claude can only add notes to the Notes app. It can't read or delete them there.

## Set up

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
git clone https://github.com/RobinRobinG/notes-mcp.git
cd notes-mcp
npm install
npm run build
```

## Connect to Claude Desktop

Open `claude_desktop_config.json`:

- **Mac:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%AppData%\Claude\claude_desktop_config.json`

Add this, using the full path to your copy. If the file already has other settings, keep them and add only the `notes` part.

```json
{
  "mcpServers": {
    "notes": {
      "command": "node",
      "args": ["/full/path/to/notes-mcp/build/index.js"]
    }
  }
}
```

On Windows, write the path with double backslashes, such as `C:\\code\\notes-mcp\\build\\index.js`.

If Claude Desktop can't start the server, run `which node` in Terminal and put the path it prints in place of `"node"`.

Quit Claude Desktop completely and open it again. Then try: "Save a note: call the plumber."

## Where notes are kept

Notes are saved in `.notes-mcp/notes.json` in your home folder. To use another file, set the `NOTES_FILE` environment variable.

Only your user account can read the file. If you hand-edit it and break the format, the tools stop and tell you which file to fix, without changing it.

The file stays on your computer, but notes that Claude saves or reads become part of your chat. Don't store passwords in them.

## Change the code

All the code is in `src/index.ts`. After a change, run `npm test`, then restart Claude Desktop.
