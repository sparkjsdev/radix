// Errors show only the file name, since a signed URL's token may be in its query or path
export const fileName = (url: string) =>
  url
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .split("/")
    .pop()!;

// Marks an error that no retry mends, so that a pager does not load its chunk again
export const fatal = (error: unknown) =>
  Object.assign(error instanceof Error ? error : new Error(String(error)), {
    fatal: true,
  });
