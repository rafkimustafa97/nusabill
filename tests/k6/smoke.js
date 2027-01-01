// TC-PERF-001 (+ Mutation Gate #7 / TC-META-011): smoke, 1 VU.
// Catalog p(95) < 200ms is the killer threshold for BUG_SLOW_CATALOG.
import http from 'k6/http';
import { check, sleep } from 'k6';
import {
  BASE_URL, IS_STANDARD, SUMMARY_TREND_STATS, applyMutantFromEnv, authHeaders, clearMutants,
  compactSummary, login, resetDatabase,
} from './helpers/common.js';

export const options = {
  vus: 1,
  duration: IS_STANDARD ? '30s' : '15s',
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
    'http_req_duration{name:catalog_list}': ['p(95)<200'],
  },
};

export function setup() {
  resetDatabase();
  const mutant = applyMutantFromEnv();
  const token = login('customer@nusabill.test');
  const list = http.get(`${BASE_URL}/products?category=DATA`, { headers: authHeaders(token) });
  return { token, productId: list.json().items[0].id, mutant };
}

export default function (data) {
  const h = { headers: authHeaders(data.token) };
  check(http.get(`${BASE_URL}/health`, { tags: { name: 'health' } }), { 'health 200': (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/products?category=DATA`, Object.assign({ tags: { name: 'catalog_list' } }, h)), {
    'catalog (category) 200': (r) => r.status === 200,
  });
  // LSN-017: unfiltered first page = 20 rows, the page size that makes BUG_SLOW_CATALOG (12ms/row) observable.
  check(http.get(`${BASE_URL}/products`, Object.assign({ tags: { name: 'catalog_list' } }, h)), {
    'catalog (full page) 200': (r) => r.status === 200,
  });
  check(http.get(`${BASE_URL}/products/${data.productId}`, Object.assign({ tags: { name: 'product_detail' } }, h)), {
    'detail 200': (r) => r.status === 200,
  });
  check(http.get(`${BASE_URL}/me/wallet`, Object.assign({ tags: { name: 'wallet' } }, h)), { 'wallet 200': (r) => r.status === 200 });
  sleep(0.5);
}

export function teardown() {
  clearMutants();
}

export function handleSummary(data) {
  return { stdout: compactSummary(data, ['http_req_duration{name:catalog_list}']) };
}
