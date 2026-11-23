import { expect, test } from "@playwright/test";
import { findNoteAnchor } from "../lib/note-context";

test.describe("canonical note anchor context", () => {
  test("resolves a unique heading and returns bounded plain text context", () => {
    const result = findNoteAnchor(
      "Before\n## Garden <script>\nAfter\n",
      "Garden-script",
    );
    expect(result.status).toBe("resolved");
    expect(result.lineNumber).toBe(2);
    expect(result.context).toEqual([
      "Before",
      "## Garden <script>",
      "After",
      "",
    ]);
  });

  test("does not guess duplicate headings or missing blocks", () => {
    expect(findNoteAnchor("# Same\nOne\n# Same\nTwo\n", "Same").status).toBe(
      "ambiguous",
    );
    expect(findNoteAnchor("Paragraph\n", "^missing").status).toBe("missing");
  });

  test("resolves a unique block marker", () => {
    const result = findNoteAnchor(
      "A\nThe exact block ^block-7\nB\n",
      "^block-7",
    );
    expect(result.status).toBe("resolved");
    expect(result.line).toBe("The exact block ^block-7");
  });
});
