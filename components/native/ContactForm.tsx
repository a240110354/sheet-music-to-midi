"use client";

import { useState, type FormEvent } from "react";
import type { UiStrings } from "@/lib/ui-strings";

// The contact form. It posts to the site's own Worker (POST
// /api/_site/contact), which stores the message in D1 and answers whether it
// was stored; the status line says so, in place, politely.
type SendState = "idle" | "sending" | "sent" | "failed";

export function ContactForm({ t }: { t: UiStrings }) {
  const [state, setState] = useState<SendState>("idle");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setState("sending");
    try {
      const response = await fetch("/api/_site/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: String(data.get("email") ?? ""),
          message: String(data.get("message") ?? ""),
        }),
      });
      if (!response.ok) throw new Error(`status_${response.status}`);
      setState("sent");
      form.reset();
    } catch {
      setState("failed");
    }
  }

  return (
    <form className="contact-form" data-shipsite-contact onSubmit={onSubmit} aria-label={t.contactFormRegion} noValidate={false}>
      <div className="field">
        <label htmlFor="contact-email">{t.contactEmailLabel}</label>
        <input
          id="contact-email"
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder={t.contactEmailPlaceholder}
        />
      </div>
      <div className="field">
        <label htmlFor="contact-message">{t.contactMessageLabel}</label>
        <textarea
          id="contact-message"
          name="message"
          rows={6}
          required
          placeholder={t.contactMessagePlaceholder}
        />
      </div>
      <div className="contact-actions">
        <button className="ss-primary" type="submit" disabled={state === "sending"} aria-busy={state === "sending"}>
          {state === "sending" ? t.contactSending : t.contactSend}
        </button>
        <p className="contact-status" data-shipsite-status role="status" aria-live="polite">
          {state === "sent" ? t.contactSent : state === "failed" ? t.contactFailed : ""}
        </p>
      </div>
    </form>
  );
}
