import { afterEach, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  back: () => {},
  goBack: vi.fn(),
  minimizeApp: vi.fn(),
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: (key: string, action: () => void) => {
      if (key === "backButton") bridge.back = action;
    },
    minimizeApp: bridge.minimizeApp,
  },
}));
vi.mock("../../../packages/ui/src/lib/navigation", () => ({
  getRoute: () => ({ page: "review" }),
  backTarget: () => ({ page: "relisten" }),
  goBack: bridge.goBack,
  navigate: vi.fn(),
}));
import { installNativeBack } from "./nativeBack";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("starts Back below window so dialog capture precedes page handlers", () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  const dialog = vi.fn((event: Event) => event.preventDefault());
  document.addEventListener("savi:native-back", dialog);
  installNativeBack();
  bridge.back();
  expect(dialog).toHaveBeenCalledOnce();
  expect(dialog.mock.calls[0][0].bubbles).toBe(true);
  expect(bridge.goBack).not.toHaveBeenCalled();
  expect(bridge.minimizeApp).not.toHaveBeenCalled();
});

it("still navigates once when no overlay consumes Back", () => {
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  installNativeBack();
  bridge.back();
  expect(bridge.goBack).toHaveBeenCalledOnce();
  expect(bridge.minimizeApp).not.toHaveBeenCalled();
});
