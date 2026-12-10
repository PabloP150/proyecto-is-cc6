import {
    Alert,
    Avatar,
    Box,
    CircularProgress,
    Container,
    CssBaseline,
    IconButton,
    List,
    ListItem,
    Paper,
    Snackbar,
    TextField,
    Tooltip,
    Typography
} from '@mui/material';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import PersonIcon from '@mui/icons-material/Person';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import SendIcon from '@mui/icons-material/Send';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import { useContext, useEffect, useRef, useState, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { errorMessage, getAuthToken } from '../api/client';
import useWebSocket from '../hooks/useWebSocket';
import { WS_CLOSE_MESSAGE_TOO_BIG } from '../constants/ws';
import ThemeProvider from '../theme/ThemeProvider';
import { WS_BASE } from '../config';
import { GroupContext } from './GroupContext';
import ChatProjectInfo from './github/ChatProjectInfo';
import Button from './ui/Button';
import RepoPlanCard from './github/RepoPlanCard';
import { isAbortError, sameId } from './github/githubUtils';
import { LIMITS } from '../constants/limits';
import './ChatPage.css';

// rehype-sanitize must run after rehype-raw: raw HTML from the model is parsed first and then
// stripped of scripts, event handlers and javascript: URLs (default GitHub-like schema).
export const REMARK_PLUGINS = [remarkGfm];
export const REHYPE_PLUGINS = [rehypeRaw, rehypeSanitize];

const formatTime = (timestamp) => {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime())
        ? ''
        : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const readStoredUser = () => {
    try {
        return JSON.parse(localStorage.getItem('user') || '{}') || {};
    } catch {
        return {};
    }
};

const userIdOf = (u) => u?.uid || u?.userId || u?.id || null;

let messageSeq = 0;
const nextMessageId = (prefix = 'msg') => `${prefix}-${Date.now()}-${++messageSeq}`;
const WELCOME_TEXT = 'Hello! I\'m your AI assistant. I can help you with task management, planning, and productivity advice. How can I assist you today?';
const welcomeMessage = () => ({ id: nextMessageId('welcome'), type: 'assistant', content: WELCOME_TEXT, timestamp: new Date() });
// The last "New project" (GroupContext nonce) whose reset was sent; outlives ChatPage unmounts.
let handledNewProjectNonce = 0;

// Normalizes live and restored server messages. Other fields (event, groupId, plan...) are kept so
// richer renderers can use them; `error` messages carry their text in `message`.
const toChatMessage = (raw, id = nextMessageId()) => {
    const content = typeof raw.content === 'string'
        ? raw.content
        : (typeof raw.message === 'string' ? raw.message : '');
    return { ...raw, id, content, timestamp: raw.timestamp ? new Date(raw.timestamp) : new Date() };
};

const MAX_MESSAGE = LIMITS.chatMessage;
// Client-side fallback: stop waiting if the server sends nothing at all for this long.
export const REPLY_TIMEOUT_MS = 100000;
const CHAT_ERROR_MESSAGES = {
    MESSAGE_TOO_LONG: `The message is too long: the limit is ${LIMITS.chatMessage} characters.`,
    RATE_LIMITED: 'You are going too fast: wait a moment before trying again.',
    LLM_TIMEOUT: 'The AI took too long to answer. Please try again.',
    AI_ANALYSIS_DISABLED: 'AI analysis is turned off for this project. A group admin can turn it on from the GitHub page (“Allow AI analysis”).',
};
// The analysis cooldown shares RATE_LIMITED with the chat limit but is not about typing too fast.
const ANALYSIS_ERROR_MESSAGES = {
    RATE_LIMITED: 'You can only ask for one analysis per minute.',
};
const friendlyError = (data, { forAnalysis = false, restored = false } = {}) => {
    const base = (forAnalysis && ANALYSIS_ERROR_MESSAGES[data.code]) || CHAT_ERROR_MESSAGES[data.code];
    if (!base) return null;
    const wait = Number(data.retryAfterSec);
    // A countdown replayed from history would already be wrong.
    return !restored && Number.isFinite(wait) && wait > 0 ? `${base} You can retry in ${Math.ceil(wait)} s.` : base;
};
// Restored errors read as they did live. A restored RATE_LIMITED keeps the server's text: the code
// alone cannot tell the analysis cooldown from the chat limit, and the stored text already does.
const toRestoredMessage = (raw, index) => {
    const msg = toChatMessage(raw, nextMessageId(`restored-${index}`));
    const friendly = msg.type === 'error' && msg.code !== 'RATE_LIMITED' ? friendlyError(msg, { restored: true }) : null;
    return friendly ? { ...msg, content: friendly } : msg;
};
// Same text the server keeps in history for an analysis without instructions.
const analysisRequestText = (instructions, groupName) => (
    instructions || `Analyze the repository of “${groupName || 'this project'}” and propose the next tasks.`
);
const ANALYSIS_STAGE_TEXT = {
    fetching_repo: 'Reading the repository on GitHub…',
    analyzing: 'The AI is analyzing the repository (this can take up to a minute and a half)…',
};
const PLAN_EVENT_STATUS = { repo_plan_saved: 'saved', repo_plan_discarded: 'discarded' };
// Errors that mean a plan can no longer be confirmed.
const PLAN_ERROR_STATUS = { REPO_PLAN_EXPIRED: 'expired', REPO_PLAN_NOT_FOUND: 'expired' };

const newRequestId = () => (
    typeof window.crypto?.randomUUID === 'function'
        ? window.crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
);

// ---- streamed replies ----------------------------------------------------------
// The server sends a reply as assistant_chunk events (same requestId) and then once more, whole, as
// 'assistant'. Chunks grow one bubble per requestId; the final message replaces that bubble, so a
// client that missed chunks still ends with exactly the server's text.

// Appends buffered chunk text ({requestId -> text}) to the matching streaming bubbles.
export const appendStreamText = (list, pending) => {
    let next = list;
    pending.forEach((text, requestId) => {
        const index = next.findIndex(m => m.streaming && m.requestId === requestId);
        if (index === -1) {
            next = [...next, {
                id: nextMessageId('assistant'), type: 'assistant', content: text,
                requestId, streaming: true, timestamp: new Date(),
            }];
        } else {
            next = next.map((m, i) => (i === index ? { ...m, content: m.content + text } : m));
        }
    });
    return next;
};

// Puts the final message where its streaming bubble is (or at the end when nothing streamed).
export const settleStream = (list, message) => {
    const index = message.requestId
        ? list.findIndex(m => m.streaming && m.requestId === message.requestId)
        : -1;
    if (index === -1) return [...list, message];
    return list.map((m, i) => (i === index ? { ...message, id: m.id, streaming: false } : m));
};

// Stops a bubble from looking live without changing its text (errors, lost connection).
export const endStreams = (list, requestId = null) => (
    list.some(m => m.streaming && (requestId === null || m.requestId === requestId))
        ? list.map(m => (m.streaming && (requestId === null || m.requestId === requestId)
            ? { ...m, streaming: false } : m))
        : list
);

const updatePlan = (list, planId, patch) => list.map(m => (
    m.type === 'repo_plan' && m.planId === planId ? { ...m, ...patch } : m
));

// Restored history keeps repo_plan entries plus the later saved/discarded/expired events:
// fold those events into the plan cards so they come back read-only.
const foldPlanEvents = (list) => {
    const updates = new Map();
    list.forEach(m => {
        if (PLAN_EVENT_STATUS[m.type] && m.planId) {
            updates.set(m.planId, { status: PLAN_EVENT_STATUS[m.type], created: m.created });
        } else if (m.type === 'error' && m.planId && PLAN_ERROR_STATUS[m.code]) {
            updates.set(m.planId, { status: PLAN_ERROR_STATUS[m.code] });
        }
    });
    return list
        .filter(m => !PLAN_EVENT_STATUS[m.type])
        .map(m => (m.type === 'repo_plan' && updates.has(m.planId) ? { ...m, ...updates.get(m.planId) } : m));
};

// System notices (project created, connection hints) and errors are not chat turns: centered,
// no avatar, and visually distinct from assistant replies.
function NoticeMessage({ message }) {
    const isError = message.type === 'error';
    const Icon = isError ? ErrorOutlineIcon : InfoOutlinedIcon;
    return (
        <Box
            className={isError ? 'chat-error-message' : 'chat-system-message'}
            role={isError ? 'alert' : 'status'}
            sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1,
                maxWidth: { xs: '95%', sm: '85%' },
                px: 2,
                py: 1,
                borderRadius: 2,
                border: '1px solid',
                borderColor: isError ? 'rgba(239, 68, 68, 0.45)' : 'rgba(245, 158, 11, 0.4)',
                backgroundColor: isError ? 'rgba(239, 68, 68, 0.12)' : 'rgba(245, 158, 11, 0.08)',
                color: isError ? '#fca5a5' : '#fcd34d',
                fontSize: '0.9rem',
            }}
        >
            <Icon fontSize="small" sx={{ mt: '2px' }} />
            <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" sx={{ color: 'inherit', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {message.content}
                </Typography>
                {isError && message.code && (
                    <Typography variant="caption" sx={{ opacity: 0.75, display: 'block' }}>
                        Code: {message.code}
                    </Typography>
                )}
            </Box>
        </Box>
    );
}

