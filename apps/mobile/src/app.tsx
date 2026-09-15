import NativeAnkiImportDialog from "./NativeAnkiImportDialog";
import {configureAnkiKnowledgeReader} from "../../../packages/ui/src/lib/ankiKnowledge";
import {nativeAnkiEvidence} from "./nativeAnkiEvidence";
configureAnkiKnowledgeReader(nativeAnkiEvidence);
import NativeCapturePanel from "./NativeCapturePanel";
import {capture, captureAvailable} from "./nativeCapture";
import {configureReadingTranscription} from '../../../packages/ui/src/lib/readingImportMedia';
import {nativeTranscription} from './nativeTranscription';
configureReadingTranscription(nativeTranscription);
import {configureAnkiFileExport} from '../../../packages/ui/src/lib/ankiFileExport';
import {nativeAnkiExport} from './nativeAnkiExport';
configureAnkiFileExport(nativeAnkiExport);
import { identifyMobileAnalytics } from "./analytics";
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { nativeFileExport } from "./nativeFileExport";
configureFileExport(nativeFileExport);
import { configureSpeechHost } from "../../../packages/ui/src/lib/speech";
import { nativeSpeech } from "./nativeSpeech";
configureSpeechHost(nativeSpeech);
import { createRoot } from "react-dom/client";
import {
  AuthGate,
  App as SaviApp,
  api,
  daemonApi,
  drive,
  createAuthClient,
} from "@savi/ui";
import { App as NativeApp } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Network } from "@capacitor/network";
import { configureEpisodeDownloads } from "../../../packages/ui/src/lib/episodeDownloads";
import { configureRecapHost } from "../../../packages/ui/src/lib/recapSource";
import { nativeRecap } from "./nativeRecap";
import { cachedNativeFetch } from "./nativeFetch";
import { sessionStorage } from "./sessionStorage";
import { useEffect, useState } from "react";
import { installNativeBack } from "./nativeBack";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import {
  mobileAudio,
  mobileSidecar,
  libraryCache,
  mobileDownloads,
} from "./mediaCache";
import { configureLibraryCache } from "../../../packages/ui/src/lib/driveLibrary";
import { selectAccountCache } from "./accountCache";
import { authCode } from "./deepLink";
import { nativeAudio } from "./nativeAudio";
import { configurePlaybackElement } from "../../../packages/ui/src/lib/playbackElement";
import "./style.css";
configurePlaybackElement(nativeAudio);
configureLibraryCache(libraryCache);
configureEpisodeDownloads(mobileDownloads);
configureRecapHost(nativeRecap);
configureHostAudio({ audio: mobileAudio, sidecar: mobileSidecar });

const CLOUD = "https://savi.tianxiaocao.com";
api.setBaseUrl(CLOUD);
api.setFetchFn(cachedNativeFetch((input, init) => fetch(input, init)));
drive.setFetchFn((input, init) => fetch(input, init));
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
    if(captureAvailable) void capture.selectOwner({owner}).catch(()=>{});
    return ()=>{if(captureAvailable) void capture.selectOwner({owner:""}).catch(()=>{})};
  },[owner]);
  useEffect(() => {
    identifyMobileAnalytics(owner);
    return () => identifyMobileAnalytics(null);
  }, [owner]);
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
  return (<>
    <NativeAnkiImportDialog owner={owner}/>
    <SaviApp
      mobile
      mobileCapture={captureAvailable?<NativeCapturePanel key={owner} owner={owner}/>:undefined}
      onSignOut={signOut}
      openExternal={(url) => void Browser.open({ url })}
    />
  </>);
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
    const back = installNativeBack();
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
