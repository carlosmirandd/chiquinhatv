import { describe, expect, it } from 'vitest';
import { agendaChannelId, lockHelpUrl } from './parentMenuLogic';

interface Ch {
  id: string;
  kids: boolean;
}

const channels: Ch[] = [
  { id: 'noticias', kids: false },
  { id: 'desenhos', kids: true },
  { id: 'chiquinha-kids', kids: true },
  { id: 'cantigas-ninar', kids: true },
];
const isKids = (c: Ch) => c.kids;

describe('agendaChannelId', () => {
  it('prints the tuned kids channel', () => {
    expect(agendaChannelId('cantigas-ninar', channels, isKids, 'chiquinha-kids')).toBe('cantigas-ninar');
    expect(agendaChannelId('desenhos', channels, isKids, 'chiquinha-kids')).toBe('desenhos');
  });

  it('falls back to the default kids channel when the tuned one is not a kids channel (or nothing is tuned)', () => {
    expect(agendaChannelId('noticias', channels, isKids, 'chiquinha-kids')).toBe('chiquinha-kids');
    expect(agendaChannelId(null, channels, isKids, 'chiquinha-kids')).toBe('chiquinha-kids');
    expect(agendaChannelId('sumiu', channels, isKids, 'chiquinha-kids')).toBe('chiquinha-kids');
  });

  it('then to the first kids channel, and to null when there is none', () => {
    expect(agendaChannelId('noticias', channels, isKids, 'nao-existe')).toBe('desenhos');
    expect(agendaChannelId('noticias', channels.slice(0, 1), isKids, 'chiquinha-kids')).toBeNull();
    expect(agendaChannelId(null, [], isKids, 'chiquinha-kids')).toBeNull();
  });
});

describe('lockHelpUrl', () => {
  it('points at the root page from the /kids/ entry and from ?modo=kids', () => {
    expect(lockHelpUrl('pt', 'https://u.github.io/chiquinhatv/kids/')).toBe('https://u.github.io/chiquinhatv/travar-tela.html');
    expect(lockHelpUrl('pt', 'https://u.github.io/chiquinhatv/kids/index.html?canal=101')).toBe(
      'https://u.github.io/chiquinhatv/travar-tela.html',
    );
    expect(lockHelpUrl('pt', 'https://u.github.io/chiquinhatv/?modo=kids&canal=101#guide')).toBe(
      'https://u.github.io/chiquinhatv/travar-tela.html',
    );
    expect(lockHelpUrl('pt', 'http://localhost:5173/kids/')).toBe('http://localhost:5173/travar-tela.html');
  });

  it('opens the English half in English', () => {
    expect(lockHelpUrl('en', 'https://u.github.io/chiquinhatv/kids/')).toBe('https://u.github.io/chiquinhatv/travar-tela.html#en');
  });
});
