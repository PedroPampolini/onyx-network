# Projeto: Rede Social Descentralizada sobre Tor

> **Documento de visão e requisitos --- guia inicial para implementação
> com Claude Code**
>
> **Status:** especificação preliminar. Este documento consolida o que
> foi discutido até agora. Ele diferencia requisitos conceituais já
> desejados de decisões técnicas ainda abertas. Não trate hipóteses como
> decisões definitivas sem validar com o proprietário do projeto.

> **Atualização 2026-11-23:** as decisões em aberto da seção 9 foram
> respondidas e registradas em [docs/decisions/](docs/decisions/README.md).
> Em caso de conflito, os ADRs prevalecem sobre este documento.

## 1. Visão geral

O projeto consiste em uma rede social descentralizada cuja comunicação e
conectividade utilizam a rede Tor, especialmente **Onion Services**.

A ideia central é permitir que pessoas tenham uma identidade própria na
rede, encontrem outras pessoas e se comuniquem sem depender de um
backend centralizado controlado por uma única empresa ou organização.

Cada usuário poderá executar no próprio dispositivo um serviço Onion que
representa seu ponto de conexão na rede. O aplicativo deve abstrair a
complexidade do Tor: o usuário deve conseguir procurar e conversar com
alguém usando um identificador simples, como `@pedro`, sem precisar
conhecer ou compartilhar manualmente um endereço `.onion`.

A aplicação deve priorizar:

-   Autonomia do usuário sobre sua identidade e seus dados.
-   Descentralização da infraestrutura.
-   Privacidade e confidencialidade das comunicações.
-   Criptografia ponta a ponta nas conversas privadas.
-   Capacidade de comunicação direta entre usuários quando ambos
    estiverem disponíveis.
-   Possibilidade de entrega assíncrona de mensagens quando o
    destinatário estiver offline, por meio de armazenamento distribuído,
    sem depender de um único servidor central.
-   Uma experiência de uso simples, apesar da complexidade da
    infraestrutura.

**Importante:** a conversa até agora detalhou principalmente identidade,
conectividade e mensageria. O escopo completo de uma rede social ---
feed, publicações, comentários, seguidores, comunidades etc. --- ainda
precisa ser definido. Esses recursos aparecem neste documento como
possibilidades, não como requisitos fechados.

## 2. Princípios fundamentais

1.  **Sem ponto central obrigatório de controle:** a rede não deve
    depender de um servidor central único para autenticação, comunicação
    ou armazenamento de todas as mensagens.
2.  **Identidade controlada pelo usuário:** a identidade criptográfica
    deve pertencer ao usuário, não a uma conta mantida exclusivamente
    por um provedor.
3.  **Identificador humano-legível:** usuários devem poder se encontrar
    por username, por exemplo `@pedro`.
4.  **Localização separada da identidade:** o endereço Onion é um meio
    de alcançar o serviço, não deve ser confundido com o nome ou a
    identidade permanente do usuário.
5.  **Privacidade por padrão:** dados e mensagens privadas devem ser
    protegidos, minimizando metadados e exposição desnecessária.
6.  **Operação sobre Tor:** a conectividade entre os serviços da
    aplicação deve ocorrer por Onion Services/Tor, sem exigir que
    usuários conheçam detalhes de roteamento.
7.  **Resiliência sem centralização:** recursos como entrega offline
    podem usar vários nós independentes, evitando depender de um único
    servidor.
8.  **Transparência das limitações:** o aplicativo não deve prometer
    disponibilidade quando o dispositivo do usuário ou os nós de
    armazenamento estiverem offline.

## 3. Conceitos e entidades principais

### 3.1 Usuário

Pessoa que utiliza a aplicação e possui uma identidade criptográfica
própria.

Um usuário poderá ter:

-   Um username amigável, como `@pedro`.
-   Um par de chaves criptográficas.
-   Um perfil com informações que ele decidir disponibilizar.
-   Um ou mais dispositivos associados à identidade, caso isso seja
    implementado.
-   Um serviço Onion que permita receber conexões, quando o dispositivo
    estiver online e apto a executar o serviço.

### 3.2 Identidade criptográfica

A identidade deve ser baseada em criptografia de chave pública.

A chave pública funciona como identificador verificável; a chave privada
deve permanecer sob controle do usuário e nunca ser transmitida para
outros participantes.

