import React, { useState, useEffect, useContext, useRef, useCallback, useMemo } from 'react';
import { GroupContext } from './GroupContext';
import useWebSocket from '../hooks/useWebSocket';
import './AnalyticsDashboard.css';
import { WS_BASE } from '../config';
import { api, errorMessage, getAuthToken } from '../api/client';

// Role filter values: 'all', 'none' (members with no role in this group) or 'role:<name>', so a role
// named "all" or "none" cannot clash with the two special options.
const ALL_ROLES = 'all';
const NO_ROLE = 'none';
const NO_ROLE_LABEL = 'No role';
const roleValue = (name) => `role:${name}`;

const matchesRole = (member, selectedRole) => {
    if (selectedRole === ALL_ROLES) return true;
    if (selectedRole === NO_ROLE) return member.roles.length === 0;
    return member.roles.some(name => roleValue(name) === selectedRole);
};

const roleLabel = (selectedRole) => (selectedRole === NO_ROLE ? NO_ROLE_LABEL : selectedRole.replace(/^role:/, ''));

const getGradientColors = (utilization) => {
    if (utilization > 80) return { start: '#ef4444', end: '#dc2626' };
    if (utilization > 60) return { start: '#f59e0b', end: '#d97706' };
    return { start: '#10b981', end: '#059669' };
};

const RECOMMENDATIONS_ACTION = 'get_task_assignment_recommendations';

const sameGroup = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

const AI_FAILURE_TEXT = {
    LLM_TIMEOUT: 'The AI took too long to answer.',
    LLM_ERROR: 'The AI service is unavailable.',
    RATE_LIMITED: 'Too many requests: wait a minute and try again.',
    OFFLINE: 'Not connected to the server.',
    ANALYTICS_ERROR: 'The analysis could not be completed.',
    NOT_GROUP_ADMIN: 'Only team leaders can ask for recommendations.',
    VALIDATION_ERROR: 'The request was not valid.',
};
const failureText = (code) => AI_FAILURE_TEXT[code] || 'The request failed.';

// Suggestion built from the current workload when the AI does not answer (shown, never saved).
const buildFallback = (workload) => {
    const available = workload
        .filter(member => member.utilization < 80) // Less than 80% utilized
        .sort((a, b) => a.utilization - b.utilization) // Sort by availability
        .slice(0, 3) // Top 3 most available
        .map((member, index) => {
            const baseScore = 95 - (index * 5) - member.utilization;
            const roleBonus = member.role.includes('Frontend') ? 5 : member.role.includes('Backend') ? 3 : 0;
            // Without a role in this group there is no expertise to mention (not "Their No role expertise")
            const hasRole = member.roles.length > 0;

            return {
                username: member.name,
                score: Math.min(100, baseScore + roleBonus),
                reasoning: `${member.name} is currently at ${member.utilization}% capacity (${member.workload}/${member.capacity} tasks) with strong availability for new assignments.`
                    + (hasRole ? ` Their ${member.role} expertise aligns well with project requirements.` : ''),
                confidence_level: index === 0 ? 'high' : index === 1 ? 'medium' : 'low',
                development_opportunity: index === 0
                    ? `Leading this task would strengthen ${member.name}'s project leadership skills and provide exposure to cross-functional collaboration.`
                    : index === 1
                    ? `This assignment offers ${member.name} an opportunity to expand their technical expertise and take on more complex challenges.`
                    : `Working on this task would help ${member.name} develop new skills while contributing meaningfully to the project.`,
                expertise_match: hasRole ? member.role : null,
                availability_score: Math.round((100 - member.utilization) * 0.8),
                skill_alignment: roleBonus > 0 ? 'High' : 'Medium',
                workload_impact: member.utilization < 50 ? 'Low impact - good capacity' : 'Moderate impact - manageable load'
            };
        });

    if (available.length === 0) return null;
    const utilizationOf = (name) => workload.find(m => m.name === name)?.utilization;
    return {
        recommendations: available,
        suggested_plan: {
            primary_assignee: available[0].username,
            plan_type: 'solo',
            rationale: `${available[0].username} is the optimal choice with ${utilizationOf(available[0].username)}% current utilization, providing excellent capacity for focused execution while maintaining quality standards.`,
            alternative_approach: available.length > 1 ? `Consider ${available[1].username} as backup option with ${utilizationOf(available[1].username)}% utilization, or implement pair programming approach for knowledge sharing.` : 'Monitor workload distribution and consider redistributing tasks if capacity becomes constrained.',
            strategic_value: `This assignment leverages ${available[0].username}'s expertise while maintaining team balance. It provides growth opportunities and ensures project continuity.`,
            estimated_effort: 'Medium complexity - estimated 1-2 weeks based on current team velocity and task scope.',
            risk_assessment: available[0].availability_score > 70 ? 'Low risk - excellent availability and skill match' : 'Medium risk - monitor workload and provide support as needed'
        }
    };
};

