import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { DocPage } from "./DocPage";
import type { NativeRouteProps } from "./registry";

// The terms of service: the document layout under the site chrome,
// rendered from content/terms.json in its own order.
export default function TermsPage({ content, config }: NativeRouteProps) {
  return (
    <>
      <SiteHeader config={config} />
      <DocPage content={content} config={config} />
      <SiteFooter config={config} />
    </>
  );
}