A identidade precisa permitir verificar que uma declaração --- por
exemplo, a associação entre username, chave pública e endereço Onion ---
foi assinada pelo titular da chave correspondente.

**Ponto técnico a validar:** endereços Onion v3 são derivados de
material criptográfico do serviço, incluindo uma chave pública Ed25519.
Isso não significa que o username deva ser usado diretamente como chave
ou como endereço Onion. O username deve ser uma camada de descoberta
associada à identidade por um mecanismo verificável.

### 3.3 Username

O username é o identificador fácil de compartilhar e memorizar.

Exemplo:

-   Usuário informa `@pedro`.
-   O aplicativo resolve esse nome.
-   Obtém uma declaração de identidade assinada e informações de
    conexão.
-   Verifica a assinatura e a associação com a chave pública.
-   Tenta estabelecer comunicação com o serviço Onion correspondente.

O username não deve ser tratado como prova de identidade por si só. É
necessário verificar criptograficamente a associação entre o nome e a
chave pública.

Ainda é necessário decidir se os usernames serão globalmente únicos ou
se poderão se repetir em comunidades/domínios diferentes.

### 3.4 Endereço Onion

É o endereço de rede usado para alcançar o serviço do usuário por meio
do Tor.

Características desejadas:

-   Não exigir que o usuário copie ou memorize o endereço.
-   Ser descoberto pelo aplicativo a partir do username ou da
    identidade.
-   Poder mudar sem necessariamente alterar a identidade permanente do
    usuário, desde que exista um mecanismo seguro para atualizar e
    assinar a nova localização.
-   Não ser confundido com o username.

### 3.5 Nó

Um dispositivo ou instância que participa da infraestrutura distribuída.
Um nó pode hospedar o serviço Onion de um usuário e, se o usuário optar
por isso, contribuir com armazenamento temporário de mensagens de
terceiros.

### 3.6 Mensagem

Conteúdo enviado por um usuário a outro. Mensagens privadas devem ser
criptografadas ponta a ponta antes de serem armazenadas ou encaminhadas
por qualquer nó intermediário.

### 3.7 Mailbox distribuída

Mecanismo de armazenamento temporário de mensagens criptografadas em um
ou mais nós independentes, para permitir entrega posterior quando o
destinatário voltar a ficar online.

Não deve existir dependência obrigatória de uma mailbox central.

## 4. Requisitos funcionais

Os requisitos abaixo descrevem o comportamento desejado. Os itens
marcados como **propostos** precisam ser confirmados antes de serem
tratados como escopo obrigatório do MVP.

### RF-01 --- Criação de identidade

-   O aplicativo deve permitir que uma pessoa crie uma identidade local.
-   A criação deve gerar ou inicializar material criptográfico
    necessário à identidade.
-   A chave privada deve permanecer protegida no dispositivo.
-   A aplicação deve permitir recuperar ou migrar a identidade por um
    processo seguro, caso esse recurso seja implementado.
-   O processo de criação não deve depender obrigatoriamente de cadastro
    em um servidor central.

### RF-02 --- Username

-   O usuário deve poder escolher um username amigável, como `@pedro`.
-   O username deve ser utilizável para procurar e iniciar contato com
    outra pessoa.
-   A aplicação deve validar a disponibilidade do username conforme o
    mecanismo de registro escolhido.
-   A associação entre username e identidade criptográfica deve ser
    verificável.
-   O mecanismo deve tratar conflitos, tentativas de falsificação e
    alteração indevida de nomes.

**Decisão em aberto:** usernames globalmente únicos ou nomes únicos
apenas dentro de uma comunidade/namespace.

### RF-03 --- Resolução de identidade

-   O usuário deve conseguir informar um username e obter a identidade
    correspondente.
-   O sistema deve recuperar uma declaração assinada que associe
    username, chave pública e informações de conexão.
-   O aplicativo deve validar a assinatura antes de confiar nos dados
    recebidos.
-   A resolução não deve exigir que o usuário conheça o endereço Onion.
-   O sistema deve prever atualizações de endereço Onion sem permitir
    que terceiros assumam a identidade de outra pessoa.

**Alternativas ainda em avaliação:** - Diretório centralizado --- mais
simples, porém cria dependência central. - Diretório distribuído/DHT ---
mais alinhado à descentralização, mas exige desenho de segurança,
descoberta e prevenção de abuso. - Diretórios comunitários ou mecanismos
híbridos --- podem facilitar o bootstrap, mas precisam deixar explícitas
suas implicações de confiança.

