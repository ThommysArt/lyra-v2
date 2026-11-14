import React, { createContext, useContext, useEffect, useState } from "react";
import { Appearance, AppState } from "react-native";
import { Uniwind } from "uniwind";
type Scheme = "light" | "dark";
const Theme = createContext<Scheme>("light");
const read = (): Scheme =>
	Appearance.getColorScheme() === "dark" ? "dark" : "light";
export function AppThemeProvider({ children }: { children: React.ReactNode }) {
	const [scheme, setScheme] = useState(read);
	useEffect(() => {
		Uniwind.setTheme("system");
		const sync = () => {
			// Refresh RN's cached scheme after a change made while backgrounded.
			Appearance.setColorScheme("auto");
			setScheme(read());
		};
		const appearance = Appearance.addChangeListener(({ colorScheme }) =>
			setScheme(colorScheme === "dark" ? "dark" : "light"),
		);
		const active = AppState.addEventListener("change", (state) => {
			if (state === "active") sync();
		});
		sync();
		return () => {
			appearance.remove();
			active.remove();
		};
	}, []);
	return <Theme.Provider value={scheme}>{children}</Theme.Provider>;
}
export const useSystemAppearance = () => useContext(Theme);
