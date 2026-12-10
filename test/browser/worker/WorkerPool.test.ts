import { SortKeys, WorkerPool } from "@sparkjsdev/radix";
import { expect, test } from "vitest";

test("WorkerPool.coreUrl: an app's own module worker imports core/ from it and sorts like this thread", async () => {
  const code = `self.onmessage = async (event) => {
      const core = await import(event.data.url);
      const { ordering, visible } = core.SortKeys.sort({ keys: event.data.keys, count: event.data.keys.length, bits: 24 });
      self.postMessage({ ordering, visible, serves: typeof core.serveWorker });
    };`;
  const url = URL.createObjectURL(
    new Blob([code], { type: "text/javascript" }),
  );
  const worker = new Worker(url, { type: "module" });
  try {
    const keys = new Uint32Array(5000).map(
      (_, i) => (i * 2654435761) % 0xfeffff,
    );
    const reply = await new Promise<{
      ordering: Uint32Array;
      visible: number;
      serves: string;
    }>((resolve, reject) => {
      worker.onmessage = (event) => resolve(event.data);
      worker.onerror = (event) =>
        reject(new Error(event.message || "worker failed"));
      worker.postMessage({ url: WorkerPool.coreUrl, keys });
    });
    const here = SortKeys.sort({
      keys: keys.slice(),
      count: keys.length,
      bits: 24,
    });
    expect(reply.visible).toBe(here.visible);
    expect(reply.ordering).toEqual(here.ordering);
    expect(reply.serves).toBe("function");
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
});
