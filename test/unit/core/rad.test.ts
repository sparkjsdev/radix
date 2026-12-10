import { RadFile } from "@sparkjsdev/radix/core";
import { check, closeSplats, fileSource, sameTree } from "./helpers.js";

check("RAD round trip in several chunks, with the LoD tree", async () => {
  const source = fileSource(70000, true);
  const file = await RadFile.write(source, { chunkSize: 30000 });
  const { splats: loaded } = await RadFile.read(file);
  return (
    closeSplats(source, loaded, {
      center: 1e-4,
      ln: 2 ** -9,
      rgb: 2 / 255,
      opacity: 1 / 128,
      degrees: 0.1,
    }) ?? sameTree(source, loaded)
  );
});
