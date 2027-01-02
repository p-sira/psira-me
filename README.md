# Psira.me - Personal Website

A personal website built with Hugo and Tailwind CSS, featuring live data fetching. Visit the site at [psira.me](https://psira.me/).

## Technology Stack

- **Hugo**: Static site generator
- **Tailwind CSS**: Utility-first CSS framework with custom Catppuccin color integration
- **JavaScript**: Vanilla JS for interactions and theme toggle
- **TypeScript**: Fetch realtime data
- **Inline SVG**: Leverage Hugo templating for performance and ease of maintenance

## URL shortener deployment

The Hugo publishing workflow serves the Tools page. A separate Cloudflare Worker handles `psira.me/go/*` and `psira.me/api/short-links*` on the proxied `psira.me` hostname. [Cloudflare Worker routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)

1. Set up a production Clerk application for `psira.me` and enable Google with production Google OAuth credentials. The shortener starts the Google flow directly through Clerk. In Clerk's restrictions, restrict sign-ups to `student.mahidol.edu`, `student.mahidol.ac.th`, and `mahidol.ac.th` if your plan supports a domain allowlist. The Worker checks the verified Google account and exact email domain on every management request. [Clerk production setup](https://clerk.com/docs/guides/development/deployment/production) · [Google connection setup](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/google)
2. With Node.js 22.19 or newer, run `yarn install` and `npx wrangler@4 login`. The production `psira-short-links` database is bound as `LINKS` in `wrangler.jsonc`. Apply pending migrations with `npx wrangler@4 d1 migrations apply LINKS --remote`. [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
3. Set the matching Clerk keys when deploying. Wrangler reads both values from the specified file and stores them as Worker secrets. Keep this file local.

   ```dotenv
   # .dev.vars.production
   CLERK_PUBLISHABLE_KEY=pk_live_...
   CLERK_SECRET_KEY=sk_live_...
   ```

   ```sh
   npx wrangler@4 deploy --secrets-file .dev.vars.production
   ```

4. Publish the Hugo site using the existing workflow. Test sign-in at `https://psira.me/url-shortener/` with a Mahidol account, then open a created link in a signed-out browser.

## License

Copyright Sira Pornsiriprasert 2025. All rights reserved.

This software is not licensed for distribution, modification, or commercial use without explicit written permission from the author.
