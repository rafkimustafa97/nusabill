// TC-PERF-005: benchmark / stress / soak on GET /products. Used for the BUG_SLOW_CATALOG before/after story.
//   MODE=benchmark|stress|soak   MUTANT_FLAG=BUG_SLOW_CATALOG (before)   RESULT_LABEL=before|after
// Results (p50/p90/p95/p99/RPS) are written to /scripts/results/<RESULT_LABEL>-<MODE>.json
import http from 'k6/http';
import { check, sleep } from 'k6';
import {
  BASE_URL, IS_STANDARD, SUMMARY_TREND_STATS, applyMutantFromEnv, authHeaders, clearMutants,
  compactSummary, login, resetDatabase,
} from './helpers/common.js';

const MODE = (__ENV.MODE || 'benchmark').toLowerCase();
const LABEL = __ENV.RESULT_LABEL || 'run';
const TOKEN_TTL_MS = 10 * 60 * 1000; // access token lives 15 min; soak re-logins per VU at most every 10 min

const scenarios = {
  benchmark: { executor: 'constant-vus', vus: 5, duration: IS_STANDARD ? '2m' : '20s' },
  stress: {
    executor: 'ramping-vus',
    startVUs: 5,
    stages: IS_STANDARD
      ? [{ duration: '1m', target: 30 }, { duration: '2m', target: 60 }, { duration: '1m', target: 90 }, { duration: '1m', target: 0 }]
      : [{ duration: '10s', target: 30 }, { duration: '15s', target: 60 }, { duration: '5s', target: 0 }],
  },
  soak: { executor: 'constant-vus', vus: 15, duration: IS_STANDARD ? '30m' : '30s' },
};

// Stress deliberately pushes past capacity to find the knee, so it is report-only for latency unless CATALOG_P95_MS is given.
const catalogP95 = __ENV.CATALOG_P95_MS || (MODE === 'stress' ? '' : '200');
const thresholds = { http_req_failed: ['rate<0.01'] };
thresholds['http_req_duration{name:catalog_list}'] = catalogP95 ? [`p(95)<${catalogP95}`] : ['max>=0'];

export const options = {
  scenarios: { main: scenarios[MODE] },
  summaryTrendStats: SUMMARY_TREND_STATS,
  thresholds,
};

let vuToken = null;
let vuTokenAt = 0;

export function setup() {
  resetDatabase();
  const mutant = applyMutantFromEnv();
  return { token: login('customer@nusabill.test'), tokenAt: Date.now(), mutant };
}

export default function (data) {
  if (vuToken === null) {
    vuToken = data.token;
    vuTokenAt = data.tokenAt;
  }
  if (Date.now() - vuTokenAt > TOKEN_TTL_MS) {
    vuToken = login('customer@nusabill.test');
    vuTokenAt = Date.now();
  }
  const h = (name) => ({ headers: authHeaders(vuToken), tags: { name } });
  const qs = ['category=DATA', 'category=PULSA&sort=price_asc', 'page=1&page_size=20'][__ITER % 3];
  check(http.get(`${BASE_URL}/products?${qs}`, h('catalog_list')), { 'catalog 200': (r) => r.status === 200 });
  sleep(0.1);
}

export function teardown() {
  clearMutants();
}

export function handleSummary(data) {
  const trend = data.metrics['http_req_duration{name:catalog_list}'];
  const v = trend ? trend.values : null;
  const result = {
    label: LABEL,
    mode: MODE,
    profile: __ENV.K6_PROFILE || 'quick',
    mutant: __ENV.MUTANT_FLAG || null,
    catalog_list: v
      ? { count: v.count, p50_ms: v.med, p90_ms: v['p(90)'], p95_ms: v['p(95)'], p99_ms: v['p(99)'], avg_ms: v.avg, max_ms: v.max }
      : null,
    rps: data.metrics.http_reqs.values.rate,
    http_req_failed_rate: data.metrics.http_req_failed.values.rate,
  };
  const out = { stdout: compactSummary(data, ['http_req_duration{name:catalog_list}']) };
  out[`/scripts/results/${LABEL}-${MODE}.json`] = JSON.stringify(result, null, 2);
  return out;
}
