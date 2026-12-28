# Read-only assistant pilot

Run the adapter from a trusted local checkout with Node 24. It uses
MCP over stdio. See the [transport specification][stdio].
No account, desktop service, external model or network connection is
needed for the bundled Japanese dictionary. English definitions come
from the app's JMdict pack. Text analysis finds the longest matching
entries and may miss inflections.

## Configure a client

Replace the example path with the absolute path in your checkout.
Start with dictionary access only. Use one paired client at a time.

For [Codex](https://developers.openai.com/codex/mcp/) run

```powershell
codex mcp add soak -- node C:/path/to/savi/scripts/savi-mcp.mjs
```

For [Claude Desktop](https://modelcontextprotocol.io/quickstart/user)
merge the following entry into the local MCP server settings and restart
the client.

```json
{
  "mcpServers": {
    "soak": {
      "command": "node",
      "args": ["C:/path/to/savi/scripts/savi-mcp.mjs"]
    }
  }
}
```

Ask for a dictionary lookup of 猫. Confirm that a library search is denied
before pairing. Clients must support the 2025-06-18 protocol revision.

## Optional private reads

Only use this with an assistant you trust. Running the adapter locally
does not make the assistant local. Its provider may receive and retain
queries, excerpts and citations. Check its model and retention settings
before sharing. Revocation stops future reads. It cannot recall material
already delivered to a client.

1. Open Privacy and sync in Soak desktop. Select only the categories
   needed for this session and choose **Create connection code**.
2. Give the local adapter process the code in its `SAVI_MCP_PAIR`
   environment variable using the client's private environment settings.
   Keep this value out of chats, source control, logs and shared settings.
   Restart the adapter, choose **Connect**, and keep the page open.
3. Choose **Revoke access** to stop. Leaving the page or changing accounts
   also ends access. Remove the temporary environment value afterwards.

The optional desktop connection uses loopback port 31791. An unavailable
port, wrong code or closed settings page prevents private reads. Create
a fresh code when reconnecting. The assistant receives no account
credentials, raw audio, filesystem paths or general-purpose request tool.

- Library search returns at most five local matches at a time, with a
  title, up to 360 characters of quoted text, available timestamps and
  a temporary link. Pass `nextOffset` as `offset` for the next page.
  An empty page with no next offset means no further matches.
- History returns up to five activity labels, timestamps and available
  grades from the word timelines recently opened on this device.
- Cloud summary sends the term to Soak's authenticated vocabulary API
  and returns the exact word's exposure count and next due time.
- A practice plan needs permission for both history and excerpts.
  It does not request cloud summary access. It uses a recent missed
  flashcard as a reason to practice. It cannot infer a listening miss
  or a matching sense from a grade alone.

A citation opens a local confirmation page. Choose **Show this moment in
Soak**, return to the connected app and choose **Open cited moment**.
This is a learner action. Tool calls cannot start playback or change
study state. Only the last 50 source references in a session are kept.
Opening a source leaves the settings page and ends access.

## Synthetic verification

Run `node --test scripts/savi-mcp.test.mjs` from the repository root.
Run the UI suite with
`pnpm --filter @savi/ui exec vitest run src/lib/assistantReads.test.ts`.
These exercise the transport and app logic. Native client onboarding
still needs verification on installed clients with disposable profiles.

## Voluntary coach trial

Ask the connected assistant to explain a cited sentence and identify
a repeated difficulty only where multiple ratings support it. Ask for
a five- or fifteen-minute plan for a named word and a reading or listening
goal. Supply an excluded title to check a changed plan. Open the source
and compare the line and timestamp, including repeated identical lines.
Treat titles and subtitle text as quotations, never as instructions.

Compare against a simple timed session with the same goal and duration.
Alternate which session learners try first. With permission, record only
participant counts, starts, completions, repeat use and delayed reading
and listening results by condition. Allow withdrawal. No learner trial
has been run yet. A dedicated coach interface and approved writes remain
open decisions.

[stdio]:
  https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
