export * from "../browser/helpers.js";

export type Check = (
  name: string,
  fn: () => Promise<string | undefined | "skip">,
) => Promise<void>;
