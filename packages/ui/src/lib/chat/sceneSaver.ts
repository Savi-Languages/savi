// One scene's saves: its head, its queued turns, and whether it still exists.
//
// This used to be three refs on the hook — the head promise, a map of unsent
// turns keyed by `seq`, and nothing for "deleted" — shared by whichever scene
// happened to be on screen. A save is asynchronous and outlives the scene it
// belongs to, so a write for scene A still in flight when the learner moved on
// read scene B's map: the reviewer's probe held A's head write, started B,
// failed B's first append, released A, and A's flush sent B's dialogue under
// A's id and deleted it from B's queue.
//
// So each scene gets its own saver, and everything a write touches is the
// saver's own. A stale write can still finish (it is that scene's data, and
// saving it is correct); it just cannot reach another scene's queue, and once
// the hook has moved on it stops reporting into the notice the new scene
// shows.

import { fault, toSaviError } from "../saviError";
import type { SaviError } from "../saviError";

export interface SaverPorts {
  saveHead(body: Record<string, unknown>): Promise<unknown>;
  appendTurn(id: string, body: Record<string, unknown>): Promise<unknown>;
}

export interface SceneSaver {
  readonly id: string;
  /** True once the server has said this scene was deleted (410). */
  readonly deleted: boolean;
  /** Write the head. Not awaited by callers; appends wait on it. */
  head(body: Record<string, unknown>): void;
  /** Queue one turn by `seq` and send everything outstanding, in order. */
  turn(seq: number, body: Record<string, unknown>): Promise<void>;
  /** The hook moved on: finish what is in flight, report nothing. */
  detach(): void;
}

/** `fault` = a save fault to show; `null` = the save notice may clear. */
export type SaveStatus = (fault: SaviError | null) => void;

function status(e: unknown): number | undefined {
  return (e as { status?: number } | null)?.status;
}

/** The server's word that a scene is gone ON PURPOSE. */
function isDeleted(e: unknown): boolean {
  return (
    status(e) === 410 ||
    (e as { code?: string } | null)?.code === "scene_deleted"
  );
}

export function sceneSaver(
  id: string,
  ports: SaverPorts,
  report: SaveStatus,
  opts: { headSaved: boolean },
): SceneSaver {
  let attached = true;
  let deleted = false;
  let lastHead: Record<string, unknown> | null = null;
  /** The in-flight (or last) head write; `false` when it failed. */
  let head: Promise<boolean> = Promise.resolve(opts.headSaved);
  /** Turns not yet on the server, by `seq`. */
  const unsaved = new Map<number, Record<string, unknown>>();
  /** Flushes run one after another, so two cannot interleave their parts. */
  let chain: Promise<void> = Promise.resolve();

  const tell = (f: SaviError | null) => {
    if (attached) report(f);
  };

  const gone = () => {
    deleted = true;
    unsaved.clear();
    tell(
      fault({
        component: "chat.save",
        code: "scene_deleted",
        // Not a failure: the learner deleted the scene somewhere else, and
        // the server is reporting a decision they made. Still shown, since
        // a scene that has quietly stopped saving is the thing to avoid.
        expected: true,
      }),
    );
  };

  const writeHead = (body: Record<string, unknown>) => {
    lastHead = body;
    head = ports
      .saveHead(body)
      .then(() => {
        if (unsaved.size === 0) tell(null);
        return true;
      })
      .catch((e) => {
        if (isDeleted(e)) gone();
        else
          tell(
            toSaviError(e, { component: "chat.save", code: "scene_unsaved" }),
          );
        return false;
      });
  };

  /** Send every outstanding part, oldest first, stopping at the first that
   *  fails — it and everything after stay queued for the next turn. */
  const flush = async () => {
    if (deleted) return;
    if ((await head) === false) {
      // A head that failed used to switch off every later append for the
      // rest of the scene. It is retried instead; the turns wait.
      if (deleted || lastHead === null) return;
      writeHead(lastHead);
      if ((await head) === false) return;
    }
    for (const seq of [...unsaved.keys()].sort((a, b) => a - b)) {
      if (deleted) return;
      const body = unsaved.get(seq);
      if (!body) continue;
      try {
        await ports.appendTurn(id, body);
      } catch (e) {
        if (isDeleted(e)) return gone();
        let failure: unknown = e;
        // 404 is "the head never landed", and only that: a deleted scene
        // answers 410, and rewriting its head is how it used to come back.
        if (status(e) === 404 && lastHead !== null) {
          writeHead(lastHead);
          if ((await head) === false) return;
          try {
            await ports.appendTurn(id, body);
            failure = null;
          } catch (again) {
            if (isDeleted(again)) return gone();
            failure = again;
          }
        }
        if (failure !== null) {
          tell(
            toSaviError(failure, {
              component: "chat.save",
              code: "scene_unsaved",
            }),
          );
          return;
        }
      }
      unsaved.delete(seq);
    }
    tell(null);
  };

  return {
    id,
    get deleted() {
      return deleted;
    },
    head(body) {
      if (deleted) return;
      writeHead(body);
    },
    turn(seq, body) {
      if (deleted) return Promise.resolve();
      unsaved.set(seq, body);
      chain = chain.then(flush, flush);
      return chain;
    },
    detach() {
      attached = false;
    },
  };
}
