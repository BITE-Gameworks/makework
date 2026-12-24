import { expect, it } from "vitest";
import { withoutTags } from "../../../../src/plugins/builtin/bookmarks/page";

it("writes what looks like a tag in a stylesheet so the sanitizer keeps the sheet", () => {
  expect(withoutTags('/* a <p> */ .a{background:url("data:image/svg+xml,<svg></svg>")}')).toBe('/* a \\3c p> */ .a{background:url("data:image/svg+xml,\\3c svg>\\3c /svg>")}');
  expect(withoutTags("</style>")).toBe("\\3c /style>");
  expect(withoutTags("@media (400px<width<=700px){.a>b{color:red}}")).toBe("@media (400px< width<=700px){.a>b{color:red}}");
});
