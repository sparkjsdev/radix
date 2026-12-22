// The check the e2e tests run on each part of a lesson (test/e2e/examples.spec.ts):
// the part shows what it teaches, with no error, its screen has its heading,
// and a sheet with views draws its world
export interface LessonState {
  error?: string;
  // What the lesson shown still waits for
  waiting(): string | undefined;
  heading(): string;
  // The splats the world draws, or nothing on a sheet without views
  splats(): number | undefined;
}

// The time a lesson has for all of its parts, in milliseconds: less than the
// e2e test's own limit, so that a part that does not come ends with why
export const LESSON_MS = 180_000;

// Checks the part shown, until a time on the page's clock
export async function checkLesson(
  state: LessonState,
  deadline = performance.now() + LESSON_MS,
): Promise<{ ok: boolean; reason: string }> {
  for (;;) {
    if (state.error) {
      return { ok: false, reason: `the page failed: ${state.error}` };
    }
    const waiting = state.waiting();
    if (!waiting) {
      break;
    }
    if (performance.now() > deadline) {
      return {
        ok: false,
        reason: `still waiting for ${waiting} at the lesson's time limit`,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (state.heading() === "") {
    return { ok: false, reason: "the screen has no heading" };
  }
  if (state.splats() === 0) {
    return { ok: false, reason: "the world draws no splat" };
  }
  return { ok: true, reason: "" };
}
