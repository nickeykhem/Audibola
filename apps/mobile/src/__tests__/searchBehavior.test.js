/* global test, beforeEach */
import React from "react";
import { render as rtlRender, screen, fireEvent, waitFor, act } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";

jest.mock("../api", () => ({ search: jest.fn(async () => []), importLink: jest.fn() }));
jest.mock("../player", () => ({
  usePlaybackSnapshot: () => ({ book: null, intent: "stopped" }),
  resumeOrLoad: jest.fn(async () => {}),
  pause: jest.fn(async () => {}),
}));
jest.mock("../downloadStore", () => ({ useDownloads: () => [] }));
jest.mock("../waiting", () => ({ useWaiting: () => [], stopWaiting: jest.fn(async () => {}) }));
jest.mock("../stats", () => ({ useListeningStats: () => null }));
jest.mock("../series", () => ({
  continueSeries: jest.fn(async () => []),
  seriesNews: jest.fn(async () => []),
  becauseYouListened: jest.fn(async () => null),
  comingLabel: jest.fn(() => "Coming soon"),
}));

const api = require("../api");
const { getSettings, setSetting } = require("../settings");
const SearchScreen = require("../../screens/SearchScreen").default;

const nav = { depth: 1, navigate: jest.fn(), goBack: jest.fn(), reset: jest.fn() };
const METRICS = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const renderSearch = () => rtlRender(
  <SafeAreaProvider initialMetrics={METRICS}>
    <SearchScreen nav={nav} />
  </SafeAreaProvider>
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function startSearch(query) {
  const input = screen.getByPlaceholderText("Search audiobooks…");
  await fireEvent.changeText(input, query);
  await act(() => { void input.props.onSubmitEditing(); });
}
async function pressWithoutWaiting(element) {
  let fiber = element.unstable_fiber;
  while (fiber && typeof fiber.memoizedProps?.onPress !== "function") fiber = fiber.return;
  if (!fiber) throw new Error("Rendered element has no press handler");
  await act(() => { void fiber.memoizedProps.onPress(); });
}


async function renderWithEmptyCache() {
  const view = await renderSearch();
  const clear = screen.queryByLabelText("Clear search");
  if (clear) await fireEvent.press(clear);
  await screen.findByText("Browse");
  return view;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  await act(async () => { await setSetting("instantOnly", false); });
});

test("an older query resolving last cannot replace the latest results", async () => {
  const older = deferred();
  const latest = deferred();
  api.search.mockImplementation((query) => query === "older" ? older.promise : latest.promise);
  await renderWithEmptyCache();

  await startSearch("older");
  await startSearch("latest");
  await act(async () => { latest.resolve([{ id: "latest", title: "Latest Result" }]); await latest.promise; });
  expect(await screen.findByText("Latest Result")).toBeTruthy();

  await act(async () => { older.resolve([{ id: "older", title: "Older Result" }]); await older.promise; });
  expect(screen.queryByText("Older Result")).toBeNull();
  expect(screen.getByText("Latest Result")).toBeTruthy();
});

test("pagination from an old query cannot append after a new query", async () => {
  const oldPage = deferred();
  api.search.mockImplementation((query, page) => {
    if (query === "alpha" && page === 1) return Promise.resolve([{ id: "a1", title: "Alpha One" }]);
    if (query === "alpha" && page === 2) return oldPage.promise;
    return Promise.resolve([{ id: "b1", title: "Beta One" }]);
  });
  await renderWithEmptyCache();

  await startSearch("alpha");
  expect(await screen.findByText("Alpha One")).toBeTruthy();
  await pressWithoutWaiting(screen.getByText("Load more"));
  await waitFor(() => expect(api.search).toHaveBeenCalledWith("alpha", 2));
  await startSearch("beta");
  expect(await screen.findByText("Beta One")).toBeTruthy();

  await act(async () => { oldPage.resolve([{ id: "a2", title: "Alpha Two" }]); await oldPage.promise; });
  expect(screen.queryByText("Alpha One")).toBeNull();
  expect(screen.queryByText("Alpha Two")).toBeNull();
  expect(screen.getByText("Beta One")).toBeTruthy();
});

test("clearing during a request prevents stale results from repopulating the cache", async () => {
  const pending = deferred();
  api.search.mockReturnValue(pending.promise);
  const view = await renderWithEmptyCache();

  await startSearch("vanish");
  await fireEvent.press(screen.getByLabelText("Clear search"));
  expect(await screen.findByText("Browse")).toBeTruthy();
  await act(async () => { pending.resolve([{ id: "stale", title: "Stale Result" }]); await pending.promise; });

  await view.unmount();
  await renderSearch();
  expect(await screen.findByText("Browse")).toBeTruthy();
  expect(screen.queryByText("Stale Result")).toBeNull();
});

