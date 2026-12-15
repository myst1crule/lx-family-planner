// Fork: one person's shift types and shifts, shared by the planner and the
// routine cards. Not taken from useFamily(), because a tablet may hide some
// people's appointments.
import { useEffect, useSyncExternalStore } from 'react';
import { useFamily } from '../../context/FamilyContext';
import { forkRequest } from '../forkApi';

const EMPTY = { loaded: false, types: [], shifts: [] };
const byMember = new Map();
const listeners = new Set();
const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function keep(memberId, data) {
  const next = { loaded: true, types: data.types || [], shifts: data.shifts || [] };
  const current = byMember.get(memberId);
  if (current && JSON.stringify(current) === JSON.stringify(next)) return;
  byMember.set(memberId, next);
  listeners.forEach(listener => listener());
}

export function useShifts(memberId) {
  const { events } = useFamily();
  const state = useSyncExternalStore(subscribe, () => byMember.get(memberId) || EMPTY);
  useEffect(() => {
    if (!memberId) return undefined;
    // One request after a burst of changes, not one per routine card.
    const timer = setTimeout(() => void loadShifts(memberId), 50);
    return () => clearTimeout(timer);
  }, [memberId, events]);
  return state;
}

const loading = new Map();
function loadShifts(memberId) {
  if (!loading.has(memberId)) {
    loading.set(memberId, forkRequest(`/api/fork/v1/shifts?memberId=${encodeURIComponent(memberId)}`)
      .then(data => keep(memberId, data))
      .catch(() => {}) // keeps what is shown; saving reports its own errors
      .finally(() => loading.delete(memberId)));
  }
  return loading.get(memberId);
}

export async function planShiftDays(memberId, days) {
  keep(memberId, await forkRequest('/api/fork/v1/shifts', { method: 'POST', body: { memberId, days } }));
}

export async function saveShiftTypes(memberId, types) {
  keep(memberId, await forkRequest('/api/fork/v1/shifts/types', { method: 'PUT', body: { memberId, types } }));
}
