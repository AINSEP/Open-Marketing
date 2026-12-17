/** Decide what a link or popup request from the Studio window does. Pure; electron-host applies it. */
import { isExternalBrowserUrl, isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";

export type LinkRoute = "stay" | "external" | "block";

/** Same-origin stays in the app, http(s) elsewhere goes to the default browser, everything else is blocked.
 * @example routeLink({ url: "https://openmarketing.app", origin: "http://127.0.0.1:43120" }) // "external"
 * @complexity O(n) in URL length.
 */
export function routeLink(required: { url: string; origin: string }): LinkRoute {
 if (isSameOrigin({ candidate: required.url, reference: required.origin })) {
  const url = new URL(required.url);
  return url.username || url.password ? "block" : "stay";
 }
 return isExternalBrowserUrl({ raw: required.url }) ? "external" : "block";
}
