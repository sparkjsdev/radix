// The cuts check, radixLodScenarios.checkCuts(), which npm run test:e2e runs once
// every view has drawn a cut: every view comes to rest (with ?orbit=0, since a
// camera that circles never does), no pager or selector has stopped, each
// pager has chunks in its pool and each selector splats in its cuts
import type {
  LodPagerStats,
  LodSelectorStats,
} from "@sparkjsdev/radix/addons/spark-lod";

export async function checkCuts(page: {
  error?: string;
  settled(timeoutMs?: number): Promise<void>;
  stats(): {
    pagers: Record<string, LodPagerStats>;
    selectors: Record<string, LodSelectorStats>;
  };
}): Promise<{ ok: boolean; reason: string }> {
  if (page.error) {
    return { ok: false, reason: page.error };
  }
  await page.settled(120_000);
  const { pagers, selectors } = page.stats();
  const pools = Object.entries(pagers).map(
    ([name, s]) => `${name} ${s.resident} of ${s.pages} pages`,
  );
  const cuts = Object.entries(selectors).map(
    ([name, s]) => `${name} ${s.cuts} cuts of ${s.selected} splats`,
  );
  const problems = [];
  if (page.error) {
    problems.push(page.error);
  }
  for (const [name, s] of Object.entries(pagers)) {
    if (s.resident <= 0) {
      problems.push(`${name} has no chunk in its pool`);
    }
    if (s.loading + s.staged + s.wanted > 0) {
      problems.push(
        `${name} is at rest with ${s.loading} loading, ${s.staged} staged and ${s.wanted} wanted`,
      );
    }
  }
  for (const [name, s] of Object.entries(selectors)) {
    if (s.selected <= 0) {
      problems.push(`${name} selected nothing`);
    }
  }
  return {
    ok: problems.length === 0,
    reason: `${[...pools, ...cuts].join(", ")}${problems.length ? `; ${problems.join("; ")}` : ""}`,
  };
}
