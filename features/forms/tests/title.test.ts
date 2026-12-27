import { expect, it } from "vitest";
import { context, createFixture, publication } from "./fixtures.js";

it.each(["memory", "sql"] as const)("keeps a readable form title through publish and listing (%s)", async kind => {
  const fixture = createFixture({ kind });
  try {
    const titled = { ...publication({}), title: "Spring sign-up" };
    expect(await fixture.service().publish({ context, publication: titled })).toEqual({ ok: true, value: titled });
    expect(await fixture.service().listPublished({ context })).toEqual({ ok: true,
      value: [{ slug: "lead", publicationId: "publication-one", fieldCount: 3, title: "Spring sign-up" }] });
  } finally { fixture.close(); }
});
