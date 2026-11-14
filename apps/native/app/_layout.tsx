import { AppThemeProvider } from "../contexts/app-theme-context";
import { SendComposer } from "../features/send-composer";
import { ConnectionPrompts } from "../features/prompts";
import { Stack } from "expo-router";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { LyraProvider } from "../features/lyra";
import { useTheme } from "../features/ui";
import {useFonts,DMSans_400Regular,DMSans_500Medium,DMSans_600SemiBold,DMSans_700Bold} from "@expo-google-fonts/dm-sans";
export default function Layout() { return <AppThemeProvider><ThemedLayout/></AppThemeProvider>; }
function ThemedLayout() {
 const [loaded]=useFonts({DMSans_400Regular,DMSans_500Medium,DMSans_600SemiBold,DMSans_700Bold});
	const { colors, scheme } = useTheme();
 if(!loaded)return null;
	return (
		<GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
			<SafeAreaProvider>
				<LyraProvider>
					<StatusBar style={scheme === "dark" ? "light" : "dark"} />
					<Stack
						screenOptions={{
							headerShown: false,
							contentStyle: { backgroundColor: colors.bg },
						}}
					>
						<Stack.Screen name="(tabs)" />
					</Stack>
					<ConnectionPrompts />
     <SendComposer />
				</LyraProvider>
			</SafeAreaProvider>
		</GestureHandlerRootView>
	);
}
