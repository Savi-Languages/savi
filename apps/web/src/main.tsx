import { createRoot } from "react-dom/client";
import { api, WordsView } from "@savi/ui";
import "@savi/ui/styles.css";

// The web client talks to the CLOUD (not a local daemon), so it gets a
// review-focused shell — words/SRS now; re-listen (episode audio) stays on the
// desktop/daemon. Point the shared ApiClient at the cloud; auth is the user's
// Supabase JWT carried as the bearer token.
//
// For local QA against `cargo run -p savi-cloud` (SAVI_ALLOW_DEV_AUTH=1):
//   VITE_SAVI_API_URL=http://localhost:8080  (or set localStorage 'savi.baseUrl')
//   localStorage['savi.token'] = 'dev:<your-user-id>'   (the dev bearer)
const cloud = import.meta.env.VITE_SAVI_API_URL;
if (cloud) api.setBaseUrl(cloud);

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root element missing from index.html");

// Words-only shell: onBack is a no-op until the web app grows more views.
createRoot(rootEl).render(<WordsView onBack={() => {}} />);
