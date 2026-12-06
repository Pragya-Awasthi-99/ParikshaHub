import type { PortalRole } from '../auth/AuthContext';

export function defaultHomeForRole(role: PortalRole): string {
  switch (role) {
    case 'CONTROLLER':
      return '/controller';
    case 'SCANNING_OPERATOR':
      return '/scanning-hub';
    case 'EVALUATOR':
      return '/evaluation';
    case 'CANDIDATE':
    default:
      return '/candidate';
  }
}

export function roleDisplayName(role: PortalRole): string {
  switch (role) {
    case 'CONTROLLER':
      return 'Examination Controller';
    case 'SCANNING_OPERATOR':
      return 'Scanning Operator';
    case 'EVALUATOR':
      return 'Evaluator';
    case 'CANDIDATE':
    default:
      return 'Candidate';
  }
}
