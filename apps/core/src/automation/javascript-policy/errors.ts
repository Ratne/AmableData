/** A held execution keeps its position until capacity returns or an administrator resolves the cause. */
export class AutomationPolicyHold extends Error {
  constructor(readonly reason: 'policy' | 'reconciliation' | 'capacity') {
    super(`automation_${reason}_hold`);
  }
}
