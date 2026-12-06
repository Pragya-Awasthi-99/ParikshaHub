import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface AdmitCardPdfInput {
  rollNumber: string;
  applicationNumber: string;
  fullName: string;
  dob: string;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  centreCode: string;
  centreName: string;
  districtCode: string;
  shiftCode: string;
  startsAtIso: string;
  seatNumber: number;
  cardVersion: number;
  qrVerifyUrl: string;
  photoBuffer?: Buffer | null;
}

export interface AdmitCardPdfResult {
  pdfBuffer: Buffer;
  sha256: string;
}

function formatIstPdfDateTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(dt)} IST`;
}

function formatDobDisplay(dob: string): string {
  const dt = new Date(dob);
  if (Number.isNaN(dt.getTime())) return dob;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

export async function generateAdmitCardPdf(
  input: AdmitCardPdfInput,
): Promise<AdmitCardPdfResult> {
  const qrPng = await QRCode.toBuffer(input.qrVerifyUrl, {
    type: 'png',
    width: 150,
    margin: 1,
  });

  const shiftIst = formatIstPdfDateTime(input.startsAtIso);
  const dobText = formatDobDisplay(input.dob);

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Institutional navy header banner
    doc.rect(36, 36, 523, 62).fill('#142D4E');
    doc.fillColor('#FFFFFF').fontSize(16).text('Saptagiri State Recruitment Board', 50, 48, { width: 380 });
    doc.fontSize(10).text(`ParikshaHub Official E-Admit Card  |  Version v${input.cardVersion}`, 50, 70, { width: 380 });
    doc.fillColor('#FACC15').fontSize(10).text(input.rollNumber, 420, 56, { width: 125, align: 'right' });

    // Candidate details box
    const candTop = 114;
    doc.roundedRect(36, candTop, 375, 146, 4).lineWidth(1).strokeColor('#DDD8CF').stroke();
    doc.fillColor('#142D4E').fontSize(11).text('CANDIDATE INFORMATION', 50, candTop + 12);
    doc.fillColor('#0F172A').fontSize(10.5);
    doc.text(`Roll Number: ${input.rollNumber}`, 50, candTop + 34);
    doc.text(`Application No: ${input.applicationNumber}`, 50, candTop + 54);
    doc.text(`Candidate Name: ${input.fullName}`, 50, candTop + 74, { width: 345 });
    doc.text(`Date of Birth: ${dobText}`, 50, candTop + 94);
    doc.text(
      `Accessibility: Ground Floor=${input.requiresGroundFloor ? 'Yes (Verified)' : 'No'}, Scribe=${input.requiresScribe ? 'Yes (Verified)' : 'No'}`,
      50,
      candTop + 114,
      { width: 345 },
    );

    // Candidate Photograph box (top right)
    doc.roundedRect(425, candTop, 134, 146, 4).lineWidth(1).strokeColor('#DDD8CF').stroke();
    if (input.photoBuffer && input.photoBuffer.length > 0) {
      try {
        doc.image(input.photoBuffer, 437, candTop + 10, { fit: [110, 126], align: 'center', valign: 'center' });
      } catch {
        doc.fillColor('#64748B').fontSize(9).text('PHOTO ON FILE', 442, candTop + 65, { width: 100, align: 'center' });
      }
    } else {
      doc.fillColor('#64748B').fontSize(9).text('PHOTO ON FILE', 442, candTop + 65, { width: 100, align: 'center' });
    }

    // Examination Venue & Shift Box
    const examTop = 278;
    doc.roundedRect(36, examTop, 375, 136, 4).lineWidth(1).strokeColor('#DDD8CF').stroke();
    doc.fillColor('#142D4E').fontSize(11).text('EXAMINATION SCHEDULE & VENUE', 50, examTop + 12);
    doc.fillColor('#0F172A').fontSize(10.5);
    doc.text(`Centre: ${input.centreCode} — ${input.centreName}`, 50, examTop + 34, { width: 345 });
    doc.text(`District Code: ${input.districtCode}`, 50, examTop + 56);
    doc.text(`Shift: ${input.shiftCode}`, 50, examTop + 76);
    doc.text(`Reporting / Start Time: ${shiftIst}`, 50, examTop + 96, { width: 345 });
    doc.text(`Allocated Seat Number: #${input.seatNumber}`, 50, examTop + 116);

    // Verification QR Code Box
    doc.roundedRect(425, examTop, 134, 136, 4).lineWidth(1).strokeColor('#DDD8CF').stroke();
    doc.image(qrPng, 442, examTop + 10, { width: 100 });
    doc.fillColor('#64748B').fontSize(8).text('Scan QR to verify card status', 432, examTop + 114, { width: 120, align: 'center' });

    // Footer verification link & instructions
    doc.roundedRect(36, 432, 523, 74, 4).fillAndStroke('#F5F0E6', '#DDD8CF');
    doc.fillColor('#142D4E').fontSize(9.5).text('Public Verification URL (Zero Candidate PII Exposed):', 50, 444);
    doc.fillColor('#2563EB').fontSize(8.5).text(input.qrVerifyUrl, 50, 460, { width: 495 });
    doc.fillColor('#64748B').fontSize(8).text(
      'Carry this printed E-Admit Card along with an original photo identity proof to the examination centre. Replaced or withdrawn card versions show as INVALID during gate QR inspection.',
      50,
      478,
      { width: 495 },
    );

    doc.end();
  });

  const sha256 = createHash('sha256').update(pdfBuffer).digest('hex');
  return { pdfBuffer, sha256 };
}
