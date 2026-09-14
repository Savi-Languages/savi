import { createRoot } from "react-dom/client";
import {
  AuthGate,
  App as SaviApp,
  api,
  daemonApi,
  createAuthClient,
} from "@savi/ui";
import { App as NativeApp } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Network } from "@capacitor/network";
import { cachedNativeFetch } from "./nativeFetch";
import { sessionStorage } from "./sessionStorage";
import { useEffect, useState } from "react";
import {
  backTarget,
  getRoute,
  goBack,
  navigate,
} from "../../../packages/ui/src/lib/navigation";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { mobileAudio, mobileSidecar, libraryCache } from "./mediaCache";
import { configureLibraryCache } from "../../../packages/ui/src/lib/driveLibrary";
import { selectAccountCache } from "./accountCache";
import { authCode } from "./deepLink";
import { nativeAudio } from "./nativeAudio";
import { configurePlaybackElement } from "../../../packages/ui/src/lib/playbackElement";
import "./style.css";
configurePlaybackElement(nativeAudio);
configureLibraryCache(libraryCache);
configureHostAudio({ audio: mobileAudio, sidecar: mobileSidecar });

const CLOUD = "https://savi.tianxiaocao.com";
api.setBaseUrl(CLOUD);
api.setFetchFn(cachedNativeFetch((input, init) => fetch(input, init)));
daemonApi.setBaseUrl("");
daemonApi.setToken("");
const authUrl = import.meta.env.VITE_SUPABASE_URL;
const authKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const auth =
  authUrl && authKey
    ? createAuthClient(authUrl, authKey, {
        storage: sessionStorage,
        detectSessionInUrl: false,
      })
    : null;

function AccountApp({
  owner,
  signOut,
}: {
  owner: string;
  signOut: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    setReady(false);
    void selectAccountCache(owner)
      .then(() => {
        if (live) setReady(true);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [owner]);
  if (error)
    return (
      <div className="auth">
        <p>Your device cache could not be opened.</p>
        <button onClick={() => location.reload()}>Retry</button>
      </div>
    );
  if (!ready) return <div className="auth">Opening your library…</div>;
  return (
    <SaviApp
      mobile
      onSignOut={signOut}
      openExternal={(url) => void Browser.open({ url })}
    />
  );
}
function MobileApp() {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const open = NativeApp.addListener("appUrlOpen", ({ url }) => {
      const code = authCode(url);
      if (code && auth)
        void auth.auth.exchangeCodeForSession(code).then(({ error }) => {
          if (error)
            window.alert(
              "Sign-in link could not be completed. Sign in with your email and password.",
            );
        });
    });
    const state = NativeApp.addListener("appStateChange", ({ isActive }) => {
      if (isActive) {
        auth?.auth.startAutoRefresh();
        window.dispatchEvent(new Event("online"));
      } else auth?.auth.stopAutoRefresh();
    });
    const back = NativeApp.addListener("backButton", () => {
      if (
        !window.dispatchEvent(
          new Event("savi:native-back", { cancelable: true }),
        )
      )
        return;
      if (backTarget(getRoute())) goBack();
      else if (getRoute().page !== "relisten") navigate({ page: "relisten" });
      else void NativeApp.minimizeApp();
    });
    void Network.getStatus().then(({ connected }) => setOffline(!connected));
    const net = Network.addListener("networkStatusChange", ({ connected }) => {
      setOffline(!connected);
      window.dispatchEvent(new Event(connected ? "online" : "offline"));
    });
    return () => {
      void open.then((h) => h.remove());
      void state.then((h) => h.remove());
      void back.then((h) => h.remove());
      void net.then((h) => h.remove());
    };
  }, []);
  if (!auth)
    return (
      <div className="auth">
        <p>
          This build is missing its public account configuration. Rebuild with
          the existing Savi Supabase configuration.
        </p>
      </div>
    );
  return (
    <>
      <div className="connection" role="status">
        {offline
          ? "Offline · Saved audio remains available. Changes that need the cloud will offer retry."
          : ""}
      </div>
      <AuthGate
        client={auth}
        signedIn={(session, signOut) => (
          <AccountApp
            key={session.user.id}
            owner={session.user.id}
            signOut={signOut}
          />
        )}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<MobileApp />);
