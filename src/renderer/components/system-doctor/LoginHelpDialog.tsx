import type { AgentId } from '@shared/agents';
import type { CheckId, DocId } from '@shared/doctor';
import { useAgentStore } from '../../stores/agentStore';
import { useAppStore } from '../../stores/appStore';
import { useDoctorStore } from '../../stores/doctorStore';
import { Button, Modal } from '../ui/Modal';

const INFO: Record<AgentId, { name: string; command: string; docId: DocId; check: CheckId; note?: string }> = {
  claude: { name: 'Claude Code', command: 'claude auth login', docId: 'claude-auth', check: 'claude-auth' },
  codex: { name: 'Codex', command: 'codex login', docId: 'codex-auth', check: 'codex-auth' },
  antigravity: {
    name: 'Google Antigravity', command: 'agy login', docId: 'antigravity-auth', check: 'antigravity-auth',
    note: 'Entre com a conta Google do seu plano (ex.: Google AI Pro). Sem navegador disponível, a CLI aceita "agy login --no-browser" e mostra um link para colar o código. Se o login falhar com "secret keyring is locked", desbloqueie o chaveiro do sistema (Acesso às Chaves no macOS).',
  },
};

export function LoginHelpDialog({ agent, onClose }: { agent: AgentId | null; onClose: () => void }) {
  const run = useDoctorStore((s) => s.run);
  const openDocs = useDoctorStore((s) => s.openDocs);
  const i = agent ? INFO[agent] : null;
  const inMainLayout = useAppStore((s) => s.settings.onboardingCompleted);
  const startAgent = useAgentStore((s) => s.start);
  return (
    <Modal
      title={i ? `Login no ${i.name}` : ''}
      open={agent !== null}
      onClose={onClose}
      testId="login-dialog"
      footer={<>
        {i && <Button variant="ghost" onClick={() => void openDocs(i.docId)}>Documentação oficial</Button>}
        {i && <Button onClick={() => { void run([i.check]); onClose(); }}>Já fiz login — revalidar</Button>}
        {i && agent && inMainLayout && <Button variant="primary" onClick={() => { void startAgent(agent, 'login'); onClose(); }} data-testid="login-in-app">Fazer login no terminal do DevFusion</Button>}
      </>}
    >
      {i && (
        <div className="flex flex-col gap-3">
          <p>O login é feito pelo fluxo oficial da própria CLI, com a sua assinatura. O DevFusion não vê nem guarda senhas ou tokens.</p>
          <p>{inMainLayout ? 'Use o botão abaixo para rodar o comando oficial no terminal integrado, ou rode no seu terminal:' : 'Rode no terminal (ou conclua esta etapa e use “Fazer login” no painel do agente):'}</p>
          <pre className="rounded bg-bg px-2 py-1 font-mono">{i.command}</pre>
          {i.note && <p className="text-muted" data-testid="login-dialog-note">{i.note}</p>}
          <p className="text-muted">O navegador abrirá a página oficial de login. Quando o comando terminar no terminal integrado, a conta é revalidada automaticamente.</p>
        </div>
      )}
    </Modal>
  );
}