Não implementar uma DHT improvisada sem antes especificar o protocolo, o
modelo de confiança e a resistência a ataques.

### RF-04 --- Serviço Onion do usuário

-   O aplicativo deve prever um serviço Onion associado ao usuário.
-   Outros usuários devem conseguir alcançar esse serviço pela rede Tor.
-   O endereço Onion deve ser gerenciado pela aplicação e associado à
    identidade por declaração verificável.
-   O usuário não deve precisar configurar manualmente portas ou expor
    diretamente seu endereço IP público.
-   A aplicação deve indicar quando o serviço está disponível ou
    indisponível, sem prometer conexão permanente.

**Risco importante:** executar Tor Onion Services em celulares exige
validar as limitações reais de Android/iOS, execução em segundo plano,
economia de bateria, suspensão do processo e ciclo de vida do
aplicativo. Não assumir que o celular ficará acessível 24 horas por dia.

### RF-05 --- Comunicação direta

-   Quando remetente e destinatário estiverem disponíveis, o aplicativo
    deve tentar estabelecer comunicação direta entre seus serviços
    Onion.
-   A comunicação deve ocorrer por Tor.
-   A camada de aplicação pode utilizar WebSocket sobre TCP para
    comunicação bidirecional em tempo real.
-   O protocolo deve permitir identificar, autenticar e validar o
    interlocutor.
-   Mensagens privadas devem ser protegidas por criptografia ponta a
    ponta.

### RF-06 --- Mensagens offline e entrega posterior

-   O remetente deve poder enviar uma mensagem mesmo quando o
    destinatário estiver offline.
-   Se não for possível entregar diretamente, a mensagem poderá ser
    depositada em nós de armazenamento participantes.
-   A mensagem deve ser criptografada para que os nós intermediários não
    consigam ler seu conteúdo.
-   O destinatário deve recuperar mensagens pendentes quando voltar a
    ficar disponível.
-   O sistema deve lidar com duplicidade, reenvio, confirmação de
    recebimento, expiração e remoção após entrega.
-   A disponibilidade deve depender de haver ao menos um nó de
    armazenamento acessível contendo uma cópia válida da mensagem.

**Princípio de disponibilidade:** se o destinatário estiver offline e
todos os nós que armazenam a mensagem também estiverem offline ou
tiverem descartado os dados, a entrega não poderá ocorrer naquele
momento. A aplicação deve comunicar essa limitação com clareza.

### RF-07 --- Participação voluntária em armazenamento

**Proposto, ainda não decidido:**

-   Usuários poderão escolher se desejam contribuir com armazenamento de
    mensagens de terceiros.
-   A aplicação deverá permitir configurar ou limitar o espaço
    utilizado.
-   Deve ser possível definir retenção e expiração dos dados.
-   O nó de armazenamento não deve ter acesso ao conteúdo em texto
    claro.
-   A aplicação deve prever proteção contra abuso, spam e consumo
    excessivo de recursos.

Ainda é necessário decidir se todo usuário será automaticamente um nó,
se a participação será opcional ou se haverá nós comunitários dedicados.

### RF-08 --- Contatos e descoberta social

**Proposto, escopo ainda não definido:**

-   Permitir procurar usuários por username.
-   Permitir adicionar ou acompanhar outros usuários.
-   Permitir visualizar perfis conforme as permissões de privacidade.
-   Permitir compartilhar um identificador fácil de copiar, como
    `@pedro`.
-   Definir se haverá solicitação de contato, aprovação, seguidores ou
    outro modelo social.

### RF-09 --- Perfil e publicações

**Proposto, não especificado ainda:**

-   Perfis podem conter nome de exibição, username, foto e descrição.
-   O usuário poderá escolher quais informações são públicas.
-   A rede poderá oferecer publicações, comentários, reações e
    compartilhamento.
-   O modelo de distribuição e armazenamento de publicações deverá ser
    definido separadamente da mensageria.
-   Não assumir que todas as publicações serão públicas ou replicadas
    para todos os nós.

### RF-10 --- Persistência local

-   O aplicativo deve manter dados necessários localmente.
-   O armazenamento deve contemplar identidade, contatos, configurações,
    mensagens e estado de sincronização.
