/**
 * Everything with no page of its own. GET /anything-else
 *
 * A wrong address used to come back empty, so people got their browser's own blank
 * error with no name on it and no way back.
 *
 * FILES FIRST. This catches every address nothing else does, and that includes real
 * files, so it hands the request on and only steps in when there was nothing there.
 * public/_routes.json keeps the pictures, the fonts and the addresses robots guess at
 * away from here altogether: each visit to a function counts towards the free allowance.
 *
 * The api answers in its own way and an overlay is a picture on somebody's stream, so
 * neither is ever given a web page.
 */
import { page, html, lost } from './_lib/page.js';

export async function onRequestGet({ request, next }) {
  const res = await next();
  if (res.status !== 404 || /^\/(?:api|overlay)(?:\/|$)/.test(new URL(request.url).pathname)) return res;
  return html(
    page({
      title: 'Not found \u00b7 Platinum Intel',
      alive: true,
      body: lost({ cap: '404', title: 'Nothing here', note: 'There is no page at this address.' }),
    }),
    { status: 404, maxAge: 60 },
  );
}
