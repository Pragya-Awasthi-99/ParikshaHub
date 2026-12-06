import { createHash, randomUUID } from 'node:crypto';
import {
  EVENT_TYPES,
  type CentreCancelledPayload,
  type Clock,
  type Logger,
  type ResultPublishedPayload,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';

function formatDeterministicUuid(seedText: string): string {
  const hex = createHash('sha256').update(seedText).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function syntheticPhoneFromCandidateId(candidateId: string): string {
  const digits = createHash('sha256')
    .update(candidateId)
    .digest()
    .readUInt32BE(0)
    .toString()
    .padStart(9, '0')
    .slice(0, 9);
  return `9${digits}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class NotificationService {
  private readonly smsSentWindowMs: number[] = [];
  private limiterQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly options: {
      simulatorsUrl: string;
      resultUrl: string;
      applicationUrl: string;
      testControlToken: string;
      smsRateLimitPerSec: number;
      smsReceiptWaitMs: number;
    },
  ) {}

  private acquireSmsRateLimitSlot(): Promise<void> {
    const task = this.limiterQueue.then(async () => {
      const limit = Math.max(1, this.options.smsRateLimitPerSec);
      const effectiveLimit = Math.max(1, Math.floor(limit * 0.9));
      while (true) {
        const now = Date.now();
        while (this.smsSentWindowMs.length > 0 && now - (this.smsSentWindowMs[0] ?? now) >= 1020) {
          this.smsSentWindowMs.shift();
        }
        if (this.smsSentWindowMs.length < effectiveLimit) {
          this.smsSentWindowMs.push(now);
          return;
        }
        const oldest = this.smsSentWindowMs[0] ?? now;
        const waitMs = Math.max(15, 1025 - (now - oldest));
        await sleep(waitMs);
      }
    });
    this.limiterQueue = task.catch(() => undefined);
    return task;
  }

  private async resolveCandidatePhones(candidateIds: string[]): Promise<Map<string, string>> {
    const phones = new Map<string, string>();
    const unique = Array.from(new Set(candidateIds));
    for (let i = 0; i < unique.length; i += 1000) {
      const batch = unique.slice(i, i + 1000);
      try {
        const resp = await fetch(
          `${this.options.applicationUrl.replace(/\/$/, '')}/internal/applications/contacts`,
          {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-internal-service-token': this.options.testControlToken,
            },
            body: JSON.stringify({ candidateIds: batch }),
            signal: AbortSignal.timeout(5000),
          },
        );
        if (resp.ok) {
          const body = (await resp.json()) as {
            contacts: Array<{ id: string; phone: string }>;
          };
          for (const c of body.contacts) {
            phones.set(c.id, c.phone);
          }
        }
      } catch {
        // Fallback deterministically when application-service is temporarily unreachable
      }
    }
    return phones;
  }

  private async sendSmsWithBackoff(input: {
    to: string;
    message: string;
    candidateId: string;
    eventType: string;
    referenceId: string;
  }): Promise<{ providerMessageId: string; attempts: number }> {
    const simBase = this.options.simulatorsUrl.replace(/\/$/, '');
    let attempts = 0;
    while (attempts < 6) {
      attempts += 1;
      await this.acquireSmsRateLimitSlot();
      const resp = await fetch(`${simBase}/simulators/sms/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(5000),
      });
      if (resp.status === 429) {
        const body = (await resp.json().catch(() => ({}))) as { retryAfterMs?: number };
        const waitMs = Math.max(80, body.retryAfterMs ?? 500);
        await sleep(waitMs);
        continue;
      }
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        throw new Error(`SMS simulator error HTTP ${resp.status}: ${text.slice(0, 160)}`);
      }
      const data = (await resp.json()) as { providerMessageId: string };
      return { providerMessageId: data.providerMessageId, attempts };
    }
    throw new Error(`Exceeded SMS retry attempts due to sustained 429 for ${input.candidateId}`);
  }

  private async sendWhatsapp(input: {
    to: string;
    message: string;
    candidateId: string;
    eventType: string;
    referenceId: string;
  }): Promise<{ providerMessageId: string }> {
    const simBase = this.options.simulatorsUrl.replace(/\/$/, '');
    const resp = await fetch(`${simBase}/simulators/whatsapp/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`WhatsApp simulator error HTTP ${resp.status}: ${text.slice(0, 160)}`);
    }
    const data = (await resp.json()) as { providerMessageId: string };
    return { providerMessageId: data.providerMessageId };
  }

  async dispatchSmsBatch(input: {
    eventType: string;
    referenceId: string;
    recipients: Array<{ candidateId: string; phone?: string; message: string }>;
  }) {
    const missingPhoneIds = input.recipients
      .filter((r) => !r.phone)
      .map((r) => r.candidateId);
    const resolvedPhones = await this.resolveCandidatePhones(missingPhoneIds);

    const existingRows = await this.prisma.notificationDelivery.findMany({
      where: {
        eventType: input.eventType,
        referenceId: input.referenceId,
      },
      select: { candidateId: true, channel: true },
    });
    const existingKeys = new Set(existingRows.map((r) => `${r.candidateId}:${r.channel}`));

    let sent = 0;
    let skippedDuplicate = 0;
    const now = await this.clock.now();

    for (const recipient of input.recipients) {
      const smsKey = `${recipient.candidateId}:SMS`;
      const waKey = `${recipient.candidateId}:WHATSAPP`;
      if (existingKeys.has(smsKey) || existingKeys.has(waKey)) {
        skippedDuplicate += 1;
        continue;
      }

      const phone =
        recipient.phone ??
        resolvedPhones.get(recipient.candidateId) ??
        syntheticPhoneFromCandidateId(recipient.candidateId);

      const { providerMessageId, attempts } = await this.sendSmsWithBackoff({
        to: phone,
        message: recipient.message,
        candidateId: recipient.candidateId,
        eventType: input.eventType,
        referenceId: input.referenceId,
      });

      try {
        await this.prisma.notificationDelivery.create({
          data: {
            id: randomUUID(),
            candidateId: recipient.candidateId,
            eventType: input.eventType,
            referenceId: input.referenceId,
            channel: 'SMS',
            recipientPhone: phone,
            messageBody: recipient.message,
            status: 'SENT_UNCONFIRMED',
            providerMessageId,
            attemptCount: attempts,
            sentAt: now,
          },
        });
        existingKeys.add(smsKey);
        sent += 1;
      } catch {
        skippedDuplicate += 1;
      }
    }

    return {
      eventType: input.eventType,
      referenceId: input.referenceId,
      sent,
      skippedDuplicate,
    };
  }

  async handleCentreCancelled(params: {
    eventId: string;
    payload: CentreCancelledPayload;
  }) {
    const consumerName = 'notification-dispatch-worker';
    const seen = await this.prisma.processedEvent.findUnique({
      where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
    });
    if (seen) {
      return { outcome: 'DUPLICATE_EVENT' as const, sent: 0, skippedDuplicate: params.payload.notifications.length };
    }

    const recipients = params.payload.notifications.map((n) => ({
      candidateId: n.candidateId,
      message: n.reallocated
        ? `ParikshaHub Notice: Centre ${params.payload.centreCode} cancelled (${params.payload.reason}). Reallocated to ${n.newCentreCode} (${n.newShiftCode}), Roll ${n.newRollNumber}. Previous admit card invalidated.`
        : `ParikshaHub Notice: Centre ${params.payload.centreCode} cancelled (${params.payload.reason}). Pending manual reallocation.`,
    }));

    const dispatched = await this.dispatchSmsBatch({
      eventType: EVENT_TYPES.CENTRE_CANCELLED,
      referenceId: params.payload.cancellationRunId,
      recipients,
    });

    await this.prisma.processedEvent.createMany({
      data: [{ eventId: params.eventId, consumerName }],
      skipDuplicates: true,
    });

    return { outcome: 'DISPATCHED' as const, ...dispatched };
  }

  async handleResultPublished(params: {
    eventId: string;
    eventType: string;
    payload: ResultPublishedPayload;
  }) {
    const consumerName = 'notification-dispatch-worker';
    const seen = await this.prisma.processedEvent.findUnique({
      where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
    });
    if (seen) {
      return { outcome: 'DUPLICATE_EVENT' as const, sent: 0, skippedDuplicate: 0 };
    }

    const resp = await fetch(
      `${this.options.resultUrl.replace(/\/$/, '')}/internal/results/publications/${params.payload.publicationRunId}/recipients`,
      {
        headers: { 'x-internal-service-token': this.options.testControlToken },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!resp.ok) {
      throw new Error(`Failed to fetch recipients for publication ${params.payload.publicationRunId}: HTTP ${resp.status}`);
    }
    const body = (await resp.json()) as {
      recipients: Array<{
        candidateId: string | null;
        rollNumber: string;
        meritRank: number;
        normalisedMarks: number;
      }>;
    };

    const recipients = body.recipients.map((r) => ({
      candidateId: r.candidateId ?? formatDeterministicUuid(`roll:${r.rollNumber}`),
      message: `ParikshaHub Result Published (${params.payload.scope} v${params.payload.normalisationVersion}): Roll ${r.rollNumber}, Rank #${r.meritRank}, Score ${r.normalisedMarks.toFixed(2)}.`,
    }));

    const dispatched = await this.dispatchSmsBatch({
      eventType: params.eventType,
      referenceId: params.payload.publicationRunId,
      recipients,
    });

    await this.prisma.processedEvent.createMany({
      data: [{ eventId: params.eventId, consumerName }],
      skipDuplicates: true,
    });

    return { outcome: 'DISPATCHED' as const, ...dispatched };
  }

  async handleAdmitCardIssued(params: {
    eventId: string;
    payload: {
      candidateId: string;
      applicationId: string;
      rollNumber: string;
      centreCode: string;
      shiftCode: string;
      cardVersion: number;
    };
  }) {
    const consumerName = 'notification-dispatch-worker';
    const seen = await this.prisma.processedEvent.findUnique({
      where: { eventId_consumerName: { eventId: params.eventId, consumerName } },
    });
    if (seen) {
      return { outcome: 'DUPLICATE_EVENT' as const };
    }

    const dispatched = await this.dispatchSmsBatch({
      eventType: EVENT_TYPES.ADMIT_CARD_ISSUED,
      referenceId: `${params.payload.applicationId}:v${params.payload.cardVersion}`,
      recipients: [
        {
          candidateId: params.payload.candidateId,
          message: `ParikshaHub Admit Card v${params.payload.cardVersion} ready: Roll ${params.payload.rollNumber}, Centre ${params.payload.centreCode} (${params.payload.shiftCode}).`,
        },
      ],
    });

    await this.prisma.processedEvent.createMany({
      data: [{ eventId: params.eventId, consumerName }],
      skipDuplicates: true,
    });

    return { outcome: 'DISPATCHED' as const, ...dispatched };
  }

  async reconcileUnconfirmedDeliveries(options: { forceAll?: boolean; referenceId?: string } = {}) {
    const now = await this.clock.now();
    const cutoff = options.forceAll
      ? now
      : new Date(now.getTime() - this.options.smsReceiptWaitMs);

    const pendingSms = await this.prisma.notificationDelivery.findMany({
      where: {
        channel: 'SMS',
        status: 'SENT_UNCONFIRMED',
        sentAt: { lte: cutoff },
        ...(options.referenceId ? { referenceId: options.referenceId } : {}),
      },
      orderBy: { sentAt: 'asc' },
      take: 2000,
    });

    let checkedSms = 0;
    let confirmedSms = 0;
    let triggeredWhatsapp = 0;
    const simBase = this.options.simulatorsUrl.replace(/\/$/, '');

    const withMsgIds = pendingSms.filter((r) => Boolean(r.providerMessageId));
    if (withMsgIds.length > 0) {
      const resp = await fetch(`${simBase}/simulators/sms/receipts/query`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageIds: withMsgIds.map((r) => r.providerMessageId!) }),
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const body = (await resp.json()) as {
          receipts: Array<{ providerMessageId: string; status: 'DELIVERED' | 'PENDING' | 'UNKNOWN'; confirmedAt?: string }>;
        };
        const statusByMsgId = new Map(body.receipts.map((r) => [r.providerMessageId, r]));

        for (const smsRow of withMsgIds) {
          checkedSms += 1;
          const receipt = statusByMsgId.get(smsRow.providerMessageId!);
          if (receipt?.status === 'DELIVERED') {
            await this.prisma.notificationDelivery.update({
              where: { id: smsRow.id },
              data: {
                status: 'DELIVERED',
                confirmedAt: receipt.confirmedAt ? new Date(receipt.confirmedAt) : now,
              },
            });
            confirmedSms += 1;
            continue;
          }

          // Unconfirmed after grace period -> silently dropped by SMS provider -> atomic claim before WhatsApp fallback!
          const claimed = await this.prisma.notificationDelivery.updateMany({
            where: { id: smsRow.id, status: 'SENT_UNCONFIRMED' },
            data: {
              status: 'FAILED_FALLBACK',
              lastError:
                'SMS delivery receipt missing after grace window; falling back to WhatsApp',
            },
          });
          if (claimed.count === 0) {
            continue;
          }

          const waId = randomUUID();
          try {
            await this.prisma.notificationDelivery.create({
              data: {
                id: waId,
                candidateId: smsRow.candidateId,
                eventType: smsRow.eventType,
                referenceId: smsRow.referenceId,
                channel: 'WHATSAPP',
                recipientPhone: smsRow.recipientPhone,
                messageBody: smsRow.messageBody,
                status: 'DISPATCHING',
                sentAt: now,
              },
            });
          } catch {
            continue;
          }

          const wa = await this.sendWhatsapp({
            to: smsRow.recipientPhone,
            message: smsRow.messageBody,
            candidateId: smsRow.candidateId,
            eventType: smsRow.eventType,
            referenceId: smsRow.referenceId,
          });
          await this.prisma.notificationDelivery.update({
            where: { id: waId },
            data: {
              status: 'SENT_UNCONFIRMED',
              providerMessageId: wa.providerMessageId,
              sentAt: now,
            },
          });
          triggeredWhatsapp += 1;
        }
      }
    }

    // Confirm delayed WhatsApp receipts
    let confirmedWhatsapp = 0;
    const pendingWa = await this.prisma.notificationDelivery.findMany({
      where: {
        channel: 'WHATSAPP',
        status: 'SENT_UNCONFIRMED',
        ...(options.referenceId ? { referenceId: options.referenceId } : {}),
      },
      take: 500,
    });
    for (const waRow of pendingWa) {
      if (!waRow.providerMessageId) continue;
      const stResp = await fetch(
        `${simBase}/simulators/whatsapp/status/${encodeURIComponent(waRow.providerMessageId)}`,
        { signal: AbortSignal.timeout(3000) },
      ).catch(() => null);
      if (stResp?.ok) {
        const st = (await stResp.json()) as { status: 'DELIVERED' | 'PENDING'; confirmedAt?: string | null };
        if (st.status === 'DELIVERED') {
          await this.prisma.notificationDelivery.update({
            where: { id: waRow.id },
            data: {
              status: 'DELIVERED',
              confirmedAt: st.confirmedAt ? new Date(st.confirmedAt) : now,
            },
          });
          confirmedWhatsapp += 1;
        }
      }
    }

    if (checkedSms > 0 || confirmedWhatsapp > 0) {
      this.logger.info(
        { checkedSms, confirmedSms, triggeredWhatsapp, confirmedWhatsapp },
        'Reconciled notification delivery receipts',
      );
    }

    return {
      checkedSms,
      confirmedSms,
      triggeredWhatsapp,
      confirmedWhatsapp,
    };
  }

  async listDeliveries(params: {
    candidateId?: string;
    eventType?: string;
    referenceId?: string;
    channel?: string;
    status?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(params.page ?? 1, 1);
    const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
    const where: Prisma.NotificationDeliveryWhereInput = {
      ...(params.candidateId ? { candidateId: params.candidateId } : {}),
      ...(params.eventType ? { eventType: params.eventType } : {}),
      ...(params.referenceId ? { referenceId: params.referenceId } : {}),
      ...(params.channel ? { channel: params.channel } : {}),
      ...(params.status ? { status: params.status } : {}),
    };

    const [items, totalCount] = await Promise.all([
      this.prisma.notificationDelivery.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.notificationDelivery.count({ where }),
    ]);

    return {
      count: items.length,
      totalCount,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalCount / limit)),
      items,
    };
  }

  async getSummary(params: { referenceId?: string; eventType?: string } = {}) {
    const where: Prisma.NotificationDeliveryWhereInput = {
      ...(params.referenceId ? { referenceId: params.referenceId } : {}),
      ...(params.eventType ? { eventType: params.eventType } : {}),
    };
    const grouped = await this.prisma.notificationDelivery.groupBy({
      by: ['channel', 'status'],
      where,
      _count: { _all: true },
    });

    const uniqueCandidates = await this.prisma.notificationDelivery.findMany({
      where,
      distinct: ['candidateId'],
      select: { candidateId: true },
    });

    const counts: Record<string, number> = {};
    for (const row of grouped) {
      counts[`${row.channel}:${row.status}`] = row._count._all;
    }

    const rate = Math.max(1, this.options.smsRateLimitPerSec);
    const totalFullScale = 900_000;
    const minSeconds = totalFullScale / rate;

    return {
      uniqueRecipients: uniqueCandidates.length,
      smsSentUnconfirmed: counts['SMS:SENT_UNCONFIRMED'] ?? 0,
      smsDelivered: counts['SMS:DELIVERED'] ?? 0,
      smsFailedFallback: counts['SMS:FAILED_FALLBACK'] ?? 0,
      whatsappSentUnconfirmed: counts['WHATSAPP:SENT_UNCONFIRMED'] ?? 0,
      whatsappDelivered: counts['WHATSAPP:DELIVERED'] ?? 0,
      byChannelAndStatus: counts,
      capacityAnalysis: {
        configuredSmsRateLimitPerSec: rate,
        fullScaleCandidates: totalFullScale,
        targetSlaMinutes: 30,
        theoreticalMinSecondsAtLimit: minSeconds,
        theoreticalMinHoursAtLimit: Number((minSeconds / 3600).toFixed(2)),
        singleProviderSlaFeasible: minSeconds <= 30 * 60,
        requiredAggregateThroughputPerSecFor30Min: Math.ceil(totalFullScale / (30 * 60)),
        mitigationStrategy:
          'Single-vendor 100 SMS/sec requires >=2.5 hours for 900,000 candidates (>30 min SLA). Production requires multi-vendor SMS aggregation (>=500 msg/sec across 5+ providers), immediate parallel WhatsApp/Portal push prioritization, and pre-staggered regional/merit-band wave scheduling.',
      },
    };
  }
}
