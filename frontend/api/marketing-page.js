'use strict';

// ---------------------------------------------------------------------------
// /api/marketing-page - static HTML for AI and answer-engine crawlers.
//
// WHY THIS EXISTS
// flockcorp.com is a client-rendered React app, and the AI crawlers that decide
// whether Flock is "the answer" when someone asks an assistant for an app to
// plan things with friends do not execute JavaScript. The 2026-08-14 audit
// (seo-audit/findings/geo.md) issued live requests as ten of them: every one
// received the empty 2.9 KB CRA shell. llms.txt and the JSON-LD in
// public/index.html describe the site; this function IS the site for those
// crawlers. It serves a full static HTML rendering of the five marketing
// routes (/, /about, /support, /privacy, /terms), reached through a
// user-agent-conditional redirect and two rewrites in vercel.json - the same
// pattern api/invite-preview.js already ships for link-preview bots on
// /i/<token>, plus one extra hop on "/" that the wiring note below explains.
// Humans keep getting the React app at the same URLs.
//
// WHY THIS IS NOT CLOAKING, AND WHAT KEEPS IT THAT WAY
// Serving a bot different bytes is only legitimate while the CONTENT is the
// content a rendering human sees. Three design decisions hold that line:
//
//   1. The copy below is not written here. Every block in PAGE_BLOCKS is the
//      extracted text of the same React components humans render, produced by
//      ReactDOMServer over src/website/*.js. It is a strict subset: what is
//      excluded is navigation chrome, form controls, and the three synthetic
//      illustrations (the dead-group-chat mock, the example bill split, the
//      example SOS email), so the bot document can never quote example
//      numbers as if they were real data. Nothing is in this file that is not
//      on the rendered page.
//
//   2. src/__tests__/aiCrawlerSurface.test.js re-renders the five components
//      on every test run, re-extracts the blocks with the same rules, and
//      requires DEEP EQUALITY with PAGE_BLOCKS, plus equality of title and
//      description with what each page's own useEffect writes. The moment
//      marketing copy drifts, that suite goes red and the jest diff shows the
//      exact sentence to update here. Divergence cannot ship quietly.
//
//   3. The user-agent list deliberately EXCLUDES Googlebot, Bingbot and
//      Applebot. All three execute JavaScript and already see the rendered
//      site, and they are the crawlers whose owners police cloaking. Only
//      agents that cannot render the SPA at all get this document, and they
//      get the same claims in the same order.
//
// THE vercel.json WIRING (documented here because vercel.json is validated
// against Vercel's own schema and can carry no comments; same arrangement as
// api/invite-preview.js).
//
//   It is THREE rules, not two, and the third one is the whole reason the
//   other two work. One bot-only redirect, then two rewrites that sit between
//   the /i/:token invite rules and the SPA fallback:
//
//     redirect  /            + AI user-agent -> /landing        (302)
//     rewrite   /landing     + AI user-agent -> /api/marketing-page?page=home
//     rewrite   /:page(about|support|privacy|terms)
//                            + AI user-agent -> /api/marketing-page?page=:page
//
//   WHY "/" IS A REDIRECT AND NOT A REWRITE. Vercel gives "precedence to the
//   filesystem prior to rewrites being applied" (project-configuration docs),
//   and "/" resolves to the built index.html at the filesystem stage, so a
//   REWRITE on "/" never fired and crawlers hitting the home page got the empty
//   CRA shell. Measured against production, not reasoned about. Redirects run
//   ahead of the filesystem, so the bot is sent to /landing - which is not a
//   file - and the rewrite there catches it. Shipped 2026-09-04.
//
//   Cloudflare Pages, which serves the site now, has no such limit:
//   functions/_middleware.js answers "/" with this document directly. The
//   redirect below describes vercel.json only.
//
//   It is 302, not 301, because "/" is the canonical home page for humans and
//   a permanent redirect is a statement about the URL rather than about this
//   one request. /landing carries a canonical Link header pointing back at "/"
//   for the same reason, and /api/marketing-page carries X-Robots-Tag: noindex
//   so the function's own address is never the indexed copy. The four subpage
//   routes are not files and rewrite without any of this.
//
//   The user-agent list is duplicated by hand across all three rules, because
//   vercel.json has no variables. aiCrawlerSurface.test.js asserts the three
//   copies are identical, that the redirect exists and is non-permanent, and
//   that the rewrites sit after the invite rules and before the SPA fallback.
//   AFTER ANY DEPLOY THAT TOUCHES ROUTING, VERIFY BOTH ARMS:
//     curl -A "GPTBot" -L https://www.flockcorp.com/       (want: this document)
//     curl -A "GPTBot" https://www.flockcorp.com/about     (want: this document)
//
// THE RULES THIS FILE IS HELD TO (same charter as invite-preview.js)
//   1. Never return a non-200 and never throw out of the handler. A crawler
//      that caches a failure repeats it in an answer index for weeks.
//   2. esc() every interpolated value. The copy is our own, but the rule is
//      cheaper than the exception.
//   3. Every claim served must be true of the shipping product. This is
//      enforced transitively: the source pages are claim-audited (see
//      landingPageClaims.test.js, legalPagesMatchCode.test.js) and this file
//      is pinned to the source pages.
//   4. No fabricated popularity. No ratings, counts, reviews, or invented
//      third-party mentions, in the copy or in the JSON-LD (DESIGN-STANDARD
//      section M). The credibility claims are the honors /about lists under
//      Honors, served here in the same words; the JSON-LD `award` repeats the
//      DECA one (aboutCompetitions.test.js).
//
// TO REGENERATE PAGE_BLOCKS after a copy change in src/website:
//   cd frontend && CI=true npx react-scripts test --watchAll=false \
//     --testPathPattern=aiCrawlerSurface
//   The failing diff prints the freshly extracted blocks next to these; update
//   the strings here to match. The extraction rules live in that test file.
// ---------------------------------------------------------------------------

const CANONICAL_HOST = 'https://www.flockcorp.com';
// ?v= is the first 8 hex digits of og-image.png's sha256, so a regenerated
// card is a URL no cache holds yet (public/index.html says why; the same
// URL is there and in invite-preview.js, held to the file by
// ogImageCopy.test.js).
const OG_IMAGE = CANONICAL_HOST + '/og-image.png?v=b3512f5c';
const OG_IMAGE_ALT = 'Flock. Nurturing friendship, one flock at a time.';
const CONTACT_EMAIL = 'social@flockcorp.com';

// Title and description per route mirror what each React page writes via its
// own useEffect (document.title + the meta description rewrite). The drift
// test asserts these strings appear verbatim in the corresponding source file.
const PAGE_META = {
  home: {
    path: '/',
    title: 'Flock | Nurturing friendship, one flock at a time',
    description: 'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life.',
  },
  about: {
    path: '/about',
    title: 'About Flock: Jayden Bansal and Asad Ali | Flock',
    description: 'Flock brings friends together and venues to life. It is made by Jayden Bansal (Solo Technical Founder & CEO) and Asad Ali (Growth & Competitions Lead).',
  },
  support: {
    path: '/support',
    title: 'Support and common questions | Flock',
    description: 'Answers on signing in, notifications, location, deleting your account, how budget matching stays private, and what happens when you tap SOS.',
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy Policy | Flock',
    description: 'What Flock collects, what Birdie and Roost send to Google, how location and photos are handled, what venue sensors do not send, and how to delete it all.',
  },
  terms: {
    path: '/terms',
    title: 'Terms of Service and EULA | Flock',
    description: 'The terms and EULA for Flock: age, acceptable use, reporting and blocking, your content, venue and Roost terms, subscriptions, and what we do not promise.',
  },
};

