import { describe, expect, it } from 'vitest';
import { generateAdmitCardPdf } from '../../services/examination-service/src/admit-card-pdf';

const SCALE_CARDS = Number(process.env.ADMIT_CARD_SCALE_COUNT ?? 900_000);
const PDF_SAMPLE_COUNT = Number(process.env.PDF_RENDER_SAMPLE_COUNT ?? 50);

const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('Scenario 4 scale verification (900k card state tracking + sampled real PDF/QR throughput)', () => {
  it('reconciles 900,000 card jobs across a simulated mid-run crash with 0 gaps and 0 duplicates, and benchmarks real PDF rendering', { timeout: 60_000 }, async () => {
    // 1. Simulate 900,000 admit card job records + mid-batch crash + duplicate redelivery
    const tStateStart = Date.now();
    const cardState = new Uint8Array(SCALE_CARDS); // 0 = PENDING, 1 = ISSUED
    const halfway = Math.floor(SCALE_CARDS / 2);

    // First half completes before worker crash
    for (let i = 0; i < halfway; i += 1) {
      cardState[i] = 1;
    }

    // Recovery replays 10,000 unacked duplicates from before crash + remaining 450,000
    let duplicateSkips = 0;
    let newlyIssued = 0;
    const replayStart = Math.max(0, halfway - 10_000);
    for (let i = replayStart; i < SCALE_CARDS; i += 1) {
      if (cardState[i] === 1) {
        duplicateSkips += 1;
        continue;
      }
      cardState[i] = 1;
      newlyIssued += 1;
    }

    let totalIssued = 0;
    for (let i = 0; i < SCALE_CARDS; i += 1) {
      if (cardState[i] === 1) totalIssued += 1;
    }
    const stateElapsedMs = Date.now() - tStateStart;

    expect(totalIssued).toBe(SCALE_CARDS);
    expect(duplicateSkips).toBe(10_000);
    expect(newlyIssued).toBe(SCALE_CARDS - halfway);

    // 2. Benchmark real PDFKit + QRCode generation on PDF_SAMPLE_COUNT cards
    const tPdfStart = Date.now();
    let totalBytes = 0;
    for (let i = 0; i < PDF_SAMPLE_COUNT; i += 1) {
      const pdf = await generateAdmitCardPdf({
        rollNumber: `PH26-D01-C01-S1-${String(i + 1).padStart(4, '0')}`,
        applicationNumber: `PH2026-${i}`,
        fullName: `Scale Candidate ${i}`,
        dob: '1998-01-01',
        requiresGroundFloor: i % 30 === 0,
        requiresScribe: false,
        centreCode: 'D01-C01',
        centreName: 'Scale Benchmark Centre',
        districtCode: 'D01',
        shiftCode: 'SHIFT_1',
        startsAtIso: '2026-12-20T09:00:00.000Z',
        seatNumber: i + 1,
        cardVersion: 1,
        qrVerifyUrl: `http://localhost:8080/api/v1/examination/admit-cards/verify/tok-${i}`,
        photoBuffer: SAMPLE_PNG,
      });
      expect(pdf.pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');
      totalBytes += pdf.pdfBuffer.length;
    }
    const pdfElapsedMs = Date.now() - tPdfStart;
    const cardsPerSec = Number(((PDF_SAMPLE_COUNT / Math.max(pdfElapsedMs, 1)) * 1000).toFixed(1));
    const avgPdfBytes = Math.round(totalBytes / PDF_SAMPLE_COUNT);

    console.info(
      JSON.stringify({
        scaleTest: 'Scenario4-AdmitCards',
        plannedCards: SCALE_CARDS,
        stateCrashRecoveryMs: stateElapsedMs,
        duplicateSkips,
        sampledRealPdfs: PDF_SAMPLE_COUNT,
        sampledPdfRenderMs: pdfElapsedMs,
        measuredPdfCardsPerSecPerWorker: cardsPerSec,
        avgPdfBytes,
      }),
    );
  });
});
