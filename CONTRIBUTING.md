# Contributing

## License

The code is [all rights reserved](LICENSE), except Owl's training code in
`flock-sensor/training`, which is under the [MIT License](flock-sensor/training/LICENSE).
By opening a pull request you give Jayden Bansal permission to use your contribution
in Flock.

Copies taken before 2027-01-02 keep the license they came with: PolyForm Noncommercial
1.0.0 from 2026-08-18 to 2026-09-23, and MIT after that.

## Setup

[README.md](README.md) has the commands that start the server and the app. Copy
`backend/.env.example` to `backend/.env` and `frontend/.env.example` to
`frontend/.env`, then fill them in. The comment on each variable says what stops
working without it.

## Tests

Both suites have to pass before a change goes in. The server's needs its private
parts, so from a public copy only the frontend's runs.

```bash
# Backend: Node's own test runner. It starts its own PostgreSQL where it needs one.
cd backend
npm test

# Frontend: Jest, through react-scripts.
cd frontend
CI=true npm test -- --watchAll=false
```

Many tests check the wording of the docs and of the app on purpose. If one fails,
read it first: it usually says which side is right.

## Design and copy

- Plain words, and no em dashes in anything a person reads in the app or on the site.
- A gradient stays within one colour, and a badge has to say something.
- Never describe a feature that the current version does not have.
