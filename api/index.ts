import { route, type Env } from "../lib/api.ts";
import { vercelPlatform } from "../lib/platform.ts";

// The Vercel entry: vercel.json sends /api/* here.
export default { fetch: (req: Request) => route(req, process.env as Env, vercelPlatform(req, process.env)) };
