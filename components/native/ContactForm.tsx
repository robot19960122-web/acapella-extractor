'use client';
import { useState, type FormEvent } from 'react';
import { Field, Fields, PrimaryAction } from '../Layout';
export function ContactForm() {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    setPending(true);
    setStatus('Sending your message…');
    try {
      const response = await fetch('/api/_site/contact', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      if (!response.ok || !(await response.json()).ok) {
        setStatus(response.status === 429 ? 'Too many messages. Please try again later.' : 'Your message was not saved. Please try again.');
        return;
      }
      form.reset();
      setStatus('Your message was saved. Thank you.');
    } catch { setStatus('Your message was not saved. Please try again.'); }
    finally { setPending(false); }
  }
  return <form data-shipsite-contact onSubmit={send}>
    <Fields>
      <Field label="Name (optional)" htmlFor="contact-name"><input id="contact-name" name="name" autoComplete="name" maxLength={120} /></Field>
      <Field label="Reply email" htmlFor="contact-email"><input id="contact-email" type="email" name="email" autoComplete="email" required maxLength={254} /></Field>
      <Field label="Message" htmlFor="contact-message"><textarea id="contact-message" name="message" required rows={5} maxLength={5000} /></Field>
      <PrimaryAction type="submit" disabled={pending}>Send message</PrimaryAction>
    </Fields>
    <p data-shipsite-status role="status" aria-live="polite">{status}</p>
  </form>;
}
