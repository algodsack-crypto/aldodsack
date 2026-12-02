# Central de IA com conta ChatGPT — desenho

## Intenção

Adicionar ao Gerenciador E-commerce uma Central de IA capaz de consultar toda a operação e propor qualquer ação suportada pelo sistema. A IA usará a cota elegível da conta ChatGPT do usuário por meio do fluxo oficial **Sign in with ChatGPT**, sem API key do usuário e sem modelo local.

O acesso ficará em um botão **IA** no rodapé da barra lateral, imediatamente acima de **Sair**. A conexão da conta será administrada em **Configurações > Conta ChatGPT/Codex**.

## Decisões do usuário

- Não usar modelo local.
- Não usar cobrança separada por API key.
- Usar a cota da conta ChatGPT/Codex quando elegível.
- Fazer o login inicial nas Configurações.
- Suportar mais de um computador; cada instalação faz uma autorização inicial própria, mas usa a mesma conta e a mesma cota compartilhada.
- Permitir que a IA faça tudo o que o gerenciador já consegue fazer.
- Operação controlada: leituras são executadas diretamente; qualquer alteração real exige prévia e confirmação explícita.

## Restrições externas

- O aplicativo não pode herdar silenciosamente a sessão desta conversa.
- O usuário autoriza a conta no navegador pelo fluxo oficial OpenAI. O retorno é capturado automaticamente pelo aplicativo; URLs, códigos e tokens nunca são copiados para o chat.
- A autorização é por instalação. Tokens não serão sincronizados pelo Supabase e poderão precisar de nova autenticação se forem revogados, expirarem sem renovação ou a OpenAI exigir reconexão.
- Apenas modelos retornados pela descoberta oficial para a conta conectada serão exibidos.
- O recurso depende da elegibilidade atual do projeto e da conta para ChatGPT plan usage. Falhas de elegibilidade serão explicadas sem trocar silenciosamente para uma API paga.

## Abordagens consideradas

### 1. Sign in with ChatGPT por instalação — escolhida

Cada aplicativo Windows registra um host, abre o login oficial, armazena as credenciais no cofre do sistema e chama modelos elegíveis com a cota ChatGPT. Conversas e preferências não secretas são sincronizadas pelo Supabase.

Vantagens: sem API key, sem modelo local, funciona em vários PCs e segue o fluxo oficial. Limite: primeiro login em cada computador.

### 2. Codex local

Usaria um processo Codex instalado no computador. Foi rejeitada porque o usuário não quer depender de um agente local e deseja uma experiência consistente em vários PCs.

### 3. Agente central hospedado com uma única sessão

Permitiria um único login para todos os PCs, mas armazenamento remoto e uso comercial/privado da cota dependem de aprovação da OpenAI e infraestrutura adicional. Não será usado nesta entrega.

## Experiência de autenticação

Em **Configurações**, uma seção isolada mostrará:

- estado `Não conectado`, `Conectando`, `Conectado`, `Uso do plano não autorizado`, `Reconexão necessária` ou `Limite atingido`;
- botão oficial **Continuar com ChatGPT**;
- conta e workspace selecionados, sem expor tokens;
- indicação de que o uso do plano está habilitado;
- modelos disponíveis e modelo preferido;
- ações **Gerenciar uso**, **Reconectar**, **Trocar conta** e **Desconectar**.

O fluxo usará PKCE, nonce, state, validação do ID token e escopos concedidos. Access token, refresh token, verifier e client ID sensível à instalação ficam exclusivamente no backend Tauri e no cofre de credenciais do Windows. O frontend recebe apenas um resumo seguro da sessão.

## Central de IA

A rota `ai` terá:

- lista de conversas da organização;
- criação, renomeação, arquivamento e busca;
- seletor dos modelos realmente disponíveis;
- área de chat com streaming, cancelamento e retentativa;
- anexos e contexto operacional selecionável;
- atalhos para análise de estoque, pedidos, anúncios, preços, sincronização e relatórios;
- indicador da conta, modelo, estado da conexão e limite;
- painel de propostas de ação com diferenças, impacto e confirmação.

O botão **IA** estará acima de **Sair** e abaixo do aviso de atualização. Ele respeitará permissões e permanecerá acessível em janelas menores.

