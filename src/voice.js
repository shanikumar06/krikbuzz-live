import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { HttpError } from './store.js';

const run = promisify(execFile);
const voices = new Map();
function hindi(b) {
  const extra = { wide: 'वाइड', noball: 'नो बॉल', legbye: 'लेग बाई', bye: 'बाई' }[b.extraType];
  if (b.isWicket) return 'विकेट! ' + b.playerOut + ' आउट।';
  const result = extra
    ? extra + ' पर ' + b.totalRuns + ' रन'
    : { 0: 'कोई रन नहीं', 4: 'चौका!', 6: 'छक्का!' }[b.runsOffBat] || b.totalRuns + ' रन';
  return b.striker + ', ' + result;
}
export async function audioFor(db, match, seq, lang) {
  if (!['en', 'hi'].includes(lang) || !Number.isSafeInteger(seq) || seq < 1)
    throw new HttpError(400, 'Invalid delivery');
  const { rows } = await db.query('SELECT data,commentary FROM balls WHERE match_id=$1 AND seq=$2', [match, seq]);
  if (!rows.length) throw new HttpError(404, 'Delivery not found');
  const line = lang === 'hi' ? hindi(rows[0].data) : rows[0].commentary;
  const key = lang + ':' + line;
  if (!voices.has(key)) {
    if (voices.size >= 32) voices.delete(voices.keys().next().value);
    const audio = run('espeak-ng', ['-v', lang, '-s', '195', '--stdout', '--', line], {
      encoding: 'buffer',
      timeout: 3000,
    })
      .then(({ stdout }) => {
        if (stdout.toString('ascii', 0, 4) !== 'RIFF') throw Error('Voice unavailable');
        stdout.writeUInt32LE(stdout.length - 8, 4);
        stdout.writeUInt32LE(stdout.length - 44, 40);
        return stdout;
      })
      .catch(() => {
        voices.delete(key);
        throw new HttpError(503, 'Voice unavailable');
      });
    voices.set(key, audio);
  }
  return voices.get(key);
}
