import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useAuth } from "./AuthContext";
import { useSaveQueue } from "../hooks/useSaveQueue";

const preferenceDefaults = {
  careWindow: "7",
  dashboardDensity: "comfortable",
  appTheme: "dark",
  animalPrimaryIdentifier: "name",
  emailUpdates: true,
  automaticReminders: false,
};

const PreferencesContext = createContext(null);

export function PreferencesProvider({ children }) {
  const { loading, backendAuthLoading, backendPreferences, savePreferences, subscription } = useAuth();
  const [pending, setPending] = useState([]);
  const enqueue = useSaveQueue();
  const loadingPreferences = loading || backendAuthLoading;
  const savingPreferences = pending.length > 0;
  const preferences = useMemo(() => {
    const data = Object.assign({}, preferenceDefaults, backendPreferences, ...pending);
    data.automaticReminders = subscription.isPremium && Boolean(data.automaticReminders);
    return data;
  }, [backendPreferences, pending, subscription.isPremium]);

  useEffect(() => {
    document.documentElement.classList.toggle("bb-light", preferences.appTheme === "light");
    document.documentElement.classList.toggle("bb-dark", preferences.appTheme !== "light");
    document.documentElement.classList.toggle("bb-compact", preferences.dashboardDensity === "compact");
  }, [preferences.appTheme, preferences.dashboardDensity]);

  const updatePreference = useCallback(async (field, value) => {
    if (field === "automaticReminders" && value === true && !subscription.isPremium) {
      return { ok: false, error: new Error("Premium is required for automatic reminders") };
    }

    // Save in click order. A failed request removes only its own optimistic edit.
    const patch = { [field]: value };
    setPending(current => [...current, patch]);
    try {
      await enqueue(() => savePreferences(patch));
      return { ok: true };
    } catch (error) {
      return { ok: false, error };
    } finally {
      setPending(current => current.filter(item => item !== patch));
    }
  }, [enqueue, savePreferences, subscription.isPremium]);

  const value = useMemo(
    () => ({
      preferences,
      preferenceDefaults,
      loadingPreferences,
      savingPreferences,
      updatePreference,
    }),
    [loadingPreferences, preferences, savingPreferences, updatePreference]
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function usePreferences() {
  return useContext(PreferencesContext);
}
