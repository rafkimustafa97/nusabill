// TC-PERF-004 (Q08-D, BR-01, BR-09): 25 VUs race 1 wallet that can afford exactly 5 orders.
// Expected: exactly 5x 200, 20x 409 INSUFFICIENT_BALANCE, 0x anything else, wallet == 0, invariants ok.
// Kills BUG_NEGATIVE_BALANCE (secondary killer of TC-WLT-026/027).
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import {
  BASE_URL, SUMMARY_TREND_STATS, applyMutantFromEnv, authHeaders, checkInvariants, clearMutants,
  compactSummary, login, resetDatabase, seed,
} from './helpers/common.js';

http.setResponseCallback(http.expectedStatuses(200, 409));

const VUS = 25;
const ORDER_PRICE = 50000;
const AFFORDABLE = 5;

const paySucceeded = new Counter('pay_succeeded_200');
const payRejected = new Counter('pay_rejected_409');
const payUnexpected = new Counter('pay_unexpected_status');
const walletMismatch = new Counter('wallet_final_mismatch');

export const options = {
  scenarios: {
    race: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '60s' },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    pay_succeeded_200: [`count==${AFFORDABLE}`],
    pay_rejected_409: [`count==${VUS - AFFORDABLE}`],
    pay_unexpected_status: ['count==0'],
    wallet_final_mismatch: ['count==0'],
    invariant_violations: ['count==0'],
  },
};

export function setup() {
  resetDatabase();
  const mutant = applyMutantFromEnv();
  const email = `conc.${Date.now()}@nusabill.test`;
  const orders = [];
  for (let i = 0; i < VUS; i += 1) {
    orders.push({ customer_key: 'racer', items: [{ sku: 'PULSA-REG-50K', qty: 1 }], status: 'PENDING_PAYMENT' });
  }
  const seeded = seed({
    users: [{ key: 'racer', email, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: ORDER_PRICE * AFFORDABLE }],
    orders,
  });
  return { token: login(email), orderIds: seeded.orders.map((o) => o.id), mutant };
}

export default function (data) {
  const orderId = data.orderIds[__VU - 1];
  const res = http.post(`${BASE_URL}/orders/${orderId}/pay`, '{}', {
    headers: authHeaders(data.token, { 'Idempotency-Key': `conc-pay-${__VU}-${orderId}` }),
    tags: { name: 'order_pay' },
  });
  if (res.status === 200) {
    paySucceeded.add(1);
  } else if (res.status === 409 && res.json().code === 'INSUFFICIENT_BALANCE') {
    payRejected.add(1);
  } else {
    payUnexpected.add(1);
    console.error(`unexpected pay response ${res.status}: ${res.body}`);
  }
  check(res, { 'status is 200 or 409': (r) => r.status === 200 || r.status === 409 });
}

export function teardown(data) {
  const wallet = http.get(`${BASE_URL}/me/wallet`, { headers: authHeaders(data.token) }).json();
  if (wallet.balance !== 0) {
    walletMismatch.add(1);
    console.error(`final wallet balance expected 0 got ${wallet.balance}`);
  }
  checkInvariants();
  clearMutants();
}

export function handleSummary(data) {
  return { stdout: compactSummary(data, []) };
}
