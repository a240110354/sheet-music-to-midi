import { SiteFooter, SiteHeader } from "../site/SiteChrome";

import { DocPage } from "./DocPage";
import type { NativeRouteProps } from "./registry";

// The refund policy: the document layout under the site chrome, rendered
// from content/refund.json in its own order.
export default function RefundPage({ content, config }: NativeRouteProps) {
  return (
    <>
      <SiteHeader config={config} />
      <DocPage content={content} config={config} />
      <SiteFooter config={config} />
    </>
  );
}
