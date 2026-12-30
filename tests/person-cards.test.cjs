const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Review = require('../public/review');
const code = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

// Синтетичні дані: жодних справжніх людей.
function app() {
  const nodes = new Map();
  function el(id) {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, style: { setProperty() {} }, classList: { toggle() {}, add() {}, remove() {} }, clientWidth: 1100, clientHeight: 800,
      setAttribute() {}, addEventListener() {}, querySelector: el, querySelectorAll: () => [], dataset: {} });
    return nodes.get(id);
  }
  const ctx = vm.createContext({ document: { documentElement: el('html'), querySelector: el, addEventListener() {}, querySelectorAll: () => [] },
    URL, window: { RodovidReview: Review, RODOVID_STATIC: { people: [] }, addEventListener() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout() {}, clearTimeout() {}, requestAnimationFrame: f => f(), console, performance });
  vm.runInContext(code, ctx);
  // Значення з vm мають чужі прототипи, тому переносимо їх через JSON.
  return (name, ...args) => JSON.parse(vm.runInContext(`JSON.stringify(${name}(...${JSON.stringify(args)}) ?? null)`, ctx));
}

const line = { title: 'Метрика', url: 'https://example.org/1.jpg', locator: 'рядок 1', translation: 'перший', crop: '0,0,10,10,100,100' };
const who = { email_verified: true, email: 'reviewer@example.test', name: 'Reviewer', sub: 's' };

test('one scan is one card; different rows stay; exact copies collapse onto the confirmed one', () => {
  const run = app();
  const copy = { ...line, title: 'Для зіставлення · Метрика', url: 'http://example.org/1.jpg' };
  const p = { id: 'p', documents: [line, copy, { ...line, locator: 'рядок 2', translation: 'другий' }, { title: 'Інший', url: 'https://example.org/2.jpg' }] };
  p.verification = JSON.stringify(Review.documentRecord(p, copy, who, 'confirm'));
  const before = JSON.stringify(p);
  const groups = run('documentGroups', p);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].lines.map(l => [l.i, l.copies]), [[1, 1], [2, 0]]);
  assert.equal(groups[0].confirmed, 1);
  const html = run('documentSection', p);
  assert.equal(html.match(/class="scan-frame"/g).length, 2);
  assert.match(html, /Перевірено 1 із 2/);
  assert.equal(JSON.stringify(p), before);
});

test('a page link and its scan image are one source; candidates keep every citing line', () => {
  const run = app();
  const p = { id: 'p', documents: [{ title: 'А', url: 'https://example.org/page', image: 'https://example.org/3.jpg' }, { title: 'Б', url: 'https://example.org/3.jpg' }, { title: 'В', url: 'https://example.org/page/' }],
    biography: 'Народження https://example.org/3.jpg\nШлюб https://example.org/4.jpg\nМожливо смерть https://example.org/4.jpg' };
  assert.equal(run('documentGroups', p).length, 1);
  const candidates = run('candidateDocs', p);
  assert.equal(candidates.length, 1);
  assert.match(candidates[0].evidence, /Шлюб[\s\S]*смерть/);
  assert.match(run('documentSection', p), /Кандидат[\s\S]*Припущення/);
});

test('saving the editor untouched keeps records byte-equal, so confirmations survive', () => {
  const run = app();
  const original = { title: ' Метрика ', url: 'https://example.org/1.jpg', transcription: 'a\r\nb', contextLabel: 'extra' };
  const form = { title: 'Метрика', reference: '', url: 'https://example.org/1.jpg', transcription: 'a\nb', status: 'review' };
  assert.deepEqual(run('mergeRecord', original, form), original);
  assert.equal(Review.documentFingerprint(run('mergeRecord', original, form)), Review.documentFingerprint(original));
  assert.equal(run('mergeRecord', original, { ...form, status: 'confirmed' }).status, 'confirmed');
  assert.equal('url' in run('mergeRecord', original, { ...form, url: '' }), false);
  const place = { houseId: '240' };
  assert.deepEqual(run('mergeRecord', place, { houseId: '240', title: 'Городок', lat: '49.7', lng: '23.6', radius: '40', period: '', status: 'review' }), place);
});

