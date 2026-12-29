import { useEffect, useRef, useState } from "react";
import {
  assistantSession,
  categories,
  denied,
  recoveryFor,
  type Access,
  type Category,
} from "../lib/assistantReads";
import { pairedConnection, hex } from "../lib/assistantConnection";
import { navigate } from "../lib/navigation";

type Session = ReturnType<typeof assistantSession>;
const recovery = {
  library: "Reconnect your local library or restore the downloaded copy.",
  history: "Reopen the word’s timeline and try again.",
  login: "Sign in again to read your account summary.",
  summary: "Check your connection and retry the account summary.",
  broad: "Too many matches. Try a more specific term.",
};
export default function AssistantAccess({ lang }: { lang: string }) {
  const [permissions, setPermissions] = useState<Access>(denied);
  const [code, setCode] = useState("");
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState("");
  const [moment, setMoment] = useState<string>();
  const selected = useRef<string | undefined>(undefined);
  const session = useRef<Session | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const disconnect = () => {
    const live = session.current;
    session.current = null;
    selected.current = undefined;
    live?.revoke();
    window.clearTimeout(timer.current);
  };
  useEffect(() => disconnect, []);
  function stop(message: string) {
    disconnect();
    setMoment(undefined);
    setConnected(false);
    setCode("");
    setPermissions(denied);
    setStatus(message);
  }
  function connect() {
    let live: Session;
    try {
      live = assistantSession(lang, permissions);
    } catch {
      stop("Sign in and create a new connection code.");
      return;
    }
    session.current = live;
    live.signal.addEventListener(
      "abort",
      () => {
        if (session.current === live)
          stop("Account changed. Reconnect to continue.");
      },
      { once: true },
    );
    setConnected(true);
    setStatus("Connecting…");
    const poll = pairedConnection(code);
    async function receive(previous?: { id: string; answer?: unknown }) {
      try {
        const request = await poll;
        const { highlight, request: query } = await request(
          live.signal,
          live.verify,
          previous,
        );
        live.verify();
        if (highlight) {
          selected.current = live.citation(highlight) ? highlight : undefined;
          setMoment(selected.current);
          if (!selected.current) setStatus("Citation expired. Search again.");
        }
        if (!previous && !highlight && !query)
          setStatus((old) =>
            old === "Connecting…"
              ? "Connected while this page stays open."
              : old,
          );
        if (query) {
          let answer;
          try {
            answer = await live.read(query);
            if (answer) setStatus("Connected while this page stays open.");
          } catch (error) {
            live.verify();
            const failure = recoveryFor(query.name, error);
            setStatus(recovery[failure]);
            answer = { failure };
          }
          live.verify();
          void receive({ id: query.id, answer });
          return;
        }
        timer.current = window.setTimeout(() => void receive(), 1000);
      } catch {
        if (session.current === live)
          stop("Connection closed. Check your local assistant setup.");
      }
    }
    void receive();
  }
  async function open() {
    const live = session.current;
    const resolve = moment && live?.citation(moment);
    try {
      if (!resolve) throw Error();
      const route = await resolve();
      if (session.current === live && selected.current === moment)
        navigate(route);
    } catch {
      if (live === session.current && selected.current === moment) {
        selected.current = undefined;
        setMoment(undefined);
        setStatus("This moment is no longer available. Search again.");
      }
    }
  }
  return (
    <section className="flex flex-col gap-3">
      <h3>Local assistant access</h3>
      <p>
        Choose what this assistant may read. Your assistant may send results to
        a remote model. Audio and account credentials stay private.
      </p>
      {(Object.keys(categories) as Category[]).map((key) => (
        <label key={key} className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={permissions[key]}
            onChange={() => {
              if (connected) {
                stop("Access revoked. Start a new session to reconnect.");
                return;
              }
              setPermissions({ ...permissions, [key]: !permissions[key] });
            }}
          />
          {categories[key]}
        </label>
      ))}
      {!connected && !code && (
        <button
          className="secondary-btn"
          disabled={!Object.values(permissions).some(Boolean)}
          onClick={() =>
            setCode(hex(crypto.getRandomValues(new Uint8Array(32))))
          }
        >
          Create connection code
        </button>
      )}
      {code && !connected && (
        <>
          <p>
            Set SAVI_MCP_PAIR in the local adapter and start it. Keep this code
            out of chats.
          </p>
          <input
            readOnly
            aria-label="Connection code"
            value={code}
            className="min-w-0 w-full"
            onFocus={(e) => e.target.select()}
          />
          <button
            className="primary-btn"
            onClick={connect}
            disabled={!Object.values(permissions).some(Boolean)}
          >
            Connect
          </button>
        </>
      )}
      {code && (
        <button className="linklike" onClick={() => stop("Access off.")}>
          {connected ? "Revoke access" : "Cancel"}
        </button>
      )}
      {status && <p role="status">{status}</p>}
      {moment && (
        <button className="primary-btn" onClick={() => void open()}>
          Open cited moment
        </button>
      )}
    </section>
  );
}
