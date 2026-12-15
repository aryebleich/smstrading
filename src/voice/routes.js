// Phone-line webhooks. The carrier (Twilio, or Telnyx TeXML) posts each step here; every request must
// carry the carrier's signature. Point the number's voice URL at POST /voice/incoming.
import express from 'express';
import { rateLimit } from '../core/ratelimit.js';
import { handleCall } from './ivr.js';
import { render, clipId } from './twiml.js';
import { PHRASES, NUMBER_CLIPS } from './phrases.js';

export const VOICE_PROVIDERS = new Set(['twilio', 'telnyx']);
const MIME = new Set(['audio/mpeg', 'audio/wav', 'audio/x-wav']);

export function clipKeys(db) {
  return new Set(db.prepare('SELECT key FROM voice_clips').all().map((r) => r.key));
}

export function voiceRouter(ctx) {
  const r = express.Router();
  const limit = rateLimit(ctx.limiter, { name: 'voice', max: 300, windowMs: 60_000 });

  const answer = async (req, res) => {
    const sms = ctx.sms;
    if (!VOICE_PROVIDERS.has(sms.name) || !sms.verify(req)) {
      ctx.log.warn('voice_bad_signature', { provider: sms.name });
      return res.status(403).send('Forbidden');
    }
    const b = req.body ?? {};
    const { actions, lang } = await handleCall(ctx, {
      callId: b.CallSid ?? b.CallControlId, from: b.From, digits: b.Digits, speech: b.SpeechResult,
    });
    res.type('text/xml').send(render(actions, { lang, base: ctx.config.publicUrl, clips: clipKeys(ctx.db) }));
  };
  r.post('/incoming', limit, answer);
  r.post('/step', limit, answer);

  // Recorded Yiddish clips, played to callers. The id is a hash of the phrase key.
  r.get('/clip/:id', limit, (req, res) => {
    const row = ctx.db.prepare('SELECT mime, data FROM voice_clips WHERE id = ?').get(String(req.params.id));
    if (!row) return res.status(404).send('Not found');
    res.set('Cache-Control', 'public, max-age=3600').type(row.mime).send(Buffer.from(row.data));
  });
  return r;
}

/** Admin: the list of phrases and numbers to record, and upload/delete. */
export function clipAdmin(ctx) {
  const all = () => {
    const have = clipKeys(ctx.db);
    return [
      ...Object.entries(PHRASES).filter(([, [, yi]]) => yi).map(([key, [en, yi]]) => ({ key, english: en, yiddish: yi, recorded: have.has(key) })),
      ...Object.entries(NUMBER_CLIPS).map(([key, yi]) => ({ key, english: key.replace(/^[nw]:/, '').replace(/c$/, ' (in compounds)'), yiddish: yi, recorded: have.has(key) })),
    ];
  };
  const save = (key, mime, base64) => {
    const known = all().some((c) => c.key === key);
    if (!known) throw Object.assign(new Error('Unknown phrase'), { status: 400 });
    if (!MIME.has(mime)) throw Object.assign(new Error('Use an MP3 or WAV file'), { status: 400 });
    const data = Buffer.from(String(base64 ?? ''), 'base64');
    if (data.length < 200 || data.length > 1_500_000) throw Object.assign(new Error('Recording must be under 1.5 MB'), { status: 400 });
    ctx.db.prepare(`INSERT INTO voice_clips (key, id, mime, data, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`)
      .run(key, clipId(key), mime, data, ctx.now());
    ctx.audit.record('admin', 'voice_clip_saved', key, { bytes: data.length });
  };
  const remove = (key) => ctx.db.prepare('DELETE FROM voice_clips WHERE key = ?').run(key);
  return { all, save, remove };
}
