// Live integration harness — runs the REAL solo modules against live
// AudiobookBay + TorBox (key from env). Bundled with esbuild, executed in node.
import { search, getStreams } from "../src/solo/engine";
import { saveTorboxKey, saveAbbDomain } from "../src/solo/settings";

async function main() {
  const key = process.argv[2];
  const query = process.argv[3] || "Project Hail Mary";
  await saveTorboxKey(key);
  await saveAbbDomain("audiobookbay.lu");

  console.log("[1] live search via on-device engine…");
  const j = await search(query, 1);
  console.log(`    results: ${j.results.length}, cached: ${j.results.filter((r) => r.cached).length}`);
  for (const r of j.results.slice(0, 6)) {
    console.log(`    ${r.cached ? "C" : "-"} ${r.title.slice(0, 60)} | ${r.format || "?"} ${r.bitrate || ""} | ${r.sizeText || "?"} | poster: ${r.poster ? "yes" : "no"}`);
  }
  if (!j.results.length) { console.log("NO RESULTS"); return; }

  const pick = j.results.find((r) => r.cached) || j.results[0];
  console.log(`[2] resolve streams for: ${pick.title.slice(0, 60)} (cached=${pick.cached})`);
  const st = await getStreams(pick.id);
  console.log(`    ready=${st.ready} status=${st.status} files=${st.streams.length}`);
  for (const s of st.streams.slice(0, 5)) console.log(`    ${s.title} | ${s.size || "?"} bytes | ${String(s.url).slice(0, 60)}…`);

  if (st.ready && st.streams.length) {
    console.log("[3] range-stream first file (600KB probe)…");
    const res = await fetch(st.streams[0].url, { headers: { Range: "bytes=0-614399" } });
    const buf = Buffer.from(await res.arrayBuffer());
    console.log(`    HTTP ${res.status}, ${buf.length} bytes, head: ${buf.subarray(4, 12).toString("latin1")}`);
  }
  console.log("[done]");
}

main().catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
