/* global test, expect, beforeEach, jest */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getBook, getLibrary, upsertBook } from "../library";
import { getSettings, setSetting } from "../settings";
import {
  syncNow,
  getSyncSecret,
  setSyncSecret,
  getSyncOpts,
  setSyncOpts,
  getElsewhere,
} from "../sync";
import { getStreams } from "../api";
import { startDownload } from "../downloads";

jest.mock("expo-secure-store", () => {
  const store = new Map();
  return {
    getItemAsync: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
    setItemAsync: jest.fn(async (k, v) => store.set(k, v)),
    deleteItemAsync: jest.fn(async (k) => store.delete(k)),
  };
});
jest.mock("../api", () => ({
  getStreams: jest.fn(async () => ({ files: [{ url: "https://torbox/elsewhere.m4b" }] })),
}));
jest.mock("../downloads", () => ({ startDownload: jest.fn() }));

const SECRET = "correct-horse-battery";

function mockService(remote) {
  const calls = [];
  global.fetch = jest.fn(async (url, init) => {
    calls.push({ url: String(url), init });
    if (init && init.method === "PUT") return { ok: true, status: 200 };
    return { ok: true, status: 200, json: async () => remote };
  });
  return calls;
}

const remoteDoc = (books, extra = {}) => ({
  doc: { format: "bustaudio-backup", version: 2, exportedAt: 1, books, listening: {}, listeningBooks: {}, settings: {}, downloads: [], ...extra },
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await setSyncSecret(SECRET);
  await setSetting("speed", 1);
  jest.clearAllMocks();
});

test("no secret → clear message, nothing sent", async () => {
  await setSyncSecret("");
  const calls = mockService(remoteDoc([]));
  await expect(syncNow()).rejects.toThrow(/sync secret first/i);
  expect(calls.length).toBe(0);
});

test("short secret → treated as unset", async () => {
  await setSyncSecret("short");
  await expect(syncNow()).rejects.toThrow(/sync secret first/i);
});

test("pull merges the shared book in, then pushes the merged library back", async () => {
  await upsertBook({ id: "local", title: "Local", progress: { position: 5, finished: false, lastPlayed: 10 } });
  const calls = mockService(
    remoteDoc([{ id: "remote", title: "Remote", author: "Other", progress: { position: 90, finished: false, lastPlayed: 20 } }])
  );
  const res = await syncNow();
  expect(res.added).toBe(1);
  expect((await getLibrary()).remote).toBeTruthy();
  // Second call was the PUT, carrying BOTH books (the merged state).
  expect(calls.length).toBe(2);
  expect(calls[1].init.method).toBe("PUT");
  const pushed = JSON.parse(calls[1].init.body);
  expect(pushed.books.map((b) => b.id).sort()).toEqual(["local", "remote"]);
  expect(pushed.format).toBe("bustaudio-backup");
  // The secret rides the header, not the URL.
  expect(calls[0].init.headers["x-sync-secret"]).toBe(SECRET);
});

test("sync merges progress but never applies the other device's settings", async () => {
  await upsertBook({ id: "shared", title: "Shared", progress: { position: 10, finished: false, lastPlayed: 100 } });
  await setSetting("speed", 1.5);
  mockService(
    remoteDoc([{ id: "shared", title: "Shared", progress: { position: 60, finished: false, lastPlayed: 200 } }], {
      settings: { speed: 2 },
    })
  );
  await syncNow();
  expect((await getBook("shared")).progress.position).toBe(60); // newer position wins
  expect((await getSettings()).speed).toBe(1.5); // local preference untouched
});

test("remote empty doc still pushes; nothing to merge", async () => {
  await upsertBook({ id: "local", title: "Local" });
  const calls = mockService({ empty: true });
  const res = await syncNow();
  expect(res.added).toBe(0);
  expect(calls.length).toBe(2);
  expect(JSON.parse(calls[1].init.body).books.map((b) => b.id)).toEqual(["local"]);
});

test("books downloaded on the other device are remembered, not fetched (default)", async () => {
  await upsertBook({ id: "shared", title: "Shared", progress: { position: 1, finished: false, lastPlayed: 1 } });
  mockService(remoteDoc([{ id: "shared", title: "Shared" }], { downloads: ["shared"] }));
  await syncNow();
  await new Promise((r) => setImmediate(r));
  expect(await getElsewhere()).toContain("shared");
  expect(startDownload).not.toHaveBeenCalled();
});

