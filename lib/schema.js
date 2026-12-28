'use strict';

const HEADER_LABELS = {
  id: 'ID',
  lastName: 'Прізвище',
  firstName: "Ім'я",
  patronymic: 'По батькові',
  maidenName: 'Дівоче прізвище',
  gender: 'Стать',
  birthDate: 'Дата народження',
  birthPlace: 'Місце народження',
  deathDate: 'Дата смерті',
  deathPlace: 'Місце смерті',
  occupation: 'Рід занять',
  contacts: 'Контакти',
  summary: 'Короткий опис',
  biography: 'Біографія',
  fatherId: 'ID батька',
  motherId: 'ID матері',
  spouseIds: 'ID подружжя',
  createdAt: 'Створено',
  updatedAt: 'Оновлено',
  photo: 'Фото',
  documents: 'Документи JSON',
  places: 'Місця JSON', verification: 'Перевірка JSON',
};

const COLUMNS = Object.keys(HEADER_LABELS);
const TEXT_FIELDS = COLUMNS.filter((c) => !['id', 'spouseIds', 'createdAt', 'updatedAt', 'verification'].includes(c));

function splitIds(v) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// Приводить запис до єдиного вигляду (spouseIds завжди масив, решта — рядки).
function normalize(p) {
  const o = {};
  for (const c of COLUMNS) o[c] = c === 'spouseIds' ? splitIds(p[c]) : ((['documents', 'places'].includes(c) && Array.isArray(p[c]) || c === 'verification' && p[c] && typeof p[c] === 'object') ? JSON.stringify(p[c]) : (p[c] == null ? '' : String(p[c]).trim()));
  if (!['M', 'F'].includes(o.gender)) {
    const g = o.gender.toLowerCase();
    o.gender = g.startsWith('ч') || g === 'm' ? 'M' : g.startsWith('ж') || g === 'f' ? 'F' : '';
  }
  return o;
}

module.exports = { COLUMNS, HEADER_LABELS, TEXT_FIELDS, normalize, splitIds };
