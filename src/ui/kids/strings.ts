/**
 * Kids-mode strings (PT-BR + EN). Imported once for its side effect by kids.ts.
 * Tone: warm and short for the child-facing strip; clear and respectful for the parent sheets.
 */
import { registerStrings } from '../../i18n';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

registerStrings({
  pt: {
    // Strip (child-facing)
    'kids.strip.label': 'Agora e depois',
    'kids.strip.now': 'Agora',
    'kids.strip.next': 'Depois',
    'kids.strip.at': (time: string) => `às ${time}`,
    'kids.strip.left': (min: number) => {
      if (min <= 1) return 'Falta menos de 1 minuto';
      if (min < 60) return `Faltam ${min} minutos`;
      const h = Math.floor(min / 60);
      const m = min % 60;
      const hours = `${h} ${plural(h, 'hora', 'horas')}`;
      return m ? `Faltam ${hours} e ${m} ${plural(m, 'minuto', 'minutos')}` : `Faltam ${hours}`;
    },
    'kids.strip.unit.min': 'min',
    'kids.strip.unit.h': 'h',
    'kids.strip.credit': (creator: string) => (creator ? `Vídeo do YouTube · ${creator}` : 'Vídeo do YouTube'),
    'kids.strip.nothing': 'Já já começa',
    'kids.strip.nothingText': 'A programação volta daqui a pouco.',
    'kids.strip.noChannels': 'Ainda não há canais infantis por aqui.',
    'kids.strip.adults': 'Para adultos',
    'kids.strip.adultsAria': 'Para adultos: área dos pais, protegida por uma conta',
    'kids.rest.bedtimeTitle': 'Hora de dormir',
    'kids.rest.bedtimeText': 'A TV também foi descansar.',
    'kids.rest.wake': (time: string) => `A TV volta às ${time}`,
    'kids.rest.wakeText': 'Bom descanso!',
    'kids.rest.limitTitle': 'Hora de brincar',
    'kids.rest.limitText': 'O tempo de TV de hoje acabou.',
    'kids.rest.tomorrow': 'Amanhã tem mais',
    'kids.rest.tomorrowText': 'A TV volta amanhã.',
    'kids.cue.nextSoon': (title: string) => `Daqui a pouco vem ${title}`,
    'kids.cue.nextNow': (title: string) => `Já já vem ${title}`,
    'kids.cue.genericProgram': 'outro programa',
    'kids.cue.winddown': 'Hora de desacelerar. Agora é tempo de coisas calminhas.',
    'kids.cue.bedtimeSoon': 'Daqui a pouco a TV vai dormir.',
    'kids.cue.bedtimeNow': 'A TV já vai dormir. Boa noite!',

    // Parental gate
    'kids.gate.title': 'Para adultos',
    'kids.gate.hint': 'Resolva a conta para continuar.',
    'kids.gate.question': (a: number, b: number, c: number) => `Quanto é ${a} × ${b} + ${c}?`,
    'kids.gate.questionAria': (a: number, b: number, c: number) => `Quanto é ${a} vezes ${b} mais ${c}?`,
    'kids.gate.answer': 'Resposta',
    'kids.gate.answerEmpty': 'Resposta: vazia',
    'kids.gate.answerValue': (v: string) => `Resposta: ${v}`,
    'kids.gate.keypad': 'Teclado numérico',
    'kids.gate.delete': 'Apagar',
    'kids.gate.ok': 'OK',
    'kids.gate.okAria': 'OK, confirmar resposta',
    'kids.gate.wrong': (left: number) =>
      `Não é isso. Tente esta nova conta — ${plural(left, 'resta 1 tentativa', `restam ${left} tentativas`)}.`,
    'kids.gate.locked': (s: number) =>
      `Muitas tentativas. Tente de novo em ${s < 60 ? `${s} s` : `${Math.ceil(s / 60)} min`}.`,
    'kids.gate.unlocked': 'Pronto, pode tentar de novo.',

    // Parent menu
    'kids.menu.title': 'Área dos pais',
    'kids.menu.intro': 'Daqui você controla o modo infantil.',
    'kids.menu.today': 'Tempo de TV hoje',
    'kids.menu.usedOf': (used: number, limit: number) => `${used} de ${limit} min`,
    'kids.menu.used': (used: number) => `${used} min · sem limite diário`,
    'kids.menu.remaining': (n: number) => (n <= 0 ? 'acabou por hoje' : `${plural(n, 'resta 1 min', `restam ${n} min`)}`),
    'kids.menu.bedtime': 'Hora de dormir',
    'kids.menu.bedtimeOff': 'Desativada',
    'kids.menu.bedtimeTimes': (w: string, o: string, k: string) => `Desacelera ${w} · desliga ${o} · volta ${k}`,
    'kids.menu.bedtimePaused': (time: string) => `Pausada até ${time}`,
    'kids.menu.pause': (time: string) => `Pular hoje (até ${time})`,
    'kids.menu.resume': 'Reativar agora',
    'kids.menu.powerOn': 'Ligar a TV agora',
    'kids.menu.powerOnBedtime': (time: string) => `A hora de dormir fica pausada até ${time}.`,
    'kids.menu.powerOnLimit': 'Libera mais 15 minutos de TV hoje.',
    'kids.menu.powerOnHold': 'Continua para o próximo programa.',
    'kids.menu.powerOnOther': 'Volta para a programação ao vivo.',
    'kids.menu.settings': 'Configurações infantis',
    'kids.menu.exit': 'Sair do modo infantil',
    'kids.menu.enter': 'Ativar modo infantil',
    'kids.menu.print': 'Imprimir agenda de hoje',
    'kids.menu.lockHelp': 'Como travar a tela',
    'kids.menu.privacy': 'Tudo fica só neste aparelho. Nada é enviado para a internet.',

    // Settings
    'kids.settings.title': 'Configurações infantis',
    'kids.settings.bedtime': 'Hora de dormir',
    'kids.settings.bedtimeOn': 'Ativar hora de dormir',
    'kids.settings.bedtimeHint':
      'No horário de desacelerar, a TV muda para um canal calminho. No horário de desligar, mostra uma tela de boa-noite e só volta no horário de acordar.',
    'kids.settings.windDownAt': 'Desacelerar às',
    'kids.settings.offAt': 'Desligar às',
    'kids.settings.wakeAt': 'Voltar às',
    'kids.settings.channel': 'Canal para desacelerar',
    'kids.settings.channelMissing': (id: string) => `${id} (indisponível)`,
    'kids.settings.issue.invalid': 'Preencha os três horários.',
    'kids.settings.issue.same': 'O horário de voltar precisa ser diferente do horário de desligar.',
    'kids.settings.issue.order': 'Os horários precisam seguir a ordem: desacelerar, desligar e depois voltar.',
    'kids.settings.limit': 'Tempo de TV por dia',
    'kids.settings.limitOff': 'Sem limite',
    'kids.settings.limitHint':
      'Conta só enquanto um vídeo está passando no modo infantil. Quando o tempo acaba, a TV avisa com calma e volta no dia seguinte.',
    'kids.settings.usedToday': (n: number) => `Hoje: ${n} min assistidos.`,
    'kids.settings.routine': 'Rotina',
    'kids.settings.tap': 'Pedir um toque entre programas',
    'kids.settings.tapHint': 'Quando um programa termina, a TV espera um toque para continuar. Nada de reprodução automática sem fim.',
    'kids.settings.cues': 'Avisos de transição',
    'kids.settings.cuesHint':
      'Avisos calmos 5 minutos e 1 minuto antes de trocar de programa e antes de dormir, para a criança se preparar para a mudança.',
    'kids.settings.guidance': 'Sobre as recomendações',
    'kids.settings.guidanceText':
      'A Sociedade Brasileira de Pediatria (manual “Menos Telas, Mais Saúde”) orienta evitar telas antes dos 2 anos, limitar a até 1 hora por dia dos 2 aos 5 anos e a 1–2 horas dos 6 aos 10 anos, sempre com supervisão, e desligar as telas 1 a 2 horas antes de dormir. Estes ajustes ajudam a seguir essas orientações, mas não substituem a conversa com o pediatra.',
    'kids.settings.zoneChanged': (saved: string, device: string) =>
      `Os horários e o tempo de TV seguem o fuso ${saved}, mas este aparelho está em ${device}. Ao salvar, eles passam a seguir o fuso deste aparelho.`,
    'kids.settings.privacy': 'Estas configurações ficam salvas só neste aparelho.',
    'kids.settings.saved': 'Configurações infantis salvas.',

    // Toasts
    'kids.toast.exited': 'Modo infantil desligado.',
    'kids.toast.entered': 'Modo infantil ligado.',
    'kids.toast.bedtimePaused': (time: string) => `Hora de dormir pausada até ${time}.`,
    'kids.toast.bedtimeResumed': 'Hora de dormir reativada.',
    'kids.toast.bonus': 'Mais 15 minutos de TV liberados.',
  },
  en: {
    'kids.strip.label': 'Now and next',
    'kids.strip.now': 'Now',
    'kids.strip.next': 'Next',
    'kids.strip.at': (time: string) => `at ${time}`,
    'kids.strip.left': (min: number) => {
      if (min <= 1) return 'Less than a minute left';
      if (min < 60) return `${min} minutes left`;
      const h = Math.floor(min / 60);
      const m = min % 60;
      const hours = `${h} ${plural(h, 'hour', 'hours')}`;
      return m ? `${hours} and ${m} ${plural(m, 'minute', 'minutes')} left` : `${hours} left`;
    },
    'kids.strip.unit.min': 'min',
    'kids.strip.unit.h': 'h',
    'kids.strip.credit': (creator: string) => (creator ? `YouTube video · ${creator}` : 'YouTube video'),
    'kids.strip.nothing': 'Starting soon',
    'kids.strip.nothingText': 'The shows are back in a little while.',
    'kids.strip.noChannels': 'There are no kids channels here yet.',
    'kids.strip.adults': 'For grown-ups',
    'kids.strip.adultsAria': "For grown-ups: parents' area, protected by a question",
    'kids.rest.bedtimeTitle': 'Bedtime',
    'kids.rest.bedtimeText': 'The TV went to rest too.',
    'kids.rest.wake': (time: string) => `The TV is back at ${time}`,
    'kids.rest.wakeText': 'Sleep well!',
    'kids.rest.limitTitle': 'Play time',
    'kids.rest.limitText': "Today's TV time is over.",
    'kids.rest.tomorrow': 'More tomorrow',
    'kids.rest.tomorrowText': 'The TV is back tomorrow.',
    'kids.cue.nextSoon': (title: string) => `${title} is coming up soon`,
    'kids.cue.nextNow': (title: string) => `${title} is about to start`,
    'kids.cue.genericProgram': 'Another show',
    'kids.cue.winddown': 'Time to slow down. Calm things now.',
    'kids.cue.bedtimeSoon': 'The TV will go to sleep soon.',
    'kids.cue.bedtimeNow': 'The TV is going to sleep. Good night!',

    'kids.gate.title': 'For grown-ups',
    'kids.gate.hint': 'Solve this to continue.',
    'kids.gate.question': (a: number, b: number, c: number) => `What is ${a} × ${b} + ${c}?`,
    'kids.gate.questionAria': (a: number, b: number, c: number) => `What is ${a} times ${b} plus ${c}?`,
    'kids.gate.answer': 'Answer',
    'kids.gate.answerEmpty': 'Answer: empty',
    'kids.gate.answerValue': (v: string) => `Answer: ${v}`,
    'kids.gate.keypad': 'Number pad',
    'kids.gate.delete': 'Delete',
    'kids.gate.ok': 'OK',
    'kids.gate.okAria': 'OK, confirm answer',
    'kids.gate.wrong': (left: number) => `Not quite. Try this new one — ${plural(left, '1 attempt left', `${left} attempts left`)}.`,
    'kids.gate.locked': (s: number) => `Too many attempts. Try again in ${s < 60 ? `${s} s` : `${Math.ceil(s / 60)} min`}.`,
    'kids.gate.unlocked': 'All set, you can try again.',

    'kids.menu.title': "Parents' area",
    'kids.menu.intro': 'Control kids mode from here.',
    'kids.menu.today': 'TV time today',
    'kids.menu.usedOf': (used: number, limit: number) => `${used} of ${limit} min`,
    'kids.menu.used': (used: number) => `${used} min · no daily limit`,
    'kids.menu.remaining': (n: number) => (n <= 0 ? 'used up for today' : `${n} min left`),
    'kids.menu.bedtime': 'Bedtime',
    'kids.menu.bedtimeOff': 'Off',
    'kids.menu.bedtimeTimes': (w: string, o: string, k: string) => `Wind-down ${w} · off ${o} · back ${k}`,
    'kids.menu.bedtimePaused': (time: string) => `Paused until ${time}`,
    'kids.menu.pause': (time: string) => `Skip tonight (until ${time})`,
    'kids.menu.resume': 'Resume now',
    'kids.menu.powerOn': 'Turn the TV on now',
    'kids.menu.powerOnBedtime': (time: string) => `Bedtime is paused until ${time}.`,
    'kids.menu.powerOnLimit': 'Grants 15 more minutes of TV today.',
    'kids.menu.powerOnHold': 'Goes on to the next show.',
    'kids.menu.powerOnOther': 'Goes back to the live schedule.',
    'kids.menu.settings': 'Kids settings',
    'kids.menu.exit': 'Exit kids mode',
    'kids.menu.enter': 'Turn on kids mode',
    'kids.menu.print': "Print today's schedule",
    'kids.menu.lockHelp': 'How to lock the screen',
    'kids.menu.privacy': 'Everything stays on this device. Nothing is sent over the internet.',

    'kids.settings.title': 'Kids settings',
    'kids.settings.bedtime': 'Bedtime',
    'kids.settings.bedtimeOn': 'Turn on bedtime',
    'kids.settings.bedtimeHint':
      'At wind-down time the TV switches to a calm channel. At off time it shows a good-night screen and only comes back at wake time.',
    'kids.settings.windDownAt': 'Wind down at',
    'kids.settings.offAt': 'Turn off at',
    'kids.settings.wakeAt': 'Back on at',
    'kids.settings.channel': 'Wind-down channel',
    'kids.settings.channelMissing': (id: string) => `${id} (unavailable)`,
    'kids.settings.issue.invalid': 'Fill in all three times.',
    'kids.settings.issue.same': 'The back-on time must differ from the off time.',
    'kids.settings.issue.order': 'Times must follow the order: wind down, turn off, then back on.',
    'kids.settings.limit': 'Daily TV time',
    'kids.settings.limitOff': 'No limit',
    'kids.settings.limitHint':
      'Only counts while a video is playing in kids mode. When time is up, the TV says so calmly and comes back the next day.',
    'kids.settings.usedToday': (n: number) => `Today: ${n} min watched.`,
    'kids.settings.routine': 'Routine',
    'kids.settings.tap': 'Ask for a tap between shows',
    'kids.settings.tapHint': 'When a show ends, the TV waits for a tap to continue. No endless autoplay.',
    'kids.settings.cues': 'Transition cues',
    'kids.settings.cuesHint': 'Calm notices 5 minutes and 1 minute before a show changes and before bedtime, so your child can get ready for the change.',
    'kids.settings.guidance': 'About the guidance',
    'kids.settings.guidanceText':
      'The Brazilian Society of Pediatrics (SBP, “Menos Telas, Mais Saúde”) advises avoiding screens before age 2, up to 1 hour a day from 2 to 5 and 1–2 hours from 6 to 10, always with supervision, and switching screens off 1 to 2 hours before sleep. These settings help you follow that guidance; they do not replace your pediatrician’s advice.',
    'kids.settings.zoneChanged': (saved: string, device: string) =>
      `Bedtime and TV time follow ${saved}, but this device is set to ${device}. Saving makes them follow this device's time zone.`,
    'kids.settings.privacy': 'These settings are saved on this device only.',
    'kids.settings.saved': 'Kids settings saved.',

    'kids.toast.exited': 'Kids mode is off.',
    'kids.toast.entered': 'Kids mode is on.',
    'kids.toast.bedtimePaused': (time: string) => `Bedtime paused until ${time}.`,
    'kids.toast.bedtimeResumed': 'Bedtime is back on.',
    'kids.toast.bonus': '15 more minutes of TV granted.',
  },
});
