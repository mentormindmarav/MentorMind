import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { User as FirebaseUser } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Award,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cn } from '../lib/utils';

export interface DashboardUserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  joinedAt: any;
  role: 'user' | 'admin';
  customVoices?: any[];
  targetGrade?: string;
  targetTopicsGoal?: number;
  targetMessagesGoal?: number;
}

interface KnowledgeTopic {
  id: string;
  title: string;
  subject?: string;
  content: string;
  type: 'insight' | 'code' | 'topic';
  mastered?: boolean;
  timestamp: any;
}

interface AcademicTaskItem {
  id: string;
  title: string;
  deadline: string | null;
  completed: boolean;
  createdAt: any;
}

interface RecentMessageItem {
  id: string;
  text: string;
  sender: 'user' | 'ai';
  timestamp: any;
}

interface StudentDashboardProps {
  user: FirebaseUser;
  profile: DashboardUserProfile | null;
  onOpenSidebar: () => void;
  onNavigate: (tab: 'dashboard' | 'chat' | 'lab' | 'playground' | 'knowledge' | 'profile' | 'mentorship' | 'founders') => void;
  onProfileUpdate: (profile: DashboardUserProfile) => void;
}

const SUBJECT_OPTIONS = ['Mathematics', 'Science', 'Physics', 'Chemistry', 'Biology', 'Computer Science', 'English', 'History', 'General'];

function formatFirestoreDate(ts: any): string {
  if (!ts) return 'Just now';
  try {
    const date = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
    if (Number.isNaN(date.getTime())) return 'Recent';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return 'Recent';
  }
}

function getStandingLabel(progress: number): { grade: string; label: string } {
  if (progress >= 95) return { grade: 'A+', label: 'A+ Goal Achieved' };
  if (progress >= 80) return { grade: 'A', label: 'Almost at A+' };
  if (progress >= 60) return { grade: 'B+', label: 'Strong Momentum' };
  if (progress >= 40) return { grade: 'B', label: 'Steady Progress' };
  return { grade: 'C+', label: 'Building Foundation' };
}