test("unmounting during a request prevents stale results from entering the module cache", async () => {
  const pending = deferred();
  api.search.mockReturnValue(pending.promise);
  const view = await renderWithEmptyCache();

  await startSearch("leave");
  await view.unmount();
  await act(async () => { pending.resolve([{ id: "late", title: "Late Result" }]); await pending.promise; });

  await renderSearch();
  expect(await screen.findByText("Browse")).toBeTruthy();
  expect(screen.queryByText("Late Result")).toBeNull();
});

test("Instant only shows zero uncached results and offers to clear filters", async () => {
  api.search.mockResolvedValue([{ id: "slow", title: "Uncached Result", cached: false }]);
  await act(async () => { await setSetting("instantOnly", true); });
  await renderWithEmptyCache();

  await startSearch("uncached");
  expect(await screen.findByText("Nothing here matches these filters.")).toBeTruthy();
  expect(screen.queryByText("Uncached Result")).toBeNull();

  await fireEvent.press(screen.getByText("Clear filters"));
  expect(await screen.findByText("Uncached Result")).toBeTruthy();
  expect(getSettings().instantOnly).toBe(false);
});

test("a pasted link goes to TorBox and opens the book; the add button waits for text", async () => {
  api.importLink.mockResolvedValueOnce({ results: [{ id: "tb1", title: "Pasted Book" }] });
  await renderWithEmptyCache();
  await fireEvent.press(screen.getByLabelText("Add via TorBox"));
  expect(api.importLink).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText("Link input"), "  0123456789abcdef0123456789abcdef01234567 ");
  await fireEvent.press(screen.getByLabelText("Add via TorBox"));
  await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith("book", { item: { id: "tb1", title: "Pasted Book" } }));
  expect(api.importLink).toHaveBeenCalledWith("0123456789abcdef0123456789abcdef01234567");
  expect(screen.getByLabelText("Link input").props.value).toBe("");
});

test("both the search box and the link box stay on screen after a search", async () => {
  api.search.mockResolvedValueOnce([{ id: "r1", title: "Result One" }]);
  await renderWithEmptyCache();
  await startSearch("one");
  expect(await screen.findByText("Result One")).toBeTruthy();
  expect(screen.getByPlaceholderText("Search audiobooks…")).toBeTruthy();
  expect(screen.getByLabelText("Link input")).toBeTruthy();
  expect(screen.getByLabelText("Add via TorBox")).toBeTruthy();
  await fireEvent.press(screen.getByLabelText("Clear search"));
  expect(await screen.findByText("Browse")).toBeTruthy();
});

test("TorBox status sentences become a short chip with a percentage", () => {
  const { torboxState } = require("../../screens/SearchScreen");
  expect(torboxState(null)).toMatchObject({ label: "Queued", pct: null, detail: false });
  expect(torboxState("Downloading on TorBox (42%). Try again shortly.")).toMatchObject({ label: "Downloading", tone: "accent", pct: 42, detail: false });
  expect(torboxState("Stalled on TorBox (0%): nobody is sharing this upload right now.")).toMatchObject({ label: "Stalled", tone: "warn", pct: 0, detail: true });
  expect(torboxState("Queued on TorBox (3%). It starts when one of your download slots frees up.")).toMatchObject({ label: "Queued", pct: 3 });
  expect(torboxState("Queued on TorBox. Try again shortly.")).toMatchObject({ label: "Queued", pct: null });
  expect(torboxState("Paused on TorBox (10%). Resume it on torbox.app.")).toMatchObject({ label: "Paused", pct: 10, detail: true });
  expect(torboxState("TorBox couldn't download this upload (error). Try another search result.")).toMatchObject({ label: "Failed", tone: "danger" });
  expect(torboxState("TorBox is fetching this torrent's details. Try again shortly.")).toMatchObject({ label: "Fetching details" });
  expect(torboxState("Ready on TorBox — open the app to start the download.")).toMatchObject({ label: "Ready", tone: "good" });
  expect(torboxState("Ready, but your phone is short on space — open the book to download anyway.")).toMatchObject({ label: "Low space", tone: "warn", detail: true });
  expect(torboxState("Waiting on TorBox")).toMatchObject({ label: "Waiting" });
  expect(torboxState("Network request failed")).toMatchObject({ label: "Needs a look", detail: true });
});