// The AI recommendations panel. Like the AI Bot chat, the server keeps each group's requests and
// answers (per user, until an hour after the last tab closes): leaving the page or reloading loses
// nothing, and an answer that arrives meanwhile is there on return. The server sends the group's whole
// list ({event: 'analytics_history', groupId, entries}, newest first) on request and after each change.
const useAiRecommendations = (groupId) => {
    const [token] = useState(getAuthToken);
    const [history, setHistory] = useState([]);
    const [awaitingId, setAwaitingId] = useState(null); // sent, not yet accepted or refused
    const [notice, setNotice] = useState(null); // {code}: the AI could not take the request
    const [draft, setDraft] = useState('');
    const [category, setCategory] = useState('frontend');
    const groupRef = useRef(groupId);
    const awaitingRef = useRef(null);
    const sentTextRef = useRef('');
    groupRef.current = groupId;

    const setAwaiting = useCallback((requestId) => {
        awaitingRef.current = requestId;
        setAwaitingId(requestId);
    }, []);

    const { sendMessage, isConnected } = useWebSocket(`${WS_BASE}/insights`, token, {
        autoConnect: !!token,
        onMessage: (data) => {
            if (data.event === 'analytics_history') {
                // A late answer for the group shown before must not show up under this one.
                if (!sameGroup(data.groupId, groupRef.current)) return;
                const entries = Array.isArray(data.entries) ? data.entries : [];
                setHistory(entries);
                if (awaitingRef.current) {
                    setAwaiting(null);
                    // Accepted: the request is in the list now, so the box is ready for the next one.
                    if (entries[0]?.taskDescription === sentTextRef.current) setDraft('');
                }
            } else if (data.event === 'analytics_error') {
                if (!data.requestId || data.requestId !== awaitingRef.current) return;
                setAwaiting(null);
                setNotice({ code: data.code });
            }
        }
    });

    // Another group: its own list, asked for again below.
    useEffect(() => {
        setHistory([]);
        setNotice(null);
        setAwaiting(null);
        setDraft('');
    }, [groupId, setAwaiting]);

    useEffect(() => {
        if (!isConnected) setAwaiting(null);
        else if (groupId) sendMessage({ type: 'analytics_history', groupId });
    }, [isConnected, groupId, sendMessage, setAwaiting]);

    const ask = (teamData) => {
        const text = draft.trim();
        if (!text || awaitingRef.current) return;
        setNotice(null);
        const requestId = `analytics-${Date.now()}`;
        const sent = isConnected && sendMessage({
            type: 'analytics',
            action: RECOMMENDATIONS_ACTION,
            requestId,
            data: {
                task_description: text, // snake_case, as the Python agent expects
                task_category: category,
                group_id: groupId,
                current_team_data: teamData
            }
        });
        if (!sent) {
            setNotice({ code: 'OFFLINE' });
            return;
        }
        sentTextRef.current = text;
        setAwaiting(requestId);
    };

    return {
        history,
        notice,
        draft,
        setDraft,
        category,
        setCategory,
        ask,
        busy: awaitingId !== null || history.some(entry => entry.status === 'pending')
    };
};

