import React, { useEffect } from 'react';
import './PrivacyPolicy.css';
import SiteFooter from './SiteFooter';

const SUPPORT_EMAIL = 'social@flockcorp.com';

const READABLE = { color: 'var(--pp-ink-2)' };

const DESCRIPTION = 'Answers on signing in, notifications, location, deleting your account, how budget matching stays private, and what happens when you tap SOS.';

// The questions on the page, and its FAQPage markup.
const FAQ = [
  {
    q: "Why can't I sign in to Flock?",
    a: 'Check that the email matches the one you signed up with. If you signed up with Google '
      + 'or Apple, use the same button. A password account isn\'t created automatically. '
      + 'Still stuck? Email me with the email you tried.',
  },
  {
    q: 'Why am I not getting Flock notifications?',
    a: 'Open Settings, then Notifications, then Flock, and confirm Allow Notifications is on. On iOS, '
      + "also check that Focus modes aren't silencing them. Inside the app, go to You (the last tab) and "
      + 'check that Push notifications says On.',
  },
  {
    q: "Why isn't the map showing my location?",
    a: 'In Settings, go to Privacy & Security, then Location Services, then Flock, and set it to "While '
      + 'Using the App." If it\'s set to Never, the Discover map won\'t be able to center on you.',
  },
  {
    q: 'How do I delete my account?',
    a: "Open Flock, go to the You tab, tap Delete account, then type DELETE to confirm. You'll "
      + 'also enter your password (or sign in again if you use Apple or Google) so nobody else '
      + 'can delete your account from a borrowed phone. This immediately and permanently '
      + 'removes your account, messages, flocks you created, friend connections, and personal '
      + "info. If you can't sign in to delete it yourself, email me from the address on the "
      + "account and I'll do it.",
  },
  {
    q: 'How does the budget feature stay anonymous?',
    a: 'The app server never sends individual budget amounts back to the group. It only sends '
      + 'the aggregate ceiling, the submission count, and whether everyone has submitted. No member '
      + '(including the flock creator) sees what you personally entered.',
  },
  {
    q: 'What happens when I tap SOS?',
    a: 'Your trusted contacts (the You tab, then SOS and safety, then Trusted contacts) get an email with the time '
      + 'and, when your phone can find it, your location. People who, like you, have accepted '
      + 'a confirmed plan that starts within twelve hours of the alert also get an alert in the '
      + 'app, with the same location when there is one, unless they are banned or one of you '
      + 'has blocked the other. Add at least one contact before you need it.',
  },
  {
    q: 'How do I report a bug or suggest a feature?',
    a: `Email ${SUPPORT_EMAIL} with "Bug" or "Feature" `
      + 'in the subject. I go through them every week.',
  },
];

const FAQ_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  '@id': 'https://www.flockcorp.com/support#faq',
  mainEntity: FAQ.map(({ q, a }) => ({
    '@type': 'Question',
    name: q,
    acceptedAnswer: { '@type': 'Answer', text: a },
  })),
};

export default function SupportPage() {
  useEffect(() => {
    document.title = 'Support and common questions | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);

    const script = document.createElement('script');
    script.type = 'application/ld+json';
    script.text = JSON.stringify(FAQ_SCHEMA);
    document.head.appendChild(script);
    return () => { script.remove(); };
  }, []);

  return (
    <main className="pp">
      {/* The header carries tabIndex -1 so activating this moves focus with the scroll
          instead of leaving it behind here. */}
      <a className="pp-skip" href="#pp-content">Skip to the main content</a>

      <a href="/" className="pp-back" style={READABLE}>
        <span aria-hidden="true">&larr;</span> flockcorp.com
      </a>

      <header className="pp-header" id="pp-content" tabIndex={-1}>
        <h1>Support</h1>
      </header>

      <section>
        <h2>Contact</h2>
        <p>
          The fastest way to reach me is email:{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
        </p>
        <p>
          Please include the email on your account, your device (iPhone model + iOS version, or Android model
          + version), and a short description of what you were doing when the issue happened.
          Screenshots help.
        </p>
      </section>

      <section>
        <h2>Common questions</h2>

        {FAQ.map(({ q, a }) => {
          const [before, after] = a.split(SUPPORT_EMAIL);
          return (
            <React.Fragment key={q}>
              <h3>{q}</h3>
              <p>{before}{after && <><a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>{after}</>}</p>
            </React.Fragment>
          );
        })}
      </section>

      <section>
        <h2>Privacy</h2>
        <p>
          Read the <a href="/privacy">Privacy Policy</a> for details on what Flock collects
          and how it is used.
        </p>
      </section>

      <SiteFooter className="pp-footer" linkStyle={READABLE}>
        <p>
          Flock &middot; <a href="/" style={READABLE}>flockcorp.com</a>
        </p>
      </SiteFooter>
    </main>
  );
}
