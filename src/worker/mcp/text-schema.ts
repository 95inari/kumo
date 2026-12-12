import { z } from "zod";

// Text that replace_text matches against; U+FFFC marks an embedded non-text object in a block.
// Checked with refine() rather than regex(): the JSON Schema `pattern` would carry a `￼`
// escape, which Go's RE2 (used by some MCP clients) rejects, breaking the whole toolbox.
export const replaceBefore = z.string().min(1).max(4000)
  .refine((s) => !s.includes("￼"), "Text must not contain the object replacement character (U+FFFC).");
