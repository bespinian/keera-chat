import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { imageTypes, maxFileBytes, maxFiles, maxImages } from "../assets/limits.js";

test("the limits agree with the server's", () => {
  const want = JSON.parse(readFileSync(new URL("../../chat/testdata/limits.json", import.meta.url), "utf8"));
  assert.deepEqual(
    { image_types: imageTypes, max_images: maxImages, max_files: maxFiles, max_file_bytes: maxFileBytes },
    want,
  );
});
