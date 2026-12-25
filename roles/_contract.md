# What the product has to look like

This is for new products. If your job says the project already exists, keep its own
scripts, tools and habits instead: those are what the program checks, and they are locked.

The program checks every ticket by running these scripts from `package.json`. The
first ticket creates them. After that they are locked: changing them fails the ticket.

| Script | Must |
|---|---|
| `typecheck` | Check types and exit |
| `lint` | Check the code and exit |
| `test` | Run every test once and exit, never watch. Needs no network or keys |
| `build` | Make the production build |
| `preview` | Serve that build on the port in the `PORT` environment variable |

- Use npm with a committed `package-lock.json`, Node 22 and TypeScript.
- Tests are named `*.test.*` or `*.spec.*`.
- Default to Vite with a static build. Use Next.js only if the product truly needs a server.
- It has to deploy to Vercel with no extra configuration.
- It has to start and be useful with no keys or accounts. If something optional needs
  a key, read it from the environment, list it in `.env.example`, and work without it.
