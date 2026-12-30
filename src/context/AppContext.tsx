"use client";
import React, {
  createContext,
  useContext,
  useReducer,
  useCallback,
  useEffect,
  ReactNode,
  ReactElement,
} from "react";
import { useSession } from "next-auth/react"; // ⬅️ NEW: Import NextAuth!
import type {
  AppState,
  CompleteHabitResponse,
  CreateHabitForm,
  Habit,
  LastReward,
  ToggleMilestoneResponse,
  User,
} from "../types/types";
import { getDateIsoInTimeZone } from "../utils/date";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000";

// ── Typed fetch helper ────────────────────────────────────────────
async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json?.error ?? `Request failed: ${res.status}`);
  return json as T;
}

// ── API calls — direct to Express backend ─────────────────────────
const api = {
  getHabits(userId: string): Promise<{ habits: Habit[] }> {
    return apiFetch(`/habits?userId=${encodeURIComponent(userId)}`);
  },

  getUser(userId: string): Promise<{ user: User }> {
    return apiFetch(`/users/${encodeURIComponent(userId)}`);
  },

  updateTimezone(userId: string, timezone: string): Promise<{ user: User }> {
    return apiFetch(`/users/${encodeURIComponent(userId)}/timezone`, {
      method: "PUT",
      body: JSON.stringify({ timezone }),
    });
  },

  createHabit(form: CreateHabitForm, userId: string): Promise<{ habit: Habit }> {
    return apiFetch("/habits", {
      method: "POST",
      body: JSON.stringify({ userId, ...form }),
    });
  },

  completeHabit(habitId: string, userId: string, timeZone = "UTC"): Promise<CompleteHabitResponse> {
    const clientDate = getDateIsoInTimeZone(timeZone);
    return apiFetch(`/habits/${habitId}/complete`, {
      method: "POST",
      body: JSON.stringify({ userId, clientDate }),
    });
  },

  toggleMilestone(
    habitId: string,
    milestoneId: string,
    userId: string,
  ): Promise<ToggleMilestoneResponse> {
    return apiFetch(`/habits/${habitId}/milestone/${milestoneId}`, {
      method: "PUT",
      body: JSON.stringify({ userId }),
    });
  },

  deleteHabit(habitId: string, userId: string): Promise<void> {
    return apiFetch(`/habits/${habitId}?userId=${encodeURIComponent(userId)}`, {
      method: "DELETE",
    });
  },

  undoHabit(habitId: string, userId: string): Promise<any> {
    return apiFetch(`/habits/${habitId}/undo`, {
      method: "POST",
      body: JSON.stringify({ userId }),
    });
  },

  equipReward(userId: string, itemId: string, category: string): Promise<any> {
    return apiFetch(`/rewards/equip`, {
      method: "POST",
      body: JSON.stringify({ userId, itemId, category }),
    });
  },
};

// ── Reducer ───────────────────────────────────────────────────────
type Action =
  | { type: "SET_LOADING"; payload: boolean }
  | { type: "SET_ERROR"; payload: string | null }
  | { type: "SET_USER"; payload: User | null } // Updated to allow null on logout
  | { type: "UPDATE_USER"; payload: Partial<User> }
  | { type: "SET_HABITS"; payload: Habit[] }
  | { type: "UPDATE_HABIT"; payload: Habit }
  | { type: "ADD_HABIT"; payload: Habit }
  | { type: "REMOVE_HABIT"; payload: string }
  | { type: "SET_LAST_REWARD"; payload: LastReward }
  | { type: "OPTIMISTIC_TOGGLE"; payload: { habitId: string; milestoneId: string } }
  | { type: "CLEAR_REWARD" };

const initialState: AppState = {
  user: null,
  habits: [],
  loading: false,
  error: null,
  lastReward: null,
};

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "SET_LOADING":
      return { ...state, loading: action.payload };
    case "SET_ERROR":
      return { ...state, error: action.payload, loading: false };
    case "SET_USER":
      return { ...state, user: action.payload };
    case "UPDATE_USER":
      return {
        ...state,
        user: state.user ? { ...state.user, ...action.payload } : null
      };
    case "SET_HABITS":
      return { ...state, habits: action.payload };
    case "UPDATE_HABIT":
      return {
        ...state,
        habits: state.habits.map((h) =>
          h._id === action.payload._id ? action.payload : h,
        ),
      };
    case "ADD_HABIT":
      return { ...state, habits: [...state.habits, action.payload] };
    case "REMOVE_HABIT":
      return { ...state, habits: state.habits.filter((h) => h._id !== action.payload) };
    case "SET_LAST_REWARD":
      return { ...state, lastReward: action.payload };
    case "CLEAR_REWARD":
      return { ...state, lastReward: null };
    case "OPTIMISTIC_TOGGLE":
      return {
        ...state,
        habits: state.habits.map((h) => {
          if (h._id !== action.payload.habitId) return h;
          return {
            ...h,
            milestones: h.milestones.map((m) =>
              m._id === action.payload.milestoneId
                ? { ...m, isCompleted: !m.isCompleted }
                : m
            ),
          };
        }),
      };
    default:
      return state;
  }
}

