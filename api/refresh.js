// Vercel serverless function: start a score pull (the "Update ratings" workflow).
// Called on a schedule by Vercel Cron (vercel.json) and/or an outside scheduler. See api/_overrides.js.
import { handleRefresh, githubStore } from "./_overrides.js";

export default function handler(req, res) {
  return handleRefresh(req, res, githubStore);
}
