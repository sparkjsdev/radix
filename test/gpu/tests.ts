// Runs the checks of every test file
import type { WebGPURenderer } from "three/webgpu";
import { runControlsTests } from "./controlsTests.js";
import { runProjectionTests } from "./projectionTests.js";
import { runRenderTests } from "./renderTests.js";
import { runSceneTests } from "./sceneTests.js";
import { runShTests } from "./shTests.js";
import { runSplatTests } from "./splatTests.js";
import { runWgpuTests } from "./wgpuTests.js";

export interface TestResult {
  name: string;
  ok: boolean;
  skipped?: boolean;
  detail?: string;
}

export async function runTests(
  renderer: WebGPURenderer,
  log: (result: TestResult) => void,
): Promise<TestResult[]> {
  const results: TestResult[] = [];
  const check = async (
    name: string,
    fn: () => Promise<string | undefined | "skip">,
  ) => {
    let result: TestResult;
    try {
      const detail = await fn();
      result =
        detail === "skip"
          ? { name, ok: true, skipped: true }
          : { name, ok: detail === undefined, detail };
    } catch (error) {
      result = {
        name,
        ok: false,
        detail: String(error instanceof Error ? error.message : error),
      };
    }
    results.push(result);
    log(result);
  };

  await runSplatTests(renderer, check);
  await runShTests(renderer, check);
  await runWgpuTests(renderer, check);
  await runRenderTests(renderer, check);
  await runSceneTests(renderer, check);
  await runProjectionTests(renderer, check);
  await runControlsTests(check);
  return results;
}
