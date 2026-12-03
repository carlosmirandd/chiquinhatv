# Arquitetura

> **Resumo (EN):** ChiquinhaTV is a static TypeScript app. A pure scheduler turns a weekly grade plus the current
> time into "what is on air right now", and a live engine keeps one official YouTube IFrame player in sync with it.
> A Cloudflare Worker holds the API key (playlist import, weekly revalidation, shared clock). No database, no accounts.

## Visão geral

```mermaid
flowchart LR
  subgraph Repo["Repositório (curadoria)"]
    CH["data/channels/*.json<br/>IDs + grade semanal"]
  end
  subgraph CI["GitHub Actions (deploy semanal)"]
    SYNC["grade:sync<br/>YouTube Data API"] --> META["data/metadata.json<br/>(não versionado, ≤ 30 dias)"]
    CH --> BUILD["grade:build<br/>valida + expande"]
    META --> BUILD
    BUILD --> GRADE["grade.json"]
    GRADE --> VITE["vite build + páginas /c/N/ + guide.xml"]
  end
  subgraph Browser["Navegador (GitHub Pages)"]
    GRADE2["grade.json"] --> SCHED["Agendador puro<br/>resolveSlot(canal, agora)"]
    CLOCK["Relógio compartilhado<br/>(offset do servidor)"] --> SCHED
    SCHED --> ENGINE["Motor ao vivo<br/>1 player oficial"]
    ENGINE --> YT["YouTube IFrame Player<br/>youtube-nocookie.com"]
    LS["localStorage<br/>prefs · canais do usuário"] --> SCHED
  end
  subgraph Worker["Cloudflare Worker"]
    T["/time"]:::w
    R["/resolve · /videos"]:::w
    C["cron semanal → issue no GitHub"]:::w
  end
  VITE --> GRADE2
  CLOCK -. sincroniza .-> T
  Browser -. importa playlist .-> R
  classDef w fill:#fff4f0,stroke:#e03141
```

## Princípios

1. **O "ao vivo" é uma função pura do relógio.** `resolveSlot(canal, programas, agora)` decide o vídeo e o segundo
   exatos. Não existe servidor de streaming nem estado compartilhado: dois aparelhos com o mesmo relógio veem a mesma
   coisa. O relógio é corrigido pelo algoritmo de Cristian contra o `/time` do Worker (ou o cabeçalho `Date` de um
   `HEAD`, também quando o `/time` responde com erro), então um celular com o relógio adiantado não sai da
   programação. A medição se repete a cada 30 min com a aba visível, na volta para a aba, na volta da conexão e
   quando o relógio do aparelho dá um salto (comparando `Date.now()` com `performance.now()` a cada segundo).
2. **Determinismo até na falha.** Quando um vídeo some do YouTube, o agendador escolhe um substituto com
   `hash(canal + início do slot)`, o mesmo em todos os aparelhos, sem reorganizar o resto do dia. Ele procura no
   mesmo programa, depois no `fallback`, depois nos outros programas do canal, e encadeia substitutos até cobrir o
   tempo do episódio quebrado (sem tempo morto). Se nada do canal puder tocar neste aparelho, o slot é marcado como
   `unplayable`: nada é carregado e aparece "Sem sinal", que volta sozinho quando a grade anda ou a falha expira.
3. **Conformidade com o YouTube como requisito de arquitetura** (ver abaixo), não como detalhe de UI.
4. **Sem framework.** DOM com um helper `h()`, um store observável mínimo e um barramento de eventos tipado. O bundle
   fica pequeno e o código é legível de ponta a ponta.

## Módulos

