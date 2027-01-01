// TC-PERF-002: realistic customer journey under ramping load. Tokens come from setup() (no Argon2 in the loop).
// browse catalog -> product detail -> create order -> pay (80%) or cancel (20%); teardown checks invariants.
import http from 'k6/http';
import { check, sleep } from 'k6';
import {
  BASE_URL, IS_STANDARD, SUMMARY_TREND_STATS, authHeaders, checkInvariants, compactSummary,
  findProductIdBySku, idemKey, login, resetDatabase, seed,
} from './helpers/common.js';

http.setResponseCallback(http.expectedStatuses(200, 201, 409));

const ACCOUNTS = 10;
const RUN = Date.now();

export const options = {
  scenarios: {
    journey: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: IS_STANDARD
        ? [
            { duration: '2m', target: 30 },
            { duration: '5m', target: 30 },
            { duration: '1m', target: 0 },
          ]
        : [
            { duration: '15s', target: 10 },
            { duration: '30s', target: 10 },
            { duration: '5s', target: 0 },
          ],
      gracefulRampDown: '10s',
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
    invariant_violations: ['count==0'],
  },
};

export function setup() {
  resetDatabase();
  const users = [];
  for (let i = 0; i < ACCOUNTS; i += 1) {
    users.push({ key: `u${i}`, email: `load.${RUN}.${i}@nusabill.test`, role: 'CUSTOMER', status: 'ACTIVE', initial_balance: 50000000 });
  }
  seed({ users });
  const tokens = users.map((u) => login(u.email));
  return { tokens, productId: findProductIdBySku(tokens[0], 'DATA-HARIAN-1GB') };
}

export default function (data) {
  const token = data.tokens[(__VU - 1) % ACCOUNTS];
  const h = (name, extra) => ({ headers: authHeaders(token, extra), tags: { name } });

  check(http.get(`${BASE_URL}/products?page=1&page_size=12&sort=name`, h('catalog_list')), { 'catalog 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/products/${data.productId}`, h('product_detail')), { 'detail 200': (r) => r.status === 200 });
  sleep(0.3);

  const created = http.post(
    `${BASE_URL}/orders`,
    JSON.stringify({ items: [{ product_id: data.productId, qty: 1 }], as_draft: false }),
    h('order_create', { 'Idempotency-Key': idemKey('load-ord') }),
  );
  if (!check(created, { 'order created 201': (r) => r.status === 201 })) {
    return;
  }
  const orderId = created.json().id;

  if (Math.random() < 0.8) {
    check(http.post(`${BASE_URL}/orders/${orderId}/pay`, '{}', h('order_pay', { 'Idempotency-Key': idemKey('load-pay') })), {
      'pay 200': (r) => r.status === 200,
    });
  } else {
    check(http.post(`${BASE_URL}/orders/${orderId}/cancel`, '{}', h('order_cancel')), { 'cancel 200': (r) => r.status === 200 });
  }
  sleep(0.5);
}

export function teardown() {
  checkInvariants();
}

export function handleSummary(data) {
  return { stdout: compactSummary(data, ['http_req_duration{name:order_pay}']) };
}
