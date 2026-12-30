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

test('uncertain dates and hypotheses are labelled, plain ones are not', () => {
  const run = app();
  for (const d of ['бл. 1850', '1850?', '~1850', 'до 1900', '1850–1855', 'близько 1850']) assert.equal(run('isUncertainDate', d), true, d);
  for (const d of ['28.06.1876', '1876', '', '1876-06-28']) assert.equal(run('isUncertainDate', d), false, d);
  assert.equal(run('isHypothesis', 'Ймовірно, це той самий Іван'), true);
  assert.equal(run('isHypothesis', 'Записаний у метриці'), false);
});
