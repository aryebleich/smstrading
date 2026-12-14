/** Development provider: no real texts. Messages go to an in-memory outbox and the console. */
export function consoleProvider({ log = console.log } = {}) {
  const outbox = [];
  return {
    name: 'console',
    live: false,
    outbox,
    async send(to, body) {
      outbox.push({ to, body, at: Date.now() });
      if (outbox.length > 200) outbox.shift();
      log(`[sms -> ${to}] ${body}`);
    },
    verify: () => true,
    parseInbound: (req) => (req.body?.from ? { id: null, from: req.body.from, body: req.body.body ?? '' } : null),
  };
}
