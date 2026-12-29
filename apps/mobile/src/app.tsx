import { configureVocabularyImport } from "@ui/lib/vocabularySetup";
import { readAnkiCollectionFile } from "./ankiCollectionFile";
configureVocabularyImport(readAnkiCollectionFile);
import NativeAnkiImportDialog from "./NativeAnkiImportDialog";
import { configureAnkiKnowledgeReader } from "@ui/lib/ankiKnowledge";
import { nativeAnkiEvidence } from "./nativeAnkiEvidence";
configureAnkiKnowledgeReader(nativeAnkiEvidence);
import { clearShareOwner, listenForShares } from "./nativeInbox";
import NativeCapturePanel from "./NativeCapturePanel";
import { capture, captureAvailable } from "./nativeCapture";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { nativeTranscription } from "./nativeTranscription";
configureReadingTranscription(nativeTranscription);
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { nativeAnkiExport } from "./nativeAnkiExport";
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
  AuthMessage,
  App as SaviApp,
  api,
  daemonApi,
  drive,
  createAuthClient,
} from "@savi/ui";
import { App as NativeApp } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Network } from "@capacitor/network";
import { configureEpisodeDownloads } from "@ui/lib/episodeDownloads";
import { configureRecapHost } from "../../../packages/ui/src/lib/recapSource";
import { nativeRecap, nativeStudyClip } from "./nativeRecap";
import { configureReadingClip } from "@ui/lib/readingLocalTools";
import { cachedNativeFetch } from "./nativeFetch";
import { Capacitor } from "@capacitor/core";
import { configureEpisodeReadingStorage } from "@ui/lib/readingRepository";
import { NativeEpisodeReadingStorage } from "./episodeReadingStorage";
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
import { configureLibraryCache } from "@ui/lib/driveLibrary";
import { driveLibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import {
  buildContinuousPlaybackQueue,
  continuousShowKey,
} from "../../../packages/ui/src/lib/continuousPlaybackQueue";
import { selectAccountCache } from "./accountCache";
import {
  createAuthCallback,
  listenForAppUrls,
  playerEpisodeId,
} from "./deepLink";
import { nativeAudio, stopAccountPlayback } from "./nativeAudio";
import { installNativeListening } from "./nativeListening";
import { selectPlaybackAccount } from "./playbackAccount";
import { configurePlaybackElement } from "@ui/lib/playbackElement";
import { configureReadingAudioStorage } from "@ui/lib/readingRepository";
import { mobileReadingAudioStorage } from "./readingAudioStorage";
import { navigate } from "../../../packages/ui/src/lib/navigation";
import "./style.css";
import { mobileApiOrigin } from "./buildConfig";
configurePlaybackElement(nativeAudio);
configureReadingAudioStorage(mobileReadingAudioStorage);
if (Capacitor.getPlatform() === "android")
  configureEpisodeReadingStorage(new NativeEpisodeReadingStorage());
configureLibraryCache(libraryCache);
configureEpisodeDownloads(mobileDownloads);
configureRecapHost(nativeRecap);
configureReadingClip(nativeStudyClip);
configureHostAudio({ audio: mobileAudio, sidecar: mobileSidecar });

api.setBaseUrl(mobileApiOrigin(import.meta.env.VITE_SAVI_API_URL));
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
const authCallback = auth
  ? createAuthCallback(
      async (code) => {
        const { error } = await auth.auth.exchangeCodeForSession(code);
        if (error) throw error;
      },
      () => auth.auth.signOut(),
      () =>
        window.alert(
          "Sign-in link could not be completed. Sign in with your email " +
            "and password.",
        ),
    )
  : null;

// Auth removal (including expiry) invalidates resumable controls even if the
// player service is not alive. Do not tie this to an Activity cleanup effect.
auth?.auth.onAuthStateChange((event, session) => {
  if (event === "SIGNED_OUT") void selectPlaybackAccount("");
  if (event === "SIGNED_OUT" || (event === "INITIAL_SESSION" && !session))
    void clearShareOwner();
});

function AccountApp({
  email,
  owner,
  signOut,
  pendingEpisodeId,
  onEpisodeHandled,
}: {
  email?: string;
  owner: string;
  signOut: () => void;
  pendingEpisodeId: string | null;
  onEpisodeHandled: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const stopSharing = listenForShares(owner);
    if (captureAvailable) void capture.selectOwner({ owner }).catch(() => {});
    return () => {
      stopSharing();
      stopAccountPlayback();
      if (captureAvailable)
        void capture.selectOwner({ owner: "" }).catch(() => {});
    };
  }, [owner]);
  useEffect(() => {
    identifyMobileAnalytics(owner);
    return () => identifyMobileAnalytics(null);
  }, [owner]);
  useEffect(() => {
    if (!ready || !pendingEpisodeId) return;
    let live = true;
    // The current native player can only have started from this account's
    // cached library, so this is reliable offline and never reaches across
    // account storage.
    void libraryCache
      .read(owner)
      .then((episodes) => {
        if (!live) return;
        const episode = episodes.find(
          (item) => item.episodeId === pendingEpisodeId,
        );
        if (episode) {
          // A notification opens the player directly rather than through the
          // episode list. Carry the full circular cached-library queue so its
          // completion crosses show boundaries offline as well.
          const cachedEpisodes = episodes.map(driveLibraryEpisode);
          const currentEpisode = cachedEpisodes.find(
            (item) => item.id === pendingEpisodeId,
          )!;
          const episodeQueue = buildContinuousPlaybackQueue(cachedEpisodes);
          navigate({
            page: "relisten",
            episode: currentEpisode,
            view: "player",
            showKey: continuousShowKey(episodeQueue, currentEpisode),
            episodeQueue,
          });
        }
        onEpisodeHandled();
      })
      .catch(() => {
        if (live) onEpisodeHandled();
      });
    return () => {
      live = false;
    };
  }, [owner, ready, pendingEpisodeId, onEpisodeHandled]);
  useEffect(() => {
    let live = true;
    setReady(false);
    void selectPlaybackAccount(owner)
      .then(() => selectAccountCache(owner))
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
  useEffect(() => {
    if (ready) return installNativeListening(owner);
  }, [owner, ready]);
  if (error)
    return (
      <div className="auth">
        <p>Your device cache could not be opened.</p>
        <button onClick={() => location.reload()}>Retry</button>
      </div>
    );
  if (!ready) return <div className="auth">Opening your library…</div>;
  return (
    <>
      <NativeAnkiImportDialog owner={owner} />
      <SaviApp
        accountId={owner}
        email={email}
        mobile
        mobileCapture={
          captureAvailable
            ? (entry) => (
                <NativeCapturePanel key={owner} owner={owner} entry={entry} />
              )
            : undefined
        }
        onSignOut={signOut}
        openExternal={(url) => void Browser.open({ url })}
      />
    </>
  );
}
function MobileApp() {
  const [offline, setOffline] = useState(!navigator.onLine);
  const [pendingEpisodeId, setPendingEpisodeId] = useState<string | null>(null);
  useEffect(() => {
    const stopUrls = listenForAppUrls(NativeApp, (url) => {
      void authCallback?.handle(url);
      const episode = playerEpisodeId(url);
      if (episode) setPendingEpisodeId(episode);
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
      stopUrls();
      void state.then((h) => h.remove());
      void back.then((h) => h.remove());
      void net.then((h) => h.remove());
    };
  }, []);
  if (!auth)
    return (
      <AuthMessage plain>
        This build is missing its public account configuration. Rebuild with the
        existing Savi Supabase configuration.
      </AuthMessage>
    );
  return (
    <>
      <div className="coast-connection-status" role="status">
        {offline && (
          <>
            <strong>Offline</strong>
            <span>Downloaded audio can still play.</span>
          </>
        )}
      </div>
      <AuthGate
        client={auth}
        beforeSignOut={async () => {
          await Promise.all([selectPlaybackAccount(""), clearShareOwner()]);
          return true;
        }}
        signOutSession={authCallback?.signOut}
        signedIn={(session, signOut) => (
          <AccountApp
            key={session.user.id}
            owner={session.user.id}
            email={session.user.email}
            signOut={signOut}
            pendingEpisodeId={pendingEpisodeId}
            onEpisodeHandled={() => setPendingEpisodeId(null)}
          />
        )}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<MobileApp />);
