// Reproduce "no results" against the real on-device engine, no TorBox key.
import { search } from "../src/solo/engine.js";
import { saveAbbDomain } from "../src/solo/settings.js";

async function main() {
  await saveAbbDomain("audiobookbay.lu");
  for (const q of ["Moby Dick", "Project Hail Mary", "Dune"]) {
    try {
      const t0 = Date.now();
      const j = await search(q, 1);
      console.log(`[search "${q}"] -> ${j.results.length} results in ${Date.now() - t0}ms`);
      for (const r of j.results.slice(0, 4)) console.log(`    ${r.cached ? "C" : "-"} ${r.title.slice(0, 55)} | poster=${r.poster ? "y" : "n"}`);
    } catch (e) {
      console.log(`[search "${q}"] THREW: ${e.message}`);
    }
  }
}
main();