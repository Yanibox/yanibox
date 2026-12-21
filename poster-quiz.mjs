const rounds = [
  ['Кубик, из-под которого лезет лист папоротника.', 'M12 37L32 26 53 37V58L32 69 12 58ZM12 37l20 11 21-11M32 48v21M50 32Q60 11 84 9Q83 32 61 39M52 42q10-15 24-26', [
    'Дети находят настолку с планом дома. Каждая клетка ведёт в новую комнату, которой вчера ещё не было.',
    'Бросок кубика затягивает мальчика в джунгли. Много лет спустя двое детей продолжают его партию.',
    'Трое друзей покупают настолку на барахолке. В коробке лежит ключ, а правила подсказывают, к какой двери он подходит.'
  ], 1, '«Джуманджи» (1995)'],
  ['Ряд одинаковых домиков и одно облако на нитке.', 'M45 2V12M34 22Q27 20 34 14Q41 6 53 15Q67 12 59 22ZM5 49l13-12 13 12v17H5ZM35 49l13-12 13 12v17H35ZM65 49l13-12 13 12v17H65Z', [
    'В тихом городке повторяется один и тот же день. Меняется только выпуск местных новостей.',
    'Мэр нанимает актёров для рекламы посёлка. После съёмок соседи так вживаются в роли, что не хотят разъезжаться.',
    'Мужчина уверен, что просто живёт в тихом городке. А другие уже много лет смотрят его жизнь по телевизору.'
  ], 2, '«Шоу Трумана» (1998)'],
  ['Конверт из-под сугроба и деревянная звезда.', 'M8 62Q23 45 45 53T86 56M11 35l38-7 5 21M11 35l4 21M11 35l22 10 16-17M67 10l4 10 11 1-8 7 2 11-9-5-10 5 3-11-8-7 11-1Z', [
    'Почтальон знакомится с нелюдимым мастером игрушек. Их затея с подарками понемногу меняет весь городок.',
    'Мастер прячет приглашения в деревянных игрушках. Почтальон замечает, что все они ведут на заброшенный вокзал.',
    'Метель возвращает письма отправителям. Почтальон помогает соседям сказать вслух то, что они решались написать только на бумаге.'
  ], 0, '«Клаус» (2019)']
];
const letters = ['А', 'Б', 'В'];
function node(tag, text = '') {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
function drawing(data) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  for (const [k,v] of Object.entries({ viewBox: '0 0 96 72', width: '96', height: '72', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k,v);
  for (const [k,v] of Object.entries({ d: data, fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(k,v);
  svg.append(path);
  return svg;
}
function mount(root) {
  const heading = node('h3');
  heading.tabIndex = -1;
  const picture = node('div');
  const clue = node('p');
  clue.className = 'muted';
  const choices = node('ol');
  choices.setAttribute('aria-label','Варианты сюжета');
  const result = node('p');
  result.setAttribute('role','status');
  result.setAttribute('aria-atomic','true');
  const next = node('button');
  next.className = 'primary';
  next.type = 'button';
  let i = 0;
  let answered = false;
  function show(focus) {
    const [hint, art, options, correct, title] = rounds[i];
    answered = false;
    heading.textContent = 'Постер ' + (i + 1) + ' из ' + rounds.length;
    picture.replaceChildren(drawing(art));
    clue.textContent = 'Улика: ' + hint;
    result.textContent = '';
    next.hidden = true;
    const buttons = options.map((text, index) => {
      const button = node('button', letters[index] + '. ' + text);
      button.type = 'button';
      button.addEventListener('click', () => {
        if (answered) return;
        answered = true;
        for (const option of buttons) {
          option.setAttribute('aria-disabled','true');
          if (option !== button) option.tabIndex = -1;
        }
        next.textContent = i + 1 < rounds.length ? 'Следующий постер' : 'Сыграть ещё раз';
        next.hidden = false;
        result.textContent = (index === correct ? 'Угадал! ' : 'Не угадал. ') + 'Ответ: ' + letters[correct] + ', ' + title + '.';
      });
      return button;
    });
    choices.replaceChildren(...buttons.map(button => { const li = node('li'); li.append(button); return li; }));
    if (focus) heading.focus();
  }
  next.addEventListener('click', () => { i = (i + 1) % rounds.length; show(true); });
  root.append(heading,picture,clue,choices,result,next);
  show(false);
  root.closest('details').hidden = false;
}
document.querySelectorAll('[data-poster-quiz]').forEach(mount);
