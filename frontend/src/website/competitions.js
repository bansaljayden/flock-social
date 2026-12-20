// The competitions Flock is entered in, and the honors it has won, as /about shows them
// (AboutPage.js).

// "By", not "Entered by": true of an entry that is in and of one being
// entered next.
const JAYDEN = 'By Jayden Bansal';
// Asad's title on the three he is on.
const JAYDEN_AND_ASAD = 'By Jayden Bansal and Asad Ali (Growth & Competitions Lead)';

// An entry with two carries `logos` in place of `logo`.
const logo = (file, width, height) => ({ src: `/logos/competitions/${file}`, width, height });

// Upcoming first (soonest first), then newest first. `status` is what
// renders; `date` is its machine-readable date.
export const COMPETITIONS = [
  {
    name: 'Start-Up Business Plan',
    organizer: 'DECA',
    logo: logo('deca.png', 640, 132),
    status: 'Entering, December 2026',
    date: '2026-12',
    team: JAYDEN_AND_ASAD,
  },
  {
    name: 'Diamond Challenge',
    organizer: 'University of Delaware Horn Entrepreneurship',
    logo: logo('diamond-challenge.png', 582, 192),
    status: 'Entering, January 2027',
    date: '2027-01',
    team: JAYDEN_AND_ASAD,
  },
  {
    name: 'Blue Ocean Competition',
    organizer: 'Blue Ocean Student Entrepreneurs',
    logo: logo('blue-ocean.png', 614, 192),
    status: 'Entering, February 2027',
    date: '2027-02',
    team: JAYDEN,
  },
  {
    name: 'Jacobson Innovator Competition',
    organizer: 'University of Iowa',
    logo: logo('university-of-iowa.png', 640, 186),
    status: 'Pitched at the finale, December 16, 2026',
    date: '2026-12-16',
    team: JAYDEN,
  },
  {
    name: 'AwardX International',
    organizer: 'LaunchX',
    // Two logos: the competition's and the one who
    // runs it, a tile each.
    logos: [logo('awardx.png', 640, 114), logo('launchx.png', 192, 192)],
    status: 'Submitted November 13, 2026',
    date: '2026-11-13',
    team: JAYDEN,
  },
  {
    name: 'LionCage',
    organizer: 'Penn State Great Valley LaunchBox',
    logo: logo('launchbox.png', 640, 166),
    status: 'Pitched at the finale, November 6, 2026',
    date: '2026-11-06',
    team: JAYDEN,
  },
  {
    name: '2027 Global Health Challenge',
    organizer: 'MIT Solve',
    logo: logo('mit-solve.png', 640, 150),
    status: 'Submitted November 2026',
    date: '2026-11',
    team: JAYDEN,
  },
  {
    name: 'Student Impact Challenge',
    organizer: 'SXSW EDU',
    logo: logo('sxsw-edu.png', 360, 192),
    status: 'Submitted October 2026',
    date: '2026-10',
    team: JAYDEN,
  },
  {
    name: 'High School Entrepreneurship and AI Video Pitch',
    organizer: 'Stevens Institute of Technology',
    logo: logo('stevens.png', 640, 172),
    status: 'Submitted October 2026',
    date: '2026-10',
    team: JAYDEN,
  },
  {
    name: 'Congressional App Challenge',
    organizer: 'U.S. House of Representatives',
    logo: logo('congressional-app-challenge.png', 270, 192),
    status: 'Submitted October 2026',
    date: '2026-10',
    team: JAYDEN,
  },
  {
    name: 'Pirates Pitch for High School Students',
    organizer: 'Seton Hall University',
    logo: logo('seton-hall.png', 574, 192),
    status: 'Submitted October 2026',
    date: '2026-10',
    team: JAYDEN,
  },
  {
    name: 'Conrad Challenge',
    organizer: 'Space Center Houston',
    logo: logo('conrad.png', 340, 192),
    status: 'Accepted into the Innovation Stage, October 2026',
    date: '2026-10',
    team: JAYDEN_AND_ASAD,
  },
];

// Newest first; see "How to add an honor" above.
export const HONORS = [
  { when: 'December 16, 2026', date: '2026-12-16', what: '3rd place and $500 in seed money in the Fall 2026 Innovator Competition, run by the Jacobson Institute at the University of Iowa.' },
  { when: 'November 25, 2026', date: '2026-11-25', what: 'One of 10 finalists, out of 482 applications from more than 60 countries, in the 2026 AwardX International Entrepreneurship Competition, run by LaunchX.' },
  { when: 'November 6, 2026', date: '2026-11-06', what: '2nd place in the Technology category and the Rising Entrepreneur Award at the LionCage Pitch Competition, Penn State Great Valley.' },
  { when: '2026', what: '1st place in Innovation Plan at Pennsylvania DECA States.' },
];
