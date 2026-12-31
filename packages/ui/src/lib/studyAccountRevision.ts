import { useSyncExternalStore } from "react";
import { guardAccount } from "./accountSubject";
import { api } from "./instances";
import { subscribeKnowledge } from "./knowledgeChanges";

// Keep credentials out of component keys. Renew only on an account or
// server change, not when a token is refreshed for the same learner.
let check: (() => void) | undefined;
let revision = 0;
export function studyAccountRevision() {
  if (check) {
    try {
      check();
      return revision;
    } catch {
      // A different profile owns the next set of study views.
    }
  }
  check = guardAccount(api);
  return ++revision;
}
export function subscribeStudyAccount(listener: () => void) {
  const unsubscribe = subscribeKnowledge(listener);
  window.addEventListener("storage", listener);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", listener);
  };
}
export function useStudyAccountRevision() {
  return useSyncExternalStore(
    subscribeStudyAccount,
    studyAccountRevision,
    studyAccountRevision,
  );
}
