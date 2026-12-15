import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chosenPeople,
  filterByPeople,
  normalizePeople,
  togglePerson
} from '../shared/tabletPeople.js';

const members = [
  { id: 'a', role: 'adult' },
  { id: 'b', role: 'child' },
  { id: 'dog', role: 'pet' },
  { id: 'wall', role: 'wall' }
];
const ids = records => records.map(record => record.id);

test('nobody chosen, everybody chosen and removed profiles all mean everyone', () => {
  const everyone = { events: null, tasks: null, routines: null };
  assert.deepEqual(normalizePeople(null), everyone);
  assert.deepEqual(normalizePeople({ events: [], tasks: 'a', routines: [1] }), everyone);
  const onlyA = togglePerson(everyone, 'routines', 'a', members);
  assert.deepEqual(onlyA.routines, ['a']);
  assert.equal(onlyA.events, null);
  assert.equal(togglePerson(onlyA, 'routines', 'a', members).routines, null);
  assert.equal(togglePerson(onlyA, 'routines', 'b', members).routines, null); // pets have no routines
  assert.equal(chosenPeople({ tasks: ['gone'] }, 'tasks', members), null);
});

test('family events and shared tasks stay when they concern a chosen person', () => {
  const events = [{ id: 1, memberId: 'all' }, { id: 2, memberId: 'a' }, { id: 3, memberIds: ['a', 'b'] }];
  assert.deepEqual(ids(filterByPeople('events', events, ['b'])), [1, 3]);
  assert.equal(filterByPeople('events', events, null), events);
  const tasks = [
    { id: 1, memberId: 'a' },
    { id: 2, memberId: 'b' },
    { id: 3, memberId: 'a', assignmentMode: 'shared', eligibleMemberIds: ['a', 'b'] },
    { id: 4, memberId: 'a', assignmentMode: 'shared', eligibleMemberIds: ['a'] },
    { id: 5 }
  ];
  assert.deepEqual(ids(filterByPeople('tasks', tasks, ['b'])), [2, 3, 5]);
  assert.deepEqual(
    ids(filterByPeople('routines', [{ id: 1, memberId: 'a' }, { id: 2, memberId: 'b' }], ['a'])),
    [1]
  );
});
