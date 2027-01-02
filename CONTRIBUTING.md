# Contributing

## License

The code is under the [MIT License](LICENSE). Pull requests are welcome under the
same terms: by opening one you agree that your contribution is MIT-licensed too.

Copies taken between 2026-08-18 and 2026-09-23 came under PolyForm Noncommercial
1.0.0 and keep those terms.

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
