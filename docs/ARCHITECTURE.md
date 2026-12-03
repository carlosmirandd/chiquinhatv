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
   `HEAD`), então um celular com o relógio adiantado não sai da programação.
2. **Determinismo até na falha.** Quando um vídeo some do YouTube, o agendador escolhe um substituto com
   `hash(programa + horário)`, o mesmo em todos os aparelhos, sem reorganizar o resto do dia.
3. **Conformidade com o YouTube como requisito de arquitetura** (ver abaixo), não como detalhe de UI.
4. **Sem framework.** DOM com um helper `h()`, um store observável mínimo e um barramento de eventos tipado. O bundle
   fica pequeno e o código é legível de ponta a ponta.

## Módulos

| Pasta | Responsabilidade |
| --- | --- |
| `src/core/` | `schedule.ts` (agendador puro, testado), `time.ts` (fusos IANA, horário de verão), `clock.ts` (offset do servidor) |
| `src/player/` | `livePlayer.ts` (motor: sincroniza o player com o agendador, corrige *drift*, pula vídeos quebrados), `youtube.ts` (carregamento da API) |
| `src/data/` | `grade.ts` (carrega e mescla a grade com os canais do usuário), `userChannels.ts`, `share.ts` (links compactados) |
| `src/state/` | `store.ts` (preferências persistidas), `events.ts` (eventos tipados) |
| `src/ui/` | `player/` (tela e painel "agora"), `guide/` (EPG), `kids/` (modo infantil), `tv/` (controle remoto), `builder/` (criar canal), `header/`, `settings/` |
| `scripts/` | `build-grade.ts`, `sync-youtube.ts` (Data API), `probe.ts` (metadados sem chave, pelo player oficial), `build-pages.ts`, `build-og.ts` |
| `worker/` | Cloudflare Worker: `/time`, `/resolve`, `/videos`, `/report`, cron semanal |

## O agendador

- Cada canal tem blocos semanais (`daily`, `weekdays`, `weekend` ou dias específicos) no fuso do canal
  (`America/Sao_Paulo`). Buracos são preenchidos pelo programa `fallback`.
- Para cada dia, a ordem dos episódios de um programa é rotacionada por `hash(canal + data)`, então cada dia é
  diferente, mas igual para todo mundo.
- Dentro de um bloco, a posição é `(agora − início) mod duração total`, e daí saem o episódio e o segundo exatos.
- Os horários são calculados com `Intl.DateTimeFormat` (sem bibliotecas) e testados contra a virada do horário de
  verão de Nova York e blocos que terminam às `24:00`.

## O motor ao vivo

A cada segundo o motor pergunta ao agendador o que está no ar:

- **episódio novo** → `loadVideoById({ startSeconds, endSeconds })`, com `endSeconds` no fim do slot para a tela final
  do YouTube nunca aparecer;
- **mesmo episódio** → mede o *drift*. Anúncios não podem ser pulados, então ele corrige depois que terminam;
- **erro 100/101/150/2** → marca o vídeo como quebrado e o agendador escolhe o substituto determinístico. O erro
  **153** é configuração do site (falta o `Referer`), nunca vídeo quebrado;
- **aba oculta** → para o vídeo (nada de tocar em segundo plano). Na volta, sintoniza de novo no ponto ao vivo;
- **player com menos de 50% visível** → não começa a tocar.

## Conformidade com o YouTube (por que a UI é assim)

| Regra | Como a ChiquinhaTV cumpre |
| --- | --- |
| Nada sobre o player (RMF) | Banner do canal, número digitado, "Voltar ao vivo" e "Ativar som" ficam **ao lado/abaixo** do player. Em tela cheia o layout encolhe o vídeo e abre uma barra embaixo (*squeeze-back*). Telas próprias (consentimento, TV desligada, hora de dormir) só aparecem com o player **parado e escondido**; menus abertos colocam o player em `standby`. |
| Não impedir a pausa | O espectador pode pausar. O app mostra "Voltar ao vivo" fora do player e um link "Assistir no YouTube" no segundo atual: a limitação "só ao vivo" é explicada e há sempre uma saída para o recurso completo. |
| Consentimento e privacidade | Na primeira visita, uma tela pede aceite dos Termos do YouTube e da Política de Privacidade **antes** de criar o player. O player usa `youtube-nocookie.com`. |
| Atribuição | Título do vídeo, criador e link para o YouTube em todas as superfícies (painel, guia, TV, modo infantil). |
| Dados da API por no máximo 30 dias | O repositório guarda só curadoria (IDs + grade). Títulos e durações são gerados no deploy semanal e nunca versionados. Links compartilhados levam só IDs. |
| Sem *background play* | Aba oculta = vídeo parado. Não há Media Session nem áudio sozinho. |
| Conteúdo infantil | Modo infantil em `/kids/` (dá para marcar como *child-directed* no Search Console), sem analytics, com controle dos pais, hora de dormir e limite diário (ECA Digital, Lei 15.211/2025). |

## Decisões e alternativas descartadas

- **Playlists do player (`loadPlaylist`)** para os canais: não seguem o relógio, não informam durações e limitam a
  200 vídeos. O motor carrega sempre um vídeo por vez, calculado pelo agendador.
- **`getDuration()` como fonte de verdade**: costuma devolver 0 antes de tocar e, em lives, o tempo desde o início da
  transmissão. As durações vêm da Data API. O player só "cura" durações estimadas de canais criados pelo usuário.
- **Backend com banco de dados**: desnecessário. A grade é estática, o estado de cada pessoa fica no aparelho dela e o
  Worker só guarda a chave da API.
