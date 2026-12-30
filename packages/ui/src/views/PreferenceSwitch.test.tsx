// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PreferenceSwitch from "./PreferenceSwitch";
import SwitchButton from "./SwitchButton";

afterEach(cleanup);

it("associates the label and hint with an input-first checkbox", () => {
  const change = vi.fn();
  render(
    <>
      <PreferenceSwitch
        role="checkbox"
        inputFirst
        inputId="discover"
        describedBy="privacy"
        checked={false}
        onChange={change}
      >
        Find words
      </PreferenceSwitch>
      <p id="privacy">Only when opened</p>
    </>,
  );
  const input = screen.getByRole("checkbox", {
    name: "Find words",
    description: "Only when opened",
  });
  const label = screen.getByText("Find words");
  expect(label.firstChild).toBe(input);
  expect(label.getAttribute("for")).toBe(input.id);
  fireEvent.click(label);
  expect(change).toHaveBeenCalledExactlyOnceWith(true);
});

it("disables a checkbox named by its aria-label alone", () => {
  const change = vi.fn();
  render(
    <PreferenceSwitch
      role="checkbox"
      label="Use capture"
      checked
      disabled
      onChange={change}
    />,
  );
  const input = screen.getByRole("checkbox", { name: "Use capture" });
  expect(input.parentElement?.textContent).toBe("");
  input.click();
  expect(change).not.toHaveBeenCalled();
});

it("shows the switch after its label and reports the next value", () => {
  const change = vi.fn();
  render(
    <PreferenceSwitch label="Listen" checked onChange={change}>
      <span>Listen on this device</span>
    </PreferenceSwitch>,
  );
  const input = screen.getByRole("switch", { name: "Listen" });
  expect(screen.getByText("Listen on this device").nextSibling).toBe(input);
  fireEvent.click(input);
  expect(change).toHaveBeenCalledExactlyOnceWith(false);
});

it("keeps button switches controlled and separate from form submission", () => {
  const change = vi.fn();
  render(
    <SwitchButton checked={false} onChange={change}>
      Show details
    </SwitchButton>,
  );
  const button = screen.getByRole("switch", { name: "Show details" });
  expect(button).toBeInstanceOf(HTMLButtonElement);
  expect(button.getAttribute("type")).toBe("button");
  fireEvent.click(button);
  expect(change).toHaveBeenCalledExactlyOnceWith(true);
  expect(button.getAttribute("aria-checked")).toBe("false");
});