| Pasta | Responsabilidade |
| --- | --- |
| `src/core/` | `schedule.ts` (agendador puro, testado), `time.ts` (fusos IANA, horário de verão), `clock.ts` (offset do servidor) |
| `src/player/` | `livePlayer.ts` (motor: sincroniza o player com o agendador, corrige *drift*, pula vídeos quebrados), `youtube.ts` (carregamento da API) |
| `src/data/` | `grade.ts` (carrega e mescla a grade com os canais do usuário), `userChannels.ts`, `share.ts` (links compactados) |
| `src/state/` | `store.ts` (preferências persistidas: cada janela grava só as chaves que mudou; idioma, tema, favoritos, lembretes, hora de dormir e ajustes infantis seguem as outras janelas abertas), `events.ts` (eventos tipados) |
| `src/ui/` | `player/` (tela e painel "agora"), `guide/` (EPG), `kids/` (modo infantil), `tv/` (controle remoto), `builder/` (criar canal), `print/` (agenda para imprimir), `header/`, `settings/` |
| `scripts/` | `build-grade.ts`, `sync-youtube.ts` (Data API), `probe.ts` (metadados sem chave, pelo player oficial), `build-pages.ts`, `build-og.ts` |
| `worker/` | Cloudflare Worker: `/time`, `/resolve`, `/videos`, `/report`, orçamento diário de cota (Durable Object), cron semanal que revalida a grade e religa o deploy |

## O agendador

- Cada canal tem blocos semanais (`daily`, `weekdays`, `weekend` ou dias específicos) no fuso do canal
  (`America/Sao_Paulo`). Buracos são preenchidos pelo programa `fallback`.
- Para cada dia, a ordem dos episódios de um programa é rotacionada por `hash(canal + data)`, então cada dia é
  diferente, mas igual para todo mundo.
- Dentro de um bloco, a posição é `(agora − início) mod duração total`, e daí saem o episódio e o segundo exatos.
- Os horários são calculados com `Intl.DateTimeFormat` (sem bibliotecas). Um horário dentro do "buraco" do horário
  de verão vira o instante da troca; um horário que acontece duas vezes fica com a primeira. Isso vale a leste e a
  oeste de UTC (testado em São Paulo, Nova York, Berlim, Cairo e Beirute), assim como blocos que terminam às `24:00`.

## O motor ao vivo

A cada segundo o motor pergunta ao agendador o que está no ar:

- **episódio novo** → `loadVideoById({ startSeconds, endSeconds })`, com `endSeconds` no fim do slot para a tela final
  do YouTube nunca aparecer;
- **mesmo episódio** → mede o *drift*. Anúncios não podem ser pulados, então ele corrige depois que terminam;
- **erro 100/101/150/2** → marca o vídeo como quebrado e o agendador escolhe o substituto determinístico. O erro
  **153** é configuração do site (falta o `Referer`), nunca vídeo quebrado;
- **aba oculta** → para o vídeo (nada de tocar em segundo plano). Na volta, sintoniza de novo no ponto ao vivo;
- **player com menos de 50% visível** (medido abaixo do cabeçalho fixo) → não começa a tocar; trocar de canal nesse
  estado para o canal antigo;
- **travou carregando** → tenta de novo uma vez aos 15 s e pula para o substituto aos 35 s (nunca contando o tempo
  fora da tela);
- **autoplay recusado** (o navegador não deixa começar sozinho, ou o vídeo fica "não iniciado" por 8 s) → mostra
  "Toque para assistir" fora do player, sem ficar recarregando;
- **API do YouTube não carrega** (ou o player não fica pronto em 20 s) → tela de erro com "Tentar de novo";
- **pausa do espectador** (`LivePlayer.pause()`) → nunca conta como travamento. "Continuar ao vivo" sintoniza o slot
  de novo, no ponto ao vivo.

Outros detalhes: falhas passageiras expiram em 30 min mesmo numa sessão longa (vídeo não incorporável fica 7 dias);
a tela "a seguir" sobrevive a menus, troca de aba e desligar/ligar; "Voltar ao vivo" nunca retoma um vídeo parado,
sintoniza o slot de novo; as legendas ligam com `cc_load_policy=1` e `cc_lang_pref` (mandado só com legenda ligada, porque sozinho ele
liga a legenda) e mudar a preferência recria o player; com a legenda desligada, o módulo de legendas é descarregado
quando o vídeo começa, para esconder legendas que o vídeo liga por padrão; o som só é liberado numa ativação real do usuário (clique ou tecla, não um toque que
começa a rolar a página).

Uma aba aberta por dias confere o `grade.json` a cada 3 h e na volta para a aba: só uma grade com `generatedAt` mais
novo substitui a atual, e se o canal sintonizado sumiu ela volta para o canal padrão (que respeita o modo infantil).
Uma atualização do app que o espectador não viu é oferecida de novo na checagem seguinte.

