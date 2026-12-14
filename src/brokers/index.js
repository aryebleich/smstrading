import { paperBroker } from './paper.js';
import { alpacaBroker } from './alpaca.js';

export function createBrokers({ db, market, config, fetchImpl }) {
  const brokers = {
    paper: paperBroker({ db, market }),
    alpaca: alpacaBroker({ appSecret: config.appSecret, fetchImpl }),
  };
  return (user) => brokers[user.broker] || brokers.paper;
}
