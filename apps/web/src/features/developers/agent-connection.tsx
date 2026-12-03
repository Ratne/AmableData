import { Button } from '@amable/ui/ui/button';
import { Card, CardContent } from '@amable/ui/ui/card';
import { useEffect, useRef, useState } from 'react';
import { CopyButton } from '../../components/feature-kit';
import { useI18n } from '../../i18n';
import { agentConfig, agentErrorKey, testAgentConnection } from './agent-keys';

export function AgentConfiguration({ address, secret }: { address: string; secret?: string }) {
  const { t } = useI18n();
  const placeholder = agentConfig(address, t('dev.agents.configuration.placeholder'));
  const config = secret === undefined ? placeholder : agentConfig(address, secret);
  return (
    <Card>
      <CardContent className="grid min-w-0 gap-4">
        <section className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('dev.agents.configuration.json')}</h2>
            <CopyButton text={config.json} label={t('dev.agents.configuration.copyJSON')} />
          </div>
          <pre className="overflow-x-auto rounded-lg border border-border p-3 text-xs">
            {placeholder.json}
          </pre>
        </section>
        <section className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('dev.agents.configuration.cli')}</h2>
            <CopyButton text={config.cli} label={t('dev.agents.configuration.copyCLI')} />
          </div>
          <pre className="overflow-x-auto rounded-lg border border-border p-3 text-xs">
            {placeholder.cli}
          </pre>
        </section>
      </CardContent>
    </Card>
  );
}

export function AgentConnectionTest({ address, secret }: { address: string; secret: string }) {
  const { t } = useI18n();
  const [result, setResult] = useState<number | ReturnType<typeof agentErrorKey> | null>(null);
  const [pending, setPending] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function connect() {
    if (active.current !== null) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setResult(null);
    try {
      setResult(await testAgentConnection(address, secret, controller.signal));
    } catch (error) {
      if (!controller.signal.aborted) setResult(agentErrorKey(error));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={() => void connect()} disabled={pending}>
          {t(pending ? 'common.loading' : 'dev.agents.configuration.test')}
        </Button>
        <p role="status" className="text-sm">
          {typeof result === 'number'
            ? t('dev.agents.configuration.connected', { count: result })
            : result && t(result)}
        </p>
      </CardContent>
    </Card>
  );
}
