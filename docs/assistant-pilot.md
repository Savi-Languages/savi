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

To use private reads with Codex, add the following line under
`[mcp_servers.soak]` in your personal Codex configuration. Start Codex
with the temporary variable set in its environment. Only the variable
name belongs in the configuration.

```toml
env_vars = ["SAVI_MCP_PAIR"]
```

For Claude Code, register the server in the current local project and
check that it connects.

```powershell
claude mcp add --scope local soak -- node C:/path/to/savi/scripts/savi-mcp.mjs
claude mcp list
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
   Restart the adapter. Wait for the client to list the Soak tools,
   choose **Connect** and keep the page open. Wait for the connected
   status in Soak before asking for private results.
3. Choose **Revoke access** to stop. Leaving the page or changing accounts
   also ends access. Remove the temporary environment value afterwards.

The optional desktop connection uses loopback port 31791. An unavailable
port, wrong code or closed settings page prevents private reads. Create
a fresh code when reconnecting. The assistant receives no account
credentials, raw audio, filesystem paths or general-purpose request tool.

- Library search returns at most five local matches at a time. Each has a
  title, up to 360 characters of quoted text and a temporary replay link.
  `matchedBy` explains whether the search used text, a pattern, a base
  form, a reading or a translation. Long quotes keep the original
  spelling near a matched surface. A reading or translation can match
  a line without the literal query appearing in the quotation.
  Times are in milliseconds on the original recording or book timeline.
  A subtitle may have a timestamp even if its audio was never captured.
  `hasAudioTiming` tells you whether the reader has a timed audio range.
  The learner still needs the recording on the device to hear it.
  Pass `nextOffset` as `offset` for the next page. Results use stable source
  order across changes to recent playback. Restart the search if you add
  or remove sources. An empty page means no further matches.
- History returns up to five activity labels, timestamps and available
  grades from the word timelines recently opened on this device.
- Cloud summary sends the term to Soak's authenticated vocabulary API
  and returns the exact word's exposure count and next due time. The app
  checks up to five pages of 200 substring matches. If more remain, it
  reports that the result is uncertain. Try a more specific term.
- A practice plan needs permission for both history and excerpts.
  It does not request cloud summary access. It uses a recent missed
  flashcard as a reason to practice. It looks at up to five grades in the
  latest 25 activities for the term. If grades disagree or the session
  changes, the learner gets a general plan without private examples.
  A second missed review at a different time can support a repeat
  suggestion. In that case `previousEvidence` cites that review alongside
  the latest `evidence`. Each includes only a timestamp and grade.
  The first activity links to the selected example for learner approval.
  A match found only in a translation stays available in search. The
  planner skips it because the original line may lack the target word.
  It checks up to five pages for a suitable example. The app filters out
  the excluded title as displayed before counting matches. A listening
  exercise requires a confirmed recording range of at most one minute.
  Subtitle times alone can still support reading. Missing review times
  cannot establish a miss. A grade alone cannot establish a listening
  problem or a matching sense of the word.

A citation opens a local confirmation page. Choose **Show this moment in
Soak**, return to the connected app and choose **Open cited moment**.
This is a learner action. Tool calls cannot start playback or change
study state. Only the last 50 source references in a session are kept.
Opening a source leaves the settings page and ends access.

## If a read fails

- For a closed connection or a changed account, reopen Privacy and sync.
  Choose permissions and create a fresh code. Reconnect the adapter.
- If a citation expired or the line changed, repeat the library search.
  Restore missing downloads or reconnect the local library first.
- For an unavailable history, open the word’s timeline in Soak. For an
  expired cloud login, sign in again before reconnecting. Dictionary
  lookup and analysis continue to work with private access off.

## Synthetic verification

Run `node --test scripts/savi-mcp.test.mjs` from the repository root.
Run the UI suite with
`pnpm --filter @savi/ui exec vitest run assistantReads AssistantAccess`.
From `apps/web`, run the loopback check with
`pnpm exec playwright test app/assistant-access.spec.ts --project=desktop`.
It uses synthetic recordings and a temporary local adapter. To check a
client end to end, use a disposable profile and at least seven synthetic
lines with the same word. Enable only transcript excerpts and search
for the word. Expect five hits, then two with `offset: 5`. Check that
the last link opens the right line only after both confirmations.
Verify that an absent word has no hits, history and summary stay denied,
and dictionary lookup still works after revoking access.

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