test("auto-download on: elsewhere books fetch from TorBox", async () => {
  await setSyncOpts({ autoDownload: true });
  await upsertBook({ id: "shared", title: "Shared", progress: { position: 1, finished: false, lastPlayed: 1 } });
  mockService(remoteDoc([{ id: "shared", title: "Shared" }], { downloads: ["shared"] }));
  await syncNow();
  await new Promise((r) => setTimeout(r, 10));
  expect(getStreams).toHaveBeenCalledWith("shared");
  expect(startDownload).toHaveBeenCalledWith(expect.objectContaining({ id: "shared" }), [
    { url: "https://torbox/elsewhere.m4b" },
  ]);
});

test("a book already downloaded here is not re-fetched", async () => {
  await setSyncOpts({ autoDownload: true });
  await upsertBook({ id: "shared", title: "Shared", downloaded: true, progress: { position: 1, finished: false, lastPlayed: 1 } });
  mockService(remoteDoc([{ id: "shared", title: "Shared" }], { downloads: ["shared"] }));
  await syncNow();
  await new Promise((r) => setTimeout(r, 10));
  expect(startDownload).not.toHaveBeenCalled();
});

test("service failure surfaces honestly, library untouched", async () => {
  await upsertBook({ id: "local", title: "Local" });
  global.fetch = jest.fn(async () => {
    throw new TypeError("fetch failed");
  });
  await expect(syncNow()).rejects.toThrow(/check the connection/i);
  expect(Object.keys(await getLibrary())).toEqual(["local"]);
});

test("opts default to off and round-trip", async () => {
  expect(await getSyncOpts()).toEqual({ atLaunch: false, autoDownload: false });
  const next = await setSyncOpts({ atLaunch: true });
  expect(next).toEqual({ atLaunch: true, autoDownload: false });
  expect(await getSyncSecret()).toBe(SECRET);
});

// --- TorBox account ledger (4.8.1) -------------------------------------

test("ledger: an undownloaded library book already in the TorBox account counts as elsewhere", async () => {
  const HASH = "a".repeat(39) + "f";
  const id = require("../solo/itemid").encodeItemId({ infohash: HASH, name: "Ledger Book" });
  await upsertBook({ id, title: "Ledger Book" });
  await require("../solo/settings").saveTorboxKey("tb-ledger-key");
  global.fetch = jest.fn(async (url, init) => {
    if (String(url).includes("torbox.app"))
      return { ok: true, status: 200, json: async () => ({ success: true, data: { torrents: [{ info_hash: HASH.toUpperCase() }] } }) };
    if (init && init.method === "PUT") return { ok: true, status: 200 };
    return { ok: true, status: 200, json: async () => ({ doc: { format: "bustaudio-backup", version: 2, books: [], listening: {}, listeningBooks: {}, settings: {}, downloads: [] } }) };
  });
  const r = await syncNow();
  expect(r.elsewhere).toBe(1);
  expect(await getElsewhere()).toContain(id);
});

test("ledger: a book downloaded on THIS device is never 'elsewhere'", async () => {
  const HASH = "b".repeat(40);
  const id = require("../solo/itemid").encodeItemId({ infohash: HASH, name: "Mine" });
  await upsertBook({ id, title: "Mine", downloaded: { files: ["f"], bytesTotal: 1, bytesDone: 1, doneAt: 1, filename: "f" } });
  await require("../solo/settings").saveTorboxKey("tb-ledger-key");
  global.fetch = jest.fn(async (url, init) => {
    if (String(url).includes("torbox.app"))
      return { ok: true, status: 200, json: async () => ({ success: true, data: { torrents: [{ info_hash: HASH }] } }) };
    if (init && init.method === "PUT") return { ok: true, status: 200 };
    return { ok: true, status: 200, json: async () => ({ doc: { format: "bustaudio-backup", version: 2, books: [], listening: {}, listeningBooks: {}, settings: {}, downloads: [] } }) };
  });
  const r = await syncNow();
  expect(r.elsewhere).toBe(0);
});

test("listAccountHashes paginates until a short page and lowercases", async () => {
  const full = Array.from({ length: 100 }, (_, i) => ({ info_hash: `00000000000000000000000000000000000000${String(i).padStart(2, "0")}AA` }));
  global.fetch = jest.fn(async (url) => {
    const u = String(url);
    if (u.includes("page=2")) return { ok: true, json: async () => ({ success: true, data: { torrents: [{ info_hash: "DEADBEEF" }] } }) };
    return { ok: true, json: async () => ({ success: true, data: { torrents: full } }) };
  });
  const hashes = await require("../solo/torbox").listAccountHashes("k");
  expect(hashes.size).toBe(101);
  expect(hashes.has("deadbeef")).toBe(true);
  expect(global.fetch).toHaveBeenCalledTimes(2);
});
