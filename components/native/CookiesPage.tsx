import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { DocPage } from "./DocPage";
import type { NativeRouteProps } from "./registry";

// The cookie policy: the document layout under the site chrome, rendered
// from content/cookies.json in its own order.
export default function CookiesPage({ content, config }: NativeRouteProps) {
  return (
    <>
      <SiteHeader config={config} />
      <DocPage content={content} config={config} />
      <SiteFooter config={config} />
    </>
  );
}
