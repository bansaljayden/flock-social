#!/usr/bin/env node

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(FRONTEND_DIR, 'public', 'cards');
const MANIFEST = path.join(FRONTEND_DIR, 'src', 'website', 'shareCards.json');
const ORIGIN = 'https://www.flockcorp.com';

const PAPER = '#f9f8f4';
const INK = '#16283d';
const STEEL = '#2d5a87';
const NAVY = '#0b1a2e';
const CREAM = '#f4efe3';
const BLUSH = '#F4C6CF';

const uri = (rel, type) => `data:${type};base64,${fs.readFileSync(path.join(FRONTEND_DIR, rel)).toString('base64')}`;
const img = {
  logo: uri('public/flock-logo.png', 'image/png'),
  forecast: uri('scripts/card-art/forecast-paper-p1.png', 'image/png'),
  owl: uri('scripts/card-art/owl-paper-p1.png', 'image/png'),
  drops: uri('scripts/card-art/drops-nine.webp', 'image/webp'),
  fireworks: uri('scripts/card-art/fireworks-nine.webp', 'image/webp'),
  kids: uri('scripts/card-art/kids-nine.webp', 'image/webp'),
  day: uri('scripts/card-art/day-nine.webp', 'image/webp'),
  hikes: uri('scripts/card-art/day-hikes.webp', 'image/webp'),
  plunges: uri('scripts/card-art/day-plunges.webp', 'image/webp'),
  dinners: uri('scripts/card-art/day-dinners.webp', 'image/webp'),
  brunch: uri('scripts/card-art/day-brunch.webp', 'image/webp'),
  runs: uri('scripts/card-art/day-runs.webp', 'image/webp'),
  skates: uri('scripts/card-art/winter-skates.webp', 'image/webp'),
  swan: uri('scripts/card-art/winter-ice.webp', 'image/webp'),
  soup: uri('scripts/card-art/winter-dining.webp', 'image/webp'),
  cow: uri('scripts/card-art/winter-fairs.webp', 'image/webp'),
  cards: uri('scripts/card-art/winter-cards.webp', 'image/webp'),
  engine: uri('scripts/card-art/winter-trains.webp', 'image/webp'),
  chameleon: uri('scripts/card-art/winter-reptiles.webp', 'image/webp'),
  bouquet: uri('scripts/card-art/winter-bridal.webp', 'image/webp'),
  sneaker: uri('scripts/card-art/winter-runs.webp', 'image/webp'),
  redcar: uri('scripts/card-art/winter-lights.webp', 'image/webp'),
  whiteskates: uri('scripts/card-art/winter-rinks.webp', 'image/webp'),
  igloo: uri('scripts/card-art/winter-igloos.webp', 'image/webp'),
  magnifier: uri('scripts/card-art/winter-mystery.webp', 'image/webp'),
  observatory: uri('scripts/card-art/winter-stars.webp', 'image/webp'),
  owls: uri('scripts/card-art/winter-owls.webp', 'image/webp'),
  churchbell: uri('scripts/card-art/winter-mlk.webp', 'image/webp'),
  groundhog: uri('scripts/card-art/winter-groundhogs.webp', 'image/webp'),
  lion: uri('scripts/card-art/winter-lunar.webp', 'image/webp'),
  drum: uri('scripts/card-art/winter-parades.webp', 'image/webp'),
  four: uri('public/ai-figures/four-models-v3@2x.webp', 'image/webp'),
  flux: uri('public/sensor/flux-hero@2x.webp', 'image/webp'),
  asad: uri('public/people/asad-ali-520.webp', 'image/webp'),
  jayden: uri('public/people/jayden-bansal-520.webp', 'image/webp'),
  chat: uri('public/screenshots/chat-dark-v4@2x.webp', 'image/webp'),
  owner: uri('public/screenshots/owner-dashboard-dark-v5@2x.webp', 'image/webp'),
  card: uri('public/screenshots/venue-card-events-dark-v4@2x.webp', 'image/webp'),
  nest: uri('public/screenshots/vote-dark-v4@2x.webp', 'image/webp'),
};
const display = uri('src/fonts/Fraunces-var.woff2', 'font/woff2');
const body = uri('src/fonts/HankenGrotesk-var.woff2', 'font/woff2');

