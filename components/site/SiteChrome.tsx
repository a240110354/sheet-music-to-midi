"use client";

// The site's chrome: the header and footer every page renders.
//
// Header: the brand mark on the left, the nav links grouped close together,
// the account area at the right end, and on a phone a menu button that opens
// one drawer with every page plus the account. The nav links carry
// aria-current="page" on the page they open. Footer: the config's footer
// groups as columns, then the small print.
//
// Every word comes from lib/ui-strings.ts or the site config; nothing here
// is a literal a visitor reads.

import { useEffect, useId, useState } from "react";
import { usePathname } from "next/navigation";
import { AccountArea } from "@/components/AccountArea";
import { SiteEvents } from "@/components/SiteEvents";
import { formatMessage, uiStringsFor } from "@/lib/ui-strings";
import type { SiteConfig } from "@/lib/site-config";

type NavLink = { label: string; href: string };

const normalize = (path: string): string => {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
};

export function SiteHeader({ config }: { config: SiteConfig }) {
  const t = uiStringsFor(config.language);
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const menuId = useId();

  useEffect(() => { setOpen(false); }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open]);

  const here = normalize(pathname ?? "/");
  const isCurrent = (href: string) => normalize(href) === here;

  const drawerLinks: NavLink[] = [];
  const seen = new Set<string>();
  for (const link of [...config.nav, ...(config.footerGroups ?? []).flatMap((group) => group.links)]) {
    const key = normalize(link.href);
    if (!seen.has(key)) { seen.add(key); drawerLinks.push(link); }
  }

  return (
    <>
      <a className="skip-link" href="#main">{t.skipToContent}</a>
      <header className="site-header">
        <div className="site-header-row">
          <a className="site-brand" href="/" aria-label={config.brandName}>
            {config.brandLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={config.brandLogo} alt="" width={30} height={30} />
            ) : null}
            <span>{config.brandName}</span>
          </a>
          <nav className="site-nav" aria-label="Main">
            {config.nav.map((link) => (
              <a key={link.href} href={link.href} aria-current={isCurrent(link.href) ? "page" : undefined}>
                {link.label}
              </a>
            ))}
          </nav>
          <div className="site-header-end">
            {config.freeFirstLaunch?.deferred?.includes("google_sign_in") ? null : (
              <AccountArea className="site-account" />
            )}
            <button
              type="button"
              className="site-menu-btn"
              aria-expanded={open}
              aria-controls={menuId}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? t.menuClose : t.menuOpen}
            </button>
          </div>
        </div>
        {open ? (
          <div id={menuId} className="site-menu">
            <nav className="site-menu-nav" aria-label="Pages">
              {drawerLinks.map((link) => (
                <a key={link.href} href={link.href} aria-current={isCurrent(link.href) ? "page" : undefined}>
                  {link.label}
                </a>
              ))}
            </nav>
            {config.freeFirstLaunch?.deferred?.includes("google_sign_in") ? null : (
              <AccountArea layout="list" />
            )}
          </div>
        ) : null}
      </header>
      <SiteEvents />
    </>
  );
}

export function SiteFooter({ config }: { config: SiteConfig }) {
  const t = uiStringsFor(config.language);
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="site-footer-grid">
        {(config.footerGroups ?? []).map((group) => (
          <div key={group.title} className="site-footer-group">
            <p className="site-footer-title">{group.title}</p>
            <ul>
              {group.links.map((link) => (
                <li key={link.href}>
                  <a href={link.href}>{link.label}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="site-footer-note">
        <p>{config.footerNote}</p>
        <p>{formatMessage(t.footerRights, { year })}</p>
      </div>
    </footer>
  );
}