## Modo infantil, agenda impressa e grade

- **App infantil separado.** `/kids/` é uma página própria (uma segunda entrada do Vite) com manifesto próprio
  (`public/kids/manifest.webmanifest`, `id: ./kids/`). Instalada no tablet, ela abre direto no modo infantil, já
  travada, e a saída pede uma conta para adultos. A página `travar-tela.html` ensina a fixar o app na tela (Acesso
  Guiado no iPhone e iPad, Fixar app no Android), que é a única trava que o navegador não consegue fazer sozinho.
- **Programação do dia para imprimir** (`src/ui/print/`). Na grade, uma tabela com todos os horários do dia. No
  modo infantil, uma agenda visual calma: um quadro grande por programa entre acordar e a hora de dormir, com um
  quadradinho para marcar à mão, para crianças que se apoiam em rotina visual. A lógica (`agendaLogic.ts`) é pura e
  testada; a página usa uma folha `@media print` própria e nunca aparece na tela (nada sobre o player). Os horários
  impressos são sempre os do canal, e a folha diz isso. A agenda infantil é a do "hoje" do aparelho (acordar e dormir
  seguem o relógio da casa); a tabela normal é a da data do canal.
- **Fuso da grade** (`timeZoneLogic.ts`). A grade é escrita no fuso do canal, mas quem está fora de Brasília pode ver
  os horários no fuso do aparelho. O "agora" é o mesmo instante nos dois casos; só muda o rótulo.
- **Dica de atalhos.** Um chip discreto embaixo do player lembra as teclas (↑/↓, G, ?) nas três primeiras visitas,
  só com mouse e teclado, nunca no modo infantil nem no modo TV, e some na primeira troca de canal.
- **Atalhos de uma tecla** (letras, números, `?`) podem ser desligados em Configurações › App › "Atalhos de uma
  tecla" (WCAG 2.1.4, preferência `singleKeyShortcuts`, ligada por padrão). No modo TV eles ficam sempre ligados,
  porque o controle remoto manda os números como dígitos comuns. Setas, PageUp/PageDown, Enter, Esc, Backspace e as
  teclas de mídia não mudam. Teclas de mídia: Pause pausa, Play volta ao vivo, Play/Pause alterna; Espaço ou Enter no
  player focado também alternam.

### Regras do modo infantil

- **Relógio.** As regras infantis (hora de dormir, limite diário) leem `kidsNow()` (`src/ui/kids/kidsClock.ts`): o
  relógio corrigido pelo servidor, nunca o `?t=` de demonstração. O `?t=` só existe no `npm run dev` ou num build
  com `VITE_DEMO_CLOCK=1`, e o `ctx.now()` o ignora no modo infantil; a lista de vídeos com falha e tudo o que o
  modo infantil grava usam o relógio real. Com o app aberto, uma mudança no relógio do
  aparelho só vale depois que uma medição do servidor confirma, e uma mudança feita offline nunca vale.
- **Fuso da rotina.** O fuso fica salvo com os ajustes infantis (`kidsSettings.timeZone`). Mudar o fuso do aparelho
  não move a hora de dormir nem zera o contador; a tela de ajustes avisa quando os fusos diferem, e salvar adota o fuso
  do aparelho.
- **Várias janelas.** O contador de tempo de tela é compartilhado entre as janelas abertas (leitura e gravação a cada
  5 s, ficando com o maior valor do dia), assim como a pausa da hora de dormir e a trava dos pais.
- **Trava dos pais.** Depois de errar a conta, a espera dobra de 30 s até 15 min a cada bloqueio, e os erros só zeram
  depois de um acerto.
- **Sem saídas.** No modo infantil a atribuição é só texto em todas as superfícies (título, "Vídeo do YouTube" e o
  nome do criador, também na faixa do celular), sem links para fora. A única saída é "Assistir no YouTube", no painel,
  que só abre depois da trava dos pais. A tela do erro 153 oferece a folha "Para adultos" no lugar do link para a
  documentação. A tela de consentimento do modo infantil cita os Termos do YouTube e as duas políticas de privacidade
  em texto, e o botão "Ver os documentos" abre a folha de privacidade. Essa folha cita as políticas em texto; os links (nossa política, Termos do YouTube,
  Privacidade do Google) só aparecem depois da trava, numa aba nova.