// One card per prerendered page besides "/". `alt` describes the picture as
// a screen reader should hear it; `panel` is the right-hand side.
const CARDS = [
  {
    route: '/research',
    name: 'research',
    title: 'Forecasting and counting crowds',
    line: 'Two papers: how busy a place will be, and how many people are in a room.',
    alt: 'Flock research. Forecasting and counting crowds. The first pages of the two papers.',
    panel: `<div class="panel navy">
      <img class="page back" src="${img.owl}" alt="">
      <img class="page front" src="${img.forecast}" alt="">
    </div>`,
  },
  {
    route: '/papers/owl',
    name: 'owl-paper',
    title: 'Owl, a thermal vision model',
    line: 'The research paper on counting the people in a room from their heat.',
    alt: 'Owl, a thermal vision model for counting people. The first page of the research paper.',
    panel: `<div class="panel navy"><img class="page alone" src="${img.owl}" alt=""></div>`,
  },
  {
    route: '/ai',
    name: 'ai',
    title: 'How the AI works',
    line: 'Starling forecasts crowds, Owl counts people, and Birdie and Roost give advice.',
    alt: 'How the AI in Flock works. A diagram of its four models: Starling, Owl, Birdie and Roost.',
    panel: `<div class="panel plain"><img class="figure" src="${img.four}" alt=""></div>`,
  },
  {
    route: '/venues',
    name: 'venues',
    title: 'Be the place the group picks',
    line: 'A free account for restaurants, bars and venues: see who has you in their vote.',
    alt: 'Flock for venues. Be the place the group picks. Two screens of the app: a venue dashboard and a venue card with its events.',
    panel: `<div class="panel navy">
      <div class="shot a"><img src="${img.owner}" alt=""></div>
      <div class="shot b"><img src="${img.card}" alt=""></div>
    </div>`,
  },
  {
    route: '/flux',
    name: 'flux',
    title: 'Flux, the people counter',
    line: 'A small sensor that counts a room by its heat and sends only numbers.',
    alt: 'Flux, the people counter. A drawing of the sensor.',
    panel: `<div class="panel navy"><div class="plate"><img src="${img.flux}" alt=""></div></div>`,
  },
  {
    route: '/about',
    name: 'about',
    title: 'About Flock',
    line: 'Who makes Flock, how it started, and where it competes.',
    alt: 'About Flock. Jayden Bansal, solo technical founder and CEO, and Asad Ali, growth and competitions lead.',
    panel: `<div class="panel navy people">
      <div class="person"><img class="face" src="${img.jayden}" alt=""><b>Jayden Bansal</b><span>Solo Technical Founder &amp; CEO</span></div>
      <div class="person"><img class="face" src="${img.asad}" alt=""><b>Asad Ali</b><span>Growth &amp; Competitions Lead</span></div>
    </div>`,
  },
  {
    route: '/survey',
    name: 'survey',
    title: 'Do more plans happen with Flock?',
    line: '726 answers to the 2026 Flock survey.',
    alt: 'Do more plans happen with Flock? 89.9% of 726 survey answers said yes.',
    panel: `<div class="panel navy"><div style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;text-align:center;color:${CREAM};font-size:30px;line-height:1.3"><b style="display:block;color:${CREAM};font-size:128px;line-height:1;letter-spacing:-.045em">89.9%</b>said more of their<br>plans happen<span style="display:flex;gap:3px;width:400px;height:16px;margin:30px auto 0"><i style="flex:653;background:${BLUSH};border-radius:4px 0 0 4px"></i><i style="flex:73;background:#77849a;border-radius:0 4px 4px 0"></i></span></div></div>`,
  },
  {
    route: '/how-it-works',
    name: 'how-it-works',
    title: 'How Flock works',
    line: 'How a plan comes together, from the first invite to splitting the bill.',
    alt: 'How Flock works. Two screens of the app: a group chat choosing a place, and the vote.',
    panel: `<div class="panel navy shots">
      <div class="shot a"><img src="${img.chat}" alt=""></div>
      <div class="shot b"><img src="${img.nest}" alt=""></div>
    </div>`,
  },
  {
    // The area pages (/tonight/<area>) share it.
    route: '/tonight',
    name: 'tonight',
    title: 'Trivia nights near you',
    line: 'Weekly trivia, karaoke, bingo and live music, by area and by day.',
    alt: 'Trivia nights near you. A list of tonight: trivia at 7, music bingo at 7:30, karaoke at 8 and live music at 9.',
    panel: `<div class="panel navy nights">
      <b>Tonight</b>
      ${[['7 PM', 'Trivia'], ['7:30 PM', 'Music bingo'], ['8 PM', 'Karaoke'], ['9 PM', 'Live music']]
    .map(([at, what]) => `<div class="night"><span>${at}</span>${what}</div>`).join('')}
    </div>`,
  },
  {
    // Its area pages share it too.
    route: '/this-weekend',
    name: 'this-weekend',
    title: 'Things to do this weekend near&nbsp;you',
    line: 'Festivals, shows and weekly nights, Friday to Sunday. Pick up to four and your friends vote.',
    alt: 'Things to do this weekend near you. A list: karaoke on Friday, an ice festival and a record fair on Saturday, and a model train show on Sunday.',
    panel: `<div class="panel navy nights">
      <b>This weekend</b>
      ${[['Friday', 'Karaoke'], ['Saturday', 'Ice festival'], ['Saturday', 'Record fair'], ['Sunday', 'Model trains']]
    .map(([day, what]) => `<div class="night"><span>${day}</span>${what}</div>`).join('')}
    </div>`,
  },
  {
    // Its area pages share it too.
    route: '/things-to-do',
    name: 'things-to-do',
    title: 'Things to do with friends near&nbsp;you',
    line: 'Bowling, skating, climbing and more. Pick up to four and your friends vote.',
    alt: 'Things to do with friends near you. A vote between bowling, ice skating, an escape room and mini golf.',
    panel: `<div class="panel navy nights">
      <b>Saturday</b>
      ${[['4 votes', 'Bowling'], ['3 votes', 'Ice skating'], ['1 vote', 'Escape room'], ['1 vote', 'Mini golf']]
    .map(([votes, what]) => `<div class="night"><span>${votes}</span>${what}</div>`).join('')}
    </div>`,
  },
  {
    // Its area pages share it too.
    route: '/new-years-eve',
    name: 'new-years-eve',
    title: "New Year's Eve near&nbsp;you",
    line: 'What is on and when it starts. Pick up to four and your friends vote.',
    alt: "New Year's Eve near you. A list of the night: dinner at 6, a live band at 8, a DJ party at 9 and fireworks at midnight.",
    panel: `<div class="panel navy nights">
      <b>New Year's Eve</b>
      ${[['6 PM', 'Dinner'], ['8 PM', 'Live band'], ['9 PM', 'DJ party'], ['Midnight', 'Fireworks']]
    .map(([at, what]) => `<div class="night"><span>${at}</span>${what}</div>`).join('')}
    </div>`,
  },
  {
    route: '/new-years-eve/drops',
    name: 'new-years-eve-drops',
    title: "What drops on New&nbsp;Year's&nbsp;Eve",
    line: 'A 400-pound Peep, a 16-foot bologna. Find the one near you, and when it falls.',
    alt: "What drops on New Year's Eve. Paintings of a pickle, a Peep, Lincoln's hat, a strawberry, a chili cheese dog, a blueberry, a mushroom, a doughnut and a wrench.",
    panel: `<div class="panel"><img class="whole" src="${img.drops}" alt=""></div>`,
  },
  {
    route: '/new-years-eve/fireworks',
    name: 'new-years-eve-fireworks',
    title: "New&nbsp;Year's&nbsp;Eve fireworks near&nbsp;you",
    line: 'Public shows by state, and when each one starts.',
    alt: "New Year's Eve fireworks near you. Paintings of eight fireworks and a drone.",
    panel: `<div class="panel"><img class="whole" src="${img.fireworks}" alt=""></div>`,
  },
  {
    route: '/new-years-eve/kids',
    name: 'new-years-eve-kids',
    title: "Noon&nbsp;Year's&nbsp;Eve, for&nbsp;kids",
    line: 'A slime drop, an asteroid, balloons at noon. Find the one near you.',
    alt: "Noon Year's Eve, for kids. Paintings of green slime, an asteroid, a ball of bricks, a zebra ball, a Peep, a ball of handprints, a cake, a fire truck and bouncy balls.",
    panel: `<div class="panel"><img class="whole" src="${img.kids}" alt=""></div>`,
  },
  {
    route: '/new-years-day',
    name: 'new-years-day',
    title: "New&nbsp;Year's&nbsp;Day near&nbsp;you",
    line: 'Hikes, polar plunges, runs, and pork and sauerkraut. Pick up to four and your friends vote.',
    alt: "New Year's Day near you. Paintings of hiking boots, a polar bear in a wool hat, a trail sign, a banjo, a pork and sauerkraut dinner, a flask, mittens, a running shoe and a gold parasol.",
    panel: `<div class="panel"><img class="whole" src="${img.day}" alt=""></div>`,
  },
  {
    route: '/new-years-day/first-day-hikes',
    name: 'new-years-day-hikes',
    title: 'First Day Hikes 2027',
    line: 'Guided hikes on January 1, by state: when each one starts and how far it goes.',
    alt: 'First Day Hikes 2027. A painting of hiking boots with red laces.',
    panel: `<div class="panel one"><img src="${img.hikes}" alt=""></div>`,
  },
  {
    route: '/new-years-day/polar-plunges',
    name: 'new-years-day-plunges',
    title: "New&nbsp;Year's&nbsp;Day polar plunges",
    line: 'Who runs into the water on January 1, 2027, and at what hour.',
    alt: "New Year's Day polar plunges. A painting of a polar bear in a wool hat, up to its waist in water.",
    panel: `<div class="panel one"><img src="${img.plunges}" alt=""></div>`,
  },
  {
    route: '/new-years-day/pork-and-sauerkraut',
    name: 'new-years-day-dinners',
    title: 'Pork and sauerkraut, January&nbsp;1',
    line: 'Fire companies, churches and restaurants that serve it, and their hours.',
    alt: 'Pork and sauerkraut, January 1. A painting of a plate of roast pork, sauerkraut and mashed potatoes.',
    panel: `<div class="panel one"><img src="${img.dinners}" alt=""></div>`,
  },
  {
    route: '/new-years-day/brunch',
    name: 'new-years-day-brunch',
    title: "New&nbsp;Year's&nbsp;Day brunch and&nbsp;dinner",
    line: 'Restaurants open on January 1, 2027, and their hours.',
    alt: "New Year's Day brunch and dinner. A painting of a stack of pancakes with blueberries.",
    panel: `<div class="panel one"><img src="${img.brunch}" alt=""></div>`,
  },
  {
    route: '/new-years-day/runs',
    name: 'new-years-day-runs',
    title: "New&nbsp;Year's&nbsp;Day runs and&nbsp;5Ks",
    line: 'Where to run or walk on January 1, 2027, with start times and prices.',
    alt: "New Year's Day runs and 5Ks. A painting of a red running shoe.",
    panel: `<div class="panel one"><img src="${img.runs}" alt=""></div>`,
  },
  {
    route: '/winter',
    name: 'winter',
    title: 'Winter 2027 festivals and shows',
    line: 'Ice festivals, restaurant weeks, the Farm Show and polar plunges, January to March.',
    alt: 'Winter 2027 festivals and shows. A painting of ice skates.',
    panel: `<div class="panel one"><img src="${img.skates}" alt=""></div>`,
  },
  {
    route: '/winter/ice-festivals',
    name: 'winter-ice',
    title: 'Ice festivals 2027',
    line: 'Which towns carve it, which weekend, and what else is on.',
    alt: 'Ice festivals 2027. A painting of a swan carved from ice.',
    panel: `<div class="panel one"><img src="${img.swan}" alt=""></div>`,
  },
  {
    route: '/winter/restaurant-weeks',
    name: 'winter-dining',
    title: 'Restaurant weeks, winter&nbsp;2027',
    line: 'Dates and menu prices, from Philadelphia to Pittsburgh and Baltimore.',
    alt: 'Restaurant weeks, winter 2027. A painting of a bowl of soup with a spoon and a blue napkin.',
    panel: `<div class="panel one"><img src="${img.soup}" alt=""></div>`,
  },
  {
    route: '/winter/shows-and-fairs',
    name: 'winter-fairs',
    title: 'Shows and&nbsp;fairs, winter&nbsp;2027',
    line: 'The Farm Show, flowers, cars, trains, boats and comics, with ticket prices.',
    alt: 'Shows and fairs, winter 2027. A painting of a brown and white cow with a blue prize ribbon.',
    panel: `<div class="panel one"><img src="${img.cow}" alt=""></div>`,
  },
  {
    route: '/winter/card-and-record-shows',
    name: 'winter-cards',
    title: 'Card and record shows, winter&nbsp;2027',
    line: 'Trading cards and vinyl near you, with dates, hours and entry prices.',
    alt: 'Card and record shows, winter 2027. A painting of five collecting cards in a fan, a songbird on each.',
    panel: `<div class="panel one"><img src="${img.cards}" alt=""></div>`,
  },
  {
    route: '/winter/model-train-shows',
    name: 'winter-trains',
    title: 'Model train shows, winter&nbsp;2027',
    line: 'Train meets and club layouts near you, with dates, hours and prices.',
    alt: 'Model train shows, winter 2027. A painting of a green steam locomotive.',
    panel: `<div class="panel one"><img src="${img.engine}" alt=""></div>`,
  },
  {
    route: '/winter/reptile-shows',
    name: 'winter-reptiles',
    title: 'Reptile shows, winter&nbsp;2027',
    line: 'Expos near you for snakes, lizards and frogs, with dates, hours and prices.',
    alt: 'Reptile shows, winter 2027. A painting of a green chameleon on a branch.',
    panel: `<div class="panel one"><img src="${img.chameleon}" alt=""></div>`,
  },
  {
    route: '/winter/bridal-shows',
    name: 'winter-bridal',
    title: 'Bridal shows and wedding&nbsp;expos&nbsp;2027',
    line: 'Most are free to get into. The dates, the hours and the places.',
    alt: 'Bridal shows and wedding expos 2027. A painting of a bouquet of blush and ivory roses with a navy ribbon.',
    panel: `<div class="panel one"><img src="${img.bouquet}" alt=""></div>`,
  },
  {
    route: '/winter/owl-prowls-and-moon-hikes',
    name: 'winter-owls',
    title: 'Owl prowls and moon&nbsp;hikes&nbsp;2027',
    line: 'Night walks and stargazing near you, with dates, hours and prices.',
    alt: 'Owl prowls and moon hikes 2027. A painting of a great horned owl on a bare branch.',
    panel: `<div class="panel one"><img src="${img.owls}" alt=""></div>`,
  },
  {
    route: '/winter/polar-plunges',
    name: 'winter-plunges',
    title: 'Polar bear plunges, winter&nbsp;2027',
    line: 'Who jumps in after January 1, where, and what it costs.',
    alt: 'Polar bear plunges, winter 2027. A painting of a polar bear in a wool hat, up to its waist in water.',
    panel: `<div class="panel one"><img src="${img.plunges}" alt=""></div>`,
  },
  {
    route: '/winter/christmas-lights',
    name: 'winter-lights',
    title: 'Christmas lights still on in&nbsp;January',
    line: 'Light shows open after New Year\'s Day, with last nights, hours and prices.',
    alt: 'Christmas lights still on in January 2027. A painting of a small red car with a wreath on the back under an arch of colored lights.',
    panel: `<div class="panel one"><img src="${img.redcar}" alt=""></div>`,
  },
  {
    route: '/winter/ice-rinks',
    name: 'winter-rinks',
    title: 'Outdoor ice rinks open in&nbsp;winter&nbsp;2027',
    line: 'Places to skate outside near you, with last days, hours and prices.',
    alt: 'Outdoor ice rinks open in winter 2027. A painting of a pair of white figure skates.',
    panel: `<div class="panel one"><img src="${img.whiteskates}" alt=""></div>`,
  },
  {
    route: '/winter/igloo-dining',
    name: 'winter-igloos',
    title: 'Igloo dining this&nbsp;winter',
    line: 'Restaurants and wineries with igloos to book, with prices and how many fit in one.',
    alt: 'Igloo dining this winter. A painting of a clear dome with string lights, a wooden table and two chairs inside.',
    panel: `<div class="panel one"><img src="${img.igloo}" alt=""></div>`,
  },
  {
    route: '/winter/murder-mystery-dinners',
    name: 'winter-mystery',
    title: 'Murder mystery dinners&nbsp;2027',
    line: 'Dinner shows from New York to Pittsburgh, with dates, hours and prices.',
    alt: 'Murder mystery dinners 2027. A painting of a magnifying glass with a brass rim and a wooden handle.',
    panel: `<div class="panel one"><img src="${img.magnifier}" alt=""></div>`,
  },
  {
    route: '/winter/laser-shows-and-stargazing',
    name: 'winter-stars',
    title: 'Laser shows and stargazing&nbsp;2027',
    line: 'Planetarium shows and telescope nights, with dates, hours and prices.',
    alt: 'Laser shows and stargazing 2027. A painting of a small white observatory with a telescope looking out of its open dome.',
    panel: `<div class="panel one"><img src="${img.observatory}" alt=""></div>`,
  },
  {
    route: '/winter/runs',
    name: 'winter-runs',
    title: 'Runs and 5Ks, winter&nbsp;2027',
    line: 'Fun runs near you from January to March, with start times and prices.',
    alt: 'Runs and 5Ks, winter 2027. A painting of a blue and cream running shoe with its laces undone.',
    panel: `<div class="panel one"><img src="${img.sneaker}" alt=""></div>`,
  },
  {
    route: '/winter/mlk-day',
    name: 'winter-mlk',
    title: 'MLK Day 2027',
    line: 'Concerts, celebrations and days of service around January 18, with hours and prices.',
    alt: 'MLK Day 2027. A painting of a bronze church bell hanging from a wooden beam.',
    panel: `<div class="panel one"><img src="${img.churchbell}" alt=""></div>`,
  },
  {
    route: '/winter/groundhog-day',
    name: 'winter-groundhogs',
    title: 'Groundhog Day 2027',
    line: 'Punxsutawney and the smaller ones: where to be at sunrise on February 2.',
    alt: 'Groundhog Day 2027. A painting of a groundhog in a top hat and a red bow tie.',
    panel: `<div class="panel one"><img src="${img.groundhog}" alt=""></div>`,
  },
  {
    route: '/winter/lunar-new-year',
    name: 'winter-lunar',
    title: 'Lunar New Year 2027',
    line: 'Parades, lion dances and festivals around February 6.',
    alt: 'Lunar New Year 2027. A painting of the head of a dancing lion in red and gold.',
    panel: `<div class="panel one"><img src="${img.lion}" alt=""></div>`,
  },
  {
    route: '/winter/st-patricks-parades',
    name: 'winter-parades',
    title: 'St. Patrick\u2019s Day parades 2027',
    line: 'Which town marches on which weekend, and when it steps off.',
    alt: 'St. Patrick\u2019s Day parades 2027. A painting of a green marching drum with two sticks.',
    panel: `<div class="panel one"><img src="${img.drum}" alt=""></div>`,
  },
];

