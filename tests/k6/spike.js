// TC-PERF-003: read-heavy spike 10 -> 120 VUs, then a dedicated recovery scenario that must return to p(95) < 500ms.
import http from 'k6/http';
import { check, sleep } from 'k6';
import {
  BASE_URL, IS_STANDARD, SUMMARY_TREND_STATS, authHeaders, compactSummary, login, resetDatabase,
} from './helpers/common.js';

const spikeStages = IS_STANDARD
  ? [
      { duration: '20s', target: 120 },
      { duration: '30s', target: 120 },
      { duration: '10s', target: 10 },
    ]
  : [
      { duration: '10s', target: 120 },
      { duration: '15s', target: 120 },
      { duration: '5s', target: 10 },
    ];
const spikeSeconds = spikeStages.reduce((s, st) => s + parseInt(st.duration, 10), 0);
const preSeconds = IS_STANDARD ? 20 : 10;
// TC-PERF-003: latency must be back to normal within 30s after the spike; measure strictly after that grace window.
const RECOVERY_GRACE_SECONDS = 30;

export const options = {
  scenarios: {
    baseline: { executor: 'constant-vus', vus: 10, duration: `${preSeconds}s`, exec: 'browse' },
    spike: {
      executor: 'ramping-vus', startVUs: 10, stages: spikeStages, startTime: `${preSeconds}s`, gracefulRampDown: '5s', exec: 'browse',
    },
    recovery: {
      executor: 'constant-vus', vus: 10, duration: IS_STANDARD ? '60s' : '20s', startTime: `${preSeconds + spikeSeconds + RECOVERY_GRACE_SECONDS}s`, exec: 'browse',
    },
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:recovery}': ['p(95)<500'],
    // anti-vacuous-pass guard: the recovery window must really have served traffic
    'http_reqs{scenario:recovery}': ['count>100'],
  },
};

export function setup() {
  resetDatabase();
  return { token: login('customer@nusabill.test') };
}

export function browse(data) {
  const h = (name) => ({ headers: authHeaders(data.token), tags: { name } });
  const pick = Math.floor(Math.random() * 3);
  const qs = ['category=DATA&sort=price_asc', 'q=PULSA&sort=price_desc', 'page=2&page_size=12'][pick];
  check(http.get(`${BASE_URL}/products?${qs}`, h('catalog_list')), { 'catalog 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/me`, h('me')), { 'me 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/orders`, h('orders_list')), { 'orders 200': (r) => r.status === 200 });
  sleep(0.2);
}

export function teardown() {
  const res = http.get(`${BASE_URL}/health`);
  check(res, { 'backend still healthy after spike': (r) => r.status === 200 });
}

export function handleSummary(data) {
  return { stdout: compactSummary(data, ['http_req_duration{scenario:recovery}']) };
}
