import type { AuthContext } from '../middleware/context';

const RESTRICTED_CLASSES = ['publish', 'outbound', 'irreversible', 'money', 'admin'] as const;
type RestrictedClass = (typeof RESTRICTED_CLASSES)[number];
type RiskMode = 'deny' | 'allow' | 'confirm';
export type AgentPolicy = Readonly<Partial<Record<RestrictedClass, RiskMode>>> | null;

/** Null is the ordinary key policy. An empty agent policy denies all restricted classes. */
export function agentPolicy(auth: AuthContext | undefined): AgentPolicy {
  if (auth?.apiKey?.kind !== 'agent') return null;
  try {
    const raw: unknown = JSON.parse(auth.apiKey.policy ?? '{}');
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {};
    for (const [key, value] of Object.entries(raw)) {
      if (!RESTRICTED_CLASSES.some((candidate) => candidate === key)) return {};
      if (value !== 'deny' && value !== 'allow' && value !== 'confirm') return {};
    }
    return raw as AgentPolicy;
  } catch {
    return {};
  }
}