// ── Context shape ─────────────────────────────────────────────────
interface AppContextValue extends AppState {
  userId: string | null; // ⬅️ Changed to allow null when logged out
  fetchHabits: () => Promise<void>;
  completeHabit: (habitId: string) => Promise<CompleteHabitResponse>;
  createHabit: (form: CreateHabitForm) => Promise<Habit>;
  toggleMilestone: (habitId: string, milestoneId: string) => Promise<ToggleMilestoneResponse>;
  deleteHabit: (habitId: string) => Promise<void>;
  undoHabit: (habitId: string) => Promise<void>;
  clearReward: () => void;
  updateUser: (partialUser: Partial<User>) => void;
  toggleEquip: (itemId: string, category: string) => Promise<void>;
  dispatch: React.Dispatch<Action>;
}

const AppContext = createContext<AppContextValue | null>(null);

// ── Provider ──────────────────────────────────────────────────────
interface AppProviderProps {
  children: ReactNode;
  // ⬅️ Removed userId prop! NextAuth handles this now.
}

const loadInitialState = (): AppState => {
  if (typeof window !== "undefined") {
    const savedState = localStorage.getItem("habitTrackerState");
    if (savedState) {
      try {
        return JSON.parse(savedState) as AppState;
      } catch (e) {
        console.error("Failed to parse local storage state", e);
      }
    }
  }
  return initialState;
};

