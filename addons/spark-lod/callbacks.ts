// Calls an app's callback. What it throws is logged, and the caller goes on.
export function guard(name: string, call: () => void) {
  try {
    call();
  } catch (error) {
    console.error(`${name} threw:`, error);
  }
}
