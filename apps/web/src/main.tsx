import { createRoot } from "react-dom/client";
import { api } from "@savi/ui";
import "@savi/ui/styles.css";
import App from "./App";

// The web client talks to the CLOUD. In production (Firebase Hosting), leave
// VITE_SAVI_API_URL unset so the ApiClient defaults to this origin and the
// same-origin /v2 proxy forwards to Cloud Run. For local QA against
// `cargo run -p savi-cloud`, set VITE_SAVI_API_URL=http://localhost:8080.
// Auth is a real Supabase login (App / LoginForm); the access token is mirrored
// onto the ApiClient as the bearer. ALWAYS set (or clear) the stored base URL —
// leaving a stale localStorage value in place sent requests to the wrong host.
// The daemon client stays unconfigured on web (no daemon here yet): re-listen
// views show their "not available on this device" state.
api.setBaseUrl(import.meta.env.VITE_SAVI_API_URL ?? "");

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root element missing from index.html");

createRoot(rootEl).render(<App />);
