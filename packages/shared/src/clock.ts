import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type Redis from 'ioredis';

export const VIRTUAL_CLOCK_REDIS_KEY = 'parikshahub:system:virtual_clock_iso';

export interface Clock {
  now(): Promise<Date>;
  nowSync(): Date;
  mode(): 'system' | 'virtual';
}

export interface TestControlConfig {
  enableTestControls: boolean;
  testControlToken?: string;
}

export class InjectableClock implements Clock {
  private cachedVirtualTime: Date | null = null;

  constructor(
    private readonly clockMode: 'system' | 'virtual',
    private readonly redis?: Redis,
  ) {}

  mode(): 'system' | 'virtual' {
    return this.clockMode;
  }

  nowSync(): Date {
    if (this.clockMode === 'virtual' && this.cachedVirtualTime) {
      return new Date(this.cachedVirtualTime.getTime());
    }
    return new Date();
  }

  async now(): Promise<Date> {
    if (this.clockMode !== 'virtual' || !this.redis) {
      return new Date();
    }

    const raw = await this.redis.get(VIRTUAL_CLOCK_REDIS_KEY);
    if (!raw) {
      return new Date();
    }

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      return new Date();
    }
    this.cachedVirtualTime = parsed;
    return parsed;
  }

  async setVirtualTime(date: Date): Promise<Date> {
    if (this.clockMode !== 'virtual') {
      throw new Error('Cannot set virtual time when CLOCK_MODE is system');
    }
    this.cachedVirtualTime = new Date(date.getTime());
    if (this.redis) {
      await this.redis.set(VIRTUAL_CLOCK_REDIS_KEY, this.cachedVirtualTime.toISOString());
    }
    return this.cachedVirtualTime;
  }

  async resetVirtualTime(): Promise<void> {
    this.cachedVirtualTime = null;
    if (this.redis) {
      await this.redis.del(VIRTUAL_CLOCK_REDIS_KEY);
    }
  }
}

export function isAuthorizedTestControl(
  providedToken: string | undefined,
  config: TestControlConfig,
): { allowed: boolean; status: number; reason: string } {
  if (!config.enableTestControls) {
    return {
      allowed: false,
      status: 403,
      reason: 'Test controls are disabled in this environment',
    };
  }

  if (!config.testControlToken || config.testControlToken.length < 8) {
    return {
      allowed: false,
      status: 500,
      reason: 'Test control token is not configured safely',
    };
  }

  if (!providedToken) {
    return {
      allowed: false,
      status: 401,
      reason: 'Missing X-Test-Control-Token header',
    };
  }

  const expectedBuf = Buffer.from(config.testControlToken, 'utf8');
  const providedBuf = Buffer.from(providedToken, 'utf8');
  if (
    expectedBuf.length !== providedBuf.length ||
    !timingSafeEqual(expectedBuf, providedBuf)
  ) {
    return {
      allowed: false,
      status: 401,
      reason: 'Invalid X-Test-Control-Token header',
    };
  }

  return { allowed: true, status: 200, reason: 'ok' };
}

export function requireTestControlAuth(config: TestControlConfig) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = req.header('x-test-control-token');
    const result = isAuthorizedTestControl(token, config);
    if (!result.allowed) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    next();
  };
}
