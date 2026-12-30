const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../public/places');

test('розпізнає населені пункти, номери дворів і не плутає повіт із містом', () => {
  const cases = [
    ['м. Городок, Львівська обл., №130', 'horodok', '130'],
    ['Городок, Черлянське передмістя №248/3', 'horodok', '248'],
    ['Мальковичі, повіт Городок', 'malkovychi', ''],
    ['Речичани, будинок №154', 'rechychany', '154'],
    ['Галичанів (нині Галичани), №25, повіт Городок', 'halychany', '25'],
    ['поховання: міське кладовище, Городок (Львівська обл.)', 'horodok', ''],
    ['Грибовичі, Львівський повіт, №2', 'hrybovychi', '2'],
    ['Малі Грибовичі, Львівщина', 'mali-hrybovychi', ''],
    ['Воля Добростанська №12', 'volia-dobrostanska', '12'],
    ['поховання: Личаківський цвинтар, Львів', 'lviv', ''],
    ['Rzeczyczany', 'rechychany', ''],
  ];
  for (const [text, id, house] of cases) {
    const at = P.parsePlace(text);
    assert.equal(at?.id, id, text);
    assert.equal(at.house, house, text);
  }
  assert.equal(P.parsePlace('1997?'), null);
  assert.equal(P.parsePlace('Львівська обл.'), null);
  assert.equal(P.parsePlace('Городок, Черлянське передмістя №3').suburb, 'cherliany');
});

test('оцінює роки з родини, позначає живих і бере місце конкретного року', () => {
  const info = P.analyze([
    { id: 'mom', birthDate: '', deathDate: '', birthPlace: 'Мальковичі', deathPlace: 'Керниця' },
    { id: 'kid', birthDate: '01.02.1880', deathDate: '1950', birthPlace: 'Городок №130', motherId: 'mom' },
    { id: 'live', birthDate: '1990', deathDate: '', birthPlace: 'Львів' },
    { id: 'grave', birthDate: '1900', deathDate: '1970', deathPlace: 'поховання: Янівське кладовище' },
  ], 2026);
  const mom = info.get('mom');
  assert.equal(mom.birth, 1852);
  assert.ok(mom.estimatedBirth && mom.estimatedDeath && !mom.living);
  assert.equal(P.stayAt(mom, 1860).place, 'malkovychi');
  assert.equal(P.stayAt(mom, 1885).place, 'horodok');
  assert.ok(P.aliveIn(mom, 1885) && !P.aliveIn(mom, 1840));
  assert.ok(info.get('live').living && !info.get('live').estimatedDeath);
  assert.equal(info.get('live').death, 2026);
  // Поховання використовується лише тоді, коли іншого місця немає.
  assert.deepEqual(P.residences(info.get('grave')).map(s => s.kind), ['burial']);
  assert.deepEqual(P.residences(mom).map(s => s.kind), ['birth', 'child', 'death']);
});

test('переїзди — лише коли місця народження батьків і дитини відрізняються', () => {
  const people = [
    { id: 'f', birthDate: '1850', birthPlace: 'Речичани' },
    { id: 'm', birthDate: '1852', birthPlace: 'Городок' },
    { id: 'c', birthDate: '1875', birthPlace: 'Городок', fatherId: 'f', motherId: 'm' },
  ];
  const flows = P.migrations(people, P.analyze(people, 2026));
  assert.deepEqual(flows.map(f => [f.from, f.to, f.people.length]), [['rechychany', 'horodok', 1]]);
  assert.deepEqual(P.migrations(people, P.analyze(people, 2026), new Set(['f'])), []);
});
