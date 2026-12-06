import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, apiJson } from '../lib/api';

export type PortalRole = 'CANDIDATE' | 'CONTROLLER' | 'SCANNING_OPERATOR' | 'EVALUATOR';

export interface AuthUser {
  id: string;
  email: string;
  role: PortalRole;
  fullName: string;
  candidateId?: string;
}

export interface PaymentIntentSummary {
  id: string;
  idempotencyKey: string;
  merchantTxnRef: string;
  amountInr: number;
  status: string;
  gatewayTxnId: string | null;
  reconciliationNote: string | null;
  lastError: string | null;
  capturedAt: string | null;
}

export interface CandidateApplicationSummary {
  id: string;
  applicationNumber: string;
  candidateId: string;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  feeWaiverEligible: boolean;
  feeAmountInr: number;
  status: string;
  paymentMode: string | null;
  submittedAt: string;
  confirmedAt: string | null;
  paymentIntents?: PaymentIntentSummary[];
}

export interface CandidateProfile {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  dob: string;
  category: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
  isPwd?: boolean;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  photoKey: string | null;
  application?: CandidateApplicationSummary | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  candidate: CandidateProfile | null;
  loading: boolean;
  refreshMe: () => Promise<void>;
  login: (email: string, password: string) => Promise<AuthUser>;
  registerCandidate: (input: {
    email: string;
    phone: string;
    fullName: string;
    dob: string;
    category: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
    isPwd: boolean;
    requiresGroundFloor: boolean;
    requiresScribe: boolean;
    password: string;
  }) => Promise<AuthUser>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiJson<{ user: AuthUser; candidate: CandidateProfile | null }>(
        '/api/v1/auth/me',
      );
      setUser(data.user);
      setCandidate(data.candidate);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        setCandidate(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const login = useCallback(async (email: string, password: string) => {
    const data = await apiJson<{ user: AuthUser; candidate: CandidateProfile | null }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      },
    );
    setUser(data.user);
    setCandidate(data.candidate ?? null);
    return data.user;
  }, []);

  const registerCandidate = useCallback(
    async (input: {
      email: string;
      phone: string;
      fullName: string;
      dob: string;
      category: 'GENERAL' | 'OBC' | 'EWS' | 'SC' | 'ST' | 'PWD';
      requiresGroundFloor: boolean;
      requiresScribe: boolean;
      password: string;
    }) => {
      const data = await apiJson<{ user: AuthUser; candidate: CandidateProfile }>(
        '/api/v1/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
      setUser(data.user);
      setCandidate(data.candidate);
      return data.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    await apiJson('/api/v1/auth/logout', { method: 'POST' });
    setUser(null);
    setCandidate(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{ user, candidate, loading, refreshMe, login, registerCandidate, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
