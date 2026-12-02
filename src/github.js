// src/github.js — solo update checks read this repo's GitHub Releases.
// The repo is public on purpose (the token-less API is the whole design):
// builds are made locally and pushed as plain APK releases, no CI involved.
export const REPO = "nickeykhem/Audibola";

// -> { version: "4.8.2", apkUrl: "…apk" | null, notes: "…" }
export async function latestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub said HTTP ${res.status}.`);
  const j = await res.json().catch(() => null);
  if (!j || !j.tag_name) throw new Error("GitHub gave us a strange answer.");
  const asset = (j.assets || []).find(
    (a) =>
      (a.content_type || "") === "application/vnd.android.package-archive" ||
      /\.apk$/i.test(a.name || "")
  );
  return {
    version: String(j.tag_name).replace(/^v/, ""),
    latestVersion: String(j.tag_name).replace(/^v/, ""),
    apkUrl: asset ? asset.browser_download_url : null,
    notes: j.body || "",
  };
}
