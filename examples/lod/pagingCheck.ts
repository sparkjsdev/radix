// The paging check, radixLod.checkPaging(), which npm run test:e2e runs once
// the viewer draws a cut: the cut settles within the budget with every chunk
// loaded, and the pool holds its chunks. A load that failed and came at a
// later try is the network's doing, and no fault.
import type {
  LodPager,
  LodPagerStats,
  LodSelectorStats,
  RadRequests,
} from "@sparkjsdev/radix/addons/spark-lod";

export async function checkPaging(viewer: {
  error?: string;
  state: { budget: number };
  settled(timeoutMs?: number): Promise<{
    selector?: LodSelectorStats;
    pager?: LodPagerStats;
    requests?: RadRequests;
  }>;
  session(): { pager: LodPager } | undefined;
}): Promise<{ ok: boolean; reason: string }> {
  if (viewer.error) {
    return { ok: false, reason: viewer.error };
  }
  // Less than the e2e test's own limit, so that a view that does not settle ends with why
  const { selector, pager, requests } = await viewer.settled(200_000);
  const format = viewer.session()?.pager.format;
  if (!selector || !pager || !requests || !format) {
    return { ok: false, reason: "no streamed file is open" };
  }
  const problems = [];
  if (pager.dead > 0 || pager.failing > 0) {
    problems.push(
      `${pager.dead} chunks failed for good, ${pager.failing} are failing`,
    );
  }
  if (selector.selected <= 0 || selector.selected > viewer.state.budget) {
    problems.push(
      `${selector.selected} selected for a budget of ${viewer.state.budget}`,
    );
  }
  if (pager.resident <= 0) {
    problems.push("no chunk in the pool");
  }
  if (viewer.error) {
    problems.push(viewer.error);
  }
  const { layout, sh } = format;
  const shText = sh
    ? ` with SH ${sh.degree}${sh.palette ? " as labels" : ""}`
    : "";
  return {
    ok: problems.length === 0,
    reason: `${selector.selected} splats, ${pager.resident}/${pager.slots} pages of ${layout}${shText}, ${requests.ranges + requests.files} requests, ${pager.failures} failed loads, cut ${selector.cutMs.toFixed(0)} ms${problems.length ? `; ${problems.join("; ")}` : ""}`,
  };
}
