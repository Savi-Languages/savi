// A same-device invalidation signal, never a source of learner knowledge. The
// server remains authoritative; foreground study also refreshes periodically to
// observe changes made by another device or the desktop outbox.
let revision = 0;
const listeners = new Set<() => void>();
export const knowledgeRevision = () => revision;
export function subscribeKnowledge(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function notifyKnowledgeChanged() {
  revision++;
  for (const listener of listeners) listener();
}
