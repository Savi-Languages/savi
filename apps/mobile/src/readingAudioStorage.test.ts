import { beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  files: new Map<string, string>(),
  preferences: new Map<string, string>(),
  failPreferenceSet: false,
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { convertFileSrc: (uri: string) => "web:" + uri },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: mock.preferences.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      if (mock.failPreferenceSet) throw Error("preferences unavailable");
      mock.preferences.set(key, value);
    },
    remove: async ({ key }: { key: string }) => {
      mock.preferences.delete(key);
    },
  },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA" },
  Filesystem: {
    mkdir: async () => {},
    writeFile: async ({ path, data }: { path: string; data: string }) => {
      mock.files.set(path, data);
    },
    appendFile: async ({ path, data }: { path: string; data: string }) => {
      mock.files.set(path, (mock.files.get(path) ?? "") + data);
    },
    stat: async ({ path }: { path: string }) => {
      const encoded = mock.files.get(path);
      if (encoded === undefined) throw Error("missing");
      return {
        size: Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).length,
      };
    },
    rename: async ({ from, to }: { from: string; to: string }) => {
      mock.files.set(to, mock.files.get(from)!);
      mock.files.delete(from);
    },
    deleteFile: async ({ path }: { path: string }) => {
      mock.files.delete(path);
    },
    readFile: async ({ path }: { path: string }) => ({
      data: mock.files.get(path)!,
    }),
    getUri: async ({ path }: { path: string }) => ({ uri: "file:///" + path }),
  },
}));

import { mobileReadingAudioStorage } from "./readingAudioStorage";

beforeEach(() => {
  mock.files.clear();
  mock.preferences.clear();
  mock.failPreferenceSet = false;
});

it(
  "atomically stores account-scoped " +
    "audiobook bytes in persistent app data",
  async () => {
    const audio = new Blob(["durable audio"], { type: "audio/m4a" });
    await mobileReadingAudioStorage.write("alice", "book", audio);

    expect(await mobileReadingAudioStorage.has("alice", "book")).toBe(true);
    expect(await mobileReadingAudioStorage.has("bob", "book")).toBe(false);
    expect((await mobileReadingAudioStorage.read("alice", "book"))?.type).toBe(
      "audio/m4a",
    );
    expect(
      await (await mobileReadingAudioStorage.read("alice", "book"))!.text(),
    ).toBe("durable audio");
    expect(
      await mobileReadingAudioStorage.source!("alice", "book"),
    ).toMatchObject({
      type: "audio/m4a",
      url: expect.stringMatching(/^file:\/\/\//),
    });
    expect(
      [...mock.files.keys()].some((path) => path.endsWith(".partial")),
    ).toBe(false);
  },
);

it(
  "publishes a replacement before " + "deleting the old persistent file",
  async () => {
    await mobileReadingAudioStorage.write("alice", "book", new Blob(["old"]));
    const oldPath = [...mock.files.keys()][0];
    await mobileReadingAudioStorage.write(
      "alice",
      "book",
      new Blob(["new audio"]),
    );
    expect(mock.files.has(oldPath)).toBe(false);
    expect(
      await (await mobileReadingAudioStorage.read("alice", "book"))!.text(),
    ).toBe("new audio");
  },
);

it(
  "removes an unpublished renamed file " + "when metadata publication fails",
  async () => {
    await mobileReadingAudioStorage.write("alice", "book", new Blob(["old"]));
    const oldPath = [...mock.files.keys()][0];
    mock.failPreferenceSet = true;

    await expect(
      mobileReadingAudioStorage.write(
        "alice",
        "book",
        new Blob(["replacement"]),
      ),
    ).rejects.toThrow("preferences unavailable");

    expect([...mock.files.keys()]).toEqual([oldPath]);
    expect(
      await (await mobileReadingAudioStorage.read("alice", "book"))!.text(),
    ).toBe("old");
  },
);

it("removes only the selected account and book", async () => {
  await mobileReadingAudioStorage.write("alice", "book", new Blob(["a"]));
  await mobileReadingAudioStorage.write("bob", "book", new Blob(["b"]));
  await mobileReadingAudioStorage.remove("alice", "book");
  expect(await mobileReadingAudioStorage.has("alice", "book")).toBe(false);
  expect(await mobileReadingAudioStorage.has("bob", "book")).toBe(true);
});
