# Curadoria: como montar um canal

Cada canal é um arquivo em `data/channels/<número>-<id>.json`. O arquivo guarda **só curadoria**: nomes, horários e
IDs de playlists e vídeos do YouTube. Títulos, durações e disponibilidade dos vídeos vêm da API do YouTube na hora do
deploy (`npm run grade:sync`) e nunca vão para o git (a política do YouTube limita esses dados a 30 dias).

## Exemplo

```jsonc
{
  "id": "ciencia-curiosa",            // kebab-case, único
  "number": 302,                      // infantil 101–199 · tecnologia 201–299 · ciência 301–399 · música 401–499
  "name": { "pt": "Ciência Curiosa", "en": "Curious Science" },
  "description": { "pt": "…", "en": "…" },
  "lang": "pt",                       // pt | en | multi
  "category": "science",              // kids | tech | science | music
  "timezone": "America/Sao_Paulo",    // fuso IANA em que a grade é escrita
  "tags": ["calm"],                   // kids · calm · tea · bedtime · live
  "fallback": "cc_docs",              // programa que preenche qualquer buraco da grade
  "schedule": [
    { "days": "weekdays", "start": "06:00", "end": "12:00", "program": "cc_manha" },
    { "days": "weekdays", "start": "12:00", "end": "24:00", "program": "cc_docs" },
    { "days": "weekend",  "start": "00:00", "end": "24:00", "program": "cc_docs" }
  ],
  "programs": {
    "cc_manha": {
      "title": { "pt": "Manhã Curiosa", "en": "Curious Morning" },
      "description": { "pt": "…", "en": "…" },
      "creator": "Nome do canal no YouTube",
      "creatorUrl": "https://www.youtube.com/@canal",
      "sources": [
        { "type": "playlist", "id": "PLxxxxxxxxxxxxxxxx", "title": "nome da playlist (anotação)" },
        { "type": "video", "id": "dQw4w9WgXcQ" }
      ],
      "filter": { "minSeconds": 120, "maxSeconds": 3600 },  // descarta Shorts, teasers e vídeos longos demais
      "exclude": ["IDdeUmVideo"]                            // tira um vídeo específico de uma playlist
    }
  }
}
```

## Regras que o `npm run grade:check` valida

- `id` e `number` únicos. IDs de programa (`snake_case`) únicos no projeto inteiro: use um prefixo do canal (`cc_`).
- Blocos não cruzam a meia-noite: termine em `24:00` e recomece em `00:00`.
- Os blocos de cada dia devem cobrir as 24 h. Se sobrar buraco, o `fallback` preenche (e o check avisa).
- Todo programa precisa de pelo menos uma fonte. Depois do `grade:sync`, precisa ter ao menos um vídeo tocável.
- Fuso horário IANA válido.

## Critérios de curadoria

- **Só conteúdo que permite incorporação** (o `grade:sync` descarta o que não permite: vídeo privado, removido,
  bloqueado no Brasil ou com restrição de idade).
- **Canais oficiais dos criadores**, nunca reuploads.
- **Infantil:** ritmo calmo, sem gritos, sem cortes frenéticos e sem *unboxing*/publicidade disfarçada. Para os canais
  com a tag `calm`/`tea`: poucos estímulos, transições suaves, volume estável e nada de flashes.
- **Hora de dormir (`bedtime`):** cantigas e sons suaves, sem vozes agitadas. É para onde o modo infantil muda no
  "desacelerar".
- Prefira playlists grandes (≥ 2 h de conteúdo por programa) para o dia não repetir.

## Fluxo

```bash
npm run grade:check          # valida a curadoria (não precisa de chave)
npm run grade:sync           # busca títulos/durações na YouTube Data API (YOUTUBE_API_KEY no .env)
npm run grade:probe          # alternativa sem chave, local: lê pelo player oficial em http://127.0.0.1:5199
npm run grade:build          # gera public/grade.json
npm run dev
```

O deploy semanal do GitHub Actions roda `grade:sync` + `grade:build` sozinho. O cron do Worker revalida os vídeos
toda segunda-feira e abre uma issue quando algum sai do ar.
