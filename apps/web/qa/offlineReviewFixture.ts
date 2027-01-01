import { createQueueStore } from "@ui/lib/offlineQueue";
import { api, daemonApi, queue } from "@ui/lib/instances";

export function offlineReviewFixture(sample: typeof fetch): typeof fetch {
  const store = createQueueStore();
  Object.assign(window, {
    offlineCards: {
      pending: async () =>
        (await store.getAll()).flatMap((event) =>
          event.kind === "review" && event.owner === queue.currentScope()
            ? [event.payload.review.rating]
            : [],
        ),
      drain: () => queue.drain(api, daemonApi),
    },
  });
  return (input, init) => {
    if (navigator.onLine === false) {
      const key = "qa.offline-requests";
      const paths = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      paths.push(new URL(String(input), location.origin).pathname);
      sessionStorage.setItem(key, JSON.stringify(paths));
      return Promise.reject(new TypeError("Disconnected"));
    }
    return sample(input, init);
  };
}