-   Dados sensíveis devem receber proteção apropriada.
-   A perda do dispositivo não deve ser tratada como algo que possa ser
    resolvido automaticamente sem um mecanismo de backup/recuperação
    previamente definido.

## 5. Requisitos não funcionais

### RNF-01 --- Privacidade

-   Minimizar a coleta e a exposição de dados pessoais.
-   Não enviar conteúdo privado em texto claro para nós intermediários.
-   Evitar dependência de serviços externos que recebam dados
    desnecessários.
-   Considerar que Tor protege a localização de rede do serviço, mas não
    elimina todos os metadados ou riscos de correlação de tráfego.
-   Não prometer anonimato absoluto.

### RNF-02 --- Segurança

-   Usar bibliotecas criptográficas maduras e protocolos revisados.
-   Não criar algoritmos criptográficos próprios.
-   Proteger chaves privadas em armazenamento seguro do sistema
    operacional, quando disponível.
-   Validar assinaturas e identidades antes de estabelecer confiança.
-   Implementar proteção contra replay, falsificação, adulteração e
    duplicidade de mensagens.
-   Projetar o protocolo de mensageria considerando rotação de chaves,
    revogação e recuperação.
-   Avaliar um protocolo estabelecido de E2EE, como uma implementação
    compatível com Double Ratchet, em vez de inventar um protocolo.
-   Fazer modelagem de ameaças e revisão de segurança antes de produção.

### RNF-03 --- Descentralização

-   Evitar ponto único obrigatório de falha ou controle.
-   Permitir que usuários hospedem seus próprios serviços.
-   Distribuir funções de descoberta e armazenamento quando viável.
-   Documentar eventuais serviços de bootstrap, diretórios ou nós
    comunitários e suas implicações.
-   Não confundir ausência de servidor central com ausência de
    infraestrutura: a rede ainda precisará de mecanismos para encontrar
    participantes e armazenar mensagens.

### RNF-04 --- Disponibilidade e resiliência

-   A comunicação direta depende da disponibilidade dos dispositivos.
-   A entrega offline depende de nós de armazenamento acessíveis.
-   A aplicação deve suportar falhas temporárias, reconexão e reenvio.
-   O protocolo deve tolerar mensagens duplicadas e entregas fora de
    ordem.
-   A aplicação deve indicar estados como enviada, armazenada para
    entrega, entregue e falha/expirada, conforme o que realmente puder
    verificar.

### RNF-05 --- Desempenho e consumo de recursos

-   Considerar latência adicional introduzida pelo Tor.
-   Evitar conexões e sincronizações desnecessárias.
-   Controlar uso de CPU, memória, bateria, dados móveis e
    armazenamento.
-   Limitar tamanho de mensagens e anexos conforme política
    configurável.
-   Não assumir que a experiência terá a mesma latência de uma aplicação
    cliente-servidor convencional.

### RNF-06 --- Compatibilidade mobile

-   Avaliar separadamente Android e iOS.
-   Validar a viabilidade de executar ou integrar um cliente Tor e Onion
    Service no ambiente mobile.
-   Considerar suspensão em segundo plano, restrições de execução,
    permissões e consumo de bateria.
-   Definir o comportamento quando o aplicativo estiver fechado.
-   Não declarar suporte a disponibilidade contínua antes de testes em
    dispositivos reais.

### RNF-07 --- Usabilidade

-   A complexidade do Tor deve ficar abstraída do usuário comum.
-   O usuário deve compartilhar e procurar pessoas por username.
-   O aplicativo deve explicar estados de conexão e entrega de mensagens
    de forma compreensível.
-   Não exigir que usuários manipulem endereços `.onion` manualmente no
    fluxo normal.

### RNF-08 --- Manutenibilidade

-   Separar identidade, descoberta, transporte Tor, mensageria,
    armazenamento e interface em módulos.
-   Definir contratos e interfaces entre módulos.
-   Priorizar testes automatizados para protocolos e regras de
    segurança.
-   Documentar decisões arquiteturais e limitações.
-   Evitar acoplamento da lógica de negócio a uma implementação
    específica de Tor.

## 6. Arquitetura conceitual

A arquitetura abaixo é uma direção inicial, não uma decisão final de
implementação.

### 6.1 Camadas sugeridas

