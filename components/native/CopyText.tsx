import type { ReactNode } from "react";

// Renders one frozen copy string, turning its [label](href) markdown links
// into real anchors. Everything else stays plain text; no HTML is injected,
// so a link can never smuggle markup into the page.
export function CopyText({ text }: { text: string }) {
  const nodes: ReactNode[] = [];
  const link = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = link.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(
      <a key={key} href={match[2]}>
        {match[1]}
      </a>,
    );
    key += 1;
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}
