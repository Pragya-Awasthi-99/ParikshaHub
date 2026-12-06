import {
  type AuthClaims,
  type AuthRole,
  hashPassword,
  type Logger,
  signAuthToken,
  verifyPassword,
} from '@parikshahub/shared';
import type { PrismaClient } from '../node_modules/.prisma-client';
import { DomainError } from './payment-service';

export interface RegisterAuthInput {
  email: string;
  phone: string;
  fullName: string;
  dob: string;
  category: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
  isPwd?: boolean;
  requiresGroundFloor?: boolean;
  requiresScribe?: boolean;
  password: string;
}

const SYNTHETIC_STAFF_SEED: Array<{
  email: string;
  fullName: string;
  role: Exclude<AuthRole, 'CANDIDATE'>;
  password: string;
}> = [
  {
    email: 'controller@parikshahub.test',
    fullName: 'Dr. Rajeshwar Rao (Examination Controller)',
    role: 'CONTROLLER',
    password: 'Controller@2026',
  },
  {
    email: 'scanner@parikshahub.test',
    fullName: 'Neha Kulkarni (District Scanning Hub Lead)',
    role: 'SCANNING_OPERATOR',
    password: 'Scanner@2026',
  },
  {
    email: 'evaluator@parikshahub.test',
    fullName: 'Prof. S. Subramanian (Chief Evaluator)',
    role: 'EVALUATOR',
    password: 'Evaluator@2026',
  },
];

export const DEMO_ACCOUNTS_METADATA = [
  {
    role: 'CANDIDATE',
    label: 'Candidate Demo Account (Synthetic)',
    email: 'demo.candidate@parikshahub.test',
    secretHint: 'Candidate@2026',
  },
  {
    role: 'CONTROLLER',
    label: 'Examination Controller (Synthetic)',
    email: 'controller@parikshahub.test',
    secretHint: 'Controller@2026',
  },
  {
    role: 'SCANNING_OPERATOR',
    label: 'Scanning Hub Operator (Synthetic)',
    email: 'scanner@parikshahub.test',
    secretHint: 'Scanner@2026',
  },
  {
    role: 'EVALUATOR',
    label: 'Evaluation Officer (Synthetic)',
    email: 'evaluator@parikshahub.test',
    secretHint: 'Evaluator@2026',
  },
] as const;

export function sanitizeCandidate<T extends { passwordHash?: string | null }>(
  candidate: T,
): Omit<T, 'passwordHash'> {
  const { passwordHash: _ignored, ...rest } = candidate;
  return rest;
}

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly logger: Logger,
    private readonly jwtSecret: string,
  ) {}

  async ensureSyntheticDemoAccounts() {
    for (const staff of SYNTHETIC_STAFF_SEED) {
      await this.prisma.staffAccount.upsert({
        where: { email: staff.email },
        update: {},
        create: {
          email: staff.email,
          fullName: staff.fullName,
          role: staff.role,
          passwordHash: hashPassword(staff.password),
        },
      });
    }

    await this.prisma.candidate.upsert({
      where: { email: 'demo.candidate@parikshahub.test' },
      update: {},
      create: {
        email: 'demo.candidate@parikshahub.test',
        phone: '9800000100',
        fullName: 'Ananya Sharma (Demo)',
        dob: new Date('1998-06-15'),
        category: 'GENERAL',
        requiresGroundFloor: false,
        requiresScribe: false,
        passwordHash: hashPassword('Candidate@2026'),
      },
    });

    this.logger.info('Synthetic demo staff and candidate accounts ensured');
  }

  async registerCandidate(input: RegisterAuthInput) {
    const normalizedEmail = input.email.toLowerCase().trim();
    const existing = await this.prisma.candidate.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      throw new DomainError(409, 'Candidate with this email is already registered');
    }

    const effectiveIsPwd = Boolean(input.isPwd || input.category === 'PWD');
    if (input.requiresScribe && !effectiveIsPwd) {
      throw new DomainError(
        400,
        'Scribe accommodation requires Person with Benchmark Disability (PwD) eligibility',
      );
    }

    const candidate = await this.prisma.candidate.create({
      data: {
        email: normalizedEmail,
        phone: input.phone.trim(),
        fullName: input.fullName.trim(),
        dob: new Date(input.dob),
        category: input.category,
        isPwd: effectiveIsPwd,
        requiresGroundFloor: input.requiresGroundFloor ?? false,
        requiresScribe: input.requiresScribe ?? false,
        passwordHash: hashPassword(input.password),
      },
    });

    const user = {
      id: candidate.id,
      email: candidate.email,
      role: 'CANDIDATE' as const,
      fullName: candidate.fullName,
      candidateId: candidate.id,
    };

    const token = signAuthToken(
      {
        sub: candidate.id,
        email: candidate.email,
        role: 'CANDIDATE',
        fullName: candidate.fullName,
        candidateId: candidate.id,
      },
      this.jwtSecret,
    );

    return {
      token,
      user,
      candidate: sanitizeCandidate(candidate),
    };
  }

  async login(email: string, password: string) {
    const normalizedEmail = email.toLowerCase().trim();

    const staff = await this.prisma.staffAccount.findUnique({
      where: { email: normalizedEmail },
    });
    if (staff && verifyPassword(password, staff.passwordHash)) {
      const role = staff.role as AuthRole;
      const token = signAuthToken(
        {
          sub: staff.id,
          email: staff.email,
          role,
          fullName: staff.fullName,
        },
        this.jwtSecret,
      );
      return {
        token,
        user: {
          id: staff.id,
          email: staff.email,
          role,
          fullName: staff.fullName,
        },
      };
    }

    const candidate = await this.prisma.candidate.findUnique({
      where: { email: normalizedEmail },
      include: {
        application: {
          include: {
            paymentIntents: { orderBy: { createdAt: 'desc' }, take: 5 },
          },
        },
      },
    });

    if (!candidate || !candidate.passwordHash || !verifyPassword(password, candidate.passwordHash)) {
      throw new DomainError(401, 'Invalid email or password');
    }

    const token = signAuthToken(
      {
        sub: candidate.id,
        email: candidate.email,
        role: 'CANDIDATE',
        fullName: candidate.fullName,
        candidateId: candidate.id,
      },
      this.jwtSecret,
    );

    return {
      token,
      user: {
        id: candidate.id,
        email: candidate.email,
        role: 'CANDIDATE' as const,
        fullName: candidate.fullName,
        candidateId: candidate.id,
      },
      candidate: sanitizeCandidate(candidate),
    };
  }

  async getMe(claims: AuthClaims) {
    if (claims.role === 'CANDIDATE' && claims.candidateId) {
      const candidate = await this.prisma.candidate.findUnique({
        where: { id: claims.candidateId },
        include: {
          application: {
            include: {
              paymentIntents: { orderBy: { createdAt: 'desc' }, take: 5 },
            },
          },
        },
      });
      if (!candidate) {
        throw new DomainError(404, 'Candidate profile not found');
      }
      return {
        user: {
          id: claims.sub,
          email: candidate.email,
          role: 'CANDIDATE' as const,
          fullName: candidate.fullName,
          candidateId: candidate.id,
        },
        candidate: sanitizeCandidate(candidate),
      };
    }

    return {
      user: {
        id: claims.sub,
        email: claims.email,
        role: claims.role,
        fullName: claims.fullName,
      },
      candidate: null,
    };
  }
}