export function StudentDashboard({
  user,
  profile,
  onOpenSidebar,
  onNavigate,
  onProfileUpdate,
}: StudentDashboardProps) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<Error | null>(null);

  const [messagesSentCount, setMessagesSentCount] = useState(0);
  const [totalMessagesCount, setTotalMessagesCount] = useState(0);
  const [recentUserMessages, setRecentUserMessages] = useState<RecentMessageItem[]>([]);
  const [tasks, setTasks] = useState<AcademicTaskItem[]>([]);
  const [topics, setTopics] = useState<KnowledgeTopic[]>([]);

  const [targetGrade, setTargetGrade] = useState(profile?.targetGrade || 'A+');
  const [targetTopicsGoal, setTargetTopicsGoal] = useState(profile?.targetTopicsGoal || 10);
  const [targetMessagesGoal, setTargetMessagesGoal] = useState(profile?.targetMessagesGoal || 25);

  const [isEditingGoals, setIsEditingGoals] = useState(false);
  const [draftTopicsGoal, setDraftTopicsGoal] = useState(String(profile?.targetTopicsGoal || 10));
  const [draftMessagesGoal, setDraftMessagesGoal] = useState(String(profile?.targetMessagesGoal || 25));
  const [isSavingGoals, setIsSavingGoals] = useState(false);

  const [isAddingTopic, setIsAddingTopic] = useState(false);
  const [newTopicTitle, setNewTopicTitle] = useState('');
  const [newTopicSubject, setNewTopicSubject] = useState('Mathematics');
  const [newTopicNotes, setNewTopicNotes] = useState('');
  const [newTopicMastered, setNewTopicMastered] = useState(true);
  const [isSavingTopic, setIsSavingTopic] = useState(false);

  const [topicFilter, setTopicFilter] = useState<'all' | 'mastered' | 'in_progress'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);

  if (fatalError) {
    throw fatalError;
  }

  const fetchDashboardData = useCallback(async (isManualRefresh = false) => {
    if (!user?.uid) return;
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);

    try {
      // 1. User profile goals
      const userRef = doc(db, 'users', user.uid);
      let userSnap;
      try {
        userSnap = await getDoc(userRef);
      } catch (err) {
        if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
          handleFirestoreError(err, OperationType.GET, `users/${user.uid}`);
        }
        throw err;
      }

      if (userSnap.exists()) {
        const data = userSnap.data() as DashboardUserProfile;
        setTargetGrade(data.targetGrade || 'A+');
        const tGoal = typeof data.targetTopicsGoal === 'number' && data.targetTopicsGoal > 0 ? data.targetTopicsGoal : 10;
        const mGoal = typeof data.targetMessagesGoal === 'number' && data.targetMessagesGoal > 0 ? data.targetMessagesGoal : 25;
        setTargetTopicsGoal(tGoal);
        setTargetMessagesGoal(mGoal);
        setDraftTopicsGoal(String(tGoal));
        setDraftMessagesGoal(String(mGoal));
      }

      // 2. Exact count of messages sent by the student + total messages
      const messagesCol = collection(db, 'users', user.uid, 'messages');
      try {
        const [sentCountSnap, totalCountSnap, recentMessagesSnap] = await Promise.all([
          getCountFromServer(query(messagesCol, where('sender', '==', 'user'))),
          getCountFromServer(messagesCol),
          getDocs(query(messagesCol, orderBy('timestamp', 'desc'), limit(20))),
        ]);
        setMessagesSentCount(sentCountSnap.data().count);
        setTotalMessagesCount(totalCountSnap.data().count);
        const recentSent = recentMessagesSnap.docs
          .map((d) => ({ id: d.id, ...d.data() } as RecentMessageItem))
          .filter((m) => m.sender === 'user')
          .slice(0, 5);
        setRecentUserMessages(recentSent);
      } catch (err) {
        if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/messages`);
        }
        throw err;
      }

      // 3. Academic tasks
      const tasksCol = collection(db, 'users', user.uid, 'tasks');
      try {
        const tasksSnap = await getDocs(query(tasksCol, orderBy('createdAt', 'desc'), limit(50)));
        setTasks(tasksSnap.docs.map((d) => ({ id: d.id, ...d.data() } as AcademicTaskItem)));
      } catch (err) {
        if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/tasks`);
        }
        throw err;
      }

      // 4. Knowledge / Topics Mastered
      const knowledgeCol = collection(db, 'users', user.uid, 'knowledge');
      try {
        const knowledgeSnap = await getDocs(query(knowledgeCol, orderBy('timestamp', 'desc'), limit(50)));
        setTopics(knowledgeSnap.docs.map((d) => ({ id: d.id, ...d.data() } as KnowledgeTopic)));
      } catch (err) {
        if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
          handleFirestoreError(err, OperationType.LIST, `users/${user.uid}/knowledge`);
        }
        throw err;
      }

      setLastSyncedAt(new Date());
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('{') && err.message.includes('authInfo')) {
        setFatalError(err);
      } else {
        console.error('Student Dashboard fetch error:', err);
        setErrorMsg('Could not sync your latest Firestore metrics. Please check your connection and retry.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user?.uid]);

  useEffect(() => {
    fetchDashboardData(false);
  }, [fetchDashboardData]);

  const completedTasks = useMemo(() => tasks.filter((t) => t.completed), [tasks]);
  const pendingTasks = useMemo(() => tasks.filter((t) => !t.completed), [tasks]);
  const masteredTopicsList = useMemo(() => topics.filter((t) => t.mastered !== false), [topics]);

  const totalTopicsMastered = masteredTopicsList.length + completedTasks.length;

  const topicProgressRatio = Math.min(1, totalTopicsMastered / Math.max(1, targetTopicsGoal));
  const messageProgressRatio = Math.min(1, messagesSentCount / Math.max(1, targetMessagesGoal));
  const aPlusProgress = Math.round((topicProgressRatio * 0.65 + messageProgressRatio * 0.35) * 100);
  const standing = getStandingLabel(aPlusProgress);

  const filteredTopics = useMemo(() => {
    return topics.filter((item) => {
      const isMastered = item.mastered !== false;
      if (topicFilter === 'mastered' && !isMastered) return false;
      if (topicFilter === 'in_progress' && isMastered) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          item.title.toLowerCase().includes(q) ||
          (item.subject || '').toLowerCase().includes(q) ||
          item.content.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [topics, topicFilter, searchQuery]);

  const handleSaveGoals = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedTopics = Math.max(1, Math.min(200, parseInt(draftTopicsGoal, 10) || 10));
    const parsedMessages = Math.max(1, Math.min(500, parseInt(draftMessagesGoal, 10) || 25));

    setIsSavingGoals(true);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        targetGrade: 'A+',
        targetTopicsGoal: parsedTopics,
        targetMessagesGoal: parsedMessages,
      });
      setTargetTopicsGoal(parsedTopics);
      setTargetMessagesGoal(parsedMessages);
      setIsEditingGoals(false);
      if (profile) {
        onProfileUpdate({
          ...profile,
          targetGrade: 'A+',
          targetTopicsGoal: parsedTopics,
          targetMessagesGoal: parsedMessages,
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
        setFatalError(new Error(JSON.stringify({ error: err.message, operationType: OperationType.UPDATE, path: `users/${user.uid}` })));
      } else {
        setErrorMsg('Unable to update A+ goal targets right now.');
      }
    } finally {
      setIsSavingGoals(false);
    }
  };

  const handleAddTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTopicTitle.trim() || isSavingTopic) return;
    setIsSavingTopic(true);
    try {
      const payload = {
        title: newTopicTitle.trim().slice(0, 140),
        subject: newTopicSubject,
        content: newTopicNotes.trim().slice(0, 1000) || `Studied ${newTopicTitle.trim()} in ${newTopicSubject}.`,
        type: 'topic' as const,
        mastered: newTopicMastered,
        timestamp: serverTimestamp(),
      };
      const docRef = await addDoc(collection(db, 'users', user.uid, 'knowledge'), payload);
      setTopics((prev) => [{ id: docRef.id, ...payload, timestamp: new Date() }, ...prev]);
      setNewTopicTitle('');
      setNewTopicNotes('');
      setNewTopicMastered(true);
      setIsAddingTopic(false);
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
        try {
          handleFirestoreError(err, OperationType.CREATE, `users/${user.uid}/knowledge`);
        } catch (wrapped) {
          setFatalError(wrapped as Error);
        }
      } else {
        setErrorMsg('Failed to save topic to Firestore.');
      }
    } finally {
      setIsSavingTopic(false);
    }
  };

  const handleToggleTopicMastery = async (topic: KnowledgeTopic) => {
    const nextMastered = topic.mastered === false;
    try {
      await updateDoc(doc(db, 'users', user.uid, 'knowledge', topic.id), {
        mastered: nextMastered,
      });
      setTopics((prev) => prev.map((t) => (t.id === topic.id ? { ...t, mastered: nextMastered } : t)));
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}/knowledge/${topic.id}`);
        } catch (wrapped) {
          setFatalError(wrapped as Error);
        }
      } else {
        setErrorMsg('Failed to update topic mastery status.');
      }
    }
  };

  const handleDeleteTopic = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'users', user.uid, 'knowledge', id));
      setTopics((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
        try {
          handleFirestoreError(err, OperationType.DELETE, `users/${user.uid}/knowledge/${id}`);
        } catch (wrapped) {
          setFatalError(wrapped as Error);
        }
      } else {
        setErrorMsg('Failed to remove topic.');
      }
    }
  };

  const handleToggleTask = async (task: AcademicTaskItem) => {
    const nextCompleted = !task.completed;
    try {
      await updateDoc(doc(db, 'users', user.uid, 'tasks', task.id), {
        completed: nextCompleted,
      });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, completed: nextCompleted } : t)));
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes('permission')) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}/tasks/${task.id}`);
        } catch (wrapped) {
          setFatalError(wrapped as Error);
        }
      } else {
        setErrorMsg('Failed to update academic objective.');
      }
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* Top Bar */}
      <header className="px-4 md:px-8 py-4 border-b border-border bg-card/80 backdrop-blur-md flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={onOpenSidebar}
            className="lg:hidden p-2 rounded-lg hover:bg-muted text-foreground transition-colors"
            title="Open navigation"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-muted-foreground hidden sm:inline whitespace-nowrap">Workspace</span>
            <ChevronRight className="w-4 h-4 text-muted-foreground hidden sm:inline shrink-0" />
            <h2 className="font-semibold text-foreground truncate">Student Dashboard</h2>
            {lastSyncedAt && (
              <span className="hidden md:inline text-xs text-muted-foreground font-mono tabular-nums whitespace-nowrap">
                · Synced {lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => fetchDashboardData(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-background hover:bg-muted text-xs font-medium text-foreground transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
          <button
            onClick={() => setIsAddingTopic((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Log Topic
          </button>
        </div>
      </header>

      {/* Main Scrollable Viewport */}
      <div className="flex-1 overflow-y-auto p-4 md:p-8">
        <div className="max-w-6xl mx-auto space-y-6">
          {errorMsg && (
            <div className="p-4 rounded-xl border border-destructive/30 bg-destructive/10 text-destructive text-sm flex items-center justify-between gap-4">
              <span>{errorMsg}</span>
              <button
                onClick={() => fetchDashboardData(true)}
                className="px-3 py-1.5 rounded-lg bg-destructive text-white text-xs font-medium whitespace-nowrap shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {/* A+ Goal Progress Card */}
          <section className="rounded-2xl border border-border bg-card p-6 md:p-8 space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-medium text-primary">
                  <Target className="w-4 h-4" />
                  <span>{targetGrade} Academic Mastery Goal</span>
                </div>
                <h1 className="text-2xl md:text-3xl font-heading font-bold tracking-tight text-foreground">
                  {profile?.displayName || user.displayName || 'Student'}&apos;s Progress Toward {targetGrade}
                </h1>
                <p className="text-sm text-muted-foreground">
                  Calculated from your Firestore study records: {totalTopicsMastered} of {targetTopicsGoal} topics mastered · {messagesSentCount} of {targetMessagesGoal} mentor messages sent.
                </p>
              </div>

              <div className="flex items-center gap-4 shrink-0">
                <div className="text-right">
                  <div className="text-3xl md:text-4xl font-bold font-mono tabular-nums text-foreground">
                    {loading ? '--' : `${aPlusProgress}%`}
                  </div>
                  <div className="text-xs font-medium text-muted-foreground">
                    Current standing: <span className="text-foreground font-semibold">{standing.grade}</span> · {standing.label}
                  </div>
                </div>
                <button
                  onClick={() => setIsEditingGoals((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border hover:bg-muted text-xs font-medium text-foreground transition-colors whitespace-nowrap shrink-0"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Edit Targets
                </button>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="space-y-2">
              <div className="w-full h-3 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full rounded-full bg-primary transition-all duration-500"
                  style={{ width: `${loading ? 0 : Math.max(2, aPlusProgress)}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground font-mono tabular-nums">
                <span>Topics Mastery Weight (65%): {Math.round(topicProgressRatio * 100)}%</span>
                <span>Mentor Engagement Weight (35%): {Math.round(messageProgressRatio * 100)}%</span>
              </div>
            </div>

            {/* Edit Targets Inline Drawer */}
            {isEditingGoals && (
              <form onSubmit={handleSaveGoals} className="pt-4 border-t border-border grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground block">Target Topics to Master</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={draftTopicsGoal}
                    onChange={(e) => setDraftTopicsGoal(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm font-mono tabular-nums text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground block">Target Messages Sent</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={draftMessagesGoal}
                    onChange={(e) => setDraftMessagesGoal(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm font-mono tabular-nums text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={isSavingGoals}
                    className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    {isSavingGoals ? 'Saving...' : 'Save Targets'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingGoals(false)}
                    className="px-3 py-2 rounded-lg border border-border text-xs font-medium text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* 4-Column KPI Strip */}
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="rounded-xl border border-border bg-card p-5 space-y-3 animate-pulse">
                  <div className="h-3 w-24 bg-muted rounded" />
                  <div className="h-8 w-16 bg-muted rounded" />
                  <div className="h-3 w-32 bg-muted rounded" />
                </div>
              ))}
            </div>
          ) : (
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>A+ Goal Progress</span>
                  <Award className="w-4 h-4 text-primary" />
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-foreground">{aPlusProgress}%</div>
                <p className="text-xs text-muted-foreground">
                  Projected grade {standing.grade} · {standing.label}
                </p>
              </div>

              <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>Messages Sent</span>
                  <MessageSquare className="w-4 h-4 text-primary" />
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-foreground">{messagesSentCount}</div>
                <p className="text-xs text-muted-foreground font-mono tabular-nums">
                  {totalMessagesCount} total msgs · Goal {targetMessagesGoal}
                </p>
              </div>

              <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>Topics Mastered</span>
                  <BookOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-foreground">{totalTopicsMastered}</div>
                <p className="text-xs text-muted-foreground font-mono tabular-nums">
                  {masteredTopicsList.length} topics · {completedTasks.length} tasks done
                </p>
              </div>

              <div className="rounded-xl border border-border bg-card p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-muted-foreground">
                  <span>Active Objectives</span>
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-foreground">{pendingTasks.length}</div>
                <p className="text-xs text-muted-foreground">
                  {pendingTasks.length === 0 ? 'All tasks cleared' : 'Pending in Academic Engine'}
                </p>
              </div>
            </section>
          )}

          {/* Add Topic Inline Form */}
          {isAddingTopic && (
            <form onSubmit={handleAddTopic} className="rounded-2xl border border-primary/30 bg-card p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-foreground">Log Studied Topic to Firestore</h3>
                <button
                  type="button"
                  onClick={() => setIsAddingTopic(false)}
                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground block">Topic Title</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g., Quadratic Equations & Discriminant"
                    value={newTopicTitle}
                    onChange={(e) => setNewTopicTitle(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-muted-foreground block">Subject</label>
                  <select
                    value={newTopicSubject}
                    onChange={(e) => setNewTopicSubject(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    {SUBJECT_OPTIONS.map((sub) => (
                      <option key={sub} value={sub}>{sub}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground block">Key Summary / Takeaway</label>
                <textarea
                  rows={2}
                  placeholder="Write what you mastered or key formulas to remember..."
                  value={newTopicNotes}
                  onChange={(e) => setNewTopicNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <label className="inline-flex items-center gap-2 text-sm text-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={newTopicMastered}
                    onChange={(e) => setNewTopicMastered(e.target.checked)}
                    className="rounded border-border text-primary focus:ring-primary"
                  />
                  Mark as mastered immediately
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddingTopic(false)}
                    className="px-4 py-2 rounded-lg border border-border text-xs font-medium text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingTopic || !newTopicTitle.trim()}
                    className="px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 disabled:opacity-50"
                  >
                    {isSavingTopic ? 'Saving...' : 'Save Topic'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* 2-Column Main Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Topics Mastered (7 cols) */}
            <section className="lg:col-span-7 rounded-2xl border border-border bg-card overflow-hidden">
              <div className="p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-foreground">Topics Mastered &amp; Study Log</h3>
                  <p className="text-xs text-muted-foreground">Synced from your Firestore knowledge collection</p>
                </div>

                <div className="flex items-center gap-1 p-1 rounded-lg bg-muted shrink-0">
                  <button
                    onClick={() => setTopicFilter('all')}
                    className={cn(
                      'px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0',
                      topicFilter === 'all' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    All ({topics.length})
                  </button>
                  <button
                    onClick={() => setTopicFilter('mastered')}
                    className={cn(
                      'px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0',
                      topicFilter === 'mastered' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    Mastered ({masteredTopicsList.length})
                  </button>
                  <button
                    onClick={() => setTopicFilter('in_progress')}
                    className={cn(
                      'px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0',
                      topicFilter === 'in_progress' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    Review ({topics.length - masteredTopicsList.length})
                  </button>
                </div>
              </div>

              <div className="px-5 py-3 border-b border-border bg-muted/30">
                <div className="relative">
                  <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Filter topics by title or subject..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
              </div>

              {loading ? (
                <div className="p-5 space-y-4">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-14 rounded-lg bg-muted animate-pulse" />
                  ))}
                </div>
              ) : filteredTopics.length === 0 ? (
                <div className="p-10 text-center space-y-3">
                  <BookOpen className="w-8 h-8 text-muted-foreground mx-auto opacity-60" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-foreground">
                      {topics.length === 0 ? 'No topics logged yet' : 'No matching topics found'}
                    </p>
                    <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                      {topics.length === 0
                        ? 'Log the concepts you master to track your progress toward your A+ goal.'
                        : 'Try clearing your search filter or switching tabs.'}
                    </p>
                  </div>
                  {topics.length === 0 && (
                    <button
                      onClick={() => setIsAddingTopic(true)}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Log First Topic
                    </button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {filteredTopics.map((topic) => {
                    const isMastered = topic.mastered !== false;
                    return (
                      <div
                        key={topic.id}
                        className="px-5 py-4 flex items-start justify-between gap-4 hover:bg-muted/30 transition-colors"
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <button
                            onClick={() => handleToggleTopicMastery(topic)}
                            title={isMastered ? 'Mark for review' : 'Mark as mastered'}
                            className={cn(
                              'mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors',
                              isMastered
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'border-border hover:border-primary'
                            )}
                          >
                            {isMastered && <Check className="w-3.5 h-3.5" />}
                          </button>
                          <div className="min-w-0 space-y-1">
                            <h4 className="text-sm font-semibold text-foreground truncate">{topic.title}</h4>
                            <p className="text-xs text-muted-foreground line-clamp-2">{topic.content}</p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span>{topic.subject || 'General'}</span>
                              <span aria-hidden="true">·</span>
                              <span className={isMastered ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                                {isMastered ? 'Mastered' : 'In Review'}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono tabular-nums">{formatFirestoreDate(topic.timestamp)}</span>
                            </div>
                          </div>
                        </div>

                        <button
                          onClick={() => handleDeleteTopic(topic.id)}
                          className="p-1.5 rounded-lg text-muted-foreground hover:text-destructive hover:bg-muted transition-colors shrink-0"
                          title="Delete topic"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Right: Academic Milestones & Recent Questions Sent (5 cols) */}
            <div className="lg:col-span-5 space-y-6">
              {/* Academic Engine Tasks */}
              <section className="rounded-2xl border border-border bg-card overflow-hidden">
                <div className="p-5 border-b border-border flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">Academic Engine Objectives</h3>
                    <p className="text-xs text-muted-foreground font-mono tabular-nums">
                      {completedTasks.length} completed · {pendingTasks.length} pending
                    </p>
                  </div>
                  <button
                    onClick={() => onNavigate('playground')}
                    className="text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
                  >
                    Open Engine
                  </button>
                </div>

                {loading ? (
                  <div className="p-5 space-y-3">
                    {[0, 1].map((i) => (
                      <div key={i} className="h-11 rounded-lg bg-muted animate-pulse" />
                    ))}
                  </div>
                ) : tasks.length === 0 ? (
                  <div className="p-6 text-center space-y-2">
                    <p className="text-sm text-muted-foreground">No academic tasks created yet.</p>
                    <button
                      onClick={() => onNavigate('playground')}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      Create your first goal in Academic Engine
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-border max-h-64 overflow-y-auto">
                    {tasks.slice(0, 8).map((task) => (
                      <div key={task.id} className="px-5 py-3 flex items-center gap-3 hover:bg-muted/30 transition-colors">
                        <button
                          onClick={() => handleToggleTask(task)}
                          className={cn(
                            'w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors',
                            task.completed
                              ? 'bg-emerald-600 border-emerald-600 text-white'
                              : 'border-border hover:border-primary'
                          )}
                        >
                          {task.completed && <Check className="w-3.5 h-3.5" />}
                        </button>
                        <div className="flex-1 min-w-0">
                          <p className={cn('text-sm truncate', task.completed ? 'line-through text-muted-foreground' : 'text-foreground font-medium')}>
                            {task.title}
                          </p>
                          <p className="text-xs text-muted-foreground font-mono tabular-nums">
                            {task.completed ? 'Completed' : task.deadline ? `Due ${new Date(task.deadline).toLocaleDateString()}` : 'Pending'}
                          </p>
                        </div>
                        {task.completed && <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Recent Messages Sent */}
              <section className="rounded-2xl border border-border bg-card overflow-hidden">
                <div className="p-5 border-b border-border flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-foreground">Recent Mentor Questions</h3>
                    <p className="text-xs text-muted-foreground font-mono tabular-nums">
                      {messagesSentCount} messages sent total
                    </p>
                  </div>
                  <button
                    onClick={() => onNavigate('chat')}
                    className="text-xs font-medium text-primary hover:underline whitespace-nowrap shrink-0"
                  >
                    Open Chat
                  </button>
                </div>

                {loading ? (
                  <div className="p-5 space-y-3">
                    {[0, 1].map((i) => (
                      <div key={i} className="h-11 rounded-lg bg-muted animate-pulse" />
                    ))}
                  </div>
                ) : recentUserMessages.length === 0 ? (
                  <div className="p-6 text-center space-y-2">
                    <p className="text-sm text-muted-foreground">You haven&apos;t sent any mentor questions yet.</p>
                    <button
                      onClick={() => onNavigate('chat')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Ask MentorMind
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {recentUserMessages.map((msg) => (
                      <div key={msg.id} className="px-5 py-3.5 space-y-1 hover:bg-muted/30 transition-colors">
                        <p className="text-sm text-foreground line-clamp-2">{msg.text}</p>
                        <p className="text-xs text-muted-foreground font-mono tabular-nums">
                          Sent {formatFirestoreDate(msg.timestamp)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
