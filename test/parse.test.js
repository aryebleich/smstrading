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
  assert.deepEqual(parse('price $nvda'), { type: 'price', symbol: 'NVDA' });
  assert.deepEqual(parse('yes 4321'), { type: 'confirm', pin: '4321' });
  assert.equal(parse('pf').type, 'portfolio');
  assert.equal(parse('STOP').type, 'stop');
  assert.equal(parse('').type, 'help');
  assert.equal(parse('hello').type, 'unknown');
});
