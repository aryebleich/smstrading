// Everything the phone line says, as phrase keys. English is spoken by the carrier's voice; for
// Yiddish the owner records each phrase once (Admin -> Phone line), and numbers are built from
// number clips. A phrase with no clip yet is spoken in English, so the line always works.
export const PHRASES = {
  closed: ['This phone line is not available right now. Please text HELP to our number. Goodbye.', ''],
  welcome: ['Welcome to', 'ברוכים הבאים צו'],
  choose_language: ['For English, press 1.', ''],
  choose_yiddish: ['', 'פֿאַר אידיש, דריקט 2.'],
  main_menu: ['Main menu.', 'הויפּט־מעניו.'],
  menu_quote: ['For a stock quote, press 1.', 'פֿאַר אַ פּרייז, דריקט 1.'],
  menu_watchlist: ['For your watchlist, press 2.', 'פֿאַר אייער ליסטע, דריקט 2.'],
  menu_portfolio: ['For your account, press 3.', 'פֿאַר אייער חשבון, דריקט 3.'],
  menu_market: ['For the market summary, press 4.', 'פֿאַר דעם מאַרק, דריקט 4.'],
  menu_trade: ['To place a trade, press 5.', 'צו מאַכן אַ האַנדל, דריקט 5.'],
  menu_assistant: ['To ask a question about investing, press 6.', 'צו פֿרעגן אַ שאלה, דריקט 6.'],
  menu_end: ['To hear this again, press 9. To hang up, press 0.', 'צו הערן נאָכאַמאָל, דריקט 9. צו ענדיקן, דריקט 0.'],
  say_symbol: ['Say the company name or ticker, like Apple, or A A P L.', 'זאָגט דעם נאָמען פֿון דער פֿירמע.'],
  not_understood: ["Sorry, I didn't get that.", 'אַנטשולדיקט, איך האָב נישט פֿאַרשטאַנען.'],
  unknown_symbol: ["Sorry, I couldn't find that stock.", 'אַנטשולדיקט, איך האָב נישט געפֿונען די אַקציע.'],
  is_at: ['is at', 'איז'],
  dollars: ['dollars', 'דאָלאַר'],
  up: ['up', 'אַרויף'],
  down: ['down', 'אַראָפּ'],
  percent_today: ['percent today.', 'פּראָצענט היינט.'],
  watchlist_empty: ['Your watchlist is empty. Text WATCH and a ticker to add one.', 'אייער ליסטע איז ליידיק.'],
  account_value: ['Your account is worth', 'אייער חשבון איז ווערט'],
  cash: ['Cash:', 'געלט:'],
  paper_note: ['This is a paper account with practice money.', 'דאָס איז אַ פּראָבע־חשבון.'],
  market_summary: ['Market summary.', 'דער מאַרק.'],
  say_order: ['Say your order, like buy 5 shares of Apple, or sell all Tesla.', 'זאָגט אייער אָרדער.'],
  confirm_order: ['To confirm, enter your PIN, then press pound. To cancel, press star.', 'צו באַשטעטיקן, דריקט אייער פּין און דערנאָך פֿונט. צו אָפּשטעלן, דריקט שטערן.'],
  order_cancelled: ['Order cancelled.', 'דער אָרדער איז אָפּגעשטעלט.'],
  no_pin: ['To trade, first set a PIN by text: PIN and 4 to 8 digits.', 'צו האַנדלען, שטעלט אַ פּין דורך טעקסט.'],
  ask_question: ['Ask your question after the tone.', 'פֿרעגט אייער שאלה נאָך דעם טאָן.'],
  assistant_off: ['The question line is not available right now.', 'די שאלה־ליניע איז נישט פֿאַראַן.'],
  not_member: ['To use this line, you need an account.', 'איר דאַרפֿט אַ חשבון.'],
  signup_offer: ['To get a text with a sign up link, press 1. By pressing 1 you agree to get automated texts from us; message and data rates may apply; text STOP to stop at any time.', ''],
  signup_sent: ['We sent you a text. Goodbye.', 'מיר האָבן אייך געשיקט אַ טעקסט. זייט געזונט.'],
  not_paid: ['The phone line is part of the paid plans. You can upgrade on our website.', 'די טעלעפֿאָן־ליניע איז פֿאַר באַצאָלטע פּלענער.'],
  risk: ['Market information only, not advice. Investing involves risk.', 'נאָר אינפֿאָרמאַציע, נישט קיין עצה.'],
  goodbye: ['Goodbye.', 'זייט געזונט.'],
  error: ['Sorry, something went wrong. Please try again later.', 'אַנטשולדיקט, עפּעס איז נישט געגאַנגען.'],
  too_long: ['This call has reached its limit. Goodbye.', 'דער רוף איז צו לאַנג. זייט געזונט.'],
};

// Number clips (Yiddish order: 25 = finf un tsvantsik).
export const NUMBER_CLIPS = {
  'n:0': 'נול', 'n:1': 'איינס', 'n:1c': 'איין', 'n:2': 'צוויי', 'n:3': 'דריי', 'n:4': 'פֿיר', 'n:5': 'פֿינף', 'n:6': 'זעקס',
  'n:7': 'זיבן', 'n:8': 'אַכט', 'n:9': 'ניין', 'n:10': 'צען', 'n:11': 'עלף', 'n:12': 'צוועלף', 'n:13': 'דרייצן', 'n:14': 'פֿערצן',
  'n:15': 'פֿופֿצן', 'n:16': 'זעכצן', 'n:17': 'זיבעצן', 'n:18': 'אַכצן', 'n:19': 'ניינצן', 'n:20': 'צוואַנציק', 'n:30': 'דרייסיק',
  'n:40': 'פֿערציק', 'n:50': 'פֿופֿציק', 'n:60': 'זעכציק', 'n:70': 'זיבעציק', 'n:80': 'אַכציק', 'n:90': 'ניינציק',
  'n:100': 'הונדערט', 'n:1000': 'טויזנט', 'n:1000000': 'מיליאָן', 'w:and': 'און', 'w:point': 'פּונקט', 'w:minus': 'מינוס',
};

/** A whole number as clip keys in Yiddish order: 25 -> 5 un 20; 1,250 -> toyznt 2 hundert 50. */
export function numberKeys(n) {
  n = Math.floor(Math.abs(n));
  if (n === 0) return ['n:0'];
  const under100 = (x, alone) => {
    if (x < 20) return x ? [x === 1 && !alone ? 'n:1c' : `n:${x}`] : [];
    const t = Math.floor(x / 10) * 10, u = x % 10;
    return u ? [u === 1 ? 'n:1c' : `n:${u}`, 'w:and', `n:${t}`] : [`n:${t}`];
  };
  const under1000 = (x, alone) => {
    const h = Math.floor(x / 100), r = x % 100, o = [];
    if (h) o.push(...(h === 1 ? [] : under100(h, false)), 'n:100');
    o.push(...under100(r, alone));
    return o;
  };
  const m = Math.floor(n / 1e6), th = Math.floor(n / 1000) % 1000, r = n % 1000;
  const out = [];
  if (m) out.push(...under1000(m, false), 'n:1000000');
  if (th) out.push(...(th === 1 ? [] : under1000(th, false)), 'n:1000');
  out.push(...under1000(r, true));
  return out;
}

export function decimalKeys(value) {
  const s = Math.abs(value).toFixed(2).replace(/\.?0+$/, '');
  const [i, d] = s.split('.');
  return [...(value < 0 ? ['w:minus'] : []), ...numberKeys(Number(i)), ...(d ? ['w:point', ...d.split('').map((c) => `n:${c}`)] : [])];
}
