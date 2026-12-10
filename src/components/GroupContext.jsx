import React, { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import { sameId } from '../utils/ids';

export const GroupContext = createContext();

export const GROUP_ID_KEY = 'selectedGroupId';
export const GROUP_NAME_KEY = 'selectedGroupName';

const readStorage = (key) => {
  try {
    const value = localStorage.getItem(key);
    return value && value !== 'null' && value !== 'undefined' ? value : null;
  } catch {
    return null;
  }
};

const writeStorage = (key, value) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage unavailable (private mode / quota): the in-memory selection still works.
  }
};

const currentUserId = () => {
  const stored = readStorage('userId');
  if (stored) return stored;
  try {
    return JSON.parse(localStorage.getItem('user') || 'null')?.uid || null;
  } catch {
    return null;
  }
};

export const GroupProvider = ({ children }) => {
  // Lazy initializers restore the selection synchronously so pages that only read the
  // context (Calendar, Analytics, Flow) already have it on the first render after a reload.
  const [selectedGroupId, setSelectedGroupId] = useState(() => readStorage(GROUP_ID_KEY));
  const [selectedGroupName, setSelectedGroupName] = useState(() => readStorage(GROUP_NAME_KEY) || '');
  const [groups, setGroups] = useState([]);
  // Bumped by "New project": the chat starts a fresh planning conversation on every change.
  const [newProjectNonce, setNewProjectNonce] = useState(0);

  const selectedRef = useRef(selectedGroupId);
  selectedRef.current = selectedGroupId;
  const adoptedRef = useRef(null);
  // "New project" left this tab without a group on purpose: another tab's pick must not pull it away.
  const newProjectRef = useRef(false);

  useEffect(() => writeStorage(GROUP_ID_KEY, selectedGroupId), [selectedGroupId]);
  useEffect(() => writeStorage(GROUP_NAME_KEY, selectedGroupName), [selectedGroupName]);
  useEffect(() => {
    if (selectedGroupId) newProjectRef.current = false;
  }, [selectedGroupId]);

  // A tab with no group takes the one another tab picks (it logged in there, so this tab logged in
  // too, see App.js). A tab that already has a group keeps it: each tab can work on its own group.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.storageArea !== localStorage || !event.newValue || newProjectRef.current) return;
      if (event.key === GROUP_ID_KEY && !selectedRef.current) {
        adoptedRef.current = event.newValue;
        setSelectedGroupId(event.newValue);
        setSelectedGroupName(readStorage(GROUP_NAME_KEY) || '');
      } else if (event.key === GROUP_NAME_KEY && adoptedRef.current
        && sameId(adoptedRef.current, selectedRef.current) && sameId(readStorage(GROUP_ID_KEY), selectedRef.current)) {
        // The other tab writes the name right after the id.
        setSelectedGroupName(event.newValue);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Single place that knows how to (re)load the user's groups; throws ApiError on failure.
  const refreshGroups = useCallback(async ({ signal } = {}) => {
    const uid = currentUserId();
    if (!uid) {
      setGroups([]);
      return [];
    }
    const requestedFor = selectedRef.current;
    const data = await api.get(`/api/groups/user-groups?uid=${encodeURIComponent(uid)}`, { signal });
    const list = Array.isArray(data?.groups) ? data.groups : [];
    setGroups(list);
    // A stored group the user no longer has (deleted, left or removed) would keep every page
    // answering "not a member" even after a reload: fall back to their first group, or none.
    // Not when the group was picked while this list loaded (e.g. a project the chat just created).
    const current = selectedRef.current;
    if (current && sameId(current, requestedFor) && !list.some((group) => sameId(group.gid, current))) {
      const first = list[0] || null;
      setSelectedGroupId(first ? first.gid : null);
      setSelectedGroupName(first ? first.name || '' : '');
    }
    return list;
  }, []);

  const clearGroupState = useCallback(() => {
    setSelectedGroupId(null);
    setSelectedGroupName('');
    setGroups([]);
  }, []);

  const startNewProject = useCallback(() => {
    newProjectRef.current = true;
    setSelectedGroupId(null);
    setSelectedGroupName('');
    setNewProjectNonce((n) => n + 1);
  }, []);

  const value = useMemo(() => ({
    selectedGroupId,
    setSelectedGroupId,
    selectedGroupName,
    setSelectedGroupName,
    groups,
    setGroups,
    refreshGroups,
    clearGroupState,
    newProjectNonce,
    startNewProject,
  }), [selectedGroupId, selectedGroupName, groups, refreshGroups, clearGroupState, newProjectNonce, startNewProject]);

  return (
    <GroupContext.Provider value={value}>
      {children}
    </GroupContext.Provider>
  );
};
