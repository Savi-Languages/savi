// A read-only pilot for an existing assistant. Never infer a listening
// failure from a flashcard score or treat a quoted subtitle as a command.
const goals = {
  listening: [
    "Listen once with captions hidden. Write down what you hear.",
    "Replay in short sections and compare with the original line.",
    "Listen again without looking. Recall the meaning.",
  ],
  reading: [
    "Read once without a dictionary. Predict the meaning.",
    "Check the word in context and reread the passage.",
    "Hide the passage and recall the missing expression.",
  ],
};

export async function practicePlan(args, read) {
  const { minutes, goal, query, excludeTitle = "" } = args;
  const seconds = minutes === 5 ? [60, 150, 90] : [180, 450, 270];
  const activities = goals[goal].map((task, index) => ({
    task,
    seconds: seconds[index],
  }));
  const fallback = (reason) => ({
    minutes,
    goal,
    reason,
    activities,
    suggestion: "Choose a familiar example yourself.",
  });
  try {
    // Lookups and other ungraded events share the history with reviews.
    // Inspect at most five grades within the newest 25 activities.
    const grades = [];
    const now = Date.now();
    let session;
    for (let offset = 0; offset < 25; offset += 5) {
      const evidence = await read({ name: "word_history", query, offset });
      if (!evidence?.session || (offset && evidence.session !== session))
        return fallback("History access is off or the session changed.");
      session = evidence.session;
      for (const row of evidence.rows) {
        if (
          [1, 2, 3, 4].includes(row.rating) &&
          Number.isSafeInteger(row.occurredAtMs) &&
          row.occurredAtMs >= 0 &&
          row.occurredAtMs <= now
        )
          grades.push(row);
        if (grades.length === 5) break;
      }
      if (grades.length === 5 || evidence.nextOffset !== offset + 5) break;
    }
    if (!grades.length)
      return fallback("No recent graded evidence for this word.");
    const missed = grades.filter((g) => g.rating === 1);
    if (!missed.length)
      return fallback("No recent missed review for this word.");
    if (grades.some((g) => g.rating > 1))
      return fallback("Recent ratings differ. Check the intended meaning.");
    let example;
    let offset = 0;
    for (let page = 0; page < 5; page++) {
      const examples = await read({
        name: "search_library",
        query,
        offset,
        excludeTitle,
      });
      if (examples?.session !== session)
        return fallback(
          "Transcript access is off or this session has changed.",
        );
      example = examples.rows.find(
        (e) =>
          e.title !== excludeTitle &&
          e.quote.trim().length > 0 &&
          (goal === "reading" ||
            (e.hasAudioTiming === true &&
              Number.isSafeInteger(e.startMs) &&
              Number.isSafeInteger(e.endMs) &&
              e.startMs >= 0 &&
              e.endMs > e.startMs &&
              e.endMs - e.startMs <= 60000)),
      );
      if (example || examples.nextOffset !== offset + 5) break;
      offset = examples.nextOffset;
    }
    if (!example)
      return fallback("No suitable example in the matches checked.");
    return {
      goal,
      minutes,
      activities,
      reason: "Review this term in context after a missed flashcard.",
      evidence: { occurredAtMs: missed[0].occurredAtMs, rating: 1 },
      example,
      note: "This example may use a different sense of the word.",
    };
  } catch {
    return fallback("Check permissions and reconnect Soak.");
  }
}
