// /api/marketing-page, the function's own URL (Vercel served every api/ file at
// /api/<name>).
import { marketingPage } from '../_lib/handlers.js';

export function onRequest(context) {
  return marketingPage(context.request, undefined, new URL(context.request.url).searchParams);
}
