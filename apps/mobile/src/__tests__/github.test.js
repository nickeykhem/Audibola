/* global test, expect, jest */
import { latestRelease, REPO } from "../github";

const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const apk = (url) => ({ name: "app-release.apk", content_type: "application/vnd.android.package-archive", browser_download_url: url });

test("latestRelease strips the v and finds the APK asset", async () => {
  global.fetch = jest.fn(async () =>
    ok([
      {
        tag_name: "v4.8.2",
        body: "notes here",
        assets: [
          { name: "source.zip", content_type: "application/zip", browser_download_url: "https://x/src" },
          apk("https://x/app.apk"),
        ],
      },
    ])
  );
  const r = await latestRelease();
  expect(r.version).toBe("4.8.2");
  expect(r.latestVersion).toBe("4.8.2");
  expect(r.apkUrl).toBe("https://x/app.apk");
  expect(r.notes).toBe("notes here");
  expect(String(global.fetch.mock.calls[0][0])).toContain(`/repos/${REPO}/releases`);
});

test("latestRelease skips Mac-only releases that grabbed the latest tag", async () => {
  global.fetch = jest.fn(async () =>
    ok([
      { tag_name: "mac-v1.1.2", assets: [{ name: "Audibola-mac.zip", content_type: "application/zip", browser_download_url: "https://x/mac.zip" }] },
      { tag_name: "v4.9.3", assets: [apk("https://x/493.apk")] },
    ])
  );
  const r = await latestRelease();
  expect(r.version).toBe("4.9.3");
  expect(r.apkUrl).toBe("https://x/493.apk");
});

test("latestRelease falls back to a .apk filename when content_type is wrong", async () => {
  global.fetch = jest.fn(async () =>
    ok([{ tag_name: "v1.0.0", assets: [{ name: "thing.APK", content_type: "application/octet-stream", browser_download_url: "u" }] }])
  );
  expect((await latestRelease()).apkUrl).toBe("u");
});

test("latestRelease tolerates a repo where no release has an APK", async () => {
  global.fetch = jest.fn(async () => ok([{ tag_name: "v1.0.0", assets: [] }]));
  expect((await latestRelease()).apkUrl).toBe(null);
});

test("latestRelease throws honestly on HTTP errors", async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 403 }));
  await expect(latestRelease()).rejects.toThrow("HTTP 403");
});
