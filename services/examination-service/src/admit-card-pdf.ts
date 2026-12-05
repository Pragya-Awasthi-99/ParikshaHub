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

export async function generateAdmitCardPdf(
  input: AdmitCardPdfInput,
): Promise<AdmitCardPdfResult> {
  const qrPng = await QRCode.toBuffer(input.qrVerifyUrl, {
    type: 'png',
    width: 150,
    margin: 1,
  });

  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text('Saptagiri State Recruitment Board — Admit Card', { align: 'center' });
    doc.moveDown(0.5);
    doc.fontSize(10).text(`Card Version: v${input.cardVersion}`, { align: 'center' });
    doc.moveDown(1);

    const topY = doc.y;
    doc.fontSize(12);
    doc.text(`Roll Number: ${input.rollNumber}`, 40, topY);
    doc.text(`Application No: ${input.applicationNumber}`, 40, topY + 20);
    doc.text(`Candidate Name: ${input.fullName}`, 40, topY + 40);
    doc.text(`Date of Birth: ${input.dob}`, 40, topY + 60);
    doc.text(
      `Accessibility: Ground Floor=${input.requiresGroundFloor ? 'Yes' : 'No'}, Scribe=${input.requiresScribe ? 'Yes' : 'No'}`,
      40,
      topY + 80,
    );

    doc.moveDown(1.5);
    const examY = topY + 115;
    doc.text(`Exam Centre: ${input.centreCode} — ${input.centreName}`, 40, examY);
    doc.text(`District: ${input.districtCode}`, 40, examY + 20);
    doc.text(`Shift: ${input.shiftCode} (${input.startsAtIso})`, 40, examY + 40);
    doc.text(`Seat Number: ${input.seatNumber}`, 40, examY + 60);

    // Candidate Photo (top right)
    if (input.photoBuffer && input.photoBuffer.length > 0) {
      try {
        doc.image(input.photoBuffer, 430, topY, { fit: [110, 130] });
      } catch {
        doc.rect(430, topY, 110, 130).stroke();
        doc.fontSize(9).text('PHOTO', 465, topY + 55);
      }
    } else {
      doc.rect(430, topY, 110, 130).stroke();
      doc.fontSize(9).text('PHOTO ON FILE', 450, topY + 55);
    }

    // Verification QR Code
    doc.image(qrPng, 430, examY + 10, { width: 110 });
    doc.fontSize(8).text('Scan QR to verify card status', 425, examY + 125);
    doc.text(input.qrVerifyUrl, 40, examY + 100, { width: 370 });

    doc.end();
  });

  const sha256 = createHash('sha256').update(pdfBuffer).digest('hex');
  return { pdfBuffer, sha256 };
}