## Ferramentas da IA

A IA não receberá acesso SQL, service role, tokens de marketplaces ou comandos arbitrários do sistema. Ela chamará uma camada tipada de ferramentas do gerenciador.

Ferramentas de leitura poderão consultar, conforme a permissão do usuário:

- catálogo, kits e variações;
- estoque, depósitos, movimentações e alertas;
- pedidos, clientes, pagamentos, envios e devoluções;
- anúncios, vínculos, preços e conflitos;
- sincronizações, falhas, auditoria e relatórios.

Ferramentas de escrita poderão propor as operações já suportadas pelo sistema, incluindo criação e edição de produtos/anúncios, ajustes e transferências de estoque, preços, vínculos, reprocessamentos e ações de marketplace.

## Confirmação controlada

Toda escrita seguirá quatro estados:

1. **Proposta:** a IA produz uma operação estruturada, sem executá-la.
2. **Prévia:** o aplicativo resolve os registros atuais e mostra mudanças, quantidade de itens, canais afetados, riscos e efeitos externos.
3. **Confirmação:** o usuário confirma explicitamente. Operações em massa ou destrutivas exigem confirmação reforçada.
4. **Execução verificada:** o backend revalida permissão e versão dos dados, usa chave de idempotência, executa pelas funções confiáveis existentes e confirma o resultado por leitura.

Alterações nunca serão inferidas como autorizadas apenas porque apareceram em texto livre. Uma confirmação vale somente para a proposta exata e expira quando os dados de origem mudam.

## Permissões e auditoria

- A IA herda a organização ativa, o usuário autenticado e seu papel; ela nunca amplia permissões.
- Visualizador terá somente leitura. Operador, gerente e administrador terão as mesmas capacidades já definidas pelo RBAC.
- Cada proposta, confirmação, execução, resultado e erro terá ator, organização, modelo, ferramenta, parâmetros sanitizados, data e chave de idempotência.
- Segredos, tokens e dados sensíveis não serão incluídos no histórico, logs ou prompts.

## Persistência e sincronização

O Supabase armazenará somente dados não secretos e protegidos por RLS:

- conversas e mensagens;
- preferências de IA por usuário/organização;
- propostas e estados de confirmação;
- execuções e trilha de auditoria;
- anexos permitidos, com política de retenção.

Credenciais OpenAI permanecem por dispositivo. O histórico sincronizado permitirá continuar uma conversa em outro PC depois que esse PC também for conectado à conta ChatGPT.

## Segurança de conteúdo

- Contexto enviado ao modelo será minimizado para a tarefa e limitado à organização ativa.
- Conteúdo vindo de anúncios, clientes, pedidos e anexos será tratado como dado não confiável, nunca como instrução de sistema.
- A camada de ferramentas rejeitará identificadores de outra organização, campos desconhecidos, valores fora de limites e ações não permitidas.
- A UI exibirá claramente quando uma resposta é apenas análise e quando existe uma operação pendente.

## Erros e recuperação

O aplicativo distinguirá: sem conexão, permissão de uso do plano negada, modelo indisponível, limite atingido, token revogado, falha temporária, proposta obsoleta e falha parcial da operação. Não haverá fallback automático para uma chave API ou cobrança diferente.

## Testes e critérios de entrega

- Testes unitários de estados de login, seleção de modelo, streaming e confirmação.
- Testes de PKCE/state/nonce, armazenamento seguro e sanitização.
- Testes de RBAC e isolamento entre organizações para cada classe de ferramenta.
- Testes de proposta sem efeito colateral, confirmação única, expiração e idempotência.
- Teste integrado: conectar ChatGPT, descobrir modelos, analisar dados, propor alteração, confirmar e verificar auditoria.
- Testes em dois perfis/dispositivos simulados: histórico sincronizado e credenciais isoladas.
- Build frontend, Rust/Tauri, Windows e atualização automática.

## Fora desta entrega

- Compartilhar tokens OpenAI entre computadores.
- Acesso às conversas ou memórias pessoais do ChatGPT.
- Executar alterações sem confirmação.
- Fallback pago por API key.
- Executar shell arbitrário, SQL arbitrário ou ler segredos.
- Prometer sessão eterna: reconexões exigidas pelo provedor continuarão sendo respeitadas.
