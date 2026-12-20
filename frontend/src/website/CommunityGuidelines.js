import React, { useEffect } from 'react';
import './PrivacyPolicy.css';
import SiteFooter from './SiteFooter';

const EFFECTIVE_DATE = 'October 18, 2026';
const SUPPORT_EMAIL = 'social@flockcorp.com';
// Deliberately the same mailbox as SUPPORT_EMAIL.
const CHILD_SAFETY_EMAIL = SUPPORT_EMAIL;

// Googlebot renders JS and reads the rewritten value.
const DESCRIPTION = 'What you may not post on Flock, the zero-tolerance child safety policy, how to report or block, and what happens after a report.';

export default function CommunityGuidelines() {
  useEffect(() => {
    document.title = 'Community Guidelines | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
  }, []);

  return (
    <main className="pp">
      {/* The header carries tabIndex -1 so activating this moves focus with the scroll
          instead of leaving it behind here. */}
      <a className="pp-skip" href="#pp-content">Skip to the guidelines</a>

      {/* The arrow is decoration and must stay out of the link's accessible
          name, or it is announced as "left arrow flockcorp.com". */}
      <a href="/" className="pp-back">
        <span aria-hidden="true">&larr;</span> flockcorp.com
      </a>

      <header className="pp-header" id="pp-content" tabIndex={-1}>
        <h1>Community Guidelines</h1>
        <p className="pp-meta">Effective {EFFECTIVE_DATE}</p>
      </header>

      <section>
        <p>
          Flock is for coordinating real plans with friends. To keep it safe, everyone agrees
          to these guidelines. <strong>Flock has zero tolerance for objectionable content and
          abusive users.</strong> Breaking these rules can get your content removed and your
          account suspended or permanently banned.
        </p>
      </section>

      <section>
        <h2>Don't post or send</h2>
        <ul>
          <li>Harassment, bullying, threats, or targeted abuse.</li>
          <li>Hate speech or symbols attacking people based on protected characteristics.</li>
          <li>Sexually explicit or pornographic content, or unsolicited sexual advances.</li>
          <li>Violence, gore, or content that promotes self-harm.</li>
          <li>Illegal content, or content promoting illegal drugs, weapons, or activity.</li>
          <li>Spam, scams, phishing, or impersonation of other people or brands.</li>
          <li>Private or personal information about others without consent (doxxing).</li>
          <li>Anything that exploits or endangers minors (see below).</li>
        </ul>
      </section>

      <section>
        <h2>Child safety: zero tolerance (CSAE)</h2>
        <p>
          Flock has <strong>zero tolerance for child sexual abuse and exploitation (CSAE)</strong>,
          including any child sexual abuse material (CSAM), grooming, sextortion, or
          sexualization of minors. This is strictly prohibited anywhere on Flock.
        </p>
        <ul>
          <li>We remove CSAE content on actual knowledge and disable the responsible account.</li>
          <li>
            We report apparent CSAM to the National Center for Missing &amp; Exploited Children
            (NCMEC) and/or the relevant authorities, as required by law.
          </li>
          <li>
            Flock is intended for users 13 and older. Sign-up on our website asks for a year
            of birth, our server works out the age from it in the one way that can only count
            someone as younger, and anyone under 13 is refused an account. The iPhone app
            does not ask for a date of birth and relies on the App Store's 13+ age rating. We
            do not knowingly allow children under 13.
          </li>
          <li>
            Child-safety concerns can be reported any time to{' '}
            <a href={`mailto:${CHILD_SAFETY_EMAIL}`}>{CHILD_SAFETY_EMAIL}</a> (our designated
            child-safety point of contact) or in-app via Report.
          </li>
        </ul>
        <p>
          These standards align with the Tech Coalition's child-safety principles and apply
          regardless of whether children use the app.
        </p>
      </section>

      <section>
        <h2>How to report or block</h2>
        <p>
          Press and hold a message in a flock chat or a direct message and choose{' '}
          <strong>Report</strong>. The{' '}
          {/* ⋯ (U+22EF) is an icon rendered as a character. */}
          <strong>
            <span aria-hidden="true">⋯</span>
            <span className="pp-sr-only">More options</span>
          </strong>{' '}
          menu at the top of a direct
          message reports or blocks the person. You can also report from someone's profile,
          from a venue review, and from a guest's name on a plan.
        </p>
        <p>
          Blocking is mutual: a blocked account can't message you, add you, or see your
          content, and you won't see theirs. Blocking also ends the friendship if you had
          one, and unblocking does not restore it. You can see and undo your blocks in{' '}
          <strong>You</strong> &rarr; <strong>Blocked accounts</strong>. You can also email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
        </p>
      </section>

      <section>
        <h2>What happens after a report</h2>
        <p>
          Every report is reviewed and acted on promptly, typically by removing the violating
          content and ejecting the responsible user. Serious or repeated violations result in a permanent
          ban. If you think a ban was a mistake, email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> and a person will read it. Deleting a banned account does not lift the ban. Illegal content may be reported
          to the authorities.
        </p>
      </section>

      <section>
        <h2>Automatic screening</h2>
        <p>
          Reports aren't the only line of defense. Messages, captions, and the other text
          you type pass through a language filter before they're stored, and every photo is
          screened by Google's SafeSearch before anyone can see it. Animated images are
          refused, because a scan of the first frame says nothing about the rest. If a check
          fails, or if it cannot run at all, the content does not post.
        </p>
      </section>

      <section>
        <h2>Contact</h2>
        <p>
          General: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> &middot; Child safety:{' '}
          <a href={`mailto:${CHILD_SAFETY_EMAIL}`}>{CHILD_SAFETY_EMAIL}</a>.
        </p>
      </section>

      {/* The shared SiteFooter: legal links, the one real mailbox, and the
          copyright. It stays inside main.pp because .pp paints the page. */}
      <SiteFooter className="pp-footer" />
    </main>
  );
}
