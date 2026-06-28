import { createRoot } from "react-dom/client";
import { api } from "@savi/ui";
import "@savi/ui/styles.css";
import App from "./App";

// The web client talks to the CLOUD. In production (Firebase Hosting), leave
// VITE_SAVI_API_URL unset so the ApiClient defaults to this origin and the
// same-origin /v1 proxy forwards to Cloud Run. For local QA against
// `cargo run -p savi-cloud`, set VITE_SAVI_API_URL=http://localhost:8080.
// Auth is a real Supabase login (App / LoginForm); the access token is mirrored
// onto the ApiClient as the bearer.
const cloud = import.meta.env.VITE_SAVI_API_URL;
if (cloud) api.setBaseUrl(cloud);

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root element missing from index.html");

createRoot(rootEl).render(<App />);
