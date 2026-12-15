import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/commands.js';

test('parses trades in either order', () => {
  assert.deepEqual(parse('buy 5 aapl'), { type: 'trade', side: 'buy', symbol: 'AAPL', qty: 5 });
  assert.deepEqual(parse('BUY AAPL 0.5'), { type: 'trade', side: 'buy', symbol: 'AAPL', qty: 0.5 });
  assert.deepEqual(parse('Buy $250.50 tsla'), { type: 'trade', side: 'buy', symbol: 'TSLA', notional: 250.5 });
  assert.deepEqual(parse('sell all msft'), { type: 'trade', side: 'sell', symbol: 'MSFT', all: true });
  assert.deepEqual(parse('sell 2 brk.b'), { type: 'trade', side: 'sell', symbol: 'BRK.B', qty: 2 });
});

test('rejects malformed trades', () => {
  assert.equal(parse('buy all aapl').type, 'error');
  assert.equal(parse('buy aapl').type, 'error');
  assert.equal(parse('buy 0 aapl').type, 'error');
  assert.equal(parse('buy 5 6').type, 'error');
  assert.equal(parse('buy 5 TOOLONG').type, 'error');
  assert.equal(parse('buy $0.50 aapl').type, 'error');
});

test('parses other commands', () => {
  assert.deepEqual(parse('price $nvda'), { type: 'price', symbol: 'NVDA', symbols: ['NVDA'] });
  assert.deepEqual(parse('q aapl msft').symbols, ['AAPL', 'MSFT']);
  assert.equal(parse('q a b c d e f').type, 'error');
  assert.deepEqual(parse('chart tsla 1y'), { type: 'chart', symbol: 'TSLA', days: 252 });
  assert.equal(parse('chart tsla 7q').type, 'error');
  assert.deepEqual(parse('watch aapl $ko'), { type: 'watch', symbols: ['AAPL', 'KO'] });
  assert.equal(parse('watch').type, 'watchlist');
  assert.deepEqual(parse('alert off 2'), { type: 'alert_off', which: '2' });
  assert.deepEqual(parse('alert aapl > 200'), { type: 'alert', args: ['AAPL', '>', '200'] });
  assert.equal(parse('tz pt').zone, 'PT');
  assert.equal(parse('menu').type, 'help');
  assert.deepEqual(parse('yes 4321'), { type: 'confirm', pin: '4321' });
  assert.equal(parse('pf').type, 'portfolio');
  assert.equal(parse('STOP').type, 'stop');
  assert.equal(parse('').type, 'help');
  assert.equal(parse('hello').type, 'unknown');
});
