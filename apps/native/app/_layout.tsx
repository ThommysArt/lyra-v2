import { ConnectionPrompts } from "../features/prompts";
import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { LyraProvider } from "../features/lyra";
import { useTheme } from "../features/ui";
export default function Layout() {
	const { colors } = useTheme();
	return (
		<GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
			<SafeAreaProvider>
				<LyraProvider>
					<StatusBar style="auto" />
					<Stack
						screenOptions={{
							headerShown: false,
							contentStyle: { backgroundColor: colors.bg },
						}}
					>
						<Stack.Screen name="(tabs)" />
					</Stack>
					<ConnectionPrompts />
				</LyraProvider>
			</SafeAreaProvider>
		</GestureHandlerRootView>
	);
}
