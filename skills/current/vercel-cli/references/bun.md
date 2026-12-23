# Bun on Vercel

The Bun runtime is in beta on all plans. To enable it, set `bunVersion` in `vercel.json`. The only valid values are `"1.x"` (Bun 1.3) and `"1.4.x"` (the rewrite, which has breaking changes). The examples use `"1.x"`; choose `"1.4.x"` after migrating:

```json
{
  "bunVersion": "1.x"
}
```

Vercel then runs functions on Bun instead of Node.js. If `package.json` sets `engines.node` without a Bun version, Vercel logs a warning and uses Node.js, so remove it.

This works with any framework; backend apps (Express, Hono, Elysia), frontend frameworks, or anything else. Bun is used as the runtime, so Bun-specific APIs and features are available.

## Example: Elysia with Bun

Elysia is a Bun-native framework. To use it on Vercel:

**vercel.json:**

```json
{
  "bunVersion": "1.x"
}
```

**package.json:**

```json
{
  "type": "module",
  "dependencies": {
    "elysia": "^1.0.0"
  }
}
```

**server.ts:**

```typescript
import { Elysia } from "elysia";

const app = new Elysia().get("/", () => "Hello Elysia!");

export default app;
```

## Example: Next.js with Bun

**vercel.json:**

```json
{
  "bunVersion": "1.x"
}
```

**package.json:**

```json
{
  "scripts": {
    "dev": "bun run --bun next dev",
    "build": "bun run --bun next build"
  }
}
```

## Anti-Patterns

- **Forgetting `bunVersion` in `vercel.json`**: Without it, your project runs on Node.js. Bun-specific APIs (like `Bun.file()`) will fail at runtime
