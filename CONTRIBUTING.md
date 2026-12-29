# Contributing

Bug reports and pull requests are welcome. For larger changes, please open an issue first.

## Setup

You need Docker, Node 24.9 or newer (26 is what the image uses) and pnpm 12.

```bash
pnpm install
pnpm test:db        # PostgreSQL for the tests, on 127.0.0.1:55432
pnpm test           # unit and integration tests
pnpm lint && pnpm typecheck
pnpm build          # the web interface
pnpm test:e2e       # the whole stack in Docker, in demo mode
pnpm test:web       # the interface in a browser, in English and German
```

Everything runs without a GPU. The demo mode simulates the machine:

```bash
docker compose -f compose.demo.yml up --build
pnpm dev:web        # the interface with live reload, against the running demo
```

## Layout

| Folder            | Content                                                  |
| ----------------- | -------------------------------------------------------- |
| `packages/shared` | Schemas, error codes and calculations used on both sides |
| `packages/server` | API, coordinator, proxy, Docker, hardware                |
| `packages/web`    | Interface                                                |
| `docs`            | The wiki, one file per page and language                 |
| `e2e`             | Tests against the running stack                          |

The coordinator (`packages/server/src/coordinator`) makes every decision about memory, one at a time. Nothing else may start or stop pods.

## Rules

- Write a test that fails first, then the fix.
- Node runs the TypeScript files directly. Use only syntax that can be removed, so no `enum` and no parameter properties.
- Texts of the interface go into `en.ts` and `de.ts`. A test fails if one is missing.
- The wiki is in `docs/en` and `docs/de`, and the interface shows the same files. Change both. Tests check that pages, links and titles match.
- Describe new API calls and fields in the code of the server. The German texts go into `packages/web/src/i18n/api.de.ts`.
- Add what users notice to `CHANGELOG.md`, in the form of [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
- After a change to the database schema, run `pnpm db:generate` and commit the migration.
- Code, comments and commits are in English.
- Use invented names in examples, and no real addresses or keys.