- **Menos coisas na grade.** No modo infantil a grade não tem calendário, compartilhar, lembretes, pedido de
  notificação, impressão da tabela normal nem o criador de canais. Lembretes criados no modo normal ficam em silêncio
  (sem aviso nem notificação) e não são apagados.
- **Avisos.** Avisos com ação ficam 20 s na tela e pausam com o mouse em cima ou com foco. Com uma folha aberta, eles
  aparecem dentro dela.

### Layout do player

- O painel "agora" cresce com o conteúdo (sem rolagem interna). A coluna do player nunca fica abaixo de 200 px mais a
  moldura.
- No modo TV as duas colunas começam a partir de 900 px de largura; abaixo disso o painel fica embaixo do player. O
  foco que cai fora da tela é rolado para dentro dela.
- A tela cheia própria (*pseudo-fullscreen*) deixa a página por trás inerte e esconde o link "pular para o conteúdo".

### Links, lembretes e dados

- **Links diretos.** Em `?em=`, um horário ISO sem fuso (`?em=2026-12-05T10:00`) ou só a data (`?em=2026-12-05`,
  00:00) é lido no relógio do canal (Brasília). Valores com `Z`/`±hh:mm` e epoch em ms ou s funcionam como antes.
- **Compartilhar** diz o horário no relógio do canal e o nome do fuso ("… às 14:00 (Horário de Brasília)").
- **Lembretes** disparados são marcados no armazenamento e valem para todas as janelas (`/` e `/kids/`): um
  lembrete avisa uma vez só.
- **"Apagar meus dados"** também zera as outras janelas abertas (aba, PWA instalado, `/kids/`). A janela que apaga
  para de gravar, limpa tudo, avisa pelo `BroadcastChannel` `chiquinhatv` e por uma marca temporária
  `chiquinhatv:erased` no armazenamento, limpa de novo depois de gravações atrasadas e recarrega. As outras janelas
  param de gravar na hora, limpam o próprio `sessionStorage` e recarregam. Uma janela ainda presa a uma versão antiga
  do app em cache não recebe o aviso.

### Tema, cores e service worker

