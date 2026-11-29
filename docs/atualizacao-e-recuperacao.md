# Atualização e recuperação do aplicativo

O aplicativo verifica o canal **Estável** ou **Beta** escolhido na barra superior. Uma atualização opcional pode ser adiada. Quando a versão instalada fica abaixo da versão mínima compatível, a atualização é obrigatória e o uso normal permanece bloqueado até a instalação segura.

O pacote é baixado e validado pelo atualizador assinado do Tauri. Assinatura inválida, plataforma incompatível, download incompleto ou erro de instalação não substituem a versão instalada. A instalação ocorre no lugar e reinicia o aplicativo; não é necessário desinstalar.

## Recuperação

1. Confirme a conexão com a internet e use **Tentar novamente**.
2. Reinicie o aplicativo e repita o download.
3. Se o erro persistir, instale por cima da versão atual o instalador assinado mais recente do mesmo canal. Os dados permanecem no Supabase.
4. Não remova nem reverta migrações do banco para recuperar um cliente. Correções de banco seguem `expand/migrate/contract` e a recuperação normal é por uma versão corretiva adiante.

Uma versão anterior do cliente só pode ser reinstalada quando estiver dentro da versão mínima publicada e for compatível com o esquema expandido atual. As chaves de assinatura e os artefatos de produção são fornecidos exclusivamente pelo ambiente protegido de publicação; este repositório não contém segredos.