const AnalyticsDashboard = () => {
    const { selectedGroupId } = useContext(GroupContext);
    const [analytics, setAnalytics] = useState(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [selectedRole, setSelectedRole] = useState(ALL_ROLES);
    const [loadError, setLoadError] = useState('');
    const [leaderOnly, setLeaderOnly] = useState(false);
    const refreshControllerRef = useRef(null);

    const assistant = useAiRecommendations(selectedGroupId);

    const handleRoleChange = useCallback((e) => setSelectedRole(e.target.value), []);

    // Fetch analytics data from the real API
    // A refresh (background) keeps the page on screen, so what is typed in the AI panel stays.
    const fetchAnalyticsData = useCallback(async (signal, { background = false } = {}) => {
        if (!selectedGroupId) {
            setLoading(false);
            return;
        }

        if (background) {
            setRefreshing(true);
        } else {
            setLoading(true);
            setLeaderOnly(false);
        }

        try {
            const json = await api.get(`/api/analytics/dashboard/${selectedGroupId}`, { signal });
            if (!json?.success) throw new Error(json?.error || 'API error');

            const { team_analytics, workload_distribution, expertise_rankings } = json.data;

            // Map team_analytics
            const members = team_analytics?.team_members || [];
            const totalActive = members.reduce((s, m) => s + (m.active_tasks || 0), 0);
            const totalCompleted = members.reduce((s, m) => s + (m.completed_tasks || 0), 0);
            const totalTasks = totalActive + totalCompleted;
            const completionRate = totalTasks > 0 ? ((totalCompleted / totalTasks) * 100).toFixed(1) : 0;

            // Map workload_distribution (roles: the member's role names in this group, maybe none)
            const workload = (workload_distribution?.workload_distribution || []).map(m => {
                const roles = Array.isArray(m.roles) ? m.roles : [];
                return {
                    name: m.username,
                    username: m.username,
                    workload: m.current_workload || 0,
                    capacity: m.capacity || 3,
                    utilization: m.utilization || 0,
                    active_tasks: m.current_workload || 0,
                    roles,
                    role: roles.length > 0 ? roles.join(', ') : NO_ROLE_LABEL,
                    status: m.status || 'available'
                };
            });

            // Map expertise_rankings (object by category → flat array with top expert per category)
            const expertiseObj = expertise_rankings?.expertise_rankings || {};
            const expertiseFlat = Object.entries(expertiseObj)
                .filter(([cat]) => cat !== 'no_expertise')
                .map(([category, users]) => {
                    const top = [...users].sort((a, b) => b.expertise_score - a.expertise_score)[0];
                    return top ? { category, expert: top.username, score: Math.round(top.expertise_score) } : null;
                })
                .filter(Boolean);

            setAnalytics({
                team_analytics: {
                    total_members: members.length,
                    active_tasks: totalActive,
                    completion_rate: parseFloat(completionRate),
                },
                workload_distribution: workload,
                expertise_rankings: expertiseFlat
            });
            setLoadError('');

        } catch (error) {
            if (error.name === 'AbortError') return;
            // The dashboard is leader-only: that is an expected state, not an error.
            if (error.code === 'NOT_GROUP_ADMIN') {
                setLeaderOnly(true);
                setLoadError('');
                setAnalytics(null);
                return;
            }
            setLoadError(errorMessage(error, 'Could not load analytics'));
            setAnalytics({
                team_analytics: { total_members: 0, active_tasks: 0, completion_rate: 0 },
                workload_distribution: [],
                expertise_rankings: []
            });
        } finally {
            // An aborted load was replaced by the next one, which owns these flags now.
            if (!signal?.aborted) {
                setLoading(false);
                setRefreshing(false);
            }
        }
    }, [selectedGroupId]);

    useEffect(() => {
        if (!selectedGroupId) return;
        const controller = new AbortController();
        fetchAnalyticsData(controller.signal);
        return () => {
            controller.abort();
            // A refresh of the previous group must not land on this one.
            refreshControllerRef.current?.abort();
            setRefreshing(false);
        };
    }, [selectedGroupId, fetchAnalyticsData]);

    const refreshAnalytics = useCallback(() => {
        refreshControllerRef.current?.abort();
        const controller = new AbortController();
        refreshControllerRef.current = controller;
        fetchAnalyticsData(controller.signal, { background: true });
    }, [fetchAnalyticsData]);

    useEffect(() => () => refreshControllerRef.current?.abort(), []);

    const workloadDistribution = useMemo(
        () => analytics?.workload_distribution || [],
        [analytics?.workload_distribution]
    );

    const fallback = useMemo(() => buildFallback(workloadDistribution), [workloadDistribution]);

    // The filter offers the roles the loaded members really hold, plus "No role" when someone has none.
    const roleOptions = useMemo(() => {
        const names = [...new Set(workloadDistribution.flatMap(m => m.roles))].sort((a, b) => a.localeCompare(b));
        const options = names.map(name => ({ value: roleValue(name), label: name }));
        if (workloadDistribution.some(m => m.roles.length === 0)) {
            options.push({ value: NO_ROLE, label: NO_ROLE_LABEL });
        }
        return options;
    }, [workloadDistribution]);

    // Another group starts unfiltered, and a role that is gone after a refresh stops filtering.
    useEffect(() => {
        setSelectedRole(ALL_ROLES);
    }, [selectedGroupId]);

    useEffect(() => {
        if (selectedRole !== ALL_ROLES && !roleOptions.some(option => option.value === selectedRole)) {
            setSelectedRole(ALL_ROLES);
        }
    }, [roleOptions, selectedRole]);

    if (loading) {
        return (
            <div className="analytics-dashboard">
                <div className="dashboard-header">
                    <h1>Team Analytics Dashboard</h1>
                    <div className="dashboard-controls">
                        <button className="refresh-btn" disabled>
                            Loading...
                        </button>
                    </div>
                </div>
                <div className="loading-container" style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: '400px',
                    gap: '20px'
                }}>
                    <div className="loading-spinner" style={{
                        width: '40px',
                        height: '40px',
                        border: '4px solid #f3f3f3',
                        borderTop: '4px solid #3498db',
                        borderRadius: '50%',
                        animation: 'spin 1s linear infinite'
                    }}></div>
                    <div className="loading-text" style={{ fontSize: '18px', fontWeight: '500', color: 'white' }}>
                        Loading analytics data...
                    </div>
                </div>
            </div>
        );
    }

    if (leaderOnly) {
        return (
            <div className="analytics-dashboard">
                <div className="dashboard-header">
                    <h1>Team Analytics Dashboard</h1>
                </div>
                <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}>
                    <div style={{ color: 'white', textAlign: 'center', maxWidth: 520 }}>
                        <div style={{ fontSize: '20px', fontWeight: 600, marginBottom: 8 }}>
                            Team leaders only
                        </div>
                        <div style={{ fontSize: '16px', opacity: 0.8 }}>
                            The analytics dashboard is only available to the group leader. Ask your leader
                            to review the metrics, or switch to a group you manage.
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (!analytics) {
        return (
            <div className="analytics-dashboard">
                <div className="dashboard-header">
                    <h1>Team Analytics Dashboard</h1>
                </div>
                <div className="loading-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}>
                    <div className="loading-text" style={{ fontSize: '18px', color: 'white' }}>
                        Select a group to view analytics.
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="analytics-dashboard">
            <div className="dashboard-header">
                <h1>Team Analytics Dashboard</h1>
                <div className="dashboard-controls">
                    <select
                        value={selectedRole}
                        onChange={handleRoleChange}
                        className="role-selector"
                        aria-label="Filter by role"
                    >
                        <option value={ALL_ROLES}>All Roles</option>
                        {roleOptions.map(option => (
                            <option key={option.value} value={option.value}>
                                {option.label}
                            </option>
                        ))}
                    </select>
                    <button onClick={refreshAnalytics} className="refresh-btn" disabled={refreshing}>
                        {refreshing ? 'Refreshing...' : 'Refresh'}
                    </button>
                </div>
            </div>

            {loadError && (
                <div role="alert" style={{
                    margin: '0 0 16px',
                    padding: '10px 14px',
                    borderRadius: '10px',
                    background: 'rgba(239, 68, 68, 0.12)',
                    border: '1px solid rgba(239, 68, 68, 0.4)',
                    color: '#fca5a5'
                }}>
                    Could not load analytics data: {loadError}
                </div>
            )}

            <div className="metrics-grid">
                <MetricCard
                    title="Team Members"
                    value={analytics.team_analytics?.total_members || 0}
                    icon="👥"
                    color="blue"
                />
                <MetricCard
                    title="Active Tasks"
                    value={analytics.team_analytics?.active_tasks || 0}
                    icon="📋"
                    color="green"
                />
                <MetricCard
                    title="Project Completion"
                    value={`${(analytics.team_analytics?.completion_rate || 0).toFixed(1)}%`}
                    icon="✅"
                    color="purple"
                />
            </div>

            <div className="dashboard-content">
                <div className="chart-section">
                    <h2>Team Workload Distribution</h2>
                    <WorkloadChart data={workloadDistribution} selectedRole={selectedRole} />
                </div>

                <div className="expertise-section">
                    <h2>Category Expertise</h2>
                    <ExpertiseList data={analytics.expertise_rankings || []} />
                </div>
            </div>

            <div className="recommendations-section">
                <TaskRecommendations
                    assistant={assistant}
                    fallback={fallback}
                    teamData={{
                        workload_distribution: analytics.workload_distribution,
                        expertise_rankings: analytics.expertise_rankings,
                        team_analytics: analytics.team_analytics
                    }}
                />
            </div>

        </div>
    );
};

const MetricCard = React.memo(({ title, value, icon, color }) => (
    <div className={`metric-card ${color}`}>
        <div className="metric-icon">{icon}</div>
        <div className="metric-content">
            <div className="metric-value">{value}</div>
            <div className="metric-title">{title}</div>
        </div>
    </div>
));

const WorkloadChart = React.memo(({ data, selectedRole }) => {
    // A member matches when any of their roles is the selected one (data may be missing: treat it as empty)
    const filteredData = useMemo(() => {
        const workloadData = Array.isArray(data) ? data : [];
        return workloadData.filter(member => matchesRole(member, selectedRole));
    }, [data, selectedRole]);

    return (
        <div className="workload-chart">
            {filteredData.length === 0 ? (
                <div className="no-data-message">
                    {selectedRole === ALL_ROLES ? 'No workload data available' : `No team members found for role: ${roleLabel(selectedRole)}`}
                </div>
            ) : (
                filteredData.map((member, index) => {
            const utilization = member.utilization || 0;
            const colors = getGradientColors(utilization);

            return (
                <div key={index} className="workload-bar">
                    <div className="member-info">
                        <div className="member-name">{member.name}</div>
                        <div className="member-role">{member.role}</div>
                    </div>
                    <div className="bar-container">
                        <div
                            className="workload-fill"
                            style={{
                                width: `${utilization}%`,
                                '--fill-color': colors.start,
                                '--fill-color-end': colors.end
                            }}
                        />
                        <div className="workload-text">
                            {member.workload}/{member.capacity} ({utilization}%)
                        </div>
                    </div>
                </div>
            );
        })
            )}
        </div>
    );
});

const ExpertiseList = ({ data }) => {
    const expertiseArray = Array.isArray(data) ? data : [];

    return (
        <div className="expertise-list">
            {expertiseArray.length > 0 ? (
                expertiseArray.map((item, index) => (
                    <div key={index} className="expertise-item">
                        <div className="expertise-category">{item.category}</div>
                        <div className="expertise-expert">{item.expert}</div>
                        <div className="expertise-score">{item.score}/100</div>
                    </div>
                ))
            ) : (
                <div className="no-data-message">No expertise data available</div>
            )}
        </div>
    );
};

// What the AI (or the workload fallback) recommends for one request.
const RecommendationResult = ({ recommendations = [], suggestedPlan = null }) => (
    <>
        {recommendations.length > 0 && (
            <div className="recommendations-list">
                <h3>Recommended Assignees:</h3>
                {recommendations.map((rec, index) => (
                    <div key={index} className="recommendation-card">
                        <div className="rec-header">
                            <span className="rec-rank">#{index + 1}</span>
                            <span className="rec-name">{rec.username}</span>
                            <span className="rec-score">{rec.score}/100</span>
                            {rec.confidence_level && (
                                <span className={`rec-confidence ${rec.confidence_level}`}>
                                    {rec.confidence_level}
                                </span>
                            )}
                        </div>
                        
                        <div className="rec-reasoning">{rec.reasoning}</div>
                        
                        {rec.expertise_match && (
                            <div className="rec-expertise">
                                <strong>Expertise:</strong> {rec.expertise_match}
                                {rec.skill_alignment && (
                                    <span className={`skill-alignment ${rec.skill_alignment?.toLowerCase()}`}>
                                        ({rec.skill_alignment} alignment)
                                    </span>
                                )}
                            </div>
                        )}
                        
                        {rec.availability_score && (
                            <div className="rec-availability">
                                <strong>Availability:</strong> {rec.availability_score}% available
                                {rec.workload_impact && (
                                    <span className="workload-impact"> - {rec.workload_impact}</span>
                                )}
                            </div>
                        )}
                        
                        {rec.development_opportunity && (
                            <div className="rec-development">
                                <strong>Growth Opportunity:</strong> {rec.development_opportunity}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        )}

        {suggestedPlan && (
            <div className="suggested-plan">
                <h3>AI Assignment Strategy:</h3>
                <div className="plan-card">
                    <div className="plan-header">
                        <span className="plan-type">{suggestedPlan.plan_type || 'solo'}</span>
                        <span className="plan-assignee">
                            Primary: {suggestedPlan.primary_assignee}
                        </span>
                    </div>
                    <div className="plan-rationale">
                        <strong>Rationale:</strong> {suggestedPlan.rationale}
                    </div>
                    
                    {suggestedPlan.estimated_effort && (
                        <div className="plan-effort">
                            <strong>Estimated Effort:</strong> {suggestedPlan.estimated_effort}
                        </div>
                    )}
                    
                    {suggestedPlan.risk_assessment && (
                        <div className="plan-risks">
                            <strong>Risk Assessment:</strong> {suggestedPlan.risk_assessment}
                        </div>
                    )}
                    
                    {suggestedPlan.alternative_approach && (
                        <div className="plan-alternative">
                            <strong>Alternative Approach:</strong> {suggestedPlan.alternative_approach}
                        </div>
                    )}
                    
                    {suggestedPlan.strategic_value && (
                        <div className="plan-strategic">
                            <strong>Strategic Value:</strong> {suggestedPlan.strategic_value}
                        </div>
                    )}
                </div>
            </div>
        )}
    </>
);

const STATUS_LABEL = { pending: 'Analyzing...', done: 'Answered', failed: 'No AI answer' };

const formatTime = (iso) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
};

const FallbackResult = ({ reason, fallback, saved }) => (
    <>
        <div className="ai-history-note">
            {reason}{fallback ? ` Suggestion based on the current workload${saved ? '' : ' (not saved)'}:` : ''}
        </div>
        {fallback && <RecommendationResult recommendations={fallback.recommendations} suggestedPlan={fallback.suggested_plan} />}
    </>
);

// One saved request; only the newest starts open.
const HistoryEntry = ({ entry, open, fallback }) => (
    <details className="ai-history-entry" open={open}>
        <summary className="ai-history-question">
            <span className="ai-history-text">{entry.taskDescription}</span>
            <span className="ai-history-meta">{entry.taskCategory} · {formatTime(entry.createdAt)}</span>
            <span className={`ai-history-status ${entry.status}`}>{STATUS_LABEL[entry.status] || entry.status}</span>
        </summary>
        <div className="ai-history-body">
            {entry.status === 'pending' && (
                <div className="ai-history-note">
                    The AI is analyzing this task. You can leave this page: the answer will be here when you come back.
                </div>
            )}
            {entry.status === 'done' && (
                (entry.recommendations?.length > 0 || entry.suggestedPlan)
                    ? <RecommendationResult recommendations={entry.recommendations || []} suggestedPlan={entry.suggestedPlan} />
                    : <div className="ai-history-note">The AI found no one to recommend for this task.</div>
            )}
            {entry.status === 'failed' && (
                <FallbackResult reason={failureText(entry.error?.code)} fallback={fallback} saved />
            )}
        </div>
    </details>
);

const TaskRecommendations = ({ assistant, fallback, teamData }) => {
    const { history, notice, draft, setDraft, category, setCategory, ask, busy } = assistant;

    return (
        <div className="recommendations-panel">
            <h2>AI Task Assignment Recommendations</h2>

            <div className="task-input">
                <div className="input-group">
                    <label htmlFor="ai-task-description">Task Description:</label>
                    <textarea
                        id="ai-task-description"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder="Describe the task you need to assign..."
                        rows={3}
                    />
                </div>

                <div className="input-group">
                    <label htmlFor="ai-task-category">Category:</label>
                    <select
                        id="ai-task-category"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                    >
                        <option value="frontend">Frontend</option>
                        <option value="backend">Backend</option>
                        <option value="database">Database</option>
                        <option value="testing">Testing</option>
                        <option value="general">General</option>
                    </select>
                </div>

                <button
                    onClick={() => ask(teamData)}
                    disabled={busy || !draft.trim()}
                    className="get-recommendations-btn"
                >
                    {busy ? 'Analyzing...' : 'Get Recommendations'}
                </button>
            </div>

            {notice && (
                <div className="ai-notice" role="alert">
                    <FallbackResult reason={failureText(notice.code)} fallback={fallback} saved={false} />
                </div>
            )}

            {history.length > 0 && (
                <div className="ai-history">
                    <h3>Your requests for this group</h3>
                    {history.map((entry, index) => (
                        <HistoryEntry key={entry.requestId} entry={entry} open={index === 0} fallback={fallback} />
                    ))}
                </div>
            )}
        </div>
    );
};

export default AnalyticsDashboard;