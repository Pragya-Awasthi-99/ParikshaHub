import { fetchWithRetry } from '@parikshahub/shared';

export interface GatewayChargeInput {
  merchantTxnRef: string;
  applicationId: string;
  amountInr: number;
  callbackUrl: string;
}

export type GatewayChargeOutcome =
  | {
      kind: 'OK';
      gatewayTxnId: string;
      status: 'CAPTURED' | 'FAILED';
    }
  | {
      kind: 'TIMEOUT';
      reason: string;
    };

export interface GatewayStatusResult {
  found: boolean;
  gatewayTxnId?: string;
  status: 'CAPTURED' | 'FAILED' | 'PENDING' | 'NOT_FOUND';
}

export interface GatewayRefundInput {
  objectionId: string;
  merchantRefundRef: string;
  candidateId?: string;
  amountInr: number;
}

export interface GatewayRefundOutcome {
  gatewayRefundId: string;
  status: 'REFUNDED';
  refundedAt: string;
  idempotentReplay: boolean;
}

export interface PaymentGatewayClient {
  charge(input: GatewayChargeInput): Promise<GatewayChargeOutcome>;
  queryStatus(merchantTxnRef: string): Promise<GatewayStatusResult>;
  refund(input: GatewayRefundInput): Promise<GatewayRefundOutcome>;
}

export class HttpPaymentGatewayClient implements PaymentGatewayClient {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  async charge(input: GatewayChargeInput): Promise<GatewayChargeOutcome> {
    try {
      const response = await fetch(`${this.baseUrl}/simulators/payment/charge`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (response.status === 504 || response.status === 408) {
        return { kind: 'TIMEOUT', reason: `HTTP_${response.status}` };
      }

      if (!response.ok) {
        return { kind: 'TIMEOUT', reason: `HTTP_${response.status}` };
      }

      const body = (await response.json()) as {
        gatewayTxnId: string;
        status: 'CAPTURED' | 'FAILED';
      };

      return {
        kind: 'OK',
        gatewayTxnId: body.gatewayTxnId,
        status: body.status,
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return { kind: 'TIMEOUT', reason };
    }
  }

  async queryStatus(merchantTxnRef: string): Promise<GatewayStatusResult> {
    const response = await fetchWithRetry(
      `${this.baseUrl}/simulators/payment/status/${encodeURIComponent(merchantTxnRef)}`,
      { signal: AbortSignal.timeout(this.timeoutMs) },
    );

    if (response.status === 404) {
      return { found: false, status: 'NOT_FOUND' };
    }

    if (!response.ok) {
      throw new Error(`Gateway status query failed with HTTP ${response.status}`);
    }

    const body = (await response.json()) as {
      gatewayTxnId?: string;
      status: 'CAPTURED' | 'FAILED' | 'PENDING' | 'NOT_FOUND';
    };

    return {
      found: body.status !== 'NOT_FOUND',
      gatewayTxnId: body.gatewayTxnId,
      status: body.status,
    };
  }

  async refund(input: GatewayRefundInput): Promise<GatewayRefundOutcome> {
    const response = await fetch(`${this.baseUrl}/simulators/payment/refund`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Gateway refund failed with HTTP ${response.status}: ${text.slice(0, 200)}`);
    }

    const body = (await response.json()) as {
      gatewayRefundId: string;
      status: 'REFUNDED';
      refundedAt: string;
      idempotentReplay?: boolean;
    };

    return {
      gatewayRefundId: body.gatewayRefundId,
      status: body.status,
      refundedAt: body.refundedAt,
      idempotentReplay: Boolean(body.idempotentReplay),
    };
  }
}
