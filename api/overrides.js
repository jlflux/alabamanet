// Vercel serverless function behind the admin page (/admin). See api/_overrides.js.
import { handle, githubStore } from "./_overrides.js";

export default function handler(req, res) {
  return handle(req, res, githubStore);
}
