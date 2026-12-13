import { cardSounds } from './card-sounds';

const catalog = document.querySelector<HTMLElement>('.catalog')!;
const cards = catalog.querySelectorAll<SVGGElement>('.record');
const matches = catalog.querySelector<HTMLElement>('.matches')!;
const results = matches.querySelectorAll<HTMLElement>('.match');
const next = catalog.querySelector<HTMLButtonElement>('.next-record')!;
const tour = catalog.querySelector<HTMLButtonElement>('.tour')!;
const play = cardSounds(catalog.querySelector<HTMLButtonElement>('.card-sound')!);
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
let current = 0;
let visible = false;
let paused = false;
let interacting = false;
let timer: number | undefined;

function schedule() {
  window.clearTimeout(timer);
  tour.hidden = reduced.matches;
  if (paused || reduced.matches || !visible || document.hidden || interacting) return;
  timer = window.setTimeout(advance, 6000);
}

function advance() {
  current = (current + 1) % results.length;
  const id = results[current].dataset.id;
  cards.forEach(card => card.toggleAttribute('data-active', card.dataset.id === id));
  results.forEach((result, i) => result.setAttribute('aria-hidden', String(i !== current)));
  schedule();
}

function setPaused(value: boolean) {
  paused = value;
  interacting = false;
  tour.toggleAttribute('data-paused', paused);
  tour.setAttribute('aria-label', paused ? 'Resume automatic playback' : 'Pause automatic playback');
  matches.setAttribute('aria-live', paused ? 'polite' : 'off');
  schedule();
}

function showNext() {
  setPaused(true);
  advance();
  void play('card');
}

next.hidden = false;
next.addEventListener('click', showNext);
catalog.querySelector('.card-file')!.addEventListener('click', showNext);
tour.addEventListener('click', () => {
  setPaused(!paused);
  void play(paused ? 'pause' : 'resume');
});
for (const event of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
  catalog.addEventListener(event, () => {
    interacting = catalog.matches(':hover, :focus-within');
    schedule();
  });
}
reduced.addEventListener('change', schedule);
document.addEventListener('visibilitychange', schedule);
new IntersectionObserver(entries => {
  visible = entries[entries.length - 1].isIntersecting;
  schedule();
}).observe(catalog);
