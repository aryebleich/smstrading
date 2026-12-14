// The exact consent wording shown to people. A change gets a new version: the consent ledger
// stores the wording and version a person actually agreed to.
export const CONSENT = {
  'service-web-v1': {
    kind: 'service',
    text: ({ appName }) =>
      `I agree to receive recurring automated text messages from ${appName} at the number above: replies to my commands, ` +
      'alerts and summaries I set up, and account notices. Consent is not a condition of purchase. Message frequency varies. ' +
      'Msg & data rates may apply. Reply STOP to opt out, HELP for help.',
  },
  'marketing-web-v1': {
    kind: 'marketing',
    text: ({ appName }) =>
      `I also agree to receive recurring automated marketing texts from ${appName} (offers and product news) at the number above. ` +
      'Consent is not a condition of purchase. Up to 4 msgs/month. Msg & data rates may apply. Reply STOP to opt out.',
  },
  'service-sms-v1': {
    kind: 'service',
    text: ({ appName }) =>
      `${appName}: reply YES to get recurring automated texts (replies, alerts you set, account notices). ` +
      'Consent not required to buy. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.',
  },
  'service-ivr-v1': {
    kind: 'service',
    text: ({ appName }) =>
      `Spoken on the phone line: "${appName} can send you automated texts with replies, alerts you set and account notices. ` +
      'Message and data rates may apply; text STOP at any time to stop. Press 1 to agree."',
  },
  'service-claim-v1': {
    kind: 'service',
    text: ({ appName }) =>
      `Yes, text me. I agree to receive recurring automated texts from ${appName} (the service that took over Brightolio's texting): ` +
      'replies, my alerts and account notices. Consent is not a condition of purchase. Msg & data rates may apply. Reply STOP to opt out.',
  },
};

export function consentText(version, { appName }) {
  const c = CONSENT[version];
  if (!c) throw new Error(`Unknown consent wording: ${version}`);
  return { kind: c.kind, version, text: c.text({ appName }) };
}

export const replies = ({ appName, support }) => ({
  stop: `${appName}: you're unsubscribed and won't get more texts. Reply START to resubscribe.`,
  start: `${appName}: you're resubscribed. Reply HELP for help, STOP to opt out. Msg & data rates may apply.`,
  help: `${appName}: stock info by text. ${support ? `Help: ${support}. ` : ''}Msg & data rates may apply. Reply STOP to opt out. Text MENU for commands.`,
});
