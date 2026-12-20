// /api/apple-app-site-association, the function's own URL.
import { appSiteAssociation } from '../_lib/handlers.js';

export function onRequest(context) {
  return appSiteAssociation(context.request);
}
