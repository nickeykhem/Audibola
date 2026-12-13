// src/github.js — solo update checks read this repo's GitHub Releases.
// The repo is public on purpose (the token-less API is the whole design):
// builds are made locally and pushed as plain APK releases, no CI involved.
export const REPO = "nickeykhem/Audibola";

// -> { version: "4.8.2", apkUrl: "…apk" | null, notes: "…" }
// Uses the release LIST (not /latest): this repo carries two release lines
// (Android vX.Y.Z and Mac mac-vX.Y.Z) and whichever was tagged last owns the
// "latest" flag — the app needs the newest release that HAS an APK.
export async function latestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=15`, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub said HTTP ${res.status}.`);
  const list = await res.json().catch(() => null);
  if (!Array.isArray(list) || list.length === 0) throw new Error("GitHub gave us a strange answer.");
  const pick = (r) =>
    (r.assets || []).find(
      (a) =>
        (a.content_type || "") === "application/vnd.android.package-archive" ||
        /\.apk$/i.test(a.name || "")
    );
  const j = list.find((r) => !r.draft && !r.prerelease && pick(r)) || list[0];
  const asset = pick(j);
  return {
    version: String(j.tag_name).replace(/^v/, ""),
    latestVersion: String(j.tag_name).replace(/^v/, ""),
    apkUrl: asset ? asset.browser_download_url : null,
    notes: j.body || "",
  };
}