// Extracted from the rendered React pages. DO NOT EDIT BY HAND unless the
// drift test told you to; see the regeneration note in the header.
const PAGE_BLOCKS = {
  home: [
    ["h1", "Nurturing friendship, one flock at a time."],
    ["p", "Flock is an app that helps a group of friends finalize plans by integrating artificial intelligence & industry-leading features while providing venues with insights into consumer demand."],
    ["p", "Now on the App Store"],
    ["p", "Want to know the code?"],
    ["h2", "See how busy it will be before anyone leaves."],
    ["p", "Search any place below. Where Flock knows a place’s usual week, its crowd model, Starling, forecasts how far each hour will run above or below that week, based on things like the weather and the venues nearby. Everywhere else, Flock goes by what’s typical for that kind of place. Packed? It suggests a quieter spot nearby."],
    ["h2", "Everyone said yes. Then the chat went quiet."],
    ["p", "The same Friday in Flock takes five steps, and nobody has to carry it."],
    ["p", "Thursday, 4:10 PM"],
    ["h3", "the maintainer starts a flock."],
    ["p", "Friday Night Crew, 8 o’clock, four friends invited. Anyone without the app joins from a link (budget too), no account needed."],
    ["p", "Thursday, 6:30 PM"],
    ["h3", "Three places go to a vote."],
    ["p", "Nick asks Birdie for somewhere cheaper, the way you’d ask a friend who knows the city, and drops its pick in the chat. Birdie is AI, and it runs on Google Gemini."],
    ["p", "Friday, noon"],
    ["h3", "The budgets come in privately."],
    ["p", "Everyone types what they can spend. The group only ever sees one number, rounded down, and the places Flock suggests stay under it."],
    ["p", "Friday, 7:15 PM"],
    ["h3", "“Still in?”"],
    ["p", "Before the deadline, the chat asks who’s still in. All five say yes, and one last crowd check shows The Copper Finch filling up."],
    ["p", "Saturday morning"],
    ["h3", "Asad paid, so Flock splits it."],
    ["p", "$142.60 with the tip comes to $28.52 each."],
    ["p", "Every step, and a three-minute video of the app, is on How it works."],
    ["h2", "If something goes wrong, two taps tell your people where you are."],
    ["p", "Sharing your live location with the flock is optional, and off until you turn it on. SOS is a separate button."],
    ["h3", "Who hears"],
    ["p", "Your trusted contacts, by email. Anyone on a confirmed plan with you that starts within twelve hours either side gets an alert in the app."],
    ["h3", "What they get"],
    ["p", "Your name, the time, a map link if your phone has a fix, and how accurate that fix is. A fix that comes in late follows as an update."],
    ["h3", "When you’re OK"],
    ["p", "Tap “Tell them I’m OK” and everyone it reached gets the all clear."],
    ["h3", "What it won’t do"],
    ["p", "Call 911 for you. That’s why it’s the first button on the sheet."],
    ["li", "No background tracking, ever"],
    ["li", "Report and block on any message or profile"],
    ["h2", "Run a bar or a restaurant?"],
    ["p", "Once your venue is verified, a free account shows which flocks have you in their vote this week, and you can put a deal on your venue’s card while they decide."],
    ["h2", "Free for your friend group."],
    ["p", "Planning with your friends is free, with no ads. Venues are where Flock will make its money."],
    ["h3", "Free"],
    ["li", "Unlimited flocks and friends"],
    ["li", "Venue voting and group chat"],
    ["li", "Crowd levels"],
    ["li", "Budget matching and bill splitting"],
    ["li", "SOS and trusted contacts"],
    ["h3", "For verified venues"],
    ["li", "See the flocks with you in their vote"],
    ["li", "Put deals on your card"],
    ["li", "List your events there too"],
    ["li", "Reply to reviews from people who went"],
    ["p", "Already have a venue account? Sign in"],
    ["h2", "Give the next plan a fighting chance."],
    ["p", "Flock is on the App Store, free for iPhone."],
    ["p", "No iPhone? Flock runs in your browser too. Create your account."],
  ],
  about: [
    ["h1", "About Flock"],
    ["p", "Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life. Friends use it to turn group-chat plans into real nights out: they vote on where to go, share what they can spend without anyone else seeing it, and see how busy a place will be before they arrive. Restaurants and bars use it to see when groups are coming and post deals to fill their slow nights. Flock already has about 100 users and 10 venues on board, and it’s live on the App Store and at flockcorp.com."],
    ["p", "Jayden Bansal and Asad Ali make it, as Flock Social LLC, a Pennsylvania company."],
    ["h2", "How it started"],
    ["p", "Flock exists because the group chat kept killing perfectly good Friday nights."],
    ["p", "Someone suggests a place. A few people react, nobody commits, and by the time the group agrees, the spot is packed or the night is gone. Jayden Bansal started building Flock in December 2025 to give a group one place to make the plan instead."],
    ["p", "In Flock a group starts a flock, votes on where to go and sees how busy each place will be before anyone leaves, from Starling, Flock’s crowd forecast model. Each person can set a budget, and the group sees only one rounded-down number. Birdie, Flock’s assistant, suggests places that fit, and the bill splits in the app at the end of the night."],
    ["p", "Asad Ali joined in August 2026 to grow it and take it to competitions. The timeline below has the rest, from the first website to the App Store."],
    ["h2", "Who makes it"],
    ["h3", "Jayden Bansal"],
    ["p", "LinkedIn"],
    ["p", "Solo Technical Founder & CEO"],
    ["p", "An 11th grader in Pennsylvania who started Flock and builds all of it, from the app to the Flux sensor."],
    ["p", "That covers the iPhone app and the website, Birdie, Starling, and Owl, the model inside Flux that counts people from heat. He also published Flock’s research on forecasting crowds and counting people, in two papers."],
    ["h3", "Asad Ali"],
    ["p", "LinkedIn"],
    ["p", "Growth & Competitions Lead"],
    ["p", "On Flock since late August 2026."],
    ["p", "He leads Flock’s growth and its competition entries. With the maintainer he took Flock into the Conrad Challenge’s Innovation Stage and is entering DECA’s Start-Up Business Plan and the Diamond Challenge. He also tests the app the way a new user would."],
    ["h2", "Timeline"],
    ["li", "It started December 2025 the maintainer began building Flock, an app for making plans with friends."],
    ["li", "First win Early 2026 Flock’s Innovation Plan took 1st place at the Pennsylvania DECA state conference."],
    ["li", "Changed course June 2026 The iPhone app was rebuilt on the web app’s code, so one Flock runs everywhere, and the first build reached TestFlight."],
    ["li", "Went live August 2026 flockcorp.com went live, with Starling, Flock’s crowd forecast model, forecasting in the app."],
    ["li", "Grew August 2026 Asad Ali joined as growth and competitions lead."],
    ["li", "Became a company September 2026 Flock Social LLC formed in Pennsylvania."],
    ["li", "Built hardware September 2026 The first Flux sensor ran: a box that counts the people in a room without sending a picture."],
    ["li", "Published October 2026 Flock published its research paper on forecasting crowds and counting people."],
    ["li", "Launched November 2026 Flock is on the App Store."],
    ["li", "Recognized November 2026 2nd place in the Technology category and the Rising Entrepreneur Award at LionCage, Penn State Great Valley."],
    ["li", "Named a finalist November 2026 Flock was named one of 10 finalists, out of 482 applications, in AwardX International, an entrepreneurship competition run by LaunchX."],
    ["li", "Won seed money December 2026 Flock took 3rd place and $500 in seed money in the Fall 2026 Innovator Competition, run by the Jacobson Institute at the University of Iowa."],
    ["h2", "Honors"],
    ["li", "December 16, 2026 3rd place and $500 in seed money in the Fall 2026 Innovator Competition, run by the Jacobson Institute at the University of Iowa."],
    ["li", "November 25, 2026 One of 10 finalists, out of 482 applications from more than 60 countries, in the 2026 AwardX International Entrepreneurship Competition, run by LaunchX."],
    ["li", "November 6, 2026 2nd place in the Technology category and the Rising Entrepreneur Award at the LionCage Pitch Competition, Penn State Great Valley."],
    ["li", "2026 1st place in Innovation Plan at Pennsylvania DECA States."],
    ["h2", "Competitions"],
    ["p", "Where Flock competes."],
    ["h3", "Start-Up Business Plan"],
    ["p", "DECA"],
    ["p", "By Jayden Bansal and Asad Ali (Growth & Competitions Lead)"],
    ["p", "Entering, December 2026"],
    ["h3", "Diamond Challenge"],
    ["p", "University of Delaware Horn Entrepreneurship"],
    ["p", "By Jayden Bansal and Asad Ali (Growth & Competitions Lead)"],
    ["p", "Entering, January 2027"],
    ["h3", "Blue Ocean Competition"],
    ["p", "Blue Ocean Student Entrepreneurs"],
    ["p", "By Jayden Bansal"],
    ["p", "Entering, February 2027"],
    ["h3", "Jacobson Innovator Competition"],
    ["p", "University of Iowa"],
    ["p", "By Jayden Bansal"],
    ["p", "Pitched at the finale, December 16, 2026"],
    ["h3", "AwardX International"],
    ["p", "LaunchX"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted November 13, 2026"],
    ["h3", "LionCage"],
    ["p", "Penn State Great Valley LaunchBox"],
    ["p", "By Jayden Bansal"],
    ["p", "Pitched at the finale, November 6, 2026"],
    ["h3", "2027 Global Health Challenge"],
    ["p", "MIT Solve"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted November 2026"],
    ["h3", "Student Impact Challenge"],
    ["p", "SXSW EDU"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted October 2026"],
    ["h3", "High School Entrepreneurship and AI Video Pitch"],
    ["p", "Stevens Institute of Technology"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted October 2026"],
    ["h3", "Congressional App Challenge"],
    ["p", "U.S. House of Representatives"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted October 2026"],
    ["h3", "Pirates Pitch for High School Students"],
    ["p", "Seton Hall University"],
    ["p", "By Jayden Bansal"],
    ["p", "Submitted October 2026"],
    ["h3", "Conrad Challenge"],
    ["p", "Space Center Houston"],
    ["p", "By Jayden Bansal and Asad Ali (Growth & Competitions Lead)"],
    ["p", "Accepted into the Innovation Stage, October 2026"],
    ["h2", "Where things stand"],
    ["p", "Flock is on the App Store for iPhone, and the web app is live at flockcorp.com."],
    ["p", "Venues can make a free account, and Roost, the paid plan for venues, is sold in the venue dashboard. There’s a paid plan for people too, Flock Pro, with more Birdie, more crowd forecasts and crowd alerts, on sale on this site since November 13, 2026. Buying it here unlocks it in the iPhone app too."],
    ["p", "Flux, a sensor that counts the people in a room, was tested on research footage. Testing in real venues comes next. Starling, Flock’s crowd model, makes the number on a venue’s card wherever Flock knows the venue’s usual week. With live readings, Flock’s forecast landed within 10 points of the real reading 55% of the time on 119,939 readings, against 31% for the popular-times chart. Without them Starling runs about level with the chart, with a smaller average miss."],
    ["h2", "Get in touch"],
    ["p", "Email social@flockcorp.com about anything, venues included. The pitch and anything new go up on our YouTube channel."],
    ["p", "Flock Social LLC is not affiliated with Flock Safety or its license plate cameras."],
    ["p", "The cartoon avatars Flock can make for you are drawn with the open-source DiceBear library, from artwork by Lisa Wischofsky (Adventurer) and Draftbit (Personas), both under CC BY 4.0, Pablo Stanley (Avataaars and Bottts), and DiceBear (Pixel Art, CC0)."],
  ],
  support: [
    ["h1", "Support"],
    ["h2", "Contact"],
    ["p", "The fastest way to reach me is email: social@flockcorp.com"],
    ["p", "Please include the email on your account, your device (iPhone model + iOS version, or Android model + version), and a short description of what you were doing when the issue happened. Screenshots help."],
    ["h2", "Common questions"],
    ["h3", "Why can't I sign in to Flock?"],
    ["p", "Check that the email matches the one you signed up with. If you signed up with Google or Apple, use the same button. A password account isn't created automatically. Still stuck? Email me with the email you tried."],
    ["h3", "Why am I not getting Flock notifications?"],
    ["p", "Open Settings, then Notifications, then Flock, and confirm Allow Notifications is on. On iOS, also check that Focus modes aren't silencing them. Inside the app, go to You (the last tab) and check that Push notifications says On."],
    ["h3", "Why isn't the map showing my location?"],
    ["p", "In Settings, go to Privacy & Security, then Location Services, then Flock, and set it to \"While Using the App.\" If it's set to Never, the Discover map won't be able to center on you."],
    ["h3", "How do I delete my account?"],
    ["p", "Open Flock, go to the You tab, tap Delete account, then type DELETE to confirm. You'll also enter your password (or sign in again if you use Apple or Google) so nobody else can delete your account from a borrowed phone. This immediately and permanently removes your account, messages, flocks you created, friend connections, and personal info. If you can't sign in to delete it yourself, email me from the address on the account and I'll do it."],
    ["h3", "How does the budget feature stay anonymous?"],
    ["p", "The app server never sends individual budget amounts back to the group. It only sends the aggregate ceiling, the submission count, and whether everyone has submitted. No member (including the flock creator) sees what you personally entered."],
    ["h3", "What happens when I tap SOS?"],
    ["p", "Your trusted contacts (the You tab, then SOS and safety, then Trusted contacts) get an email with the time and, when your phone can find it, your location. People who, like you, have accepted a confirmed plan that starts within twelve hours of the alert also get an alert in the app, with the same location when there is one, unless they are banned or one of you has blocked the other. Add at least one contact before you need it."],
    ["h3", "How do I report a bug or suggest a feature?"],
    ["p", "Email social@flockcorp.com with \"Bug\" or \"Feature\" in the subject. I go through them every week."],
    ["h2", "Privacy"],
    ["p", "Read the Privacy Policy for details on what Flock collects and how it is used."],
  ],
  privacy: [
    ["h1", "Privacy Policy"],
    ["p", "Effective December 8, 2026"],
    ["h2", "The short version"],
    ["li", "We collect what Flock needs to work: your account, your plans, your messages."],
    ["li", "Location is used only while you're using the app. Never in the background."],
    ["li", "We don't sell your information, we don't share it for advertising, and we don't run ads."],
    ["li", "Budget amounts are never shown to other people. The group only sees a shared ceiling."],
    ["li", "Photos you upload have their hidden camera data, including any GPS fix, removed before we store them."],
    ["li", "Two features send text to Google's Gemini: Birdie, the assistant in the app, and Roost, the advisor for venue owners. Each has its own paragraph below saying exactly what leaves."],
    ["li", "A venue can install a Flock sensor at its door. It counts bodies and cannot identify anyone. Section 3 says exactly what it measures."],
    ["li", "You can delete your account from inside the app. It's a real delete, not a deactivation."],
    ["p", "The full detail is below. It's written in plain language on purpose. If anything is unclear, email social@flockcorp.com."],
    ["h2", "Who we are"],
    ["p", "Flock is a social coordination app that helps you plan nights out with friends. Flock (\"we\", \"us\", \"our\") is operated by Flock Social LLC, a Pennsylvania limited liability company. We are the data controller for personal information processed through the Flock app, flockcorp.com, the venue dashboard, and the venue sensors described in section 3."],
    ["p", "This policy covers all of those. It applies whether you use Flock in the iOS app or in a browser, whether you have an account or answer an invite link as a guest, and whether you use Flock to make plans or to run a venue. Write to us at social@flockcorp.com. Our postal address is 2610 Long Ridge Dr, Hellertown, PA 18055."],
    ["h2", "What we collect"],
    ["h3", "You provide directly"],
    ["li", "Account info: email, password (stored as a one-way hash, we never see your password), display name, optional avatar, optional short bio. We send a link to your email at sign-up to confirm it's really yours. Your friend code is made at random the first time you ask for it and stored with your account, so nobody can work it out from your account number."],
    ["li", "Phone number (optional): sign-up never asks for one. You can add a phone number later from your profile. It is not used to find you unless you turn on \"Let friends find me by my phone number\" in Settings, which is off until you turn it on. Adding a number requires confirming your password or a recent sign-in, and turning discovery off erases the code we match against."],
    ["li", "Contacts you choose to match (optional): if you use \"Add friends\" from your phone contacts, only phone numbers are sent, never names or anything else on a contact card. We turn each one into a one-way keyed code and compare it with the codes of people who chose to be findable by phone. We run the lookup and don't store those numbers, and a number belonging to someone who is not on Flock leaves nothing behind."],
    ["li", "Year of birth (website sign-up only): collected when you create an account on our website, so we can confirm you're 13 or older. We ask for the year only. The check runs on our server, which works out your age from that year in the one way that can only ever count you as younger, so nobody under the minimum gets through on a rounding. The Flock iPhone app does not ask for your year or date of birth; it relies on the App Store's 13+ age rating. Accounts created before 15 September 2026 gave a full date of birth, and an account with no date on file is asked for the full date the next time it signs in on our website; either is used for the same age check, for the age bracket Birdie is given, and to show drink deals and events about alcohol only to accounts that are 21 or older, and for nothing else. An account with no date on file is not shown those deals and events."],
    ["li", "Your acceptance of the terms: we store the moment you agreed to the Terms of Service, so both of us know what you agreed to and when."],
    ["li", "Your answer to Birdie's question: before Birdie sends anything to Google, the app asks whether it may. We store the moment you said yes and which version of the question you answered, because Birdie sends only what that version named. Turning off \"Let Birdie use Google's Gemini\" in your settings erases both."],
    ["li", "Your answer to Roost's question (venue owners): before Roost sends a question you type to Google, the app asks whether it may. We store the moment you said yes. Turn off, under Roost's question box, erases it."],
    ["li", "Interests: the tags you pick on your profile, such as live music or trivia. They are kept on your device and synced to your account so a second device agrees with the first."],
    ["li", "Trusted contacts: if you add emergency contacts, we store the name, phone, email, and relationship you give us. Your trusted contacts get SOS alerts by email only. If you stand an alert down, an all-clear email goes to exactly the contacts your alert reached, including through any update to it, and it carries no location. We store the phone number because the form asks for it and you may want it on file, but nothing in Flock texts or calls it."],
    ["li", "Messages and content: flock chat messages, direct messages, emoji reactions, images you upload, venue reviews you write."],
    ["li", "Plans and votes: flocks you create or join, RSVPs, venue votes, budget submissions, check-ins (including NFC taps at a venue), and the venues you pin or vote on inside a direct message."],
    ["li", "Your calendar entries: anything you add to your Flock calendar (title, venue, date, time) is stored on our servers so it is there on your next device. It is yours alone; nobody else is shown it."],
    ["li", "Availability status: if you set \"down tonight\" or similar, we store that status, the note you attach, and when it expires. Your friends can see it until it expires or you clear it."],
    ["li", "Crowd reports: when you tell us how busy a venue actually is, we store that report with your account, the venue, and the time. We use it to correct our crowd predictions and to train Flock's crowd model. Other people see the corrected prediction, never that you were the one who reported."],
    ["li", "Reports and blocks: if you report content or block someone, we store what you reported, who you blocked, and what we did about it. Blocking is mutual, and it also ends the friendship if you had one."],
    ["li", "Guest RSVPs: if someone opens a flock invite link without a Flock account, we store the display name they type, the venues they vote for, and the budget amount they enter if they choose to share one, tied to a random link token. Like a member's, that amount is never shown to anyone else. No email, no phone, no account is created for them."],
    ["li", "Bill splits: if your group splits a bill, we store the total, the tip, who paid, each person's share, and whether a share has been marked settled. The people in that flock see it. No money moves through Flock: paying someone back happens in Venmo, Cash App, or Zelle."],
    ["li", "Payment handles (optional): if you add them for bill-splitting, we store your Venmo username, Cash App cashtag, or Zelle identifier so flockmates can pay you back. These are usernames and handles only. Flock never collects or processes card, bank-account, or payment-card numbers."],
    ["li", "Venue owner details (optional): if you claim a venue, we store the business profile you fill in, the operating facts you tell us, and the promotions, events, occupancy readings and replies you post. That has its own section below, Venue owners and business data."],
    ["li", "Waitlist email: if you entered your email on flockcorp.com before Flock launched, we stored that address, sent you one confirmation, and on November 5, 2026, sent one email to say Flock is on the App Store, which is what the waitlist was for. It is not linked to any Flock account, we do not sell it, every message carries an unsubscribe link, and we will delete it if you ask us at social@flockcorp.com."],
    ["li", "Sign-in tokens: if you sign in with Apple or Google, we receive an identity token from the provider, verify it, and issue our own session token. Apple accounts have one extra piece: Apple's rules say deleting your Flock account should also revoke Flock's access to your Apple ID, and doing that needs a refresh token from Apple that we store for that single purpose. When you delete your account, we use it to revoke Flock's access to your Apple ID, and the token is deleted with the rest of your data. After that, Flock no longer appears under Sign in with Apple in your Apple ID settings."],
    ["h3", "Photos, and what is hidden inside them"],
    ["p", "A photo from a phone carries more than the picture. The file can hold the exact spot it was taken, accurate to a few metres, the make and model of the camera, the moment of capture, and on many cameras a small copy of the original frame from before you cropped it. None of that shows up in any app, so nobody knows they sent it."],
    ["p", "Before we store an image you upload, our server strips that hidden data out. It covers avatars, chat photos and direct message photos, in JPEG, PNG and WebP, which is what phones produce. What comes off is the EXIF, XMP and IPTC blocks: GPS position, device identifiers, capture times, embedded thumbnails, and free-text comments. What stays is the colour profile, because dropping that changes how the picture looks. The picture itself is not re-encoded, so nothing about its quality changes. If a file does not parse the way its format says it should, we store it unchanged rather than risk corrupting it, and we do not claim to have cleaned it."],
    ["p", "Every image is also screened against our content rules before anyone can see it. That check is described under Who we share with and in our Community Guidelines."],
    ["h3", "We collect automatically"],
    ["li", "Product analytics: we use PostHog. The detail, including the long list of things we have switched off, is in Analytics, error reports, and email."],
    ["li", "Push notification tokens: if you enable notifications, we store the device token issued by Apple Push Notification service or Firebase Cloud Messaging."],
    ["li", "What we showed you: when the app shows you a crowd prediction for a venue, we record the venue, the number we published, which model produced it, and when. That record is what lets us check the prediction against what you or the venue later reported, which is how the model gets better. It is tied to your account and kept for 180 days."],
    ["li", "Check-ins: a check-in inside the app is stored with your account and the venue. A tap on an NFC tag at a venue while you are signed out is stored with the venue and no account at all."],
    ["li", "Reliability: when a plan ends, the host can mark who turned up. We keep a running score from that on your account, and the people in a flock with you can see it. It is a number about attendance and nothing else."],
    ["li", "On-device storage: your browser or app keeps your sign-in token, your display preferences (theme, map style, the order of your flocks), your interests, and your last known coordinates so the map opens where you are. Those coordinates stay on the device. PostHog never sets a cookie. In the app it keeps nothing on your device unless you had already said yes to that when asked; on our website, if you say yes to counting page views, it keeps its identifier in local storage, so no analytics cookie rides on requests and clearing site data removes it."],
    ["li", "Connection metadata: your IP address is used for rate limiting and to spot abuse. It appears in our server logs. Three places also write it to the database. The record of an email verification link, so we can limit how many verification emails one address or one network can trigger; those are deleted when your account is deleted. The record of a password reset request, which holds the requesting address next to a one-way hash of the email and is deleted after 7 days. And the record of a password reset link, which holds the requesting address next to your account number and the email address the link was sent to, in the clear, so that a link cannot keep working after you change your address. That third record is deleted with your account, and separately once the link is spent or expired and old enough that nothing needs it."],
    ["h3", "Location"],
    ["li", "Live location share in a flock: only when you explicitly turn it on inside an active flock, and only while you leave it on. Your coordinates are passed straight through our server to the other members of that flock and are never written to our database, so there is no trail of where you were. Blocked accounts are excluded from the hand-off. You can stop it at any time."],
    ["li", "Live location share in a direct message: the same thing, one to one. It reaches only the person you are talking to, only while you leave it on, only if the two of you are connected, never anyone either of you has blocked, and it is not written to our database either."],
    ["li", "SOS: when you press SOS, we email your trusted contacts, with your location when your phone can find one. We also alert people in the app, as a notification and on screen: those who, like you, have accepted a confirmed plan that starts within twelve hours of that moment, before or after, other than anyone banned from Flock and anyone you have blocked or who has blocked you. Their alert carries the same location when the alert has one. We store that alert (your account, the coordinates, how many contacts were emailed, who it reached, and when you stood it down) so there is a record of what happened and so an all-clear goes back to the people it reached. The all-clear in the app leaves out anyone who has since been banned, or who has since blocked you or been blocked by you. It is deleted with your account. You can also send your trusted contacts your location without an SOS, from the SOS and safety screen; that sends the same kind of email and is not stored. We never collect background location: Flock only reads your location while you are using it."],
    ["li", "Map, venue search, weather, events, and crowd levels: your device location centers the map on the device itself. When you search for venues, load the weather, look for events nearby, or ask Birdie for somewhere close, your coordinates are sent to our server so it can run that lookup, and the search area, not your account, goes on to Google Places, OpenWeatherMap or Ticketmaster. We do not store those coordinates in our database and we do not build a location history from them."],
    ["li", "Coordinates stay out of analytics: a few of those lookups carry your position inside the web address they request. Anything shaped like a coordinate is replaced with the word \"redacted\" before any analytics or error report leaves your device, in the address, in the referrer, in breadcrumbs, and in performance traces. A place name you typed is left readable, because a place name is not a position."],
    ["h3", "Anonymous budget data"],
    ["p", "Budget submissions are stored on our servers but the system is designed so individual amounts are never returned to other flock members. Until the budget settles, the only things other members see are counts: how many have answered, how many are in the flock, and whether it is ready. No number at all. The budget settles when every member who has accepted the plan and every guest who said they are in from an invite link has answered, and at least three members have shared an amount (a guest's amount goes into the figure but does not count toward the three). The person who created the plan can settle it sooner by locking it, which also needs three members' amounts and closes it to anyone who has not answered yet. Only when it settles is a single group figure published, and what is published is a rounded-down band rather than anyone's actual figure. It is published once and never moves, because a ceiling is a minimum and a number that moved when the fourth person answered would name whoever has the least. This is a core product guarantee enforced in code."],
    ["h2", "Venue occupancy sensors"],
    ["p", "A venue can install a small Flock sensor near its entrance. It is the only part of Flock that is hardware, and it measures the room rather than the people in it. This section applies to everyone who walks into a venue that has one, whether or not you use Flock."],
    ["h3", "What the sensor sends us"],
    ["p", "Every 30 seconds it sends these readings, and nothing else apart from the optional table camera's results, described below:"],
    ["li", "Doorway crossings: how many times someone crossed the doorway since the last reading, in either direction. Depending on the unit, it counts them with an infrared beam across the doorway or with an infrared distance sensor that looks down at it."],
    ["li", "Warm bodies in view: a count of the people in a grid of 19,200 temperature readings, worked out on the device. A small counting model marks each person. It was trained on more than two million thermal images, none of them from a Flux sensor, and it names kinds of things, never who anyone is. A device without the model counts heat clusters instead."],
    ["li", "Estimated people inside: the doorway count and the warm-bodies count combined on the device into one number with a likely range, and how long people typically stay. These are counts, worked out on the device."],
    ["li", "Tables, on a unit set up for them: for each table, how many people are at it and whether it is free, seated, waiting for someone to come by, or waiting to be cleared, with how long it has been that way (for a party at the table, since they sat down). These come from the same warm-bodies count, split by table on the device. A unit can work out where its tables are from where people sit. To do that it keeps, only on the device and only for 12 hours, a note of which spots in its view were occupied in each minute, with no picture and nothing about any person. What it writes down is only the outline of each table and its seat spots, and none of this is sent to us. They are counts and states, and nothing in them says who is at a table."],
    ["li", "Ambient loudness: one loudness level, the typical level over the last minute."],
    ["h3", "Table camera (optional, off by default)"],
    ["p", "Flux counts people by heat alone, and table monitoring works on heat alone too. A venue may choose to add a small color camera so Flux can also tell whether a table still has dishes on it. The camera is for tables, not people, and it is off unless the venue turns it on. A cover sits over its lens except during a check. It may look only when the heat sensor has just confirmed that nobody is in the area it will look at: the whole room after it has been empty for ten minutes (at most once a day, to find the tables and count chairs), or a single table with nobody at or near it (to see whether dishes are still on it). Before anything examines the picture, Flux cuts it down to that table and blacks out anything warm. If a person is still detected, the picture is thrown away and the camera waits before trying again. Pictures are examined on the unit and deleted straight away. They are never saved, shown to anyone, or sent to Flock or anyone else. All that leaves the unit is whether each table is clear and, from a room check, how many tables it found and how many chairs each has. Every time the camera looks, Flux records when, what it looked at and how the check ended (never the picture), and the venue can see that record on its dashboard."],
    ["h3", "What it does not do"],
    ["li", "No photo or video sent or kept. The thermal part is a 160 by 120 grid of temperatures, not a picture. It is reduced to a count on the device and thrown away. It is never stored and never sent to us. A table camera's picture, on a unit whose venue turned one on, is examined on the unit and deleted straight away, as described above. A doorway distance sensor, on a unit that has one, reads 64 distances, an 8 by 8 grid in which one square is about 30 cm of floor. Each reading becomes a crossing count on the device and is thrown away too."],
    ["li", "No audio recording. The microphone's samples become a single loudness figure every half second and are discarded on the device. No sound is stored, buffered, or transmitted, and speech cannot be recovered from a loudness level."],
    ["li", "No phone detection. No wifi or Bluetooth scanning, no MAC addresses, no beacons. Nothing reads a device in anyone's pocket."],
    ["li", "No identity. The sensor counts bodies. It cannot tell one person from another, it cannot tell whether you have a Flock account, and it does not know who you are."],
    ["p", "A reading is filed against the venue and the sensor that sent it, and it holds nothing else: no name, no account, no phone or device belonging to anyone in the room, nothing that separates one person from the next. So there is nothing in one to trace back to you."],
    ["h3", "What we do with the readings"],
    ["p", "They produce the venue sensor's people count and the 12-hour chart on that venue's page in the app, and the same figures in that venue owner's dashboard, along with the table figures when the venue has them. We keep them as a record of how busy the venue has been over time. Because they contain no identifiers, deleting your Flock account does not touch them and there is nothing in them belonging to you to delete. We do not currently delete them on a schedule."],
    ["p", "On a unit set up for tables, the venue owner can also get a notification when a table has gone a while with nobody stopping by, or has been left uncleared. It names the table and nothing about who is at it."],
    ["p", "The venue sensor card also shows how many Flock accounts checked in at that venue in the last hour. That is a count of separate accounts. No names go with it."],
    ["p", "If we ever put anything in this device that can tell one person from another, this section is rewritten before the device goes in."],
    ["h2", "How we use your information"],
    ["li", "Operate the core product: accounts and sign-in, flocks, chat, voting, budgets, bill splits, the calendar, notifications."],
    ["li", "Show you crowd predictions, venue details, weather and nearby events for the area you are looking at."],
    ["li", "Send transactional email (email verification at sign-up, password resets, SOS alerts) through Resend."],
    ["li", "Email you when a friend request or a plan invite has no phone to reach, if it comes from someone who is your friend, used your friend code, or shares a friend or a plan with you. At most once a day, to an address you confirmed, and every one of these emails has a link that stops them."],
    ["li", "Send push notifications you opted into, including the crowd alerts for a plan you have confirmed."],
    ["li", "Answer questions in Birdie, and answer venue owners' questions in Roost. Both are described in Birdie and Roost."],
    ["li", "Improve our crowd forecasts. Crowd reports people submit at a venue correct the live prediction for that venue and go into the data the model is retrained on. Venue owners' occupancy readings do the same. Sensor readings are described in section 3."],
    ["li", "Screen text and images against our content rules before they are stored, and act on reports of content and behaviour that break them."],
    ["li", "Keep the service up: monitor reliability, diagnose errors, rate limit, and stop abuse, spam and account takeovers."],
    ["li", "Understand how Flock is used, at the level of counts and events rather than content."],
    ["li", "Comply with legal obligations, including child-safety reporting."],
    ["p", "We do not sell your personal information. We do not share it for cross-context behavioural advertising. We do not run ads, and we do not use your messages or your content to train advertising models, ours or anybody else's."],
    ["h2", "Our legal bases"],
    ["p", "If you are in the EEA or the UK, the law wants us to say why each kind of processing is lawful. Here it is, plainly."],
    ["li", "Performing our agreement with you: your account, your flocks, chat and direct messages, votes, RSVPs, budgets, bill splits, the calendar, venue search, crowd predictions, the venue dashboard, and the transactional email that keeps an account working. Without these there is no product to deliver."],
    ["li", "Your consent: location, push notifications, access to your photo library or camera, matching your phone contacts, the waitlist email, and the page views and events counted on our website described in Analytics, error reports, and email, none of which run until you agree and none of which leave a gap if you decline. Each of those is asked for and each can be withdrawn, in your device settings or by clearing the thing you set. Withdrawing consent does not undo processing that already happened."],
    ["li", "Our legitimate interests: keeping Flock safe and working, and making it better. Rate limiting, abuse and fraud prevention, moderation and the records it produces, error monitoring, improving the crowd model from reports people choose to file, and the product analytics the app records while you are signed in: which screens you open and the short list of events described in Analytics, error reports, and email, tied to your account number, never to your name or your email. You can switch those analytics off at any time in the app under You → Share usage analytics. We have weighed these against your interests, which is why the analytics are configured the way Analytics, error reports, and email describes and why the model's training data carries no account identifiers."],
    ["li", "Legal obligation: responding to lawful requests, and reporting apparent child sexual abuse material to the National Center for Missing and Exploited Children or the relevant authority."],
    ["li", "Vital interests: the SOS feature. When you press it, we email your trusted contacts, and alert in the app the people on a plan with you that the SOS entry above describes, with your location when your phone can find one, because you are telling us something is wrong."],
    ["p", "Where we rely on legitimate interests, you can object. See If you are in the EEA or the UK."],
    ["h2", "Birdie and Roost"],
    ["p", "Flock has two features that send text to a large language model. Both use Google's Gemini API. They are separate features with separate audiences and separate payloads, so they get separate paragraphs. Neither one has any ability to write to your account, post on your behalf, or change anything. They read and they answer."],
    ["h3", "Birdie, the assistant in the app"],
    ["p", "When you chat with Birdie, what goes to Google to produce the reply is your first name, your age bracket (under 18, under 21, or adult, never your birthday) if your account has a date of birth, your messages in that conversation, and, only if you have allowed location, your approximate position rounded to about a kilometer. Your time zone and the date and time it is there go too, but only if you said yes to the version of Birdie's question that names them, and only when your device reports its time zone. A yes to an earlier version leaves them out."],
    ["p", "Every message also carries where you are in the app, because otherwise Birdie cannot answer \"is this place busy\". That means the screen and tab you are on and, when you have one open, the name of the flock you are looking at with its venue and status, how many people are going and, while it is voting, the venues on its vote with their vote counts (never who voted), and the name of the venue you are looking at with its Google place identifier. This goes with every message, not only when you ask about a plan."],
    ["p", "On top of that, if you ask Birdie about your plans or your friends, the names, venues and times of your flocks and your friends' display names are included so it can answer. When Birdie looks up a venue, the venue, any deal it has posted and the crowd numbers we hold for it go with the question."],
    ["p", "What is not sent: we don't send your email, exact coordinates, or messages from your flocks or your direct messages. The roster of who is in a flock is replaced by a count. Birdie conversations are not used by us for advertising and we do not use them to train any model of our own. What Google may do with the text it receives is governed by Google's own terms for the Gemini API."],
    ["p", "Birdie's answers are generated. They can be wrong. Nothing Birdie says is advice about your safety, your health, your money, or the law."],
    ["h3", "Roost, the advisor for venue owners"],
    ["p", "Roost is the product venue owners will pay for, and it works two ways. You can tap one of the suggested questions, or you can type your own question about your business."],
    ["p", "When you tap a suggested question, what goes to Google is that question and a block of facts our server has already computed about your venue: things like your projected peak hour, your own recent occupancy readings, the operating facts you gave us at intake, the weather, the ticketed events listed near you, and where your venue sits inside its cohort. With them go the kind of venue it is and one move from Roost's playbook of trade practice. Numbers about your venue are filled in by our server from those facts. The model may write its own numbers for arithmetic, prices and rules of thumb, and a sentence stating a number about your venue that the facts do not back is removed before you see it."],
    ["p", "When you type your own question, the question itself goes to Google as well, inside the same request. It is capped at 280 characters and stripped of control characters first. It is used to route your question and, where the answer is general trade advice rather than a reading of your own numbers, to write that advice. The app asks first, and nothing you type is sent until you say yes."],
    ["p", "What Roost does not send: nothing about any Flock user. No consumer's name, account, message, budget, or position. No other venue's identity or figures. The cohort comparison your answer may draw on is an aggregate, and it is only computed once two floors are cleared: five reporting owners besides you, and three of their readings landing on the number itself. See Venue owners and business data."],
    ["p", "What Roost stores: not your question. We keep counts, how many questions your venue asked today and how many tokens they cost, so we can meter the feature. The text of a typed question is not written to our database."],
    ["p", "Roost is an analyst, not an oracle. Every answer names its sources at the end. Figures about your venue come from your venue’s own data, and general figures are rules of thumb from the trade. Predictions are estimates. Nothing Roost says is a guarantee about how your business will do, and nothing it says is legal, tax, employment or financial advice."],
    ["h2", "Venue owners and business data"],
    ["p", "Venues appear on Flock whether or not anybody claims them, because listings are built from source distributions such as Google Places and from what Flock users post. Claiming a venue does not create the listing; it gives you tools to manage your side of it. This section is about what we collect from the person and the business behind a claimed venue."],
    ["p", "A venue account is an ordinary Flock account, so everything above applies to it too. On top of that we store:"],
    ["li", "Your business profile: business name, category, location, description, phone, operating hours, logo or photo, goals, and the Google place your venue corresponds to. This is shown publicly in the app."],
    ["li", "Operating facts you tell us: when the kitchen stops, your capacity, how long a table usually turns, your age policy, your reservation policy, the largest walk-in group you take, your typical spend per person, what you believe your busy nights are, and what sits near you that pulls a crowd. Google's opening hours describe your door, not your pass, so this is the only place these facts exist. We use them to answer your own questions and to give groups useful answers about your venue. They are not features in the crowd model."],
    ["li", "Occupancy readings you post: the 0 to 100 slider. Every reading is stored with your account, your venue, and the time. It is shown to users as coming from your venue, never as Flock's own estimate. The wording that carries it is ours, built from your venue's category rather than from anything you typed, and it expires by itself 90 minutes after you set it. You can retract one. Retracted and expired readings are not deleted, because a labelled observation of a venue-hour is exactly what the crowd model learns from, which is the other half of why this feature exists."],
    ["li", "What you post to your listing: promotions, events, and replies to reviews. Public, and screened by the same moderation rules as anything else."],
    ["li", "Records about your account: your tier, any comped tier we granted, whether the Monday email is switched on, and the Monday emails we have sent."],
    ["h3", "What we do with what you submit"],
    ["p", "Your occupancy readings do three things. They set the live number users see at your venue while they are fresh. They become training labels for the crowd model, which learns from every venue, not only yours. And once enough venues in one city and category are reporting, they contribute to a cohort figure that answers the question every operator asks: was it just us, or was everyone slow."],
    ["p", "That cohort figure is built so that no venue's own number can be read out of it, and it has to clear two floors before it is published at all. First, at least five reporting owners other than the one asking must have posted into the same city, category, night and hour band. We count owners rather than venues so that one company with five rooms cannot become five voices. Second, at least three of those owners' readings must round to the very number we are about to print, so the number describes several businesses rather than sitting on top of one. Both are higher floors than we use anywhere else, because a venue is a pin on a public map with a name and an address and the set of them is short enough to count."],
    ["p", "The asking venue is inside the group its own figure is drawn from. Leaving it out would make the number change depending on who asked, which is its own way of leaking. The figure itself is the middle reading of that group, rounded to the nearest ten, so it is not read off any single venue exactly: we pick the middle reading rather than averaging the two either side of it, precisely so that no arithmetic connects the published number back to one reading. The most anyone can learn about another venue's reading is which rounded step it fell near. When either floor is missed we say so and give no number, and we do not say which floor it was, because that would itself describe who reported."],
    ["p", "Readings are accountable in the other direction too. When three or more verified users in the room contradict a live owner reading by a wide margin, we mark it, and repeated divergence suspends the override for that venue so users see our own estimate again."],
    ["h3", "What venue owners see, and do not see"],
    ["p", "The dashboard shows counts and curves built from Flock activity: how many groups considered the venue, check-in counts, predicted busyness, review text that is already public. It never shows individual users' identities, their budgets, their positions, their messages, or who voted for what. The advisor that reads this data is structurally forbidden from touching budgets at all."],
    ["p", "Roost, the paid venue plan, is bought on flockcorp.com. Stripe takes the payment, and we never see or store the card. What it costs, and when a venue can be charged, is under Venue fees in our Terms of Service."],
    ["h2", "Who we share with"],
    ["p", "We share information only with the companies that help us run Flock, and only as much as the job needs. This is the whole list, taken from the dependency inventory the codebase keeps of every outside service Flock touches. Each entry says what that company receives."],
    ["h3", "They run Flock itself"],
    ["li", "Railway hosts our server and our PostgreSQL database. Everything described in this policy that is stored is stored there. Railway's Postgres also writes a continuous backup to object storage."],
    ["li", "Cloudflare hosts flockcorp.com and the web build of the app. It sees the requests your browser makes for the site, including your IP address."],
    ["h3", "They receive something about you"],
    ["li", "Resend sends our email. It receives your email address and the contents of the message: the verification link, a password reset, an SOS alert (with your location when it has one), the waitlist confirmation and launch email, the Monday venue email, and the friend request and plan invite emails (with your first name, the other person's name and the plan's name). It also tells us when an address bounces or someone marks a message as spam, which is how our do-not-mail list gets written."],
    ["li", "Apple Push Notification service and Firebase Cloud Messaging deliver push notifications. They receive the device token and the notification."],
    ["li", "Google Cloud Vision screens every image you upload against our content rules before anyone can see it. The image is sent for that check and for nothing else. If the check cannot run, the upload is refused rather than let through."],
    ["li", "Google Gemini powers Birdie and Roost. Birdie and Roost says exactly what each of them sends."],
    ["li", "PostHog receives the app's product analytics events, tied to your account number, the page views and events counted on our website if you agreed to them, and the IP address each request arrives from. Birdie's cost and speed measurement, token counts and latency and never the words, is wired up to go there too and is switched off today. See Analytics, error reports, and email."],
    ["li", "Apple and Google verify sign-in identity, only when you choose those options. Apple additionally receives the revocation call when you delete an account you created with Sign in with Apple. On flockcorp.com, a screen that shows the Continue with Apple button loads Apple's sign-in script from Apple (appleid.cdn-apple.com) when it opens, so Apple receives the usual details of that request, such as your IP address and browser, even if you never tap the button. On flockcorp.com and in the iPhone app, the sign-in and sign-up screens, the venue sign-in included, load Google's sign-in script from Google (accounts.google.com) when they open, and so does the step where an account that signs in with Google confirms it's you before a delete or an export, so Google receives the same details even if you never tap Continue with Google."],
    ["li", "MapTiler and CARTO serve the map tiles. Your device loads tiles from them directly, so whichever one is in use sees your IP address and the area of the map you are looking at. It does not see your account."],
    ["li", "DiceBear: A cartoon avatar you make in Flock is drawn by our own server. The iPhone app up to version 1.0 shows a newly made one by loading it from DiceBear once, so DiceBear sees that device's IP address and nothing else."],
    ["li", "RevenueCat keeps the record of who has Flock Pro, wherever it was bought. In the iOS app, if the RevenueCat key was compiled into that build, Flock tells RevenueCat your account number when you sign in, whether or not anything is for sale. On the website its code is never loaded; a purchase made there reaches RevenueCat from Stripe, labelled with your account number. For an App Store purchase it receives the receipt Apple issues, and for a web purchase the Stripe subscription record, and nothing else. Your card details never reach us or RevenueCat."],
    ["li", "Stripe takes the payment when you buy Flock Pro on flockcorp.com. It receives your email address and name, the card or wallet you pay with, which you enter with Stripe directly, and, where sales tax applies, your billing address. We keep only the reference that links your Flock account to your Stripe customer record, so you can manage the subscription and so deleting your account cancels it. Nothing reaches Stripe unless you start a purchase on the web."],
    ["li", "Cloudflare runs our domain's DNS and the mailbox behind social@flockcorp.com, which it forwards to the inbox we read. Every message you send us passes through it: a request to see your data, a deletion request, a complaint, a child-safety report, a copyright notice. It receives the address you write from and everything you put in the message. This page names it because a data-protection request that arrives by email is handled by whoever carries the email."],
    ["li", "Sentry would receive crash and error reports. It is wired up and switched off. Analytics, error reports, and email says what would happen if it were turned on."],
    ["h3", "They receive a place or a search, not a person"],
    ["li", "Google Places returns venue search results, venue details, nearby venues for a venue owner's competitor view, and venue photos. We send the search text and the map area, never your account."],
    ["li", "OpenWeatherMap returns the weather for an area, which the crowd model reads as an input. No personal information is sent."],
    ["li", "Ticketmaster returns ticketed events near an area, which the crowd model also reads. We send the search area, not your account. An event's picture loads from Ticketmaster's image servers, which see your device's IP address the way any website you load a picture from does."],
    ["h3", "They receive nothing about anyone"],
    ["li", "BestTime is where the crowd model's training corpus comes from. A scheduled job read its public busyness figures for venues from March to May 2026 and again from 1 September to 25 November 2026, when our subscription ended. The job sends BestTime nothing about you, and nothing you do in Flock calls it."],
    ["li", "SeatGeek is a second event source used only by offline training scripts. No server code reads it."],
    ["li", "TheSportsDB supplies the game schedules those same offline scripts read. No server code reads it either."],
    ["li", "Venmo and Cash App are opened as links from your phone, and Zelle is a written instruction you follow in your banking app. There is no integration and no account. For Venmo and Cash App, Flock builds a web address and your phone opens it. No money and no payment detail moves through Flock."],
    ["li", "Codemagic builds the iOS app, GitHub holds our code, which a gitleaks check scans for leaked secrets on every commit, and the development tools we write Flock with never touch the product. None of them receives user data."],
    ["h3", "The people around you"],
    ["p", "Other members of a flock see what you share inside it: your messages, your RSVP, your vote, your reliability score, and your live location while you have it turned on. The person you are in a direct message with sees what you send them. Your friends see your availability status while it is set. When you press SOS, your trusted contacts receive an email, and people who, like you, have accepted a confirmed plan starting within twelve hours of the alert get an alert in the app, unless they are banned or one of you has blocked the other. Both carry your location when your phone can find one. A venue owner sees the reviews written about their venue, including yours."],
    ["h3", "Everyone else"],
    ["p", "We may disclose information to comply with a valid legal process, to protect people from imminent harm, to report apparent child sexual abuse material as the law requires, or in connection with a merger or sale of the business, in which case we will tell you before your information becomes subject to a different policy."],
    ["p", "We do not sell personal information, and we do not share it with anyone for advertising."],
    ["h2", "Analytics, error reports, and email"],
    ["h3", "Product analytics, with PostHog"],
    ["p", "We use PostHog to understand how Flock is used. It runs one way in the app and another way on our website."],
    ["p", "In the app, on your phone or in your browser, while you are signed in, we record which screens you open and a short list of events we write by hand, such as signing up, logging in, creating a flock, sharing an invite link, and submitting a crowd report. They are tied to your account number, never to your name or your email. This is part of providing and improving the service you agree to when you create an account, so the app does not ask about it separately. It runs without storing an identifier on your device, unless you had already said yes to that when asked, on our website or in an earlier version of the app. Nothing is recorded while you are signed out."],
    ["p", "You can switch it off at any time in the app under You → Share usage analytics. The choice is saved to your account, so it stays off after you sign out, reinstall, or sign in on another device, and switching it off also clears what PostHog was holding on your device. If you said no to the analytics question earlier versions of the app asked and are still signed in on that device, the app carries that answer over to this switch the next time you open it."],
    ["p", "On our website, we count page views, and a few events on the site's own pages such as opening an invite link, only if you say yes when we ask. A visitor who is not signed in stays anonymous. Before you answer, and after you decline, PostHog is never started on the website, nothing is written to your device for it, and no event is sent. If you agreed and then change your mind, declining also clears the identifier PostHog stored."],
    ["p", "Only signed-in people get a profile in PostHog at all. Like any web request, the one that carries an event also carries your IP address to PostHog's servers."],
    ["p", "The youngest person allowed on Flock is 13, so the settings are written to collect as little as they can, in code rather than in a dashboard where a toggle could widen them later:"],
    ["li", "Automatic capture of clicks and typing is switched off, so no message text, budget amount or form content reaches PostHog."],
    ["li", "Session replay is off. Nothing records your screen."],
    ["li", "Heatmaps, dead-click capture, error autocapture and in-app surveys are all off."],
    ["li", "A browser that sends a Do Not Track signal is not tracked."],
    ["li", "Advertising click identifiers are masked, and invite tokens and coordinates are scrubbed out of every property before an event leaves your device."],
    ["li", "We ask PostHog not to derive a city or region from your IP address."],
    ["li", "PostHog never sets a cookie. In the app it keeps its identifier in memory only, with the exception above; on the website, after a yes, in your device's local storage."],
    ["p", "Birdie has one extra measurement, wired up on our server and switched off today. Switched on, every call to the model would record how many tokens it used and how long it took, against your account number. The words are deliberately left out: PostHog is where we would measure cost and speed, not where conversations go. The Share usage analytics switch covers it: an account that has switched analytics off is never measured."],
    ["h3", "Crash and error reporting, with Sentry"],
    ["p", "Sentry is wired into both the app and the server and it is not switched on. With no connection string configured, the code never starts it and the software is not even downloaded to your device, so no crash report is being sent to Sentry today."],
    ["p", "When part of the app stops working, the error screen has a Send this to Flock button, and nothing is sent unless you press it. A report holds the kind of error, its message with invite and reset tokens, coordinates and email addresses removed, which part of the app it happened in, the app version, and whether it was the phone app or the website. It carries no account, name, email address or device identifier, and we delete it after 90 days."],
    ["p", "If we turn it on, this is what it will do. Sentry will receive unhandled errors and a sample of performance traces: the error, where in our code it happened, the page or request it happened on, and the recent steps that led to it. Before any of that leaves your device, invite tokens and anything shaped like a coordinate are replaced with the word \"redacted\", in the address, in the referrer, in breadcrumbs, in the trace name, and in the individual spans. We do not attach your name or your email to a Sentry event. We will update the effective date on this page when it is switched on."],
    ["h3", "Email, and how to stop it"],
    ["p", "Flock sends two kinds of email. Transactional email keeps your account working: the verification link at sign-up, a password reset you asked for, and SOS alerts to your trusted contacts. Those cannot be turned off while your account is active, because turning them off would break the account."],
    ["p", "Everything else is optional and every message carries an unsubscribe link that works without signing in. The waitlist emails, the Monday venue email and the friend request and plan invite emails all do, and the links work differently because the lists are different. Unsubscribing from the waitlist, or stopping the friend request and plan invite emails, writes your address to a do-not-mail list. Turning off the Monday email switches off a setting on your venue account instead, so it stops that one email and writes nothing about your address. The Monday email is off by default and only sends if a venue owner switches it on. An address that hard-bounces or is reported as spam is added to the do-not-mail list automatically."],
    ["p", "The do-not-mail list is checked inside the one function every outgoing message in Flock passes through, rather than in each sender, so there is nothing to forget. One honest limit: if that check cannot reach our database it lets the message go rather than holding it. We would rather send a message we should not have than swallow a password reset or an emergency alert because of a database blip."],
    ["p", "Two deliberate exceptions. Unsubscribing from a list does not stop a password reset or an SOS alert, because those are not lists you are on. And an SOS alert is sent even to an address that has hard-bounced or reported us as spam. A bounce says a message failed, not that the person refuses to hear from you, and a complaint about a marketing email is not a refusal of an emergency from the person who named that contact. Because nothing on our side stops that send any more, the SOS and safety screen marks a trusted contact whose address has been failing, so you can fix the address rather than find out later."],
    ["h2", "How long we keep it"],
    ["li", "Account data: until you delete your account."],
    ["li", "Messages, flocks, calendar entries, bill splits, votes and budgets: retained while your account exists; deleted with your account. What that takes with it is described in Deleting your account."],
    ["li", "Crowd reports you file: kept while your account exists and deleted with it. A model that has already been trained on a report does not forget it, and the training set itself carries no account numbers."],
    ["li", "Predictions we served you: 180 days, then deleted automatically."],
    ["li", "Availability status: expires at the time you set. You can clear it yourself."],
    ["li", "Invite links: expire 14 days after they are created, or a week after the plan, whichever is later. A link made today for a plan two months out therefore lives about ten weeks. An invite link is a bearer credential: anyone holding it can see the plan and who is on it, by first name, and can answer, vote and share a budget amount as a guest. Reading the flock's chat or seeing live location takes joining, which needs a signed-in Flock account with a confirmed email. So the expiry is the only thing that retires a link on its own. If a link gets somewhere it should not, the person who created the plan can ask us to kill it."],
    ["li", "Guest RSVPs: the display name, votes and budget amount a guest leaves on an invite link are kept with that plan, and deleted when the plan is deleted. The one exception is a display name somebody has reported, described in the next item."],
    ["li", "Reported chat messages and guest names: deleting a plan deletes its chat and its guest RSVPs, however the plan is deleted, including along with its host's account. If a report about one of its messages, or about a guest's display name, is not yet closed at that moment, we first keep a copy of that message, photo included, or of that name, so the report can still be judged. Nobody using Flock can see the copy. Only we can, to handle the report. It is deleted by a cleanup that runs every hour once the last report about it has been closed for 7 days, and a copy of a message is deleted straight away if the person who wrote it deletes their account."],
    ["li", "Password reset records: the record of a reset request, which holds the requesting IP address and a one-way hash of the email, is deleted after 7 days. The record of an issued reset link, which holds your account number, the address it was mailed to and the requesting IP address, is deleted 7 days after it is spent or expires, and immediately with your account."],
    ["li", "Stories: there is no way to post or see a story anywhere in the Flock app, so using Flock does not create one. Our server does support them: a story there stops being visible to everyone 24 hours after it is posted, and the row is then removed by a cleanup that runs at most once an hour and takes stories that expired more than 24 hours ago. A story that has been reported is held until the report is closed."],
    ["li", "Push notification tokens: deleted when you sign out on that device or delete your account."],
    ["li", "Do-not-mail entries: kept for as long as the address should not be mailed. Removing it is what would let mail resume, so it has no expiry."],
    ["li", "Reports and moderation records: kept after an account is deleted so our moderation history stays intact, but with the deleted account unlinked from them."],
    ["li", "Banned accounts: if an account is banned and its owner then deletes it, we keep a one-way hashed code of its email, phone number, and Apple or Google sign-in ID for 12 months. This stops a banned person from signing straight back up. The code can't be turned back into the original email or number, contains no name or content, and expires on its own after 12 months."],
    ["li", "Deleted accounts: when any account is deleted, we keep a one-way hashed code of the email address it confirmed and of its Apple or Google sign-in ID for 12 months. It is used for one thing only: a new account on the same email or sign-in ID does not get a second first week without the free-tier limits. It holds no name, no phone number and no content, can't be turned back into the email, and expires on its own after 12 months."],
    ["li", "A phone matching code, only while you have \"Let friends find me by my phone number\" switched on. It is a one-way keyed code of your number, it cannot be turned back into the number, and it is deleted the moment you switch discovery off or delete your account."],
    ["li", "Plan statistics: when a flock ends we keep one row per plan describing how it went: group size, whether a budget was used, the group's ceiling, how many people submitted, whether it was confirmed, how long that took, and where it stalled. It carries no names, no messages, and no individual budget amounts, and once the plan is deleted it is not linked to anyone. We keep these to understand where planning breaks down."],
    ["li", "Venue occupancy readings by owners: kept indefinitely, including retracted and expired ones, because each is a labelled observation the crowd model learns from. They are deleted if the venue account is deleted."],
    ["li", "Monday venue email send records: 90 days, then deleted."],
    ["li", "Roost trial record: each Google listing a Roost plan was ever bought for, with the date we first saw it, kept with no expiry. It names a business listing and no account, so deleting an account does not remove it. It is how a listing gets its free trial once."],
    ["li", "Refused Roost purchases: when we turn down a Roost purchase because the venue's claim was not verified, or its account had been deleted, we keep Stripe's identifiers for that purchase, the reason and the dates, with no expiry. That is how its cancellation and refund are finished, and finished only once. It names no account, so deleting an account does not remove it."],
    ["li", "Crash reports you send: 90 days, then deleted. A report is not linked to any account, so deleting your account does not change this."],
    ["li", "Product analytics in PostHog: one year from each event, on the plan we use today, whether or not the account still exists. Deleting your account does not remove them; see Deleting your account for how to ask."],
    ["li", "Cached venue photos from Google: 30 days, then re-fetched."],
    ["li", "Sensor readings: kept as venue history. They contain no identifiers. See section 3."],
    ["li", "Waitlist emails: kept until you unsubscribe or ask us to delete the address."],
    ["li", "Server logs: short-term, for security and debugging. Our hosting provider ages them out; we do not archive them."],
    ["li", "Backups: we take database backups, so information you deleted can still sit in a backup until that backup is deleted. Our written rule is that no backup is kept longer than 90 days, with one exception: an occasional archive kept so the crowd-model training data is never lost. Until we can export that data on its own, that archive is a copy of the whole database, which means it can still hold your information after you delete your account."],
    ["h2", "Deleting your account"],
    ["p", "You can delete your account from inside the app (You → scroll to the bottom → Delete account) or from our account deletion page. It is a real delete, not a deactivation, and it cannot be undone. To protect your account, deleting it asks you to confirm your password, or to sign in again if you use Apple or Google."],
    ["p", "What is erased"],
    ["li", "Your account row and everything hanging off it: email, password hash, phone, year of birth if you gave one (or the full date of birth on an older account), display name, avatar, bio, interests, payment handles, and your settings."],
    ["li", "Every message you sent in a flock chat, and your direct messages. A direct message belongs to both people, so deleting your account removes your direct message threads from the other person's app as well, along with anything pinned or voted on inside them."],
    ["li", "Every flock you created, including its chat, RSVPs and votes, for everybody who was in it, except the one kind of plan listed under What survives below. Flocks you only joined survive; your membership in them does not."],
    ["li", "Your crowd reports, your check-ins, your calendar entries, your availability status, your budget submissions, your bill split shares, your trusted contacts, your SOS alert records, your emoji reactions, your friendships, your blocks, your push tokens, your email verification records, and the record of the predictions we served you."],
    ["li", "Your venue profile and everything on it, if you had one, including your occupancy readings, promotions, events and your replies to reviews. The reviews themselves belong to the people who wrote them and stay."],
    ["li", "If you signed in with Apple, the refresh token we held, after we use it to revoke Flock's access to your Apple ID."],
    ["p", "What survives, and why"],
    ["li", "Moderation records. Reports filed about content and the actions taken on them stay, with your account unlinked from them, so somebody cannot erase an open report about themselves by deleting their account. The de-attribution and the delete happen together: either both worked or neither did. If a plan you created goes with your account while a report about somebody else's message in it, or a guest's name in it, is not yet closed, that message or name is copied first and kept as How long we keep it describes. No copy of a message you wrote survives your account."],
    ["li", "A ban tombstone, but only if the account was banned. A one-way hashed code of the email, phone and sign-in ID, for 12 months, so a banned person cannot sign straight back up."],
    ["li", "A first-week code, for any account. A one-way hashed code of the email the account confirmed and its Apple or Google sign-in ID, for 12 months, so that signing up again does not bring back the first week without free-tier limits."],
    ["li", "One row per finished plan, with no names, no messages and no individual amounts, as described under How long we keep it."],
    ["li", "The Google listing a Roost plan was ever bought for, if your venue had one, with the date we first saw it. It has no link to your account or to anyone, and no expiry. It is kept so that listing's one free trial is not given again."],
    ["li", "A Roost purchase we turned down, if one was for your venue: Stripe's identifiers for it, the reason and the dates. It has no link to your account or to anyone, and no expiry. It is kept so its refund is finished, and finished only once."],
    ["li", "Product analytics already sent to PostHog. Deleting your account does not reach into PostHog. The screens and events already recorded there stay, tied to an account number that no longer belongs to anyone, until PostHog's retention removes them, one year after each event on the plan we use today. If you want them erased sooner, write to social@flockcorp.com and we will delete them from PostHog by hand."],
    ["li", "Push notification bookkeeping, which is a delivery ledger that records that a notification was sent, or that an email was sent in its place, with no message text, kept for thirty days and de-attributed the same way a report is. While you have an account, a notification held for quiet hours keeps its text on our server until it is delivered or a day past its expiry, and a device's push token is dropped after 270 days of silence."],
    ["li", "Sensor readings, which never contained anything belonging to you. See section 3."],
    ["li", "Your address on the do-not-mail list, if it is on it. That list is keyed on the address itself and has no link to your account, so deleting your account does not remove it, and it has no expiry. It exists so that an address that bounced or reported us as spam is not mailed again, which is a promise to whoever holds that mailbox rather than to the account. You can ask us to take an address off it at social@flockcorp.com."],
    ["li", "Two references, emptied rather than removed. If a plan you did not create had a bill split, that split's record of who paid stops pointing at you rather than being deleted, because it belongs to the plan and the plan is somebody else's. The same is true of an invite link somebody else's flock still holds: it stops saying who made it. Neither carries anything about you once your account is gone."],
    ["li", "A plan you created that is still being settled up. If a plan you created has a bill split that somebody else paid, and somebody besides you still owes them, the plan is handed to the person who paid instead of being deleted (or, if they have left the plan or been banned, to another member of it), so neither of them loses the record of what is owed. Its name, time and place stay with it. Your messages, RSVP, votes and share of the bill in it are erased like everything else of yours."],
    ["li", "Backups, until they age out."],
    ["li", "Anything already learned by the crowd model. A trained model is not a database and cannot have one row removed from it. The training data itself carries no account numbers."],
    ["p", "If you would rather have a copy of your data before you delete it, you can get one yourself in the app, under You and then Get a copy of my data. You can save it or copy it out, depending on your device. If you would rather we sent it, ask us at social@flockcorp.com."],
    ["h2", "Your choices and rights"],
    ["li", "Access, correction, export, deletion: you can export your data yourself in the app, under You (the last tab) and then Get a copy of my data, and it asks for your password first so that somebody holding your phone cannot lift it. For access or correction, or for the four things named below that the file leaves out, email social@flockcorp.com. An export is a machine-readable copy of your account, your settings, your plans and calendar entries, the messages you sent, your votes, budgets, reactions, reviews, crowd reports, check-ins, bill-split shares, SOS records, friends, reports you filed, your trusted contacts, and your reliability score. Four things are not in that file today and we would rather say so than let you assume otherwise: the record of which crowd predictions we showed you, the list of accounts you have blocked, your registered push notification tokens, and your venue profile if you run a venue. Ask and we will send those too. One more thing is left out on purpose. While a report about a message you sent is being handled, we may keep a copy of that message, including after its plan is deleted, until the last report about it has been closed for 7 days. That copy is not in the file, because finding it there would tell you somebody had reported you. The file itself also lists what it leaves out and why. You can delete your account yourself in the app (You → Delete account) or from our account deletion page. To protect your account, deleting it asks you to confirm your password, or to sign in again if you use Apple or Google."],
    ["li", "Location: Flock asks before it reads your location and never reads it in the background. You can turn the permission off for Flock in your device settings at any time. The map then opens on a default area and venue search asks you where to look."],
    ["li", "Live location sharing: stop at any time from within the flock or the conversation you started it in."],
    ["li", "Push notifications: Flock asks before it sends any. To stop them, turn notifications off for Flock in your device settings. Signing out also deletes that device's push token from our servers."],
    ["li", "Photos and contacts: both are asked for at the moment you use them, and both can be withdrawn in your device settings. Phone numbers you matched were never stored. Turning off \"Let friends find me by my phone number\" erases the code we matched you against."],
    ["li", "Usage analytics: in the app, switch it off under You → Share usage analytics. The choice is saved to your account and applies on every device you sign in on. On our website, nothing is counted unless you say yes when asked."],
    ["li", "Email: we don't send marketing email beyond the one launch email the waitlist was for. Optional email, which today means the waitlist emails, the Monday venue email and the friend request and plan invite emails, carries an unsubscribe link in every message and needs no sign-in. Transactional email cannot be turned off while your account is active."],
    ["li", "Blocking and reporting: you can block anyone and report any message, profile, review or guest from inside the app. Our Community Guidelines say where every one of those controls is."],
    ["li", "Complaints: if you think we have handled your information badly, tell us first at social@flockcorp.com. If you are in the EEA or the UK you can also complain to your national data protection authority."],
    ["h2", "If you are in the EEA or the UK"],
    ["p", "Flock Social LLC is the controller for the processing described here, and Our legal bases says which basis covers what. You have the following rights, and you exercise all of them the same way, by writing to social@flockcorp.com:"],
    ["li", "Access. A copy of the personal data we hold about you, and the information in this policy about how it is used."],
    ["li", "Rectification. Corrections to anything inaccurate. Most of it you can edit yourself in the app."],
    ["li", "Erasure. Deletion, which you can also do yourself. Deleting your account says exactly what goes and what does not."],
    ["li", "Restriction. Ask us to stop using your data while a dispute about it is settled."],
    ["li", "Objection. Object to processing we base on legitimate interests. Say what you object to and we will either stop or explain why we believe our grounds override yours."],
    ["li", "Portability. Your data in a structured, machine-readable form, for the parts you gave us and the parts we process by consent or under our agreement with you."],
    ["li", "Withdraw consent. Location, notifications, photo access, contacts, and the waitlist. Withdrawing does not undo processing that already happened."],
    ["li", "Complain to your supervisory authority."],
    ["p", "We answer within one month. We will not charge you and we will not make the service worse for asking. If we cannot identify you from what you send us, we will ask for enough to be sure we are not handing your data to somebody else."],
    ["p", "We do not make decisions about you by automated means that produce legal effects or anything similarly significant. The crowd model predicts how busy a building is; it does not decide anything about a person."],
    ["h2", "If you are in California"],
    ["p", "Under the California Consumer Privacy Act, as amended by the CPRA, these are the categories of personal information Flock has collected in the last twelve months, why, and who it goes to. Every one of them is described in more detail earlier in this policy."],
    ["li", "Identifiers: email, display name, optional phone, account number, sign-in identifiers from Apple or Google, IP address, push tokens. Collected to run the service and keep it safe. Shared with our hosting, email, push, analytics and sign-in providers."],
    ["li", "Customer records: password hash, payment handles such as a Venmo username. Collected to run sign-in and bill splitting. Not shared, except the hosting that stores them."],
    ["li", "Protected classifications: year of birth, given at sign-up on our website (the iPhone app does not ask), or a full date of birth on accounts created before 15 September 2026, which yields age. Collected to enforce the minimum age and to show drink deals and events about alcohol only to accounts that are 21 or older. An age bracket, never the year or the date, is sent to Google for Birdie."],
    ["li", "Commercial information: venues you voted on, checked into, reviewed or reported on, bill splits, and subscription receipts if you ever buy one. Collected to run the product."],
    ["li", "Internet activity: screens opened in the app and the short list of hand-written events, and page views and events on our website if you agreed to them, as described under Analytics, error reports, and email. Shared with PostHog. The app's analytics can be switched off under You → Share usage analytics."],
    ["li", "Geolocation: precise location while you are using the app, for the map, venue search, weather, events and SOS. Relayed, not stored, except for the coordinates in an SOS record. A rounded position goes to Google for Birdie."],
    ["li", "Audio, electronic, visual information: photos you upload, with their hidden camera data removed, and the messages you write. Photos are screened by Google Cloud Vision."],
    ["li", "Inferences: your reliability score, and the crowd predictions we compute for venues."],
    ["p", "Sensitive personal information, in the CPRA's sense, means your precise geolocation and your account credentials. We use them only to deliver the features you asked for and to secure your account, which is a use the law does not require us to offer a limit on. We do not use or disclose sensitive personal information for any other purpose, and we do not sell or share it."],
    ["p", "We have not sold personal information, and we have not shared it for cross-context behavioural advertising. We do not have an advertising business, we run no advertising software, and there is no \"Do Not Sell or Share My Personal Information\" link on Flock because there is nothing for it to switch off."],
    ["p", "You have the right to know what we collect and why, to get a copy, to correct it, to delete it, and not to be discriminated against for asking. Email social@flockcorp.com and say which one you want. An authorised agent may ask on your behalf with written permission we can verify. We verify a request by checking that it comes from the address on the account, or by asking you to confirm from inside the app."],
    ["h2", "Children"],
    ["p", "Flock is for people 13 and older. Sign-up on our website asks for a year of birth and our server works the age out from it rather than trusting the page, so an under-13 account is refused rather than merely discouraged. The iPhone app does not ask for a date of birth; it relies on the App Store's 13+ age rating and on our Terms. We do not knowingly collect personal information from children under 13. If you believe a child under 13 has created an account, write to social@flockcorp.com and we will delete it."],
    ["p", "Several countries in the EEA set the age at which a young person can consent to an online service above 13, most often at 16. Flock has no way to collect and verify a parent's consent. So if you are between 13 and the age of digital consent where you live, you need your parent or guardian's permission to use Flock, and by using it you are telling us you have it. A parent or guardian who wants an account closed can write to social@flockcorp.com and we will close it."],
    ["p", "Flock has zero tolerance for child sexual abuse and exploitation. Our Community Guidelines describe what we do about it, including reporting apparent material to the National Center for Missing and Exploited Children."],
    ["p", "We do not build advertising profiles of anyone, so we do not build them of minors either. The analytics settings under Analytics, error reports, and email were written with the 13-year-old in mind."],
    ["h2", "Security"],
    ["p", "These are the protections that are actually in place, not a list of aspirations:"],
    ["li", "Passwords are hashed with bcrypt. We never see or store the password itself."],
    ["li", "Every connection is HTTPS, and the browser is told to keep it that way."],
    ["li", "Sessions are signed tokens with a fixed algorithm and a version stamp, so signing out everywhere really does invalidate the old ones."],
    ["li", "The most destructive actions, deleting your account and exporting your data, need proof it is really you: your password again, or a fresh sign-in. Wrong guesses are counted and locked out."],
    ["li", "Every database query is parameterised, so a message cannot become a command."],
    ["li", "Rate limits sit on every route people use, with tighter ones on sign-in, on the assistant, on the venue advisor, and on anything unauthenticated. Apart from a status check that only says whether the service is up, three routes have no limit of their own, only the app-wide ceiling every request counts toward, and all three are machine-to-machine: the notices our email provider, our payment processor and our subscription provider send us. Each of those routes refuses a notice that fails the check described below, and a tighter limit would mean discarding a delivery notice we asked for."],
    ["li", "Security headers are set by Helmet, including a content security policy."],
    ["li", "Text and images are screened before they are stored, and an image that cannot be screened is refused rather than let through."],
    ["li", "Uploaded images have their embedded metadata removed before storage."],
    ["li", "Notices from our email provider and our payment processor carry a signature over the exact bytes they sent, and we verify it before reading a word of the message. We do not check a signature on notices from our subscription provider; each one presents a shared secret in its Authorization header, which we compare in constant time. All three are refused outright if the secret on our side is missing or too short to be one."],
    ["li", "Every push to our code is scanned for leaked secrets automatically."],
    ["li", "We take database backups, and we have a tool that restores one into a throwaway database and checks it, because an untested backup is a guess. Being straight about it: running that tool is a manual step today. Making a backup does not run it."],
    ["p", "No system is perfectly secure. If you find a problem, write to social@flockcorp.com and we will take it seriously."],
    ["h2", "If something goes wrong"],
    ["p", "If personal information is exposed by a breach, we will investigate it, fix what caused it, and tell the people affected without undue delay, describing what happened, what was involved, and what we are doing about it. Where the law sets a deadline, we will meet it: for people in the EEA or the UK that means notifying the relevant supervisory authority within 72 hours of becoming aware of a reportable breach, and telling you directly when the risk to you is high. We will not wait for certainty about every detail before telling you something happened."],
    ["h2", "International transfers"],
    ["p", "Our servers are in the United States, and the companies listed under Who we share with are United States companies or process there. If you use Flock from outside the United States, your information is transferred to and processed in the United States, which may not give it the same legal protection as your own country."],
    ["p", "We want to be straight about the mechanism, including about what we do not know. Flock has not separately negotiated a transfer agreement with any of the companies listed above. Several of them apply their own data processing terms, including Standard Contractual Clauses, to every account by default, so those may well cover some of these transfers without our having signed anything bespoke. We have not audited each vendor's terms to tell you which, and we will not claim a protection we have not checked. For people in the EEA or the UK, the transfer happens because it is necessary to provide the service you asked us for, and because you agree to it by using Flock. If we put a specific agreement in place, this section changes with it."],
    ["h2", "What Flock does not do"],
    ["p", "A privacy policy that only lists what a company takes is half a document. Here is the other half. None of the following happens, anywhere in Flock, today:"],
    ["li", "We do not sell personal information, and we do not share it for advertising."],
    ["li", "We do not run ads, and there is no advertising software in the app or on the site."],
    ["li", "We do not track you across other apps or websites. There is no advertising cookie, no pixel, and no data broker."],
    ["li", "We do not read your location in the background, ever. Only while Flock is open and only when you have allowed it."],
    ["li", "We do not keep a location history. Live location sharing is relayed and never written down. The single exception is the SOS record: when you press SOS we store the coordinates that went out, so there is a record of what happened, and it is deleted with your account."],
    ["li", "We do not upload or store your address book. The numbers you pick for a friend match are checked and discarded."],
    ["li", "We do not touch card numbers, bank accounts or any payment credential. No money moves through Flock."],
    ["li", "We do not record your screen, your keystrokes, your microphone or your camera. The only time the camera opens is when you ask it to take a photo or scan a code."],
    ["li", "We do not send your flock chat, your direct messages, your budgets, or your exact position to any AI model. What you type to Birdie itself does go to Google, because that is the only way it can answer you, along with the context named under Birdie and Roost."],
    ["li", "We do not use your messages to train the crowd model. It learns from venue observations, and its training data holds no account numbers."],
    ["li", "We do not show any other person your budget amount."],
    ["li", "We do not tell anybody that a crowd report came from you."],
    ["li", "We do not let a venue see who is in the room, only how many."],
    ["li", "We do not collect health data, biometrics, race, religion, politics, or sexual orientation."],
    ["li", "We do not sell venue owners influence over what consumers see, and we do not accept payment to change a busyness number or bury an honest review."],
    ["p", "If any of that ever stops being true, it changes on this page before it changes in the product."],
    ["h2", "Changes to this policy"],
    ["p", "We may update this policy. We will post the new effective date at the top and, for material changes, give in-app notice before the change takes effect. If a change means we need your consent for something, we will ask."],
    ["h2", "Contact"],
    ["p", "Questions, requests, or concerns? A human reads this inbox:"],
    ["p", "social@flockcorp.com"],
  ],
  terms: [
    ["h1", "Terms of Service & EULA"],
    ["p", "Effective November 28, 2026"],
    ["h2", "The short version"],
    ["li", "You have to be 13 or older, and under 18 you need a parent's say-so."],
    ["li", "Be decent to people. We have zero tolerance for abuse and for objectionable content, and there are report and block buttons everywhere content appears."],
    ["li", "What you write stays yours. We get only the permission we need to show it to the people you sent it to."],
    ["li", "Crowd predictions are estimates. So is everything Roost tells a venue owner. Neither is a promise."],
    ["li", "Flock is free to use, and Flock Pro is optional. Its price and how often it renews are shown before you pay. It is sold on flockcorp.com, where you cancel it in your account, with a full refund within 14 days of your first payment. The iOS app does not currently sell it; if a version of the app does, a subscription bought there is cancelled through Apple."],
    ["li", "You can delete your account at any time, and it really deletes."],
    ["p", "The full terms are below. If anything is unclear, email social@flockcorp.com."],
    ["p", "These Terms of Service (\"Terms\") are a binding agreement between you and Flock Social LLC, a Pennsylvania limited liability company (\"Flock\", \"we\", \"us\"). They are also the end user licence agreement for the Flock app. By creating an account, by opening a Flock invite link, or by using the Flock app or flockcorp.com, you agree to these Terms and to our Privacy Policy and Community Guidelines, both of which are part of this agreement. If you do not agree, do not use Flock."],
    ["p", "Flock is a social coordination app: it helps a group of friends pick where to go, see how busy a place is likely to be, keep track of who is in, and split the bill afterwards. It also has a side for venue owners, which section 9 covers."],
    ["h2", "1. Eligibility and age"],
    ["p", "You must be at least 13 years old to use Flock. Sign-up on our website asks for your year of birth, our server works out your age from it, and an account for anyone under 13 is refused. The iPhone app does not ask for your date of birth and relies on the App Store's 13+ age rating; the age rule is the same there. If you are under 18, you may use Flock only with the agreement of a parent or legal guardian, and by using it you tell us you have that agreement. Where you live, the age at which you can agree to an online service on your own may be higher than 13; if you are below it, the same rule applies."],
    ["p", "By using Flock you represent that the information you gave us at sign-up is true, that you are not barred from using Flock under any applicable law, and that you have not previously been banned from Flock."],
    ["h2", "2. Your account"],
    ["p", "You are responsible for your account and for keeping your credentials secure. You agree to provide accurate information and to be responsible for activity on your account. One account per person. Do not share it, do not sell it, and do not let somebody else use it. Tell us at social@flockcorp.com if you think somebody else has got into it. You may delete your account at any time (see section 12)."],
    ["h2", "3. Licence to use Flock"],
    ["p", "We grant you a personal, limited, non-exclusive, non-transferable, revocable licence to install and use the Flock app on a device you own or control, and to use flockcorp.com, for your own personal use, or to run a venue under section 9 if that is what you are here for, subject to these Terms and to the usage rules of the store you got the app from. This is a licence, not a sale. Flock, the software behind it, and everything in it that we made remain ours."],
    ["p", "You may not copy, modify, translate, reverse engineer, decompile or disassemble the app, except where the law says you may despite this sentence. You may not rent, lease, lend, sell, redistribute or sublicense it. You may not scrape Flock, use a bot or automated system against it, work around any rate limit or access control, probe it for vulnerabilities without telling us, or use it to build a competing product. Some of Flock's source code is published under its own licence; that licence governs the code, and this section governs the service we run."],
    ["h2", "4. Acceptable use & zero tolerance"],
    ["p", "Flock has zero tolerance for objectionable content and abusive users. You agree not to post, send, or share content that is unlawful, harassing, bullying, hateful, threatening, sexually explicit, exploitative of minors, or otherwise objectionable, and not to harass, abuse, impersonate, stalk, or harm other users. Our Community Guidelines describe prohibited content and behavior in detail and are part of these Terms."],
    ["p", "You also agree not to:"],
    ["li", "Post anything that exploits or endangers a child. This is the one rule with no second chance attached to it."],
    ["li", "Post private information about somebody else without their permission."],
    ["li", "Spam, phish, run scams, or pretend to be someone you are not."],
    ["li", "File crowd reports or venue occupancy readings you know to be false. The number people open Flock for only works if the reports behind it are honest."],
    ["li", "Use the SOS feature when there is no emergency."],
    ["li", "Interfere with Flock's operation, attack it, or attempt to reach data that is not yours."],
    ["li", "Use Flock to arrange anything illegal."],
    ["p", "We may remove content and suspend or terminate accounts that violate these Terms. We act on reports of objectionable content and abusive behavior promptly, typically by removing the violating content and ejecting the responsible user, and we may report illegal content to the appropriate authorities."],
    ["h2", "5. Reporting, blocking & moderation"],
    ["p", "Flock provides in-app tools to report objectionable content and to block abusive users. You can report a flock chat message, a direct message, a profile, a venue review, and a guest's name on a plan. You can block anyone, from the menu at the top of a direct message or from their profile. Blocking is mutual: a blocked account cannot message you, add you, or see your content, and you do not see theirs. Blocking also ends the friendship if you had one. You can see and undo your blocks in You → Blocked accounts."],
    ["p", "Every report is reviewed. We aim to act on reports of objectionable content within 24 hours, by removing the content and, where it is warranted, ejecting the user who posted it. Serious or repeated violations result in a permanent ban, and deleting a banned account does not lift the ban."],
    ["p", "Reporting is not the only line of defence. Text you type is screened before it is stored and every photo is screened against our content rules before anyone else can see it. If a check fails, or cannot run at all, the content does not post."],
    ["p", "You can also reach us at social@flockcorp.com. If you believe someone is in immediate danger, contact your local emergency services first. We are not an emergency service."],
    ["h2", "6. Your content, and what you let us do with it"],
    ["p", "You keep ownership of everything you create on Flock. You grant us a non-exclusive, worldwide, royalty-free licence to host, store, reproduce and display your content, for the single purpose of operating the service: showing your messages to the other people in your flock, showing your avatar next to your name, showing your venue review on that venue's page, and making backups so none of it is lost. The licence lasts as long as the content is on Flock, plus the time it takes for caches and backups to age out. It ends when you delete the content or your account. It does not let us sell your content, license it to anybody else, put it in an advertisement, or use it to train an advertising model. You are responsible for the content you share and confirm you have the rights to share it."],
    ["p", "One narrower permission on top of that: when you report how busy a venue is, you allow us to use that report to correct our crowd predictions and to train Flock's crowd model. Nobody else is shown that you were the one who reported. This applies to crowd reports and to nothing else you post. Our Privacy Policy describes what is stored."],
    ["p", "If you send us an idea, a bug report or a suggestion, we can use it without owing you anything for it. That is the only reason we can act on feedback at all. It does not give us any right to the rest of your content."],
    ["p", "We may remove content that breaks these Terms or the Community Guidelines. We are not obliged to store your content or to keep it available, and you should not treat Flock as the only copy of anything you care about."],
    ["h2", "7. Predictions, Birdie and Roost are estimates"],
    ["p", "Every number Flock shows you about how busy a place is, or will be, is an estimate. It is worked out by our crowd model from the venue's usual pattern at that hour and the conditions around it, such as the weather and nearby events. We stopped collecting busyness readings from our data provider on November 25, 2026, and since November 28, 2026 no reading we collected adjusts a venue's estimate. A venue with no pattern yet gets an estimate from what is typical for its kind of place at that time, which can include the weather. For some venues, recent reports from people who were there adjust it. While a venue's own live reading stands, it is shown in place of our estimate and labelled as the venue's, unless enough users have reported to take precedence (see 9.4). It is not a measurement of the room you are about to walk into, and it is not a promise. A venue can be empty when Flock says it is busy, and packed when Flock says it is quiet. Opening hours, prices, addresses and event listings come from third parties and from venues themselves and can be wrong or out of date. Check with the venue before you rely on any of it."],
    ["p", "Birdie is an assistant built on a large language model. Its answers are generated, and generated answers can be confidently wrong. Nothing Birdie says is advice about your safety, your health, your money, or the law, and none of it is a statement by us that something is true."],
    ["p", "Roost is the advisor for venue owners. Where it reports your own measurements it lists its sources, with their dates, at the end of the answer, and where our data cannot answer, it says so instead of guessing. That does not make it right. It is built on the same kind of model as Birdie, the underlying data is incomplete, and part of the training corpus behind the crowd model is frozen in spring 2026 and says so wherever it is quoted. Nothing Roost says is a guarantee of foot traffic, revenue, or any other business outcome, and none of it is legal, accounting, tax, employment or financial advice. Do not make a spending decision, a staffing decision, or any other decision about your business on Roost alone."],
    ["p", "You use all of it at your own risk, and you are responsible for your own decisions."],
    ["h2", "8. Safety, and what Flock is not"],
    ["p", "Flock helps you coordinate plans. It does not vet the people you meet, it does not inspect the places you go, and it cannot keep you safe. You are responsible for your own safety and for your own judgement when meeting people or going out."],
    ["p", "The SOS feature emails the trusted contacts you set up, with your location when your phone can find one. It also alerts, in the app, the people who, like you, have accepted a confirmed plan that starts within twelve hours of the alert, before or after, unless they are banned or one of you has blocked the other, with the same location when the alert has one. It is a convenience, not an emergency service. It depends on your phone having signal, on our servers being up, on your email provider delivering the message, and on somebody reading it. It does not contact the police, an ambulance, or any emergency service, and it does not text or call anyone. In an emergency, call your local emergency number. Do not rely on Flock instead."],
    ["p", "Flock is not a place to arrange the sale of anything regulated, and it is not a dating service. If you are under 21, remember that Flock lists venues that serve alcohol; the venue's rules and your local law apply to you exactly as they would if Flock did not exist."],
    ["h2", "9. Venues and businesses"],
    ["p", "This section applies to you if you claim or manage a venue on Flock. It is in addition to everything above, which applies to a venue account like any other. If you agree to it on behalf of a business, you confirm that you have the authority to do that, and \"you\" in this section means the business."],
    ["h3", "9.1 Your listing"],
    ["p", "Your venue can appear on the map, in search, and in group votes whether or not you have an account, because listings are built from source distributions including Google Places and from what Flock users post. Claiming your venue does not create the listing. It gives you tools to manage your part of it: the profile, your operating facts, promotions, events, replies to reviews, the occupancy slider, and the venue dashboard."],
    ["h3", "9.2 What you let us display"],
    ["p", "When you claim your venue and use the dashboard, you give us permission to display on any Flock surface: your business name, address, hours, category, logo and the photos you upload; the deals, specials and events you post; and your occupancy reports. This permission is worldwide and free of charge, lasts as long as the content is on Flock plus a wind-down period for caches and backups, and ends when you remove the content or close the account. You keep ownership of everything you upload, and we do not sell it."],
    ["p", "Content about your venue from source distributions and from Flock users, such as reviews, votes, crowd reports and check-ins, also appears on your listing. That content is not yours, and this section is not a licence from you for it. It is named here so the whole picture is in one place."],
    ["h3", "9.3 What you assert has to be true"],
    ["p", "You are responsible for every fact you assert through the dashboard: hours, prices, deals, events, menu details, capacity, photos, and occupancy reports. Do not post a deal you will not honour. Do not post hours that are wrong. Do not upload photos of another venue or photos you have no right to use. Do not claim a venue you do not control."],
    ["h3", "9.4 Occupancy reports"],
    ["p", "The dashboard lets you report how busy your venue is right now, on a scale of 0 to 100. It costs nothing on every tier today, and nothing about how prominently a truthful report is labelled is for sale. If that ever changes, it changes on the terms in 9.6: at least 30 days' notice to the email on the venue account before we charge for anything that is free today."],
    ["li", "Your report is shown to users as coming from your venue, and never as Flock's own estimate. The wording around it is ours and is built from your venue's category, so a cafe reads as a cafe. It is not text you write."],
    ["li", "It expires by itself 90 minutes after you set it. After that, users see our estimate again. You do not have to turn it off, and you can retract it early."],
    ["li", "Flock users can report busyness too. When enough of them do, currently three or more, their reports take precedence over yours. That precedence is not something you can buy."],
    ["li", "Reports are attributable. We keep a record of who set what and when, and we keep it after a report expires or is retracted."],
    ["li", "You allow us to use your reports to correct predictions at your venue, to train the crowd model, which learns from every venue, and to contribute to aggregate comparisons across venues in your city and category. Those aggregates are built so that no single venue's number can be read back out of them, and they are not published at all until at least five owners other than you have reported into the same comparison and at least three of their readings land on the figure itself."],
    ["p", "Misreporting is the one venue behaviour that can cost you the feature, or the account, without notice. Saying you are quiet to fill seats, or packed to look popular, when it is not true, corrupts the one thing users open Flock for. Repeated, material divergence between your reports and what users in the room report is grounds for suspension."],
    ["h3", "9.5 What the dashboard gives you, and what it does not"],
    ["p", "The dashboard shows analytics built from Flock activity and from Flock's crowd numbers: consideration counts, check-in counts, busyness curves, and the Roost cards and answers. All of it is estimates, subject to section 7. Aggregated activity shown to you is anonymised: you do not receive individual users' identities, their budgets, their locations, or their messages."],
    ["p", "You cannot pay us to remove or bury honest negative content about your venue, and we will not offer it. We remove user content only under our own moderation rules. A removal decision is ours, and it is not a service you buy. Anything you post through the dashboard goes through the same screening as user content and can be removed under the same rules."],
    ["h3", "9.6 Venue fees"],
    ["p", "A venue account, a claimed listing, replies to reviews and the 0 to 100 busyness report cost nothing. The paid plan is Roost: the forecast for your venue, the Roost cards and answers, the week view and the Monday email."],
    ["li", "Who can buy it. A verified venue, on flockcorp.com. The seller is Flock Social LLC and Stripe processes the payment. We never see or store your card."],
    ["li", "Price. $99 a month, or $990 a year, per location, plus any sales tax, shown at checkout before you pay. A price agreed with us in writing for an early venue applies instead, for the period it states."],
    ["li", "Free trial. New subscribers get 14 days free, once per venue. A card is needed to start it. If you cancel before the trial ends, you are not charged. If you do not, the first charge happens when the trial ends."],
    ["li", "It renews by itself every month, or every year on the yearly plan, until you cancel. Before a yearly plan renews, Stripe emails you a reminder on our behalf."],
    ["li", "How to cancel: on flockcorp.com, open the venue dashboard, then Manage billing, and cancel there. It takes a few clicks and you do not have to email us, phone us or wait for an answer. You can also write to social@flockcorp.com and we will cancel it for you. Inside the iPhone app the billing controls are not shown; use flockcorp.com."],
    ["li", "Cancelling stops the next charge. You keep Roost until the end of the period you already paid for."],
    ["li", "Refunds. Within 14 days of your first payment (after any trial), write to social@flockcorp.com and we refund it in full. After that, payments are not refunded except where the law requires it."],
    ["li", "Price changes. A new price applies to your plan only after we have emailed the address on the venue account about it, at least 30 days ahead, and you can cancel before it does. The same 30 days' notice applies before we charge for anything that is free today."],
    ["li", "If a payment fails, Stripe tries again for a short time and Roost stays on meanwhile. If it still fails, Roost ends."],
    ["li", "Closing the venue account cancels the subscription at once."],
    ["li", "Comps. If we give your venue Roost for free during a pilot, that can end at any time and is not a promise of future pricing. Nothing is retroactive: you are never billed for a period before you subscribed."],
    ["p", "Venue accounts created before September 25, 2026. Before that date these Terms said nothing in the venue dashboard cost money. If your venue account was created before September 25, 2026, we email the address on it before Roost becomes a paid plan for your venue. Your venue keeps everything it has today, and nothing is charged, until at least 30 days after that email, and for as long as we have not been able to send it. If you subscribe before then, your first charge is no earlier than 30 days after that email, or 30 days after you subscribe if we could not reach you by email."],
    ["p", "If Roost stops for any reason, your listing, your replies to reviews and the busyness report do not stop with it."],
    ["h3", "9.7 Ending it"],
    ["p", "You can stop at any time: unclaim the venue or close the account. We can suspend or end dashboard access if you materially break these Terms, and for misreporting under 9.4 we can do it without notice. For anything else we will tell you what the problem is and give you a reasonable chance to fix it. Ending it removes your dashboard access and your posted content. It does not remove the underlying public listing, which exists independently of your account, and it does not remove user content about your venue."],
    ["p", "We keep records of tier changes and of moderation actions after content is deleted or an account is closed, as our Privacy Policy describes. Occupancy reports are not in that set: they are attached to the venue account that posted them, so closing that account deletes them. While the account exists they outlive the reading itself, including ones you retracted, because each is a labelled observation the crowd model learns from."],
    ["h2", "10. Payments and subscriptions"],
    ["p", "Flock is free to use. Making plans, inviting people, voting on where to go, the budget, splitting the bill, chat and the safety features cost nothing. Flock Pro is an optional subscription for more Birdie and more crowd forecasts, and the purchase screen lists exactly what it includes. If Flock Pro is not offered where you use Flock, nothing in this section applies to you and nothing is charged."],
    ["p", "Flock Pro is sold on flockcorp.com, under 10.2. The iOS app does not currently sell it. If a version of the app offers it, 10.1 sets out how a subscription bought there works. Where you bought it decides who charges you, how you cancel and how refunds work."],
    ["h3", "10.1 If bought in the iOS app"],
    ["p", "A subscription bought in the app is an auto-renewable subscription sold through the App Store, not by us. The following is true of it:"],
    ["li", "What it is: the title of the subscription, what it unlocks, the length of one term, and the price of one term, including any introductory or free trial period, are shown on the purchase screen and in the store listing before you buy. Nothing is charged until you confirm the purchase with your store account."],
    ["li", "It renews by itself. The subscription renews automatically at the end of each term at the then-current price, and your store account is charged, unless you turn auto-renewal off at least 24 hours before the end of the current term."],
    ["li", "How to cancel: you manage and cancel the subscription in your Apple ID settings, not in Flock. We cannot cancel it for you."],
    ["li", "Cancelling does not end the term you already paid for. Turning off auto-renewal stops the next charge. It does not shorten, refund or pro-rate the period you are in, and you keep the paid features until that period ends."],
    ["li", "Free trials: if a free trial is offered and you buy the subscription during it, the unused part of the trial is forfeited. A trial converts to a paid term unless you cancel before it ends."],
    ["li", "Refunds for purchases made in the app are handled by Apple under its own policies. We cannot issue a refund on Apple's behalf."],
    ["li", "Price changes take effect only on a renewal, after the store notifies you and, where the store requires it, obtains your agreement."],
    ["li", "Deleting your Flock account does not cancel a store subscription. Cancel it in your store account as well, or it keeps renewing."],
    ["h3", "10.2 Bought on flockcorp.com"],
    ["p", "When you buy Flock Pro on flockcorp.com, the seller is Flock Social LLC and the payment is processed by Stripe. You enter your card details with Stripe, and we never see or store them."],
    ["li", "Before you pay, the plan, its price in US dollars, any tax, how often it renews and how to cancel are shown on the page and at checkout. You agree to the renewal by ticking the box at checkout, and nothing is charged until you do."],
    ["li", "It renews by itself. Your card is charged the same price every month, or every year on a yearly plan, until you cancel. Before a yearly plan renews, Stripe emails you a reminder on our behalf."],
    ["li", "How to cancel: on flockcorp.com, open You, then Flock Pro, then Cancel subscription, or use the same button on flockcorp.com/pro. It takes two taps and there is nobody to call. Until the paid period ends you can take it back with Keep Pro. You can also write to social@flockcorp.com and we will cancel it for you. Payment method and invoices, in the same place, is only for your card and receipts."],
    ["li", "Cancelling stops the next charge. You keep Pro until the end of the period you already paid for."],
    ["li", "A record by email: once your purchase goes through, we email the address you paid with the plan, the price, how often it renews, how to cancel and the refund window."],
    ["li", "Promotion codes: a code typed at checkout, or carried by a link to flockcorp.com/pro, lowers the price for as long as that code lasts, and checkout shows the lowered price before you pay. After it ends, the plan renews at its regular price. A code that has ended or does not apply to you is not used."],
    ["li", "Refunds: if you change your mind, write to social@flockcorp.com within 14 days of your first payment and we refund it in full. After that, payments are not refunded except where the law requires it."],
    ["li", "Under 18: a parent or guardian needs to make the purchase with their own payment method. If someone under 18 bought Flock Pro, a parent or guardian can write to us and we will cancel it and refund it."],
    ["li", "Price changes: a new price applies to your plan only after we have emailed you about it, at least 30 days ahead, and you can cancel before it does."],
    ["li", "Tax: where sales tax applies, it is added at checkout and shown before you pay."],
    ["li", "If a payment fails, Stripe tries again for a short time. If it still fails, Pro ends."],
    ["li", "Deleting your Flock account cancels a web subscription at once and ends Pro. If that is within 14 days of your first payment, write to us and we refund it."],
    ["li", "Buying in both places means paying twice. If you already have Pro from the App Store, do not buy it again on the web, and the other way round."],
    ["p", "Roost, the venue plan, is billed under section 9.6."],
    ["p", "We never collect or store card numbers, bank details, or any other payment credential. Card payments on flockcorp.com are taken by Stripe. Bill splitting inside Flock moves no money: it opens Venmo, Cash App or Zelle on your phone, and what happens there is between you and them."],
    ["h2", "11. Intellectual property & copyright"],
    ["p", "Flock, its name, its logo, its birds, its designs and the software behind the service are owned by Flock Social LLC and protected by copyright and trade mark law. Nothing in these Terms transfers any of that to you. You may not use our name or logo without our written permission, except to refer to Flock accurately."],
    ["p", "If you believe content on Flock infringes your copyright, send a notice to social@flockcorp.com with: enough detail to identify the copyrighted work; enough detail to find the content you say infringes it; your contact details; a statement that you believe in good faith that the use is not authorised by the owner, its agent, or the law; a statement that the information in your notice is accurate and, under penalty of perjury, that you are the owner or authorised to act for the owner; and your signature, electronic or physical. We will respond in accordance with the Digital Millennium Copyright Act and other applicable law, which can include removing the content and terminating a repeat infringer's account. If your content was removed and you believe that was a mistake, you can send a counter-notice to the same address."],
    ["h2", "12. Termination, bans, and deleting your account"],
    ["p", "You may stop using Flock and delete your account at any time from the app (You → Delete account, at the bottom of that tab) or via our account deletion page. Deleting your account also deletes every flock you created, including its chat, RSVPs, and votes, for everyone who was in it, except a plan whose bill split somebody else paid and somebody besides you still owes on, which passes to the person who paid (or, if they have left the plan or been banned, to another member of it). It also removes your direct message threads from the other person's app. Deletion is irreversible. Our Privacy Policy lists exactly what is erased and the few things that survive."],
    ["p", "We may suspend or terminate your access, with or without notice, if you break these Terms or the Community Guidelines, if we are required to by law, or if we reasonably believe it is necessary to protect other people. Serious violations, and anything involving a child, result in a permanent ban. Deleting a banned account does not lift the ban, and creating a new account to get around one is itself a violation."],
    ["p", "We may also stop offering Flock, in whole or in part, at any time. If we shut the service down we will give reasonable notice where we can. Sections 6, 7, 8, 11, 13, 14, 15, 16 and 17 survive the end of this agreement. Section 16 is in that list because it is the part Apple is entitled to rely on, and a term that stops applying the moment the agreement ends would not be worth much to anybody."],
    ["h2", "13. Disclaimers"],
    ["p", "Flock is provided \"as is\" and \"as available\", without warranties of any kind, express or implied. To the maximum extent permitted by law we disclaim the implied warranties of merchantability, fitness for a particular purpose, title and non-infringement. We do not warrant that Flock will be uninterrupted, secure, error-free, or available at any particular time; that any prediction, listing, price, opening time, event or answer is accurate or complete; or that any defect will be corrected. Flock depends on services run by other companies, and we do not control them."],
    ["p", "We are not responsible for the conduct of any user, for any venue, or for anything that happens when you meet someone or go somewhere. Some places do not allow the exclusion of implied warranties, so parts of this may not apply to you."],
    ["h2", "14. Limitation of liability"],
    ["p", "To the maximum extent permitted by law, Flock Social LLC is not liable for indirect, incidental, special, consequential, exemplary or punitive damages, or for lost profits, lost revenue, lost data, lost goodwill or business interruption, arising from or relating to your use of Flock, whatever the theory of liability and even if we were told such damages were possible."],
    ["p", "To the maximum extent permitted by law, our total liability to you for all claims relating to Flock is limited to the greater of one hundred United States dollars or the amount you actually paid us in the twelve months before the claim arose. Flock is free to use, so for most people that figure is one hundred dollars."],
    ["p", "These limits do not apply to liability that cannot be excluded or limited by law, including for fraud, for death or personal injury caused by negligence, and, depending on where you live, to your statutory consumer rights. If you live somewhere that does not allow some of these limits, they apply to you only as far as that law allows."],
    ["h2", "15. Indemnity"],
    ["p", "If someone brings a claim against Flock Social LLC because of content you posted, because you broke these Terms or the law, or because you infringed someone else's rights, you agree to cover our costs for that claim, including reasonable legal fees."],
    ["p", "If you use Flock as a venue, that also covers claims brought against us because a fact you asserted through the dashboard was false or misleading: hours, prices, deals, events, capacity, or occupancy reports. It is deliberately narrow. It covers what you asserted. It does not cover what users or source distributions said about you."],
    ["p", "We will tell you about any claim we want covered, and you may not settle it in a way that admits anything on our behalf without our agreement."],
    ["h2", "16. Terms that apply if you got Flock from the App Store"],
    ["p", "If you got Flock from Apple's App Store, the following applies, and it prevails over anything in these Terms that conflicts with it."],
    ["li", "This agreement is with us, not Apple. These Terms are between you and Flock Social LLC only. Apple is not a party to them and is not responsible for Flock or its content."],
    ["li", "Scope of the licence. The licence in section 3 is non-transferable and is limited to using Flock on any Apple-branded product that you own or control, as permitted by the Usage Rules in the Apple Media Services Terms and Conditions, except that Flock may be accessed by other accounts associated with you through Family Sharing or volume purchasing."],
    ["li", "Support. We are solely responsible for any maintenance and support for Flock. Apple has no obligation to furnish any maintenance or support services."],
    ["li", "Warranty. We are solely responsible for any product warranties, whether express or implied by law, to the extent they are not effectively disclaimed. If Flock fails to conform to any applicable warranty, you may notify Apple, and Apple will refund the purchase price, if any, for the app. To the maximum extent permitted by applicable law, Apple has no other warranty obligation whatsoever with respect to Flock, and any other claims, losses, liabilities, damages, costs or expenses attributable to any failure to conform to any warranty are our responsibility."],
    ["li", "Product claims. We, not Apple, are responsible for addressing any claims by you or a third party relating to Flock or your possession and use of it, including product liability claims, any claim that Flock fails to conform to any legal or regulatory requirement, and claims arising under consumer protection, privacy or similar legislation, including in connection with Flock's use of the HealthKit and HomeKit frameworks, which Flock does not use."],
    ["li", "Intellectual property claims. If a third party claims that Flock or your possession and use of it infringes their intellectual property rights, we, not Apple, are solely responsible for the investigation, defence, settlement and discharge of that claim."],
    ["li", "Legal compliance. You represent and warrant that you are not located in a country subject to a United States Government embargo or designated as a \"terrorist supporting\" country, and that you are not listed on any United States Government list of prohibited or restricted parties."],
    ["li", "Contact. Questions, complaints and claims about Flock go to Flock Social LLC at social@flockcorp.com, 2610 Long Ridge Dr, Hellertown, PA 18055."],
    ["li", "Third-party terms. You must comply with any applicable third-party terms of agreement when using Flock."],
    ["li", "Apple as third-party beneficiary. Apple and Apple's subsidiaries are third-party beneficiaries of these Terms, and upon your acceptance of them Apple will have the right, and is deemed to have accepted the right, to enforce these Terms against you as a third-party beneficiary of them."],
    ["h2", "17. Governing law"],
    ["p", "These Terms are governed by the laws of the Commonwealth of Pennsylvania, without regard to conflict-of-laws rules, and by any federal law of the United States that applies. Where the law of the place you live gives you rights that cannot be overridden by an agreement like this one, those rights still apply and nothing here takes them away."],
    ["p", "Before starting any formal dispute, please write to us at social@flockcorp.com and give us a chance to sort it out. Most things can be."],
    ["p", "If any part of these Terms is found unenforceable, the rest stays in force. Our not enforcing something is not a waiver of it. You may not transfer these Terms to anyone else; we may transfer them to a successor if the business changes hands. These Terms, with the Privacy Policy and the Community Guidelines, are the whole agreement between us about Flock."],
    ["h2", "18. Changes to these Terms"],
    ["p", "We may update these Terms. We will post the new effective date at the top and, for material changes, provide in-app notice before the change takes effect. If you keep using Flock after that, you accept the new version. If you do not agree with it, delete your account."],
    ["h2", "19. Contact"],
    ["p", "Questions about these Terms, or anything else: social@flockcorp.com. A human reads that inbox. Our postal address is 2610 Long Ridge Dr, Hellertown, PA 18055."],
  ],
};

// The pages sitemap.xml lists, so a crawler that lands on one document can
// discover the rest; /pro is in neither, and the two lists change together.
// /how-it-works, /ai, /flux, /research and /papers/owl are prerendered HTML
// for every visitor (scripts/build-cloudflare.js PRERENDER). /guidelines and
// /delete-account have no bot rendering yet; the links still resolve for the
// JS-rendering crawlers and for humans.
const NAV_LINKS = [
  ['/', 'Home'],
  ['/how-it-works', 'How it works: a plan step by step'],
  ['/ai', 'How the AI works: the four models in Flock'],
  ['/flux', 'Flux: the people counter for venues'],
  ['/research', 'Research: how the crowd forecast and the people counter were tested'],
  ['/papers/owl', 'The Owl paper: a thermal vision model for counting people'],
  ['/about', 'About: who makes Flock and where things stand'],
  ['/support', 'Support and common questions'],
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
  ['/guidelines', 'Community Guidelines'],
  ['/delete-account', 'Delete your account'],
];

// Verbatim copy of the @graph in public/index.html, which is the response a
// bot would otherwise have received on these routes. Kept identical so the
// site describes one Organization and one WebApplication no matter which
// surface a crawler read. aiCrawlerSurface.test.js pins the two copies to
// each other. The editing rules (no fabricated ratings, the App Store listing
// as the app's sameAs and installUrl and never the Organization's, the free
// Offer beside Flock Pro's two while PAYWALL_ENABLED is on) are documented in
// index.html and bind here too.
const SITE_GRAPH = [
  {
    '@type': 'Organization',
    '@id': 'https://www.flockcorp.com/#organization',
    name: 'Flock',
    alternateName: 'Flock Social',
    legalName: 'Flock Social LLC',
    url: 'https://www.flockcorp.com/',
    email: 'social@flockcorp.com',
    description: 'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life. Friends use it to turn group-chat plans into real nights out: they vote on where to go, share what they can spend without anyone else seeing it, and see how busy a place will be before they arrive. Restaurants and bars use it to see when groups are coming and post deals to fill their slow nights. Flock already has about 100 users and 10 venues on board, and it’s live on the App Store and at flockcorp.com.',
    logo: {
      '@type': 'ImageObject',
      '@id': 'https://www.flockcorp.com/#logo',
      url: 'https://www.flockcorp.com/logo512.png',
      width: 512,
      height: 512,
      caption: 'Flock',
    },
    foundingDate: '2026-09',
    address: {
      '@type': 'PostalAddress',
      addressRegion: 'PA',
      addressCountry: 'US',
    },
    founder: { '@id': 'https://www.flockcorp.com/#jayden-bansal' },
    sameAs: [
      'https://www.youtube.com/@flock-social2026',
      'https://github.com/bansaljayden/flock-social',
    ],
    award: '1st place in Innovation Plan at Pennsylvania DECA States',
  },
  {
    '@type': 'Person',
    '@id': 'https://www.flockcorp.com/#jayden-bansal',
    name: 'Jayden Bansal',
    jobTitle: 'Solo Technical Founder & CEO',
    url: 'https://www.flockcorp.com/about',
    worksFor: { '@id': 'https://www.flockcorp.com/#organization' },
  },
  {
    '@type': 'Person',
    '@id': 'https://www.flockcorp.com/#asad-ali',
    name: 'Asad Ali',
    jobTitle: 'Growth & Competitions Lead',
    url: 'https://www.flockcorp.com/about',
    worksFor: { '@id': 'https://www.flockcorp.com/#organization' },
  },
  {
    '@type': 'WebSite',
    '@id': 'https://www.flockcorp.com/#website',
    url: 'https://www.flockcorp.com/',
    name: 'Flock',
    alternateName: 'Flock Social',
    description: 'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life.',
    inLanguage: 'en-US',
    publisher: { '@id': 'https://www.flockcorp.com/#organization' },
  },
  {
    '@type': 'WebApplication',
    '@id': 'https://www.flockcorp.com/#app',
    name: 'Flock',
    url: 'https://www.flockcorp.com/',
    sameAs: [
      'https://apps.apple.com/app/id6781442127',
    ],
    installUrl: 'https://apps.apple.com/app/id6781442127',
    applicationCategory: 'LifestyleApplication',
    operatingSystem: 'iOS 15 or later, or any web browser',
    browserRequirements: 'Requires JavaScript.',
    description: 'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life. Friends use it to turn group-chat plans into real nights out: they vote on where to go, share what they can spend without anyone else seeing it, and see how busy a place will be before they arrive. Restaurants and bars use it to see when groups are coming and post deals to fill their slow nights. Flock already has about 100 users and 10 venues on board, and it’s live on the App Store and at flockcorp.com.',
    publisher: { '@id': 'https://www.flockcorp.com/#organization' },
    offers: [
      {
        '@type': 'Offer',
        name: 'Free',
        price: '0',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
      },
      {
        '@type': 'Offer',
        name: 'Flock Pro, monthly',
        price: '3.99',
        priceCurrency: 'USD',
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: '3.99',
          priceCurrency: 'USD',
          unitCode: 'MON',
        },
        url: 'https://www.flockcorp.com/pro',
        availability: 'https://schema.org/InStock',
      },
      {
        '@type': 'Offer',
        name: 'Flock Pro, yearly',
        price: '29.99',
        priceCurrency: 'USD',
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: '29.99',
          priceCurrency: 'USD',
          unitCode: 'ANN',
        },
        url: 'https://www.flockcorp.com/pro',
        availability: 'https://schema.org/InStock',
      },
    ],
    featureList: [
      'Create a group plan and collect RSVPs in one tap',
      'Vote as a group on where to go',
      'Private budget matching that shows the group a ceiling, never an individual amount',
      'Bill splitting with Venmo and Cash App links, and Zelle instructions',
      'Crowd level estimates for how busy a venue will be tonight',
      'Birdie, an assistant that answers plain-language questions about where to go',
      'Live location sharing inside the group, off by default',
      'Two-tap SOS to trusted contacts',
    ],
  },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Same escaper as invite-preview.js: & first, then the four that matter in
// attributes and element content.
function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// The support FAQ is DERIVED from the blocks rather than stored twice, so the
// FAQPage JSON-LD can never disagree with the visible Q&A. It reads the h3/p
// pairs between the "Common questions" h2 and the next h2. If SupportPage
// restructures, this returns fewer pairs rather than wrong ones, and the
// drift test notices the block change first anyway.
function supportFaq(blocks) {
  const faq = [];
  let inQuestions = false;
  for (let i = 0; i < blocks.length; i += 1) {
    const [tag, text] = blocks[i];
    if (tag === 'h2') {
      inQuestions = /common questions/i.test(text);
    } else if (inQuestions && tag === 'h3' && blocks[i + 1] && blocks[i + 1][0] === 'p') {
      faq.push({ q: text, a: blocks[i + 1][1] });
    }
  }
  return faq;
}

function buildJsonLd(key) {
  const meta = PAGE_META[key];
  const url = CANONICAL_HOST + meta.path;
  const graph = SITE_GRAPH.slice();
  graph.push({
    '@type': 'WebPage',
    '@id': url + '#webpage',
    url: url,
    name: meta.title,
    description: meta.description,
    inLanguage: 'en-US',
    isPartOf: { '@id': 'https://www.flockcorp.com/#website' },
    about: { '@id': 'https://www.flockcorp.com/#app' },
  });
  if (key === 'support') {
    const faq = supportFaq(PAGE_BLOCKS.support);
    if (faq.length) {
      graph.push({
        // Same @id SupportPage.js injects client-side, so the two surfaces
        // describe one FAQPage entity, not two competing ones.
        '@type': 'FAQPage',
        '@id': 'https://www.flockcorp.com/support#faq',
        mainEntity: faq.map(({ q, a }) => ({
          '@type': 'Question',
          name: q,
          acceptedAnswer: { '@type': 'Answer', text: a },
        })),
      });
    }
  }
  return { '@context': 'https://schema.org', '@graph': graph };
}

// Blocks -> semantic HTML. Consecutive li blocks join into one <ul>.
function renderBlocks(blocks) {
  let html = '';
  let inList = false;
  for (const [tag, text] of blocks) {
    if (tag === 'li' && !inList) { html += '<ul>\n'; inList = true; }
    if (tag !== 'li' && inList) { html += '</ul>\n'; inList = false; }
    html += '<' + tag + '>' + esc(text) + '</' + tag + '>\n';
  }
  if (inList) html += '</ul>\n';
  return html;
}

// Minimal, matching the site's paper palette (see GuestInvite.css). This page
// is read by machines almost every time; the CSS exists for the rare human.
const PAGE_CSS = ''
  + ':root{--mp-paper:#f1ede0;--mp-ink:#16283d;--mp-ink-2:#3d4d63;--mp-accent:#2d5a87}'
  + '@media (prefers-color-scheme:dark){:root{--mp-paper:#0f172a;--mp-ink:#f4efe3;--mp-ink-2:#c5cbd6;'
  + '--mp-accent:#8fb4d6;color-scheme:dark}}'
  + '*{box-sizing:border-box}'
  + 'body{margin:0;background:var(--mp-paper);color:var(--mp-ink-2);'
  + "font-family:'Hanken Grotesk',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;line-height:1.6}"
  + 'main{max-width:44rem;margin:0 auto;padding:clamp(20px,5vw,48px) clamp(16px,5vw,40px) 72px}'
  + 'h1,h2,h3{color:var(--mp-ink);line-height:1.2;letter-spacing:-.01em}'
  + 'h1{font-size:clamp(28px,6vw,40px)}h2{margin-top:2em}'
  + 'a{color:var(--mp-accent)}'
  + 'nav{margin-top:56px;padding-top:20px;border-top:1px solid var(--mp-ink-2)}';

function renderPage(key) {
  const meta = PAGE_META[key];
  const blocks = PAGE_BLOCKS[key];
  const url = CANONICAL_HOST + meta.path;
  const title = esc(meta.title);
  const description = esc(meta.description);
  // <-escaping < is the standard guard against a "</script" sequence in
  // any string terminating the JSON-LD block early. Our copy is our own, but
  // the guard costs nothing.
  const jsonLd = JSON.stringify(buildJsonLd(key)).replace(/</g, '\\u003c');

  const nav = NAV_LINKS
    .map(([href, label]) => '<li><a href="' + esc(href) + '">' + esc(label) + '</a></li>')
    .join('\n');

  return '<!doctype html>\n'
    + '<html lang="en">\n'
    + '<head>\n'
    + '<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + title + '</title>\n'
    + '<meta name="description" content="' + description + '">\n'
    + '<link rel="canonical" href="' + esc(url) + '">\n'
    + '<meta property="og:type" content="website">\n'
    + '<meta property="og:site_name" content="Flock">\n'
    + '<meta property="og:locale" content="en_US">\n'
    + '<meta property="og:title" content="' + title + '">\n'
    + '<meta property="og:description" content="' + description + '">\n'
    + '<meta property="og:url" content="' + esc(url) + '">\n'
    + '<meta property="og:image" content="' + OG_IMAGE + '">\n'
    + '<meta property="og:image:width" content="1200">\n'
    + '<meta property="og:image:height" content="630">\n'
    + '<meta property="og:image:alt" content="' + esc(OG_IMAGE_ALT) + '">\n'
    + '<script type="application/ld+json">' + jsonLd + '</script>\n'
    + '<style>' + PAGE_CSS + '</style>\n'
    + '</head>\n'
    + '<body>\n'
    + '<main>\n'
    + '<article>\n'
    + renderBlocks(blocks)
    + '</article>\n'
    + '<nav aria-label="Flock pages">\n'
    + '<ul>\n' + nav + '\n</ul>\n'
    + '<p>Flock Social LLC · <a href="mailto:' + CONTACT_EMAIL + '">' + CONTACT_EMAIL + '</a> · '
    + '<a href="' + CANONICAL_HOST + '/llms.txt">llms.txt</a></p>\n'
    + '</nav>\n'
    + '</main>\n'
    + '</body>\n'
    + '</html>\n';
}

// ---------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------

// The rewrite supplies ?page=<key> and Vercel merges the request's original
// query alongside it, so a crafted /about?page=privacy arrives as two values
// in undefined order. Same policy as invite-preview.js readToken: an
// ambiguous value is treated as absent, and absent falls back to the home
// document, which is true on any route.
function pickOne(values) {
  const distinct = values.filter((v, i) => values.indexOf(v) === i);
  return distinct.length === 1 ? distinct[0] : undefined;
}

function readPageKey(req) {
  let value;
  const raw = req && req.query ? req.query.page : undefined;
  if (Array.isArray(raw)) value = pickOne(raw);
  else if (typeof raw === 'string') value = raw;

  if (value === undefined && req && typeof req.url === 'string') {
    try {
      const all = new URL(req.url, 'http://localhost').searchParams.getAll('page');
      if (all.length) value = pickOne(all);
    } catch (err) {
      // Unparseable url is just a missing key.
    }
  }
  return Object.prototype.hasOwnProperty.call(PAGE_BLOCKS, value) ? value : 'home';
}

function send(res, html) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  // Vary: User-Agent is REQUIRED, not decorative: the CDN cache key is
  // host + path + query and knows nothing about the user-agent condition that
  // routed the request here. Without it, a human requesting /about could be
  // served this static document out of the edge cache instead of the React
  // app. Same reasoning, verbatim, as invite-preview.js.
  res.setHeader('Vary', 'User-Agent');
  // Content is fully static per deploy, so the edge may hold it for an hour;
  // a deploy purges the CDN anyway.
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.end(html);
}

async function handler(req, res) {
  let key = 'home';
  try {
    key = readPageKey(req);
    const html = renderPage(key);
    res.setHeader('Link', '<' + CANONICAL_HOST + PAGE_META[key].path + '>; rel="canonical"');
    send(res, html);
  } catch (err) {
    // Never a 500: a crawler that caches a failure poisons the answer index.
    // The floor is a minimal true document, not an error page.
    console.error('marketing-page: fallback document:', (err && err.name) || 'Error');
    try {
      send(res, '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">'
        + '<title>Flock | Nurturing friendship, one flock at a time</title>'
        + '<meta name="description" content="Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life.">'
        + '</head><body><main><h1>Flock</h1>'
        + '<p>Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life. Friends use it to turn group-chat plans into real nights out: they vote on where to go, share what they can spend without anyone else seeing it, and see how busy a place will be before they arrive. Restaurants and bars use it to see when groups are coming and post deals to fill their slow nights. Flock already has about 100 users and 10 venues on board, and it’s live on the App Store and at flockcorp.com.</p>'
        + '<p><a href="https://www.flockcorp.com/">flockcorp.com</a></p>'
        + '</main></body></html>\n');
    } catch (sendErr) {
      // Headers already flushed; throwing here would be the 500 this file
      // exists to avoid.
    }
  }
}

module.exports = handler;

// Named handles for unit testing. Vercel treats the function itself as the
// handler and ignores extra properties hung off it.
module.exports.PAGE_META = PAGE_META;
module.exports.PAGE_BLOCKS = PAGE_BLOCKS;
module.exports.NAV_LINKS = NAV_LINKS;
module.exports.SITE_GRAPH = SITE_GRAPH;
module.exports.supportFaq = supportFaq;
module.exports.buildJsonLd = buildJsonLd;
module.exports.renderPage = renderPage;
module.exports.renderBlocks = renderBlocks;
module.exports.readPageKey = readPageKey;
module.exports.esc = esc;