const page = (card) => `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  @font-face { font-family: 'Fraunces'; src: url(${display}) format('woff2'); font-weight: 100 900; }
  @font-face { font-family: 'Hanken Grotesk'; src: url(${body}) format('woff2'); font-weight: 100 900; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; }
  body { background: ${PAPER}; display: grid; grid-template-columns: minmax(0, 1fr) 560px;
         font-family: 'Hanken Grotesk', -apple-system, sans-serif; color: ${INK}; }
  .copy { padding: 0 36px 0 68px; display: flex; flex-direction: column; justify-content: center; }
  .logo { width: 76px; height: 76px; margin-bottom: 34px; }
  .logo img { width: 100%; height: 100%; display: block; border-radius: 50%; }
  h1 { font-family: 'Fraunces', Georgia, serif; font-variation-settings: 'opsz' 144; font-weight: 600;
       font-size: 58px; line-height: 1.08; letter-spacing: -0.4px; }
  .line { font-size: 24px; font-weight: 500; line-height: 1.38; margin-top: 22px; }
  .site { font-size: 21px; font-weight: 600; color: ${STEEL}; margin-top: 24px; }
  .panel { position: relative; overflow: hidden; }
  .navy { background: ${NAVY}; }
  .plain { background: ${PAPER}; display: flex; align-items: center; padding-right: 36px; }
  .one { background: #efe7d6; display: flex; align-items: center; justify-content: center; }
  .one img { max-width: 420px; max-height: 480px; }
  .figure { width: 100%; display: block; border-radius: 14px; }
  .whole { width: 100%; height: 100%; display: block; }
  .page { position: absolute; width: 300px; border-radius: 4px; box-shadow: 0 18px 40px rgba(0,0,0,.45); }
  .page.back { left: 56px; top: 92px; transform: rotate(-5deg); }
  .page.front { left: 214px; top: 58px; transform: rotate(3deg); }
  .page.alone { width: 340px; left: 110px; top: 95px; transform: rotate(2deg); }
  .plate { position: absolute; left: 40px; right: 40px; top: 94px; border-radius: 22px; overflow: hidden; }
  .plate img { display: block; width: 100%; }
  .people { display: flex; align-items: center; justify-content: center; gap: 44px; }
  .person { display: flex; flex-direction: column; align-items: center; text-align: center; width: 200px; color: ${CREAM}; }
  .face { width: 168px; height: 168px; border-radius: 50%; object-fit: cover; display: block; margin-bottom: 22px;
          border: 3px solid rgba(244, 239, 227, 0.22); }
  .initials { background: ${BLUSH}; color: ${INK}; font-family: 'Fraunces', Georgia, serif; font-weight: 600;
              font-size: 60px; display: flex; align-items: center; justify-content: center; }
  .person b { font-size: 23px; font-weight: 700; }
  .person span { font-size: 16px; margin-top: 6px; opacity: .8; line-height: 1.3; }
  .shot { position: absolute; width: 228px; border-radius: 24px; overflow: hidden; border: 1px solid rgba(244, 239, 227, 0.18); }
  .shot img { display: block; width: 100%; }
  .shot.a { left: 40px; top: 56px; }
  .shot.b { left: 292px; top: 98px; }
  .nights { display: flex; flex-direction: column; justify-content: center; padding: 0 56px; color: ${CREAM}; }
  .nights b { align-self: flex-start; background: ${BLUSH}; color: ${INK}; font-size: 24px; font-weight: 700; padding: 6px 16px; border-radius: 12px; margin-bottom: 18px; }
  .night { display: flex; align-items: baseline; font-size: 36px; font-weight: 600; padding: 22px 0; border-bottom: 1px solid rgba(244, 239, 227, 0.22); }
  .night:last-child { border-bottom: 0; }
  .night span { width: 148px; flex: none; font-size: 24px; font-weight: 500; }
</style></head>
<body>
  <div class="copy">
    <div class="logo"><img src="${img.logo}" alt=""></div>
    <h1>${card.title}</h1>
    <p class="line">${card.line}</p>
    <p class="site">flockcorp.com${card.route}</p>
  </div>
  ${card.panel}
</body></html>`;

