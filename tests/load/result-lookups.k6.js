import http from 'k6/http';
import { check, sleep } from 'k6';

// Foundation k6 load test placeholder for Result Service read-model lookups.
// Full scaled-down lookup load tests will target GET /api/v1/results/:rollNumber once implemented.

export const options = {
  stages: [
    { duration: '10s', target: 50 },
    { duration: '20s', target: 200 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200'],
  },
};

const BASE_URL = __ENV.RESULT_URL || 'http://localhost:4004';

export default function () {
  const res = http.get(`${BASE_URL}/api/v1/results/info`);
  check(res, {
    'status is 200': (r) => r.status === 200,
  });
  sleep(0.1);
}
