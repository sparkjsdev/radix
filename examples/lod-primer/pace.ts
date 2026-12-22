// Keeps the page's frames going through a long loop on this thread

// A function for the loop to await every few thousand turns: it waits for the
// next task once a few milliseconds have passed since the last wait
export function pacer() {
  let since = performance.now();
  return async () => {
    if (performance.now() - since > 5) {
      await new Promise((resolve) => setTimeout(resolve));
      since = performance.now();
    }
  };
}
