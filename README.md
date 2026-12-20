# notes-mcp

A small MCP server, written in TypeScript, that lets Claude save and search notes on your computer.

## Tools

| Tool | What it does |
| --- | --- |
| `add_note` | Saves a note with the date and time |
| `list_notes` | Shows your recent notes, newest first |
| `search_notes` | Finds notes containing a word or phrase |

There is no delete tool, so Claude can't erase a note by mistake.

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

Quit Claude Desktop completely and open it again. Then try: "Save a note: call the plumber."

## Where notes are kept

Notes are saved in `.notes-mcp/notes.json` in your home folder. To use another file, set the `NOTES_FILE` environment variable.

The file stays on your computer, but notes that Claude saves or reads become part of your chat. Don't store passwords in them.

## Change the code

All the code is in `src/index.ts`. After a change, run `npm test`, then restart Claude Desktop.
