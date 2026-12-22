// The paging check, radixSparkLod.checkPaging(), which npm run test:e2e runs
// on the ports that page once they draw: the cut settles within the budget
// with every chunk loaded, and no file is left without its root while slots
// are free. A load that failed and came at a later try is the network's
// doing, and no fault. Turned to its second pose the page loads or changes
// its cut and settles again, and a pool smaller than what the cut wants is
// full and gives pages up.
import type { SparkLodHandle, SparkLodStats } from "./lod.js";

const RESERVE = 8;
// The test has waited for the view to rest before the check, so the first
// wait is short. With the test's own wait they come to less than its limit.
const FIRST_MS = 20_000;
const SECOND_MS = 80_000;

export async function checkPaging(
  lod: SparkLodHandle,
): Promise<{ ok: boolean; reason: string }> {
  const first = await lod.settled(FIRST_MS);
  lod.goTo(1);
  const second = await lod.settled(SECOND_MS);
  const problems = [];
  for (const [label, s] of [
    ["first", first],
    ["second", second],
  ] as const) {
    const { dead = 0, failing = 0 } = s.pages ?? {};
    if (dead > 0 || failing > 0) {
      problems.push(
        `${label}: ${dead} chunks failed for good, ${failing} are failing`,
      );
    }
    if (s.selected <= 0 || s.selected > s.budget) {
      problems.push(
        `${label}: ${s.selected} selected for a budget of ${s.budget}`,
      );
    }
    if (s.pages && s.pages.rootless > 0 && s.pages.free > RESERVE) {
      problems.push(
        `${label}: ${s.pages.rootless} files without a root, ${s.pages.free} slots free`,
      );
    }
    if (s.pages && s.pages.staged + s.pages.loading > 0) {
      problems.push(
        `${label}: settled with ${s.pages.staged} staged and ${s.pages.loading} loading`,
      );
    }
  }
  if (
    second.requests.ranges === first.requests.ranges &&
    second.selected === first.selected
  ) {
    problems.push("goTo(1) fetched nothing and kept the cut");
  }
  const query = new URLSearchParams(location.search);
  if (
    (query.has("megabytes") || query.has("pages")) &&
    first.pages &&
    second.pages &&
    (first.pages.free > RESERVE || second.pages.retired <= first.pages.retired)
  ) {
    problems.push(
      `the small pool has ${first.pages.free} of ${first.pages.slots} slots free, and retired ${second.pages.retired - first.pages.retired} for the second pose`,
    );
  }
  const summary = (s: SparkLodStats) =>
    `${s.selected} splats, ${s.pages?.resident}/${s.pages?.slots} pages, ${s.requests.ranges} ranges, ${s.pages?.failures ?? 0} failed loads, ${s.pages?.retired} retired, cut ${s.cutMs.toFixed(0)} ms`;
  return {
    ok: problems.length === 0,
    reason: `${summary(first)}; then ${summary(second)}, frame ${second.frameMs.toFixed(1)} ms${problems.length ? `; ${problems.join("; ")}` : ""}`,
  };
}