function ChatPage() {
    const [messages, setMessages] = useState([]);
    const [inputMessage, setInputMessage] = useState('');
    const [isTyping, setIsTyping] = useState(false);
    const [hasReceivedHistory, setHasReceivedHistory] = useState(false);
    const [initialMessageShown, setInitialMessageShown] = useState(false);
    const [notice, setNotice] = useState('');
    const messagesEndRef = useRef(null);
    const inputRef = useRef(null);
    const { refreshGroups, groups, selectedGroupId, selectedGroupName, setSelectedGroupId, setSelectedGroupName,
        newProjectNonce = 0 } = useContext(GroupContext) || {};
    const location = useLocation();
    const navigate = useNavigate();
    const analyzeGroupId = location.state?.analyzeGroupId || null;
    // Chat project context = the group chosen in the navbar (null = no context). repo undefined = not known yet.
    const [projectId, setProjectId] = useState(analyzeGroupId || selectedGroupId || null);
    const [projectRepo, setProjectRepo] = useState(undefined);
    // The selected group was never used (no tasks, milestones or repository): the chat shapes a project
    // for it; `fillable`: the user is its admin, so the plan is saved in it (otherwise as a new group).
    const [projectEmpty, setProjectEmpty] = useState(false);
    const [projectFillable, setProjectFillable] = useState(false);
    // Whose chat is on screen (lowercase group id, '' = no project; null = none yet or cleared by a switch).
    // A restore is shown only under its own project; an empty one for the chat already on screen (a fresh
    // server session after a reconnect) leaves the conversation there, as before.
    const screenChatRef = useRef(null);
    // «New project»: no project in the chat while the navbar has a group (re-sent on reconnect).
    const newProjectMode = !projectId && Boolean(selectedGroupId);
    const newProjectModeRef = useRef(newProjectMode);
    newProjectModeRef.current = newProjectMode;
    const [analysis, setAnalysis] = useState(null);
    const [busyPlanId, setBusyPlanId] = useState(null);
    const projectIdRef = useRef(projectId);
    const pendingAnalyzeRef = useRef(analyzeGroupId);
    // "New project" chosen (possibly on another page): the server conversation is reset on connect,
    // and the history_restore that predates that reset is not shown.
    const resetPendingRef = useRef(newProjectNonce > handledNewProjectNonce);
    const ignoreRestoreRef = useRef(resetPendingRef.current);
    // { requestId, bubble } of the analysis in flight, set as it is sent (before `analysis` renders).
    const analysisRequestRef = useRef(null);
    // Chunk text waiting for the next frame: one state update per frame instead of per token.
    const chunkBufferRef = useRef(new Map());
    const flushHandleRef = useRef(null);

    const flushChunks = useCallback(() => {
        flushHandleRef.current = null;
        const pending = chunkBufferRef.current;
        if (pending.size === 0) return;
        chunkBufferRef.current = new Map();
        setMessages(prev => appendStreamText(prev, pending));
    }, []);

    const queueChunk = useCallback((requestId, text) => {
        const buffer = chunkBufferRef.current;
        buffer.set(requestId, (buffer.get(requestId) || '') + text);
        if (flushHandleRef.current !== null) return;
        flushHandleRef.current = typeof window.requestAnimationFrame === 'function'
            ? window.requestAnimationFrame(flushChunks)
            : setTimeout(flushChunks, 16);
    }, [flushChunks]);

    // Drops buffered text for one request (its final message supersedes it) or for all.
    const dropChunks = useCallback((requestId = null) => {
        if (requestId === null) chunkBufferRef.current = new Map();
        else chunkBufferRef.current.delete(requestId);
    }, []);

    useEffect(() => () => {
        if (flushHandleRef.current === null) return;
        if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(flushHandleRef.current);
        clearTimeout(flushHandleRef.current);
    }, []);
    useEffect(() => { projectIdRef.current = projectId; }, [projectId]);

    // Get user token from localStorage (reactive to changes)
    const [user, setUser] = useState(readStoredUser);
    const [token, setToken] = useState(getAuthToken);
    const userRef = useRef(user);
    useEffect(() => { userRef.current = user; }, [user]);

    // Update user and token when localStorage changes (the stored user is {uid, name, token})
    const handleStorageChange = useCallback(() => {
        const newUser = readStoredUser();
        const newToken = getAuthToken();
        const currentUserId = userIdOf(userRef.current);
        const newUserId = userIdOf(newUser);
        setUser(newUser);
        setToken(newToken);
        if (currentUserId && newUserId && !sameId(currentUserId, newUserId)) {
            setHasReceivedHistory(false);
            setInitialMessageShown(false);
            setMessages([]);
        }
    }, []);

    useEffect(() => {
        window.addEventListener('storage', handleStorageChange);
        window.addEventListener('focus', handleStorageChange);
        return () => {
            window.removeEventListener('storage', handleStorageChange);
            window.removeEventListener('focus', handleStorageChange);
        };
    }, [handleStorageChange]);

    // WebSocket connection
    const {
        sendMessage: sendWebSocketMessage,
        isConnected,
        error: wsError,
        connect: connectWebSocket
    } = useWebSocket(
        `${WS_BASE}/chat`,
        token,
        {
            autoConnect: !!token, // Only auto-connect if we have a token
            onMessage: (data) => {
                if (data.type === 'assistant_chunk') {
                    if (typeof data.content === 'string' && data.content && data.requestId) {
                        queueChunk(data.requestId, data.content);
                    }
                    return;
                }

                if (data.type === 'analytics_response' || data.type === 'analytics_error') {
                    return;
                }

                if (data.type === 'context') {
                    const current = projectIdRef.current;
                    if ((!data.groupId && !current) || sameId(data.groupId, current)) {
                        setProjectRepo(data.repo || null);
                        setProjectEmpty(Boolean(data.groupId) && data.empty === true);
                        setProjectFillable(Boolean(data.groupId) && data.fillable === true);
                    }
                    return;
                }

                if (data.type === 'repo_analysis_status') {
                    // A plan asked for in the chat: the server turned that message into an analysis.
                    if (data.requestId && !analysisRequestRef.current) {
                        analysisRequestRef.current = { requestId: data.requestId, bubble: null };
                        setIsTyping(false);
                        setAnalysis({ requestId: data.requestId, stage: data.stage });
                        return;
                    }
                    setAnalysis(prev => (prev && (!data.requestId || prev.requestId === data.requestId)
                        ? { ...prev, stage: data.stage }
                        : prev));
                    return;
                }

                if (data.type === 'repo_plan') {
                    analysisRequestRef.current = null;
                    setAnalysis(null);
                    setIsTyping(false);
                    setMessages(prev => [...prev, toChatMessage(data)]);
                    return;
                }

                if (PLAN_EVENT_STATUS[data.type]) {
                    const status = PLAN_EVENT_STATUS[data.type];
                    setMessages(prev => updatePlan(prev, data.planId, { status, created: data.created }));
                    setBusyPlanId(prev => (prev === data.planId ? null : prev));
                    return;
                }

                if (data.type === 'history_restore' && ignoreRestoreRef.current) {
                    ignoreRestoreRef.current = false;
                    setHasReceivedHistory(true);
                    return;
                }

                if (data.type === 'history_restore') {
                    if (typeof data.chatOf === 'string') {
                        const shownKey = String(projectIdRef.current || '').toLowerCase();
                        // Another project's chat (the server was still on it, or the user left it again).
                        if (data.chatOf !== shownKey) return;
                        const empty = !(Array.isArray(data.messages) && data.messages.length);
                        if (empty && screenChatRef.current === shownKey) return;
                        screenChatRef.current = shownKey;
                    }
                    const restoredMessages = foldPlanEvents((Array.isArray(data.messages) ? data.messages : [])
                        .map(toRestoredMessage))
                        .filter(msg => msg.content.trim()); // Filter empty content from history

                    // The restore is sent as the socket opens, so when the /github shortcut has already
                    // sent its analysis the restore predates that request: keep its bubble.
                    const pending = analysisRequestRef.current;
                    const keepPending = pending && pending.bubble && !restoredMessages.some(m => m.requestId === pending.requestId);
                    dropChunks();
                    // Each project has its own chat: a project with none yet starts with the greeting.
                    const shown = keepPending ? [...restoredMessages, pending.bubble] : restoredMessages;
                    setMessages(shown.length ? shown : [welcomeMessage()]);
                    setHasReceivedHistory(true);
                    setIsTyping(false);
                    return;
                }

                if (data.type === 'error') {
                    // Only the requestId tells an analysis error from a chat one with the same code.
                    const forAnalysis = data.kind === 'analysis'
                        || (Boolean(data.requestId) && analysisRequestRef.current?.requestId === data.requestId);
                    if (forAnalysis) analysisRequestRef.current = null;
                    if (data.planId) {
                        setBusyPlanId(prev => (prev === data.planId ? null : prev));
                        if (PLAN_ERROR_STATUS[data.code]) {
                            setMessages(prev => updatePlan(prev, data.planId, { status: PLAN_ERROR_STATUS[data.code] }));
                        }
                    }
                    if (data.requestId) {
                        setAnalysis(prev => (prev && prev.requestId === data.requestId ? null : prev));
                    }
                    if (data.code === 'AI_ANALYSIS_DISABLED') {
                        setProjectRepo(prev => (prev ? { ...prev, aiAnalysisEnabled: false } : prev));
                    }
                    if (data.requestId) {
                        dropChunks(data.requestId);
                        setMessages(prev => endStreams(prev, data.requestId));
                    }
                    const errorMsg = toChatMessage(data);
                    const friendly = friendlyError(data, { forAnalysis });
                    if (friendly) errorMsg.content = friendly;
                    if (!errorMsg.content.trim()) errorMsg.content = 'Something went wrong while processing your request.';
                    setMessages(prev => [...prev, errorMsg]);
                    setIsTyping(false);
                    return;
                }

                // Handle regular assistant or system messages
                if (data.type === 'assistant' || data.type === 'system') {
                    if (data.type === 'system' && data.event === 'project_created') {
                        refreshGroups().catch(err => setNotice(errorMessage(err, 'Could not refresh your groups')));
                        // The project's group becomes the current one; the chat follows the navbar to it.
                        if (data.groupId) {
                            if (setSelectedGroupId) setSelectedGroupId(data.groupId);
                            if (setSelectedGroupName) setSelectedGroupName(data.groupName || '');
                        }
                        if (data.filled && sameId(data.groupId, projectIdRef.current)) {
                            // Saved in this (formerly empty) group: it took the project's name and is no longer empty.
                            setProjectEmpty(false);
                            setProjectFillable(false);
                            sendWebSocketMessage({ type: 'set_context', groupId: projectIdRef.current });
                        }
                    }
                    const msg = toChatMessage(data);
                    if (msg.requestId) dropChunks(msg.requestId);
                    if (!msg.content.trim()) {
                        setMessages(prev => endStreams(prev, msg.requestId || null));
                        return;
                    }
                    setMessages(prev => settleStream(prev, msg));
                    setIsTyping(false);
                    return;
                }

            },
            onError: () => {
                setIsTyping(false);
            },
            onOpen: () => {
                // debug ws: conectado
            },
            onClose: (event) => {
                // A reply that arrives while disconnected comes back through history_restore.
                setIsTyping(false);
                dropChunks();
                setMessages(prev => endStreams(prev));
                analysisRequestRef.current = null;
                setAnalysis(null);
                setBusyPlanId(null);
                if (event?.code === WS_CLOSE_MESSAGE_TOO_BIG) {
                    setMessages(prev => [...prev, {
                        id: nextMessageId('error'),
                        type: 'error',
                        content: 'The message is too large to send. Shorten it and try again.',
                        timestamp: new Date(),
                    }]);
                }
            }
        }
    );

    // After a reload the context has no groups yet; the selector needs them.
    useEffect(() => {
        if (!refreshGroups || (Array.isArray(groups) && groups.length > 0)) return undefined;
        const controller = new AbortController();
        refreshGroups({ signal: controller.signal }).catch(err => {
            if (!isAbortError(err)) setNotice(errorMessage(err, 'Could not load your projects'));
        });
        return () => controller.abort();
        // Only on mount: an empty list after that is a real "no groups" answer.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const pushError = useCallback((content) => {
        setMessages(prev => [...prev, { id: nextMessageId('error'), type: 'error', content, timestamp: new Date() }]);
    }, []);

    // Also used by the /github shortcut, so that request shows up too (history_restore brings it back).
    const startAnalysis = useCallback((groupId, instructions) => {
        const group = (groups || []).find(g => sameId(g.gid, groupId));
        const requestId = newRequestId();
        const bubble = {
            id: nextMessageId('user'),
            type: 'user',
            content: analysisRequestText(instructions, group?.name),
            requestId,
            timestamp: new Date(),
        };
        setMessages(prev => [...prev, bubble]);
        const sent = sendWebSocketMessage({ type: 'repo_analysis', requestId, groupId, instructions });
        if (!sent) {
            pushError('Could not send the analysis request. Check your connection.');
            return false;
        }
        analysisRequestRef.current = { requestId, bubble };
        setAnalysis({ requestId, stage: null });
        return true;
    }, [sendWebSocketMessage, pushError, groups]);

    // On (re)connect the server session needs the selected project again; a navigation from
    // /github with `analyzeGroupId` also starts the analysis once and then clears that state.
    useEffect(() => {
        if (!isConnected) return;
        if (resetPendingRef.current) {
            resetPendingRef.current = false;
            handledNewProjectNonce = newProjectNonce;
            sendWebSocketMessage({ type: 'set_context', groupId: null, reset: true });
            return;
        }
        const pendingGroupId = pendingAnalyzeRef.current;
        if (pendingGroupId) {
            pendingAnalyzeRef.current = null;
            sendWebSocketMessage({ type: 'set_context', groupId: pendingGroupId });
            startAnalysis(pendingGroupId, '');
            navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
            return;
        }
        if (projectIdRef.current) {
            sendWebSocketMessage({ type: 'set_context', groupId: projectIdRef.current });
        } else if (newProjectModeRef.current) {
            // «New project» chosen (maybe while disconnected): the server may still be on the group.
            sendWebSocketMessage({ type: 'set_context', groupId: null });
        }
        // Runs per connection; the rest is read through refs on purpose.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isConnected]);

    // "New project" chosen while the chat is open: start over here and on the server.
    useEffect(() => {
        if (newProjectNonce <= handledNewProjectNonce) return;
        projectIdRef.current = null;
        screenChatRef.current = null;
        setProjectId(null);
        setProjectRepo(null);
        setProjectEmpty(false);
        setProjectFillable(false);
        analysisRequestRef.current = null;
        setAnalysis(null);
        setBusyPlanId(null);
        dropChunks();
        setMessages([]);
        setIsTyping(false);
        if (isConnected) {
            handledNewProjectNonce = newProjectNonce;
            sendWebSocketMessage({ type: 'set_context', groupId: null, reset: true });
        } else {
            resetPendingRef.current = true;
            ignoreRestoreRef.current = true;
        }
        // Only a new nonce starts over; the rest is read when it changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [newProjectNonce]);

    const handleProjectChange = useCallback((groupId) => {
        projectIdRef.current = groupId || null;
        screenChatRef.current = null;
        setProjectId(groupId);
        setProjectRepo(groupId ? undefined : null);
        setProjectEmpty(false);
        setProjectFillable(false);
        // The other project's conversation must not stay on screen: the server sends that project's
        // own chat back (history_restore) right after the switch. An analysis in flight belongs to the
        // project left: its result goes to that project's chat.
        dropChunks();
        setIsTyping(false);
        analysisRequestRef.current = null;
        setAnalysis(null);
        setBusyPlanId(null);
        setMessages([]);
        sendWebSocketMessage({ type: 'set_context', groupId: groupId || null });
    }, [sendWebSocketMessage, dropChunks]);

    // The navbar group switcher changes the chat's project too (only on a change, so the
    // group of an analysis requested from /github is kept on arrival).
    const navbarGroupRef = useRef(selectedGroupId || null);
    useEffect(() => {
        const next = selectedGroupId || null;
        if (next === navbarGroupRef.current) return;
        navbarGroupRef.current = next;
        if (sameId(next, projectIdRef.current) || (!next && !projectIdRef.current)) return;
        projectIdRef.current = next;
        handleProjectChange(next);
    }, [selectedGroupId, handleProjectChange]);

    const sendPlanAction = useCallback((type, planId) => {
        if (!planId) return false;
        if (!sendWebSocketMessage({ type, planId })) {
            setNotice('Could not send the plan action. Check your connection.');
            return false;
        }
        setBusyPlanId(planId);
        return undefined;
    }, [sendWebSocketMessage]);
    const confirmPlan = useCallback((planId) => sendPlanAction('repo_plan_confirm', planId), [sendPlanAction]);
    const discardPlan = useCallback((planId) => sendPlanAction('repo_plan_discard', planId), [sendPlanAction]);

    // Auto-scroll to bottom when new messages arrive
    const scrollToBottom = () => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    };

    useEffect(() => {
        scrollToBottom();
    }, [messages]);

    // Initialize with a welcome message (only if no history is restored)

    useEffect(() => {
        // Only show initial message if we have a token but no existing messages and no history received
        if (token && !hasReceivedHistory && !initialMessageShown && messages.length === 0) {
            // Wait a bit to see if we receive history restoration
            const timer = setTimeout(() => {
                // Double-check conditions before showing initial message
                if (!hasReceivedHistory && messages.length === 0) {
                    setMessages([
                        {
                            id: '1',
                            type: 'assistant',
                            content: WELCOME_TEXT,
                            timestamp: new Date()
                        }
                    ]);
                    setInitialMessageShown(true);
                }
            }, 1500); // Wait 1.5 seconds for potential history restoration

            return () => clearTimeout(timer);
        } else if (!token && messages.length === 0) {
            // Show login message if no token
            setMessages([
                {
                    id: '1',
                    type: 'system',
                    content: 'Please log in to start chatting with the AI assistant.',
                    timestamp: new Date()
                }
            ]);
        }
    }, [token, hasReceivedHistory, initialMessageShown, messages.length]);

    // The repo may be missing (null) or have the AI permission switched off by the group admin.
    const aiDisabled = Boolean(projectRepo && projectRepo.aiAnalysisEnabled === false);
    const analysisBlocked = projectRepo === null || aiDisabled;
    const inputLimit = MAX_MESSAGE;
    const projectName = projectId ? (groups || []).find(g => sameId(g.gid, projectId))?.name : null;
    const waiting = isTyping || Boolean(analysis);
    // Once streamed text is on screen the reply is visibly arriving: hide "AI is typing" but keep
    // `waiting` (and so the locked input and the no-reply fallback) until the final message.
    const streaming = messages.some(m => m.streaming);

    // Fallback when the server never answers (lost reply, stuck service): any status update or
    // reply restarts the wait because it changes `analysis`/`isTyping`.
    useEffect(() => {
        if (!waiting) return undefined;
        const timer = setTimeout(() => {
            setIsTyping(false);
            analysisRequestRef.current = null;
            setAnalysis(null);
            pushError('No answer arrived in time. If it arrives later it will show up here; you can also try again.');
        }, REPLY_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [waiting, analysis, pushError]);

    const handleSendMessage = async (e) => {
        e.preventDefault();

        // With or without a project it is a chat message; the server adds the project's context and
        // turns an explicit request for a plan into a repository analysis.
        if (!inputMessage.trim() || !isConnected || isTyping || analysis || inputMessage.trim().length > MAX_MESSAGE) return;

        const userMessage = {
            id: nextMessageId('user'),
            type: 'user',
            content: inputMessage.trim(),
            timestamp: new Date()
        };

        // Add user message immediately to UI
        setMessages(prev => [...prev, userMessage]);
        setInputMessage('');
        setIsTyping(true);
        setTimeout(() => inputRef.current?.focus(), 0);

        const success = sendWebSocketMessage({
            type: 'user',
            content: userMessage.content,
            timestamp: userMessage.timestamp
        });

        if (!success) {
            setIsTyping(false);
            // Add error message if send failed
            setMessages(prev => [...prev, {
                id: nextMessageId('error'),
                type: 'error',
                content: 'Failed to send message. Please check your connection.',
                timestamp: new Date()
            }]);
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage(e);
        }
    };

    return (
        <ThemeProvider>
            <CssBaseline />
            <Container
                component="main"
                maxWidth={false}
                className="chat-container"
                sx={{
                    height: '100vh',
                    display: 'flex',
                    flexDirection: 'column',
                    pt: { xs: 10, sm: 10, md: 10 }, // Account for navbar
                    pb: 2,
                    px: { xs: 1, sm: 2, md: 3 },
                    zIndex: 1, // Ensure chat content is above background
                    position: 'relative', // Needed for z-index to work
                }}
            >
                <Paper
                    elevation={6}
                    className="chat-paper"
                    sx={{
                        backgroundColor: 'background.paper',
                        borderRadius: { xs: 1, sm: 2 },
                        display: 'flex',
                        flexDirection: 'column',
                        height: '100%',
                        overflow: 'hidden'
                    }}
                >
                    {/* Chat Header */}
                    <Box sx={{ p: 2, borderBottom: '1px solid rgba(255, 255, 255, 0.1)' }}>
                        <Typography variant="h5" component="h1" sx={{ mb: 1 }}>
                            AI Assistant
                        </Typography>

                        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
                            <ChatProjectInfo
                                groups={groups || []}
                                value={projectId}
                                repo={projectId ? projectRepo : null}
                                newProject={newProjectMode}
                            />
                            {projectId && !projectEmpty && (
                                <Button variant="ghost" size="small" disabled={!isConnected} onClick={() => handleProjectChange(null)}>
                                    New project
                                </Button>
                            )}
                            {!projectId && selectedGroupId && (
                                <Button variant="ghost" size="small" disabled={!isConnected} onClick={() => handleProjectChange(selectedGroupId)}>
                                    Back to “{selectedGroupName || 'the group'}”
                                </Button>
                            )}
                        </Box>
                        {projectId && projectEmpty && (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                                {projectFillable
                                    ? 'This group is empty: describe the project you want to build and ask for the plan; it will be created in this group.'
                                    : 'This group is empty: describe the project you want to build and ask for the plan; it will be saved as a new group (only the group admin can create it here).'}
                            </Typography>
                        )}
                        {!projectId && token && (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                                New project: describe what you want to build and ask for the plan; it will be saved as a new group.
                            </Typography>
                        )}
                        {projectId && !projectEmpty && (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                                {projectRepo === null
                                    ? 'This project has no repository connected: the AI only sees its tasks, milestones and team. Connect one from the GitHub page.'
                                    : aiDisabled
                                        ? CHAT_ERROR_MESSAGES.AI_ANALYSIS_DISABLED
                                        : 'Ask anything about the project, or tell me what you want to add next and I’ll help you plan it. “Propose tasks” suggests the next work from the repository. The AI sees the structure, README, dependencies, commits, issues and tasks; never the source code.'}
                            </Typography>
                        )}
                        {!projectId && (
                            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                                New project: tell me what you want to build. I’ll ask a few questions, show you a summary and turn it into tasks.
                            </Typography>
                        )}
                        {!token && (
                            <Typography variant="body2" color="warning.main">
                                No authentication token found. Please log in again.
                            </Typography>
                        )}
                        {token && !isConnected && wsError && (
                            <Typography variant="body2" color="error.light" role="status">
                                Connection problem: {wsError}
                            </Typography>
                        )}
                        {token && !isConnected && (
                            <Box sx={{ mt: 1 }}>
                                <IconButton
                                    onClick={connectWebSocket}
                                    size="small"
                                    sx={{ bgcolor: 'primary.main', color: 'white' }}
                                >
                                    🔌 Connect
                                </IconButton>
                            </Box>
                        )}

                    </Box>

                    {/* Messages Container */}
                    <Box
                        className="chat-messages-container"
                        sx={{
                            flexGrow: 1,
                            overflow: 'auto',
                            p: { xs: 0.5, sm: 1 },
                            display: 'flex',
                            flexDirection: 'column'
                        }}
                    >
                        <List sx={{ flexGrow: 1, py: 0 }}>
                            {messages.map((message) => (
                                message.type === 'repo_plan' ? (
                                    <ListItem key={message.id} sx={{ py: 1, px: 2 }}>
                                        <Box sx={{ width: '100%', maxWidth: { xs: '100%', sm: '90%' } }}>
                                            <RepoPlanCard
                                                message={message}
                                                busy={busyPlanId === message.planId}
                                                onConfirm={confirmPlan}
                                                onDiscard={discardPlan}
                                            />
                                        </Box>
                                    </ListItem>
                                ) : message.type === 'system' || message.type === 'error' ? (
                                    <ListItem
                                        key={message.id}
                                        sx={{ display: 'flex', justifyContent: 'center', py: 1, px: 2 }}
                                    >
                                        <NoticeMessage message={message} />
                                    </ListItem>
                                ) : (
                                    <ListItem
                                        key={message.id}
                                        sx={{
                                            display: 'flex',
                                            justifyContent: message.type === 'user' ? 'flex-end' : 'flex-start',
                                            alignItems: 'flex-start',
                                            py: 1,
                                            px: 2
                                        }}
                                    >
                                        <Box
                                            className="chat-message-container"
                                            sx={{
                                                display: 'flex',
                                                flexDirection: message.type === 'user' ? 'row-reverse' : 'row',
                                                alignItems: 'flex-start',
                                                maxWidth: { xs: '90%', sm: '85%', md: '80%' },
                                                gap: { xs: 0.5, sm: 1 }
                                            }}
                                        >
                                            <Avatar
                                                className="chat-avatar"
                                                sx={{
                                                    bgcolor: message.type === 'user' ? 'primary.main' : 'grey.600',
                                                    width: { xs: 28, sm: 32 },
                                                    height: { xs: 28, sm: 32 }
                                                }}
                                            >
                                                {message.type === 'user' ? <PersonIcon /> : <SmartToyIcon />}
                                            </Avatar>

                                             <Box
                                                className="chat-message-bubble"
                                                sx={{
                                                    backgroundColor: message.type === 'user'
                                                        ? 'primary.main'
                                                        : 'rgba(255, 255, 255, 0.1)',
                                                    color: 'white',
                                                    borderRadius: { xs: 1.5, sm: 2 },
                                                    p: { xs: 1.5, sm: 2 },
                                                    maxWidth: '100%',
                                                    wordWrap: 'break-word',
                                                    wordBreak: 'break-word',
                                                    // Add styles for markdown content
                                                    '& .markdown-content': {
                                                        '& p': { margin: '0 0 8px 0' },
                                                        '& p:last-child': { margin: 0 },
                                                        '& a': { color: 'secondary.main' },
                                                        '& h1,& h2,& h3,& h4': { margin: '12px 0 6px 0', fontWeight: 600, lineHeight: 1.3 },
                                                        '& h1': { fontSize: '1.2em' },
                                                        '& h2': { fontSize: '1.1em' },
                                                        '& h3': { fontSize: '1em' },
                                                        '& ul,& ol': { margin: '4px 0', paddingLeft: '20px' },
                                                        '& li': { margin: '2px 0' },
                                                        '& table': { borderCollapse: 'collapse', width: '100%', margin: '8px 0', fontSize: '0.85em' },
                                                        '& th': { backgroundColor: 'rgba(255,255,255,0.1)', padding: '6px 10px', border: '1px solid rgba(255,255,255,0.2)', textAlign: 'left', fontWeight: 600 },
                                                        '& td': { padding: '5px 10px', border: '1px solid rgba(255,255,255,0.15)' },
                                                        '& tr:nth-of-type(even)': { backgroundColor: 'rgba(255,255,255,0.04)' },
                                                        '& code': { backgroundColor: 'rgba(0,0,0,0.3)', padding: '1px 5px', borderRadius: '3px', fontSize: '0.88em', fontFamily: 'monospace' },
                                                        '& pre': { backgroundColor: 'rgba(0,0,0,0.3)', padding: '10px', borderRadius: '6px', overflowX: 'auto', margin: '8px 0' },
                                                        '& pre code': { backgroundColor: 'transparent', padding: 0 },
                                                        '& blockquote': { borderLeft: '3px solid rgba(255,255,255,0.3)', margin: '6px 0', paddingLeft: '12px', opacity: 0.85 },
                                                        '& hr': { border: 'none', borderTop: '1px solid rgba(255,255,255,0.15)', margin: '10px 0' },
                                                        '& strong': { fontWeight: 700 },
                                                        '& em': { fontStyle: 'italic' },
                                                    }
                                                }}
                                            >
                                                <Box className="markdown-content">
                                                    {message.type === 'user' ? (
                                                        <Typography variant="body1" sx={{ mb: 0.5 }}>
                                                            {message.content}
                                                        </Typography>
                                                    ) : (
                                                        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS}>
                                                            {message.streaming ? `${message.content} ▍` : message.content}
                                                        </ReactMarkdown>
                                                    )}
                                                </Box>
                                                <Typography
                                                    variant="caption"
                                                    sx={{
                                                        opacity: 0.7,
                                                        fontSize: '0.75rem',
                                                        mt: 1, // Add margin top for spacing
                                                        display: 'block' // Ensure it's on a new line
                                                    }}
                                                >
                                                    {formatTime(message.timestamp)}
                                                </Typography>
                                            </Box>
                                        </Box>
                                    </ListItem>
                                )
                            ))}

                            {/* Typing Indicator */}
                            {waiting && !streaming && (
                                <ListItem
                                    sx={{
                                        display: 'flex',
                                        justifyContent: 'flex-start',
                                        alignItems: 'flex-start',
                                        py: 1,
                                        px: 2
                                    }}
                                >
                                    <Box
                                        sx={{
                                            display: 'flex',
                                            alignItems: 'flex-start',
                                            gap: 1
                                        }}
                                    >
                                        <Avatar
                                            sx={{
                                                bgcolor: 'grey.600',
                                                width: 32,
                                                height: 32
                                            }}
                                        >
                                            <SmartToyIcon />
                                        </Avatar>

                                        <Box
                                            sx={{
                                                backgroundColor: 'rgba(255, 255, 255, 0.1)',
                                                borderRadius: 2,
                                                p: 2,
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 1
                                            }}
                                        >
                                            <CircularProgress size={16} />
                                            <Typography variant="body2" sx={{ fontStyle: 'italic' }} aria-live="polite">
                                                {analysis
                                                    ? (ANALYSIS_STAGE_TEXT[analysis.stage] || 'Preparing the repository analysis…')
                                                    : 'Thinking...'}
                                            </Typography>
                                        </Box>
                                    </Box>
                                </ListItem>
                            )}
                        </List>

                        {/* Auto-scroll anchor */}
                        <div ref={messagesEndRef} />
                    </Box>

                    {/* Message Input */}
                    <Box
                        component="form"
                        onSubmit={handleSendMessage}
                        className="chat-input-container"
                        sx={{
                            p: { xs: 1.5, sm: 2 },
                            borderTop: '1px solid rgba(255, 255, 255, 0.1)',
                            display: 'flex',
                            // Buttons keep their size and stay next to the last line when the text box grows:
                            // the bottom margin skips the character counter (about 24px) and centers them on the line.
                            alignItems: 'flex-end',
                            gap: { xs: 0.5, sm: 1 },
                            '& > .MuiIconButton-root, & > span': { flexShrink: 0, mb: { xs: '31px', sm: '32px' } },
                        }}
                    >
                        <TextField
                            ref={inputRef}
                            fullWidth
                            multiline
                            maxRows={4}
                            value={inputMessage}
                            onChange={(e) => setInputMessage(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder={projectId
                                ? `Ask about “${projectName || 'the project'}”…`
                                : 'Tell me about the project you want to build…'}
                            inputProps={{
                                maxLength: inputLimit,
                                'aria-label': 'Message',
                                'aria-describedby': 'chat-input-counter',
                            }}
                            helperText={
                                <span id="chat-input-counter">{`${inputMessage.length}/${inputLimit}`}</span>
                            }
                            FormHelperTextProps={{ sx: { textAlign: 'right', m: 0, mt: 0.5 } }}
                            variant="outlined"
                            className="chat-input"
                            sx={{
                                '& .MuiOutlinedInput-root': {
                                    backgroundColor: 'rgba(255, 255, 255, 0.05)',
                                    fontSize: { xs: '0.9rem', sm: '1rem' }
                                }
                            }}
                        />
                        {projectId && !analysisBlocked && (
                            <Tooltip title="Propose the next tasks for the project (analyzes the repository; once per minute)">
                                <span>
                                    <IconButton
                                        aria-label="Propose tasks"
                                        onClick={() => startAnalysis(projectId, '')}
                                        disabled={Boolean(analysis) || isTyping || !isConnected}
                                    >
                                        <PlaylistAddIcon />
                                    </IconButton>
                                </span>
                            </Tooltip>
                        )}
                        <IconButton
                            type="submit"
                            aria-label="Send message"
                            disabled={!inputMessage.trim() || isTyping || Boolean(analysis) || !isConnected
                                || inputMessage.trim().length > MAX_MESSAGE}
                            sx={{
                                bgcolor: 'primary.main',
                                color: 'white',
                                '&:hover': {
                                    bgcolor: 'primary.dark',
                                },
                                '&:disabled': {
                                    bgcolor: 'grey.600',
                                    color: 'grey.400'
                                }
                            }}
                        >
                            <SendIcon />
                        </IconButton>
                    </Box>
                </Paper>
            </Container>
            <Snackbar
                open={Boolean(notice)}
                autoHideDuration={4000}
                onClose={(event, reason) => { if (reason !== 'clickaway') setNotice(''); }}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
            >
                <Alert onClose={() => setNotice('')} severity="error" sx={{ width: '100%' }}>
                    {notice}
                </Alert>
            </Snackbar>
        </ThemeProvider>
    );
}

export default ChatPage;