test('biography parser: explanation and archive reference per URL, one source per URL, text untouched', () => {
  const run = app();
  const scan = n => `https://archium.tsdial.archives.gov.ua/static/files/100/${n}.jpg`;
  const fs1 = 'https://www.familysearch.org/ark:/61903/3:1:TEST-0001?view=explore&lang=en';
  const biography = [
    'Вступ без джерел.',
    `ЦДІАЛ України, ф. 201, оп. 4а, спр. 1000, зобр. 12. Село, народження 1890, с. 5, Ivan. ${scan(1)}`,
    `Власне народження підтверджено. Батьки Петро і Марія, рільники. ${scan(2)} Хресні Іван і Анна.`,
    `Повторне читання: шлюб 1888 року. ${scan(3)} ; ${fs1}. Це узгоджується з іншими записами.`,
    '',
    'ЦДІАЛ України, м. Львів, ф. 201, оп. 4а.',
    'Спр. 2000, зображення 77, с. 9, праворуч другий рядок, Анна, 1850.',
    scan(4),
    'Спр. 2001, зображення 78.',
    scan(5).replace('https:', 'http:'),
    '',
    `Той самий скан ще раз (201/4а/2001 к.78 ${scan(5)}). Окремо FamilySearch DGS 123, зобр.4/9: ${fs1.replace('lang=en', 'lang=uk')}`,
    'Мапа https://www.google.com/maps/search/?api=1&query=1,2 не є джерелом.'
  ].join('\n');
  const p = { id: 'p', biography };
  const docs = run('legacySources', p);
  assert.equal(p.biography, biography);
  assert.deepEqual(docs.map(d => d.url), [scan(1), scan(2), scan(3), fs1, scan(4), scan(5).replace('https:', 'http:')]);
  const [d1, d2, d3, f, d4, d5] = docs;
  assert.equal(d1.title, 'ЦДІАЛ 201/4а/1000 · зобр. 12');
  assert.equal(d1.reference, 'ЦДІАЛ України, ф. 201, оп. 4а, спр. 1000, зобр. 12');
  assert.match(d1.evidence, /^ЦДІАЛ України.*Ivan\.$/);
  assert.equal(d2.evidence, 'Власне народження підтверджено. Батьки Петро і Марія, рільники.');
  assert.equal(d2.title, 'Скан 2');
  assert.equal(d3.evidence, 'Повторне читання: шлюб 1888 року.');
  assert.equal(f.evidence, d3.evidence + '\n' + 'Окремо FamilySearch DGS 123, зобр.4/9');
  assert.equal(f.reference, 'FamilySearch DGS 123, зобр.4/9');
  assert.equal(f.image, '');
  assert.equal(d4.evidence, 'Спр. 2000, зображення 77, с. 9, праворуч другий рядок, Анна, 1850.');
  assert.equal(d4.title, 'ЦДІАЛ 201/4а/2000 · зобр. 77');
  assert.equal(d5.reference, 'ЦДІАЛ України, м. Львів, ф. 201, оп. 4а, спр. 2001, зображення 78');
  assert.equal(d5.evidence, 'Спр. 2001, зображення 78.\nТой самий скан ще раз (201/4а/2001 к.78)');
  // Уже збережений у «Документах» скан не дублюється кандидатом.
  assert.equal(run('legacySources', { ...p, documents: [{ title: 'Метрика', url: scan(2) }] }).some(d => d.url === scan(2)), false);
  const html = run('documentSection', p);
  assert.equal(html.match(/data-scan-view/g).length, 5);
  assert.match(html, /Пояснення в біографії/);
  assert.match(html, /Відкрити в архіві ↗/);
});

test('uncertain dates and hypotheses are labelled, plain ones are not', () => {
  const run = app();
  for (const d of ['бл. 1850', '1850?', '~1850', 'до 1900', '1850–1855', 'близько 1850']) assert.equal(run('isUncertainDate', d), true, d);
  for (const d of ['28.06.1876', '1876', '', '1876-06-28']) assert.equal(run('isUncertainDate', d), false, d);
  assert.equal(run('isHypothesis', 'Ймовірно, це той самий Іван'), true);
  assert.equal(run('isHypothesis', 'Записаний у метриці'), false);
});
