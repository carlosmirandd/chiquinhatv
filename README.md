<div align="center">

<img src="brand/logo.svg" alt="" width="112" height="112" />

# ChiquinhaTV

**TV ao vivo feita de vídeos do YouTube com curadoria.**<br/>
Ligue e já está passando algo bom. Sem cadastro, sem algoritmo, sem rastreamento.

[![CI](https://github.com/carlosmirandd/chiquinhatv/actions/workflows/ci.yml/badge.svg)](https://github.com/carlosmirandd/chiquinhatv/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Sem framework](https://img.shields.io/badge/UI-sem%20framework-e03141)
![Testes](https://img.shields.io/badge/testes-900%2B-23855a)
![Licença MIT](https://img.shields.io/badge/licen%C3%A7a-MIT-23855a)

[**Assistir**](https://carlosmirandd.github.io/chiquinhatv/) · [Arquitetura](docs/ARCHITECTURE.md) · [Tutorial de chaves](docs/SETUP.md) · [Curadoria](docs/CURADORIA.md) · [English](#english)

<img src="docs/screenshots/desktop.png" alt="ChiquinhaTV no computador: player ao vivo, painel do programa e grade de programação" width="860" />

</div>

## O que é

A ChiquinhaTV transforma vídeos do YouTube em **canais de TV linear**: cada canal tem uma grade semanal, e o que
está no ar é calculado pelo relógio. Todo mundo que sintoniza o canal 101 às 19h vê a mesma coisa, no mesmo segundo,
como na TV aberta. Dá para zapear, consultar a grade, programar lembretes, deixar as crianças assistindo com hora de
dormir e criar os próprios canais a partir de playlists.

| Modo infantil | Modo TV (controle remoto) | Celular |
| :---: | :---: | :---: |
| <img src="docs/screenshots/kids.png" alt="Modo infantil com o quadro Agora e Depois" width="280" /> | <img src="docs/screenshots/tv.png" alt="Interface de TV com navegação por setas" width="280" /> | <img src="docs/screenshots/mobile.png" alt="Versão de celular com o player fixo no topo" width="150" /> |

## Funcionalidades

**📺 TV ao vivo**
- 24 canais e 114 programas em quatro categorias (Infantil, Tecnologia, Ciência & Docs, Música & Relax), em
  português e inglês, só de canais oficiais.
- Programação determinística: o mesmo vídeo, no mesmo segundo, em qualquer aparelho, com relógio sincronizado.
- Zapping com CH+/CH−, último canal, canal aleatório e banner do canal. Número digitado sintoniza direto.
- Vídeo indisponível? A emissora troca por um substituto, o mesmo para todo mundo, sem bagunçar o resto do dia.
- Timer para desligar, legendas, tela cheia sem nada sobre o vídeo e tela que não apaga (Wake Lock).

**🗓️ Grade de programação (EPG)**
- Grade com linha do "agora", 7 dias, zoom, filtros por categoria, idioma, canais calmos e favoritos.
- Ficha do programa com episódios, próximas exibições, lembrete, exportação para a agenda (.ics / Google Agenda),
  link de compartilhamento que abre direto no horário e **programação do dia para imprimir**.
- Horários no fuso do canal ou no seu (para quem está fora de Brasília).
- Acessível por teclado e leitor de tela (padrão *grid* da WAI-ARIA), com versão em lista no celular.

**🧸 Modo infantil** (pensado também para crianças autistas) — em [`/kids/`](https://carlosmirandd.github.io/chiquinhatv/kids/)
- Quadro visual "Agora → Depois" com contagem regressiva e avisos suaves antes de cada troca.
- Hora de dormir: às 19h30 a TV passa para as cantigas de ninar e às 20h30 "desliga" sozinha até de manhã.
- Limite diário de tela, toque para continuar entre programas e saída protegida por uma conta para adultos.
- Agenda visual para imprimir e guia para travar a tela do tablet ou celular.
- Canais calmos com pouco estímulo. Nada de recompensas por assistir e nenhuma coleta de dados (ECA Digital).

**🕹️ Modo TV**
- Interface de 3 metros para Smart TVs: navegação espacial por setas, Voltar, CH±, números e teclas coloridas.
- Testador de teclas (`?debug=keys`) para controles remotos de cada fabricante.

**✨ Meus canais**
- Cole links de playlists ou vídeos e monte seu canal com grade própria.
- Compartilhe por um link compactado (só IDs, sem servidor) ou exporte em JSON.
- App instalável (PWA), com atalho de compartilhar direto do YouTube e app infantil separado.

## Como funciona

```mermaid
flowchart LR
  A["data/channels/*.json<br/>curadoria (IDs + grade)"] --> B["deploy semanal<br/>YouTube Data API"]
  B --> C["grade.json"]
  C --> D["agendador puro<br/>(canal, agora) → vídeo + segundo"]
  E["relógio sincronizado"] --> D
  D --> F["motor ao vivo<br/>1 player oficial do YouTube"]
```

- **O agendador** (`src/core/schedule.ts`) é uma função pura e testada: grade semanal + fuso do canal + horário →
  episódio e segundo exatos, com rotação diária determinística e tratamento de horário de verão.
- **O motor** (`src/player/livePlayer.ts`) mantém um único player oficial em sincronia, corrige o atraso causado
  por anúncios, para quando a aba fica oculta e pula vídeos quebrados de forma determinística.
- **O Worker** (`worker/`) guarda a chave da API, resolve playlists de quem cria canais, serve o relógio e revalida a
  grade toda semana, abrindo uma issue quando algum vídeo some.

Detalhes, decisões e alternativas descartadas: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Destaques técnicos

- **Zero framework de UI:** DOM com um helper `h()`, store observável e eventos tipados; ~24 mil linhas de
  TypeScript estrito.
- **900+ testes** (Vitest) cobrindo agendador, relógio, links compartilhados, grade, modo infantil, teclas de controle
  remoto e Worker. CI com typecheck, lint, checagem de traduções e build.
- **Sem servidor próprio para o app:** site estático no GitHub Pages; o Worker é opcional e não é um proxy aberto
  (origens permitidas, limite por IP, só endpoints específicos).
- **Dados da API com prazo de validade:** títulos e durações são gerados no deploy e nunca vão para o git; o deploy
  semanal os mantém com menos de 30 dias, como pede a política do YouTube.
- **Extras para devs:** guia em XMLTV (`guide.xml`), páginas por canal com prévia de link (Open Graph) e sitemap.

## Feito dentro das regras do YouTube

O projeto foi desenhado a partir dos Termos e das Políticas para Desenvolvedores da API do YouTube: **nada é
desenhado sobre o player** (banners, avisos e controles ficam ao lado, e a tela cheia encolhe o vídeo), a pausa nunca
é bloqueada (há um botão "Pausar / Continuar ao vivo"), há sempre um link "Assistir no YouTube" no segundo atual (no
modo infantil, atrás da trava dos pais), o player só é criado depois do aceite dos
termos, usa `youtube-nocookie.com`, não toca em segundo plano e os dados da API não ficam guardados por mais de 30
dias. Tudo está na tabela de [conformidade](docs/ARCHITECTURE.md#conformidade-com-o-youtube-por-que-a-ui-é-assim).

## Rodando localmente

Requisitos: Node 20+.

```bash
npm install
cp .env.example .env        # coloque sua YOUTUBE_API_KEY (veja docs/SETUP.md)
npm run grade:sync          # ou, sem chave: npm run grade:probe
npm run grade:build
npm run dev                 # http://localhost:5173
```

Atalhos úteis para testar: `?modo=kids`, `/kids/`, `?tv=1`, `?canal=101`, `?debug=keys` e
`?t=2026-12-03T20:25:00-03:00` (simula outro horário para ver a grade andar; só em desenvolvimento ou num build com
`VITE_DEMO_CLOCK=1`, e nunca no modo infantil, que sempre segue o relógio real).

Os atalhos de uma tecla (letras, números, `?`) podem ser desligados em Configurações › App › "Atalhos de uma tecla".
No modo TV eles ficam sempre ligados, por causa dos números do controle remoto.

| Comando | O que faz |
| --- | --- |
| `npm test` | Testes (Vitest) do agendador, relógio, links, grade, modo infantil, teclas e Worker |
| `npm run typecheck` | TypeScript estrito no app e no Worker |
| `npm run lint` | ESLint |
| `npm run i18n:check` | Toda chave de texto usada existe em pt e en |
| `npm run grade:check` | Valida a curadoria |
| `npm run grade:sync` | Atualiza títulos, durações e disponibilidade pela YouTube Data API (precisa da chave) |
| `npm run grade:probe` | Sem chave de API: lê títulos e durações pelo player oficial (só desenvolvimento) |
| `npm run build` | Grade + app + páginas por canal + `guide.xml` (XMLTV) |
| `npm run build:app` | Só o app (sem dados do YouTube, como no CI): pula páginas por canal e `guide.xml` se não houver grade |
| `npm run worker:dev` / `worker:deploy` | Worker local / publicar na Cloudflare |

Para publicar (GitHub Pages + chave da API + Worker), siga o [tutorial de chaves](docs/SETUP.md).

## Stack

TypeScript estrito · Vite · sem framework de UI (DOM + store observável + eventos tipados) · YouTube IFrame Player
API · Cloudflare Workers · GitHub Actions + Pages · Vitest · Zod.

## Estrutura

```
src/core      agendador, fusos, relógio            src/ui/guide    grade (EPG)
src/player    motor ao vivo                        src/ui/kids     modo infantil
src/data      grade, canais do usuário, links      src/ui/tv       controle remoto e modo TV
src/ui/player tela e painel "agora"                src/ui/builder  criar canal
data/         curadoria dos canais                 worker/         Cloudflare Worker
scripts/      build da grade, sync, páginas        docs/           arquitetura, tutorial, curadoria
```

## Créditos

Os vídeos pertencem aos seus criadores e são exibidos pelo player oficial do YouTube, com atribuição em todas as telas
(e link para o YouTube; no modo infantil, o link fica atrás da trava dos pais). A ChiquinhaTV não é afiliada ao
YouTube nem ao Google.

---

## English

**ChiquinhaTV** turns curated YouTube videos into **linear TV channels**: every channel has a weekly schedule, and
what is on air is a pure function of the clock, so everyone tuned to channel 101 at 7 pm sees the same second of the
same video. It has an accessible TV guide (EPG) with printable day schedules, a kids mode designed with autistic
children in mind (now/next visual schedule, bedtime that switches to lullabies and then turns the TV off, daily
limits, parental gate), a 10-foot TV mode for remote controls, user-created channels shared through compressed links,
and an installable PWA. No signup, no algorithm, no tracking.

Built with strict TypeScript and Vite and no UI framework, on the official YouTube IFrame Player API, with 900+ unit
tests. A Cloudflare Worker holds the API key, and GitHub Actions rebuilds the schedule weekly. The design follows the
YouTube API Terms and Developer Policies: nothing is drawn over the player, pausing is never blocked, a "Watch on
YouTube" link is always available (behind the parental gate in kids mode), consent comes before the player loads,
playback stops in the background, and API
data is never kept longer than 30 days. See [ARCHITECTURE.md](docs/ARCHITECTURE.md) and the
[setup guide](docs/SETUP.md) (Portuguese).

## Licença

[MIT](LICENSE) para o código. A foto da Chiquinha usada na logo (`brand/logo.svg`, `public/icons/` e
`public/og-image.png`) não é de autoria deste projeto e não está coberta pela licença MIT: os direitos pertencem aos
seus titulares. O nome ChiquinhaTV não está licenciado para uso como marca de outro produto.