1.  **Aplicativo mobile:** interface, configurações, perfis, contatos e
    conversas.
2.  **Camada de domínio local:** identidade, regras de negócio,
    contatos, mensagens e sincronização.
3.  **Persistência local:** banco de dados local, inicialmente SQLite ou
    alternativa adequada ao ambiente mobile.
4.  **Camada criptográfica:** identidade, assinatura, autenticação de
    interlocutores e E2EE.
5.  **Camada Tor:** integração com Tor, gerenciamento do serviço Onion e
    conexões de saída.
6.  **Protocolo de comunicação:** mensagens e eventos via conexão TCP,
    potencialmente WebSocket.
7.  **Descoberta:** resolução de username para identidade e dados de
    conexão.
8.  **Armazenamento distribuído:** nós que armazenam temporariamente
    mensagens criptografadas para entrega posterior.

### 6.2 Fluxo de descoberta e conexão

1.  Usuário A informa `@pedro`.
2.  O módulo de descoberta consulta o mecanismo de resolução.
3.  Recebe uma declaração que contém username, chave pública e endereço
    Onion.
4.  Verifica a assinatura e a validade da declaração.
5.  O aplicativo usa Tor para alcançar o serviço Onion.
6.  Os participantes autenticam suas identidades.
7.  A comunicação ocorre por um canal protegido e pelo protocolo de
    mensageria.

### 6.3 Fluxo de mensagem com destinatário online

1.  O remetente escreve a mensagem.
2.  O cliente prepara e criptografa o conteúdo para o destinatário.
3.  O aplicativo tenta alcançar o serviço Onion do destinatário.
4.  A mensagem é transmitida pelo canal autenticado.
5.  O destinatário valida e descriptografa a mensagem.
6.  O protocolo retorna a confirmação de recebimento apropriada.
7.  Os estados locais são atualizados.

### 6.4 Fluxo de mensagem com destinatário offline

1.  O remetente prepara e criptografa a mensagem para o destinatário.
2.  A conexão direta falha ou o destinatário informa indisponibilidade.
3.  O remetente seleciona um ou mais nós de armazenamento disponíveis,
    conforme o protocolo.
4.  Os nós armazenam somente o conteúdo criptografado e os metadados
    mínimos necessários à entrega.
5.  Quando o destinatário retorna, consulta os nós de armazenamento.
6.  O destinatário valida, descriptografa e confirma o recebimento.
7.  Os nós removem a mensagem após confirmação ou expiração, conforme a
    política definida.

**Atenção:** a seleção de nós, descoberta de mailboxes, autenticação dos
nós, prevenção de abuso, replicação e confirmação de exclusão ainda
precisam de especificação técnica.

## 7. Tecnologias discutidas e possibilidades

As tecnologias abaixo foram mencionadas como possibilidades. Devem ser
validadas por um protótipo, especialmente no ambiente mobile.

  -----------------------------------------------------------------------
  Área                    Tecnologia/abordagem    Observações
                          considerada             
  ----------------------- ----------------------- -----------------------
  Aplicativo              React Native            Preferência inicial
                                                  para o cliente mobile

  Linguagem do cliente    TypeScript              Compatível com a
                                                  experiência de
                                                  desenvolvimento
                                                  desejada

  Lógica local            Node.js ou módulos      A execução de Node.js
                          nativos/serviços        em mobile não deve ser
                          adequados ao mobile     presumida; validar a
                                                  abordagem

  Transporte              Tor / Onion Services    Validar biblioteca,
                                                  integração e ciclo de
                                                  vida mobile

  Comunicação em tempo    WebSocket sobre TCP     Adequado
  real                                            conceitualmente para
                                                  comunicação sobre Onion
                                                  Services

  Persistência            SQLite                  Opção inicial para
                                                  dados locais

  Identidade              Criptografia de chave   Escolher formatos e
                          pública                 bibliotecas maduras

  E2EE                    Protocolo estabelecido, Não implementar
                          possivelmente Double    criptografia própria
                          Ratchet                 

  Descoberta              DHT ou diretório        Ainda em aberto
                          distribuído             

  Mensagens offline       Store-and-forward /     Ainda em aberto
                          mailboxes distribuídas  
  -----------------------------------------------------------------------

### Observações sobre Tor e transporte

-   Onion Services permitem oferecer serviços TCP sem expor diretamente
    o endereço IP do host.
