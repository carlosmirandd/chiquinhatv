/**
 * Strings of the printable day agenda (prefix `print.`). Imported for its side effect by agenda.ts.
 */
import { registerStrings } from '../../i18n';

registerStrings({
  pt: {
    'print.channel': (num: number, name: string) => `Canal ${num} · ${name}`,
    'print.time': 'Horário',
    'print.program': 'Programa',
    'print.creator': 'Criador',
    'print.range': (a: string, b: string) => `${a} – ${b}`,
    'print.allDay': 'Dia todo',
    'print.zone': (zone: string) => `Horários no fuso do canal: ${zone}`,
    'print.attribution': 'Vídeos do YouTube, exibidos com o player oficial',
    'print.docTitle': (channel: string, date: string) => `Programação · ${channel} · ${date}`,
    'print.empty': 'Nada programado neste dia.',
    'print.unavailable': 'A programação ainda está carregando. Tente de novo em instantes.',
    'print.notFound': 'Não encontramos esse canal na grade.',
    'print.failed': 'Não foi possível abrir a impressão neste navegador.',
    'print.kids.title': 'Minha programação',
    'print.kids.hint': 'Marque o quadradinho quando o programa acabar.',
    'print.kids.until': (time: string) => `até ${time}`,
    'print.kids.bedtime': 'Hora de dormir',
    'print.kids.empty': 'Nenhum programa neste horário.',
  },
  en: {
    'print.channel': (num: number, name: string) => `Channel ${num} · ${name}`,
    'print.time': 'Time',
    'print.program': 'Program',
    'print.creator': 'Creator',
    'print.range': (a: string, b: string) => `${a} – ${b}`,
    'print.allDay': 'All day',
    'print.zone': (zone: string) => `Times in the channel’s time zone: ${zone}`,
    'print.attribution': 'YouTube videos, shown with the official player',
    'print.docTitle': (channel: string, date: string) => `Schedule · ${channel} · ${date}`,
    'print.empty': 'Nothing scheduled on this day.',
    'print.unavailable': 'The schedule is still loading. Try again in a moment.',
    'print.notFound': 'We could not find that channel in the schedule.',
    'print.failed': 'Printing is not available in this browser.',
    'print.kids.title': 'My TV day',
    'print.kids.hint': 'Tick the box when the show is over.',
    'print.kids.until': (time: string) => `until ${time}`,
    'print.kids.bedtime': 'Bedtime',
    'print.kids.empty': 'No shows at this time.',
  },
});
