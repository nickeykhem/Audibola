import { search, latest, getStreams } from "../src/solo/engine.js";
import { saveAbbDomain } from "../src/solo/settings.js";
await saveAbbDomain("audiobookbay.lu");
const j = await search("sherlock holmes", 1);
console.log("SEARCH:", j.results.length, "results | warnings:", (j.warnings||[]).map(w=>w.slice(0,40)));
for (const r of j.results.slice(0,6)) console.log("  ", r.source, "|", r.title.slice(0,40), "| poster:", r.poster?"y":"n", "|", r.format, r.sizeText||"");
const ar = j.results.find(r=>r.id.startsWith("arv:"));
if (ar) { const st = await getStreams(ar.id); console.log("AR STREAMS", ar.title.slice(0,30), "ready=", st.ready, "files=", st.streams.length, st.streams[0] && st.streams[0].url.slice(0,55));
  const res = await fetch(st.streams[0].url, { headers:{Range:"bytes=0-4095"} }); const b = await res.arrayBuffer();
  console.log("RANGE:", res.status, b.byteLength, "bytes head:", Buffer.from(b).subarray(4,12).toString("latin1"));
}
const L = await latest(1); console.log("LATEST:", L.results.length, "items | first3:", L.results.slice(0,3).map(r=>r.source+":"+r.title.slice(0,24)));
