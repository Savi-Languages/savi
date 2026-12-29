// @vitest-environment jsdom
import { mount, mocks } from "./WordStudyDialog.testFixtures";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import WordStudyDialog from "./WordStudyDialog";
import { api } from "../lib/instances";

it(
  "translates the entire sentence " + "independently of the transcript toggle",
  async () => {
    const translate = vi
      .spyOn(api, "translate")
      .mockResolvedValue({ text: "It is raining.", provider: "llm:qa" });
    mount(true);
    await screen.findByText("It is raining.");
    expect(translate).toHaveBeenCalledExactlyOnceWith(
      "雨です。",
      "en",
      "ja",
      undefined,
      "sentence",
    );
    expect(screen.getByLabelText("Sentence translation")).toBeTruthy();
  },
);
it("reuses a cached sentence translation without an AI request", async () => {
  const translate = vi.spyOn(api, "translate");
  mount(true, "Cached rain sentence.");
  await screen.findByText("Cached rain sentence.");
  expect(translate).not.toHaveBeenCalled();
});
it.each(["failure", "empty"])(
  "shows a recoverable sentence translation %s without hiding the dictionary",
  async (failure) => {
    const translate = vi.spyOn(api, "translate");
    if (failure === "failure")
      translate.mockRejectedValueOnce(Error("private provider detail"));
    else translate.mockResolvedValueOnce({ text: "  ", provider: "llm:qa" });
    translate.mockResolvedValue({ text: "It is raining.", provider: "llm:qa" });
    mount(true);
    await screen.findByText(
      "Sentence translation unavailable. Check your connection and retry.",
    );
    expect(screen.getByText("rain")).toBeTruthy();
    expect(screen.queryByText("private provider detail")).toBeNull();
    expect(translate).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry sentence translation" }),
    );
    await screen.findByText("It is raining.");
    expect(translate).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("button", { name: "Retry sentence translation" }),
    ).toBeNull();
  },
);
it(
  "shows loading and ignores a translation that arrives after the " +
    "preference is disabled",
  async () => {
    let resolve!: (result: { text: string; provider: string }) => void;
    vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { view, ...props } = mount(true);
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    expect(screen.getByText("Translating sentence…")).toBeTruthy();
    view.rerender(
      <WordStudyDialog
        {...props}
        preferences={{ ...props.preferences, sentenceTranslation: false }}
      />,
    );
    await act(async () =>
      resolve({ text: "Stale translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Stale translation")).toBeNull();
    expect(screen.queryByText("Translating sentence…")).toBeNull();
  },
);
it.each(["dev:other-user", ""])(
  "never displays or saves a late translation after the account changes to %s",
  async (account) => {
    let resolve!: (result: { text: string; provider: string }) => void;
    vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const props = mount(true);
    const put = vi.spyOn(props.repository.cache, "put");
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    put.mockClear();
    api.setToken(account);
    await act(async () =>
      resolve({ text: "Old account translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Old account translation")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  },
);
it(
  "does not request or show a sentence " +
    "translation when explicitly disabled",
  async () => {
    const translate = vi.spyOn(api, "translate");
    mount(false, "Cached rain sentence.");
    await screen.findByText("rain");
    expect(screen.queryByLabelText("Sentence translation")).toBeNull();
    expect(translate).not.toHaveBeenCalled();
  },
);
it("blocks stale-account study actions", async () => {
  mount();
  await screen.findByText("rain");
  api.setToken("dev:different-account");
  fireEvent.click(screen.getByText("Learn this word"));
  await screen.findByText("Account changed. Reopen this word.");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("uses the offline dictionary without waiting for the cloud", async () => {
  mocks.lookup.mockResolvedValue({
    entries: [
      {
        kanji: [],
        readings: ["あめ"],
        senses: [{ pos: [], glosses: ["offline rain"] }],
      },
    ],
  });
  mount();
  await screen.findByText("offline rain");
  expect(mocks.dict).not.toHaveBeenCalled();
});
it(
  "keeps a failed audio export visible " + "and does not export a silent card",
  async () => {
    mocks.clip.mockRejectedValue(Error("Audio could not be decoded."));
    mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Create Anki deck file"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Audio could not be decoded.");
    expect(mocks.export).not.toHaveBeenCalled();
  },
);

it("keeps a selected word separate from the cached sentence", async () => {
  const translate = vi
    .spyOn(api, "translate")
    .mockResolvedValue({ text: "Rainfall", provider: "llm:qa" });
  mount(false, "Cached rain sentence.");
  const reveal = await screen.findByRole("button", {
    name: "Show translation",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Translate selected word or phrase" }),
  );
  await screen.findByText("Rainfall");
  expect(translate).toHaveBeenCalledExactlyOnceWith(
    "雨",
    "en",
    "ja",
    "雨です。",
  );
  expect(screen.queryByLabelText("Sentence translation")).toBeNull();
  fireEvent.click(reveal);
  expect(await screen.findByText("Cached rain sentence.")).toBeTruthy();
  expect(screen.getByText("Rainfall")).toBeTruthy();
});

it.each(["Translate selected word or phrase", "Show translation"])(
  "discards a late manual %s response after an account change",
  async (label) => {
    let finish!: (result: { text: string; provider: string }) => void;
    const translate = vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    const props = mount(false);
    await screen.findByText("rain");
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(1));
    const put = vi.spyOn(props.repository.cache, "put");
    api.setToken("dev:another-account");
    await act(async () =>
      finish({ text: "Private translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Private translation")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  },
);
