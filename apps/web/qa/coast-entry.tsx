import AccountRecovery from "../../../packages/ui/src/auth/AccountRecovery";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import "../../../packages/ui/src/coast/studio/fonts.css";
import LoginForm from "../../../packages/ui/src/auth/LoginForm";

// This fixture never authenticates or connects to an account.
const unavailable = async () => {
  throw Error("No auth service in the preview");
};
const mode = new URLSearchParams(location.search).get("mode");
const client = {
  auth: {
    signUp:
      mode === "verify"
        ? async () => ({ data: { user: null, session: null }, error: null })
        : unavailable,
    signInWithPassword: unavailable,
  },
};
const root = createRoot(document.getElementById("root")!);
const entry = () => root.render(<LoginForm client={client} />);
if (mode === "startup")
  root.render(
    <AccountRecovery
      startup={
        "The app couldn’t reach its local service. Check the connection " +
        "and try opening Soak again."
      }
      retry={entry}
    />,
  );
else if (mode === "reconnect")
  root.render(
    <AccountRecovery
      retry={entry}
      retrying={false}
      signOut={entry}
      signOutError={false}
    />,
  );
else entry();
