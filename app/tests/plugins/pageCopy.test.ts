import { expect, it } from "vitest";
import { hiddenAddress, withoutTags } from "../../src/plugins/pageCopy";

it("writes what looks like a tag in a stylesheet so the sanitizer keeps the sheet", () => {
  expect(withoutTags('/* a <p> */ .a{background:url("data:image/svg+xml,<svg></svg>")}')).toBe('/* a \\3c p> */ .a{background:url("data:image/svg+xml,\\3c svg>\\3c /svg>")}');
  expect(withoutTags("</style>")).toBe("\\3c /style>");
  expect(withoutTags("@media (400px<width<=700px){.a>b{color:red}}")).toBe("@media (400px< width<=700px){.a>b{color:red}}");
});

it("reads what Cloudflare took for an email address", () => {
  expect(hiddenAddress("8cfef9eaeaccbca2bdbba2b4")).toBe("ruff@0.17.8");
  expect(hiddenAddress("")).toBe("");
});
