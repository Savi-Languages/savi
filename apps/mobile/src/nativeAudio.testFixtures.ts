import { beforeEach, vi } from "vitest";

const mock = vi.hoisted(() => ({
  callback: null as null | ((s: any) => void),
  load: vi.fn().mockResolvedValue(undefined),
  play: vi.fn().mockResolvedValue(undefined),
  pause: vi.fn().mockResolvedValue(undefined),
  seek: vi.fn().mockResolvedValue(undefined),
  rate: vi.fn().mockResolvedValue(undefined),
  stopCurrent: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  boundary: vi.fn().mockResolvedValue(undefined),
  info: vi.fn().mockResolvedValue(undefined),
  queue: vi.fn().mockResolvedValue(undefined),
  sleep: vi.fn().mockResolvedValue(undefined),
  checkpoint: vi.fn().mockResolvedValue({ found: false, positionMs: 0 }),
  status: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({
    ...mock,
    addListener: async (_e: string, cb: any) => {
      mock.callback = cb;
      return { remove: mock.remove };
    },
  }),
}));
beforeEach(() => {
  vi.clearAllMocks();
  mock.status.mockReset();
});

export { mock };
