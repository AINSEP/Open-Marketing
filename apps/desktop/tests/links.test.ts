import { expect, it } from "vitest";
import { routeLink } from "../src/links.js";

const origin = "http://127.0.0.1:43120";

it.each([
 ["http://127.0.0.1:43120/studio#settings", "stay"],
 ["https://openmarketing.app", "external"],
 ["http://example.com/x?y=1", "external"],
 ["http://127.0.0.1:43121/", "external"],
 ["http://u:p@127.0.0.1:43120/", "block"],
 ["mailto:a@b.co", "block"],
 ["file:///etc/hosts", "block"],
 ["javascript:alert(1)", "block"],
 ["", "block"],
 ["nonsense", "block"],
])("routes %s to %s", (url, expected) => {
 expect(routeLink({ url, origin })).toBe(expected);
});