// `node scripts/make-page-cards.mjs /flux` makes that one and leaves the rest as they are.
const asked = process.argv.slice(2);
const { chromium } = await import('playwright');
const browser = await chromium.launch();
const manifest = asked.length ? JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) : {};
try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const card of CARDS.filter(({ route }) => !asked.length || asked.includes(route))) {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
    await tab.setContent(page(card), { waitUntil: 'load' });
    await tab.evaluate(() => document.fonts.ready);
    const ok = await tab.evaluate(() => document.fonts.check('600 58px Fraunces') && document.fonts.check('500 24px "Hanken Grotesk"'));
    if (!ok) throw new Error(`${card.route}: fonts did not load; refusing to write a card in fallback type`);
    const fit = await tab.evaluate(() => {
      const h1 = document.querySelector('h1');
      const range = document.createRange();
      range.selectNodeContents(h1);
      const tops = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 1).map((r) => Math.round(r.top)));
      const copy = document.querySelector('.copy');
      return { lines: tops.size, copyH: copy.scrollHeight, w: document.body.scrollWidth, h: document.body.scrollHeight };
    });
    if (fit.lines > 2) throw new Error(`${card.route}: the title runs to ${fit.lines} lines`);
    if (fit.copyH > 630 || fit.w > 1200 || fit.h > 630) throw new Error(`${card.route}: content overflows the card`);
    const out = path.join(OUT_DIR, `${card.name}.png`);
    await tab.screenshot({ path: out, type: 'png' });
    await tab.close();
    const hash = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex').slice(0, 8);
    manifest[card.route] = { image: `${ORIGIN}/cards/${card.name}.png?v=${hash}`, alt: card.alt };
    console.log(`wrote public/cards/${card.name}.png (${Math.round(fs.statSync(out).size / 1024)} KB, v=${hash})`);
  }
} finally {
  await browser.close();
}
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
console.log('wrote src/website/shareCards.json');
