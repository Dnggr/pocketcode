# PocketCode sample: Convex

Convex is a backend (database + server functions) that runs in Convex's cloud. You write TypeScript
on your device and `npx convex dev` syncs it to a free dev deployment. **It needs internet** and a
free Convex account.

Do these steps in the PocketCode terminal (key row page 3, the `>_` button).

## 1. Create a project

```bash
mkdir -p ~/practice && cd ~/practice
npm create convex@latest my-convex-app
```

When it asks, pick **React (Vite)** and **no authentication**. Then:

```bash
cd my-convex-app
npm install
```

## 2. Connect it to a dev deployment

```bash
npx convex dev
```

- The first run prints a login link. Open it in your browser, sign in, and come back.
- Choose **create a new project** when asked.
- Leave this command running. It watches the `convex/` folder and uploads every save.

On a phone, open a second terminal for the next steps (terminal panel, the `+` button).

## 3. Write a table, a mutation, and a query

Create `convex/notes.ts` in the editor:

```ts
import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

export const add = mutation({
  args: { text: v.string() },
  handler: async (ctx, args) => {
    return await ctx.db.insert("notes", { text: args.text });
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db.query("notes").order("desc").collect();
  },
});
```

Save. The `npx convex dev` terminal should print that the functions are ready.

## 4. Call them

In the second terminal, inside `my-convex-app`:

```bash
npx convex run notes:add '{"text": "my first note"}'
npx convex run notes:list
```

`notes:list` prints an array containing your note. You can also see the `notes` table in the
dashboard:

```bash
npx convex dashboard
```

## 5. See it in the app (optional)

```bash
npm run dev
```

Open the address it prints (usually `http://localhost:5173`). The starter page is in `src/App.tsx`;
it uses `useQuery` and `useMutation` from `convex/react` to call functions like the two above.

## Try it yourself

1. Add a `remove` mutation that takes `{ id: v.id("notes") }` and calls `ctx.db.delete(args.id)`.
2. Change `list` to return only the 5 newest notes (`.take(5)` instead of `.collect()`).

## If something fails

See `docs/troubleshooting.md`, section "Convex".
