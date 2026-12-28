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
    const evidence = await read({ name: "word_history", query, offset: 0 });
    if (!evidence?.session)
      return fallback("History access is off or unavailable.");
    const grades = evidence.rows.filter(
      (row) =>
        [1, 2, 3, 4].includes(row.rating) &&
        Number.isSafeInteger(row.occurredAtMs),
    );
    if (!grades.length)
      return fallback("No recent graded evidence for this word.");
    const missed = grades.filter((g) => g.rating === 1);
    if (!missed.length)
      return fallback("No recent missed review for this word.");
    if (grades.some((g) => g.rating > 1))
      return fallback("Recent ratings differ. Check the intended meaning.");
    const examples = await read({
      name: "search_library",
      query,
      offset: 0,
      excludeTitle,
    });
    if (examples?.session !== evidence.session)
      return fallback("Transcript access is off or this session has changed.");
    const example = examples.rows.find(
      (e) =>
        e.title !== excludeTitle &&
        (goal === "reading" ||
          (Number.isSafeInteger(e.startMs) &&
            e.startMs >= 0 &&
            e.endMs > e.startMs &&
            e.endMs - e.startMs <= 60000)),
    );
    if (!example)
      return fallback("No matching example is available for this goal.");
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
