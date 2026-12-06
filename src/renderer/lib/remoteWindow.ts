/** Nome da outra máquina quando esta janela a controla pela rede (Fase 10); null na janela local. */
export const REMOTE_MACHINE: string | null = new URLSearchParams(window.location.search).get('remote');