-   WebSocket utiliza TCP e é uma opção plausível para comunicação
    bidirecional.
-   HTTP, HTTPS, SSE e streaming HTTP também podem ser considerados.
-   Tor não oferece transporte UDP genérico; portanto, não presumir
    compatibilidade direta com WebRTC/UDP.
-   É necessário validar bibliotecas e limitações reais de integração
    com React Native e Android/iOS.

## 8. Segurança, ameaças e riscos conhecidos

A implementação deve considerar, no mínimo:

-   **Falsificação de username:** alguém tenta se passar por outro
    usuário.
-   **Sequestro de identidade:** alguém tenta substituir o endereço
    Onion associado a uma identidade.
-   **Roubo de chave privada:** perda ou comprometimento do dispositivo.
-   **Nós de armazenamento maliciosos:** nós descartam, duplicam,
    atrasam ou adulteram mensagens.
-   **Spam e abuso:** envio de mensagens ou dados em excesso para
    usuários e nós.
-   **Ataques Sybil:** um atacante cria muitas identidades/nós para
    influenciar mecanismos distribuídos.
-   **Ataques de negação de serviço:** sobrecarga de serviços Onion ou
    mailboxes.
-   **Correlação de tráfego:** observadores podem tentar relacionar
    padrões de comunicação, mesmo sem ler o conteúdo.
-   **Metadados:** tamanho, horário, frequência e relações entre
    participantes podem revelar informações.
-   **Dispositivo comprometido:** E2EE não protege mensagens exibidas em
    um dispositivo infectado ou desbloqueado.
-   **Disponibilidade mobile:** sistemas operacionais podem suspender
    serviços em segundo plano.

O projeto deve documentar o modelo de ameaça e deixar explícito o que
está e o que não está protegido.

## 9. Decisões ainda em aberto

Estas questões devem ser respondidas antes de fechar a arquitetura de
produção.

### Identidade e nomes

1.  O username será globalmente único?
2.  O username poderá ser alterado?
3.  Como será feita a reserva e resolução de nomes sem uma autoridade
    central?
4.  Como recuperar uma identidade ao trocar ou perder o celular?
5.  Uma identidade poderá ter vários dispositivos?

### Participação na rede

6.  Todo usuário será automaticamente um nó?
7.  A participação como nó será opcional?
8.  Haverá nós comunitários dedicados?
9.  Quem poderá armazenar mensagens de terceiros?
10. O destinatário poderá escolher contatos ou nós confiáveis para
    armazenar suas mensagens?

### Mensageria

11. Qual será a política de expiração das mensagens?
12. Quantas cópias de cada mensagem serão armazenadas?
13. Como os nós serão remunerados ou incentivados, se necessário?
14. Como será feita a prevenção de spam?
15. O que significa exatamente "entregue": recebido pelo dispositivo,
    descriptografado ou lido pelo usuário?

### Rede social

16. O produto terá seguidores, amigos ou ambos?
17. Haverá feed de publicações?
18. Publicações serão públicas, privadas ou terão níveis de
    visibilidade?
19. Como conteúdo será distribuído e armazenado?
20. Haverá grupos ou comunidades?

### Plataforma

21. O primeiro alvo será Android, iOS ou ambos?
22. O serviço Onion ficará ativo apenas enquanto o aplicativo estiver
    aberto ou haverá estratégia de execução em segundo plano?
23. Qual será a estratégia de backup e migração de identidade?
24. Quais limites de armazenamento, bateria e tráfego serão aceitáveis?

## 10. Escopo recomendado para um primeiro MVP

Não começar tentando implementar uma rede social completa, uma DHT e um
sistema de armazenamento distribuído ao mesmo tempo. O risco técnico é
alto, especialmente pela integração de Tor com dispositivos móveis.

Uma sequência recomendada:

### Fase 0 --- Prova de viabilidade

-   Executar Tor em um ambiente de desenvolvimento.
-   Criar dois Onion Services de teste.
-   Estabelecer comunicação TCP entre eles.
-   Testar WebSocket sobre a conexão Onion.
-   Validar a integração em Android real.
-   Medir consumo de bateria, memória e estabilidade.
-   Documentar restrições de execução em segundo plano.

### Fase 1 --- Identidade e conexão

