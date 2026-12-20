// ONE request, GET https://besttime.app/api/v1/keys/<private key>, which reports on the
// key itself.

require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });

const besttime = require('../../services/besttimeAccount');

async function main() {
  const key = besttime.configuredKey();
  if (!key) {
    console.error('[BestTime:Status] BESTTIME_API_KEY is not set in backend/.env; nothing to check.');
    process.exitCode = 1;
    return;
  }
  const secrets = [key, process.env.BESTTIME_API_KEY_PUBLIC].filter(Boolean);

  const answer = await besttime.fetchKeyStatus(key, { timeoutMs: 20000 });
  if (!answer.ok) {
    if (answer.kind === 'network') {
      // The message of a failed fetch can quote the request, and the request
      // carries the key. The code is enough to act on.
      console.error(`[BestTime:Status] Request failed (${answer.code}). Nothing was printed from the response.`);
    } else if (answer.kind === 'http') {
      console.error(`[BestTime:Status] HTTP ${answer.httpStatus} from the key endpoint. `
        + '401/403 means the key or the account is rejected; 5xx is BestTime.');
    } else {
      console.error('[BestTime:Status] The key endpoint did not answer with JSON.');
    }
    process.exitCode = 1;
    return;
  }

  const body = answer.body;
  const status = besttime.readKeyStatus(body, { secrets });
  // The three health fields: status as readKeyStatus screened it (whole, and for any
  // eight characters of the key), valid and active only as the booleans they should be.
  const asBoolean = (v) => (typeof v === 'boolean' ? String(v) : (v === undefined || v === null ? 'not reported' : 'not a boolean'));
  const shownStatus = status.status === null ? 'not reported' : status.status;

  console.log(`[BestTime:Status] Checked ${new Date().toISOString()} (key from BESTTIME_API_KEY; the key itself is never printed)`);
  console.log(`  Key health         : ${status.healthy ? 'OK (valid, active)' : `NOT OK (status=${shownStatus}, valid=${asBoolean(body.valid)}, active=${asBoolean(body.active)})`}`);
  console.log('  Plan name          : not reported by the key endpoint (see the besttime.app dashboard)');

  const forecast = status.creditsForecast;
  const query = status.creditsQuery;
  console.log(`  credits_forecast   : ${forecast === null ? 'not reported' : forecast}`
    + '   (undocumented; has read 1 on two package accounts with very different usage, so it is not the admission count)');
  console.log(`  credits_query      : ${query === null ? 'not reported' : query}`
    + '   (undocumented; same)');
  console.log('  Admissions left    : not reported by the API; the besttime.app dashboard shows the '
    + 'new-venue count for this calendar month');

  // Anything else that looks like a plan, quota or cycle field, in case the
  // endpoint grows one. Printed by name and screened for key material.
  for (const field of status.reported) {
    const shown = field.withheld ? '[withheld: contains key material]' : String(field.value).slice(0, 80);
    console.log(`  ${field.name.padEnd(19)}: ${shown}`);
  }

  console.log(`  Cycle reset        : not reported by the key endpoint; package allowances are per calendar `
    + `month, so the next reset is ${besttime.nextCalendarMonthStart()} (derived, not read)`);
}

module.exports = { main };

// Only when run directly: a require from a test or a sibling script must not
// send the key anywhere.
if (require.main === module) {
  main().catch((err) => {
    // Same rule as the fetch catch: a message could carry the request.
    console.error(`[BestTime:Status] Failed (${(err && err.name) || 'unknown error'}).`);
    process.exitCode = 1;
  });
}
