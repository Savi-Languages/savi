// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { getAppLang, setAppLang } from "../lib/appLang";
import NetflixImportSection from "./NetflixImportSection";

const previous = getAppLang();
afterEach(() => {
  cleanup();
  setAppLang(previous);
});

it("uses the current learning language until the viewer chooses another", () => {
  setAppLang("ja");
  render(<NetflixImportSection />);
  const watched = screen.getByLabelText<HTMLSelectElement>(
    "Language you watched",
  );
  expect(watched.value).toBe("ja");
  act(() => setAppLang("es"));
  expect(watched.value).toBe("es");
  fireEvent.change(watched, { target: { value: "de" } });
  act(() => setAppLang("fr"));
  expect(watched.value).toBe("de");
});

it("keeps reading the selected file while the viewer fills in the profile", async () => {
  let finishRead!: (text: string) => void;
  const text = new Promise<string>((resolve) => {
    finishRead = resolve;
  });
  render(<NetflixImportSection />);
  fireEvent.change(screen.getByLabelText("Viewing activity CSV"), {
    target: { files: [{ size: 42, text: () => text }] },
  });
  fireEvent.change(screen.getByLabelText("Netflix profile"), {
    target: { value: "QA" },
  });
  await act(async () => finishRead("Title,Date\nFilm,12/4/26"));
  const preview = screen.getByRole<HTMLButtonElement>("button", {
    name: "Preview import",
  });
  expect(preview.disabled).toBe(false);
});