export function AppProvider({ children }: AppProviderProps): ReactElement {
  // ⬇️ THE MAGIC: Securely fetch the session from NextAuth!
  const { data: session, status } = useSession();
  const userId = session?.user ? (session.user as any).id : null;

  const [state, dispatch] = useReducer(reducer, loadInitialState());

  useEffect(() => {
    if (typeof window !== "undefined") {
      localStorage.setItem("habitTrackerState", JSON.stringify(state));
    }
  }, [state]);

  // ── THE BRIDGE: Load full user data when NextAuth says they are logged in ──
  useEffect(() => {
    if (status === "authenticated" && userId) {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      api
        .updateTimezone(userId, timezone)
        .then(({ user }) => dispatch({ type: "SET_USER", payload: user }))
        .catch(() => {
          api
            .getUser(userId)
            .then(({ user }) => dispatch({ type: "SET_USER", payload: user }))
            .catch((err) => console.error("Failed to load user:", err));
        });
    } else if (status === "unauthenticated") {
      // Clear data if they log out
      dispatch({ type: "SET_USER", payload: null });
      dispatch({ type: "SET_HABITS", payload: [] });
    }
  }, [userId, status]);

  // ── fetchHabits ───────────────────────────────────────────────
  const fetchHabits = useCallback(async (): Promise<void> => {
    if (!userId) return; // ⬅️ Safety guard

    dispatch({ type: "SET_LOADING", payload: true });
    try {
      const { habits } = await api.getHabits(userId);
      dispatch({ type: "SET_HABITS", payload: habits });
    } catch (err) {
      dispatch({
        type: "SET_ERROR",
        payload: err instanceof Error ? err.message : "Failed to load habits",
      });
    } finally {
      dispatch({ type: "SET_LOADING", payload: false });
    }
  }, [userId]);

// ── completeHabit ─────────────────────────────────────────────
const completeHabit = useCallback(
async (habitId: string): Promise<CompleteHabitResponse> => {
  if (!userId) throw new Error("User not authenticated");

  // 1. Save original for rollback
  const originalHabit = state.habits.find(h => h._id === habitId);
  
  // 2. Dispatch the exact optimistic type
  dispatch({
    type: "OPTIMISTIC_TOGGLE",
    payload: { habitId , milestoneId: "" }
  });

  try {
    const timeZone = state.user?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    
    // 3. Background API Call
    const data = await api.completeHabit(habitId, userId, timeZone);
    
    // 4. Confirm with real server data
    dispatch({ type: "UPDATE_HABIT", payload: data.habit });
    dispatch({ type: "UPDATE_USER", payload: data.user });
    dispatch({
      type: "SET_LAST_REWARD",
      payload: { ...data.rewards, ...data.levelResult, ...data.streakResult },
    });

    if (data.newlyUnlocked && data.newlyUnlocked.length > 0) {
      window.dispatchEvent(
        new CustomEvent("achievement-unlocked", { detail: data.newlyUnlocked })
      );
    }
    return data;
  } catch (err) {
    // 🚨 Rollback if it fails
    if (originalHabit) {
      dispatch({ type: "UPDATE_HABIT", payload: originalHabit });
    }
    throw new Error(
      err instanceof Error ? err.message : "Failed to complete habit"
    );
  }
},
[userId, state.user?.timezone, state.habits]
);

  const undoHabit = useCallback(
    async (habitId: string) => {
      if (!userId) throw new Error("User not authenticated");

      const originalHabit = state.habits.find(h => h._id === habitId);
      try {
        const data = await api.undoHabit(habitId, userId);
        dispatch({ type: "UPDATE_HABIT", payload: data.habit });
        dispatch({ type: "UPDATE_USER", payload: data.user });
      } catch (err) {
        if (originalHabit) {
           dispatch({ type: "UPDATE_HABIT", payload: originalHabit });
        }
        throw new Error(err instanceof Error ? err.message : "Failed to undo");
      }
    },
    [userId, state.habits]
  );

  // ── createHabit ───────────────────────────────────────────────
  const createHabit = useCallback(
    async (form: CreateHabitForm): Promise<Habit> => {
      if (!userId) throw new Error("User not authenticated");

      const { habit } = await api.createHabit(form, userId).catch((err) => {
        throw new Error(err instanceof Error ? err.message : "Failed to create habit");
      });
      dispatch({ type: "ADD_HABIT", payload: habit });
      return habit;
    },
    [userId],
  );

  // ── toggleMilestone ───────────────────────────────────────────
  const toggleMilestone = useCallback(
    async (habitId: string, milestoneId: string): Promise<ToggleMilestoneResponse> => {
      if (!userId) throw new Error("User not authenticated");

      const originalHabit = state.habits.find(h => h._id === habitId);
      dispatch({
        type: "OPTIMISTIC_TOGGLE",
        payload: { habitId, milestoneId }
      });

      try {
        const data = await api.toggleMilestone(habitId, milestoneId, userId);
        dispatch({ type: "UPDATE_HABIT", payload: data.habit });

       if (data.completion) {
         dispatch({ type: "UPDATE_USER", payload: data.completion.user });
         dispatch({
           type: "SET_LAST_REWARD",
           payload: {
             ...data.completion.rewards,
             ...data.completion.levelResult,
             ...data.completion.streakResult,
           },
         });
         if (data.completion.newlyUnlocked && data.completion.newlyUnlocked.length > 0) {
           window.dispatchEvent(
             new CustomEvent("achievement-unlocked", { detail: data.completion.newlyUnlocked })
           );
         }
       }
        return data;
      } catch (err) {
        if (originalHabit) {
          dispatch({ type: "UPDATE_HABIT", payload: originalHabit });
        }
        throw new Error(
          err instanceof Error ? err.message : "Failed to toggle milestone"
        );
      }
    },
    [userId, state.habits]
  );

  // ── deleteHabit ───────────────────────────────────────────────
  const deleteHabit = useCallback(
    async (habitId: string): Promise<void> => {
      if (!userId) throw new Error("User not authenticated");

      await api.deleteHabit(habitId, userId).catch((err) => {
        throw new Error(err instanceof Error ? err.message : "Failed to delete habit");
      });
      dispatch({ type: "REMOVE_HABIT", payload: habitId });
    },
    [userId],
  );

  const clearReward = useCallback(
    () => dispatch({ type: "CLEAR_REWARD" }),
    [],
  );

  const updateUser = useCallback(
    (partialUser: Partial<User>) => dispatch({ type: "UPDATE_USER", payload: partialUser }),
    []
  );

  const toggleEquip = useCallback(
    async (itemId: string, category: string) => {
      if (!userId) throw new Error("User not authenticated");

      try {
        const data = await api.equipReward(userId, itemId, category);
        dispatch({ type: "UPDATE_USER", payload: data.user });
      } catch (err) {
        console.error("Failed to equip item:", err);
        throw err;
      }
    },
    [userId]
  );

  return (
    <AppContext.Provider
      value={{
        ...state,
        userId,
        fetchHabits,
        completeHabit,
        createHabit,
        toggleMilestone,
        deleteHabit,
        undoHabit,
        clearReward,
        updateUser,
        toggleEquip,
        dispatch
      }}
    >
      {/* Show a cool spinner while NextAuth is doing its initial cookie check
      {status === "loading" ? (
        <div className="min-h-screen bg-slate-950 flex items-center justify-center">
          <div className="w-12 h-12 border-4 border-violet-500/30 border-t-violet-500 rounded-full animate-spin" />
        </div>
      ) : ( */}
        {children}
      
    </AppContext.Provider>
  );
}

// ── Hook ──────────────────────────────────────────────────────────
export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}