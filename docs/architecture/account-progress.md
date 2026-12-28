# Resuming on a second device

Sign in to the same SAVI account on both devices. Positions and bookmarks
sync automatically. Leave **Sync captured transcripts** off to keep the
text local. Open the same recording on the second device to restore the
saved passage, playback time and bookmarks. Both devices need this version
and access to the matching recording or captured text.

**Settings → Privacy and sync → Account progress** shows pending changes.
Use **Sync now** to retry immediately. Check the second device before
retiring the first.

## What travels with the account

- **Reading library, bookmarks and position** use a versioned record per
  book. A conflicting edit stays on the device until the reader chooses
  how to proceed.
- **Episode readings and device captures** use a hashed passage sequence
  identifier. Only the resume point, completion flag, bookmark changes,
  edit times and an opaque writer ID go to account settings. A new device
  cannot recreate a missing recording from progress alone. Changes to
  the transcript can produce a different identifier.
- **Sync captured transcripts** separately allows uploading full text,
  including earlier local readings. Turning it off leaves existing cloud
  copies in place. Audio sync, translation and study have separate controls.
- **Re-listen** sends a hashed episode identifier, position, duration and
  original observation time. Completing an episode sends a reset.
- **Learning activity** uses the existing event queue. Unowned events
  require explicit recovery. Daemon-only events need the desktop service.
- **Audio and downloads** require the same recording or access through
  audio sync. Progress sync does not copy local files or login sessions.

## Recovery and verification

The signed-in app retries queued changes on startup, reconnect and resume.
If it was closed while offline, reopen it online. A second device cannot
recover work that never reached the service. The queue count covers pending
writes on the current installation. It does not verify that another device
has downloaded the data or that every file is backed up.

## How private reading changes merge

Each copy has its own writer ID. The newest edit time wins independently
for the resume point and each bookmark. Rewinding is a valid position.
A deletion wins a bookmark tie. Removing a bookmark leaves a numeric
removal timestamp so that offline copies do not bring it back. Use automatic
device clocks to avoid incorrect ordering. The app checks an idle open
capture every 45 seconds and on resume. It defers jumps during playback,
pending edits and open study dialogs.

The current account service returns settings together. Each private
recording with edits adds one small position row per writer and a row for
each block of 512 passages with bookmark edits. It never stores passage
text in these rows. As a library grows, so does the settings response.

## Cross-device check

For a cross-device check, use a test account and two separate storage
profiles. Save a bookmark, a passage and an audio position offline in the
first profile. Restart it online without opening Reading. Open the same
book in the second profile, verify the values, then move back to an earlier
passage and change the bookmark. Resume the idle reader on the first device.
Repeat with one profile signed in to another account and confirm it never
receives the first profile's records. With transcript sync disabled, verify
that positions and bookmarks still transfer, no document is posted and no
title, dialogue, path or audio file ID appears in progress requests.

Existing installations cannot replay failed listening uploads that predate
the retry queue. Start playback and pause at the desired point to record a
fresh checkpoint. Never uninstall the old app to resolve a signing mismatch
until its device-only data has been accounted for.
