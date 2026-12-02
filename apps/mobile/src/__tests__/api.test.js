/* global test, beforeEach, jest */
// Solo-mode contract tests: api.* keeps the shapes/behaviours the UI expects
// while the engine runs on-device (engine + network mocked here).
jest.mock("../solo/engine", () => ({
  search: jest.fn(),
  getStreams: jest.fn(),
  getDetails: jest.fn(),
  health: jest.fn(),
}));
jest.mock("../solo/settings", () => ({
  getTorboxKey: jest.fn(async () => "k"),
  getSettings: jest.fn(async () => ({ apiKey: "k", abbDomain: "audiobookbay.lu", instantOnly: false })),
  saveTorboxKey: jest.fn(),
  saveAbbDomain: jest.fn(),
  saveInstantOnly: jest.fn(),
  isConfigured: jest.fn(async () => true),
}));
const engine = require("../solo/engine");
const api = require("../api");

beforeEach(() => {
  engine.search.mockReset();
  engine.getStreams.mockReset();
  engine.getDetails.mockReset();
  engine.health.mockReset();
});

test("empty query never hits the network", async () => {
  expect(await api.search("   ")).toEqual([]);
  expect(engine.search).not.toHaveBeenCalled();
});

test("search unwraps results and keeps engine explanations", async () => {
  engine.search.mockResolvedValueOnce({ results: [{ id: "tbab:x", title: "Dune" }] });
  expect(await api.search("dune")).toEqual([{ id: "tbab:x", title: "Dune" }]);
  engine.search.mockRejectedValueOnce(new Error("AudiobookBay is behind a Cloudflare challenge right now."));
  await expect(api.search("dune")).rejects.toThrow("Cloudflare");
});

test("getStreams passes the id through and reads as advice on failure", async () => {
  engine.getStreams.mockResolvedValueOnce({ ready: true, streams: [{ url: "https://cdn/f.mp3" }] });
  expect(await api.getStreams("tbab:abc")).toEqual({ ready: true, streams: [{ url: "https://cdn/f.mp3" }] });
  engine.getStreams.mockRejectedValueOnce(new Error("Add your TorBox API key first (Settings → Connection)."));
  await expect(api.getStreams("tbab:abc")).rejects.toThrow(/TorBox API key/);
});

test("getDetails is best-effort: failures resolve to blanks, not throws", async () => {
  engine.getDetails.mockRejectedValueOnce(new Error("boom"));
  expect(await api.getDetails("tbab:x")).toEqual({ title: null, description: null, genre: null, year: null, author: null });
});

test("server-only features degrade to null (UI hides those rows)", async () => {
  expect(await api.getSeries("tbab:x")).toBeNull();
  expect(await api.getSimilar("tbab:x")).toBeNull();
  expect(await api.appVersion()).toBeNull();
});

test("health reports solo status without any HTTP server", async () => {
  engine.health.mockResolvedValueOnce({ ok: true, mode: "solo", torboxKeyValid: true });
  expect(await api.health()).toEqual({ ok: true, mode: "solo", torboxKeyValid: true });
});