-   Criar identidade criptográfica local.
-   Gerar e proteger chaves.
-   Criar serviço Onion associado ao dispositivo.
-   Implementar declaração de identidade assinada.
-   Criar fluxo básico de conexão entre duas identidades conhecidas.
-   Ainda não implementar descoberta global de usernames.

### Fase 2 --- Mensageria direta

-   Criar conversas individuais.
-   Implementar protocolo de mensagens.
-   Implementar E2EE usando componentes/protocolos maduros.
-   Persistir conversas localmente.
-   Implementar confirmações e estados de envio/entrega.
-   Testar reconexão e falhas.

### Fase 3 --- Username e descoberta

-   Definir namespace e regras de unicidade.
-   Implementar resolução de username.
-   Avaliar DHT, diretórios distribuídos ou solução híbrida.
-   Validar assinaturas e atualizações de endereço.
-   Testar tentativas de falsificação e conflito de nomes.

### Fase 4 --- Mensagens offline

-   Definir protocolo de mailbox.
-   Implementar armazenamento temporário de mensagens criptografadas.
-   Implementar replicação e recuperação.
-   Implementar expiração, confirmação e remoção.
-   Criar controles de participação e limites de armazenamento.
-   Testar indisponibilidade e comportamento de nós maliciosos.

### Fase 5 --- Funcionalidades sociais

Somente depois de validar identidade, conectividade e mensageria,
definir e implementar recursos como perfis, contatos, seguidores, feed,
publicações, comentários, grupos e compartilhamento de arquivos.

## 11. Diretrizes para Claude Code

Ao trabalhar neste projeto, o agente de desenvolvimento deve seguir
estas diretrizes:

1.  **Não presumir decisões em aberto.** Quando uma escolha alterar
    significativamente a arquitetura, apresentar opções e pedir
    confirmação.
2.  **Começar pela prova de viabilidade.** Não construir toda a
    aplicação antes de validar Tor Onion Services em Android.
3.  **Separar módulos.** Identidade, descoberta, Tor, mensageria,
    armazenamento e interface devem possuir limites claros.
4.  **Priorizar segurança.** Não implementar criptografia caseira nem
    armazenar chaves privadas em texto claro.
5.  **Não introduzir backend central por conveniência.** Se um serviço
    central for sugerido para bootstrap, descoberta ou armazenamento,
    explicar a dependência e oferecer alternativas.
6.  **Documentar decisões arquiteturais.** Registrar decisões
    relevantes, alternativas consideradas e consequências.
7.  **Criar testes desde o início.** Incluir testes unitários,
    integração, falhas de rede, reconexão, duplicidade e validação
    criptográfica.
8.  **Não simular garantias.** Estados de entrega, disponibilidade,
    anonimato e segurança devem refletir o que foi efetivamente
    verificado.
9.  **Prototipar antes de abstrair.** Validar a comunicação real entre
    dois dispositivos antes de criar abstrações extensas.
10. **Manter o projeto executável por etapas.** Cada fase deve resultar
    em uma entrega pequena, testável e documentada.

## 12. Resumo executivo

O projeto pretende construir uma rede social descentralizada sobre Tor,
na qual cada usuário possua uma identidade criptográfica própria e possa
hospedar um serviço Onion no seu dispositivo.

A experiência deve ser simples: em vez de compartilhar endereços
`.onion`, as pessoas encontram umas às outras por usernames, como
`@pedro`. O aplicativo resolve o username para uma identidade
verificável e os dados necessários para estabelecer conexão pela rede
Tor.

A comunicação deve ser direta quando os usuários estiverem online. Para
permitir mensagens a destinatários offline sem criar um servidor
central, o projeto poderá utilizar armazenamento temporário e replicado
em nós voluntários ou comunitários. As mensagens devem permanecer
criptografadas ponta a ponta, inclusive enquanto estiverem armazenadas
nesses nós.

O objetivo não é apenas criar um mensageiro com Tor, mas estabelecer a
base de uma rede social em que identidade, comunicação e, futuramente,
conteúdo sejam controlados pelos próprios participantes, reduzindo a
dependência de uma entidade central.

**O principal desafio técnico inicial é validar a execução de Onion
Services em dispositivos móveis.** Em seguida, devem ser resolvidos com
cuidado os problemas de identidade, descoberta descentralizada e entrega
offline. A construção do feed e das demais funcionalidades sociais deve
vir depois dessas fundações.
