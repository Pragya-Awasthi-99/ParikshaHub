import http from 'k6/http';
import { check, sleep } from 'k6';

// Scaled-down Result Read-Model Lookup Load Test (Scenario 12 / Strong Engineering Bar).
// Run against result-service + Redis while evaluation-service is stopped:
//   k6 run -e RESULT_URL=http://localhost:4004 -e SCOPE=LOAD-TEST -e SAMPLE_ROLL=... -e AUTH_TOKEN=... tests/load/result-lookups.k6.js

export const options = {
  stages: [
    { duration: '10s', target: 50 },
    { duration: '20s', target: 150 },
    { duration: '20s', target: 300 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200', 'p(99)<400'],
  },
};

const BASE_URL = __ENV.RESULT_URL || 'http://localhost:4004';
const SCOPE = __ENV.SCOPE || 'GLOBAL';
const SAMPLE_ROLL = __ENV.SAMPLE_ROLL || '';
const AUTH_TOKEN = __ENV.AUTH_TOKEN || '';

export default function () {
  const meritRes = http.get(`${BASE_URL}/api/v1/results/merit?scope=${encodeURIComponent(SCOPE)}`);
  check(meritRes, {
    'merit status 200': (r) => r.status === 200,
  });

  if (SAMPLE_ROLL && AUTH_TOKEN) {
    const rollRes = http.get(`${BASE_URL}/api/v1/results/by-roll/${encodeURIComponent(SAMPLE_ROLL)}`, {
      headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
    });
    check(rollRes, {
      'by-roll status 200': (r) => r.status === 200,
    });
  }

  sleep(0.05);
}
