// The default provider: nothing leaves the server. Texts go to an in-memory outbox that the dev
// phone simulator and the tests read. Fixtures can mark numbers as failing to exercise errors.
export function mockProvider({ log, now = Date.now, failNumbers = [] } = {}) {
  const outbox = [];
  let n = 0;
  return {
    name: 'mock',
    live: false,
    canVerify: true,
    supportsMms: true,
    outbox,
    async send(to, body, { media } = {}) {
      if (failNumbers.includes(to)) {
        const err = new Error('Mock provider: number marked as failing');
        err.code = 'mock_fail';
        throw err;
      }
      const id = `mock_${++n}`;
      outbox.push({ id, to, body, media: media ?? null, at: now() });
      if (outbox.length > 200) outbox.shift();
      log?.info('sms_simulated', { to, media: media?.length ?? 0 });
      return { id };
    },
    verify: () => true,
    parseInbound: (req) =>
      req.body?.from && req.body?.type !== 'status' ? { id: req.body.id ?? null, from: req.body.from, body: req.body.body ?? '' } : null,
    parseStatus: (req) =>
      req.body?.type === 'status' ? { providerMessageId: req.body.id, status: req.body.status, errorCode: req.body.errorCode ?? null } : null,
  };
}
