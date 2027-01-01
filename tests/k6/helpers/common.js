// Shared helpers for NusaBill k6 scripts (Fase B6, docs/TEST_CASES.md §11.2).
// Design rules (see docs/PERFORMANCE.md):
//  - Auth tokens are obtained ONCE in setup() (Argon2 login is CPU heavy, never inside the VU loop).
//  - All deterministic state goes through /test/* hooks (X-Test-Secret), never sleep()-based waits.
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE_URL = (__ENV.API_BASE_URL || 'http://backend:8000').replace(/\/+$/, '');
export const TEST_SECRET = __ENV.TEST_SECRET || 'change-me-local-test-secret';
export const PASSWORD = 'Password123';
export const PROFILE = (__ENV.K6_PROFILE || 'quick').toLowerCase(); // quick | standard
export const IS_STANDARD = PROFILE === 'standard';

export const SUMMARY_TREND_STATS = ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)', 'count'];

export const invariantViolations = new Counter('invariant_violations');

export function jsonHeaders(extra) {
  return Object.assign({ 'Content-Type': 'application/json' }, extra || {});
}

export function testHeaders() {
  return jsonHeaders({ 'X-Test-Secret': TEST_SECRET });
}

export function authHeaders(token, extra) {
  return jsonHeaders(Object.assign({ Authorization: `Bearer ${token}` }, extra || {}));
}

function must(res, status, label) {
  if (res.status !== status) {
    throw new Error(`${label}: expected ${status} got ${res.status} body=${res.body}`);
  }
  return res.json();
}

export function resetDatabase() {
  return must(http.post(`${BASE_URL}/test/reset`, null, { headers: testHeaders(), tags: { name: 'test_reset' } }), 200, 'reset');
}

export function seed(payload) {
  return must(
    http.post(`${BASE_URL}/test/seed`, JSON.stringify(payload), { headers: testHeaders(), tags: { name: 'test_seed' } }),
    200,
    'seed',
  );
}

export function login(email) {
  const res = http.post(`${BASE_URL}/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
    headers: jsonHeaders(),
    tags: { name: 'auth_login' },
  });
  return must(res, 200, `login ${email}`).access_token;
}

/** Activate a BUG_* flag at runtime (after reset, which clears overrides). Used for mutation proofs. */
export function applyMutantFromEnv() {
  const flag = __ENV.MUTANT_FLAG;
  if (!flag) {
    return null;
  }
  const flags = {};
  flags[flag] = true;
  must(http.post(`${BASE_URL}/test/bugs`, JSON.stringify({ flags }), { headers: testHeaders(), tags: { name: 'test_bugs' } }), 200, 'set bug');
  return flag;
}

export function clearMutants() {
  http.post(`${BASE_URL}/test/bugs`, JSON.stringify({ reset: true }), { headers: testHeaders(), tags: { name: 'test_bugs' } });
}

/** Check GET /test/invariants and record any violation into the `invariant_violations` counter. */
export function checkInvariants() {
  const res = http.get(`${BASE_URL}/test/invariants`, { headers: testHeaders(), tags: { name: 'test_invariants' } });
  const ok = check(res, { 'invariants endpoint 200': (r) => r.status === 200 }) && res.json().ok === true;
  if (!ok) {
    invariantViolations.add(1);
    console.error(`INVARIANT VIOLATION: ${res.body}`);
  }
  return ok;
}

export function findProductIdBySku(token, sku) {
  const res = http.get(`${BASE_URL}/products?q=${encodeURIComponent(sku)}&page_size=5`, { headers: authHeaders(token), tags: { name: 'setup_lookup' } });
  const items = must(res, 200, 'lookup product').items;
  const hit = items.find((p) => p.sku === sku);
  if (!hit) {
    throw new Error(`product ${sku} not found`);
  }
  return hit.id;
}

export function idemKey(prefix) {
  return `${prefix}-${__VU}-${__ITER}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
}

/** Compact text summary (avoids a network dependency on the jslib k6-summary module). */
export function compactSummary(data, labelMetrics) {
  const lines = ['', '=== k6 summary ==='];
  const rps = data.metrics.http_reqs ? data.metrics.http_reqs.values.rate.toFixed(1) : 'n/a';
  const failed = data.metrics.http_req_failed ? (data.metrics.http_req_failed.values.rate * 100).toFixed(2) : 'n/a';
  lines.push(`http_reqs rate: ${rps}/s | http_req_failed: ${failed}%`);
  (labelMetrics || []).forEach((name) => {
    const m = data.metrics[name];
    if (m && m.values) {
      const v = m.values;
      lines.push(
        `${name}: n=${v.count} p50=${v.med.toFixed(1)}ms p90=${v['p(90)'].toFixed(1)}ms p95=${v['p(95)'].toFixed(1)}ms p99=${v['p(99)'].toFixed(1)}ms`,
      );
    }
  });
  Object.keys(data.metrics)
    .filter((k) => data.metrics[k].thresholds)
    .forEach((k) => {
      Object.keys(data.metrics[k].thresholds).forEach((t) => {
        lines.push(`threshold ${k} ${t}: ${data.metrics[k].thresholds[t].ok ? 'PASS' : 'FAIL'}`);
      });
    });
  lines.push('');
  return lines.join('\n');
}
