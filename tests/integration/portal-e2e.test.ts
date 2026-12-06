import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const WEB_BASE = process.env.WEB_URL ?? 'http://localhost:8080';

const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

interface HttpResult<T> {
  status: number;
  headers: Headers;
  body: T;
  rawText: string;
}

function extractCookieValue(headers: Headers, cookieName = 'parikshahub_session'): string | null {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];
  for (const entry of rawList) {
    const match = entry.match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]+)`));
    if (match?.[1]) return match[1];
  }
  return null;
}

async function webJson<T>(
  path: string,
  init?: RequestInit & { cookie?: string | null },
): Promise<HttpResult<T>> {
  const headers = new Headers(init?.headers ?? {});
  if (init?.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (init?.cookie) {
    headers.set('cookie', `parikshahub_session=${init.cookie}`);
  }
  const res = await fetch(`${WEB_BASE}${path}`, {
    ...init,
    headers,
  });
  const rawText = await res.text();
  let body = {} as T;
  if (rawText) {
    try {
      body = JSON.parse(rawText) as T;
    } catch {
      body = { rawText } as unknown as T;
    }
  }
  return { status: res.status, headers: res.headers, body, rawText };
}

describe('Integrated Web Portal E2E Journey (live Nginx + Cookie Auth + All Stages)', () => {
  it(
    'serves clean SPA routes without leaking tokens, enforces HttpOnly cookie RBAC, completes 17-step lifecycle, and blocks unsupported OMR sheets from normalisation',
    async () => {
      const tag = Date.now().toString(36).slice(-5).toUpperCase();
      const scope = `E2E-${tag}`;
      const rejectScope = `REJ-${tag}`;
      const d1 = `UD1-${tag}`;
      const d2 = `UD2-${tag}`;
      const d3 = `UD3-${tag}`;
      const c1 = `UC1-${tag}`;
      const c2 = `UC2-${tag}`;

      // 1. SPA routes + built JS bundle security hygiene
      for (const route of ['/', '/login', '/register', '/candidate', '/verify', '/controller', '/scanning-hub', '/evaluation', '/ops']) {
        const htmlRes = await fetch(`${WEB_BASE}${route}`);
        expect(htmlRes.status).toBe(200);
        const html = await htmlRes.text();
        expect(html).toContain('ParikshaHub');
        expect(html).toContain('root');

        if (route === '/') {
          const scriptMatch = html.match(/src="([^"]+\.js)"/);
          expect(scriptMatch?.[1]).toBeTruthy();
          const jsRes = await fetch(`${WEB_BASE}${scriptMatch![1]}`);
          expect(jsRes.status).toBe(200);
          const jsText = await jsRes.text();
          expect(jsText).not.toContain('dev-test-control-secret');
          expect(jsText).not.toContain('parikshahub-dev-jwt-secret');
          expect(jsText).not.toContain('VITE_TEST_CONTROL_TOKEN');
          expect(jsText).not.toContain('parikshahub-test-control');
          expect(jsText).not.toContain('Synthetic Demo Accounts');
          expect(jsText).not.toContain('controller@parikshahub.test');
          expect(jsText).not.toContain('scanner@parikshahub.test');
          expect(jsText).not.toContain('evaluator@parikshahub.test');
          expect(jsText).not.toContain('Controller@2026');
        }
      }

      // 2. Unauthenticated & forged-header rejection through gateway
      const unauthMe = await webJson('/api/v1/auth/me');
      expect(unauthMe.status).toBe(401);

      // Demo credentials are served for the /login Demo Passwords panel when test/demo mode is enabled
      const demoRes = await webJson<{ accounts: Array<{ role: string; email: string; secretHint: string }> }>(
        '/api/v1/auth/demo-accounts',
      );
      expect(demoRes.status).toBe(200);
      expect(demoRes.body.accounts.length).toBeGreaterThanOrEqual(4);

      const forgedAdmin = await webJson('/api/v1/evaluation/answer-keys', {
        method: 'POST',
        headers: { 'x-admin-role': 'CONTROLLER' },
        body: JSON.stringify({ scope, shiftCode: 'SHIFT_1', stage: 'PROVISIONAL', questions: [] }),
      });
      expect(forgedAdmin.status).toBe(401);

      const forgedOverview = await webJson('/api/v1/examination/overview', {
        headers: { 'x-admin-role': 'CONTROLLER' },
      });
      expect(forgedOverview.status).toBe(401);

      // 3. Login as Controller -> verify HttpOnly cookie works across all backend services
      const ctrlLogin = await webJson<{ user: { role: string }; token: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'controller@parikshahub.test', password: 'Controller@2026' }),
      });
      expect(ctrlLogin.status).toBe(200);
      expect(ctrlLogin.body.user.role).toBe('CONTROLLER');
      const ctrlCookie = extractCookieValue(ctrlLogin.headers);
      expect(ctrlCookie).toBeTruthy();

      const [appSum, examOv, evalOv] = await Promise.all([
        webJson<{ totalCandidates: number }>('/api/v1/applications/summary', { cookie: ctrlCookie }),
        webJson<{ totalCentres: number }>('/api/v1/examination/overview', { cookie: ctrlCookie }),
        webJson<{ totalBatches: number }>('/api/v1/evaluation/overview', { cookie: ctrlCookie }),
      ]);
      expect(appSum.status).toBe(200);
      expect(examOv.status).toBe(200);
      expect(evalOv.status).toBe(200);

      // Provision 2 centres across 3 districts (d3 has 0 centres to test preference fallback)
      const [centre1Res, centre2Res] = await Promise.all([
        webJson<{ id: string }>('/api/v1/examination/centres', {
          method: 'POST',
          cookie: ctrlCookie,
          body: JSON.stringify({
            code: c1,
            name: `E2E Centre 1 ${tag}`,
            districtCode: d1,
            shifts: [{ shiftCode: 'SHIFT_1', startsAt: '2026-12-26T09:00:00.000Z', totalSeats: 15, groundFloorSeats: 5, scribeSeats: 3 }],
          }),
        }),
        webJson<{ id: string }>('/api/v1/examination/centres', {
          method: 'POST',
          cookie: ctrlCookie,
          body: JSON.stringify({
            code: c2,
            name: `E2E Centre 2 ${tag}`,
            districtCode: d2,
            shifts: [{ shiftCode: 'SHIFT_2', startsAt: '2026-12-26T14:00:00.000Z', totalSeats: 15, groundFloorSeats: 5, scribeSeats: 3 }],
          }),
        }),
      ]);
      expect(centre1Res.status).toBe(201);
      expect(centre2Res.status).toBe(201);

      // 4. Register 3 candidates:
      //    candA (GENERAL, ₹500 fee, prefers d1 -> SHIFT_1)
      //    candB (SC waiver ₹0, prefers d2 -> SHIFT_2)
      //    candC (GENERAL, ₹500 fee, prefers d1 -> SHIFT_1, used for unsupported OMR test under isolated rejectScope)
      const regA = await webJson<{ candidate: { id: string } }>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: `cand.a.${tag.toLowerCase()}@parikshahub.test`,
          phone: `99100${Math.floor(10000 + Math.random() * 89999)}`,
          fullName: `Candidate A ${tag}`,
          dob: '1997-04-12',
          category: 'GENERAL',
          requiresGroundFloor: false,
          requiresScribe: false,
          password: 'Candidate@2026',
        }),
      });
      expect(regA.status).toBe(201);
      const candACookie = extractCookieValue(regA.headers)!;
      const candAId = regA.body.candidate.id;

      const regB = await webJson<{ candidate: { id: string; isPwd: boolean } }>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: `cand.b.${tag.toLowerCase()}@parikshahub.test`,
          phone: `99200${Math.floor(10000 + Math.random() * 89999)}`,
          fullName: `Candidate B ${tag}`,
          dob: '1998-08-22',
          category: 'OBC',
          isPwd: true,
          requiresGroundFloor: true,
          requiresScribe: true,
          password: 'Candidate@2026',
        }),
      });
      expect(regB.status).toBe(201);
      expect(regB.body.candidate.isPwd).toBe(true);
      const candBCookie = extractCookieValue(regB.headers)!;
      const candBId = regB.body.candidate.id;

      // Accommodation eligibility check: scribe without PwD is rejected with 400
      const invalidScribe = await webJson('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: `cand.invalid.${tag.toLowerCase()}@parikshahub.test`,
          phone: `99299${Math.floor(10000 + Math.random() * 89999)}`,
          fullName: `Invalid Scribe ${tag}`,
          dob: '1999-02-10',
          category: 'GENERAL',
          isPwd: false,
          requiresScribe: true,
          password: 'Candidate@2026',
        }),
      });
      expect(invalidScribe.status).toBe(400);

      const regC = await webJson<{ candidate: { id: string } }>('/api/v1/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          email: `cand.c.${tag.toLowerCase()}@parikshahub.test`,
          phone: `99300${Math.floor(10000 + Math.random() * 89999)}`,
          fullName: `Candidate C ${tag}`,
          dob: '1999-01-15',
          category: 'GENERAL',
          requiresGroundFloor: false,
          requiresScribe: false,
          password: 'Candidate@2026',
        }),
      });
      expect(regC.status).toBe(201);
      const candCCookie = extractCookieValue(regC.headers)!;
      const candCId = regC.body.candidate.id;

      // Cross-candidate RBAC check: candA cannot upload photo for candB
      const crossPhoto = await webJson(`/api/v1/candidates/${candBId}/photo`, {
        method: 'POST',
        cookie: candACookie,
        body: JSON.stringify({ imageBase64: SAMPLE_PNG_BASE64 }),
      });
      expect(crossPhoto.status).toBe(403);

      // Verify candidate cookie cannot access controller routes or payment ledger
      const [candToCtrl, candToLedger, ctrlLedger] = await Promise.all([
        webJson('/api/v1/examination/overview', { cookie: candACookie }),
        webJson('/api/v1/applications/payment-ledger', { cookie: candACookie }),
        webJson<{ items: unknown[] }>('/api/v1/applications/payment-ledger', { cookie: ctrlCookie }),
      ]);
      expect(candToCtrl.status).toBe(403);
      expect(candToLedger.status).toBe(403);
      expect(ctrlLedger.status).toBe(200);

      // 5. Separated registration -> authenticated profile & draft persistence -> application submission
      const patchRes = await webJson<{ category: string; isPwd: boolean }>(
        `/api/v1/candidates/${candAId}`,
        {
          method: 'PATCH',
          cookie: candACookie,
          body: JSON.stringify({ category: 'EWS', requiresGroundFloor: false }),
        },
      );
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.category).toBe('EWS');

      const putDraft = await webJson<{ draft: { step: number; districtPref1: string } }>(
        `/api/v1/candidates/${candAId}/draft`,
        {
          method: 'PUT',
          cookie: candACookie,
          body: JSON.stringify({ step: 5, districtPref1: d1, districtPref2: d2, districtPref3: d3 }),
        },
      );
      expect(putDraft.status).toBe(200);
      expect(putDraft.body.draft.step).toBe(5);

      const getDraft = await webJson<{ draft: { step: number } | null }>(
        `/api/v1/candidates/${candAId}/draft`,
        { cookie: candACookie },
      );
      expect(getDraft.status).toBe(200);
      expect(getDraft.body.draft?.step).toBe(5);

      // Cross-candidate draft isolation
      const crossDraft = await webJson(`/api/v1/candidates/${candAId}/draft`, { cookie: candBCookie });
      expect(crossDraft.status).toBe(403);

      // Restore GENERAL for fee testing before submitting
      await webJson(`/api/v1/candidates/${candAId}`, {
        method: 'PATCH',
        cookie: candACookie,
        body: JSON.stringify({ category: 'GENERAL' }),
      });

      // Upload photos + submit applications
      for (const [cid, cookie] of [
        [candAId, candACookie],
        [candBId, candBCookie],
        [candCId, candCCookie],
      ] as const) {
        const photoRes = await webJson(`/api/v1/candidates/${cid}/photo`, {
          method: 'POST',
          cookie,
          body: JSON.stringify({ imageBase64: SAMPLE_PNG_BASE64 }),
        });
        expect([200, 201]).toContain(photoRes.status);
      }

      const appA = await webJson<{ id: string; feeAmountInr: number; status: string }>('/api/v1/applications', {
        method: 'POST',
        cookie: candACookie,
        body: JSON.stringify({ candidateId: candAId, districtPref1: d1, districtPref2: d2, districtPref3: d3 }),
      });
      expect(appA.status).toBe(201);
      expect(appA.body.feeAmountInr).toBe(500);
      expect(appA.body.status).toBe('PAYMENT_PENDING');

      // After application submission: draft is cleaned up & profile category is locked (409)
      const clearedDraft = await webJson<{ draft: unknown }>(`/api/v1/candidates/${candAId}/draft`, {
        cookie: candACookie,
      });
      expect(clearedDraft.status).toBe(200);
      expect(clearedDraft.body.draft).toBeNull();

      const lockedPatch = await webJson(`/api/v1/candidates/${candAId}`, {
        method: 'PATCH',
        cookie: candACookie,
        body: JSON.stringify({ category: 'SC' }),
      });
      expect(lockedPatch.status).toBe(409);

      const appB = await webJson<{ id: string; feeAmountInr: number; status: string }>('/api/v1/applications', {
        method: 'POST',
        cookie: candBCookie,
        body: JSON.stringify({ candidateId: candBId, districtPref1: d2, districtPref2: d1, districtPref3: d3 }),
      });
      expect(appB.status).toBe(201);
      expect(appB.body.feeAmountInr).toBe(0);
      expect(appB.body.status).toBe('CONFIRMED');

      const appC = await webJson<{ id: string }>('/api/v1/applications', {
        method: 'POST',
        cookie: candCCookie,
        body: JSON.stringify({ candidateId: candCId, districtPref1: d1, districtPref2: d2, districtPref3: d3 }),
      });
      expect(appC.status).toBe(201);

      // Capture payment for A and C (₹500) + verify idempotent replay on A
      let intentAId = '';
      for (const [appId, cookie] of [
        [appA.body.id, candACookie],
        [appC.body.id, candCCookie],
      ] as const) {
        const pay = await webJson<{ deduplicated: boolean; paymentIntent: { id: string; status: string; amountInr: number } }>(
          `/api/v1/applications/${appId}/payments`,
          {
            method: 'POST',
            cookie,
            headers: { 'idempotency-key': `idem-${appId}` },
            body: JSON.stringify({}),
          },
        );
        expect([200, 201]).toContain(pay.status);
        expect(pay.body.paymentIntent.status).toBe('CAPTURED');
        expect(pay.body.paymentIntent.amountInr).toBe(500);
        if (appId === appA.body.id) intentAId = pay.body.paymentIntent.id;
      }

      // Idempotent repeat of A's payment with same idempotency-key returns the exact same intent
      const payReplay = await webJson<{ deduplicated: boolean; paymentIntent: { id: string } }>(
        `/api/v1/applications/${appA.body.id}/payments`,
        {
          method: 'POST',
          cookie: candACookie,
          headers: { 'idempotency-key': `idem-${appA.body.id}` },
          body: JSON.stringify({}),
        },
      );
      expect([200, 201]).toContain(payReplay.status);
      expect(payReplay.body.paymentIntent.id).toBe(intentAId);

      // 6. Wait for outbox->examination projection across all 3 candidates, then run incremental seat allocation as Controller
      for (let i = 0; i < 40; i += 1) {
        const [chkA, chkB, chkC] = await Promise.all([
          webJson(`/api/v1/examination/allocations/by-application/${appA.body.id}`, { cookie: candACookie }),
          webJson(`/api/v1/examination/allocations/by-application/${appB.body.id}`, { cookie: candBCookie }),
          webJson(`/api/v1/examination/allocations/by-application/${appC.body.id}`, { cookie: candCCookie }),
        ]);
        if (chkA.status === 200 && chkB.status === 200 && chkC.status === 200) break;
        await new Promise((r) => setTimeout(r, 250));
      }

      const allocRun = await webJson<{ id: string }>('/api/v1/examination/allocations/run', {
        method: 'POST',
        cookie: ctrlCookie,
        body: JSON.stringify({ incremental: true }),
      });
      expect([200, 202]).toContain(allocRun.status);

      for (let i = 0; i < 40; i += 1) {
        const poll = await webJson<{ status: string }>(`/api/v1/examination/allocations/runs/${allocRun.body.id}`, {
          cookie: ctrlCookie,
        });
        if (poll.body.status === 'COMPLETED') break;
        await new Promise((r) => setTimeout(r, 200));
      }

      type AllocShape = {
        allocation: {
          rollNumber: string;
          seatNumber: number;
          centreShift: { shiftCode: string; centre: { code: string; districtCode: string } };
        } | null;
      };
      const [allocA, allocB, allocC] = await Promise.all([
        webJson<AllocShape>(`/api/v1/examination/allocations/by-application/${appA.body.id}`, { cookie: candACookie }),
        webJson<AllocShape>(`/api/v1/examination/allocations/by-application/${appB.body.id}`, { cookie: candBCookie }),
        webJson<AllocShape>(`/api/v1/examination/allocations/by-application/${appC.body.id}`, { cookie: candCCookie }),
      ]);
      expect(allocA.body.allocation?.centreShift.centre.code).toBe(c1);
      expect(allocA.body.allocation?.centreShift.shiftCode).toBe('SHIFT_1');
      expect(allocB.body.allocation?.centreShift.centre.code).toBe(c2);
      expect(allocB.body.allocation?.centreShift.shiftCode).toBe('SHIFT_2');
      expect(allocB.body.allocation!.seatNumber).toBeLessThanOrEqual(5);
      expect(allocC.body.allocation?.centreShift.centre.code).toBe(c1);

      // Verify paginated + filtered allocations expose matchedPreference and verified seat capabilities
      const listS2 = await webJson<{
        hasMore: boolean;
        items: Array<{
          rollNumber: string;
          matchedPreference: number;
          allocatedGroundFloor: boolean;
          allocatedScribe: boolean;
        }>;
      }>(`/api/v1/examination/allocations?centreCode=${encodeURIComponent(c2)}&shiftCode=SHIFT_2&status=ACTIVE`, {
        cookie: ctrlCookie,
      });
      expect(listS2.status).toBe(200);
      expect(listS2.body.hasMore).toBe(false);
      expect(listS2.body.items[0]?.matchedPreference).toBe(1);
      expect(listS2.body.items[0]?.allocatedGroundFloor).toBe(true);
      expect(listS2.body.items[0]?.allocatedScribe).toBe(true);

      // 7. Admit Card bulk generation (scoped cleanly to test cohort districts) -> PDF download -> Public QR Verification
      const cardJob = await webJson<{ jobId: string }>('/api/v1/examination/admit-cards/generate', {
        method: 'POST',
        cookie: ctrlCookie,
        body: JSON.stringify({ districtCode: d1 }),
      });
      await webJson('/api/v1/examination/admit-cards/generate', {
        method: 'POST',
        cookie: ctrlCookie,
        body: JSON.stringify({ districtCode: d2 }),
      });
      expect([200, 202]).toContain(cardJob.status);

      let cardStatusA: { status: string; qrToken: string; qrVerifyUrl: string } | null = null;
      for (let i = 0; i < 40; i += 1) {
        const res = await webJson<{ status: string; qrToken: string; qrVerifyUrl: string }>(
          `/api/v1/examination/admit-cards/by-application/${appA.body.id}`,
          { cookie: candACookie },
        );
        if (res.status === 200 && res.body.status === 'ISSUED') {
          cardStatusA = res.body;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(cardStatusA?.status).toBe('ISSUED');
      expect(cardStatusA?.qrVerifyUrl).toContain(`/verify/${cardStatusA!.qrToken}`);

      // PDF download with candACookie succeeds; candBCookie blocked (403)
      const [pdfARes, pdfCrossRes] = await Promise.all([
        fetch(`${WEB_BASE}/api/v1/examination/admit-cards/${appA.body.id}/download`, {
          headers: { cookie: `parikshahub_session=${candACookie}` },
        }),
        fetch(`${WEB_BASE}/api/v1/examination/admit-cards/${appA.body.id}/download`, {
          headers: { cookie: `parikshahub_session=${candBCookie}` },
        }),
      ]);
      expect(pdfARes.status).toBe(200);
      expect((await pdfARes.text()).startsWith('%PDF-')).toBe(true);
      expect(pdfCrossRes.status).toBe(403);

      // Public QR Verification (no cookie needed, zero PII exposed)
      const qrVerify = await webJson<Record<string, unknown>>(
        `/api/v1/examination/admit-cards/verify/${cardStatusA!.qrToken}`,
      );
      expect(qrVerify.status).toBe(200);
      expect(qrVerify.body.valid).toBe(true);
      expect(qrVerify.body.rollNumber).toBe(allocA.body.allocation!.rollNumber);
      expect(qrVerify.body.fullName).toBeUndefined();
      expect(qrVerify.body.email).toBeUndefined();
      expect(qrVerify.body.photoKey).toBeUndefined();

      // 8. Scanning Hub login -> upload simulated OMR batches for A (SHIFT_1) and B (SHIFT_2)
      const scanLogin = await webJson<{ user: { role: string } }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'scanner@parikshahub.test', password: 'Scanner@2026' }),
      });
      expect(scanLogin.status).toBe(200);
      const scanCookie = extractCookieValue(scanLogin.headers)!;

      const rollA = allocA.body.allocation!.rollNumber;
      const rollB = allocB.body.allocation!.rollNumber;
      const rollC = allocC.body.allocation!.rollNumber;

      // Upload simulated grid-v1 batches for rollA & rollB
      const makeAns = (aCount: number, patch: Record<number, 'A' | 'B' | 'C' | 'D' | 'BLANK'>) => {
        const arr = Array.from({ length: 150 }, (_, i) => (i < aCount ? 'A' : i < aCount + 20 ? 'B' : 'BLANK'));
        for (const [q, o] of Object.entries(patch)) arr[Number(q) - 1] = o;
        return arr;
      };
      const [b1, b2] = await Promise.all([
        webJson('/simulators/scanning-hub/upload-batch', {
          method: 'POST',
          cookie: scanCookie,
          body: JSON.stringify({
            hubCode: `HUB-E2E-1-${tag}`,
            batchKey: `E2E-B1-${tag}`,
            examScope: scope,
            centreCode: c1,
            shiftCode: 'SHIFT_1',
            rollNumbers: [rollA],
            answersByRoll: { [rollA]: makeAns(90, { 1: 'B', 2: 'C', 3: 'A', 4: 'BLANK' }) },
          }),
        }),
        webJson('/simulators/scanning-hub/upload-batch', {
          method: 'POST',
          cookie: scanCookie,
          body: JSON.stringify({
            hubCode: `HUB-E2E-2-${tag}`,
            batchKey: `E2E-B2-${tag}`,
            examScope: scope,
            centreCode: c2,
            shiftCode: 'SHIFT_2',
            rollNumbers: [rollB],
            answersByRoll: { [rollB]: makeAns(80, { 1: 'C', 2: 'B', 3: 'D', 4: 'A' }) },
          }),
        }),
      ]);
      expect(b1.status).toBe(200);
      expect(b2.status).toBe(200);

      // Also test manual upload of arbitrary non-grid PNG for rollC under isolated rejectScope
      const shaC = createHash('sha256').update(Buffer.from(SAMPLE_PNG_BASE64, 'base64')).digest('hex');
      const manualInit = await webJson<{ session: { id: string } }>('/api/v1/evaluation/batches/init', {
        method: 'POST',
        cookie: scanCookie,
        body: JSON.stringify({
          hubCode: `HUB-MAN-${tag}`,
          batchKey: `E2E-REJ-${tag}`,
          examScope: rejectScope,
          centreCode: c1,
          shiftCode: 'SHIFT_1',
          expectedCount: 1,
        }),
      });
      expect([200, 201]).toContain(manualInit.status);
      const manualUp = await webJson('/api/v1/evaluation/batches/' + manualInit.body.session.id + '/sheets', {
        method: 'POST',
        cookie: scanCookie,
        body: JSON.stringify({
          rollNumber: rollC,
          sequenceNo: 1,
          imageSha256: shaC,
          imageBase64: SAMPLE_PNG_BASE64,
        }),
      });
      expect(manualUp.status).toBe(201);

      // Wait for rollA, rollB = INGESTED and rollC = REQUIRES_REVIEW
      for (let i = 0; i < 40; i += 1) {
        const sList = await webJson<{ items: Array<{ rollNumber: string; ingestionStatus: string }> }>(
          `/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(c1)}`,
          { cookie: scanCookie },
        );
        const s2List = await webJson<{ items: Array<{ rollNumber: string; ingestionStatus: string }> }>(
          `/api/v1/evaluation/sheets?centreCode=${encodeURIComponent(c2)}`,
          { cookie: scanCookie },
        );
        const all = [...(sList.body.items ?? []), ...(s2List.body.items ?? [])];
        const rowA = all.find((x) => x.rollNumber === rollA);
        const rowB = all.find((x) => x.rollNumber === rollB);
        const rowC = all.find((x) => x.rollNumber === rollC);
        if (
          rowA?.ingestionStatus === 'INGESTED' &&
          rowB?.ingestionStatus === 'INGESTED' &&
          rowC?.ingestionStatus === 'REQUIRES_REVIEW'
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      // 9. Evaluator: verify REQUIRES_REVIEW blocks normalisation in rejectScope AND completes full provisional->revised cycle in main scope
      const evalLogin = await webJson<{ user: { role: string } }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: 'evaluator@parikshahub.test', password: 'Evaluator@2026' }),
      });
      expect(evalLogin.status).toBe(200);
      const evalCookie = extractCookieValue(evalLogin.headers)!;

      const provQuestions = Array.from({ length: 150 }, (_, idx) => ({
        questionNo: idx + 1,
        correctOptions: ['A'],
        isDropped: false,
      }));

      // Post key for rejectScope and verify normalisation returns 409 because rollC is REQUIRES_REVIEW
      const rejKeyRes = await webJson('/api/v1/evaluation/answer-keys', {
        method: 'POST',
        cookie: evalCookie,
        body: JSON.stringify({
          scope: rejectScope,
          shiftCode: 'SHIFT_1',
          stage: 'PROVISIONAL',
          questions: provQuestions,
        }),
      });
      expect(rejKeyRes.status).toBe(201);
      await new Promise((r) => setTimeout(r, 600));
      const blockedNorm = await webJson<{ error: string }>('/api/v1/evaluation/normalisation/run', {
        method: 'POST',
        cookie: evalCookie,
        body: JSON.stringify({ scope: rejectScope }),
      });
      expect(blockedNorm.status).toBe(409);
      expect(blockedNorm.body.error).toContain('requiresReview=1');

      // Main scope provisional keys (both shifts) -> check result blocked prior to publish
      await Promise.all([
        webJson('/api/v1/evaluation/answer-keys', {
          method: 'POST',
          cookie: evalCookie,
          body: JSON.stringify({ scope, shiftCode: 'SHIFT_1', stage: 'PROVISIONAL', questions: provQuestions }),
        }),
        webJson('/api/v1/evaluation/answer-keys', {
          method: 'POST',
          cookie: evalCookie,
          body: JSON.stringify({ scope, shiftCode: 'SHIFT_2', stage: 'PROVISIONAL', questions: provQuestions }),
        }),
      ]);

      for (let i = 0; i < 40; i += 1) {
        const pubs = await webJson<{ items: Array<{ normalisationVersion: number }> }>(
          `/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
          { cookie: ctrlCookie },
        );
        if (pubs.body.items?.some((p) => p.normalisationVersion === 1)) break;
        await new Promise((r) => setTimeout(r, 250));
      }

      const prePublishA = await webJson(`/api/v1/results/by-roll/${rollA}`, { cookie: candACookie });
      expect(prePublishA.status).toBe(403);

      // Revise both keys (+3 changed + 1 dropped)
      await Promise.all([
        webJson('/api/v1/evaluation/answer-keys/revise', {
          method: 'POST',
          cookie: evalCookie,
          body: JSON.stringify({
            scope,
            shiftCode: 'SHIFT_1',
            revisionReason: 'E2E verification: 3 changed + Q4 dropped',
            changes: [
              { questionNo: 1, correctOptions: ['B'] },
              { questionNo: 2, correctOptions: ['B', 'C'] },
              { questionNo: 3, correctOptions: ['C'] },
              { questionNo: 4, isDropped: true },
            ],
          }),
        }),
        webJson('/api/v1/evaluation/answer-keys/revise', {
          method: 'POST',
          cookie: evalCookie,
          body: JSON.stringify({
            scope,
            shiftCode: 'SHIFT_2',
            revisionReason: 'E2E verification: 3 changed + Q4 dropped',
            changes: [
              { questionNo: 1, correctOptions: ['C'] },
              { questionNo: 2, correctOptions: ['B', 'D'] },
              { questionNo: 3, correctOptions: ['D'] },
              { questionNo: 4, isDropped: true },
            ],
          }),
        }),
      ]);

      let v2Staged = false;
      for (let i = 0; i < 80; i += 1) {
        const pubs = await webJson<{ items: Array<{ normalisationVersion: number; stage: string }> }>(
          `/api/v1/results/publications?scope=${encodeURIComponent(scope)}`,
          { cookie: ctrlCookie },
        );
        if (pubs.body.items?.some((p) => p.normalisationVersion >= 2 && p.stage === 'REVISED')) {
          v2Staged = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(v2Staged).toBe(true);

      // Publish via Controller cookie -> Candidate A fetches published result + diff; Candidate B blocked from A's result
      const pubRes = await webJson<{ status: string }>('/api/v1/results/publications/publish', {
        method: 'POST',
        cookie: ctrlCookie,
        body: JSON.stringify({ scope }),
      });
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.status).toBe('PUBLISHED');

      const [resA, resCrossB] = await Promise.all([
        webJson<{
          published: boolean;
          rawMarks: number;
          normalisedMarks: number;
          meritRank: number;
          provenance: { keyVersion: number; imageSha256: string };
          scoreDiff: { rawDelta: number; changedQuestions: Array<{ questionNo: number }> };
        }>(`/api/v1/results/by-roll/${rollA}`, { cookie: candACookie }),
        webJson(`/api/v1/results/by-roll/${rollA}`, { cookie: candBCookie }),
      ]);
      expect(resA.status).toBe(200);
      expect(resA.body.published).toBe(true);
      expect(resA.body.provenance.keyVersion).toBe(2);
      expect(resA.body.scoreDiff.rawDelta).toBe(2.25);
      expect(resA.body.scoreDiff.changedQuestions).toHaveLength(4);
      expect(resCrossB.status).toBe(403);
    },
    120_000,
  );
});