- **Tokens.** `--brand` e `--live` (#e03141) são o vermelho da logo e não aparecem em texto pequeno. `--accent` é a
  cor de texto e ícones de destaque (#c72b3a no tema claro). `--accent-fill` é o fundo atrás de texto branco (botões
  principais, números de passo, o modo selecionado, a tecla OK da trava) e mantém o branco a 4.5:1 ou mais.
  `--live-ink` é o texto "ao vivo"; `--live` fica para o ponto e o tom. `--mint-hover` é o fundo da pílula infantil
  com o mouse em cima. `--text-3` alcança 4.5:1 em todas as superfícies, e os temas forçados definem `color-scheme`.
  Todo preenchimento com texto branco usa `--accent-fill` (botões, números de passo, a tecla OK da trava, os blocos
  de canal, o círculo "Toque para assistir", a opção escolhida do timer e os botões de assistir da grade); `--accent`
  puro nunca é fundo de texto branco. No modo infantil escuro, `--accent` é o verde-menta de texto e `--accent-fill`
  é #23855a. O rótulo "ao vivo" sobre a barra usa `--live-ink`.
- **Contraste testado.** `src/styles/contrast.test.ts` confere todos os pares de cor; com `CONTRAST_REPORT=1` ele
  imprime a tabela de contraste.
- **Tema antes da pintura.** `public/theme-init.js` mantém as metas `theme-color` e `color-scheme` em sincronia com
  `data-theme` (um `MutationObserver`). O valor original de cada meta fica em `data-auto` e volta no "Automático".
- **Service worker.** A navegação e o `grade.json` tratam um 5xx (no caso da grade, qualquer resposta que não seja
  `ok`) como falha quando há cópia em cache, e um erro nunca vai para o cache.

## Metadados sem chave: o `grade:probe`

Para desenvolver sem chave da API, `scripts/probe.ts` serve `scripts/probe.html`, que lê títulos e durações pelo
próprio player oficial (`cuePlaylist` → `getPlaylist()`, `cueVideoById` → `getDuration()`/`getVideoData()`). Três
lições que saíram dele:

- **Incorporação restrita por domínio.** Alguns donos de conteúdo (marcas infantis grandes, algumas gravadoras) só
  liberam o player em sites aprovados. A Data API e o oEmbed dizem "incorporável", mas o player devolve o erro 150 em
  qualquer outro domínio. Só um player de verdade detecta isso, então a curadoria passa pelo probe antes de entrar
  (ver [CURADORIA.md](CURADORIA.md)) e o motor trata o erro 150 como vídeo quebrado, com substituto determinístico.
- **Iframes fora da tela são desacelerados** pelo navegador: o probe precisa de uma janela visível e grande.
- **Um `cuePlaylist` que falha deixa a playlist anterior em `getPlaylist()`.** O probe só aceita uma lista que mudou
  e recria o player quando ele trava numa playlist com erro.

## Conformidade com o YouTube (por que a UI é assim)

| Regra | Como a ChiquinhaTV cumpre |
| --- | --- |
| Nada sobre o player (RMF) | Banner do canal, número digitado, "Voltar ao vivo" e "Ativar som" ficam **ao lado/abaixo** do player. Em tela cheia o layout encolhe o vídeo e abre uma barra embaixo (*squeeze-back*). Telas próprias (consentimento, TV desligada, hora de dormir) só aparecem com o player **parado e escondido**; menus abertos colocam o player em `standby`. |
| Não impedir a pausa | O espectador sempre pode pausar: o botão **Pausar / Continuar ao vivo** fica na linha de mídia do painel "agora" e na barra da tela cheia, inclusive no modo infantil. Pause pausa, Play volta ao vivo, Play/Pause alterna; Espaço ou Enter no player focado alternam. Uma pausa nunca é tratada como travamento. "Continuar ao vivo" sintoniza o slot de novo, e o link "Assistir no YouTube" no segundo atual leva ao recurso completo. |
| Consentimento e privacidade | Na primeira visita, uma tela pede aceite dos Termos do YouTube e da Política de Privacidade **antes** de criar o player. O player usa `youtube-nocookie.com`. No modo infantil, a tela cita os documentos em texto e os links ficam atrás da trava dos pais. A `privacidade.html` traz o aviso de uso dos Serviços de API do YouTube (Developer Policies III.A.2) em PT e EN, os links para os Termos do YouTube e a Política de Privacidade do Google e a regra de 30 dias para dados da API; `scripts/privacy-page.test.ts` garante isso. |
| Atribuição | Fora do modo infantil, título do vídeo, criador e link para o YouTube em todas as superfícies (painel, guia, TV). No modo infantil a atribuição é só texto (título, "Vídeo do YouTube" e criador) em todas as superfícies, sem links para fora; a única saída é "Assistir no YouTube", depois da trava dos pais. |
| Dados da API por no máximo 30 dias | O repositório guarda só curadoria (IDs + grade). Títulos e durações são gerados no deploy semanal e nunca versionados. Links compartilhados levam só IDs. O service worker só guarda e serve um `grade.json` com menos de 30 dias. Títulos e durações dos "Meus canais" são apagados depois de 30 dias, na abertura e a cada 6 h com o app aberto. Se o GitHub desligar o agendamento semanal, o cron do Worker religa o deploy. |
| Sem *background play* | Aba oculta = vídeo parado. Não há Media Session nem áudio sozinho. |
| Conteúdo infantil | Modo infantil em `/kids/` (dá para marcar como *child-directed* no Search Console), sem analytics, com controle dos pais, hora de dormir e limite diário (ECA Digital, Lei 15.211/2025). |

## Decisões e alternativas descartadas

- **Playlists do player (`loadPlaylist`)** para os canais: não seguem o relógio, não informam durações e limitam a
  200 vídeos. O motor carrega sempre um vídeo por vez, calculado pelo agendador.
- **`getDuration()` como fonte de verdade**: costuma devolver 0 antes de tocar e, em lives, o tempo desde o início da
  transmissão. As durações vêm da Data API. O player só "cura" durações estimadas de canais criados pelo usuário.
- **Backend com banco de dados**: desnecessário. A grade é estática, o estado de cada pessoa fica no aparelho dela e o
  Worker só guarda a chave da API.
