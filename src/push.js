// Web Push for wickets. Keys come from the environment, or are generated once
// and kept in the database so subscriptions survive restarts.
import * as webpush from 'web-push';
import { HttpError } from './store.js';

// The server will POST to the subscription URL, so only real push services are
// accepted (otherwise this endpoint could be used to probe internal hosts).
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;

export async function createPush(db, vapid) {
  let keys = vapid.publicKey && vapid.privateKey ? vapid : null;
  if (!keys) {
    await db.query(`INSERT INTO settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING`, [
      JSON.stringify(webpush.generateVAPIDKeys()),
    ]);
    keys = (await db.query(`SELECT value FROM settings WHERE key = 'vapid'`)).rows[0].value;
  }
  const options = {
    vapidDetails: { subject: vapid.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: 60,
  };

  return {
    publicKey: keys.publicKey,
    async subscribe(matchId, sub) {
      let url;
      try {
        url = new URL(sub?.endpoint);
      } catch {
        throw new HttpError(400, 'Invalid subscription');
      }
      if (
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !PUSH_HOSTS.test(url.hostname) ||
        !sub.keys?.p256dh ||
        !sub.keys?.auth
      ) {
        throw new HttpError(400, 'Invalid subscription');
      }
      await db.query(
        `INSERT INTO push_subscriptions (endpoint, match_id, subscription) VALUES ($1,$2,$3)
         ON CONFLICT (endpoint) DO UPDATE SET match_id = $2, subscription = $3`,
        [url.href, matchId, JSON.stringify({ endpoint: url.href, keys: sub.keys })],
      );
    },
    async unsubscribe(endpoint) {
      await db.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [String(endpoint)]);
    },
    async test(matchId, sub, id) {
      const { rows } = await db.query(
        'SELECT subscription FROM push_subscriptions WHERE match_id=$1 AND endpoint=$2',
        [matchId, String(sub?.endpoint)],
      );
      const saved = rows[0]?.subscription;
      if (
        !saved ||
        !saved.keys.auth ||
        sub.keys?.auth !== saved.keys.auth ||
        sub.keys?.p256dh !== saved.keys.p256dh
      )
        throw new HttpError(404, 'Subscribe on this device first');
      try {
        await webpush.sendNotification(
          saved,
          JSON.stringify({
            title: 'Krikbuzz Live',
            body: 'Wicket notifications are ready on this device.',
            testId: id,
          }),
          { ...options, timeout: 8000 },
        );
      } catch (err) {
        if ([404, 410].includes(err.statusCode)) await this.unsubscribe(saved.endpoint);
        throw new HttpError(502, 'Push service did not accept this test. Try subscribing again.');
      }
    },
    async notifyWicket(ball) {
      const { rows } = await db.query('SELECT subscription FROM push_subscriptions WHERE match_id = $1', [
        ball.matchId,
      ]);
      const payload = JSON.stringify({
        title: `WICKET! ${ball.battingTeam} ${ball.score.runs}/${ball.score.wickets}`,
        body: `${ball.playerOut} ${ball.dismissal}, ${ball.label} overs`,
      });
      for (let i = 0; i < rows.length; i += 100) {
        await Promise.all(
          rows.slice(i, i + 100).map(({ subscription }) =>
            webpush.sendNotification(subscription, payload, options).catch(async (err) => {
              if ([404, 410].includes(err.statusCode)) await this.unsubscribe(subscription.endpoint);
            }),
          ),
        );
      }
    },
  };
}
